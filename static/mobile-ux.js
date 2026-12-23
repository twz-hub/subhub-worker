'use strict';

// Small, dependency-free geometry helpers are exported for device/VM regression
// tests and kept identical to the thresholds used by the touch controller.
const mobileSwipeDirection = (deltaX, deltaY, elapsedMs, threshold = 60) => {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY) || !Number.isFinite(elapsedMs) || elapsedMs > 1000) return null;
  if (Math.abs(deltaY) > 30 || Math.abs(deltaX) < threshold || Math.abs(deltaX) < Math.abs(deltaY) * 2) return null;
  return deltaX < 0 ? 'next' : 'previous';
};
const mobileSwipeStartAllowed = (target, enabled, blocked) => Boolean(enabled && !blocked && target?.closest?.('.node-window-status'));
globalThis.SubHubMobileGesture = Object.freeze({ direction: mobileSwipeDirection, startAllowed: mobileSwipeStartAllowed });

(() => {
  if (typeof document === 'undefined' || !document.body) return;
  const words = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const banner = document.createElement('aside');
  banner.className = 'connection-notice';
  banner.hidden = true;
  banner.setAttribute('role', 'status');
  banner.setAttribute('aria-live', 'polite');
  banner.setAttribute('aria-atomic', 'true');
  const text = document.createElement('span');
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'btn btn-ghost';
  banner.append(text, dismiss);
  document.body.prepend(banner);
  const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;

  function update() {
    const label = words('收起提示', 'Dismiss notice');
    if (dismiss.textContent !== label) {
      dismiss.textContent = label;
      dismiss.setAttribute('aria-label', words('收起网络状态提示', 'Dismiss connection notice'));
    }
    let kind = 'online', message = '';
    if (navigator.onLine === false) {
      kind = 'offline';
      message = words('设备当前离线。已显示的数据可能不是最新；操作结果未确认时，请联网后先刷新核对，再手动重试。', 'Your device is offline. Displayed data may be stale. Reconnect, refresh and check the result before retrying an unconfirmed action.');
    } else if (connection && ['slow-2g', '2g'].includes(connection.effectiveType)) {
      kind = 'slow';
      message = words('浏览器报告当前网络较慢。请求可能需要更久，请勿重复提交；失败后先刷新核对结果再重试。', 'Your browser reports a slow connection. Requests may take longer. Avoid duplicate submissions; refresh and check results before retrying.');
    } else if (connection?.saveData === true) {
      kind = 'save-data';
      message = words('设备已启用省流量模式。面板不会因此自动刷新或重试；需要时请使用现有刷新按钮。', 'Data saver is enabled. The panel will not automatically refresh or retry; use the existing refresh button when needed.');
    } else if (banner.dataset.state === 'offline' || banner.dataset.state === 'restored') {
      kind = 'restored';
      message = words('设备网络连接已恢复，但不代表服务器已可用。面板没有自动重放操作，请先刷新核对后再重试。', 'Your device is connected again, but the server may still be unavailable. Actions were not replayed. Refresh and check before retrying.');
    }
    if (banner.dataset.state !== kind) {
      banner.dataset.state = kind;
      banner.hidden = !message;
    }
    if (text.textContent !== message) text.textContent = message;
  }

  dismiss.addEventListener('click', () => {
    banner.hidden = true;
  });
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  connection?.addEventListener?.('change', update);
  update();

  const nav = document.querySelector?.('#nav');
  if (nav) {
    nav.classList?.add?.('mobile-bottom-nav');
    nav.setAttribute?.('aria-orientation', 'horizontal');
  }
  const allNavItems = () => [...(nav?.querySelectorAll?.('.nav-item') || [])];
  const navButtons = () => [...(nav?.querySelectorAll?.('.nav-item:not([hidden]):not(:disabled)') || [])].filter(button =>
    button.isConnected !== false && !button.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
    (typeof button.getClientRects !== 'function' || button.getClientRects().length > 0));
  const focusNavButton = (button) => {
    const buttons = navButtons(); if (!button || !buttons.includes(button)) return;
    if (window.innerWidth <= 760) buttons.forEach(item => item.setAttribute('tabindex', item === button ? '0' : '-1'));
    button.focus({ preventScroll: true });
  };
  const syncNavTabs = () => {
    const items = allNavItems();
    if (window.innerWidth > 760) {
      items.forEach(item => item.removeAttribute?.('tabindex'));
      return;
    }
    const buttons = navButtons();
    for (const item of items) if (!buttons.includes(item)) item.removeAttribute?.('tabindex');
    if (!buttons.length) return;
    const active = buttons.includes(document.activeElement) ? document.activeElement : buttons.find(item => item.classList?.contains?.('active')) || buttons[0];
    buttons.forEach(item => item.setAttribute('tabindex', item === active ? '0' : '-1'));
  };
  syncNavTabs();
  window.addEventListener('resize', syncNavTabs);
  if (nav && typeof MutationObserver === 'function') {
    new MutationObserver(syncNavTabs).observe(nav, { subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'disabled'] });
  }
  nav?.addEventListener('click', event => {
    const button = event.target?.closest?.('.nav-item');
    if (button && window.innerWidth <= 760) focusNavButton(button);
  });
  nav?.addEventListener('keydown', event => {
    if (window.innerWidth > 760 || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const buttons = navButtons();
    let index = buttons.indexOf(document.activeElement), key = event.key;
    if (index < 0) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
    index = key === 'Home' ? 0 : key === 'End' ? buttons.length - 1 : (index + (key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
    event.preventDefault();
    focusNavButton(buttons[index]);
  });

  const gestureParent = document.querySelector?.('#page-nodes .page-head-actions');
  if (!gestureParent || typeof document.addEventListener !== 'function') return;
  const gestureToggle = document.createElement('button');
  gestureToggle.type = 'button';
  gestureToggle.className = 'btn btn-ghost mobile-page-gesture-toggle';
  gestureToggle.textContent = '分页手势：关闭';
  gestureToggle.setAttribute('aria-pressed', 'false');
  gestureToggle.setAttribute('aria-describedby', 'mobilePageGestureHint');
  const gestureHint = document.createElement('p');
  gestureHint.id = 'mobilePageGestureHint';
  gestureHint.className = 'mobile-page-gesture-hint';
  gestureHint.textContent = '可选：在列表底部分页说明上左右滑动翻页。上下滚动不受影响，也可使用上一页 / 下一页按钮。';
  const gestureStatus = document.createElement('p');
  gestureStatus.className = 'mobile-page-gesture-status';
  gestureStatus.setAttribute('role', 'status');
  gestureStatus.setAttribute('aria-live', 'polite');
  gestureParent.append(gestureToggle, gestureHint, gestureStatus);
  let enabled = false;
  let start = null;
  const gestureAvailable = () => window.innerWidth <= 760 || window.matchMedia?.('(pointer: coarse)').matches === true;
  const visible = node => !!node && node.isConnected !== false && !node.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
    (typeof node.getClientRects !== 'function' || node.getClientRects().length > 0);
  const editing = node => node?.type !== 'checkbox' && !!node?.closest?.('input, select, textarea, [contenteditable="true"], [contenteditable=""]');
  const blocked = () => document.visibilityState === 'hidden' || editing(document.activeElement) ||
    [...(document.querySelectorAll?.('[role="dialog"][aria-modal="true"], [role="alertdialog"], dialog[open]') || [])].some(visible);
  const batch = document.getElementById?.('nodeBatch');
  const handle = document.createElement('button');
  const selected = () => window.innerWidth <= 760 && batch?.dataset.selected === 'true';
  let ignoreClickUntil = 0;
  const cancel = () => {
    if (start?.controls === handle) ignoreClickUntil = Date.now() + 500;
    start = null;
  };
  function renderBatch(collapsed = batch?.dataset.collapsed === 'true') {
    if (!batch) return;
    const active = selected();
    if (!active && document.activeElement === handle) document.getElementById('cbAll')?.focus({ preventScroll: true });
    handle.hidden = !active;
    collapsed = active && collapsed;
    batch.dataset.collapsed = String(collapsed);
    handle.setAttribute('aria-expanded', String(!collapsed));
    handle.textContent = collapsed ? words('点按或上滑展开批量操作', 'Tap or swipe up to show bulk actions')
      : words('点按或下滑收起批量操作', 'Tap or swipe down to hide bulk actions');
  }
  document.addEventListener('keydown', event => {
    const active = document.activeElement;
    if (event.key !== 'Escape' || !selected() || batch?.dataset.collapsed === 'true' || blocked() ||
      !(active === handle || active?.closest?.('#nodeBatch'))) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    renderBatch(true);
  });
  if (batch && typeof MutationObserver === 'function') {
    handle.type = 'button';
    handle.className = 'btn btn-ghost mobile-batch-handle';
    handle.setAttribute('aria-describedby', 'nodeSelectionCount');
    handle.addEventListener('click', event => {
      if (!selected() || blocked() || !visible(handle) || (event.detail && Date.now() < ignoreClickUntil)) return;
      handle.focus({ preventScroll: true });
      renderBatch(batch.dataset.collapsed !== 'true');
    });
    batch.prepend(handle);
    new MutationObserver(() => { cancel(); renderBatch(); }).observe(batch, { attributes: true, attributeFilter: ['data-selected'] });
  }
  const sync = () => {
    update(); cancel(); renderBatch();
    const available = gestureAvailable();
    if (!available && document.activeElement === gestureToggle) {
      const controls = document.querySelector?.('#nodeWindowControls');
      const nav = document.querySelector?.('#nav');
      const candidates = [
        ...['next', 'previous'].map(direction => controls?.querySelector?.('[data-node-window="' + direction + '"]')),
        document.querySelector?.('#btnRefreshNodes'),
        ...(nav?.querySelectorAll?.('.nav-item:not([hidden]):not(:disabled)') || []),
      ];
      const replacement = candidates.find(button => visible(button) && !button.disabled);
      replacement?.focus?.({ preventScroll: true });
    }
    gestureToggle.hidden = gestureHint.hidden = gestureStatus.hidden = !available;
    if (!available) enabled = false;
    gestureToggle.textContent = words('分页手势：', 'Page gestures: ') + (enabled ? words('开启', 'on') : words('关闭', 'off'));
    gestureToggle.setAttribute('aria-pressed', String(enabled));
    gestureHint.textContent = words('可选：在列表底部分页说明上左右滑动翻页。上下滚动不受影响，也可使用上一页 / 下一页按钮。', 'Optional: swipe left or right on the pagination text below the list. Vertical scrolling is preserved. Previous / Next buttons work without gestures.');
    gestureStatus.textContent = enabled ? words('手势已开启；向左下一页，向右上一页。弹窗、编辑或滚动时取消。', 'Gestures enabled: left for next, right for previous. Dialogs, editing and scrolling cancel a gesture.') : '';
  };
  gestureToggle.addEventListener('click', () => {
    enabled = !enabled;
    sync();
  });
  document.addEventListener('touchstart', event => {
    cancel();
    const target = event.target;
    const onHandle = target === handle;
    if (onHandle) ignoreClickUntil = Date.now() + 500;
    if ((onHandle ? !selected() : !enabled) || event.touches?.length !== 1 || blocked()) return;
    if (!onHandle && target?.closest?.('button, a, input, select, textarea, summary, [contenteditable], [role="button"]')) return;
    // Only the explanatory status line starts a page swipe. Buttons and labels
    // must retain native activation and scrolling must remain vertical.
    const statusTarget = target?.closest?.('.node-window-status');
    const controls = onHandle ? handle : statusTarget?.closest?.('#nodeWindowControls');
    if (!visible(controls)) return;
    const touch = event.touches[0];
    start = { controls, content: controls.textContent, identifier: touch.identifier, x: touch.clientX, y: touch.clientY, at: Date.now(), moved: false };
  }, { passive: true });
  document.addEventListener('touchmove', event => {
    if (!start) return;
    if (event.touches?.length !== 1 || event.touches[0].identifier !== start.identifier) return cancel();
    const horizontal = Math.abs(event.touches[0].clientX - start.x);
    const vertical = Math.abs(event.touches[0].clientY - start.y);
    if (horizontal >= 12 || vertical >= 12) start.moved = true;
    if ((start.controls === handle ? horizontal : vertical) > 30) cancel();
  }, { passive: true });
  document.addEventListener('touchend', event => {
    const gesture = start;
    cancel();
    if (!gesture || event.touches?.length !== 0 || event.changedTouches?.length !== 1 ||
      !visible(gesture.controls) || blocked() || gesture.controls.textContent !== gesture.content) return;
    const touch = event.changedTouches[0];
    const horizontal = touch.clientX - gesture.x;
    const vertical = Math.abs(touch.clientY - gesture.y);
    if (touch.identifier !== gesture.identifier || Date.now() - gesture.at > 1000) return;
    if (gesture.controls === handle) {
      if (!gesture.moved && vertical < 12 && Math.abs(horizontal) < 12) ignoreClickUntil = 0;
      if (!selected() || vertical < 60 || Math.abs(horizontal) > 30) return;
      handle.focus({ preventScroll: true });
      renderBatch(touch.clientY > gesture.y);
      return;
    }
    const direction = globalThis.SubHubMobileGesture.direction(horizontal, touch.clientY - gesture.y, Date.now() - gesture.at);
    if (!enabled || !direction) return;
    const button = gesture.controls.querySelector('[data-node-window="' + direction + '"]');
    if (visible(button) && !button.disabled) {
      button.click();
      gestureStatus.textContent = direction === 'next' ? words('已请求下一页。', 'Next page requested.') : words('已请求上一页。', 'Previous page requested.');
    } else gestureStatus.textContent = words('已到分页边界，或当前页暂不可切换。', 'At a page boundary, or page navigation is unavailable.');
  }, { passive: true });
  document.addEventListener('touchcancel', event => {
    cancel();
    if (event.target === handle && event.touches?.length === 0) ignoreClickUntil = 0;
  }, { passive: true });
  document.addEventListener('visibilitychange', cancel);
  document.addEventListener('focusin', cancel);
  document.addEventListener('scroll', cancel, { capture: true, passive: true });
  window.addEventListener('resize', sync);
  for (const name of ['blur', 'orientationchange', 'pagehide']) window.addEventListener(name, cancel);
  window.SubHubMobileUX = Object.freeze({ sync, cancel });
  sync();
})();
