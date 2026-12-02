/* User-initiated AIO Life sign-in and the extension's background session. */
(function (root) {
  'use strict';
  const TOKEN = /^[A-Za-z0-9_-]{43}$/;
  const ACCESS = /^aex-[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/;
  const REFRESH = /^aer-[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/;
  const RECONNECT = '请打开浏览器插件，重新连接 AIO Life';
  let signIn;
  let rotation;

  function base64Url(bytes) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function random() {
    return base64Url(crypto.getRandomValues(new Uint8Array(32)));
  }

  async function post(base, path, body) {
    const response = await fetch(`${base}/auth/browser-extension/${path}`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body),
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.code !== 0) {
      const error = new Error(result?.message || '无法连接 AIO Life 授权服务');
      error.status = response.status;
      throw error;
    }
    return result.data;
  }

  function sessionFrom(base, result) {
    if (!/^\d{1,30}$/.test(result?.userId || '') || typeof result.userId !== 'string' ||
        typeof result.displayName !== 'string' || !ACCESS.test(result.accessToken) || !REFRESH.test(result.refreshToken) ||
        !Number.isInteger(result.expiresIn) || result.expiresIn <= 0) {
      throw new Error('AIO Life 返回的授权结果无效');
    }
    return {
      base,
      userId: result.userId,
      displayName: result.displayName,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresAt: Date.now() + result.expiresIn * 1000,
    };
  }

  async function connect() {
    const initial = await AioConfig.read();
    if (!AioConfig.webLoginAvailable(initial.base)) throw new Error('此服务地址请在连接设置中配置 Token');
    const redirect = chrome.identity.getRedirectURL('aio-life');
    const verifier = random();
    const state = random();
    const challenge = base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    const url = new URL(new URL(initial.base).origin);
    url.hash = '/auth/browser-extension?' + new URLSearchParams({challenge, state}).toString();
    let result;
    try {
      result = await chrome.identity.launchWebAuthFlow({url: url.href, interactive: true});
    } catch {
      throw new Error('未完成 AIO Life 登录授权，请重新连接');
    }
    if (!result) throw new Error('未完成 AIO Life 登录授权，请重新连接');
    const callback = new URL(result);
    const code = callback.searchParams.get('code');
    if (callback.origin + callback.pathname !== redirect || callback.hash ||
        callback.searchParams.get('state') !== state || !TOKEN.test(code || '')) {
      throw new Error('AIO Life 授权结果无效，请重新连接');
    }
    const session = sessionFrom(initial.base, await post(initial.base, 'exchange', {code, codeVerifier: verifier}));
    try {
      await AioConfig.update(async () => {
        const current = await AioConfig.read();
        if (current.scope !== initial.scope) throw new Error('服务或账号已变化，请重新连接');
        if (current.session && !current.session.needsLogin) {
          await post(current.base, 'revoke', {refreshToken: current.session.refreshToken});
        }
        await chrome.storage.local.set({browserSession: session, authToken: ''});
      });
    } catch (error) {
      await post(initial.base, 'revoke', {refreshToken: session.refreshToken}).catch(() => {});
      throw error;
    }
    return session;
  }

  function start() {
    if (!signIn) signIn = connect().finally(() => { signIn = null; });
    return signIn;
  }

  async function rotate(expected) {
    return AioConfig.update(async () => {
      const current = await AioConfig.read();
      if (current.scope !== expected.scope || !current.session || current.session.needsLogin) {
        throw new Error(RECONNECT);
      }
      if (current.session.accessToken !== expected.session.accessToken) return current;
      try {
        const next = sessionFrom(current.base, await post(current.base, 'refresh', {refreshToken: current.session.refreshToken}));
        if (next.userId !== current.session.userId) throw new Error('AIO Life 返回的续期账号不一致');
        await chrome.storage.local.set({browserSession: next});
        return AioConfig.read();
      } catch (error) {
        if (error.status !== 401) throw error;
        const {base, userId, displayName} = current.session;
        await chrome.storage.local.set({browserSession: {base, userId, displayName, needsLogin: true}});
        throw new Error(RECONNECT);
      }
    });
  }

  async function prepare(config, rejected = false) {
    if (!config.session || config.session.needsLogin ||
        (!rejected && config.session.expiresAt - Date.now() > 30000)) return config;
    if (rotation?.scope === config.scope) return rotation.result;
    const next = {scope: config.scope, result: rotate(config)};
    rotation = next;
    try { return await next.result; }
    finally { if (rotation === next) rotation = null; }
  }

  function disconnect() {
    return AioConfig.update(async () => {
      const {base, session} = await AioConfig.read();
      if (session && !session.needsLogin) await post(base, 'revoke', {refreshToken: session.refreshToken});
      await chrome.storage.local.set({browserSession: null, authToken: ''});
    });
  }

  root.AioBrowserAuth = Object.freeze({start, prepare, disconnect, RECONNECT});
  if (typeof module !== 'undefined') module.exports = root.AioBrowserAuth;
})(globalThis);
