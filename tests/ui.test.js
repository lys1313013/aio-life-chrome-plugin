const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const {JSDOM}=require('jsdom');
const root=path.resolve(__dirname,'..'),id='a'.repeat(64);
const {HANDOFF_PROTOCOL}=require('../capture/core.js');
const purchase={kind:'purchase',assetKind:'device',captureVersion:2,scope:'test',warnings:[],draft:{platform:'jd',orderNo:'1234567890123',sourceUrl:'https://details.jd.com/normal/item.action?orderid=1234567890123',shopName:'测试商店',orderStatus:'completed',paidAmount:'10.01',paidAt:'2026-10-22 12:00:00',orderedAt:'2026-10-22 11:00:00',items:[{sourceItemId:'line-1',title:'测试物品',sku:'9007199254740993000',quantity:2,paidAmount:'10.01'}]}};
async function until(predicate){for(let i=0;i<200;i++){if(predicate())return;await new Promise(r=>setTimeout(r,5));}throw new Error('UI did not settle');}
function setup(seed, handle, url = `https://extension.test/capture.html?transfer=${id}`, purchasePreview = message => ({draft:message.body,existingAssets:[],warnings:[]}), configOverrides = {}) {
 const html=fs.readFileSync(path.join(root,'capture.html'),'utf8');const dom=new JSDOM(html,{url,runScripts:'outside-only'});const w=dom.window;
 const store={}, calls=[];let transfer=structuredClone(seed);w.structuredClone=structuredClone;w.TextEncoder=TextEncoder;Object.defineProperty(w.crypto,'subtle',{value:require('node:crypto').webcrypto.subtle});
 w.chrome={runtime:{sendMessage:async message=>{calls.push(structuredClone(message));if(message.type==='CAPTURE_CONFIG_GET')return {success:true,data:{base:'https://aiolife.top/api',scope:'test',configured:true,handoffProtocol:HANDOFF_PROTOCOL,...configOverrides}};try{if(message.path==='/capture/purchase/preview')return {success:true,data:await purchasePreview(message)};if(message.type==='CAPTURE_TAKE'){if(!transfer)throw new Error('采集页面已失效');const data=transfer;transfer=null;return {success:true,data};}return {success:true,data:await handle(message,calls)}}catch(e){return {success:false,error:e.message};}}},storage:{local:{get:async()=>{throw new Error('Editor must not read local storage');},set:async()=>{throw new Error('Editor must not write local storage');},remove:async()=>{throw new Error('Editor must not use local storage');}}},permissions:{request:async()=>false,contains:async()=>false}};
 for(const script of ['core','jd-images','taobao-images','wardrobe-art.generated','category-picker','ui'])w.eval(fs.readFileSync(path.join(root,'capture',script+'.js'),'utf8'));
 return {w,store,calls,close:async()=>{await until(()=>w.document.querySelector('form').getAttribute('aria-busy')!=='true');dom.window.close();},document:w.document};
}
function change(ctx, selector, value){const input=ctx.document.querySelector(selector);assert(input,selector);input.value=value;input.dispatchEvent(new ctx.w.Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}));}
function submit(ctx){ctx.document.querySelector('form').dispatchEvent(new ctx.w.Event('submit',{bubbles:true,cancelable:true}));}
const opts={deviceTypes:[],deviceStatuses:[]};
function singlePurchase(assetKind = 'device') {
  const seed = structuredClone(purchase);
  seed.assetKind = assetKind;
  seed.draft.items[0].quantity = 1;
  return seed;
}
test('purchase saves only original assets; timeout requires manual same-key retry; success disables repeat',async()=>{
 let attempts=0;const commits=[];
 const ctx=setup(purchase,async message=>{
  if(message.type==='CAPTURE_ASSET_GET')return {id:message.id,name:'测试物品'};
  if(message.path==='/capture/options')return opts;
  if(message.path==='/capture/purchase/preview')return {draft:message.body,warnings:[]};
  if(message.path==='/capture/purchase/commit'){commits.push(message.body);attempts++;if(attempts===1)throw new Error('模拟网络超时');return {assets:message.body.assets.map(a=>({sourceItemId:a.sourceItemId,unitIndex:a.unitIndex,kind:a.kind,id:'9007199254740993888'})),operation:'created',replayExpiresAt:'2026-10-23T00:00:00Z'};}
  throw new Error(message.path);
 });
 try{
  await until(()=>ctx.document.querySelector('[data-field="shopName"]'));
  ctx.document.querySelectorAll('.asset .quiet')[1].click();
  await until(()=>!ctx.document.querySelector('#commit').disabled);
  submit(ctx);submit(ctx);await until(()=>ctx.document.querySelector('#messages').textContent.includes('模拟网络超时'));
  assert.equal(commits.length,1);assert(commits[0].idempotencyKey);assert.deepEqual(ctx.store,{});assert.equal(commits[0].order.paidAmount,'10.01');assert.equal(commits[0].assets.length,1);assert.equal(commits[0].assets[0].unitIndex,1);assert.equal(commits[0].expense,undefined);assert.equal(commits[0].version,undefined);assert.equal(commits[0].assets[0].mode,undefined);assert(ctx.document.querySelector('#messages').textContent.includes('先核实'));assert.equal(ctx.document.querySelector('#editor').inert,true);
  submit(ctx);await until(()=>!ctx.document.querySelector('#result').hidden && ctx.document.querySelector('#commit').disabled);
  assert.equal(commits[0].idempotencyKey,commits[1].idempotencyKey);assert.equal(ctx.document.querySelector('#result').hidden,false);
  assert.equal(ctx.document.querySelector('#commit').disabled,true);submit(ctx);await new Promise(r=>setTimeout(r,10));assert.equal(commits.length,2);assert.match(ctx.document.querySelector('#result').textContent,/设备.*9007199254740993888/);assert(!ctx.document.body.textContent.includes('采购记录'));
  assert.equal(ctx.document.querySelector('#result a').href,'https://aiolife.top/#/my-hub/device?id=9007199254740993888');
 }finally{await ctx.close();}
});
test('Douban existing record preserves progress, notes and personal rating; markup title rendered as text',async()=>{
 let commit;
 const seed={kind:'douban',scope:'test',warnings:[],draft:{url:'https://movie.douban.com/subject/1234567/',metadata:{title:'来源名称',type:2,totalProgress:12}}};
 const ctx=setup(seed,async message=>{
  if(message.path==='/capture/douban/preview')return {draft:{...message.body.metadata,mediaType:'movie'},existing:{id:'9007199254740993123',version:'v1',fields:{title:'<img src=x onerror=alert(1)>',type:2,totalProgress:12,currentProgress:7,status:'in_progress',remark:'我的原备注',rating:4}},warnings:[]};
  if(message.path==='/capture/douban/commit'){commit=message.body;return {id:'9007199254740993123',mediaType:'movie',operation:'updated',version:'v2'};}
 });
 try{
  await until(()=>!ctx.document.querySelector('#commit').disabled);
  assert.equal(ctx.document.querySelector('[data-field="currentProgress"]').value,'7');assert.equal(ctx.document.querySelector('[data-field="remark"]').value,'我的原备注');assert.equal(ctx.document.querySelector('[onerror]'),null);
  change(ctx,'[data-field="status"]','completed');submit(ctx);await until(()=>commit);
  assert.equal(commit.existingId,'9007199254740993123');assert.equal(commit.version,'v1');assert.equal(commit.fields.remark,undefined);assert.equal(commit.fields.rating,undefined);assert.equal(commit.fields.status,'completed');
 }finally{await ctx.close();}
});
test('a single row with multiple units uses only the latest order total for preview and save',async()=>{
 const seed=structuredClone(purchase);
 seed.draft.items[0].paidAmount='stale';
 const commits=[];
 const ctx=setup(seed,async message=>{if(message.type==='CAPTURE_ASSET_GET')return {id:message.id,name:'测试物品'};
  if(message.path==='/capture/options')return opts;commits.push(message.body);throw new Error('锁定的菜单');});
 try{
  await until(()=>ctx.document.querySelector('[data-field="shopName"]'));
  assert.equal(ctx.document.querySelector('#preview').hidden,true);
  assert.equal(ctx.document.querySelector('.check input'),null);
  assert.equal(ctx.document.querySelector('[data-field="choice"]'),null);
  assert.equal(ctx.document.querySelectorAll('[data-field="type"]').length,2);
  assert.equal(ctx.document.querySelector('#editor > :last-child h2').textContent,'购买信息');
  assert.equal(ctx.document.querySelectorAll('[data-field="paidAmount"]').length,1);
  assert.doesNotMatch(ctx.document.querySelector('#editor').textContent,/本行实付|分摊/);
  assert.equal(ctx.calls.find(call=>call.path==='/capture/purchase/preview').body.items[0].paidAmount,'10.01');
  change(ctx,'#editor > :last-child [data-field="paidAmount"]','20.00');
  assert.equal(ctx.document.querySelector('#commit').disabled,false);
  submit(ctx);await until(()=>ctx.document.querySelector('#messages').textContent.includes('锁定的菜单'));
  assert.deepEqual(Array.from(commits[0].assets,a=>a.kind),['device','device']);
  assert.equal(commits[0].order.items[0].paidAmount,'20.00');
  assert.equal(commits.length,1);assert.equal(commits[0].order.paidAmount,'20.00');assert.equal(commits[0].amountConfirmed,true);
  assert.equal(ctx.calls.filter(call=>call.path==='/capture/purchase/preview').length,1);
  assert.equal(ctx.document.querySelector('#editor').inert,false);
  assert.equal(ctx.document.querySelector('[data-field="paidAmount"]').value,'20.00');
 }finally{await ctx.close();}
});
test('only multiple rows offer allocation and block a mismatched sum, including after adding and removing rows',async()=>{
  const seed=singlePurchase();
  seed.draft.items[0].paidAmount='5.00';
  seed.draft.items.push({...seed.draft.items[0],sourceItemId:'line-2',sku:'222'});
  let payload;
  const ctx=setup(seed,async message=>{
    if(message.path==='/capture/options')return opts;
    if(message.path==='/capture/purchase/commit'){payload=message.body;throw new Error('stop after payload');}
    throw new Error('unexpected request');
  },undefined,message=>({draft:message.body,existingAssets:[],warnings:['请确认商品分摊金额，合计需等于页面实付（包含优惠、运费）','请核对退款']}));
  try {
    const doc=ctx.document;
    const button=text=>[...doc.querySelectorAll('button')].find(b=>b.textContent===text);
    const amounts=()=>[...doc.querySelectorAll('[data-field="paidAmount"]')].map(input=>input.value);
    await until(()=>!doc.querySelector('#commit').disabled);
    assert.deepEqual(amounts(),['5.00','5.00','10.01']);
    assert.match(doc.querySelector('#warnings').textContent,/分摊/);
    submit(ctx);
    assert.match(doc.querySelector('#messages').textContent,/合计/);
    assert.equal(payload,undefined);
    button('分摊订单实付到各商品行').click();
    assert.deepEqual(amounts(),['5.01','5.00','10.01']);
    button('移除此行').click();
    assert.deepEqual(amounts(),['10.01']);
    assert.doesNotMatch(doc.body.textContent,/本行实付|分摊/);
    assert.match(doc.querySelector('#warnings').textContent,/请核对退款/);
    change(ctx,'#editor > :last-child [data-field="paidAmount"]','14.56');
    button('添加商品行').click();
    assert.deepEqual(amounts(),['14.56','','14.56']);
    assert(button('分摊订单实付到各商品行'));
    [...doc.querySelectorAll('button')].filter(b=>b.textContent==='移除此行')[1].click();
    submit(ctx);
    await until(()=>payload);
    assert.equal(payload.order.items.length,1);
    assert.equal(payload.order.items[0].sourceItemId,'line-2');
    assert.equal(payload.order.items[0].paidAmount,'14.56');
    assert.equal(payload.order.paidAmount,'14.56');
  }finally{await ctx.close();}
});
test('account scope change prevents requests and editing old private drafts',async()=>{
 const ctx=setup({...purchase,scope:'old-account'},async()=>{throw new Error('must not be called');});
 try{await until(()=>ctx.document.querySelector('#messages').textContent.includes('连接账号或服务已变化'));assert.equal(ctx.calls.filter(c=>c.type==='CAPTURE_API').length,0);assert.equal(ctx.document.querySelector('form').hidden,true);}finally{await ctx.close();}
});
test('version-conflict re-preview preserves other-client edits and sends only local dirty fields',async()=>{
 let previews=0;const commits=[];
 const seed={kind:'douban',scope:'test',warnings:[],draft:{url:'https://book.douban.com/subject/1234567/',metadata:{title:'来源图书',type:1}}};
 const ctx=setup(seed,async message=>{
  if(message.path==='/capture/douban/preview'){previews++;return {draft:message.body.metadata,existing:{id:'9007199254740993123',version:`v${previews}`,fields:{title:'已有图书',type:1,currentProgress:previews===1?10:20,totalProgress:100,status:'in_progress',remark:previews===1?'旧备注':'其他客户端的新备注'}},warnings:[]};}
  if(message.path==='/capture/douban/commit'){commits.push(message.body);if(commits.length===1)throw new Error('版本冲突，请重新预览');return {id:'9007199254740993123',mediaType:'book',operation:'updated',version:'v3'};}
 });
 try{
  await until(()=>!ctx.document.querySelector('#commit').disabled);change(ctx,'[data-field="status"]','on_hold');submit(ctx);await until(()=>ctx.document.querySelector('#messages').textContent.includes('版本冲突'));
  ctx.document.querySelector('#preview').click();await until(()=>previews===2&&!ctx.document.querySelector('#commit').disabled);
  assert.equal(ctx.document.querySelector('[data-field="remark"]').value,'其他客户端的新备注');assert.equal(ctx.document.querySelector('[data-field="currentProgress"]').value,'20');assert.equal(ctx.document.querySelector('[data-field="status"]').value,'on_hold');
  submit(ctx);await until(()=>commits.length===2);assert.equal(commits[1].version,'v2');assert.deepEqual(structuredClone(commits[1].fields),{status:'on_hold'});
 }finally{await ctx.close();}
});
test('Douban empty optional text sends null and progress resets to zero',async()=>{
 let commit;
 const seed={kind:'douban',scope:'test',warnings:[],draft:{url:'https://book.douban.com/subject/1234567/',metadata:{title:'来源图书',type:1}}};
 const ctx=setup(seed,async message=>{
  if(message.path.endsWith('/preview'))return {draft:message.body.metadata,existing:{id:'12',version:'v1',fields:{title:'书名',type:1,totalProgress:100,currentProgress:5,remark:'旧备注'}}};
  commit=message.body;return {id:'12',operation:'updated',mediaType:'book'};
 });
 try{
  await until(()=>!ctx.document.querySelector('#commit').disabled);
  change(ctx,'[data-field="remark"]','');change(ctx,'[data-field="currentProgress"]','');
  submit(ctx);await until(()=>commit);
  assert.deepEqual(structuredClone(commit.fields),{remark:null,currentProgress:0});
 }finally{await ctx.close();}
});
test('switching Douban subject opens isolated editor, never carries old existingId or notes',async()=>{
 const commits=[];
 const seed={kind:'douban',scope:'test',sourceKey:'book.douban.com:1234567',warnings:[],draft:{url:'https://book.douban.com/subject/1234567/',metadata:{title:'旧图书',type:1}}};
 const ctx=setup(seed,async message=>{
  if(message.path==='/capture/douban/preview')return message.body.url.includes('1234567')?{draft:message.body.metadata,existing:{id:'9007199254740993123',version:'v1',fields:{title:'旧图书',type:1,currentProgress:10,totalProgress:100,status:'in_progress',remark:'旧条目备注'}},warnings:[]}:{draft:{title:'新图书',type:1,status:'not_started',currentProgress:0,totalProgress:200},existing:null,warnings:[]};
  if(message.path==='/capture/douban/commit'){commits.push(message.body);return {id:'9007199254740993124',mediaType:'book',operation:'created',version:'v1'};}
 });
 try{
  await until(()=>!ctx.document.querySelector('#commit').disabled);change(ctx,'[data-field="url"]','https://book.douban.com/subject/7654321/');ctx.document.querySelector('#preview').click();await until(()=>ctx.document.querySelector('[data-field="title"]')?.value==='新图书'&&!ctx.document.querySelector('#commit').disabled);
  assert.equal(new URLSearchParams(ctx.w.location.hash.slice(1)).get('source'),'https://book.douban.com/subject/7654321/');assert.deepEqual(ctx.store,{});assert.equal(ctx.document.querySelector('[data-field="remark"]').value,'');
  submit(ctx);await until(()=>commits.length);assert.equal(commits[0].existingId,undefined);assert.equal(commits[0].action,'create');assert.equal(commits[0].url,'https://book.douban.com/subject/7654321/');
 }finally{await ctx.close();}
});
test('every unit uses the chosen entry by default and can be skipped and restored without losing edits',async()=>{
 const commits=[];
 const ctx=setup(purchase,async message=>{
  if(message.type==='CAPTURE_ASSET_GET')return {id:message.id,name:'测试物品'};
  if(message.path==='/capture/options')return opts;
  if(message.path.endsWith('/preview'))return {draft:message.body,warnings:[]};
  commits.push(message.body);return {assets:message.body.assets.map((a,i)=>({sourceItemId:a.sourceItemId,unitIndex:a.unitIndex,kind:a.kind,id:String(100+i)})),operation:'created'};
 });
 try{
  await until(()=>ctx.document.querySelector('[data-field="shopName"]'));
  assert.equal(ctx.document.querySelector('[data-field="sourceItemId"]'),null);assert.equal(ctx.document.querySelector('[data-field="mode"]'),null);
  assert.equal(ctx.document.querySelector('[data-field="sku"], [data-field="productLink"]'),null);
  assert(!ctx.document.querySelector('#editor').textContent.includes('商品 ID'));
  await until(()=>!ctx.document.querySelector('#commit').disabled);
  assert.equal(ctx.calls.find(call=>call.path==='/capture/purchase/preview').body.items[0].sku,purchase.draft.items[0].sku);
  const doc = ctx.document;
  const toggles = () => doc.querySelectorAll('.asset .quiet');
  assert.equal(doc.querySelector('[data-field="choice"]'),null);
  assert.equal(doc.querySelector('#save-hint').textContent,'本次加入设备 2 件');
  assert.deepEqual([...doc.querySelectorAll('[data-field="name"]')].map(n=>n.value),['测试物品','测试物品']);
  change(ctx,'[data-field="name"]','独立命名');
  change(ctx,'[data-field="title"]','修正商品名');
  toggles()[0].click();
  assert.equal(toggles()[0].textContent,'加入本件');
  assert.equal(doc.querySelector('#save-hint').textContent,'本次加入设备 1 件');
  toggles()[1].click();
  assert.equal(doc.querySelector('#commit').disabled,true);
  assert.equal(doc.querySelector('[data-field="name"]'),null);
  submit(ctx);assert.match(doc.querySelector('#messages').textContent,/至少保留一件/);assert.equal(commits.length,0);
  toggles()[0].click();
  toggles()[1].click();
  assert.equal(doc.querySelector('#commit').disabled,false);
  submit(ctx);await until(()=>commits.length);
  assert.deepEqual(Array.from(commits[0].assets,a=>[a.unitIndex,a.kind,a.fields.name]),[[1,'device','独立命名'],[2,'device','修正商品名']]);
  assert.equal(commits[0].order.items[0].sku,purchase.draft.items[0].sku);
 }finally{await ctx.close();}
});
test('missing product identifiers can be supplied by a product link without submitting the URL',async()=>{
 const seed=singlePurchase();delete seed.draft.items[0].sku;
 let commit;
 const ctx=setup(seed,async message=>{
  if(message.path==='/capture/options')return opts;
  if(message.type==='CAPTURE_ASSET_GET')return {id:message.id,name:'测试物品'};
  commit=message.body;return {operation:'created',assets:[{kind:'device',id:'1001',sourceItemId:'line-1',unitIndex:1}]};
 });
 try{
  await until(()=>ctx.document.querySelector('[data-field="productLink"]')&&!ctx.document.querySelector('#commit').disabled);
  assert.equal(ctx.document.querySelector('[data-field="sku"]'),null);
  change(ctx,'[data-field="productLink"]','https://item.taobao.com/item.htm?id=123');
  submit(ctx);assert.equal(commit,undefined);assert.match(ctx.document.querySelector('#messages').textContent,/京东商品详情页链接/);
  change(ctx,'[data-field="productLink"]','https://item.jd.com/9007199254740993123.html?tracking=example');
  submit(ctx);await until(()=>commit);
  assert.equal(commit.order.items[0].sku,'9007199254740993123');
  assert.equal(commit.order.items[0].productLink,undefined);
  assert(!JSON.stringify(commit).includes('tracking=example'));
 }finally{await ctx.close();}
});
test('manual items and quantity changes inherit the wardrobe entry and preserve individual edits', async () => {
  const seed = singlePurchase('wardrobe');
  seed.draft.items = [];
  let payload;
  const ctx = setup(seed, async message => {
    if (message.path === '/capture/options') return opts;
    if (message.path === '/capture/purchase/commit') {
      payload = message.body;
      throw new Error('stop after payload');
    }
    throw new Error('unexpected request');
  });
  try {
    const doc = ctx.document;
    await until(() => !doc.querySelector('#commit').disabled);
    [...doc.querySelectorAll('button')].find(button => button.textContent === '添加商品行').click();
    change(ctx,'[data-field="productLink"]','https://item.jd.com/12345678.html');
    change(ctx,'[data-field="title"]','外套');
    change(ctx,'.asset [data-field="name"]','蓝色外套');
    change(ctx,'[data-field="quantity"]','3');
    // Typing through the custom name must not switch that unit back to auto-fill.
    change(ctx,'[data-field="title"]','蓝色外套');
    change(ctx,'[data-field="title"]','蓝色外套加厚款');
    change(ctx,'[data-field="quantity"]','2');
    assert.equal(doc.querySelector('[data-field="choice"], [data-field="type"]'),null);
    assert.equal(doc.querySelectorAll('.category-trigger').length,2);
    assert.equal(doc.querySelector('#save-hint').textContent,'本次加入衣橱 2 件');
    assert.deepEqual([...doc.querySelectorAll('.asset [data-field="name"]')].map(n=>n.value),['蓝色外套','蓝色外套加厚款']);
    assert.deepEqual([...doc.querySelectorAll('#editor h2')].map(h => h.textContent), ['商品 1', '购买信息']);
    assert.equal(doc.querySelector('#editor > :first-child [data-field="paidAmount"]'),null);
    submit(ctx);
    await until(() => payload);
    assert.equal(payload.order.items[0].paidAmount,'10.01');
    assert.deepEqual(Array.from(payload.assets, a=>[a.kind,a.unitIndex,a.fields.name]),[
      ['wardrobe',1,'蓝色外套'],['wardrobe',2,'蓝色外套加厚款']
    ]);
  } finally { await ctx.close(); }
});

