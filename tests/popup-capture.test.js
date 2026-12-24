const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const {HANDOFF_PROTOCOL} = require('../capture/core.js');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const capture = {kind: 'douban', sourceKey: 'movie.douban.com:1300267', draft: {url: 'https://movie.douban.com/subject/1300267/', metadata: {title: '乱世佳人', type: 1}}, warnings: []};
const jdOrder = 'https://details.jd.com/normal/item.action?orderid=1234567';

async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Popup did not settle');
}

async function popup({
  url = capture.draft.url,
  query = async () => [{id: 7, title: '测试页面标题', url}],
  protocolAt = () => HANDOFF_PROTOCOL,
  settings = {},
} = {}) {
  const dom = new JSDOM(read('popup.html'), {url: 'https://extension.test/popup.html', runScripts: 'outside-only'});
  const w = dom.window, calls = [], scripts = [];
  const close = w.close.bind(w);
  let configReads = 0, closed = false;
  w.close = () => { closed = true; };
  w.chrome = {
    runtime: {sendMessage: async message => {
      calls.push(structuredClone(message));
      if (message.type === 'DOUBAN_AUTO_SETTINGS_GET') return {success: true, data: {enabled: false}};
      if (message.type === 'CAPTURE_CONFIG_GET') return {success: true, data: {base: 'https://api.test.invalid/api', configured: true, handoffProtocol: protocolAt(++configReads), ...settings}};
      if (message.type === 'CAPTURE_AUTH_CONNECT') {
        return {success: true, data: {...settings, configured: true, account: '插件测试账号'}};
      }
      if (message.type === 'CAPTURE_OPEN') return {success: true, data: {id: 'capture-transfer'}};
      throw new Error('Unexpected message: ' + message.type);
    }},
    tabs: {query},
    scripting: {executeScript: async options => { scripts.push(options); return options.files ? [] : [{result: structuredClone(capture)}]; }}
  };
  w.eval(read('shared/config.js'));
  w.eval(read('capture/core.js'));
  w.eval(read('popup.js'));
  await until(() => !w.document.querySelector('#toggle-settings').disabled);
  return {dom, calls, scripts, close, get closed() { return closed; }};
}

test('only Douban movie details show and read automatic sync settings', async () => {
  for (const [url, action, sync] of [
    [jdOrder, '录入设备／衣柜', false],
    ['https://detail.tmall.com/item.htm?id=123&skuId=456', '录入设备／衣柜', false],
    ['https://item.taobao.com/item.htm?id=123', '录入设备／衣柜', false],
    ['https://detail.tmall.com/item.htm?skuId=456', '', false],
    ['https://trade.taobao.com/trade/detail/trade_order_detail.htm?bizOrderId=123', '录入设备／衣柜', false],
    ['https://book.douban.com/subject/123/', '加入阅读', false],
    [capture.draft.url, '加入观影', true],
    ['https://movie.douban.com/top250', '', false],
    ['https://item.jd.com/123.html', '', false],
  ]) {
    const ctx = await popup({url});
    try {
      const doc = ctx.dom.window.document;
      assert.equal(doc.querySelector('.capture-section').hidden, !action, url);
      assert.equal(doc.querySelector('#capture-page').textContent, action, url);
      assert.equal(doc.querySelector('#capture-page').disabled, !action, url);
      assert.equal(doc.querySelector('#unsupported-page').hidden, Boolean(action), url);
      assert.equal(doc.querySelector('.tag-section').hidden, true, url);
      assert.equal(doc.querySelector('.auto-sync-setting').hidden, !sync, url);
      assert.equal(ctx.calls.filter(message => message.type === 'DOUBAN_AUTO_SETTINGS_GET').length, Number(sync), url);
      assert.doesNotMatch(doc.body.textContent, /当前页面|测试页面标题/);
    } finally { ctx.close(); }
  }
});

