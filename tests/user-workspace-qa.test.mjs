import assert from 'node:assert/strict';
import test from 'node:test';
import { createUserQaConfiguration, decodeWindowsProcessOutput, reusableUserQaSpace, seedUserQa, USER_QA_SPACE, userQaBackup } from '../scripts/user-workspace-qa.mjs';
import { setWorkspaceViewport, workspaceLayoutFailures } from '../scripts/user-workspace-check.mjs';

test('user workspace QA uses local independent resources and disabled remote networking', () => {
  const config = createUserQaConfiguration('/synthetic/project', '/synthetic/qa', {
    session: 'a'.repeat(64), setup: 'b'.repeat(64),
  });
  assert.equal(config.name, 'subhub-user-workspace-qa');
  assert.equal(config.vars.REMOTE_HTTP_ENABLED, 'false');
  assert.equal(config.d1_databases[0].remote, false);
  assert.equal(config.d1_databases[0].database_name, 'subhub-user-workspace-qa');
  for (const key of ['account_id', 'routes', 'triggers', 'env']) assert.equal(key in config, false);
});

test('Windows process inspection decodes PowerShell UTF-16 output and preserves Unicode paths', () => {
  const command = 'node C:\\工作区\\wrangler.js --config C:\\中文\\wrangler.json --persist-to C:\\中文\\state';
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(command, 'utf16le')]);
  assert.equal(decodeWindowsProcessOutput(utf16), command);
  assert.equal(decodeWindowsProcessOutput(Buffer.from(command, 'utf8')), command);
});

test('the synthetic inventory covers pagination, eligible policy, compatibility and all status states', () => {
  const data = userQaBackup();
  assert.equal(data.nodes.length, 65);
  assert.equal(new Set(data.nodes.map(node => node.id)).size, 65);
  assert.equal(new Set(data.nodes.map(node => node.detail.server)).size, 65);
  assert.ok(data.nodes.every(node => node.detail.server.endsWith('.example.invalid')));
  assert.equal(data.nodes.filter(node => node.disabled).length, 1);
  assert.equal(data.nodes.filter(node => node.detail.type === 'ssr').length, 1);
  assert.deepEqual([...new Set(data.nodes.map(node => node.status))].sort(), ['alive', 'dead', 'unknown']);
  assert.equal(data.settings.check_interval_min, 0);
  assert.equal(data.settings.auto_sync_min, 0);
  assert.equal(data.settings.auto_backup, false);
});

test('user workspace QA reuses its own space and respects human ownership', () => {
  assert.equal(reusableUserQaSpace([{ id: 5, name: 'Other user goal', ownership: 'user' }]), undefined);
  assert.equal(reusableUserQaSpace([{ id: 7, name: USER_QA_SPACE, ownership: 'agent' }]), 7);
  for (const ownership of ['user', 'agentDelegatedToUser']) {
    assert.throws(() => reusableUserQaSpace([{ id: 7, name: USER_QA_SPACE, ownership }]), /QA_BROWSER_USER_CONTROL/);
  }
});

test('user layouts fail when content clips, page ownership leaks or fixed navigation blocks controls', () => {
  const measurement = { documentWidth: 390, clientWidth: 390, navItems: 5, activePages: 1,
    outside: [], overlappingNavigation: false };
  assert.deepEqual(workspaceLayoutFailures(measurement), []);
  const failures = workspaceLayoutFailures({ ...measurement, documentWidth: 420, navItems: 1,
    activePages: 2, outside: ['long-label'], overlappingNavigation: true });
  assert.deepEqual(failures, ['horizontal page overflow', 'ordinary-user navigation incomplete',
    'visible page ownership invalid', 'page content outside viewport', 'navigation overlaps page content']);
});

test('synthetic QA bootstrap rejects remote origins before creating accounts or restoring fixtures', async () => {
  for (const origin of ['https://proxy.tangwz.cn', 'http://localhost:8797',
    'http://127.0.0.1:8797/path', 'http://user@127.0.0.1:8797']) {
    await assert.rejects(seedUserQa(origin, 'synthetic', {}), /UNSAFE_QA_ORIGIN/);
  }
});

test('viewport sizing reads the current origin zoom for each resize instead of reusing the blank-page zoom', async () => {
  const zooms = [1, 0.75], settings = [];
  const page = {
    cdp: async (method, params) => {
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { zoom: zooms.shift() } };
      assert.equal(method, 'Emulation.setDeviceMetricsOverride'); settings.push(params);
    },
    waitForFunction: async (_predicate, requested) => { assert.ok(requested.width > 0 && requested.height > 0); },
    evaluate: async () => ({ width: 390, height: 844 }),
  };
  await setWorkspaceViewport(page, 1440, 900);
  const afterNavigation = await setWorkspaceViewport(page, 390, 844);
  assert.deepEqual(settings, [
    { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
    { width: 293, height: 633, deviceScaleFactor: 1 / 0.75, mobile: false },
  ]);
  assert.equal(afterNavigation.zoom, 0.75);
  assert.deepEqual(afterNavigation.actual, { width: 390, height: 844 });
});
