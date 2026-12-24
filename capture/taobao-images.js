/* Only product gallery and order thumbnails. Never scan reviews, ads or recommendations. */
(function (root) {
  'use strict';
  const origins = ['https://item.taobao.com/*', 'https://detail.tmall.com/*'];
  function productUrl(sku) {
    if (typeof sku !== 'string' || !/^\d{1,30}$/.test(sku)) throw new Error('淘宝商品编号无效');
    return 'https://item.taobao.com/item.htm?id=' + sku;
  }
  function normalize(value) {
    if (!value) return;
    try {
      const url = new URL(value, 'https://item.taobao.com/');
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
          !/(^|\.)(alicdn|taobaocdn)\.com$/.test(url.hostname)) return;
      url.protocol = 'https:';
      url.hash = ''; url.search = '';
      // Alibaba CDN appends resizing, quality and format suffixes to the original filename.
      url.pathname = url.pathname.replace(/(\.(?:jpe?g|png|webp|gif))_[^/]*$/i, '$1');
      if (/\.(?:jpe?g|png|webp|gif)$/i.test(url.pathname)) return url.href;
    } catch { /* Ignore missing or malformed images. */ }
  }
  function unique(values) {
    return [...new Set(values.map(normalize).filter(Boolean))].slice(0, 30);
  }
  function images(nodes) {
    const values = [];
    for (const node of nodes) {
      for (const attr of ['data-src', 'data-original', 'src', 'content']) values.push(node.getAttribute(attr));
      const bg = node.style?.backgroundImage?.match(/^url\(["']?([^"')]+)["']?\)$/i);
      if (bg) values.push(bg[1]);
    }
    return unique(values);
  }
  function orderImage(row) {
    return images(row.querySelectorAll('a[class*="image--"], a[style*="background-image"], img'))[0];
  }
  function fromDocument(doc) {
    const gallery = images(doc.querySelectorAll('#mainPicImageEl, #picGalleryEle img[class*="thumbnailPic"], #picGalleryEle img[class*="mainPic"], #J_UlThumb img, #J_ImgBooth'));
    return gallery.length ? gallery : images(doc.querySelectorAll('meta[property="og:image"]'));
  }
  root.AioTaobaoImages = {origins, productUrl, normalize, unique, orderImage, fromDocument};
  if (typeof module !== 'undefined') module.exports = root.AioTaobaoImages;
})(globalThis);
