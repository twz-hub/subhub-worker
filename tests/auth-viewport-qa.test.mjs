import assert from 'node:assert/strict';
import test from 'node:test';
import { assertLocalOrigin, layoutFailures } from '../scripts/auth-viewport-check.mjs';
import { createQaConfiguration, qaEnvironment, reusableQaSpace, stopQaPreview } from '../scripts/auth-viewport-qa.mjs';

test('the write-capable viewport runner only accepts a bare IPv4 loopback origin', () => {
  assert.equal(assertLocalOrigin('http://127.0.0.1:43210'), 'http://127.0.0.1:43210');
  for (const value of ['https://proxy.tangwz.cn', 'http://localhost:43210',
    'http://127.0.0.1:43210/path', 'http://user@127.0.0.1:43210',
    'http://127.0.0.1:43210/?token=x', 'http://127.0.0.1:43210/#x', 'file:///tmp/a']) {
    assert.throws(() => assertLocalOrigin(value), /UNSAFE_QA_ORIGIN/);
  }
});

test('the generated QA config has independent resources and cannot enable remote fetch', () => {
  const config = createQaConfiguration('/synthetic/project', '/synthetic/qa', {
    session: 'a'.repeat(64), setup: 'b'.repeat(64),
  });
  assert.equal(config.name, 'subhub-auth-viewport-qa');
  assert.equal(config.vars.REMOTE_HTTP_ENABLED, 'false');
  assert.equal(config.workers_dev, false);
  assert.equal(config.d1_databases[0].database_name, 'subhub-auth-viewport-qa');
  assert.equal(config.d1_databases[0].remote, false);
  for (const key of ['account_id', 'routes', 'vpc_networks', 'triggers', 'env']) {
    assert.equal(Object.hasOwn(config, key), false, key);
  }
  assert.ok(!JSON.stringify(config).includes('61de39c0-99d2-4d5c-8351-b6d25ab2c928'));
});

test('QA subprocesses strip inherited production bindings and Cloudflare credentials', () => {
  const environment = qaEnvironment({ PATH: 'keep', SystemRoot: 'keep',
    SESSION_SECRET: 'private-session', SETUP_TOKEN: 'private-setup',
    CLOUDFLARE_API_TOKEN: 'private-token', CF_ACCOUNT_ID: 'private-account',
    CLOUDFLARE_ENV: 'production', WRANGLER_LOG: 'debug' });
  assert.equal(environment.PATH, 'keep');
  assert.equal(environment.SystemRoot, 'keep');
  assert.equal(environment.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV, 'false');
  assert.equal(environment.WRANGLER_SEND_METRICS, 'false');
  assert.ok(!JSON.stringify(environment).includes('private-'));
});

function measurement() {
  return {
    top: { width: 780, height: 700, panelTop: 26, panelHeight: 648, logoTop: 40,
      padding: 26, documentWidth: 780, clientWidth: 780, maskWidth: 780,
      maskScrollWidth: 780, singleColumn: false, brandVisible: true,
      themeClickable: true, icons: ['#t-moon', '#t-moon'] },
    bottom: { footerTop: 640, footerBottom: 674, height: 700 },
  };
}

test('layout checks use native media matching at fractional breakpoint widths', () => {
  const view = measurement();
  assert.deepEqual(layoutFailures(view.top, view.bottom, 'dark'), []);
  view.top.singleColumn = true;
  assert.ok(layoutFailures(view.top, view.bottom, 'dark').includes('wrong responsive layout'));
});

test('layout checks reject clipped forms, blocked controls and mismatched theme icons', () => {
  const view = measurement();
  Object.assign(view.top, { panelTop: -70, logoTop: -20, themeClickable: false,
    maskScrollWidth: 800, icons: ['#t-moon', '#t-sun'] });
  view.bottom.footerBottom = 730;
  const failures = layoutFailures(view.top, view.bottom, 'dark');
  for (const code of ['top clipped', 'horizontal overflow', 'footer clipped',
    'theme button blocked', 'icons out of sync']) assert.ok(failures.includes(code), code);
});

test('browser recovery reuses only the current goal and stops for user control', () => {
  const name = 'SubHub repeatable authentication regression';
  assert.equal(reusableQaSpace([{ id: 9, name: 'unrelated', ownership: 'user' }]), undefined);
  assert.equal(reusableQaSpace([{ id: 6, name, ownership: 'agent' }]), 6);
  for (const ownership of ['user', 'agentDelegatedToUser']) {
    assert.throws(() => reusableQaSpace([{ id: 6, name, ownership }]), /QA_BROWSER_USER_CONTROL/);
  }
});

test('preview cleanup verifies termination instead of ignoring a failed process-tree stop', async () => {
  const server = { pid: 123, exitCode: null };
  let target;
  await assert.rejects(stopQaPreview(server, 'http://127.0.0.1:43210/marker', 'owned', {
    platform: 'win32', attempts: 1, pause: async () => {},
    run: (_command, args) => { target = args; return { status: 1 }; },
    fetcher: async () => new Response('owned'),
  }), /QA_PREVIEW_STOP_FAILED/);
  assert.deepEqual(target, ['/PID', '123', '/T', '/F']);
  assert.deepEqual(await stopQaPreview(server, 'http://127.0.0.1:43210/marker', 'owned', {
    platform: 'win32', attempts: 1,
    run: () => ({ status: 0 }), fetcher: async () => { throw new Error('connection closed'); },
  }), { stopped: true });
});
