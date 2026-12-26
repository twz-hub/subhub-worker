'use strict';

(() => {
  const prefix = 'subhub_node_favorites_v1:', maximum = 5000, pageSize = 100;
  let dependencies = {}, root = null, body = null, owner = null, session = null, ids = new Set(), persisted = true, storageSnapshot = null;
  let generation = 0, page = 0, removeArmed = false, message = '', storageRevision = 0;
  const allowed = () => dependencies.authorized?.() === true;
  const validId = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
  const currentUser = () => validId(dependencies.getUser?.()) ? dependencies.getUser() : null;
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const create = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = String(value);
    if (className) element.className = className;
    return element;
  };
  function normalize(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, 'version') || !Object.hasOwn(value, 'ids') || value.version !== 1 ||
      !Array.isArray(value.ids) || value.ids.length > maximum || !value.ids.every(validId) || new Set(value.ids).size !== value.ids.length) return null;
    return { version: 1, ids: value.ids.slice() };
  }
  function synchronize() {
    const user = allowed() ? currentUser() : null, epoch = dependencies.epoch?.();
    if (!user) { clear(); return false; }
    if (owner === user && session === epoch) return true;
    owner = user; session = epoch; ids = new Set(); persisted = true; storageSnapshot = null; message = ''; page = 0; removeArmed = false; generation++;
    loadStored();
    return true;
  }
  function loadStored() {
    ids = new Set(); persisted = true; storageSnapshot = null;
    try {
      storageSnapshot = localStorage.getItem(prefix + owner);
      if (storageSnapshot && storageSnapshot.length <= 700000) {
        const clean = normalize(JSON.parse(storageSnapshot));
        if (clean) ids = new Set(clean.ids);
      }
    } catch { persisted = false; }
  }
  function loaded() {
    const nodes = dependencies.getNodes?.();
    const unique = new Map();
    for (const node of Array.isArray(nodes) ? nodes.slice(0, maximum) : []) {
      if (node && validId(node.id) && !unique.has(node.id)) unique.set(node.id, node);
    }
    return unique;
  }
  function save() {
    if (!allowed() || owner !== currentUser() || session !== dependencies.epoch?.()) return false;
    const account = owner, accountSession = session, snapshot = [...ids];
    const key = prefix + account;
    const revision = storageRevision;
    const write = () => {
      if (!allowed() || owner !== account || currentUser() !== account || session !== accountSession || accountSession !== dependencies.epoch?.()) return false;
      if (revision !== storageRevision) {
        message = text('其他标签页已更新收藏，本次操作已取消；请核对最新列表后重试。', 'Another tab updated favorites. This change was canceled; review the latest list and retry.');
        return false;
      }
      try {
        if (localStorage.getItem(key) !== storageSnapshot) {
          storageRevision++;
          loadStored(); removeArmed = false;
          message = text('其他标签页已更新收藏，本次操作已取消；请核对最新列表后重试。', 'Another tab updated favorites. This change was canceled; review the latest list and retry.');
          return false;
        }
        const serialized = JSON.stringify({ version: 1, ids: snapshot });
        localStorage.setItem(key, serialized); storageSnapshot = serialized; persisted = true; message = '';
      } catch { persisted = false; }
      return true;
    };
    const locks = globalThis.navigator?.locks;
    return locks?.request ? locks.request(key, { mode: 'exclusive' }, write).catch(() => { persisted = false; return false; }) : write();
  }
  function isFavorite(id) { return synchronize() && ids.has(id); }
  function toggle(id) {
    if (!synchronize() || !validId(id)) return false;
    if (ids.has(id)) ids.delete(id);
    else if (loaded().has(id) && ids.size < maximum) ids.add(id);
    else return false;
    removeArmed = false;
    const saved = save();
    if (saved && typeof saved.then === 'function') return saved.then(result => { update(); return result; });
    update(); return saved;
  }
  function selection(nodes) {
    const selected = dependencies.getSelected?.();
    return selected && typeof selected[Symbol.iterator] === 'function'
      ? [...new Set([...selected].filter(id => nodes.has(id)))].slice(0, maximum) : [];
  }
  function update() {
    if (!synchronize() || !root || !body) return;
    const previousFocus = document.activeElement;
    const contains = (parent, target) => parent === target || Array.from(parent?.children || []).some(child => contains(child, target));
    const restoreFocus = contains(body, previousFocus), focusKey = previousFocus?.favoriteFocusKey;
    const focusTargets = new Map();
    const nodes = loaded(), favorites = [...nodes.values()].filter(node => ids.has(node.id)), selected = selection(nodes);
    const render = ++generation, account = owner, epoch = session;
    const current = () => allowed() && account === currentUser() && epoch === dependencies.epoch?.() && render === generation;
    root.hidden = false; body.replaceChildren();
    body.appendChild(create('p', text('仅本浏览器、当前账号保存节点标识，不保存名称、地址或凭证，也不修改云端置顶。收藏列表仅显示当前已加载节点；筛选外或已删除的标识不会自动清除。', 'Only node identifiers are saved for this account in this browser. No names, endpoints or credentials, and no cloud pin changes. Only loaded favorites are listed; filtered-out or deleted identifiers are not automatically removed.'), 'node-favorites-note'));
    const status = create('p', text('收藏 ', 'Favorites ') + ids.size + text(' · 当前已加载 ', ' · Currently loaded ') + favorites.length + text(' · 未在当前列表 ', ' · Outside current list ') + (ids.size - favorites.length));
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); body.appendChild(status);
    if (message) body.appendChild(create('p', message, 'node-favorites-storage-status'));
    if (!persisted) body.appendChild(create('p', text('浏览器存储不可用：本页内仍可收藏，刷新后可能丢失。', 'Browser storage is unavailable. Favorites work in this page but may be lost on refresh.')));
    const controls = create('div', undefined, 'node-favorites-controls');
    function action(parent, label, callback, disabled = false, key = label) {
      const button = create('button', label, 'btn btn-ghost'); button.type = 'button'; button.disabled = disabled;
      button.favoriteFocusKey = key;
      if (!disabled) focusTargets.set(key, button);
      button.addEventListener('click', () => { if (current()) callback(); }); parent.appendChild(button); return button;
    }
    action(controls, text('收藏所选已加载节点', 'Favorite selected loaded nodes'), () => {
      for (const id of selected) if (ids.size < maximum) ids.add(id);
      removeArmed = false; const saved = save();
      if (saved && typeof saved.then === 'function') saved.then(update); else update();
    }, !selected.some(id => !ids.has(id)) || ids.size >= maximum);
    action(controls, removeArmed ? text('确认清空本账号收藏', 'Confirm clear account favorites') : text('清空本账号收藏', 'Clear account favorites'), () => {
      if (!removeArmed) removeArmed = true;
      else { ids.clear(); removeArmed = false; const saved = save();
        if (saved && typeof saved.then === 'function') saved.then(update); else update(); return; }
      update();
    }, !ids.size, 'clear');
    body.appendChild(controls);
    if (!favorites.length) body.appendChild(create('p', text('当前没有可展示的收藏。先在节点列表选择节点，再点击收藏；原有收藏可能位于当前筛选之外。', 'No loaded favorites to show. Select nodes in the workspace, then favorite them. Existing favorites may be outside current filters.')));
    page = Math.max(0, Math.min(page, Math.ceil(favorites.length / pageSize) - 1));
    const list = create('ul', undefined, 'node-favorites-list');
    for (const [index, node] of favorites.slice(page * pageSize, (page + 1) * pageSize).entries()) {
      const item = create('li'), name = typeof node.name === 'string' ? node.name.slice(0, 256) : text('未命名节点', 'Unnamed node');
      action(item, name, () => dependencies.onNode?.(node.id), typeof dependencies.onNode !== 'function', 'open:' + node.id);
      const remove = action(item, text('取消收藏', 'Remove favorite'), () => toggle(node.id), false, 'remove:' + node.id);
      remove.favoriteIndex = page * pageSize + index;
      remove.setAttribute('aria-label', text('取消收藏：', 'Remove favorite: ') + name); item.appendChild(remove); list.appendChild(item);
    }
    body.appendChild(list);
    if (favorites.length > pageSize) {
      const pages = create('div', undefined, 'node-favorites-controls');
      action(pages, text('上一页', 'Previous'), () => { page--; update(); }, page === 0);
      pages.appendChild(create('span', (page + 1) + ' / ' + Math.ceil(favorites.length / pageSize)));
      action(pages, text('下一页', 'Next'), () => { page++; update(); }, (page + 1) * pageSize >= favorites.length);
      body.appendChild(pages);
    }
    if (restoreFocus) {
      let target = focusTargets.get(focusKey);
      if (!target && typeof focusKey === 'string' && focusKey.startsWith('remove:')) {
        const previousIndex = previousFocus?.favoriteIndex;
        if (Number.isSafeInteger(previousIndex) && favorites.length) {
          const nextIndex = Math.min(previousIndex, favorites.length - 1);
          target = focusTargets.get('remove:' + favorites[nextIndex].id);
        }
      }
      (target || focusTargets.values().next().value)?.focus?.({ preventScroll: true });
    }
  }
  function clear() {
    generation++; storageRevision++; owner = session = null; ids = new Set(); storageSnapshot = null; message = ''; page = 0; removeArmed = false;
    body?.replaceChildren(); if (root) root.hidden = true;
  }
  function mount(parent) {
    clear(); root?.remove();
    if (!parent) return null;
    root = create('section', undefined, 'node-favorites'); root.appendChild(create('h2', text('节点收藏夹', 'Node favorites')));
    body = create('div'); root.appendChild(body); parent.appendChild(root); update(); return root;
  }
  globalThis.window?.addEventListener?.('storage', event => {
    if (!owner || owner !== currentUser() || session !== dependencies.epoch?.() ||
        event?.key !== null && event?.key !== prefix + owner) return;
    try { if (event.storageArea !== localStorage) return; } catch { return; }
    storageRevision++;
    loadStored(); removeArmed = false;
    message = text('已载入其他标签页的收藏更新。', 'Loaded favorites updated in another tab.');
    update();
  });
  globalThis.SubHubNodeFavorites = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, normalize, toggle, isFavorite });
})();
