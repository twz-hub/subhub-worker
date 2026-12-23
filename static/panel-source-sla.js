'use strict';

(() => {
  const HOUR_MS = 60 * 60 * 1000;
  const MAX_HOURS = 24 * 30;
  const MAX_SOURCES = 100;
  const PAGE_SIZES = [10, 25, 50];
  const MAX_SAVED_VIEWS = 8;
  const MAX_SAVED_VIEW_BYTES = 8192;
  const SAVED_VIEW_BACKUP_SCHEMA = 'subhub.source-sla-filter-views.v1';
  const MAX_VIEW_NAME_LENGTH = 40;
  const SAVED_VIEW_VERSION = 1;
  const MAX_TIMESTAMP = 8_640_000_000_000_000;
  const STATUSES = new Set(['within_sla', 'breached', 'unknown']);
  const UNKNOWN_REASONS = new Set(['disabled', 'insufficient_attempts', 'missing_success_timestamp']);
  const FINDINGS = new Set(['SLA_SYNC_FAILURE_RATE_EXCEEDED', 'SLA_SYNC_SUCCESS_STALE']);
  const DIMENSIONS = new Set(['staleAfterMs', 'minimumAttempts', 'maximumFailureRate']);
  const STATUS_LABELS = { within_sla: '门槛内', breached: '超出门槛', unknown: '未知' };
  const REASON_LABELS = {
    disabled: '同步停用，保持未知',
    insufficient_attempts: '累计尝试次数不足',
    missing_success_timestamp: '缺少成功时间证据',
  };
  const FINDING_LABELS = {
    SLA_SYNC_FAILURE_RATE_EXCEEDED: '累计失败比例高于候选门槛',
    SLA_SYNC_SUCCESS_STALE: '最近成功时间超过候选新鲜度门槛',
  };
  const DIMENSION_LABELS = {
    staleAfterMs: '成功新鲜度',
    minimumAttempts: '最低尝试次数',
    maximumFailureRate: '最高失败比例',
  };

  let dependencies = {};
  let root = null;
  let epochAtMount = null;
  let requestVersion = 0;
  let report = null;
  let preview = null;
  let currentAliases = new Map();
  let feedback = null;
  let refreshButton = null;
  let previewButton = null;
  let staleHours = null;
  let minimumAttempts = null;
  let maximumFailureRate = null;
  let currentOutput = null;
  let previewOutput = null;
  let pending = false;
  let currentControls = null;
  let currentCount = null;
  let currentTableOutput = null;
  let currentPrevious = null;
  let currentNext = null;
  let currentPageStatus = null;
  let currentStatusFilter = null;
  let currentFindingFilter = null;
  let currentSearch = null;
  let currentSort = null;
  let currentPageSize = null;
  let currentPage = 0;
  let currentExportCsv = null;
  let currentExportJson = null;
  let previewControls = null;
  let previewCount = null;
  let previewTableOutput = null;
  let previewPrevious = null;
  let previewNext = null;
  let previewPageStatus = null;
  let previewFindingFilter = null;
  let previewSearch = null;
  let previewSort = null;
  let previewPageSize = null;
  let previewPage = 0;
  let previewExportCsv = null;
  let previewExportJson = null;
  let savedViewOwnerKey = null;
  let savedViewOwnerEpoch = null;
  let savedViewSnapshot = null;
  let savedViews = [];
  let selectedSavedViewId = '';
  let deleteConfirmationId = '';
  let savedViewStorageProblem = '';
  let savedViewStatus = null;
  let savedViewSelect = null;
  let savedViewName = null;
  let savedViewApply = null;
  let savedViewUpdate = null;
  let savedViewDelete = null;
  let savedViewSave = null;
  let savedViewSequence = 0;
  let savedViewExportConsent = null;
  let savedViewExportButton = null;
  let savedViewTransferStatus = null;
  let savedViewImportText = null;
  let savedViewImportPreviewButton = null;
  let savedViewImportButton = null;
  let savedViewImportOutput = null;
  let savedViewImportPreview = null;

  const create = (tag, value, className) => {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = String(value);
    if (className) node.className = className;
    return node;
  };

  function authorized() {
    return typeof dependencies.authorized === 'function' && dependencies.authorized() === true;
  }

  function epoch() {
    return typeof dependencies.epoch === 'function' ? dependencies.epoch() : null;
  }

  function active(token, owner) {
    return !!root && requestVersion === token && authorized() && epoch() === owner && epochAtMount === owner;
  }

  function userId() {
    if (typeof dependencies.getUser !== 'function') return null;
    let value;
    try { value = dependencies.getUser(); } catch { return null; }
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const normalized = String(value);
    return normalized.length > 0 && normalized.length <= 128 && !/[\u0000-\u001f\u007f]/.test(normalized)
      ? normalized : null;
  }

  function savedViewKey() {
    const owner = userId();
    return owner === null ? null : `subhub.source-sla.views.v${SAVED_VIEW_VERSION}.${encodeURIComponent(owner)}`;
  }

  function storage() {
    try {
      const value = globalThis.localStorage;
      return value && typeof value.getItem === 'function' && typeof value.setItem === 'function' ? value : null;
    } catch { return null; }
  }

  function textSize(value) {
    try { return new Blob([value]).size; } catch { return value.length; }
  }

  function hasOnlyKeys(value, keys) {
    return value && typeof value === 'object' && !Array.isArray(value) &&
      Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  }

  function validViewFilters(value) {
    return hasOnlyKeys(value, ['query', 'status', 'finding', 'sort', 'pageSize']) &&
      typeof value.query === 'string' && value.query.length <= 32 && !/[\u0000-\u001f\u007f]/.test(value.query) &&
      ['all', 'within_sla', 'breached', 'unknown'].includes(value.status) &&
      ['all', 'SLA_SYNC_FAILURE_RATE_EXCEEDED', 'SLA_SYNC_SUCCESS_STALE', 'none'].includes(value.finding) &&
      ['alias', 'failure_rate', 'attempts', 'freshness'].includes(value.sort) &&
      PAGE_SIZES.includes(value.pageSize);
  }

  function normalizeSavedViews(value) {
    if (!hasOnlyKeys(value, ['version', 'views']) || value.version !== SAVED_VIEW_VERSION ||
        !Array.isArray(value.views) || value.views.length > MAX_SAVED_VIEWS) return null;
    const ids = new Set();
    const names = new Set();
    const views = [];
    for (const item of value.views) {
      if (!hasOnlyKeys(item, ['id', 'name', 'createdAt', 'updatedAt', 'filters']) ||
          typeof item.id !== 'string' || !/^v[a-z0-9]{1,20}$/.test(item.id) || ids.has(item.id) ||
          typeof item.name !== 'string' || item.name.trim() !== item.name || item.name.length < 1 ||
          item.name.length > MAX_VIEW_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(item.name) ||
          names.has(item.name.toLocaleLowerCase()) || !integer(item.createdAt, 0, MAX_TIMESTAMP) ||
          !integer(item.updatedAt, item.createdAt, MAX_TIMESTAMP) || !validViewFilters(item.filters)) return null;
      ids.add(item.id);
      names.add(item.name.toLocaleLowerCase());
      views.push({ id: item.id, name: item.name, createdAt: item.createdAt, updatedAt: item.updatedAt,
        filters: { ...item.filters } });
    }
    return views;
  }

  function loadSavedViews() {
    savedViews = [];
    selectedSavedViewId = '';
    deleteConfirmationId = '';
    savedViewImportPreview = null;
    savedViewStorageProblem = '';
    savedViewOwnerKey = authorized() ? savedViewKey() : null;
    savedViewOwnerEpoch = authorized() ? epoch() : null;
    savedViewSnapshot = null;
    const store = storage();
    if (!savedViewOwnerKey) {
      if (authorized()) savedViewStorageProblem = '当前账号标识不可用；筛选预设暂不可保存。';
      return;
    }
    if (!store) {
      savedViewStorageProblem = '浏览器本地存储不可用；筛选预设暂不可保存。';
      return;
    }
    try {
      const raw = store.getItem(savedViewOwnerKey);
      savedViewSnapshot = raw;
      if (raw === null) return;
      if (textSize(raw) > MAX_SAVED_VIEW_BYTES) {
        savedViewStorageProblem = '本机筛选预设存档超过容量上限；为保护原数据，已停用编辑。';
        return;
      }
      let parsed;
      try { parsed = JSON.parse(raw); } catch { parsed = null; }
      const normalized = normalizeSavedViews(parsed);
      if (!normalized) {
        savedViewStorageProblem = '本机筛选预设存档无效；为保护原数据，已停用编辑。';
        return;
      }
      savedViews = normalized;
    } catch {
      savedViewStorageProblem = '无法读取本机筛选预设；为保护原数据，已停用编辑。';
    }
  }

  function savedViewPayload(views) {
    return JSON.stringify({ version: SAVED_VIEW_VERSION, views });
  }

  function persistSavedViews(nextViews) {
    const store = storage();
    if (!authorized() || !savedViewOwnerKey || savedViewOwnerEpoch !== epoch() ||
        savedViewKey() !== savedViewOwnerKey || !store || savedViewStorageProblem) {
      announce('当前登录状态或本机存储不可用；筛选预设未更改。');
      return false;
    }
    try {
      const current = store.getItem(savedViewOwnerKey);
      if (current !== savedViewSnapshot) {
        loadSavedViews();
        renderSavedViewControls();
        announce('检测到其他标签页更新了筛选预设；已载入最新版本，本次修改已取消。');
        return false;
      }
      const serialized = savedViewPayload(nextViews);
      if (textSize(serialized) > MAX_SAVED_VIEW_BYTES) {
        announce('筛选预设将超过 8 KiB 容量上限；本次修改未保存。');
        return false;
      }
      const normalized = normalizeSavedViews(JSON.parse(serialized));
      if (!normalized) {
        announce('筛选预设校验失败；本次修改未保存。');
        return false;
      }
      store.setItem(savedViewOwnerKey, serialized);
      savedViewSnapshot = serialized;
      savedViews = normalized;
      savedViewStorageProblem = '';
      savedViewImportPreview = null;
      savedViewImportOutput?.replaceChildren?.();
      renderSavedViewControls();
      return true;
    } catch {
      savedViewStorageProblem = '本机存储写入失败；现有筛选预设保持不变。';
      renderSavedViewControls();
      announce(savedViewStorageProblem);
      return false;
    }
  }

  function currentViewFilters() {
    return {
      query: currentSearch.value.trim(),
      status: currentStatusFilter.value,
      finding: currentFindingFilter.value,
      sort: currentSort.value,
      pageSize: Number(currentPageSize.value),
    };
  }

  function renderSavedViewControls() {
    if (!savedViewSelect) return;
    const selected = selectedSavedViewId;
    savedViewSelect.replaceChildren();
    const placeholder = create('option', '选择已保存的筛选视图');
    placeholder.value = '';
    savedViewSelect.appendChild(placeholder);
    for (const view of savedViews) {
      const option = create('option', view.name);
      option.value = view.id;
      savedViewSelect.appendChild(option);
    }
    selectedSavedViewId = savedViews.some(view => view.id === selected) ? selected : '';
    savedViewSelect.value = selectedSavedViewId;
    const chosen = savedViews.find(view => view.id === selectedSavedViewId);
    const usable = authorized() && !!savedViewOwnerKey && savedViewOwnerEpoch === epoch() &&
      savedViewKey() === savedViewOwnerKey && !savedViewStorageProblem;
    savedViewSelect.disabled = !usable || !savedViews.length;
    savedViewName.disabled = !usable;
    savedViewApply.disabled = !usable || !chosen || !report;
    savedViewUpdate.disabled = !usable || !chosen || !report;
    savedViewDelete.disabled = !usable || !chosen;
    savedViewSave.disabled = !usable || !report || savedViews.length >= MAX_SAVED_VIEWS;
    savedViewDelete.textContent = deleteConfirmationId === selectedSavedViewId && selectedSavedViewId
      ? '确认删除所选视图' : '删除所选视图';
    savedViewDelete.setAttribute('aria-label', savedViewDelete.textContent);
    savedViewStatus.textContent = savedViewStorageProblem ||
      `${savedViews.length} / ${MAX_SAVED_VIEWS} 个账号隔离的本机筛选预设。预设只保存匿名编号筛选条件，不含来源标识或证据。`;
    renderSavedViewTransferControls();
  }

  function applySavedView() {
    const selected = savedViews.find(view => view.id === selectedSavedViewId);
    if (!selected || !report || !authorized() || savedViewOwnerEpoch !== epoch() || savedViewKey() !== savedViewOwnerKey) return false;
    currentSearch.value = selected.filters.query;
    currentStatusFilter.value = selected.filters.status;
    currentFindingFilter.value = selected.filters.finding;
    currentSort.value = selected.filters.sort;
    currentPageSize.value = String(selected.filters.pageSize);
    currentPage = 0;
    renderCurrentRows();
    announce(`已应用筛选视图“${selected.name}”；条件仅作用于本次已加载证据。`);
    return true;
  }

  function saveCurrentView() {
    const name = savedViewName.value.trim();
    if (!report || !name || name.length > MAX_VIEW_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(name)) {
      announce('请输入 1–40 个字符的筛选视图名称；名称不可包含控制字符。');
      savedViewName.focus?.({ preventScroll: true });
      return false;
    }
    if (savedViews.length >= MAX_SAVED_VIEWS) {
      announce(`每个账号最多保存 ${MAX_SAVED_VIEWS} 个筛选视图；请更新或删除已有视图。`);
      return false;
    }
    if (savedViews.some(view => view.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      const duplicate = savedViews.find(view => view.name.toLocaleLowerCase() === name.toLocaleLowerCase());
      selectedSavedViewId = duplicate.id;
      renderSavedViewControls();
      announce(`“${duplicate.name}”已存在；检查当前筛选后，可明确点击“更新所选视图”覆盖。`);
      return false;
    }
    const now = Math.min(Date.now(), MAX_TIMESTAMP);
    let id;
    do { id = `v${now.toString(36)}${(++savedViewSequence).toString(36)}`; }
    while (savedViews.some(view => view.id === id));
    const next = [...savedViews, { id, name, createdAt: now, updatedAt: now, filters: currentViewFilters() }];
    if (!persistSavedViews(next)) return false;
    selectedSavedViewId = id;
    savedViewName.value = name;
    renderSavedViewControls();
    announce(`筛选视图“${name}”已保存在当前账号的本机存储中。`);
    return true;
  }

  function updateSavedView() {
    const selected = savedViews.find(view => view.id === selectedSavedViewId);
    const name = savedViewName.value.trim();
    if (!selected || !report || !name || name.length > MAX_VIEW_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(name)) {
      announce('选择一个视图并输入 1–40 个字符的有效名称后再更新。');
      savedViewName.focus?.({ preventScroll: true });
      return false;
    }
    if (savedViews.some(view => view.id !== selected.id && view.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      announce('另一个筛选视图已使用此名称；请使用不同名称。');
      savedViewName.focus?.({ preventScroll: true });
      return false;
    }
    const updated = { ...selected, name, updatedAt: Math.min(Date.now(), MAX_TIMESTAMP), filters: currentViewFilters() };
    const next = savedViews.map(view => view.id === selected.id ? updated : view);
    if (!persistSavedViews(next)) return false;
    selectedSavedViewId = selected.id;
    savedViewName.value = name;
    renderSavedViewControls();
    announce(`筛选视图“${name}”已更新。`);
    return true;
  }

  function deleteSavedView() {
    const selected = savedViews.find(view => view.id === selectedSavedViewId);
    if (!selected) return false;
    if (deleteConfirmationId !== selected.id) {
      deleteConfirmationId = selected.id;
      renderSavedViewControls();
      announce(`再次按“确认删除所选视图”以删除“${selected.name}”；当前筛选不会改变。`);
      savedViewDelete.focus?.({ preventScroll: true });
      return false;
    }
    const next = savedViews.filter(view => view.id !== selected.id);
    if (!persistSavedViews(next)) return false;
    selectedSavedViewId = '';
    deleteConfirmationId = '';
    savedViewName.value = '';
    renderSavedViewControls();
    announce(`筛选视图“${selected.name}”已删除；当前证据和筛选保持不变。`);
    (savedViews.length ? savedViewSelect : savedViewName)?.focus?.({ preventScroll: true });
    return true;
  }

  function backupViewPayload() {
    return JSON.stringify({
      schema: SAVED_VIEW_BACKUP_SCHEMA,
      views: savedViews.map(view => ({ name: view.name, filters: { ...view.filters } })),
    }, null, 2);
  }

  function importViewPayload(raw) {
    if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_SAVED_VIEW_BYTES ||
        textSize(raw) > MAX_SAVED_VIEW_BYTES) return null;
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return null; }
    if (!hasOnlyKeys(parsed, ['schema', 'views']) || parsed.schema !== SAVED_VIEW_BACKUP_SCHEMA ||
        !Array.isArray(parsed.views) || parsed.views.length < 1 || parsed.views.length > MAX_SAVED_VIEWS) return null;
    const names = new Set();
    const views = [];
    for (const view of parsed.views) {
      if (!hasOnlyKeys(view, ['name', 'filters']) || typeof view.name !== 'string' ||
          view.name.trim() !== view.name || view.name.length < 1 || view.name.length > MAX_VIEW_NAME_LENGTH ||
          /[\u0000-\u001f\u007f]/.test(view.name) || names.has(view.name.toLocaleLowerCase()) ||
          !validViewFilters(view.filters)) return null;
      names.add(view.name.toLocaleLowerCase());
      views.push({ name: view.name, filters: { ...view.filters } });
    }
    return views;
  }

  function viewNameIndex(name, views) {
    const normalized = name.toLocaleLowerCase();
    return views.findIndex(view => view.name.toLocaleLowerCase() === normalized);
  }

  function uniqueImportedName(name, reservedNames) {
    const suffix = '（导入）';
    const base = name.slice(0, Math.max(1, MAX_VIEW_NAME_LENGTH - suffix.length)).trimEnd() + suffix;
    if (!reservedNames.has(base.toLocaleLowerCase())) return base;
    for (let number = 2; number <= MAX_SAVED_VIEWS + 1; number++) {
      const numberedSuffix = `（导入 ${number}）`;
      const candidate = name.slice(0, Math.max(1, MAX_VIEW_NAME_LENGTH - numberedSuffix.length)).trimEnd() + numberedSuffix;
      if (!reservedNames.has(candidate.toLocaleLowerCase())) return candidate;
    }
    return null;
  }

  function importPlan(preview = savedViewImportPreview) {
    if (!preview) return null;
    const next = savedViews.map(view => ({ ...view, filters: { ...view.filters } }));
    const reservedNames = new Set([...savedViews, ...preview.views].map(view => view.name.toLocaleLowerCase()));
    const outcomes = [];
    let added = 0;
    let replaced = 0;
    let skipped = 0;
    const now = Math.min(Date.now(), MAX_TIMESTAMP);
    for (let index = 0; index < preview.views.length; index++) {
      const incoming = preview.views[index];
      const existingIndex = viewNameIndex(incoming.name, next);
      if (!preview.include[index]) {
        skipped++;
        outcomes.push({ name: incoming.name, action: existingIndex >= 0 ? 'skip' : 'omit',
          target: existingIndex >= 0 ? next[existingIndex].name : incoming.name });
        continue;
      }
      if (existingIndex < 0) {
        next.push({ id: '', name: incoming.name, createdAt: now, updatedAt: now, filters: { ...incoming.filters } });
        added++;
        outcomes.push({ name: incoming.name, action: 'add', target: incoming.name });
        continue;
      }
      const choice = preview.choices[index] || 'skip';
      if (choice === 'replace') {
        const existing = next[existingIndex];
        next[existingIndex] = { ...existing, updatedAt: Math.max(now, existing.createdAt), filters: { ...incoming.filters } };
        replaced++;
        outcomes.push({ name: incoming.name, action: 'replace', target: existing.name });
      } else if (choice === 'rename') {
        const target = uniqueImportedName(incoming.name, reservedNames);
        if (!target) return null;
        reservedNames.add(target.toLocaleLowerCase());
        next.push({ id: '', name: target, createdAt: now, updatedAt: now, filters: { ...incoming.filters } });
        added++;
        outcomes.push({ name: incoming.name, action: 'rename', target });
      } else {
        skipped++;
        outcomes.push({ name: incoming.name, action: 'skip', target: next[existingIndex].name });
      }
    }
    return { next, outcomes, added, replaced, skipped, changed: added + replaced };
  }

  function savedViewSnapshotIsCurrent() {
    const store = storage();
    if (!authorized() || !savedViewOwnerKey || savedViewOwnerEpoch !== epoch() ||
        savedViewKey() !== savedViewOwnerKey || !store || savedViewStorageProblem) return false;
    try {
      if (store.getItem(savedViewOwnerKey) === savedViewSnapshot) return true;
    } catch {}
    loadSavedViews();
    renderSavedViewControls();
    return false;
  }

  function renderSavedViewImportPreview() {
    if (!savedViewImportOutput || !savedViewImportButton) return;
    savedViewImportOutput.replaceChildren();
    const plan = importPlan();
    const valid = !!plan && savedViewSnapshotIsCurrent() && !!savedViewImportPreview &&
      savedViewImportPreview.ownerKey === savedViewOwnerKey &&
      savedViewImportPreview.ownerEpoch === savedViewOwnerEpoch &&
      savedViewImportPreview.raw === savedViewImportText.value;
    const fits = valid && plan.next.length <= MAX_SAVED_VIEWS && plan.changed > 0;
    savedViewImportButton.disabled = !fits;
    if (!savedViewImportPreview) return;
    if (!valid) {
      savedViewImportPreview = null;
      savedViewTransferStatus.textContent = '本机存档、登录状态或备份内容已变化；请重新预览后再导入。';
      return;
    }
    const summary = create('p', `预览：${plan.added} 个新增，${plan.replaced} 个替换，${plan.skipped} 个跳过；导入后共 ${plan.next.length}/${MAX_SAVED_VIEWS} 个。确认后只写入筛选条件，不会自动应用。`, 'panel-source-sla-transfer-summary');
    savedViewImportOutput.appendChild(summary);
    const list = create('ul', undefined, 'panel-source-sla-import-list');
    plan.outcomes.forEach((outcome, index) => {
      const item = create('li');
      const includeLabel = create('label', undefined, 'panel-source-sla-import-include');
      const include = create('input');
      include.type = 'checkbox';
      include.checked = savedViewImportPreview.include[index];
      include.dataset.sourceSlaInput = `saved-view-import-include-${index}`;
      include.setAttribute('aria-label', `导入“${outcome.name}”`);
      include.addEventListener('change', () => {
        savedViewImportPreview.include[index] = include.checked;
        renderSavedViewImportPreview();
        findSourceSlaInput(savedViewImportOutput, `saved-view-import-include-${index}`)?.focus?.({ preventScroll: true });
      });
      includeLabel.append(include, create('span', '导入此项'));
      item.appendChild(includeLabel);
      const label = create('span', `“${outcome.name}” — ${outcome.action === 'add' ? '新增' : outcome.action === 'replace' ? '替换' : outcome.action === 'rename' ? `重命名为“${outcome.target}”` : outcome.action === 'omit' ? '跳过导入' : '保留本机'}`);
      item.appendChild(label);
      if (viewNameIndex(savedViewImportPreview.views[index].name, savedViews) >= 0) {
        const select = create('select');
        select.dataset.sourceSlaInput = `saved-view-import-choice-${index}`;
        select.setAttribute('aria-label', `“${outcome.name}”的同名冲突处理`);
        select.disabled = !savedViewImportPreview.include[index];
        for (const [value, title] of [['skip', '保留本机并跳过'], ['replace', '替换本机条件'], ['rename', '另存为新名称']]) {
          const option = create('option', title);
          option.value = value;
          select.appendChild(option);
        }
        select.value = savedViewImportPreview.choices[index] || 'skip';
        select.addEventListener('change', () => {
          savedViewImportPreview.choices[index] = select.value;
          renderSavedViewImportPreview();
          const replacement = findSourceSlaInput(savedViewImportOutput, `saved-view-import-choice-${index}`);
          replacement?.focus?.({ preventScroll: true });
        });
        item.appendChild(select);
      }
      list.appendChild(item);
    });
    savedViewImportOutput.appendChild(list);
    if (plan.next.length > MAX_SAVED_VIEWS) {
      savedViewTransferStatus.textContent = `导入后将超过 ${MAX_SAVED_VIEWS} 个视图上限；请取消勾选要跳过的项目或改为保留本机。`;
    } else if (!plan.changed) {
      savedViewTransferStatus.textContent = '当前选择不会更改本机视图；请勾选需要导入的项目，并选择必要的冲突处理。';
    } else {
      savedViewTransferStatus.textContent = `待确认：新增 ${plan.added} 个、替换 ${plan.replaced} 个、跳过 ${plan.skipped} 个。确认后仅写入本机预设，不会套用筛选。`;
    }
  }

  function findSourceSlaInput(node, name) {
    if (!node) return null;
    if (node.dataset?.sourceSlaInput === name) return node;
    for (const child of node.children || []) {
      const found = findSourceSlaInput(child, name);
      if (found) return found;
    }
    return null;
  }

  function renderSavedViewTransferControls() {
    if (!savedViewExportButton) return;
    const usable = authorized() && !!savedViewOwnerKey && savedViewOwnerEpoch === epoch() &&
      savedViewKey() === savedViewOwnerKey && !savedViewStorageProblem;
    savedViewExportConsent.disabled = !usable;
    savedViewExportButton.disabled = !usable || !savedViews.length || !savedViewExportConsent.checked;
    savedViewImportText.disabled = !usable;
    savedViewImportPreviewButton.disabled = !usable || !savedViewImportText.value.trim();
    if (!usable) savedViewImportButton.disabled = true;
    else if (!savedViewImportPreview) savedViewImportButton.disabled = true;
  }

  function exportSavedViews() {
    if (!savedViewExportConsent?.checked || !savedViews.length || !savedViewSnapshotIsCurrent()) {
      renderSavedViewControls();
      savedViewTransferStatus.textContent = '登录状态、存档版本或隐私确认不可用；未创建备份。';
      return false;
    }
    let objectUrl = null;
    let link = null;
    try {
      const content = backupViewPayload();
      if (textSize(content) > MAX_SAVED_VIEW_BYTES) throw new Error('oversized');
      const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
      objectUrl = URL.createObjectURL(blob);
      link = create('a');
      link.href = objectUrl;
      link.download = `subhub-filter-views-${new Date().toISOString().slice(0, 10)}.json`;
      link.hidden = true;
      root.appendChild(link);
      link.click();
      link.remove();
      const revoke = () => URL.revokeObjectURL(objectUrl);
      if (typeof globalThis.setTimeout === 'function') globalThis.setTimeout(revoke, 0);
      else revoke();
      savedViewTransferStatus.textContent = '筛选视图备份已下载；请确认文件中没有不宜分享的名称或搜索词。';
      return true;
    } catch {
      link?.remove?.();
      if (objectUrl) { try { URL.revokeObjectURL(objectUrl); } catch {} }
      savedViewTransferStatus.textContent = '无法创建备份文件；本机视图没有改变。';
      return false;
    }
  }

  function previewSavedViewImport() {
    savedViewImportPreview = null;
    savedViewImportOutput.replaceChildren();
    if (!savedViewSnapshotIsCurrent()) {
      renderSavedViewControls();
      savedViewTransferStatus.textContent = '本机存档已变化或不可用；请重新读取后再预览。';
      return false;
    }
    const raw = savedViewImportText.value;
    const views = importViewPayload(raw);
    if (!views) {
      savedViewTransferStatus.textContent = `备份 JSON 无效、字段不受支持或超过 ${MAX_SAVED_VIEW_BYTES} 字节；没有修改本机存档。`;
      renderSavedViewTransferControls();
      return false;
    }
    savedViewImportPreview = { raw, views, include: Array(views.length).fill(true), choices: Array(views.length).fill('skip'),
      snapshot: savedViewSnapshot, ownerKey: savedViewOwnerKey, ownerEpoch: savedViewOwnerEpoch };
    renderSavedViewImportPreview();
    return true;
  }

  function createImportedViewId(views) {
    let id;
    do { id = `v${Math.min(Date.now(), MAX_TIMESTAMP).toString(36)}${(++savedViewSequence).toString(36)}`; }
    while (views.some(view => view.id === id));
    return id;
  }

  function confirmSavedViewImport() {
    const preview = savedViewImportPreview;
    if (!preview || preview.raw !== savedViewImportText.value || preview.ownerKey !== savedViewOwnerKey ||
        preview.ownerEpoch !== savedViewOwnerEpoch || preview.snapshot !== savedViewSnapshot || !savedViewSnapshotIsCurrent()) {
      savedViewImportPreview = null;
      renderSavedViewImportPreview();
      savedViewTransferStatus.textContent = '备份预览、本机存档或账号状态已变化；没有导入，请重新预览。';
      return false;
    }
    const plan = importPlan(preview);
    if (!plan || plan.next.length > MAX_SAVED_VIEWS || !plan.changed) {
      renderSavedViewImportPreview();
      savedViewTransferStatus.textContent = '导入方案无效、超出视图上限或没有变更；存档未写入。';
      return false;
    }
    const now = Math.min(Date.now(), MAX_TIMESTAMP);
    const next = plan.next.map(view => {
      const isNew = !view.id;
      return { ...view,
        id: isNew ? createImportedViewId(plan.next) : view.id,
        createdAt: isNew ? now : view.createdAt,
        updatedAt: isNew ? now : view.updatedAt,
        filters: { ...view.filters },
      };
    });
    if (!persistSavedViews(next)) {
      savedViewTransferStatus.textContent = '本机存档未能安全更新；请检查状态后重试。';
      return false;
    }
    savedViewImportPreview = null;
    savedViewImportText.value = '';
    savedViewImportOutput.replaceChildren();
    selectedSavedViewId = '';
    renderSavedViewControls();
    savedViewTransferStatus.textContent = `已导入 ${plan.added} 个、替换 ${plan.replaced} 个并跳过 ${plan.skipped} 个；当前筛选没有应用或改变。`;
    savedViewSelect.focus?.({ preventScroll: true });
    return true;
  }

  function integer(value, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
    return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
  }

  function validPolicy(value) {
    return !!value && typeof value === 'object' && value.version === 1 &&
      integer(value.staleAfterMs, 60_000, 30 * 86_400_000) &&
      integer(value.minimumAttempts, 1, 100) &&
      typeof value.maximumFailureRate === 'number' && Number.isFinite(value.maximumFailureRate) &&
      value.maximumFailureRate >= 0 && value.maximumFailureRate <= 1;
  }

  function validCounts(value, sourceCount) {
    return !!value && typeof value === 'object' &&
      integer(value.withinSla, 0, sourceCount) && integer(value.breached, 0, sourceCount) &&
      integer(value.unknown, 0, sourceCount) && value.withinSla + value.breached + value.unknown === sourceCount;
  }

  function normalizeSource(value) {
    if (!value || typeof value !== 'object' || typeof value.sourceId !== 'string' ||
        !/^[\w-]{1,128}$/.test(value.sourceId) || !STATUSES.has(value.status) ||
        value.unknownReason !== null && !UNKNOWN_REASONS.has(value.unknownReason) ||
        typeof value.enabled !== 'boolean' ||
        !integer(value.attempts) || !integer(value.successes, 0, value.attempts) ||
        value.successAgeMs !== null && !integer(value.successAgeMs, 0, MAX_TIMESTAMP) ||
        value.staleInMs !== null && !integer(value.staleInMs, 0, 30 * 86_400_000) ||
        !Array.isArray(value.findings) || value.findings.length > 2 ||
        value.findings.some(finding => !finding || !FINDINGS.has(finding.code))) return null;
    if (value.status === 'unknown' && value.unknownReason === null || value.status !== 'unknown' && value.unknownReason !== null) return null;
    return {
      sourceId: value.sourceId,
      enabled: value.enabled,
      status: value.status,
      unknownReason: value.unknownReason,
      attempts: value.attempts,
      successes: value.successes,
      failures: value.attempts - value.successes,
      successAgeMs: value.successAgeMs,
      staleInMs: value.staleInMs,
      findings: value.findings.map(finding => finding.code),
    };
  }

  function normalizeReport(value) {
    if (!value || typeof value !== 'object' || value.version !== 1 ||
        !Array.isArray(value.sources) || value.sources.length > MAX_SOURCES ||
        !integer(value.generatedAt, 0, MAX_TIMESTAMP) || !validPolicy(value.policy)) return null;
    const sources = value.sources.map(normalizeSource);
    if (sources.some(source => source === null)) return null;
    const ids = new Set(sources.map(source => source.sourceId));
    const totals = sources.reduce((counts, source) => {
      counts[source.status]++;
      if (source.enabled) counts.enabled++;
      return counts;
    }, { within_sla: 0, breached: 0, unknown: 0, enabled: 0 });
    if (ids.size !== sources.length || !value.summary ||
        value.summary.sourceCount !== sources.length ||
        !integer(value.summary.enabledSources, 0, sources.length) ||
        !validCounts(value.summary, sources.length) || value.summary.enabledSources !== totals.enabled ||
        value.summary.withinSla !== totals.within_sla || value.summary.breached !== totals.breached ||
        value.summary.unknown !== totals.unknown) return null;
    return { generatedAt: value.generatedAt, policy: value.policy, sources: sources.sort((left, right) => left.sourceId.localeCompare(right.sourceId)),
      summary: { sourceCount: sources.length, enabledSources: value.summary.enabledSources,
        withinSla: value.summary.withinSla, breached: value.summary.breached, unknown: value.summary.unknown } };
  }

  function normalizeState(value) {
    if (!value || typeof value !== 'object' || !STATUSES.has(value.status) ||
        value.unknownReason !== null && !UNKNOWN_REASONS.has(value.unknownReason) ||
        !Array.isArray(value.findingCodes) || value.findingCodes.length > 2 ||
        value.findingCodes.some(code => !FINDINGS.has(code))) return null;
    if (value.status === 'unknown' && value.unknownReason === null || value.status !== 'unknown' && value.unknownReason !== null) return null;
    return { status: value.status, unknownReason: value.unknownReason, findingCodes: value.findingCodes.slice() };
  }

  function normalizePreview(value) {
    if (!report || !value || typeof value !== 'object' || value.version !== 1 || value.dryRun !== true ||
        value.sourceCount !== report.summary.sourceCount || !validPolicy(value.baseline?.policy) ||
        !validPolicy(value.candidate?.policy) || !validCounts(value.baseline, value.sourceCount) ||
        !validCounts(value.candidate, value.sourceCount) || !Array.isArray(value.changes) ||
        value.changes.length > MAX_SOURCES) return null;
    const seen = new Set();
    const changes = [];
    for (const row of value.changes) {
      if (!row || typeof row.sourceId !== 'string' || !currentAliases.has(row.sourceId) || seen.has(row.sourceId)) return null;
      const before = normalizeState(row.before), after = normalizeState(row.after);
      if (!before || !after || !Array.isArray(row.introducedFindings) || !Array.isArray(row.clearedFindings) ||
          !Array.isArray(row.relevantPolicyDimensions) ||
          row.introducedFindings.some(code => !FINDINGS.has(code)) || row.clearedFindings.some(code => !FINDINGS.has(code)) ||
          row.relevantPolicyDimensions.some(dimension => !DIMENSIONS.has(dimension))) return null;
      seen.add(row.sourceId);
      changes.push({ sourceId: row.sourceId, before, after,
        introducedFindings: row.introducedFindings.slice(), clearedFindings: row.clearedFindings.slice(),
        relevantPolicyDimensions: row.relevantPolicyDimensions.slice() });
    }
    return { baseline: value.baseline, candidate: value.candidate, changes };
  }

  function announce(message) {
    if (feedback) feedback.textContent = message;
  }

  function setPolicyInputsDisabled(disabled) {
    if (staleHours) staleHours.disabled = disabled;
    if (minimumAttempts) minimumAttempts.disabled = disabled;
    if (maximumFailureRate) maximumFailureRate.disabled = disabled;
  }

  function formatRate(source) {
    if (!source.attempts) return `${source.successes} / 0 次成功 · 失败率未知`;
    const rate = (source.failures / source.attempts * 100).toFixed(1);
    return `${source.successes} / ${source.attempts} 次成功 · 失败 ${source.failures} 次 (${rate}%)`;
  }

  function formatAge(milliseconds) {
    if (!integer(milliseconds, 0, MAX_TIMESTAMP)) return '未知';
    if (milliseconds < 60_000) return '不到 1 分钟前';
    if (milliseconds < 60 * 60_000) return `${Math.floor(milliseconds / 60_000)} 分钟前`;
    if (milliseconds < 24 * 60 * 60_000) return `${(milliseconds / (60 * 60_000)).toFixed(1)} 小时前`;
    return `${(milliseconds / (24 * 60 * 60_000)).toFixed(1)} 天前`;
  }

  function formatFreshness(source) {
    if (source.successAgeMs === null) return '最近成功时间未知';
    const age = `最近成功 ${formatAge(source.successAgeMs)}`;
    if (source.findings.includes('SLA_SYNC_SUCCESS_STALE')) return age + ' · 已超过当前新鲜度门槛';
    if (source.staleInMs === 0) return age + ' · 已到达当前新鲜度门槛';
    return age + ` · 距当前门槛 ${formatAge(source.staleInMs).replace('前', '')}`;
  }

  function statusText(state) {
    if (!state || !STATUS_LABELS[state.status]) return '未知';
    if (state.status !== 'unknown') return STATUS_LABELS[state.status];
    return REASON_LABELS[state.unknownReason] || '证据不足，保持未知';
  }

  function summaryPanel(title, counts, candidate) {
    const section = create('section', undefined, 'panel-source-sla-summary');
    section.appendChild(create('h3', title));
    const list = create('dl');
    const values = [
      ['门槛内', counts.withinSla],
      ['超出门槛', counts.breached],
      ['未知', counts.unknown],
    ];
    for (const [name, value] of values) {
      list.append(create('dt', name), create('dd', value));
    }
    section.appendChild(list);
    if (candidate) section.appendChild(create('p', `候选门槛：${Math.round(candidate.staleAfterMs / HOUR_MS)} 小时成功新鲜度 · 至少 ${candidate.minimumAttempts} 次尝试 · 最高失败比例 ${(candidate.maximumFailureRate * 100).toFixed(1)}%。`));
    return section;
  }

  function sourceOrdinal(sourceId) {
    const match = currentAliases.get(sourceId)?.match(/\d+$/);
    return match ? Number(match[0]) : Number.MAX_SAFE_INTEGER;
  }

  function currentRows() {
    if (!report) return [];
    const query = currentSearch?.value.trim().toLocaleLowerCase() || '';
    const status = currentStatusFilter?.value || 'all';
    const finding = currentFindingFilter?.value || 'all';
    const rows = report.sources.filter(source => {
      const alias = currentAliases.get(source.sourceId) || '';
      const matchesFinding = finding === 'all' || finding === 'none' && source.findings.length === 0 ||
        source.findings.includes(finding);
      return (!query || alias.toLocaleLowerCase().includes(query)) &&
        (status === 'all' || source.status === status) &&
        matchesFinding;
    });
    const aliasOrder = (left, right) => sourceOrdinal(left.sourceId) - sourceOrdinal(right.sourceId);
    if (currentSort?.value === 'failure_rate') {
      rows.sort((left, right) => {
        const rate = source => source.attempts ? (source.attempts - source.successes) / source.attempts : -1;
        return rate(right) - rate(left) || aliasOrder(left, right);
      });
    } else if (currentSort?.value === 'attempts') {
      rows.sort((left, right) => right.attempts - left.attempts || aliasOrder(left, right));
    } else if (currentSort?.value === 'freshness') {
      rows.sort((left, right) => (right.successAgeMs ?? -1) - (left.successAgeMs ?? -1) || aliasOrder(left, right));
    } else {
      rows.sort(aliasOrder);
    }
    return rows;
  }

  function previewRows() {
    if (!preview) return [];
    const query = previewSearch?.value.trim().toLocaleLowerCase() || '';
    const filter = previewFindingFilter?.value || 'all';
    const rows = preview.changes.filter(change => {
      const alias = currentAliases.get(change.sourceId) || '';
      const hasStatusChange = change.before.status !== change.after.status;
      const hasIntroduced = change.introducedFindings.length > 0;
      const hasCleared = change.clearedFindings.length > 0;
      const hasPolicyChange = change.relevantPolicyDimensions.length > 0;
      return (!query || alias.toLocaleLowerCase().includes(query)) &&
        (filter === 'all' || filter === 'status' && hasStatusChange ||
          filter === 'introduced' && hasIntroduced || filter === 'cleared' && hasCleared ||
          filter === 'policy' && hasPolicyChange);
    });
    const aliasOrder = (left, right) => sourceOrdinal(left.sourceId) - sourceOrdinal(right.sourceId);
    if (previewSort?.value === 'status') {
      rows.sort((left, right) => Number(right.before.status !== right.after.status) -
        Number(left.before.status !== left.after.status) || aliasOrder(left, right));
    } else if (previewSort?.value === 'findings') {
      rows.sort((left, right) => (right.introducedFindings.length + right.clearedFindings.length) -
        (left.introducedFindings.length + left.clearedFindings.length) || aliasOrder(left, right));
    } else {
      rows.sort(aliasOrder);
    }
    return rows;
  }

  function visiblePage(rows, page, pageSize) {
    const size = PAGE_SIZES.includes(pageSize) ? pageSize : PAGE_SIZES[1];
    const pages = Math.max(1, Math.ceil(rows.length / size));
    const safePage = Math.max(0, Math.min(page, pages - 1));
    return { page: safePage, pages, size, rows: rows.slice(safePage * size, (safePage + 1) * size),
      start: rows.length ? safePage * size + 1 : 0, end: Math.min(rows.length, (safePage + 1) * size) };
  }

  function updatePagination(rows, page, pageSize, previous, next, pageStatus, countStatus, label) {
    const pageView = visiblePage(rows, page, pageSize);
    if (previous) previous.disabled = pageView.page === 0;
    if (next) next.disabled = pageView.page >= pageView.pages - 1;
    if (pageStatus) pageStatus.textContent = `第 ${pageView.page + 1} / ${pageView.pages} 页`;
    if (countStatus) countStatus.textContent = rows.length
      ? `显示 ${pageView.start}–${pageView.end} / ${rows.length} 个${label}`
      : `没有匹配的${label}`;
    return pageView;
  }

  function renderCurrentRows() {
    if (!currentTableOutput || !currentCount) return;
    currentTableOutput.replaceChildren();
    if (report && report.sources.length === 0) {
      currentPage = 0;
      currentCount.textContent = '当前没有可评估的订阅来源。';
      currentPageStatus.textContent = '第 1 / 1 页';
      currentPrevious.disabled = true;
      currentNext.disabled = true;
      currentExportCsv.disabled = true;
      currentExportJson.disabled = true;
      currentTableOutput.appendChild(create('p', '当前没有可评估的订阅来源。', 'panel-source-sla-empty'));
      return;
    }
    const rows = currentRows();
    const pageView = updatePagination(rows, currentPage, Number(currentPageSize?.value), currentPrevious,
      currentNext, currentPageStatus, currentCount, '来源');
    currentPage = pageView.page;
    if (!rows.length) {
      currentTableOutput.appendChild(create('p', report?.sources.length
        ? '没有来源符合当前搜索和筛选条件。' : '当前没有可评估的订阅来源。', 'panel-source-sla-empty'));
      currentExportCsv.disabled = true;
      currentExportJson.disabled = true;
      return;
    }
    currentExportCsv.disabled = !authorized();
    currentExportJson.disabled = !authorized();
    const table = create('table');
    const caption = create('caption', `当前各来源状态与累计尝试证据；匿名序号在本次读取内固定。当前筛选共 ${rows.length} 项。`);
    const head = create('thead'), headerRow = create('tr');
    for (const title of ['来源', '状态', '累计成功 / 尝试与失败', '最近成功新鲜度']) {
      const cell = create('th', title); cell.setAttribute('scope', 'col'); headerRow.appendChild(cell);
    }
    head.appendChild(headerRow);
    const body = create('tbody');
    for (const source of pageView.rows) {
      const row = create('tr');
      const name = create('th', currentAliases.get(source.sourceId)); name.setAttribute('scope', 'row');
      row.append(name, create('td', statusText(source)), create('td', formatRate(source)), create('td', formatFreshness(source)));
      body.appendChild(row);
    }
    table.append(head, body);
    currentTableOutput.appendChild(wrapTable(table, caption));
  }

  function renderCurrent() {
    currentOutput.replaceChildren();
    if (!report) {
      currentAliases = new Map();
      currentControls.hidden = true;
      currentCount.textContent = '证据未加载。';
      currentTableOutput.replaceChildren(create('p', '点击“读取当前证据”后显示本次匿名汇总。'));
      currentOutput.append(currentCount, currentTableOutput);
      return;
    }
    currentAliases = new Map(report.sources.map((source, index) => [source.sourceId, `来源 ${index + 1}`]));
    currentPage = 0;
    currentSearch.value = '';
    currentStatusFilter.value = 'all';
    currentFindingFilter.value = 'all';
    currentSort.value = 'alias';
    currentPageSize.value = String(PAGE_SIZES[1]);
    const summary = report.summary;
    const header = create('div', undefined, 'panel-source-sla-summaries');
    header.appendChild(summaryPanel('当前累计证据', summary));
    currentOutput.append(header,
      create('p', `管理员已读取 ${summary.sourceCount} 个来源，其中 ${summary.enabledSources} 个当前启用。观察为首次保留记录以来的累计值，不是固定时间窗。列表只使用本次响应内的匿名序号。成功新鲜度按读取时的服务端时钟计算。`, 'panel-source-sla-scope'),
      create('p', `证据读取于 ${new Date(report.generatedAt).toISOString()}。预演接口会重新读取观察，若中间发生同步，预演基准可能比上表更新。`, 'panel-source-sla-scope'));
    currentControls.hidden = !summary.sourceCount;
    renderSavedViewControls();
    currentOutput.append(currentControls, currentCount, currentTableOutput);
    renderCurrentRows();
  }

  function wrapTable(table, caption) {
    table.insertBefore(caption, table.children[0] || null);
    const host = create('div', undefined, 'panel-source-sla-table-host');
    host.setAttribute('role', 'region');
    host.setAttribute('tabindex', '0');
    host.setAttribute('aria-label', '同步证据表格，可横向滚动查看');
    host.appendChild(table);
    return host;
  }

  function selectControl(labelText, name, values) {
    const wrapper = create('label', undefined, 'panel-source-sla-field');
    const input = create('select');
    input.dataset.sourceSlaFilter = name;
    input.setAttribute('aria-label', labelText);
    wrapper.appendChild(create('span', labelText));
    for (const [value, title] of values) {
      const option = create('option', title);
      option.value = value;
      input.appendChild(option);
    }
    wrapper.appendChild(input);
    return { wrapper, input };
  }

  function searchControl(labelText, name, placeholder) {
    const wrapper = create('label', undefined, 'panel-source-sla-field');
    const input = create('input');
    input.type = 'search';
    input.maxLength = 32;
    input.autocomplete = 'off';
    input.placeholder = placeholder;
    input.dataset.sourceSlaFilter = name;
    input.setAttribute('aria-label', labelText);
    wrapper.append(create('span', labelText), input);
    return { wrapper, input };
  }

  function actionButton(label, accessibleLabel, callback) {
    const button = create('button', label, 'btn btn-ghost btn-sm');
    button.type = 'button';
    button.setAttribute('aria-label', accessibleLabel);
    button.addEventListener('click', callback);
    return button;
  }

  function createPager(label, callbackPrevious, callbackNext) {
    const nav = create('nav', undefined, 'panel-source-sla-pager');
    nav.setAttribute('aria-label', label);
    const previous = actionButton('上一页', `${label}：上一页`, callbackPrevious);
    const status = create('span', '第 1 / 1 页');
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('role', 'status');
    const next = actionButton('下一页', `${label}：下一页`, callbackNext);
    nav.append(previous, status, next);
    return { nav, previous, status, next };
  }

  function buildCurrentControls() {
    currentControls = create('div', undefined, 'panel-source-sla-toolbar');
    const search = searchControl('搜索匿名来源编号', 'current-search', '例如：来源 12');
    currentSearch = search.input;
    const status = selectControl('状态筛选', 'current-status', [
      ['all', '全部状态'], ['within_sla', '门槛内'], ['breached', '超出门槛'], ['unknown', '未知'],
    ]);
    currentStatusFilter = status.input;
    const finding = selectControl('发现筛选', 'current-finding', [
      ['all', '全部发现'], ['SLA_SYNC_FAILURE_RATE_EXCEEDED', '失败比例过高'],
      ['SLA_SYNC_SUCCESS_STALE', '成功时间过旧'], ['none', '无发现'],
    ]);
    currentFindingFilter = finding.input;
    const sort = selectControl('来源排序', 'current-sort', [
      ['alias', '匿名编号'], ['failure_rate', '失败率从高到低'],
      ['attempts', '累计尝试从多到少'], ['freshness', '成功时间从旧到新'],
    ]);
    currentSort = sort.input;
    const pageSize = selectControl('每页来源数', 'current-page-size', PAGE_SIZES.map(size => [String(size), `${size} 项`]));
    currentPageSize = pageSize.input;
    const toolbar = create('div', undefined, 'panel-source-sla-filter-grid');
    toolbar.append(search.wrapper, status.wrapper, finding.wrapper, sort.wrapper, pageSize.wrapper);
    const exports = create('div', undefined, 'panel-source-sla-actions');
    currentExportCsv = actionButton('导出筛选结果 CSV', '导出全部匹配当前筛选的匿名来源证据为 CSV', () => exportReport('current', 'csv'));
    currentExportJson = actionButton('导出筛选结果 JSON', '导出全部匹配当前筛选的匿名来源证据为 JSON', () => exportReport('current', 'json'));
    exports.append(currentExportCsv, currentExportJson);
    const savedViewsPanel = create('section', undefined, 'panel-source-sla-saved-views');
    savedViewsPanel.appendChild(create('h4', '保存与恢复筛选视图'));
    const savedSelect = selectControl('已保存筛选视图', 'saved-view', [['', '选择已保存的筛选视图']]);
    savedViewSelect = savedSelect.input;
    const nameWrapper = create('label', undefined, 'panel-source-sla-field');
    savedViewName = create('input');
    savedViewName.type = 'text';
    savedViewName.maxLength = MAX_VIEW_NAME_LENGTH;
    savedViewName.autocomplete = 'off';
    savedViewName.placeholder = '例如：失败率优先';
    savedViewName.setAttribute('aria-label', '筛选视图名称');
    nameWrapper.append(create('span', '筛选视图名称'), savedViewName);
    const presetFields = create('div', undefined, 'panel-source-sla-filter-grid');
    presetFields.append(savedSelect.wrapper, nameWrapper);
    const presetActions = create('div', undefined, 'panel-source-sla-actions');
    savedViewSave = actionButton('保存当前筛选', '以当前匿名来源筛选条件创建本机视图', saveCurrentView);
    savedViewApply = actionButton('应用所选视图', '将所选本机视图筛选条件应用到当前证据', applySavedView);
    savedViewUpdate = actionButton('更新所选视图', '用当前筛选条件和名称更新所选本机视图', updateSavedView);
    savedViewDelete = actionButton('删除所选视图', '两步确认后删除所选本机筛选视图', deleteSavedView);
    presetActions.append(savedViewSave, savedViewApply, savedViewUpdate, savedViewDelete);
    savedViewStatus = create('p', '', 'panel-source-sla-saved-view-status');
    savedViewStatus.setAttribute('role', 'status');
    savedViewStatus.setAttribute('aria-live', 'polite');
    const transferPanel = create('section', undefined, 'panel-source-sla-view-transfer');
    transferPanel.appendChild(create('h5', '备份与迁移筛选视图'));
    const privacy = create('p', '备份会包含视图名称和搜索词，可能含敏感信息；文件不含账号、来源 ID、证据或订阅内容。导入只修改本机视图库，不会自动应用筛选。', 'panel-source-sla-scope');
    const consentLabel = create('label', undefined, 'panel-source-sla-consent');
    savedViewExportConsent = create('input');
    savedViewExportConsent.type = 'checkbox';
    savedViewExportConsent.checked = false;
    savedViewExportConsent.setAttribute('aria-label', '我已检查并同意导出可能敏感的筛选视图名称和搜索词');
    consentLabel.append(savedViewExportConsent, create('span', '我已检查并同意导出可能敏感的视图名称和搜索词'));
    savedViewExportButton = actionButton('下载筛选视图 JSON', '下载所有本机筛选视图的有界 JSON 备份', exportSavedViews);
    const importLabel = create('label', undefined, 'panel-source-sla-field');
    importLabel.appendChild(create('span', '粘贴筛选视图备份 JSON'));
    savedViewImportText = create('textarea');
    savedViewImportText.maxLength = MAX_SAVED_VIEW_BYTES;
    savedViewImportText.rows = 5;
    savedViewImportText.spellcheck = false;
    savedViewImportText.setAttribute('aria-label', '粘贴筛选视图备份 JSON');
    savedViewImportText.setAttribute('aria-describedby', 'panel-source-sla-view-import-help');
    importLabel.appendChild(savedViewImportText);
    const importHelp = create('small', `仅接受 ${MAX_SAVED_VIEW_BYTES} 字节内的版本化筛选条件文件；搜索词会进入本机存档。`, 'panel-source-sla-view-import-help');
    importHelp.id = 'panel-source-sla-view-import-help';
    savedViewImportPreviewButton = actionButton('预览备份差异', '校验备份并预览新增、同名冲突及导入后数量', previewSavedViewImport);
    savedViewImportButton = actionButton('确认导入筛选视图', '按逐项冲突选择写入本机视图库', confirmSavedViewImport);
    savedViewImportOutput = create('div', undefined, 'panel-source-sla-import-preview');
    savedViewTransferStatus = create('p', '导出前请确认名称和搜索词适合保存或分享。', 'panel-source-sla-transfer-status');
    savedViewTransferStatus.setAttribute('role', 'status');
    savedViewTransferStatus.setAttribute('aria-live', 'polite');
    transferPanel.append(privacy, consentLabel, savedViewExportButton, importLabel, importHelp,
      savedViewImportPreviewButton, savedViewImportOutput, savedViewImportButton, savedViewTransferStatus);
    savedViewsPanel.append(presetFields, presetActions, savedViewStatus, transferPanel);
    savedViewExportConsent.addEventListener('change', renderSavedViewTransferControls);
    savedViewImportText.addEventListener('input', () => {
      savedViewImportPreview = null;
      savedViewImportOutput.replaceChildren();
      savedViewTransferStatus.textContent = '备份内容已变化；请重新预览后再导入。';
      renderSavedViewTransferControls();
    });
    currentControls.append(toolbar, savedViewsPanel, exports);
    savedViewSelect.addEventListener('change', () => {
      selectedSavedViewId = savedViewSelect.value;
      deleteConfirmationId = '';
      const selected = savedViews.find(view => view.id === selectedSavedViewId);
      if (selected) savedViewName.value = selected.name;
      renderSavedViewControls();
    });
    const pager = createPager('来源证据分页', () => {
      currentPage = Math.max(0, currentPage - 1);
      renderCurrentRows();
    }, () => {
      currentPage++;
      renderCurrentRows();
    });
    currentPrevious = pager.previous;
    currentPageStatus = pager.status;
    currentNext = pager.next;
    currentControls.appendChild(pager.nav);
    const changed = () => {
      currentPage = 0;
      renderCurrentRows();
    };
    currentSearch.addEventListener('input', changed);
    for (const input of [currentStatusFilter, currentFindingFilter, currentSort, currentPageSize]) {
      input.addEventListener('change', changed);
    }
    renderSavedViewControls();
  }

  function buildPreviewControls() {
    previewControls = create('div', undefined, 'panel-source-sla-toolbar');
    const search = searchControl('搜索匿名差异编号', 'preview-search', '例如：来源 12');
    previewSearch = search.input;
    const finding = selectControl('差异筛选', 'preview-finding', [
      ['all', '全部变化'], ['status', '状态变化'], ['introduced', '新增发现'],
      ['cleared', '解除发现'], ['policy', '相关门槛变化'],
    ]);
    previewFindingFilter = finding.input;
    const sort = selectControl('差异排序', 'preview-sort', [
      ['alias', '匿名编号'], ['status', '状态变化优先'], ['findings', '发现变化数从多到少'],
    ]);
    previewSort = sort.input;
    const pageSize = selectControl('每页差异数', 'preview-page-size', PAGE_SIZES.map(size => [String(size), `${size} 项`]));
    previewPageSize = pageSize.input;
    const toolbar = create('div', undefined, 'panel-source-sla-filter-grid');
    toolbar.append(search.wrapper, finding.wrapper, sort.wrapper, pageSize.wrapper);
    const exports = create('div', undefined, 'panel-source-sla-actions');
    previewExportCsv = actionButton('导出差异 CSV', '导出全部匹配当前筛选的匿名预演差异为 CSV', () => exportReport('preview', 'csv'));
    previewExportJson = actionButton('导出差异 JSON', '导出全部匹配当前筛选的匿名预演差异为 JSON', () => exportReport('preview', 'json'));
    exports.append(previewExportCsv, previewExportJson);
    previewControls.append(toolbar, exports);
    const pager = createPager('门槛差异分页', () => {
      previewPage = Math.max(0, previewPage - 1);
      renderPreviewRows();
    }, () => {
      previewPage++;
      renderPreviewRows();
    });
    previewPrevious = pager.previous;
    previewPageStatus = pager.status;
    previewNext = pager.next;
    previewControls.appendChild(pager.nav);
    const changed = () => {
      previewPage = 0;
      renderPreviewRows();
    };
    previewSearch.addEventListener('input', changed);
    for (const input of [previewFindingFilter, previewSort, previewPageSize]) input.addEventListener('change', changed);
  }

  function renderPreviewRows() {
    if (!previewTableOutput || !previewCount) return;
    previewTableOutput.replaceChildren();
    const rows = previewRows();
    const pageView = updatePagination(rows, previewPage, Number(previewPageSize?.value), previewPrevious,
      previewNext, previewPageStatus, previewCount, '差异');
    previewPage = pageView.page;
    if (!rows.length) {
      if (preview.changes.length === 0) previewCount.textContent = '候选门槛未改变任何来源。';
      previewTableOutput.appendChild(create('p', preview.changes.length
        ? '没有来源符合当前搜索和差异筛选条件。' : '候选门槛未改变任何来源状态或发现。', 'panel-source-sla-empty'));
      previewExportCsv.disabled = true;
      previewExportJson.disabled = true;
      return;
    }
    previewExportCsv.disabled = !authorized();
    previewExportJson.disabled = !authorized();
    const table = create('table');
    const caption = create('caption', `当前与候选门槛的差异；未知证据不会被解释为通过。筛选共 ${rows.length} 项。`);
    const head = create('thead'), headerRow = create('tr');
    for (const title of ['来源', '当前', '候选', '变化原因']) {
      const cell = create('th', title); cell.setAttribute('scope', 'col'); headerRow.appendChild(cell);
    }
    head.appendChild(headerRow);
    const body = create('tbody');
    for (const change of pageView.rows) {
      const row = create('tr');
      const name = create('th', currentAliases.get(change.sourceId)); name.setAttribute('scope', 'row');
      const reason = [];
      for (const code of change.introducedFindings) reason.push('新增：' + FINDING_LABELS[code]);
      for (const code of change.clearedFindings) reason.push('解除：' + FINDING_LABELS[code]);
      for (const dimension of change.relevantPolicyDimensions) reason.push('相关门槛：' + DIMENSION_LABELS[dimension]);
      if (change.before.unknownReason !== change.after.unknownReason && change.after.unknownReason) {
        reason.push(REASON_LABELS[change.after.unknownReason] || '证据未知');
      }
      row.append(name, create('td', statusText(change.before)), create('td', statusText(change.after)), create('td', reason.join('；') || '状态信息已更新'));
      body.appendChild(row);
    }
    table.append(head, body);
    previewTableOutput.appendChild(wrapTable(table, caption));
  }

  function renderCandidate() {
    previewOutput.replaceChildren();
    if (!preview) {
      previewControls.hidden = true;
      previewExportCsv.disabled = true;
      previewExportJson.disabled = true;
      previewCount.textContent = '尚无预演差异。';
      previewTableOutput.replaceChildren(create('p', report
        ? '调整任一门槛后，点击“手动预演”比较候选状态。输入变化不会发送请求。'
        : '读取当前证据后可预演候选门槛。'));
      previewOutput.append(previewCount, previewTableOutput);
      return;
    }
    previewPage = 0;
    const summaries = create('div', undefined, 'panel-source-sla-summaries');
    summaries.append(summaryPanel('当前门槛', preview.baseline, preview.baseline.policy),
      summaryPanel('候选门槛', preview.candidate, preview.candidate.policy));
    previewOutput.append(summaries,
      create('p', `仅列出状态、未知原因或发现变化的来源：${preview.changes.length} / ${report.summary.sourceCount}。未列出的来源在两套门槛下保持不变。`, 'panel-source-sla-scope'));
    previewControls.hidden = !preview.changes.length;
    previewSearch.value = '';
    previewFindingFilter.value = 'all';
    previewSort.value = 'alias';
    previewPageSize.value = String(PAGE_SIZES[1]);
    previewOutput.append(previewControls, previewCount, previewTableOutput);
    renderPreviewRows();
  }

  function csvCell(value) {
    let text = value == null ? '' : String(value);
    text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
    if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }

  function filteredCurrentExportRows() {
    return currentRows().map(source => ({
      source: currentAliases.get(source.sourceId),
      status: source.status,
      unknownReason: source.unknownReason,
      attempts: source.attempts,
      successes: source.successes,
      failures: source.failures,
      successAgeMs: source.successAgeMs,
      staleInMs: source.staleInMs,
      findings: source.findings.slice(),
    }));
  }

  function filteredPreviewExportRows() {
    return previewRows().map(change => ({
      source: currentAliases.get(change.sourceId),
      before: { status: change.before.status, unknownReason: change.before.unknownReason },
      after: { status: change.after.status, unknownReason: change.after.unknownReason },
      introducedFindings: change.introducedFindings.slice(),
      clearedFindings: change.clearedFindings.slice(),
      relevantPolicyDimensions: change.relevantPolicyDimensions.slice(),
    }));
  }

  function exportModel(kind) {
    if (!report || !authorized() || epochAtMount !== epoch()) return null;
    if (kind === 'current') {
      const records = filteredCurrentExportRows();
      return { schema: 'subhub.source-sync-evidence.v1', kind, evidenceAt: new Date(report.generatedAt).toISOString(),
        policy: report.policy, summary: report.summary, filters: {
          status: currentStatusFilter.value, finding: currentFindingFilter.value, query: currentSearch.value.trim(),
          sort: currentSort.value,
        }, matchingSourceCount: records.length, records };
    }
    if (kind === 'preview' && preview) {
      const records = filteredPreviewExportRows();
      return { schema: 'subhub.source-sync-preview-diff.v1', kind, referenceEvidenceAt: new Date(report.generatedAt).toISOString(),
        baseline: preview.baseline, candidate: preview.candidate, filters: {
          finding: previewFindingFilter.value, query: previewSearch.value.trim(), sort: previewSort.value,
        }, matchingChangeCount: records.length, records };
    }
    return null;
  }

  function csvForModel(model) {
    const rows = model.records;
    let headers, values;
    if (model.kind === 'current') {
      headers = ['evidence_at', 'source', 'status', 'unknown_reason', 'attempts', 'successes', 'failures',
        'success_age_ms', 'stale_in_ms', 'findings'];
      values = rows.map(row => [model.evidenceAt, row.source, row.status, row.unknownReason, row.attempts,
        row.successes, row.failures, row.successAgeMs, row.staleInMs, row.findings.join('|')]);
    } else {
      headers = ['reference_evidence_at', 'source', 'before_status', 'before_unknown_reason', 'after_status',
        'after_unknown_reason', 'introduced_findings', 'cleared_findings', 'policy_dimensions'];
      values = rows.map(row => [model.referenceEvidenceAt, row.source, row.before.status, row.before.unknownReason,
        row.after.status, row.after.unknownReason, row.introducedFindings.join('|'), row.clearedFindings.join('|'),
        row.relevantPolicyDimensions.join('|')]);
    }
    return `\ufeff${[headers, ...values].map(row => row.map(csvCell).join(',')).join('\r\n')}`;
  }

  function exportReport(kind, format) {
    const model = exportModel(kind);
    if (!model || !root || !['csv', 'json'].includes(format) || model.records.length === 0) {
      announce('当前没有可导出的匹配记录；筛选条件或登录状态可能已变化。');
      return false;
    }
    let objectUrl = null;
    let link = null;
    try {
      const content = format === 'json' ? JSON.stringify(model, null, 2) : csvForModel(model);
      const mime = format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8';
      const filename = `subhub-sync-${kind}-${new Date(report.generatedAt).toISOString().slice(0, 10)}.${format}`;
      const blob = new Blob([content], { type: mime });
      objectUrl = URL.createObjectURL(blob);
      link = create('a');
      link.href = objectUrl;
      link.download = filename;
      link.hidden = true;
      root.appendChild(link);
      link.click();
      link.remove();
      const revoke = () => URL.revokeObjectURL(objectUrl);
      if (typeof globalThis.setTimeout === 'function') globalThis.setTimeout(revoke, 0);
      else revoke();
      announce(`${kind === 'current' ? '匿名证据' : '匿名差异'} ${format.toUpperCase()} 已下载；文件不包含原始来源标识。`);
      return true;
    } catch {
      link?.remove?.();
      if (objectUrl) {
        try { URL.revokeObjectURL(objectUrl); } catch {}
      }
      announce('导出失败；浏览器未能创建下载文件，原始数据未发送。');
      return false;
    }
  }

  function candidatePolicy() {
    const values = [staleHours, minimumAttempts, maximumFailureRate].map(input => input.value.trim());
    if (values.some(value => !value)) return null;
    const [hours, attempts, failureRate] = values.map(Number);
    if (!Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS ||
        !Number.isInteger(attempts) || attempts < 1 || attempts > 100 ||
        !Number.isFinite(failureRate) || failureRate < 0 || failureRate > 100) return null;
    return { version: 1, staleAfterMs: hours * HOUR_MS, minimumAttempts: attempts,
      maximumFailureRate: Math.round(failureRate * 10) / 1000 };
  }

  function invalidatePreview() {
    if (!preview) return;
    preview = null;
    renderCandidate();
    announce('门槛输入已更改；旧预演已清除，请手动重新预演。');
  }

  async function refresh() {
    if (!authorized() || !root || pending) return false;
    const token = ++requestVersion;
    const owner = epoch();
    pending = true;
    preview = null;
    report = null;
    currentAliases = new Map();
    currentPage = 0;
    previewPage = 0;
    currentSearch.value = '';
    currentStatusFilter.value = 'all';
    currentFindingFilter.value = 'all';
    currentSort.value = 'alias';
    currentPageSize.value = String(PAGE_SIZES[1]);
    previewSearch.value = '';
    previewFindingFilter.value = 'all';
    previewSort.value = 'alias';
    previewPageSize.value = String(PAGE_SIZES[1]);
    refreshButton.disabled = true;
    previewButton.disabled = true;
    setPolicyInputsDisabled(true);
    refreshButton.setAttribute('aria-busy', 'true');
    currentControls.hidden = true;
    currentExportCsv.disabled = true;
    currentExportJson.disabled = true;
    currentOutput.replaceChildren(create('p', '正在读取累计来源同步证据…'));
    renderCandidate();
    announce('正在读取当前来源证据。');
    try {
      const response = await dependencies.api('/api/subs/sla');
      if (!active(token, owner)) return false;
      const normalized = normalizeReport(response);
      if (!normalized) throw new Error('invalid_report');
      report = normalized;
      staleHours.value = String(Math.max(1, Math.round(report.policy.staleAfterMs / HOUR_MS)));
      minimumAttempts.value = String(report.policy.minimumAttempts);
      maximumFailureRate.value = String((report.policy.maximumFailureRate * 100).toFixed(1));
      renderCurrent();
      renderCandidate();
      announce(`已读取 ${report.summary.sourceCount} 个来源；仅显示累计观察，不代表 SLA 承诺。`);
      return true;
    } catch {
      if (active(token, owner)) {
        report = null;
        currentAliases = new Map();
        currentControls.hidden = true;
        currentExportCsv.disabled = true;
        currentExportJson.disabled = true;
        currentOutput.replaceChildren(create('p', '当前证据暂不可用；响应不完整或请求失败。可手动重试，不展示原始错误。'));
        renderCandidate();
        announce('读取失败；旧数据已清除，可手动重试。');
      }
      return false;
    } finally {
      if (requestVersion === token) {
        pending = false;
        refreshButton.disabled = !authorized();
        setPolicyInputsDisabled(!authorized());
        refreshButton.setAttribute('aria-busy', 'false');
        previewButton.disabled = !authorized() || !report;
      }
    }
  }

  async function runPreview() {
    if (!authorized() || !root || !report || pending) return false;
    const policy = candidatePolicy();
    if (!policy) {
      preview = null;
      renderCandidate();
      announce('输入无效：新鲜度需为 1–720 小时，最低尝试次数为 1–100，失败比例为 0–100%。');
      const invalidInput = [
        [staleHours, value => Number.isInteger(value) && value >= 1 && value <= MAX_HOURS],
        [minimumAttempts, value => Number.isInteger(value) && value >= 1 && value <= 100],
        [maximumFailureRate, value => Number.isFinite(value) && value >= 0 && value <= 100],
      ].find(([input, valid]) => !input.value.trim() || !valid(Number(input.value)));
      invalidInput?.[0].focus?.({ preventScroll: true });
      return false;
    }
    const token = ++requestVersion;
    const owner = epoch();
    const restoreFocus = document.activeElement === previewButton;
    pending = true;
    preview = null;
    previewPage = 0;
    previewButton.disabled = true;
    refreshButton.disabled = true;
    setPolicyInputsDisabled(true);
    previewButton.setAttribute('aria-busy', 'true');
    renderCandidate();
    announce('正在手动预演候选门槛；不会保存策略或触发同步。');
    try {
      const response = await dependencies.api('/api/subs/sla/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(policy),
      });
      if (!active(token, owner)) return false;
      const normalized = normalizePreview(response);
      if (!normalized) throw new Error('invalid_preview');
      preview = normalized;
      renderCandidate();
      announce(`预演完成；${preview.changes.length} 个来源的状态、原因或发现发生变化。结果未保存，也未触发同步。`);
      return true;
    } catch {
      if (active(token, owner)) {
        preview = null;
        renderCandidate();
        announce('预演暂不可用；候选结果已清除，可检查门槛后手动重试。');
      }
      return false;
    } finally {
      if (requestVersion === token) {
        pending = false;
        previewButton.disabled = !authorized() || !report;
        refreshButton.disabled = !authorized();
        setPolicyInputsDisabled(!authorized());
        previewButton.setAttribute('aria-busy', 'false');
        const active = document.activeElement;
        const focusReleased = !active || active === document.body || active === document.documentElement || active.isConnected === false;
        if (restoreFocus && authorized() && !previewButton.disabled && focusReleased) previewButton.focus?.({ preventScroll: true });
      }
    }
  }

  function field(labelText, input, hint) {
    const wrapper = create('label', undefined, 'panel-source-sla-field');
    wrapper.append(create('span', labelText), input);
    if (hint) wrapper.appendChild(create('small', hint));
    return wrapper;
  }

  function numericInput(name, labelText, min, max, step) {
    const input = create('input');
    input.type = 'number'; input.min = String(min); input.max = String(max); input.step = String(step);
    input.inputMode = 'decimal'; input.dataset.sourceSlaInput = name;
    input.setAttribute('aria-label', labelText);
    input.addEventListener('input', invalidatePreview);
    input.addEventListener('change', invalidatePreview);
    return input;
  }

  function mount(parent) {
    if (!parent) return null;
    root?.remove?.();
    root = create('section', undefined, 'panel-source-sla');
    root.setAttribute('aria-labelledby', 'panel-source-sla-title');
    epochAtMount = epoch();
    loadSavedViews();
    requestVersion++;
    report = null; preview = null; pending = false; currentAliases = new Map();
    const title = create('h2', '同步证据门槛预演台', 'panel-source-sla-title');
    title.id = 'panel-source-sla-title';
    root.appendChild(title);
    root.appendChild(create('p', '对累计保留的来源同步观察进行只读评估。状态是当前候选门槛下的诊断，不是可用性承诺、固定时间窗 SLA 或自动同步控制。', 'panel-source-sla-note'));
    const actions = create('div', undefined, 'panel-source-sla-actions');
    refreshButton = create('button', '读取当前证据', 'btn btn-ghost');
    refreshButton.type = 'button'; refreshButton.addEventListener('click', refresh);
    previewButton = create('button', '手动预演', 'btn btn-primary');
    previewButton.type = 'button'; previewButton.disabled = true; previewButton.addEventListener('click', runPreview);
    actions.append(refreshButton, previewButton);
    feedback = create('p', '首次点击读取后才会请求当前累计证据。', 'panel-source-sla-status');
    feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite'); feedback.setAttribute('aria-atomic', 'true');
    const form = create('fieldset', undefined, 'panel-source-sla-policy');
    form.appendChild(create('legend', '候选全局门槛（只用于本次预演）'));
    staleHours = numericInput('staleAfterHours', '成功新鲜度（小时）', 1, MAX_HOURS, 1);
    minimumAttempts = numericInput('minimumAttempts', '最低累计尝试次数', 1, 100, 1);
    maximumFailureRate = numericInput('maximumFailureRate', '最高失败比例', 0, 100, 0.1);
    form.append(field('成功新鲜度', staleHours, '1–720 小时；低于最低门槛的服务端值按 1 小时显示。'));
    form.append(field('最低累计尝试次数', minimumAttempts, '1–100 次；证据不足始终显示未知。'));
    form.append(field('最高累计失败比例', maximumFailureRate, '0–100%；仅用于报告，不保存策略。'));
    const limitation = create('p', '更改输入不会发请求。仅点击“手动预演”才会调用限流预览接口；预演不写入配置、不触发订阅同步。', 'panel-source-sla-note');
    currentOutput = create('div', undefined, 'panel-source-sla-current');
    previewOutput = create('div', undefined, 'panel-source-sla-preview');
    currentCount = create('p', '证据未加载。', 'panel-source-sla-count');
    currentCount.setAttribute('role', 'status'); currentCount.setAttribute('aria-live', 'polite');
    currentTableOutput = create('div', undefined, 'panel-source-sla-results');
    previewCount = create('p', '尚无预演差异。', 'panel-source-sla-count');
    previewCount.setAttribute('role', 'status'); previewCount.setAttribute('aria-live', 'polite');
    previewTableOutput = create('div', undefined, 'panel-source-sla-results');
    buildCurrentControls();
    buildPreviewControls();
    currentControls.hidden = true;
    previewControls.hidden = true;
    currentExportCsv.disabled = true; currentExportJson.disabled = true;
    previewExportCsv.disabled = true; previewExportJson.disabled = true;
    currentOutput.append(currentCount, currentTableOutput);
    previewOutput.append(previewCount, previewTableOutput);
    renderSavedViewControls();
    root.append(actions, feedback, form, limitation, create('h3', '当前来源证据'), currentOutput,
      create('h3', '门槛差异预览'), previewOutput);
    parent.appendChild(root);
    sync();
    return root;
  }

  function clear() {
    requestVersion++;
    pending = false;
    report = null; preview = null; currentAliases = new Map();
    epochAtMount = epoch();
    if (staleHours) staleHours.value = '';
    if (minimumAttempts) minimumAttempts.value = '';
    if (maximumFailureRate) maximumFailureRate.value = '';
    setPolicyInputsDisabled(!authorized());
    currentPage = 0;
    previewPage = 0;
    if (currentSearch) currentSearch.value = '';
    if (currentStatusFilter) currentStatusFilter.value = 'all';
    if (currentFindingFilter) currentFindingFilter.value = 'all';
    if (currentSort) currentSort.value = 'alias';
    if (currentPageSize) currentPageSize.value = String(PAGE_SIZES[1]);
    if (previewSearch) previewSearch.value = '';
    if (previewFindingFilter) previewFindingFilter.value = 'all';
    if (previewSort) previewSort.value = 'alias';
    if (previewPageSize) previewPageSize.value = String(PAGE_SIZES[1]);
    if (currentControls) currentControls.hidden = true;
    if (previewControls) previewControls.hidden = true;
    if (currentExportCsv) currentExportCsv.disabled = true;
    if (currentExportJson) currentExportJson.disabled = true;
    if (previewExportCsv) previewExportCsv.disabled = true;
    if (previewExportJson) previewExportJson.disabled = true;
    if (savedViewName) savedViewName.value = '';
    if (savedViewExportConsent) savedViewExportConsent.checked = false;
    if (savedViewImportText) savedViewImportText.value = '';
    savedViewImportPreview = null;
    if (savedViewImportOutput) savedViewImportOutput.replaceChildren();
    if (savedViewTransferStatus) savedViewTransferStatus.textContent = '登录状态变化后，旧备份预览已清除。';
    if (currentCount) currentCount.textContent = '证据未加载。';
    if (previewCount) previewCount.textContent = '尚无预演差异。';
    if (currentOutput) currentOutput.replaceChildren(currentCount, currentTableOutput);
    if (currentTableOutput) currentTableOutput.replaceChildren(create('p', '点击“读取当前证据”后显示本次匿名汇总。'));
    if (previewOutput) previewOutput.replaceChildren(previewCount, previewTableOutput);
    if (previewTableOutput) previewTableOutput.replaceChildren(create('p', '读取当前证据后可预演候选门槛。'));
    if (feedback) feedback.textContent = '';
    if (refreshButton) { refreshButton.disabled = !authorized(); refreshButton.setAttribute('aria-busy', 'false'); }
    if (previewButton) { previewButton.disabled = true; previewButton.setAttribute('aria-busy', 'false'); }
    loadSavedViews();
    renderSavedViewControls();
    if (root) root.hidden = !authorized();
  }

  function sync() {
    if (!authorized() || epochAtMount !== epoch()) clear();
    if (root) root.hidden = !authorized();
  }

  function bind(value) { dependencies = value || {}; }

  globalThis.SubHubPanelSourceSla = Object.freeze({ bind, mount, refresh, preview: runPreview, clear, sync });
})();
