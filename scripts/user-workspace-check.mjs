import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { assertLocalOrigin } from './auth-viewport-check.mjs';

const PAGES = ['my-home', 'my-subscription', 'my-nodes', 'my-tools', 'my-account'];

export async function setWorkspaceViewport(page, width, height) {
  const metrics = await page.cdp('Page.getLayoutMetrics');
  const zoom = metrics.cssVisualViewport?.zoom || 1;
  await page.cdp('Emulation.setDeviceMetricsOverride', {
    width: Math.round(width * zoom), height: Math.round(height * zoom), deviceScaleFactor: 1 / zoom, mobile: false,
  });
  try {
    await page.waitForFunction(size => Math.abs(innerWidth - size.width) <= 1 && Math.abs(innerHeight - size.height) <= 1,
      { width, height }, { timeout: 5000 });
  } catch (cause) {
    const error = new Error('USER_WORKSPACE_VIEWPORT_FAILED', { cause });
    error.viewport = { requested: { width, height }, zoom,
      actual: await page.evaluate(() => ({ width: innerWidth, height: innerHeight })).catch(() => null) };
    throw error;
  }
  return { requested: { width, height }, zoom,
    actual: await page.evaluate(() => ({ width: innerWidth, height: innerHeight })) };
}

export function workspaceLayoutFailures(measurement) {
  const errors = [];
  if (measurement.documentWidth > measurement.clientWidth + 1) errors.push('horizontal page overflow');
  if (measurement.navItems !== 5) errors.push('ordinary-user navigation incomplete');
  if (measurement.activePages !== 1) errors.push('visible page ownership invalid');
  if (measurement.outside.length) errors.push('page content outside viewport');
  if (measurement.overlappingNavigation) errors.push('navigation overlaps page content');
  return errors;
}

