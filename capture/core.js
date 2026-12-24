/* Shared capture primitives. No cookies or page credentials leave the content script. */
(function (root) {
  'use strict';
  // Bump when the editor and background handoff contract changes.
  const HANDOFF_PROTOCOL = 'memory-transfer-v3';
  function assertHandoffProtocol(config) {
    if (config?.handoffProtocol !== HANDOFF_PROTOCOL) throw new Error('插件页面与后台版本不一致，请到 chrome://extensions 重新加载 AIO Life，再回到来源页面重新采集。');
  }
  // One purchase entry determines the editor, attachment purpose and saved record route.
  const assetTypes = {
    device: {
      label: '设备', action: '加入设备', cover: 'device', api: '/device', web: '/my-hub/device?id=',
      fields: ['name', 'type', 'status', 'remark', 'fileId'],
    },
    wardrobe: {
      label: '衣物', action: '加入衣橱', cover: 'wardrobe_item', api: '/wardrobe/items', web: '/wardrobe?id=',
      fields: ['name', 'categoryId', 'brand', 'color', 'size', 'remark', 'fileId'],
    },
    household: {
      label: '生活用品', action: '加入生活用品', cover: 'household_item', api: '/household/items', web: '/household?edit=',
      fields: ['name', 'typeId', 'brand', 'color', 'location', 'status', 'startDate', 'endDate', 'expiryDate',
        'afterOpenMonths', 'replacementDays', 'remark', 'fileId'],
    },
  };
  function isAssetKind(kind) {
    return typeof kind === 'string' && Object.hasOwn(assetTypes, kind);
  }
  function assertAssetKind(kind) {
    if (!isAssetKind(kind)) throw new Error('录入入口无效，请回到来源页面重新打开插件');
  }
  // Household IDs stay strings. Status and use periods must be JSON integers, including status zero.
  function householdNumbers(fields) {
    for (const [key, min, max] of [['status', 0, 3], ['afterOpenMonths', 1, 1200], ['replacementDays', 1, 36525]]) {
      if (!Object.hasOwn(fields, key) || (fields[key] == null && key !== 'status')) continue;
      const value = Number(fields[key]);
      if (!/^\d+$/.test(String(fields[key])) || !Number.isInteger(value) || value < min || value > max) throw new Error('请核对生活用品的状态和使用周期');
      fields[key] = value;
    }
  }
  function taobaoProduct(value) {
    let url; try { url = new URL(value); } catch { return; }
    if (!['https:', 'http:'].includes(url.protocol) || url.port || url.username || url.password) return;
    if (url.hostname === 'a.m.taobao.com') return url.pathname.match(/^\/i(\d{1,30})\.htm$/)?.[1];
    if (!['item.taobao.com', 'detail.tmall.com'].includes(url.hostname) || url.pathname !== '/item.htm') return;
    const ids = url.searchParams.getAll('id');
    if (ids.length === 1 && /^\d{1,30}$/.test(ids[0])) return ids[0];
  }
  function identify(value) {
    let url; try { url = new URL(value); } catch { return null; }
    if (!['https:', 'http:'].includes(url.protocol)) return null;
    const productId = taobaoProduct(url);
    if (productId) {
      const host = url.hostname === 'detail.tmall.com' ? url.hostname : 'item.taobao.com';
      return {kind: 'purchase', platform: 'taobao', productId, key: 'taobao:product:' + productId, url: 'https://' + host + '/item.htm?id=' + productId};
    }
    const subject = url.pathname.match(/^\/subject\/(\d+)\/?$/);
    if (subject && ['book.douban.com', 'movie.douban.com'].includes(url.hostname)) return {kind: 'douban', mediaType: url.hostname.startsWith('book.') ? 'book' : 'movie', key: `${url.hostname}:${subject[1]}`, url: `https://${url.hostname}/subject/${subject[1]}/`};
    if ((url.hostname === 'jd.com' || url.hostname.endsWith('.jd.com')) && (/(?:order|detail)/i.test(url.pathname) || (url.hostname === 'details.jd.com' && url.pathname === '/normal/item.action'))) return {kind: 'purchase', platform: 'jd', key: url.origin + url.pathname + url.search, url: url.href};
    if ((url.hostname === 'taobao.com' || url.hostname.endsWith('.taobao.com') || url.hostname.endsWith('.tmall.com')) && /(?:order|detail)/i.test(url.pathname)) return {kind: 'purchase', platform: 'taobao', key: url.origin + url.pathname + url.search, url: url.href};
    return null;
  }
  function money(value, optional = false) {
    if ((value === '' || value == null) && optional) return undefined;
    const raw = String(value ?? '').trim();
    if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(raw)) throw new Error('金额须为非负数，最多 2 位小数，不支持科学计数法');
    const [whole, part = ''] = raw.split('.');
    return `${BigInt(whole)}.${part.padEnd(2, '0')}`;
  }
  function cents(value) { return BigInt(money(value).replace('.', '')); }
  function fromCents(value) { return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`; }
  function allocate(total, weights) {
    const amount = cents(total), values = weights.map(value => cents(value || '0'));
    let sum = values.reduce((a, b) => a + b, 0n);
    if (!sum) { values.fill(1n); sum = BigInt(values.length); }
    if (!sum) throw new Error('请先添加商品');
    const allocations = values.map(value => amount * value / sum);
    let rest = amount - allocations.reduce((a, b) => a + b, 0n);
    const ranks = values.map((value, index) => ({index, remainder: amount * value % sum})).sort((a, b) => a.remainder > b.remainder ? -1 : a.remainder < b.remainder ? 1 : a.index - b.index);
    for (const row of ranks) { if (rest-- <= 0n) break; allocations[row.index]++; }
    return allocations.map(fromCents);
  }
  function stableJSON(value) {
    if (Array.isArray(value)) return `[${value.map(stableJSON).join(',')}]`;
    if (value && typeof value === 'object') return `{${Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${stableJSON(value[key])}`).join(',')}}`;
    return JSON.stringify(value);
  }
  function submission(previous, payload, uuid = () => crypto.randomUUID()) {
    const fingerprint = stableJSON(payload);
    return previous?.fingerprint === fingerprint ? previous : {fingerprint, key: uuid()};
  }
  function validateOrder(order) {
    if (order.items?.length > 100) throw new Error('单次最多录入 100 行商品');
    if (!order.items?.length) throw new Error('请至少添加一件商品');
    const keys = new Set();
    for (const item of order.items) {
      if (!item.sourceItemId?.trim() || keys.has(item.sourceItemId)) throw new Error('商品行标识重复或缺失，请重新采集商品');
      keys.add(item.sourceItemId);
      if (!item.title?.trim()) throw new Error('请填写商品名称');
      if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 100) throw new Error('商品数量必须为 1～100 的整数');
    }
    const total = cents(order.paidAmount);
    if (order.items.length > 1 && order.items.reduce((sum, item) => sum + cents(item.paidAmount), 0n) !== total) {
      throw new Error('各商品行实付合计须等于订单实付（请计入优惠、运费分摊）');
    }
  }
  root.AioCapture = {HANDOFF_PROTOCOL, assertHandoffProtocol, isAssetKind, assertAssetKind, assetTypes, householdNumbers, identify, taobaoProduct, money, cents, fromCents, allocate, stableJSON, submission, validateOrder};
  if (typeof module !== 'undefined') module.exports = root.AioCapture;
})(globalThis);
