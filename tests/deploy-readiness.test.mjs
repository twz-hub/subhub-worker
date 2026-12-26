import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { inspectDeployment, parseJsonc, parseSecretsFile } from '../scripts/deploy-readiness.mjs';

test('JSONC parser handles comments, trailing commas, and comment markers inside strings', () => {
  const parsed = parseJsonc(`{
    // line comment
    "url": "https://example.test/a//b",
    "note": "/* literal */",
    "items": [1, 2,],
  }`);
  assert.deepEqual(parsed, {
    url: 'https://example.test/a//b',
    note: '/* literal */',
    items: [1, 2],
  });
});

test('secrets preflight validates names and independent random values without returning values', () => {
  const sessionSecret = 'a'.repeat(64);
  const setupToken = 'b'.repeat(64);
  const source = `SESSION_SECRET=${sessionSecret}\nSETUP_TOKEN=${setupToken}\n`;
  const result = parseSecretsFile(source, {});
  assert.deepEqual(result.issues, []);
  assert.equal(Object.hasOwn(result, 'values'), false);

  const override = parseSecretsFile(source, { SESSION_SECRET: 'private-process-value' });
  assert.equal(override.issues.some((issue) => issue.includes('SESSION_SECRET')), true);
  assert.equal(JSON.stringify(override).includes('private-process-value'), false);
});

test('deployment inspection identifies placeholder D1 IDs and ignores dotenv values in its report', () => {
  const root = mkdtempSync(join(tmpdir(), 'subhub-deploy-check-'));
  const outside = mkdtempSync(join(tmpdir(), 'subhub-deploy-outside-'));
  const token = 'c'.repeat(64);
  try {
    mkdirSync(join(outside, 'assets'));
    writeFileSync(join(outside, 'entry.ts'), 'export {};');
    mkdirSync(join(root, 'static'));
    mkdirSync(join(root, 'migrations'));
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'index.ts'), 'export {};');
    writeFileSync(join(root, 'src', 'coordinator.ts'), 'export {};');
    writeFileSync(join(root, '.dev.vars.production'), `SESSION_SECRET=${token}\n`);
    writeFileSync(join(root, 'wrangler.jsonc'), `{
      // deployment fixture
      "name": "subhub",
      "main": "src/index.ts",
      "compatibility_date": "2026-11-17",
      "compatibility_flags": ["nodejs_compat", "global_fetch_strictly_public"],
      "assets": {"binding": "ASSETS", "directory": "static", "run_worker_first": ["/api/*", "/sub/*", "/static/*"]},
      "d1_databases": [{"binding": "DB", "database_name": "subhub", "database_id": "00000000-0000-0000-0000-000000000000", "migrations_dir": "migrations"}],
      "durable_objects": {"bindings": [{"name": "COORDINATOR", "class_name": "SubHubCoordinator"}]},
      "exports": {"SubHubCoordinator": {"type": "durable-object", "storage": "sqlite"}},
      "triggers": {"crons": ["0 * * * *"]}
    }`);

    const result = inspectDeployment(root, {});
    assert.deepEqual(result.issues, []);
    assert.equal(result.blockers.length, 1);
    assert.match(result.blockers[0], /database_id/);
    assert.equal(JSON.stringify(result).includes(token), false);

    const configPath = join(root, 'wrangler.jsonc');
    const configText = readFileSync(configPath, 'utf8');
    writeFileSync(configPath, configText.replace('"binding": "ASSETS"', '"binding": "WRONG_ASSETS"'));
    const wrongBinding = inspectDeployment(root, {});
    assert.equal(wrongBinding.issues.some((issue) => issue.includes('binding 必须是 ASSETS')), true);

    writeFileSync(configPath, configText.replace('["/api/*", "/sub/*", "/static/*"]', 'true'));
    assert.deepEqual(inspectDeployment(root, {}).issues, []);

    const baseConfig = parseJsonc(configText);
    const writeConfig = (config) => writeFileSync(configPath, JSON.stringify(config));
    const externalEntry = join(outside, 'entry.ts');
    const externalAssets = join(outside, 'assets');
    const traversalEntry = relative(root, externalEntry).replaceAll('\\', '/');
    const traversalAssets = relative(root, externalAssets).replaceAll('\\', '/');

    for (const main of [externalEntry, traversalEntry]) {
      writeConfig({ ...baseConfig, main });
      assert.equal(inspectDeployment(root, {}).issues.some((issue) => issue.includes('受控的 src/')), true);
    }
    for (const directory of [externalAssets, traversalAssets]) {
      writeConfig({ ...baseConfig, assets: { ...baseConfig.assets, directory } });
      assert.equal(inspectDeployment(root, {}).issues.some((issue) => issue.includes('static/')), true);
    }
    for (const migrations_dir of [externalAssets, traversalAssets]) {
      writeConfig({ ...baseConfig, d1_databases: [{ ...baseConfig.d1_databases[0], migrations_dir }] });
      assert.equal(inspectDeployment(root, {}).issues.some((issue) => issue.includes('migrations_dir 必须')), true);
    }

    writeConfig({ ...baseConfig, compatibility_date: '2026-02-31' });
    const invalidCalendarDate = inspectDeployment(root, {});
    assert.equal(invalidCalendarDate.issues.some(issue => issue.includes('compatibility_date 格式无效')), true);

    rmSync(join(root, 'src'), { recursive: true, force: true });
    symlinkSync(outside, join(root, 'src'), process.platform === 'win32' ? 'junction' : 'dir');
    writeConfig(baseConfig);
    assert.equal(inspectDeployment(root, {}).issues.some((issue) => issue.includes('受控的 src/')), true);
    rmSync(join(root, 'src'), { recursive: true, force: true });

    rmSync(join(root, 'static'), { recursive: true, force: true });
    symlinkSync(externalAssets, join(root, 'static'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal(inspectDeployment(root, {}).issues.some((issue) => issue.includes('static/')), true);
  } finally {
    assert.equal(dirname(root), tmpdir());
    assert.match(basename(root), /^subhub-deploy-check-/);
    rmSync(root, { recursive: true, force: true });
    assert.equal(dirname(outside), tmpdir());
    assert.match(basename(outside), /^subhub-deploy-outside-/);
    rmSync(outside, { recursive: true, force: true });
  }
});

