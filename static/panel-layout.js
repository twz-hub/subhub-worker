'use strict';

(() => {
  const text = (zh, en) => globalThis.SubHubI18n?.getLang?.() === 'en' ? en : zh;
  const ids = ['panelRegionsMount', 'panelWeeklyReportMount', 'panelHealthCalendarMount', 'healthAnalyticsMount', 'healthTrendsMount', 'panelObservationsMount', 'panelSyncTimelineMount', 'panelChartPngMount'];
  const labels = ['地区分布', '健康周报', '健康日历', '健康分析', '健康趋势', '运维观察', '同步时间线', 'PNG 导出'];
  const englishLabels = ['Regions', 'Health weekly report', 'Health calendar', 'Health analytics', 'Health trends', 'Operations observations', 'Sync timeline', 'PNG export'];
  const presets = Object.freeze({
    overview: ids.slice(),
    health: ['panelHealthCalendarMount', 'healthAnalyticsMount', 'healthTrendsMount', 'panelWeeklyReportMount', 'panelRegionsMount', 'panelObservationsMount', 'panelSyncTimelineMount', 'panelChartPngMount'],
    operations: ['panelObservationsMount', 'panelSyncTimelineMount', 'panelWeeklyReportMount', 'healthTrendsMount', 'panelHealthCalendarMount', 'panelRegionsMount', 'healthAnalyticsMount', 'panelChartPngMount'],
  });
  const presetNames = { overview: ['总览', 'Overview'], health: ['健康分析', 'Health'], operations: ['运维', 'Operations'], custom: ['自定义', 'Custom'] };
  const moduleLabel = id => text(labels[ids.indexOf(id)], englishLabels[ids.indexOf(id)]);
  const storageKey = 'subhub_panel_layout_v1';
  const historyStorageKey = 'subhub_panel_layout_history_v1';
  const libraryStorageKey = 'subhub_panel_layout_library_v1';
  const historyLimit = 10;
  const libraryLimit = 20;
  const libraryBytes = 12288;
  const historyBytes = 8192;
  const archiveStates = new Map();
  const drafts = new Map();
  let dependencies = {}, root = null, status = null, owner = null, ownerAccount = null, generation = 0, enabled = false, order = ids.slice(), activePreset = 'overview', persisted = true, history = [], redoStack = [];
  let library = [], librarySearch = '', libraryTag = '', librarySort = 'updated', librarySelected = new Set(), deleteArmed = false, librarySequence = 0, announcement = '';
  const authorized = () => dependencies.authorized?.() === true;
  function accountId() {
    try {
      const value = dependencies.getUser?.() ?? dependencies.account?.();
      const raw = typeof value === 'string' ? value : value?.id;
      const normalized = typeof raw === 'string' ? raw.trim().slice(0, 96) : '';
      if (normalized && normalized.length <= 96) { encodeURIComponent(normalized); return normalized; }
    } catch {}
    return dependencies.getUser || dependencies.account ? null : 'default';
  }
  const scopedKey = base => `${base}:${encodeURIComponent(accountId())}`;
  const current = () => authorized() && ownerAccount !== null && owner === dependencies.epoch?.() && ownerAccount === accountId();
  const create = (tag, value) => { const element = document.createElement(tag); if (value !== undefined) element.textContent = value; return element; };
  const setAction = (element, action) => { element.setAttribute('data-layout-action', action); element.setAttribute('data-layout-focus', action); return element; };
  const safeString = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
  const attribute = (element, name) => element?.getAttribute?.(name) ?? element?.attributes?.[name]?.value ?? element?.attributes?.[name];
  const sameLayout = (first, second) => first.preset === second.preset && first.order.every((id, index) => id === second.order[index]);
  const byteLength = value => { try { return encodeURIComponent(value).replace(/%[a-f\d]{2}/gi, '_').length; } catch { return Infinity; } };
  const tagsFrom = value => [...new Set((typeof value === 'string' ? value : '').split(/[,，]/).map(tag => safeString(tag, 24)).filter(Boolean))].slice(0, 8);
  function normalize(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || ![1, 2].includes(value.version) || !Object.hasOwn(value, 'order') || !Array.isArray(value.order) || value.order.length !== ids.length || new Set(value.order).size !== ids.length || !value.order.every(id => ids.includes(id))) return null;
    if (value.version === 1 && Object.keys(value).length === 2) return { version: 2, preset: 'custom', order: value.order.slice() };
    if (value.version !== 2 || Object.keys(value).length !== 3 || !['overview', 'health', 'operations', 'custom'].includes(value.preset)) return null;
    const order = value.order.slice();
    if (value.preset !== 'custom' && order.some((id, index) => id !== presets[value.preset][index])) return null;
    return { version: 2, preset: value.preset, order };
  }
  function normalizeHistory(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1 || !Array.isArray(value.items) || !Array.isArray(value.redo) || value.items.length + value.redo.length > historyLimit || Object.keys(value).length !== 3) return null;
    const normalizeEntry = entry => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 6 || Object.keys(entry).some(key => !['order', 'preset', 'afterOrder', 'afterPreset', 'source', 'at'].includes(key)) || !['move', 'preset', 'reset', 'history-jump', 'redo', 'library'].includes(entry.source) || !Number.isSafeInteger(entry.at) || entry.at < 0 || entry.at > 8640000000000000) return null;
      const before = normalize({ version: 2, preset: entry.preset, order: entry.order });
      const after = normalize({ version: 2, preset: entry.afterPreset, order: entry.afterOrder });
      if (!before || !after) return null;
      return { order: before.order.slice(), preset: before.preset, afterOrder: after.order.slice(), afterPreset: after.preset, source: entry.source, at: entry.at };
    };
    const items = value.items.map(normalizeEntry), redo = value.redo.map(normalizeEntry);
    if (!items.every(Boolean) || !redo.every(Boolean)) return null;
    const connected = entries => entries.every((entry, index) => !index || sameLayout(entry, { order: entries[index - 1].afterOrder, preset: entries[index - 1].afterPreset }));
    if (!connected(items) || !connected(redo)) return null;
    return { items, redo };
  }
  function normalizeLibrary(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1 || !Array.isArray(value.items) || value.items.length > libraryLimit || Object.keys(value).length !== 2) return null;
    const names = new Set(), identifiers = new Set(), result = [];
    for (const item of value.items) {
      if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 7 || Object.keys(item).some(key => !['id', 'name', 'tags', 'favorite', 'updatedAt', 'order', 'preset'].includes(key)) || typeof item.id !== 'string' || !item.id || item.id.length > 80 || identifiers.has(item.id) || typeof item.name !== 'string') return null;
      const layout = normalize({ version: 2, preset: item.preset, order: item.order });
      const name = safeString(item.name, 40);
      if (!layout || !name || name !== item.name || names.has(name.toLocaleLowerCase()) || !Array.isArray(item.tags) || item.tags.length > 8 || !item.tags.every(tag => typeof tag === 'string' && tag && tag === safeString(tag, 24)) || new Set(item.tags).size !== item.tags.length || typeof item.favorite !== 'boolean' || !Number.isSafeInteger(item.updatedAt) || item.updatedAt < 0 || item.updatedAt > 8640000000000000) return null;
      names.add(name.toLocaleLowerCase()); identifiers.add(item.id);
      result.push({ id: item.id, name, tags: item.tags.slice(), favorite: item.favorite, updatedAt: item.updatedAt, order: layout.order.slice(), preset: layout.preset });
    }
    return result;
  }
  function readArchive(base, maxBytes, normalizer, fallback) {
    const archive = { key: scopedKey(base), raw: null, maxBytes, writable: true };
    archiveStates.set(base, archive);
    try {
      archive.raw = localStorage.getItem(archive.key) ?? null;
      if (archive.raw === null) return fallback;
      if (typeof archive.raw !== 'string' || byteLength(archive.raw) > maxBytes) throw new Error('invalid archive');
      const value = normalizer(JSON.parse(archive.raw));
      if (value === null) throw new Error('invalid archive');
      return value;
    } catch { archive.writable = false; persisted = false; return fallback; }
  }
  function archiveCurrent(base) {
    const archive = archiveStates.get(base);
    if (!current() || !archive?.writable) return false;
    try {
      if ((localStorage.getItem(archive.key) ?? null) === archive.raw) return true;
    } catch {}
    archive.writable = false; persisted = false; deleteArmed = false;
    setStatus(text('本机存档已变化或不可读取；为保留现有数据，请刷新后重试。', 'Local storage changed or cannot be read. Refresh before retrying to preserve existing data.'));
    return false;
  }
  function writeArchive(base, value) {
    if (!archiveCurrent(base)) { persisted = false; return false; }
    const archive = archiveStates.get(base);
    try {
      const payload = JSON.stringify(value);
      if (byteLength(payload) > archive.maxBytes) throw new Error('archive capacity');
      localStorage.setItem(archive.key, payload); archive.raw = payload; return true;
    } catch { persisted = false; return false; }
  }
  function saveHistory() {
    return writeArchive(historyStorageKey, { version: 1, items: history.slice(-historyLimit), redo: redoStack.slice(-historyLimit) });
  }
  function saveLibrary(items = library) {
    return writeArchive(libraryStorageKey, { version: 1, items });
  }
  function arrange() {
    if (!current()) return false;
    const dashboard = document.getElementById('page-dashboard');
    const nodes = ids.map(id => document.getElementById(id));
    if (!dashboard || nodes.some(node => !node || node.parentNode !== dashboard)) return false;
    const positions = Array.from(dashboard.children).filter(node => ids.includes(node.id));
    const markers = positions.map(node => {
      const marker = document.createComment('panel-layout-slot'); dashboard.insertBefore(marker, node); return marker;
    });
    for (const [index, id] of order.entries()) dashboard.insertBefore(nodes[ids.indexOf(id)], markers[index]);
    for (const marker of markers) marker.remove();
    return true;
  }
  function save() {
    return writeArchive(storageKey, { version: 2, preset: activePreset, order });
  }
  function move(id, target, focusTarget = id) {
    if (!current() || !enabled || !ids.includes(id) || !Number.isInteger(target) || target < 0 || target >= ids.length) return false;
    const previous = order.slice(), index = order.indexOf(id);
    if (index === target) return false;
    const previousPreset = activePreset;
    order.splice(index, 1); order.splice(target, 0, id);
    if (!arrange()) { order = previous; return false; }
    activePreset = 'custom';
    remember(previous, previousPreset, 'move', order, activePreset);
    save(); saveHistory(); render(focusTarget, id); return true;
  }
  function applyPreset(name) {
    if (!current() || !enabled || !Object.hasOwn(presets, name)) return false;
    if (activePreset === name) return false;
    const previousOrder = order, previousPreset = activePreset;
    order = presets[name].slice(); activePreset = name;
    if (!arrange()) { order = previousOrder; activePreset = previousPreset; return false; }
    remember(previousOrder, previousPreset, 'preset', order, activePreset);
    save(); saveHistory(); render('preset:' + name); return true;
  }
  function remember(value, preset, source = 'move', after = order, afterPreset = activePreset) {
    history.push({ order: value.slice(), preset, afterOrder: after.slice(), afterPreset, source, at: Date.now() });
    if (history.length > historyLimit) history.shift();
    redoStack = [];
  }
  function undo() {
    if (!current() || !enabled || !history.length || !archiveCurrent(storageKey) || !archiveCurrent(historyStorageKey)) return false;
    const latestOrder = order, latestPreset = activePreset;
    const snapshot = history.at(-1);
    order = snapshot.order.slice(); activePreset = snapshot.preset;
    if (!arrange()) { order = latestOrder; activePreset = latestPreset; return false; }
    history.pop();
    redoStack.push({ order: latestOrder.slice(), preset: latestPreset, afterOrder: snapshot.order.slice(), afterPreset: snapshot.preset, source: 'redo', at: Date.now() });
    save(); saveHistory(); render('undo'); return true;
  }
  function redo() {
    if (!current() || !enabled || !redoStack.length || !archiveCurrent(storageKey) || !archiveCurrent(historyStorageKey)) return false;
    const snapshot = redoStack.at(-1), previous = order.slice(), previousPreset = activePreset;
    order = snapshot.order.slice(); activePreset = snapshot.preset;
    if (!arrange()) { order = previous; activePreset = previousPreset; return false; }
    redoStack.pop(); history.push({ order: previous, preset: previousPreset, afterOrder: order.slice(), afterPreset: activePreset, source: 'redo', at: Date.now() });
    if (history.length > historyLimit) history.shift(); save(); saveHistory(); render('redo'); return true;
  }
  function jumpHistory(index) {
    if (!current() || !enabled || !Number.isInteger(index) || index < 0 || index >= history.length || !archiveCurrent(storageKey) || !archiveCurrent(historyStorageKey)) return false;
    const snapshot = history[index];
    if (snapshot.preset === activePreset && snapshot.order.every((id, position) => id === order[position])) return false;
    const previous = order.slice(), previousPreset = activePreset;
    order = snapshot.order.slice(); activePreset = snapshot.preset;
    if (!arrange()) { order = previous; activePreset = previousPreset; return false; }
    remember(previous, previousPreset, 'history-jump', order, activePreset); save(); saveHistory(); render('history-jump'); return true;
  }
  function actionName(source) {
    const names = { move: text('移动组件', 'Move component'), preset: text('应用预设', 'Apply preset'), reset: text('恢复默认', 'Restore default'), 'history-jump': text('跳回历史点', 'Jump to history'), redo: text('重做布局', 'Redo layout'), library: text('应用方案', 'Apply saved layout') };
    return names[source] || text('布局调整', 'Layout change');
  }
  function libraryItems() {
    const query = librarySearch.trim().toLocaleLowerCase(), tag = libraryTag.trim().toLocaleLowerCase();
    return library.filter(item => (!query || item.name.toLocaleLowerCase().includes(query) || item.tags.some(value => value.toLocaleLowerCase().includes(query))) && (!tag || item.tags.some(value => value.toLocaleLowerCase().includes(tag))))
      .sort((first, second) => Number(second.favorite) - Number(first.favorite) || (librarySort === 'name' ? first.name.localeCompare(second.name) : second.updatedAt - first.updatedAt || first.name.localeCompare(second.name)));
  }
  function libraryId() {
    let candidate;
    do { librarySequence += 1; candidate = `layout-${Date.now().toString(36)}-${librarySequence.toString(36)}`; } while (library.some(item => item.id === candidate));
    return candidate;
  }
  function saveCurrentLayout(name, tags) {
    if (!current() || !enabled || !archiveCurrent(libraryStorageKey)) return false;
    const cleanName = safeString(name, 40), cleanTags = tagsFrom(tags);
    if (!cleanName) { setStatus(text('请输入方案名称。', 'Enter a layout name.')); return false; }
    if (library.some(item => item.name.toLocaleLowerCase() === cleanName.toLocaleLowerCase())) { setStatus(text('方案名称已存在，请换一个名称。', 'That layout name already exists. Choose another name.')); return false; }
    if (library.length >= libraryLimit) { setStatus(text(`方案最多保存 ${libraryLimit} 个。`, `You can save at most ${libraryLimit} layouts.`)); return false; }
    const next = [{ id: libraryId(), name: cleanName, tags: cleanTags, favorite: false, updatedAt: Date.now(), order: order.slice(), preset: activePreset }, ...library];
    if (!saveLibrary(next)) { setStatus(text('浏览器无法保存方案，原存档未改动。', 'The browser could not save this layout. Existing layouts are unchanged.')); return false; }
    library = next; librarySelected.clear(); deleteArmed = false; setStatus(text(`已保存方案“${cleanName}”。`, `Saved layout “${cleanName}”.`)); return true;
  }
  function applyLibraryItem(item) {
    if (!current() || !enabled || !item || !archiveCurrent(libraryStorageKey)) return false;
    if (sameLayout(item, { order, preset: activePreset })) { setStatus(text('当前布局已与该方案相同。', 'The current layout already matches this saved layout.')); return false; }
    const previous = order.slice(), previousPreset = activePreset;
    order = item.order.slice(); activePreset = item.preset;
    if (!arrange()) { order = previous; activePreset = previousPreset; return false; }
    remember(previous, previousPreset, 'library', order, activePreset); save(); saveHistory();
    setStatus(text(`已应用方案“${item.name}”。`, `Applied layout “${item.name}”.`)); render('library-apply:' + item.id); return true;
  }
  function updateLibraryItem(item, name, tags) {
    if (!current() || !archiveCurrent(libraryStorageKey)) return false;
    const cleanName = safeString(name, 40), cleanTags = tagsFrom(tags);
    if (!cleanName) { setStatus(text('方案名称不能为空。', 'Layout name cannot be empty.')); return false; }
    if (library.some(candidate => candidate.id !== item.id && candidate.name.toLocaleLowerCase() === cleanName.toLocaleLowerCase())) { setStatus(text('方案名称已存在。', 'That layout name already exists.')); return false; }
    const next = library.map(candidate => candidate.id === item.id ? { ...candidate, name: cleanName, tags: cleanTags, updatedAt: Date.now() } : candidate);
    if (!saveLibrary(next)) { setStatus(text('浏览器无法保存方案，原存档未改动。', 'The browser could not save this layout. Existing layouts are unchanged.')); return false; }
    library = next; deleteArmed = false; setStatus(text(`已更新方案“${cleanName}”。`, `Updated layout “${cleanName}”.`)); render('library-edit:' + item.id); return true;
  }
  function toggleFavorite(item) {
    if (!current() || !archiveCurrent(libraryStorageKey)) return false;
    const next = library.map(candidate => candidate.id === item.id ? { ...candidate, favorite: !candidate.favorite, updatedAt: Date.now() } : candidate);
    if (!saveLibrary(next)) { setStatus(text('无法保存置顶变更，原方案未改动。', 'Could not save the pin change. Existing layouts are unchanged.')); return false; }
    library = next; deleteArmed = false;
    setStatus(!item.favorite ? text(`已置顶方案“${item.name}”。`, `Pinned layout “${item.name}”.`) : text(`已取消置顶方案“${item.name}”。`, `Unpinned layout “${item.name}”.`)); render('library-favorite:' + item.id); return true;
  }
  function deleteSelected() {
    if (!current() || !archiveCurrent(libraryStorageKey)) return;
    const selected = library.filter(item => librarySelected.has(item.id));
    if (!selected.length) { setStatus(text('请先选择要删除的方案。', 'Select layouts to delete first.')); return; }
    const signature = selected.map(item => item.id).sort().join('|');
    if (deleteArmed !== signature) { deleteArmed = signature; setStatus(text(`再次确认删除 ${selected.length} 个方案：`, `Confirm deletion of ${selected.length} layouts: `) + selected.map(item => item.name).join('、')); render(); return; }
    const removed = new Set(selected.map(item => item.id)), next = library.filter(item => !removed.has(item.id));
    deleteArmed = false;
    if (!saveLibrary(next)) setStatus(text('浏览器无法保存删除结果，原方案未改动。', 'Could not save the deletion. Existing layouts are unchanged.'));
    else { library = next; librarySelected.clear(); for (const id of removed) { drafts.delete('library-edit-name:' + id); drafts.delete('library-edit-tags:' + id); } setStatus(text(`已删除 ${selected.length} 个方案。`, `Deleted ${selected.length} layouts.`)); }
    render();
  }
  function setStatus(message) { announcement = message; if (status && status.textContent !== message) status.textContent = message; }
  function focusedControl() {
    const active = document.activeElement;
    if (!active || !root?.contains?.(active)) return null;
    const marker = attribute(active, 'data-layout-focus');
    if (marker === 'reset') return 'passive:reset';
    if (marker === 'undo') return 'passive:undo';
    if (marker) return marker;
    if (active.tagName === 'INPUT') return 'toggle';
    const list = root.querySelector?.('.panel-layout-list');
    const item = Array.from(list?.children || []).find(candidate => candidate.contains?.(active));
    if (item) {
      const id = order[Array.from(list.children).indexOf(item)];
      if (active === item) return 'keyboard:' + id;
      const buttonIndex = Array.from(item.querySelectorAll?.('button') || []).indexOf(active);
      if (buttonIndex >= 0) return 'button:' + id + ':' + (buttonIndex === 0 ? 'up' : 'down');
    }
    const presetGroup = root.querySelector?.('.panel-layout-presets');
    const presetButton = Array.from(presetGroup?.children || []).find(candidate => candidate === active);
    if (presetButton) return 'preset:' + ['overview', 'health', 'operations'][Array.from(presetGroup.children).indexOf(presetButton)];
    if (active === root.children[root.children.length - 3]) return 'passive:reset';
    if (active === root.children[root.children.length - 2]) return 'passive:undo';
    return null;
  }
  function findFocus(container, token) {
    if (!token || !container) return null;
    const stack = [...(container.children || [])];
    while (stack.length) {
      const candidate = stack.shift();
      if (attribute(candidate, 'data-layout-focus') === token) return candidate;
      stack.push(...(candidate.children || []));
    }
    return null;
  }
  function preserveDrafts() {
    if (!root) return;
    const queue = [...root.children];
    while (queue.length) {
      const element = queue.shift(), token = attribute(element, 'data-layout-focus');
      if (typeof token === 'string' && /^(library-name$|library-tags$|library-edit-name:|library-edit-tags:)/.test(token) && typeof element.value === 'string') drafts.set(token, element.value);
      queue.push(...element.children);
    }
    for (const key of drafts.keys()) if (key.startsWith('library-edit-') && !library.some(item => key.endsWith(':' + item.id))) drafts.delete(key);
  }
  function renderLibrary(group, valid, focusId) {
    const panel = create('section'); panel.className = 'panel-layout-library'; panel.setAttribute('aria-label', text('布局方案库', 'Saved layout library'));
    panel.addEventListener('keydown', event => {
      if (!valid() || event.key !== 'Escape' || event.isComposing || event.defaultPrevented || !deleteArmed) return;
      event.preventDefault(); deleteArmed = false; setStatus(text('已取消删除确认。', 'Deletion cancelled.')); render('library-delete');
    });
    panel.appendChild(create('h4', text('布局方案库', 'Saved layouts')));
    const writable = archiveStates.get(libraryStorageKey)?.writable === true;
    if (!writable) panel.appendChild(create('p', text('方案存档损坏、超限或已变化；原值保留，刷新后重试。', 'Saved layout storage is invalid, too large or changed. Original data is preserved; refresh to retry.')));
    const help = create('p', text('保存常用顺序，按名称或标签查找；方案只属于当前账号。', 'Save reusable orders and find them by name or tag. Layouts are isolated per account.')); help.className = 'panel-layout-library-help'; panel.appendChild(help);
    const filters = create('div'); filters.className = 'panel-layout-library-filters';
    const search = create('input'); search.type = 'search'; search.maxLength = 40; search.value = librarySearch; search.placeholder = text('搜索名称或标签', 'Search name or tag'); search.setAttribute('aria-label', text('搜索布局方案', 'Search saved layouts')); setAction(search, 'library-search');
    const searchChanged = event => { if (!valid() || event.isComposing) return; librarySearch = search.value.slice(0, 40); deleteArmed = false; render('library-search'); };
    search.addEventListener('input', searchChanged); search.addEventListener('compositionend', searchChanged); filters.appendChild(search);
    const tag = create('input'); tag.type = 'search'; tag.maxLength = 24; tag.value = libraryTag; tag.placeholder = text('标签筛选', 'Filter tag'); tag.setAttribute('aria-label', text('按标签筛选', 'Filter by tag')); setAction(tag, 'library-tag');
    const tagChanged = event => { if (!valid() || event.isComposing) return; libraryTag = tag.value.slice(0, 24); deleteArmed = false; render('library-tag'); };
    tag.addEventListener('input', tagChanged); tag.addEventListener('compositionend', tagChanged); filters.appendChild(tag);
    const sort = create('select'); sort.value = librarySort; sort.setAttribute('aria-label', text('方案排序', 'Sort saved layouts')); setAction(sort, 'library-sort');
    for (const [value, label] of [['updated', text('最近更新', 'Recently updated')], ['name', text('名称', 'Name')]]) { const option = create('option', label); option.value = value; option.selected = value === librarySort; sort.appendChild(option); }
    sort.addEventListener('change', event => { if (!valid()) return; librarySort = event.target.value === 'name' ? 'name' : 'updated'; deleteArmed = false; render('library-sort'); }); filters.appendChild(sort); panel.appendChild(filters);
    const editor = create('div'); editor.className = 'panel-layout-library-editor';
    const name = create('input'); name.type = 'text'; name.maxLength = 40; name.placeholder = text('新方案名称', 'New layout name'); name.setAttribute('aria-label', text('新方案名称', 'New layout name')); setAction(name, 'library-name'); editor.appendChild(name);
    const tags = create('input'); tags.type = 'text'; tags.maxLength = 192; tags.placeholder = text('标签，用逗号分隔', 'Tags, comma separated'); tags.setAttribute('aria-label', text('新方案标签', 'New layout tags')); setAction(tags, 'library-tags'); editor.appendChild(tags);
    name.value = drafts.get('library-name') || ''; tags.value = drafts.get('library-tags') || '';
    const saveButton = create('button', text('保存当前方案', 'Save current layout')); saveButton.type = 'button'; saveButton.className = 'btn btn-ghost'; setAction(saveButton, 'library-save'); saveButton.disabled = !enabled || !writable; saveButton.addEventListener('click', () => { if (!valid() || !saveCurrentLayout(name.value, tags.value)) return; name.value = ''; tags.value = ''; render('library-name'); }); editor.appendChild(saveButton); panel.appendChild(editor);
    const matches = libraryItems();
    const count = create('p', text(`显示 ${matches.length} / ${library.length} 个方案`, `Showing ${matches.length} of ${library.length} layouts`)); count.className = 'panel-layout-library-count'; count.setAttribute('aria-live', 'polite'); panel.appendChild(count);
    const batch = create('div'); batch.className = 'panel-layout-library-batch';
    const all = create('button', text('全选匹配项', 'Select all matches')); all.type = 'button'; all.className = 'btn btn-ghost'; setAction(all, 'library-select-all'); all.disabled = !matches.length; all.addEventListener('click', () => { if (!valid()) return; deleteArmed = false; for (const item of matches) librarySelected.add(item.id); render('library-select-all'); }); batch.appendChild(all);
    const selectedCount = create('span', text(`已选择 ${librarySelected.size} 个（含 ${library.filter(item => librarySelected.has(item.id) && !matches.includes(item)).length} 个隐藏项）`, `${librarySelected.size} selected (${library.filter(item => librarySelected.has(item.id) && !matches.includes(item)).length} hidden)`)); selectedCount.setAttribute('aria-live', 'polite'); batch.appendChild(selectedCount);
    const remove = create('button', deleteArmed ? text('再次确认删除', 'Confirm delete again') : text('删除所选方案', 'Delete selected')); remove.type = 'button'; remove.className = 'btn btn-ghost'; setAction(remove, 'library-delete'); remove.disabled = !librarySelected.size || !writable; remove.addEventListener('click', () => { if (valid()) deleteSelected(); }); batch.appendChild(remove); panel.appendChild(batch);
    if (deleteArmed) {
      const cancel = create('button', text('取消删除', 'Cancel deletion')); cancel.type = 'button'; cancel.className = 'btn btn-ghost'; setAction(cancel, 'library-cancel-delete'); cancel.addEventListener('click', () => { if (!valid()) return; deleteArmed = false; setStatus(text('已取消删除确认。', 'Deletion cancelled.')); render('library-delete'); }); batch.appendChild(cancel);
    }
    const list = create('ul'); list.className = 'panel-layout-library-list'; list.setAttribute('aria-label', text('已保存布局方案', 'Saved layout list'));
    for (const item of matches) {
      const row = create('li'); row.className = 'panel-layout-library-item';
      const check = create('input'); check.type = 'checkbox'; check.checked = librarySelected.has(item.id); check.setAttribute('aria-label', text(`选择方案 ${item.name}`, `Select layout ${item.name}`)); setAction(check, 'library-select:' + item.id); check.addEventListener('change', () => { if (!valid()) return; deleteArmed = false; if (check.checked) librarySelected.add(item.id); else librarySelected.delete(item.id); render('library-select:' + item.id); }); row.appendChild(check);
      const summary = create('span', `${item.favorite ? '★ ' : ''}${item.name} · ${item.tags.join(', ') || text('无标签', 'no tags')}`); summary.className = 'panel-layout-library-summary'; row.appendChild(summary);
      const applyButton = create('button', text('应用', 'Apply')); applyButton.type = 'button'; applyButton.className = 'btn btn-ghost'; setAction(applyButton, 'library-apply:' + item.id); applyButton.disabled = !enabled || !writable; applyButton.addEventListener('click', () => { if (valid()) applyLibraryItem(item); }); row.appendChild(applyButton);
      const favorite = create('button', item.favorite ? text('取消置顶', 'Unpin') : text('置顶', 'Pin')); favorite.type = 'button'; favorite.className = 'btn btn-ghost'; favorite.disabled = !writable; setAction(favorite, 'library-favorite:' + item.id); favorite.setAttribute('aria-pressed', String(item.favorite)); favorite.addEventListener('click', () => { if (valid()) toggleFavorite(item); }); row.appendChild(favorite);
      const editName = create('input'); editName.type = 'text'; editName.value = item.name; editName.maxLength = 40; editName.setAttribute('aria-label', text(`编辑 ${item.name} 名称`, `Edit ${item.name} name`)); setAction(editName, 'library-edit-name:' + item.id); row.appendChild(editName);
      const editTags = create('input'); editTags.type = 'text'; editTags.value = item.tags.join(', '); editTags.maxLength = 192; editTags.setAttribute('aria-label', text(`编辑 ${item.name} 标签`, `Edit ${item.name} tags`)); setAction(editTags, 'library-edit-tags:' + item.id); row.appendChild(editTags);
      editName.value = drafts.get('library-edit-name:' + item.id) ?? item.name; editTags.value = drafts.get('library-edit-tags:' + item.id) ?? item.tags.join(', ');
      const edit = create('button', text('保存编辑', 'Save edits')); edit.type = 'button'; edit.className = 'btn btn-ghost'; edit.disabled = !writable; setAction(edit, 'library-edit:' + item.id); edit.addEventListener('click', () => { if (valid()) updateLibraryItem(item, editName.value, editTags.value); }); row.appendChild(edit); list.appendChild(row);
    }
    if (!matches.length) { const empty = create('p', library.length ? text('没有匹配的方案。', 'No layouts match these filters.') : text('还没有保存方案。', 'No saved layouts yet.')); empty.className = 'panel-layout-library-empty'; list.appendChild(empty); }
    panel.appendChild(list); group.appendChild(panel);
    if (!focusId?.startsWith('library')) return null;
    const focusTarget = findFocus(panel, focusId);
    return focusId === 'library-delete' && focusTarget?.disabled ? findFocus(panel, 'library-name') || findFocus(panel, 'library-search') : focusTarget;
  }
  function renderHistory(group, valid, focusId) {
    const panel = create('section'); panel.className = 'panel-layout-history'; panel.setAttribute('aria-label', text('布局撤销历史', 'Layout history')); panel.appendChild(create('h4', text('布局撤销历史', 'Layout history')));
    panel.appendChild(create('p', text('选择历史点可跳回；跳回动作本身也可撤销。', 'Select a history point to jump back; the jump itself can be undone.')));
    if (!archiveStates.get(historyStorageKey)?.writable) panel.appendChild(create('p', text('历史存档不可用或与当前布局不符；原值保留，不自动修复。', 'History is unavailable or does not match the current layout. Original data is preserved without automatic repair.')));
    const list = create('ol'); list.className = 'panel-layout-history-list'; list.setAttribute('aria-label', text('布局动作历史', 'Layout action history'));
    [...history].reverse().forEach((entry, reverseIndex) => {
      const index = history.length - reverseIndex - 1, item = create('li'); item.className = 'panel-layout-history-item';
      const changed = entry.order.reduce((count, value, position) => count + (value === entry.afterOrder[position] ? 0 : 1), 0);
      const label = `${actionName(entry.source)} · ${changed} ${text('个组件变化', 'components changed')} · ${new Date(entry.at).toLocaleString()}`;
      const button = create('button', label); button.type = 'button'; button.className = 'btn btn-ghost'; setAction(button, 'history:' + index); button.disabled = !enabled; button.setAttribute('aria-label', label); button.addEventListener('click', () => { if (valid()) jumpHistory(index); }); item.appendChild(button); list.appendChild(item);
    });
    if (!history.length) { const empty = create('p', text('暂无可撤销动作。', 'No undo history yet.')); empty.className = 'panel-layout-history-empty'; list.appendChild(empty); }
    panel.appendChild(list);
    const redoButton = create('button', text(`重做布局 (${redoStack.length})`, `Redo layout (${redoStack.length})`)); redoButton.type = 'button'; redoButton.className = 'btn btn-ghost'; setAction(redoButton, 'redo'); redoButton.disabled = !enabled || !redoStack.length; redoButton.addEventListener('click', () => { if (valid()) redo(); }); panel.appendChild(redoButton); group.appendChild(panel);
    return focusId?.startsWith('history:') || focusId === 'redo' ? findFocus(panel, focusId) : null;
  }
  function render(focusId, movedId) {
    if (!root || !current()) return;
    if (focusId === undefined) focusId = focusedControl();
    const active = document.activeElement;
    const selection = root.contains?.(active) && Number.isInteger(active.selectionStart) ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null;
    preserveDrafts();
    const renderVersion = ++generation;
    for (const child of [...root.children]) if (child !== status) child.remove();
    const addControl = control => root.insertBefore(control, status);
    addControl(create('h3', text('总览布局', 'Overview layout')));
    addControl(create('p', text('只调整下列总览工具顺序；本浏览器保存，不修改云端。勾选后可拖动项目、使用上移下移按钮，或聚焦项目按 Alt+↑/↓ 调整；Home/End 聚焦首尾项目。', 'Reorder these overview tools locally in this browser. Enable editing to drag items, use the move buttons, or press Alt+Up/Down on an item to reorder. Home/End focus the first or last item.')));
    const label = create('label', text('启用布局编辑 ', 'Enable layout editing ')), checkbox = create('input'); checkbox.type = 'checkbox'; checkbox.checked = enabled; setAction(checkbox, 'toggle');
    const valid = () => current() && renderVersion === generation;
    checkbox.addEventListener('change', () => { if (!valid()) return; enabled = checkbox.checked; if (!enabled) { history = []; redoStack = []; saveHistory(); } render('toggle'); });
    label.appendChild(checkbox); addControl(label);
    const list = create('ol'); list.className = 'panel-layout-list';
    list.setAttribute('aria-label', text('总览工具排序列表', 'Overview tools reorder list'));
    let focus = null, dragged = null;
    for (const [index, id] of order.entries()) {
      const item = create('li'); item.draggable = enabled; item.tabIndex = enabled ? 0 : -1; setAction(item, 'keyboard:' + id);
      item.setAttribute('aria-keyshortcuts', enabled ? 'Home End Alt+ArrowUp Alt+ArrowDown' : '');
      item.appendChild(create('span', moduleLabel(id)));
      item.addEventListener('keydown', event => {
        if (!valid() || !enabled || event.target !== item || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
        if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && ['Home', 'End'].includes(event.key)) {
          const destination = event.key === 'Home' ? 0 : list.children.length - 1;
          const target = list.children[destination];
          if (target && target !== item) { event.preventDefault(); target.focus?.(); }
          return;
        }
        if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        const destination = index + (event.key === 'ArrowUp' ? -1 : 1);
        if (destination < 0 || destination >= order.length) return;
        event.preventDefault();
        move(id, destination, 'keyboard:' + id);
      });
      item.addEventListener('dragstart', event => { if (!valid() || !enabled) { event.preventDefault(); return; } dragged = id; event.dataTransfer?.setData('text/plain', id); });
      item.addEventListener('dragover', event => { if (valid() && enabled && dragged) event.preventDefault(); });
      item.addEventListener('drop', event => { if (!valid() || !enabled || !dragged) return; event.preventDefault(); const source = dragged; dragged = null; move(source, index); });
      item.addEventListener('dragend', () => { if (valid()) dragged = null; });
      for (const [caption, delta] of [[text('上移', 'Move up'), -1], [text('下移', 'Move down'), 1]]) {
        const button = create('button', caption); button.type = 'button'; button.className = 'btn btn-ghost'; button.disabled = !enabled || index + delta < 0 || index + delta >= ids.length;
        setAction(button, 'button:' + id + ':' + (delta < 0 ? 'up' : 'down'));
        button.setAttribute('aria-label', caption + text('', ': ') + moduleLabel(id));
        button.addEventListener('click', () => { if (valid()) move(id, index + delta, 'button:' + id + ':' + (delta < 0 ? 'up' : 'down')); });
        if (focusId === 'button:' + id + ':' + (delta < 0 ? 'up' : 'down')) focus = button.disabled ? item : button;
        item.appendChild(button); if (id === focusId && !button.disabled && !focus) focus = button;
      }
      if (focusId === 'keyboard:' + id) focus = item;
      if (focusId === 'item:' + id) focus = item;
      list.appendChild(item);
    }
    addControl(list);
    const presetGroup = create('div'); presetGroup.className = 'panel-layout-presets';
    presetGroup.setAttribute('role', 'group'); presetGroup.setAttribute('aria-label', text('布局预设', 'Layout presets'));
    let presetFocus = null;
    for (const name of ['overview', 'health', 'operations']) {
      const button = create('button', text(...presetNames[name])); button.type = 'button'; button.className = 'btn btn-ghost';
      setAction(button, 'preset:' + name);
      button.disabled = !enabled; button.setAttribute('aria-pressed', String(activePreset === name));
      button.addEventListener('click', () => { if (valid()) applyPreset(name); });
      presetGroup.appendChild(button);
      if (focusId === 'preset:' + name || (focusId === 'undo' && activePreset === name)) presetFocus = button;
    }
    const custom = create('span', text(...presetNames[activePreset])); custom.className = 'panel-layout-current-preset';
    custom.setAttribute('aria-live', 'polite'); presetGroup.appendChild(custom);
    const libraryFocus = renderLibrary(presetGroup, valid, focusId);
    const historyFocus = renderHistory(presetGroup, valid, focusId);
    addControl(presetGroup);
    const reset = create('button', text('恢复默认顺序', 'Restore default order')); reset.type = 'button'; reset.className = 'btn btn-ghost'; reset.disabled = !enabled || activePreset === 'overview';
    setAction(reset, 'reset'); reset.addEventListener('click', () => { if (!valid() || !enabled || activePreset === 'overview') return; const previous = order.slice(), previousPreset = activePreset; order = ids.slice(); activePreset = 'overview'; if (arrange()) { remember(previous, previousPreset, 'reset', order, activePreset); save(); saveHistory(); render('reset'); } else { order = previous; activePreset = previousPreset; } }); addControl(reset);
    const undoButton = create('button', text(`撤销布局调整 (${history.length})`, `Undo layout change (${history.length})`)); undoButton.type = 'button'; undoButton.className = 'btn btn-ghost'; undoButton.disabled = !enabled || !history.length;
    setAction(undoButton, 'undo'); undoButton.addEventListener('click', () => { if (valid()) undo(); }); addControl(undoButton);
    const position = order.indexOf(movedId) + 1;
    const operation = movedId ? text(`布局顺序已更新。${moduleLabel(movedId)}已移至第 ${position} 位。当前顺序：`, `Layout order updated. ${moduleLabel(movedId)} moved to position ${position}. Current order:`)
      : focusId === 'undo' ? text('已撤销布局调整。当前顺序：', 'Layout change undone. Current order: ')
      : focusId === 'reset' ? text('已恢复默认顺序。', 'Default order restored. ')
        : focusId === 'redo' ? text('已重做布局调整。', 'Layout change redone. ')
          : focusId === 'history-jump' ? text('已跳回历史点。', 'Jumped to the selected history point. ')
            : typeof focusId === 'string' && focusId.startsWith('library:') ? text('已更新布局方案。', 'Saved layout updated. ')
              : typeof focusId === 'string' && focusId.startsWith('preset:') ? text('已应用布局预设。', 'Layout preset applied. ') : '';
    const orderSummary = operation ? order.map(moduleLabel).join(text('、', ', ')) : '';
    const storageNote = persisted ? text('顺序只保存在此浏览器；拖动不触发请求。', 'Order is saved only in this browser; dragging sends no requests.') : text('浏览器无法保存布局，本页仍可调整；刷新后可能丢失。', 'Browser storage is unavailable. Layout changes work on this page but may be lost after refresh.');
    const message = [announcement, operation, orderSummary, storageNote].filter(Boolean).join(' ');
    announcement = '';
    if (status.textContent !== message) status.textContent = message;
    if (focusId === 'toggle') focus = checkbox;
    if (focusId === 'reset' || focusId === 'undo') {
      if (!undoButton.disabled) focus = undoButton;
      else if (!reset.disabled) focus = reset;
    }
    if (focusId === 'passive:reset') focus = reset;
    if (focusId === 'passive:undo') focus = undoButton;
    if (focusId === 'history-jump' || focusId === 'redo') focus = !undoButton.disabled ? undoButton : reset.disabled ? checkbox : reset;
    const destination = focus || libraryFocus || historyFocus || presetFocus;
    destination?.focus?.();
    if (selection && attribute(destination, 'data-layout-focus') === attribute(active, 'data-layout-focus')) destination?.setSelectionRange?.(...selection);
  }
  function clear() { generation++; enabled = false; history = []; redoStack = []; library = []; librarySearch = ''; libraryTag = ''; librarySort = 'updated'; librarySelected.clear(); deleteArmed = false; announcement = ''; archiveStates.clear(); drafts.clear(); owner = null; ownerAccount = null; root?.remove(); root = null; status = null; }
  function mount(parent) {
    if (root && root.parentNode === parent && current()) { render(); return root; }
    clear(); if (!parent || !authorized() || accountId() === null) return null; owner = dependencies.epoch?.(); ownerAccount = accountId(); order = ids.slice(); persisted = true;
    activePreset = 'overview';
    const value = readArchive(storageKey, 2048, normalize, null);
    if (value) { order = value.order; activePreset = value.preset; }
    else if (archiveStates.get(storageKey).writable && archiveStates.get(storageKey).raw === null) {
      try {
        const raw = localStorage.getItem(storageKey);
        const legacy = typeof raw === 'string' && byteLength(raw) <= 2048 ? normalize(JSON.parse(raw)) : null;
        if (legacy) { order = legacy.order; activePreset = legacy.preset; }
      } catch {}
    }
    const storedHistory = readArchive(historyStorageKey, historyBytes, normalizeHistory, { items: [], redo: [] });
    const endpoints = [storedHistory.items.at(-1), storedHistory.redo.at(-1)].filter(Boolean);
    if (endpoints.every(entry => sameLayout({ order: entry.afterOrder, preset: entry.afterPreset }, { order, preset: activePreset }))) { history = storedHistory.items; redoStack = storedHistory.redo; }
    else { archiveStates.get(historyStorageKey).writable = false; persisted = false; }
    library = readArchive(libraryStorageKey, libraryBytes, normalizeLibrary, []); librarySelected.clear(); deleteArmed = false;
    arrange(); root = create('section'); root.className = 'panel-layout';
    status = create('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true'); root.appendChild(status);
    render(); parent.appendChild(root); return root;
  }
  globalThis.SubHubPanelLayout = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, clear, normalize, move, applyPreset, undo, redo, jumpHistory,
    presets: Object.freeze(Object.keys(presets)) });
})();
