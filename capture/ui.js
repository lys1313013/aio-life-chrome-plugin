/* DOM-only extension editor. Never inserts captured text as HTML. */
'use strict';
const $ = id => document.getElementById(id);
const C = AioCapture;
let state, config, busy = false, options = {};
const productImages = new Map();
const HOUSEHOLD_UNAVAILABLE = '当前服务暂不支持加入生活用品，请更新后端后重新打开。';
const PRODUCT_UNAVAILABLE = '当前服务暂不支持无订单录入，请更新后端或从订单详情页采集。';
// Key selections by the draft or individual asset, never by a DOM node or row index.
const pendingCovers = new WeakMap();
const manualProductLinks = new WeakMap();
const DOUBAN_FIELDS = ['title','author','director','type','totalProgress','currentProgress','status','remark','rating','fileId'];
let sourcePendingUrl, sourceChangePromise, savedReadError = '';
function pickDouban(value) { return Object.fromEntries(DOUBAN_FIELDS.filter(key => value[key] !== undefined).map(key => [key, structuredClone(value[key])])); }
function dirtyDouban() { return Object.fromEntries(DOUBAN_FIELDS.filter(key => state.fields[key] !== undefined && C.stableJSON(state.fields[key]) !== C.stableJSON(state.baseFields?.[key])).map(key => [key, structuredClone(state.fields[key])])); }
const statuses = [['not_started', '未开始'], ['in_progress', '进行中'], ['completed', '已完成'], ['on_hold', '搁置']];
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value != null && value !== false) { if (key in node && key !== 'list') node[key] = value; else node.setAttribute(key, value === true ? '' : value); }
  }
  for (const child of children.flat()) if (child != null) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}
