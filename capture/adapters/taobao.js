(function (root) {
  'use strict';
  const A = root.AioAdapters;
  function product(doc, identity) {
    const sku = identity.productId;
    const title = A.first(doc, ['[class*="mainTitle--"]', 'h1', '.tb-main-title']) ||
      doc.querySelector('meta[property="og:title"]')?.content || doc.title.replace(/[-_](?:tmall\.com天猫|淘宝网)\s*$/i, '').trim();
    const images = root.AioTaobaoImages.fromDocument(doc);
    const selected = [], fields = {};
    for (const node of doc.querySelectorAll('#skuOptionsArea [class*="isSelected--"] [class*="valueItemText--"], .tb-sku .tb-selected span')) {
      const value = A.text(node);
      if (!value) continue;
      selected.push(value);
      const label = node.closest('[class*="skuItemClip"]')?.querySelector('[title]')?.title;
      if (/^颜色(分类)?$/.test(label)) fields.color = value;
      if (/^尺[码寸]$/.test(label)) fields.size = value;
    }
    const brand = [...doc.querySelectorAll('[class*="generalParamsInfoItemTitle--"]')].find(node => A.text(node) === '品牌');
    if (brand) fields.brand = A.text(brand.nextElementSibling);
    const price = A.first(doc, ['[class*="highlightPrice--"] [class*="text--"]', '#J_StrPrice .tb-rmb-num']);
    const item = {sourceItemId: 'product:' + sku, sku, title, spec: selected.join(';') || undefined, quantity: 1};
    const draft = {platform: 'taobao', sourceUrl: identity.url, orderStatus: 'unknown', items: [item],
      shopName: A.first(doc, ['[class*="shopName--"]', '.tb-shop-name']) || undefined};
    // Keep the gallery and suggestions out of the purchase API payload.
    return {kind: 'purchase', draft, product: {images, fields, price: /^\d+(?:\.\d{1,2})?$/.test(price) ? price : undefined},
      warnings: ['商品页只显示当前选中的规格，请核对实际购买信息。无订单号，重复采集会新增物品。'], adapterVersion: 'taobao-product-1'};
  }
  A.taobao = (doc, url) => {
    const identity = root.AioCapture.identify(url);
    if (identity?.productId) return product(doc, identity);
    const result = A.order(doc, url, 'taobao', ['.trade-order-detail-order-info',
      '[data-sub-order-id]', '[data-suborderid]', '.order-item', '.item-list .item', 'table tbody tr', '[class*="suborder"]', '[class*="orderItem"]']);
    const {draft, warnings} = result;
    if (draft.items.length === 1 && draft.paidAmount && !draft.items[0].paidAmount && ['completed', 'paid'].includes(draft.orderStatus)) {
      draft.items[0].paidAmount = draft.paidAmount;
      warnings.push('只识别到一行商品，已填入整单实付，请核对数量和金额。');
    }
    return result;
  };
  if (typeof module !== 'undefined') module.exports = A.taobao;
})(globalThis);
