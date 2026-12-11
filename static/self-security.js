'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const mask = $('selfSecurityMask');
  if (!mask) return;
  const fields = ['selfOldPassword', 'selfNewPassword', 'selfConfirmPassword'].map($);
  const error = $('selfSecurityError');
  const save = $('btnSelfPassword'), revoke = $('btnSelfRevokeAll');
  let options = null, generation = 0, busy = false;

  function resetSecrets() { for (const field of fields) field.value = ''; }
  function clear() {
    generation++;
    busy = false;
    resetSecrets();
    error.textContent = '';
    error.hidden = true;
    if (options) options.closeDialogFocus(mask);
    else mask.hidden = true;
    save.disabled = false;
    revoke.disabled = false;
  }
  function showError(message) { error.textContent = message; error.hidden = false; }
  function open() {
    if (!options?.authenticated()) return;
    clear();
    mask.hidden = false;
    options.openDialogFocus(mask, fields[0], document.activeElement, clear);
  }
  async function submit(event) {
    event.preventDefault();
    if (busy || !options?.authenticated()) return;
    const oldPassword = fields[0].value, password = fields[1].value;
    if (!oldPassword || oldPassword.length > 256) { showError('请输入当前密码'); return; }
    if (password.length < 12 || password.length > 256) { showError('新密码需为 12 至 256 位'); return; }
    if (password !== fields[2].value) { showError('两次输入的新密码不一致'); return; }
    await send('/api/me/password', { old_password: oldPassword, password });
  }
  async function send(path, body) {
    const sequence = generation, ownerEpoch = options.epoch();
    const sameSession = () => ownerEpoch === options.epoch() && options.authenticated();
    const current = () => sequence === generation && sameSession();
    busy = true;
    save.disabled = true;
    revoke.disabled = true;
    error.hidden = true;
    resetSecrets();
    try {
      await options.post(path, body);
      if (!sameSession()) return;
      clear();
      options.signedOut();
    } catch (failure) {
      if (current()) showError(failure instanceof Error ? failure.message : '操作失败，请重试');
    } finally {
      if (current()) { busy = false; save.disabled = false; revoke.disabled = false; }
    }
  }
  async function revokeAll() {
    if (busy || !options?.authenticated()) return;
    const sequence = generation, ownerEpoch = options.epoch();
    const confirmed = await options.confirmModal('退出所有会话', '所有设备（包括当前设备）都将退出登录，确定继续？', '全部退出');
    if (!confirmed || busy || sequence !== generation || ownerEpoch !== options.epoch() || !options.authenticated()) return;
    await send('/api/me/sessions/revoke-all', {});
  }
  $('topAccountSecurity').addEventListener('click', open);
  $('selfPasswordForm').addEventListener('submit', submit);
  revoke.addEventListener('click', revokeAll);
  $('selfSecurityClose').addEventListener('click', clear);
  mask.addEventListener('click', event => { if (event.target === mask) clear(); });
  window.SubHubSelfSecurity = Object.freeze({ bind(value) { options = value; }, clear, open });
})();
