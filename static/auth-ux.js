(() => {
  const inputIds = ['authUsername', 'authPassword', 'authConfirmPassword'];
  let active = false, fieldErrorId = '', failureGeneration = 0;
  let recoveryLoading = false;
  const field = id => document.getElementById(id);
  const refreshRecovery = () => {
    if (recoveryLoading || field('authGo').getAttribute?.('aria-busy') === 'true') {
      field('authGo').disabled = true;
      return true;
    }
    const recovering = globalThis.SubHubAuthRecovery?.refresh?.() === true;
    if (globalThis.SubHubAuthRecovery && !recovering) field('authGo').disabled = false;
    return recovering;
  };

  function reset() {
    fieldErrorId = '';
    failureGeneration++;
    const error = field('authErr');
    const warning = field('authCapsLock');
    const notice = field('authNotice');
    const recovering = refreshRecovery();
    error.hidden = true;
    error.textContent = '';
    warning.hidden = true;
    if (!recovering) {
      notice.hidden = true;
      notice.textContent = '';
    }
    for (const id of inputIds) field(id).removeAttribute('aria-invalid');
  }

  function invalid(reason) {
    const targets = { username: ['authUsername', '请输入用户名'], password: ['authPassword', '请输入密码'],
      length: ['authPassword', '密码需为 12 至 256 位'], confirm: ['authConfirmPassword', '两次输入的密码不一致'] };
    const [id, message] = targets[reason] || targets.password;
    reset();
    fieldErrorId = id;
    field('authErr').hidden = false;
    field('authErr').textContent = message;
    field(id).setAttribute('aria-invalid', 'true');
    field(id).focus();
  }

  function clearError(event) {
    const target = event.currentTarget;
    if (fieldErrorId && target.id !== fieldErrorId) return;
    target.removeAttribute('aria-invalid');
    field('authErr').hidden = true;
    field('authErr').textContent = '';
    fieldErrorId = '';
    if (!refreshRecovery()) {
      field('authNotice').hidden = true;
      field('authNotice').textContent = '';
    }
  }

  function markRejected(id) {
    fieldErrorId = id;
    field(id).setAttribute('aria-invalid', 'true');
  }

  function failure(status, data, response, registering = false) {
    const error = field('authErr');
    const notice = field('authNotice');
    const generation = ++failureGeneration;
    error.hidden = false;
    error.textContent = typeof data?.error === 'string' ? data.error.slice(0, 240)
      : Number(status) === 401 ? '用户名或密码不正确' : registering ? '注册请求未完成。' : '登录请求未完成。';
    notice.hidden = false;
    const args = { status, data, response, registering };
    const deliver = () => {
      if (generation === failureGeneration) globalThis.SubHubAuthRecovery?.failure(args);
    };
    if (globalThis.SubHubAuthRecovery) {
      deliver();
      return;
    }
    recoveryLoading = true;
    field('authGo').disabled = true;
    const loadRecovery = globalThis.SubHubPanelDeferredAssets?.loadAsset;
    if (typeof loadRecovery !== 'function') {
      recoveryLoading = false;
      field('authGo').disabled = false;
      notice.textContent = '恢复提示暂不可用；可检查网络后手动重试。';
      return;
    }
    const finishLoading = loaded => {
      recoveryLoading = false;
      if (generation !== failureGeneration) {
        if (!refreshRecovery()) {
          field('authGo').disabled = false;
          notice.hidden = true;
          notice.textContent = '';
        }
        return;
      }
      if (loaded && globalThis.SubHubAuthRecovery) deliver();
      else {
        field('authGo').disabled = false;
        notice.textContent = '恢复提示加载失败；可检查网络后手动重试。';
      }
    };
    void Promise.resolve().then(() => loadRecovery.call(globalThis.SubHubPanelDeferredAssets, 'authRecovery'))
      .then(finishLoading).catch(() => {
      recoveryLoading = false;
      if (generation !== failureGeneration) {
        if (!refreshRecovery()) {
          field('authGo').disabled = false;
          notice.hidden = true;
          notice.textContent = '';
        }
        return;
      }
      field('authGo').disabled = false;
      notice.textContent = '恢复提示加载失败；可检查网络后手动重试。';
    });
  }

  function updateCapsLock(event) {
    const warning = field('authCapsLock');
    const enabled = event.currentTarget.id !== 'authUsername' && Boolean(event.getModifierState?.('CapsLock'));
    warning.hidden = !enabled;
    warning.textContent = enabled ? '大写锁定已开启；密码区分大小写。' : '';
  }

  function activate() {
    if (!active) {
      active = true;
      globalThis.SubHubPanelDeferredAssets?.loadAsset('authRecovery');
      for (const id of inputIds) field(id).addEventListener('input', clearError);
      for (const id of ['authPassword', 'authConfirmPassword']) {
        const input = field(id);
        input.addEventListener('keyup', updateCapsLock);
        input.addEventListener('blur', () => { field('authCapsLock').hidden = true; });
      }
    }
    reset();
  }

  function afterRequest() {
    refreshRecovery();
  }

  globalThis.SubHubAuthUx = { activate, invalid, reset, failure, markRejected, afterRequest };

  if(!globalThis.SubHubAuth){const a=e=>document.getElementById(e),u=a('authBootPanel'),i=a('authBootTitle'),n=a('authBootRetry'),l=a('panelTopbar'),o=a('panelShell');if(u&&i&&n&&l&&o){let g=0;const e=t=>{g++;const s=t==='authenticated';return document.body.dataset.authState=t,l.hidden=o.hidden=!s,u.hidden=s||t==='unauthenticated',u.setAttribute('aria-busy',t==='checking'),n.hidden=t!=='unavailable',!0},c=()=>{e('unavailable');return false},d=t=>t?.focus?.(),h=async()=>{if(document.body.dataset.authState!=='unavailable')return!1;e('checking'),d(i);try{await(globalThis.SubHubPanelApp?.init?.()??globalThis.init?.())}catch{c()}document.body.dataset.authState==='checking'&&c();const t=document.body.dataset.authState;return d(t==='unavailable'?n:t==='authenticated'?a('btnTheme'):null),t==='authenticated'};n.addEventListener('click',h),globalThis.SubHubAuth={unauthenticated:()=>{globalThis.SubHubPanelDeferredAssets?.reset?.(),e('unauthenticated')},failed:c,async ready(){const y=g;if(await globalThis.SubHubSessionBoundary?.ready?.()!==!0){if(y===g)c();return false}if(y!==g)return false;return e('authenticated')},retry:h}}}
})();
