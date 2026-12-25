'use strict';

(() => {
  let dependencies = {}, root = null, body = null, feedback = null, button = null, select = null;
  let revision = 0, owner = null, pending = null;
  const cache = new Map();
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const copy = (chinese, translated) => english() ? translated : chinese;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const count = (value, maximum) => Number.isSafeInteger(value) && value >= 0 && value <= maximum;
  const timestamp = value => typeof value === 'string' && value.length <= 32 &&
    (!globalThis.SubHubTime || globalThis.SubHubTime.validCalendarDate(value)) && Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.now() + 60000;
  const safeLabel = (value, maximum) => typeof value === 'string' && [...value].length <= maximum && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]|https?:\/\/|www\.|@/i.test(value);
  const actions = new Set([
    ...['import', 'delete', 'clear', 'test', 'rename', 'set-group', 'batch-group', 'batch-disable', 'toggle-pin', 'pin', 'toggle-disable'].map(action => 'POST /api/nodes/' + action),
    ...['sync', 'update', 'delete', 'labels'].map(action => 'POST /api/subs/' + action),
    ...['create', 'delete'].map(action => 'POST /api/tokens/' + action),
    ...['create', 'password', 'delete', 'wipe'].map(action => 'POST /api/users/' + action),
    'POST /api/settings', 'POST /api/restore', 'POST /api/backups/delete', 'POST /api/clash/sync', 'POST /api/sample/load',
    'POST /api/security/revoke-sessions', 'POST /api/subscription-requests/review', 'POST /api/subscriptions/signed-link',
    'POST /api/subscriptions/signed-link/revoke', 'POST /api/me/password', 'POST /api/me/sessions/revoke-all',
    'GET /api/backup', 'GET /api/backups/download', 'POST /api/health/regional',
  ]);
  const create = (tag, text) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = String(text);
    return element;
  };

  function normalize(kind, input) {
    if (kind === 'audit') {
      if (input?.scope !== 'this_coordinator_admin_operations' || !Array.isArray(input.entries) || input.entries.length > 50) return null;
      const entries = [];
      for (const entry of input.entries) {
        if (!entry || !actions.has(entry.action) || !count(entry.status, 599) || entry.status < 100 || !timestamp(entry.at) || entry.actor !== 'admin') return null;
        const outcome = entry.status < 400 ? 'success' : entry.status < 500 ? 'rejected' : 'failed';
        if (entry.outcome !== outcome) return null;
        entries.push([new Date(entry.at).toISOString(), entry.action, String(entry.status), outcome]);
      }
      return { rows: entries, more: typeof input.nextCursor === 'string' && input.nextCursor.length > 0 };
    }
    if (kind === 'labels') {
      if (!Array.isArray(input?.labels) || input.labels.length > 100) return null;
      const rows = [];
      for (const [index, item] of input.labels.entries()) {
        if (!item || !safeLabel(item.group, 40) || !Array.isArray(item.tags) || item.tags.length > 10 || !item.tags.every(tag => safeLabel(tag, 24) && tag.trim()) || item.updatedAt !== null && (!count(item.updatedAt, Date.now()))) return null;
        rows.push([String(index + 1), item.group || '—', item.tags.join(' · ') || '—', item.updatedAt === null ? '—' : new Date(item.updatedAt).toISOString()]);
      }
      return { rows };
    }
    if (kind !== 'regional' || input?.version !== 1 || input.scope !== 'admin_reported_unverified_regional_observations' || !timestamp(input.generatedAt) || !Array.isArray(input.nodes) || input.nodes.length > 100) return null;
    const rows = [];
    let samplesTotal = 0;
    for (const [index, node] of input.nodes.entries()) {
      if (!Array.isArray(node?.regions) || node.regions.length > 8) return null;
      for (const region of node.regions) {
        if (!region || typeof region.region !== 'string' || !/^[a-z][a-z0-9-]{0,23}$/.test(region.region) || !count(region.samples, 20) || !count(region.measuredSamples, 20) || !count(region.unknownSamples, 20) || region.samples !== region.measuredSamples + region.unknownSamples || !timestamp(region.latestAt) || typeof region.stale !== 'boolean' || !['alive', 'dead', 'unknown'].includes(region.latestStatus)) return null;
        const rate = region.successRatePercent;
        if (region.measuredSamples === 0 ? rate !== null : typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 100) return null;
        if (region.latestStatus === 'alive' ? typeof region.latestLatencyMs !== 'number' || !Number.isFinite(region.latestLatencyMs) || region.latestLatencyMs < 0 || region.latestLatencyMs > 120000 : region.latestLatencyMs !== null) return null;
        if (region.stale && (region.latestStatus !== 'unknown' || region.latestLatencyMs !== null)) return null;
        samplesTotal += region.samples;
        if (samplesTotal > 500) return null;
        rows.push([String(index + 1), region.region, String(region.samples), rate === null ? '—' : rate + '%', region.stale ? copy('过期，当前未知', 'Stale; current unknown') : region.latestStatus, new Date(region.latestAt).toISOString()]);
      }
      if (!node.regions.length) rows.push([String(index + 1), '—', '0', '—', copy('无观测，不代表失败', 'No observation; not a failure'), '—']);
    }
    return { rows, generatedAt: new Date(input.generatedAt).toISOString() };
  }

  function render(kind, value) {
    body.replaceChildren();
    const notes = {
      audit: copy('仅当前协调器最多 200 条、7 天管理员留痕。共享 admin 身份不能追责个人；HTTP 成功不保证内容变化。', 'Current coordinator only: at most 200 entries for 7 days. Shared admin actor does not identify a person; HTTP success does not prove a change.'),
      labels: copy('匿名来源编号只在本次列表中有效。标签为管理员自由分类，不是验证过的质量或安全结论；此处只读。', 'Anonymous source numbers apply only to this list. Labels are administrator classifications, not verified quality or security claims. Read-only view.'),
      regional: copy('管理员手动上报、未经验证的地区标签；不是 Cloudflare 多地区实测。不影响节点质量评分。成功率仅针对留存的非 unknown 样本。', 'Administrator-reported, unverified region labels; not Cloudflare multi-region measurements. Does not affect quality scores. Rates use retained non-unknown observations only.'),
    };
    body.appendChild(create('p', notes[kind]));
    if (value.generatedAt) body.appendChild(create('p', copy('采样时间：', 'Snapshot: ') + value.generatedAt));
    if (!value.rows.length) body.appendChild(create('p', copy('当前范围暂无记录；没有记录不代表没有发生操作或节点失效。', 'No retained records in this scope; absence is not proof that no operation occurred or a node failed.')));
    else {
      const columns = kind === 'audit' ? ['UTC', copy('操作', 'Action'), 'HTTP', copy('结果', 'Outcome')]
        : kind === 'labels' ? [copy('来源编号', 'Source number'), copy('分组', 'Group'), copy('标签', 'Tags'), 'UTC']
          : [copy('节点编号', 'Node number'), copy('地区标签', 'Region label'), copy('样本', 'Samples'), copy('留存成功率', 'Retained success rate'), copy('最新状态', 'Latest status'), 'UTC'];
      const table = create('table'), caption = create('caption', copy('当前请求范围的保留记录', 'Retained records in the current request scope'));
      const head = create('thead'), header = create('tr');
      for (const name of columns) { const cell = create('th', name); cell.setAttribute('scope', 'col'); header.appendChild(cell); }
      head.appendChild(header); const entries = create('tbody');
      for (const row of value.rows) { const line = create('tr'); for (const cell of row) line.appendChild(create('td', cell)); entries.appendChild(line); }
      table.append(caption, head, entries); const scroll = create('div'); scroll.className = 'panel-observations-table'; scroll.appendChild(table); body.appendChild(scroll);
    }
    if (value.more) body.appendChild(create('p', copy('仅最新 50 条；未自动读取更多页面。', 'Latest 50 only; additional pages are not loaded automatically.')));
  }

  function clear() {
    revision++; pending = null; cache.clear(); owner = epoch();
    body?.replaceChildren();
    if (feedback) feedback.textContent = '';
    if (button) { button.disabled = false; button.setAttribute('aria-busy', 'false'); }
    if (root) root.hidden = !authorized();
  }

  function sync() {
    if (!authorized() || owner !== epoch()) clear();
    if (root) root.hidden = !authorized();
  }

  async function refresh() {
    sync();
    if (!authorized() || !root || pending) return false;
    const kind = select.value, capturedEpoch = epoch(), version = revision;
    const current = () => authorized() && epoch() === capturedEpoch && version === revision && select.value === kind;
    const nodes = dependencies.getNodes?.();
    const ids = Array.isArray(nodes) ? [...new Set(nodes.slice(0, 5000).map(node => node?.id).filter(value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value)))].slice(0, 100).sort() : [];
    const scope = kind === 'regional' && ids.length ? '?ids=' + encodeURIComponent(ids.join(',')) : '';
    const key = kind + scope, previous = cache.get(key);
    if (previous && Date.now() - previous.at >= 0 && Date.now() - previous.at < 60000) { render(kind, previous.value); feedback.textContent = copy('复用 60 秒内的快照。', 'Reusing a snapshot from the last 60 seconds.'); return true; }
    const restoreFocus = document.activeElement === button;
    const request = {}; pending = request; body.replaceChildren(); button.disabled = true; button.setAttribute('aria-busy', 'true');
    feedback.textContent = copy('正在读取…', 'Loading…');
    try {
      const paths = { audit: '/api/audit?limit=50', labels: '/api/subs/labels', regional: '/api/health/regional' + scope };
      const response = await dependencies.api(paths[kind]);
      if (!current()) return false;
      const value = normalize(kind, response);
      if (!value) throw new Error('invalid_contract');
      cache.set(key, { value, at: Date.now() }); render(kind, value);
      feedback.textContent = copy('读取完成；仅当前范围，不自动轮询。', 'Loaded for this scope only; no automatic polling.');
      return true;
    } catch {
      if (current()) { body.replaceChildren(); feedback.textContent = copy('此视图暂不可用，接口可能尚未提供或数据不完整。请稍后手动重试。', 'This view is unavailable: the endpoint may be absent or returned incomplete data. Retry manually later.'); }
      return false;
    } finally {
      if (pending === request) pending = null;
      if (current()) { button.disabled = false; button.setAttribute('aria-busy', 'false'); }
      if (current() && restoreFocus) {
        const active = document.activeElement;
        const focusLost = !active || active === document.body || active === document.documentElement || active.isConnected === false;
        const visible = !document.hidden && document.visibilityState !== 'hidden' && button.isConnected !== false &&
          !button.hidden && !button.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
          (typeof button.getClientRects !== 'function' || button.getClientRects().length > 0);
        if (focusLost && visible) button.focus?.({ preventScroll: true });
      }
    }
  }

  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section'); root.className = 'panel-observations';
    const heading = create('h2', copy('运维观察', 'Operations observations'));
    const controls = create('div'); controls.className = 'panel-observations-controls';
    const field = create('label', copy('视图 ', 'View ')); select = create('select'); select.className = 'input';
    for (const [kind, name] of [['audit', copy('管理员留痕', 'Admin operations')], ['labels', copy('来源分类', 'Source classifications')], ['regional', copy('地区上报', 'Reported regions')]]) { const option = create('option', name); option.value = kind; select.appendChild(option); }
    select.value = 'audit'; select.addEventListener('change', clear); field.appendChild(select);
    button = create('button', copy('读取当前视图', 'Load current view')); button.type = 'button'; button.className = 'btn btn-ghost'; button.addEventListener('click', refresh);
    feedback = create('p', copy('按需读取，不自动请求。', 'Loaded on demand; no automatic requests.')); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    body = create('div'); controls.append(field, button); root.append(heading, controls, feedback, body); parent.appendChild(root); sync(); return root;
  }

  window.SubHubPanelObservations = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, clear, sync, refresh, normalize });
})();