test('a missing purchase destination never defaults to the wrong editor', async () => {
  const ctx = setup({...purchase, assetKind:undefined}, async () => { throw new Error('unexpected request'); });
  try {
    await until(() => ctx.document.querySelector('#capture-form').hidden);
    assert.match(ctx.document.querySelector('#messages').textContent,/录入入口无效/);
    assert.deepEqual(ctx.calls.map(m=>m.type),['CAPTURE_CONFIG_GET','CAPTURE_TAKE']);
  } finally { await ctx.close(); }
});
test('expired uncertain purchase request is not sent again automatically or manually',async()=>{
 const C=require('../capture/core');const seed=structuredClone(purchase);
 seed.captureVersion=2;seed.preview={draft:seed.draft,warnings:[]};seed.previewFingerprint=C.stableJSON(seed.draft);seed.amountConfirmed=true;seed.assetDrafts=[[{fields:{name:'测试物品'}},{skipped:true,fields:{name:'测试物品'}}]];seed.uncertain=true;
 const order=structuredClone(seed.draft);const payload={order,amountConfirmed:true,assets:[{sourceItemId:'line-1',unitIndex:1,kind:'device',fields:{name:'测试物品'}}]};
 seed.submission={fingerprint:C.stableJSON(payload),key:'old-key',startedAt:Date.now()-86400001};
 const ctx=setup(seed,async message=>{if(message.type==='CAPTURE_ASSET_GET')return {id:message.id,name:'测试物品'};
  if(message.path==='/capture/options')return opts;throw new Error('No writes expected');});
 try{await until(()=>ctx.document.querySelector('[data-field="shopName"]'));submit(ctx);await until(()=>ctx.document.querySelector('#messages').textContent.includes('24 小时'));assert.equal(ctx.calls.filter(c=>c.path?.endsWith('/commit')).length,0);}finally{await ctx.close();}
});
test('missing order ID requires recapture without a manual override or write', async () => {
  const seed = singlePurchase('wardrobe');
  delete seed.draft.orderNo;
  seed.draft.sourceUrl = 'https://details.jd.com/normal/item.action';
  const ctx = setup(seed, async () => opts);
  try {
    const doc = ctx.document;
    await until(() => doc.querySelector('#messages').textContent.includes('订单 ID'));
    assert.match(doc.querySelector('#messages').textContent, /重新采集/);
    assert.equal(doc.querySelector('[data-field="orderNo"]'), null);
    assert.equal(doc.querySelector('#commit').disabled, true);
    submit(ctx);
    assert(!ctx.calls.some(call => call.path?.includes('/purchase/') || call.type === 'CAPTURE_UPLOAD'));
  } finally { await ctx.close(); }
});

