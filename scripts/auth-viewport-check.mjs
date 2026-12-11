import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function assertLocalOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('UNSAFE_QA_ORIGIN'); }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('UNSAFE_QA_ORIGIN');
  }
  return url.origin;
}

export function layoutFailures(top, bottom, theme) {
  const failures = [];
  if (top.panelTop < top.padding - 1 || top.logoTop < 0) failures.push('top clipped');
  if (top.documentWidth > top.clientWidth || top.maskScrollWidth > top.maskWidth) failures.push('horizontal overflow');
  if (bottom.footerBottom > bottom.height + 1 || bottom.footerTop < 0) failures.push('footer clipped');
  if (!top.themeClickable) failures.push('theme button blocked');
  if (!top.icons.every(icon => icon === `#t-${theme === 'light' ? 'sun' : 'moon'}`)) failures.push('icons out of sync');
  if (top.brandVisible === top.singleColumn) failures.push('wrong responsive layout');
  if (top.panelHeight + top.padding * 2 < top.height &&
      Math.abs(top.panelTop - (top.height - top.panelHeight) / 2) > 2) failures.push('not centered');
  return failures;
}

export async function runAuthViewportChecks(page, options) {
  const origin = assertLocalOrigin(options.origin);
  const directory = options.outputDirectory;
  const requireCheck = (value, code) => { if (!value) throw new Error(code); };
  await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__authViewportErrors = [];
      window.__authQaRegistrationRequests = 0;
      window.__authQaRequests = [];
      const originalFetch = window.fetch;
      window.fetch = function(...args) {
        let path = '', method = 'GET';
        try {
          path = new URL(typeof args[0] === 'string' ? args[0] : args[0].url, location.href).pathname;
          method = String(args[1]?.method || args[0]?.method || 'GET').toUpperCase();
          if (path === '/api/register' && method === 'POST') {
            window.__authQaRegistrationRequests++;
          }
        } catch {}
        const result = Reflect.apply(originalFetch, this, args);
        if (path.startsWith('/api/')) {
          const entry = { path, method, status: null, failed: false };
          window.__authQaRequests.push(entry);
          Promise.resolve(result).then(response => { entry.status = response.status; }, () => { entry.failed = true; });
        }
        return result;
      };
      addEventListener('error', event => window.__authViewportErrors.push(String(event.message)));
      addEventListener('unhandledrejection', event => window.__authViewportErrors.push(String(event.reason)));`,
  });
  await page.goto(origin, { timeout: 30000 });
  await page.waitForSelector('#authMask:not([hidden])');
  await page.waitForFunction(() => !document.querySelector('#authSetupRow').hidden);
  console.log(await page.snapshot());
  requireCheck(await page.evaluate(() => document.activeElement?.id === 'authSetupToken'),
    'SETUP_TOKEN_INITIAL_FOCUS_FAILED');
  await page.fill('#authSetupToken', options.setupToken);
  await page.press('#authSetupToken', 'Enter');
  await page.waitForFunction(() => document.activeElement?.id === 'authUsername');
  requireCheck(await page.evaluate(() => !window.__authQaRequests.some(request =>
    request.path === '/api/setup' && request.method === 'POST')), 'SETUP_TOKEN_ENTER_SUBMITTED_EARLY');
  await page.fill('#authUsername', 'viewport_qa_admin');
  await page.press('#authUsername', 'Enter');
  await page.waitForFunction(() => document.activeElement?.id === 'authPassword');
  requireCheck(await page.evaluate(() => !window.__authQaRequests.some(request =>
    request.path === '/api/setup' && request.method === 'POST')), 'SETUP_USERNAME_ENTER_SUBMITTED_EARLY');
  await page.fill('#authPassword', options.adminPassword);
  await page.press('#authPassword', 'Enter');
  await page.waitForFunction(() => document.querySelector('#authMask').hidden);
  requireCheck(await page.evaluate(() => [...document.body.children]
    .filter(element => element.id !== 'authMask').every(element => !element.inert)),
  'AUTH_BACKGROUND_INERT_NOT_RESTORED');

  await page.click('[data-page="nodes"]', { label: 'Open isolated node list' });
  await page.waitForSelector('#btnSample2', { state: 'visible' });
  const nodeListFocus = await page.evaluate(() => {
    window.eval(`state.nodes = [{
      id: 'ego-focus-node', name: 'Focus QA node', type: 'ss', server: '127.0.0.1', port: 9,
      country: 'US', status: 'alive', latency_ms: 4, history: [], pinned: false, disabled: false
    }];
    state.selected = new Set();
    state.renderLimit = 200;
    state.runtime = { checking: false };
    renderNodes();`);
    document.querySelector('#nodeList [data-rename="ego-focus-node"]').focus();
    window.renderNodes();
    const renameRestored = document.activeElement?.getAttribute('data-rename') === 'ego-focus-node';
    document.querySelector('#nodeList [data-test="ego-focus-node"]').focus();
    window.eval(`state.runtime = { checking: true }; renderNodes();`);
    return { renameRestored, disabledTestFallsBackToName:
      document.activeElement?.matches('#nodeList .node-row[data-id="ego-focus-node"] .node-name') === true };
  });
  requireCheck(nodeListFocus.renameRestored && nodeListFocus.disabledTestFallsBackToName,
    'NODE_LIST_FOCUS_RESTORE_FAILED');
  requireCheck(await page.evaluate(() => !window.__authQaRequests.some(request =>
    request.method === 'POST' && /^\/api\/nodes(?:\/[^/]+)?\/test$/.test(request.path))),
  'NODE_FOCUS_QA_SENT_HEALTH_REQUEST');

  await page.click('[data-page="sub"]', { label: 'Open isolated subscription settings' });
  await page.waitForSelector('#btnCreateToken', { state: 'visible' });
  console.log(await page.snapshot());
  await page.fill('#tokenRemark', 'ego-admin-actions-token');
  await page.click('#btnCreateToken', { label: 'Create synthetic subscription token' });
  await page.waitForSelector('#tokenList [data-deltoken]', { state: 'visible' });
  requireCheck(await page.evaluate(() => document.querySelector('#tokenRemark').value === '' &&
    !document.querySelector('#btnCreateToken').disabled), 'TOKEN_CREATE_CONTROLS_NOT_RECOVERED');
  await page.click('#tokenList [data-deltoken]', { label: 'Delete synthetic subscription token' });
  await page.waitForSelector('#modalMask:not([hidden])');
  await page.click('#modalOk', { label: 'Confirm synthetic token deletion' });
  await page.waitForFunction(() => !document.querySelector('#tokenList [data-deltoken]'));

  await page.click('[data-page="settings"]', { label: 'Open isolated account settings' });
  await page.click('#settingsFilter [data-category="access"]', { label: 'Select account settings category' });
  await page.waitForSelector('#newUsername', { state: 'visible' });
  console.log(await page.snapshot());
  await page.fill('#newUsername', 'ego_actions_user');
  await page.fill('#newUserPwd', options.userPassword);
  await page.click('#btnCreateUser', { label: 'Create synthetic managed account' });
  await page.waitForFunction(() => [...document.querySelectorAll('#userList .kv')]
    .some(row => row.textContent.includes('ego_actions_user')));
  requireCheck(await page.evaluate(() => document.querySelector('#newUsername').value === '' &&
    document.querySelector('#newUserPwd').value === '' && !document.querySelector('#btnCreateUser').disabled),
  'USER_CREATE_CONTROLS_NOT_RECOVERED');
  const qaUserId = await page.evaluate(() => [...document.querySelectorAll('#userList .kv')]
    .find(row => row.textContent.includes('ego_actions_user'))?.querySelector('[data-resetpwd]')?.dataset.resetpwd);
  requireCheck(typeof qaUserId === 'string' && /^[\w-]+$/.test(qaUserId), 'MANAGED_QA_USER_NOT_FOUND');
  await page.click(`[data-resetpwd="${qaUserId}"]`, { label: 'Reset synthetic account password' });
  await page.waitForSelector('#modalMask:not([hidden])');
  requireCheck(await page.evaluate(() => document.querySelector('#modalInput').type === 'password'),
    'MANAGED_PASSWORD_PROMPT_NOT_MASKED');
  await page.fill('#modalInput', options.userPassword + '-reset');
  await page.click('#modalOk', { label: 'Confirm synthetic password reset' });
  await page.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')]
    .some(item => item.textContent.includes('密码已重置')));
  requireCheck(await page.evaluate(() => document.querySelector('#modalInput').value === ''),
    'MANAGED_PASSWORD_PROMPT_NOT_CLEARED');
  await page.click(`[data-deluser="${qaUserId}"]`, { label: 'Delete synthetic managed account' });
  await page.waitForSelector('#modalMask:not([hidden])');
  await page.click('#modalOk', { label: 'Confirm synthetic account deletion' });
  await page.waitForFunction(id => !document.querySelector(`[data-deluser="${id}"]`), qaUserId);
  const adminActions = { tokenCreate: true, tokenDelete: true, userCreate: true,
    passwordReset: true, userDelete: true, controlsRecovered: true };

  await page.click('#topLogout', { label: 'Log out isolated QA account' });
  await page.waitForSelector('#authMask:not([hidden])');
  const zoom = (await page.cdp('Page.getLayoutMetrics')).cssVisualViewport.zoom || 1;
  const results = [], screenshots = [];
  async function viewport(width, height) {
    await page.cdp('Emulation.setDeviceMetricsOverride', {
      width: Math.round(width * zoom), height: Math.round(height * zoom),
      deviceScaleFactor: 1 / zoom, mobile: false,
    });
    await page.waitForFunction(({ width, height }) =>
      Math.abs(innerWidth - width) <= 1 && Math.abs(innerHeight - height) <= 1,
    { width, height }, { timeout: 4000 });
  }
  async function mode(name) {
    await page.waitForFunction(() => typeof window.showAuthMask === 'function');
    if (name === 'register') {
      await page.click('#authModeRegister', { label: 'Check registration layout' });
      await page.waitForFunction(() => !document.querySelector('#authConfirmRow').hidden);
    } else {
      await page.evaluate(setup => window.showAuthMask(setup), name === 'setup');
      await page.waitForFunction(setup => document.activeElement?.id ===
        (setup ? 'authSetupToken' : 'authPassword'), name === 'setup');
    }
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'));
  }
  async function capture(name, width, height) {
    const path = join(directory, `${name}.png`);
    await page.screenshot({ path, clip: { x: 0, y: 0, width, height } });
    screenshots.push(path);
  }
  for (const theme of ['dark', 'light']) {
    await viewport(320, 568);
    await mode('login');
    if (await page.evaluate(() => document.body.classList.contains('light')) !== (theme === 'light')) {
      await page.click('#btnAuthTheme', { label: 'Check authentication theme switch' });
      await page.waitForFunction(light => document.body.classList.contains('light') === light, theme === 'light');
    }
    for (const [width, height] of [[320, 568], [360, 640], [390, 667], [390, 844], [568, 320],
      [760, 600], [780, 700], [781, 700], [1365, 900], [1920, 1080]]) {
      await viewport(width, height);
      for (const name of ['setup', 'login', 'register']) {
        await mode(name);
        const top = await page.evaluate(() => {
          document.activeElement?.blur();
          const mask = document.querySelector('#authMask');
          mask.scrollTop = 0;
          const panel = document.querySelector('.auth-panel').getBoundingClientRect();
          const button = document.querySelector('#btnAuthTheme').getBoundingClientRect();
          return { width: innerWidth, height: innerHeight, panelTop: panel.top, panelHeight: panel.height,
            logoTop: document.querySelector('.auth-form-logo').getBoundingClientRect().top,
            padding: parseFloat(getComputedStyle(mask).paddingTop),
            documentWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth,
            maskWidth: mask.clientWidth, maskScrollWidth: mask.scrollWidth,
            singleColumn: matchMedia('(max-width: 780px)').matches,
            brandVisible: getComputedStyle(document.querySelector('.auth-brand')).display !== 'none',
            themeClickable: document.elementFromPoint(button.x + button.width / 2, button.y + button.height / 2)
              ?.closest('button')?.id === 'btnAuthTheme',
            icons: ['btnTheme', 'btnAuthTheme'].map(id => document.querySelector(`#${id} use`)?.getAttribute('href')) };
        });
        const save = width === 320 && name === 'register' || theme === 'dark' && width === 1365 && name === 'login';
        if (save) await capture(`${name}-${width}x${height}-${theme}-top`, width, height);
        const bottom = await page.evaluate(() => {
          const mask = document.querySelector('#authMask');
          mask.scrollTop = mask.scrollHeight;
          const foot = document.querySelector('.auth-foot').getBoundingClientRect();
          return { scrollTop: mask.scrollTop, footerTop: foot.top, footerBottom: foot.bottom, height: innerHeight };
        });
        if (save && width === 320) await capture(`${name}-${width}x${height}-${theme}-bottom`, width, height);
        results.push({ mode: name, theme, requested: { width, height }, top, bottom,
          failures: layoutFailures(top, bottom, theme) });
      }
    }
  }
  const matrix = { checkedAt: new Date().toISOString(), origin, browserZoom: zoom,
    scope: 'Isolated local Worker. Keyboard setup path and synthetic node-list redraw tested; no node health requests are sent.',
    total: results.length, passed: results.filter(result => !result.failures.length).length,
    errors: await page.evaluate(() => window.__authViewportErrors), screenshots, results };
  await writeFile(join(directory, 'viewport-matrix.json'), JSON.stringify(matrix, null, 2) + '\n', { flag: 'wx' });
  requireCheck(matrix.total === 60 && matrix.passed === 60 && !matrix.errors.length, 'VIEWPORT_MATRIX_FAILED');

  const authenticationFocus = {};
  async function checkAuthenticationFocus(name) {
    await mode(name);
    const initialId = name === 'setup' ? 'authSetupToken' :
      name === 'register' ? 'authModeRegister' : 'authPassword';
    const focusRecoveryId = name === 'setup' ? 'authSetupToken' : 'authPassword';
    const nextId = name === 'setup' || name === 'register' ? 'authUsername' : 'authTogglePw';
    const initial = await page.evaluate(() => {
      const mask = document.querySelector('#authMask');
      const items = [...mask.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
        .filter(element => element.tabIndex >= 0 && !element.matches(':disabled') &&
          !element.closest('[hidden], [inert]') && element.getClientRects().length);
      return {
        visible: !mask.hidden,
        active: document.activeElement?.id,
        first: items[0]?.id,
        last: items.at(-1)?.id,
        backgroundInert: [...document.body.children].filter(element => element !== mask).every(element => element.inert),
        dialogAriaModal: mask.querySelector('[role="dialog"]')?.getAttribute('aria-modal') === 'true',
      };
    });
    requireCheck(initial.visible && initial.active === initialId, `AUTH_${name.toUpperCase()}_INITIAL_FOCUS_FAILED`);
    requireCheck(initial.first === 'btnAuthTheme' && initial.last === 'authGo',
      `AUTH_${name.toUpperCase()}_FOCUS_ORDER_FAILED`);
    requireCheck(initial.backgroundInert && initial.dialogAriaModal,
      `AUTH_${name.toUpperCase()}_MODAL_ISOLATION_FAILED`);

    await page.keyboard.press('Tab');
    await page.waitForFunction(id => document.activeElement?.id === id, nextId);
    await page.keyboard.press('Shift+Tab');
    await page.waitForFunction(id => document.activeElement?.id === id, initialId);
    await page.focus('#authGo');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.activeElement?.id === 'btnAuthTheme');
    await page.keyboard.press('Shift+Tab');
    await page.waitForFunction(() => document.activeElement?.id === 'authGo');

    const outsideFocus = await page.evaluate(() => {
      const mask = document.querySelector('#authMask');
      const background = document.querySelector('#btnTheme');
      background.focus();
      return { stayedInDialog: mask.contains(document.activeElement), active: document.activeElement?.id };
    });
    requireCheck(outsideFocus.stayedInDialog && outsideFocus.active === 'authGo',
      `AUTH_${name.toUpperCase()}_BACKGROUND_FOCUS_ESCAPED`);

    const focusinActive = await page.evaluate(() => {
      document.querySelector('#btnTheme').dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      return document.activeElement?.id;
    });
    requireCheck(focusinActive === focusRecoveryId, `AUTH_${name.toUpperCase()}_FOCUSIN_NOT_RECOVERED`);
    await page.keyboard.press('Escape');
    const escapeState = await page.evaluate(() => ({
      visible: !document.querySelector('#authMask').hidden,
      activeInside: document.querySelector('#authMask').contains(document.activeElement),
      backgroundInert: [...document.body.children]
        .filter(element => element.id !== 'authMask').every(element => element.inert),
    }));
    requireCheck(escapeState.visible && escapeState.activeInside && escapeState.backgroundInert,
      `AUTH_${name.toUpperCase()}_ESCAPE_DISMISSED_MODAL`);

    authenticationFocus[name] = {
      initialId, focusRecoveryId, nextId, first: initial.first, last: initial.last,
      forwardTab: true, reverseTab: true, forwardWrap: true, reverseWrap: true,
      backgroundNativeFocusBlocked: true, externalFocusinRedirected: true,
      escapeDismissalBlocked: true, backgroundInert: true,
    };
  }
  await checkAuthenticationFocus('setup');
  await checkAuthenticationFocus('login');
  await checkAuthenticationFocus('register');

  await viewport(320, 568);
  await mode('login');
  const visibility = {};
  async function checkVisibility(visible, key, cleared = false) {
    const correct = await page.evaluate(({ visible, cleared }) => {
      const input = document.querySelector('#authPassword');
      const button = document.querySelector('#authTogglePw');
      const label = visible ? '隐藏密码' : '显示密码';
      return input.type === (visible ? 'text' : 'password') &&
        button.getAttribute('aria-label') === label && button.title === label &&
        button.getAttribute('aria-controls') === input.id &&
        button.querySelector('use')?.getAttribute('href') === (visible ? '#t-eye-off' : '#t-eye') &&
        (!cleared || input.value === '' && document.querySelector('#authConfirmPassword').value === '');
    }, { visible, cleared });
    requireCheck(correct, 'PASSWORD_VISIBILITY_' + key.toUpperCase() + '_FAILED');
    visibility[key] = true;
  }
  await checkVisibility(false, 'initial', true);
  await page.fill('#authPassword', options.userPassword);
  await page.click('#authTogglePw', { label: 'Reveal synthetic QA password' });
  await checkVisibility(true, 'revealed');
  requireCheck(await page.evaluate(password => document.querySelector('#authPassword').value === password &&
    document.activeElement?.id === 'authPassword', options.userPassword), 'PASSWORD_REVEAL_VALUE_OR_FOCUS_CHANGED');
  await page.click('#authTogglePw', { label: 'Conceal synthetic QA password' });
  await checkVisibility(false, 'concealed');
  requireCheck(await page.evaluate(password => document.querySelector('#authPassword').value === password,
    options.userPassword), 'PASSWORD_CONCEAL_VALUE_CHANGED');
  await page.click('#authTogglePw', { label: 'Reveal before mode change' });
  await page.click('#authModeRegister', { label: 'Verify registration visibility reset' });
  await checkVisibility(false, 'registerMode', true);
  await page.fill('#authPassword', options.userPassword);
  await page.click('#authTogglePw', { label: 'Reveal before login mode' });
  await page.click('#authModeLogin', { label: 'Verify login visibility reset' });
  await checkVisibility(false, 'loginMode', true);
  await page.fill('#authPassword', options.userPassword);
  await page.click('#authTogglePw', { label: 'Reveal before authentication reset' });
  await mode('login');
  await checkVisibility(false, 'reopened', true);
  await page.fill('#authPassword', options.userPassword);
  await page.click('#authTogglePw', { label: 'Reveal before setup reset' });
  await mode('setup');
  await checkVisibility(false, 'setupMode', true);
  await mode('login');
  await page.click('#authModeRegister', { label: 'Check registration validation' });
  const registrationRequests = await page.evaluate(() => window.__authQaRegistrationRequests);
  await page.fill('#authUsername', '');
  await page.click('#authGo', { label: 'Check required field error' });
  await page.waitForFunction(() => !document.querySelector('#authErr').hidden &&
    document.querySelector('#authErr').textContent === '请输入用户名');
  await page.fill('#authUsername', 'viewport_qa_user');
  await page.fill('#authPassword', options.userPassword);
  await page.fill('#authConfirmPassword', options.userPassword + '-different');
  await page.click('#authGo', { label: 'Check confirmation password error' });
  await page.waitForFunction(() => !document.querySelector('#authErr').hidden &&
    document.querySelector('#authErr').textContent === '两次输入的密码不一致');
  requireCheck(await page.evaluate(() => window.__authQaRegistrationRequests) === registrationRequests,
    'INVALID_REGISTRATION_SENT_REQUEST');
  requireCheck(await page.evaluate(() => !document.querySelector('#authConfirmRow').hidden &&
    !document.querySelector('#authMask').hidden), 'CONFIRMATION_VALIDATION_FAILED');
  await page.fill('#authConfirmPassword', options.userPassword);
  await page.click('#authTogglePw', { label: 'Reveal before synthetic registration' });
  await page.press('#authConfirmPassword', 'Enter');
  await page.waitForSelector('#authNotice:not([hidden])');
  await page.waitForFunction(() => document.querySelector('#authConfirmRow').hidden && !document.querySelector('#authGo').disabled);
  const registration = await page.evaluate(() => ({ stillAnonymous: !document.querySelector('#authMask').hidden,
    loginSelected: document.querySelector('#authModeLogin').ariaPressed === 'true' }));
  requireCheck(registration.stillAnonymous && registration.loginSelected, 'REGISTRATION_STATE_FAILED');
  requireCheck(await page.evaluate(() => document.activeElement?.id === 'authPassword'),
    'REGISTRATION_FOCUS_RESTORATION_FAILED');
  requireCheck(await page.evaluate(() => window.__authQaRegistrationRequests) === registrationRequests + 1,
    'REGISTRATION_REQUEST_COUNT_FAILED');
  await checkVisibility(false, 'registrationAccepted', true);
  await page.fill('#authPassword', options.userPassword);
  await page.click('#authTogglePw', { label: 'Reveal before synthetic login' });
  await page.press('#authPassword', 'Enter');
  await page.waitForFunction(() => document.querySelector('#authMask').hidden);
  await checkVisibility(false, 'loginAccepted', true);
  const before = await page.evaluate(() => document.body.classList.contains('light'));
  await page.click('#btnTheme', { label: 'Check authenticated theme synchronization' });
  await page.waitForFunction(light => document.body.classList.contains('light') !== light, before);
  const synchronized = await page.evaluate(() => {
    const expected = document.body.classList.contains('light') ? '#t-sun' : '#t-moon';
    return ['btnTheme', 'btnAuthTheme'].every(id => document.querySelector(`#${id} use`)?.getAttribute('href') === expected);
  });
  requireCheck(synchronized, 'AUTHENTICATED_THEME_FAILED');
  await page.click('#topLogout', { label: 'Log out synthetic regression user' });
  await page.waitForSelector('#authMask:not([hidden])');
  await checkVisibility(false, 'loggedOut', true);
  const beforeKeyboard = await page.evaluate(() => document.body.classList.contains('light'));
  await page.focus('#btnAuthTheme');
  await page.press('#btnAuthTheme', 'Enter');
  await page.waitForFunction(light => document.body.classList.contains('light') !== light, beforeKeyboard);
  const preference = await page.evaluate(() => localStorage.getItem('subhub_theme'));
  const errors = await page.evaluate(() => window.__authViewportErrors);
  await page.reload();
  await page.waitForSelector('#authMask:not([hidden])');
  requireCheck(await page.evaluate(theme => document.body.classList.contains('light') === (theme === 'light'), preference),
    'THEME_PERSISTENCE_FAILED');
  errors.push(...await page.evaluate(() => window.__authViewportErrors));
  requireCheck(!errors.length, 'BROWSER_RUNTIME_ERRORS');
  const interactions = { checkedAt: new Date().toISOString(), registration, setup: true, nodeListFocus, adminActions,
    authenticationFocus, passwordVisibility: visibility,
    requiredField: true, mismatchedConfirmation: true, invalidRegistrationRequests: 0,
    enterToLogin: true, registrationViaEnter: true, authenticatedTheme: synchronized,
    logout: true, keyboardTheme: true, refreshPersistence: true, errors };
  await writeFile(join(directory, 'interactions.json'), JSON.stringify(interactions, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ total: matrix.total, passed: matrix.passed, interactions, screenshots }));
  return { total: matrix.total, passed: matrix.passed, interactions };
}
