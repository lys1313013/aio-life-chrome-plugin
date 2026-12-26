/**
 * aiolife for Chrome - Bilibili Video Progress & Tagging Content Script
 */

(function() {
  console.log('aiolife: Content script loaded');

  // 提取 BVID
  function getBvid() {
    const match = window.location.pathname.match(/^\/video\/(BV[a-zA-Z0-9]+)(?:\/|$)/);
    return match ? match[1] : null;
  }

  // 提取分 P (第几集)
  function getPartNumber() {
    const urlParams = new URLSearchParams(window.location.search);
    return urlParams.get('p') || '1';
  }

  const MENU_RETRIES = 15;
  let menuTimer = null;
  let currentPage = null;
  let listeners = null;
  let lastUrl;

  // 同一视频离开再返回时 URL 可能相同，用对象区分两次进入。
  function isCurrent(page) {
    return listeners !== null && page === currentPage && page.bvid === getBvid() && page.p === getPartNumber();
  }

  function stopMenuSearch() {
    clearTimeout(menuTimer);
    menuTimer = null;
  }

  function findMenu(page) {
    const list = document.querySelector('.more-ops-list');
    if (list) injectTagButton(page, list);
    else scheduleMenuSearch(page);
  }

  // 菜单重建和前后台切换共用本次进入的重试额度。
  function scheduleMenuSearch(page) {
    if (menuTimer !== null || page.retries === 0) return;
    menuTimer = setTimeout(() => {
      menuTimer = null;
      if (location.href !== lastUrl) updatePage();
      if (!isCurrent(page)) return;
      page.retries--;
      findMenu(page);
    }, 1000);
  }

  // 用户可能在超时后才打开“更多”。直接使用交互目标，不重启轮询。
  function onMenuInteraction(event) {
    if (!currentPage || currentPage.item?.isConnected) return;
    const list = event.target.closest?.('.more-ops-list');
    if (list && isCurrent(currentPage)) injectTagButton(currentPage, list);
  }

  function injectTagButton(page, moreOpsList) {
    stopMenuSearch();
    if (document.getElementById('aiolife-more-item')) return;

    // 创建一个新的菜单项，模仿 B 站原生的样式
    const menuItem = document.createElement('li');
    menuItem.id = 'aiolife-more-item';
    menuItem.className = 'more-ops-item'; // 使用 B 站原生的类名
    menuItem.innerHTML = `
      <div class="aiolife-more-container">
        <button type="button" class="aiolife-label">视频打标</button>
        <div class="aiolife-sub-menu">
          <div class="aiolife-menu-heading">AIO Life · 标记视频</div>
          <button type="button" class="aiolife-sub-item" data-tag="待看">待看</button>
          <button type="button" class="aiolife-sub-item" data-tag="已看">已看</button>
          <button type="button" class="aiolife-sub-item" data-tag="学习中">学习中</button>
          <button type="button" class="aiolife-sub-item" data-tag="暂停">暂停</button>
        </div>
      </div>
    `;

    page.item = menuItem;
    moreOpsList.appendChild(menuItem);

    // 绑定子菜单事件
    menuItem.querySelectorAll('.aiolife-sub-item').forEach(item => {
      item.addEventListener('click', (e) => {
        if (!menuItem.isConnected || !isCurrent(page)) return;
        e.stopPropagation();
        const tag = e.currentTarget.getAttribute('data-tag');
        handleTagging(page, tag);
        // 点击后隐藏 B 站的更多菜单（可选）
        moreOpsList.style.display = 'none';
      });
    });
  }

  // 显示 Toast 提示
  let toastTimer = null;
  function showToast(message, duration = 3000, state = 'success') {
    let toast = document.querySelector('.aiolife-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'aiolife-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.appendChild(toast);
    }
    
    toast.dataset.state = state;
    const icon = document.createElement('span');
    icon.className = 'aiolife-toast-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = state === 'error' ? '!' : state === 'loading' ? '·' : '✓';
    const text = document.createElement('span');
    text.textContent = message;
    toast.replaceChildren(icon, text);
    
    // 清除之前的定时器
    if (toastTimer) {
      clearTimeout(toastTimer);
    }
    
    // 强制重绘
    toast.offsetHeight;
    
    toast.classList.add('show');
    
    toastTimer = setTimeout(() => {
      toast.classList.remove('show');
      toastTimer = null;
    }, duration);
  }

  // 处理打标逻辑
  function handleTagging(page, tag) {
    if (page.tagging) return;
    page.tagging = true;
    showToast(`正在同步「${tag}」…`, 30000, 'loading');
    const { bvid, p } = page;
    const progress = getProgress();
    console.log(`aiolife: Tagging ${bvid} (P${p}) as ${tag} at ${progress.currentTime}s`);

    // 发送给 Background 处理 API 调用
    chrome.runtime.sendMessage({
      type: 'SYNC_TAG',
      data: {
        bvid: bvid,
        tag: tag,
        p: p,
        currentTime: progress.currentTime,
        timestamp: Date.now()
      }
    }, (response) => {
      page.tagging = false;
      const runtimeError = chrome.runtime.lastError;
      if (!isCurrent(page)) return;
      if (!runtimeError && response?.success && (response.data?.code == null || response.data.code === 0)) {
        const totalProgress = response.data?.totalProgress ?? progress.percentage;
        showToast(`已标记为「${tag}」 · 进度 ${totalProgress}%`);
      } else {
        showToast(response?.error || response?.data?.message || '同步失败，请重试', 4000, 'error');
        console.error('aiolife: Tagging failed', response);
      }
    });
  }

  // 获取当前播放进度
  function getProgress() {
    const video = document.querySelector('video');
    if (video && video.duration) {
      return {
        percentage: Math.round((video.currentTime / video.duration) * 100),
        currentTime: Math.floor(video.currentTime),
        duration: Math.floor(video.duration)
      };
    }
    return { percentage: 0, currentTime: 0, duration: 0 };
  }

  // 进度同步逻辑
  function initProgressSync(page) {
    const { bvid, p } = page;
    const progress = getProgress();

    // 后台先确认视频已标记；未标记的视频静默跳过。
    chrome.runtime.sendMessage({
      type: 'SYNC_PROGRESS',
      data: {
        bvid: bvid,
        p: p,
        currentTime: progress.currentTime,
        timestamp: Date.now()
      }
    }, (response) => {
      const runtimeError = chrome.runtime.lastError;
      if (runtimeError || !isCurrent(page)) return;
      if (response?.success && response.data?.code === 0 && response.data.skipped === false) {
        const totalProgress = response.data?.totalProgress ?? progress.percentage;
        showToast(`观看进度已自动同步，当前进度 ${totalProgress}%`);
      }
    });
  }

  function clearFeedback() {
    clearTimeout(toastTimer);
    toastTimer = null;
    document.querySelector('.aiolife-toast')?.classList.remove('show');
  }

  function updatePage() {
    lastUrl = location.href;
    const bvid = getBvid();
    const p = getPartNumber();
    if (currentPage && currentPage.bvid === bvid && currentPage.p === p) return;

    stopMenuSearch();
    clearFeedback();
    currentPage?.item?.remove();
    currentPage = bvid ? { bvid, p, retries: MENU_RETRIES } : null;
    if (currentPage) {
      initProgressSync(currentPage);
      findMenu(currentPage);
    }
  }

  // 兼容没有 Navigation API 的页面，也处理站点重建菜单节点的情况。
  const observer = new MutationObserver(() => {
    if (location.href !== lastUrl) updatePage();
    if (currentPage?.item && !currentPage.item.isConnected) {
      currentPage.item = null;
      scheduleMenuSearch(currentPage);
    }
  });

  function pause() {
    listeners?.abort();
    listeners = null;
    observer.disconnect();
    stopMenuSearch();
    clearFeedback();
  }

  function updateVisibility() {
    if (document.hidden) return pause();
    if (listeners) return;
    listeners = new AbortController();
    const { signal } = listeners;
    observer.observe(document, { subtree: true, childList: true });
    window.navigation?.addEventListener('currententrychange', updatePage, { signal });
    window.addEventListener('popstate', updatePage, { signal });
    document.addEventListener('pointerover', onMenuInteraction, { signal, capture: true });
    document.addEventListener('focusin', onMenuInteraction, { signal, capture: true });
    const previous = currentPage;
    updatePage();
    if (currentPage && previous === currentPage && !currentPage.item?.isConnected) {
      findMenu(currentPage);
    }
  }

  function start() {
    document.addEventListener('visibilitychange', updateVisibility);
    updateVisibility();
  }

  window.addEventListener('pagehide', () => {
    window.removeEventListener('load', start);
    document.removeEventListener('visibilitychange', updateVisibility);
    pause();
    // BFCache 恢复同一分 P 时复用同步记录，但丢弃冻结前的回调和菜单。
    if (currentPage) {
      currentPage.item?.remove();
      currentPage = { ...currentPage, item: null, tagging: false };
    }
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) start();
  });

  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
})();