test('order ID appears only as copyable text and retains the original string for lookup and save',async()=>{
 const seed=singlePurchase('wardrobe');seed.draft.orderNo='900719925474099399999';seed.draft.items[0].sourceItemId='';let payload;
 const ctx=setup(seed,async message=>{
  if(message.type==='CAPTURE_ASSET_GET')return {id:message.id,name:'测试物品'};
  if(message.path==='/capture/options')return opts;
  if(message.path.endsWith('/preview'))return {draft:message.body,warnings:[]};
  payload=message.body;return {assets:[{sourceItemId:message.body.assets[0].sourceItemId,unitIndex:1,kind:'wardrobe',id:'9007199254740993555'}],operation:'created',retryStatus:'unconfirmed',warnings:['记录已保存，但重试结果缓存未确认；勿重新创建']};
 });
 try{
  await until(()=>!ctx.document.querySelector('#commit').disabled);
  const editor = ctx.document.querySelector('#editor');
  assert.equal(editor.querySelector('[data-field="orderNo"]'),null);
  assert.equal(editor.lastElementChild.querySelector('.order-id').textContent,seed.draft.orderNo);
  assert.equal(editor.textContent.split(seed.draft.orderNo).length,2);
  assert.equal(ctx.calls.find(call=>call.path==='/capture/purchase/preview').body.orderNo,seed.draft.orderNo);
  change(ctx,'[data-field="shopName"]','新店铺');
  submit(ctx);await until(()=>ctx.document.querySelector('#result').textContent.includes('勿重新创建'));
  assert.equal(payload.order.shopName,'新店铺');
  assert.equal(payload.order.orderNo,'900719925474099399999');assert.match(payload.assets[0].sourceItemId,/^sku:/);assert.equal(ctx.document.querySelector('#commit').disabled,true);
 }finally{await ctx.close();}
});

