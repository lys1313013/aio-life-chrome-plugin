/* Extension connection settings. Storage methods run only in trusted extension contexts. */
(function (root) {
  'use strict';
  const DEFAULT_API = 'https://aiolife.top/api';
  let writes = Promise.resolve();

  function apiBase(value = DEFAULT_API) {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('服务地址必须是 HTTP(S) 地址，不能包含账号、查询参数或片段');
    return url.href.replace(/\/+$/, '');
  }

  function webLoginAvailable(base) {
    const url = new URL(base);
    return base === DEFAULT_API ||
      (['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname === '/api');
  }

  async function read() {
    const stored = await chrome.storage.local.get(['authToken', 'apiBaseUrl', 'browserSession']);
    const base = apiBase(stored.apiBaseUrl || DEFAULT_API);
    const session = stored.browserSession?.base === base ? stored.browserSession : null;
    const manualToken = base === DEFAULT_API ? '' : stored.authToken;
    const authToken = session && !session.needsLogin ? `Bearer ${session.accessToken}` : manualToken;
    const account = session ? `account:${session.userId}` : manualToken || '';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${base}\n${account}`));
    const scope = [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, '0')).join('');
    return {base, scope, session, authToken};
  }

  function update(task) {
    const result = writes.then(task);
    writes = result.catch(() => {});
    return result;
  }

  async function write({base, token, clearToken}) {
    return update(async () => {
      const current = await read();
      const nextBase = apiBase(base);
      const updateData = {apiBaseUrl: nextBase};
      if (nextBase !== current.base || nextBase === DEFAULT_API || clearToken) updateData.authToken = '';
      if (nextBase !== DEFAULT_API && !clearToken && typeof token === 'string' && token.trim()) {
        updateData.authToken = token.trim();
      }
      if (nextBase !== current.base || (nextBase !== DEFAULT_API && token?.trim())) {
        updateData.browserSession = null;
      }
      await chrome.storage.local.set(updateData);
    });
  }

  root.AioConfig = Object.freeze({DEFAULT_API, apiBase, read, update, webLoginAvailable, write});
  if (typeof module !== 'undefined') module.exports = root.AioConfig;
})(globalThis);
