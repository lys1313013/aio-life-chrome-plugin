const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { webcrypto } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const read = file => readFileSync(path.join(root, file), 'utf8');
const tags = [
  ['待看', 'not_started'],
  ['已看', 'completed'],
  ['学习中', 'in_progress'],
  ['暂停', 'on_hold']
];

const bvid = 'BV1AbCdEfGh2';
const marked = { id: '9007199254740993', bvid, status: 'in_progress' };
const popupSender = {id: 'test', url: 'chrome-extension://test/popup.html'};

function worker({ ok = true, result = { code: 0, data: null }, lookup = {code: 0, data: null},
                  deletion = {code: 0, data: true} } = {}) {
  const calls = [];
  let listener;
  const context = vm.createContext({
    console: { log() {}, error() {} },
    URL, TextEncoder, crypto: webcrypto, AbortSignal, FormData,
    chrome: {
      storage: { local: { get: async () => ({ authToken: 'TEST-ONLY-TOKEN', apiBaseUrl: 'https://api.test.invalid/api' }) } },
      runtime: { id: 'test', getURL: file => 'chrome-extension://test/' + file,
        onMessage: { addListener: fn => listener = fn } }
    },
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (url.startsWith('https://api.bilibili.com/')) {
        return { ok: true, json: async () => ({ code: 0, data: {
          title: '测试视频', pic: 'https://i0.hdslb.com/test.jpg',
          duration: 200, videos: 2, owner: { name: '测试作者' },
          pages: [{ page: 1, duration: 100 }, { page: 2, duration: 100 }]
        } }) };
      }
      if (url === `https://api.test.invalid/api/b-video/by-bvid?bvid=${bvid}`) {
        assert.equal(options.method, 'GET');
        return {ok: true, json: async () => lookup};
      }
      if (options.method === 'DELETE') {
        assert.equal(url, `https://api.test.invalid/api/b-video/${marked.id}`);
        if (deletion.code === 0 && deletion.data === true) lookup.data = null;
        return {ok: true, json: async () => deletion};
      }
      assert.equal(url, 'https://api.test.invalid/api/b-video/tagVideo');
      if (ok && result.code === 0 && result.data !== false) {
        lookup.data = {...marked, status: JSON.parse(options.body).status};
      }
      return { ok, json: async () => result };
    }
  });
  for (const file of ['shared/config.js', 'shared/api.js', 'bilibili/background.js']) vm.runInContext(read(file), context, {filename: file});
  return {
    calls,
    config: () => context.AioConfig.read(),
    send: (message, sender = popupSender) => new Promise(resolve => listener(message, sender, resolve)),
    tag(tag) { return this.send({ type: 'SYNC_TAG', data: { bvid: 'BVtarget', tag, p: '2', currentTime: 25 } }); }
  };
}

for (const [tag, status] of tags) {
  test(`标记${tag}发送当前字符串状态及 DTO 字段，保留分 P 与累计观看时长`, async () => {
    const app = worker();
    const response = await app.tag(tag);
    assert.equal(response.success, true);
    assert.equal(response.data.totalProgress, 63);
    const request = app.calls.at(-1);
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.credentials, 'omit');
    assert.equal(request.options.redirect, 'error');
    assert.equal(request.options.signal, undefined);
    assert.deepEqual(JSON.parse(request.options.body), {
      bvid: 'BVtarget', title: '测试视频', url: 'https://bilibili.com/video/BVtarget?p=2',
      cover: 'https://i0.hdslb.com/test.jpg', durationSeconds: 200, episodes: 2,
      currentEpisode: 2, status, notes: '', ownerName: '测试作者', watchedDurationSeconds: 125
    });
  });
}

test('未知标记和无对应字段的收藏在请求前拒绝', async () => {
  for (const tag of ['收藏', '不存在', undefined, 'toString']) {
    const app = worker();
    assert.equal((await app.tag(tag)).success, false);
    assert.equal(app.calls.length, 0);
  }
});

