import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { inspectRemoteSchema } from '../scripts/deploy-schema-check.mjs';
import { deploy } from '../scripts/deploy.mjs';
import { migrateRemote } from '../scripts/migrate-remote.mjs';

const migrations = ['0001_initial.sql', '0002_free_indexes.sql', '0003_subscription_access.sql', '0004_subscription_quota.sql'];

test('repository migration SQL inventory is contiguous and exactly checksummed', () => {
  const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
  const directory = join(root, 'migrations');
  const sqlNames = readdirSync(directory).filter(name => /^\d+_.+\.sql$/.test(name)).sort();
  const checksums = JSON.parse(readFileSync(join(directory, 'checksums.json'), 'utf8')).sha256;
  assert.deepEqual(sqlNames, Object.keys(checksums).sort());
  assert.deepEqual(sqlNames.map(name => Number(name.slice(0, 4))), sqlNames.map((_, index) => index + 1));
  for (const name of sqlNames) {
    const contents = readFileSync(join(directory, name), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(createHash('sha256').update(contents).digest('hex'), checksums[name], name);
  }
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'subhub-deploy-schema-'));
  const database = {
    binding: 'DB', database_name: 'synthetic',
    database_id: '00000000-0000-4000-8000-000000000021', migrations_dir: 'migrations',
  };
  mkdirSync(join(root, 'migrations'));
  const sha256 = {};
  for (const name of migrations) {
    const contents = '-- synthetic migration\n';
    writeFileSync(join(root, 'migrations', name), contents);
    sha256[name] = createHash('sha256').update(contents).digest('hex');
  }
  writeFileSync(join(root, 'migrations', 'checksums.json'), JSON.stringify({ schemaVersion: 1, sha256 }));
  const configure = (overrides = {}) => writeFileSync(join(root, 'wrangler.jsonc'),
    JSON.stringify({ account_id: '00000000000000000000000000000021',
      d1_databases: [{ ...database, ...overrides }] }));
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

function inspectMockedRemote(root, run) {
  return inspectRemoteSchema(root, run, {});
}

test('quota-dependent release is blocked when production has only migrations 0001 through 0003', () => {
  const view = fixture();
  try {
    const result = inspectMockedRemote(view.root, () => success(migrations.slice(0, 3)));
    assert.deepEqual(result.missingMigrations, ['0004_subscription_quota.sql']);
    assert.equal(result.issues.length, 1);
    assert.match(result.issues[0], /0004_subscription_quota.sql/);
  } finally { view.close(); }
});

test('complete production migrations pass without remote writes or automatic migration application', () => {
  const view = fixture();
  try {
    let queries = 0;
    const result = inspectMockedRemote(view.root, (command, args, options) => {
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
    const result = inspectMockedRemote(view.root, (_command, args) => {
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
    const manifestPath = join(view.root, 'migrations', 'checksums.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    delete manifest.sha256[migrations[3]];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const result = inspectMockedRemote(view.root, () => success(migrations.slice(0, 3)));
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
      const result = inspectMockedRemote(view.root, () => output);
      assert.equal(result.issues.length, 1);
      assert.equal(JSON.stringify(result).includes('private-'), false);
    }
    const result = inspectMockedRemote(view.root, () => { throw new Error('private-error'); });
    assert.equal(result.issues.length, 1);
    assert.equal(JSON.stringify(result).includes('private-'), false);
  } finally { view.close(); }
});

test('modified applied migration content is blocked before querying the remote database', () => {
  const view = fixture();
  try {
    writeFileSync(join(view.root, 'migrations', migrations[0]), '-- edited after migration was applied');
    let queries = 0;
    const result = inspectMockedRemote(view.root, () => { queries++; return success(migrations); });
    assert.equal(queries, 0);
    assert.deepEqual(result.missingMigrations, []);
    assert.match(result.issues[0], /0001_initial\.sql/);
  } finally { view.close(); }
});

test('migration checksums are stable across LF and CRLF worktrees', () => {
  const view = fixture();
  try {
    const path = join(view.root, 'migrations', migrations[0]);
    const lf = readFileSync(path, 'utf8');
    writeFileSync(path, lf.replace(/\n/g, '\r\n'));
    const result = inspectMockedRemote(view.root, () => success(migrations));
    assert.deepEqual(result, { issues: [], missingMigrations: [] });
  } finally { view.close(); }
});

test('migration checksum manifest must match the SQL inventory exactly', () => {
  const view = fixture();
  try {
    writeFileSync(join(view.root, 'migrations', 'checksums.json'), JSON.stringify({
      schemaVersion: 1, sha256: { [migrations[0]]: '0'.repeat(64) },
    }));
    let queries = 0;
    const result = inspectMockedRemote(view.root, () => { queries++; return success(migrations); });
    assert.equal(queries, 0);
    assert.match(result.issues[0], /校验清单/);
  } finally { view.close(); }
});

test('remote migration command is gated and invokes only the fixed default D1 target', () => {
  const view = fixture();
  const inspectSource = () => ({ ok: true, head: 'a'.repeat(40) });
  try {
    let calls = 0;
    const result = migrateRemote(view.root, [], {
      environment: {}, inspectSource, log: { error() {} },
      run(command, args, options) {
        calls++;
        assert.equal(command, process.execPath);
        assert.deepEqual(args.slice(1, 6), ['d1', 'migrations', 'apply', 'DB', '--remote']);
        assert.ok(args.includes('--config'));
        assert.equal(options.cwd, view.root);
        return { status: 0 };
      },
    });
    assert.equal(result, 0);
    assert.equal(calls, 1);
  } finally { view.close(); }
});

test('remote migration refuses dirty sources, invalid SQL locks, alternate environments, and arguments', () => {
  const view = fixture();
  try {
    for (const scenario of ['dirty', 'drift', 'environment', 'account', 'api-base',
      'staging-api', 'fedramp-region', 'argument']) {
      let calls = 0;
      if (scenario === 'drift') writeFileSync(join(view.root, 'migrations', migrations[0]), '-- drift');
      const result = migrateRemote(view.root, scenario === 'argument' ? ['--env', 'other'] : [], {
        environment: scenario === 'environment' ? { CLOUDFLARE_ENV: 'other' }
          : scenario === 'account' ? { CLOUDFLARE_ACCOUNT_ID: '00000000000000000000000000000022' }
            : scenario === 'api-base' ? { CLOUDFLARE_API_BASE_URL: 'https://untrusted.invalid' }
              : scenario === 'staging-api' ? { WRANGLER_API_ENVIRONMENT: 'staging' }
                : scenario === 'fedramp-region' ? { CLOUDFLARE_COMPLIANCE_REGION: 'fedramp_high' } : {},
        inspectSource: scenario === 'dirty'
          ? () => ({ ok: false, code: 'SOURCE_WORKTREE_DIRTY' })
          : () => ({ ok: true, head: 'a'.repeat(40) }),
        log: { error() {} }, run() { calls++; return { status: 0 }; },
      });
      assert.equal(result, 1);
      assert.equal(calls, 0, 'a rejected migration must not invoke Wrangler');
      if (scenario === 'drift') {
        const contents = '-- synthetic migration\n';
        writeFileSync(join(view.root, 'migrations', migrations[0]), contents);
      }
    }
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
      assert.equal(inspectMockedRemote(view.root, run).issues.length, 1);
    }
    mkdirSync(join(view.root, 'empty'));
    view.configure({ migrations_dir: 'empty' });
    assert.equal(inspectMockedRemote(view.root, run).issues.length, 1);
    assert.equal(queries, 0, 'invalid deployment must not query a remote database');
  } finally { view.close(); }
});

test('external migration directories and recursive Wrangler patterns are rejected before remote commands', () => {
  const view = fixture();
  try {
    let queries = 0;
    const run = () => { queries++; return success(migrations); };
    for (const overrides of [
      { migrations_dir: '../outside' },
      { migrations_dir: '..' },
      { migrations_pattern: 'migrations/**/*.sql' },
    ]) {
      view.configure(overrides);
      assert.equal(inspectMockedRemote(view.root, run).issues.length, 1);
    }
    assert.equal(queries, 0);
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

test('account and API endpoint overrides cannot retarget remote schema checks', () => {
  const view = fixture();
  try {
    let queries = 0;
    const run = () => { queries++; return success(migrations); };
    for (const environment of [
      { CLOUDFLARE_ACCOUNT_ID: '00000000000000000000000000000022' },
      { CF_ACCOUNT_ID: '00000000000000000000000000000022' },
      { CLOUDFLARE_API_BASE_URL: 'https://untrusted.invalid' },
      { CF_API_BASE_URL: 'https://untrusted.invalid' },
      { WRANGLER_API_ENVIRONMENT: 'staging' },
      { CLOUDFLARE_COMPLIANCE_REGION: 'fedramp_high' },
    ]) assert.equal(inspectRemoteSchema(view.root, run, environment).issues.length, 1);
    assert.equal(queries, 0);
  } finally { view.close(); }
});

test('deployment stops before Worker upload on missing migrations, failed preflight or unsupported arguments', async () => {
  const view = fixture();
  const log = { error() {} };
  const inspectSource = () => ({ ok: true, head: 'a'.repeat(40) });
  try {
    for (const scenario of ['missing-migration', 'failed-preflight', 'extra-args', 'named-environment',
      'wrong-account', 'custom-api', 'staging-api', 'fedramp-region', 'dirty-source']) {
      let commands = 0;
      const code = await deploy(view.root, scenario === 'extra-args' ? ['--env', 'other'] : [], {
        log, environment: scenario === 'named-environment' ? { CLOUDFLARE_ENV: 'other' }
          : scenario === 'wrong-account' ? { CF_ACCOUNT_ID: '00000000000000000000000000000022' }
            : scenario === 'custom-api' ? { CLOUDFLARE_API_BASE_URL: 'https://untrusted.invalid' }
              : scenario === 'staging-api' ? { WRANGLER_API_ENVIRONMENT: 'staging' }
                : scenario === 'fedramp-region' ? { CLOUDFLARE_COMPLIANCE_REGION: 'fedramp_high' } : {},
        inspectSource: scenario === 'dirty-source' ? () => ({ ok: false, code: 'SOURCE_WORKTREE_DIRTY' }) : inspectSource,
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

test('deployment aborts if the source snapshot changes during remote checks', async () => {
  const view = fixture();
  try {
    let sourceChecks = 0, commands = 0;
    const code = await deploy(view.root, [], {
      environment: {}, log: { error() {} },
      inspectSource: () => (++sourceChecks === 1
        ? { ok: true, head: 'a'.repeat(40) }
        : { ok: true, head: 'b'.repeat(40) }),
      inspectEgress: async () => ({ issues: [] }),
      run(_command, args) {
        commands++;
        return args[1] === 'd1' ? success(migrations) : { status: 0 };
      },
    });
    assert.equal(code, 1);
    assert.equal(sourceChecks, 2);
    assert.equal(commands, 2, 'the Worker upload must not run after the source changed');
  } finally { view.close(); }
});

test('deployment and migrations explain hidden deployment index flags before invoking commands', async () => {
  const view = fixture();
  try {
    for (const operation of [deploy, migrateRemote]) {
      const messages = [];
      let commands = 0;
      const code = await operation(view.root, [], {
        environment: {}, log: { error(message) { messages.push(message); } },
        inspectSource: () => ({ ok: false, code: 'SOURCE_DEPLOY_INPUT_INDEX_FLAGS' }),
        run() { commands++; return { status: 0 }; },
      });
      assert.equal(code, 1);
      assert.equal(commands, 0);
      assert.match(messages.join('\n'), /assume-unchanged.*skip-worktree/);
      assert.match(messages.join('\n'), /git update-index --no-assume-unchanged -- <path>/);
      assert.match(messages.join('\n'), /git update-index --no-skip-worktree -- <path>/);
    }
  } finally { view.close(); }
});

test('passing release checks read migration state before uploading against the same fixed config', async () => {
  const view = fixture();
  try {
    const commands = [];
    const code = await deploy(view.root, [], {
      environment: {}, log: { error() {} }, inspectSource: () => ({ ok: true, head: 'a'.repeat(40) }),
      run(command, args) {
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