test('JD gallery previews without changes and saves only the final cover',async()=>{
 const seed=singlePurchase();seed.draft.items[0].sku='9007199254740993123';seed.draft.items[0].imageUrl='https://img10.360buyimg.com/n5/s54x54_jfs/order.jpg';
 const galleryUrl='https://img10.360buyimg.com/n1/jfs/product.jpg';let releaseImages;const commits=[];
 const ctx=setup(seed,async message=>{
  if(message.type==='CAPTURE_ASSET_GET')return {id:message.id,name:'测试物品'};
  if(message.path==='/capture/options')return opts;
  if(message.type==='CAPTURE_JD_IMAGES'){await new Promise(resolve=>releaseImages=resolve);return {images:[galleryUrl,'https://evil.invalid/x.jpg']};}
  if(message.type==='CAPTURE_UPLOAD'){assert.equal(message.url,galleryUrl);assert.equal(message.bizType,'device');return {id:'11111111-1111-4111-8111-111111111111'};}
  commits.push(message.body);return {assets:[{kind:'device',id:'1001'}],operation:'created'};
 });
 const origins=[];
 ctx.w.chrome.permissions.request=async permission=>{origins.push(...permission.origins);return true;};ctx.w.chrome.permissions.contains=async()=>true;
 const button=text=>[...ctx.document.querySelectorAll('button')].find(node=>node.textContent===text);
 try{
  await until(()=>!ctx.document.querySelector('#commit').disabled);
  await until(()=>releaseImages);
  assert.equal(button('选择商品封面'),undefined);assert.equal(button('使用订单图片'),undefined);
  assert.equal(ctx.document.querySelector('.cover-gallery button').getAttribute('aria-label'),'使用订单图');
  assert.equal(ctx.document.querySelector('#commit').disabled,false);assert.match(ctx.document.querySelector('.image-control').textContent,/正在读取/);
  releaseImages();await until(()=>ctx.document.querySelectorAll('.cover-gallery button[data-url]').length===2);
  assert.equal(ctx.document.querySelectorAll('.cover-zoom').length,2);
  ctx.document.querySelector('[aria-label="使用订单图"]').click();
  assert.equal(ctx.document.querySelector('[aria-label="使用订单图"]').getAttribute('aria-pressed'),'true');
  ctx.document.querySelector('[aria-label="使用商品图 1"]').click();await until(()=>ctx.document.querySelector('[aria-label="使用商品图 1"]').getAttribute('aria-pressed')==='true');
  assert.equal(ctx.document.querySelector('[aria-label="使用订单图"]').getAttribute('aria-pressed'),'false');
  // jsdom does not implement native dialog opening and closing.
  ctx.w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  ctx.w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new ctx.w.Event('close'));};
  ctx.document.querySelector('[aria-label="查看大图（商品图 1）"]').click();
  const viewer=ctx.document.querySelector('dialog[open]');
  assert.equal(viewer.querySelector('img').src,galleryUrl);
  viewer.dispatchEvent(new ctx.w.KeyboardEvent('keydown',{key:'ArrowLeft'}));
  assert.equal(viewer.querySelector('img').src,'https://img10.360buyimg.com/n1/jfs/order.jpg');
  viewer.querySelector('img').dispatchEvent(new ctx.w.Event('error'));
  assert.equal(viewer.querySelector('img').src,seed.draft.items[0].imageUrl);
  viewer.querySelector('[aria-label="下一张"]').click();
  assert.equal(viewer.querySelector('img').src,galleryUrl);
  viewer.querySelector('img').click();
  assert.equal(viewer.open,true);
  viewer.querySelector('.cover-stage').click();
  assert.equal(ctx.document.querySelector('dialog'),null);
  ctx.document.querySelector('[aria-label="查看大图（订单图）"]').click();
  ctx.document.querySelector('dialog').click();
  assert.equal(ctx.document.querySelector('dialog'),null);
  assert.deepEqual(origins,[]);
  assert(!ctx.document.querySelector('.image-control').textContent.includes('上传'));
  assert.equal(ctx.calls.filter(call=>call.type==='CAPTURE_UPLOAD').length,0);
  assert.equal(ctx.document.querySelector('[aria-label="使用商品图 1"]').getAttribute('aria-pressed'),'true');
  submit(ctx);await until(()=>commits.length);
  assert.deepEqual(origins,['https://img10.360buyimg.com/*']);
  assert.equal(ctx.calls.filter(call=>call.type==='CAPTURE_UPLOAD').length,1);
  assert.equal(commits[0].assets[0].fields.fileId,'11111111-1111-4111-8111-111111111111');
  assert.equal(commits[0].assets[0].fields.coverUrl,undefined);assert.equal(commits[0].order.items[0].imageUrl,seed.draft.items[0].imageUrl);
  assert.equal(ctx.calls.filter(call=>call.path==='/capture/purchase/preview').length,1);
 }finally{await ctx.close();}
});

test('JD image permission denial and read failure allow retry and saving without a cover',async()=>{
 const seed=singlePurchase();seed.draft.items[0].sku='123456';seed.draft.items[0].imageUrl='https://img10.360buyimg.com/order.jpg';let attempts=0;
 const ctx=setup(seed,async message=>{
  if(message.type==='CAPTURE_ASSET_GET')return {id:message.id,name:'测试物品'};
  if(message.path==='/capture/options')return opts;
  if(message.type==='CAPTURE_JD_IMAGES'){attempts++;throw new Error('未读取到商品主图，请打开商品页后重试');}
  return {assets:[{kind:'device',id:'1001'}],operation:'created'};
 });
 const button=text=>[...ctx.document.querySelectorAll('button')].find(node=>node.textContent===text);
 try{
  await until(()=>!ctx.document.querySelector('#commit').disabled);
  await until(()=>button('允许读取商品图片')&&!button('允许读取商品图片').hidden);
  button('允许读取商品图片').click();await until(()=>!button('允许读取商品图片').disabled);
  assert.equal(attempts,0);assert.equal(ctx.document.querySelector('#commit').disabled,false);
  ctx.w.chrome.permissions.request=async()=>true;button('允许读取商品图片').click();await until(()=>ctx.document.querySelector('.image-control').textContent.includes('未读取到'));
  assert.equal(attempts,1);assert.equal(button('重试读取商品图片').disabled,false);
  ctx.document.querySelector('[aria-label="使用订单图"]').click();
  button('无图保存').click();submit(ctx);await until(()=>!ctx.document.querySelector('#result').hidden);
  assert(!ctx.calls.some(call=>call.type==='CAPTURE_UPLOAD'));
 }finally{await ctx.close();}
});


test('a local cover waits for validation and reuses its file ID on save retry',async()=>{
 const commits=[];
 const ctx=setup(singlePurchase('wardrobe'),async message=>{
  if(message.path==='/capture/options')return opts;
  if(message.type==='CAPTURE_UPLOAD')return {id:'local-cover'};
  if(message.type==='CAPTURE_ASSET_GET')return {id:message.id,name:'测试物品',fileId:'local-cover'};
  commits.push(message.body);
  if(commits.length===1)throw new Error('模拟网络超时');
  return {assets:[{kind:'wardrobe',id:'1001',sourceItemId:'line-1',unitIndex:1}],operation:'created'};
 });
 try{
  await until(()=>!ctx.document.querySelector('#commit').disabled);
  const local=ctx.document.querySelector('[aria-label="选择本地图片"]');
  Object.defineProperty(local,'files',{value:[new ctx.w.File(['test'],'cover.png',{type:'image/png'})]});
  local.dispatchEvent(new ctx.w.Event('change'));
  assert.match(ctx.document.querySelector('.image-control').textContent,/cover.png/);
  change(ctx,'[data-field="paidAmount"]','1.001');submit(ctx);
  assert.match(ctx.document.querySelector('#messages').textContent,/金额/);
  assert(!ctx.calls.some(call=>call.type==='CAPTURE_UPLOAD'));
  change(ctx,'[data-field="paidAmount"]','10.01');submit(ctx);submit(ctx);
  await until(()=>ctx.document.querySelector('#messages').textContent.includes('模拟网络超时'));
  submit(ctx);await until(()=>commits.length===2);
  const uploads=ctx.calls.filter(call=>call.type==='CAPTURE_UPLOAD');
  assert.equal(uploads.length,1);assert.equal(uploads[0].bizType,'wardrobe_item');
  assert.match(uploads[0].dataUrl,/^data:image\/png;base64,/);
  assert.equal(commits[0].assets[0].fields.fileId,'local-cover');
  assert.deepEqual(commits[0],commits[1]);
 }finally{await ctx.close();}
});