test('标记接口的 HTTP、业务、异常响应和重复添加均向调用方返回失败', async () => {
  for (const options of [
    { ok: false },
    { result: { code: 100400, message: '请求体格式错误' } },
    { result: { code: '0' } },
    { result: {} },
    { result: { code: 0, data: false } },
    { result: { code: 100001, message: '该视频已存在，无法重复添加' } }
  ]) {
    const app = worker(options);
    const response = await app.tag('待看');
    assert.equal(response.success, false);
    assert.equal(response.error, options.result?.message || '标记视频失败');
    assert.equal(app.calls.length, 2, '不自动重试写入或改为更新已有视频');
  }
});

async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('UI did not settle');
}

async function popup(app) {
  const dom = new JSDOM(read('popup.html'), { url: 'https://extension.test/popup.html', runScripts: 'outside-only' });
  const w = dom.window;
  w.chrome = {
    runtime: { sendMessage: async message => {
      if (message.type === 'CAPTURE_CONFIG_GET') {
        const {base, scope} = await app.config();
        return {success: true, data: {base, scope, configured: true}};
      }
      return app.send(message);
    } },
    tabs: { query: async () => [{ id: 1, title: '测试视频', url: `https://www.bilibili.com/video/${bvid}?p=2` }] }
  };
  w.eval(read('shared/config.js'));
  w.eval(read('capture/core.js'));
  w.eval(read('popup.js'));
  await until(() => /^(未添加|已添加|查询失败)/.test(w.document.querySelector('#video-state').textContent));
  return dom;
}

test('弹窗四种状态经真实后台脚本生成正确请求，成功后展示所选状态', async () => {
  for (const [tag, status] of tags) {
    const app = worker();
    const dom = await popup(app);
    try {
      const doc = dom.window.document;
      assert.deepEqual([...doc.querySelectorAll('.tag-item')].map(item => item.dataset.tag), tags.map(([label]) => label));
      const button = doc.querySelector(`[data-tag="${tag}"]`);
      button.click();
      assert.equal(button.getAttribute('aria-busy'), 'true');
      button.click();
      await until(() => doc.querySelector('#video-state').textContent === `已添加 · ${tag}`);
      assert.equal(doc.querySelector('#status').textContent, `已同步为「${tag}」`);
      assert.equal(doc.querySelector('#remove-video').hidden, false);
      const writes = app.calls.filter(call => call.options?.method === 'POST');
      assert.equal(writes.length, 1, '请求中重复点击不产生额外写入');
      assert.equal(JSON.parse(writes[0].options.body).status, status);
      assert.equal(button.classList.contains('is-selected'), true);
    } finally { dom.window.close(); }
  }
});

test('弹窗标记失败展示后端原因，恢复按钮并允许用户重试', async () => {
  const app = worker({ result: { code: 100400, message: '参数校验失败' } });
  const dom = await popup(app);
  try {
    const doc = dom.window.document;
    const button = doc.querySelector('[data-tag="待看"]');
    button.click();
    await until(() => doc.querySelector('#status').textContent === '参数校验失败' && !button.disabled);
    assert.equal(button.disabled, false);
    assert.equal(button.hasAttribute('aria-busy'), false);
    assert.equal(button.classList.contains('is-selected'), false);
    button.click();
    const writes = () => app.calls.filter(call => call.options?.method === 'POST');
    await until(() => writes().length === 2 && !button.disabled);
    assert.equal(JSON.parse(writes().at(-1).options.body).status, 'not_started');
  } finally { dom.window.close(); }
});

