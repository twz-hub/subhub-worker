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
  let readResult = null;
  const queue = new Map();
  const attempts = new Map();
  let pendingSource = false;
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
    readResult = null;
    queue.clear();
    attempts.clear();
    pendingSource = false;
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
        : pendingSource ? text('正在读取订阅来源列表…', 'Loading subscription sources…')
        : text('正在手动读取最新总览。', 'Checking the latest overview.');
      return;
    }
    const currentRender = ++renderRevision;
    const renderedRoot = root, renderedLifecycle = lifecycle;
    const focused = document.activeElement;
    const focusSelector = focused && ['.offline-forget', '.offline-retry'].find(selector => root.querySelector?.(selector) === focused);
    const queueFocus = focused?.dataset?.queueAction && root.contains(focused) ? focused.dataset : null;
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
        if (!authorized() || owner !== epoch() || retrying || currentRender !== renderRevision || snapshot !== rootSnapshot) return;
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
        : text('快照只保存在当前页面内存，页面隐藏、刷新或退出登录后清除。快照不包含节点或订阅凭证。', 'This in-memory snapshot is cleared when the page is hidden, reloaded or signed out. It contains no node or subscription credentials.'));
    if (readResult) {
      const taskName = readResult.task === 'sources' ? text('订阅来源列表', 'Subscription sources') : text('总览', 'Overview');
      const result = readResult.succeeded
        ? text(`最近一次${taskName}手动读取已完成。`, `Last result: ${taskName} manual read completed.`)
        : text(`最近一次${taskName}手动读取未成功，请检查连接后重试。`, `Last result: ${taskName} manual read failed. Check the connection and retry.`);
      status.textContent = result + ' ' + status.textContent;
    }
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('aria-atomic', 'true');
    root.appendChild(status);
    const active = () => authorized() && root === renderedRoot && lifecycle === renderedLifecycle && owner === epoch();
    const currentRenderActive = () => active() && currentRender === renderRevision;
    const run = async (button, task = 'refresh') => {
      if (!currentRenderActive() || retrying || offline()) return;
      pendingSource = task === 'sources';
      readResult = null;
      retrying = true;
      attempts.set(task, (attempts.get(task) || 0) + 1);
      for (const control of root.querySelectorAll('button')) {
        if (control !== button) control.disabled = true;
      }
      button.setAttribute('aria-disabled', 'true');
      button.textContent = text('正在重试…', 'Retrying…');
      button.setAttribute('aria-label', pendingSource ? text('正在重试读取来源', 'Retrying sources') : text('正在重试读取总览', 'Retrying overview'));
      render();
      let succeeded = false;
      try { succeeded = (await dependencies[task]()) !== false; } catch {}
      if (!active()) return;
      readResult = succeeded || pendingSource ? { task, succeeded } : null;
      if (!pendingSource) retryFailed = unavailable = !succeeded;
      retrying = pendingSource = false;
      if (succeeded) queue.delete(task);
      else if (queue.has(task)) queue.set(task, offline() ? 'offline' : 'failed');
      render();
    };
    const queueTarget = renderQueue(currentRenderActive, run, queueFocus);
    if (unavailable && !offline() && typeof dependencies.refresh === 'function') {
      const retry = create('button', 'btn btn-ghost btn-sm offline-retry', text('重试读取总览', 'Retry overview'));
      retry.type = 'button';
      retry.setAttribute('aria-label', retry.textContent);
      retry.onclick = () => run(retry);
      root.appendChild(retry);
    }
    if (snapshot && typeof window.setTimeout === 'function') {
      const age = Date.now() - snapshot.at;
      const deadline = age < STALE_AGE ? STALE_AGE : age < VERY_STALE_AGE ? VERY_STALE_AGE : MAX_AGE + 1;
      freshnessTimer = window.setTimeout(render, Math.max(1, deadline - age));
    }
    if (queueFocus || focusSelector) (queueTarget || (focusSelector && root.querySelector(focusSelector)) || root).focus?.({ preventScroll: true });
  }

  function renderQueue(current, run, focus) {
    if (typeof dependencies.refresh !== 'function') return;
    const section = create('div', 'offline-queue', '');
    const heading = create('h4', '', text(`待手动读取 ${queue.size} 项`, `Pending manual reads (${queue.size})`));
    heading.setAttribute('role', 'status');
    section.appendChild(heading);
    const note = create('p', 'offline-queue-note', text('待办只是在本页内存中的手动读取提醒，不会自动读取、同步远程订阅或重放写入；页面隐藏、刷新或退出登录时清除。', 'These are in-memory reminders for manual reads only. They never trigger automatic reads, sync remote subscriptions or replay writes, and are cleared when the page is hidden, reloaded or signed out.'));
    note.id = 'offline-queue-note';
    section.appendChild(note);
    const tasks = { refresh: text('总览', 'Overview'), sources: text('订阅来源列表', 'Subscription sources') };
    const preferred = focus?.queueAction === 'add' ? 'retry' : focus?.queueAction;
    let target;
    const control = (task, action, caption, disabled = false) => {
      const button = create('button', 'btn btn-ghost btn-sm offline-queue-' + action, caption);
      button.type = 'button'; button.dataset.queueId = task; button.dataset.queueAction = action;
      button.disabled = disabled || retrying;
      button.setAttribute('aria-label', action === 'add' ? caption : caption + ' · ' + tasks[task]);
      button.setAttribute('aria-describedby', 'offline-queue-note');
      if (focus?.queueId === task && !button.disabled && (action === preferred || action === 'add')) target = button;
      return button;
    };
    for (const [task, title] of Object.entries(tasks)) {
      if (typeof dependencies[task] !== 'function') continue;
      const add = control(task, 'add', text('加入待办', 'Queue') + ' · ' + title, queue.has(task));
      add.onclick = () => {
        if (!current() || retrying || queue.has(task)) return;
        queue.set(task, 'pending'); render();
      };
      section.appendChild(add);
    }
    const list = create('ul', 'offline-queue-list', '');
    list.setAttribute('aria-label', heading.textContent);
    for (const [task, state] of queue) {
      const row = create('li', 'offline-queue-item', '');
      row.dataset.queueState = state;
      row.appendChild(create('span', 'offline-queue-label', tasks[task]));
      const attemptCount = attempts.get(task) || 0;
      const attempt = create('span', 'offline-queue-attempts', attemptCount
        ? text(`第 ${attemptCount} 次尝试`, `Attempt ${attemptCount}`)
        : text('尚未尝试', 'Not attempted'));
      attempt.setAttribute('aria-label', attempt.textContent);
      row.appendChild(attempt);
      const stateLabel = create('span', 'offline-queue-state', state === 'pending'
        ? text('等待手动读取', 'Waiting for manual read')
        : state === 'offline' ? text('设备离线', 'Device offline') : text('读取失败', 'Read failed'));
      row.appendChild(stateLabel);
      if (state !== 'pending') row.appendChild(create('span', 'offline-queue-error', state === 'offline'
        ? text('上次读取时设备离线。', 'The device was offline during the last attempt.')
        : text('上次手动尝试未成功，未取得最新数据。请检查连接后重试。', 'No updated data was received. Check the connection and retry.')));
      const retry = control(task, 'retry', offline() ? text('等待联网', 'Waiting for network') : state === 'pending' ? text('立即读取', 'Refresh now') : text('重试', 'Retry'), offline());
      retry.onclick = () => run(retry, task);
      row.appendChild(retry);
      const remove = control(task, 'remove', text('移除', 'Remove'));
      remove.onclick = () => {
        if (!current() || retrying) return;
        queue.delete(task); render();
      };
      row.appendChild(remove);
      list.appendChild(row);
    }
    section.appendChild(list);
    root.appendChild(section);
    return target;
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
    queue.delete('refresh');
    if (retrying) return true;
    readResult = null;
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
  document.addEventListener?.('visibilitychange', () => { if (document.visibilityState === 'hidden') clear(); });
  window.SubHubPanelOffline = Object.freeze({
    bind(value) { clear(); dependencies = value || {}; },
    mount, update, clear,
    markUnavailable() { if (prepareSession()) { unavailable = true; if (!retrying) readResult = null; render(); } },
    sync() { render(); },
  });
})();
