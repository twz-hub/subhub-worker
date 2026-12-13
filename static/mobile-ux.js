'use strict';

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
  dismiss.textContent = '收起提示';
  dismiss.setAttribute('aria-label', '收起网络状态提示');
  banner.append(text, dismiss);
  document.body.prepend(banner);
  const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  let wasOffline = navigator.onLine === false;
  let dismissedState = null;

  function update() {
    dismiss.textContent = words('收起提示', 'Dismiss notice');
    dismiss.setAttribute('aria-label', words('收起网络状态提示', 'Dismiss connection notice'));
    let kind = 'online', message = '';
    if (navigator.onLine === false) {
      kind = 'offline';
      wasOffline = true;
      message = words('设备当前离线。已显示的数据可能不是最新；操作结果未确认时，请联网后先刷新核对，再手动重试。', 'Your device is offline. Displayed data may be stale. Reconnect, refresh and check the result before retrying an unconfirmed action.');
    } else if (connection && ['slow-2g', '2g'].includes(connection.effectiveType)) {
      kind = 'slow';
      message = words('浏览器报告当前网络较慢。请求可能需要更久，请勿重复提交；失败后先刷新核对结果再重试。', 'Your browser reports a slow connection. Requests may take longer. Avoid duplicate submissions; refresh and check results before retrying.');
    } else if (connection?.saveData === true) {
      kind = 'save-data';
      message = words('设备已启用省流量模式。面板不会因此自动刷新或重试；需要时请使用现有刷新按钮。', 'Data saver is enabled. The panel will not automatically refresh or retry; use the existing refresh button when needed.');
    } else if (wasOffline) {
      kind = 'restored';
      message = words('设备网络连接已恢复，但不代表服务器已可用。面板没有自动重放操作，请先刷新核对后再重试。', 'Your device is connected again, but the server may still be unavailable. Actions were not replayed. Refresh and check before retrying.');
    }
    banner.dataset.state = kind;
    text.textContent = message;
    banner.hidden = !message || dismissedState === kind;
  }

  dismiss.addEventListener('click', () => {
    dismissedState = banner.dataset.state;
    banner.hidden = true;
  });
  const changed = () => { dismissedState = null; update(); };
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  connection?.addEventListener?.('change', changed);
  update();

  const nav = document.querySelector?.('#nav');
  nav?.addEventListener('keydown', event => {
    if (window.innerWidth > 760 || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const buttons = [...nav.querySelectorAll('.nav-item:not([hidden]):not(:disabled)')].filter(button =>
      button.isConnected !== false && !button.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
      (typeof button.getClientRects !== 'function' || button.getClientRects().length > 0));
    let index = buttons.indexOf(document.activeElement), key = event.key;
    if (index < 0) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
    index = key === 'Home' ? 0 : key === 'End' ? buttons.length - 1 : (index + (key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
    event.preventDefault();
    buttons[index].focus();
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
  const editing = node => !!node?.closest?.('input, select, textarea, [contenteditable="true"], [contenteditable=""]');
  const blocked = () => document.visibilityState === 'hidden' || editing(document.activeElement) ||
    [...(document.querySelectorAll?.('[role="dialog"][aria-modal="true"], dialog[open]') || [])].some(visible);
  const cancel = () => { start = null; };
  const sync = () => {
    update(); cancel();
    const available = gestureAvailable();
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
    if (!enabled || event.touches?.length !== 1 || blocked()) return;
    const target = event.target;
    if (target?.closest?.('button, a, input, select, textarea, summary, [contenteditable], [role="button"]')) return;
    const controls = target?.closest?.('#nodeWindowControls');
    if (!visible(controls)) return;
    const touch = event.touches[0];
    start = { controls, content: controls.textContent, identifier: touch.identifier, x: touch.clientX, y: touch.clientY, at: Date.now() };
  }, { passive: true });
  document.addEventListener('touchmove', event => {
    if (!start) return;
    if (event.touches?.length !== 1 || event.touches[0].identifier !== start.identifier ||
      Math.abs(event.touches[0].clientY - start.y) > 30) cancel();
  }, { passive: true });
  document.addEventListener('touchend', event => {
    const gesture = start;
    cancel();
    if (!enabled || !gesture || event.touches?.length !== 0 || event.changedTouches?.length !== 1 ||
      !visible(gesture.controls) || blocked() || gesture.controls.textContent !== gesture.content) return;
    const touch = event.changedTouches[0];
    const horizontal = touch.clientX - gesture.x;
    const vertical = Math.abs(touch.clientY - gesture.y);
    if (touch.identifier !== gesture.identifier || Date.now() - gesture.at > 1000 || vertical > 30 ||
      Math.abs(horizontal) < 60 || Math.abs(horizontal) < vertical * 2) return;
    const button = gesture.controls.querySelector('[data-node-window="' + (horizontal < 0 ? 'next' : 'previous') + '"]');
    if (visible(button) && !button.disabled) {
      button.click();
      gestureStatus.textContent = horizontal < 0 ? words('已请求下一页。', 'Next page requested.') : words('已请求上一页。', 'Previous page requested.');
    } else gestureStatus.textContent = words('已到分页边界，或当前页暂不可切换。', 'At a page boundary, or page navigation is unavailable.');
  }, { passive: true });
  document.addEventListener('touchcancel', cancel, { passive: true });
  document.addEventListener('visibilitychange', cancel);
  document.addEventListener('focusin', cancel);
  document.addEventListener('scroll', cancel, { capture: true, passive: true });
  window.addEventListener('resize', sync);
  for (const name of ['blur', 'orientationchange', 'pagehide']) window.addEventListener(name, cancel);
  window.SubHubMobileUX = Object.freeze({ sync, cancel });
  sync();
})();