test('Douban cover selection survives re-preview and only uploads on save',async()=>{
 const url='https://img1.doubanio.com/cover.jpg';
 const seed={kind:'douban',scope:'test',warnings:[],draft:{url:'https://book.douban.com/subject/1234567/',metadata:{title:'测试书籍',type:1,coverImgUrl:url}}};
 let commit;
 const ctx=setup(seed,async message=>{
  if(message.path==='/capture/douban/preview')return {draft:{...message.body.metadata,mediaType:'book'},warnings:[]};
  if(message.type==='CAPTURE_UPLOAD')return {id:'book-cover'};
  commit=message.body;return {id:'123',operation:'created',mediaType:'book'};
 });
 ctx.w.chrome.permissions.request=async()=>true;
 try{
  await until(()=>!ctx.document.querySelector('#commit').disabled);
  ctx.document.querySelector('.image-buttons button').click();
  ctx.document.querySelector('#preview').click();await until(()=>!ctx.document.querySelector('#commit').disabled);
  assert(!ctx.calls.some(call=>call.type==='CAPTURE_UPLOAD'));
  submit(ctx);await until(()=>commit);
  assert.equal(ctx.calls.find(call=>call.type==='CAPTURE_UPLOAD').bizType,'read');
  assert.equal(commit.fields.fileId,'book-cover');
 }finally{await ctx.close();}
});

test('same SKU automatically shares one gallery request across units and rerenders',async()=>{
 const seed=structuredClone(purchase);seed.draft.items[0].sku='123456';seed.draft.items[0].imageUrl='https://img10.360buyimg.com/order.jpg';
 let release,requests=0,permissionPrompts=0;
 const ctx=setup(seed,async message=>{
  if(message.type==='CAPTURE_ASSET_GET')return {id:message.id,name:'测试物品'};
  if(message.path==='/capture/options')return opts;
  if(message.type==='CAPTURE_JD_IMAGES'){requests++;await new Promise(resolve=>release=resolve);return {images:['https://img10.360buyimg.com/product.jpg']};}
 });
 ctx.w.chrome.permissions.contains=async()=>true;ctx.w.chrome.permissions.request=async()=>{permissionPrompts++;return true;};
 try{
  await until(()=>release);assert.equal(requests,1);
  assert.equal(ctx.document.querySelectorAll('[aria-label="使用订单图"]').length,2);
  release();await until(()=>ctx.document.querySelectorAll('[aria-label="使用商品图 1"]').length===2);
  assert.equal(requests,1);assert.equal(permissionPrompts,0);
 }finally{await ctx.close();}
});

function savedPurchaseSeed() {
 const seed=structuredClone(purchase);
 seed.result={operation:'created',assets:[{id:'9007199254740993123',kind:'device',sourceItemId:'line-1',unitIndex:1}]};
 seed.assetDrafts=[[{fields:{name:'old draft name',fileId:'old-cover'}}]];
 return seed;
}
test('saved purchase automatically edits current asset fields and cover using update, never purchase commit',async()=>{
 const seed=savedPurchaseSeed();seed.draft.items[0].imageUrl='https://img10.360buyimg.com/n1/jfs/order.jpg';
 let current={id:'9007199254740993123',name:'current server name',type:'t1',status:'1',remark:'server remark',fileId:'old-cover'},writes=0;
 const ctx=setup(seed,async message=>{
  if(message.path==='/capture/options')return {deviceTypes:[{id:'t1',name:'家电'},{id:'t2',name:'其他'}],deviceStatuses:[{id:'1',name:'使用中'},{id:'4',name:'吃灰中'}]};
  if(message.type==='CAPTURE_ASSET_GET')return current;
  if(message.type==='CAPTURE_UPLOAD')return {id:'new-cover'};
  assert.equal(message.type,'CAPTURE_ASSET_UPDATE');assert.equal(message.id,'9007199254740993123');assert.equal(message.draftId,undefined);
  assert.deepEqual(structuredClone(message.changes),{name:'edited name',status:'4',fileId:'new-cover'});assert.equal(message.base.remark,'server remark');writes++;current={...current,...message.changes};return current;
 });ctx.w.chrome.permissions.request=async()=>true;
 try{
  await until(()=>!ctx.document.querySelector('#edit-saved').hidden);
  await until(()=>ctx.document.querySelector('[data-field="name"]')?.value==='current server name'&&!ctx.document.querySelector('#editor').inert);
  assert.equal(ctx.document.querySelector('[data-field="choice"]'),null);assert.equal(ctx.document.querySelector('[data-field="paidAmount"]'),null);assert.equal(ctx.document.querySelector('#commit').disabled,true);
  ctx.document.querySelector('[aria-label="使用订单图"]').click();
  assert.equal(ctx.document.querySelector('#commit').disabled,false);
  assert(!ctx.calls.some(call=>call.type==='CAPTURE_UPLOAD'));
  change(ctx,'[data-field="name"]','edited name');change(ctx,'[data-field="status"]','4');
  await until(()=>!ctx.document.querySelector('#commit').disabled);
  assert.equal(ctx.document.querySelector('#commit').textContent,'保存修改');submit(ctx);submit(ctx);
  await until(()=>ctx.document.querySelector('#messages').textContent.includes('已更新 1 件'));assert.equal(writes,1);assert.equal(new URLSearchParams(ctx.w.location.hash.slice(1)).get('asset'),'device:9007199254740993123');assert.deepEqual(ctx.store,{});
  assert.equal(ctx.document.querySelector('#editor').inert,false);assert.equal(ctx.document.querySelector('#commit').disabled,true);assert(!ctx.calls.some(c=>c.path?.endsWith('/commit')));
 }finally{await ctx.close();}
});
test('saved multi-asset partial failure retains only failed edits for retry within the page',async()=>{
 const seed=savedPurchaseSeed();seed.result.assets.push({id:'9007199254740993124',kind:'wardrobe',sourceItemId:'line-1',unitIndex:2});
 let fail=true;const writes=[];
 const ctx=setup(seed,async message=>{
  if(message.path==='/capture/options')return opts;
  if(message.type==='CAPTURE_ASSET_GET')return {id:message.id,name:message.kind};
  assert.equal(message.type,'CAPTURE_ASSET_UPDATE');writes.push(message.id);
  if(message.kind==='wardrobe'&&fail)throw new Error('模拟更新超时');
  return {id:message.id,...message.changes};
 });
 try{
  await until(()=>!ctx.document.querySelector('#edit-saved').hidden);
  await until(()=>ctx.document.querySelectorAll('[data-field="name"]').length===2&&!ctx.document.querySelector('#editor').inert&&ctx.document.querySelector('#commit').textContent==='保存修改');
  const names=ctx.document.querySelectorAll('[data-field="name"]');for(const input of names){input.value+=' edited';input.dispatchEvent(new ctx.w.Event('input'));}
  submit(ctx);await until(()=>ctx.document.querySelector('#messages').textContent.includes('模拟更新超时'));
  assert.equal(ctx.document.querySelectorAll('[data-field="name"]')[1].value,'wardrobe edited');assert.deepEqual(ctx.store,{});
  fail=false;submit(ctx);await until(()=>ctx.document.querySelector('#messages').textContent==='已更新 1 件物品。');
  assert.deepEqual(writes,['9007199254740993123','9007199254740993124','9007199254740993124']);assert(!ctx.calls.some(c=>c.path?.endsWith('/commit')));
 }finally{await ctx.close();}
});

test('newly created purchase immediately enters editable original asset without a separate edit click',async()=>{
 let creates=0,reads=0;
 const ctx=setup(singlePurchase(),async message=>{
  if(message.path==='/capture/options')return opts;
  if(message.type==='CAPTURE_ASSET_GET'){reads++;return {id:message.id,name:'saved server name',status:'1'};}
  assert.equal(message.path,'/capture/purchase/commit');creates++;
  return {operation:'created',assets:[{kind:'device',id:'9007199254740993123',sourceItemId:'line-1',unitIndex:1}]};
 });
 try{
  await until(()=>!ctx.document.querySelector('#commit').disabled);submit(ctx);
  await until(()=>ctx.document.querySelector('[data-field="name"]')?.value==='saved server name'&&!ctx.document.querySelector('#editor').inert);
  assert.equal(reads,1);assert.equal(creates,1);assert.equal(ctx.document.querySelector('#commit').textContent,'保存修改');
  change(ctx,'[data-field="name"]','another name');assert.equal(ctx.document.querySelector('#commit').disabled,false);
 }finally{await ctx.close();}
});

test('saved asset read failure shows an explicit retry instead of a locked creation form',async()=>{
 let failure=true,reads=0;
 const ctx=setup(savedPurchaseSeed(),async message=>{
  if(message.path==='/capture/options')return opts;
  assert.equal(message.type,'CAPTURE_ASSET_GET');reads++;
  if(failure)throw new Error('模拟读取失败');return {id:message.id,name:'recovered'};
 });
 try{
  await until(()=>ctx.document.querySelector('#messages').textContent.includes('模拟读取失败')&&!ctx.document.querySelector('#edit-saved').disabled);
  assert.equal(ctx.document.querySelector('[data-field="choice"]'),null);assert.equal(ctx.document.querySelector('[data-field="name"]'),null);
  assert.equal(ctx.document.querySelector('#edit-saved').textContent,'重试读取物品');failure=false;ctx.document.querySelector('#edit-saved').click();
  await until(()=>ctx.document.querySelector('[data-field="name"]')?.value==='recovered'&&!ctx.document.querySelector('#editor').inert);assert.equal(reads,2);
 }finally{await ctx.close();}
});