export async function runUserWorkspaceChecks(page, options) {
  const origin = assertLocalOrigin(options.origin), directory = options.outputDirectory;
  const ensure = (condition, code) => { if (!condition) throw new Error(code); };
  const interactions = {}, downloads = [], screenshots = [], capturedErrors = [];
  await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__userWorkspaceErrors=[];window.__userWorkspaceRequests=[];
addEventListener('error',event=>window.__userWorkspaceErrors.push(String(event.message)));
addEventListener('unhandledrejection',event=>window.__userWorkspaceErrors.push(String(event.reason)));
const userWorkspaceFetch=window.fetch;
window.fetch=function(...args){
let url;try{url=new URL(typeof args[0]==='string'?args[0]:args[0].url,location.href);}catch{}
const operation=Reflect.apply(userWorkspaceFetch,this,args);
if(url?.pathname.startsWith('/api/')){
const item={path:url.pathname,search:url.search,status:null,failed:false};window.__userWorkspaceRequests.push(item);
Promise.resolve(operation).then(response=>{item.status=response.status;},()=>{item.failed=true;});}
return operation;};`,
  });
  const collectErrors = async () => capturedErrors.push(...await page.evaluate(() => window.__userWorkspaceErrors || []));
  const viewportCalls = [];
  async function viewport(width, height, stage) {
    try {
      const result = await setWorkspaceViewport(page, width, height);
      viewportCalls.push({ stage, ...result });
    } catch (error) {
      const diagnostic = { stage, ...(error.viewport || { requested: { width, height } }) };
      await writeFile(join(directory, 'viewport-failure.json'), JSON.stringify(diagnostic, null, 2) + '\n');
      console.error('USER_WORKSPACE_VIEWPORT_FAILED', JSON.stringify(diagnostic));
      throw error;
    }
  }
  async function login(username, password = options.password) {
    await page.waitForSelector('#authMask:not([hidden])');
    await page.fill('#authUsername', username);
    await page.fill('#authPassword', password);
    await page.click('#authGo', { label: 'Sign in synthetic user' });
    await page.waitForFunction(() => document.querySelector('#authMask').hidden);
  }
  async function navigate(name) {
    await page.click(`#nav [data-page="${name}"]`, { label: 'Open ordinary user page' });
    await page.waitForSelector(`#page-${name}:not([hidden])`);
  }
  async function nodesReady(count) {
    await page.waitForFunction(expected => {
      const rows = document.querySelectorAll('#userNodeList [data-node-id]');
      return rows.length === expected && !document.querySelector('#userNodesRefresh').disabled;
    }, count, { timeout: 12000 });
  }
  const rowIds = () => page.evaluate(() => [...document.querySelectorAll('#userNodeList [data-node-id]')]
    .map(row => row.dataset.nodeId));
  async function adminPost(path, body) {
    const response = await fetch(origin + path, { method: 'POST',
      headers: { 'content-type': 'application/json', cookie: options.adminCookie },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30000), redirect: 'error' });
    const data = await response.json();
    ensure(response.ok && data.ok === true, 'QA_ADMIN_REVIEW_FAILED');
    return data;
  }
  await viewport(1440, 900, 'initial');
  await page.goto(origin, { timeout: 30000 });
  console.log(await page.snapshot());
  await login(options.username);
  await page.waitForSelector('#page-my-home:not([hidden])');
  await page.waitForFunction(() => document.querySelector('#userHomeSubscriptionStatus').textContent.includes('未申请'));
  console.log(await page.snapshot());
  const unopened = await page.fetch('/api/my/overview');
  const unopenedData = JSON.parse(unopened.body);
  ensure(unopened.status === 200 && unopenedData.inventory === null && !('token' in unopenedData.subscription),
    'UNAPPROVED_OVERVIEW_EXPOSES_INVENTORY');
  const unopenedNodes = await page.fetch('/api/my/nodes');
  ensure(unopenedNodes.status === 403 && !('nodes' in JSON.parse(unopenedNodes.body)),
    'UNAPPROVED_USER_CAN_READ_LINES');
  ensure(await page.evaluate(() => [...document.querySelectorAll('#nav .nav-item')]
    .filter(node => node.getClientRects().length).map(node => node.dataset.page).join(',')) === PAGES.join(','),
  'USER_NAVIGATION_ROLE_BOUNDARY_FAILED');
  interactions.unapprovedIsolation = true;

  await navigate('my-subscription');
  await page.waitForSelector('#mySubscriptionForm:not([hidden])');
  console.log(await page.snapshot());
  await page.fill('#mySubscriptionNote', 'Synthetic user workspace acceptance');
  await page.click('#btnRequestSubscription', { label: 'Submit synthetic subscription application' });
  await page.waitForFunction(() => document.querySelector('#mySubscriptionStatus').dataset.status === 'pending');
  await adminPost('/api/subscription-requests/review', {
    user_id: options.userId, action: 'approve', note: 'Synthetic user workspace acceptance',
  });
  await page.click('#btnRefreshMySubscription', { label: 'Load approved subscription status' });
  await page.waitForSelector('#mySubscriptionApproved:not([hidden])');
  const initialUrl = await page.evaluate(() => document.querySelector('#mySubscriptionUrl').value);
  ensure(new URL(initialUrl).origin === origin && /^\/sub\/uk-[a-f0-9]{48}$/.test(new URL(initialUrl).pathname),
    'APPROVED_PERSONAL_URL_INVALID');
  interactions.applicationAndApproval = true;

  await navigate('my-home');
  await page.waitForFunction(() => document.querySelector('#userHomePublishedCount').textContent.trim() === '64');
  ensure(await page.evaluate(() => document.querySelector('#userHomeAliveCount').textContent.trim()) === '21',
    'HOME_REAL_STATUS_COUNTS_FAILED');
  interactions.realOverviewCounts = true;

  await navigate('my-nodes');
  await nodesReady(20);
  console.log(await page.snapshot());
  const firstPage = await rowIds();
  await page.click('#userNodeNext', { label: 'Check published line pagination' });
  await page.waitForFunction(first => document.querySelector('#userNodeList [data-node-id]')?.dataset.nodeId !== first,
    firstPage[0]);
  await nodesReady(20);
  const secondPage = await rowIds();
  ensure(!firstPage.some(id => secondPage.includes(id)), 'LINE_PAGINATION_REPEATS_NODES');
  await page.click('#userNodePrevious', { label: 'Return to first line page' });
  await page.waitForFunction(first => document.querySelector('#userNodeList [data-node-id]')?.dataset.nodeId === first,
    firstPage[0]);
  await page.fill('#userNodeSearch', 'QA 003');
  await nodesReady(1);
  ensure((await rowIds())[0] === 'user-qa-003', 'LINE_SEARCH_INCORRECT');
  await page.click('[data-favorite-id="user-qa-003"]', { label: 'Favorite one synthetic line' });
  await page.waitForFunction(() => document.querySelector('[data-favorite-id="user-qa-003"]')?.getAttribute('aria-pressed') === 'true');
  await page.click('#userNodeReset', { label: 'Reset line search filters' });
  await nodesReady(20);
  await page.selectOption('#userNodeCountry', 'JP');
  await nodesReady(20);
  ensure(await page.evaluate(() => [...document.querySelectorAll('#userNodeList [data-node-id]')]
    .every(node => node.textContent.includes('JP QA'))), 'LINE_COUNTRY_FILTER_INCORRECT');
  await page.selectOption('#userNodeStatus', 'alive');
  await nodesReady(0);
  ensure(await page.evaluate(() => document.querySelector('#userNodeList').textContent.trim().length > 0),
    'LINE_EMPTY_FILTER_HAS_NO_VISIBLE_STATE');
  await page.click('#userNodeReset', { label: 'Restore all published line states' });
  await nodesReady(20);
  await page.selectOption('#userNodeSort', 'latency');
  await nodesReady(20);
  await page.waitForFunction(() => document.querySelector('#userNodeList [data-node-id]')?.dataset.nodeId === 'user-qa-003');
  await page.click('#userNodeFavorites', { label: 'Filter account favorite lines' });
  await nodesReady(1);
  ensure((await rowIds())[0] === 'user-qa-003', 'FAVORITES_FILTER_LOST_SELECTED_LINE');
  await collectErrors();
  await page.reload();
  await page.waitForSelector('#page-my-nodes:not([hidden])');
  await nodesReady(20);
  ensure(await page.evaluate(() => document.querySelector('[data-favorite-id="user-qa-003"]')?.getAttribute('aria-pressed') === 'true'),
    'ACCOUNT_FAVORITE_NOT_PERSISTED');
  interactions.searchCountryStatusSortPaginationFavorites = true;

  await navigate('my-tools');
  await page.waitForSelector('#userToolTarget', { state: 'visible' });
  console.log(await page.snapshot());
  for (const target of ['clash', 'singbox', 'base64']) {
    await page.selectOption('#userToolTarget', target);
    await page.waitForFunction(() => !document.querySelector('#userToolCheck').disabled);
    await page.click('#userToolCheck', { label: 'Check actual export compatibility' });
    await page.waitForFunction(() => !document.querySelector('#userToolCheck').disabled &&
      !document.querySelector('#userToolDownload').disabled && document.querySelector('#userToolResult').textContent.trim().length > 0,
    undefined, { timeout: 15000 });
    const checked = await page.fetch('/api/my/subscription/check?target=' + target);
    const report = JSON.parse(checked.body).check;
    const expected = target === 'singbox' ? 63 : 64;
    ensure(checked.status === 200 && report.ready && report.eligible === 64 && report.exported === expected &&
      report.skipped === (target === 'singbox' ? 1 : 0), 'CLIENT_COMPATIBILITY_REPORT_INCORRECT');
    if (target === 'clash') {
      await page.click('#userToolCopy', { label: 'Copy approved personal subscription link' });
      await page.waitForFunction(() => document.querySelector('#userToolMessage').textContent.includes('已复制'));
      interactions.copySubscriptionLink = true;
    }
    const promise = page.waitForEvent('download', { timeout: 30000 });
    await page.click('#userToolDownload', { label: 'Download synthetic client configuration' });
    const download = await promise;
    const path = join(directory, `download-${target}.${target === 'clash' ? 'yaml' : target === 'singbox' ? 'json' : 'txt'}`);
    await download.saveAs(path);
    const content = await readFile(path, 'utf8');
    const count = target === 'clash' ? parseYaml(content).proxies.length : target === 'singbox'
      ? JSON.parse(content).outbounds.filter(item => item.server).length
      : Buffer.from(content, 'base64').toString('utf8').split(/\r?\n/).filter(Boolean).length;
    ensure(count === expected, 'ACTUAL_DOWNLOADED_CONFIG_COUNT_INCORRECT');
    downloads.push({ target, exported: count, skipped: report.skipped, path });
  }
  interactions.threeRealFormatDownloads = true;

  await navigate('my-subscription');
  await page.waitForSelector('#mySubscriptionApproved:not([hidden])');
  console.log(await page.snapshot());
  await page.click('#btnRotateMySubscription', { label: 'Reset synthetic personal subscription link' });
  await page.waitForSelector('#modalMask:not([hidden])');
  await page.click('#modalOk', { label: 'Confirm synthetic link rotation' });
  await page.waitForFunction(previous => {
    const value = document.querySelector('#mySubscriptionUrl').value;
    return value && value !== previous && !document.querySelector('#btnRotateMySubscription').disabled;
  }, initialUrl);
  const rotatedUrl = await page.evaluate(() => document.querySelector('#mySubscriptionUrl').value);
  const oldDownload = await fetch(initialUrl, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  const newDownload = await fetch(rotatedUrl, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  ensure(oldDownload.status === 403 && newDownload.ok, 'PERSONAL_LINK_ROTATION_DID_NOT_REVOKE_OLD');
  interactions.oldPersonalLinkRevoked = true;

  await navigate('my-account');
  await page.waitForFunction(name => document.querySelector('#userAccountName').textContent.includes(name), options.username);
  console.log(await page.snapshot());
  await page.click('#userAccountSecurity', { label: 'Open ordinary user account security' });
  await page.waitForSelector('#selfSecurityMask:not([hidden])');
  ensure(await page.evaluate(() => document.querySelector('#selfOldPassword').type === 'password' &&
    document.querySelector('#selfNewPassword').type === 'password' &&
    document.querySelector('#selfConfirmPassword').type === 'password'), 'ACCOUNT_SECRET_INPUTS_NOT_MASKED');
  await page.click('#selfSecurityClose', { label: 'Close account security without mutation' });
  await page.waitForFunction(() => document.querySelector('#selfSecurityMask').hidden);
  interactions.userAccountSecurity = true;

  const measurements = [];
  for (const name of PAGES) {
    await navigate(name);
    if (name === 'my-home') await page.waitForFunction(() => document.querySelector('#userHomePublishedCount').textContent.trim() === '64');
    if (name === 'my-subscription') await page.waitForSelector('#mySubscriptionApproved:not([hidden])');
    if (name === 'my-nodes') await nodesReady(20);
    if (name === 'my-tools') await page.waitForFunction(() => !document.querySelector('#userToolCheck').disabled);
    if (name === 'my-account') await page.waitForFunction(() => !!document.querySelector('#userAccountCreated').textContent.trim());
    console.log(await page.snapshot());
    for (const theme of ['dark', 'light']) {
      if (await page.evaluate(() => document.body.classList.contains('light')) !== (theme === 'light')) {
        await page.click('#btnTheme', { label: 'Check user workspace theme' });
      }
      for (const [width, height] of [[1440, 900], [768, 1024], [390, 844], [360, 740]]) {
        await viewport(width, height, name + ':' + theme);
        await page.evaluate(() => { window.scrollTo(0, 0); document.activeElement?.blur(); });
        await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'));
        const measurement = await page.evaluate(name => {
          const root = document.querySelector('#page-' + name), nav = document.querySelector('#nav');
          const visible = element => element.getClientRects().length > 0 && !element.closest('[hidden]');
          const navRect = nav.getBoundingClientRect();
          const outside = [...root.querySelectorAll('h1,h2,h3,p,label,input,select,textarea,button,a,dl,.user-line-row')]
            .filter(visible).filter(element => {
              const rect = element.getBoundingClientRect();
              return rect.width > 0 && (rect.left < -1 || rect.right > innerWidth + 1);
            }).map(element => element.id || element.className || element.tagName).slice(0, 10);
          const activePages = [...document.querySelectorAll('main > .page')].filter(visible).length;
          const navItems = [...nav.querySelectorAll('.nav-item')].filter(visible).length;
          const remainingScroll = Math.max(0, document.documentElement.scrollHeight - innerHeight - scrollY);
          const overlappingNavigation = getComputedStyle(nav).position === 'fixed' && navRect.top > 0 &&
            [...root.querySelectorAll('button,input,select,a')].filter(visible).some(element => {
              const rect = element.getBoundingClientRect();
              return rect.top >= 0 && rect.bottom < innerHeight && rect.bottom - remainingScroll > navRect.top + 1;
            });
          return { width: innerWidth, height: innerHeight, documentWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth, navItems, activePages, outside, overlappingNavigation };
        }, name);
        const failures = workspaceLayoutFailures(measurement);
        measurements.push({ page: name, theme, requested: { width, height }, measurement, failures });
        if (width === 1440 && theme === 'dark' || width === 390 && theme === 'light') {
          const path = join(directory, `${name}-${width}x${height}-${theme}.png`);
          await page.screenshot({ path, clip: { x: 0, y: 0, width, height } });
          screenshots.push(path);
        }
      }
    }
  }
  await collectErrors();

  await viewport(1440, 900, 'account-isolation');
  await page.click('#topLogout', { label: 'Log out first synthetic user' });
  await page.waitForSelector('#authMask:not([hidden])');
  ensure(await page.evaluate(() => document.querySelector('#mySubscriptionUrl').value === ''),
    'LOGOUT_DID_NOT_CLEAR_PERSONAL_TOKEN');
  await login(options.secondUsername);
  await navigate('my-home');
  await page.waitForFunction(() => document.querySelector('#userHomeSubscriptionStatus').textContent.includes('未申请'));
  ensure(await page.evaluate(() => document.querySelector('#userHomeFavoritesCount').textContent.trim()) === '0',
    'FAVORITES_LEAK_BETWEEN_ACCOUNTS');
  const secondOverview = JSON.parse((await page.fetch('/api/my/overview')).body);
  ensure(secondOverview.profile.id === options.secondUserId && secondOverview.inventory === null,
    'ACCOUNT_SWITCH_EXPOSES_PREVIOUS_USER_STATE');
  interactions.secondUserIsolated = true;

  await adminPost('/api/subscription-requests/review', { user_id: options.userId, action: 'disable', note: 'Synthetic revocation check' });
  ensure((await fetch(rotatedUrl, { redirect: 'error', signal: AbortSignal.timeout(10000) })).status === 403,
    'ADMIN_DISABLE_DID_NOT_REVOKE_PERSONAL_URL');
  interactions.administrativeRevocation = true;
  await collectErrors();

  await page.click('#topLogout', { label: 'Leave second synthetic user session' });
  await page.waitForSelector('#authMask:not([hidden])');
  await login(options.username);
  await navigate('my-home');
  await page.waitForFunction(() => document.querySelector('#userHomeSubscriptionStatus').textContent.includes('停用'));
  ensure(JSON.parse((await page.fetch('/api/my/overview')).body).inventory === null,
    'DISABLED_OVERVIEW_RETAINS_INVENTORY');
  await navigate('my-subscription');
  await page.waitForFunction(() => document.querySelector('#mySubscriptionStatus').dataset.status === 'disabled');
  ensure(await page.evaluate(() => document.querySelector('#mySubscriptionUrl').value === '' &&
    document.querySelector('#mySubscriptionApproved').hidden && !document.querySelector('#mySubscriptionForm').hidden),
  'DISABLED_SUBSCRIPTION_RETAINS_PERSONAL_URL');
  await navigate('my-nodes');
  await page.waitForFunction(() => !document.querySelector('#userNodesRefresh').disabled);
  ensure((await rowIds()).length === 0, 'DISABLED_LINES_RETAIN_PUBLISHED_CATALOG');
  interactions.disabledUserUiCleared = true;
  await collectErrors();
  await page.click('#topLogout', { label: 'Leave disabled synthetic user session' });
  await page.waitForSelector('#authMask:not([hidden])');
  await login(options.adminUsername, options.adminPassword);
  await page.waitForFunction(() => !document.body.classList.contains('role-user'));
  ensure(await page.evaluate(() => [...document.querySelectorAll('#nav .nav-item')]
    .filter(node => node.getClientRects().length).map(node => node.dataset.page).join(',')) ===
    'dashboard,nodes,import,sub,settings', 'ADMIN_NAVIGATION_REGRESSION');
  interactions.adminNavigationUnchanged = true;
  await collectErrors();

  const result = { checkedAt: new Date().toISOString(), origin,
    scope: 'Isolated local synthetic Worker and D1. No real inventory, production credentials or remote resources.',
    browserZoom: viewportCalls[0]?.zoom, viewportCalls, interactions, downloads,
    layouts: { total: measurements.length, passed: measurements.filter(item => !item.failures.length).length,
      measurements, screenshots }, errors: [...new Set(capturedErrors)] };
  await writeFile(join(directory, 'user-workspace-result.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  ensure(result.layouts.total === 40 && result.layouts.passed === 40, 'USER_WORKSPACE_LAYOUT_MATRIX_FAILED');
  ensure(!result.errors.length, 'USER_WORKSPACE_RUNTIME_ERRORS');
  console.log(JSON.stringify({ layouts: result.layouts.total, passed: result.layouts.passed,
    interactions, downloads: downloads.map(({ target, exported, skipped }) => ({ target, exported, skipped })),
    errors: result.errors, screenshots }));
  return result;
}
