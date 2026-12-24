/* Privileged capture transport. Only extension pages may call these messages. */
importScripts('capture/core.js');
importScripts('capture/jd-images.js', 'capture/taobao-images.js');
const captureRequests = new Map();
// One-time transfer to the editor, never a persistent draft or saved-record cache.
const captureTransfers = new Map();
const captureCleanup = (async () => {
  const stored = await chrome.storage.local.get(null);
  const keys = Object.keys(stored).filter(key => key.startsWith('capture:'));
  if (keys.length) await chrome.storage.local.remove(keys);
})();
const CAPTURE_PATHS = /^\/capture\/(?:options|(?:douban|purchase)\/(?:preview|commit))$/;
const IMAGE_HOSTS = ['doubanio.com', '360buyimg.com', 'alicdn.com', 'taobaocdn.com'];
const productImageRequests = new Map();
const productImageCache = new Map();
function jdRedirectError(tab, expected) {
  if (!tab.url) return new Error('京东商品页已跳转，暂时无法读取图片；已登录也可能需要安全验证，请打开商品页查看后重试');
  const current = new URL(tab.url);
  if (current.origin + current.pathname === expected) return null;
  if (current.hostname === 'cfe.m.jd.com') return new Error('京东要求额外安全验证，与是否已登录无关；请打开商品页完成验证后重试');
  if (current.hostname === 'passport.jd.com' || current.hostname === 'plogin.m.jd.com') return new Error('商品页跳转到了京东登录页，请打开商品页确认登录后重试');
  return new Error('京东商品页发生跳转，暂时无法读取图片，请打开商品页查看后重试');
}
function productRedirectError(tab, url, taobao) {
  if (!taobao) return jdRedirectError(tab, url);
  if (matchesTaobaoTab(tab.url, url)) return null;
  return new Error('淘宝商品页已跳转，请打开商品页确认登录或完成验证后重试');
}
function matchesTaobaoTab(value, url) {
  const id = AioCapture.taobaoProduct(value);
  return id && id === AioCapture.taobaoProduct(url) && AioTaobaoImages.origins.includes(new URL(value).origin + '/*');
}
async function readProductTab(tabId, url, taobao, waitMs = 8000) {
  await chrome.scripting.executeScript({target: {tabId}, files: taobao ? ['capture/core.js', 'capture/taobao-images.js'] : ['capture/jd-images.js']});
  const results = await chrome.scripting.executeScript({target: {tabId}, func: async (expected, timeout, taobao) => {
    const matches = () => taobao
      ? AioTaobaoImages.origins.includes(location.origin + '/*') && AioCapture.taobaoProduct(location.href) === AioCapture.taobaoProduct(expected)
      : location.origin + location.pathname === expected;
    if (!matches()) return [];
    const read = () => matches() ? (taobao ? AioTaobaoImages : AioJdImages).fromDocument(document) : [];
    // Both sites render the gallery asynchronously. Metadata alone may be incomplete.
    const hasGallery = () => document.querySelector(taobao
      ? '#picGalleryEle img[class*="thumbnailPic"], #J_UlThumb img'
      : '#spec-list img, .spec-list img, .preview-list img, .preview-wrap .image-carousel.thumbnails img, #spec-img');
    if (hasGallery() && read().length) return read();
    return new Promise(resolve => {
      let timer;
      const finish = () => { observer.disconnect(); clearTimeout(timer); resolve(read()); };
      const observer = new MutationObserver(() => { if (hasGallery() && read().length) finish(); });
      observer.observe(document.documentElement, {childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'data-src', 'data-url', 'data-lazy-img']});
      timer = setTimeout(finish, timeout);
    });
  }, args: [url, waitMs, taobao]});
  return (taobao ? AioTaobaoImages : AioJdImages).unique(results[0]?.result || []);
}
async function waitForProductTab(tabId, url, taobao) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete') {
      const error = productRedirectError(tab, url, taobao);
      if (error) throw error;
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('商品页加载超时，请稍后重试');
}
async function loadProductImages(sku, url, taobao) {
  const tabs = await chrome.tabs.query({url: taobao ? AioTaobaoImages.origins.map(origin => origin.replace('/*', '/item.htm*')) : `https://item.jd.com/${sku}.html*`});
  for (const tab of tabs) {
    if (taobao && !matchesTaobaoTab(tab.url, url)) continue;
    try {
      const images = await readProductTab(tab.id, url, taobao);
      if (images.length) return {images};
    } catch { /* A closed or navigating tab can fall back to a temporary product tab. */ }
  }
  // Use the current browser session; an extra anonymous HTML fetch cannot
  // render the dynamic gallery and needlessly repeats the product request.
  let temporaryTab;
  try {
    temporaryTab = await chrome.tabs.create({url, active: false});
    await waitForProductTab(temporaryTab.id, url, taobao);
    let images;
    try { images = await readProductTab(temporaryTab.id, url, taobao); }
    catch (error) { throw productRedirectError(await chrome.tabs.get(temporaryTab.id), url, taobao) || error; }
    if (!images.length) throw productRedirectError(await chrome.tabs.get(temporaryTab.id), url, taobao) || new Error('商品图片暂未加载，请打开商品页完成加载后重试');
    return {images};
  } catch (error) {
    if (/^(京东|淘宝|商品页跳转|商品图片)/.test(error.message)) throw error;
    throw new Error('商品页读取失败，请打开商品页查看后重试');
  } finally {
    // Only close the tab this request created; never close an existing user tab.
    if (temporaryTab?.id != null) await chrome.tabs.remove(temporaryTab.id).catch(() => {});
  }
}
async function captureProductImages(sku, taobao) {
  const url = (taobao ? AioTaobaoImages : AioJdImages).productUrl(sku);
  const origins = taobao ? AioTaobaoImages.origins : ['https://item.jd.com/*'];
  if (!await chrome.permissions.contains({origins})) throw new Error(taobao ? '请允许读取淘宝和天猫商品页' : '请允许读取京东商品页');
  const key = taobao ? 'taobao:' + sku : sku;
  const cached = productImageCache.get(key);
  if (cached && Date.now() - cached.time < 10 * 60 * 1000) return cached.data;
  productImageCache.delete(key);
  if (productImageRequests.has(key)) return productImageRequests.get(key);
  const request = loadProductImages(sku, url, taobao);
  productImageRequests.set(key, request);
  try {
    const data = await request;
    if (productImageCache.size >= 100) productImageCache.delete(productImageCache.keys().next().value);
    productImageCache.set(key, {time: Date.now(), data});
    return data;
  } finally { productImageRequests.delete(key); }
}
async function captureUpload(data) {
  if (!['read', 'movie', ...Object.values(AioCapture.assetTypes).map(type => type.cover)].includes(data.bizType)) throw new Error('无效图片业务类型');
  let blob;
  if (data.url) {
    const url = new URL(AioJdImages.normalize(data.url) || data.url);
    if (url.protocol !== 'https:' || !IMAGE_HOSTS.some(host => url.hostname === host || url.hostname.endsWith('.' + host))) throw new Error('图片域名不支持自动读取，请选择本地图片或无图保存');
    const response = await fetch(url.href, {credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(20000)});
    if (!response.ok) throw new Error('图片下载失败，可改用本地图片或无图保存');
    if (Number(response.headers.get('content-length')) > 10 * 1024 * 1024) throw new Error('图片超过 10 MB');
    const reader = response.body.getReader();
    const chunks = []; let size = 0;
    for (;;) {
      const {done, value} = await reader.read(); if (done) break;
      size += value.byteLength; if (size > 10 * 1024 * 1024) { await reader.cancel(); throw new Error('图片超过 10 MB'); }
      chunks.push(value);
    }
    blob = new Blob(chunks, {type: (response.headers.get('content-type') || '').split(';')[0]});
  } else if (/^data:image\/(?:png|jpeg|webp|gif);base64,/.test(data.dataUrl || '') && data.dataUrl.length < 14 * 1024 * 1024) {
    blob = await (await fetch(data.dataUrl)).blob();
  } else throw new Error('请选择 PNG、JPEG、WebP 或 GIF 图片');
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(blob.type) || blob.size > 10 * 1024 * 1024) throw new Error('仅支持 10 MB 以内的 PNG、JPEG、WebP、GIF 图片');
  const form = new FormData(); form.append('file', blob, `capture.${{'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif'}[blob.type]}`);
  // The editor identifies the record. Multipart uploads use the corresponding cover type.
  form.append('bizType', `${data.bizType}_cover`);
  return AioApi.request('/file/upload', {method: 'POST', body: form, scope: data.scope});
}
async function captureAsset(message) {
  const {kind, id, scope} = message;
  if (!AioCapture.isAssetKind(kind) || typeof id !== 'string' || !/^\d{1,30}$/.test(id) || !scope) throw new Error('无效物品参数');
  // Ownership is checked by the server under the current account.
  const type = AioCapture.assetTypes[kind];
  const path = `${type.api}/${id}`;
  const current = await AioApi.request(path, {scope});
  if (!current || String(current.id) !== id) throw new Error('物品已删除或无权访问，请到 AIO Life 核实');
  if (message.type === 'CAPTURE_ASSET_GET') return current;
  const changes = message.changes;
  if (!changes || !Object.keys(changes).length || Object.entries(changes).some(([key, value]) => !type.fields.includes(key) || typeof value !== 'string')) throw new Error('无效修改字段');
  if ('name' in changes && !changes.name.trim()) throw new Error('请填写物品名称');
  if (changes.categoryId && !/^\d{1,30}$/.test(changes.categoryId)) throw new Error('请选择衣物分类');
  if (changes.typeId && !/^\d{1,30}$/.test(changes.typeId)) throw new Error('请选择生活用品分类');
  const text = value => value == null ? '' : String(value);
  for (const key of Object.keys(changes)) {
    if (text(current[key]) !== text(message.base?.[key]) && text(current[key]) !== changes[key]) throw new Error('物品已在其他页面修改，请重新读取后再编辑');
  }
  // A retry after a lost response can already be applied; do not write it again.
  if (Object.entries(changes).every(([key, value]) => text(current[key]) === value)) return current;
  // Clear optional controls explicitly. Device and wardrobe PUTs are partial updates.
  const body = Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, value === '' ? null : value]));
  if (kind === 'household') {
    // The household API replaces the full form. Preserve the latest unedited values, never send VO-only fields.
    AioCapture.householdNumbers(body);
    for (const key of [...type.fields, 'spec', 'purchaseDate', 'purchasePrice', 'purchasePlace']) {
      if (!Object.hasOwn(body, key)) body[key] = current[key] ?? null;
    }
  }
  const updated = await AioApi.request(path, {method: 'PUT', body, scope});
  if (kind === 'device' && updated !== true) throw new Error('设备未更新，请核实是否已删除或无权访问');
  const saved = await AioApi.request(path, {scope});
  if (!saved || Object.entries(changes).some(([key, value]) => text(saved[key]) !== value)) throw new Error('修改结果未确认，请核实后重试');
  return saved;
}
async function captureMessage(message) {
  await captureCleanup;
  if (message.type === 'CAPTURE_AUTH_CONNECT') {
    await AioBrowserAuth.start();
    return captureMessage({type: 'CAPTURE_CONFIG_GET'});
  }
  if (message.type === 'CAPTURE_AUTH_DISCONNECT') {
    await AioBrowserAuth.disconnect();
    return captureMessage({type: 'CAPTURE_CONFIG_GET'});
  }
  if (message.type === 'CAPTURE_CONFIG_GET' || message.type === 'CAPTURE_AUTH_STATUS') {
    let config = await AioConfig.read();
    if (message.type === 'CAPTURE_AUTH_STATUS' && config.session && !config.session.needsLogin) {
      try { config = await AioBrowserAuth.prepare(config); }
      catch { config = await AioConfig.read(); }
    }
    return {
      base: config.base,
      configured: Boolean(config.authToken),
      account: config.session?.displayName,
      webLogin: AioConfig.webLoginAvailable(config.base),
      autoLogin: config.base === AioConfig.DEFAULT_API,
      scope: config.scope,
      handoffProtocol: AioCapture.HANDOFF_PROTOCOL,
    };
  }
  if (message.type === 'CAPTURE_CONFIG_SET') {
    await AioConfig.write(message); return captureMessage({type: 'CAPTURE_CONFIG_GET'});
  }
  if (message.type === 'CAPTURE_OPEN') {
    const config = await AioConfig.read();
    const data = message.capture;
    if (!data || !['douban', 'purchase'].includes(data.kind) || !data.sourceKey) throw new Error('页面采集结果无效');
    const transfer = {kind: data.kind, draft: data.draft, warnings: data.warnings || [], scope: config.scope};
    if (data.kind === 'purchase') {
      AioCapture.assertAssetKind(message.assetKind);
      transfer.assetKind = message.assetKind;
      if (data.product) transfer.product = data.product;
    }
    const now = Date.now();
    for (const [key, pending] of captureTransfers) if (pending.expiresAt <= now) captureTransfers.delete(key);
    if (captureTransfers.size >= 20) throw new Error('待打开页面过多，请稍后重试');
    const id = crypto.randomUUID();
    captureTransfers.set(id, {data: transfer, expiresAt: now + 60000});
    try { await chrome.tabs.create({url: chrome.runtime.getURL(`capture.html?transfer=${id}`)}); }
    catch (error) { captureTransfers.delete(id); throw error; }
    return {id};
  }
  if (message.type === 'CAPTURE_TAKE') {
    const transfer = captureTransfers.get(message.id);
    captureTransfers.delete(message.id);
    if (!transfer || transfer.expiresAt <= Date.now()) throw new Error('采集页面已失效，请回到来源页面重新采集；如刚提交过，请先到 AIO Life 核实结果');
    const config = await AioConfig.read();
    if (transfer.data.scope !== config.scope) throw new Error('连接账号或服务已变化，请重新采集页面');
    return transfer.data;
  }
  if (message.type === 'CAPTURE_API') {
    if (message.path === '/wardrobe/categories') {
      if (message.method !== 'GET' || message.body !== undefined || !message.scope) throw new Error('不支持的接口');
      return AioApi.request(message.path, {scope: message.scope});
    }
    if (!CAPTURE_PATHS.test(message.path) || !['GET', 'POST'].includes(message.method || 'GET')) throw new Error('不支持的接口');
    const key = message.body?.idempotencyKey && `${message.scope}:${message.path}:${message.body.idempotencyKey}`;
    if (key && captureRequests.has(key)) return captureRequests.get(key);
    const request = AioApi.request(message.path, {method: message.method, body: message.body, scope: message.scope, uncertainWrite: message.path.endsWith('/commit')});
    if (key) captureRequests.set(key, request);
    try { return await request; } finally { if (key) captureRequests.delete(key); }
  }
  if (message.type === 'CAPTURE_UPLOAD') return captureUpload(message);
  if (['CAPTURE_ASSET_GET', 'CAPTURE_ASSET_UPDATE'].includes(message.type)) return captureAsset(message);
  if (message.type === 'CAPTURE_JD_IMAGES') return captureProductImages(message.sku, false);
  if (message.type === 'CAPTURE_TAOBAO_IMAGES') return captureProductImages(message.sku, true);
  throw new Error('不支持的操作');
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message.type?.startsWith('CAPTURE_')) return;
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) { respond({success: false, error: '仅扩展页面可执行此操作'}); return; }
  captureMessage(message).then(data => respond({success: true, data})).catch(error => respond({success: false, uncertain: Boolean(error.uncertain), error: error.name === 'TimeoutError' ? '请求超时。写入结果可能不确定，请先到 AIO Life 核实；不会自动重试' : error.message}));
  return true;
});