test('refreshing a saved asset reads current server data and discards unsaved fields',async()=>{
 const url='https://extension.test/capture.html#scope=test&asset=device:9007199254740993123';
 let reads=0,current='server name';
 const handle=async message=>{if(message.path==='/capture/options')return opts;assert.equal(message.type,'CAPTURE_ASSET_GET');reads++;return {id:message.id,name:current};};
 const first=setup(null,handle,url);
 try{
  await until(()=>first.document.querySelector('[data-field="name"]')?.value==='server name');
  change(first,'[data-field="name"]','unsaved edit');assert.deepEqual(first.store,{});
  current='changed on server';
  const reopened=setup(null,handle,first.w.location.href);
  try{
   await until(()=>reopened.document.querySelector('[data-field="name"]')?.value==='changed on server');
   assert.equal(reads,2);assert.equal(reopened.document.querySelector('#result').hidden,true);
   assert.equal(reopened.document.querySelector('#editor a.asset-link').href,'https://aiolife.top/#/my-hub/device?id=9007199254740993123');
   assert.equal(reopened.document.querySelector('#discard'),null);
   assert.equal(reopened.calls.some(c=>c.type==='CAPTURE_TAKE'),false);
   assert(!reopened.w.location.href.includes('unsaved'));
  }finally{await reopened.close();}
 }finally{await first.close();}
});
test('pending submission route blocks automatic replay or creation after reload',async()=>{
 const ctx=setup(null,async()=>{throw new Error('No business request expected');},'https://extension.test/capture.html#scope=test&pending=1');
 try{await until(()=>ctx.document.querySelector('#messages').textContent.includes('上次提交结果尚未确认'));assert.equal(ctx.document.querySelector('form').hidden,true);assert.equal(ctx.calls.length,1);}finally{await ctx.close();}
});
test('old draft links do not read browser storage or display cached success',async()=>{
 const ctx=setup(null,async()=>{throw new Error('No business request expected');},`https://extension.test/capture.html?id=${id}`);
 try{await until(()=>ctx.document.querySelector('#messages').textContent.includes('重新采集'));assert.equal(ctx.document.querySelector('#result').hidden,true);assert.equal(ctx.document.querySelector('form').hidden,true);}finally{await ctx.close();}
});
test('editor detects stale background before consuming a transfer or reading business data',async()=>{
 const urls=[`https://extension.test/capture.html?id=${id}`,`https://extension.test/capture.html?transfer=${id}`,'https://extension.test/capture.html#scope=test&source=https%3A%2F%2Fmovie.douban.com%2Fsubject%2F1234567%2F','https://extension.test/capture.html#scope=test&asset=device:123'];
 for(const handoffProtocol of [undefined,'obsolete'])for(const url of urls){
  const ctx=setup(purchase,async()=>{throw new Error('No business request expected');},url,undefined,{handoffProtocol});
  try{
   await until(()=>ctx.document.querySelector('#messages').textContent.includes('chrome://extensions'));
   assert.match(ctx.document.querySelector('#messages').textContent,/重新加载 AIO Life.*来源页面重新采集/);
   assert.equal(ctx.document.querySelector('form').hidden,true);
   assert.deepEqual(ctx.calls.map(message=>message.type),['CAPTURE_CONFIG_GET']);
  }finally{await ctx.close();}
 }
});
test('saved asset route with changed account is rejected before fetching business data',async()=>{
 const ctx=setup(null,async()=>{throw new Error('No business request expected');},'https://extension.test/capture.html#scope=another-account&asset=device:123');
 try{await until(()=>ctx.document.querySelector('#messages').textContent.includes('连接账号或服务已变化'));assert.equal(ctx.calls.length,1);}finally{await ctx.close();}
});

test('Douban refreshed source route reads server fields without restoring local edits',async()=>{
 let previews=0;
 const ctx=setup(null,async message=>{
  assert.equal(message.path,'/capture/douban/preview');previews++;
  assert.equal(message.body.url,'https://book.douban.com/subject/1234567/');
  return {draft:{title:'book',type:1},existing:{id:'9007199254740993123',version:'v2',fields:{title:'latest server title',type:1,currentProgress:42,remark:'latest server note'}},warnings:[]};
 },'https://extension.test/capture.html#scope=test&source=https%3A%2F%2Fbook.douban.com%2Fsubject%2F1234567%2F');
 try{
  await until(()=>ctx.document.querySelector('[data-field="title"]')?.value==='latest server title');
  assert.equal(ctx.document.querySelector('[data-field="currentProgress"]').value,'42');assert.equal(previews,1);assert.deepEqual(ctx.store,{});
  assert.equal(ctx.calls.some(c=>c.type==='CAPTURE_TAKE'),false);
 }finally{await ctx.close();}
});
test('refreshing an unsaved purchase cannot restore the consumed capture or edited fields',async()=>{
 const first=setup(purchase,async()=>opts);
 try{
  await until(()=>first.document.querySelector('[data-field="shopName"]'));
  change(first,'[data-field="shopName"]','unsaved private shop');
  assert.equal(first.w.location.search,'');assert.equal(first.w.location.hash,'');
  const second=setup(null,async()=>{throw new Error('Must not restore');},first.w.location.href);
  try{
   await until(()=>second.document.querySelector('#messages').textContent.includes('重新采集'));
   assert(!second.document.body.textContent.includes('unsaved private shop'));assert.equal(second.document.querySelector('form').hidden,true);
  }finally{await second.close();}
 }finally{await first.close();}
});

test('recapturing an order discovers server assets and edits their current data without a create request',async()=>{
 const asset={kind:'device',id:'9007199254740993123',sourceItemId:'line-1',unitIndex:1};
 const ctx=setup(singlePurchase('wardrobe'),async message=>{
  if(message.path==='/capture/options')return opts;
  assert.equal(message.type,'CAPTURE_ASSET_GET');return {id:message.id,name:'server edited name'};
 },undefined, message=>{assert.equal(message.body.orderNo,purchase.draft.orderNo);return {existingAssets:[asset],warnings:[]};});
 try{
  await until(()=>ctx.document.querySelector('[data-field="name"]')?.value==='server edited name'&&!ctx.document.querySelector('#editor').inert);
  assert.equal(ctx.document.querySelector('#remaining-assets').hidden,true);
  assert.match(ctx.document.querySelector('#result').textContent,/未重复创建/);
  const link=ctx.document.querySelector('#result a');
  assert.equal(link.textContent,`设备 · ${asset.id}`);
  assert.equal(link.href,`https://aiolife.top/#/my-hub/device?id=${asset.id}`);
  assert.equal(link.target,'_blank');
  assert.equal(link.rel,'noopener noreferrer');
  assert.equal(ctx.document.querySelector('#editor a.asset-link').href,link.href);
  assert(!ctx.calls.some(c=>c.path?.endsWith('/commit')));assert.deepEqual(ctx.store,{});
 }finally{await ctx.close();}
});
test('partially collected order submits only remaining units and preserves the saved IDs',async()=>{
 const asset={kind:'device',id:'9007199254740993123',sourceItemId:'line-1',unitIndex:1};let commit;
 const ctx=setup({...purchase,assetKind:'wardrobe'},async message=>{
  if(message.path==='/capture/options')return opts;
  if(message.type==='CAPTURE_ASSET_GET')return {id:message.id,name:'server name'};
  assert.equal(message.path,'/capture/purchase/commit');commit=message.body;
  return {operation:'created',createdCount:1,existingCount:0,assets:[{kind:'wardrobe',id:'9007199254740993124',sourceItemId:'line-1',unitIndex:2}]};
 },undefined,()=>({existingAssets:[asset],warnings:[]}),{base:'http://127.0.0.1:5666/api'});
 try{
  await until(()=>ctx.document.querySelector('[data-field="name"]')&&!ctx.document.querySelector('#editor').inert);
  assert.equal(ctx.document.querySelector('[data-field="choice"]'), null);
  assert.equal(ctx.document.querySelectorAll('.category-trigger').length,1);
  assert.equal(ctx.document.querySelector('#save-hint').textContent,'本次加入衣橱 1 件');
  assert.equal(ctx.document.querySelector('#edit-saved').hidden,false);
  assert.equal(ctx.calls.some(c=>c.type==='CAPTURE_ASSET_GET'),false);
  assert.equal(ctx.document.querySelector('#editor a.asset-link').href,`http://127.0.0.1:5666/#/my-hub/device?id=${asset.id}`);
  submit(ctx);
  await until(()=>ctx.document.querySelectorAll('[data-field="name"]').length===2&&!ctx.document.querySelector('#editor').inert);
  assert.equal(commit.assets.length,2);assert.equal(commit.assets[0].existingId,asset.id);assert.equal(commit.assets[1].unitIndex,2);
  assert.deepEqual(Array.from(commit.assets,a=>a.kind),['device','wardrobe']);
  assert.deepEqual(new URLSearchParams(ctx.w.location.hash.slice(1)).getAll('asset'),['device:9007199254740993123','wardrobe:9007199254740993124']);
  assert.deepEqual([...ctx.document.querySelectorAll('#result a')].map(link=>link.href),[
   'http://127.0.0.1:5666/#/my-hub/device?id=9007199254740993123',
   'http://127.0.0.1:5666/#/wardrobe?id=9007199254740993124',
  ]);
 }finally{await ctx.close();}
});

