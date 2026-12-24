// Local manual UI harness. Never part of the extension; API tokens remain server-side.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {HANDOFF_PROTOCOL, isAssetKind, assetTypes} = require('../capture/core.js');
const root = path.resolve(__dirname, '..');
const port = Number(process.env.CAPTURE_UI_PORT || 48763);
const apiBase = process.env.CAPTURE_API_BASE;
const id = crypto.createHash('sha256').update('aio-capture-ui-test-v2').digest('hex');
const scope = 'local-ui-test';
let doubanSaved;
const purchaseResults = new Map();
const savedAssets = new Map();
let assetSequence = 9000;
const order = {platform: 'jd', orderNo: 'UI-TEST-20261022', sourceUrl: 'https://details.jd.com/normal/item.action?orderid=UI-TEST-20261022', shopName: '测试商店', orderStatus: 'completed', paidAmount: '300.00', paidAt: '2026-10-22 10:30:00', orderedAt: '2026-10-21 20:15:00', freight: '0.00', items: [{sourceItemId: 'sku:test-mouse', title: '测试鼠标', sku: '100000001', quantity: 1, paidAmount: '100.00'}, {sourceItemId: 'sku:test-shirt', title: '测试衬衫', sku: '100000002', quantity: 2, paidAmount: '200.00'}]};
function fixture(kind) {
  if (!apiBase && ['tmall-order', 'tmall-product'].includes(kind)) {
    const {JSDOM} = require('jsdom');
    require('../capture/taobao-images');
    require('../capture/adapters/common');
    const taobao = require('../capture/adapters/taobao');
    const product = kind === 'tmall-product';
    const url = product ? 'https://detail.tmall.com/item.htm?id=123' : 'https://trade.tmall.com/detail/orderDetail.htm?bizOrderId=123456789';
    const file = product ? 'tmall-product.html' : 'tmall-detail.html';
    const dom = new JSDOM(fs.readFileSync(path.join(__dirname,'fixtures',file),'utf8'), {url});
    try { return {...taobao(dom.window.document,url),scope}; } finally { dom.window.close(); }
  }
  if (kind !== 'douban') kind = 'purchase';
  return {kind, scope, captureVersion: 2, sourceKey: kind + ':ui-test', sourceTitle: 'UI 测试页面', adapterVersion: 'fixture-1', warnings: ['这是合成测试数据，不是真实个人订单。'], draft: kind === 'douban' ? {url: 'https://book.douban.com/subject/1084336/', metadata: {title: 'UI 测试图书', author: '测试作者', type: 1, totalProgress: 200}} : order};
}
function savedUnit(order, item, unit) {
  if (!order.orderNo) return;
  return [...savedAssets.values()].find(asset =>
    asset.sourcePlatform === order.platform && asset.sourceOrderId === order.orderNo &&
    asset.sourceProductId === item.sku && asset.sourceItemId === item.sourceItemId && asset.unitIndex === unit);
}
async function fakeApi(message) {
  const b = message.body, p = message.path.split('?')[0];
  if (p === '/capture/options') return {
    taobaoProductCapture:true, householdCapture:true,
    householdTypes:[
      {id:'9007199254740993200',name:'口腔护理',children:[{id:'9007199254740993201',name:'牙刷'},{id:'9007199254740993202',name:'牙膏'}]},
      {id:'9007199254740993300',name:'身体护理',children:[{id:'9007199254740993301',name:'洗手液'}]},
    ],
    deviceTypes:[{id:'103',name:'电脑外设'}],deviceStatuses:[{id:'104',name:'使用中'}],
  };
  if (p === '/wardrobe/categories') return [
    {id:'1',name:'上衣',icon:'shirt',preset:true,children:[
      {id:'9007199254740993101',name:'T恤',icon:'shirt',preset:true},
      {id:'102',name:'衬衫',icon:'shirt',preset:true}, {id:'103',name:'卫衣',icon:'shirt',preset:true},
      {id:'104',name:'Polo衫',icon:'lucide-lab:shirt-folded-buttons',preset:true},
      {id:'105',name:'打底衫',icon:'lucide-lab:shirt-long-sleeve',preset:true},
      {id:'106',name:'背心',icon:'lucide-lab:vest',preset:true}]},
    {id:'2',name:'下装',icon:'pants',preset:true,children:[
      {id:'201',name:'牛仔裤',icon:'pants',preset:true}, {id:'202',name:'休闲裤',icon:'pants',preset:true},
      {id:'203',name:'裙子',icon:'skirt',preset:true}, {id:'204',name:'短裤',icon:'lucide-lab:shorts',preset:true}]},
    {id:'3',name:'鞋子',icon:'shoe',preset:true,children:[
      {id:'301',name:'运动鞋',icon:'shoe',preset:true}, {id:'302',name:'皮鞋',icon:'shoe',preset:true},
      {id:'303',name:'拖鞋',icon:'shoe',preset:true}]},
    {id:'4',name:'通勤',preset:false,children:[{id:'401',name:'衬衫',preset:false}]}
  ];
  if (p === '/capture/douban/preview') return {draft:{...b.metadata,url:b.url,mediaType:'book',subjectId:'1084336',status:'not_started',currentProgress:0},existing:doubanSaved,warnings:[]};
  if (p === '/capture/douban/commit') { doubanSaved={id:'9007199254740993101',version:'v1',fields:b.fields}; return {id:doubanSaved.id,mediaType:'book',operation:b.action==='update'?'updated':'created',version:'v1'}; }
  if (p === '/capture/purchase/preview') {
    const existingAssets=[];
    for(const item of b.items){
      for(let unit=1;unit<=item.quantity;unit++){
        const existing=savedUnit(b,item,unit);
        if(existing)existingAssets.push({kind:existing.kind,id:existing.id,sourceItemId:item.sourceItemId,unitIndex:unit});
      }
    }
    return {draft:b,warnings:[],existingAssets};
  }
  if (p === '/capture/purchase/commit') {
    if (!b.assets?.length) throw new Error('请至少选择一件商品');
    if (purchaseResults.has(b.idempotencyKey)) return purchaseResults.get(b.idempotencyKey);
    let createdCount=0;
    const assets=b.assets.map(a=>{
      const item=b.order.items.find(item=>item.sourceItemId===a.sourceItemId);
      const existing=savedUnit(b.order,item,a.unitIndex);
      if(a.existingId && a.existingId!==existing?.id)throw new Error('已保存物品不存在');
      if(existing)return {sourceItemId:a.sourceItemId,unitIndex:a.unitIndex,kind:existing.kind,id:existing.id};
      const asset={sourceItemId:a.sourceItemId,unitIndex:a.unitIndex,kind:a.kind,id:String(assetSequence++)};
      savedAssets.set(`${asset.kind}:${asset.id}`, {...a.fields,...asset,sourcePlatform:b.order.platform,sourceOrderId:b.order.orderNo,sourceProductId:item.sku});createdCount++;return asset;
    });
    const result={assets,createdCount,existingCount:assets.length-createdCount,operation:createdCount===0?'existing':createdCount===assets.length?'created':'mixed',replayExpiresAt:new Date(Date.now()+86400000).toISOString()};
    purchaseResults.set(b.idempotencyKey,result);return result;
  }
  throw new Error('Test endpoint not implemented: '+p);
}
function send(res, status, value, mime = 'application/json') { res.writeHead(status, {'Content-Type':mime,'Cache-Control':'no-store'});res.end(mime==='application/json'?JSON.stringify(value):value); }
http.createServer(async (req,res)=>{
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/') {
      const params = new URLSearchParams({transfer:id, fixture:url.searchParams.get('kind') || 'purchase', assetKind:url.searchParams.get('assetKind') || 'device'});
      res.writeHead(302,{Location:`/capture.html?${params}`});res.end();return;
    }
    if (url.pathname === '/__capture/seed') {
      const state = fixture(url.searchParams.get('kind'));
      if (state.kind === 'purchase') state.assetKind = url.searchParams.get('assetKind') || 'device';
      return send(res,200,{id,scope,state,live:Boolean(apiBase)});
    }
    if (url.pathname === '/__capture/message') {
      if (req.method !== 'POST' || !(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, {success:false,error:'JSON POST required'});
      if (req.headers.origin && req.headers.origin !== `http://127.0.0.1:${port}`) return send(res,403,{success:false,error:'Origin rejected'});
      const chunks=[]; let bytes=0; for await(const chunk of req) { bytes+=chunk.length; if(bytes>1024*1024) throw new Error('Request too large'); chunks.push(chunk); }
      const message=JSON.parse(Buffer.concat(chunks).toString());
      if(message.type==='CAPTURE_CONFIG_GET') return send(res,200,{success:true,data:{base:apiBase||'http://test.invalid/api',scope,configured:true,handoffProtocol:HANDOFF_PROTOCOL}});
      if (['CAPTURE_ASSET_GET','CAPTURE_ASSET_UPDATE'].includes(message.type)) {
        if (!isAssetKind(message.kind) || !/^\d{1,30}$/.test(message.id)) throw new Error('Invalid asset');
        if (!apiBase) {
          const asset=savedAssets.get(`${message.kind}:${message.id}`);
          if (!asset) throw new Error('物品不存在');
          if (message.type==='CAPTURE_ASSET_UPDATE') Object.assign(asset,message.changes);
          return send(res,200,{success:true,data:asset});
        }
        // Live harness only reads saved assets; mutations require the real extension.
        if (message.type==='CAPTURE_ASSET_UPDATE') throw new Error('真实物品修改请使用插件');
        const assetPath=`${assetTypes[message.kind].api}/${message.id}`;
        const response=await fetch(apiBase.replace(/\/$/,'')+assetPath,{headers:{Authorization:process.env.CAPTURE_TEST_TOKEN||''}});
        const result=await response.json();
        return send(res,200,{success:response.ok&&result.code===0,data:result.data,error:result.message});
      }
      if(message.type!=='CAPTURE_API') return send(res,200,{success:false,error:'该UI harness未模拟图片上传；请用扩展或无图保存'});
      if(!/^\/capture\//.test(message.path) && !(message.path==='/wardrobe/categories' && message.method==='GET' && !message.body)) throw new Error('Unsupported endpoint');
      if(!apiBase) return send(res,200,{success:true,data:await fakeApi(message)});
      const response=await fetch(apiBase.replace(/\/$/,'')+message.path,{method:message.method,headers:{'Content-Type':'application/json',Authorization:process.env.CAPTURE_TEST_TOKEN||''},body:message.body?JSON.stringify(message.body):undefined});
      const result=await response.json();
      return send(res,200,result.code===0&&response.ok?{success:true,data:result.data}:{success:false,error:result.message||`HTTP ${response.status}`,uncertain:response.status>=500||/结果不确定|无法确认.*提交|结果待确认|正在处理|处理中/.test(result.message||'')});
    }
    const filename=path.resolve(root,'.'+url.pathname);
    if(!filename.startsWith(root+path.sep)||!fs.existsSync(filename)||!fs.statSync(filename).isFile()||/node_modules|\.git|package-lock/.test(filename)) return send(res,404,{message:'Not found'});
    let data=fs.readFileSync(filename);
    if(url.pathname==='/capture.html') data=data.toString().replace('<script src="capture/core.js">','<script src="tests/chrome-shim.js"></script><script src="capture/core.js">');
    const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8'}[path.extname(filename)]||'text/plain';
    send(res,200,data,mime);
  } catch(error) { send(res,200,{success:false,error:error.message}); }
}).listen(port,'127.0.0.1',()=>console.log(`Capture UI harness: http://127.0.0.1:${port}/ (${apiBase?'live API':'mock API'}; synthetic data only)`));
