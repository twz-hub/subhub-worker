'use strict';

(() => {
  const PATH = '/api/audit?limit=50';
  const MAX_ENTRIES = 50;
  const CACHE_MS = 60000;
  let dependencies = {}, root = null, body = null, status = null, loadButton = null;
  let ownerEpoch = null, revision = 0, pending = null, cache = null;
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (chinese, translated) => english() ? translated : chinese;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const create = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = String(value);
    if (className) element.className = className;
    return element;
  };
  const validStatus = value => Number.isSafeInteger(value) && value >= 100 && value <= 599;
  function normalize(input, now = Date.now()) {
    if (input?.scope !== 'this_coordinator_admin_operations' || !Array.isArray(input.entries) || input.entries.length > MAX_ENTRIES) return null;
    const events = [];
    for (const entry of input.entries) {
      if (entry?.action !== 'POST /api/subs/sync') continue;
      if (!validStatus(entry.status) || entry.actor !== 'admin' || typeof entry.at !== 'string' || entry.at.length > 32 ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(entry.at) ||
        (globalThis.SubHubTime && !globalThis.SubHubTime.validCalendarDate(entry.at))) return null;
      const stamp = Date.parse(entry.at);
      if (!Number.isFinite(stamp) || stamp > now + 5 * 60 * 1000) return null;
      const auditOutcome = entry.status < 400 ? 'success' : entry.status < 500 ? 'rejected' : 'failed';
      if (entry.outcome !== auditOutcome) return null;
      const outcome = auditOutcome === 'success' ? 'completed' : auditOutcome;
      events.push({ at: new Date(stamp).toISOString(), stamp, status: entry.status, outcome });
    }
    events.sort((left, right) => right.stamp - left.stamp);
    return { events, more: typeof input.nextCursor === 'string' && input.nextCursor.length > 0 };
  }

  function clearContent() {
    body?.replaceChildren();
    if (status) status.textContent = text(
      '仅手动读取当前协调器保留的订阅同步审计项；计划任务的完整历史不在此数据中。',
      'Manually loads retained subscription-sync audit entries from this coordinator only; scheduled-job history is not included.'
    );
  }

  function render(data, fromCache = false) {
    if (!root || !body || !status || !authorized() || ownerEpoch !== epoch()) return false;
    body.replaceChildren();
    const note = create('p', text(
      '从当前协调器最新最多 50 条管理员留痕中筛选手动同步（保留最多 7 天），不是最新 50 次同步。不会显示来源名称、URL、标识或错误正文。没有记录不代表没有发生同步；计划同步历史不由此接口提供。',
      'Filters manual syncs from at most the latest 50 administrator audit entries retained by this coordinator for up to 7 days, not the latest 50 syncs. Source names, URLs, IDs and error bodies are omitted. No entries does not mean no sync occurred; scheduled-sync history is not included.'
    ), 'panel-sync-timeline-note');
    body.appendChild(note);
    if (!data.events.length) {
      body.appendChild(create('p', text('当前保留窗口内没有可展示的手动同步审计项。', 'No manual sync audit entries are available in the retained window.')));
    } else {
      const list = create('ol', undefined, 'panel-sync-timeline-list');
      list.setAttribute('aria-label', text('订阅手动同步审计时间线', 'Manual subscription sync audit timeline'));
      for (const event of data.events) {
        const item = create('li', undefined, 'panel-sync-timeline-item panel-sync-timeline-' + event.outcome);
        const time = create('time', event.at, 'panel-sync-timeline-time');
        time.dateTime = event.at;
        const outcome = event.outcome === 'completed' ? text('请求完成', 'Request completed')
          : event.outcome === 'rejected' ? text('请求被拒绝', 'Request rejected') : text('请求失败', 'Request failed');
        item.append(time, create('span', outcome, 'panel-sync-timeline-outcome'), create('span', 'HTTP ' + event.status, 'panel-sync-timeline-status'));
        list.appendChild(item);
      }
      body.appendChild(list);
    }
    if (data.more) body.appendChild(create('p', text('仅展示最新 50 条；不会自动读取下一页。', 'Showing only the latest 50; additional pages are not loaded automatically.')));
    status.textContent = fromCache
      ? text('复用 60 秒内的审计快照；点击可手动刷新。', 'Reusing an audit snapshot from the last 60 seconds; click to refresh.')
      : text('时间为 UTC。HTTP 状态表示请求结果，不证明来源内容发生变化。', 'Times are UTC. HTTP status describes the request outcome, not whether source content changed.');
    return true;
  }

  function clear() {
    revision++;
    pending = null;
    cache = null;
    ownerEpoch = epoch();
    clearContent();
    if (loadButton) {
      loadButton.disabled = false;
      loadButton.setAttribute('aria-busy', 'false');
    }
    if (root) root.hidden = !authorized();
  }

  function update() {
    if (!authorized() || ownerEpoch !== epoch()) {
      clear();
      return false;
    }
    if (root) root.hidden = false;
    return true;
  }

  async function refresh(force = false) {
    if (!root || !authorized()) { clear(); return false; }
    if (ownerEpoch !== epoch()) clear();
    if (pending) return pending.promise;
    if (!force && cache && Date.now() - cache.at >= 0 && Date.now() - cache.at < CACHE_MS) return render(cache.value, true);
    const token = { revision: ++revision, epoch: ownerEpoch, promise: null };
    const current = () => authorized() && token.epoch === epoch() && token.revision === revision;
    const restoreFocus = document.activeElement === loadButton;
    pending = token;
    loadButton.disabled = true;
    loadButton.setAttribute('aria-busy', 'true');
    status.textContent = text('正在读取审计时间线…', 'Loading audit timeline…');
    body.replaceChildren();
    token.promise = (async () => {
      try {
        const response = await dependencies.api(PATH);
        if (!current()) return false;
        const data = normalize(response);
        if (!data) throw new Error('invalid_audit_contract');
        cache = { value: data, at: Date.now() };
        return render(data);
      } catch {
        if (current()) {
          body.replaceChildren(create('p', text('时间线暂不可用；请检查网络后手动重试。不会展示原始错误。', 'Timeline unavailable. Check the connection and retry manually. Raw errors are not displayed.')));
          status.textContent = text('读取失败。', 'Read failed.');
        }
        return false;
      } finally {
        if (pending === token) pending = null;
        if (current() && loadButton) {
          loadButton.disabled = false;
          loadButton.setAttribute('aria-busy', 'false');
          const active = document.activeElement;
          const focusLost = restoreFocus && (!active || active === document.body || active === document.documentElement || active.isConnected === false);
          const visible = !document.hidden && document.visibilityState !== 'hidden' && loadButton.isConnected !== false &&
            !loadButton.hidden && !loadButton.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
            (typeof loadButton.getClientRects !== 'function' || loadButton.getClientRects().length > 0);
          if (focusLost && visible) loadButton.focus?.({ preventScroll: true });
        }
      }
    })();
    return token.promise;
  }

  function mount(parent) {
    if (!parent) return null;
    root?.remove();
    clear();
    root = create('section', undefined, 'panel-sync-timeline');
    root.setAttribute('aria-labelledby', 'panelSyncTimelineTitle');
    const heading = create('h3', text('同步日志时间线', 'Sync audit timeline'));
    heading.id = 'panelSyncTimelineTitle';
    const description = create('p', text(
      '手动读取现有审计记录，不会启动同步或自动轮询。',
      'Manually loads existing audit records; it does not start a sync or poll automatically.'
    ));
    loadButton = create('button', text('读取同步日志', 'Load sync log'));
    loadButton.type = 'button';
    loadButton.className = 'btn btn-ghost';
    loadButton.setAttribute('aria-controls', 'panelSyncTimelineEvents');
    loadButton.addEventListener('click', () => { void refresh(true); });
    status = create('p', undefined, 'panel-sync-timeline-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    body = create('div');
    body.id = 'panelSyncTimelineEvents';
    root.append(heading, description, loadButton, status, body);
    parent.appendChild(root);
    ownerEpoch = epoch();
    root.hidden = !authorized();
    clearContent();
    return root;
  }

  window.SubHubPanelSyncTimeline = Object.freeze({ bind(value) { clear(); dependencies = value || {}; ownerEpoch = epoch(); }, mount, update, clear, refresh, normalize });
})();