test('已有记录显示状态，不重复添加，取消不写入，确认移除后可以重新添加', async () => {
  const app = worker({lookup: {code: 0, data: marked}});
  const dom = await popup(app);
  try {
    const doc = dom.window.document;
    const remove = doc.querySelector('#remove-video');
    const confirm = doc.querySelector('#confirm-remove');
    const tags = [...doc.querySelectorAll('.tag-item')];
    assert.equal(doc.querySelector('.tag-section').hidden, false);
    assert.equal(doc.querySelector('.capture-section').hidden, true);
    assert.equal(doc.querySelector('.auto-sync-setting').hidden, true);
    assert.match(doc.querySelector('#video-part').textContent, /第 2 P/);
    assert.equal(doc.querySelector('#video-state').textContent, '已添加 · 学习中');
    assert.equal(doc.querySelector('.is-selected').dataset.tag, '学习中');
    assert.ok(tags.every(item => item.disabled));
    tags[0].click();
    remove.click();
    assert.equal(doc.querySelector('#remove-confirmation').hidden, false);
    assert.equal(doc.querySelector('#remove-title').textContent, '测试视频');
    doc.querySelector('#cancel-remove').click();
    assert.equal(app.calls.length, 1);
    remove.click();
    confirm.click();
    confirm.click();
    await until(() => doc.querySelector('#video-state').textContent === '未添加');
    assert.equal(remove.hidden, true);
    assert.ok(tags.every(item => !item.disabled));
    assert.equal(doc.querySelector('.is-selected'), null);
    assert.deepEqual(app.calls.map(call => call.options.method), ['GET', 'GET', 'DELETE']);
    tags[0].click();
    await until(() => doc.querySelector('#video-state').textContent === '已添加 · 待看');
  } finally { dom.window.close(); }
});

test('查询失败不可添加，重试读取已有记录，移除失败保留状态', async () => {
  const lookup = {code: 113000, message: '查询失败'};
  const app = worker({lookup, deletion: {code: 0, data: false, message: '移除失败'}});
  const dom = await popup(app);
  try {
    const doc = dom.window.document;
    assert.equal(doc.querySelector('#video-state').textContent, '查询失败');
    assert.ok(doc.querySelector('.tag-item').disabled);
    assert.ok(doc.querySelector('#remove-video').hidden);
    Object.assign(lookup, {code: 0, data: marked});
    doc.querySelector('#retry-video').click();
    await until(() => !doc.querySelector('#remove-video').hidden);
    doc.querySelector('#remove-video').click();
    doc.querySelector('#confirm-remove').click();
    await until(() => doc.querySelector('#video-notice-text').textContent === '移除失败' && !doc.querySelector('#remove-video').hidden);
    assert.equal(doc.querySelector('#video-state').textContent, '已添加 · 学习中');
    assert.ok(doc.querySelector('.tag-item').disabled);
  } finally { dom.window.close(); }
});

test('旧后台能查视频但不支持移除时，弹窗直接提供重新加载入口，不发送移除消息', async () => {
  const app = worker({lookup: {code: 0, data: marked}});
  const send = app.send;
  app.send = async message => {
    const reply = await send(message);
    if (message.type === 'GET_PROGRESS') delete reply.canRemoveVideo;
    return reply;
  };
  const dom = await popup(app);
  try {
    const doc = dom.window.document;
    let reloads = 0;
    dom.window.chrome.runtime.reload = () => reloads++;
    assert.equal(doc.querySelector('#video-state').textContent, '已添加 · 学习中');
    assert.ok(doc.querySelector('#remove-video').hidden);
    assert.equal(doc.querySelector('#reload-extension').hidden, false);
    assert.match(doc.querySelector('#video-notice-text').textContent, /后台不支持移除/);
    assert.equal(reloads, 0);
    doc.querySelector('#reload-extension').click();
    assert.equal(reloads, 1);
    assert.deepEqual(app.calls.map(call => call.options.method), ['GET']);
  } finally { dom.window.close(); }
});