test('source lookup keeps creation disabled until the server responds',async()=>{
 let release;
 const ctx=setup(purchase,async message=>{if(message.path==='/capture/options')return opts;throw new Error('Unexpected write');},undefined,()=>new Promise(resolve=>release=resolve));
 try{
  await until(()=>release);
  assert.equal(ctx.document.querySelector('#commit').disabled,true);
  assert.equal(ctx.document.querySelector('#editor').inert,true);
  submit(ctx);assert(!ctx.calls.some(c=>c.path?.endsWith('/commit')));
  release({existingAssets:[],warnings:[]});
  await until(()=>!ctx.document.querySelector('#editor').inert);
 }finally{await ctx.close();}
});

test('empty Taobao orders skip preview and accept manual mobile links and gallery pictures', async () => {
  const seed = structuredClone(purchase);
  Object.assign(seed.draft, {platform:'taobao',sourceUrl:'https://trade.tmall.com/detail/orderDetail.htm',items:[]});
  const image = 'https://img.alicdn.com/example.jpg';
  const ctx = setup(seed, async message => {
    if (message.path === '/capture/options') return opts;
    if (message.type === 'CAPTURE_TAOBAO_IMAGES') return {images:[image]};
    throw new Error('unexpected call');
  });
  try {
    await until(() => ctx.calls.some(m => m.path === '/capture/options') && !ctx.document.querySelector('#commit').disabled);
    assert(!ctx.calls.some(m => m.path?.endsWith('/preview')));
    assert.equal(ctx.document.querySelector('#messages').textContent,'');
    [...ctx.document.querySelectorAll('button')].find(btn => btn.textContent === '添加商品行').click();
    change(ctx,'[data-field="productLink"]','https://a.m.taobao.com/i123.htm?mi_id=PRIVATE');
    ctx.document.querySelector('[data-field="productLink"]').dispatchEvent(new ctx.w.Event('change', {bubbles:true}));
    change(ctx,'[data-field="title"]','测试');
    assert.equal(ctx.document.querySelector('[data-field="name"]').value,'测试');
    assert.equal(ctx.document.querySelector('[data-field="choice"]'),null);
    const allow = () => [...ctx.document.querySelectorAll('button')].find(btn => btn.textContent === '允许读取商品图片' && !btn.hidden);
    await until(allow);
    ctx.w.chrome.permissions.request = async permission => {
      assert.deepEqual([...permission.origins],['https://item.taobao.com/*','https://detail.tmall.com/*']);
      return true;
    };
    allow().click();
    await until(() => ctx.document.querySelector('.cover-gallery [data-url]'));
    assert.equal(ctx.calls.find(m => m.type === 'CAPTURE_TAOBAO_IMAGES').sku,'123');
    assert.equal(ctx.document.querySelector('.cover-gallery [data-url]').dataset.url,image);
    assert.equal(ctx.calls.some(m => m.type === 'CAPTURE_UPLOAD'),false);
  } finally { await ctx.close(); }
});

for (const kind of ['device','wardrobe','household']) test('Tmall direct product saves one ' + kind + ' with only the chosen cover', async () => {
  const seed = {kind:'purchase',assetKind:kind,scope:'test',product:{price:'99.00',images:['https://img.alicdn.com/a.jpg','https://img.alicdn.com/b.jpg'],
    fields:{color:'蓝色',size:'L',brand:'测试'}},draft:{platform:'taobao',sourceUrl:'https://detail.tmall.com/item.htm?id=123',
    orderStatus:'unknown',items:[{sku:'123',quantity:1,sourceItemId:'product:123',title:'样品',spec:'蓝色;L'}]}};
  let commit;
  const ctx = setup(seed, async message => {
    if (message.path === '/capture/options') return {...opts,taobaoProductCapture:true,householdCapture:true,householdTypes:[]};
    if (message.type === 'CAPTURE_ASSET_GET') return {id:message.id,name:'样品'};
    if (message.type === 'CAPTURE_UPLOAD') return {id:'11111111-1111-4111-8111-111111111111'};
    if (message.path === '/capture/purchase/commit') {
      commit = message.body;
      return {operation:'created',assets:[{kind,id:'999',sourceItemId:'product:123',unitIndex:1}]};
    }
    throw new Error('unexpected call');
  });
  ctx.w.chrome.permissions.request = async () => true;
  try {
    await until(() => !ctx.document.querySelector('#commit').disabled);
    assert.equal(ctx.document.querySelector('[data-field="orderNo"], .order-id'),null);
    assert.equal(ctx.document.querySelector('#editor > :last-child h2').textContent,'购买信息');
    assert.equal(ctx.document.querySelector('#editor > :last-child [data-field="paidAmount"]').value,'');
    assert.equal(ctx.document.querySelector('.product-heading img').src,seed.product.images[0]);
    assert.equal(ctx.document.querySelector('[data-field="choice"], .asset .quiet'),null);
    assert.equal(ctx.document.querySelector('[data-field="name"]').value,'样品');
    assert.equal(ctx.document.querySelector('#page-title').textContent,{device:'淘宝商品 · 加入设备',wardrobe:'淘宝商品 · 加入衣橱',household:'淘宝商品 · 加入生活用品'}[kind]);
    assert.equal(Boolean(ctx.document.querySelector('[data-field="type"]')),kind === 'device');
    assert.equal(Boolean(ctx.document.querySelector('.category-trigger')),kind !== 'device');
    if (kind === 'wardrobe') {
      assert.equal(ctx.document.querySelector('[data-field="color"]').value,'蓝色');
      assert.equal(ctx.document.querySelector('[data-field="size"]').value,'L');
    } else if (kind === 'household') {
      assert.equal(ctx.document.querySelector('[data-field="color"]').value,'蓝色');
      assert.equal(ctx.document.querySelector('[data-field="size"]'),null);
      assert.equal(ctx.document.querySelector('[data-field="status"]').value,'0');
    } else {
      assert.equal(ctx.document.querySelector('[data-field="brand"]'),null);
      change(ctx,'[data-field="paidAmount"]','0');
      change(ctx,'[data-field="paidAt"]','2026-01-02');
    }
    ctx.document.querySelector('[aria-label="使用商品图 2"]').click();
    submit(ctx);
    await until(() => commit);
    assert.equal(commit.assets.length,1);
    assert.equal(commit.assets[0].kind,kind);
    assert.equal(commit.order.assetKind,undefined);
    if (kind === 'household') {
      assert.equal(commit.assets[0].fields.status,0);
      assert.equal(commit.assets[0].fields.size,undefined);
    }
    assert.equal(ctx.calls.find(m => m.type === 'CAPTURE_UPLOAD').bizType,{device:'device',wardrobe:'wardrobe_item',household:'household_item'}[kind]);
    assert.equal(commit.assets[0].fields.brand,kind === 'device' ? undefined : '测试');
    assert.equal(commit.order.paidAt,kind === 'device' ? '2026-01-02 00:00:00' : undefined);
    assert.equal(commit.order.items[0].paidAmount,kind === 'device' ? '0.00' : undefined);
    assert.equal(commit.order.orderNo,undefined);
    assert(!JSON.stringify(commit).includes('alicdn'));
    assert(!ctx.calls.some(m => m.type === 'CAPTURE_TAOBAO_IMAGES' || m.path?.endsWith('/preview')));
    assert.deepEqual(ctx.calls.filter(m => m.type === 'CAPTURE_UPLOAD').map(m => m.url),[seed.product.images[1]]);
  } finally { await ctx.close(); }
});

test('an older backend cannot trigger an orphan cover upload for a product without an order', async () => {
  const seed = {kind:'purchase',assetKind:'device',scope:'test',product:{images:['https://img.alicdn.com/cover.jpg'],fields:{}},
    draft:{platform:'taobao',sourceUrl:'https://item.taobao.com/item.htm?id=12',orderStatus:'unknown',
      items:[{sourceItemId:'product:12',sku:'12',title:'测试物品',quantity:1}]}};
  const ctx = setup(seed, async () => opts);
  try {
    await until(() => ctx.document.querySelector('#messages').textContent.includes('更新后端'));
    ctx.document.querySelector('[aria-label="使用商品图 1"]').click();
    assert.equal(ctx.document.querySelector('#commit').disabled,true);
    submit(ctx);
    assert(!ctx.calls.some(m => m.type === 'CAPTURE_UPLOAD' || m.path?.includes('purchase')));
  } finally { await ctx.close(); }
});

