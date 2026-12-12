'use strict';

(() => {
  let dependencies = {};
  let mask = null;
  let input = null;
  let results = null;
  let status = null;
  let closeButton = null;
  let heading = null;
  let trigger = null;
  let origin = null;
  let owner = null;
  let matches = [];
  let active = 0;
  const pages = [
    ['dashboard', '总览', 'Overview'], ['nodes', '节点管理', 'Nodes'], ['import', '导入节点', 'Import nodes'],
    ['sub', '订阅与导出', 'Subscriptions and export'], ['settings', '设置', 'Settings'],
  ];
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const label = (chinese, en) => english() ? en : chinese;
  const allowed = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const current = () => allowed() && owner === epoch();
  const visible = node => !!node && node.isConnected !== false && !node.hidden && !node.closest?.('[hidden], [inert]') && (node.getClientRects?.().length ?? 1) > 0;
  const blocked = () => Array.from(document.querySelectorAll('[role="dialog"], .modal-mask')).some(node => node !== mask && !mask?.contains(node) && visible(node));
  const create = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function close(restore = true) {
    if (!mask) return;
    const sameSession = current();
    if (!restore || !sameSession) origin = null;
    mask.hidden = true;
    if (typeof dependencies.closeDialogFocus === 'function') dependencies.closeDialogFocus(mask);
    else if (restore && sameSession && visible(origin)) origin.focus();
    owner = null;
    origin = null;
    matches = [];
    input.value = '';
    results.replaceChildren();
    status.textContent = '';
    input.removeAttribute('aria-activedescendant');
    trigger?.setAttribute('aria-expanded', 'false');
  }

  function choose(index) {
    if (!current()) { close(false); return; }
    const item = matches[index];
    if (!item) return;
    close();
    if (item.kind === 'page') dependencies.goto?.(item.id);
    else dependencies.onNode?.(item.id);
  }

  function highlight() {
    const rows = Array.from(results.children);
    for (const [index, row] of rows.entries()) row.setAttribute('aria-selected', String(index === active));
    if (rows[active]) input.setAttribute('aria-activedescendant', rows[active].id);
    else input.removeAttribute('aria-activedescendant');
  }

  function sync() {
    if (trigger) {
      trigger.hidden = !allowed();
      trigger.textContent = label('搜索跳转 Ctrl+K', 'Search Ctrl+K');
    }
    if (!mask) return;
    if (!mask.hidden && !current()) close(false);
    input.placeholder = label('搜索页面或已加载节点名称', 'Search pages or loaded node names');
    input.setAttribute('aria-label', label('搜索页面或节点名称', 'Search page or node names'));
    heading.textContent = label('搜索与跳转', 'Search and navigate');
    closeButton.textContent = label('关闭', 'Close');
    if (!mask.hidden) search();
  }

  function search() {
    if (!current()) { close(false); return; }
    const query = input.value.trim().slice(0, 128).toLocaleLowerCase();
    matches = pages.filter(item => item.join(' ').toLocaleLowerCase().includes(query)).map(item => ({
      kind: 'page', id: item[0], name: label(item[1], item[2]),
    }));
    const nodes = dependencies.getNodes?.();
    if (query && Array.isArray(nodes)) {
      for (const node of nodes.slice(0, 5000)) {
        if (matches.length >= 20) break;
        if (!node || typeof node.id !== 'string' || typeof node.name !== 'string') continue;
        if (node.name.toLocaleLowerCase().includes(query)) matches.push({ kind: 'node', id: node.id, name: node.name.slice(0, 256) });
      }
    }
    matches = matches.slice(0, 20);
    active = 0;
    results.replaceChildren();
    for (const [index, item] of matches.entries()) {
      const row = create('li', 'command-result');
      row.id = 'commandResult-' + index;
      row.setAttribute('role', 'option');
      const button = create('button', '', item.name);
      button.type = 'button'; button.tabIndex = -1;
      button.appendChild(create('span', 'command-result-kind', item.kind === 'page' ? label('页面', 'Page') : label('节点详情', 'Node details')));
      button.addEventListener('click', () => choose(index));
      row.appendChild(button); results.appendChild(row);
    }
    status.textContent = matches.length ? label('找到 ', 'Found ') + matches.length + label(' 项，最多显示 20 项。仅搜索已加载节点名称。', ' results; up to 20 shown. Searches loaded node names only.')
      : label('没有匹配项。尝试页面名称或已加载节点名称。', 'No matches. Try a page name or a loaded node name.');
    highlight();
  }

  function open() {
    sync();
    if (!mask || !allowed() || blocked() || !mask.hidden) return false;
    owner = epoch(); origin = document.activeElement;
    mask.hidden = false;
    trigger?.setAttribute('aria-expanded', 'true');
    input.value = '';
    input.placeholder = label('搜索页面或已加载节点名称', 'Search pages or loaded node names');
    input.setAttribute('aria-label', label('搜索页面或节点名称', 'Search page or node names'));
    heading.textContent = label('搜索与跳转', 'Search and navigate');
    trigger.textContent = label('搜索跳转 Ctrl+K', 'Search Ctrl+K');
    closeButton.textContent = label('关闭', 'Close');
    search();
    if (typeof dependencies.openDialogFocus === 'function') {
      const guardedOrigin = {
        get isConnected() { return current() && visible(origin); },
        closest(selector) { return origin?.closest?.(selector); },
        focus() { if (current() && visible(origin)) origin.focus(); },
      };
      dependencies.openDialogFocus(mask, input, guardedOrigin, () => close());
    }
    else input.focus();
    return true;
  }

  function keydown(event) {
    if (event.isComposing || event.keyCode === 229 || event.repeat) return;
    if (mask && !mask.hidden) {
      if (!current()) { close(false); return; }
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation?.(); close(); }
      else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        active = matches.length ? (active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length : 0;
        highlight();
      } else if (event.key === 'Enter' && document.activeElement === input) { event.preventDefault(); choose(active); }
      else if (event.key === 'Tab' && typeof dependencies.openDialogFocus !== 'function') {
        event.preventDefault();
        (document.activeElement === input ? closeButton : input).focus();
      }
      return;
    }
    if (event.defaultPrevented || event.altKey || !(event.ctrlKey || event.metaKey) || event.shiftKey || String(event.key).toLowerCase() !== 'k') return;
    if (open()) event.preventDefault();
  }

  function mount(parent) {
    if (!parent || mask) return trigger;
    trigger = create('button', 'btn btn-ghost btn-sm', label('搜索跳转 Ctrl+K', 'Search Ctrl+K'));
    trigger.type = 'button'; trigger.setAttribute('aria-haspopup', 'dialog'); trigger.setAttribute('aria-expanded', 'false');
    trigger.addEventListener('click', open); parent.appendChild(trigger);
    mask = create('div', 'command-palette-mask'); mask.id = 'commandPaletteMask'; mask.hidden = true;
    const dialog = create('section', 'command-palette');
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'commandPaletteTitle');
    heading = create('h2', '', label('搜索与跳转', 'Search and navigate')); heading.id = 'commandPaletteTitle';
    input = create('input', 'input'); input.type = 'search'; input.maxLength = 128;
    input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'commandPaletteResults'); input.setAttribute('aria-label', label('搜索页面或节点名称', 'Search page or node names'));
    input.addEventListener('input', search);
    results = create('ul', 'command-results'); results.id = 'commandPaletteResults'; results.setAttribute('role', 'listbox');
    status = create('p', 'command-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    closeButton = create('button', 'btn btn-ghost', label('关闭', 'Close')); closeButton.type = 'button'; closeButton.addEventListener('click', () => close());
    dialog.append(heading, input, results, status, closeButton); mask.appendChild(dialog); document.body.appendChild(mask);
    mask.addEventListener('click', event => { if (event.target === mask) close(); });
    document.addEventListener('keydown', keydown);
    sync();
    return trigger;
  }

  window.SubHubCommandPalette = Object.freeze({
    bind(value) { close(false); dependencies = value || {}; sync(); }, mount, open, sync,
    clear() { close(false); sync(); }, isOpen: () => !!mask && !mask.hidden,
  });
})();