function message(value, error = false) { $('messages').textContent = value; $('messages').dataset.error = String(error); }
async function call(payload) { let result; try { result = await chrome.runtime.sendMessage(payload); } catch (error) { error.uncertain = payload.type === 'CAPTURE_API' && payload.path?.endsWith('/commit'); throw error; } if (!result?.success) { const error = new Error(result?.error || '扩展后台未响应，请重新加载插件'); error.uncertain = Boolean(result?.uncertain); throw error; } return result.data; }
async function api(path, body) { return call({type: 'CAPTURE_API', path, method: body ? 'POST' : 'GET', body, scope: state.scope}); }
// Keep only navigation identifiers in the URL; all business fields come from the server.
function updateLocation(pending = false) {
  const params = new URLSearchParams({scope: state.scope});
  if (pending) params.set('pending', '1');
  else if (state.kind === 'purchase' && state.result) {
    for (const asset of state.result.assets) params.append('asset', `${asset.kind}:${asset.id}`);
  } else if (state.kind === 'douban') params.set('source', state.draft.url);
  else { history.replaceState(null, '', location.pathname); return; }
  history.replaceState(null, '', location.pathname + '#' + params);
}
function stateFromLocation() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.has('pending')) throw new Error('上次提交结果尚未确认，请先到 AIO Life 核实；不会自动重新提交。');
  if (params.has('asset')) {
    const assets = params.getAll('asset').map(value => {
      const match = /^([a-z]+):(\d{1,30})$/.exec(value);
      if (!match || !C.isAssetKind(match[1])) throw new Error('物品链接无效');
      return {kind: match[1], id: match[2]};
    });
    if (assets.length > 500) throw new Error('物品数量超出限制');
    return {kind: 'purchase', scope: params.get('scope'), draft: {items: []}, assetDrafts: [], warnings: [], result: {assets}};
  }
  if (params.has('source')) {
    const identity = C.identify(params.get('source'));
    if (identity?.kind !== 'douban') throw new Error('来源链接无效');
    return {kind: 'douban', scope: params.get('scope'), draft: {url: identity.url, metadata: {}}, warnings: []};
  }
  return null;
}
function editingSaved() { return state.kind === 'purchase' && Boolean(state.result) && Array.isArray(state.assetEdits); }
function change() { if (editingSaved()) { updateSaveState(); return; } if (state.kind === 'purchase' && state.result) return; state.result = null; $('result').hidden = true; updateSaveState(); }
function setBusy(value, label) { busy = value; $('preview').disabled = value; $('commit').disabled = value || !state.preview; $('capture-form').setAttribute('aria-busy', String(value)); $('editor').inert = value || Boolean(state.kind === 'purchase' && (state.result || state.uncertain)); if (label) message(label); updateSaveState(); }
function purchaseUnavailable() {
  if (state.kind !== 'purchase' || state.result) return '';
  if (!state.product && !state.draft.orderNo?.trim()) return '未识别到订单 ID，请等待订单详情页加载完成后重新采集。';
  if (state.assetKind === 'household' && options.householdCapture !== true) return HOUSEHOLD_UNAVAILABLE;
  if (state.product && options.taobaoProductCapture !== true) return PRODUCT_UNAVAILABLE;
  return '';
}
function updateSaveState() {
  if (!state) return;
  let valid = Boolean(state.preview) && sourcePendingUrl === undefined;
  try { valid = valid && state.previewFingerprint === C.stableJSON(previewRequest()); } catch { valid = false; }
  const saved = state.kind === 'purchase' && Boolean(state.result);
  const hasExisting = Boolean(state.existingAssets?.length);
  $('remaining-assets').hidden = !saved || !remainingAssetCount({includeSkipped: true});
  $('remaining-assets').disabled = busy;
  $('edit-saved').hidden = !saved && !hasExisting;
  $('edit-saved').disabled = busy || Boolean(state.uncertain);
  $('edit-saved').textContent = !saved && hasExisting ? '查看已保存物品' : editingSaved() ? '重新读取物品' : '重试读取物品';
  if (editingSaved()) {
    $('editor').inert = busy;
    $('commit').disabled = busy || !state.assetEdits.some(hasAssetChanges);
    $('commit').textContent = '保存修改';
    $('preview').disabled = true;
    $('save-hint').textContent = '修改已创建的物品，来源和物品归属保持不变。';
    return;
  }
  $('editor').inert = busy || saved || Boolean(state.uncertain);
  $('commit').disabled = busy || saved || (state.kind === 'douban' && !valid) || Boolean(purchaseUnavailable());
  $('preview').disabled = busy || saved || Boolean(state.uncertain);
  $('commit').textContent = saved ? '已保存' : state.uncertain ? '核实后按原请求重试' : '确认保存';
  const hint = $('save-hint');
  if (state.kind === 'douban') hint.textContent = valid ? '' : '修改后请重新预览。';
  else if (saved) hint.textContent = '物品已保存，读取当前信息后即可继续修改。';
  else if (state.uncertain) hint.textContent = '上次提交结果不确定，请先到 AIO Life 核实。只在确认需要重试时使用原请求，超过 24 小时不要重试。';
  else if (multipleUnits() || state.assetDrafts[0]?.[0]?.skipped) {
    const count = remainingAssetCount();
    hint.textContent = count ? `本次${C.assetTypes[state.assetKind].action} ${count} 件` : '请至少保留一件尚未加入的商品';
    if (!count) $('commit').disabled = true;
  } else hint.textContent = '';
}
const wardrobeCategoryField = createCategoryField(el, {
  key: 'categoryId', title: '衣物分类', fetchTree: () => api('/wardrobe/categories'), preview: wardrobePreview,
}, change);
const householdCategoryField = createCategoryField(el, {
  key: 'typeId', title: '生活用品分类', fetchTree: async () => options.householdTypes,
}, change);
function optionPairs(name) { return (options[name] || []).map(row => [String(row.id), row.name]); }
function field(target, key, label, {type = 'text', values, required = false, wide = false, min, max, step, onchange, placeholder} = {}) {
  const input = values ? el('select', {required}, values.map(([value, title]) => el('option', {value}, title))) : el(type === 'textarea' ? 'textarea' : 'input', {type: type === 'textarea' ? undefined : type, required, min, max, step, placeholder});
  input.value = target[key] == null ? '' : String(target[key]); input.dataset.field = key;
  input.addEventListener(values ? 'change' : 'input', () => {
    const progress = key === 'currentProgress' || key === 'totalProgress';
    const numeric = type === 'number' || (values && typeof values[0]?.[0] === 'number');
    target[key] = numeric ? (input.value === '' && !progress ? undefined : Number(input.value)) : input.value;
    change();
    if (onchange) onchange(input.value);
  });
  return el('label', {class: `field${wide ? ' wide' : ''}`}, el('span', {}, label), input);
}
function panel(title, ...children) { return el('section', {class: 'panel'}, el('h2', {}, title), ...children); }
function fields(...children) { return el('div', {class: 'fields'}, ...children); }
function warningList(values) { $('warnings').hidden = !values.length; $('warnings').replaceChildren(el('ul', {}, values.map(value => el('li', {}, value)))); }
function assetLink({kind, id}, label) {
  const type = C.isAssetKind(kind) ? C.assetTypes[kind].label : '物品';
  const text = `${label ?? type} · ${id}`;
  if (!C.isAssetKind(kind) || typeof id !== 'string' || !/^\d{1,30}$/.test(id)) return text;
  // Use the same Web origin as sign-in. Only the record ID belongs in the hash route.
  let service;
  try { service = new URL(config.base); } catch { return text; }
  if (!['https:', 'http:'].includes(service.protocol)) return text;
  const path = C.assetTypes[kind].web;
  return el('a', {
    class: 'asset-link', href: `${service.origin}/#${path}${id}`,
    target: '_blank', rel: 'noopener noreferrer', title: `在新标签页打开 AIO Life ${type}详情`,
  }, text);
}
function showResult(value) {
  const messages = {created: '已新增', updated: '已更新', existing: '已存在，未重复创建', mixed: '已保存，已有物品未重复创建'};
  const node = $('result'); node.hidden = !value.operation;
  if (!value.operation) return;
  node.replaceChildren(el('strong', {}, messages[value.operation] || '保存成功'));
  if (value.warnings?.length) node.append(el('ul', {class: 'small'}, value.warnings.map(warning => el('li', {}, warning))));
  if (state.kind === 'douban') node.append(el('p', {}, `${value.mediaType === 'book' ? '阅读' : '观影'}记录：${value.id}`));
  else {
    const assets = value.assets || [];
    const created = value.createdCount ?? (value.operation === 'created' ? assets.length : 0);
    const existing = value.existingCount ?? (value.operation === 'existing' ? assets.length : 0);
    node.append(el('p', {}, `新增 ${created} 件，已有 ${existing} 件`),
      el('ul', {}, assets.map(asset => el('li', {}, assetLink(asset)))));
  }
}
function previewCover(candidates, index) {
  const dialog = el('dialog', {class: 'cover-viewer', 'aria-label': '查看大图'});
  const stage = el('div', {class: 'cover-stage'});
  const caption = el('span', {'aria-live': 'polite'});
  const multiple = candidates.length > 1;
  function show(offset) {
    index = (index + offset + candidates.length) % candidates.length;
    const {url, label} = candidates[index];
    caption.textContent = multiple ? `${label} · ${index + 1} / ${candidates.length}` : label;
    const image = el('img', {alt: label, referrerPolicy: 'no-referrer'});
    // Size the element to the actual photo, so letterbox clicks land on the stage.
    image.addEventListener('load', () => {
      image.style.width = `min(100%, ${100 * image.naturalWidth / image.naturalHeight}cqh)`;
    });
    const large = AioJdImages.normalize(url) || url;
    image.addEventListener('error', () => {
      if (stage.firstChild !== image) return;
      if (image.getAttribute('src') !== url) image.src = url;
      else stage.textContent = '图片加载失败';
    });
    stage.replaceChildren(image);
    image.src = large;
  }
  dialog.append(stage, el('div', {class: 'cover-toolbar'},
    el('button', {type: 'button', hidden: !multiple, 'aria-label': '上一张', onclick: () => show(-1)}, '‹'),
    caption,
    el('button', {type: 'button', hidden: !multiple, 'aria-label': '下一张', onclick: () => show(1)}, '›'),
    el('button', {type: 'button', autofocus: true, 'aria-label': '关闭大图', onclick: () => dialog.close()}, '×')
  ));
  dialog.addEventListener('keydown', event => {
    if (!multiple || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    show(event.key === 'ArrowLeft' ? -1 : 1);
  });
  dialog.addEventListener('click', event => { if (!event.target.closest('button, img, .cover-toolbar span')) dialog.close(); });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  show(0);
  dialog.showModal();
}
async function attachCovers(jobs) {
  // Ask for all required hosts together while the save click is still active.
  const origins = new Set();
  for (const {cover, bizType} of jobs) {
    if (cover.url && cover.bizType !== bizType) origins.add(new URL(cover.url).origin + '/*');
  }
  if (origins.size && !await chrome.permissions.request({origins: [...origins]})) throw new Error('未允许读取封面图片，请重试或选择本地图片');
  for (const {cover, bizType, fields} of jobs) {
    // Keep a completed file ID for retries if a later image or the final write fails.
    if (cover.bizType !== bizType) {
      const data = cover.url ? {url: cover.url} : {dataUrl: await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('无法读取本地图片'));
        reader.readAsDataURL(cover.file);
      })};
      const result = await call({type: 'CAPTURE_UPLOAD', ...data, bizType, scope: state.scope});
      if (!result?.id) throw new Error('封面保存失败，请重试');
      cover.fileId = String(result.id);
      cover.bizType = bizType;
    }
    fields.fileId = cover.fileId;
  }
}
function queueCover(jobs, owner, fields) {
  const cover = pendingCovers.get(owner);
  if (!cover) return;
  const bizType = owner === state ? (C.identify(state.draft.url).mediaType === 'book' ? 'read' : 'movie')
    : C.assetTypes[owner.kind ?? state.assetKind].cover;
  jobs.push({owner, cover, bizType, fields});
}
function confirmCover(owner) {
  const cover = pendingCovers.get(owner);
  if (!cover) return;
  owner.fields.fileId = cover.fileId;
  owner.coverUrl = cover.url || '';
  pendingCovers.delete(owner);
}
function imageControl(target, imageUrl, existing = false, purchase) {
  const summary = el('p', {class: 'small', role: 'status'}), box = el('div', {class: 'image-control'});
  const allowed = value => { try { const url = new URL(value); return url.protocol === 'https:' && ['doubanio.com', '360buyimg.com', 'alicdn.com', 'taobaocdn.com'].some(host => url.hostname === host || url.hostname.endsWith('.' + host)); } catch { return false; } };
  const image = el('img', {alt: '封面预览', referrerPolicy: 'no-referrer', hidden: true});
  const owner = purchase?.asset || state;
  const gallery = el('div', {class: 'cover-gallery', role: 'group', 'aria-label': '封面候选'});
  function selectedUrl() {
    const cover = pendingCovers.get(owner);
    return cover ? cover.url : target.fileId && owner.coverUrl;
  }
  function refresh() {
    const cover = pendingCovers.get(owner);
    summary.textContent = cover?.file ? `已选图片 · ${cover.file.name}` : cover || target.fileId ? '封面' : target.fileId === '' ? '不使用图片' : existing ? '保留原图片' : '可选图片';
    image.hidden = Boolean(purchase) || Boolean(cover?.file) || (!cover && target.fileId === '') || !allowed(imageUrl);
    if (!image.hidden) image.src = imageUrl;
    const selected = selectedUrl();
    for (const button of gallery.querySelectorAll('button[data-url]')) button.setAttribute('aria-pressed', String(button.dataset.url === selected));
    if (!purchase) download.setAttribute('aria-pressed', String(Boolean(selected) && selected === imageUrl));
  }
  function select(cover) {
    if (busy || state.uncertain) return;
    if (!cover) {
      pendingCovers.delete(owner);
      target.fileId = '';
    } else if (cover.url && owner.coverUrl === cover.url && (owner.base?.fileId || target.fileId)) {
      pendingCovers.delete(owner);
      target.fileId = owner.base?.fileId || target.fileId;
    } else if (!cover.url || pendingCovers.get(owner)?.url !== cover.url) {
      pendingCovers.set(owner, cover);
    }
    change(); refresh();
  }
  image.addEventListener('error', () => image.hidden = true);
  const download = el('button', {type: 'button', disabled: !allowed(imageUrl), onclick: () => select({url: imageUrl})}, '使用来源图片');
  const local = el('input', {type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', 'aria-label': '选择本地图片'});
  local.addEventListener('change', () => {
    const file = local.files[0]; if (!file) return;
    local.value = '';
    if (file.size > 10 * 1024 * 1024) { summary.textContent = '图片须小于 10 MB'; return; }
    select({file});
  });
  const buttons = el('div', {class: 'image-buttons'}, ...(purchase ? [] : [download]));
  let productStatus;
  function showGallery(images = []) {
    const candidates = [];
    if (allowed(imageUrl)) candidates.push({url: imageUrl, label: '订单图'});
    images.forEach((url, index) => { if (allowed(url) && !candidates.some(item => item.url === url)) candidates.push({url, label: `商品图 ${index + 1}`}); });
    const selected = selectedUrl();
    if (allowed(selected) && !candidates.some(item => item.url === selected)) candidates.push({url: selected, label: '已选封面'});
    gallery.replaceChildren(...candidates.map(({url, label}, index) => {
      const thumb = el('img', {src: url, alt: '', referrerPolicy: 'no-referrer'});
      const button = el('button', {type: 'button', 'aria-label': `使用${label}`, 'data-url': url, onclick: () => select({url})}, thumb, el('span', {}, label));
      thumb.addEventListener('error', () => { thumb.hidden = true; button.querySelector('span').textContent = `${label}加载失败`; });
      const zoom = el('button', {type: 'button', class: 'cover-zoom', title: '查看大图', 'aria-label': `查看大图（${label}）`, 'aria-haspopup': 'dialog',
        onclick: () => previewCover(candidates, index)}, $('cover-zoom-icon').content.cloneNode(true));
      return el('div', {class: 'cover-item'}, button, zoom);
    }));
    refresh();
  }
  const taobao = state.draft.platform === 'taobao';
  const capturedImages = state.product?.images || [];
  if (purchase) showGallery(capturedImages);
  if (purchase && !capturedImages.length && (taobao || state.draft.platform === 'jd') && /^\d{1,30}$/.test(purchase.item.sku || '')) {
    const sku = purchase.item.sku;
    productStatus = el('p', {class: 'small', role: 'status'});
    const product = el('button', {type: 'button', hidden: true}, '允许读取商品图片');
    const placeholder = el('span', {class: 'cover-placeholder'}, '正在读取商品图片…');
    let loading = false;
    async function loadImages(requestPermission = false) {
      if (loading) return;
      loading = true; product.disabled = true;
      productStatus.textContent = ''; gallery.setAttribute('aria-busy', 'true');
      gallery.append(placeholder);
      try {
        const permission = {origins: taobao ? AioTaobaoImages.origins : ['https://item.jd.com/*']};
        const granted = requestPermission ? await chrome.permissions.request(permission) : await chrome.permissions.contains(permission);
        if (!box.isConnected) return;
        if (!granted) {
          product.textContent = '允许读取商品图片'; product.hidden = false;
          productStatus.textContent = taobao ? '允许读取淘宝和天猫商品页后，可从主图中选择封面。' : '允许读取京东商品页后，商品图片会与订单图一起展示。';
          return;
        }
        product.hidden = true;
        let request = productImages.get(sku);
        if (!request) {
          request = call({type: taobao ? 'CAPTURE_TAOBAO_IMAGES' : 'CAPTURE_JD_IMAGES', sku}).then(result => {
            const images = [...new Set((result?.images || []).filter(allowed))];
            if (!images.length) throw new Error('未读取到商品主图，请打开商品页后重试');
            return images;
          }).catch(error => { productImages.delete(sku); throw error; });
          productImages.set(sku, request);
        }
        const images = await request;
        if (box.isConnected) showGallery(images);
      } catch (error) {
        if (!box.isConnected) return;
        productStatus.textContent = error.message;
        product.textContent = '重试读取商品图片'; product.hidden = false;
      } finally {
        loading = false; product.disabled = false; placeholder.remove(); gallery.setAttribute('aria-busy', 'false');
      }
    }
    product.addEventListener('click', () => loadImages(true));
    buttons.append(product, el('a', {href: taobao ? AioTaobaoImages.productUrl(sku) : `https://item.jd.com/${sku}.html`, target: '_blank', rel: 'noopener noreferrer', class: 'product-link'}, '打开商品页'));
    // Start after the newly rendered control is attached; concurrent units share one request.
    Promise.resolve().then(() => { if (box.isConnected) return loadImages(); });
  }
  buttons.append(el('label', {class: 'file-label'}, '选择本地图片', local), el('button', {type: 'button', onclick: () => select(null)}, '无图保存'));
  if (!purchase) box.append(image);
  box.append(el('div', {}, summary, ...(purchase ? [gallery, productStatus, buttons] : [buttons])));
  refresh(); return box;
}
function normalizeDate(value) { return value ? value.replace('T', ' ').replace(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2})$/, '$1:00') : undefined; }
function previewRequest() {
  if (state.kind === 'douban') return {url: state.draft.url, metadata: {title: state.fields.title, author: state.fields.author, director: state.fields.director, type: state.fields.type, totalProgress: state.fields.totalProgress, coverImgUrl: state.coverImgUrl}};
  const occurrences = new Map();
  for (const item of state.draft.items) {
    if (!item.sku) continue;
    const base = `sku:${item.sku}|spec:${item.spec || ''}`;
    const occurrence = (occurrences.get(base) || 0) + 1; occurrences.set(base, occurrence);
    if (/^(local|line):/.test(item.sourceItemId || '')) item.sourceItemId = `${base}|row:${occurrence}`;
  }
  const order = structuredClone(state.draft);
  for (const key of ['paidAmount', 'freight', 'discount']) { order[key] = C.money(order[key], true); }
  for (const key of ['paidAt', 'orderedAt']) order[key] = normalizeDate(order[key]);
  if (state.product && order.paidAt) order.paidAt += ' 00:00:00';
  // A single row always follows the latest order total, even when it represents several units.
  for (const item of order.items) {
    item.quantity = item.quantity == null ? undefined : Number(item.quantity);
    item.paidAmount = order.items.length === 1 ? order.paidAmount : C.money(item.paidAmount, true);
  }
  return order;
}
function doubanEditor() {
  const f = state.fields, isBook = C.identify(state.draft.url)?.mediaType === 'book';
  const existing = state.preview?.existing;
  const sourceInput = el('input', {type: 'url', required: true, value: sourcePendingUrl ?? state.draft.url, 'data-field': 'url'});
  sourceInput.addEventListener('input', () => { sourcePendingUrl = sourceInput.value; updateSaveState(); });
  sourceInput.addEventListener('change', () => { switchDoubanSource().catch(error => message(error.message, true)); });
  const source = fields(el('label', {class: 'field wide'}, el('span', {}, '豆瓣链接'), sourceInput));
  if (existing) source.append(field(state, 'action', `已收录 · ${existing.id}`, {values: [['update', '更新已有记录（保留未修改字段）'], ['create', '保留已有记录，不覆盖']]}));
  const meta = fields(
    field(f, 'title', '标题', {required: true, wide: true}),
    field(f, isBook ? 'author' : 'director', isBook ? '作者' : '导演'),
    field(f, 'type', '类型', {values: isBook ? [[1, '书籍']] : [[1, '电影'], [2, '电视剧'], [3, '纪录片'], [4, '综艺'], [5, '动漫']]}),
    field(f, 'status', '阅读／观影状态', {values: statuses}),
    field(f, 'totalProgress', isBook ? '总页数' : '总进度（电影分钟／电视剧集数）', {type: 'number', min: 0, step: 1}),
    field(f, 'currentProgress', isBook ? '当前页数' : '当前进度', {type: 'number', min: 0, step: 1})
  );
  if (!isBook) meta.append(field(f, 'rating', '我的评分', {values: [['', '未评分'], ['1', '1 星'], ['2', '2 星'], ['3', '3 星'], ['4', '4 星'], ['5', '5 星']]}));
  meta.append(field(f, 'remark', '备注', {type: 'textarea', wide: true}), imageControl(f, state.coverImgUrl, Boolean(existing?.fields?.fileId)));
  return [panel('来源与收录状态', source), panel(isBook ? '阅读信息' : '观影信息', meta)];
}
function existingAsset(item, unit) {
  return state.existingAssets?.find(asset => asset.sourceItemId === item.sourceItemId && asset.unitIndex === unit);
}
function assetCount(item) {
  return Number.isInteger(item.quantity) ? Math.min(100, Math.max(0, item.quantity)) : 0;
}
function multipleUnits() {
  const items = state.draft.items;
  return items.length > 1 || items[0]?.quantity > 1;
}
function remainingAssetCount({includeSkipped = false} = {}) {
  let count = 0;
  state.draft.items.forEach((item, index) => {
    for (let unit = 1; unit <= assetCount(item); unit++) {
      if (existingAsset(item, unit)) continue;
      if (includeSkipped || !state.assetDrafts[index]?.[unit - 1]?.skipped) count++;
    }
  });
  return count;
}
async function lookupPurchaseAssets() {
  const {items, orderNo} = state.draft;
  if (state.product || !orderNo?.trim() || !items.length) return;
  if (items.length > 100 || items.some(item => !item.title?.trim() || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 100)) {
    message('请核对商品名称和数量，保存时会查重。');
    return;
  }
  setBusy(true, '正在查询已保存物品…');
  try {
    const response = await api('/capture/purchase/preview', previewRequest());
    state.preview = response;
    state.existingAssets = response.existingAssets || [];
    if (state.existingAssets.length && !remainingAssetCount({includeSkipped: true})) {
      state.result = {operation: 'existing', assets: state.existingAssets, existingCount: state.existingAssets.length, createdCount: 0};
      updateLocation();
    }
    render(); message('');
  } catch (error) { message('查询已保存物品失败：' + error.message + '。请核对订单信息后保存，服务器会再次查重。', true); }
  finally { setBusy(false); }
}
function newAssetDraft(item) {
  const fields = {name: item.title};
  if (state.assetKind === 'household') {
    fields.status = 0;
    const product = state.product?.fields;
    if (product?.brand) fields.brand = product.brand;
    if (product?.color) fields.color = product.color;
  }
  if (state.assetKind === 'wardrobe' && state.draft.platform === 'taobao') {
    const spec = item.spec?.match(/^([^;；]{1,20}色)[;；]\s*(XXS|XS|S|M|L|XL|XXL|XXXL|均码)$/i);
    if (spec) { fields.color = spec[1]; fields.size = spec[2]; }
    if (state.product) Object.assign(fields, state.product.fields);
  }
  return {fields};
}
function assetsFor(item, index) {
  const parent = el('div');
  const count = assetCount(item);
  state.assetDrafts[index] ||= [];
  for (let unit = 1; unit <= count; unit++) {
    const existing = existingAsset(item, unit);
    if (existing) {
      parent.append(el('p', {class: 'small'}, `第 ${unit} 件已加入`, assetLink(existing, existing.kind === 'wardrobe' ? '衣橱' : undefined)));
      continue;
    }
    const asset = state.assetDrafts[index][unit - 1] ||= newAssetDraft(item);
    const wrapper = el('div', {class: 'asset'});
    function showFields() {
      if (asset.skipped) return;
      const grid = assetFields(state.assetKind, asset.fields);
      const name = grid.querySelector('[data-field="name"]');
      name.dataset.unit = unit;
      name.addEventListener('input', () => { asset.renamed = true; }, {once: true});
      grid.append(imageControl(asset.fields, item.imageUrl, false, {item, asset}));
      wrapper.append(grid);
    }
    if (multipleUnits() || asset.skipped) {
      const heading = el('h3');
      const toggle = el('button', {type: 'button', class: 'quiet'});
      function updateHeading() {
        heading.textContent = `第 ${unit} 件${asset.skipped ? ' · 已跳过' : ''}`;
        toggle.textContent = asset.skipped ? '加入本件' : '跳过本件';
        toggle.setAttribute('aria-label', `${toggle.textContent}（商品 ${index + 1} 第 ${unit} 件）`);
      }
      toggle.addEventListener('click', () => {
        asset.skipped = !asset.skipped;
        wrapper.querySelector('.fields')?.remove();
        updateHeading();
        showFields();
        change();
      });
      updateHeading();
      wrapper.append(el('div', {class: 'item-heading'}, heading, toggle));
    }
    showFields();
    parent.append(wrapper);
  }
  return parent;
}
function itemTitleField(item, index) {
  const title = field(item, 'title', '商品名称', {required: true, wide: true});
  // Keep skipped units in sync too, but never overwrite individually edited names.
  title.addEventListener('input', () => {
    const drafts = state.assetDrafts[index];
    for (const asset of drafts) {
      if (asset && !asset.renamed) asset.fields.name = item.title;
    }
    for (const name of title.closest('.panel').querySelectorAll('.asset [data-field="name"]')) {
      name.value = drafts[name.dataset.unit - 1].fields.name;
    }
  });
  return title;
}
function skuFromProductLink(platform, value) {
  let url;
  try { url = new URL(value); } catch { return; }
  if (!['https:', 'http:'].includes(url.protocol)) return;
  if (platform === 'jd' && url.hostname === 'item.jd.com') return url.pathname.match(/^\/(\d{1,30})\.html$/)?.[1];
  if (platform === 'taobao') return C.taobaoProduct(url);
}
function productHeading(label, item) {
  const heading = el('h2', {class: 'product-heading'}, label);
  if (state.draft.platform !== 'taobao') return heading;
  const images = AioTaobaoImages.unique(state.product?.images || [item.imageUrl]);
  if (!images.length) return heading;
  const thumb = el('img', {alt: '', referrerPolicy: 'no-referrer', src: images[0]});
  const button = el('button', {type: 'button', 'aria-label': '预览商品图片', onclick: () =>
    previewCover(images.map((url, i) => ({url, label: state.product ? '商品图 ' + (i + 1) : '订单图'})), 0)}, thumb);
  thumb.addEventListener('error', () => button.remove());
  heading.prepend(button);
  return heading;
}
function purchaseEditor() {
  const o = state.draft;
  if (state.product) {
    const item = o.items[0];
    const reference = state.product.price ? '商品页显示 ¥' + state.product.price + '，仅供参考。' : '';
    return [
      el('section', {class: 'panel'}, productHeading('商品信息', item),
        fields(itemTitleField(item, 0), field(item, 'spec', '规格', {wide: true})), assetsFor(item, 0)),
      panel('购买信息', fields(
        field(o, 'shopName', '店铺', {wide: true}),
        field(o, 'paidAmount', '实付金额（元，可选）'),
        field(o, 'paidAt', '购买日期（可选）', {type: 'date'})
      ), el('p', {class: 'small'}, reference + '金额留空时不记录购买价格。')),
    ];
  }
  const result = [];
  const multipleLines = o.items.length > 1;
  function rowsChanged() {
    change();
    render();
    if ($('messages').textContent.includes('分摊')) message('');
  }
  o.items.forEach((item, index) => {
    const itemPanel = el('section', {class: 'panel'});
    itemPanel.append(el('div', {class: 'item-heading'}, productHeading(`商品 ${index + 1}`, item), el('button', {type: 'button', class: 'quiet', onclick: () => { o.items.splice(index, 1); state.assetDrafts.splice(index, 1); rowsChanged(); }}, '移除此行')));
    const assets = el('div');
    const grid = fields(
      itemTitleField(item, index),
      field(item, 'spec', '规格', {}),
      field(item, 'quantity', '购买数量', {type: 'number', min: 1, max: 100, step: 1, required: true, onchange: () => assets.replaceChildren(assetsFor(item, index))}),
    );
    if (multipleLines) grid.append(field(item, 'paidAmount', '本行实付（含运费、优惠）', {required: true}));
    if (!item.sku?.trim() || (manualProductLinks.has(item) && !state.existingAssets?.some(asset => asset.sourceItemId === item.sourceItemId))) {
      // Keep pasted URLs and their query parameters out of the order payload.
      if (!manualProductLinks.has(item)) manualProductLinks.set(item, {});
      const link = field(manualProductLinks.get(item), 'productLink', '商品链接', {wide: true, placeholder: '粘贴商品详情页链接', onchange: value => {
        const next = skuFromProductLink(o.platform, value);
        if (next !== item.sku) {
          for (const asset of state.assetDrafts[index] || []) {
            if (asset && pendingCovers.get(asset)?.url) pendingCovers.delete(asset);
          }
          item.sku = next;
        }
      }});
      link.addEventListener('change', () => assets.replaceChildren(assetsFor(item, index)));
      grid.prepend(link);
    }
    assets.append(assetsFor(item, index)); itemPanel.append(grid, assets); result.push(itemPanel);
  });
  const actions = el('div', {class: 'image-buttons'});
  actions.append(el('button', {type: 'button', onclick: () => {
    if (o.items.length === 1) o.items[0].paidAmount = o.paidAmount;
    o.items.push({sourceItemId: `local:${crypto.randomUUID()}`, title: '', quantity: 1, paidAmount: ''});
    rowsChanged();
  }}, '添加商品行'));
  if (multipleLines) actions.append(el('button', {type: 'button', onclick: () => {
    try {
      const allocations = C.allocate(o.paidAmount, o.items.map(item => item.paidAmount || '0'));
      o.items.forEach((item, index) => item.paidAmount = allocations[index]);
      change(); render(); message('已按现有行金额比例分摊（无金额时均分）。请核对商品实付后保存。');
    } catch (error) { message(error.message, true); }
  }}, '分摊订单实付到各商品行'));
  result.push(actions);
  const platform = o.platform === 'jd' ? '京东' : '淘宝';
  const source = el('p', {class: 'small'}, platform, ' · 订单 ID ', el('span', {class: 'order-id'}, o.orderNo || '未识别'));
  result.push(panel('购买信息', source, fields(
    field(o, 'shopName', '店铺'),
    field(o, 'paidAmount', '订单实付金额（元）', {required: true, placeholder: '待确认；最多 2 位小数'}),
    field(o, 'paidAt', '付款时间', {type: 'datetime-local', step: 1}),
    field(o, 'orderedAt', '下单时间', {type: 'datetime-local', step: 1})
  ), el('p', {class: 'small'}, '购买日期优先使用付款时间，否则使用下单时间。')));
  return result;
}
function editableAssetFields(kind, value) {
  C.assertAssetKind(kind);
  return Object.fromEntries(C.assetTypes[kind].fields.map(key => [key, value[key] == null ? '' : String(value[key])]));
}
function assetChanges(edit) {
  const fields = editableAssetFields(edit.kind, edit.fields);
  return Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== edit.base[key]));
}
function hasAssetChanges(edit) {
  return pendingCovers.has(edit) || Object.keys(assetChanges(edit)).length > 0;
}
function assetMessage(type, asset, extra = {}) {
  return call({type, kind: asset.kind, id: asset.id, scope: state.scope, ...extra});
}
async function beginAssetEdits() {
  if (busy) return;
  if (!state.result && state.existingAssets?.length) {
    state.result = {operation: 'existing', assets: state.existingAssets};
    updateLocation();
  }
  if (!state.result) return;
  if (editingSaved() && state.assetEdits.some(hasAssetChanges) && !confirm('重新读取会放弃尚未保存的修改，继续吗？')) return;
  savedReadError = '';
  setBusy(true, '正在读取已保存物品…'); render();
  try {
    const next = await Promise.all(state.result.assets.map(async asset => {
      const current = await assetMessage('CAPTURE_ASSET_GET', asset);
      if (!current?.id) throw new Error('物品已删除或无权访问');
      const index = state.draft.items.findIndex(item => item.sourceItemId === asset.sourceItemId);
      const original = state.assetEdits?.find(edit => edit.id === asset.id && edit.kind === asset.kind) || state.assetDrafts[index]?.[asset.unitIndex - 1];
      const fields = editableAssetFields(asset.kind, current);
      return {...asset, fields, base: structuredClone(fields), coverUrl: original?.fields?.fileId === fields.fileId ? original.coverUrl : ''};
    }));
    state.assetEdits = next; render(); message('可以修改物品信息和封面，完成后点击“保存修改”。');
  } catch (error) { savedReadError = '读取物品失败：' + error.message; render(); message(savedReadError, true); }
  finally { setBusy(false); }
}
function assetFields(kind, f) {
  const values = (key, optionName, emptyLabel) => {
    const pairs = optionPairs(optionName);
    if (f[key] && !pairs.some(([id]) => id === f[key])) pairs.push([f[key], `当前值（${f[key]}）`]);
    return [['', emptyLabel], ...pairs];
  };
  const grid = fields(field(f, 'name', '物品名称', {required: true, wide: true}));
  if (kind === 'device') grid.append(field(f, 'type', '设备类型', {values: values('type', 'deviceTypes', '未分类')}), field(f, 'status', '设备状态', {values: values('status', 'deviceStatuses', '未设置')}), field(f, 'remark', '设备备注', {type: 'textarea', wide: true}));
  else if (kind === 'household') {
    grid.append(householdCategoryField(f),
      field(f, 'status', '使用状态', {required: true, values: [[0, '未使用'], [1, '使用中'], [2, '已用完'], [3, '已丢弃']]}),
      field(f, 'brand', '品牌'), field(f, 'color', '颜色或色号'),
      field(f, 'location', '存放位置'), field(f, 'expiryDate', '包装到期日', {type: 'date'}),
      field(f, 'startDate', '开始使用日期', {type: 'date'}), field(f, 'endDate', '结束使用日期', {type: 'date'}),
      field(f, 'afterOpenMonths', '开封后有效月数', {type: 'number', min: 1, max: 1200, step: 1}),
      field(f, 'replacementDays', '建议更换天数', {type: 'number', min: 1, max: 36525, step: 1}),
      field(f, 'remark', '用品备注', {type: 'textarea', wide: true}));
  } else grid.append(wardrobeCategoryField(f), field(f, 'brand', '品牌'), field(f, 'color', '颜色'), field(f, 'size', '尺码'), field(f, 'remark', '衣物备注', {type: 'textarea', wide: true}));
  return grid;
}
function validateHousehold(f) {
  for (const [key, label, max] of [
    ['name', '生活用品名称', 100], ['brand', '品牌', 100], ['color', '颜色或色号', 50],
    ['location', '存放位置', 100], ['remark', '用品备注', 500],
  ]) {
    if (f[key]?.trim().length > max) throw new Error(`${label}最多 ${max} 字`);
  }
  if (f.startDate && f.endDate && f.endDate < f.startDate) throw new Error('结束日期不能早于开始使用日期');
}
function savedAssetsEditor() {
  return state.assetEdits.map((edit, index) => {
    const f = edit.fields;
    const grid = assetFields(edit.kind, f);
    const item = state.draft.items.find(item => item.sourceItemId === edit.sourceItemId) || {};
    grid.append(imageControl(f, item.imageUrl, Boolean(edit.base.fileId), {item, asset: edit}));
    return panel(`第 ${index + 1} 件 · ${C.assetTypes[edit.kind].label}`, el('p', {class: 'small'}, assetLink(edit, '已保存物品')), grid);
  });
}
async function saveAssetEdits() {
  const edits = state.assetEdits.filter(hasAssetChanges);
  if (!edits.length) return;
  if (edits.some(edit => !edit.fields.name.trim())) { message('请填写物品名称', true); return; }
  setBusy(true, '正在保存物品修改…');
  let completed = 0;
  try {
    const jobs = [];
    const updates = edits.map(edit => {
      if (edit.kind === 'household') validateHousehold(edit.fields);
      const changes = assetChanges(edit);
      queueCover(jobs, edit, changes);
      return {edit, changes};
    });
    if (jobs.length) await attachCovers(jobs);
    for (const {edit, changes} of updates) {
      const current = await assetMessage('CAPTURE_ASSET_UPDATE', edit, {changes, base: edit.base});
      confirmCover(edit);
      if (!current.fileId) edit.coverUrl = '';
      const next = editableAssetFields(edit.kind, current);
      // Keep successful updates in memory so a partial retry only sends failed edits.
      edit.fields = next; edit.base = structuredClone(next);
      completed++;
    }
    render(); message(`已更新 ${completed} 件物品。`);
  } catch (error) {
    render(); message(`${completed ? `已更新 ${completed} 件；` : ''}${error.message}。未确认的修改已保留，可核实后重试。`, true);
  } finally { setBusy(false); }
}
function render() {
  const saved = state.kind === 'purchase' && Boolean(state.result);
  const title = state.kind === 'douban' ? '豆瓣书影音 · 入库预览' : saved ? '编辑已保存物品'
    : `${state.draft.platform === 'jd' ? '京东' : '淘宝'}商品 · ${C.assetTypes[state.assetKind].action}`;
  $('page-title').textContent = title;
  document.title = 'AIO Life · ' + title;
  $('editor').replaceChildren(...(editingSaved() ? savedAssetsEditor() : saved ? [panel('已保存物品', el('p', {class: 'small', role: 'status'}, savedReadError || '正在读取物品信息，完成后可直接修改…'))] : state.kind === 'douban' ? doubanEditor() : purchaseEditor()));
  const warnings = new Set([...(state.warnings || []), ...(state.preview?.warnings || [])]);
  // The initial preview can still describe a split after the user removes rows.
  warningList([...warnings].filter(w => state.kind !== 'purchase' || state.draft.items.length > 1 || !w.includes('分摊')));
  if (state.result) showResult(state.result); updateSaveState();
}
async function switchDoubanSource() {
  if (sourceChangePromise) return sourceChangePromise;
  if (sourcePendingUrl === undefined) return;
  const identity = C.identify(sourcePendingUrl);
  if (!identity || identity.kind !== 'douban') throw new Error('请填写豆瓣书籍或影视详情页链接');
  if (identity.key === C.identify(state.draft.url)?.key) { sourcePendingUrl = undefined; render(); return; }
  sourceChangePromise = (async () => {
    setBusy(true, '正在切换条目…');
    state = {kind: 'douban', scope: state.scope, warnings: [], draft: {url: identity.url, metadata: {}}, fields: {title: '', type: 1, status: 'not_started', currentProgress: 0, remark: ''}};
    sourcePendingUrl = undefined;
    updateLocation(); $('result').hidden = true; render(); message('已切换条目，请重新预览查重。');
  })();
  try { await sourceChangePromise; } finally { sourceChangePromise = undefined; setBusy(false); }
}
async function preview() {
  if (sourceChangePromise) { await sourceChangePromise; }
  if (sourcePendingUrl !== undefined) { try { await switchDoubanSource(); } catch (error) { message(error.message, true); return; } }
  if (busy || (state.kind === 'purchase' && ((state.result && !editingSaved()) || state.uncertain))) return; setBusy(true, state.kind === 'douban' ? '正在解析并查重…' : '正在检查商品信息…');
  try {
    const localChanges = state.kind === 'douban' && state.baseFields ? dirtyDouban() : {};
    const request = previewRequest();
    const response = await api(`/capture/${state.kind}/preview`, request);
    state.preview = response;
    if (state.kind === 'douban') {
      const baseline = pickDouban(response.existing?.fields || {...state.fields, ...response.draft});
      state.baseFields = structuredClone(baseline);
      state.fields = {...baseline, ...localChanges};
      state.coverImgUrl = response.draft.coverImgUrl || state.coverImgUrl;
      if (!state.didPreview) state.action = response.existing ? 'update' : 'create';
      state.didPreview = true;
    }
    state.previewFingerprint = C.stableJSON(previewRequest());
    render(); message(state.kind === 'purchase' ? '商品信息已检查' : response.existing ? '已收录，可更新记录' : '');
  } catch (error) { message(error.message, true); }
  finally { setBusy(false); }
}
function commitPayload(jobs) {
  if (state.kind === 'douban') {
    const existing = state.preview.existing;
    const fields = existing && state.action === 'update' ? dirtyDouban() : pickDouban(state.fields);
    if (!state.fields.title?.trim()) throw new Error('请填写标题');
    if (Number(state.fields.totalProgress) > 0 && Number(state.fields.currentProgress) > Number(state.fields.totalProgress)) throw new Error('当前进度不能大于总进度');
    for (const key of ['remark', 'author', 'director', 'fileId']) if (fields[key] === '') fields[key] = null;
    if (fields.rating !== undefined) fields.rating = fields.rating === '' || fields.rating === null ? null : Number(fields.rating);
    queueCover(jobs, state, fields);
    return {url: state.draft.url, action: state.action || 'create', ...(existing ? {existingId: String(existing.id), version: existing.version} : {}), fields};
  }
  const unavailable = purchaseUnavailable();
  if (unavailable) throw new Error(unavailable);
  const order = previewRequest();
  if (state.product) {
    if (!order.items[0].title?.trim()) throw new Error('请填写商品名称');
  } else {
    C.validateOrder(order);
  }
  const assets = [];
  order.items.forEach((item, index) => {
    for (let unit = 1; unit <= item.quantity; unit++) {
      const existing = existingAsset(item, unit);
      if (existing) { assets.push({sourceItemId: item.sourceItemId, unitIndex: unit, kind: existing.kind, existingId: existing.id}); continue; }
      const asset = state.assetDrafts[index]?.[unit - 1];
      if (asset?.skipped) continue;
      if (!item.sku?.trim()) throw new Error(`请为商品 ${index + 1} 粘贴有效的${order.platform === 'jd' ? '京东' : '淘宝或天猫'}商品详情页链接`);
      if (!asset?.fields.name?.trim()) throw new Error('请填写物品名称');
      const kind = state.assetKind;
      const fields = Object.fromEntries(C.assetTypes[kind].fields.filter(key => asset.fields[key] !== undefined).map(key => [key, asset.fields[key]]));
      for (const key of ['categoryId', 'type', 'typeId', 'status', 'startDate', 'endDate', 'expiryDate']) {
        if (fields[key] === '') delete fields[key];
      }
      if (kind === 'household') {
        validateHousehold(fields);
        C.householdNumbers(fields);
      }
      queueCover(jobs, asset, fields);
      assets.push({sourceItemId: item.sourceItemId, unitIndex: unit, kind, fields});
    }
  });
  if (!assets.some(asset => !asset.existingId)) throw new Error('请至少保留一件尚未加入的商品');
  return {order, amountConfirmed: true, assets};
}
async function commit(event) {
  event.preventDefault(); if (busy) return;
  if (editingSaved()) return saveAssetEdits();
  if (state.kind === 'purchase' && state.result) return;
  let dispatched = false;
  try {
    if (state.kind === 'douban' && (sourcePendingUrl !== undefined || !state.preview || state.previewFingerprint !== C.stableJSON(previewRequest()))) throw new Error('信息已修改，请重新预览与查重');
    const jobs = [];
    const payload = commitPayload(jobs);
    setBusy(true, '正在保存，请勿重复操作…');
    if (jobs.length) await attachCovers(jobs);
    if (state.uncertain && state.submission?.fingerprint !== C.stableJSON(payload)) throw new Error('上次结果不确定，不能修改内容后换请求标识重试；请先到 AIO Life 核实');
    state.submission = C.submission(state.submission, payload);
    state.submission.startedAt ||= Date.now();
    if (Date.now() - state.submission.startedAt >= 24 * 60 * 60 * 1000) throw new Error('本次请求已超过 24 小时，请先核实是否已创建物品，不要直接重试。确认后可回到来源页面重新采集');
    // A refreshed in-flight page must not silently become a new creation form.
    state.uncertain = true;
    updateLocation(true);
    dispatched = true;
    const result = await api(`/capture/${state.kind}/commit`, {...payload, idempotencyKey: state.submission.key});
    if (state.kind === 'douban' ? !result?.id : !Array.isArray(result?.assets) || !result.assets.length || result.assets.some(asset => !asset.id)) { const error = new Error('服务未返回完整记录 ID，保存结果不确定，请先到 AIO Life 核实'); error.uncertain = true; throw error; }
    for (const {owner} of jobs) confirmCover(owner);
    state.uncertain = false;
    state.result = result;
    if (state.kind === 'purchase') {
      const combined = new Map((state.existingAssets || []).map(asset => [`${asset.kind}:${asset.id}`, asset]));
      for (const asset of result.assets) combined.set(`${asset.kind}:${asset.id}`, asset);
      state.existingAssets = [...combined.values()];
      for (const asset of state.assetDrafts.flat()) delete asset.skipped;
      const createdCount = result.createdCount ?? (result.operation === 'created' ? result.assets.length : 0);
      state.result = {...result, assets: state.existingAssets, createdCount, existingCount: state.existingAssets.length - createdCount,
        operation: createdCount && state.existingAssets.length > createdCount ? 'mixed' : result.operation};
    }
    updateLocation();
    if (state.kind === 'douban') { state.baseFields = pickDouban(state.fields); state.previewFingerprint = null; }
    render(); message('');
  } catch (error) {
    if (dispatched && (error.uncertain || /超时|timeout|Failed to fetch|NetworkError|结果不确定|无法确认.*提交|结果待确认|正在处理|处理中/i.test(error.message))) { state.uncertain = true; message(error.message + '。保存结果不确定，请先核实已有记录；不会自动重试。', true); }
    else { if (dispatched) { state.uncertain = false; updateLocation(); } message(error.message, true); }
  }
  finally { setBusy(false); }
  if (state.kind === 'purchase' && state.result && !editingSaved()) await beginAssetEdits();
}
async function init() {
  try {
    config = await call({type: 'CAPTURE_CONFIG_GET'});
    C.assertHandoffProtocol(config);
    state = stateFromLocation();
    if (!state) {
      const id = new URL(location.href).searchParams.get('transfer');
      if (!id) throw new Error('请回到来源页面重新采集；如之前提交过，请先到 AIO Life 核实结果');
      state = await call({type: 'CAPTURE_TAKE', id});
    }
    if (state.scope !== config.scope) throw new Error('连接账号或服务已变化，请回到来源页面重新采集');
    updateLocation();
    if (state.kind === 'douban') {
      state.fields ||= {...state.draft.metadata, status: 'not_started', currentProgress: 0, remark: ''}; state.fields.type ||= 1;
      state.coverImgUrl ||= state.draft.metadata.coverImgUrl; delete state.fields.coverImgUrl;
    } else {
      if (!state.result) C.assertAssetKind(state.assetKind);
      state.assetDrafts ||= [];
      if (state.result) state.existingAssets = state.result.assets;
      const seen = new Set();
      state.draft.items.forEach((item, index) => { if (!item.sourceItemId || seen.has(item.sourceItemId)) item.sourceItemId = `local:${index}:${crypto.randomUUID()}`; seen.add(item.sourceItemId); });
      state.warnings = (state.warnings || []).filter(warning => !/明细标识|账单|支出/.test(warning));
    }
    $('source-description').textContent = '';
    $('preview').hidden = state.kind === 'purchase';
    $('preview').textContent = '预览与查重';
    $('edit-saved').addEventListener('click', beginAssetEdits);
    $('remaining-assets').addEventListener('click', () => {
      if (editingSaved() && state.assetEdits.some(hasAssetChanges) && !confirm('切换会放弃尚未保存的修改，继续吗？')) return;
      state.result = null;
      delete state.assetEdits;
      $('result').hidden = true;
      render();
      message('已保存物品不会重复加入。');
    });
    $('preview').addEventListener('click', preview); $('capture-form').addEventListener('submit', commit);
    render();
    if (!config.configured) { message('请先从浏览器工具栏打开插件并连接 AIO Life，然后重新采集。', true); return; }
    if (state.kind === 'purchase') {
      setBusy(true, '正在读取分类…');
      try {
        options = await api('/capture/options');
        render();
        const unavailable = purchaseUnavailable();
        message(unavailable, Boolean(unavailable));
      } catch (error) { message('分类选项加载失败：' + error.message + '。请重新打开采集页面后重试。', true); }
      finally { setBusy(false); }
    }
    if (state.kind === 'purchase' && !state.result && !purchaseUnavailable()) await lookupPurchaseAssets();
    if (state.result) {
      showResult(state.result);
      if (state.kind === 'purchase') await beginAssetEdits();
    }
    else if (state.uncertain) message('上次保存结果不确定，请先到 AIO Life 核实记录；不会自动重试。', true);
    else if (!state.preview && state.kind === 'douban') await preview();
  } catch (error) { message(error.message, true); $('page-title').textContent = '无法打开录入页面'; $('capture-form').hidden = true; }
}
init();
