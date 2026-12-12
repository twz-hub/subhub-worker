'use strict';

(() => {
  const MAX_AGE = 24 * 60 * 60 * 1000;
  const STALE_AGE = 5 * 60 * 1000;
  let dependencies = {};
  let root = null;
  let snapshot = null;
  let owner = null;
  let restored = false;
  let unavailable = false;
  let freshnessTimer = null;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const counter = value => Number.isSafeInteger(value) && value >= 0;
  const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
  const create = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };

  function clear() {
    if (freshnessTimer !== null) window.clearTimeout?.(freshnessTimer);
    freshnessTimer = null;
    snapshot = null;
    owner = null;
    restored = false;
    unavailable = false;
    if (root) { root.replaceChildren(); root.hidden = true; }
  }

  function render() {
    if (freshnessTimer !== null) window.clearTimeout?.(freshnessTimer);
    freshnessTimer = null;
    if (!root) return;
    if (!authorized() || owner !== epoch()) { clear(); return; }
    root.replaceChildren();
    if (snapshot && (Date.now() - snapshot.at > MAX_AGE || Date.now() < snapshot.at)) snapshot = null;
    root.hidden = false;
    root.dataset.state = offline() ? 'offline' : restored ? 'restored' : 'online';
    root.appendChild(create('h3', 'offline-snapshot-title', '当前会话参考快照'));
    if (!snapshot) {
      root.appendChild(create('p', '', '暂无可用快照，或快照已超过 24 小时。请联网后手动刷新总览。'));
    } else {
      const stale = Date.now() - snapshot.at >= STALE_AGE;
      root.appendChild(create('p', 'offline-snapshot-counts', '节点 ' + snapshot.total + ' · 存活 ' + snapshot.alive + ' · 失效 ' + snapshot.dead + ' · 未检测 ' + snapshot.unknown));
      const stamp = new Date(snapshot.at).toLocaleString('zh-CN', { hour12: false });
      const time = create('time', 'offline-snapshot-time', '本机保存时间：' + stamp + (stale ? ' · 超过 5 分钟，请刷新核对' : ' · 仅供参考'));
      time.setAttribute('datetime', new Date(snapshot.at).toISOString());
      root.appendChild(time);
    }
    root.appendChild(create('p', 'offline-snapshot-status', offline()
      ? '设备离线。快照不代表当前云端状态；未确认的操作请联网后先刷新核对，再手动重试。'
      : unavailable ? '暂时无法连接服务。当前内容仅供参考，请确认网络后手动重试。'
      : restored ? '设备网络恢复，不代表服务器可用。请手动刷新核对；不会自动重放操作。'
        : '快照只保存在当前页面内存，刷新页面或退出登录后清除；不包含节点或订阅凭证。'));
    if (unavailable && !offline() && typeof dependencies.refresh === 'function') {
      const retry = create('button', 'btn btn-ghost btn-sm offline-retry', '重试读取总览');
      retry.type = 'button';
      retry.setAttribute('aria-label', '重试读取总览');
      retry.onclick = async () => {
        retry.disabled = true;
        try { await dependencies.refresh(); } finally { retry.disabled = false; render(); }
      };
      root.appendChild(retry);
    }
    if (snapshot && typeof window.setTimeout === 'function') {
      const age = Date.now() - snapshot.at;
      const deadline = age < STALE_AGE ? STALE_AGE : MAX_AGE + 1;
      freshnessTimer = window.setTimeout(render, Math.max(1, deadline - age));
    }
  }

  function update(summary) {
    if (!authorized()) { clear(); return false; }
    if (owner !== epoch()) clear();
    owner = epoch();
    const fields = ['total', 'alive', 'dead', 'unknown'];
    if (!summary || !fields.every(field => counter(summary[field])) || summary.alive + summary.dead + summary.unknown > summary.total) {
      render();
      return false;
    }
    snapshot = { total: summary.total, alive: summary.alive, dead: summary.dead, unknown: summary.unknown, at: Date.now() };
    restored = false;
    unavailable = false;
    render();
    return true;
  }

  function mount(parent) {
    if (!parent) return null;
    root?.remove();
    root = document.createElement('section');
    root.className = 'offline-snapshot';
    root.setAttribute('aria-label', '当前会话脱敏参考快照');
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    root.hidden = true;
    parent.appendChild(root);
    if (authorized()) owner = epoch();
    render();
    return root;
  }

  window.addEventListener('offline', render);
  window.addEventListener('online', () => { restored = true; render(); });
  window.addEventListener('pagehide', clear);
  window.SubHubPanelOffline = Object.freeze({
    bind(value) { clear(); dependencies = value || {}; },
    mount, update, clear,
    markUnavailable() { if (authorized()) { unavailable = true; render(); } },
    sync() { render(); },
  });
})();
