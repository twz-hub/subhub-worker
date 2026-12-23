'use strict';

(() => {
  const root = document.getElementById('accountSecurity');
  if (!root) return;
  const $ = id => document.getElementById(id);
  const metricBox = $('accountSecurityMetrics');
  const userSelect = $('accountSecurityUser');
  const status = $('accountSecurityStatus');
  const refreshButton = $('btnRefreshAccountSecurity');
  const revokeButton = $('btnRevokeAccountSessions');
  let api = null, post = null, isAdmin = () => false, shouldShow = () => true, epoch = () => 0, confirmModal = null;
  let requestId = 0, operationId = 0, users = [], busy = false;

  function syncVisibility() {
    root.hidden = !isAdmin() || !shouldShow();
  }

  function count(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? new Intl.NumberFormat('zh-CN').format(value) : '—';
  }

  function clear() {
    requestId++;
    operationId++;
    busy = false;
    users = [];
    root.hidden = true;
    metricBox.replaceChildren();
    userSelect.replaceChildren(new Option('选择其它账号', ''));
    userSelect.disabled = true;
    status.textContent = '';
    revokeButton.disabled = true;
    refreshButton.disabled = true;
  }

  function addMetric(label, value, warning = false) {
    const item = document.createElement('div');
    item.className = 'account-security-metric' + (warning ? ' is-warning' : '');
    const title = document.createElement('span');
    title.className = 'account-security-label';
    title.textContent = label;
    const number = document.createElement('strong');
    number.className = 'account-security-value';
    number.textContent = value;
    item.append(title, number);
    metricBox.appendChild(item);
  }

  function render(report, accountRows, currentUserId) {
    const accounts = report?.accounts || {}, protections = report?.protections || {};
    metricBox.replaceChildren();
    addMetric('账号总数', count(accounts.total));
    addMetric('管理员', count(accounts.administrators));
    addMetric('PBKDF2 密码', count(accounts.pbkdf2_passwords));
    addMetric('旧格式密码', count(accounts.legacy_sha256_passwords), Number(accounts.legacy_sha256_passwords) > 0);
    addMetric('密码长度', `${count(protections.password_min_length)}–${count(protections.password_max_length)}`);
    addMetric('PBKDF2 轮数', count(protections.pbkdf2_iterations));
    addMetric('会话有效期', `${count(protections.session_lifetime_days)} 天`);
    addMetric('登录锁定窗口', `${count(protections.login_lockout_minutes)} 分钟`);
    addMetric('登录来源限流', count(protections.locked_login_ips));
    addMetric('登录账号与来源限流', count(protections.locked_login_pairs));
    addMetric('注册限流', count(protections.registration_throttles));

    const validUsers = Array.isArray(accountRows) ? accountRows.filter(user => user &&
      typeof user.id === 'string' && /^[\w-]{1,128}$/.test(user.id) &&
      typeof user.username === 'string' && user.username.length <= 32 &&
      ['admin', 'user'].includes(user.role) && user.id !== currentUserId) : [];
    users = validUsers;
    userSelect.replaceChildren(new Option('选择其它账号', ''));
    for (const user of validUsers) {
      const option = document.createElement('option');
      option.value = user.id;
      option.textContent = `${user.username} · ${user.role === 'admin' ? '管理员' : '普通用户'}`;
      userSelect.appendChild(option);
    }
    userSelect.disabled = !validUsers.length;
    revokeButton.disabled = busy || !validUsers.some(user => user.id === userSelect.value);
    syncVisibility();
  }

  function restoreActionFocus(button, focused) {
    const active = document.activeElement;
    const lost = !active || active === document.body || active === document.documentElement || active.isConnected === false;
    const visible = !document.hidden && document.visibilityState !== 'hidden' && button.isConnected !== false &&
      !button.disabled && !button.hidden && !button.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
      (typeof button.getClientRects !== 'function' || button.getClientRects().length > 0);
    if (focused && lost && visible) button.focus?.({ preventScroll: true });
  }

  async function refresh() {
    const session = { admin: isAdmin(), epoch: epoch() };
    if (!session.admin || !api) { clear(); return; }
    const sequence = ++requestId;
    const current = () => sequence === requestId && session.epoch === epoch() && isAdmin();
    syncVisibility();
    const restoreFocus = document.activeElement === refreshButton;
    refreshButton.disabled = true;
    status.textContent = '正在读取安全状态';
    try {
      const [summary, accountList, me] = await Promise.all([
        api('/api/security/summary'), api('/api/users'), api('/api/me'),
      ]);
      if (!current()) return;
      render(summary, accountList.users, me.id);
      status.textContent = '密码以 PBKDF2 保存；登录会话由签名 Cookie 与账号版本校验。';
    } catch (error) {
      if (current()) status.textContent = error instanceof Error ? error.message : '安全状态暂时不可用';
    } finally {
      if (current()) {
        syncVisibility();
        refreshButton.disabled = false;
        restoreActionFocus(refreshButton, restoreFocus);
      }
    }
  }

  async function revoke() {
    if (busy || !isAdmin() || !post || !confirmModal) return;
    const selectedId = userSelect.value;
    const target = users.find(user => user.id === selectedId);
    if (!target) return;
    const ownerEpoch = epoch();
    const operation = ++operationId;
    const current = () => operation === operationId && ownerEpoch === epoch() && isAdmin();
    const accepted = await confirmModal('撤销账号会话',
      `将使“${target.username}”当前的登录会话全部失效，该账号需要重新登录。不会更改密码或订阅权限。`, '撤销会话');
    if (!accepted || !current() || busy || !users.some(user => user.id === selectedId)) return;
    const restoreFocus = document.activeElement === revokeButton;
    busy = true;
    revokeButton.disabled = true;
    try {
      await post('/api/security/revoke-sessions', { user_id: selectedId });
      if (!current()) return;
      status.textContent = `${target.username} 的登录会话已撤销。`;
    } catch (error) {
      if (current()) status.textContent = error instanceof Error ? error.message : '撤销会话失败';
    } finally {
      if (current()) {
        busy = false;
        revokeButton.disabled = !users.some(user => user.id === userSelect.value);
        restoreActionFocus(revokeButton, restoreFocus);
      }
    }
  }

  userSelect.addEventListener('change', () => {
    revokeButton.disabled = busy || !users.some(user => user.id === userSelect.value);
  });
  refreshButton.addEventListener('click', refresh);
  revokeButton.addEventListener('click', revoke);

  window.SubHubAccountSecurity = Object.freeze({
    bind(options) {
      api = typeof options?.api === 'function' ? options.api : null;
      post = typeof options?.post === 'function' ? options.post : null;
      isAdmin = typeof options?.isAdmin === 'function' ? options.isAdmin : () => false;
      shouldShow = typeof options?.shouldShow === 'function' ? options.shouldShow : () => true;
      epoch = typeof options?.epoch === 'function' ? options.epoch : () => 0;
      confirmModal = typeof options?.confirmModal === 'function' ? options.confirmModal : null;
    },
    refresh,
    clear,
  });
})();