test('production secret initializer creates distinct values once and refuses to overwrite', () => {
  const root = mkdtempSync(join(tmpdir(), 'subhub-secrets-init-'));
  const initializer = fileURLToPath(new URL('../scripts/init-production-secrets.mjs', import.meta.url));
  try {
    writeFileSync(join(root, '.gitignore'), '.dev.vars.*\n');
    const first = spawnSync(process.execPath, [initializer], { cwd: root, encoding: 'utf8' });
    assert.equal(first.status, 0, first.stderr);

    const filePath = join(root, '.dev.vars.production');
    const createdContents = readFileSync(filePath, 'utf8');
    assert.deepEqual(parseSecretsFile(createdContents, {}).issues, []);
    const entries = Object.fromEntries(createdContents.trim().split(/\r?\n/).map((line) => line.split('=')));
    const fingerprint = (value) => createHash('sha256').update(value).digest('hex');
    assert.notEqual(fingerprint(entries.SESSION_SECRET), fingerprint(entries.SETUP_TOKEN));
    assert.equal(first.stdout.includes(entries.SESSION_SECRET), false);
    assert.equal(first.stdout.includes(entries.SETUP_TOKEN), false);

    const second = spawnSync(process.execPath, [initializer], { cwd: root, encoding: 'utf8' });
    assert.notEqual(second.status, 0);
    assert.equal(fingerprint(readFileSync(filePath, 'utf8')), fingerprint(createdContents));
    assert.equal(`${second.stdout}\n${second.stderr}`.includes(entries.SESSION_SECRET), false);
    assert.equal(`${second.stdout}\n${second.stderr}`.includes(entries.SETUP_TOKEN), false);
  } finally {
    assert.equal(dirname(root), tmpdir());
    assert.match(basename(root), /^subhub-secrets-init-/);
    rmSync(root, { recursive: true, force: true });
  }
});

test('deployment policy accepts only absent or exact string remote HTTP settings', () => {
  const root = mkdtempSync(join(tmpdir(), 'subhub-deploy-policy-'));
  const config = {
    name: 'subhub-policy-fixture', main: 'src/index.ts', compatibility_date: '2026-11-17',
    account_id: '00000000000000000000000000000021',
    vpc_networks: [{ binding: 'EGRESS', network_id: 'cf1:network', remote: true }],
    compatibility_flags: ['nodejs_compat', 'global_fetch_strictly_public'],
    assets: { binding: 'ASSETS', directory: 'static', run_worker_first: ['/api/*', '/sub/*', '/static/*'] },
    d1_databases: [{ binding: 'DB', database_name: 'synthetic', database_id: '00000000-0000-4000-8000-000000000021', migrations_dir: 'migrations' }],
    durable_objects: { bindings: [{ name: 'COORDINATOR', class_name: 'SubHubCoordinator' }] },
    exports: { SubHubCoordinator: { type: 'durable-object', storage: 'sqlite' } },
    triggers: { crons: ['0 * * * *'] },
  };
  try {
    for (const directory of ['static', 'migrations', 'src']) mkdirSync(join(root, directory));
    for (const source of ['index.ts', 'coordinator.ts']) writeFileSync(join(root, 'src', source), 'export {};');
    writeFileSync(join(root, '.dev.vars.production'), `SESSION_SECRET=${'e'.repeat(64)}\n`);
    const configPath = join(root, 'wrangler.jsonc');
    const inspectPolicy = vars => {
      writeFileSync(configPath, JSON.stringify({ ...config, vars }));
      return inspectDeployment(root, {});
    };

    for (const vars of [undefined, {}, { REMOTE_HTTP_ENABLED: 'false' }, { REMOTE_HTTP_ENABLED: 'true' }]) {
      assert.deepEqual(inspectPolicy(vars), { issues: [], blockers: [] });
    }
    for (const value of [true, false, null, 1, '', 'TRUE', ' false ', 'unexpected-private-value']) {
      const report = inspectPolicy({ REMOTE_HTTP_ENABLED: value });
      assert.equal(report.issues.some(issue => issue.includes('REMOTE_HTTP_ENABLED')), true);
      assert.equal(JSON.stringify(report).includes('unexpected-private-value'), false);
    }
  } finally {
    assert.equal(dirname(root), tmpdir());
    assert.match(basename(root), /^subhub-deploy-policy-/);
    rmSync(root, { recursive: true, force: true });
  }
});
