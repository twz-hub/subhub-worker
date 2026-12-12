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
})();
