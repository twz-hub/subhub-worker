(() => {
  const inputIds = ['authUsername', 'authPassword', 'authConfirmPassword'];
  let active = false;

  function reset() {
    const error = document.getElementById('authErr');
    const warning = document.getElementById('authCapsLock');
    if (error) {
      error.hidden = true;
      error.textContent = '';
    }
    if (warning) warning.hidden = true;
    for (const id of inputIds) document.getElementById(id)?.removeAttribute('aria-invalid');
  }

  function invalid(reason) {
    const targets = {
      username: ['authUsername', '请输入用户名'],
      password: ['authPassword', '请输入密码'],
      length: ['authPassword', '密码需为 12 至 256 位'],
      confirm: ['authConfirmPassword', '两次输入的密码不一致'],
    };
    const [id, message] = targets[reason] || targets.password;
    const error = document.getElementById('authErr');
    const field = document.getElementById(id);
    reset();
    error.hidden = false;
    error.textContent = message;
    field.setAttribute('aria-invalid', 'true');
    field.focus();
  }

  function clearError(event) {
    event.currentTarget.removeAttribute('aria-invalid');
    const error = document.getElementById('authErr');
    error.hidden = true;
    error.textContent = '';
  }

  function updateCapsLock(event) {
    const warning = document.getElementById('authCapsLock');
    const enabled = event.currentTarget.id !== 'authUsername' && Boolean(event.getModifierState?.('CapsLock'));
    warning.hidden = !enabled;
    warning.textContent = enabled ? '大写锁定已开启；密码区分大小写。' : '';
  }

  function activate() {
    if (!active) {
      active = true;
      for (const id of inputIds) document.getElementById(id).addEventListener('input', clearError);
      for (const id of ['authPassword', 'authConfirmPassword']) {
        const input = document.getElementById(id);
        input.addEventListener('keyup', updateCapsLock);
        input.addEventListener('blur', () => { document.getElementById('authCapsLock').hidden = true; });
      }
    }
    reset();
  }

  globalThis.SubHubAuthUx = { activate, invalid, reset };
})();
