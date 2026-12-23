'use strict';

(() => {
  if (globalThis.SubHubPanelSession) return;
  const document = globalThis.document;
  const boundaryKey = 'subhub_session_boundary';
  const readBoundary = () => {
    try { return globalThis.localStorage.getItem(boundaryKey) || ''; } catch { return null; }
  };
  let boundary = readBoundary(), invalidated = false;
  const invalidate = () => {
    if (!invalidated) { invalidated = true; globalThis.showAuthMask?.(); }
    return false;
  };
  const checkBoundary = (owner = boundary) => owner === boundary && boundary !== null && !invalidated &&
    (readBoundary() === boundary || invalidate());
  const publishBoundary = () => {
    const marker = String(Math.random()) + Date.now();
    try { globalThis.localStorage.setItem(boundaryKey, marker); } catch {}
    const next = readBoundary();
    if (next !== marker) throw new Error('登录状态无法同步，请检查浏览器存储设置');
    invalidated = false;
    return boundary = next;
  };
  const beginBoundary = () => {
    if (!checkBoundary()) throw new Error('登录状态无法同步，请检查浏览器存储设置');
    return boundary;
  };
  globalThis.SubHubSessionBoundary = {
    begin: beginBoundary,
    beginLogin() {
      boundary = readBoundary();
      if (boundary === null) throw new Error('登录状态无法同步，请检查浏览器存储设置');
      invalidated = false;
      return beginBoundary();
    },
    check: checkBoundary,
    token: () => boundary,
    changesCookie: path => ['/api/login', '/api/setup', '/api/logout', '/api/me/password', '/api/me/sessions/revoke', '/api/me/sessions/revoke-all'].includes(path),
    capture: beginBoundary,
    complete(owner, success) {
      if (!success) return owner;
      const current = owner === boundary && !invalidated && readBoundary() === boundary;
      try {
        const next = publishBoundary();
        if (!current) { invalidate(); return null; }
        return next;
      } catch { invalidate(); return null; }
    },
    async ready() { return checkBoundary() && await globalThis.SubHubPanelSession?.ready?.() === true; },
  };
  let mobileAssetRequest = null;
  const check = () => globalThis.SubHubSessionBoundary?.check() === true;
  const sessionBoundary = globalThis.SubHubSessionBoundary;
  if (!sessionBoundary) return;
  const nativeFetch = globalThis.fetch;
  if (typeof nativeFetch === 'function') globalThis.fetch = async (path, options) => {
    const apiPath = typeof path === 'string' && path.startsWith('/api/') ? path : '';
    if (apiPath === '/api/login' || apiPath === '/api/setup') sessionBoundary.beginLogin();
    const guardedApiPath = apiPath === '/api/register' ? '' : apiPath;
    const owner = guardedApiPath ? sessionBoundary.capture(guardedApiPath) : null;
    let response;
    try { response = await nativeFetch.call(globalThis, path, options); }
    catch (error) {
      if (guardedApiPath) sessionBoundary.check(owner);
      throw error;
    }
    if (guardedApiPath) {
      const nextOwner = sessionBoundary.changesCookie(guardedApiPath) ? sessionBoundary.complete(owner, response.ok) : owner;
      const current = () => {
        if (!sessionBoundary.check(nextOwner)) throw new Error('登录状态已变更，请重试');
      };
      current();
      for (const method of ['json', 'text', 'blob', 'arrayBuffer', 'formData']) {
        if (typeof response[method] !== 'function') continue;
        const read = response[method].bind(response);
        response[method] = async (...args) => {
          current();
          try { return await read(...args); }
          finally { current(); }
        };
      }
    }
    return response;
  };

  function loadMobileEnhancements() {
    if (globalThis.SubHubMobileUX?.sync) return Promise.resolve(true);
    if (mobileAssetRequest) return mobileAssetRequest;
    if (typeof document?.createElement !== 'function' || !document.head?.appendChild) return Promise.resolve(false);
    let resolveRequest, timeout = null, settled = false;
    const request = new Promise(resolve => { resolveRequest = resolve; });
    mobileAssetRequest = request;
    const finish = (loaded, definitive = false) => {
      if (definitive && mobileAssetRequest === request) mobileAssetRequest = null;
      if (settled) return;
      settled = true;
      if (timeout !== null) globalThis.clearTimeout?.(timeout);
      resolveRequest(loaded);
    };
    const script = document.createElement('script');
    script.src = '/mobile-ux.js';
    script.onload = () => finish(true, true);
    script.onerror = () => finish(false, true);
    if (typeof globalThis.setTimeout === 'function') timeout = globalThis.setTimeout(() => finish(false), 5000);
    document.head.appendChild(script);
    return request;
  }

  globalThis.window?.addEventListener?.('storage', event => { if (event.key === 'subhub_session_boundary' || event.key === null) check(); });
  globalThis.window?.addEventListener?.('focus', check);
  globalThis.window?.addEventListener?.('pageshow', check);
  document?.addEventListener?.('visibilitychange', () => { if (!document.hidden) check(); });
  globalThis.SubHubPanelSession = Object.freeze({
    async ready() {
      if (!check()) return false;
      const probe = 'subhub_session_probe:' + Math.random();
      try {
        globalThis.localStorage.setItem(probe, '1');
        if (globalThis.localStorage.getItem(probe) !== '1') return false;
      } catch { return false; }
      finally { try { globalThis.localStorage.removeItem(probe); } catch {} }
      await loadMobileEnhancements();
      return check();
    },
  });
})();
