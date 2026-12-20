'use strict';

(() => {
  const sourceList = document.getElementById('subSourceList');
  const section = sourceList?.closest('.source-section');
  if (!section) return;

  const panel = document.createElement('section');
  panel.className = 'subscription-export-tools';
  panel.hidden = true;
  panel.setAttribute('aria-labelledby', 'sourceExportTitle');
  const heading = document.createElement('div');
  heading.className = 'card-head';
  const title = document.createElement('h3');
  title.className = 'card-title';
  title.id = 'sourceExportTitle';
  title.textContent = '按来源导出';
  heading.append(title);

  const form = document.createElement('div');
  form.className = 'source-export-row';
  const sourceLabel = document.createElement('label');
  sourceLabel.className = 'source-export-field';
  sourceLabel.textContent = '订阅来源';
  const source = document.createElement('select');
  source.className = 'input select';
  source.setAttribute('aria-label', '选择订阅来源');
  sourceLabel.append(source);

  const targetLabel = document.createElement('label');
  targetLabel.className = 'source-export-field';
  targetLabel.textContent = '导出格式';
  const target = document.createElement('select');
  target.className = 'input select';
  target.setAttribute('aria-label', '选择导出格式');
  for (const [value, label] of [['clash', 'Clash / Mihomo'], ['singbox', 'sing-box'], ['base64', 'Base64']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    target.append(option);
  }
  targetLabel.append(target);
  const formatHint = document.createElement('span');
  formatHint.className = 'source-export-format-hint';
  formatHint.id = 'sourceExportFormatHint';
  formatHint.textContent = 'Clash / Mihomo：YAML；sing-box：JSON 配置；Base64：节点链接文本。复制正文暂存上限 2 MiB；超限时仍可下载，需从文件复制。';
  target.setAttribute('aria-describedby', 'sourceExportFormatHint');
  targetLabel.append(formatHint);

  const download = document.createElement('button');
  download.className = 'btn btn-primary';
  download.type = 'button';
  download.textContent = '下载来源配置';
  const safety = document.createElement('div');
  safety.className = 'source-export-safety';
  safety.id = 'sourceExportSafety';
  safety.textContent = '配置可能包含服务器地址、端口和连接参数。“清除暂存正文”只清除页面内存，不会删除下载文件或清空系统剪贴板。';
  download.setAttribute('aria-describedby', safety.id + ' ' + formatHint.id);
  const copy = document.createElement('button');
  copy.className = 'btn btn-ghost source-export-copy';
  copy.type = 'button';
  copy.textContent = '复制刚生成配置';
  copy.hidden = true;
  copy.setAttribute('aria-describedby', safety.id);
  const refresh = document.createElement('button');
  refresh.className = 'icon-btn';
  refresh.type = 'button';
  refresh.title = '刷新订阅来源';
  refresh.setAttribute('aria-label', refresh.title);
  refresh.textContent = '刷新';
  const retry = document.createElement('button');
  retry.className = 'btn btn-ghost source-export-retry';
  retry.type = 'button';
  retry.textContent = '重试';
  retry.hidden = true;
  const forget = document.createElement('button');
  forget.className = 'btn btn-ghost source-export-forget';
  forget.type = 'button';
  forget.textContent = '清除暂存正文';
  forget.hidden = true;
  form.append(sourceLabel, targetLabel, download, copy, refresh, retry, forget);

  const status = document.createElement('p');
  status.className = 'hint source-export-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.setAttribute('aria-atomic', 'true');

  const batch = document.createElement('details');
  batch.className = 'source-export-batch';
  const batchSummary = document.createElement('summary');
  batchSummary.textContent = '多来源配置批量导出';
  const batchNote = document.createElement('p');
  batchNote.className = 'source-export-batch-note';
  batchNote.textContent = '仅导出当前管理员账号可见的来源；每次只请求一个来源。配置文件可能含敏感连接信息，浏览器可能询问是否允许多个下载。失败或取消不会撤回已下载文件。来源选择和结果只保留在当前页面内存。';
  const batchSearchLabel = document.createElement('label');
  batchSearchLabel.className = 'source-export-field';
  batchSearchLabel.textContent = '筛选来源';
  const batchSearch = document.createElement('input');
  batchSearch.className = 'input';
  batchSearch.type = 'search';
  batchSearch.setAttribute('aria-label', '筛选批量导出的订阅来源');
  batchSearchLabel.append(batchSearch);
  const batchFieldset = document.createElement('fieldset');
  batchFieldset.className = 'source-export-batch-fieldset';
  const batchLegend = document.createElement('legend');
  batchLegend.textContent = '选择要导出的来源';
  const batchChoices = document.createElement('div');
  batchChoices.className = 'source-export-batch-choices';
  batchChoices.setAttribute('role', 'group');
  batchChoices.setAttribute('aria-label', '批量导出的订阅来源');
  batchFieldset.append(batchLegend, batchChoices);
  const batchActions = document.createElement('div');
  batchActions.className = 'source-export-batch-actions';
  const batchSelectVisible = document.createElement('button');
  batchSelectVisible.className = 'btn btn-ghost';
  batchSelectVisible.type = 'button';
  batchSelectVisible.textContent = '全选当前结果';
  const batchClearSelection = document.createElement('button');
  batchClearSelection.className = 'btn btn-ghost';
  batchClearSelection.type = 'button';
  batchClearSelection.textContent = '清空选择';
  const batchStart = document.createElement('button');
  batchStart.className = 'btn btn-primary';
  batchStart.type = 'button';
  batchStart.textContent = '开始批量下载';
  const batchCancel = document.createElement('button');
  batchCancel.className = 'btn btn-ghost';
  batchCancel.type = 'button';
  batchCancel.textContent = '取消后续导出';
  batchCancel.hidden = true;
  const batchRetryFailed = document.createElement('button');
  batchRetryFailed.className = 'btn btn-ghost';
  batchRetryFailed.type = 'button';
  batchRetryFailed.textContent = '仅重试失败来源';
  batchRetryFailed.hidden = true;
  batchActions.append(batchSelectVisible, batchClearSelection, batchStart, batchCancel, batchRetryFailed);
  const batchPreview = document.createElement('p');
  batchPreview.className = 'hint source-export-batch-preview';
  batchPreview.setAttribute('role', 'status');
  batchPreview.setAttribute('aria-live', 'polite');
  batchPreview.setAttribute('aria-atomic', 'true');
  const batchStatus = document.createElement('p');
  batchStatus.className = 'hint source-export-batch-status';
  batchStatus.setAttribute('role', 'status');
  batchStatus.setAttribute('aria-live', 'polite');
  batchStatus.setAttribute('aria-atomic', 'true');
  const batchResults = document.createElement('ol');
  batchResults.className = 'source-export-batch-results';
  batchResults.setAttribute('aria-label', '批量导出结果');
  batch.append(batchSummary, batchNote, batchSearchLabel, batchFieldset, batchActions, batchPreview, batchStatus, batchResults);
  panel.append(heading, safety, form, status, batch);
  section.before(panel);

  let deps;
  let session = null;
  let active = null;
  let sources = [];
  let sourcesTruncated = false;
  let sourcesStale = false;
  let sourceLoadFailure = '';
  let selectionUnavailable = false;
  let retryAction = null;
  let generated = null;
  let copying = null;
  let batchJob = null;
  let batchSelected = new Set();
  let batchResultById = new Map();
  let batchInputs = new Map();
  const MAX_COPY_LENGTH = 2 * 1024 * 1024;
  const MAX_EXPORT_NODES = 5000;
  const MAX_BATCH_RESULTS = 100;
  const selected = () => sources.find(item => item.id === source.value);
  const canExport = item => item?.node_count > 0 && item.node_count <= MAX_EXPORT_NODES;
  const selectedBatchSources = () => sources.filter(item => canExport(item) && batchSelected.has(item.id));

  function visibleBatchSources() {
    const query = batchSearch.value.trim().toLocaleLowerCase();
    return sources.filter(item => !query || item.name.toLocaleLowerCase().includes(query));
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return bytes + ' B';
    const kibibytes = bytes / 1024;
    if (kibibytes < 1024) return kibibytes.toFixed(kibibytes < 10 ? 1 : 0) + ' KiB';
    return (kibibytes / 1024).toFixed(1) + ' MiB';
  }

  function currentSession() {
    const value = deps?.getSession();
    return value?.admin && typeof value.id === 'string' && value.id
      ? { epoch: value.epoch, id: value.id } : null;
  }

  function sameSession(left, right) {
    return !!left && !!right && left.epoch === right.epoch && left.id === right.id;
  }

  function ownsRequest(owner) {
    return active === owner && sameSession(owner.session, currentSession());
  }

  function controls() {
    const allowed = sameSession(session, currentSession());
    refresh.disabled = source.disabled = target.disabled = retry.disabled = !allowed || !!active;
    download.disabled = !allowed || !!active || !canExport(selected());
    copy.disabled = !allowed || !!active || !generated || !!copying || !sameSession(generated?.session, currentSession());
    forget.hidden = !generated;
    forget.disabled = !allowed || !!active || !generated;
    const selectedCount = selectedBatchSources().length;
    const visibleEligibleCount = visibleBatchSources().filter(canExport).length;
    const hasFailed = [...batchResultById.values()].some(result => result.state === 'failed');
    batchSearch.disabled = !allowed || !!active || !!batchJob;
    batchSelectVisible.disabled = !allowed || sourcesStale || !!active || !!batchJob || !visibleEligibleCount;
    batchClearSelection.disabled = !allowed || !!active || !!batchJob || !selectedCount;
    batchStart.disabled = !allowed || sourcesStale || !!active || !!batchJob || !selectedCount;
    batchCancel.hidden = !batchJob;
    batchCancel.disabled = !batchJob || !!batchJob.cancelled;
    batchRetryFailed.hidden = !hasFailed || !!batchJob;
    batchRetryFailed.disabled = !allowed || sourcesStale || !!active || !!batchJob || !hasFailed;
    for (const [id, input] of batchInputs) {
      const item = sources.find(candidate => candidate.id === id);
      input.disabled = !allowed || sourcesStale || !!active || !!batchJob || !canExport(item);
    }
  }

  function renderBatchResults() {
    const rows = [];
    for (const item of sources) {
      const result = batchResultById.get(item.id);
      if (!result) continue;
      const row = document.createElement('li');
      row.className = 'source-export-batch-result is-' + result.state;
      row.textContent = result.state === 'succeeded'
        ? item.name + ' · 已下载 ' + result.filename
        : item.name + ' · 导出失败：' + result.message;
      rows.push(row);
    }
    batchResults.replaceChildren(...rows);
    batchResults.hidden = !rows.length;
  }

  function updateBatchPreview() {
    if (!session) { batchPreview.textContent = ''; return; }
    const chosen = selectedBatchSources();
    const visibleIds = new Set(visibleBatchSources().map(item => item.id));
    const hiddenCount = chosen.filter(item => !visibleIds.has(item.id)).length;
    const format = target.value === 'singbox' ? 'sing-box JSON' : target.value === 'base64' ? 'Base64 链接文本' : 'Clash / Mihomo YAML';
    if (sourcesStale) {
      batchPreview.textContent = '来源列表读取失败，批量导出已暂停；请刷新并核实关联节点数量后重试。';
    } else if (!sources.length) {
      batchPreview.textContent = '没有可批量导出的来源。请先刷新订阅来源列表。';
    } else if (!chosen.length) {
      batchPreview.textContent = '请选择至少一个有 1–' + MAX_EXPORT_NODES + ' 个关联节点的来源；当前格式：' + format + '。';
    } else {
      const nodeTotal = chosen.reduce((total, item) => total + item.node_count, 0);
      batchPreview.textContent = '已选 ' + chosen.length + ' 个来源、' + nodeTotal + ' 个关联节点；格式：' + format + '。每个文件单独生成，已完成文件不会随取消撤回。' +
        (hiddenCount ? ' 当前筛选隐藏 ' + hiddenCount + ' 个已选来源。' : '');
    }
    if (sourcesTruncated) batchPreview.textContent += ' 接口结果超过 ' + MAX_BATCH_RESULTS + ' 项，仅载入前 ' + MAX_BATCH_RESULTS + ' 项。';
  }

  function renderBatchSources() {
    batchInputs = new Map();
    const rows = visibleBatchSources().map(item => {
      const label = document.createElement('label');
      label.className = 'source-export-batch-choice' + (canExport(item) ? '' : ' is-unavailable');
      const input = document.createElement('input');
      input.className = 'source-export-batch-checkbox';
      input.type = 'checkbox';
      input.value = item.id;
      input.checked = batchSelected.has(item.id);
      input.disabled = !canExport(item);
      input.addEventListener('change', () => {
        if (!synchronize() || batchJob) return;
        if (input.checked) batchSelected.add(item.id);
        else batchSelected.delete(item.id);
        batchResultById.clear();
        renderBatchResults();
        updateBatchPreview();
        controls();
      });
      batchInputs.set(item.id, input);
      const text = document.createElement('span');
      text.className = 'source-export-batch-choice-name';
      text.textContent = item.name + ' · ' + item.node_count + ' 个关联节点';
      label.append(input, text);
      if (!canExport(item)) {
        const reason = document.createElement('span');
        reason.className = 'source-export-batch-choice-reason';
        reason.textContent = item.node_count > MAX_EXPORT_NODES
          ? '超过单来源上限 ' + MAX_EXPORT_NODES + ' 个' : '没有已关联节点';
        label.append(reason);
      }
      return label;
    });
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.className = 'source-export-batch-empty';
      empty.textContent = sources.length ? '没有匹配的来源；已选项目仍保留。' : '刷新来源后可选择批量导出项目。';
      rows.push(empty);
    }
    batchChoices.replaceChildren(...rows);
    updateBatchPreview();
    controls();
  }

  function clearGenerated() {
    generated = null;
    copying = null;
    copy.setAttribute('aria-busy', 'false');
    copy.textContent = '复制刚生成配置';
    copy.hidden = true;
  }

  function suspend() {
    batchJob = null;
    if (active) {
      clearTimeout(active.timeout);
      active.controller.abort();
    }
    active = null;
    status.textContent = '';
    retry.hidden = true;
    retryAction = null;
    clearGenerated();
    batchSelected.clear();
    batchResultById.clear();
    batchInputs.clear();
    batchSearch.value = '';
    batchChoices.replaceChildren();
    batchResults.replaceChildren();
    batchResults.hidden = true;
    batchPreview.textContent = '';
    batchStatus.textContent = '';
    batchCancel.hidden = true;
    batchRetryFailed.hidden = true;
    panel.hidden = true;
    controls();
  }

  function clear() {
    session = null;
    sources = [];
    sourcesTruncated = false;
    sourcesStale = false;
    sourceLoadFailure = '';
    selectionUnavailable = false;
    source.replaceChildren();
    source.value = '';
    target.value = 'clash';
    suspend();
  }

  function synchronize() {
    const next = currentSession();
    if (!sameSession(session, next)) {
      clear();
      session = next;
    }
    controls();
    return !!session;
  }

  function begin() {
    if (!synchronize() || active) return null;
    clearGenerated();
    const owner = { session, controller: new AbortController(), timeout: null, timedOut: false };
    owner.timeout = setTimeout(() => {
      owner.timedOut = true;
      owner.controller.abort();
    }, 30000);
    active = owner;
    panel.hidden = false;
    controls();
    return owner;
  }

  function finish(owner) {
    clearTimeout(owner.timeout);
    // A late response cannot release controls owned by a subsequent session.
    if (active !== owner) return;
    if (!ownsRequest(owner)) { clear(); return; }
    active = null;
    controls();
  }

  function denied(response, data) {
    if (response.status !== 401 && response.status !== 403) return false;
    clear();
    if (response.status === 401) deps?.signedOut(!!data?.setup_required);
    return true;
  }

  function failureMessage(error, fallback, owner) {
    if (owner.timedOut && error?.name === 'AbortError') return '请求超过 30 秒仍未完成，已停止等待。请检查网络后重试。';
    return safeMessage(error instanceof Error ? error.message : '', fallback);
  }

  function safeMessage(value, fallback) {
    const message = typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim() : '';
    const truncated = message.match(/^(.{239}).{2}/u);
    return truncated ? truncated[1] + '…' : message || fallback;
  }

  function updateSelection() {
    if (!synchronize()) return;
    const current = selected();
    const invalidated = !!generated && (generated.sourceId !== current?.id || generated.format !== target.value || !sameSession(generated.session, session));
    if (invalidated) clearGenerated();
    controls();
    retry.hidden = true;
    retryAction = null;
    if (canExport(current)) {
      const format = target.value === 'singbox' ? 'sing-box JSON' : target.value === 'base64' ? 'Base64 链接文本' : 'Clash / Mihomo YAML';
      status.textContent = current.node_count + ' 个已关联节点可导出；当前格式：' + format + '。未关联来源的节点不会包含在导出中。';
    } else if (current) {
      status.textContent = current.node_count
        ? current.node_count + ' 个已关联节点超过单次导出上限 ' + MAX_EXPORT_NODES + ' 个。请减少关联节点后刷新来源列表。'
        : '此来源没有已关联节点。请关联节点后刷新来源列表。';
    } else {
      status.textContent = selectionUnavailable && sources.length
        ? '上次选择的订阅来源已不在刷新结果中。请重新选择来源后再导出。'
        : sources.length ? '请选择订阅来源。' : '没有可导出的订阅来源。请刷新来源列表，或先导入节点并关联订阅来源。';
    }
    if (sourcesTruncated) status.textContent += ' 来源列表超过 100 项，仅显示前 100 项。';
    if (invalidated) status.textContent += ' 已下载配置对应旧的来源或格式；如需复制，请重新下载当前配置。';
    if (sourcesStale) {
      status.textContent += ' ' + sourceLoadFailure + ' 来源列表是上次成功读取的结果，节点数量可能已变化；请刷新核实。';
      retryAction = loadSources;
      retry.hidden = false;
    }
    updateBatchPreview();
  }

  async function loadSources() {
    const retryHadFocus = typeof document !== 'undefined' && document.activeElement === retry;
    const owner = begin();
    if (!owner) return;
    status.textContent = '正在读取订阅来源…';
    retry.hidden = true;
    try {
      const response = await fetch('/api/subs/tools', { signal: owner.controller.signal });
      if (!ownsRequest(owner)) return;
      const data = await response.json().catch(() => null);
      if (!ownsRequest(owner) || denied(response, data)) return;
      if (!response.ok || data?.ok !== true || !Array.isArray(data.sources)) {
        throw new Error(data?.error || '订阅来源加载失败');
      }
      sourcesStale = false;
      sourceLoadFailure = '';
      const previous = source.value;
      sourcesTruncated = data.sources.length > MAX_BATCH_RESULTS;
      sources = data.sources.slice(0, MAX_BATCH_RESULTS).filter(item => typeof item?.id === 'string' && item.id.trim() &&
        typeof item?.name === 'string' && Number.isSafeInteger(item?.node_count) && item.node_count >= 0);
      batchSelected = new Set([...batchSelected].filter(id => sources.some(item => item.id === id && canExport(item))));
      batchResultById.clear();
      const options = sources.map(item => {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = item.name + ' · ' + item.node_count + ' 节点';
        return option;
      });
      const previousStillExists = sources.some(item => item.id === previous);
      if (previous && !previousStillExists) selectionUnavailable = true;
      if (selectionUnavailable && options.length) {
        const unavailable = document.createElement('option');
        unavailable.value = '';
        unavailable.hidden = true;
        unavailable.textContent = '原来源已不可用，请重新选择';
        options.unshift(unavailable);
      }
      if (!options.length) {
        const empty = document.createElement('option');
        empty.value = '';
        empty.textContent = '暂无订阅来源';
        options.push(empty);
      }
      source.replaceChildren(...options);
      if (previousStillExists) source.value = previous;
      panel.hidden = false;
      renderBatchSources();
      updateSelection();
    } catch (error) {
      if (!ownsRequest(owner)) return;
      sourcesStale = true;
      sourceLoadFailure = failureMessage(error, '订阅来源加载失败', owner) + ' 可检查管理员权限或网络后重试。';
      status.textContent = sourceLoadFailure + (sources.length ? ' 来源列表是上次成功读取的结果，节点数量可能已变化；请刷新核实。' : '');
      retryAction = loadSources;
      retry.hidden = false;
      updateBatchPreview();
      controls();
    } finally {
      finish(owner);
      if (retryHadFocus && sameSession(owner.session, currentSession()) && !panel.hidden && retry.hidden &&
          (document.activeElement === retry || document.activeElement === document.body)) source.focus?.({ preventScroll: true });
      else if (retryHadFocus && !retry.hidden && document.activeElement === document.body && panel.hidden === false) retry.focus?.({ preventScroll: true });
    }
  }

  function safeBatchFileName(value, position, format) {
    const extension = format === 'singbox' ? 'json' : format === 'base64' ? 'txt' : 'yaml';
    const stem = (typeof value === 'string' ? value : '')
      .normalize('NFKC')
      .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, '-')
      .replace(/\s+/gu, ' ')
      .replace(/^[-.]+/u, '')
      .trim()
      .slice(0, 56)
      .replace(/[-. ]+$/u, '') || 'source';
    return 'subhub-' + String(position).padStart(3, '0') + '-' + stem + '.' + extension;
  }

  function saveBatchBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.hidden = true;
    document.body.append(anchor);
    try { anchor.click(); }
    finally {
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  async function requestBatchBlob(item, format, owner) {
    const query = new URLSearchParams({ id: item.id, target: format });
    const response = await fetch('/api/subs/export?' + query, { signal: owner.controller.signal });
    if (!ownsRequest(owner)) return null;
    if (!response.ok) {
      let data;
      try { data = await response.json(); } catch { /* Keep the safe fallback. */ }
      if (!ownsRequest(owner) || denied(response, data)) return null;
      throw new Error(data?.error || '来源配置导出失败');
    }
    const blob = await response.blob();
    return ownsRequest(owner) ? blob : null;
  }

  function keyboardActivation(button) {
    let pending = false;
    button.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') pending = true;
    });
    button.addEventListener('pointerdown', () => { pending = false; });
    return event => {
      const activatedByKeyboard = pending || (event.detail === 0 && document.activeElement === button);
      pending = false;
      return activatedByKeyboard;
    };
  }

  const batchStartKeyboardActivation = keyboardActivation(batchStart);
  const batchRetryKeyboardActivation = keyboardActivation(batchRetryFailed);
  const batchCancelKeyboardActivation = keyboardActivation(batchCancel);

  async function runBatch(retryFailed = false, restoreFocus = false) {
    if (!synchronize() || active || batchJob || sourcesStale) return;
    const items = retryFailed
      ? sources.filter(item => batchResultById.get(item.id)?.state === 'failed')
      : selectedBatchSources();
    if (!items.length) return;
    if (!retryFailed) {
      batchResultById.clear();
      renderBatchResults();
    }
    const job = { session, items, cancelled: false, restoreFocus };
    batchJob = job;
    const format = target.value;
    const formatLabel = format === 'singbox' ? 'sing-box JSON' : format === 'base64' ? 'Base64 链接文本' : 'Clash / Mihomo YAML';
    batchStatus.textContent = '批量导出已开始，共 ' + items.length + ' 个来源；格式：' + formatLabel + '。';
    controls();
    if (job.restoreFocus) batchCancel.focus?.({ preventScroll: true });
    for (const [index, item] of items.entries()) {
      if (job !== batchJob || job.cancelled || !sameSession(job.session, currentSession())) break;
      const owner = begin();
      if (!owner) break;
      batchStatus.textContent = '正在导出第 ' + (index + 1) + '/' + items.length + ' 个来源：' + item.name + '。';
      let shouldStop = false;
      try {
        const blob = await requestBatchBlob(item, format, owner);
        if (job !== batchJob || job.cancelled || !ownsRequest(owner)) shouldStop = true;
        else if (!blob) shouldStop = true;
        else {
          const position = Math.max(1, sources.findIndex(sourceItem => sourceItem.id === item.id) + 1);
          const filename = safeBatchFileName(item.name, position, format);
          saveBatchBlob(blob, filename);
          batchResultById.set(item.id, { state: 'succeeded', filename });
        }
      } catch (error) {
        if (job !== batchJob || !ownsRequest(owner)) shouldStop = true;
        else if (job.cancelled && error?.name === 'AbortError') shouldStop = true;
        else batchResultById.set(item.id, { state: 'failed', message: failureMessage(error, '来源配置导出失败', owner) });
      } finally {
        finish(owner);
      }
      if (job !== batchJob) return;
      renderBatchResults();
      if (shouldStop || job.cancelled) break;
    }
    if (job !== batchJob) return;
    batchJob = null;
    const succeeded = [...batchResultById.values()].filter(result => result.state === 'succeeded').length;
    const failed = [...batchResultById.values()].filter(result => result.state === 'failed').length;
    batchStatus.textContent = job.cancelled
      ? '已取消后续导出；本轮已下载 ' + succeeded + ' 个，失败 ' + failed + ' 个。已下载文件无法撤回。'
      : '批量导出完成：下载 ' + succeeded + ' 个，失败 ' + failed + ' 个。' + (failed ? ' 可仅重试失败来源。' : '');
    updateBatchPreview();
    controls();
    const batchFocusStillOwned = document.activeElement === document.body ||
      document.activeElement === batchCancel || document.activeElement === batchStart || document.activeElement === batchRetryFailed;
    if (job.restoreFocus && batchFocusStillOwned) (failed ? batchRetryFailed : batchStart).focus?.({ preventScroll: true });
  }

  refresh.addEventListener('click', loadSources);
  retry.addEventListener('click', () => retryAction?.());
  batchSearch.addEventListener('input', renderBatchSources);
  batchSelectVisible.addEventListener('click', () => {
    if (!synchronize() || batchJob || sourcesStale) return;
    for (const item of visibleBatchSources()) if (canExport(item)) batchSelected.add(item.id);
    batchResultById.clear();
    renderBatchResults();
    renderBatchSources();
  });
  batchClearSelection.addEventListener('click', () => {
    if (!synchronize() || batchJob) return;
    batchSelected.clear();
    batchResultById.clear();
    renderBatchResults();
    renderBatchSources();
  });
  batchStart.addEventListener('click', event => runBatch(false, batchStartKeyboardActivation(event)));
  batchRetryFailed.addEventListener('click', event => runBatch(true, batchRetryKeyboardActivation(event)));
  batchCancel.addEventListener('click', event => {
    if (!batchJob) return;
    batchJob.cancelled = true;
    batchJob.restoreFocus = batchJob.restoreFocus || batchCancelKeyboardActivation(event);
    batchCancel.disabled = true;
    batchStatus.textContent = '正在停止当前请求并取消剩余导出…';
    active?.controller.abort();
  });
  forget.addEventListener('click', () => {
    if (!synchronize() || active || !generated) return;
    clearGenerated();
    status.textContent = '暂存配置正文已从当前页面清除；下载文件和系统剪贴板不会被删除。需要再次复制时请重新下载。';
    controls();
    download.focus?.();
  });
  window.addEventListener?.('pagehide', clear);
  source.addEventListener('change', () => {
    if (selected()) selectionUnavailable = false;
    updateSelection();
  });
  target.addEventListener('change', updateSelection);
  copy.addEventListener('click', async () => {
    if (copying) return;
    if (!synchronize() || !generated || !sameSession(generated.session, session)) {
      clearGenerated();
      status.textContent = '复制内容已清除，请重新下载当前来源配置。';
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      status.textContent = '此浏览器不允许复制到剪贴板；配置仍已下载，请从下载文件中复制。';
      return;
    }
    const owner = generated;
    copying = owner;
    copy.disabled = true;
    copy.setAttribute('aria-busy', 'true');
    copy.textContent = '正在复制…';
    status.textContent = '正在复制配置正文；内容含敏感连接信息。';
    try {
      await navigator.clipboard.writeText(owner.text);
      if (generated !== owner || !sameSession(owner.session, currentSession())) return;
      status.textContent = '配置正文已复制到剪贴板。剪贴板内容包含敏感连接信息，请勿粘贴到不可信位置。';
    } catch {
      if (generated !== owner || !sameSession(owner.session, currentSession())) return;
      generated = null;
      copy.hidden = true;
      status.textContent = '复制失败；为避免保留配置正文，请重新下载后从文件中复制。';
    } finally {
      if (copying === owner) {
        copying = null;
        copy.setAttribute('aria-busy', 'false');
        copy.textContent = '复制刚生成配置';
        controls();
      }
    }
  });
  download.addEventListener('click', async () => {
    const retryHadFocus = typeof document !== 'undefined' && document.activeElement === retry;
    if (!synchronize()) return;
    const current = selected();
    if (!canExport(current) || !['clash', 'singbox', 'base64'].includes(target.value)) return;
    const owner = begin();
    if (!owner) return;
    const format = target.value;
    status.textContent = '正在生成来源配置…';
    retry.hidden = true;
    retryAction = null;
    try {
      const query = new URLSearchParams({ id: current.id, target: format });
      const response = await fetch('/api/subs/export?' + query, { signal: owner.controller.signal });
      if (!ownsRequest(owner)) return;
      if (!response.ok) {
        let message = '来源配置导出失败';
        let data;
        try { data = await response.json(); } catch { /* Keep the safe fallback. */ }
        if (!ownsRequest(owner) || denied(response, data)) return;
        message = data?.error || message;
        throw new Error(message);
      }
      const blob = await response.blob();
      if (!ownsRequest(owner)) return;
      const extension = format === 'clash' ? 'yaml' : format === 'singbox' ? 'json' : 'txt';
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'subhub-source.' + extension;
      anchor.hidden = true;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      let tooLarge = Number.isFinite(blob.size) && blob.size > MAX_COPY_LENGTH;
      try {
        const text = !tooLarge && typeof blob.text === 'function' ? await blob.text() : null;
        if (typeof text === 'string' && text.length > MAX_COPY_LENGTH) tooLarge = true;
        if (typeof text === 'string' && !tooLarge && ownsRequest(owner)) {
          generated = { text, sourceId: current.id, format, session: owner.session };
          copy.hidden = false;
        }
      } catch {
        if (!ownsRequest(owner)) return;
        clearGenerated();
      }
      if (!ownsRequest(owner)) return;
      const size = formatBytes(blob.size);
      status.textContent = current.name + ' · ' + current.node_count + ' 个关联节点已下载为 ' +
        (format === 'clash' ? 'Clash / Mihomo YAML' : format === 'singbox' ? 'sing-box JSON' : 'Base64 链接文本') +
        (size ? '，文件大小 ' + size : '') +
        (generated ? '。可复制刚生成的配置正文；内容含敏感连接信息，可随时清除页面暂存。' : tooLarge ? '；配置超过 2 MiB 暂存上限，不在页面保留正文，请从下载文件中复制。' : '；此浏览器暂不能读取已下载正文，仍可从下载文件中复制。');
    } catch (error) {
      if (ownsRequest(owner)) {
        status.textContent = failureMessage(error, '来源配置导出失败', owner) + ' 请检查来源仍可用、确认有已关联节点后重试，或刷新来源列表。';
        retryAction = () => download.click();
        retry.hidden = false;
      }
    } finally {
      finish(owner);
      if (retryHadFocus && sameSession(owner.session, currentSession()) && !panel.hidden &&
          (document.activeElement === retry || document.activeElement === document.body)) {
        (retry.hidden ? download : retry).focus?.({ preventScroll: true });
      }
    }
  });

  const page = document.getElementById('page-import');
  if (page) new MutationObserver(() => {
    if (page.hidden) suspend(); else loadSources();
  }).observe(page, { attributes: true, attributeFilter: ['hidden'] });

  window.SubHubSubscriptionTools = Object.freeze({
    bind(options) { deps = options; clear(); this.sync(); },
    clear,
    refresh: loadSources,
    sync() {
      if (synchronize() && page && !page.hidden) void loadSources();
    },
  });
  clear();
})();
