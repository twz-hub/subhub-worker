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

  function range(total, scrollOffset = 0, viewportSize = 700, rowSize = 160, overscan = 8, heightAt) {
    const count = Number.isSafeInteger(total) && total >= 0 ? total : 0;
    const estimate = Number.isFinite(rowSize) && rowSize > 0 ? rowSize : 160;
    const viewport = Number.isFinite(viewportSize) && viewportSize > 0 ? viewportSize : 700;
    const extra = Number.isSafeInteger(overscan) && overscan >= 0 ? Math.min(overscan, 50) : 8;
    if (Array.isArray(heightAt) && heightAt.length === count + 1) {
      const target = Math.max(0, Number.isFinite(scrollOffset) ? scrollOffset : 0);
      let low = 0, high = count;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (heightAt[middle + 1] <= target) low = middle + 1;
        else high = middle;
      }
      const start = Math.max(0, low - extra);
      let end = start;
      while (end < count && heightAt[end] - heightAt[start] < viewport) end++;
      end = Math.min(count, end + extra);
      return { total: count, start, end, top: heightAt[start], bottom: heightAt[count] - heightAt[end], rowSize: estimate };
    }
    const height = index => {
      const measured = typeof heightAt === 'function' ? heightAt(index) : null;
      return Number.isFinite(measured) && measured > 0 ? measured : estimate;
    };
    const target = Math.max(0, Number.isFinite(scrollOffset) ? scrollOffset : 0);
    let start = 0, top = 0;
    while (start < count && top + height(start) <= target) top += height(start++);
    start = Math.max(0, start - extra);
    top = 0;
    for (let index = 0; index < start; index++) top += height(index);
    let end = start, visible = 0;
    while (end < count && (visible < viewport || end - start < extra)) visible += height(end++);
    for (let index = 0; index < extra && end < count; index++) visible += height(end++);
    let totalHeight = top + visible;
    for (let index = end; index < count; index++) totalHeight += height(index);
    return { total: count, start, end, top, bottom: Math.max(0, totalHeight - top - visible), rowSize: estimate };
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

  window.SubHubNodeWindow = Object.freeze({ plan, range, renderControls, clear });
})();
