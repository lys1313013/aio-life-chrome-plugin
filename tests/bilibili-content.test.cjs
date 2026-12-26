const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const content = readFileSync(path.join(__dirname, '..', 'bilibili/content.js'), 'utf8');
const video = '/video/BV1AbCdEfGh2';
const menu = '<ul class="more-ops-list"></ul>';
const success = { success: true, data: { code: 0, skipped: false, totalProgress: 75 } };

function installClock(w) {
  let now = 0;
  let id = 0;
  const timers = new Map();
  w.setTimeout = (run, delay) => {
    timers.set(++id, { run, at: now + delay });
    return id;
  };
  w.clearTimeout = key => timers.delete(key);
  return {
    get pending() { return timers.size; },
    advance(ms) {
      const end = now + ms;
      while (timers.size) {
        const [key, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (timer.at > end) break;
        now = timer.at;
        timers.delete(key);
        timer.run();
      }
      now = end;
    }
  };
}

async function setup(t, { html = '', hidden = false } = {}) {
  const { window: w } = new JSDOM(html, {
    url: 'https://www.bilibili.com' + video, runScripts: 'outside-only', pretendToBeVisual: true
  });
  const doc = w.document;
  const transition = (type, persisted = false) => w.dispatchEvent(new w.PageTransitionEvent(type, { persisted }));
  t.after(() => {
    transition('pagehide');
    w.close();
  });
  await new Promise(resolve => w.addEventListener('load', resolve, { once: true }));
  Object.defineProperty(doc, 'hidden', { get: () => hidden });
  const clock = installClock(w);
  const progress = [];
  const tags = [];
  w.chrome = { runtime: { sendMessage({ type, data }, reply) {
    (type === 'SYNC_PROGRESS' ? progress : tags).push({ type, data, reply });
  } } };
  w.console.log = () => {};
  let searches = 0;
  const query = doc.querySelector.bind(doc);
  doc.querySelector = selector => {
    if (selector === '.more-ops-list') searches++;
    return query(selector);
  };
  w.eval(content);
  return {
    w, doc, clock, progress, tags, transition,
    get searches() { return searches; },
    async navigate(url) {
      w.history.pushState(null, '', url);
      doc.body.append('SPA');
      await Promise.resolve(); // 交给真实 MutationObserver 处理
    },
    hide(value) {
      hidden = value;
      doc.dispatchEvent(new w.Event('visibilitychange'));
    }
  };
}

test('无菜单时连续切换五次分 P 仅保留一条查找链，超时后普通 DOM 和 URL 变化不续期', async t => {
  const app = await setup(t);
  const { clock, progress, navigate } = app;
  const counts = [clock.pending];
  for (let p = 2; p <= 6; p++) {
    await navigate('?p=' + p);
    counts.push(clock.pending);
  }
  assert.deepEqual(counts, [1, 1, 1, 1, 1, 1]);
  clock.advance(15000);
  assert.equal(clock.pending, 0);
  assert.equal(app.searches, 21);
  await navigate('?p=6&from=home#comments');
  clock.advance(45000);
  assert.equal(app.searches, 21);
  assert.equal(clock.pending, 0);
  assert.deepEqual(progress.map(call => call.data.p), ['1', '2', '3', '4', '5', '6']);
});

test('延迟出现和重建的菜单只插入一份，超时后也能按交互补入', async t => {
  const { doc, w, clock, progress, navigate } = await setup(t);
  clock.advance(2000);
  doc.body.innerHTML = menu;
  clock.advance(1000);
  const items = () => doc.querySelectorAll('#aiolife-more-item');
  assert.equal(items().length, 1);
  assert.equal(clock.pending, 0);
  doc.body.innerHTML = menu;
  await Promise.resolve();
  clock.advance(1000);
  assert.equal(items().length, 1);
  assert.equal(clock.pending, 0);
  doc.body.innerHTML = '';
  await navigate('/video/BV2AbCdEfGh2');
  clock.advance(30000);
  assert.equal(clock.pending, 0);
  doc.body.innerHTML = menu;
  for (const type of ['pointerover', 'focusin']) {
    doc.querySelector('ul').dispatchEvent(new w.Event(type, { bubbles: true }));
  }
  assert.equal(items().length, 1);
  assert.equal(clock.pending, 0);
  assert.equal(progress.length, 2);
});

test('缺少 Navigation API 和 DOM 变更时，重试先校验地址，返回前台不重置额度', async t => {
  const app = await setup(t);
  const { w, clock, hide, progress } = app;
  clock.advance(14000);
  hide(true);
  hide(false);
  clock.advance(1000);
  assert.equal(clock.pending, 0);
  w.history.pushState(null, '', '?p=2');
  w.dispatchEvent(new w.PopStateEvent('popstate'));
  assert.equal(clock.pending, 1);
  const beforeLeave = app.searches;
  w.history.pushState(null, '', '/');
  clock.advance(1000);
  assert.equal(clock.pending, 0);
  assert.equal(app.searches, beforeLeave);
  assert.equal(progress.length, 2);
});

test('后台暂停，恢复只操作当前分 P，离开视频页立即清理，重新进入可再次查找', async t => {
  const { doc, clock, hide, navigate, progress } = await setup(t, { hidden: true });
  assert.equal(clock.pending, 0);
  assert.equal(progress.length, 0);
  hide(false);
  assert.equal(clock.pending, 1);
  hide(true);
  assert.equal(clock.pending, 0);
  clock.advance(60000);
  hide(false);
  hide(false);
  assert.equal(progress.length, 1);
  assert.equal(clock.pending, 1);
  hide(true);
  await navigate('?p=2');
  doc.body.innerHTML = menu;
  assert.equal(clock.pending, 0);
  assert.equal(progress.length, 1);
  hide(false);
  assert.equal(progress[1].data.p, '2');
  assert.ok(doc.querySelector('#aiolife-more-item'));
  assert.equal(clock.pending, 0);
  await navigate('/?redirect=' + video);
  assert.equal(doc.querySelector('#aiolife-more-item'), null);
  doc.body.innerHTML = '';
  await navigate(video);
  assert.equal(clock.pending, 1);
  await navigate('/');
  assert.equal(clock.pending, 0);
  assert.equal(progress.length, 3);
});

test('离开再回到相同 URL，旧打标和进度回调不能改提示或解除本次点击锁', async t => {
  const { doc, progress, tags, navigate, clock } = await setup(t, { html: menu });
  const button = () => doc.querySelector('[data-tag="待看"]');
  const toast = () => doc.querySelector('.aiolife-toast.show')?.textContent;
  const old = button();
  old.click();
  await navigate('?p=2');
  assert.equal(clock.pending, 0);
  assert.equal(toast(), undefined);
  await navigate(video);
  old.click();
  assert.equal(tags.length, 1);
  button().click();
  assert.equal(tags.length, 2);
  assert.equal(tags[1].type, 'SYNC_TAG');
  progress[0].reply(success);
  tags[0].reply(success);
  assert.match(toast(), /正在同步/);
  button().click();
  assert.equal(tags.length, 2);
  tags[1].reply(success);
  assert.match(toast(), /已标记为「待看」/);
  clock.advance(3000);
  assert.equal(toast(), undefined);
  assert.equal(progress.length, 3);
});

test('pagehide 取消任务和观察，BFCache 恢复不重复同步，销毁后不再响应', async t => {
  const { doc, clock, transition, hide, navigate, progress } = await setup(t);
  transition('pagehide', true);
  assert.equal(clock.pending, 0);
  hide(false);
  doc.body.innerHTML = menu;
  await Promise.resolve();
  assert.equal(doc.querySelector('#aiolife-more-item'), null);
  transition('pageshow', true);
  assert.ok(doc.querySelector('#aiolife-more-item'));
  assert.equal(progress.length, 1);
  progress[0].reply(success);
  assert.equal(doc.querySelector('.aiolife-toast.show'), null);
  await navigate('?p=2');
  progress[1].reply(success);
  assert.match(doc.querySelector('.aiolife-toast.show').textContent, /75%/);
  transition('pagehide');
  assert.equal(clock.pending, 0);
  await navigate('?p=3');
  hide(false);
  assert.equal(progress.length, 2);
  assert.equal(doc.querySelector('#aiolife-more-item'), null);
});
