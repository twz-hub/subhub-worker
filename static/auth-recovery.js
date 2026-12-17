(() => {
  let cooldownUntil = 0;
  let cooldownTimer = null;
  let lastAnnounced = 0;
  const field = id => document.getElementById(id);

  function updateCooldown() {
    const seconds = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
    const button = field('authGo');
    const notice = field('authNotice');
    button.disabled = Boolean(seconds);
    if (seconds) {
      notice.hidden = false;
      if (!lastAnnounced || seconds <= 5 || seconds % 10 === 0) {
        notice.textContent = `认证请求已暂时限流；${seconds} 秒后可重试。不会自动提交，已填写的用户名仍保留。`;
        notice.dataset.authRecovery = 'rate-limit';
        lastAnnounced = seconds;
      }
      return;
    }
    globalThis.clearInterval?.(cooldownTimer);
    cooldownTimer = null;
    cooldownUntil = 0;
    lastAnnounced = 0;
    notice.hidden = false;
    notice.textContent = '等待结束，可以安全重试；用户名仍保留。';
    notice.dataset.authRecovery = '';
  }

  function refresh() {
    if (cooldownUntil <= Date.now()) return false;
    updateCooldown();
    return true;
  }

  function startCooldown(response, data) {
    const raw = response?.headers?.get?.('Retry-After') || data?.retry_after;
    const parsed = Number(raw);
    const seconds = Math.min(900, Math.max(1, Number.isFinite(parsed) ? Math.ceil(parsed) : 30));
    globalThis.clearInterval?.(cooldownTimer);
    cooldownUntil = Date.now() + seconds * 1000;
    lastAnnounced = 0;
    updateCooldown();
    cooldownTimer = globalThis.setInterval(updateCooldown, 1000);
  }

  function failure({ status, data, response, registering }) {
    const notice = field('authNotice');
    notice.hidden = false;
    notice.className = 'hint auth-recovery-message';
    if (status === 'setup') {
      notice.textContent = '此站点尚未初始化。请向站点管理员取得初始化令牌；令牌不要发到公开频道。';
      field('authGo').disabled = false;
      field('authSetupToken').focus();
    } else if (Number(status) === 429) {
      startCooldown(response, data);
    } else if (Number(status) === 401) {
      globalThis.SubHubAuthUx?.markRejected('authPassword');
      notice.textContent = '请检查用户名拼写、密码区分大小写和大写锁定。忘记密码请联系站点管理员重置；不要发送密码。用户名会保留，确认后可修正密码。';
      field('authGo').disabled = false;
      field('authPassword').focus();
    } else if (status === 'network' || Number(status) >= 500) {
      notice.textContent = '连接没有完成；请检查网络后重试。页面不会自动重送凭据，用户名仍保留。';
      field('authGo').disabled = false;
      field('authGo').focus();
    } else {
      notice.textContent = registering
        ? '注册状态尚未确认；检查网络后再查看提示，不要连续重复提交。'
        : '登录没有完成；确认网络与用户名后可重试。忘记密码请联系管理员，不要发送密码。';
      field('authGo').disabled = false;
      field('authUsername').focus();
    }
  }

  function syncOnboardingGuide() {
    const title = field('authTitle');
    const setup = field('authSetupRow');
    const register = field('authModeRegister');
    const subtitle = field('authSub');
    const form = title?.closest('.auth-form');
    if (!title || !setup || !register || !subtitle || !form) return;
    let guide = field('authFlowGuide');
    if (!guide) {
      guide = document.createElement('p');
      guide.id = 'authFlowGuide';
      guide.className = 'hint auth-flow-guide';
      guide.setAttribute('role', 'status');
      guide.setAttribute('aria-live', 'polite');
      subtitle.parentElement.insertBefore(guide, subtitle.nextSibling);
    }
    const mode = !setup.hidden ? 'setup' : register.getAttribute('aria-pressed') === 'true' ? 'register' : 'login';
    const text = mode === 'setup'
      ? '首次初始化会创建管理员。请使用站点部署者安全提供的初始化令牌；不要向他人发送令牌或密码。'
      : mode === 'register'
        ? '注册会创建普通用户账号，访问权限可能需要管理员审核。密码需为 12 至 256 位，并与确认项一致。'
        : '使用已创建的账号登录。没有账号可切换到注册；首次部署需要先由站点所有者初始化管理员。';
    if (guide.textContent !== text) guide.textContent = text;
    const dialog = title.closest('.auth-panel');
    if (dialog) dialog.setAttribute('aria-describedby', [subtitle.id, guide.id].filter(Boolean).join(' '));
  }

  if (typeof globalThis.MutationObserver === 'function') {
    const observer = new MutationObserver(syncOnboardingGuide);
    observer.observe(field('authMask'), { subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['hidden', 'aria-pressed'] });
  }
  syncOnboardingGuide();
  globalThis.SubHubAuthRecovery = { failure, refresh };
  globalThis.SubHubAuthOnboarding = Object.freeze({ sync: syncOnboardingGuide });
})();