const categoryTree = [
  {id:'1',name:'上衣',icon:'shirt',preset:true,children:[
    {id:'9007199254740993123',name:'T恤',icon:'shirt',preset:true}, {id:'102',name:'衬衫'}]},
  {id:'2',name:'通勤',children:[{id:'202',name:'衬衫'}]}
];
function enableDialogs(ctx) {
  ctx.w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  ctx.w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new ctx.w.Event('close')); };
}
test('wardrobe choice uses the real tree path and exact IDs, with shared loading and cross-group search', async () => {
  let reads = 0, commit;
  const ctx = setup({...purchase,assetKind:'wardrobe'}, async message => {
    if (message.path === '/capture/options') return opts;
    if (message.path === '/wardrobe/categories') {
      assert.equal(message.method,'GET');
      assert.equal(message.scope,'test');
      reads++;
      return categoryTree;
    }
    if (message.path === '/capture/purchase/commit') { commit = message.body; throw new Error('stop after payload'); }
    throw new Error('unexpected request');
  });
  enableDialogs(ctx);
  try {
    const doc = ctx.document;
    await until(() => !doc.querySelector('#commit').disabled);
    assert.equal(doc.querySelector('[data-field="choice"]'),null);
    assert.equal(reads,0);
    const [first, second] = doc.querySelectorAll('.category-trigger');
    first.click();
    await until(() => doc.querySelector('.category-root'));
    assert.equal(doc.querySelectorAll('nav button').length,2);
    doc.querySelectorAll('nav button')[1].click();
    assert.equal(first.value,'');
    change(ctx,'dialog input','衬衫');
    assert.equal(doc.querySelector('dialog nav'),null);
    assert.deepEqual([...doc.querySelectorAll('.category-choice')].map(n => n.textContent),['上衣 / 衬衫','通勤 / 衬衫']);
    change(ctx,'dialog input','t恤');
    doc.querySelector('[aria-label="上衣 / T恤"]').click();
    assert.equal(first.value,'9007199254740993123');
    assert.equal(first.textContent,'上衣 / T恤');
    assert.match(first.querySelector('img').src,/^data:image\/svg/);
    second.click();
    await until(() => doc.querySelector('.category-root'));
    doc.querySelector('.category-root[aria-label="通勤"]').click();
    assert.equal(reads,1);
    submit(ctx);
    await until(() => commit);
    assert.deepEqual(Array.from(commit.assets, a => a.fields.categoryId),['9007199254740993123','2']);
  } finally { await ctx.close(); }
});

test('editing a garment preserves the saved selection on load errors, supports retry and explicit clear', async () => {
  const seed = savedPurchaseSeed();
  seed.result.assets[0].kind = 'wardrobe';
  const current = {name:'上衣',id:seed.result.assets[0].id,categoryId:'202'};
  let reads = 0, patch;
  const ctx = setup(seed, async message => {
    if (message.path === '/capture/options') return opts;
    if (message.path === '/wardrobe/categories') {
      reads++;
      if (reads === 1) throw new Error('离线');
      if (reads === 2) return [{id:42,name:'不可用'}];
      return categoryTree;
    }
    if (message.type === 'CAPTURE_ASSET_GET') return current;
    if (message.type === 'CAPTURE_ASSET_UPDATE') {
      patch = message.changes;
      return {...current,categoryId:null};
    }
    throw new Error('unexpected request');
  });
  enableDialogs(ctx);
  try {
    const doc = ctx.document;
    const trigger = () => doc.querySelector('.category-trigger');
    await until(() => trigger()?.textContent.includes('点击重试'));
    assert.equal(trigger().value,'202');
    assert.equal(doc.querySelector('#commit').disabled,true);
    trigger().click();
    await until(() => doc.querySelector('.category-error'));
    doc.querySelector('.category-error button').click();
    await until(() => doc.querySelector('.category-root'));
    assert.equal(trigger().textContent,'通勤 / 衬衫');
    assert.equal(doc.querySelector('[aria-current="true"]').textContent,'通勤');
    assert.equal(doc.querySelector('[aria-pressed="true"].category-choice').textContent,'衬衫');
    doc.querySelector('.category-close').click();
    assert.equal(trigger().value,'202');
    trigger().click();
    await until(() => doc.querySelector('.category-root'));
    doc.querySelector('.category-controls button').click();
    assert.equal(trigger().textContent,'未分类');
    submit(ctx);
    await until(() => patch);
    assert.deepEqual(structuredClone(patch),{categoryId:''});
  } finally { await ctx.close(); }
});

const householdOptions = {
  ...opts, householdCapture:true,
  householdTypes:[
    {id:'1',name:'口腔护理',children:[{id:'9007199254740993123',name:'牙刷'}]},
    {id:'2',name:'清洁',children:[{id:'202',name:'刷子'}]},
  ],
};

test('household entry captures only remaining units, with exact category IDs, numeric periods and reusable saved links', async () => {
  let commit, changes;
  const existing = {kind:'wardrobe',id:'9007199254740993122',sourceItemId:'line-1',unitIndex:1};
  const saved = {kind:'household',id:'9007199254740993124',sourceItemId:'line-1',unitIndex:2};
  const ctx = setup({...purchase,assetKind:'household'}, async message => {
    if (message.path === '/capture/options') return householdOptions;
    if (message.path === '/wardrobe/categories') return categoryTree;
    if (message.path === '/capture/purchase/commit') {
      commit = message.body;
      return {operation:'mixed',createdCount:1,existingCount:1,assets:[existing,saved]};
    }
    if (message.type === 'CAPTURE_ASSET_GET') return message.kind === 'wardrobe'
      ? {id:message.id, name:'蓝色短袖',categoryId:'9007199254740993123'}
      : {id:message.id,...commit.assets[1].fields};
    if (message.type === 'CAPTURE_ASSET_UPDATE') {
      changes = message.changes;
      assert.equal(message.kind,'household');
      return {id:message.id,...commit.assets[1].fields,...changes};
    }
    throw new Error('unexpected request');
  }, undefined, () => ({existingAssets:[existing]}));
  enableDialogs(ctx);
  const doc = ctx.document;
  try {
    await until(() => doc.querySelector('#save-hint').textContent === '本次加入生活用品 1 件');
    assert.equal(doc.querySelector('#page-title').textContent,'京东商品 · 加入生活用品');
    assert.equal(doc.querySelector('[data-field="choice"],[data-field="categoryId"],[data-field="size"]'),null);
    assert.equal(doc.querySelector('[data-field="status"]').value,'0');
    doc.querySelector('[data-field="typeId"]').click();
    await until(() => doc.querySelector('.category-choice'));
    change(ctx,'dialog input','牙刷');
    doc.querySelector('.category-choice').click();
    assert.equal(doc.querySelector('[data-field="typeId"]').textContent,'口腔护理 / 牙刷');
    assert(!ctx.calls.some(m => m.path === '/wardrobe/categories'));
    change(ctx,'[data-field="status"]','1');
    change(ctx,'[data-field="location"]','浴室');
    change(ctx,'[data-field="startDate"]','2026-12-01');
    change(ctx,'[data-field="expiryDate"]','2027-12-01');
    change(ctx,'[data-field="replacementDays"]','90');
    change(ctx,'[data-field="afterOpenMonths"]','6');
    submit(ctx);
    await until(() => doc.querySelector('[data-field="categoryId"]')?.textContent === '上衣 / T恤');
    assert.deepEqual(structuredClone(commit.assets[0]),{sourceItemId:'line-1',unitIndex:1,kind:'wardrobe',existingId:existing.id});
    assert.deepEqual(structuredClone(commit.assets[1].fields),{
      name:'测试物品', typeId:'9007199254740993123', location:'浴室', status:1, startDate:'2026-12-01',
      expiryDate:'2027-12-01', replacementDays:90, afterOpenMonths:6,
    });
    assert.equal(doc.querySelector('[data-field="typeId"]').textContent,'口腔护理 / 牙刷');
    assert.equal(doc.querySelectorAll('#editor .category-trigger img').length,1);
    assert.equal(doc.querySelectorAll('#result a')[1].href,'https://aiolife.top/#/household?edit=' + saved.id);
    assert.deepEqual(new URLSearchParams(ctx.w.location.hash.slice(1)).getAll('asset'),['wardrobe:'+existing.id,'household:'+saved.id]);
    change(ctx,'[data-field="replacementDays"]','');
    change(ctx,'[data-field="status"]','0');
    doc.querySelector('[data-field="typeId"]').click();
    await until(() => doc.querySelector('.category-choice'));
    doc.querySelector('.category-choice[aria-pressed="true"]').click();
    submit(ctx);
    await until(() => changes);
    assert.deepEqual(structuredClone(changes),{status:'0',replacementDays:'',typeId:''});
  } finally { await ctx.close(); }
});

test('household saves are blocked before cover upload for missing support and invalid fields', async () => {
  for (const supported of [false,true]) {
    const seed = singlePurchase('household');
    seed.draft.items[0].imageUrl = 'https://img10.360buyimg.com/n1/jfs/t1/cover.jpg';
    const ctx = setup(seed, async message => {
      if (message.path === '/capture/options') return supported ? householdOptions : opts;
      throw new Error('unexpected request');
    });
    try {
      const doc = ctx.document;
      await until(() => doc.querySelector('#capture-form').getAttribute('aria-busy') === 'false');
      const cover = doc.querySelector('[aria-label="使用订单图"]');
      cover.click();
      assert.equal(cover.getAttribute('aria-pressed'),'true');
      if (supported) {
        change(ctx,'[data-field="name"]','长'.repeat(101));
        submit(ctx);
        assert.match(doc.querySelector('#messages').textContent,/最多 100 字/);
        change(ctx,'[data-field="name"]','牙膏');
        change(ctx,'[data-field="startDate"]','2026-12-10');
        change(ctx,'[data-field="endDate"]','2026-12-01');
        submit(ctx);
        assert.match(doc.querySelector('#messages').textContent,/结束日期/);
      } else {
        assert.equal(doc.querySelector('#commit').disabled,true);
        submit(ctx);
        assert.match(doc.querySelector('#messages').textContent,/更新后端/);
      }
      assert(!ctx.calls.some(m => m.type === 'CAPTURE_UPLOAD' || m.path?.endsWith('/commit')));
    } finally { await ctx.close(); }
  }
});
