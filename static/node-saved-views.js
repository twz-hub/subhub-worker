'use strict';

(() => {
  const LEGACY_KEY = 'subhub_node_views_v1';
  const KEY_PREFIX = 'subhub_node_views_v2:';
  const MAX_VIEWS = 20;
  const validStatuses = new Set(['', 'alive', 'dead', 'unknown']);
  const validSorts = new Set(['default', 'latency', 'name', 'quality']);
  const validQualities = new Set(['', 'excellent', 'good', 'fair', 'poor', 'unknown']);
  const validFacet = value => typeof value === 'string' && value.length <= 128 && !/[^a-zA-Z0-9:_-]/.test(value);
  const $ = id => document.getElementById(id);
  const controls = {
    list: $('savedNodeViews'), name: $('savedNodeViewName'), status: $('savedNodeViewStatus'),
    save: $('btnSaveNodeView'), apply: $('btnApplyNodeView'), update: $('btnUpdateNodeView'), share: $('btnShareNodeView'),
    remove: $('btnDeleteNodeView'),
  };
  let deps;
  let owner = null;
  let savedSnapshot = null;
  let savedSnapshotOwner = null;
  let savedStorageReadable = false;
  let shareSequence = 0;

  function currentUser() {
    const value = deps?.getUser();
    return typeof value === 'string' && /^[\w-]{1,128}$/.test(value) ? value : null;
  }

  function clear() {
    shareSequence++;
    owner = null;
    savedSnapshot = null;
    savedSnapshotOwner = null;
    savedStorageReadable = false;
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '选择已保存视图';
    controls.list.replaceChildren(placeholder);
    controls.list.value = '';
    controls.name.value = '';
    controls.status.textContent = '';
    for (const key of ['list', 'name', 'save', 'apply', 'update', 'share', 'remove']) if (controls[key]) controls[key].disabled = true;
  }

  function sync() {
    const next = currentUser();
    if (owner !== next) {
      clear();
      owner = next;
      if (owner) render();
    }
    return !!owner;
  }

  function cleanViews(value) {
    if (!Array.isArray(value)) return [];
    const names = new Set();
    const views = [];
    for (const item of value) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const quality = item.quality === undefined ? '' : item.quality;
      const protocol = item.protocol === undefined ? '' : item.protocol;
      const source = item.source === undefined ? '' : item.source;
      if (!name || name.length > 40 || names.has(name.toLowerCase()) ||
          !validStatuses.has(item.status) || !validSorts.has(item.sort) || !validQualities.has(quality) ||
          typeof item.country !== 'string' || item.country.length > 128 || !validFacet(protocol) || !validFacet(source)) continue;
      names.add(name.toLocaleLowerCase());
      views.push({ name, status: item.status, country: item.country, sort: item.sort, quality, protocol, source });
      if (views.length === MAX_VIEWS) break;
    }
    return views;
  }

  function readStoredViews() {
    if (!owner || owner !== currentUser()) return { ok: false, raw: null, views: [] };
    try {
      const raw = localStorage.getItem(KEY_PREFIX + owner);
      const parsed = JSON.parse(raw || '[]');
      if (!Array.isArray(parsed)) return { ok: false, raw, views: [] };
      return { ok: true, raw, views: cleanViews(parsed) };
    } catch { return { ok: false, raw: null, views: [] }; }
  }

  function writeViews(views) {
    if (!owner || owner !== currentUser()) return false;
    const stored = readStoredViews();
    if (!stored.ok) {
      render();
      controls.status.textContent = '无法安全读取筛选视图存档；未修改原数据';
      return false;
    }
    if (!savedStorageReadable || savedSnapshotOwner !== owner || stored.raw !== savedSnapshot) {
      render();
      controls.status.textContent = '其他标签页已更新筛选视图；已取消本次操作，请重新选择后重试';
      return false;
    }
    try {
      const key = KEY_PREFIX + owner;
      const serialized = JSON.stringify(cleanViews(views));
      localStorage.setItem(key, serialized);
      savedSnapshot = serialized;
      savedSnapshotOwner = owner;
      return true;
    } catch { controls.status.textContent = '浏览器存储不可用'; return false; }
  }

  function selectedView(views) {
    const name = controls.list.value;
    return typeof name === 'string' && name ? views.find(view => view.name === name) || null : null;
  }

  function currentViewsIfFresh() {
    if (!owner || owner !== currentUser()) return null;
    const stored = readStoredViews();
    if (!stored.ok) {
      render();
      controls.status.textContent = '无法安全读取筛选视图存档；未修改原数据';
      return null;
    }
    if (!savedStorageReadable || savedSnapshotOwner !== owner || stored.raw !== savedSnapshot) {
      render();
      controls.status.textContent = '其他标签页已更新筛选视图；已取消本次操作，请重新选择后重试';
      return null;
    }
    return stored.views;
  }

  function render(selected = '') {
    if (!owner || owner !== currentUser()) { clear(); return; }
    const stored = readStoredViews();
    savedSnapshot = stored.raw;
    savedSnapshotOwner = owner;
    savedStorageReadable = stored.ok;
    const views = stored.views;
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '选择已保存视图';
    controls.list.replaceChildren(placeholder, ...views.map(view => {
      const option = document.createElement('option');
      option.value = view.name;
      option.textContent = view.name;
      return option;
    }));
    const selectionStillExists = !selected || views.some(view => view.name === selected);
    controls.list.value = selectionStillExists ? selected : '';
    controls.list.disabled = !stored.ok || !views.length;
    controls.name.disabled = controls.save.disabled = !stored.ok;
    const selectedItem = selectedView(views);
    controls.apply.disabled = controls.update.disabled = controls.remove.disabled = !selectedItem || !stored.ok;
    if (controls.share) controls.share.disabled = !selectedItem || !stored.ok;
    controls.name.value = selectedItem?.name || '';
    if (!stored.ok) controls.status.textContent = '无法安全读取筛选视图存档；未修改原数据';
    return selectionStillExists;
  }

  function restoreDeleteFocus(focused, hasViews) {
    if (!focused || owner !== currentUser()) return;
    const active = document.activeElement;
    if (active && active !== controls.remove && active !== document.body && active !== document.documentElement) return;
    const target = hasViews ? controls.list : controls.name;
    if (!target || target.disabled || target.hidden || target.isConnected === false ||
        target.closest?.('[hidden], [inert], [aria-hidden="true"]') || target.getClientRects?.().length === 0 ||
        document.hidden === true || document.visibilityState === 'hidden') return;
    target.focus?.({ preventScroll: true });
  }

  function currentFilters() {
    const active = document.querySelector('#statusChips [aria-pressed="true"]');
    const status = active?.dataset.status;
    const sort = $('sortMode').value;
    const country = $('countryFilter').value;
    const quality = $('qualityFilter').value;
    const protocol = $('protocolFilter').value;
    const source = $('sourceFilter').value;
    if (!validStatuses.has(status) || !validSorts.has(sort) || !validQualities.has(quality) ||
        typeof country !== 'string' || country.length > 128 || !validFacet(protocol) || !validFacet(source)) return null;
    return { status, country, sort, quality, protocol, source };
  }

  controls.list.addEventListener('change', () => {
    if (!sync()) return;
    const selected = controls.list.value;
    if (currentViewsIfFresh()) render(selected);
  });

  controls.save.addEventListener('click', () => {
    if (!sync()) return;
    const views = currentViewsIfFresh();
    if (!views) return;
    const name = controls.name.value.trim();
    if (!name || name.length > 40) { controls.status.textContent = '名称需为 1–40 个字符'; return; }
    const filters = currentFilters();
    if (!filters) { controls.status.textContent = '当前筛选无效'; return; }
    if (views.some(view => view.name.toLowerCase() === name.toLowerCase())) {
      controls.status.textContent = '名称已存在'; return;
    }
    if (views.length >= MAX_VIEWS) { controls.status.textContent = '最多保存 20 个视图'; return; }
    views.push({ name, ...filters });
    if (!writeViews(views)) return;
    render(name);
    controls.status.textContent = '已保存（搜索关键词不保存）';
  });

  controls.apply.addEventListener('click', () => {
    if (!sync()) return;
    const views = currentViewsIfFresh();
    if (!views) return;
    const view = selectedView(views);
    if (!view) return;
    document.dispatchEvent(new CustomEvent('subhub:apply-node-view', { detail: view }));
    controls.status.textContent = '已应用';
  });

  controls.update.addEventListener('click', () => {
    if (!sync()) return;
    const views = currentViewsIfFresh();
    if (!views) return;
    const name = controls.list.value, index = views.findIndex(view => view.name === name), filters = currentFilters();
    if (index < 0 || !filters) return;
    views[index] = { name: views[index].name, ...filters };
    if (!writeViews(views)) return;
    render(name);
    controls.status.textContent = '已更新（搜索关键词不保存）';
  });

  const encode = value => {
    try { return btoa(unescape(encodeURIComponent(JSON.stringify(value)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
    catch { return ''; }
  };
  const decode = value => {
    try {
      const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4);
      return JSON.parse(decodeURIComponent(escape(atob(padded))));
    } catch { return null; }
  };
  controls.share?.addEventListener('click', async () => {
    if (!sync()) return;
    const views = currentViewsIfFresh();
    if (!views) return;
    const view = selectedView(views);
    if (!view) return;
    const token = encode({ version: 1, view: { ...view, name: undefined } });
    if (!token) return;
    const url = new URL(location.href); url.hash = 'node-view=' + token;
    const sequence = ++shareSequence, account = owner;
    const current = () => sequence === shareSequence && account === owner && account === currentUser();
    try {
      const write = globalThis.navigator?.clipboard?.writeText?.bind(globalThis.navigator.clipboard);
      if (!write) throw new Error('clipboard_unavailable');
      await write(url.href);
      if (current()) controls.status.textContent = '分享链接已复制（不包含搜索关键词）';
    } catch { if (current()) controls.status.textContent = '分享链接已生成：' + url.href; }
  });

  function restoreFromLocation() {
    if (typeof location === 'undefined' || typeof location.hash !== 'string') return;
    const match = location.hash.match(/^#node-view=([A-Za-z0-9_-]+)$/);
    if (!match) return;
    const payload = decode(match[1]);
    const view = payload?.version === 1 && payload.view && typeof payload.view === 'object' ? payload.view : null;
    if (!view || !validStatuses.has(view.status) || !validSorts.has(view.sort) || !validQualities.has(view.quality ?? '') ||
      typeof view.country !== 'string' || !validFacet(view.protocol ?? '') || !validFacet(view.source ?? '')) return;
    document.dispatchEvent(new CustomEvent('subhub:apply-node-view', { detail: { ...view, name: '分享视图' } }));
    controls.status.textContent = '已从分享链接恢复筛选视图';
    history.replaceState(null, '', location.pathname + location.search);
  }

  controls.remove.addEventListener('click', () => {
    if (!sync()) return;
    const views = currentViewsIfFresh();
    if (!views) return;
    const name = controls.list.value, index = views.findIndex(view => view.name === name);
    if (index < 0) return;
    const restoreFocus = document.activeElement === controls.remove;
    views.splice(index, 1);
    if (!writeViews(views)) return;
    render();
    restoreDeleteFocus(restoreFocus, views.length > 0);
    controls.status.textContent = '已删除';
  });

  window.addEventListener?.('storage', event => {
    const next = currentUser();
    if (owner !== next) { sync(); return; }
    if (!owner || (event?.key !== null && event?.key !== KEY_PREFIX + owner)) return;
    const selected = controls.list.value;
    const retained = render(selected);
    if (!savedStorageReadable) return;
    controls.status.textContent = selected && !retained
      ? '所选视图已在其他标签页删除；列表已同步，请重新选择'
      : '已同步其他标签页的筛选视图变更';
  });

  window.SubHubNodeSavedViews = Object.freeze({
    bind(options) {
      deps = options;
      // Existing device-wide labels have no trustworthy account owner.
      try { localStorage.removeItem(LEGACY_KEY); } catch { /* Storage may be unavailable. */ }
      clear();
      sync();
      restoreFromLocation();
    },
    clear,
    sync,
  });
  clear();
})();