test('connection settings stay collapsed until the header button is used', async () => {
  const ctx = await popup({url: jdOrder, settings: {account: '测试账号'}});
  try {
    const doc = ctx.dom.window.document;
    const toggle = doc.querySelector('header #toggle-settings');
    const panel = doc.getElementById(toggle.getAttribute('aria-controls'));
    assert.equal(panel.hidden, true);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    toggle.click();
    assert.equal(panel.hidden, false);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(panel.querySelector('#auth-state').textContent, '测试账号');
    toggle.click();
    assert.equal(panel.hidden, true);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  } finally { ctx.close(); }
});

test('connection settings remain available when the tab cannot be read', async () => {
  const ctx = await popup({query: async () => { throw new Error('Tab unavailable'); }});
  try {
    const doc = ctx.dom.window.document;
    assert.match(doc.querySelector('#unsupported-page').textContent, /无法读取标签页/);
    assert.equal(doc.querySelector('.capture-section').hidden, true);
    assert.equal(doc.querySelector('.auto-sync-setting').hidden, true);
    doc.querySelector('#toggle-settings').click();
    assert.equal(doc.querySelector('#auth-settings').hidden, false);
  } finally { ctx.close(); }
});

test('an unconnected custom service opens Token settings before extracting an order', async () => {
  const ctx = await popup({url: jdOrder, settings: {configured: false, webLogin: false}});
  try {
    const doc = ctx.dom.window.document;
    assert.equal(doc.querySelector('#auth-settings').hidden, true);
    doc.querySelector('#capture-page').click();
    assert.equal(doc.querySelector('#auth-settings').hidden, false);
    assert.equal(doc.activeElement.id, 'auth-token');
    assert.equal(ctx.scripts.length, 0);
  } finally { ctx.close(); }
});

test('capture rechecks background protocol before extracting a page or opening the editor', async () => {
  for (const protocol of [undefined, 'obsolete']) {
    const ctx = await popup({protocolAt: read => read === 1 ? HANDOFF_PROTOCOL : protocol});
    try {
      const doc = ctx.dom.window.document;
      doc.querySelector('#capture-page').click();
      await until(() => doc.querySelector('#status').textContent.includes('chrome://extensions'));
      assert.match(doc.querySelector('#status').textContent, /重新加载 AIO Life.*来源页面重新采集/);
      assert.equal(ctx.calls.filter(message => message.type === 'CAPTURE_CONFIG_GET').length, 2);
      assert.equal(ctx.calls.some(message => message.type === 'CAPTURE_OPEN'), false);
      assert.equal(ctx.scripts.length, 0);
      assert.equal(doc.querySelector('#capture-page').disabled, false);
      assert.equal(ctx.closed, false);
    } finally { ctx.close(); }
  }
});

test('current capture protocol extracts Douban data and opens one editor', async () => {
  const ctx = await popup();
  try {
    ctx.dom.window.document.querySelector('#capture-page').click();
    await until(() => ctx.closed);
    assert.equal(ctx.calls.filter(message => message.type === 'CAPTURE_CONFIG_GET').length, 2);
    assert.deepEqual(ctx.calls.filter(message => message.type === 'CAPTURE_OPEN'), [{type: 'CAPTURE_OPEN', capture}]);
    assert.equal(ctx.scripts.length, 2);
    assert(ctx.scripts.every(options => options.target.tabId === 7));
  } finally { ctx.close(); }
});

test('opening the unconnected official extension starts the AIO Life flow automatically', async () => {
  const ctx = await popup({settings: {
    base: 'https://aiolife.top/api', configured: false, webLogin: true, autoLogin: true,
  }});
  try {
    await until(() => ctx.dom.window.document.querySelector('#auth-state').textContent === '插件测试账号');
    assert.equal(ctx.calls.filter(message => message.type === 'CAPTURE_AUTH_CONNECT').length, 1);
  } finally { ctx.close(); }
});
