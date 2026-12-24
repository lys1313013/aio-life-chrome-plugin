/** AIO Life - Popup */
document.addEventListener('DOMContentLoaded', async () => {
  const statusEl = document.getElementById('status');
  const statusDot = document.getElementById('status-dot');
  const tagItems = [...document.querySelectorAll('.tag-item')];
  const authInput = document.getElementById('auth-token');
  const authState = document.getElementById('auth-state');
  const saveAuthBtn = document.getElementById('save-auth');
  const authSettings = document.getElementById('auth-settings');
  const settingsButton = document.getElementById('toggle-settings');
  const toggleAuth = document.getElementById('toggle-auth');
  const connectButton = document.getElementById('connect-account');
  const disconnectButton = document.getElementById('disconnect-account');
  let connection;
  let tab;
  const videoState = document.getElementById('video-state');
  const videoNotice = document.getElementById('video-notice');
  const reloadButton = document.getElementById('reload-extension');
  const removeButton = document.getElementById('remove-video');
  const retryButton = document.getElementById('retry-video');
  const confirmation = document.getElementById('remove-confirmation');
  const cancelButton = document.getElementById('cancel-remove');
  const confirmButton = document.getElementById('confirm-remove');
  let bvid;
  let videoRecord;
  let videoPhase;
  const apiInput = document.getElementById('api-base');
  const captureButtons = [...document.querySelectorAll('.capture-button')];
  class MissingReplyError extends Error {}

  async function send(message) {
    let result;
    try {
      result = await chrome.runtime.sendMessage(message);
    } catch (error) {
      throw new MissingReplyError('扩展后台未响应', {cause: error});
    }
    if (!result) throw new MissingReplyError('扩展后台未响应');
    if (!result.success) throw new Error(result.error || '操作失败，请重试');
    return result;
  }
  async function call(message) { return (await send(message)).data; }

  function setStatus(message, state = 'idle') {
    statusEl.textContent = message;
    statusDot.dataset.state = state;
  }

  function setSettingsOpen(open) {
    authSettings.hidden = !open;
    settingsButton.setAttribute('aria-expanded', String(open));
  }
  settingsButton.addEventListener('click', () => setSettingsOpen(authSettings.hidden));

  function updateAuthState(config) {
    connection = config;
    authState.textContent = config.configured ? config.account || '已连接' : '未连接';
    authState.title = authState.textContent;
    authState.classList.toggle('is-configured', config.configured);
    settingsButton.classList.toggle('is-configured', config.configured);
    settingsButton.disabled = false;
    connectButton.hidden = !config.webLogin || config.configured;
    disconnectButton.hidden = !config.account;
    updateManualFields();
    if (bvid) {
      videoRecord = undefined;
      void loadVideo();
    }
  }

  function updateManualFields() {
    const custom = apiInput.value.trim().replace(/\/+$/, '') !== AioConfig.DEFAULT_API;
    for (const id of ['manual-token-label', 'manual-token-field', 'clear-auth']) {
      document.getElementById(id).hidden = !custom;
    }
  }

  async function connect() {
    if (connectButton.disabled) return;
    connectButton.disabled = true;
    setStatus('正在打开 AIO Life 授权页…', 'loading');
    try {
      updateAuthState(await call({type: 'CAPTURE_AUTH_CONNECT'}));
      setStatus('已连接 AIO Life', 'success');
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      connectButton.disabled = false;
    }
  }

  connectButton.addEventListener('click', connect);
  disconnectButton.addEventListener('click', async () => {
    disconnectButton.disabled = true;
    try {
      updateAuthState(await call({type: 'CAPTURE_AUTH_DISCONNECT'}));
      setStatus('已断开 AIO Life 连接');
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      disconnectButton.disabled = false;
    }
  });
  apiInput.addEventListener('input', updateManualFields);
  document.getElementById('clear-auth').addEventListener('click', async () => {
    try {
      updateAuthState(await call({type: 'CAPTURE_CONFIG_SET', base: connection.base, clearToken: true}));
      authInput.value = '';
      setStatus('已清除 Token', 'success');
    } catch (error) {
      setStatus(error.message, 'error');
    }
  });

  async function initDoubanSync() {
    const autoToggle = document.getElementById('douban-auto-toggle');
    const autoState = document.getElementById('douban-auto-state');
    document.querySelector('.auto-sync-setting').hidden = false;
    try {
      const settings = await call({type: 'DOUBAN_AUTO_SETTINGS_GET'});
      autoToggle.checked = settings.enabled;
      autoToggle.disabled = false;
    } catch (error) {
      autoState.textContent = error.message;
      return;
    }
    autoToggle.addEventListener('change', async () => {
      const requested = autoToggle.checked;
      autoToggle.disabled = true;
      try {
        if (requested && !await chrome.permissions.request({origins: ['https://movie.douban.com/*']})) throw new Error('未授予豆瓣站点权限，自动同步保持关闭');
        const settings = await call({type: 'DOUBAN_AUTO_SETTINGS_SET', enabled: requested});
        autoToggle.checked = settings.enabled;
        autoState.textContent = '';
      } catch (error) {
        autoToggle.checked = !requested;
        autoState.textContent = error.message;
      } finally {
        autoToggle.disabled = false;
      }
    });
  }

  toggleAuth.addEventListener('click', () => {
    const show = authInput.type === 'password';
    authInput.type = show ? 'text' : 'password';
    toggleAuth.setAttribute('aria-label', show ? '隐藏 Token' : '显示 Token');
    toggleAuth.setAttribute('aria-pressed', String(show));
  });

  document.getElementById('auth-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    saveAuthBtn.disabled = true;
    saveAuthBtn.textContent = '保存中…';
    try {
      const token = authInput.value.trim();
      const base = AioConfig.apiBase(apiInput.value.trim());
      const origin = new URL(base).origin + '/*';
      const permitted = await chrome.permissions.request({origins: [origin]});
      if (!permitted) throw new Error('需要允许访问你配置的 API 服务地址');
      const result = await call({type: 'CAPTURE_CONFIG_SET', base, token});
      authInput.value = '';
      updateAuthState(result);
      setStatus('配置已保存', 'success');
    } catch (error) {
      setStatus(error.message || '保存失败，请重试', 'error');
    } finally {
      saveAuthBtn.disabled = false;
      saveAuthBtn.textContent = '保存配置';
    }
  });

  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    document.getElementById('unsupported-page').textContent = '暂时无法读取标签页，请重新打开插件。';
  }

  try {
    const url = tab?.url ? new URL(tab.url) : null;
    const identity = AioCapture.identify(tab?.url);
    bvid = url?.origin === 'https://www.bilibili.com' && extractBvid(url.pathname);
    if (bvid) {
      document.querySelector('.tag-section').hidden = false;
      const part = url.searchParams.get('p');
      if (/^[1-9]\d{0,4}$/.test(part)) document.getElementById('video-part').textContent = ` · 第 ${part} P`;
      document.getElementById('remove-title').textContent = tab.title?.replace(/_哔哩哔哩_bilibili$/, '').trim() || bvid;
      videoState.textContent = '查询中…';
    } else if (identity) {
      document.querySelector('.capture-section').hidden = false;
      for (const button of captureButtons) {
        button.hidden = Boolean(button.dataset.assetKind) !== (identity.kind === 'purchase');
      }
      if (identity.kind === 'douban') {
        document.getElementById('capture-label').textContent = identity.mediaType === 'book' ? '加入阅读' : '加入观影';
        if (identity.mediaType === 'movie' && url.origin === 'https://movie.douban.com' && !url.username && !url.password) {
          void initDoubanSync();
        }
      }
    } else {
      document.getElementById('unsupported-page').hidden = false;
    }
    let result = await call({type: 'CAPTURE_CONFIG_GET'});
    if (result.webLogin && result.account && result.configured) result = await call({type: 'CAPTURE_AUTH_STATUS'});
    apiInput.value = result.base;
    updateAuthState(result);
    setCaptureBusy(false);
    setStatus(result.configured ? '' : '请在右上角连接 AIO Life');
    if (result.autoLogin && !result.configured) void connect();
  } catch {
    videoState.textContent = '';
    setStatus('初始化失败，请重新打开插件', 'error');
  }

  function setCaptureBusy(busy) {
    for (const button of captureButtons) button.disabled = busy || button.hidden;
  }

  for (const button of captureButtons) {
    button.addEventListener('click', () => capturePage(button.dataset.assetKind));
  }

  async function capturePage(assetKind) {
    if (!connection?.configured) {
      if (connection?.webLogin) return connect();
      setSettingsOpen(true);
      authInput.focus();
      return setStatus('请先配置 Token');
    }
    setCaptureBusy(true);
    setStatus('正在读取页面…', 'loading');
    try {
      AioCapture.assertHandoffProtocol(await call({type: 'CAPTURE_CONFIG_GET'}));
      await chrome.scripting.executeScript({target: {tabId: tab.id}, files: ['capture/core.js', 'capture/taobao-images.js', 'capture/adapters/common.js', 'capture/adapters/douban.js', 'capture/adapters/jd.js', 'capture/adapters/taobao.js', 'capture/extract.js']});
      const results = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => extractAioCapture()});
      const capture = results[0]?.result;
      if (!capture) throw new Error('页面未返回内容，请等待商品或页面内容加载后重试');
      if (capture.kind !== (assetKind ? 'purchase' : 'douban')) throw new Error('当前页面已变化，请重新打开插件');
      await call({type: 'CAPTURE_OPEN', capture, ...(assetKind ? {assetKind} : {})});
      window.close();
    } catch (error) { setStatus(error.message || '采集失败，请刷新页面后重试', 'error'); setCaptureBusy(false); }
  }

  function showVideoNotice(message, reload = false) {
    document.getElementById('video-notice-text').textContent = message;
    reloadButton.hidden = !reload;
    videoNotice.hidden = !message;
  }

  reloadButton.addEventListener('click', () => chrome.runtime.reload());

  function renderVideo(phase, savingItem) {
    videoPhase = phase;
    const confirming = phase === 'confirming' || phase === 'removing';
    const selected = tagItems.find(item => item.dataset.status === videoRecord?.status);
    const label = videoRecord ? '已添加' + (selected ? ` · ${selected.dataset.tag}` : '') : '未添加';
    videoState.textContent = {
      disconnected: '未连接', loading: '查询中…', failed: '查询失败', saving: '添加中…'
    }[phase] || label;
    videoState.classList.toggle('is-added', Boolean(videoRecord) && (phase === 'ready' || confirming));
    retryButton.hidden = phase !== 'failed';
    removeButton.hidden = phase !== 'ready' || !videoRecord;
    confirmation.hidden = !confirming;
    document.querySelector('.tag-list').hidden = confirming;
    cancelButton.disabled = confirmButton.disabled = phase === 'removing';
    confirmButton.textContent = phase === 'removing' ? '移除中…' : '确认移除';
    for (const item of tagItems) {
      item.disabled = phase !== 'ready' || videoRecord !== null;
      item.classList.toggle('is-selected', item === selected);
      item.setAttribute('aria-pressed', String(item === selected));
      item.classList.toggle('is-loading', item === savingItem);
      if (item === savingItem) item.setAttribute('aria-busy', 'true');
      else item.removeAttribute('aria-busy');
    }
  }

  async function loadVideo() {
    const config = connection;
    showVideoNotice('');
    if (!config.configured) return renderVideo('disconnected');
    renderVideo('loading');
    try {
      const {data: record, canRemoveVideo} = await send({type: 'GET_PROGRESS', bvid, scope: config.scope});
      if (connection !== config) return;
      if (record !== null && (typeof record?.id !== 'string' || !/^\d{1,19}$/.test(record.id))) {
        throw new Error('视频记录无效');
      }
      videoRecord = record;
      // 解压加载时，弹窗源码可能比正在运行的扩展后台更新。
      if (record && canRemoveVideo !== true) {
        renderVideo('outdated');
        showVideoNotice('当前插件后台不支持移除。请先保存未提交的录入内容，重新加载插件后再打开弹窗。', true);
        return;
      }
      renderVideo('ready');
    } catch (error) {
      if (connection !== config) return;
      renderVideo('failed');
      setStatus(error.message, 'error');
    }
  }

  retryButton.addEventListener('click', () => {
    setStatus('');
    void loadVideo();
  });
  removeButton.addEventListener('click', () => {
    if (videoPhase !== 'ready' || !videoRecord) return;
    showVideoNotice('');
    setStatus('');
    renderVideo('confirming');
    cancelButton.focus();
  });
  cancelButton.addEventListener('click', () => {
    renderVideo('ready');
    removeButton.focus();
  });
  confirmButton.addEventListener('click', async () => {
    if (videoPhase !== 'confirming') return;
    const config = connection;
    renderVideo('removing');
    try {
      await call({type: 'REMOVE_VIDEO', bvid, id: videoRecord.id, scope: config.scope});
      if (connection !== config) return;
      videoRecord = null;
      renderVideo('ready');
      setStatus('已移除视频记录', 'success');
      tagItems[0].focus();
    } catch (error) {
      if (connection !== config) return;
      // 消息可能在服务端完成删除后才丢失。只查结果，不重发删除。
      const originalId = videoRecord.id;
      await loadVideo();
      if (connection !== config || videoPhase !== 'ready') return;
      if (!videoRecord) {
        setStatus('视频记录已不存在', 'success');
      } else if (videoRecord.id !== originalId) {
        showVideoNotice('视频记录已变化，请重新确认。');
      } else if (error.message === '浏览器插件没有此接口权限') {
        showVideoNotice('移除失败，当前服务尚未开放插件删除视频的权限。请更新后端。');
      } else if (error instanceof MissingReplyError) {
        showVideoNotice('插件后台未响应，视频仍在列表中。请保存未提交的录入内容后重新加载插件。', true);
      } else {
        showVideoNotice(error.message || '移除失败，请重试');
      }
    }
  });

  tagItems.forEach(item => {
    item.addEventListener('click', async () => {
      if (videoPhase !== 'ready' || videoRecord !== null) return;
      const config = connection;
      const tag = item.dataset.tag;
      renderVideo('saving', item);
      setStatus('');
      try {
        await call({type: 'SYNC_TAG', data: {bvid, tag, p: extractPart(tab.url), scope: config.scope}});
        if (connection !== config) return;
        setStatus(`已同步为「${tag}」`, 'success');
      } catch (error) {
        if (connection !== config) return;
        setStatus(error.message, 'error');
      }
      // 新增不返回 ID，失败也可能是其他端已经添加，按 BV 号确认最终状态。
      await loadVideo();
    });
  });
});

function extractBvid(pathname) {
  return pathname.match(/^\/video\/(BV[a-zA-Z0-9]{10})(?:\/|$)/)?.[1];
}

function extractPart(url) {
  return new URL(url).searchParams.get('p') || '1';
}
