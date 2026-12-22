'use strict';

(() => {
  const cacheName = 'subhub-public-offline-v1', workerPath = '/panel-offline-worker.js';
  let dependencies = {}, root = null, owner = null, revision = 0, busy = false, message = '';
  const authorized = () => dependencies.authorized?.() === true;
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const create = (tag, value) => { const element = document.createElement(tag); if (value) element.textContent = value; return element; };
  const supported = () => !!globalThis.navigator?.serviceWorker && !!globalThis.caches && globalThis.isSecureContext === true;
  const current = (captured, version) => authorized() && dependencies.epoch?.() === captured && owner === captured && revision === version;
  const ours = registration => {
    const workers = [registration?.active, registration?.waiting, registration?.installing].filter(Boolean);
    return workers.length > 0 && workers.every(worker => {
      if (!worker.scriptURL) return false;
      const url = new URL(worker.scriptURL, location.origin);
      return url.origin === location.origin && url.pathname === workerPath && !url.search;
    });
  };
  function clear() {
    revision++; busy = false; owner = null; message = '';
    if (root) { root.replaceChildren(); root.hidden = true; }
  }
  async function operate(enable) {
    if (!authorized() || owner !== dependencies.epoch?.() || busy || !supported()) return false;
    const captured = owner, version = revision;
    const restoreFocus = root.contains?.(document.activeElement) && document.activeElement?.dataset?.pwaAction === (enable ? 'enable' : 'disable');
    busy = true; message = text('正在处理…', 'Working…'); render();
    try {
      const registration = await navigator.serviceWorker.getRegistration('/');
      if (!current(captured, version)) return false;
      if (registration && !ours(registration)) throw new Error('foreign_worker');
      if (enable) {
        if (!registration) {
          const installed = await navigator.serviceWorker.register(workerPath, { scope: '/', updateViaCache: 'none' });
          if (!current(captured, version)) return false;
        }
        message = text('已请求启用。请联网重新打开页面后使用；离线资源安装失败时需联网重试。不缓存面板数据。', 'Enable requested. Reopen while online to use it; retry online if offline assets fail to install. Panel data is never cached.');
      } else {
        if (registration && !await registration.unregister()) throw new Error('unregister_failed');
        if (!current(captured, version)) return false;
        await caches.delete(cacheName);
        if (!current(captured, version)) return false;
        message = text('已停用并清理本功能缓存。关闭已打开的面板标签页后生效。', 'Disabled and cleared this feature’s cache. Close existing panel tabs to finish.');
      }
      return true;
    } catch (error) {
      if (!current(captured, version)) return false;
      message = error?.message === 'foreign_worker'
        ? text('已有其他离线服务，未覆盖。请先在浏览器站点设置中核查。', 'Another offline service exists and was left unchanged. Check browser site settings first.')
        : text('未能完成。请检查网络、浏览器站点权限后重试；不会重放管理操作。', 'Could not finish. Check your connection and site permissions, then retry. Management actions are never replayed.');
      return false;
    } finally {
      if (current(captured, version)) {
        const active = document.activeElement;
        const focusReleased = !active || active === document.body || active === document.documentElement || active.isConnected === false;
        busy = false; render(restoreFocus && focusReleased ? enable : undefined);
      }
    }
  }
  function render(focusAction) {
    if (!root) return;
    if (!authorized() || owner !== dependencies.epoch?.()) { clear(); return; }
    root.replaceChildren(); root.hidden = false;
    root.setAttribute('aria-busy', String(busy));
    root.appendChild(create('h3', text('安全离线说明（可选）', 'Safe offline help (optional)')));
    root.appendChild(create('p', text('仅缓存公开离线说明、样式和图标；不缓存登录面板、API、节点、订阅或凭证。离线不能管理，也不会重放操作。', 'Caches only public offline help, styles and an icon. No signed-in panel, API, node, subscription or credential data is cached. Offline management and operation replay are unavailable.')));
    root.appendChild(create('p', text('启用仅安装本地离线服务，不保证浏览器支持应用安装；无需接管当前页面，重新打开后生效。', 'Enabling installs an offline service only; app installation depends on your browser. It does not take over this page; reopen to activate.')));
    const actions = create('div'); actions.className = 'panel-pwa-actions';
    const captured = owner, version = revision;
    let focusTarget;
    for (const [enable, label] of [[true, text('启用离线说明', 'Enable offline help')], [false, text('停用并清理缓存', 'Disable and clear cache')]]) {
      const button = create('button', label); button.type = 'button'; button.className = 'btn btn-ghost'; button.disabled = busy || !supported();
      button.dataset.pwaAction = enable ? 'enable' : 'disable';
      if (focusAction === enable) focusTarget = button;
      button.addEventListener('click', () => { if (current(captured, version)) void operate(enable); }); actions.appendChild(button);
    }
    root.appendChild(actions);
    const status = create('p', supported() ? message : text('此环境不支持安全离线服务。请保持联网使用面板。', 'Secure offline services are unavailable here. Keep the panel online.'));
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true'); root.appendChild(status);
    if (!focusTarget?.disabled) focusTarget?.focus?.({ preventScroll: true });
  }
  function update() {
    if (!authorized()) { clear(); return; }
    if (owner !== dependencies.epoch?.()) { clear(); owner = dependencies.epoch?.(); }
    render();
  }
  function mount(parent) {
    if (!parent) return null;
    root = create('section'); root.className = 'panel-pwa'; parent.appendChild(root); update(); return root;
  }
  window.SubHubPanelPwa = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, enable: () => operate(true), disable: () => operate(false) });
})();
