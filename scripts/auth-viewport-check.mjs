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
      const originalFetch = window.fetch;
      window.fetch = function(...args) {
        try {
          const path = new URL(typeof args[0] === 'string' ? args[0] : args[0].url, location.href).pathname;
          if (path === '/api/register' && String(args[1]?.method || args[0]?.method || 'GET').toUpperCase() === 'POST') {
            window.__authQaRegistrationRequests++;
          }
        } catch {}
        return Reflect.apply(originalFetch, this, args);
      };
      addEventListener('error', event => window.__authViewportErrors.push(String(event.message)));
      addEventListener('unhandledrejection', event => window.__authViewportErrors.push(String(event.reason)));`,
  });
  await page.goto(origin, { timeout: 30000 });
  await page.waitForSelector('#authMask:not([hidden])');
  await page.waitForFunction(() => !document.querySelector('#authSetupRow').hidden);
  console.log(await page.snapshot());
  await page.fill('#authSetupToken', options.setupToken);
  await page.fill('#authUsername', 'viewport_qa_admin');
  await page.fill('#authPassword', options.adminPassword);
  await page.click('#authGo', { label: 'Initialize isolated QA account' });
  await page.waitForFunction(() => document.querySelector('#authMask').hidden);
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
      await page.waitForFunction(() => document.activeElement?.id === 'authPassword');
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
    scope: 'Isolated local Worker. Setup layout uses showAuthMask(true) after one actual initialization. No physical keyboard coverage.',
    total: results.length, passed: results.filter(result => !result.failures.length).length,
    errors: await page.evaluate(() => window.__authViewportErrors), screenshots, results };
  await writeFile(join(directory, 'viewport-matrix.json'), JSON.stringify(matrix, null, 2) + '\n', { flag: 'wx' });
  requireCheck(matrix.total === 60 && matrix.passed === 60 && !matrix.errors.length, 'VIEWPORT_MATRIX_FAILED');

  await viewport(320, 568);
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
  await page.click('#authGo', { label: 'Register isolated synthetic user' });
  await page.waitForSelector('#authNotice:not([hidden])');
  await page.waitForFunction(() => document.querySelector('#authConfirmRow').hidden && !document.querySelector('#authGo').disabled);
  const registration = await page.evaluate(() => ({ stillAnonymous: !document.querySelector('#authMask').hidden,
    loginSelected: document.querySelector('#authModeLogin').ariaPressed === 'true' }));
  requireCheck(registration.stillAnonymous && registration.loginSelected, 'REGISTRATION_STATE_FAILED');
  requireCheck(await page.evaluate(() => window.__authQaRegistrationRequests) === registrationRequests + 1,
    'REGISTRATION_REQUEST_COUNT_FAILED');
  await page.fill('#authPassword', options.userPassword);
  await page.press('#authPassword', 'Enter');
  await page.waitForFunction(() => document.querySelector('#authMask').hidden);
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
  const interactions = { checkedAt: new Date().toISOString(), registration, setup: true,
    requiredField: true, mismatchedConfirmation: true, invalidRegistrationRequests: 0,
    enterToLogin: true, authenticatedTheme: synchronized,
    logout: true, keyboardTheme: true, refreshPersistence: true, errors };
  await writeFile(join(directory, 'interactions.json'), JSON.stringify(interactions, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ total: matrix.total, passed: matrix.passed, interactions, screenshots }));
  return { total: matrix.total, passed: matrix.passed, interactions };
}