test('移除消息无回执时只查一次最终状态，区分未执行和已删除，不重发写入', async () => {
  for (const executed of [false, true]) {
    const app = worker({lookup: {code: 0, data: marked}});
    const send = app.send;
    let attempts = 0;
    app.send = async message => {
      if (message.type !== 'REMOVE_VIDEO') return send(message);
      attempts++;
      if (executed) await send(message);
      return undefined;
    };
    const dom = await popup(app);
    try {
      const doc = dom.window.document;
      doc.querySelector('#remove-video').click();
      doc.querySelector('#confirm-remove').click();
      await until(() => executed ? doc.querySelector('#video-state').textContent === '未添加'
        : !doc.querySelector('#reload-extension').hidden);
      assert.equal(attempts, 1);
      assert.equal(doc.querySelector('.tag-item').disabled, !executed);
      assert.equal(doc.querySelector('#remove-video').hidden, executed);
      assert.equal(doc.querySelector('#reload-extension').hidden, executed);
      assert.deepEqual(app.calls.map(call => call.options.method), executed
        ? ['GET', 'GET', 'DELETE', 'GET'] : ['GET', 'GET']);
    } finally { dom.window.close(); }
  }
});

test('旧后端拒绝移除时在标记区域提示更新后端，不误报插件版本问题', async () => {
  const app = worker({lookup: {code: 0, data: marked}, deletion: {code: 100400, message: '浏览器插件没有此接口权限'}});
  const dom = await popup(app);
  try {
    const doc = dom.window.document;
    doc.querySelector('#remove-video').click();
    doc.querySelector('#confirm-remove').click();
    await until(() => doc.querySelector('#video-notice-text').textContent.includes('请更新后端'));
    assert.equal(doc.querySelector('#video-state').textContent, '已添加 · 学习中');
    assert.ok(doc.querySelector('#reload-extension').hidden);
  } finally { dom.window.close(); }
});

test('仅弹窗确认的原账号和原记录可移除，拒绝网页消息、切换账号或记录被替换', async () => {
  const app = worker({lookup: {code: 0, data: marked}});
  const {scope} = await app.config();
  const message = {type: 'REMOVE_VIDEO', bvid, id: marked.id, scope};
  assert.equal((await app.send(message, {id: 'test', url: 'https://www.bilibili.com/'})).success, false);
  assert.equal((await app.send({...message, scope: 'other'})).success, false);
  assert.equal((await app.send({...message, id: 123})).success, false);
  assert.equal(app.calls.length, 0);
  assert.equal((await app.send({...message, id: '9007199254740992'})).success, false);
  assert.deepEqual(app.calls.map(call => call.options.method), ['GET']);
});

test('B站页面菜单与弹窗状态一致，点击后经后台发送正确状态', async () => {
  for (const [tag, status] of tags) {
    const app = worker();
    const dom = new JSDOM('<ul class="more-ops-list"></ul>', {
      url: 'https://www.bilibili.com/video/BVtarget?p=2', runScripts: 'outside-only', pretendToBeVisual: true
    });
    const w = dom.window;
    const observers = [];
    w.MutationObserver = class extends w.MutationObserver {
      constructor(callback) { super(callback); observers.push(this); }
    };
    w.console = { log() {}, error() {} };
    w.chrome = { runtime: { sendMessage: (message, callback) => {
      if (message.type === 'SYNC_PROGRESS') callback({ success: true, data: { code: 0, skipped: true } });
      else app.send(message).then(callback);
    } } };
    try {
      w.eval(read('bilibili/content.js'));
      await until(() => w.document.querySelector('.aiolife-sub-item'));
      assert.deepEqual([...w.document.querySelectorAll('.aiolife-sub-item')].map(item => item.dataset.tag), tags.map(([label]) => label));
      w.document.querySelector(`[data-tag="${tag}"]`).click();
      await until(() => w.document.querySelector('.aiolife-toast')?.textContent.includes(`已标记为「${tag}」`));
      assert.equal(JSON.parse(app.calls.at(-1).options.body).status, status);
    } finally {
      observers.forEach(observer => observer.disconnect());
      w.close();
    }
  }
});
