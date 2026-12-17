(() => {
  const existingRecovery = globalThis.SubHubAuthRecovery;
  const existingOnboarding = globalThis.SubHubAuthOnboarding;
  if (existingRecovery?.onboardingVersion === 1 && typeof existingOnboarding?.sync === 'function') {
    existingOnboarding.sync();
    return;
  }

  let cooldownUntil = 0;
  let cooldownTimer = null;
  let lastAnnounced = 0;
  let onboardingDismissed = false;
  let previousMode;
  let previousAuthActive;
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
    revealOnboardingGuide();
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
    const username = field('authUsername');
    const password = field('authPassword');
    const confirm = field('authConfirmPassword');
    const token = field('authSetupToken');
    const form = title?.closest('.auth-form');
    if (!title || !setup || !register || !subtitle || !username || !password || !confirm || !form) return;
    let guide = field('authFlowGuide');
    if (!guide) {
      guide = document.createElement('p');
      guide.id = 'authFlowGuide';
      guide.className = 'hint auth-flow-guide';
      guide.tabIndex = -1;
      guide.setAttribute('role', 'status');
      guide.setAttribute('aria-live', 'polite');
      subtitle.parentElement.insertBefore(guide, subtitle.nextSibling);
    }
    let progress = field('authFlowProgress');
    if (!progress) {
      progress = document.createElement('div');
      progress.id = 'authFlowProgress';
      progress.className = 'auth-flow-progress';
      progress.setAttribute('aria-label', '认证引导进度');
      const progressSummary = document.createElement('p');
      progressSummary.id = 'authFlowProgressSummary';
      progressSummary.className = 'hint';
      progressSummary.setAttribute('role', 'status');
      progressSummary.setAttribute('aria-live', 'polite');
      progressSummary.setAttribute('aria-atomic', 'true');
      const progressSteps = document.createElement('ol');
      progressSteps.id = 'authFlowProgressSteps';
      progressSteps.setAttribute('aria-label', '认证流程步骤');
      progress.append(progressSummary, progressSteps);
      guide.parentElement.insertBefore(progress, guide.nextSibling);
    }
    let guideActions = field('authFlowGuideActions');
    if (!guideActions) {
      guideActions = document.createElement('div');
      guideActions.id = 'authFlowGuideActions';
      guideActions.className = 'auth-flow-guide-actions';
      guide.parentElement.insertBefore(guideActions, progress.nextSibling);
    }
    let skipButton = field('authFlowGuideSkip');
    if (!skipButton) {
      skipButton = document.createElement('button');
      skipButton.id = 'authFlowGuideSkip';
      skipButton.type = 'button';
      skipButton.className = 'btn btn-ghost btn-sm';
      skipButton.textContent = '暂时跳过引导';
      skipButton.setAttribute('aria-controls', 'authFlowGuide authFlowProgress');
      guideActions.appendChild(skipButton);
      skipButton.addEventListener('click', () => {
        onboardingDismissed = true;
        syncOnboardingGuide();
      });
    }
    let resumeButton = field('authFlowGuideResume');
    if (!resumeButton) {
      resumeButton = document.createElement('button');
      resumeButton.id = 'authFlowGuideResume';
      resumeButton.type = 'button';
      resumeButton.className = 'btn btn-ghost btn-sm';
      resumeButton.textContent = '恢复认证引导';
      resumeButton.hidden = true;
      resumeButton.setAttribute('aria-controls', 'authFlowGuide authFlowProgress');
      guideActions.appendChild(resumeButton);
      resumeButton.addEventListener('click', () => {
        onboardingDismissed = false;
        syncOnboardingGuide();
        guide.focus?.();
      });
    }
    let guideStatus = field('authFlowGuideStatus');
    if (!guideStatus) {
      guideStatus = document.createElement('p');
      guideStatus.id = 'authFlowGuideStatus';
      guideStatus.className = 'hint auth-flow-guide-status';
      guideStatus.setAttribute('role', 'status');
      guideStatus.setAttribute('aria-live', 'polite');
      guideStatus.setAttribute('aria-atomic', 'true');
      guideActions.appendChild(guideStatus);
    }
    const progressSummary = field('authFlowProgressSummary');
    const progressSteps = field('authFlowProgressSteps');
    const mode = !setup.hidden ? 'setup' : register.getAttribute('aria-pressed') === 'true' ? 'register' : 'login';
    const authMask = field('authMask');
    const authActive = !authMask || !authMask.hidden;
    if (previousMode !== undefined && mode !== previousMode) onboardingDismissed = false;
    if (previousAuthActive !== undefined && authActive !== previousAuthActive) onboardingDismissed = false;
    previousMode = mode;
    previousAuthActive = authActive;
    const activeGuide = authActive && !onboardingDismissed;
    const setHidden = (element, hidden) => {
      if (element.hidden !== hidden) element.hidden = hidden;
    };
    const text = mode === 'setup'
      ? '首次初始化会创建管理员。请使用站点部署者安全提供的初始化令牌；不要向他人发送令牌或密码。'
      : mode === 'register'
        ? '注册会创建普通用户账号，访问权限可能需要管理员审核。密码需为 12 至 256 位，并与确认项一致。'
        : '使用已创建的账号登录。没有账号可切换到注册；首次部署需要先由站点所有者初始化管理员。';
    if (guide.textContent !== text) guide.textContent = text;
    setHidden(guide, !activeGuide);
    setHidden(progress, !activeGuide);
    setHidden(skipButton, !activeGuide);
    setHidden(resumeButton, !authActive || !onboardingDismissed);
    setHidden(guideStatus, !authActive || !onboardingDismissed);
    const guideStatusText = onboardingDismissed
      ? '认证引导已暂时隐藏；登录、注册和初始化的必填项及提交规则保持不变。可随时恢复引导。' : '';
    if (guideStatus.textContent !== guideStatusText) guideStatus.textContent = guideStatusText;
    skipButton.setAttribute('aria-expanded', String(activeGuide));
    resumeButton.setAttribute('aria-expanded', String(activeGuide));
    const usernameReady = Boolean(username.value?.trim());
    const passwordReady = Boolean(password.value) && (mode !== 'register' || password.value.length >= 12 && password.value.length <= 256);
    const steps = mode === 'setup'
      ? [{ label: '填写初始化令牌', complete: Boolean(token?.value?.trim()) },
        { label: '填写管理员用户名', complete: usernameReady }, { label: '设置管理员密码', complete: Boolean(password.value) }]
      : mode === 'register'
        ? [{ label: '填写用户名', complete: usernameReady }, { label: '设置 12 至 256 位密码', complete: passwordReady },
          { label: '确认两次密码一致', complete: Boolean(confirm.value) && confirm.value === password.value }]
        : [{ label: '填写用户名', complete: usernameReady }, { label: '填写密码', complete: Boolean(password.value) }];
    const completed = steps.filter(step => step.complete).length;
    const nextIndex = steps.findIndex(step => !step.complete);
    const progressMode = `${mode}:${steps.length}`;
    if (progress.dataset.mode !== progressMode || progressSteps.children.length !== steps.length) {
      progress.dataset.mode = progressMode;
      progressSteps.replaceChildren(...steps.map(() => document.createElement('li')));
    }
    steps.forEach((step, index) => {
      const item = progressSteps.children[index];
      const state = step.complete ? '已完成' : index === nextIndex ? '当前步骤' : '待填写';
      const label = `${step.label} · ${state}`;
      if (item.textContent !== label) item.textContent = label;
      if (index === nextIndex) {
        if (item.getAttribute('aria-current') !== 'step') item.setAttribute('aria-current', 'step');
      } else if (item.hasAttribute?.('aria-current')) item.removeAttribute('aria-current');
      if (item.dataset.progress !== state) item.dataset.progress = state;
    });
    const nextStep = nextIndex < 0 ? '所有必填项已填写，可以继续提交。' : `下一步：${steps[nextIndex].label}。`;
    const summaryText = `${mode === 'setup' ? '初始化' : mode === 'register' ? '注册' : '登录'}进度 ${completed}/${steps.length}。${nextStep}只检查填写状态，不记录凭据。`;
    if (progressSummary.textContent !== summaryText) progressSummary.textContent = summaryText;
    const dialog = title.closest('.auth-panel');
    if (dialog) dialog.setAttribute('aria-describedby', [subtitle.id,
      activeGuide ? guide.id : onboardingDismissed && authActive ? guideStatus.id : '',
      activeGuide ? progressSummary.id : ''].filter(Boolean).join(' '));
  }

  function revealOnboardingGuide() {
    onboardingDismissed = false;
    syncOnboardingGuide();
  }

  if (typeof globalThis.MutationObserver === 'function') {
    const observer = new MutationObserver(syncOnboardingGuide);
    observer.observe(field('authMask'), { subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['hidden', 'aria-pressed', 'disabled'] });
  }
  for (const id of ['authSetupToken', 'authUsername', 'authPassword', 'authConfirmPassword']) {
    const control = field(id);
    if (!control) continue;
    for (const eventName of ['input', 'change']) control.addEventListener(eventName, syncOnboardingGuide);
  }
  syncOnboardingGuide();
  globalThis.SubHubAuthRecovery = { failure, refresh, onboardingVersion: 1 };
  globalThis.SubHubAuthOnboarding = Object.freeze({ sync: syncOnboardingGuide });
})();
