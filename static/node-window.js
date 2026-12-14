'use strict';

(() => {
  const owners = new WeakMap();
  const english = () => globalThis.SubHubI18n?.getLang() === 'en';
  const copy = (chinese, translated) => english() ? translated : chinese;

  function plan(total, offset = 0, size = 100) {
    const count = Number.isSafeInteger(total) && total >= 0 ? total : 0;
    const limit = Number.isSafeInteger(size) && size > 0 ? Math.min(size, 200) : 100;
    const requested = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
    const last = count ? Math.floor((count - 1) / limit) * limit : 0;
    const start = Math.min(Math.floor(requested / limit) * limit, last);
    const end = Math.min(start + limit, count);
    return { total: count, offset: start, end, size: limit, page: count ? Math.floor(start / limit) + 1 : 0,
      pages: Math.ceil(count / limit), previous: start > 0 ? Math.max(0, start - limit) : null,
      next: end < count ? end : null };
  }

  function renderControls(container, options = {}) {
    if (!container) return null;
    const documentRef = container.ownerDocument || document;
    const active = documentRef.activeElement;
    const focusAction = active && container.contains?.(active) ? active.dataset?.nodeWindow : null;
    const windowPlan = plan(options.total, options.offset, options.size);
    const owner = {};
    owners.set(container, owner);
    container.replaceChildren();
    container.classList?.add('node-window-controls');
    container.setAttribute('role', 'group');
    container.setAttribute('aria-label', copy('节点列表分页', 'Node list pages'));
    const message = documentRef.createElement('p');
    message.className = 'node-window-status';
    message.setAttribute('role', 'status');
    message.setAttribute('aria-live', 'polite');
    message.textContent = copy('当前 ', 'Showing ') + (windowPlan.total ? windowPlan.offset + 1 : 0) + '–' + windowPlan.end + ' / ' + windowPlan.total +
      copy(' 个节点；跨页选择保留，翻页不请求服务器。', ' nodes; selection is retained across pages, with no server request.');
    const buttons = new Map();
    for (const [action, caption, target] of [
      ['previous', copy('上一页', 'Previous page'), windowPlan.previous],
      ['next', copy('下一页', 'Next page'), windowPlan.next],
    ]) {
      const button = documentRef.createElement('button');
      button.type = 'button'; button.className = 'btn btn-ghost btn-sm';
      button.dataset.nodeWindow = action; button.textContent = caption;
      button.disabled = target === null; button.setAttribute('aria-controls', 'nodeList');
      button.addEventListener('click', () => {
        if (owners.get(container) !== owner || target === null || typeof options.onPage !== 'function') return;
        options.onPage(target);
      });
      buttons.set(action, button); container.appendChild(button);
    }
    container.appendChild(message);
    if (focusAction) {
      const matching = buttons.get(focusAction);
      const fallback = [...buttons.values()].find(button => !button.disabled);
      (matching && !matching.disabled ? matching : fallback)?.focus({ preventScroll: true });
    }
    return windowPlan;
  }

  function clear(container) {
    if (!container) return;
    owners.delete(container);
    container.replaceChildren();
  }

  window.SubHubNodeWindow = Object.freeze({ plan, renderControls, clear });
})();
