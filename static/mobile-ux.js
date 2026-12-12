'use strict';

(() => {
  if (typeof document === 'undefined' || !document.body) return;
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
    let kind = 'online', message = '';
    if (navigator.onLine === false) {
      kind = 'offline';
      wasOffline = true;
      message = '设备当前离线。已显示的数据可能不是最新；操作结果未确认时，请联网后先刷新核对，再手动重试。';
    } else if (connection && ['slow-2g', '2g'].includes(connection.effectiveType)) {
      kind = 'slow';
      message = '浏览器报告当前网络较慢。请求可能需要更久，请勿重复提交；失败后先刷新核对结果再重试。';
    } else if (connection?.saveData === true) {
      kind = 'save-data';
      message = '设备已启用省流量模式。面板不会因此自动刷新或重试；需要时请使用现有刷新按钮。';
    } else if (wasOffline) {
      kind = 'restored';
      message = '设备网络连接已恢复，但不代表服务器已可用。面板没有自动重放操作，请先刷新核对后再重试。';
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
  gestureParent.append(gestureToggle, gestureHint);
  let enabled = false;
  let start = null;
  const visible = node => !!node && node.isConnected !== false && !node.closest?.('[hidden], [inert]') &&
    (typeof node.getClientRects !== 'function' || node.getClientRects().length > 0);
  const cancel = () => { start = null; };
  gestureToggle.addEventListener('click', () => {
    enabled = !enabled;
    cancel();
    gestureToggle.textContent = '分页手势：' + (enabled ? '开启' : '关闭');
    gestureToggle.setAttribute('aria-pressed', String(enabled));
  });
  document.addEventListener('touchstart', event => {
    cancel();
    if (!enabled || event.touches?.length !== 1 || document.visibilityState === 'hidden') return;
    const target = event.target;
    if (target?.closest?.('button, a, input, select, textarea, summary, [contenteditable], [role="button"]')) return;
    const controls = target?.closest?.('#nodeWindowControls');
    if (!visible(controls)) return;
    const touch = event.touches[0];
    start = { controls, identifier: touch.identifier, x: touch.clientX, y: touch.clientY, at: Date.now() };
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
      !visible(gesture.controls) || document.visibilityState === 'hidden') return;
    const touch = event.changedTouches[0];
    const horizontal = touch.clientX - gesture.x;
    const vertical = Math.abs(touch.clientY - gesture.y);
    if (touch.identifier !== gesture.identifier || Date.now() - gesture.at > 1000 || vertical > 30 ||
      Math.abs(horizontal) < 60 || Math.abs(horizontal) < vertical * 2) return;
    const button = gesture.controls.querySelector('[data-node-window="' + (horizontal < 0 ? 'next' : 'previous') + '"]');
    if (visible(button) && !button.disabled) button.click();
  }, { passive: true });
  document.addEventListener('touchcancel', cancel, { passive: true });
  document.addEventListener('visibilitychange', cancel);
})();
