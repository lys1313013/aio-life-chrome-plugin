/* Authenticated server transport shared by independent background features. */
(function (root) {
  'use strict';
  async function envelope(response, errorMessage) {
    let result;
    try { result = await response.json(); }
    catch { throw new Error(`服务返回的不是 JSON（HTTP ${response.status}），请检查 API 地址`); }
    if (!response.ok || result?.code !== 0 || result.data === false) throw new Error(result?.message || errorMessage || `请求失败（HTTP ${response.status}）`);
    return result;
  }
  async function unwrap(response) { return (await envelope(response)).data; }
  async function request(path, {method = 'GET', body, scope, fullResponse = false, errorMessage, uncertainWrite = false, requireToken = true, transport = {}} = {}) {
    const initial = await root.AioConfig.read();
    if (scope && initial.scope !== scope) throw new Error('连接账号或服务已变化，请重新采集页面，避免混用账号');
    const prepare = (config, rejected) => root.AioBrowserAuth?.prepare(config, rejected) ?? config;
    const config = await prepare(initial);
    const send = async (active) => {
      if (active.scope !== initial.scope) throw new Error('连接账号或服务已变化，请重新操作');
      if (requireToken && !active.authToken) throw new Error('请打开浏览器插件，连接 AIO Life');
      const headers = {};
      if (active.authToken) headers.Authorization = active.authToken;
      if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
      const options = {
        method, headers, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
        credentials: 'omit', redirect: 'error'
      };
      const timeoutMs = transport.timeoutMs === undefined ? 30000 : transport.timeoutMs;
      if (timeoutMs !== null) options.signal = AbortSignal.timeout(timeoutMs);
      try { return await fetch(active.base + path, options); }
      catch (error) { error.uncertain = uncertainWrite; throw error; }
    };
    let response = await send(config);
    if (response.status === 401 && config.session && !config.session.needsLogin) {
      response = await send(await prepare(config, true));
    }
    try {
      const result = await envelope(response, errorMessage);
      return fullResponse ? result : result.data;
    } catch (error) {
      error.uncertain = uncertainWrite && (response.status >= 500 || /JSON|结果不确定|无法确认.*提交|结果待确认|正在处理|处理中/.test(error.message));
      throw error;
    }
  }
  root.AioApi = Object.freeze({request, unwrap});
  if (typeof module !== 'undefined') module.exports = root.AioApi;
})(globalThis);
