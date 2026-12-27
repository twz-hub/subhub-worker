'use strict';

(() => {
  const grades = ['excellent', 'good', 'fair', 'poor', 'unknown'];
  const gradeLabels = { excellent: ['优秀', 'Excellent'], good: ['良好', 'Good'], fair: ['一般', 'Fair'], poor: ['较差', 'Poor'], unknown: ['待评估', 'Unrated'] };
  const origins = { text: ['粘贴导入', 'Paste'], url: ['链接导入', 'URL'], manual: ['手动添加', 'Manual'], subscription: ['订阅来源', 'Subscription'], restore: ['恢复', 'Restore'], sample: ['示例', 'Sample'], demo: ['示例', 'Sample'] };
  const DAY = 86400000;
  let dependencies = {}, root, heading, note, button, copyButton, content, status, resetLayoutButton, draggedWidget = null;
  let profilePanel, profileSummary, profileList, profileSearch, profileSearchStatus, profileSort, profileName, profileTags, profileSave, profileApply, profileUpdate, profileDelete, profileFavorite, profileStatus;
  let profileBatchList, profileBatchAll, profileBatchDelete, profileBatchSummary;
  let profileJson, profileFile, profileExport, profileShare, profileImportPreview, profileImportApply, profileImportRename, profileImportSkip;
  let profileUndo, profileRedo, profileVersionList, profileVersionCompareList, profileVersionPreviewButton, profileVersionCompareButton, profileVersionRestoreButton;
  let profileHistoryPanel, profileHistoryList, profileHistoryStatus, profileHistoryPointButtons = new Map();
  let profilePreview, profilePreviewSummary, profilePreviewList;
  let aggregateSnapshotPanel, aggregateSnapshotStatus, aggregateSnapshotSave, aggregateSnapshotClear;
  let aggregateSnapshotBaseline, aggregateSnapshotTarget, aggregateSnapshotCompare, aggregateSnapshotExportJson, aggregateSnapshotExportCsv;
  let aggregateSnapshotList, aggregateSnapshotTrendPanel, aggregateSnapshotTrendMetric, aggregateSnapshotTrendChart, aggregateSnapshotTrendList;
  let aggregateSnapshotOutput;
  let profilePreviewTitle;
  let profileOwner = null, profileSnapshot, profileEntries = [], selectedProfileName = '', pendingProfileDelete = '', pendingProfileBatchDelete = '', profileWriteBlocked = false;
  let selectedBatchProfiles = new Set(), profileBatchInputs = new Map();
  let profileHistorySnapshot, profileHistory = { undo: [], redo: [] }, profileHistoryBlocked = false, stagedProfileImport = null;
  let selectedProfileVersionPreview = false, selectedProfileVersionComparison = false, profileFileReadToken = 0, keyboardReorder = null;
  let aggregateSnapshotOwner = null, aggregateSnapshotRaw, aggregateSnapshots = [], aggregateSnapshotWriteBlocked = false;
  let aggregateSnapshotGeneration = 0;
  let aggregateSnapshotMessage = '', aggregateSnapshotClearPending = '', aggregateSnapshotBaselineId = '', aggregateSnapshotTargetId = '';
  let aggregateSnapshotTrendPointButtons = new Map();
  let aggregateSnapshotTrendMetricId = 'nodes';
  let dashboardGroupDimension = 'source', dashboardGroupLeft = '', dashboardGroupRight = '';
  let dashboardGroupControls = new Map();
  let summaryCopyRevision = 0;
  let profileShareRevision = 0;
  const layoutKey = 'subhub_dashboard_layout_v1';
  const layoutProfileKey = 'subhub_dashboard_layout_profiles_v1:';
  const layoutProfileSchema = 'subhub.dashboard-layout-profiles.v3';
  const previousLayoutProfileSchema = 'subhub.dashboard-layout-profiles.v2';
  const legacyLayoutProfileSchema = 'subhub.dashboard-layout-profiles.v1';
  const layoutTransferSchema = 'subhub.dashboard-layout-profile-transfer.v1';
  const taggedLayoutTransferSchema = 'subhub.dashboard-layout-profile-transfer.v2';
  const layoutHistoryKey = 'subhub_dashboard_layout_history_v1:';
  const layoutHistorySchema = 'subhub.dashboard-layout-history.v2';
  const previousLayoutHistorySchema = 'subhub.dashboard-layout-history.v1';
  const aggregateSnapshotKey = 'subhub_dashboard_aggregate_snapshots_v1:';
  const aggregateSnapshotSchema = 'subhub.dashboard-aggregate-snapshots.v1';
  const aggregateSnapshotComparisonSchema = 'subhub.dashboard-aggregate-comparison.v1';
  const layoutProfileLimit = 8;
  const layoutProfileNameLimit = 32;
  const layoutProfileTagLimit = 6;
  const layoutProfileTagLengthLimit = 24;
  const layoutTransferByteLimit = 8192;
  const layoutProfileStorageByteLimit = 16384;
  const layoutProfileVersionLimit = 5;
  const layoutHistoryLimit = 5;
  const aggregateSnapshotLimit = 6;
  const aggregateSnapshotStorageByteLimit = 16384;
  const defaultWidgetOrder = ['scope-nodes', 'scope-sources', 'empty', 'metrics', 'limit', 'attention', 'generated', 'distribution', 'evidence', 'origins'];
  const widgetLabels = {
    'scope-nodes': ['节点范围', 'Node scope'], 'scope-sources': ['来源范围', 'Source scope'], empty: ['空状态', 'Empty state'],
    metrics: ['关键指标', 'Key metrics'], limit: ['统计范围', 'Data scope'], attention: ['优先关注', 'Needs attention'],
    generated: ['生成时间', 'Snapshot time'], distribution: ['质量分布', 'Quality distribution'],
    evidence: ['测活证据', 'Probe evidence'], origins: ['来源构成', 'Source composition'],
  };
  const dashboardGroupDefinitions = {
    source: [
      { key: 'text', label: origins.text }, { key: 'url', label: origins.url },
      { key: 'manual', label: origins.manual }, { key: 'subscription', label: origins.subscription },
      { key: 'restore', label: origins.restore }, { key: 'sample', label: origins.sample },
      { key: 'other', label: ['其他来源', 'Other'] },
    ],
    status: [
      { key: 'alive', label: ['存活', 'Alive'] }, { key: 'dead', label: ['失效', 'Unavailable'] },
      { key: 'unknown', label: ['待检测', 'Unprobed'] },
    ],
    quality: grades.map(grade => ({ key: grade, label: gradeLabels[grade] })),
  };
  const dashboardGroupDimensionLabels = {
    source: ['当前来源类别', 'Current source category'],
    status: ['当前状态', 'Current status'],
    quality: ['质量等级', 'Quality grade'],
  };
  let widgetOrder = defaultWidgetOrder.slice();
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (zh, en) => english() ? en : zh;
  const label = pair => pair[english() ? 1 : 0];
  const create = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = String(value);
    if (className) element.className = className;
    return element;
  };
  function saveLayout() {
    const visible = [...(content?.children || [])].map(widget => widget.dataset.dashboardWidget);
    widgetOrder = mergeVisibleLayoutOrder(widgetOrder, visible);
    try {
      const serialized = JSON.stringify(widgetOrder);
      localStorage.setItem(currentLayoutKey(), serialized);
      layoutSnapshot = serialized;
      return true;
    } catch { return false; }
  }
  let layoutSnapshot = null;
  function loadLayout() {
    try {
      const raw = localStorage.getItem(currentLayoutKey());
      layoutSnapshot = raw;
      const stored = JSON.parse(raw || 'null');
      if (Array.isArray(stored) && stored.length <= defaultWidgetOrder.length && stored.every(id => defaultWidgetOrder.includes(id)) && new Set(stored).size === stored.length) {
        widgetOrder = [...stored, ...defaultWidgetOrder.filter(id => !stored.includes(id))];
        return;
      }
    } catch { }
    widgetOrder = defaultWidgetOrder.slice();
  }
  function syncLayoutControls() {
    if (!content) return;
    const widgets = [...content.children];
    const order = widgets.map(widget => widget.dataset.dashboardWidget);
    widgets.forEach((widget, index) => {
      const earlier = widget.querySelector?.('[data-layout-move="earlier"]');
      const later = widget.querySelector?.('[data-layout-move="later"]');
      if (earlier) earlier.disabled = index === 0;
      if (later) later.disabled = index === widgets.length - 1;
    });
    const defaultVisible = defaultWidgetOrder.filter(id => order.includes(id));
    if (resetLayoutButton) resetLayoutButton.disabled = order.every((id, index) => id === defaultVisible[index]);
    renderLayoutProfilePreview();
    renderLayoutHistoryControls();
  }
  function persistCurrentLayout(id) {
    const visible = [...content.children].map(widget => widget.dataset.dashboardWidget);
    const saved = saveLayout();
    const moved = [...content.children].find(widget => widget.dataset.dashboardWidget === id);
    const name = moved?.dataset.dashboardWidgetLabel || text('所选组件', 'Selected widget');
    const position = [...content.children].indexOf(moved) + 1;
    const savedNote = saved
      ? text('已保存在此浏览器。', 'Saved in this browser.')
      : text('无法保存到此浏览器，当前顺序只在本页生效。', 'Could not save in this browser; this order applies only on this page.');
    status.textContent = text(`${name} 已移至第 ${position} 项，共 ${visible.length} 项。${savedNote}`, `${name} moved to item ${position} of ${visible.length}. ${savedNote}`);
    syncLayoutControls();
  }
  function reorderWidgetDom(id, offset) {
    const widgets = [...content.children], index = widgets.findIndex(widget => widget.dataset.dashboardWidget === id);
    const next = index + offset;
    if (index < 0 || next < 0 || next >= widgets.length) return false;
    const widget = widgets[index], target = widgets[next];
    content.insertBefore(widget, offset < 0 ? target : target.nextSibling);
    widgetOrder = mergeVisibleLayoutOrder(widgetOrder, [...content.children].map(item => item.dataset.dashboardWidget));
    syncLayoutControls();
    return true;
  }
  function moveWidget(id, offset) {
    if (keyboardReorder) cancelKeyboardReorder();
    if (!reorderWidgetDom(id, offset)) return false;
    persistCurrentLayout(id);
    restoreWidgetFocus(id, `move:${offset < 0 ? 'earlier' : 'later'}`);
    return true;
  }
  function beginKeyboardReorder(id, handle) {
    if (keyboardReorder || !content || dependencies.authorized?.() !== true) return false;
    const index = [...content.children].findIndex(widget => widget.dataset.dashboardWidget === id);
    if (index < 0) return false;
    keyboardReorder = { id, before: currentLayoutOrder(), handle };
    handle.setAttribute('aria-pressed', 'true');
    const name = [...content.children][index].dataset.dashboardWidgetLabel || text('所选组件', 'Selected widget');
    status.textContent = text(
      `已抓取${name}，当前位置第 ${index + 1} 项。使用方向键移动，Enter 确认，Escape 取消。`,
      `Picked up ${name} at item ${index + 1}. Use arrow keys to move, Enter to confirm, or Escape to cancel.`);
    return true;
  }
  function cancelKeyboardReorder() {
    if (!keyboardReorder) return false;
    const session = keyboardReorder;
    keyboardReorder = null;
    session.handle?.setAttribute('aria-pressed', 'false');
    widgetOrder = session.before.slice();
    applyWidgetOrder();
    const widget = [...content.children].find(item => item.dataset.dashboardWidget === session.id);
    const handle = widget?.querySelector?.('.panel-dashboard-v2-drag');
    handle?.focus?.({ preventScroll: true });
    const position = [...content.children].findIndex(item => item.dataset.dashboardWidget === session.id) + 1;
    status.textContent = text(`已取消重排；${widget?.dataset.dashboardWidgetLabel || '组件'}仍在第 ${position} 项。`,
      `Reordering cancelled; ${widget?.dataset.dashboardWidgetLabel || 'Widget'} remains at item ${position}.`);
    return true;
  }
  function finishKeyboardReorder() {
    if (!keyboardReorder) return false;
    const session = keyboardReorder;
    keyboardReorder = null;
    session.handle?.setAttribute('aria-pressed', 'false');
    persistCurrentLayout(session.id);
    [...content.children].find(item => item.dataset.dashboardWidget === session.id)
      ?.querySelector?.('.panel-dashboard-v2-drag')?.focus?.({ preventScroll: true });
    return true;
  }
  function handleKeyboardReorder(id, handle, event) {
    if (!event || event.isComposing || event.keyCode === 229) return;
    const active = keyboardReorder;
    if (!active) {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault?.();
        beginKeyboardReorder(id, handle);
      }
      return;
    }
    if (active.id !== id) return;
    if (event.key === 'Escape') {
      event.preventDefault?.();
      cancelKeyboardReorder();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
      event.preventDefault?.();
      finishKeyboardReorder();
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const offset = event.key === 'ArrowUp' ? -1 : 1;
    if (!reorderWidgetDom(id, offset)) return;
    event.preventDefault?.();
    const position = [...content.children].findIndex(item => item.dataset.dashboardWidget === id) + 1;
    const widget = [...content.children].find(item => item.dataset.dashboardWidget === id);
    status.textContent = text(`${widget?.dataset.dashboardWidgetLabel || '组件'}移至第 ${position} 项；Enter 确认或 Escape 取消。`,
      `${widget?.dataset.dashboardWidgetLabel || 'Widget'} moved to item ${position}; press Enter to confirm or Escape to cancel.`);
  }
  function dropWidget(sourceId, targetId, after) {
    if (keyboardReorder) cancelKeyboardReorder();
    if (!sourceId || sourceId === targetId) return false;
    const source = [...content.children].find(widget => widget.dataset.dashboardWidget === sourceId);
    const target = [...content.children].find(widget => widget.dataset.dashboardWidget === targetId);
    if (!source || !target) return false;
    content.insertBefore(source, after ? target.nextSibling : target);
    persistCurrentLayout(sourceId);
    source.querySelector?.('.panel-dashboard-v2-drag')?.focus?.({ preventScroll: true });
    return true;
  }
  function resetLayout() {
    const current = [...content.children];
    for (const id of defaultWidgetOrder.filter(item => current.some(widget => widget.dataset.dashboardWidget === item))) {
      const widget = current.find(item => item.dataset.dashboardWidget === id);
      content.appendChild(widget);
    }
    widgetOrder = defaultWidgetOrder.slice();
    if (!saveLayout()) status.textContent = text('布局无法保存到此浏览器；默认顺序已在本页恢复。', 'Layout could not be saved in this browser; the default order was restored on this page.');
    else status.textContent = text('已恢复仪表盘默认顺序。', 'Dashboard default order restored.');
    syncLayoutControls(); button?.focus?.({ preventScroll: true });
  }
  function appendWidget(id, labelPair, element) {
    const widget = create('section', undefined, 'panel-dashboard-v2-widget');
    widget.dataset.dashboardWidget = id;
    widget.dataset.dashboardWidgetLabel = labelPair[english() ? 1 : 0];
    const controls = create('div', undefined, 'panel-dashboard-v2-widget-controls');
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', text(labelPair[0] + '显示顺序', labelPair[1] + ' display order'));
    const drag = create('button', '⠿', 'btn btn-ghost btn-sm panel-dashboard-v2-drag');
    drag.type = 'button'; drag.setAttribute('draggable', 'true');
    drag.setAttribute('aria-label', text(
      `键盘重排${labelPair[0]}：Enter 开始，方向键移动，Enter 确认，Escape 取消`,
      `Reorder ${labelPair[1]}: Enter to start, arrow keys to move, Enter to confirm, Escape to cancel`));
    drag.setAttribute('aria-keyshortcuts', 'Enter Space ArrowUp ArrowDown Escape');
    drag.setAttribute('aria-pressed', 'false');
    drag.addEventListener('keydown', event => handleKeyboardReorder(id, drag, event));
    drag.addEventListener('dragstart', event => {
      draggedWidget = id;
      if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', id); }
    });
    drag.addEventListener('dragend', () => { draggedWidget = null; });
    const earlier = create('button', text('上移', 'Move up'), 'btn btn-ghost btn-sm');
    earlier.type = 'button'; earlier.dataset.layoutMove = 'earlier';
    earlier.setAttribute('aria-label', text('将' + labelPair[0] + '上移', 'Move ' + labelPair[1] + ' earlier'));
    earlier.addEventListener('click', () => moveWidget(id, -1));
    const later = create('button', text('下移', 'Move down'), 'btn btn-ghost btn-sm');
    later.type = 'button'; later.dataset.layoutMove = 'later';
    later.setAttribute('aria-label', text('将' + labelPair[0] + '下移', 'Move ' + labelPair[1] + ' later'));
    later.addEventListener('click', () => moveWidget(id, 1));
    controls.append(drag, earlier, later);
    widget.addEventListener('dragover', event => { if (draggedWidget && draggedWidget !== id) event.preventDefault?.(); });
    widget.addEventListener('drop', event => {
      event.preventDefault?.();
      const source = draggedWidget || event.dataTransfer?.getData('text/plain');
      const bounds = widget.getBoundingClientRect?.();
      dropWidget(source, id, !!bounds && event.clientY >= bounds.top + bounds.height / 2);
      draggedWidget = null;
    });
    widget.append(controls, element);
    content.appendChild(widget);
  }
  function applyWidgetOrder() {
    const widgets = [...content.children];
    for (const id of widgetOrder) {
      const widget = widgets.find(item => item.dataset.dashboardWidget === id);
      if (widget) content.appendChild(widget);
    }
    syncLayoutControls();
  }
  const date = value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 64) return NaN;
    if (globalThis.SubHubTime && !globalThis.SubHubTime.validCalendarDate(value)) return NaN;
    const normalized = value.trim().replace(' ', 'T');
    const parsed = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : normalized + '+08:00');
    return Number.isFinite(parsed) ? parsed : NaN;
  };
  const quality = (node, clock) => {
    const result = globalThis.SubHubNodeQuality?.scoreNodeQuality?.(node, clock);
    return result && grades.includes(result.grade) ? result : { grade: 'unknown', score: null };
  };
  const bounded = (value, max) => Array.isArray(value) ? value.slice(0, max).filter(record) : [];
  function emptyDashboardGroup() {
    return { nodes: 0, alive: 0, dead: 0, unknown: 0, stale: 0, scored: 0, scoreTotal: 0,
      grades: Object.fromEntries(grades.map(grade => [grade, 0])), sampledNodes: 0, samples: 0, failures: 0 };
  }
  function createDashboardGroups() {
    return Object.fromEntries(Object.entries(dashboardGroupDefinitions).map(([dimension, options]) => [
      dimension, Object.fromEntries(options.map(option => [option.key, emptyDashboardGroup()])),
    ]));
  }
  function dashboardGroupKeys(node, result) {
    const source = node.source === 'demo' ? 'sample' : Object.hasOwn(origins, node.source) && node.source !== 'demo' ? node.source : 'other';
    const status = node.status === 'alive' || node.status === 'dead' ? node.status : 'unknown';
    return { source, status, quality: grades.includes(result.grade) ? result.grade : 'unknown' };
  }
  function recordDashboardGroup(groups, node, result, freshnessMissing, samples, failures) {
    for (const [dimension, key] of Object.entries(dashboardGroupKeys(node, result))) {
      const group = groups[dimension][key];
      group.nodes++;
      if (node.status === 'alive') group.alive++;
      else if (node.status === 'dead') group.dead++;
      else group.unknown++;
      if (freshnessMissing) group.stale++;
      group.grades[result.grade]++;
      if (finite(result.score) && result.score >= 0 && result.score <= 100) {
        group.scored++;
        group.scoreTotal += result.score;
      }
      if (samples > 0) group.sampledNodes++;
      group.samples += samples;
      group.failures += failures;
    }
  }
  function finalizeDashboardGroups(groups) {
    return Object.fromEntries(Object.entries(groups).map(([dimension, values]) => [dimension,
      Object.fromEntries(Object.entries(values).map(([key, group]) => {
        const probed = group.alive + group.dead;
        return [key, {
          nodes: group.nodes, alive: group.alive, dead: group.dead, unknown: group.unknown, stale: group.stale,
          scored: group.scored,
          averageScore: group.scored ? Math.round(group.scoreTotal / group.scored) : null,
          scoreCoverage: group.nodes ? Math.round(group.scored / group.nodes * 1000) / 10 : null,
          grades: group.grades,
          availability: probed ? Math.round(group.alive / probed * 1000) / 10 : null,
          sampledNodes: group.sampledNodes,
          sampleCoverage: group.nodes ? Math.round(group.sampledNodes / group.nodes * 1000) / 10 : null,
          samples: group.samples, failures: group.failures,
          failureRate: group.samples ? Math.round(group.failures / group.samples * 1000) / 10 : null,
        }];
      }))]));
  }
  function validProfileOrder(value) {
    return Array.isArray(value) && value.length === defaultWidgetOrder.length &&
      new Set(value).size === defaultWidgetOrder.length && value.every(id => defaultWidgetOrder.includes(id));
  }
  function cleanProfileName(value) {
    if (typeof value !== 'string') return '';
    const name = value.normalize('NFC').trim();
    return name && name.length <= layoutProfileNameLimit && !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(name) ? name : '';
  }
  function cleanProfileTags(value) {
    if (!Array.isArray(value) || value.length > layoutProfileTagLimit) return null;
    const tags = [];
    const seen = new Set();
    for (const raw of value) {
      if (typeof raw !== 'string') return null;
      const tag = raw.normalize('NFC').trim();
      if (!tag || [...tag].length > layoutProfileTagLengthLimit || /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029,]/u.test(tag)) return null;
      const key = tag.toLocaleLowerCase();
      if (seen.has(key)) return null;
      seen.add(key);
      tags.push(tag);
    }
    return tags;
  }
  function parseProfileTagInput(value) {
    if (typeof value !== 'string') return null;
    const rawTags = value.split(',').map(tag => tag.trim()).filter(Boolean);
    return cleanProfileTags(rawTags);
  }
  function profileTagsText(tags) { return (tags || []).join(', '); }
  function profileSearchTerms(query) {
    const input = String(query || '').normalize('NFC').trim().toLocaleLowerCase();
    const rawTerms = [];
    let token = '', quoted = false, escaped = false;
    for (const character of input) {
      if (escaped) { token += character; escaped = false; continue; }
      if (quoted && character === '\\') { escaped = true; continue; }
      if (character === '"') { quoted = !quoted; continue; }
      if (/\s/u.test(character) && !quoted) {
        if (token) rawTerms.push(token);
        token = '';
        continue;
      }
      token += character;
    }
    if (quoted || escaped) return null;
    if (token) rawTerms.push(token);
    const terms = rawTerms.map(raw => {
      const separator = raw.indexOf(':');
      const prefix = separator > 0 ? raw.slice(0, separator) : '';
      const field = ['name', 'tag'].includes(prefix) ? prefix : '';
      const value = separator > 0 ? raw.slice(separator + 1) : raw;
      return { field, value, invalid: Boolean(field) && !value };
    });
    if (terms.some(term => term.invalid)) return null;
    return terms.filter(term => term.value).map(({ field, value }) => ({ field, value }));
  }
  function visibleLayoutProfiles() {
    const terms = profileSearchTerms(profileSearch?.value);
    const matching = terms && profileEntries.filter(profile => terms.every(({ field, value }) => {
      const haystack = field === 'tag' ? profile.tags || [] : field === 'name' ? [profile.name] : [profile.name, ...(profile.tags || [])];
      return haystack.some(item => item.normalize('NFC').toLocaleLowerCase().includes(value));
    }));
    if (!matching) return [];
    return matching.slice().sort((left, right) => Number(Boolean(right.favorite)) - Number(Boolean(left.favorite)) ||
      (profileSort?.value === 'name'
        ? left.name.localeCompare(right.name, english() ? 'en' : 'zh-CN', { sensitivity: 'base' })
        : profileEntries.indexOf(left) - profileEntries.indexOf(right)));
  }
  function selectLayoutProfile(name) {
    profileShareRevision++;
    profileFileReadToken++;
    profileList.value = visibleLayoutProfiles().some(profile => profile.name === name) ? name : '';
    selectedProfileName = name;
    pendingProfileDelete = '';
    selectedProfileVersionPreview = false;
    selectedProfileVersionComparison = false;
    if (profileVersionList) profileVersionList.value = '';
    if (profileVersionCompareList) profileVersionCompareList.value = 'current';
    profileName.value = selectedProfile()?.name || '';
    profileTags.value = profileTagsText(selectedProfile()?.tags);
    profileStatus.textContent = selectedProfile()
      ? text('已选择本机布局方案；可应用、更新名称/标签/顺序、收藏或删除。', 'Local layout profile selected; apply it, update its name/tags/order, favorite it, or delete it.')
      : '';
    renderLayoutProfileControls();
  }
  function sameProfileOrder(first, second) {
    return validProfileOrder(first) && validProfileOrder(second) && first.every((id, index) => id === second[index]);
  }
  function parseProfileVersion(item) {
    if (!record(item) || Object.keys(item).sort().join(',') !== 'order,reason,savedAt' ||
        !validProfileOrder(item.order) || !['update', 'import-overwrite', 'restore'].includes(item.reason) ||
        typeof item.savedAt !== 'string') return null;
    const timestamp = Date.parse(item.savedAt);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== item.savedAt) return null;
    return { order: item.order.slice(), reason: item.reason, savedAt: item.savedAt };
  }
  function copyLayoutProfile(item) {
    return { name: item.name, order: item.order.slice(), versions: (item.versions || []).map(version => ({
      order: version.order.slice(), reason: version.reason, savedAt: version.savedAt,
    })), tags: (item.tags || []).slice(), favorite: item.favorite === true };
  }
  function appendLayoutProfileVersion(profile, reason) {
    const versions = (profile.versions || []).map(version => ({
      order: version.order.slice(), reason: version.reason, savedAt: version.savedAt,
    }));
    if (versions.length && sameProfileOrder(versions.at(-1).order, profile.order)) return versions;
    return [...versions, { order: profile.order.slice(), reason, savedAt: new Date().toISOString() }].slice(-layoutProfileVersionLimit);
  }
  function parseLayoutProfiles(raw) {
    if (raw === null) return [];
    if (typeof raw !== 'string' || utf8ByteLength(raw) > layoutProfileStorageByteLimit) return null;
    try {
      const data = JSON.parse(raw);
      const legacy = data?.schema === legacyLayoutProfileSchema && data?.version === 1;
      const previous = data?.schema === previousLayoutProfileSchema && data?.version === 2;
      const current = data?.schema === layoutProfileSchema && data?.version === 3;
      if (!record(data) || Object.keys(data).sort().join(',') !== 'profiles,schema,version' ||
          (!legacy && !previous && !current) || (legacy && utf8ByteLength(raw) > layoutTransferByteLimit) || !Array.isArray(data.profiles) ||
          data.profiles.length > layoutProfileLimit) return null;
      const names = new Set();
      const profiles = [];
      for (const item of data.profiles) {
        const name = cleanProfileName(item?.name);
        const expectedKeys = legacy ? 'name,order' : previous ? 'name,order,versions' : 'favorite,name,order,tags,versions';
        if (!record(item) || Object.keys(item).sort().join(',') !== expectedKeys || !name || name !== item.name ||
            names.has(name.toLocaleLowerCase()) || !validProfileOrder(item.order)) return null;
        const versions = legacy ? [] : item.versions;
        if (!Array.isArray(versions) || versions.length > layoutProfileVersionLimit) return null;
        const parsedVersions = versions.map(parseProfileVersion);
        const tags = current ? cleanProfileTags(item.tags) : [];
        if (parsedVersions.some(version => !version) || !tags || (current && typeof item.favorite !== 'boolean')) return null;
        names.add(name.toLocaleLowerCase());
        profiles.push({ name, order: item.order.slice(), versions: parsedVersions, tags, favorite: current && item.favorite });
      }
      return profiles;
    } catch { return null; }
  }
  function utf8ByteLength(value) {
    let size = 0;
    for (const character of value) {
      const code = character.codePointAt(0);
      size += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    }
    return size;
  }
  function parseLayoutTransfer(raw) {
    if (typeof raw !== 'string' || !raw.trim() || utf8ByteLength(raw) > layoutTransferByteLimit) return null;
    try {
      const data = JSON.parse(raw);
      if (!record(data) || Object.keys(data).sort().join(',') !== 'profile,schema,version' ||
          ![layoutTransferSchema, taggedLayoutTransferSchema].includes(data.schema) ||
          data.version !== (data.schema === layoutTransferSchema ? 1 : 2) || !record(data.profile)) return null;
      const legacy = data.schema === layoutTransferSchema;
      if (Object.keys(data.profile).sort().join(',') !== (legacy ? 'name,order' : 'name,order,tags')) return null;
      const name = cleanProfileName(data.profile.name);
      const tags = legacy ? null : cleanProfileTags(data.profile.tags);
      if (!name || name !== data.profile.name || !validProfileOrder(data.profile.order) || (!legacy && !tags)) return null;
      return { name, order: data.profile.order.slice(), tags };
    } catch { return null; }
  }
  function currentProfileOwner() {
    const value = dependencies.getUser?.();
    return dependencies.authorized?.() === true && typeof value === 'string' && /^[\w-]{1,128}$/.test(value) ? value : null;
  }
  function profileKey(owner = profileOwner) { return owner ? layoutProfileKey + owner : null; }
  function currentLayoutKey(owner = currentProfileOwner()) { return owner ? `${layoutKey}:${owner}` : layoutKey; }
  function profileHistoryKey(owner = profileOwner) { return owner ? layoutHistoryKey + owner : null; }
  function cleanHistoryTimestamp(value) {
    if (value === null) return null;
    if (typeof value !== 'string') return undefined;
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value ? value : undefined;
  }
  function parseLayoutHistory(raw) {
    if (raw === null) return { undo: [], redo: [] };
    if (typeof raw !== 'string' || utf8ByteLength(raw) > layoutTransferByteLimit * 2) return null;
    try {
      const data = JSON.parse(raw);
      const legacy = data?.schema === previousLayoutHistorySchema && data?.version === 1;
      const current = data?.schema === layoutHistorySchema && data?.version === 2;
      if (!record(data) || Object.keys(data).sort().join(',') !== 'redo,schema,undo,version' ||
          (!legacy && !current) || !Array.isArray(data.undo) ||
          !Array.isArray(data.redo) || data.undo.length + data.redo.length > layoutHistoryLimit) return null;
      const cleanStack = stack => {
        const result = [];
        for (const item of stack) {
          const name = cleanProfileName(item?.name);
          const action = legacy ? 'apply' : item?.action;
          const at = legacy ? null : cleanHistoryTimestamp(item?.at);
          const expectedKeys = legacy ? 'after,before,name' : 'action,after,at,before,name';
          if (!record(item) || Object.keys(item).sort().join(',') !== expectedKeys || name !== item.name ||
              !['apply', 'jump'].includes(action) || at === undefined ||
              !validProfileOrder(item.before) || !validProfileOrder(item.after)) return null;
          result.push({ name, before: item.before.slice(), after: item.after.slice(), action, at });
        }
        return result;
      };
      const undo = cleanStack(data.undo), redo = cleanStack(data.redo);
      if (!undo || !redo) return null;
      const transitions = [...undo, ...redo.slice().reverse()];
      if (transitions.some((entry, index) => index > 0 && !sameProfileOrder(transitions[index - 1].after, entry.before))) return null;
      return { undo, redo };
    } catch { return null; }
  }
  function readLayoutHistory(message = '') {
    if (!profileOwner || profileOwner !== currentProfileOwner()) return false;
    profileHistory = { undo: [], redo: [] };
    profileHistorySnapshot = undefined;
    profileHistoryBlocked = false;
    try {
      const raw = localStorage.getItem(profileHistoryKey());
      const parsed = parseLayoutHistory(raw);
      if (!parsed) throw new Error('invalid layout history');
      const current = widgetOrder;
      const lastUndo = parsed.undo.at(-1), lastRedo = parsed.redo.at(-1);
      const matchesCurrent = (!lastUndo || lastUndo.after.every((id, index) => id === current[index])) &&
        (!lastRedo || lastRedo.before.every((id, index) => id === current[index]));
      profileHistory = parsed;
      profileHistorySnapshot = raw;
      if (message) profileStatus.textContent = message;
      else if (!matchesCurrent) profileStatus.textContent = text('当前布局已变化；旧撤销记录保留但不再应用。',
        'The current layout changed; older undo history is preserved but will not be applied.');
      return true;
    } catch {
      profileHistorySnapshot = undefined;
      profileHistoryBlocked = true;
      profileStatus.textContent = text('布局撤销记录损坏或不可读取；为保护原数据，已禁用撤销/重做。',
        'Layout history is invalid or unreadable; undo and redo are disabled to protect the original data.');
      return false;
    }
  }
  function profileHistoryUnchanged() {
    if (!profileOwner || profileOwner !== currentProfileOwner() || profileHistorySnapshot === undefined || profileHistoryBlocked) return false;
    try {
      if (localStorage.getItem(profileHistoryKey()) === profileHistorySnapshot) return true;
    } catch { }
    readLayoutHistory(text('其他标签页已更改撤销记录；已重新读取，本次操作未覆盖存档。',
      'Another tab changed layout history; it was reloaded and this operation did not overwrite the archive.'));
    renderLayoutProfileControls();
    return false;
  }
  function layoutStorageUnchanged() {
    if (!profileOwner || profileOwner !== currentProfileOwner()) return false;
    try {
      if (localStorage.getItem(currentLayoutKey(profileOwner)) === layoutSnapshot) return true;
    } catch { }
    loadLayout();
    readLayoutHistory();
    refresh();
    profileStatus.textContent = text('其他标签页已更改当前布局；已重新读取，撤销/重做未执行。',
      'Another tab changed the current layout; it was reloaded and undo/redo was not applied.');
    renderLayoutProfileControls();
    return false;
  }
  function copyHistory(history) {
    const copyStack = stack => stack.map(item => ({ name: item.name, before: item.before.slice(), after: item.after.slice(),
      action: item.action, at: item.at }));
    return { undo: copyStack(history.undo), redo: copyStack(history.redo) };
  }
  function layoutHistoryPoints() {
    const transitions = [...profileHistory.undo, ...profileHistory.redo.slice().reverse()];
    if (!transitions.length) return [];
    const first = transitions[0];
    return [{ index: 0, order: first.before.slice(), name: '', action: 'baseline', at: null, changes: 0 },
      ...transitions.map((entry, index) => ({ index: index + 1, order: entry.after.slice(), name: entry.name,
        action: entry.action, at: entry.at, changes: defaultWidgetOrder.filter(id => entry.before.indexOf(id) !== entry.after.indexOf(id)).length }))];
  }
  function layoutHistoryMatchesCurrent() {
    const lastUndo = profileHistory.undo.at(-1), nextRedo = profileHistory.redo.at(-1);
    const expected = lastUndo?.after || nextRedo?.before;
    return !expected || sameProfileOrder(expected, currentLayoutOrder());
  }
  function layoutHistoryActionLabel(action) {
    return action === 'jump' ? text('历史点跳转', 'History-point jump')
      : action === 'apply' ? text('应用布局方案', 'Applied layout profile') : text('最早保留状态', 'Oldest retained state');
  }
  function renderLayoutHistoryControls() {
    if (!profileHistoryPanel || !profileHistoryList || !profileHistoryStatus) return;
    const active = document.activeElement;
    const activePoint = profileHistoryList.contains(active) ? active?.dataset?.dashboardLayoutHistoryPoint : null;
    profileHistoryPointButtons = new Map();
    profileHistoryList.replaceChildren();
    const owner = profileOwner && profileOwner === currentProfileOwner();
    const currentMatches = layoutHistoryMatchesCurrent();
    const locked = !owner || profileHistorySnapshot === undefined || profileHistoryBlocked || !currentMatches;
    profileUndo.disabled = locked || !profileHistory.undo.length;
    profileRedo.disabled = locked || !profileHistory.redo.length;
    const points = layoutHistoryPoints();
    const currentIndex = profileHistory.undo.length;
    if (!owner) {
      profileHistoryStatus.textContent = text('登录后可查看此账号的本机布局历史。', 'Sign in to view this account’s local layout history.');
    } else if (profileHistoryBlocked) {
      profileHistoryStatus.textContent = text('历史存档损坏或不可读取；为保护原数据，跳转、撤销和重做已禁用。',
        'History storage is invalid or unreadable; jumping, undo and redo are disabled to protect it.');
    } else if (!currentMatches) {
      profileHistoryStatus.textContent = text('当前布局已偏离历史端点；历史仍可查看，但跳转、撤销和重做已禁用。',
        'The current layout no longer matches the history endpoint. History remains visible, but jumping, undo and redo are disabled.');
    } else if (!points.length) {
      profileHistoryStatus.textContent = text('应用布局方案后，最近五步历史会显示在这里。',
        'The latest five layout changes will appear here after a profile is applied.');
    } else {
      profileHistoryStatus.textContent = text(`保留 ${points.length - 1} 步布局变更；当前位置 ${currentIndex}/${points.length - 1}。跳转会作为一步新历史，可立即撤销。`,
        `${points.length - 1} layout changes retained; current position ${currentIndex}/${points.length - 1}. A jump is recorded as a new, undoable step.`);
    }
    for (const point of points) {
      const item = create('li', undefined, 'panel-dashboard-v2-layout-history-item');
      item.dataset.dashboardLayoutHistoryIndex = String(point.index);
      const state = point.index === currentIndex ? text('当前状态', 'Current state')
        : point.index < currentIndex ? text('已应用状态', 'Applied state') : text('可重做状态', 'Redo state');
      if (point.index === currentIndex) item.setAttribute('aria-current', 'step');
      item.appendChild(create('strong', layoutHistoryActionLabel(point.action)));
      item.appendChild(create('span', point.name || text('最近保留历史的起点', 'Start of retained history')));
      item.appendChild(create('span', point.at ? profileVersionTimestamp(point.at) : text('时间未记录', 'Time not recorded')));
      item.appendChild(create('span', point.index === 0 ? text('基准组件顺序', 'Baseline widget order')
        : text(`${point.changes} 个组件位置变化`, `${point.changes} widget positions changed`)));
      item.appendChild(create('span', state));
      const jump = create('button', point.index === currentIndex ? text('当前状态', 'Current state') : text('跳到此状态', 'Jump to this state'), 'btn btn-ghost btn-sm');
      jump.type = 'button';
      jump.dataset.dashboardLayoutHistoryPoint = String(point.index);
      jump.setAttribute('aria-label', text(`跳转到${point.name ? `“${point.name}”之后` : '最早保留历史之前'}的布局状态；${state}`,
        `Jump to the layout state ${point.name ? `after “${point.name}”` : 'before the oldest retained change'}; ${state}`));
      jump.disabled = locked || point.index === currentIndex;
      jump.addEventListener('click', () => jumpToLayoutHistoryPoint(point.index));
      profileHistoryPointButtons.set(String(point.index), jump);
      item.appendChild(jump);
      profileHistoryList.appendChild(item);
    }
    if (activePoint !== null) {
      const preferred = profileHistoryPointButtons.get(activePoint);
      const fallback = [...profileHistoryPointButtons.values()].find(button => !button.disabled) ||
        (!profileUndo.disabled ? profileUndo : !profileRedo.disabled ? profileRedo : profileHistoryList);
      (preferred && !preferred.disabled ? preferred : fallback)?.focus?.({ preventScroll: true });
    }
  }
  function persistLayoutAndHistory(order, nextHistory) {
    if (!profileOwner || profileOwner !== currentProfileOwner() || !validProfileOrder(order) || !profileHistoryUnchanged()) return false;
    if (!layoutStorageUnchanged()) return false;
    const serializedHistory = JSON.stringify({ schema: layoutHistorySchema, version: 2, undo: nextHistory.undo, redo: nextHistory.redo });
    if (utf8ByteLength(serializedHistory) > layoutTransferByteLimit * 2 || !parseLayoutHistory(serializedHistory)) return false;
    const serializedLayout = JSON.stringify(order);
    const oldHistory = profileHistorySnapshot;
    const key = currentLayoutKey(profileOwner);
    try {
      localStorage.setItem(profileHistoryKey(), serializedHistory);
      localStorage.setItem(key, serializedLayout);
    } catch {
      try {
        if (oldHistory === null) localStorage.removeItem(profileHistoryKey());
        else if (typeof oldHistory === 'string') localStorage.setItem(profileHistoryKey(), oldHistory);
      } catch { profileHistoryBlocked = true; profileHistorySnapshot = undefined; }
      return false;
    }
    profileHistory = copyHistory(nextHistory);
    profileHistorySnapshot = serializedHistory;
    layoutSnapshot = serializedLayout;
    widgetOrder = order.slice();
    return true;
  }
  function applyLayoutHistory(direction) {
    if (!profileOwner || profileOwner !== currentProfileOwner() || !profileHistoryUnchanged() || !layoutStorageUnchanged()) return false;
    const undoing = direction === 'undo';
    const from = undoing ? profileHistory.undo : profileHistory.redo;
    const to = undoing ? profileHistory.redo : profileHistory.undo;
    if (!from.length) return false;
    const entry = from[from.length - 1];
    const current = currentLayoutOrder();
    const expected = undoing ? entry.after : entry.before;
    if (current.some((id, index) => id !== expected[index])) {
      profileStatus.textContent = text('当前顺序已不同于撤销记录；未覆盖存档，请重新应用方案以建立新历史。',
        'The current order no longer matches history; the archive was not overwritten. Reapply a profile to start a new history.');
      renderLayoutProfileControls();
      return false;
    }
    const next = copyHistory(profileHistory);
    const moved = next[undoing ? 'undo' : 'redo'].pop();
    next[undoing ? 'redo' : 'undo'] = [...to, moved].slice(-layoutHistoryLimit);
    const target = undoing ? entry.before : entry.after;
    if (!persistLayoutAndHistory(target, next)) {
      profileStatus.textContent = text('无法保存布局或撤销记录；当前布局未更改。', 'Could not save layout or history; the current layout was not changed.');
      renderLayoutProfileControls();
      return false;
    }
    refresh();
    profileStatus.textContent = text(undoing ? `已撤销“${entry.name}”布局应用。` : `已重做“${entry.name}”布局应用。`,
      undoing ? `Undid applying “${entry.name}”.` : `Redid applying “${entry.name}”.`);
    (undoing ? profileRedo : profileUndo)?.focus?.({ preventScroll: true });
    renderLayoutProfileControls();
    return true;
  }
  function jumpToLayoutHistoryPoint(index) {
    if (!profileOwner || profileOwner !== currentProfileOwner() || !profileHistoryUnchanged() || !layoutStorageUnchanged()) return false;
    const point = layoutHistoryPoints().find(item => item.index === index);
    if (!point) return false;
    const before = currentLayoutOrder();
    if (sameProfileOrder(before, point.order)) {
      profileHistoryStatus.textContent = text('当前看板已处于此历史状态，无需跳转。', 'The dashboard is already at this history point; no jump was made.');
      renderLayoutProfileControls();
      profileHistoryPointButtons.get(String(index))?.focus?.({ preventScroll: true });
      return false;
    }
    const next = copyHistory(profileHistory);
    next.undo = [...next.undo, { name: text('历史点跳转', 'History jump'), before, after: point.order.slice(),
      action: 'jump', at: new Date().toISOString() }].slice(-layoutHistoryLimit);
    next.redo = [];
    if (!persistLayoutAndHistory(point.order, next)) {
      profileHistoryStatus.textContent = text('无法保存布局跳转和撤销记录；当前看板未更改。',
        'Could not save the layout jump and its undo record; the dashboard was not changed.');
      renderLayoutProfileControls();
      return false;
    }
    refresh();
    profileStatus.textContent = text('已跳转到所选布局历史点；这次跳转可用“撤销应用”还原。',
      'Jumped to the selected layout history point; use Undo apply to reverse this jump.');
    renderLayoutProfileControls();
    profileUndo?.focus?.({ preventScroll: true });
    return true;
  }
  function selectedProfile() { return profileEntries.find(item => item.name === profileList?.value) || null; }
  function selectedProfileVersion() {
    const selected = selectedProfile();
    const value = profileVersionList?.value;
    if (value === undefined || value === '') return null;
    const index = Number(value);
    return selected && Number.isInteger(index) && index >= 0 ? selected.versions[index] || null : null;
  }
  function selectedProfileComparisonVersion() {
    const selected = selectedProfile(), value = profileVersionCompareList?.value;
    if (!selected || !value) return null;
    if (value === 'current') return { order: selected.order, index: -1, isCurrent: true };
    const match = /^history:(\d+)$/.exec(value);
    if (!match) return null;
    const index = Number(match[1]), version = selected.versions[index];
    return version ? { ...version, index, isCurrent: false } : null;
  }
  function profileVersionName(version) {
    return version.isCurrent ? text('当前方案', 'Current profile')
      : text(`历史版本 ${version.index + 1}`, `History version ${version.index + 1}`);
  }
  function profileVersionReason(reason) {
    return reason === 'import-overwrite' ? text('导入覆盖前', 'Before import overwrite')
      : reason === 'restore' ? text('版本恢复前', 'Before version restore') : text('方案更新前', 'Before profile update');
  }
  function profileVersionTimestamp(savedAt) {
    return savedAt.replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
  }
  function layoutProfileSelectionSignature(names) {
    return JSON.stringify(names.slice().sort((left, right) => left.localeCompare(right)));
  }
  function renderLayoutProfileBatchControls(locked) {
    if (!profileBatchList || !profileBatchAll || !profileBatchDelete || !profileBatchSummary) return;
    const active = document.activeElement;
    const preserveAllFocus = active === profileBatchAll;
    const preserveDeleteFocus = active === profileBatchDelete;
    const preserveListFocus = profileBatchList.contains(active);
    const focusName = preserveListFocus ? active?.dataset?.dashboardLayoutProfileName : '';
    const visible = visibleLayoutProfiles();
    profileBatchInputs = new Map();
    profileBatchList.replaceChildren();
    for (const profile of visible) {
      const item = create('label', undefined, 'panel-dashboard-v2-profile-batch-item');
      const checkbox = create('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selectedBatchProfiles.has(profile.name);
      checkbox.disabled = locked;
      checkbox.dataset.dashboardLayoutProfile = 'batch-item';
      checkbox.dataset.dashboardLayoutProfileName = profile.name;
      checkbox.setAttribute('aria-label', text(`批量选择布局方案“${profile.name}”`, `Select layout profile “${profile.name}” for batch management`));
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedBatchProfiles.add(profile.name);
        else selectedBatchProfiles.delete(profile.name);
        pendingProfileBatchDelete = '';
        renderLayoutProfileControls();
        profileBatchInputs.get(profile.name)?.focus?.({ preventScroll: true });
      });
      profileBatchInputs.set(profile.name, checkbox);
      item.append(checkbox, create('span', profile.favorite ? `★ ${profile.name}` : profile.name));
      profileBatchList.appendChild(item);
    }
    const selectedNames = profileEntries.filter(profile => selectedBatchProfiles.has(profile.name)).map(profile => profile.name);
    const selectedVisible = visible.filter(profile => selectedBatchProfiles.has(profile.name));
    const signature = layoutProfileSelectionSignature(selectedNames);
    profileBatchAll.checked = visible.length > 0 && selectedVisible.length === visible.length;
    profileBatchAll.indeterminate = selectedVisible.length > 0 && selectedVisible.length < visible.length;
    profileBatchAll.disabled = locked || visible.length === 0;
    profileBatchDelete.disabled = locked || selectedNames.length === 0;
    profileBatchDelete.textContent = pendingProfileBatchDelete && pendingProfileBatchDelete === signature
      ? text(`再次确认删除 ${selectedNames.length} 份方案`, `Confirm deleting ${selectedNames.length} profiles`)
      : text(`批量删除所选方案（${selectedNames.length}）`, `Delete selected profiles (${selectedNames.length})`);
    profileBatchSummary.textContent = visible.length === profileEntries.length
      ? text(`已选择 ${selectedNames.length} / ${profileEntries.length} 份方案；批量删除会二次确认，且不会改变当前看板。`,
        `${selectedNames.length} of ${profileEntries.length} profiles selected. Batch deletion requires confirmation and does not change the live dashboard.`)
      : text(`已选择 ${selectedNames.length} 份方案（${selectedVisible.length} 份匹配当前搜索，列表显示 ${visible.length} / ${profileEntries.length}）；隐藏选择仍会计入批量操作。`,
        `${selectedNames.length} profiles selected (${selectedVisible.length} match this search; showing ${visible.length} of ${profileEntries.length}); hidden selections remain included in batch actions.`);
    if (preserveAllFocus) profileBatchAll.focus?.({ preventScroll: true });
    else if (preserveDeleteFocus && !profileBatchDelete.disabled) profileBatchDelete.focus?.({ preventScroll: true });
    else if (preserveListFocus && focusName && profileBatchInputs.has(focusName)) profileBatchInputs.get(focusName).focus?.({ preventScroll: true });
    else if (preserveListFocus) profileSearch.focus?.({ preventScroll: true });
    else if (preserveDeleteFocus) profileList.focus?.({ preventScroll: true });
  }
  function renderLayoutProfilePreview() {
    if (!profilePreview || !profilePreviewSummary || !profilePreviewList) return;
    profilePreviewList.replaceChildren();
    const currentProfile = selectedProfile();
    const selectedVersion = selectedProfileVersion();
    const comparisonVersion = selectedProfileComparisonVersion();
    const comparisonPreview = selectedProfileVersionComparison && currentProfile && selectedVersion && comparisonVersion;
    const versionPreview = selectedProfileVersionPreview && currentProfile && selectedVersion;
    const importConflict = stagedProfileImport && profileEntries.find(item => item.name.toLocaleLowerCase() === stagedProfileImport.name.toLocaleLowerCase());
    const selected = comparisonPreview ? { name: currentProfile.name, order: comparisonVersion.order }
      : versionPreview ? { name: currentProfile.name, order: selectedVersion.order }
      : stagedProfileImport || currentProfile;
    if (!selected) {
      profilePreviewSummary.textContent = text('选择一份本机布局方案以查看位置差异。', 'Choose a local layout profile to preview position changes.');
      profilePreviewTitle.textContent = text('布局位置差异预览', 'Layout position difference preview');
      return;
    }
    const current = comparisonPreview ? selectedVersion.order
      : versionPreview ? currentProfile.order : importConflict ? importConflict.order : currentLayoutOrder();
    const versionIndex = versionPreview ? currentProfile.versions.indexOf(selectedVersion) : -1;
    const fromLabel = comparisonPreview ? profileVersionName({ ...selectedVersion, index: currentProfile.versions.indexOf(selectedVersion), isCurrent: false })
      : versionPreview ? text('当前方案', 'Current profile') : importConflict ? text('本机同名方案', 'Local matching profile') : text('当前看板', 'Current dashboard');
    const toLabel = comparisonPreview ? profileVersionName(comparisonVersion)
      : versionPreview ? text(`历史版本 ${versionIndex + 1}`, `History version ${versionIndex + 1}`)
      : stagedProfileImport ? text('导入后', 'After import') : text('应用后', 'After applying');
    profilePreviewTitle.textContent = comparisonPreview ? text('两个布局版本差异预览', 'Compare two layout versions')
      : versionPreview ? text('方案版本差异预览', 'Profile version comparison')
      : importConflict ? text('导入冲突差异预览', 'Import conflict comparison')
        : stagedProfileImport ? text('导入前位置差异', 'Position changes before import') : text('应用前位置差异', 'Position changes before applying');
    const visible = new Set([...(content?.children || [])].map(widget => widget.dataset.dashboardWidget));
    const changes = selected.order.flatMap((id, targetIndex) => {
      const currentIndex = current.indexOf(id);
      return currentIndex === targetIndex ? [] : [{ id, currentIndex, targetIndex }];
    });
    if (!changes.length) {
      profilePreviewSummary.textContent = comparisonPreview
        ? text(`${fromLabel} 与 ${toLabel} 的组件顺序完全一致。`, `${fromLabel} and ${toLabel} have identical widget order.`)
        : versionPreview
        ? text(`历史版本 ${versionIndex + 1} 与当前方案顺序一致，无需恢复。`, `History version ${versionIndex + 1} matches the current profile; no restore is needed.`)
        : stagedProfileImport
          ? text(importConflict ? `导入预览“${selected.name}”：与本机同名方案一致；覆盖不会新增版本。` : `导入预览“${selected.name}”：与当前看板顺序一致，无需调整。`,
            importConflict ? `Import preview for “${selected.name}”: it matches the local profile; overwrite will not add a version.` : `Import preview for “${selected.name}”: it matches the current dashboard order.`)
          : text(`“${selected.name}”与当前看板顺序一致，无需调整。`, `“${selected.name}” already matches the current dashboard order; no positions will change.`);
      return;
    }
    profilePreviewSummary.textContent = comparisonPreview
      ? text(`${fromLabel} 与 ${toLabel} 有 ${changes.length}/${selected.order.length} 个组件位置不同。`, `${fromLabel} and ${toLabel} differ in ${changes.length} of ${selected.order.length} widget positions.`)
      : versionPreview
      ? text(`历史版本 ${versionIndex + 1}（${profileVersionTimestamp(selectedVersion.savedAt)}）与当前方案有 ${changes.length}/${selected.order.length} 个组件位置不同；恢复只更新方案，不会立即应用看板。`,
        `History version ${versionIndex + 1} (${profileVersionTimestamp(selectedVersion.savedAt)}) differs from the current profile in ${changes.length}/${selected.order.length} widget positions; restore updates the profile only, not the live dashboard.`)
      : stagedProfileImport
        ? text(importConflict
          ? `导入冲突“${selected.name}”：传入顺序与本机方案有 ${changes.length}/${selected.order.length} 个组件位置不同；覆盖会保留当前顺序到版本历史（最多 ${layoutProfileVersionLimit} 版）。`
          : `导入预览“${selected.name}”：导入后将调整 ${changes.length} 个组件的位置（共 ${selected.order.length} 项）。`,
        importConflict
          ? `Import conflict for “${selected.name}”: ${changes.length}/${selected.order.length} widget positions differ; overwrite preserves the current order in the bounded local version history.`
          : `Import preview for “${selected.name}”: importing it will move ${changes.length} of ${selected.order.length} widgets.`)
        : text(`应用“${selected.name}”将调整 ${changes.length} 个组件的位置（共 ${selected.order.length} 项）。`,
          `Applying “${selected.name}” will move ${changes.length} of ${selected.order.length} widgets.`);
    for (const change of changes) {
      const item = create('li', undefined, 'panel-dashboard-v2-profile-preview-item');
      item.dataset.dashboardLayoutPreviewItem = change.id;
      const widgetName = create('strong', label(widgetLabels[change.id] || [change.id, change.id]));
      const movement = create('span', text(
        `${fromLabel}第 ${change.currentIndex + 1} 项 → ${toLabel}第 ${change.targetIndex + 1} 项`,
        `${fromLabel} item ${change.currentIndex + 1} → ${toLabel} item ${change.targetIndex + 1}`));
      item.append(widgetName, movement);
      if (!visible.has(change.id)) {
        item.appendChild(create('span', text('此组件当前未显示；位置仍会保存。', 'Not currently visible; its position will still be saved.'), 'panel-dashboard-v2-profile-preview-hidden'));
      }
      profilePreviewList.appendChild(item);
    }
  }
  function renderLayoutProfileControls(message) {
    if (!profileList) return;
    const owner = profileOwner && profileOwner === currentProfileOwner();
    const active = document.activeElement;
    const activeControl = active?.dataset?.dashboardLayoutProfile || '';
    const selectedName = profileList.value || selectedProfileName;
    const selectedVersionIndex = profileVersionList?.value;
    const selectedCompareValue = profileVersionCompareList?.value || 'current';
    const placeholder = create('option', text('选择本机布局方案', 'Choose a local layout profile'));
    placeholder.value = '';
    profileList.replaceChildren(placeholder);
    for (const item of visibleLayoutProfiles()) {
      const option = create('option', item.favorite ? `★ ${item.name}` : item.name);
      option.value = item.name;
      profileList.appendChild(option);
    }
    profileList.value = visibleLayoutProfiles().some(item => item.name === selectedName) ? selectedName : '';
    if (profileList.value) selectedProfileName = profileList.value;
    const selected = selectedProfile();
    profileSearch.disabled = !owner || profileSnapshot === undefined;
    profileSort.disabled = !owner || profileSnapshot === undefined;
    const searchResults = visibleLayoutProfiles();
    profileSearchStatus.textContent = searchResults.length
      ? text(`匹配 ${searchResults.length} / ${profileEntries.length} 份方案；可用 name:名称 或 tag:标签限定搜索。按 / 聚焦，Enter 选首项，向下键进入列表。`,
        `${searchResults.length} of ${profileEntries.length} profiles match; use name: or tag: to narrow the search. Press / to focus, Enter to select the first result, or Arrow Down to open the list.`)
      : profileEntries.length
        ? text(`没有匹配“${profileSearch.value.trim()}”的方案；可清除搜索恢复全部方案。`,
          `No profiles match “${profileSearch.value.trim()}”. Clear the search to show all profiles.`)
        : text('尚无布局方案；保存一份方案后可搜索名称或标签。', 'No layout profiles yet. Save one to search by name or tag.');
    const versionPlaceholder = create('option', text('选择历史版本', 'Choose a saved version'));
    versionPlaceholder.value = '';
    profileVersionList.replaceChildren(versionPlaceholder);
    for (const [index, version] of (selected?.versions || []).entries()) {
      const option = create('option', `v${index + 1} · ${profileVersionTimestamp(version.savedAt)} · ${profileVersionReason(version.reason)}`);
      option.value = String(index);
      profileVersionList.appendChild(option);
    }
    profileVersionList.value = (selected?.versions || []).some((_version, index) => String(index) === selectedVersionIndex)
      ? selectedVersionIndex : '';
    if (!profileVersionList.value) {
      selectedProfileVersionPreview = false;
      selectedProfileVersionComparison = false;
    }
    const currentCompareOption = create('option', text('当前方案', 'Current profile'));
    currentCompareOption.value = 'current';
    profileVersionCompareList.replaceChildren(currentCompareOption);
    for (const [index, version] of (selected?.versions || []).entries()) {
      const option = create('option', `v${index + 1} · ${profileVersionTimestamp(version.savedAt)}`);
      option.value = `history:${index}`;
      profileVersionCompareList.appendChild(option);
    }
    profileVersionCompareList.value = selectedCompareValue === 'current' || (selected?.versions || []).some((_version, index) => selectedCompareValue === `history:${index}`)
      ? selectedCompareValue : 'current';
    if (!selectedProfileVersion() || !selectedProfileComparisonVersion()) selectedProfileVersionComparison = false;
    const locked = !owner || profileSnapshot === undefined || profileWriteBlocked;
    const draftName = cleanProfileName(profileName.value);
    profileList.disabled = !owner || profileSnapshot === undefined || !searchResults.length;
    profileName.disabled = locked;
    profileTags.disabled = locked;
    const draftTags = parseProfileTagInput(profileTags.value);
    profileSave.disabled = locked || !draftName || !draftTags || profileEntries.length >= layoutProfileLimit ||
      profileEntries.some(item => item.name.toLocaleLowerCase() === draftName.toLocaleLowerCase());
    profileApply.disabled = locked || !selected || selectedProfileVersionPreview || selectedProfileVersionComparison;
    profileUpdate.disabled = locked || !selected || !draftName || !draftTags ||
      profileEntries.some(item => item !== selected && item.name.toLocaleLowerCase() === draftName.toLocaleLowerCase());
    profileDelete.disabled = locked || !selected;
    profileFavorite.disabled = locked || !selected;
    profileFavorite.textContent = selected?.favorite
      ? text('取消收藏置顶', 'Remove favorite pin') : text('收藏置顶', 'Favorite and pin');
    if (pendingProfileDelete && pendingProfileDelete !== selected?.name) pendingProfileDelete = '';
    profileDelete.textContent = pendingProfileDelete
      ? text(`再次确认删除“${pendingProfileDelete}”`, `Confirm deleting “${pendingProfileDelete}”`)
      : text('删除所选方案', 'Delete selected profile');
    const historyLocked = !owner || profileHistorySnapshot === undefined || profileHistoryBlocked || !layoutHistoryMatchesCurrent();
    profileUndo.disabled = historyLocked || !profileHistory.undo.length;
    profileRedo.disabled = historyLocked || !profileHistory.redo.length;
    profileVersionList.disabled = locked || !selected?.versions.length;
    profileVersionPreviewButton.disabled = locked || !selectedProfileVersion();
    profileVersionCompareList.disabled = locked || !selected?.versions.length;
    profileVersionCompareButton.disabled = locked || !selectedProfileVersion() || !selectedProfileComparisonVersion() ||
      profileVersionCompareList.value === `history:${Number(profileVersionList.value)}`;
    profileVersionRestoreButton.disabled = locked || !selectedProfileVersionPreview || !selectedProfileVersion() ||
      sameProfileOrder(selected?.order, selectedProfileVersion()?.order);
    profileJson.disabled = locked;
    profileFile.disabled = locked;
    profileExport.disabled = locked || !selected;
    profileImportPreview.disabled = locked;
    const stagedDuplicate = stagedProfileImport && profileEntries.some(item => item.name.toLocaleLowerCase() === stagedProfileImport.name.toLocaleLowerCase());
    const importName = cleanProfileName(profileName.value);
    profileImportApply.disabled = locked || !stagedProfileImport || (!stagedDuplicate && profileEntries.length >= layoutProfileLimit);
    profileImportRename.disabled = locked || !stagedProfileImport || profileEntries.length >= layoutProfileLimit || !importName ||
      profileEntries.some(item => item.name.toLocaleLowerCase() === importName.toLocaleLowerCase());
    profileImportSkip.disabled = !stagedProfileImport;
    profileShare.disabled = locked || !selected;
    profileImportApply.textContent = stagedDuplicate
      ? text('覆盖同名并导入', 'Overwrite matching profile') : text('导入方案', 'Import profile');
    profileStatus.textContent = message || profileStatus.textContent || '';
    renderLayoutProfileBatchControls(locked);
    renderLayoutHistoryControls();
    renderLayoutProfilePreview();
    if (activeControl && activeControl !== 'list' && activeControl !== 'batch-item' && activeControl !== 'batch-all' && activeControl !== 'batch-delete') {
      const focusTargets = { search: profileSearch, sort: profileSort, name: profileName, tags: profileTags, export: profileExport, share: profileShare,
        'import-preview': profileImportPreview, 'import-apply': profileImportApply, 'import-rename': profileImportRename,
        'import-skip': profileImportSkip, 'version-list': profileVersionList, 'version-compare-list': profileVersionCompareList };
      focusTargets[activeControl]?.focus?.({ preventScroll: true });
    } else if (activeControl === 'list' && active === profileList) profileList.focus?.({ preventScroll: true });
  }
  function readLayoutProfiles(message = '') {
    profileShareRevision++;
    const owner = profileOwner;
    if (!owner || owner !== currentProfileOwner()) return false;
    profileFileReadToken++;
    stagedProfileImport = null;
    selectedProfileVersionPreview = false;
    selectedProfileVersionComparison = false;
    selectedBatchProfiles.clear();
    pendingProfileBatchDelete = '';
    profileEntries = [];
    profileSnapshot = undefined;
    profileWriteBlocked = false;
    try {
      const stored = localStorage.getItem(profileKey(owner));
      const parsed = parseLayoutProfiles(stored);
      if (!parsed) throw new Error('invalid layout profiles');
      profileEntries = parsed;
      profileSnapshot = stored;
      if (!profileEntries.some(item => item.name === selectedProfileName)) selectedProfileName = '';
      if (profileVersionList) profileVersionList.value = '';
      if (profileVersionCompareList) profileVersionCompareList.value = 'current';
      profileStatus.textContent = message || (stored === null ? '' : text('已重新读取此账号的本机布局方案。', 'Local layout profiles reloaded for this account.'));
      return true;
    } catch {
      profileSnapshot = undefined;
      profileWriteBlocked = true;
      selectedProfileName = '';
      profileStatus.textContent = text('布局方案存档损坏或不可读取；为保护原数据，已禁用覆盖。', 'Layout profile storage is invalid or unreadable; overwriting is disabled to protect the original data.');
      return false;
    }
  }
  function syncLayoutProfileOwner() {
    const next = currentProfileOwner();
    if (next === profileOwner) return;
    profileFileReadToken++;
    profileOwner = next;
    loadLayout();
    profileSnapshot = undefined;
    profileEntries = [];
    profileHistory = { undo: [], redo: [] };
    profileHistorySnapshot = undefined;
    profileHistoryBlocked = false;
    stagedProfileImport = null;
    selectedProfileVersionPreview = false;
    selectedProfileVersionComparison = false;
    selectedProfileName = '';
    pendingProfileDelete = '';
    pendingProfileBatchDelete = '';
    selectedBatchProfiles.clear();
    profileWriteBlocked = false;
    profileName.value = '';
    profileSearch.value = '';
    profileSort.value = 'saved';
    profileTags.value = '';
    if (profileJson) profileJson.value = '';
    if (profileFile) profileFile.value = '';
    profileStatus.textContent = '';
    if (next) {
      readLayoutProfiles();
      readLayoutHistory();
    }
    renderLayoutProfileControls();
  }
  function profileStorageUnchanged() {
    if (!profileOwner || profileOwner !== currentProfileOwner() || profileSnapshot === undefined) return false;
    try {
      if (localStorage.getItem(profileKey()) === profileSnapshot) return true;
    } catch { }
    readLayoutProfiles(text('其他标签页已更改布局方案；已重新读取，本次操作未覆盖存档。', 'Another tab changed layout profiles; storage was reloaded and this operation did not overwrite it.'));
    renderLayoutProfileControls();
    return false;
  }
  function currentLayoutOrder() {
    const visible = [...(content?.children || [])].map(widget => widget.dataset.dashboardWidget);
    return mergeVisibleLayoutOrder(widgetOrder, visible);
  }
  function mergeVisibleLayoutOrder(order, visible) {
    const base = validProfileOrder(order) ? order : defaultWidgetOrder;
    const visibleSet = new Set(visible.filter(id => defaultWidgetOrder.includes(id)));
    const visibleOrder = visible.filter(id => visibleSet.has(id));
    let nextVisible = 0;
    return base.map(id => visibleSet.has(id) ? visibleOrder[nextVisible++] : id);
  }
  function writeLayoutProfiles(next, selectedName, message, options = {}) {
    profileShareRevision++;
    if (!profileStorageUnchanged()) return false;
    const serialized = JSON.stringify({ schema: layoutProfileSchema, version: 3, profiles: next.map(copyLayoutProfile) });
    const parsed = utf8ByteLength(serialized) <= layoutProfileStorageByteLimit ? parseLayoutProfiles(serialized) : null;
    if (!parsed) {
      profileStatus.textContent = text('布局方案无效或超出本机容量限制；原存档未更改。', 'Layout profiles are invalid or exceed the local storage limit; the original was not changed.');
      return false;
    }
    try {
      localStorage.setItem(profileKey(), serialized);
      profileEntries = parsed;
      profileSnapshot = serialized;
      selectedProfileName = selectedName;
      profileList.value = selectedName;
      profileName.value = parsed.find(item => item.name === selectedName)?.name || '';
      profileTags.value = profileTagsText(parsed.find(item => item.name === selectedName)?.tags);
      pendingProfileDelete = '';
      pendingProfileBatchDelete = '';
      if (options.clearBatchSelection) selectedBatchProfiles.clear();
      else selectedBatchProfiles = new Set([...selectedBatchProfiles].filter(name => parsed.some(item => item.name === name)));
      selectedProfileVersionPreview = false;
      selectedProfileVersionComparison = false;
      profileVersionList.value = '';
      profileVersionCompareList.value = 'current';
      profileStatus.textContent = message;
      renderLayoutProfileControls();
      profileStatus.textContent = message;
      return true;
    } catch {
      profileStatus.textContent = text('无法写入本机布局方案；原存档保持不变。', 'Could not save local layout profiles; the original remains unchanged.');
      renderLayoutProfileControls();
      return false;
    }
  }
  function saveLayoutProfile() {
    if (!profileStorageUnchanged()) return;
    const name = cleanProfileName(profileName.value);
    if (!name) { profileStatus.textContent = text('方案名称需为 1–32 个可见字符。', 'Profile name must contain 1–32 visible characters.'); return; }
    const tags = parseProfileTagInput(profileTags.value);
    if (!tags) { profileStatus.textContent = text(`标签最多 ${layoutProfileTagLimit} 个，每个最多 ${layoutProfileTagLengthLimit} 个字符，且不能重复。`,
      `Use at most ${layoutProfileTagLimit} tags of up to ${layoutProfileTagLengthLimit} characters each; duplicates are not allowed.`); return; }
    if (profileEntries.length >= layoutProfileLimit) { profileStatus.textContent = text('最多保存 8 份本机布局方案。', 'Up to 8 local layout profiles can be saved.'); return; }
    if (profileEntries.some(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      profileStatus.textContent = text('布局方案名称已存在；选择该方案并使用“更新”覆盖顺序。', 'That profile name already exists; select it and use Update to replace its order.');
      return;
    }
    writeLayoutProfiles([...profileEntries.map(copyLayoutProfile), { name, order: currentLayoutOrder(), versions: [], tags, favorite: false }], name,
      text(`已保存“${name}”布局方案。`, `Saved layout profile “${name}”.`));
  }
  function applyLayoutProfile() {
    if (!profileStorageUnchanged()) return;
    const selected = selectedProfile();
    if (!selected || !validProfileOrder(selected.order)) return;
    if (!profileHistoryUnchanged() || !layoutStorageUnchanged()) return;
    const before = currentLayoutOrder();
    const after = selected.order.slice();
    const nextHistory = copyHistory(profileHistory);
    if (before.some((id, index) => id !== after[index])) {
      const lastUndo = nextHistory.undo.at(-1);
      if (lastUndo && lastUndo.after.some((id, index) => id !== before[index])) nextHistory.undo = [];
      nextHistory.undo = [...nextHistory.undo, { name: selected.name, before, after, action: 'apply', at: new Date().toISOString() }].slice(-layoutHistoryLimit);
      nextHistory.redo = [];
    }
    if (!persistLayoutAndHistory(after, nextHistory)) {
      profileStatus.textContent = text('方案已读取，但无法保存当前看板或撤销记录；本页未应用。',
        'Profile was read, but the current layout or history could not be saved; it was not applied.');
      return;
    }
    refresh();
    profileStatus.textContent = text(`已应用“${selected.name}”；只调整组件顺序，不更改数据筛选。`, `Applied “${selected.name}”; only widget order changed, not data filters.`);
    renderLayoutProfileControls();
    profileApply?.focus?.({ preventScroll: true });
  }
  function exportLayoutProfile() {
    profileFileReadToken++;
    if (!profileStorageUnchanged()) return false;
    const selected = selectedProfile();
    if (!selected) {
      profileStatus.textContent = text('请先选择要导出的布局方案。', 'Select a layout profile to export.');
      return false;
    }
    const serialized = JSON.stringify({ schema: taggedLayoutTransferSchema, version: 2,
      profile: { name: selected.name, order: selected.order.slice(), tags: (selected.tags || []).slice() } }, null, 2);
    if (utf8ByteLength(serialized) > layoutTransferByteLimit) {
      profileStatus.textContent = text('导出内容超出 8 KiB 上限；未生成文件。', 'Export exceeds the 8 KiB limit; no file was created.');
      return false;
    }
    profileJson.value = serialized;
    profileJson.focus?.({ preventScroll: true });
    profileJson.select?.();
    let url = '';
    let link = null;
    let started = false;
    try {
      if (typeof globalThis.Blob !== 'function' || typeof globalThis.URL?.createObjectURL !== 'function') {
        throw new Error('download unavailable');
      }
      url = globalThis.URL.createObjectURL(new globalThis.Blob([serialized], { type: 'application/json' }));
      if (!url) throw new Error('download unavailable');
      link = create('a'); link.href = url; link.download = 'subhub-dashboard-layout.json';
      if (typeof link.click !== 'function') throw new Error('download unavailable');
      link.click();
      started = true;
      profileStatus.textContent = text(`已发起“${selected.name}”布局 JSON 下载；内容已填入文本框。`,
        `Started the layout JSON download for “${selected.name}”; the content is also available in the text box.`);
    } catch {
      profileStatus.textContent = text('未能发起布局 JSON 下载；内容已填入文本框，请手动复制。',
        'Could not start the layout JSON download; the content is in the text box for manual copying.');
    } finally {
      link?.remove?.();
      if (url && typeof globalThis.URL?.revokeObjectURL === 'function') {
        if (typeof globalThis.setTimeout === 'function') globalThis.setTimeout(() => globalThis.URL.revokeObjectURL(url), 0);
        else globalThis.URL.revokeObjectURL(url);
      }
    }
    return started;
  }
  async function shareLayoutProfile() {
    profileFileReadToken++;
    if (!profileStorageUnchanged()) { renderLayoutProfileControls(); return false; }
    const selected = selectedProfile();
    if (!selected) {
      profileStatus.textContent = text('请先选择要分享的布局方案。', 'Select a layout profile to share.');
      return false;
    }
    const serialized = JSON.stringify({ schema: taggedLayoutTransferSchema, version: 2,
      profile: { name: selected.name, order: selected.order.slice(), tags: (selected.tags || []).slice() } }, null, 2);
    if (utf8ByteLength(serialized) > layoutTransferByteLimit) {
      profileStatus.textContent = text('分享内容超出 8 KiB 上限；没有复制。', 'Share data exceeds the 8 KiB limit; nothing was copied.');
      return false;
    }
    profileJson.value = serialized;
    const owner = profileOwner, name = selected.name;
    const target = profileShare, mounted = root, capturedEpoch = dependencies.epoch?.(), request = ++profileShareRevision;
    const current = () => request === profileShareRevision && root === mounted && target === profileShare &&
      dependencies.authorized?.() === true && owner === profileOwner && owner === currentProfileOwner() && capturedEpoch === dependencies.epoch?.();
    const restoreFocus = document.activeElement === target;
    try {
      const writeText = globalThis.navigator?.clipboard?.writeText;
      if (typeof writeText !== 'function') throw new Error('clipboard unavailable');
      await writeText.call(globalThis.navigator.clipboard, serialized);
      if (!current()) return false;
      profileStatus.textContent = text(`已复制“${name}”的分享 JSON；内容包含方案名、组件顺序和标签，不含账号或面板数据。`,
        `Copied the share JSON for “${name}”; it contains the profile name, widget order, and tags, not account or dashboard data.`);
      const active = document.activeElement;
      if (restoreFocus && (active === target || !active || active === document.body || active === document.documentElement || active.isConnected === false)) target.focus?.({ preventScroll: true });
      return true;
    } catch {
      if (!current()) return false;
      const active = document.activeElement;
      if (restoreFocus && (active === target || !active || active === document.body || active === document.documentElement || active.isConnected === false)) {
        profileJson.focus?.({ preventScroll: true });
        profileJson.select?.();
      }
      profileStatus.textContent = text('剪贴板不可用；分享 JSON 已填入文本框，可手动复制。',
        'Clipboard access is unavailable; the share JSON is in the text box for manual copying.');
      return false;
    }
  }
  function previewLayoutProfileImport() {
    profileFileReadToken++;
    stagedProfileImport = null;
    selectedProfileVersionPreview = false;
    selectedProfileVersionComparison = false;
    if (!profileStorageUnchanged()) { renderLayoutProfileControls(); return false; }
    const imported = parseLayoutTransfer(profileJson.value);
    if (!imported) {
      profileStatus.textContent = text('JSON 无效、字段不受支持或超过 8 KiB；未更改任何方案。',
        'JSON is invalid, contains unsupported fields, or exceeds 8 KiB; no profiles were changed.');
      renderLayoutProfileControls();
      return false;
    }
    stagedProfileImport = imported;
    profileName.value = imported.name;
    profileTags.value = profileTagsText(imported.tags);
    profileStatus.textContent = text(`已预览“${imported.name}”；确认覆盖、另存为新名称或跳过前不会写入。`,
      `Previewing “${imported.name}”; nothing is written until you overwrite, rename, or skip.`);
    renderLayoutProfileControls();
    profileImportPreview.focus?.({ preventScroll: true });
    return true;
  }
  function loadLayoutProfileFile() {
    const token = ++profileFileReadToken;
    const file = profileFile?.files?.[0];
    stagedProfileImport = null;
    selectedProfileVersionPreview = false;
    selectedProfileVersionComparison = false;
    if (!profileStorageUnchanged()) { renderLayoutProfileControls(); return false; }
    if (!file) {
      profileStatus.textContent = text('请选择布局方案 JSON 文件。', 'Choose a layout profile JSON file.');
      renderLayoutProfileControls();
      return false;
    }
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > layoutTransferByteLimit || typeof file.text !== 'function') {
      profileStatus.textContent = text('文件超过 8 KiB 或无法读取；未更改任何方案。', 'File exceeds 8 KiB or cannot be read; no profiles were changed.');
      profileFile.value = '';
      renderLayoutProfileControls();
      return false;
    }
    const owner = profileOwner;
    Promise.resolve().then(() => file.text()).then(raw => {
      if (token !== profileFileReadToken) return;
      if (owner !== profileOwner || owner !== currentProfileOwner()) {
        profileFile.value = '';
        profileJson.value = '';
        stagedProfileImport = null;
        profileStatus.textContent = text('账号已切换；已取消文件导入。', 'Account changed; file import was cancelled.');
        renderLayoutProfileControls();
        return;
      }
      if (typeof raw !== 'string' || utf8ByteLength(raw) > layoutTransferByteLimit) {
        profileStatus.textContent = text('文件实际 UTF-8 内容超过 8 KiB；未更改任何方案。',
          'The file content exceeds 8 KiB UTF-8; no profiles were changed.');
        profileFile.value = '';
        renderLayoutProfileControls();
        return;
      }
      profileJson.value = raw;
      profileFile.value = '';
      previewLayoutProfileImport();
    }).catch(() => {
      if (token !== profileFileReadToken) return;
      profileStatus.textContent = text('无法读取布局方案文件；未更改任何方案。', 'Could not read the layout profile file; no profiles were changed.');
      profileFile.value = '';
      renderLayoutProfileControls();
    });
    return true;
  }
  function finishLayoutProfileImport(action) {
    if (!stagedProfileImport) return false;
    if (action === 'skip') {
      const skipped = stagedProfileImport.name;
      stagedProfileImport = null;
      profileStatus.textContent = text(`已跳过“${skipped}”；本机方案未更改。`, `Skipped “${skipped}”; local profiles were not changed.`);
      renderLayoutProfileControls();
      profileImportSkip?.focus?.({ preventScroll: true });
      return true;
    }
    if (!profileStorageUnchanged()) { renderLayoutProfileControls(); return false; }
    const imported = stagedProfileImport;
    const duplicateIndex = profileEntries.findIndex(item => item.name.toLocaleLowerCase() === imported.name.toLocaleLowerCase());
    let name = imported.name;
    let next = profileEntries.map(copyLayoutProfile);
    if (action === 'overwrite') {
      if (duplicateIndex >= 0) name = next[duplicateIndex].name;
      else if (next.length >= layoutProfileLimit) {
        profileStatus.textContent = text('本机方案已达 8 份上限；请先删除一份或选择同名覆盖。',
          'The local profile limit of 8 is reached; delete a profile or overwrite a name match.');
        return false;
      }
      if (duplicateIndex >= 0) {
        const existing = next[duplicateIndex];
        const versions = sameProfileOrder(existing.order, imported.order) ? existing.versions
          : appendLayoutProfileVersion(existing, 'import-overwrite');
        next[duplicateIndex] = { name, order: imported.order.slice(), versions,
          tags: (imported.tags === null ? existing.tags : imported.tags).slice(), favorite: existing.favorite === true };
      } else next.push({ name, order: imported.order.slice(), versions: [], tags: (imported.tags || []).slice(), favorite: false });
    } else if (action === 'rename') {
      name = cleanProfileName(profileName.value);
      if (!name) {
        profileStatus.textContent = text('请输入 1–32 个可见字符作为新名称。', 'Enter a new name of 1–32 visible characters.');
        return false;
      }
      if (next.some(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
        profileStatus.textContent = text('新名称与现有方案重复；请改名或选择覆盖/跳过。',
          'The new name matches an existing profile; rename it or choose overwrite/skip.');
        return false;
      }
      if (next.length >= layoutProfileLimit) {
        profileStatus.textContent = text('本机方案已达 8 份上限；请先删除一份。', 'The local profile limit of 8 is reached; delete one first.');
        return false;
      }
      next.push({ name, order: imported.order.slice(), versions: [], tags: (imported.tags || []).slice(), favorite: false });
    } else return false;
    if (next.length > layoutProfileLimit) return false;
    const selected = next.find(item => item.name === name);
    const serialized = JSON.stringify({ schema: layoutProfileSchema, version: 3, profiles: next });
    if (!selected || utf8ByteLength(serialized) > layoutProfileStorageByteLimit || parseLayoutProfiles(serialized) === null) {
      profileStatus.textContent = text('导入结果超出本机容量或格式限制；原存档未更改。',
        'The imported result exceeds local storage limits or has an invalid format; the archive was not changed.');
      return false;
    }
    const overwriteArchived = action === 'overwrite' && duplicateIndex >= 0 && !sameProfileOrder(profileEntries[duplicateIndex].order, imported.order);
    const message = overwriteArchived
      ? text(`已覆盖“${name}”；旧顺序已保存在该方案的版本历史。`, `Overwrote “${name}”; the previous order is in its version history.`)
      : text(`已导入“${name}”布局方案。`, `Imported layout profile “${name}”.`);
    if (!writeLayoutProfiles(next, name, message)) return false;
    stagedProfileImport = null;
    selectedProfileVersionPreview = false;
    profileJson.value = '';
    profileName.value = name;
    renderLayoutProfileControls();
    profileImportApply?.focus?.({ preventScroll: true });
    return true;
  }
  function undoLayoutProfile() { return applyLayoutHistory('undo'); }
  function redoLayoutProfile() { return applyLayoutHistory('redo'); }
  function previewLayoutProfileVersion() {
    if (!profileStorageUnchanged()) { renderLayoutProfileControls(); return false; }
    if (!selectedProfileVersion()) {
      profileStatus.textContent = text('请选择一条布局历史版本后再预览。', 'Choose a layout history version before previewing it.');
      return false;
    }
    selectedProfileVersionPreview = true;
    selectedProfileVersionComparison = false;
    renderLayoutProfileControls();
    profileVersionPreviewButton.focus?.({ preventScroll: true });
    return true;
  }
  function previewLayoutProfileComparison() {
    if (!profileStorageUnchanged()) { renderLayoutProfileControls(); return false; }
    const from = selectedProfileVersion(), to = selectedProfileComparisonVersion();
    if (!from || !to) {
      profileStatus.textContent = text('请选择基准历史版本和目标版本后再比较。', 'Choose a baseline history version and a target version before comparing.');
      return false;
    }
    if (profileVersionCompareList.value === `history:${Number(profileVersionList.value)}`) {
      profileStatus.textContent = text('请选择与基准不同的目标版本。', 'Choose a target version different from the baseline.');
      return false;
    }
    selectedProfileVersionPreview = false;
    selectedProfileVersionComparison = true;
    renderLayoutProfileControls();
    profileVersionCompareButton.focus?.({ preventScroll: true });
    return true;
  }
  function restoreLayoutProfileVersion() {
    if (!profileStorageUnchanged()) { renderLayoutProfileControls(); return false; }
    const selected = selectedProfile(), version = selectedProfileVersion();
    if (!selected || !version || !selectedProfileVersionPreview || sameProfileOrder(selected.order, version.order)) return false;
    const next = profileEntries.map(item => item === selected ? {
      ...copyLayoutProfile(item), order: version.order.slice(), versions: appendLayoutProfileVersion(item, 'restore'),
    } : copyLayoutProfile(item));
    if (!writeLayoutProfiles(next, selected.name, text(`已将历史版本恢复为“${selected.name}”方案；当前看板未应用该顺序。`,
      `Restored a saved version to “${selected.name}”; the live dashboard was not changed.`))) return false;
    selectedProfileVersionPreview = false;
    profileVersionList.value = '';
    renderLayoutProfileControls();
    profileVersionRestoreButton.focus?.({ preventScroll: true });
    return true;
  }
  function updateLayoutProfile() {
    if (!profileStorageUnchanged()) return;
    const selected = selectedProfile();
    if (!selected) return;
    const name = cleanProfileName(profileName.value);
    if (!name) { profileStatus.textContent = text('方案名称需为 1–32 个可见字符。', 'Profile name must contain 1–32 visible characters.'); return; }
    const tags = parseProfileTagInput(profileTags.value);
    if (!tags) { profileStatus.textContent = text(`标签最多 ${layoutProfileTagLimit} 个，每个最多 ${layoutProfileTagLengthLimit} 个字符，且不能重复。`,
      `Use at most ${layoutProfileTagLimit} tags of up to ${layoutProfileTagLengthLimit} characters each; duplicates are not allowed.`); return; }
    if (profileEntries.some(item => item !== selected && item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      profileStatus.textContent = text('另一个布局方案已使用该名称。', 'Another layout profile already uses that name.');
      return;
    }
    const order = currentLayoutOrder();
    const versions = sameProfileOrder(selected.order, order) ? selected.versions.map(version => ({ ...version, order: version.order.slice() }))
      : appendLayoutProfileVersion(selected, 'update');
    const next = profileEntries.map(item => item === selected ? { name, order, versions, tags, favorite: item.favorite === true } : copyLayoutProfile(item));
    writeLayoutProfiles(next, name, text(`已更新“${name}”的名称、标签和当前顺序。`, `Updated the name, tags, and current order for “${name}”.`));
  }
  function toggleLayoutProfileFavorite() {
    if (!profileStorageUnchanged()) { renderLayoutProfileControls(); return false; }
    const selected = selectedProfile();
    if (!selected) return false;
    const favorite = !selected.favorite;
    const next = profileEntries.map(item => item === selected ? { ...copyLayoutProfile(item), favorite } : copyLayoutProfile(item));
    const message = favorite
      ? text(`已收藏“${selected.name}”；它会置顶显示。`, `Favorited “${selected.name}”; it is pinned to the top.`)
      : text(`已取消收藏“${selected.name}”。`, `Removed the favorite pin from “${selected.name}”.`);
    if (!writeLayoutProfiles(next, selected.name, message)) return false;
    profileFavorite.focus?.({ preventScroll: true });
    return true;
  }
  function deleteLayoutProfile() {
    if (!profileStorageUnchanged()) return;
    const selected = selectedProfile();
    if (!selected) return;
    if (pendingProfileDelete !== selected.name) {
      pendingProfileDelete = selected.name;
      profileStatus.textContent = text(`将删除“${selected.name}”本机布局方案；再次确认前不会更改存档。`, `“${selected.name}” will be deleted locally; storage is unchanged until confirmed again.`);
      renderLayoutProfileControls();
      return;
    }
    const next = profileEntries.filter(item => item.name !== selected.name);
    if (writeLayoutProfiles(next, '', text(`已删除“${selected.name}”布局方案；当前看板顺序未变。`, `Deleted layout profile “${selected.name}”; the current dashboard order was not changed.`))) {
      (visibleLayoutProfiles().length ? profileList : profileEntries.length ? profileSearch : profileName)?.focus?.({ preventScroll: true });
    }
  }
  function deleteSelectedLayoutProfiles() {
    if (!profileStorageUnchanged()) return false;
    const selectedNames = profileEntries.filter(profile => selectedBatchProfiles.has(profile.name)).map(profile => profile.name);
    if (!selectedNames.length) {
      pendingProfileBatchDelete = '';
      profileStatus.textContent = text('请先选择要批量管理的布局方案。', 'Select layout profiles to manage in a batch.');
      renderLayoutProfileControls();
      return false;
    }
    const signature = layoutProfileSelectionSignature(selectedNames);
    if (pendingProfileBatchDelete !== signature) {
      pendingProfileBatchDelete = signature;
      const examples = selectedNames.slice(0, 3).map(name => `“${name}”`).join('、');
      const remaining = selectedNames.length - Math.min(selectedNames.length, 3);
      profileStatus.textContent = text(
        `将删除 ${selectedNames.length} 份本机布局方案：${examples}${remaining ? `，另有 ${remaining} 份` : ''}。再次确认前不会更改存档；当前看板不受影响。`,
        `${selectedNames.length} local layout profiles will be deleted: ${selectedNames.slice(0, 3).join(', ')}${remaining ? ` and ${remaining} more` : ''}. Storage is unchanged until confirmed again; the live dashboard is not affected.`);
      renderLayoutProfileControls();
      profileBatchDelete.focus?.({ preventScroll: true });
      return false;
    }
    const removing = new Set(selectedNames);
    const next = profileEntries.filter(profile => !removing.has(profile.name));
    if (profileEntries.length - next.length !== selectedNames.length) {
      pendingProfileBatchDelete = '';
      profileStatus.textContent = text('所选方案已变化；请重新检查批量删除预览。', 'The selected profiles changed; review the batch deletion again.');
      renderLayoutProfileControls();
      return false;
    }
    const message = text(`已删除 ${selectedNames.length} 份本机布局方案；当前看板顺序未变。`,
      `Deleted ${selectedNames.length} local layout profiles; the live dashboard order was not changed.`);
    if (!writeLayoutProfiles(next, '', message, { clearBatchSelection: true })) return false;
    (visibleLayoutProfiles().length ? profileList : profileEntries.length ? profileSearch : profileName)?.focus?.({ preventScroll: true });
    return true;
  }
  function percentage(part, total) {
    const rounded = Math.round(part / total * 1000) / 10;
    if (part > 0 && rounded === 0) return '<0.1%';
    if (part < total && rounded === 100) return '>99.9%';
    return rounded + '%';
  }
  function formatBytes(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) return text('未知', 'Unknown');
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
    let amount = bytes, unit = 0;
    while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit++; }
    return (unit ? amount.toFixed(1) : String(amount)) + ' ' + units[unit];
  }

  function analyze(nodes, sources, now = Date.now()) {
    const clock = finite(now) && now > 0 ? now : Date.now();
    const list = bounded(nodes, 5000), subscriptions = bounded(sources, 100);
    const today = Math.floor(clock / DAY) * DAY;
    const sourceKeys = [...Object.keys(origins), 'other'];
    const newEvidenceDay = day => ({
      day, samples: 0, failures: 0, measuredNodes: 0, sparseNodes: 0, steadyNodes: 0, denseNodes: 0, maxSamplesPerNode: 0,
      medianSamplesPerNode: null, meanSamplesPerNode: null,
    });
    const recentTrend = Array.from({ length: 7 }, (_, index) => newEvidenceDay(
      new Date(today - (6 - index) * DAY).toISOString().slice(0, 10)));
    const recentTrendBySource = Object.fromEntries(sourceKeys.map(source => [
      source, recentTrend.map(day => newEvidenceDay(day.day)),
    ]));
    const sampleCountsByDay = recentTrend.map(() => []);
    const sampleCountsBySourceDay = Object.fromEntries(sourceKeys.map(source => [source, recentTrend.map(() => [])]));
    const distribution = Object.fromEntries(grades.map(grade => [grade, 0]));
    const groupedNodes = createDashboardGroups();
    const originCounts = new Map();
    let alive = 0, dead = 0, stale = 0, scoreTotal = 0, scored = 0, sourceFresh = 0, sourceStale = 0;
    let quotaKnown = 0, quotaExhausted = 0, remaining = 0;
    for (const node of list) {
      if (node.status === 'alive') alive++;
      if (node.status === 'dead') dead++;
      const result = quality(node, clock);
      distribution[result.grade]++;
      if (finite(result.score) && result.score >= 0 && result.score <= 100) { scored++; scoreTotal += result.score; }
      const freshnessMissing = result.grade === 'unknown' || (Array.isArray(result.deductions) && result.deductions.some(item => item && (item.code === 'freshness' || item.code === 'freshness_missing')));
      if (freshnessMissing) stale++;
      const source = Object.hasOwn(origins, node.source) ? node.source : 'other';
      const sourceTrend = recentTrendBySource[source];
      const sourceSamplesByDay = Array(recentTrend.length).fill(0);
      const nodeSamplesByDay = Array(recentTrend.length).fill(0);
      let nodeFailures = 0;
      for (const entry of (Array.isArray(node.history) ? node.history : []).slice(-14)) {
        if (!record(entry) || ![0, 1].includes(entry.ok) || ['dns', 'udp_unsupported', 'platform_restricted'].includes(entry.reason)) continue;
        const timestamp = date(entry.t);
        const index = Math.floor((timestamp - (today - 6 * DAY)) / DAY);
        if (!Number.isFinite(timestamp) || timestamp > clock || index < 0 || index > 6) continue;
        recentTrend[index].samples++;
        nodeSamplesByDay[index]++;
        if (entry.ok === 0) { recentTrend[index].failures++; nodeFailures++; }
        sourceTrend[index].samples++;
        sourceSamplesByDay[index]++;
        if (entry.ok === 0) sourceTrend[index].failures++;
      }
      nodeSamplesByDay.forEach((samples, index) => {
        if (!samples) return;
        const day = recentTrend[index];
        day.measuredNodes++;
        day.maxSamplesPerNode = Math.max(day.maxSamplesPerNode, samples);
        sampleCountsByDay[index].push(samples);
        if (samples <= 2) day.sparseNodes++;
        else if (samples <= 5) day.steadyNodes++;
        else day.denseNodes++;
      });
      sourceSamplesByDay.forEach((samples, index) => {
        if (!samples) return;
        const day = sourceTrend[index];
        day.measuredNodes++;
        day.maxSamplesPerNode = Math.max(day.maxSamplesPerNode, samples);
        sampleCountsBySourceDay[source][index].push(samples);
        if (samples <= 2) day.sparseNodes++;
        else if (samples <= 5) day.steadyNodes++;
        else day.denseNodes++;
      });
      recordDashboardGroup(groupedNodes, node, result, freshnessMissing,
        nodeSamplesByDay.reduce((total, count) => total + count, 0), nodeFailures);
      originCounts.set(source, (originCounts.get(source) || 0) + 1);
    }
    for (const source of subscriptions) {
      const synced = date(source.last_sync);
      if (Number.isFinite(synced) && synced <= clock) {
        if (clock - synced <= 7 * DAY) sourceFresh++; else sourceStale++;
      } else sourceStale++;
      const traffic = record(source.traffic) ? source.traffic : null;
      if (traffic && integer(traffic.total) && traffic.total > 0 && integer(traffic.upload) && integer(traffic.download) && Number.isSafeInteger(traffic.upload + traffic.download)) {
        const available = Math.max(0, traffic.total - traffic.upload - traffic.download);
        quotaKnown++;
        if (!available) quotaExhausted++;
        if (remaining !== null) remaining = integer(remaining + available) ? remaining + available : null;
      }
    }
    const finalizeTrend = (trend, samplesByDay) => trend.forEach((day, index) => {
      const counts = samplesByDay[index].sort((left, right) => left - right);
      if (!counts.length) return;
      const middle = Math.floor(counts.length / 2);
      day.medianSamplesPerNode = counts.length % 2 ? counts[middle]
        : Math.round((counts[middle - 1] + counts[middle]) / 2 * 10) / 10;
      day.meanSamplesPerNode = Math.round(day.samples / counts.length * 10) / 10;
    });
    finalizeTrend(recentTrend, sampleCountsByDay);
    for (const source of sourceKeys) finalizeTrend(recentTrendBySource[source], sampleCountsBySourceDay[source]);
    const availability = alive + dead ? Math.round(alive / (alive + dead) * 1000) / 10 : null;
    const recentEvidence = {
      days: recentTrend.length,
      completeDays: recentTrend.slice(0, -1).filter(day => day.samples > 0).length,
      sampledDays: recentTrend.filter(day => day.samples > 0).length,
      samples: recentTrend.reduce((total, day) => total + day.samples, 0),
      failures: recentTrend.reduce((total, day) => total + day.failures, 0),
      partialSamples: recentTrend.at(-1)?.samples || 0,
      partialFailures: recentTrend.at(-1)?.failures || 0,
    };
    recentEvidence.failureRate = recentEvidence.samples ? Math.round(recentEvidence.failures / recentEvidence.samples * 1000) / 10 : null;
    const latestCompleteDay = recentTrend.at(-2);
    const latestCompleteEvidence = {
      day: latestCompleteDay.day,
      samples: latestCompleteDay.samples,
      failures: latestCompleteDay.failures,
      failureRate: latestCompleteDay.samples ? Math.round(latestCompleteDay.failures / latestCompleteDay.samples * 1000) / 10 : null,
    };
    return { total: list.length, alive, dead, unknown: list.length - alive - dead, availability, stale, distribution, recentTrend, recentTrendBySource, recentEvidence,
      latestCompleteEvidence,
      nodesLoaded: Array.isArray(nodes), sourcesLoaded: Array.isArray(sources),
      nodesTruncated: Array.isArray(nodes) && nodes.length > 5000, sourcesTruncated: Array.isArray(sources) && sources.length > 100,
      scored, averageScore: scored ? Math.round(scoreTotal / scored) : null,
      groupComparisons: finalizeDashboardGroups(groupedNodes),
      origins: [...originCounts].map(([key, count]) => ({ key, label: Object.hasOwn(origins, key) ? origins[key] : ['其他来源', 'Other'], count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)),
      sources: subscriptions.length, sourceFresh, sourceStale, quotaKnown, quotaExhausted, remaining: quotaKnown ? remaining : null, generatedAt: new Date(clock).toISOString() };
  }

  function dashboardGroupValue(group, key, denominator) {
    if (denominator === 'nodes') return group.nodes ? `${group[key]} / ${group.nodes} · ${percentage(group[key], group.nodes)}` : text('未知（无节点）', 'Unknown (no nodes)');
    if (denominator === 'probed') {
      const total = group.alive + group.dead;
      return total ? `${group[key]} / ${total} · ${percentage(group[key], total)}` : text('未知（无测活节点）', 'Unknown (no probed nodes)');
    }
    if (denominator === 'scored') return group.scored ? `${group[key]} / ${group.scored}` : text('未知（无评分节点）', 'Unknown (no rated nodes)');
    if (denominator === 'samples') return group.samples ? `${group[key]} / ${group.samples}` : text('未知（无样本）', 'Unknown (no samples)');
    return String(group[key]);
  }
  function dashboardGroupMetricRows() {
    const count = (key, title, denominator = '') => ({
      key, title: text(title[0], title[1]), kind: 'count', value: group => group[key],
      display: group => dashboardGroupValue(group, key, denominator),
    });
    const rate = (key, title, numerator, getDenominator, unit = 'percent') => ({
      key, title: text(title[0], title[1]), kind: unit,
      value: group => group[key],
      display: group => {
        const total = getDenominator(group);
        if (!total) return text('未知（无有效样本）', 'Unknown (no valid samples)');
        return `${group[numerator]} / ${total} · ${group[key].toFixed(1)}%`;
      },
    });
    return [
      count('nodes', ['节点数', 'Nodes']),
      count('alive', ['存活节点', 'Alive nodes'], 'nodes'),
      count('dead', ['失效节点', 'Unavailable nodes'], 'nodes'),
      count('unknown', ['待检测节点', 'Unprobed nodes'], 'nodes'),
      rate('availability', ['已测活节点可用率', 'Availability among probed nodes'], 'alive', group => group.alive + group.dead),
      count('stale', ['测活陈旧或未知', 'Stale or unknown checks'], 'nodes'),
      count('scored', ['有质量评分节点', 'Rated nodes'], 'nodes'),
      {
        key: 'scoreCoverage', title: text('评分覆盖率', 'Quality score coverage'), kind: 'percent', value: group => group.scoreCoverage,
        display: group => group.nodes ? `${group.scored} / ${group.nodes} · ${group.scoreCoverage.toFixed(1)}%` : text('未知（无节点）', 'Unknown (no nodes)'),
      },
      {
        key: 'averageScore', title: text('平均质量评分', 'Average quality score'), kind: 'score', value: group => group.averageScore,
        display: group => group.averageScore == null ? text('未知（无评分节点）', 'Unknown (no rated nodes)') : `${group.averageScore} / 100 · ${group.scored} ${text('个有评分节点', 'rated nodes')}`,
      },
      ...grades.map(grade => ({
        key: 'grade:' + grade, title: label(gradeLabels[grade]), kind: 'percent',
        value: group => group.nodes ? Math.round(group.grades[grade] / group.nodes * 1000) / 10 : null,
        display: group => group.nodes ? `${group.grades[grade]} / ${group.nodes} · ${percentage(group.grades[grade], group.nodes)}` : text('未知（无节点）', 'Unknown (no nodes)'),
      })),
      {
        key: 'sampleCoverage', title: text('7 日有样本节点覆盖', '7-day sampled-node coverage'), kind: 'percent', value: group => group.sampleCoverage,
        display: group => group.nodes ? `${group.sampledNodes} / ${group.nodes} · ${group.sampleCoverage.toFixed(1)}%` : text('未知（无节点）', 'Unknown (no nodes)'),
      },
      count('samples', ['7 日有效 TCP 样本', '7-day valid TCP samples']),
      count('failures', ['7 日失败样本', '7-day failed samples'], 'samples'),
      rate('failureRate', ['7 日失败样本比例', '7-day failed-sample share'], 'failures', group => group.samples),
    ];
  }
  function dashboardGroupDifference(left, right, kind) {
    const before = left.value, after = right.value;
    if (!finite(before) || !finite(after)) return text('未知（缺少可比数据）', 'Unknown (missing comparable data)');
    const difference = Math.round((after - before) * 10) / 10;
    const sign = difference > 0 ? '+' : difference < 0 ? '−' : '';
    const number = String(Math.abs(difference));
    if (kind === 'percent') return sign + number + text(' 个百分点', ' pp');
    if (kind === 'score') return sign + number + text(' 分', ' points');
    return sign + number;
  }
  function dashboardGroupOptions(dimension, data) {
    return (dashboardGroupDefinitions[dimension] || dashboardGroupDefinitions.source).map(definition => ({
      ...definition,
      value: data.groupComparisons?.[dimension]?.[definition.key] || emptyDashboardGroup(),
    }));
  }
  function ensureDashboardGroupPair(options) {
    const keys = new Set(options.map(option => option.key));
    if (keys.has(dashboardGroupLeft) && keys.has(dashboardGroupRight) && dashboardGroupLeft !== dashboardGroupRight) return;
    const populated = options.filter(option => option.value.nodes > 0);
    const pair = populated.length > 1 ? populated : options;
    dashboardGroupLeft = pair[0]?.key || '';
    dashboardGroupRight = pair.find(option => option.key !== dashboardGroupLeft)?.key || '';
  }
  function renderDashboardGroupComparison(data, filtered) {
    const section = create('section', undefined, 'panel-dashboard-v2-group-comparison');
    section.setAttribute('aria-labelledby', 'panel-dashboard-v2-group-comparison-title');
    const title = create('h4', text('当前节点分组对照', 'Current node group comparison'));
    title.id = 'panel-dashboard-v2-group-comparison-title';
    section.appendChild(title);
    section.appendChild(create('p', text(
      '按当前来源类别、状态或质量等级分别比较；每项使用自己的有效分母。来源取当前节点记录，不代表历史测活来源；缺测保持未知，不用于 SLA 或因果判断。',
      'Compare current source category, status, or quality grade using an independent valid denominator for each metric. Source means the node’s current record, not the historical probe source. Missing evidence remains unknown; this is not an SLA or causal analysis.'
    ), 'panel-dashboard-v2-group-comparison-note'));
    if (filtered) section.appendChild(create('p', text('本比较仅覆盖当前节点筛选范围。', 'This comparison uses only the current node-filter scope.'), 'panel-dashboard-v2-group-comparison-scope'));
    if (data.nodesTruncated) section.appendChild(create('p', text('节点输入已截断；以下分组仅涵盖前 5,000 个已加载节点。', 'Node input is truncated; groups include only the first 5,000 loaded nodes.'), 'panel-dashboard-v2-group-comparison-scope'));
    const controls = create('div', undefined, 'panel-dashboard-v2-group-comparison-controls');
    const resultHost = create('div', undefined, 'panel-dashboard-v2-group-comparison-result');
    const status = create('p', undefined, 'panel-dashboard-v2-group-comparison-status');
    status.dataset.dashboardGroupComparison = 'status';
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
    const labels = {
      dimension: text('分组维度', 'Group by'),
      left: text('组 A', 'Group A'),
      right: text('组 B', 'Group B'),
    };
    let controlRefs = {};
    const options = () => dashboardGroupOptions(dashboardGroupDimension, data);
    const selected = key => options().find(option => option.key === key) || null;
    const renderTable = () => {
      const left = selected(dashboardGroupLeft), right = selected(dashboardGroupRight);
      resultHost.replaceChildren();
      if (!left || !right) {
        resultHost.appendChild(create('p', text('请选择两个不同分组。', 'Choose two distinct groups.')));
        status.textContent = text('尚未选择可比较的分组。', 'No comparable groups are selected.');
        return;
      }
      const tableHost = create('div', undefined, 'panel-dashboard-v2-group-comparison-table-host');
      tableHost.dataset.dashboardGroupComparison = 'table';
      tableHost.setAttribute('role', 'region');
      tableHost.setAttribute('tabindex', '0');
      tableHost.setAttribute('aria-label', text('分组对照结果表，可横向滚动查看完整表格', 'Group comparison results table; scroll horizontally to view all columns'));
      dashboardGroupControls.set('table', tableHost);
      const table = create('table', undefined, 'panel-dashboard-v2-group-comparison-table');
      const caption = create('caption', text(
        `${label(left.label)} 与 ${label(right.label)} · 组 B − 组 A`,
        `${label(left.label)} versus ${label(right.label)} · Group B − Group A`
      ));
      table.appendChild(caption);
      const head = create('thead'), header = create('tr');
      for (const value of [text('指标', 'Metric'), label(left.label), label(right.label), text('差值', 'Difference')]) {
        const cell = create('th', value); cell.setAttribute('scope', 'col'); header.appendChild(cell);
      }
      head.appendChild(header); table.appendChild(head);
      const body = create('tbody');
      for (const metric of dashboardGroupMetricRows()) {
        const leftText = metric.display(left.value), rightText = metric.display(right.value);
        const leftValue = metric.value(left.value), rightValue = metric.value(right.value);
        const row = create('tr'); row.dataset.dashboardGroupComparisonMetric = metric.key;
        const name = create('th', metric.title); name.setAttribute('scope', 'row');
        row.append(name, create('td', leftText), create('td', rightText),
          create('td', dashboardGroupDifference({ value: leftValue }, { value: rightValue }, metric.kind)));
        body.appendChild(row);
      }
      table.appendChild(body); tableHost.appendChild(table); resultHost.appendChild(tableHost);
      const smallSample = left.value.nodes < 5 || right.value.nodes < 5 || left.value.samples < 20 || right.value.samples < 20;
      if (smallSample) resultHost.appendChild(create('p', text(
        '小样本提示：至少一组少于 5 个节点或 20 个七日 TCP 样本；样本不足时比例不应被当作稳定结论。',
        'Small-sample note: at least one group has fewer than 5 nodes or 20 seven-day TCP samples; sparse ratios are not stable conclusions.'
      ), 'panel-dashboard-v2-group-comparison-small-sample'));
      status.textContent = text(
        `已比较${label(left.label)}（${left.value.nodes} 个节点）和${label(right.label)}（${right.value.nodes} 个节点）；计数差为组 B 减组 A。`,
        `Compared ${label(left.label)} (${left.value.nodes} nodes) with ${label(right.label)} (${right.value.nodes} nodes); count differences are Group B minus Group A.`
      );
    };
    const renderControls = focusKey => {
      const currentOptions = options();
      ensureDashboardGroupPair(currentOptions);
      controls.replaceChildren();
      controlRefs = {};
      const createSelect = (key, choices, currentValue, disabledKey) => {
        const controlLabel = create('label');
        controlLabel.appendChild(create('span', labels[key]));
        const select = create('select');
        select.dataset.dashboardGroupComparison = key;
        select.setAttribute('aria-label', labels[key]);
        for (const choice of choices) {
          const option = create('option', `${label(choice.label)} · ${choice.value.nodes} ${text('个节点', 'nodes')}`);
          option.value = choice.key;
          option.disabled = choice.key === disabledKey;
          select.appendChild(option);
        }
        select.value = currentValue;
        controlRefs[key] = select;
        select.addEventListener('change', () => {
          if (key === 'dimension') {
            dashboardGroupDimension = select.value;
            dashboardGroupLeft = '';
            dashboardGroupRight = '';
          } else if (key === 'left') dashboardGroupLeft = select.value;
          else dashboardGroupRight = select.value;
          ensureDashboardGroupPair(options());
          renderControls(key);
          renderTable();
          controlRefs[key]?.focus?.({ preventScroll: true });
        });
        controlLabel.appendChild(select);
        controls.appendChild(controlLabel);
      };
      createSelect('dimension', Object.keys(dashboardGroupDefinitions).map(key => ({ key, label: dashboardGroupDimensionLabels[key], value: { nodes: 0 } })), dashboardGroupDimension);
      createSelect('left', currentOptions, dashboardGroupLeft, dashboardGroupRight);
      createSelect('right', currentOptions, dashboardGroupRight, dashboardGroupLeft);
      const swap = create('button', text('交换组 A / B', 'Swap groups A / B'), 'btn btn-ghost btn-sm');
      swap.type = 'button'; swap.dataset.dashboardGroupComparison = 'swap';
      controlRefs.swap = swap;
      swap.addEventListener('click', () => {
        [dashboardGroupLeft, dashboardGroupRight] = [dashboardGroupRight, dashboardGroupLeft];
        renderControls('swap'); renderTable();
        controlRefs.swap?.focus?.({ preventScroll: true });
      });
      controls.appendChild(swap);
      dashboardGroupControls = new Map(Object.entries(controlRefs));
      if (focusKey) controlRefs[focusKey]?.focus?.({ preventScroll: true });
    };
    renderControls();
    section.append(controls, status, resultHost);
    renderTable();
    return section;
  }

  function metric(title, value, note, tone = '') {
    const card = create('article', undefined, 'panel-dashboard-v2-metric ' + (tone ? 'is-' + tone : ''));
    card.append(create('h3', title), create('strong', value), create('p', note));
    return card;
  }

  function renderChart(data) {
    const section = create('section', undefined, 'panel-dashboard-v2-chart');
    section.appendChild(create('h3', text('节点质量分布', 'Node quality distribution')));
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 560 180'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', text('节点质量分布柱图；完整数量见文字列表', 'Node quality distribution chart; complete counts follow in text'));
    const maximum = Math.max(1, ...grades.map(grade => data.distribution[grade]));
    grades.forEach((grade, index) => {
      const count = data.distribution[grade], x = 20 + index * 108, height = count / maximum * 105;
      const bar = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      bar.setAttribute('x', String(x)); bar.setAttribute('y', String(130 - height)); bar.setAttribute('width', '64'); bar.setAttribute('height', String(height)); bar.setAttribute('class', 'panel-dashboard-v2-bar panel-dashboard-v2-' + grade);
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title'); title.textContent = label(gradeLabels[grade]) + ': ' + count; bar.appendChild(title); svg.appendChild(bar);
      const caption = document.createElementNS('http://www.w3.org/2000/svg', 'text'); caption.setAttribute('x', String(x + 32)); caption.setAttribute('y', '151'); caption.setAttribute('text-anchor', 'middle'); caption.textContent = label(gradeLabels[grade]); svg.appendChild(caption);
      const share = data.total ? percentage(count, data.total) : '—';
      const number = document.createElementNS('http://www.w3.org/2000/svg', 'text'); number.setAttribute('x', String(x + 32)); number.setAttribute('y', String(Math.max(14, 123 - height))); number.setAttribute('text-anchor', 'middle'); number.textContent = String(count); svg.appendChild(number);
      const proportion = document.createElementNS('http://www.w3.org/2000/svg', 'text'); proportion.setAttribute('x', String(x + 32)); proportion.setAttribute('y', '169'); proportion.setAttribute('text-anchor', 'middle'); proportion.textContent = share; svg.appendChild(proportion);
    });
    section.appendChild(svg);
    const list = create('ul', undefined, 'panel-dashboard-v2-legend');
    for (const grade of grades) {
      const count = data.distribution[grade], share = data.total ? percentage(count, data.total) : text('无节点', 'No nodes');
      list.appendChild(create('li', label(gradeLabels[grade]) + ': ' + count + ' / ' + data.total + ' · ' + share));
    }
    section.appendChild(create('p', text('占比按当前已加载节点计算；待评估节点保留在分母中。', 'Shares use currently loaded nodes as the denominator; unrated nodes remain included.')));
    section.appendChild(list);
    return section;
  }

  function evidenceSourceLabel(source) {
    if (!source) return text('全部来源类型', 'All source types');
    return label(Object.hasOwn(origins, source) ? origins[source] : ['其他来源', 'Other']);
  }
  function evidenceSourceKey(data, source) {
    return source && data.origins.some(item => item.key === source) ? source : '';
  }
  function evidenceSeries(data, source) {
    return source ? data.recentTrendBySource?.[source] || [] : data.recentTrend;
  }
  function evidenceNodeCount(data, source) {
    if (!source) return data.total;
    return data.origins.find(item => item.key === source)?.count || 0;
  }
  function summarizeEvidence(data, source) {
    const series = evidenceSeries(data, source);
    const partial = series.at(-1) || { samples: 0, failures: 0 };
    const complete = series.slice(0, -1);
    const samples = series.reduce((total, day) => total + day.samples, 0);
    const failures = series.reduce((total, day) => total + day.failures, 0);
    return {
      days: series.length,
      completeDays: complete.filter(day => day.samples > 0).length,
      sampledDays: series.filter(day => day.samples > 0).length,
      samples,
      failures,
      partialSamples: partial.samples,
      partialFailures: partial.failures,
      failureRate: samples ? Math.round(failures / samples * 1000) / 10 : null,
    };
  }
  function evidenceDayText(day, total) {
    if (!day.samples) return text('无有效 TCP 样本', 'No valid TCP samples');
    return text(
      `${day.failures} / ${day.samples} 次失败 · ${percentage(day.failures, day.samples)} · ${day.measuredNodes} / ${total} 个节点有样本`,
      `${day.failures} / ${day.samples} failures · ${percentage(day.failures, day.samples)} · ${day.measuredNodes} / ${total} nodes sampled`
    );
  }

  function evidenceMatrixCell(day, nodeCount) {
    if (!day?.samples) return text('无样本', 'No samples');
    const coverage = nodeCount ? `${day.measuredNodes} / ${nodeCount}` : text('未知覆盖', 'Unknown coverage');
    return `${coverage} · ${percentage(day.failures, day.samples)} · ${day.samples} ${text('个样本', 'samples')}`;
  }

  function renderEvidenceSourceMatrix(data, sourceSelect, selectSource) {
    const section = create('section', undefined, 'panel-dashboard-v2-evidence-source-matrix');
    const title = create('h4', text('来源类型 × 完整日覆盖', 'Source type × complete-day coverage'));
    title.id = 'panel-dashboard-v2-evidence-source-matrix-title';
    section.setAttribute('aria-labelledby', title.id);
    section.appendChild(title);
    section.appendChild(create('p', text(
      '按节点当前来源类型归组，不代表历史探测时的来源；每格依次显示有样本节点 / 已加载节点、失败占比与样本数。缺测保留为无样本，不当作零失败。',
      'Groups by each node’s current source category, not the source at probe time. Cells show sampled / loaded nodes, failure share and sample count. Missing evidence stays “No samples”, not zero failures.'
    ), 'panel-dashboard-v2-evidence-source-note'));

    const completeDays = data.recentTrend.slice(0, -1);
    const host = create('div', undefined, 'panel-dashboard-v2-evidence-source-table-host');
    const table = create('table', undefined, 'panel-dashboard-v2-evidence-source-table');
    const caption = create('caption', text('仅显示最近六个已结束 UTC 日；选择一行可筛选趋势与对比。', 'Shows only the last six completed UTC days; choose a row to filter the trend and comparison.'));
    table.appendChild(caption);
    const head = create('thead');
    const header = create('tr');
    const sourceHeader = create('th', text('来源类型', 'Source type'));
    sourceHeader.setAttribute('scope', 'col');
    const countHeader = create('th', text('已加载节点', 'Loaded nodes'));
    countHeader.setAttribute('scope', 'col');
    header.append(sourceHeader, countHeader);
    for (const day of completeDays) {
      const dayHeader = create('th', day.day);
      dayHeader.setAttribute('scope', 'col');
      header.appendChild(dayHeader);
    }
    head.appendChild(header);
    table.appendChild(head);

    const body = create('tbody');
    const groups = [{ key: '', count: data.total, series: data.recentTrend }, ...data.origins.map(origin => ({
      key: origin.key,
      count: origin.count,
      series: data.recentTrendBySource?.[origin.key] || [],
    }))];
    const sourceButtons = [];
    const updateSelection = () => {
      const selected = evidenceSourceKey(data, sourceSelect.value || '');
      for (const button of sourceButtons) button.setAttribute('aria-pressed', String(button.dataset.dashboardEvidenceSource === selected));
    };
    for (const group of groups) {
      const row = create('tr');
      const labelCell = create('th');
      labelCell.setAttribute('scope', 'row');
      const select = create('button', evidenceSourceLabel(group.key), 'panel-dashboard-v2-evidence-source-select');
      select.type = 'button';
      select.dataset.dashboardEvidenceSource = group.key;
      select.setAttribute('aria-pressed', 'false');
      select.addEventListener('click', () => {
        sourceSelect.value = group.key;
        selectSource(group.key);
      });
      sourceButtons.push(select);
      labelCell.appendChild(select);
      const countCell = create('td', group.count ? String(group.count) : text('无节点', 'No nodes'));
      row.append(labelCell, countCell);
      for (const day of completeDays) {
        const scopedDay = group.series.find(item => item.day === day.day);
        const cell = create('td', evidenceMatrixCell(scopedDay, group.count));
        if (scopedDay?.samples) {
          cell.setAttribute('aria-label', text(
            `${evidenceSourceLabel(group.key)}，${day.day}：${scopedDay.measuredNodes} / ${group.count} 个节点有样本，失败占比 ${percentage(scopedDay.failures, scopedDay.samples)}，${scopedDay.samples} 个样本`,
            `${evidenceSourceLabel(group.key)}, ${day.day}: ${scopedDay.measuredNodes} / ${group.count} nodes sampled, ${percentage(scopedDay.failures, scopedDay.samples)} failure share, ${scopedDay.samples} samples`
          ));
        } else {
          cell.setAttribute('aria-label', text(
            `${evidenceSourceLabel(group.key)}，${day.day}：无有效样本`,
            `${evidenceSourceLabel(group.key)}, ${day.day}: no valid samples`
          ));
        }
        row.appendChild(cell);
      }
      body.appendChild(row);
    }
    table.appendChild(body);
    host.appendChild(table);
    section.appendChild(host);
    updateSelection();
    return { section, updateSelection };
  }

  function renderEvidenceComparison(data, sourceSelect) {
    const completeDays = data.recentTrend.slice(0, -1).map(day => day.day);
    const ownerEpoch = dependencies.epoch?.();
    const currentSource = () => evidenceSourceKey(data, sourceSelect.value || '');
    const findDay = day => evidenceSeries(data, currentSource()).find(item => item.day === day);
    const currentNodeCount = () => evidenceNodeCount(data, currentSource());
    const section = create('section', undefined, 'panel-dashboard-v2-evidence-comparison');
    const title = create('h4', text('完整 UTC 日对比', 'Compare complete UTC days'));
    title.id = 'panel-dashboard-v2-evidence-comparison-title';
    section.setAttribute('aria-labelledby', title.id);
    section.appendChild(title);
    section.appendChild(create('p', text(
      '选择两个已结束日期；可按来源类型缩小范围。对比使用当前类型节点末尾 14 条历史中的有效 TCP 样本，不补零、不推断原因。',
      'Choose two completed days and optionally scope them by source type. Comparison uses valid TCP samples in the last 14 history entries of currently loaded nodes in that type; missing evidence is not filled with zero and does not imply cause.'
    )));

    const controls = create('div', undefined, 'panel-dashboard-v2-evidence-comparison-controls');
    const createDaySelect = (kind, caption, englishCaption) => {
      const field = create('label');
      field.appendChild(create('span', text(caption, englishCaption)));
      const select = create('select');
      select.dataset.dashboardEvidenceCompare = kind;
      select.setAttribute('aria-label', text(caption, englishCaption));
      for (const day of completeDays) {
        const option = create('option');
        option.value = day;
        select.appendChild(option);
      }
      field.appendChild(select);
      controls.appendChild(field);
      return select;
    };
    const baseline = createDaySelect('baseline', '基准日', 'Baseline day');
    const target = createDaySelect('target', '目标日', 'Comparison day');
    baseline.value = completeDays.at(-2) || completeDays[0] || '';
    target.value = completeDays.at(-1) || completeDays[0] || '';
    section.appendChild(controls);

    const status = create('p', undefined, 'panel-dashboard-v2-evidence-comparison-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('aria-atomic', 'true');
    section.appendChild(status);
    const actions = create('div', undefined, 'panel-dashboard-v2-evidence-comparison-actions');
    const exportJson = create('button', text('下载 JSON 对比', 'Download JSON comparison'), 'btn btn-ghost btn-sm');
    exportJson.type = 'button';
    exportJson.dataset.dashboardEvidenceExport = 'json';
    const exportCsv = create('button', text('下载 CSV 对比', 'Download CSV comparison'), 'btn btn-ghost btn-sm');
    exportCsv.type = 'button';
    exportCsv.dataset.dashboardEvidenceExport = 'csv';
    actions.append(exportJson, exportCsv);
    section.appendChild(actions);
    const tableHost = create('div', undefined, 'panel-dashboard-v2-evidence-comparison-table-host');
    section.appendChild(tableHost);

    const exportComparison = format => {
      const before = findDay(baseline.value);
      const after = findDay(target.value);
      if (dependencies.authorized?.() !== true || (ownerEpoch !== undefined && dependencies.epoch?.() !== ownerEpoch)) {
        status.textContent = text('登录状态已变化；未生成报告。', 'Authorization changed; no report was created.');
        return false;
      }
      if (!before || !after || before.day === after.day) {
        status.textContent = text('请选择两个不同的完整 UTC 日后再导出。', 'Choose two different complete UTC days before exporting.');
        return false;
      }
      const daily = day => ({
        day_utc: day.day,
        source_type: currentSource() || 'all',
        sample_status: day.samples ? 'sampled' : 'no_samples',
        samples: day.samples,
        failures: day.samples ? day.failures : null,
        failure_rate_percent: day.samples ? Math.round(day.failures / day.samples * 1000) / 10 : null,
        measured_nodes: day.samples ? day.measuredNodes : null,
        loaded_node_count: currentNodeCount(),
        node_coverage_percent: day.samples && currentNodeCount() ? Math.round(day.measuredNodes / currentNodeCount() * 1000) / 10 : null,
        nodes_with_1_to_2_samples: day.samples ? day.sparseNodes : null,
        nodes_with_3_to_5_samples: day.samples ? day.steadyNodes : null,
        nodes_with_6_or_more_samples: day.samples ? day.denseNodes : null,
        maximum_samples_per_node: day.samples ? day.maxSamplesPerNode : null,
        mean_samples_per_measured_node: day.samples ? day.meanSamplesPerNode : null,
        median_samples_per_measured_node: day.samples ? day.medianSamplesPerNode : null,
      });
      const delta = before.samples && after.samples ? {
        samples: after.samples - before.samples,
        failures: after.failures - before.failures,
        failure_rate_percentage_points: Math.round((after.failures / after.samples - before.failures / before.samples) * 1000) / 10,
        measured_nodes: after.measuredNodes - before.measuredNodes,
        node_coverage_percentage_points: currentNodeCount()
          ? Math.round((after.measuredNodes - before.measuredNodes) / currentNodeCount() * 1000) / 10
          : null,
        nodes_with_1_to_2_samples: after.sparseNodes - before.sparseNodes,
        nodes_with_3_to_5_samples: after.steadyNodes - before.steadyNodes,
        nodes_with_6_or_more_samples: after.denseNodes - before.denseNodes,
        maximum_samples_per_node: after.maxSamplesPerNode - before.maxSamplesPerNode,
        mean_samples_per_measured_node: Math.round((after.meanSamplesPerNode - before.meanSamplesPerNode) * 10) / 10,
        median_samples_per_measured_node: Math.round((after.medianSamplesPerNode - before.medianSamplesPerNode) * 10) / 10,
      } : null;
      const report = {
        schema: 'subhub.dashboard-evidence-comparison.v2',
        version: 2,
        exported_at_utc: new Date().toISOString(),
        scope: 'current loaded nodes by current source category; last 14 history entries per node; valid TCP samples only; no node, original source, or account identifiers',
        source_type: currentSource() || 'all',
        comparison: { baseline: daily(before), target: daily(after), delta_target_minus_baseline: delta },
      };
      const csvRows = [
        ['metric', 'baseline', 'target', 'target_minus_baseline'],
        ['day_utc', before.day, after.day, ''],
        ['sample_status', daily(before).sample_status, daily(after).sample_status, ''],
        ['samples', before.samples, after.samples, delta?.samples],
        ['source_type', currentSource() || 'all', currentSource() || 'all', ''],
        ['failures', before.samples ? before.failures : null, after.samples ? after.failures : null, delta?.failures],
        ['failure_rate_percent', daily(before).failure_rate_percent, daily(after).failure_rate_percent, delta?.failure_rate_percentage_points],
        ['measured_nodes', daily(before).measured_nodes, daily(after).measured_nodes, delta?.measured_nodes],
        ['loaded_node_count', currentNodeCount(), currentNodeCount(), 0],
        ['node_coverage_percent', daily(before).node_coverage_percent,
          daily(after).node_coverage_percent, delta?.node_coverage_percentage_points],
        ['nodes_with_1_to_2_samples', daily(before).nodes_with_1_to_2_samples, daily(after).nodes_with_1_to_2_samples, delta?.nodes_with_1_to_2_samples],
        ['nodes_with_3_to_5_samples', daily(before).nodes_with_3_to_5_samples, daily(after).nodes_with_3_to_5_samples, delta?.nodes_with_3_to_5_samples],
        ['nodes_with_6_or_more_samples', daily(before).nodes_with_6_or_more_samples, daily(after).nodes_with_6_or_more_samples, delta?.nodes_with_6_or_more_samples],
        ['maximum_samples_per_node', daily(before).maximum_samples_per_node, daily(after).maximum_samples_per_node, delta?.maximum_samples_per_node],
        ['mean_samples_per_measured_node', daily(before).mean_samples_per_measured_node, daily(after).mean_samples_per_measured_node,
          delta?.mean_samples_per_measured_node],
        ['median_samples_per_measured_node', daily(before).median_samples_per_measured_node, daily(after).median_samples_per_measured_node,
          delta?.median_samples_per_measured_node],
      ];
      const csvCell = value => {
        const raw = String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]/g, ' ');
        const sanitized = typeof value === 'string' ? raw.replace(/^[=+\-@]/, "'$&") : raw;
        return '"' + sanitized.replaceAll('"', '""') + '"';
      };
      const content = format === 'json'
        ? JSON.stringify(report, null, 2)
        : csvRows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
      let url = '';
      let link = null;
      try {
        if (typeof globalThis.Blob !== 'function' || typeof globalThis.URL?.createObjectURL !== 'function') throw new Error('download unavailable');
        url = globalThis.URL.createObjectURL(new globalThis.Blob([content], {
          type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
        }));
        if (!url) throw new Error('download unavailable');
        link = create('a');
        link.href = url;
        link.download = `subhub-dashboard-evidence-${before.day}-${after.day}.${format}`;
        link.click?.();
        status.textContent = text(
          `已发起 ${format.toUpperCase()} 对比下载；文件只含汇总样本与节点覆盖，不含节点或账号标识。`,
          `${format.toUpperCase()} comparison download started; it contains only aggregate samples and node coverage, not node or account identifiers.`
        );
        return true;
      } catch {
        status.textContent = text('浏览器下载不可用；没有生成对比文件。', 'Browser download is unavailable; no comparison file was created.');
        return false;
      } finally {
        link?.remove?.();
        if (url && typeof globalThis.URL?.revokeObjectURL === 'function') globalThis.setTimeout?.(() => globalThis.URL.revokeObjectURL(url), 0);
      }
    };

    const renderComparison = () => {
      const before = findDay(baseline.value);
      const after = findDay(target.value);
      tableHost.replaceChildren();
      if (!before || !after) {
        status.textContent = text('日期选择已过期；请重新选择完整 UTC 日。', 'The selected day is no longer available; choose complete UTC days again.');
        exportJson.disabled = exportCsv.disabled = true;
        return;
      }
      exportJson.disabled = exportCsv.disabled = before.day === after.day || dependencies.authorized?.() !== true;
      if (before.day === after.day) {
        status.textContent = text('请选择两个不同的完整 UTC 日。', 'Choose two different complete UTC days.');
      } else if (!before.samples || !after.samples) {
        const missing = [!before.samples ? before.day : '', !after.samples ? after.day : ''].filter(Boolean).join('、');
        status.textContent = text(
          `${missing} 没有有效样本；缺测不按 0 计算，因此不展示失败率变化。`,
          `${missing} has no valid samples. Missing evidence is not treated as zero, so no failure-rate change is calculated.`
        );
      } else {
        const beforeRate = before.failures / before.samples * 100;
        const afterRate = after.failures / after.samples * 100;
        const change = Math.round((afterRate - beforeRate) * 10) / 10;
        const changeText = (change > 0 ? '+' : '') + change.toFixed(1) + text(' 个百分点', ' percentage points');
        status.textContent = text(
          `失败比例变化：${changeText}（${before.day} → ${after.day}）。样本数不同会影响解读；这不是 SLA 或故障归因。`,
          `Failure-share change: ${changeText} (${before.day} → ${after.day}). Different sample counts affect interpretation; this is not an SLA or fault attribution.`
        );
      }

      const table = create('table', undefined, 'panel-dashboard-v2-evidence-comparison-table');
      table.appendChild(create('caption', text('完整 UTC 日样本与节点覆盖对照', 'Complete UTC day sample and node coverage comparison')));
      const head = create('thead');
      const header = create('tr');
      const metricHeader = create('th', text('指标', 'Metric'));
      metricHeader.setAttribute('scope', 'col');
      const beforeHeader = create('th', before.day); beforeHeader.setAttribute('scope', 'col');
      const afterHeader = create('th', after.day); afterHeader.setAttribute('scope', 'col');
      const deltaHeader = create('th', text('差值（目标−基准）', 'Change (target − baseline)'));
      deltaHeader.setAttribute('scope', 'col');
      header.append(metricHeader, beforeHeader, afterHeader, deltaHeader);
      head.appendChild(header);
      table.appendChild(head);
      const body = create('tbody');
      const density = day => day.samples
        ? text(`1–2 次: ${day.sparseNodes} · 3–5 次: ${day.steadyNodes} · 6 次以上: ${day.denseNodes}`,
          `1–2: ${day.sparseNodes} · 3–5: ${day.steadyNodes} · 6+: ${day.denseNodes}`)
        : text('无样本', 'No samples');
      const signed = value => (value > 0 ? '+' : '') + String(value);
      const numericDelta = (beforeValue, afterValue, suffix = '') => before.samples && after.samples
        ? signed(afterValue - beforeValue) + suffix
        : text('不可比较', 'Not comparable');
      const rateDelta = before.samples && after.samples
        ? signed(Math.round((after.failures / after.samples - before.failures / before.samples) * 1000) / 10) + text(' 个百分点', ' pp')
        : text('不可比较', 'Not comparable');
      const densityDelta = before.samples && after.samples
        ? text(`1–2 次 ${signed(after.sparseNodes - before.sparseNodes)} · 3–5 次 ${signed(after.steadyNodes - before.steadyNodes)} · 6 次以上 ${signed(after.denseNodes - before.denseNodes)}`,
          `1–2 ${signed(after.sparseNodes - before.sparseNodes)} · 3–5 ${signed(after.steadyNodes - before.steadyNodes)} · 6+ ${signed(after.denseNodes - before.denseNodes)}`)
        : text('不可比较', 'Not comparable');
      const rows = [
        [text('失败与样本', 'Failures / samples'), evidenceDayText(before, currentNodeCount()), evidenceDayText(after, currentNodeCount()), numericDelta(before.samples, after.samples)],
        [text('失败比例', 'Failure share'), before.samples ? percentage(before.failures, before.samples) : text('未知', 'Unknown'), after.samples ? percentage(after.failures, after.samples) : text('未知', 'Unknown'), rateDelta],
        [text('有样本节点', 'Nodes with samples'), before.samples && currentNodeCount() ? `${before.measuredNodes} / ${currentNodeCount()}` : text('未知', 'Unknown'), after.samples && currentNodeCount() ? `${after.measuredNodes} / ${currentNodeCount()}` : text('未知', 'Unknown'), numericDelta(before.measuredNodes, after.measuredNodes)],
        [text('按节点样本密度', 'Per-node sample density'), density(before), density(after), densityDelta],
        [text('单节点最多样本', 'Most samples for one node'), before.samples ? String(before.maxSamplesPerNode) : text('未知', 'Unknown'), after.samples ? String(after.maxSamplesPerNode) : text('未知', 'Unknown'), numericDelta(before.maxSamplesPerNode, after.maxSamplesPerNode)],
        [text('每个有样本节点的均值 / 中位数', 'Mean / median samples per measured node'),
          before.samples ? `${before.meanSamplesPerNode} / ${before.medianSamplesPerNode}` : text('未知', 'Unknown'),
          after.samples ? `${after.meanSamplesPerNode} / ${after.medianSamplesPerNode}` : text('未知', 'Unknown'),
          before.samples && after.samples
            ? `${signed(Math.round((after.meanSamplesPerNode - before.meanSamplesPerNode) * 10) / 10)} / ${signed(Math.round((after.medianSamplesPerNode - before.medianSamplesPerNode) * 10) / 10)}`
            : text('不可比较', 'Not comparable')],
      ];
      for (const values of rows) {
        const row = create('tr');
        const rowHeader = create('th', values[0]); rowHeader.setAttribute('scope', 'row');
        row.append(rowHeader, create('td', values[1]), create('td', values[2]), create('td', values[3]));
        body.appendChild(row);
      }
      table.appendChild(body);
      tableHost.appendChild(table);
    };
    baseline.addEventListener('change', renderComparison);
    target.addEventListener('change', renderComparison);
    exportJson.addEventListener('click', () => exportComparison('json'));
    exportCsv.addEventListener('click', () => exportComparison('csv'));
    const refreshSource = () => {
      const series = evidenceSeries(data, currentSource());
      for (const select of [baseline, target]) {
        for (const option of select.children) {
          const day = series.find(item => item.day === option.value);
          if (day) option.textContent = `${day.day} · ${day.samples
            ? text(day.samples + ' 个样本', day.samples + ' samples')
            : text('无样本', 'no samples')}`;
        }
      }
      const sourceCaption = currentSource() ? ` · ${evidenceSourceLabel(currentSource())}` : '';
      title.textContent = text('完整 UTC 日对比', 'Compare complete UTC days') + sourceCaption;
      renderComparison();
    };
    refreshSource();
    return { section, refreshSource };
  }

  function renderEvidence(data, filtered = false) {
    const section = create('section', undefined, 'panel-dashboard-v2-details');
    section.appendChild(create('h3', text('最近 7 个 UTC 日的测活证据', 'Probe evidence over the last 7 UTC days')));
    if (!data.recentEvidence.samples) {
      section.append(
        create('p', text(
          '所选窗口内没有有效测活样本。仅检查每节点末尾 14 条 TCP 历史，排除 DNS、UDP、平台跳过及未来记录；未知不按零失败计算。',
          'No valid probe samples in the selected window. Checks only the last 14 TCP history entries per node, excluding DNS, UDP, platform skips and future records; missing evidence is not zero failures.'
        ), 'panel-dashboard-v2-evidence-summary'),
        create('p', text('最近完整 UTC 日 ', 'Latest complete UTC day ') + data.latestCompleteEvidence.day + text('：无有效样本。', ': no valid samples.'), 'panel-dashboard-v2-latest-complete'),
        renderDashboardGroupComparison(data, filtered)
      );
      return section;
    }
    section.appendChild(create('p', text(
      '每节点最多取末尾 14 条 TCP 历史；排除 DNS、UDP、平台跳过及未来记录。可按当前来源类型筛选；柱条为失败样本占比，非 SLA；今天尚未结束。',
      'Uses at most the last 14 TCP history entries per node; excludes DNS, UDP, platform skips and future records. Filter by current source category; bars show failed sample share, not SLA; today is incomplete.'
    )));

    const sourceControls = create('div', undefined, 'panel-dashboard-v2-trend-controls');
    const sourceLabel = create('label');
    sourceLabel.appendChild(create('span', text('来源范围', 'Source scope')));
    const sourceSelect = create('select');
    sourceSelect.dataset.dashboardEvidenceSourceSelect = 'true';
    sourceSelect.setAttribute('aria-label', text('筛选测活来源类型', 'Filter probe evidence by source type'));
    const allSources = create('option', evidenceSourceLabel(''));
    allSources.value = '';
    sourceSelect.appendChild(allSources);
    for (const source of data.origins) {
      const option = create('option', `${evidenceSourceLabel(source.key)} · ${source.count}`);
      option.value = source.key;
      sourceSelect.appendChild(option);
    }
    sourceLabel.appendChild(sourceSelect);
    sourceControls.appendChild(sourceLabel);
    section.appendChild(sourceControls);

    const summary = create('p', undefined, 'panel-dashboard-v2-evidence-summary');
    const latestSummary = create('p', undefined, 'panel-dashboard-v2-latest-complete');
    const peakSummary = create('p', undefined, 'panel-dashboard-v2-peak-summary');
    const scopeStatus = create('p', undefined, 'panel-dashboard-v2-evidence-scope-status');
    scopeStatus.setAttribute('role', 'status');
    scopeStatus.setAttribute('aria-live', 'polite');
    scopeStatus.setAttribute('aria-atomic', 'true');
    section.append(summary, latestSummary, peakSummary, scopeStatus);

    const controls = create('div', undefined, 'panel-dashboard-v2-trend-controls');
    const metricLabel = create('label', text('图表指标', 'Chart metric'));
    const metricSelect = create('select'); metricSelect.setAttribute('aria-label', text('选择趋势图指标', 'Choose trend chart metric'));
    [['failure', '失败比例', 'Failure rate'], ['samples', '样本数量', 'Sample count'], ['nodes', '节点覆盖', 'Node coverage']].forEach(([value, zh, en]) => {
      const option = create('option', label([zh, en])); option.value = value; metricSelect.appendChild(option);
    });
    metricLabel.appendChild(metricSelect); controls.appendChild(metricLabel);
    const hint = create('span', text('点击日期查看该日样本详情；可切换失败比例、样本数量或节点覆盖。', 'Select a day to inspect its sample details; switch between failure share, sample count or node coverage.'), 'panel-dashboard-v2-trend-hint'); controls.appendChild(hint);
    section.appendChild(controls);
    const list = create('ul', undefined, 'panel-dashboard-v2-trend');
    const renderTrendRows = (metric, source) => {
      const series = evidenceSeries(data, source);
      const nodeCount = evidenceNodeCount(data, source);
      list.replaceChildren();
      for (const [index, day] of series.entries()) {
        const item = create('li');
        item.dataset.dashboardEvidenceDay = day.day;
        const value = metric === 'samples'
          ? (day.samples ? Math.min(100, day.samples) : 0)
          : metric === 'nodes'
            ? (nodeCount ? day.measuredNodes / nodeCount * 100 : 0)
            : (day.samples ? day.failures / day.samples * 100 : 0);
        const labelValue = metric === 'samples'
          ? text(day.samples + ' 个样本', day.samples + ' samples')
          : metric === 'nodes'
            ? day.samples ? text(`${day.measuredNodes} / ${nodeCount} 个节点`, `${day.measuredNodes} / ${nodeCount} nodes`)
              : text('无样本', 'No samples')
            : day.samples ? day.failures + ' / ' + day.samples + ' · ' + percentage(day.failures, day.samples) : text('无样本', 'No samples');
        item.append(create('span', day.day), create('strong', labelValue));
        const track = create('div', undefined, 'panel-dashboard-v2-track');
        track.setAttribute('aria-hidden', 'true');
        const bar = create('div', undefined, 'panel-dashboard-v2-failure');
        bar.style.width = value + '%';
        track.appendChild(bar);
        item.appendChild(track);

        const detail = create('div', undefined, 'panel-dashboard-v2-trend-detail');
        detail.id = 'panel-dashboard-v2-trend-detail-' + index;
        detail.hidden = true;
        detail.appendChild(create('p', day.samples
          ? text('失败 ' + day.failures + ' 次，共 ' + day.samples + ' 次有效 TCP 样本。', day.failures + ' failures across ' + day.samples + ' valid TCP samples.')
          : text('该日没有有效 TCP 样本；不能解释为零失败。', 'No valid TCP samples; this is not zero failures.')));
        detail.appendChild(create('p', day.samples
          ? text(`有样本节点 ${day.measuredNodes} / ${nodeCount}；每节点样本 1–2 次：${day.sparseNodes}，3–5 次：${day.steadyNodes}，6 次以上：${day.denseNodes}；单节点最多 ${day.maxSamplesPerNode} 次；有样本节点均值 / 中位数 ${day.meanSamplesPerNode} / ${day.medianSamplesPerNode}。`,
            `${day.measuredNodes} / ${nodeCount} loaded nodes sampled; per-node samples 1–2: ${day.sparseNodes}, 3–5: ${day.steadyNodes}, 6+: ${day.denseNodes}; maximum ${day.maxSamplesPerNode}; mean / median ${day.meanSamplesPerNode} / ${day.medianSamplesPerNode} per measured node.`)
          : text(`已加载 ${nodeCount} 个节点中没有节点有有效样本。`, `No loaded nodes had valid samples out of ${nodeCount}.`)));
        detail.appendChild(create('p', text('按每个节点末尾最多 14 条记录统计；样本密度用于描述覆盖，不是可靠性等级。', 'Uses up to the last 14 entries per node. Sample density describes coverage, not a reliability grade.')));
        const toggle = create('button', text('查看详情', 'View details'), 'btn btn-ghost btn-sm');
        toggle.type = 'button';
        toggle.setAttribute('aria-expanded', 'false');
        toggle.setAttribute('aria-controls', detail.id);
        toggle.addEventListener('click', () => {
          detail.hidden = !detail.hidden;
          toggle.setAttribute('aria-expanded', String(!detail.hidden));
          toggle.textContent = detail.hidden ? text('查看详情', 'View details') : text('收起详情', 'Hide details');
        });
        item.setAttribute('aria-label', day.day + ' ' + labelValue);
        item.append(toggle, detail);
        list.appendChild(item);
      }
    };
    const matrix = renderEvidenceSourceMatrix(data, sourceSelect, source => {
      sourceSelect.value = source;
      updateSourceView();
    });
    section.appendChild(matrix.section);
    section.appendChild(list);

    let comparison = null;
    const updateSourceView = () => {
      const source = evidenceSourceKey(data, sourceSelect.value || '');
      const series = evidenceSeries(data, source);
      const evidence = summarizeEvidence(data, source);
      const nodeCount = evidenceNodeCount(data, source);
      const sourceCaption = source ? ` · ${evidenceSourceLabel(source)}` : '';
      summary.textContent = text(
        `${evidenceSourceLabel(source)}：完整 UTC 日有样本：${evidence.completeDays} / ${Math.max(0, evidence.days - 1)} · 7 日有效样本：${evidence.samples} · 失败：${evidence.failures} · 今日部分日：${evidence.partialSamples} 个样本（失败 ${evidence.partialFailures}） · 已加载节点：${nodeCount}`,
        `${evidenceSourceLabel(source)}: completed UTC days sampled ${evidence.completeDays} / ${Math.max(0, evidence.days - 1)} · valid samples in 7 days ${evidence.samples} · failures ${evidence.failures} · today partial ${evidence.partialSamples} samples (${evidence.partialFailures} failures) · ${nodeCount} loaded nodes`
      );
      const latest = series.at(-2);
      latestSummary.textContent = !latest || !latest.samples
        ? text('最近完整 UTC 日 ', 'Latest complete UTC day ') + (latest?.day || '') + text('：无有效样本。', ': no valid samples.')
        : text('最近完整 UTC 日 ', 'Latest complete UTC day ') + latest.day + text('：', ': ') + latest.failures + ' / ' + latest.samples + text(' 次失败 · ', ' failures · ') + percentage(latest.failures, latest.samples) + text('。', '.');
      const observed = series.filter(day => day.samples > 0);
      const peak = observed.length ? observed.reduce((highest, day) => day.failures / day.samples > highest.failures / highest.samples ? day : highest) : null;
      peakSummary.textContent = !peak
        ? source ? text('所选来源类型在窗口内没有有效测活样本。', 'No valid probe samples for this source type in the selected window.')
          : text('所选窗口内没有有效测活样本。', 'No valid probe samples in the selected window.')
        : evidence.failures === 0
          ? source ? text('所选来源类型的有样本日期均未记录失败。', 'No failures were recorded on sampled days for this source type.')
            : text('有样本日期均未记录失败。', 'No failures were recorded on sampled days.')
          : text('样本日失败比例最高', 'Highest sampled-day failure share') + sourceCaption + '：' + peak.day + ' · ' + peak.failures + ' / ' + peak.samples + ' · ' + percentage(peak.failures, peak.samples) + text('；样本有限，不代表 SLA。', '. Limited samples, not an SLA.');
      scopeStatus.textContent = text(
        `当前范围：${evidenceSourceLabel(source)}，${nodeCount} 个已加载节点。来源类别取当前节点记录；不会推断历史样本的来源。`,
        `Current scope: ${evidenceSourceLabel(source)}, ${nodeCount} loaded nodes. Categories come from current node records; historical probe source is not inferred.`
      );
      matrix.updateSelection();
      renderTrendRows(metricSelect.value || 'failure', source);
      comparison?.refreshSource();
    };
    sourceSelect.addEventListener('change', updateSourceView);
    metricSelect.addEventListener('change', updateSourceView);
    comparison = renderEvidenceComparison(data, sourceSelect);
    section.appendChild(comparison.section);
    section.appendChild(renderDashboardGroupComparison(data, filtered));
    updateSourceView();
    return section;
  }

  function renderAttention(data) {
    const section = create('section', undefined, 'panel-dashboard-v2-details');
    section.appendChild(create('h3', text('优先关注', 'Needs attention')));
    const list = create('ul');
    if (data.dead) list.appendChild(create('li', text(data.dead + ' 个节点最近测活失败：在节点列表按失效状态筛选，检查后再手动复测。', data.dead + ' nodes failed their latest probe: filter unavailable nodes in the list, review them and retest manually.')));
    if (data.stale) list.appendChild(create('li', text(data.stale + ' 个节点测活证据陈旧或缺失：按评分筛选后查看扣分解释，再决定是否更新证据。', data.stale + ' nodes have stale or missing probe evidence: filter by quality and review deductions before deciding to refresh evidence.')));
    if (data.sourceStale) list.appendChild(create('li', text(data.sourceStale + ' 个来源缺少 7 天内同步证据：在来源列表核对同步状态与出站策略。', data.sourceStale + ' sources lack sync evidence within 7 days: review source sync status and outbound policy.')));
    if (data.quotaExhausted) list.appendChild(create('li', text('快照显示配额已用尽的来源数为 ' + data.quotaExhausted + '。请在导入页核对流量更新时间。', 'Sources with exhausted quota in the snapshot: ' + data.quotaExhausted + '. Check traffic update times on the Import page.')));
    if (!list.children.length) list.appendChild(create('li', text('当前快照未发现上述问题；不代表客户端连通性或带宽保证。', 'This snapshot shows none of these issues; it does not guarantee client connectivity or bandwidth.')));
    section.appendChild(list);
    return section;
  }

  function render(data, filtered = false) {
    if (!content) return;
    renderAggregateSnapshotPanel(data, filtered);
    if (keyboardReorder) cancelKeyboardReorder();
    const activeElement = document.activeElement;
    const activeWidget = [...content.children].find(widget => widget.contains?.(activeElement));
    const focusedGroupControl = activeWidget && activeElement?.dataset?.dashboardGroupComparison;
    const focusedAction = activeWidget && activeElement?.dataset?.layoutMove
      ? 'move:' + activeElement.dataset.layoutMove
      : activeWidget && activeElement?.className?.includes?.('panel-dashboard-v2-drag') ? 'drag' : null;
    const focusedWidgetId = activeWidget?.dataset?.dashboardWidget;
    content.replaceChildren();
    content.setAttribute('aria-busy', 'false');
    if (!data.nodesLoaded) appendWidget('scope-nodes', ['节点范围', 'Node scope'], create('p', text('节点列表尚未加载。打开「节点」可重新读取。', 'Node list not loaded yet. Open Nodes to reload it.'), 'panel-dashboard-v2-scope'));
    else if (filtered) appendWidget('scope-nodes', ['节点范围', 'Node scope'], create('p', data.total ? text(
      '仅汇总筛选后的节点。搜索、状态和地区影响汇总，协议、来源和评分只影响节点列表。',
      'Filtered nodes only. Search, status and region affect this summary. Protocol, source and quality only filter the node list.') : text(
      '没有符合筛选的节点。请在节点列表调整搜索、状态或地区。',
      'No nodes match. Adjust search, status or region in the node list.'), 'panel-dashboard-v2-scope'));
    if (!data.sourcesLoaded) appendWidget('scope-sources', ['来源范围', 'Source scope'], create('p', text('来源列表尚未加载。打开「导入」可重新读取。', 'Source list not loaded yet. Open Import to reload it.'), 'panel-dashboard-v2-scope'));
    if (!data.nodesLoaded && !data.sourcesLoaded) { applyWidgetOrder(); restoreWidgetFocus(focusedWidgetId, focusedAction, focusedGroupControl); return; }
    if (data.nodesLoaded && data.sourcesLoaded && !filtered && !data.total && !data.sources) {
      const empty = create('div', undefined, 'panel-dashboard-v2-empty');
      empty.append(create('h3', text('暂无面板数据', 'No dashboard data yet')), create('p', text('导入节点或加载来源后即可查看本地汇总。', 'Import nodes or load sources to see the local summary.')));
      appendWidget('empty', ['空状态', 'Empty state'], empty); applyWidgetOrder(); restoreWidgetFocus(focusedWidgetId, focusedAction, focusedGroupControl); return;
    }
    const metrics = create('div', undefined, 'panel-dashboard-v2-metrics');
    if (data.nodesLoaded) metrics.append(metric(text('节点总数', 'Nodes'), data.total, data.total ? text('当前已加载节点', 'Currently loaded nodes') : text('无节点', 'No nodes')));
    if (data.total) metrics.append(
      metric(text('可用率', 'Availability'), data.availability === null ? text('未知', 'Unknown') : percentage(data.alive, data.alive + data.dead), data.alive + text(' 存活 / ', ' alive / ') + (data.alive + data.dead) + text(' 个已测活 · ', ' probed · ') + data.unknown + text(' 个待检测', ' unprobed'), data.availability === null ? 'unknown' : data.alive * 10 >= (data.alive + data.dead) * 9 ? 'good' : 'warn'),
      metric(text('平均评分', 'Average score'), data.averageScore === null ? text('待评估', 'Unrated') : data.averageScore + ' / 100', data.scored + ' / ' + data.total + text(' 个当前汇总节点有评分', ' currently summarized nodes rated')),
      metric(text('7 日测活失败率', '7-day probe failure rate'), data.recentEvidence.failureRate === null ? text('无样本', 'No samples') : percentage(data.recentEvidence.failures, data.recentEvidence.samples), data.recentEvidence.failures + ' / ' + data.recentEvidence.samples + text(' 个有效 TCP 样本失败；非 SLA', ' valid TCP samples failed; not an SLA'), data.recentEvidence.failureRate === null ? 'unknown' : data.recentEvidence.failures ? 'warn' : 'good'),
      metric(text('测活陈旧/未知', 'Stale/unknown checks'), data.stale, text('评分检测到超过 24 小时或缺少可信时间', 'Scoring detects evidence older than 24 hours or missing a trusted timestamp'), data.stale ? 'warn' : 'good'));
    if (data.sourcesLoaded) {
      const coverage = data.quotaKnown + ' / ' + data.sources + text(' 个来源字段完整。', ' complete source snapshots. ');
      const limit = data.quotaKnown > 0 && data.remaining === null
        ? text('合计超出安全计算范围。', 'The total exceeds the safe numeric range.')
        : text('共用账户可能重复计数，实际可用量以供应商为准。此处不统计平台流量。', 'Shared accounts may be counted more than once. Check actual availability with the provider. Platform traffic is excluded.');
      metrics.append(metric(text('来源状态', 'Source status'), data.sources ? data.sourceFresh + ' / ' + data.sources : text('无来源', 'No sources'), text('7 天内有同步证据', 'with sync evidence in 7 days')),
        metric(text('供应商剩余配额快照合计', 'Remaining supplier quota snapshot total'), formatBytes(data.remaining), coverage + limit));
    }
    appendWidget('metrics', ['关键指标', 'Key metrics'], metrics);
    if (data.nodesTruncated || data.sourcesTruncated) appendWidget('limit', ['统计范围', 'Data scope'], create('p', text('仅汇总前 5,000 个节点与前 100 个来源；超出部分未计入。', 'Summarizes only the first 5,000 nodes and 100 sources; additional records are excluded.'), 'panel-dashboard-v2-limit'));
    if (data.dead || data.stale || data.sourceStale || data.quotaExhausted || (data.total && data.sourcesLoaded)) appendWidget('attention', ['优先关注', 'Needs attention'], renderAttention(data));
    appendWidget('generated', ['生成时间', 'Snapshot time'], create('p', text('统计范围限本页已加载的快照。生成时间 ', 'This summary covers data loaded on this page. Generated ') + data.generatedAt));
    if (!data.total) { applyWidgetOrder(); restoreWidgetFocus(focusedWidgetId, focusedAction, focusedGroupControl); return; }
    appendWidget('distribution', ['质量分布', 'Quality distribution'], renderChart(data));
    appendWidget('evidence', ['测活证据', 'Probe evidence'], renderEvidence(data, filtered));
    const details = create('section', undefined, 'panel-dashboard-v2-details'); details.appendChild(create('h3', text('来源构成', 'Source composition')));
    const sourceList = create('ul');
    for (const item of data.origins) {
      const share = data.total ? percentage(item.count, data.total) : text('无节点', 'No nodes');
      sourceList.appendChild(create('li', label(item.label) + ': ' + item.count + ' / ' + data.total + ' · ' + share));
    }
    details.appendChild(sourceList);
    appendWidget('origins', ['来源构成', 'Source composition'], details);
    applyWidgetOrder();
    restoreWidgetFocus(focusedWidgetId, focusedAction, focusedGroupControl);
  }

  function summaryText(data) {
    if (!data || typeof data !== 'object') return '';
    const nodes = data.nodesLoaded ? String(data.total) : text('未加载', 'not loaded');
    const sources = data.sourcesLoaded ? String(data.sources) : text('未加载', 'not loaded');
    const availability = data.availability === null || data.availability === undefined
      ? text('未知', 'unknown') : percentage(data.alive, data.alive + data.dead);
    const failure = data.recentEvidence?.failureRate === null || data.recentEvidence?.failureRate === undefined
      ? text('无样本', 'no samples') : percentage(data.recentEvidence.failures, data.recentEvidence.samples);
    return text(
      `SubHub 面板摘要\n节点：${nodes}\n来源：${sources}\n可用率：${availability}\n7 日测活失败率：${failure}\n生成时间：${data.generatedAt}`,
      `SubHub dashboard summary\nNodes: ${nodes}\nSources: ${sources}\nAvailability: ${availability}\n7-day probe failure rate: ${failure}\nGenerated: ${data.generatedAt}`
    );
  }

  async function copySummary() {
    if (!copyButton || dependencies.authorized?.() !== true) return false;
    const target = copyButton, mounted = root, owner = dependencies.epoch?.(), request = ++summaryCopyRevision;
    const current = () => request === summaryCopyRevision && root === mounted && target === copyButton && dependencies.authorized?.() === true && owner === dependencies.epoch?.();
    const restoreFocus = document.activeElement === target;
    const data = analyze(dependencies.getNodes?.(), dependencies.getSubs?.());
    const value = summaryText(data);
    let copied = false;
    try {
      if (globalThis.navigator?.clipboard?.writeText) {
        await globalThis.navigator.clipboard.writeText(value);
        copied = true;
      } else if (globalThis.document?.execCommand) {
        const area = document.createElement('textarea'); area.value = value; area.setAttribute('readonly', '');
        area.style.position = 'fixed'; area.style.opacity = '0';
        try { document.body?.appendChild(area); area.select(); copied = document.execCommand('copy'); }
        finally { area.remove(); }
      }
    } catch { copied = false; }
    if (!current()) return false;
    status.textContent = copied
      ? text('已复制安全摘要（不包含节点地址或订阅内容）。', 'Safe summary copied (no node addresses or subscription content).')
      : text('无法访问剪贴板；请检查浏览器权限。', 'Clipboard unavailable; check browser permissions.');
    const active = document.activeElement;
    if (restoreFocus && (active === target || !active || active === document.body || active === document.documentElement || active.isConnected === false)) target.focus?.({ preventScroll: true });
    return copied;
  }

  function aggregateSnapshotOwnerKey(owner) { return owner ? aggregateSnapshotKey + owner : null; }
  function hasExactKeys(value, keys) {
    return record(value) && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
  }
  function validAggregateSnapshotRate(value, numerator, denominator) {
    if (denominator === 0) return value === null;
    return finite(value) && value >= 0 && value <= 100 && value === Math.round(numerator / denominator * 1000) / 10;
  }
  function validAggregateSnapshot(snapshot) {
    if (!hasExactKeys(snapshot, ['id', 'capturedAt', 'scope', 'metrics']) || typeof snapshot.id !== 'string' ||
        typeof snapshot.capturedAt !== 'string' || snapshot.scope !== 'all-loaded-unfiltered') return false;
    const capturedTime = Date.parse(snapshot.capturedAt);
    if (!Number.isFinite(capturedTime) || new Date(capturedTime).toISOString() !== snapshot.capturedAt ||
        !snapshot.id.startsWith(snapshot.capturedAt + '#')) return false;
    const sequence = snapshot.id.slice(snapshot.capturedAt.length + 1);
    if (!/^[1-9]\d{0,5}$/.test(sequence)) return false;
    const metrics = snapshot.metrics;
    const metricKeys = ['nodes', 'alive', 'dead', 'unknown', 'availability', 'stale', 'scored', 'averageScore', 'distribution',
      'evidence', 'sources', 'sourceFresh', 'sourceStale', 'quotaKnown', 'quotaExhausted', 'remaining'];
    if (!hasExactKeys(metrics, metricKeys)) return false;
    if (![metrics.nodes, metrics.alive, metrics.dead, metrics.unknown, metrics.stale, metrics.scored].every(integer) || metrics.nodes > 5000 ||
        metrics.alive + metrics.dead + metrics.unknown !== metrics.nodes || metrics.stale > metrics.nodes || metrics.scored > metrics.nodes ||
        (metrics.availability !== null && (!finite(metrics.availability) || metrics.availability < 0 || metrics.availability > 100)) ||
        metrics.availability !== (metrics.alive + metrics.dead ? Math.round(metrics.alive / (metrics.alive + metrics.dead) * 1000) / 10 : null) ||
        (metrics.averageScore !== null && (!integer(metrics.averageScore) || metrics.averageScore > 100)) ||
        ((metrics.scored === 0) !== (metrics.averageScore === null))) return false;
    if (!hasExactKeys(metrics.distribution, grades) || grades.some(grade => !integer(metrics.distribution[grade])) ||
        grades.reduce((sum, grade) => sum + metrics.distribution[grade], 0) !== metrics.nodes ||
        metrics.scored !== metrics.nodes - metrics.distribution.unknown) return false;
    const evidence = metrics.evidence;
    const evidenceKeys = ['days', 'completeDays', 'sampledDays', 'samples', 'failures', 'failureRate', 'latestComplete'];
    if (!hasExactKeys(evidence, evidenceKeys) || evidence.days !== 7 || !integer(evidence.completeDays) || evidence.completeDays > 6 ||
        !integer(evidence.sampledDays) || evidence.sampledDays > 7 || evidence.sampledDays < evidence.completeDays ||
        evidence.sampledDays > evidence.completeDays + 1 || !integer(evidence.samples) || evidence.samples > 70000 ||
        !integer(evidence.failures) || evidence.failures > evidence.samples ||
        (evidence.samples === 0 && (evidence.sampledDays !== 0 || evidence.completeDays !== 0)) ||
        !validAggregateSnapshotRate(evidence.failureRate, evidence.failures, evidence.samples)) return false;
    const latest = evidence.latestComplete;
    if (!hasExactKeys(latest, ['day', 'samples', 'failures', 'failureRate']) || typeof latest.day !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(latest.day) || !Number.isFinite(Date.parse(latest.day + 'T00:00:00.000Z')) ||
        new Date(Date.parse(latest.day + 'T00:00:00.000Z')).toISOString().slice(0, 10) !== latest.day ||
        latest.day !== new Date(capturedTime - DAY).toISOString().slice(0, 10) ||
        !integer(latest.samples) || latest.samples > evidence.samples || !integer(latest.failures) || latest.failures > latest.samples ||
        latest.failures > evidence.failures || (latest.samples > 0 && evidence.completeDays === 0) ||
        !validAggregateSnapshotRate(latest.failureRate, latest.failures, latest.samples)) return false;
    if (![metrics.sources, metrics.sourceFresh, metrics.sourceStale, metrics.quotaKnown, metrics.quotaExhausted].every(integer) ||
        metrics.sources > 100 || metrics.sourceFresh + metrics.sourceStale !== metrics.sources || metrics.quotaKnown > metrics.sources ||
        metrics.quotaExhausted > metrics.quotaKnown || (metrics.remaining !== null && !integer(metrics.remaining)) ||
        (metrics.quotaKnown === 0 && metrics.remaining !== null)) return false;
    return true;
  }
  function parseAggregateSnapshotArchive(raw) {
    if (raw === null) return [];
    if (typeof raw !== 'string' || utf8ByteLength(raw) > aggregateSnapshotStorageByteLimit) return null;
    try {
      const archive = JSON.parse(raw);
      if (!hasExactKeys(archive, ['schema', 'version', 'snapshots']) || archive.schema !== aggregateSnapshotSchema ||
          archive.version !== 1 || !Array.isArray(archive.snapshots) || archive.snapshots.length > aggregateSnapshotLimit ||
          !archive.snapshots.every(validAggregateSnapshot) || new Set(archive.snapshots.map(item => item.id)).size !== archive.snapshots.length) return null;
      return archive.snapshots.map(item => ({
        id: item.id,
        capturedAt: item.capturedAt,
        scope: item.scope,
        metrics: {
          nodes: item.metrics.nodes, alive: item.metrics.alive, dead: item.metrics.dead, unknown: item.metrics.unknown,
          availability: item.metrics.availability, stale: item.metrics.stale, scored: item.metrics.scored,
          averageScore: item.metrics.averageScore, distribution: { ...item.metrics.distribution },
          evidence: {
            days: item.metrics.evidence.days, completeDays: item.metrics.evidence.completeDays,
            sampledDays: item.metrics.evidence.sampledDays, samples: item.metrics.evidence.samples,
            failures: item.metrics.evidence.failures, failureRate: item.metrics.evidence.failureRate,
            latestComplete: { ...item.metrics.evidence.latestComplete },
          },
          sources: item.metrics.sources, sourceFresh: item.metrics.sourceFresh, sourceStale: item.metrics.sourceStale,
          quotaKnown: item.metrics.quotaKnown, quotaExhausted: item.metrics.quotaExhausted, remaining: item.metrics.remaining,
        },
      }));
    } catch { return null; }
  }
  function syncAggregateSnapshotOwner() {
    const owner = currentProfileOwner();
    if (owner !== aggregateSnapshotOwner) {
      aggregateSnapshotOwner = owner;
      aggregateSnapshotRaw = undefined;
      aggregateSnapshots = [];
      aggregateSnapshotWriteBlocked = false;
      aggregateSnapshotMessage = '';
      aggregateSnapshotClearPending = '';
      aggregateSnapshotBaselineId = '';
      aggregateSnapshotTargetId = '';
      aggregateSnapshotComparisonRequested = false;
      aggregateSnapshotTrendMetricId = 'nodes';
      aggregateSnapshotTrendPointButtons = new Map();
    }
    if (!owner) {
      aggregateSnapshotRaw = undefined;
      aggregateSnapshots = [];
      aggregateSnapshotWriteBlocked = false;
      return false;
    }
    return readAggregateSnapshotStorage(owner);
  }
  function readAggregateSnapshotStorage(owner = aggregateSnapshotOwner) {
    if (!owner || owner !== currentProfileOwner()) return false;
    let raw;
    try { raw = localStorage.getItem(aggregateSnapshotOwnerKey(owner)); }
    catch {
      aggregateSnapshotRaw = undefined;
      aggregateSnapshots = [];
      aggregateSnapshotWriteBlocked = true;
      aggregateSnapshotClearPending = '';
      aggregateSnapshotMessage = text('本机快照存档不可读取；为保护数据已禁用写入。', 'Local snapshot storage is unreadable; writes are disabled to protect data.');
      return false;
    }
    const previouslyRead = aggregateSnapshotRaw !== undefined;
    const changed = previouslyRead && raw !== aggregateSnapshotRaw;
    const parsed = parseAggregateSnapshotArchive(raw);
    aggregateSnapshotRaw = raw;
    if (changed) {
      aggregateSnapshotClearPending = '';
      aggregateSnapshotComparisonRequested = false;
    }
    if (parsed === null) {
      aggregateSnapshots = [];
      aggregateSnapshotWriteBlocked = true;
      aggregateSnapshotMessage = text('本机快照存档损坏或超限；为保护原数据已禁用覆盖。', 'Local snapshot archive is invalid or oversized; overwriting is disabled to protect the original.');
      return false;
    }
    aggregateSnapshots = parsed;
    if (changed) aggregateSnapshotWriteBlocked = false;
    if (changed) aggregateSnapshotMessage = text('另一标签页更新了快照存档；已重新读取，本次操作未覆盖它。', 'Another tab updated the snapshot archive; it was reloaded and this operation did not overwrite it.');
    return true;
  }
  function aggregateSnapshotStorageUnchanged(owner) {
    if (!owner || owner !== aggregateSnapshotOwner || owner !== currentProfileOwner() || aggregateSnapshotWriteBlocked || aggregateSnapshotRaw === undefined) return false;
    let raw;
    try { raw = localStorage.getItem(aggregateSnapshotOwnerKey(owner)); }
    catch { readAggregateSnapshotStorage(owner); return false; }
    if (raw === aggregateSnapshotRaw) return true;
    readAggregateSnapshotStorage(owner);
    return false;
  }
  function createAggregateSnapshot(data) {
    const evidence = data?.recentEvidence, latest = data?.latestCompleteEvidence;
    if (!data || !record(evidence) || !record(latest) || typeof data.generatedAt !== 'string') return null;
    const captured = Date.parse(data.generatedAt);
    if (!Number.isFinite(captured) || new Date(captured).toISOString() !== data.generatedAt) return null;
    const metrics = {
      nodes: data.total, alive: data.alive, dead: data.dead, unknown: data.unknown, availability: data.availability,
      stale: data.stale, scored: data.scored, averageScore: data.averageScore,
      distribution: Object.fromEntries(grades.map(grade => [grade, data.distribution?.[grade]])),
      evidence: {
        days: evidence.days, completeDays: evidence.completeDays, sampledDays: evidence.sampledDays,
        samples: evidence.samples, failures: evidence.failures, failureRate: evidence.failureRate,
        latestComplete: { day: latest.day, samples: latest.samples, failures: latest.failures, failureRate: latest.failureRate },
      },
      sources: data.sources, sourceFresh: data.sourceFresh, sourceStale: data.sourceStale,
      quotaKnown: data.quotaKnown, quotaExhausted: data.quotaExhausted, remaining: data.remaining,
    };
    const sameTimestamp = aggregateSnapshots.filter(item => item.capturedAt === data.generatedAt);
    let sequence = sameTimestamp.reduce((maximum, item) => Math.max(maximum, Number(item.id.slice(item.capturedAt.length + 1)) || 0), 0) + 1;
    while (aggregateSnapshots.some(item => item.id === `${data.generatedAt}#${sequence}`)) sequence++;
    const snapshot = { id: `${data.generatedAt}#${sequence}`, capturedAt: data.generatedAt, scope: 'all-loaded-unfiltered', metrics };
    return validAggregateSnapshot(snapshot) ? snapshot : null;
  }
  function canCaptureAggregateSnapshot(data, filtered, owner) {
    return Boolean(owner && owner === aggregateSnapshotOwner && owner === currentProfileOwner() &&
      dependencies.authorized?.() === true && !aggregateSnapshotWriteBlocked && data?.nodesLoaded && data?.sourcesLoaded &&
      !data.nodesTruncated && !data.sourcesTruncated && !filtered && !dependencies.filtered?.() && (data.total + data.sources > 0));
  }
  function aggregateSnapshotLockAvailable() { return typeof globalThis.navigator?.locks?.request === 'function'; }
  function persistAggregateSnapshotArchive(owner, next) {
    if (!aggregateSnapshotStorageUnchanged(owner) || owner !== currentProfileOwner()) return false;
    const serialized = JSON.stringify({ schema: aggregateSnapshotSchema, version: 1, snapshots: next });
    if (utf8ByteLength(serialized) > aggregateSnapshotStorageByteLimit) {
      aggregateSnapshotMessage = text('快照存档超过本机容量限制；未保存任何变更。', 'Snapshot archive exceeds its local size limit; nothing was saved.');
      return false;
    }
    try {
      if (owner !== currentProfileOwner()) return false;
      localStorage.setItem(aggregateSnapshotOwnerKey(owner), serialized);
      if (localStorage.getItem(aggregateSnapshotOwnerKey(owner)) !== serialized) throw new Error('snapshot archive changed during save');
      aggregateSnapshotRaw = serialized;
      aggregateSnapshots = next;
      aggregateSnapshotWriteBlocked = false;
      return true;
    } catch {
      aggregateSnapshotMessage = text('无法安全保存本机快照；存档未确认，已停止写入。', 'Could not safely save local snapshots; the archive is unconfirmed and writes have stopped.');
      readAggregateSnapshotStorage(owner);
      aggregateSnapshotWriteBlocked = true;
      return false;
    }
  }
  async function withAggregateSnapshotLock(owner, action, origin) {
    const lockManager = globalThis.navigator?.locks;
    const epoch = dependencies.epoch?.(), generation = aggregateSnapshotGeneration;
    const current = () => epoch === dependencies.epoch?.() && generation === aggregateSnapshotGeneration &&
      dependencies.authorized?.() === true && owner === currentProfileOwner() && owner === aggregateSnapshotOwner;
    if (!lockManager?.request || owner !== currentProfileOwner() || owner !== aggregateSnapshotOwner) {
      aggregateSnapshotMessage = text('浏览器无法提供安全的账号快照锁；没有写入本机存档。', 'A safe account snapshot lock is unavailable; the local archive was not written.');
      refreshAggregateSnapshotPanel(origin);
      return false;
    }
    try {
      return await lockManager.request(`subhub-dashboard-aggregate-snapshots:${owner}`, { mode: 'exclusive' }, async () => {
        if (!current()) return false;
        if (!aggregateSnapshotStorageUnchanged(owner)) {
          aggregateSnapshotMessage ||= text('账号状态或存档已变化；请刷新后重试。', 'Account state or storage changed; refresh before trying again.');
          refreshAggregateSnapshotPanel(origin);
          return false;
        }
        return action();
      });
    } catch {
      if (!current()) return false;
      aggregateSnapshotMessage = text('无法取得安全的本机快照锁；没有写入存档。', 'Could not acquire the safe local snapshot lock; the archive was not written.');
      refreshAggregateSnapshotPanel(origin);
      return false;
    }
  }
  function canRestoreAggregateSnapshotFocus(origin) {
    const active = document.activeElement;
    return origin && document.hidden !== true && root && !root.hidden && root.isConnected !== false &&
      !root.closest?.('[hidden], [inert], [aria-hidden="true"]') && (typeof root.getClientRects !== 'function' || root.getClientRects().length > 0) &&
      aggregateSnapshotPanel && !aggregateSnapshotPanel.hidden && aggregateSnapshotPanel.isConnected !== false &&
      (!active || active === origin || active === document.body || active === document.documentElement || active.isConnected === false);
  }
  function restoreAggregateSnapshotFocus(origin) {
    if (!canRestoreAggregateSnapshotFocus(origin)) return;
    const target = [origin, aggregateSnapshotSave, aggregateSnapshotClear, aggregateSnapshotPanel.children[0]].find(control =>
      control && !control.disabled && !control.hidden && control.isConnected !== false && !control.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
      (typeof control.getClientRects !== 'function' || control.getClientRects().length > 0));
    target?.focus?.({ preventScroll: true });
  }
  function refreshAggregateSnapshotPanel(origin) {
    const restoreFocus = canRestoreAggregateSnapshotFocus(origin);
    refresh();
    if (restoreFocus) restoreAggregateSnapshotFocus(origin);
  }
  function saveAggregateDashboardSnapshot() {
    const owner = currentProfileOwner();
    const origin = document.activeElement === aggregateSnapshotSave ? aggregateSnapshotSave : null;
    if (!owner || owner !== aggregateSnapshotOwner) {
      aggregateSnapshotMessage = text('账号状态已变化；请刷新后重试。', 'Account state changed; refresh before trying again.');
      refreshAggregateSnapshotPanel(origin);
      return false;
    }
    return withAggregateSnapshotLock(owner, () => saveAggregateDashboardSnapshotLocked(owner, origin), origin);
  }
  function saveAggregateDashboardSnapshotLocked(owner, origin) {
    let data;
    try { data = analyze(dependencies.getNodes?.(), dependencies.getSubs?.()); }
    catch {
      aggregateSnapshotMessage = text('无法读取当前面板数据；没有保存快照。', 'Current dashboard data is unavailable; no snapshot was saved.');
      refreshAggregateSnapshotPanel(origin);
      return false;
    }
    const filtered = Boolean(dependencies.filtered?.());
    if (!canCaptureAggregateSnapshot(data, filtered, owner)) {
      aggregateSnapshotMessage = filtered
        ? text('当前节点筛选已改变统计范围；清除筛选并完整加载后才能保存。', 'A node filter changes the aggregation scope; clear filters and load complete data before saving.')
        : text('需登录并完整加载未筛选的节点与来源；超出上限或空数据不可存档。', 'Sign in and load unfiltered, complete nodes and sources; truncated or empty data cannot be archived.');
      refreshAggregateSnapshotPanel(origin);
      return false;
    }
    const snapshot = createAggregateSnapshot(data);
    if (!snapshot) {
      aggregateSnapshotMessage = text('汇总字段不完整或超出安全范围；没有保存快照。', 'Aggregate fields are incomplete or outside safe bounds; no snapshot was saved.');
      refreshAggregateSnapshotPanel(origin);
      return false;
    }
    const next = [...aggregateSnapshots, snapshot].slice(-aggregateSnapshotLimit);
    if (!persistAggregateSnapshotArchive(owner, next)) {
      refreshAggregateSnapshotPanel(origin);
      return false;
    }
    aggregateSnapshotClearPending = '';
    aggregateSnapshotBaselineId = next.at(-2)?.id || '';
    aggregateSnapshotTargetId = snapshot.id;
    aggregateSnapshotComparisonRequested = false;
    aggregateSnapshotMessage = text(
      `已保存第 ${next.length} / ${aggregateSnapshotLimit} 个本机汇总快照；只含白名单计数，不含节点或来源标识。`,
      `Saved local aggregate snapshot ${next.length} of ${aggregateSnapshotLimit}; allowlisted counts only, with no node or source identifiers.`);
    refreshAggregateSnapshotPanel(origin);
    return true;
  }
  function aggregateSnapshotSelectionSignature() {
    return JSON.stringify({ raw: aggregateSnapshotRaw, ids: aggregateSnapshots.map(item => item.id) });
  }
  function clearAggregateDashboardSnapshots() {
    const owner = currentProfileOwner();
    const origin = document.activeElement === aggregateSnapshotClear ? aggregateSnapshotClear : null;
    if (!owner || owner !== aggregateSnapshotOwner) {
      aggregateSnapshotMessage = text('账号状态已变化；没有清除快照。', 'Account state changed; no snapshots were cleared.');
      refreshAggregateSnapshotPanel(origin);
      return false;
    }
    return withAggregateSnapshotLock(owner, () => clearAggregateDashboardSnapshotsLocked(owner, origin), origin);
  }
  function clearAggregateDashboardSnapshotsLocked(owner, origin) {
    if (!aggregateSnapshots.length) {
      aggregateSnapshotMessage = text('没有可清除的快照。', 'There are no snapshots to clear.');
      refreshAggregateSnapshotPanel(origin);
      return false;
    }
    const signature = aggregateSnapshotSelectionSignature();
    if (aggregateSnapshotClearPending !== signature) {
      aggregateSnapshotClearPending = signature;
      aggregateSnapshotMessage = text(`将清除本账号的 ${aggregateSnapshots.length} 个汇总快照；再次确认前不会更改存档。`,
        `${aggregateSnapshots.length} aggregate snapshots for this account will be cleared; storage stays unchanged until confirmed again.`);
      const restoreFocus = canRestoreAggregateSnapshotFocus(origin);
      renderAggregateSnapshotPanel(aggregateSnapshotCurrentData, aggregateSnapshotCurrentFiltered);
      if (restoreFocus) restoreAggregateSnapshotFocus(origin);
      return false;
    }
    if (signature !== aggregateSnapshotSelectionSignature() || !persistAggregateSnapshotArchive(owner, [])) {
      aggregateSnapshotClearPending = '';
      aggregateSnapshotMessage ||= text('存档已变化；未清除任何快照。', 'Storage changed; no snapshots were cleared.');
      refreshAggregateSnapshotPanel(origin);
      return false;
    }
    aggregateSnapshotClearPending = '';
    aggregateSnapshotBaselineId = aggregateSnapshotTargetId = '';
    aggregateSnapshotComparisonRequested = false;
    aggregateSnapshotMessage = text('已清除本账号的汇总快照。', 'Aggregate snapshots for this account were cleared.');
    refreshAggregateSnapshotPanel(origin);
    return true;
  }
  function formatAggregateSnapshotValue(value, kind) {
    if (value === null || value === undefined) return text('未知', 'Unknown');
    if (kind === 'percent') return Number(value).toFixed(1) + '%';
    if (kind === 'bytes') return formatBytes(value);
    return String(value);
  }
  function aggregateSnapshotComparisonRows(baseline, target) {
    const left = baseline.metrics, right = target.metrics;
    const rows = [
      ['nodes', text('节点数', 'Nodes'), left.nodes, right.nodes, 'count'],
      ['alive', text('存活节点', 'Alive nodes'), left.alive, right.alive, 'count'],
      ['dead', text('失效节点', 'Unavailable nodes'), left.dead, right.dead, 'count'],
      ['unknown', text('待检测节点', 'Unprobed nodes'), left.unknown, right.unknown, 'count'],
      ['availability_percent', text('可用率', 'Availability'), left.availability, right.availability, 'percent'],
      ['stale', text('测活陈旧或未知', 'Stale or unknown checks'), left.stale, right.stale, 'count'],
      ['scored', text('有评分节点', 'Rated nodes'), left.scored, right.scored, 'count'],
      ['average_score', text('平均质量评分', 'Average quality score'), left.averageScore, right.averageScore, 'score'],
      ...grades.map(grade => [`distribution_${grade}`, label(gradeLabels[grade]), left.distribution[grade], right.distribution[grade], 'count']),
      ['evidence_samples_7d', text('7 日有效测活样本', 'Valid 7-day probe samples'), left.evidence.samples, right.evidence.samples, 'count'],
      ['evidence_failures_7d', text('7 日失败样本', '7-day failed samples'), left.evidence.failures, right.evidence.failures, 'count'],
      ['evidence_failure_rate_percent_7d', text('7 日失败比例', '7-day failure share'), left.evidence.failureRate, right.evidence.failureRate, 'percent'],
      ['latest_complete_samples', text('最近完整 UTC 日样本', 'Latest complete UTC day samples'), left.evidence.latestComplete.samples, right.evidence.latestComplete.samples, 'count'],
      ['latest_complete_failure_rate_percent', text('最近完整 UTC 日失败比例', 'Latest complete UTC day failure share'), left.evidence.latestComplete.failureRate, right.evidence.latestComplete.failureRate, 'percent'],
      ['sources', text('来源数', 'Sources'), left.sources, right.sources, 'count'],
      ['source_fresh_7d', text('7 日内同步来源', 'Sources synced within 7 days'), left.sourceFresh, right.sourceFresh, 'count'],
      ['source_stale_or_unknown', text('陈旧或未知同步来源', 'Stale or unknown source sync'), left.sourceStale, right.sourceStale, 'count'],
      ['quota_known', text('配额字段完整来源', 'Sources with complete quota fields'), left.quotaKnown, right.quotaKnown, 'count'],
      ['quota_exhausted', text('快照显示已耗尽来源', 'Snapshots showing exhausted quota'), left.quotaExhausted, right.quotaExhausted, 'count'],
      ['remaining_quota_bytes', text('剩余供应商配额', 'Remaining supplier quota'), left.remaining, right.remaining, 'bytes'],
    ];
    return rows.map(([id, title, before, after, kind]) => {
      let delta, deltaValue = null;
      if (before === null || after === null) delta = text('缺少数据，不可比较', 'Missing data; not comparable');
      else if (kind === 'percent') {
        const change = Math.round((after - before) * 10) / 10;
        deltaValue = change;
        delta = (change > 0 ? '+' : '') + change.toFixed(1) + text(' 个百分点', ' pp');
      } else {
        const change = after - before;
        if (Number.isSafeInteger(change)) {
          deltaValue = change;
          const sign = change > 0 ? '+' : change < 0 ? '-' : '';
          delta = sign + (kind === 'bytes' ? formatBytes(Math.abs(change)) : String(Math.abs(change)));
        } else delta = text('超出安全计算范围', 'Outside safe calculation range');
      }
      return { id, title, before, after, kind, delta, deltaValue };
    });
  }
  function selectedAggregateSnapshotPair() {
    const baseline = aggregateSnapshots.find(item => item.id === aggregateSnapshotBaselineId);
    const target = aggregateSnapshots.find(item => item.id === aggregateSnapshotTargetId);
    return baseline && target && baseline.id !== target.id ? { baseline, target } : null;
  }
  function aggregateSnapshotMetricDefinitions() {
    return [
      { id: 'nodes', title: text('节点数', 'Nodes'), unit: 'count', value: item => item.nodes },
      { id: 'alive', title: text('存活节点', 'Alive nodes'), unit: 'count', value: item => item.alive },
      { id: 'dead', title: text('失效节点', 'Unavailable nodes'), unit: 'count', value: item => item.dead },
      { id: 'unknown', title: text('待检测节点', 'Unprobed nodes'), unit: 'count', value: item => item.unknown },
      { id: 'availability', title: text('可用率', 'Availability'), unit: 'percent', value: item => item.availability },
      { id: 'stale', title: text('陈旧或未知测活', 'Stale or unknown checks'), unit: 'count', value: item => item.stale },
      { id: 'averageScore', title: text('平均质量评分', 'Average quality score'), unit: 'score', value: item => item.averageScore },
      { id: 'evidence.samples', title: text('七日测活样本', '7-day probe samples'), unit: 'count', value: item => item.evidence.samples },
      { id: 'evidence.failureRate', title: text('七日失败比例', '7-day failure share'), unit: 'percent', value: item => item.evidence.failureRate },
      { id: 'sources', title: text('来源数', 'Sources'), unit: 'count', value: item => item.sources },
      { id: 'sourceFresh', title: text('七日内同步来源', 'Sources synced within 7 days'), unit: 'count', value: item => item.sourceFresh },
      { id: 'sourceStale', title: text('陈旧或未知同步来源', 'Stale or unknown source sync'), unit: 'count', value: item => item.sourceStale },
      { id: 'quotaExhausted', title: text('快照中已耗尽配额来源', 'Snapshots showing exhausted quota'), unit: 'count', value: item => item.quotaExhausted },
      { id: 'remaining', title: text('剩余配额', 'Remaining quota'), unit: 'bytes', value: item => item.remaining },
    ];
  }
  function aggregateSnapshotMetricValue(snapshot, definition) { return definition.value(snapshot.metrics); }
  function formatAggregateSnapshotMetric(value, unit) {
    if (value === null || value === undefined) return text('未知', 'Unknown');
    if (unit === 'percent') return Number(value).toFixed(1) + '%';
    if (unit === 'bytes') return formatBytes(value);
    return String(value);
  }
  function formatAggregateSnapshotDelta(value, previous, unit, first) {
    if (first) return text('首次观察', 'First observation');
    if (!finite(value) || !finite(previous)) return text('缺少数据，不可比较', 'Missing data; not comparable');
    const difference = unit === 'percent' ? Math.round((value - previous) * 10) / 10 : value - previous;
    if (!Number.isSafeInteger(difference) && unit !== 'percent') return text('超出安全计算范围', 'Outside safe calculation range');
    const sign = difference > 0 ? '+' : difference < 0 ? '-' : '';
    const amount = unit === 'percent' ? Math.abs(difference).toFixed(1) + text(' 个百分点', ' pp')
      : unit === 'bytes' ? formatBytes(Math.abs(difference)) : String(Math.abs(difference));
    return sign + amount + text(' 较上次', ' since previous');
  }
  function updateAggregateSnapshotTrendMetric() {
    const definitions = aggregateSnapshotMetricDefinitions();
    if (!definitions.some(item => item.id === aggregateSnapshotTrendMetricId)) aggregateSnapshotTrendMetricId = 'nodes';
    aggregateSnapshotTrendMetric.replaceChildren();
    for (const definition of definitions) {
      const option = create('option', definition.title);
      option.value = definition.id;
      aggregateSnapshotTrendMetric.appendChild(option);
    }
    aggregateSnapshotTrendMetric.value = aggregateSnapshotTrendMetricId;
  }
  function renderAggregateSnapshotTrend() {
    if (!aggregateSnapshotTrendChart || !aggregateSnapshotTrendList) return;
    const definition = aggregateSnapshotMetricDefinitions().find(item => item.id === aggregateSnapshotTrendMetricId) || aggregateSnapshotMetricDefinitions()[0];
    const snapshots = aggregateSnapshots.slice(-aggregateSnapshotLimit);
    aggregateSnapshotTrendChart.replaceChildren();
    aggregateSnapshotTrendList.replaceChildren();
    aggregateSnapshotTrendPointButtons = new Map();
    if (!snapshots.length) {
      aggregateSnapshotTrendChart.appendChild(create('p', text('保存至少一次快照后即可查看趋势。', 'Save at least one snapshot to view a trend.')));
      aggregateSnapshotTrendList.appendChild(create('li', text('尚无人工观察点。', 'No saved observations yet.')));
      return;
    }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 640 190');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', text(`${definition.title}；${snapshots.length} 个手动保存的观察点；完整数值见相邻列表。`,
      `${definition.title}; ${snapshots.length} manually saved observations; full values are in the adjacent list.`));
    svg.setAttribute('focusable', 'false');
    const values = snapshots.map(snapshot => aggregateSnapshotMetricValue(snapshot, definition));
    const available = values.filter(finite);
    const maximum = Math.max(1, ...available);
    const baseline = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    baseline.setAttribute('x1', '16'); baseline.setAttribute('x2', '624'); baseline.setAttribute('y1', '145'); baseline.setAttribute('y2', '145');
    baseline.setAttribute('class', 'panel-dashboard-v2-aggregate-snapshot-baseline');
    svg.appendChild(baseline);
    snapshots.forEach((snapshot, index) => {
      const center = 54 + index * 106;
      const value = values[index];
      if (finite(value)) {
        const height = value > 0 ? Math.max(2, value / maximum * 106) : 0;
        const bar = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        bar.setAttribute('x', String(center - 24)); bar.setAttribute('y', String(145 - height));
        bar.setAttribute('width', '48'); bar.setAttribute('height', String(height));
        bar.setAttribute('class', 'panel-dashboard-v2-aggregate-snapshot-bar');
        const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
        title.textContent = `${snapshot.capturedAt}: ${formatAggregateSnapshotMetric(value, definition.unit)}`;
        bar.appendChild(title); svg.appendChild(bar);
        const valueLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        valueLabel.setAttribute('x', String(center)); valueLabel.setAttribute('y', String(Math.max(14, 138 - height)));
        valueLabel.setAttribute('text-anchor', 'middle'); valueLabel.textContent = formatAggregateSnapshotMetric(value, definition.unit);
        svg.appendChild(valueLabel);
      } else {
        const missing = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        missing.setAttribute('x', String(center)); missing.setAttribute('y', '128'); missing.setAttribute('text-anchor', 'middle');
        missing.setAttribute('class', 'panel-dashboard-v2-aggregate-snapshot-unknown'); missing.textContent = '—';
        const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
        title.textContent = `${snapshot.capturedAt}: ${text('未知', 'Unknown')}`;
        missing.appendChild(title); svg.appendChild(missing);
      }
      const day = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      day.setAttribute('x', String(center)); day.setAttribute('y', '166'); day.setAttribute('text-anchor', 'middle');
      day.textContent = snapshot.capturedAt.slice(0, 10); svg.appendChild(day);
      const item = create('li');
      const time = create('time', snapshot.capturedAt);
      time.dateTime = snapshot.capturedAt;
      const previousValue = index > 0 ? values[index - 1] : null;
      const delta = create('span', formatAggregateSnapshotDelta(value, previousValue, definition.unit, index === 0));
      delta.className = 'panel-dashboard-v2-aggregate-snapshot-delta';
      const actions = create('div', undefined, 'panel-dashboard-v2-aggregate-snapshot-point-actions');
      actions.setAttribute('role', 'group');
      actions.setAttribute('aria-label', text(`${snapshot.capturedAt} 比较位置`, `Comparison position for ${snapshot.capturedAt}`));
      for (const side of ['baseline', 'target']) {
        const selected = (side === 'baseline' ? aggregateSnapshotBaselineId : aggregateSnapshotTargetId) === snapshot.id;
        const sideLabel = side === 'baseline' ? text('基准', 'baseline') : text('目标', 'target');
        const button = create('button', selected
          ? text(`当前${sideLabel}`, `Current ${sideLabel}`)
          : side === 'baseline' ? text('设为基准', 'Use as baseline') : text('设为目标', 'Use as target'),
        'btn btn-ghost btn-sm' + (selected ? ' is-selected' : ''));
        button.type = 'button';
        button.setAttribute('aria-pressed', String(selected));
        button.setAttribute('aria-label', text(`${snapshot.capturedAt}：${selected ? '当前' : '设为'}${sideLabel}`,
          `${snapshot.capturedAt}: ${selected ? 'current' : 'set as'} ${sideLabel}`));
        button.dataset.dashboardAggregateSnapshotPoint = side;
        button.dataset.dashboardAggregateSnapshotId = snapshot.id;
        button.addEventListener('click', () => selectAggregateSnapshotTrendPoint(snapshot.id, side));
        aggregateSnapshotTrendPointButtons.set(`${snapshot.id}:${side}`, button);
        actions.appendChild(button);
      }
      item.append(time, create('span', formatAggregateSnapshotMetric(value, definition.unit)), delta, actions);
      aggregateSnapshotTrendList.appendChild(item);
    });
    aggregateSnapshotTrendChart.appendChild(available.length ? svg : create('p', text(
      '该指标暂无可绘制值；手动保存的未知观察仍保留在相邻列表中。',
      'No plottable values for this metric; unknown manually saved observations remain in the adjacent list.'
    )));
  }
  function selectAggregateSnapshotTrendPoint(id, side) {
    const owner = currentProfileOwner();
    if (!['baseline', 'target'].includes(side) || !aggregateSnapshots.some(item => item.id === id) ||
        !owner || owner !== aggregateSnapshotOwner || dependencies.authorized?.() !== true || !aggregateSnapshotStorageUnchanged(owner)) {
      aggregateSnapshotMessage = text('账号授权或快照已变化；请刷新后重新选择。', 'Account authorization or snapshots changed; refresh and reselect.');
      renderAggregateSnapshotPanel(aggregateSnapshotCurrentData, aggregateSnapshotCurrentFiltered);
      return false;
    }
    if (side === 'baseline') aggregateSnapshotBaselineId = id;
    else aggregateSnapshotTargetId = id;
    aggregateSnapshotComparisonRequested = false;
    aggregateSnapshotMessage = text(`${side === 'baseline' ? '基准' : '目标'}已从趋势列表选择；请运行比较。`,
      `${side === 'baseline' ? 'Baseline' : 'Target'} selected from the trend list; run the comparison.`);
    renderAggregateSnapshotPanel(aggregateSnapshotCurrentData, aggregateSnapshotCurrentFiltered);
    aggregateSnapshotTrendPointButtons.get(`${id}:${side}`)?.focus?.({ preventScroll: true });
    return true;
  }
  function updateAggregateSnapshotCompareButton() {
    const disabled = !selectedAggregateSnapshotPair() || aggregateSnapshotWriteBlocked || currentProfileOwner() !== aggregateSnapshotOwner ||
      dependencies.authorized?.() !== true;
    if (aggregateSnapshotCompare) aggregateSnapshotCompare.disabled = disabled;
    if (aggregateSnapshotExportJson) aggregateSnapshotExportJson.disabled = disabled;
    if (aggregateSnapshotExportCsv) aggregateSnapshotExportCsv.disabled = disabled;
  }
  function renderAggregateSnapshotComparison() {
    aggregateSnapshotOutput.replaceChildren();
    const pair = selectedAggregateSnapshotPair();
    if (!pair || !aggregateSnapshotComparisonRequested || currentProfileOwner() !== aggregateSnapshotOwner || aggregateSnapshotWriteBlocked) {
      aggregateSnapshotOutput.appendChild(create('p', text('选择两个不同的本机快照后查看差异。', 'Choose two different local snapshots to view a comparison.')));
      return false;
    }
    const table = create('table', undefined, 'panel-dashboard-v2-aggregate-snapshot-table');
    table.appendChild(create('caption', text('两个本机汇总快照的目标减基准差异；这不是趋势、SLA 或故障归因。',
      'Target-minus-baseline differences between two local aggregate snapshots; not a trend, SLA, or fault attribution.')));
    const head = create('thead'), header = create('tr');
    for (const title of [text('汇总指标', 'Aggregate metric'), pair.baseline.capturedAt, pair.target.capturedAt, text('目标 − 基准', 'Target − baseline')]) {
      const cell = create('th', title); cell.setAttribute('scope', 'col'); header.appendChild(cell);
    }
    head.appendChild(header); table.appendChild(head);
    const body = create('tbody');
    for (const item of aggregateSnapshotComparisonRows(pair.baseline, pair.target)) {
      const row = create('tr'), title = create('th', item.title);
      title.setAttribute('scope', 'row');
      row.append(title, create('td', formatAggregateSnapshotValue(item.before, item.kind)),
        create('td', formatAggregateSnapshotValue(item.after, item.kind)), create('td', item.delta));
      body.appendChild(row);
    }
    table.appendChild(body); aggregateSnapshotOutput.appendChild(table);
    return true;
  }
  function aggregateSnapshotComparisonReport(pair) {
    const rows = aggregateSnapshotComparisonRows(pair.baseline, pair.target);
    return {
      schema: aggregateSnapshotComparisonSchema,
      version: 1,
      exported_at_utc: new Date().toISOString(),
      scope: 'manual-local-aggregate-observations-only; not continuous monitoring, an SLA, or attribution',
      baseline_captured_at_utc: pair.baseline.capturedAt,
      target_captured_at_utc: pair.target.capturedAt,
      metrics: rows.map(item => ({
        metric: item.id,
        label: item.title,
        unit: item.kind === 'percent' ? 'percentage_points' : item.kind,
        baseline_value: item.before,
        target_value: item.after,
        delta_target_minus_baseline: item.deltaValue,
      })),
    };
  }
  function aggregateSnapshotCsvCell(value) {
    const raw = String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]/g, ' ');
    const safe = typeof value === 'string' ? raw.replace(/^[=+\-@]/, "'$&") : raw;
    return '"' + safe.replaceAll('"', '""') + '"';
  }
  function aggregateSnapshotReportContent(report, format) {
    if (format === 'json') return JSON.stringify(report, null, 2);
    const columns = ['schema', 'version', 'exported_at_utc', 'baseline_captured_at_utc', 'target_captured_at_utc',
      'scope', 'metric', 'label', 'unit', 'baseline_value', 'target_value', 'delta_target_minus_baseline'];
    return [columns, ...report.metrics.map(item => [report.schema, report.version, report.exported_at_utc,
      report.baseline_captured_at_utc, report.target_captured_at_utc, report.scope, item.metric, item.label, item.unit,
      item.baseline_value, item.target_value, item.delta_target_minus_baseline])]
      .map(row => row.map(aggregateSnapshotCsvCell).join(',')).join('\r\n') + '\r\n';
  }
  function exportAggregateSnapshotComparison(format) {
    const owner = currentProfileOwner();
    const pair = selectedAggregateSnapshotPair();
    if (!owner || owner !== aggregateSnapshotOwner || dependencies.authorized?.() !== true || !pair ||
        !validAggregateSnapshot(pair.baseline) || !validAggregateSnapshot(pair.target)) {
      aggregateSnapshotMessage = text('授权或快照选择已失效；未生成比较文件。', 'Authorization or snapshot selection expired; no comparison file was created.');
      aggregateSnapshotStatus.textContent = aggregateSnapshotMessage;
      (format === 'json' ? aggregateSnapshotExportJson : aggregateSnapshotExportCsv)?.focus?.({ preventScroll: true });
      return false;
    }
    if (!aggregateSnapshotStorageUnchanged(owner) || owner !== currentProfileOwner() || dependencies.authorized?.() !== true ||
        !selectedAggregateSnapshotPair()) {
      aggregateSnapshotComparisonRequested = false;
      aggregateSnapshotMessage ||= text('账号授权或本机存档已变化；请重新选择快照。', 'Account authorization or local archive changed; reselect the snapshots.');
      renderAggregateSnapshotPanel(aggregateSnapshotCurrentData, aggregateSnapshotCurrentFiltered);
      (format === 'json' ? aggregateSnapshotExportJson : aggregateSnapshotExportCsv)?.focus?.({ preventScroll: true });
      return false;
    }
    const currentPair = selectedAggregateSnapshotPair();
    const report = aggregateSnapshotComparisonReport(currentPair);
    const content = aggregateSnapshotReportContent(report, format);
    let url = '';
    let link = null;
    try {
      if (typeof globalThis.Blob !== 'function' || typeof globalThis.URL?.createObjectURL !== 'function') throw new Error('download unavailable');
      url = globalThis.URL.createObjectURL(new globalThis.Blob([content], {
        type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
      }));
      if (!url) throw new Error('download unavailable');
      link = create('a');
      link.href = url;
      link.download = `subhub-dashboard-aggregate-${currentPair.baseline.capturedAt.slice(0, 10)}-${currentPair.target.capturedAt.slice(0, 10)}.${format}`;
      link.click?.();
      aggregateSnapshotMessage = text(`已发起 ${format.toUpperCase()} 下载；文件仅含白名单聚合值，不含账号或实体标识。`,
        `${format.toUpperCase()} download started; the allowlisted aggregate report contains no account or entity identifiers.`);
      aggregateSnapshotStatus.textContent = aggregateSnapshotMessage;
      (format === 'json' ? aggregateSnapshotExportJson : aggregateSnapshotExportCsv)?.focus?.({ preventScroll: true });
      return true;
    } catch {
      aggregateSnapshotMessage = text('浏览器下载不可用；没有生成比较文件。', 'Browser download is unavailable; no comparison file was created.');
      aggregateSnapshotStatus.textContent = aggregateSnapshotMessage;
      return false;
    } finally {
      link?.remove?.();
      if (url && typeof globalThis.URL?.revokeObjectURL === 'function') globalThis.setTimeout?.(() => globalThis.URL.revokeObjectURL(url), 0);
    }
  }
  function compareAggregateDashboardSnapshots() {
    const owner = currentProfileOwner();
    if (!owner || owner !== aggregateSnapshotOwner || !aggregateSnapshotStorageUnchanged(owner)) {
      aggregateSnapshotComparisonRequested = false;
      aggregateSnapshotMessage ||= text('账号状态或存档已变化；请刷新后重新选择快照。', 'Account state or storage changed; refresh and reselect snapshots.');
      refreshAggregateSnapshotPanel();
      return false;
    }
    if (!selectedAggregateSnapshotPair()) return false;
    aggregateSnapshotComparisonRequested = true;
    aggregateSnapshotMessage = text('已比较所选本机汇总；数字只描述两次观察之间的差异。',
      'Compared the selected local aggregates; values describe only differences between two observations.');
    renderAggregateSnapshotPanel(aggregateSnapshotCurrentData, aggregateSnapshotCurrentFiltered);
    aggregateSnapshotCompare?.focus?.({ preventScroll: true });
    return true;
  }
  let aggregateSnapshotCurrentData = null, aggregateSnapshotCurrentFiltered = false, aggregateSnapshotComparisonRequested = false;
  function buildAggregateSnapshotPanel() {
    const panel = create('section', undefined, 'panel-dashboard-v2-aggregate-snapshots');
    panel.setAttribute('aria-labelledby', 'panel-dashboard-v2-aggregate-snapshots-title');
    const title = create('h3', text('本机汇总快照', 'Local aggregate snapshots'));
    title.id = 'panel-dashboard-v2-aggregate-snapshots-title';
    title.tabIndex = -1;
    panel.append(title, create('p', text(
      `仅在明确保存时记录完整、未筛选的聚合计数；按账号保留最近 ${aggregateSnapshotLimit} 次。存档不含节点、来源、地址、订阅内容或用户标识；两次快照差异不是自动趋势、SLA 或归因。缺失指标保持未知。`,
      `Only explicitly save complete, unfiltered aggregate counts; keep the latest ${aggregateSnapshotLimit} per account. Archives omit nodes, sources, addresses, subscription content, and user identifiers. Differences are not an automatic trend, SLA, or attribution. Missing metrics stay unknown.`)));
    const actions = create('div', undefined, 'panel-dashboard-v2-aggregate-snapshot-actions');
    aggregateSnapshotSave = create('button', text('保存当前汇总', 'Save current aggregate'), 'btn btn-ghost btn-sm');
    aggregateSnapshotSave.type = 'button'; aggregateSnapshotSave.dataset.dashboardAggregateSnapshot = 'save';
    aggregateSnapshotSave.addEventListener('click', saveAggregateDashboardSnapshot);
    const baselineLabel = create('label', text('基准快照', 'Baseline snapshot'));
    aggregateSnapshotBaseline = create('select'); aggregateSnapshotBaseline.dataset.dashboardAggregateSnapshot = 'baseline';
    aggregateSnapshotBaseline.setAttribute('aria-label', text('选择基准汇总快照', 'Choose baseline aggregate snapshot'));
    aggregateSnapshotBaseline.addEventListener('change', () => {
      aggregateSnapshotBaselineId = aggregateSnapshotBaseline.value;
      aggregateSnapshotComparisonRequested = false;
      aggregateSnapshotMessage = text('基准快照已更改；请重新运行比较。', 'Baseline changed; run the comparison again.');
      aggregateSnapshotStatus.textContent = aggregateSnapshotMessage;
      updateAggregateSnapshotCompareButton(); renderAggregateSnapshotComparison();
    });
    baselineLabel.appendChild(aggregateSnapshotBaseline);
    const targetLabel = create('label', text('目标快照', 'Target snapshot'));
    aggregateSnapshotTarget = create('select'); aggregateSnapshotTarget.dataset.dashboardAggregateSnapshot = 'target';
    aggregateSnapshotTarget.setAttribute('aria-label', text('选择目标汇总快照', 'Choose target aggregate snapshot'));
    aggregateSnapshotTarget.addEventListener('change', () => {
      aggregateSnapshotTargetId = aggregateSnapshotTarget.value;
      aggregateSnapshotComparisonRequested = false;
      aggregateSnapshotMessage = text('目标快照已更改；请重新运行比较。', 'Target changed; run the comparison again.');
      aggregateSnapshotStatus.textContent = aggregateSnapshotMessage;
      updateAggregateSnapshotCompareButton(); renderAggregateSnapshotComparison();
    });
    targetLabel.appendChild(aggregateSnapshotTarget);
    aggregateSnapshotCompare = create('button', text('比较两个快照', 'Compare snapshots'), 'btn btn-ghost btn-sm');
    aggregateSnapshotCompare.type = 'button'; aggregateSnapshotCompare.dataset.dashboardAggregateSnapshot = 'compare';
    aggregateSnapshotCompare.addEventListener('click', compareAggregateDashboardSnapshots);
    aggregateSnapshotExportJson = create('button', text('导出 JSON', 'Export JSON'), 'btn btn-ghost btn-sm');
    aggregateSnapshotExportJson.type = 'button'; aggregateSnapshotExportJson.dataset.dashboardAggregateSnapshot = 'export-json';
    aggregateSnapshotExportJson.addEventListener('click', () => exportAggregateSnapshotComparison('json'));
    aggregateSnapshotExportCsv = create('button', text('导出 CSV', 'Export CSV'), 'btn btn-ghost btn-sm');
    aggregateSnapshotExportCsv.type = 'button'; aggregateSnapshotExportCsv.dataset.dashboardAggregateSnapshot = 'export-csv';
    aggregateSnapshotExportCsv.addEventListener('click', () => exportAggregateSnapshotComparison('csv'));
    aggregateSnapshotClear = create('button', text('清除本机历史', 'Clear local history'), 'btn btn-ghost btn-sm');
    aggregateSnapshotClear.type = 'button'; aggregateSnapshotClear.dataset.dashboardAggregateSnapshot = 'clear';
    aggregateSnapshotClear.addEventListener('click', clearAggregateDashboardSnapshots);
    actions.append(aggregateSnapshotSave, baselineLabel, targetLabel, aggregateSnapshotCompare,
      aggregateSnapshotExportJson, aggregateSnapshotExportCsv, aggregateSnapshotClear);
    panel.appendChild(actions);
    aggregateSnapshotTrendPanel = create('section', undefined, 'panel-dashboard-v2-aggregate-snapshot-trend');
    aggregateSnapshotTrendPanel.setAttribute('aria-labelledby', 'panel-dashboard-v2-aggregate-snapshot-trend-title');
    const trendTitle = create('h4', text('手动快照趋势', 'Saved snapshot trend'));
    trendTitle.id = 'panel-dashboard-v2-aggregate-snapshot-trend-title';
    aggregateSnapshotTrendMetric = create('select');
    aggregateSnapshotTrendMetric.dataset.dashboardAggregateSnapshot = 'trend-metric';
    aggregateSnapshotTrendMetric.setAttribute('aria-label', text('选择快照趋势指标', 'Choose snapshot trend metric'));
    aggregateSnapshotTrendMetric.addEventListener('change', () => {
      aggregateSnapshotTrendMetricId = aggregateSnapshotTrendMetric.value;
      renderAggregateSnapshotTrend();
    });
    const trendNote = create('p', text('按保存顺序展示最多六个独立观察点；点之间不插值，也不代表连续监控。',
      'Shows up to six separate observations in save order; points are not interpolated and do not represent continuous monitoring.'));
    aggregateSnapshotTrendPanel.append(trendTitle, trendNote, aggregateSnapshotTrendMetric);
    aggregateSnapshotTrendChart = create('div', undefined, 'panel-dashboard-v2-aggregate-snapshot-trend-chart');
    aggregateSnapshotTrendChart.dataset.dashboardAggregateSnapshot = 'trend-chart';
    aggregateSnapshotTrendPanel.appendChild(aggregateSnapshotTrendChart);
    aggregateSnapshotTrendList = create('ol', undefined, 'panel-dashboard-v2-aggregate-snapshot-trend-list');
    aggregateSnapshotTrendList.dataset.dashboardAggregateSnapshot = 'trend-list';
    aggregateSnapshotTrendList.setAttribute('aria-label', text('逐个快照的趋势数据', 'Trend values for each saved snapshot'));
    aggregateSnapshotTrendPanel.appendChild(aggregateSnapshotTrendList);
    panel.appendChild(aggregateSnapshotTrendPanel);
    aggregateSnapshotStatus = create('p', undefined, 'panel-dashboard-v2-aggregate-snapshot-status');
    aggregateSnapshotStatus.dataset.dashboardAggregateSnapshot = 'status';
    aggregateSnapshotStatus.setAttribute('role', 'status'); aggregateSnapshotStatus.setAttribute('aria-live', 'polite'); aggregateSnapshotStatus.setAttribute('aria-atomic', 'true');
    panel.appendChild(aggregateSnapshotStatus);
    aggregateSnapshotList = create('ol', undefined, 'panel-dashboard-v2-aggregate-snapshot-list');
    aggregateSnapshotList.dataset.dashboardAggregateSnapshot = 'list';
    aggregateSnapshotList.setAttribute('aria-label', text('本账号按时间排列的汇总快照', 'Aggregate snapshots for this account, in time order'));
    panel.appendChild(aggregateSnapshotList);
    aggregateSnapshotOutput = create('div', undefined, 'panel-dashboard-v2-aggregate-snapshot-comparison');
    aggregateSnapshotOutput.dataset.dashboardAggregateSnapshot = 'comparison';
    aggregateSnapshotOutput.setAttribute('role', 'region');
    aggregateSnapshotOutput.setAttribute('aria-label', text('汇总快照比较结果', 'Aggregate snapshot comparison results'));
    panel.appendChild(aggregateSnapshotOutput);
    updateAggregateSnapshotTrendMetric();
    return panel;
  }
  function renderAggregateSnapshotPanel(data, filtered = false) {
    if (!aggregateSnapshotPanel) return;
    aggregateSnapshotCurrentData = data || null;
    aggregateSnapshotCurrentFiltered = Boolean(filtered);
    syncAggregateSnapshotOwner();
    const owner = aggregateSnapshotOwner;
    const blocked = !owner || aggregateSnapshotWriteBlocked || owner !== currentProfileOwner();
    const writesBlocked = blocked || !aggregateSnapshotLockAvailable();
    aggregateSnapshotSave.textContent = text('保存当前汇总', 'Save current aggregate');
    aggregateSnapshotClear.textContent = aggregateSnapshotClearPending
      ? text('再次确认清除', 'Confirm clear history') : text('清除本机历史', 'Clear local history');
    aggregateSnapshotSave.disabled = writesBlocked || !canCaptureAggregateSnapshot(data, filtered, owner);
    aggregateSnapshotClear.disabled = writesBlocked || !aggregateSnapshots.length;
    aggregateSnapshotList.replaceChildren();
    if (!owner) aggregateSnapshotList.appendChild(create('li', text('登录并授权后显示此账号的本机快照。', 'Sign in and authorize to view this account’s local snapshots.')));
    else if (aggregateSnapshotWriteBlocked) aggregateSnapshotList.appendChild(create('li', text('存档不可读取或已损坏；原内容保持不变。', 'The archive is unreadable or invalid; original content remains unchanged.')));
    else if (!aggregateSnapshots.length) aggregateSnapshotList.appendChild(create('li', text('尚无已保存的汇总快照。', 'No aggregate snapshots have been saved.')));
    for (const snapshot of aggregateSnapshots.slice().reverse()) {
      const item = create('li', undefined, 'panel-dashboard-v2-aggregate-snapshot-item');
      item.appendChild(create('strong', snapshot.capturedAt));
      item.appendChild(create('span', text(`${snapshot.metrics.nodes} 个节点 · ${snapshot.metrics.sources} 个来源`,
        `${snapshot.metrics.nodes} nodes · ${snapshot.metrics.sources} sources`)));
      item.appendChild(create('span', snapshot.metrics.evidence.failureRate === null
        ? text('7 日测活无样本', 'No 7-day probe samples')
        : text(`7 日失败比例 ${snapshot.metrics.evidence.failureRate.toFixed(1)}%`, `7-day failure share ${snapshot.metrics.evidence.failureRate.toFixed(1)}%`)));
      aggregateSnapshotList.appendChild(item);
    }
    const options = aggregateSnapshots.slice().reverse();
    const usableIds = new Set(options.map(item => item.id));
    if (!usableIds.has(aggregateSnapshotBaselineId)) aggregateSnapshotBaselineId = options.length > 1 ? options[1].id : '';
    if (!usableIds.has(aggregateSnapshotTargetId)) aggregateSnapshotTargetId = options[0]?.id || '';
    const fillSelect = (select, selectedId, placeholder) => {
      select.replaceChildren();
      const option = create('option', placeholder); option.value = ''; select.appendChild(option);
      for (const snapshot of options) {
        const item = create('option', `${snapshot.capturedAt} · ${snapshot.metrics.nodes} ${text('节点', 'nodes')}`);
        item.value = snapshot.id; select.appendChild(item);
      }
      select.value = selectedId;
      select.disabled = blocked || options.length < 2;
    };
    fillSelect(aggregateSnapshotBaseline, aggregateSnapshotBaselineId, text('选择基准', 'Choose baseline'));
    fillSelect(aggregateSnapshotTarget, aggregateSnapshotTargetId, text('选择目标', 'Choose target'));
    updateAggregateSnapshotCompareButton();
    updateAggregateSnapshotTrendMetric();
    renderAggregateSnapshotTrend();
    aggregateSnapshotStatus.textContent = aggregateSnapshotMessage || (!owner
      ? text('快照仅在已授权账号下可见。', 'Snapshots are visible only for an authorized account.')
        : !aggregateSnapshotLockAvailable()
          ? text('浏览器不支持安全的跨标签写锁；本机存档保持只读。', 'This browser lacks safe cross-tab write locks; the local archive remains read-only.')
        : aggregateSnapshotWriteBlocked
        ? text('存档受保护：写入与比较已禁用。', 'Archive protection is active: writes and comparisons are disabled.')
        : !data?.nodesLoaded || !data?.sourcesLoaded
          ? text('完整加载节点与来源后，可显式保存汇总快照。', 'Load both nodes and sources before explicitly saving an aggregate snapshot.')
          : aggregateSnapshotCurrentFiltered || dependencies.filtered?.()
            ? text('存在节点筛选；当前数据不会存入不兼容的快照。', 'A node filter is active; the current data will not be saved as an incompatible snapshot.')
            : text(`最多保留 ${aggregateSnapshotLimit} 次未筛选本机观察；无样本和未知值不会伪装为 0。`,
              `Keep at most ${aggregateSnapshotLimit} unfiltered local observations; missing samples and unknown values are never presented as zero.`));
    renderAggregateSnapshotComparison();
    aggregateSnapshotPanel.hidden = !owner || dependencies.authorized?.() !== true;
  }

  function restoreWidgetFocus(widgetId, action, dashboardControl) {
    if (!widgetId) return;
    const widget = [...(content?.children || [])].find(item => item.dataset.dashboardWidget === widgetId);
    if (!widget) { if (action || dashboardControl) resetLayoutButton?.focus?.({ preventScroll: true }); return; }
    if (dashboardControl && widgetId === 'evidence') {
      dashboardGroupControls.get(dashboardControl)?.focus?.({ preventScroll: true });
      return;
    }
    if (!action) return;
    const selector = action === 'drag' ? '.panel-dashboard-v2-drag' : `[data-layout-move="${action.slice(5)}"]`;
    let replacement = widget.querySelector?.(selector);
    if (replacement?.disabled) replacement = widget.querySelector?.('[data-layout-move="earlier"]:not(:disabled)') || widget.querySelector?.('[data-layout-move="later"]:not(:disabled)');
    replacement?.focus?.({ preventScroll: true });
  }

  function clear() {
    summaryCopyRevision++;
    profileShareRevision++;
    aggregateSnapshotGeneration++;
    if (!root) return;
    profileFileReadToken++;
    if (keyboardReorder) cancelKeyboardReorder();
    content.replaceChildren(); content.setAttribute('aria-busy', 'false');
    status.textContent = ''; root.hidden = true;
    profileOwner = null;
    profileSnapshot = undefined;
    profileEntries = [];
    aggregateSnapshotOwner = null;
    aggregateSnapshotRaw = undefined;
    aggregateSnapshots = [];
    aggregateSnapshotWriteBlocked = false;
    aggregateSnapshotMessage = '';
    aggregateSnapshotClearPending = '';
    aggregateSnapshotBaselineId = '';
    aggregateSnapshotTargetId = '';
    aggregateSnapshotComparisonRequested = false;
    aggregateSnapshotTrendMetricId = 'nodes';
    aggregateSnapshotTrendPointButtons = new Map();
    dashboardGroupDimension = 'source';
    dashboardGroupLeft = '';
    dashboardGroupRight = '';
    dashboardGroupControls = new Map();
    if (aggregateSnapshotPanel) aggregateSnapshotPanel.hidden = true;
    profileHistory = { undo: [], redo: [] };
    profileHistorySnapshot = undefined;
    profileHistoryBlocked = false;
    profileHistoryPointButtons.clear();
    profileHistoryList?.replaceChildren();
    if (profileHistoryStatus) profileHistoryStatus.textContent = '';
    stagedProfileImport = null;
    selectedProfileVersionPreview = false;
    selectedProfileVersionComparison = false;
    selectedProfileName = '';
    pendingProfileDelete = '';
    pendingProfileBatchDelete = '';
    selectedBatchProfiles.clear();
    profileBatchInputs.clear();
    profileWriteBlocked = false;
    if (profileList) {
      const placeholder = create('option', text('选择本机布局方案', 'Choose a local layout profile'));
      placeholder.value = '';
      profileList.replaceChildren(placeholder);
      profileList.value = '';
      profileList.disabled = true;
      profileSearch.value = '';
      profileSearch.disabled = true;
      profileSort.value = 'saved';
      profileSort.disabled = true;
      profileTags.value = '';
      profileTags.disabled = true;
      profileName.value = '';
      profileName.disabled = true;
      profileStatus.textContent = '';
      profileSave.disabled = profileApply.disabled = profileUpdate.disabled = profileDelete.disabled = true;
      profileUndo.disabled = profileRedo.disabled = true;
      profileJson.value = '';
      profileFile.value = ''; profileFile.disabled = true;
      profileExport.disabled = profileImportPreview.disabled = profileImportApply.disabled = profileImportRename.disabled = profileImportSkip.disabled = true;
      profileShare.disabled = profileFavorite.disabled = true;
      profileVersionList.disabled = profileVersionCompareList.disabled = profileVersionPreviewButton.disabled = profileVersionCompareButton.disabled = profileVersionRestoreButton.disabled = true;
      profileVersionCompareList.value = 'current';
      profileBatchAll.checked = false;
      profileBatchAll.indeterminate = false;
      profileBatchAll.disabled = true;
      profileBatchList.replaceChildren();
      profileBatchDelete.disabled = true;
      profileBatchSummary.textContent = '';
      profileDelete.textContent = text('删除所选方案', 'Delete selected profile');
    }
  }
  function refresh(announce = false) {
    if (!root || dependencies.authorized?.() !== true) { clear(); return null; }
    syncLayoutProfileOwner();
    root.setAttribute('aria-label', text('仪表盘总览', 'Dashboard overview'));
    heading.textContent = text('面板仪表盘', 'Panel dashboard');
    note.textContent = text('刷新只汇总本页已加载的节点和来源，无需额外请求。', 'Refresh uses nodes and sources already loaded on this page. No extra requests.');
    button.textContent = text('刷新仪表盘', 'Refresh dashboard');
    copyButton.textContent = text('复制安全摘要', 'Copy safe summary');
    copyButton.disabled = false;
    const data = analyze(dependencies.getNodes?.(), dependencies.getSubs?.());
    render(data, dependencies.filtered?.());
    status.textContent = '';
    if (announce) {
      const nodes = data.nodesLoaded ? data.total + text(' 个节点', ' nodes') : text('节点列表尚未加载', 'node list not loaded');
      const sources = data.sourcesLoaded ? data.sources + text(' 个来源', ' sources') : text('来源列表尚未加载', 'source list not loaded');
      status.textContent = data.nodesLoaded && data.sourcesLoaded
        ? text('仪表盘已刷新，包含 ', 'Dashboard refreshed with ') + nodes + text('和 ', ' and ') + sources + text('。', '.')
        : nodes + text('，', ', ') + sources + text('。', '.');
    }
    root.hidden = false;
    return data;
  }
  function update() { refresh(); }
  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section', undefined, 'panel-dashboard-v2');
    heading = create('h2'); note = create('p');
    button = create('button', undefined, 'btn btn-ghost'); button.type = 'button'; button.addEventListener('click', () => refresh(true));
    copyButton = create('button', undefined, 'btn btn-ghost'); copyButton.type = 'button'; copyButton.addEventListener('click', () => { void copySummary(); });
    status = create('p', undefined, 'panel-dashboard-v2-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
    loadLayout();
    resetLayoutButton = create('button', undefined, 'btn btn-ghost btn-sm panel-dashboard-v2-reset-layout'); resetLayoutButton.type = 'button';
    resetLayoutButton.addEventListener('click', resetLayout);
    const actions = create('div', undefined, 'panel-dashboard-v2-actions'); actions.append(button, copyButton);
    actions.addEventListener('click', event => { if (!event || event.target === actions) refresh(true); });
    content = create('div'); content.setAttribute('aria-busy', 'true'); root.append(heading, note, actions, status, content);
    root.appendChild(resetLayoutButton);
    resetLayoutButton.textContent = text('恢复默认看板顺序', 'Reset dashboard order');
    profilePanel = create('details', undefined, 'panel-dashboard-v2-profiles');
    profileSummary = create('summary', text('本机布局方案', 'Local layout profiles'));
    const profileHelp = create('p', text(`按账号保存最多 8 份组件顺序，可用标签、名称搜索和收藏置顶；按 / 聚焦搜索，Enter 选择首项，Escape 清空或关闭。不包含节点数据或当前筛选；恢复历史版本只修改方案，需单独应用到看板。`,
      `Save up to 8 widget orders per account with tags, search, and favorite pins. Press / to search, Enter to choose the first result, and Escape to clear or close. Profiles omit node data and filters; restoring a version edits the profile only and must be applied separately.`));
    const profileControls = create('div', undefined, 'panel-dashboard-v2-profile-controls');
    const profileSearchLabel = create('label', text('搜索方案名称或标签', 'Search profile names or tags'));
    profileSearch = create('input'); profileSearch.type = 'search'; profileSearch.autocomplete = 'off';
    profileSearch.value = '';
    profileSearch.dataset.dashboardLayoutProfile = 'search';
    profileSearch.setAttribute('aria-label', text('搜索布局方案名称或标签', 'Search layout profile names or tags'));
    profileSearch.setAttribute('aria-keyshortcuts', '/ Escape ArrowDown Enter');
    profileSearchLabel.appendChild(profileSearch);
    profileSearchStatus = create('p', undefined, 'panel-dashboard-v2-profile-search-status');
    profileSearchStatus.dataset.dashboardLayoutProfile = 'search-status';
    profileSearchStatus.setAttribute('role', 'status'); profileSearchStatus.setAttribute('aria-live', 'polite'); profileSearchStatus.setAttribute('aria-atomic', 'true');
    profileSearchStatus.id = 'panel-dashboard-v2-profile-search-status';
    profileSearch.setAttribute('aria-describedby', profileSearchStatus.id);
    const profileSortLabel = create('label', text('排序方式', 'Sort profiles'));
    profileSort = create('select'); profileSort.value = 'saved'; profileSort.dataset.dashboardLayoutProfile = 'sort';
    profileSort.setAttribute('aria-label', text('布局方案排序方式；收藏项始终置顶', 'Sort layout profiles; favorites always stay pinned'));
    [['saved', '保存顺序', 'Saved order'], ['name', '名称 A–Z', 'Name A–Z']].forEach(([value, zh, en]) => {
      const option = create('option', label([zh, en])); option.value = value; profileSort.appendChild(option);
    });
    profileSort.addEventListener('change', () => {
      renderLayoutProfileControls();
      profileSort.focus?.({ preventScroll: true });
    });
    profileSortLabel.appendChild(profileSort);
    profileControls.append(profileSearchLabel, profileSortLabel, profileSearchStatus);
    const profileListLabel = create('label', text('选择布局方案', 'Select layout profile'));
    profileList = create('select');
    profileList.dataset.dashboardLayoutProfile = 'list';
    profileList.setAttribute('aria-label', text('选择本机仪表盘布局方案', 'Choose a local dashboard layout profile'));
    const profilePlaceholder = create('option', text('选择本机布局方案', 'Choose a local layout profile'));
    profilePlaceholder.value = '';
    profileList.appendChild(profilePlaceholder);
    profileListLabel.appendChild(profileList);
    const profileNameLabel = create('label', text('方案名称（最多 32 字符）', 'Profile name (up to 32 characters)'));
    profileName = create('input');
    profileName.type = 'text'; profileName.maxLength = layoutProfileNameLimit; profileName.autocomplete = 'off';
    profileName.dataset.dashboardLayoutProfile = 'name';
    profileName.setAttribute('aria-label', text('仪表盘布局方案名称', 'Dashboard layout profile name'));
    profileNameLabel.appendChild(profileName);
    const profileTagsLabel = create('label', text(`方案标签（逗号分隔，最多 ${layoutProfileTagLimit} 个）`, `Profile tags (comma-separated, up to ${layoutProfileTagLimit})`));
    profileTags = create('input'); profileTags.type = 'text'; profileTags.maxLength = layoutProfileTagLimit * (layoutProfileTagLengthLimit + 1);
    profileTags.value = '';
    profileTags.autocomplete = 'off'; profileTags.dataset.dashboardLayoutProfile = 'tags';
    profileTags.setAttribute('aria-label', text('布局方案标签，以逗号分隔', 'Layout profile tags, separated by commas'));
    profileTagsLabel.appendChild(profileTags);
    profileControls.append(profileListLabel, profileNameLabel, profileTagsLabel);
    const profileBatchPanel = create('section', undefined, 'panel-dashboard-v2-profile-batch');
    profileBatchPanel.setAttribute('role', 'group');
    profileBatchPanel.setAttribute('aria-labelledby', 'panel-dashboard-v2-profile-batch-title');
    const profileBatchTitle = create('h3', text('批量管理布局方案', 'Batch-manage layout profiles'));
    profileBatchTitle.id = 'panel-dashboard-v2-profile-batch-title';
    profileBatchPanel.appendChild(profileBatchTitle);
    profileBatchPanel.appendChild(create('p', text('勾选多份方案后可一次性删除；操作需要二次确认，不会改变正在使用的看板顺序。',
      'Select multiple profiles for one confirmed deletion. This does not change the active dashboard order.')));
    const profileBatchSelectAllLabel = create('label', undefined, 'panel-dashboard-v2-profile-batch-all');
    profileBatchAll = create('input'); profileBatchAll.type = 'checkbox';
    profileBatchAll.dataset.dashboardLayoutProfile = 'batch-all';
    profileBatchAll.setAttribute('aria-label', text('全选或取消全选布局方案', 'Select or clear all layout profiles'));
    profileBatchSelectAllLabel.append(profileBatchAll, create('span', text('全选可见方案', 'Select all listed profiles')));
    profileBatchPanel.appendChild(profileBatchSelectAllLabel);
    profileBatchList = create('div', undefined, 'panel-dashboard-v2-profile-batch-list');
    profileBatchList.setAttribute('role', 'group');
    profileBatchList.setAttribute('aria-labelledby', 'panel-dashboard-v2-profile-batch-title');
    profileBatchPanel.appendChild(profileBatchList);
    profileBatchSummary = create('p', undefined, 'panel-dashboard-v2-profile-batch-summary');
    profileBatchSummary.dataset.dashboardLayoutProfile = 'batch-summary';
    profileBatchSummary.setAttribute('role', 'status');
    profileBatchSummary.setAttribute('aria-live', 'polite');
    profileBatchSummary.setAttribute('aria-atomic', 'true');
    profileBatchPanel.appendChild(profileBatchSummary);
    const profileBatchActions = create('div', undefined, 'panel-dashboard-v2-profile-batch-actions');
    profileBatchDelete = create('button', undefined, 'btn btn-ghost btn-sm');
    profileBatchDelete.type = 'button';
    profileBatchDelete.dataset.dashboardLayoutProfile = 'batch-delete';
    profileBatchDelete.addEventListener('click', deleteSelectedLayoutProfiles);
    profileBatchActions.appendChild(profileBatchDelete);
    profileBatchPanel.appendChild(profileBatchActions);
    profileBatchAll.addEventListener('change', () => {
      const visibleNames = visibleLayoutProfiles().map(profile => profile.name);
      for (const name of visibleNames) {
        if (profileBatchAll.checked) selectedBatchProfiles.add(name);
        else selectedBatchProfiles.delete(name);
      }
      pendingProfileBatchDelete = '';
      renderLayoutProfileControls();
      profileBatchAll.focus?.({ preventScroll: true });
    });
    profileList.addEventListener('change', () => {
      selectLayoutProfile(profileList.value);
      profileList.focus?.({ preventScroll: true });
    });
    profileSearch.addEventListener('input', () => {
      pendingProfileBatchDelete = '';
      pendingProfileDelete = '';
      renderLayoutProfileControls();
      profileSearch.focus?.({ preventScroll: true });
    });
    profileSearch.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault?.();
        if (profileSearch.value) {
          profileSearch.value = '';
          pendingProfileBatchDelete = '';
          pendingProfileDelete = '';
          renderLayoutProfileControls();
          profileSearch.focus?.({ preventScroll: true });
        } else {
          profilePanel.open = false;
          profileSummary.focus?.({ preventScroll: true });
        }
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'Enter' && event.key !== 'ArrowUp') return;
      const matches = visibleLayoutProfiles();
      if (!matches.length) return;
      event.preventDefault?.();
      const choice = event.key === 'ArrowUp' ? matches.at(-1) : matches[0];
      selectLayoutProfile(choice.name);
      if (event.key === 'Enter') profileApply.focus?.({ preventScroll: true });
      else profileList.focus?.({ preventScroll: true });
    });
    profilePanel.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229 || event.key !== '/') return;
      const tagName = String(event.target?.tagName || '').toLowerCase();
      if (['input', 'textarea', 'select', 'button'].includes(tagName)) return;
      event.preventDefault?.();
      profilePanel.open = true;
      profileSearch.focus?.({ preventScroll: true });
    });
    profileName.addEventListener('input', () => {
      profileFileReadToken++;
      renderLayoutProfileControls();
    });
    profileTags.addEventListener('input', () => renderLayoutProfileControls());
    profileVersionList = create('select');
    profileVersionList.dataset.dashboardLayoutProfile = 'version-list';
    profileVersionList.setAttribute('aria-label', text('所选布局方案的历史版本', 'Saved versions of the selected layout profile'));
    profileVersionList.addEventListener('change', () => {
      selectedProfileVersionPreview = false;
      selectedProfileVersionComparison = false;
      renderLayoutProfileControls();
      profileVersionList.focus?.({ preventScroll: true });
    });
    profileVersionCompareList = create('select');
    profileVersionCompareList.dataset.dashboardLayoutProfile = 'version-compare-list';
    profileVersionCompareList.setAttribute('aria-label', text('比较目标布局版本', 'Target layout version for comparison'));
    profileVersionCompareList.addEventListener('change', () => {
      selectedProfileVersionComparison = false;
      renderLayoutProfileControls();
      profileVersionCompareList.focus?.({ preventScroll: true });
    });
    const profileAction = (kind, chinese, english) => {
      const action = create('button', text(chinese, english), 'btn btn-ghost btn-sm');
      action.type = 'button'; action.dataset.dashboardLayoutProfile = kind;
      action.addEventListener('click', kind === 'save' ? saveLayoutProfile : kind === 'apply' ? applyLayoutProfile :
        kind === 'update' ? updateLayoutProfile : kind === 'delete' ? deleteLayoutProfile :
          kind === 'undo' ? undoLayoutProfile : kind === 'favorite' ? toggleLayoutProfileFavorite : redoLayoutProfile);
      profileControls.appendChild(action);
      return action;
    };
    profileSave = profileAction('save', '保存新方案', 'Save new profile');
    profileApply = profileAction('apply', '应用所选方案', 'Apply selected profile');
    profileUpdate = profileAction('update', '更新名称/顺序', 'Update name/order');
    profileDelete = profileAction('delete', '删除所选方案', 'Delete selected profile');
    profileFavorite = profileAction('favorite', '收藏置顶', 'Favorite and pin');
    profileUndo = profileAction('undo', '撤销应用', 'Undo apply');
    profileRedo = profileAction('redo', '重做应用', 'Redo apply');
    profileHistoryPanel = create('section', undefined, 'panel-dashboard-v2-layout-history');
    profileHistoryPanel.setAttribute('role', 'group');
    profileHistoryPanel.setAttribute('aria-labelledby', 'panel-dashboard-v2-layout-history-title');
    profileHistoryPanel.tabIndex = -1;
    const profileHistoryTitle = create('h3', text('布局应用历史', 'Applied layout history'));
    profileHistoryTitle.id = 'panel-dashboard-v2-layout-history-title';
    profileHistoryPanel.appendChild(profileHistoryTitle);
    profileHistoryPanel.appendChild(create('p', text('按时间查看最近五步应用或跳转；组件位置变化按顺序差异计数。选择历史点会生成可撤销的新步骤。',
      'Review the latest five applies or jumps by time. Position changes count widgets whose order differs; choosing a history point creates a new undoable step.')));
    profileHistoryStatus = create('p', undefined, 'panel-dashboard-v2-layout-history-status');
    profileHistoryStatus.dataset.dashboardLayoutProfile = 'history-status';
    profileHistoryStatus.setAttribute('role', 'status');
    profileHistoryStatus.setAttribute('aria-live', 'polite');
    profileHistoryStatus.setAttribute('aria-atomic', 'true');
    profileHistoryPanel.appendChild(profileHistoryStatus);
    profileHistoryList = create('ol', undefined, 'panel-dashboard-v2-layout-history-list');
    profileHistoryList.dataset.dashboardLayoutProfile = 'history-list';
    profileHistoryList.tabIndex = -1;
    profileHistoryList.setAttribute('aria-label', text('按时间排列的布局历史状态', 'Layout history states in time order'));
    profileHistoryPanel.appendChild(profileHistoryList);
    const versionPanel = create('section', undefined, 'panel-dashboard-v2-profile-versions');
    versionPanel.setAttribute('role', 'group');
    versionPanel.setAttribute('aria-labelledby', 'panel-dashboard-v2-profile-versions-title');
    const versionTitle = create('h3', text('方案版本历史', 'Profile version history'));
    versionTitle.id = 'panel-dashboard-v2-profile-versions-title';
    versionPanel.appendChild(versionTitle);
    versionPanel.appendChild(create('p', text(`每份方案保留最近 ${layoutProfileVersionLimit} 个旧顺序；恢复只更新方案，需要单独应用到看板。`,
      `Keep the latest ${layoutProfileVersionLimit} prior orders per profile. Restoring edits the profile only; apply it separately to the dashboard.`)));
    const versionLabel = create('label', text('历史版本', 'Saved version'));
    versionLabel.appendChild(profileVersionList);
    versionPanel.appendChild(versionLabel);
    const versionCompareLabel = create('label', text('比较目标版本（当前方案或另一历史版本）', 'Compare with (current profile or another history version)'));
    versionCompareLabel.appendChild(profileVersionCompareList);
    versionPanel.appendChild(versionCompareLabel);
    const versionActions = create('div', undefined, 'panel-dashboard-v2-profile-version-actions');
    const versionAction = (kind, chinese, english, callback) => {
      const action = create('button', text(chinese, english), 'btn btn-ghost btn-sm');
      action.type = 'button'; action.dataset.dashboardLayoutProfile = kind;
      action.addEventListener('click', callback);
      versionActions.appendChild(action);
      return action;
    };
    profileVersionPreviewButton = versionAction('version-preview', '预览此版本差异', 'Preview version difference', previewLayoutProfileVersion);
    profileVersionCompareButton = versionAction('version-compare', '比较两个版本', 'Compare two versions', previewLayoutProfileComparison);
    profileVersionRestoreButton = versionAction('version-restore', '恢复为所选方案', 'Restore to selected profile', restoreLayoutProfileVersion);
    versionPanel.appendChild(versionActions);
    const profileTransfer = create('section', undefined, 'panel-dashboard-v2-profile-transfer');
    profileTransfer.appendChild(create('h3', text('JSON 导入 / 导出', 'JSON import / export')));
    profileTransfer.appendChild(create('p', text('分享或导出单份方案时包含方案名、标签和完整组件顺序，不含账号、节点、来源或历史版本。JSON 使用字段白名单且上限 8 KiB；剪贴板不可用时可手动复制文本框内容。',
      'Share or export one profile at a time with its name, tags, and complete widget order; account, node, source, and version history data are excluded. JSON uses an allowlist and an 8 KiB limit. Copy from the text box if clipboard access is unavailable.')));
    const profileJsonLabel = create('label', text('布局方案 JSON', 'Layout profile JSON'));
    profileJson = create('textarea'); profileJson.rows = 8; profileJson.maxLength = layoutTransferByteLimit;
    profileJson.dataset.dashboardLayoutProfile = 'json';
    profileJson.setAttribute('aria-label', text('导入或复制布局方案 JSON', 'Paste or copy layout profile JSON'));
    profileJson.addEventListener('input', () => {
      profileFileReadToken++;
      stagedProfileImport = null;
      selectedProfileVersionPreview = false;
      selectedProfileVersionComparison = false;
      renderLayoutProfileControls();
    });
    profileJsonLabel.appendChild(profileJson); profileTransfer.appendChild(profileJsonLabel);
    const profileFileLabel = create('label', text('或选择 JSON 文件（最大 8 KiB）', 'Or choose a JSON file (maximum 8 KiB)'));
    profileFile = create('input'); profileFile.type = 'file'; profileFile.accept = '.json,application/json';
    profileFile.dataset.dashboardLayoutProfile = 'file';
    profileFile.setAttribute('aria-label', text('选择仪表盘布局 JSON 文件', 'Choose dashboard layout JSON file'));
    profileFile.addEventListener('change', loadLayoutProfileFile);
    profileFileLabel.appendChild(profileFile); profileTransfer.appendChild(profileFileLabel);
    const transferActions = create('div', undefined, 'panel-dashboard-v2-profile-transfer-actions');
    const transferAction = (kind, chinese, english, callback) => {
      const action = create('button', text(chinese, english), 'btn btn-ghost btn-sm');
      action.type = 'button'; action.dataset.dashboardLayoutProfile = kind;
      action.addEventListener('click', callback);
      transferActions.appendChild(action);
      return action;
    };
    profileExport = transferAction('export', '导出所选方案 JSON', 'Export selected profile JSON', exportLayoutProfile);
    profileShare = transferAction('share', '复制分享 JSON', 'Copy share JSON', () => { void shareLayoutProfile(); });
    profileImportPreview = transferAction('import-preview', '预览导入差异', 'Preview import changes', previewLayoutProfileImport);
    profileImportApply = transferAction('import-apply', '导入方案', 'Import profile', () => finishLayoutProfileImport('overwrite'));
    profileImportRename = transferAction('import-rename', '以新名称导入', 'Import with a new name', () => finishLayoutProfileImport('rename'));
    profileImportSkip = transferAction('import-skip', '跳过导入', 'Skip import', () => finishLayoutProfileImport('skip'));
    profileTransfer.appendChild(transferActions);
    profilePreview = create('section', undefined, 'panel-dashboard-v2-profile-preview');
    profilePreview.dataset.dashboardLayoutProfile = 'preview';
    profilePreview.setAttribute('role', 'group');
    profilePreview.setAttribute('aria-labelledby', 'panel-dashboard-v2-profile-preview-title');
    profilePreviewTitle = create('h3', text('应用前位置差异', 'Position changes before applying'));
    profilePreviewTitle.id = 'panel-dashboard-v2-profile-preview-title';
    profilePreviewSummary = create('p', text('选择一份本机布局方案以查看位置差异。', 'Choose a local layout profile to preview position changes.'));
    profilePreviewSummary.dataset.dashboardLayoutProfile = 'preview-summary';
    profilePreviewSummary.setAttribute('role', 'status');
    profilePreviewSummary.setAttribute('aria-live', 'polite');
    profilePreviewSummary.setAttribute('aria-atomic', 'true');
    profilePreviewList = create('ol', undefined, 'panel-dashboard-v2-profile-preview-list');
    profilePreviewList.setAttribute('aria-label', text('组件当前位置与应用后位置', 'Current and applied widget positions'));
    profilePreview.append(profilePreviewTitle, profilePreviewSummary, profilePreviewList);
    profileList.disabled = profileSearch.disabled = profileSort.disabled = profileName.disabled = profileTags.disabled = true;
    profileSave.disabled = profileApply.disabled = profileUpdate.disabled = profileDelete.disabled = true;
    profileStatus = create('p', undefined, 'panel-dashboard-v2-profile-status');
    profileStatus.dataset.dashboardLayoutProfile = 'status';
    profileStatus.setAttribute('role', 'status');
    profileStatus.setAttribute('aria-live', 'polite');
    profilePanel.append(profileSummary, profileHelp, profileControls, profileHistoryPanel, profileBatchPanel, versionPanel, profileTransfer, profilePreview, profileStatus);
    root.appendChild(profilePanel);
    aggregateSnapshotPanel = buildAggregateSnapshotPanel();
    root.appendChild(aggregateSnapshotPanel);
    refresh(); parent.appendChild(root); return root;
  }
  function bind(value) { clear(); dependencies = value || {}; }
  globalThis.SubHubPanelDashboardV2 = Object.freeze({ bind, analyze, mount, refresh, update, clear, render, formatBytes, moveWidget, resetLayout, summaryText, copySummary });
})();
