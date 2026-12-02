const assert = require('node:assert/strict');
const {createHash, webcrypto} = require('node:crypto');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const files = ['shared/config.js', 'shared/browser-auth.js', 'shared/api.js'];
const base = 'https://aiolife.top/api';
const clientId = 'dnndejjihjlaeiogpooghoamakbmncmn';
const redirect = `https://${clientId}.chromiumapp.org/aio-life`;
const userId = '9007199254740993123';
const id = 'a'.repeat(43);
const credentials = (suffix, user = userId) => ({
  userId: user,
  displayName: '测试账号',
  accessToken: `aex-${id}.${suffix.repeat(43)}`,
  refreshToken: `aer-${id}.${suffix.repeat(43)}`,
  expiresIn: 900,
});

function fixture({session, wrongState = false, rejectRefresh = false} = {}) {
  const storage = {authToken: 'expired-web-token', browserSession: session};
  const calls = [];
  const context = vm.createContext({
    URL, URLSearchParams, TextEncoder, Uint8Array, crypto: webcrypto, btoa, AbortSignal, FormData,
    chrome: {
      identity: {
        getRedirectURL: () => redirect,
        launchWebAuthFlow: async ({url, interactive}) => {
          assert.equal(interactive, true);
          const entry = new URL(url);
          assert.equal(entry.origin, 'https://aiolife.top');
          assert.match(entry.hash, /^#\/auth\/browser-extension\?/);
          const params = new URLSearchParams(entry.hash.split('?')[1]);
          calls.push({challenge: params.get('challenge')});
          const state = wrongState ? 'x'.repeat(43) : params.get('state');
          return `${redirect}?code=${id}&state=${state}`;
        },
      },
      storage: {local: {
        get: async () => ({...storage}),
        set: async (update) => Object.assign(storage, update),
      }},
    },
    fetch: async (url, options) => {
      calls.push({url, options});
      if (url.endsWith('/exchange')) {
        const {code, codeVerifier} = JSON.parse(options.body);
        assert.equal(code, id);
        assert.equal(createHash('sha256').update(codeVerifier).digest('base64url'), calls[0].challenge);
        return Response.json({code: 0, data: credentials('b')});
      }
      if (url.endsWith('/refresh')) {
        if (rejectRefresh) return Response.json({code: 401}, {status: 401});
        return Response.json({code: 0, data: credentials('c')});
      }
      if (url.endsWith('/revoke')) return Response.json({code: 0, data: null});
      if (options.headers.Authorization === `Bearer ${credentials('b').accessToken}`) {
        return Response.json({code: 401}, {status: 401});
      }
      assert.equal(options.headers.Authorization, `Bearer ${credentials('c').accessToken}`);
      return Response.json({code: 0, data: {mediaType: 'movie'}});
    },
  });
  for (const file of files) vm.runInContext(readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
  return {storage, calls, auth: context.AioBrowserAuth, config: context.AioConfig, api: context.AioApi};
}

test('redirects to the AIO Life authorization page and exchanges the matching state and PKCE verifier', async () => {
  const worker = fixture();
  const [first, second] = await Promise.all([worker.auth.start(), worker.auth.start()]);
  assert.equal(first.userId, userId);
  assert.equal(first, second);
  assert.equal(worker.storage.authToken, '');
  assert.match((await worker.config.read()).authToken, /^Bearer aex-/);
  assert.equal(worker.calls.length, 2);

  const rejected = fixture({wrongState: true});
  await assert.rejects(rejected.auth.start(), /授权结果无效/);
  assert.equal(rejected.calls.length, 1);
  assert.equal(rejected.storage.browserSession, undefined);
});

test('one renewal services concurrent requests and preserves the same-account Douban scope', async () => {
  const worker = fixture({session: {...credentials('b'), base, expiresAt: Date.now() - 100}});
  const {scope} = await worker.config.read();
  const results = await Promise.all(Array.from({length: 3}, () =>
    worker.api.request('/capture/douban/sync', {method: 'POST', body: {status: 'completed'}, scope})));
  assert(results.every(result => result.mediaType === 'movie'));
  assert.equal(worker.calls.filter(call => call.url.endsWith('/refresh')).length, 1);
  assert.equal((await worker.config.read()).scope, scope);
  await worker.auth.disconnect();
  assert.equal(worker.calls.at(-1).url, base + '/auth/browser-extension/revoke');
  assert.equal((await worker.config.read()).authToken, '');
});

test('an explicit 401 renews and retries once; an expired renewal requires reconnection', async () => {
  const session = {...credentials('b'), base, expiresAt: Date.now() + 900_000};
  const worker = fixture({session});
  await worker.api.request('/capture/douban/sync', {method: 'POST', body: {status: 'completed'}});
  assert.deepEqual(worker.calls.map(call => new URL(call.url).pathname), [
    '/api/capture/douban/sync', '/api/auth/browser-extension/refresh', '/api/capture/douban/sync',
  ]);

  const expired = fixture({session, rejectRefresh: true});
  const {scope} = await expired.config.read();
  await assert.rejects(expired.api.request('/capture/douban/sync'), /重新连接/);
  assert.equal(expired.calls.length, 2);
  assert.equal(expired.storage.browserSession.needsLogin, true);
  assert.equal((await expired.config.read()).scope, scope);
});

test('changing accounts or service prevents the old capture from being sent', async () => {
  const worker = fixture({session: {...credentials('b'), base, expiresAt: Date.now() + 900_000}});
  const {scope} = await worker.config.read();
  worker.storage.browserSession = {...worker.storage.browserSession, userId: '2'};
  await assert.rejects(worker.api.request('/capture/douban/sync', {scope}), /账号或服务已变化/);
  assert.equal(worker.calls.length, 0);
  await worker.config.write({base: 'https://self-hosted.test/api'});
  assert.equal((await worker.config.read()).authToken, '');
  assert.equal(worker.storage.browserSession, null);
});
