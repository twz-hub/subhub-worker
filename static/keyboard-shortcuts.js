'use strict';

(() => {
  let dependencies = {};
  let mask = null;
  let closeButton = null;
  let trigger = null;
  let origin = null;
  let owner = null;
  let managed = false;
  const background = new Map();
  const session = () => dependencies.getSession?.() || {};
  const allowed = () => session().admin === true;
  const visible = node => !!node && !node.hidden && !node.closest?.('[hidden]') && node.getClientRects().length > 0;
  const editing = target => !!target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]');
  const blocked = () => Array.from(document.querySelectorAll('[role="dialog"], .modal-mask')).some(node => node !== mask && !mask?.contains(node) && visible(node));
  const rows = () => Array.from(document.querySelectorAll('#nodeList .node-row')).filter(visible);

  function close(restore = true) {
    if (!mask) return;
    const sameOwner = owner === session().epoch && allowed();
    mask.hidden = true;
    if (!restore || !sameOwner) owner = null;
    if (managed) dependencies.closeDialogFocus?.(mask);
    for (const [node, inert] of background) node.inert = inert;
    background.clear();
    trigger?.setAttribute('aria-expanded', 'false');
    if (!managed && restore && sameOwner && visible(origin)) origin.focus();
    managed = false;
    owner = null;
    origin = null;
  }

  function open() {
    if (!allowed() || blocked() || !mask || !mask.hidden) return;
    origin = document.activeElement;
    owner = session().epoch;
    mask.hidden = false;
    trigger?.setAttribute('aria-expanded', 'true');
    managed = typeof dependencies.openDialogFocus === 'function' && typeof dependencies.closeDialogFocus === 'function';
    if (managed) {
      const previous = origin, capturedOwner = owner;
      const safeOrigin = {
        get isConnected() { return allowed() && owner === capturedOwner && session().epoch === capturedOwner && visible(previous); },
        closest: selector => previous?.closest?.(selector),
        focus: () => previous?.focus(),
      };
      dependencies.openDialogFocus(mask, closeButton, safeOrigin, () => close());
    } else {
      for (const node of document.body.children) {
        if (node === mask) continue;
        background.set(node, node.inert);
        node.inert = true;
      }
      closeButton.focus();
    }
  }

  function keydown(event) {
    if (mask && !mask.hidden) {
      if (!allowed() || owner !== session().epoch) { close(false); return; }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      else if (event.key === 'Tab') { event.preventDefault(); closeButton.focus(); }
      return;
    }
    if (!allowed() || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey || editing(event.target) || blocked()) return;
    if (event.key === '?') { event.preventDefault(); open(); return; }
    if (event.shiftKey || dependencies.isNodePage?.() !== true) return;
    if (event.key === '/') {
      const search = document.getElementById('nodeSearch');
      if (visible(search)) { event.preventDefault(); search.focus(); }
      return;
    }
    const list = rows();
    if (!list.length) return;
    const current = document.activeElement?.closest?.('.node-row');
    const index = list.indexOf(current);
    if (['ArrowDown', 'ArrowUp', 'j', 'k'].includes(event.key)) {
      const step = ['ArrowDown', 'j'].includes(event.key) ? 1 : -1;
      const next = index < 0 ? (step > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, index + step));
      const button = list[next].querySelector('.node-name');
      if (button) { event.preventDefault(); button.focus(); }
    } else if (event.key === 'x' && index >= 0) {
      const checkbox = current.querySelector('[data-check]');
      if (checkbox && !checkbox.disabled) { event.preventDefault(); checkbox.click(); }
    } else if (event.key === 'a') {
      const boxes = list.map(row => row.querySelector('[data-check]')).filter(box => box && !box.disabled);
      const checked = !boxes.every(box => box.checked);
      event.preventDefault();
      for (const box of boxes) if (box.checked !== checked) box.click();
    }
  }

  function mount(parent) {
    if (!parent || mask) return;
    trigger = document.createElement('button');
    trigger.type = 'button'; trigger.className = 'btn btn-ghost btn-sm';
    trigger.textContent = '快捷键 ?'; trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.addEventListener('click', open);
    parent.appendChild(trigger);
    mask = document.createElement('div'); mask.hidden = true; mask.className = 'keyboard-help-mask';
    const dialog = document.createElement('section'); dialog.className = 'keyboard-help';
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'keyboardHelpTitle');
    const title = document.createElement('h2'); title.id = 'keyboardHelpTitle'; title.textContent = '键盘快捷键';
    const body = document.createElement('p'); body.textContent = '节点工作区：/ 聚焦搜索；↑ / ↓ 或 j / k 移动到已渲染节点；x 切换当前节点选择；a 全选或取消已渲染节点（不包含尚未展开的节点）。? 显示帮助；Esc 关闭帮助。输入框与其他弹窗内暂停快捷键。快捷键不会删除、测活或提交变更。';
    closeButton = document.createElement('button'); closeButton.type = 'button'; closeButton.className = 'btn btn-primary'; closeButton.textContent = '关闭帮助'; closeButton.addEventListener('click', () => close());
    dialog.append(title, body, closeButton); mask.appendChild(dialog); document.body.appendChild(mask);
    mask.addEventListener('click', event => { if (event.target === mask) close(); });
    document.addEventListener('keydown', keydown);
    document.addEventListener('focusin', event => {
      if (!mask || mask.hidden) return;
      if (!allowed() || owner !== session().epoch) { close(false); return; }
      if (!mask.contains(event.target)) closeButton.focus();
    });
  }

  globalThis.SubHubKeyboardShortcuts = Object.freeze({ bind(value) { dependencies = value || {}; }, mount, clear() { close(false); }, open, isOpen: () => !!mask && !mask.hidden });
})();
