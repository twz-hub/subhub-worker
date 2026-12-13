'use strict';

(() => {
  const MAX_AGE = 24 * 60 * 60 * 1000;
  const STALE_AGE = 5 * 60 * 1000;
  const VERY_STALE_AGE = 60 * 60 * 1000;
  let dependencies = {};
  let root = null;
  let snapshot = null;
  let owner = null;
  let restored = false;
  let unavailable = false;
  let snapshotCleared = false;
  let retrying = false;
  let retryFailed = false;
  let freshnessTimer = null;
  let lifecycle = 0;
  let renderRevision = 0;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const counter = value => Number.isSafeInteger(value) && value >= 0;
  const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
  const text = (zh, en) => dependencies.getLanguage?.() === 'en' ? en : zh;
  const create = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };

  function clear() {
    lifecycle++;
    renderRevision++;
    if (freshnessTimer !== null) window.clearTimeout?.(freshnessTimer);
    freshnessTimer = null;
    snapshot = null;
    owner = null;
    restored = false;
    unavailable = false;
    snapshotCleared = false;
    retrying = false;
    retryFailed = false;
    if (root) { root.replaceChildren(); root.hidden = true; }
  }

  function render() {
    if (freshnessTimer !== null) window.clearTimeout?.(freshnessTimer);
    freshnessTimer = null;
    if (!root) return;
    if (!authorized() || owner !== epoch()) { clear(); return; }
    if (retrying) {
      root.dataset.state = offline() ? 'offline' : 'retrying';
      root.setAttribute('aria-busy', 'true');
      const status = root.querySelector?.('.offline-snapshot-status');
      if (status) status.textContent = offline()
        ? text('设备离线；正在等待手动读取结束，不会重放操作。', 'Device is offline; waiting for the manual read to finish. No actions are replayed.')
        : text('正在手动读取最新总览；不会排队或自动重放任何操作。', 'Manually checking the latest overview; no actions are queued or replayed.');
      return;
    }
    const currentRender = ++renderRevision;
    const renderedRoot = root, renderedLifecycle = lifecycle;
    root.replaceChildren();
    if (snapshot && (Date.now() - snapshot.at > MAX_AGE || Date.now() < snapshot.at)) snapshot = null;
    root.hidden = false;
    root.setAttribute('aria-label', text('当前会话脱敏参考快照', 'Redacted reference snapshot for this session'));
    root.setAttribute('aria-busy', retrying ? 'true' : 'false');
    root.dataset.state = offline() ? 'offline' : retrying ? 'retrying' : restored ? 'restored' : unavailable ? 'unavailable' : 'online';
    root.appendChild(create('h3', 'offline-snapshot-title', text('当前会话参考快照', 'Current-session reference snapshot')));
    if (!snapshot) {
      root.appendChild(create('p', '', snapshotCleared
        ? text('本机参考快照已清除；联网后可手动刷新总览重新读取。', 'Local reference snapshot cleared. Connect and manually refresh the overview to load a new one.')
        : text('暂无可用快照，或快照已超过 24 小时。请联网后手动刷新总览。', 'No usable snapshot is available, or it is older than 24 hours. Connect and manually refresh the overview.')));
    } else {
      const age = Date.now() - snapshot.at;
      const stale = age >= STALE_AGE;
      const freshness = age < STALE_AGE
        ? text('最近更新', 'Recently updated')
        : age < VERY_STALE_AGE ? text('超过 5 分钟', 'Older than 5 minutes') : text('超过 1 小时', 'Older than 1 hour');
      root.appendChild(create('p', 'offline-snapshot-counts', text('节点 ', 'Nodes ') + snapshot.total + text(' · 存活 ', ' · Alive ') + snapshot.alive + text(' · 失效 ', ' · Unavailable ') + snapshot.dead + text(' · 未检测 ', ' · Untested ') + snapshot.unknown));
      const stamp = new Date(snapshot.at).toLocaleString(dependencies.getLanguage?.() === 'en' ? 'en' : 'zh-CN', { hour12: false });
      const time = create('time', 'offline-snapshot-time', text('本机保存时间：', 'Saved locally: ') + stamp + ' · ' + freshness + (stale ? text('，请刷新核对', ', refresh to verify') : text('，仅供参考', ', reference only')));
      time.setAttribute('data-freshness', age < STALE_AGE ? 'recent' : age < VERY_STALE_AGE ? 'stale' : 'very-stale');
      time.setAttribute('datetime', new Date(snapshot.at).toISOString());
      root.appendChild(time);
      const forget = create('button', 'btn btn-ghost btn-sm offline-forget', text('清除本机快照', 'Forget local snapshot'));
      forget.type = 'button';
      forget.setAttribute('aria-label', text('清除当前页面内存中的本机参考快照', 'Forget the local reference snapshot held in this page'));
      forget.onclick = () => {
        if (!authorized() || owner !== epoch() || retrying || snapshot !== rootSnapshot) return;
        snapshot = null; snapshotCleared = true; render(); root?.focus?.();
      };
      const rootSnapshot = snapshot;
      root.appendChild(forget);
    }
    const status = create('p', 'offline-snapshot-status', offline()
      ? text('设备离线。快照不代表当前云端状态；未确认的操作请联网后先刷新核对，再手动重试。', 'Device is offline. This snapshot does not represent current server state; reconnect, refresh and verify before manually retrying unconfirmed actions.')
      : retrying ? text('正在手动读取最新总览；不会排队或自动重放任何操作。', 'Manually checking the latest overview; no actions are queued or replayed.')
      : retryFailed ? text('重试未能读取最新总览。请检查网络后再次手动重试；当前快照仍只是旧参考。', 'The retry could not load the latest overview. Check the network and retry manually; this snapshot remains reference-only.')
      : unavailable ? text('暂时无法连接服务。当前内容仅供参考，请确认网络后手动重试。', 'The service is temporarily unreachable. This content is reference-only; check the connection and retry manually.')
      : restored ? text('设备网络恢复，不代表服务器可用。请手动刷新核对；不会自动重放操作。', 'Device network returned, but the server may still be unavailable. Refresh manually to verify; no operations are replayed.')
        : text('快照只保存在当前页面内存，刷新页面或退出登录后清除；不包含节点或订阅凭证。', 'Snapshot stays in this page memory and is cleared on reload or logout; it contains no node or subscription credentials.'));
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('aria-atomic', 'true');
    root.appendChild(status);
    if (unavailable && !offline() && typeof dependencies.refresh === 'function') {
      const retry = create('button', 'btn btn-ghost btn-sm offline-retry', retrying ? text('正在重试…', 'Retrying…') : text('重试读取总览', 'Retry overview'));
      retry.type = 'button';
      retry.setAttribute('aria-label', retrying ? text('正在重试读取总览', 'Retrying overview') : text('重试读取总览', 'Retry overview'));
      retry.disabled = retrying;
      retry.onclick = async () => {
        if (retrying || !authorized() || currentRender !== renderRevision || root !== renderedRoot || lifecycle !== renderedLifecycle || owner !== epoch()) return;
        const panelRoot = renderedRoot;
        const requestOwner = epoch();
        const requestLifecycle = lifecycle;
        retrying = true; retryFailed = false;
        retry.disabled = true;
        const previousLabel = retry.textContent;
        retry.textContent = text('正在重试…', 'Retrying…');
        retry.setAttribute('aria-label', text('正在重试读取总览', 'Retrying overview'));
        root.dataset.state = 'retrying';
        root.setAttribute('aria-busy', 'true');
        const status = root.querySelector?.('.offline-snapshot-status');
        if (status) status.textContent = text('正在手动读取最新总览；不会排队或自动重放任何操作。', 'Manually checking the latest overview; no actions are queued or replayed.');
        let succeeded = false;
        try { succeeded = (await dependencies.refresh()) !== false; }
        catch { succeeded = false; }
        if (requestOwner !== epoch() || requestOwner !== owner || requestLifecycle !== lifecycle || panelRoot !== root || !authorized()) return;
        retrying = false;
        retryFailed = !succeeded;
        unavailable = !succeeded;
        if (!succeeded) { retry.textContent = previousLabel; retry.disabled = false; }
        const restoreFocus = typeof document !== 'undefined' && document.activeElement === retry;
        render();
        if (restoreFocus) {
          const nextRetry = root.querySelector?.('.offline-retry');
          if (nextRetry) nextRetry.focus?.();
          else root.focus?.();
        }
      };
      root.appendChild(retry);
    }
    if (snapshot && typeof window.setTimeout === 'function') {
      const age = Date.now() - snapshot.at;
      const deadline = age < STALE_AGE ? STALE_AGE : age < VERY_STALE_AGE ? VERY_STALE_AGE : MAX_AGE + 1;
      freshnessTimer = window.setTimeout(render, Math.max(1, deadline - age));
    }
  }

  function prepareSession() {
    if (!authorized()) { clear(); return false; }
    const current = epoch();
    if (owner !== current) { clear(); owner = current; }
    return true;
  }

  function update(summary) {
    if (!prepareSession()) return false;
    const fields = ['total', 'alive', 'dead', 'unknown'];
    if (!summary || !fields.every(field => counter(summary[field])) || summary.alive + summary.dead + summary.unknown !== summary.total) {
      render();
      return false;
    }
    snapshot = { total: summary.total, alive: summary.alive, dead: summary.dead, unknown: summary.unknown, at: Date.now() };
    restored = false;
    unavailable = false;
    snapshotCleared = false;
    retryFailed = false;
    if (retrying) return true;
    render();
    return true;
  }

  function mount(parent) {
    if (!parent) return null;
    root?.remove();
    lifecycle++;
    root = document.createElement('section');
    root.className = 'offline-snapshot';
    root.setAttribute('aria-label', '当前会话脱敏参考快照');
    root.tabIndex = -1;
    root.hidden = true;
    parent.appendChild(root);
    if (prepareSession()) render();
    return root;
  }

  window.addEventListener('offline', render);
  window.addEventListener('online', () => { restored = true; render(); });
  window.addEventListener('pagehide', clear);
  window.SubHubPanelOffline = Object.freeze({
    bind(value) { clear(); dependencies = value || {}; },
    mount, update, clear,
    markUnavailable() { if (prepareSession()) { unavailable = true; render(); } },
    sync() { render(); },
  });
})();
