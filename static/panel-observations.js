'use strict';

(() => {
  const MAX_FILTER_LENGTH = 80;
  const MAX_EXPORT_ROWS = 50;
  const exportSchema = Object.freeze({
    audit: { columns: ['utc', 'action', 'status', 'outcome'], date: 0, mode: 3, modes: ['success', 'rejected', 'failed'] },
    labels: { columns: ['source', 'group', 'tags', 'updatedAt'], date: 3, mode: null, modes: [] },
    regional: { columns: ['source', 'region', 'samples', 'successRate', 'latestStatus', 'latestAt'], date: 5, mode: 4, modes: ['alive', 'dead', 'unknown', 'stale'] },
  });
  let dependencies = {}, root = null, body = null, feedback = null, button = null, select = null;
  let revision = 0, owner = null, pending = null, currentKind = null, currentValue = null;
  let filterQuery = '', filterDate = '', filterMode = 'all', filterSort = 'newest';
  let filterMessage = '', exportMessage = '', exportBusy = false;
  const cache = new Map();
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const copy = (chinese, translated) => english() ? translated : chinese;
  const text = copy;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const count = (value, maximum) => Number.isSafeInteger(value) && value >= 0 && value <= maximum;
  const timestamp = value => typeof value === 'string' && value.length <= 32 && Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.now() + 60000;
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

  function render(kind, value, focusKey) {
    currentKind = kind; currentValue = value;
    body.replaceChildren();
    const notes = {
      audit: copy('仅当前协调器最多 200 条、7 天管理员留痕。共享 admin 身份不能追责个人；HTTP 成功不保证内容变化。', 'Current coordinator only: at most 200 entries for 7 days. Shared admin actor does not identify a person; HTTP success does not prove a change.'),
      labels: copy('匿名来源编号只在本次列表中有效。标签为管理员自由分类，不是验证过的质量或安全结论；此处只读。', 'Anonymous source numbers apply only to this list. Labels are administrator classifications, not verified quality or security claims. Read-only view.'),
      regional: copy('管理员手动上报、未经验证的地区标签；不是 Cloudflare 多地区实测。不影响节点质量评分。成功率仅针对留存的非 unknown 样本。', 'Administrator-reported, unverified region labels; not Cloudflare multi-region measurements. Does not affect quality scores. Rates use retained non-unknown observations only.'),
    };
    body.appendChild(create('p', notes[kind]));
    if (value.generatedAt) body.appendChild(create('p', copy('采样时间：', 'Snapshot: ') + value.generatedAt));
    const allRows = Array.isArray(value.rows) ? value.rows : [];
    const rows = visibleRows(kind, value);
    const definition = schema(kind);
    const filterPanel = create('div'); filterPanel.className = 'panel-observations-filter'; filterPanel.setAttribute('role', 'search'); filterPanel.setAttribute('aria-label', copy('观察记录筛选和排序', 'Observation filters and sorting'));
    const searchLabel = create('label', copy('关键词', 'Keyword')); const search = create('input');
    search.type = 'search'; search.maxLength = MAX_FILTER_LENGTH; search.value = filterQuery; search.placeholder = copy('操作、分组或地区标签', 'Action, group or region'); search.setAttribute('aria-label', copy('筛选观察记录关键词', 'Filter observation records by keyword')); search.setAttribute('data-observation-control', 'query');
    search.addEventListener('input', () => { filterQuery = String(search.value || '').slice(0, MAX_FILTER_LENGTH); filterMessage = copy('筛选仅作用于当前内存快照。', 'Filtering only affects the current in-memory snapshot.'); render(kind, value, 'query'); });
    search.addEventListener('keydown', event => { if (event.key === 'Escape' && filterQuery) { filterQuery = ''; filterMessage = copy('已清除关键词筛选。', 'Keyword filter cleared.'); render(kind, value, 'query'); } }); searchLabel.appendChild(search);
    const dateLabel = create('label', copy('日期', 'Date')); const date = create('input');
    date.type = 'date'; date.value = filterDate; date.setAttribute('aria-label', copy('按 UTC 日期筛选', 'Filter by UTC date')); date.setAttribute('data-observation-control', 'date');
    date.addEventListener('change', () => {
      if (date.validity?.badInput) {
        filterMessage = copy('日期格式不完整或无效；保留原筛选。', 'The date is incomplete or invalid; the previous filter is unchanged.');
        render(kind, value, 'date');
        return;
      }
      filterDate = String(date.value || '').slice(0, 10);
      filterMessage = copy('日期筛选仅作用于当前内存快照。', 'Date filtering only affects the current in-memory snapshot.');
      render(kind, value, 'date');
    });
    date.addEventListener('keydown', event => { if (event.key === 'Escape' && filterDate) { filterDate = ''; filterMessage = copy('已清除日期筛选。', 'Date filter cleared.'); render(kind, value, 'date'); } }); dateLabel.appendChild(date);
    filterPanel.append(searchLabel, dateLabel);
    const sortLabel = create('label', copy('排序', 'Sort')); const sort = create('select');
    sort.setAttribute('aria-label', copy('排序观察记录', 'Sort observation records')); sort.setAttribute('data-observation-control', 'sort');
    const sortLabels = { newest: copy('最新优先', 'Newest first'), oldest: copy('最早优先', 'Oldest first'), status: copy('状态/操作', 'Status or action') };
    for (const optionValue of Object.keys(sortLabels)) { const option = create('option', sortLabels[optionValue]); option.value = optionValue; sort.appendChild(option); }
    sort.value = SORT_OPTIONS.includes(filterSort) ? filterSort : 'newest';
    sort.addEventListener('change', () => { filterSort = SORT_OPTIONS.includes(sort.value) ? sort.value : 'newest'; filterMessage = copy('排序仅作用于当前内存快照。', 'Sorting only affects the current in-memory snapshot.'); render(kind, value, 'sort'); });
    sortLabel.appendChild(sort); filterPanel.appendChild(sortLabel);
    if (definition.modes.length) {
      const modeLabel = create('label', copy('结果', 'Outcome')); const mode = create('select'); mode.setAttribute('aria-label', copy('按结果筛选', 'Filter by outcome')); mode.setAttribute('data-observation-control', 'mode');
      const labels = { all: copy('全部结果', 'All outcomes'), success: copy('成功', 'Success'), rejected: copy('拒绝', 'Rejected'), failed: copy('失败', 'Failed'), alive: copy('存活', 'Alive'), dead: copy('失效', 'Dead'), unknown: copy('未知', 'Unknown'), stale: copy('过期', 'Stale') };
      for (const optionValue of ['all', ...definition.modes]) { const option = create('option', labels[optionValue] || optionValue); option.value = optionValue; mode.appendChild(option); }
      mode.value = filterMode; mode.addEventListener('change', () => { filterMode = definition.modes.includes(mode.value) ? mode.value : 'all'; filterMessage = copy('结果筛选仅作用于当前内存快照。', 'Outcome filtering only affects the current in-memory snapshot.'); render(kind, value, 'mode'); }); modeLabel.appendChild(mode); filterPanel.appendChild(modeLabel);
    }
    const reset = create('button', copy('清除筛选', 'Clear filters')); reset.type = 'button'; reset.className = 'btn btn-ghost'; reset.disabled = !filterQuery && !filterDate && filterMode === 'all' && filterSort === 'newest'; reset.setAttribute('aria-label', copy('清除关键词、日期、结果和排序', 'Clear keyword, date, outcome and sorting')); reset.setAttribute('data-observation-control', 'reset');
    reset.addEventListener('click', () => { filterQuery = ''; filterDate = ''; filterMode = 'all'; filterSort = 'newest'; filterMessage = copy('已清除本地筛选与排序。', 'Local filters and sorting cleared.'); render(kind, value, 'reset'); }); filterPanel.appendChild(reset);
    const count = create('span', `${rows.length} / ${allRows.length} ${copy('条记录', 'records')}`); count.className = 'panel-observations-filter-count'; count.setAttribute('role', 'status'); count.setAttribute('aria-live', 'polite'); count.setAttribute('aria-atomic', 'true'); filterPanel.appendChild(count);
    body.appendChild(filterPanel);
    const exportPanel = create('div'); exportPanel.className = 'panel-observations-export'; exportPanel.setAttribute('role', 'group'); exportPanel.setAttribute('aria-label', copy('导出当前观察记录', 'Export current observations'));
    for (const format of ['csv', 'json']) {
      const exportButton = create('button', format.toUpperCase() + ' ' + copy('导出', 'export')); exportButton.type = 'button'; exportButton.className = 'btn btn-ghost'; exportButton.disabled = exportBusy || !rows.length || !exportAvailable(); exportButton.setAttribute('data-observation-control', 'export-' + format); exportButton.setAttribute('aria-label', copy('导出当前筛选的 ' + format.toUpperCase(), 'Export filtered ' + format.toUpperCase()));
      exportButton.addEventListener('click', () => exportRows(kind, value, format, visibleRows(kind, value), exportButton)); exportPanel.appendChild(exportButton);
    }
    const exportStatus = create('p', exportMessage); exportStatus.className = 'panel-observations-export-status'; exportStatus.setAttribute('data-observation-status', 'export'); exportStatus.setAttribute('role', 'status'); exportStatus.setAttribute('aria-live', 'polite'); exportPanel.appendChild(exportStatus); body.appendChild(exportPanel);
    const filterStatus = create('p', filterMessage || (rows.length === allRows.length ? copy('未应用本地筛选。', 'No local filters applied.') : copy('当前筛选结果。', 'Filtered results.'))); filterStatus.className = 'panel-observations-filter-status'; filterStatus.setAttribute('role', 'status'); filterStatus.setAttribute('aria-live', 'polite'); body.appendChild(filterStatus);
    if (rows.length > MAX_EXPORT_ROWS) {
      const limit = create('p', copy(`导出最多保留当前排序下前 ${MAX_EXPORT_ROWS} 条可见记录；表格仍显示全部筛选结果。`, `Exports include at most the first ${MAX_EXPORT_ROWS} visible records in the selected order; the table still shows every filtered record.`));
      limit.className = 'panel-observations-export-limit'; limit.setAttribute('role', 'note'); body.appendChild(limit);
    }
    if (!allRows.length) body.appendChild(create('p', copy('当前范围暂无记录；没有记录不代表没有发生操作或节点失效。', 'No retained records in this scope; absence is not proof that no operation occurred or a node failed.')));
    else if (!rows.length) body.appendChild(create('p', copy('没有符合筛选条件的记录；原始快照未改变。', 'No records match these filters; the original snapshot is unchanged.')));
    else {
      const table = create('table'), caption = create('caption', copy('当前筛选范围的保留记录', 'Retained records in the current filtered scope'));
      const head = create('thead'), header = create('tr');
      for (const name of tableColumns(kind)) { const cell = create('th', name); cell.setAttribute('scope', 'col'); header.appendChild(cell); }
      head.appendChild(header); const entries = create('tbody');
      for (const row of rows) { const line = create('tr'); for (const cell of row) line.appendChild(create('td', cell)); entries.appendChild(line); }
      table.append(caption, head, entries); const scroll = create('div'); scroll.className = 'panel-observations-table'; scroll.appendChild(table); body.appendChild(scroll);
    }
    if (value.more) body.appendChild(create('p', copy('仅最新 50 条；未自动读取更多页面。', 'Latest 50 only; additional pages are not loaded automatically.')));
    restoreControl(focusKey);
  }

  function clear() {
    revision++; pending = null; cache.clear(); owner = epoch();
    currentKind = null; currentValue = null; filterQuery = ''; filterDate = ''; filterMode = 'all'; filterSort = 'newest'; filterMessage = ''; exportMessage = ''; exportBusy = false;
    body?.replaceChildren();
    if (feedback) feedback.textContent = '';
    if (button) { button.disabled = false; button.setAttribute('aria-busy', 'false'); }
    if (root) root.hidden = !authorized();
  }

  function schema(kind) { return exportSchema[kind] || exportSchema.audit; }

  function filteredRows(kind, value, query = filterQuery, date = filterDate, mode = filterMode) {
    const definition = schema(kind);
    const rows = Array.isArray(value?.rows) ? value.rows : [];
    const needle = String(query || '').slice(0, MAX_FILTER_LENGTH).trim().toLocaleLowerCase();
    const candidateDay = String(date || '').slice(0, 10);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(candidateDay) ? candidateDay : '';
    const selectedMode = definition.mode !== null && definition.modes.includes(mode) ? mode : 'all';
    return rows.filter(row => {
      if (!Array.isArray(row)) return false;
      if (needle && !row.join(' ').toLocaleLowerCase().includes(needle)) return false;
      if (day && String(row[definition.date] || '').slice(0, 10) !== day) return false;
      if (selectedMode !== 'all' && definition.mode !== null) {
        const value = String(row[definition.mode] || '').toLocaleLowerCase();
        if (selectedMode === 'stale' ? value !== 'stale' && !value.includes('过期') : value !== selectedMode) return false;
      }
      return true;
    });
  }

  const SORT_OPTIONS = Object.freeze(['newest', 'oldest', 'status']);

  function sortableTime(value) {
    const parsed = Date.parse(String(value || ''));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function sortRows(kind, rows, sort = filterSort) {
    const definition = schema(kind);
    const selectedSort = SORT_OPTIONS.includes(sort) ? sort : 'newest';
    const copyRows = (Array.isArray(rows) ? rows : []).filter(Array.isArray).map((row, index) => ({ row, index }));
    const compare = (left, right) => {
      if (selectedSort === 'status') {
        const leftValue = definition.mode === null ? left.row[1] : left.row[definition.mode];
        const rightValue = definition.mode === null ? right.row[1] : right.row[definition.mode];
        const status = String(leftValue || '').localeCompare(String(rightValue || ''), undefined, { sensitivity: 'base' });
        if (status) return status;
      }
      const leftTime = sortableTime(left.row[definition.date]);
      const rightTime = sortableTime(right.row[definition.date]);
      if (leftTime === null || rightTime === null) {
        if (leftTime !== rightTime) return leftTime === null ? 1 : -1;
        return left.index - right.index;
      }
      if (leftTime !== rightTime) return selectedSort === 'oldest' ? leftTime - rightTime : rightTime - leftTime;
      return left.index - right.index;
    };
    return copyRows.sort(compare).map(entry => entry.row);
  }

  function visibleRows(kind, value, query = filterQuery, date = filterDate, mode = filterMode, sort = filterSort) {
    return sortRows(kind, filteredRows(kind, value, query, date, mode), sort);
  }

  function csvCell(value) {
    let text = String(value ?? '');
    if (/^[\u0000-\u0020\u007f\u00a0\ufeff]*[=+\-@]/.test(text)) text = "'" + text;
    return `"${text.replaceAll('"', '""')}"`;
  }

  function exportText(kind, rows, format = 'csv') {
    const definition = schema(kind);
    const selected = (Array.isArray(rows) ? rows : []).filter(Array.isArray).slice(0, MAX_EXPORT_ROWS)
      .map(row => definition.columns.map((_, index) => String(row[index] ?? '')));
    if (format === 'json') return JSON.stringify({ version: 1, kind, columns: definition.columns, rows: selected }, null, 2);
    return [definition.columns, ...selected].map(row => row.map(csvCell).join(',')).join('\n') + '\n';
  }

  function exportAvailable() {
    return typeof dependencies.exportFile === 'function' || typeof globalThis.Blob === 'function' && typeof globalThis.URL?.createObjectURL === 'function';
  }

  function browserExport(filename, content, type) {
    if (typeof globalThis.Blob !== 'function' || typeof globalThis.URL?.createObjectURL !== 'function' || !document?.createElement) return false;
    const blob = new globalThis.Blob([content], { type });
    const url = globalThis.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = filename; link.rel = 'noopener'; link.click?.();
    globalThis.URL.revokeObjectURL?.(url);
    return true;
  }

  async function exportRows(kind, value, format, rows = visibleRows(kind, value), trigger = null) {
    if (!authorized() || !rows.length || exportBusy || !['csv', 'json'].includes(format)) return false;
    const capturedOwner = owner, capturedEpoch = epoch(), capturedValue = value;
    const extension = format === 'json' ? 'json' : 'csv';
    const mime = format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8';
    const content = exportText(kind, rows, format);
    exportBusy = true; exportMessage = text('正在准备导出…', 'Preparing export…');
    for (const key of ['export-csv', 'export-json']) findControl(key)?.setAttribute('aria-disabled', 'true');
    const status = descendants(body).find(item => item.getAttribute?.('data-observation-status') === 'export');
    if (status) status.textContent = exportMessage;
    let saved = false;
    try {
      if (typeof dependencies.exportFile === 'function') saved = (await dependencies.exportFile(`observations-${kind}.${extension}`, content, mime)) !== false;
      else saved = browserExport(`observations-${kind}.${extension}`, content, mime);
    } catch {}
    if (authorized() && owner === capturedOwner && epoch() === capturedEpoch && currentValue === capturedValue) {
      exportBusy = false;
      exportMessage = saved ? text('导出已生成；文件只含当前筛选后的匿名白名单字段。', 'Export created with only the filtered anonymous allowlisted fields.') : text('导出无法生成；未创建文件，请重试。', 'The export could not be created; no file was saved. Please retry.');
      const activeControl = document.activeElement?.getAttribute?.('data-observation-control');
      const restoreKey = activeControl || (!document.activeElement || document.activeElement === trigger ? 'export-' + format : undefined);
      render(kind, value, restoreKey);
    }
    return saved;
  }

  function descendants(node, output = []) {
    for (const child of node?.children || []) { output.push(child); descendants(child, output); }
    return output;
  }

  function restoreControl(key) {
    if (!key) return;
    const target = findControl(key);
    if (target && !target.disabled && target.getAttribute?.('aria-disabled') !== 'true') {
      target.focus?.({ preventScroll: true });
      return;
    }
    findControl('query')?.focus?.({ preventScroll: true });
  }

  function findControl(key) {
    return descendants(body).find(item => item.getAttribute?.('data-observation-control') === key);
  }

  function tableColumns(kind) {
    const copy = text;
    return kind === 'audit' ? ['UTC', copy('操作', 'Action'), 'HTTP', copy('结果', 'Outcome')]
      : kind === 'labels' ? [copy('来源编号', 'Source number'), copy('分组', 'Group'), copy('标签', 'Tags'), 'UTC']
        : [copy('节点编号', 'Node number'), copy('地区标签', 'Region label'), copy('样本', 'Samples'), copy('留存成功率', 'Retained success rate'), copy('最新状态', 'Latest status'), 'UTC'];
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
    button = create('button', copy('读取当前视图', 'Load current view')); button.type = 'button'; button.className = 'btn btn-ghost panel-observations-load'; button.setAttribute('aria-controls', 'panelObservationsBody'); button.addEventListener('click', refresh);
    feedback = create('p', copy('按需读取，不自动请求。', 'Loaded on demand; no automatic requests.')); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    feedback.setAttribute('id', 'panelObservationsViewStatus'); button.setAttribute('aria-describedby', 'panelObservationsViewStatus');
    body = create('div'); body.setAttribute('id', 'panelObservationsBody'); controls.append(field, button); root.append(heading, controls, feedback, body); parent.appendChild(root); sync(); return root;
  }

  window.SubHubPanelObservations = Object.freeze({
    bind(value) { clear(); dependencies = value || {}; },
    mount, clear, sync, refresh, normalize, filteredRows, sortRows, visibleRows, exportText, exportRows,
  });
})();
