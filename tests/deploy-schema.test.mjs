import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { inspectRemoteSchema } from '../scripts/deploy-schema-check.mjs';
import { deploy } from '../scripts/deploy.mjs';

const migrations = ['0001_initial.sql', '0002_free_indexes.sql', '0003_subscription_access.sql', '0004_subscription_quota.sql'];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'subhub-deploy-schema-'));
  const database = {
    binding: 'DB', database_name: 'synthetic',
    database_id: '00000000-0000-4000-8000-000000000021', migrations_dir: 'migrations',
  };
  mkdirSync(join(root, 'migrations'));
  for (const name of migrations) writeFileSync(join(root, 'migrations', name), '-- synthetic migration');
  const configure = (overrides = {}) => writeFileSync(join(root, 'wrangler.jsonc'),
    JSON.stringify({ d1_databases: [{ ...database, ...overrides }] }));
  configure();
  return { root, configure, close() {
    assert.equal(dirname(root), tmpdir());
    assert.match(basename(root), /^subhub-deploy-schema-/);
    rmSync(root, { recursive: true, force: true });
  } };
}

function success(names) {
  return { status: 0, stdout: JSON.stringify([{ success: true, results: names.map(name => ({ name })) }]) };
}

test('quota-dependent release is blocked when production has only migrations 0001 through 0003', () => {
  const view = fixture();
  try {
    const result = inspectRemoteSchema(view.root, () => success(migrations.slice(0, 3)));
    assert.deepEqual(result.missingMigrations, ['0004_subscription_quota.sql']);
    assert.equal(result.issues.length, 1);
    assert.match(result.issues[0], /0004_subscription_quota.sql/);
  } finally { view.close(); }
});

test('complete production migrations pass without remote writes or automatic migration application', () => {
  const view = fixture();
  try {
    let queries = 0;
    const result = inspectRemoteSchema(view.root, (command, args, options) => {
      queries += 1;
      assert.equal(command, process.execPath);
      assert.equal(options.cwd, view.root);
      assert.ok(options.timeout <= 60000);
      assert.deepEqual(args.slice(1, 5), ['d1', 'execute', 'DB', '--remote']);
      assert.equal(args.includes('--local'), false);
      assert.equal(args.includes('--file'), false);
      assert.equal(args.at(-1), 'SELECT name FROM "d1_migrations" ORDER BY name');
      return success(migrations);
    });
    assert.equal(queries, 1);
    assert.deepEqual(result, { issues: [], missingMigrations: [] });
  } finally { view.close(); }
});

test('migration query honors the configured D1 migration table', () => {
  const view = fixture();
  try {
    view.configure({ migrations_table: 'subhub_migrations' });
    const result = inspectRemoteSchema(view.root, (_command, args) => {
      assert.equal(args.at(-1), 'SELECT name FROM "subhub_migrations" ORDER BY name');
      return success(migrations);
    });
    assert.deepEqual(result.issues, []);
  } finally { view.close(); }
});

test('a frozen release without quota code can deploy against the existing migration level', () => {
  const view = fixture();
  try {
    rmSync(join(view.root, 'migrations', '0004_subscription_quota.sql'));
    const result = inspectRemoteSchema(view.root, () => success(migrations.slice(0, 3)));
    assert.deepEqual(result, { issues: [], missingMigrations: [] });
  } finally { view.close(); }
});

test('unavailable or malformed migration evidence stops deployment without exposing command output', () => {
  const view = fixture();
  try {
    for (const output of [
      { status: 1, stdout: 'private-output', stderr: 'private-error' },
      { status: null, error: new Error('private-error') },
      { status: 0, stdout: 'private-output' },
      { status: 0, stdout: '[]' },
      { status: 0, stdout: JSON.stringify([{ success: false, results: [] }]) },
      { status: 0, stdout: JSON.stringify([{ success: true, results: [{ name: null }] }]) },
      { status: 0, stdout: JSON.stringify([{ success: true, results: [] }, { success: true, results: [] }]) },
    ]) {
      const result = inspectRemoteSchema(view.root, () => output);
      assert.equal(result.issues.length, 1);
      assert.equal(JSON.stringify(result).includes('private-'), false);
    }
    const result = inspectRemoteSchema(view.root, () => { throw new Error('private-error'); });
    assert.equal(result.issues.length, 1);
    assert.equal(JSON.stringify(result).includes('private-'), false);
  } finally { view.close(); }
});

test('invalid local migration configuration is rejected before any remote command', () => {
  const view = fixture();
  try {
    let queries = 0;
    const run = () => { queries += 1; return success(migrations); };
    for (const overrides of [
      { database_id: '00000000-0000-0000-0000-000000000000' },
      { migrations_table: 'migration"; DROP TABLE users' },
      { migrations_dir: 'missing' },
      { migrations_dir: '' },
    ]) {
      view.configure(overrides);
      assert.equal(inspectRemoteSchema(view.root, run).issues.length, 1);
    }
    mkdirSync(join(view.root, 'empty'));
    view.configure({ migrations_dir: 'empty' });
    assert.equal(inspectRemoteSchema(view.root, run).issues.length, 1);
    assert.equal(queries, 0, 'invalid deployment must not query a remote database');
  } finally { view.close(); }
});

test('named environments cannot silently check a different database from the deployment target', () => {
  const view = fixture();
  try {
    let queries = 0;
    const run = () => { queries += 1; return success(migrations); };
    assert.equal(inspectRemoteSchema(view.root, run, { CLOUDFLARE_ENV: 'other' }).issues.length, 1);
    writeFileSync(join(view.root, 'wrangler.jsonc'), JSON.stringify({ env: { production: {} } }));
    assert.equal(inspectRemoteSchema(view.root, run, {}).issues.length, 1);
    assert.equal(queries, 0);
  } finally { view.close(); }
});

test('deployment stops before Worker upload on missing migrations, failed preflight or unsupported arguments', async () => {
  const view = fixture();
  const log = { error() {} };
  try {
    for (const scenario of ['missing-migration', 'failed-preflight', 'extra-args', 'named-environment']) {
      let commands = 0;
      const code = await deploy(view.root, scenario === 'extra-args' ? ['--env', 'other'] : [], {
        log, environment: scenario === 'named-environment' ? { CLOUDFLARE_ENV: 'other' } : {},
        run(_command, args) {
          commands += 1;
          assert.notEqual(args[1], 'deploy', 'rejected release must not upload a Worker');
          if (args[1] === 'd1') return success(migrations.slice(0, 3));
          return { status: scenario === 'failed-preflight' ? 1 : 0 };
        },
      });
      assert.equal(code, 1);
      assert.equal(commands, scenario === 'missing-migration' ? 2 : scenario === 'failed-preflight' ? 1 : 0);
    }
  } finally { view.close(); }
});

test('passing release checks read migration state before uploading against the same fixed config', async () => {
  const view = fixture();
  try {
    const commands = [];
    const code = await deploy(view.root, [], { environment: {}, log: { error() {} }, run(command, args) {
      assert.equal(command, process.execPath);
      commands.push(args);
      return args[1] === 'd1' ? success(migrations) : { status: 0 };
    } });
    assert.equal(code, 0);
    assert.equal(commands.length, 3);
    assert.match(commands[0][0], /predeploy-check\.mjs$/);
    assert.equal(commands[1][1], 'd1');
    assert.equal(commands[2][1], 'deploy');
    assert.equal(commands[1][commands[1].indexOf('--config') + 1],
      commands[2][commands[2].indexOf('--config') + 1]);
  } finally { view.close(); }
});
