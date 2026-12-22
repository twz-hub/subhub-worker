(function (root) {
  'use strict';

  const phases = {
    checking: ['正在检查登录状态', '正在安全检查登录状态…', true],
    unavailable: ['暂时无法连接', '目前无法确认登录状态。请检查连接后重新检查。', true],
    unauthenticated: ['', '', false],
    authenticated: ['', '', false],
  };
  const MOBILE_ASSET_TIMEOUT = 5000;
  function mount(options = {}) {
    const document = options.document || root.document;
    const eventTarget = options.window || root.window || root;
    const onRetry = typeof options.onRetry === 'function' ? options.onRetry : () => {};
    const body = document?.body;
    const topbar = document?.getElementById('panelTopbar');
    const shell = document?.getElementById('panelShell');
    const panel = document?.getElementById('authBootPanel');
    const title = document?.getElementById('authBootTitle');
    const message = document?.getElementById('authBootMessage');
    const elapsed = document?.getElementById('authBootElapsed');
    const network = document?.getElementById('authBootNetwork');
    const retryButton = document?.getElementById('authBootRetry');

    if (!body || !topbar || !shell || !panel || !title || !message || !elapsed || !network || !retryButton) return null;

    const now = typeof options.now === 'function' ? options.now : Date.now;
    const schedule = options.setTimeout || root.setTimeout?.bind(root);
    const cancel = options.clearTimeout || root.clearTimeout?.bind(root);
    let phase = null;
    let phaseGeneration = 0;
    let online = root.navigator?.onLine !== false;
    let retryPending = false;
    let retryGeneration = 0;
    let retryCount = 0;
    let checkStartedAt = null;
    let slowCheckTimer = null;
    let mobileAssetRequest = null;
    let disposed = false;

    function durationLabel(milliseconds) {
      const seconds = Math.max(0, Math.round(milliseconds / 1000));
      return seconds === 0 ? '不到 1 秒' : `${seconds} 秒`;
    }

    function clearSlowCheck() {
      if (slowCheckTimer !== null && typeof cancel === 'function') cancel(slowCheckTimer);
      slowCheckTimer = null;
    }

    function checkMessage() {
      return retryCount
        ? `手动重查（${retryCount} 次）；不会重发密码。`
        : phases.checking[1];
    }

    function beginCheck() {
      clearSlowCheck();
      checkStartedAt = now();
      elapsed.hidden = false;
      elapsed.textContent = '状态检查刚刚开始。';
      message.textContent = checkMessage();
      if (typeof schedule === 'function') {
        slowCheckTimer = schedule(() => {
          slowCheckTimer = null;
          if (disposed || phase !== 'checking') return;
          const waited = durationLabel(now() - checkStartedAt);
          message.textContent = retryCount
            ? `手动重查仍在等待（已 ${waited}）；不会显示未验证面板或自动重试。`
            : `仍在安全检查（已等待 ${waited}）；不会显示未验证的面板。`;
          elapsed.textContent = '等待检查结束；不会重复请求。';
        }, 8000);
      }
    }

    function finishCheck(next) {
      clearSlowCheck();
      if (checkStartedAt === null) return;
      elapsed.textContent = `本次检查耗时 ${durationLabel(now() - checkStartedAt)}。`;
      elapsed.hidden = next !== 'unavailable';
      checkStartedAt = null;
    }

    function loadMobileEnhancements() {
      if (root.SubHubMobileUX?.sync) return Promise.resolve(true);
      if (mobileAssetRequest) return mobileAssetRequest;
      if (typeof document.createElement !== 'function' || !document.head?.appendChild) return Promise.resolve(false);
      let resolveRequest;
      let settled = false;
      let timeout = null;
      const request = new Promise(resolve => { resolveRequest = resolve; });
      mobileAssetRequest = request;
      const finish = (loaded, definitive = false) => {
        if (definitive && mobileAssetRequest === request) mobileAssetRequest = null;
        if (settled) return;
        settled = true;
        if (timeout !== null && typeof cancel === 'function') cancel(timeout);
        resolveRequest(loaded);
      };
      const script = document.createElement('script');
      script.src = '/mobile-ux.js';
      script.onload = () => finish(true, true);
      script.onerror = () => finish(false, true);
      if (typeof schedule === 'function') {
        timeout = schedule(() => finish(false), MOBILE_ASSET_TIMEOUT);
      }
      document.head.appendChild(script);
      return request;
    }

    function updateNetwork() {
      network.hidden = phase !== 'unavailable';
      network.textContent = online
        ? '已联网但服务未响应；不代表会话失效，不会自动重试。'
        : '设备离线，状态未确认；恢复网络仅启用手动重试。';
      retryButton.disabled = phase !== 'unavailable' || retryPending || !online;
    }

    function setPhase(next) {
      if (disposed) return false;
      phaseGeneration++;
      if (phase === 'checking' && next !== 'checking') finishCheck(next);
      if (next === 'checking' && phase !== 'checking') beginCheck();
      phase = next;
      const copy = phases[phase];
      const ready = phase === 'authenticated';
      body.dataset.authState = phase;
      topbar.hidden = !ready;
      shell.hidden = !ready;
      panel.hidden = !copy[2];
      title.textContent = copy[0];
      message.textContent = phase === 'checking' ? checkMessage() : copy[1];
      panel.dataset.phase = phase;
      panel.setAttribute('aria-busy', String(phase === 'checking'));
      retryButton.hidden = phase !== 'unavailable';
      retryButton.textContent = retryCount ? `重新检查（手动 ${retryCount} 次）` : '重新检查登录状态';
      retryButton.setAttribute('aria-describedby', phase === 'unavailable'
        ? 'authBootMessage authBootNetwork'
        : 'authBootMessage');
      updateNetwork();
      return true;
    }

    async function retry() {
      if (disposed || phase !== 'unavailable' || retryPending || !online) return false;
      retryPending = true;
      retryCount++;
      const generation = ++retryGeneration;
      setPhase('checking');
      title.focus?.({ preventScroll: true });
      try {
        await onRetry();
        if (generation === retryGeneration && phase === 'checking') setPhase('unavailable');
        return phase === 'authenticated';
      } catch {
        if (generation === retryGeneration && phase === 'checking') setPhase('unavailable');
        return false;
      } finally {
        if (generation === retryGeneration) {
          retryPending = false;
          updateNetwork();
          if (phase === 'unavailable' && retryButton.isConnected !== false) retryButton.focus();
        }
      }
    }

    function handleOnline() {
      online = true;
      updateNetwork();
    }

    function handleOffline() {
      online = false;
      updateNetwork();
    }

    const handleRetry = () => { void retry(); };
    retryButton.addEventListener('click', handleRetry);
    eventTarget.addEventListener?.('online', handleOnline);
    eventTarget.addEventListener?.('offline', handleOffline);
    setPhase('checking');

    return Object.freeze({
      checking: () => setPhase('checking'),
      unavailable: () => setPhase('unavailable'),
      failed(error) {
        setPhase('unavailable');
        if (error.status >= 500) title.textContent = '服务暂不可用';
        else if (error.message.includes('超时')) title.textContent = '检查超时';
      },
      unauthenticated: () => { globalThis.SubHubPanelDeferredAssets?.reset?.(); return setPhase('unauthenticated'); },
      async authenticated() {
        const generation = ++phaseGeneration;
        await loadMobileEnhancements();
        if (disposed || generation !== phaseGeneration) return false;
        return setPhase('authenticated');
      },
      ready() { return this.authenticated(); },
      retry,
      snapshot: () => Object.freeze({ phase, online, retryPending }),
      dispose() {
        disposed = true;
        phaseGeneration++;
        clearSlowCheck();
        retryButton.removeEventListener?.('click', handleRetry);
        eventTarget.removeEventListener?.('online', handleOnline);
        eventTarget.removeEventListener?.('offline', handleOffline);
      },
    });
  }

  root.SubHubAuthReadiness = Object.freeze({ mount });
  if (root.document?.getElementById?.('authBootPanel')) {
    root.SubHubAuth = mount({ onRetry: () => root.SubHubPanelApp?.init?.() ?? root.init?.() });
  }
})(globalThis);
