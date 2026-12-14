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

  function currentUser() {
    const value = deps?.getUser();
    return typeof value === 'string' && /^[\w-]{1,128}$/.test(value) ? value : null;
  }

  function clear() {
    owner = null;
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

  function readViews() {
    if (!owner || owner !== currentUser()) return [];
    try { return cleanViews(JSON.parse(localStorage.getItem(KEY_PREFIX + owner) || '[]')); }
    catch { return []; }
  }

  function writeViews(views) {
    if (!owner || owner !== currentUser()) return false;
    try {
      localStorage.setItem(KEY_PREFIX + owner, JSON.stringify(cleanViews(views)));
      return true;
    } catch { return false; }
  }

  function selectedIndex() {
    const raw = controls.list.value;
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return -1;
    const index = Number(raw);
    return Number.isInteger(index) && index >= 0 ? index : -1;
  }

  function render(selected = '') {
    if (!owner || owner !== currentUser()) { clear(); return; }
    const views = readViews();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '选择已保存视图';
    controls.list.replaceChildren(placeholder, ...views.map((view, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = view.name;
      return option;
    }));
    controls.list.value = views.some((_, index) => String(index) === selected) ? selected : '';
    controls.list.disabled = controls.name.disabled = controls.save.disabled = false;
    controls.apply.disabled = controls.update.disabled = controls.remove.disabled = selectedIndex() < 0;
    if (controls.share) controls.share.disabled = selectedIndex() < 0;
    const selectedView = views[selectedIndex()];
    controls.name.value = selectedView?.name || '';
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

  controls.list.addEventListener('change', () => { if (sync()) render(controls.list.value); });

  controls.save.addEventListener('click', () => {
    if (!sync()) return;
    const name = controls.name.value.trim();
    if (!name || name.length > 40) { controls.status.textContent = '名称需为 1–40 个字符'; return; }
    const filters = currentFilters();
    if (!filters) { controls.status.textContent = '当前筛选无效'; return; }
    const views = readViews();
    if (views.some(view => view.name.toLowerCase() === name.toLowerCase())) {
      controls.status.textContent = '名称已存在'; return;
    }
    if (views.length >= MAX_VIEWS) { controls.status.textContent = '最多保存 20 个视图'; return; }
    views.push({ name, ...filters });
    if (!writeViews(views)) { controls.status.textContent = '浏览器存储不可用'; return; }
    render(String(views.length - 1));
    controls.status.textContent = '已保存（搜索关键词不保存）';
  });

  controls.apply.addEventListener('click', () => {
    if (!sync()) return;
    const view = readViews()[selectedIndex()];
    if (!view) return;
    document.dispatchEvent(new CustomEvent('subhub:apply-node-view', { detail: view }));
    controls.status.textContent = '已应用';
  });

  controls.update.addEventListener('click', () => {
    if (!sync()) return;
    const index = selectedIndex(), views = readViews(), filters = currentFilters();
    if (!views[index] || !filters) return;
    views[index] = { name: views[index].name, ...filters };
    if (!writeViews(views)) { controls.status.textContent = '浏览器存储不可用'; return; }
    render(String(index));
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
    const view = readViews()[selectedIndex()];
    if (!view) return;
    const token = encode({ version: 1, view: { ...view, name: undefined } });
    if (!token) return;
    const url = new URL(location.href); url.hash = 'node-view=' + token;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url.href);
      controls.status.textContent = '分享链接已复制（不包含搜索关键词）';
    } catch { controls.status.textContent = '分享链接已生成：' + url.href; }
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
    const index = selectedIndex(), views = readViews();
    if (!views[index]) return;
    views.splice(index, 1);
    if (!writeViews(views)) { controls.status.textContent = '浏览器存储不可用'; return; }
    render();
    controls.status.textContent = '已删除';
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
