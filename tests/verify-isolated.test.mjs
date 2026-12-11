import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { prepareVerification, runVerification } from '../scripts/verify-isolated.mjs';

const script = fileURLToPath(new URL('../scripts/verify-isolated.mjs', import.meta.url));
const sourceConfig = {
  name: 'synthetic-original', account_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  main: 'src/index.ts', compatibility_date: '2026-11-17',
  compatibility_flags: ['nodejs_compat', 'global_fetch_strictly_public'],
  workers_dev: true, routes: [{ pattern: 'never-request.example.invalid', custom_domain: true }],
  vars: { APP_VERSION: 'synthetic', REMOTE_HTTP_ENABLED: 'false' },
  assets: { binding: 'ASSETS', directory: './static', run_worker_first: true },
  d1_databases: [{ binding: 'DB', database_name: 'original', database_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', migrations_dir: 'migrations' }],
  durable_objects: { bindings: [{ name: 'COORDINATOR', class_name: 'SubHubCoordinator' }] },
  exports: { SubHubCoordinator: { type: 'durable-object', storage: 'sqlite' } },
  triggers: { crons: ['0 * * * *'] }, observability: { enabled: false },
};

function fixture(t, { unicode = false } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'subhub-verify-isolated-'));
  const root = unicode ? join(base, 'source-\u8282\u70b9') : base;
  mkdirSync(root, { recursive: true });
  const files = {
    'src/index.ts': 'export default {};', 'src/coordinator.ts': 'export class SubHubCoordinator {}',
    'static/index.html': '<title>Synthetic</title>', 'migrations/0001_initial.sql': '-- synthetic',
    'scripts/predeploy-check.mjs': 'console.log("SYNTHETIC_GATE_EXECUTED");',
    'tests/synthetic.test.mjs': '// synthetic test', 'qa/local/worker.ts': 'export {};',
    'package.json': '{"name":"synthetic","private":true}', 'package-lock.json': '{"lockfileVersion":3}',
    'tsconfig.json': '{}', 'README.md': 'Synthetic docs required by documentation tests',
    'wrangler.jsonc': JSON.stringify(sourceConfig),
    '.dev.vars.production': 'SESSION_SECRET=NEVER_COPY_OR_LOG_OR_READ_THIS_PRIVATE_MARKER',
    'src/.env': 'NEVER_COPY_NESTED_PRIVATE_MARKER',
    'scripts/.dev.vars.production': 'NEVER_COPY_SCRIPT_PRIVATE_MARKER',
    'qa/private.pem': 'NEVER_COPY_KEY_MARKER',
    'qa/secrets.json': '{"private":"NEVER_COPY_SECRET_MARKER"}',
    'qa/.wrangler/local.db': 'NEVER_COPY_DATABASE_MARKER',
    '.wrangler/existing-state.txt': 'KEEP_EXISTING_STATE',
  };
  for (const [name, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), contents);
  }
  mkdirSync(join(root, 'node_modules'));
  writeFileSync(join(root, 'node_modules', 'dependency-marker'), 'BORROW_LOCAL_DEPS_ONLY');
  t.after(() => {
    assert.equal(dirname(base), tmpdir());
    assert.match(basename(base), /^subhub-verify-isolated-/);
    rmSync(base, { recursive: true, force: true });
  });
  return { root, files };
}

test('isolation copies only allowed source, uses synthetic config and leaves original state untouched', t => {
  const view = fixture(t);
  const prepared = prepareVerification(view.root, { environment: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });
  assert.match(relative(view.root, prepared.runDirectory).replaceAll('\\', '/'), /^\.wrangler\/local-verification\/run-/);
  const config = JSON.parse(readFileSync(join(prepared.runDirectory, 'wrangler.jsonc'), 'utf8'));
  assert.notEqual(config.name, sourceConfig.name);
  assert.notEqual(config.account_id, sourceConfig.account_id);
  assert.notEqual(config.d1_databases[0].database_id, sourceConfig.d1_databases[0].database_id);
  assert.equal(config.workers_dev, false);
  assert.equal(config.routes, undefined);
  assert.equal(config.vars.REMOTE_HTTP_ENABLED, 'false');
  assert.equal(readFileSync(join(prepared.runDirectory, 'README.md'), 'utf8'), view.files['README.md']);
  assert.equal(readFileSync(join(prepared.runDirectory, 'node_modules', 'dependency-marker'), 'utf8'), 'BORROW_LOCAL_DEPS_ONLY');
  const copied = JSON.stringify(prepared.copiedFiles);
  assert.equal(copied.includes('.env'), false);
  assert.equal(copied.includes('.dev.vars'), false);
  assert.equal(copied.includes('private.pem'), false);
  assert.equal(copied.includes('secrets.json'), false);
  assert.equal(copied.includes('.wrangler'), false);
  assert.equal(JSON.stringify(prepared).includes('NEVER_COPY'), false);
  const secrets = readFileSync(join(prepared.runDirectory, '.dev.vars.production'), 'utf8');
  const pairs = Object.fromEntries(secrets.trim().split('\n').map(line => line.split('=')));
  assert.match(pairs.SESSION_SECRET, /^[a-f0-9]{64}$/);
  assert.match(pairs.SETUP_TOKEN, /^[a-f0-9]{64}$/);
  assert.notEqual(pairs.SESSION_SECRET, pairs.SETUP_TOKEN);
  assert.equal(readFileSync(join(view.root, '.dev.vars.production'), 'utf8'), view.files['.dev.vars.production']);
  assert.equal(readFileSync(join(view.root, 'wrangler.jsonc'), 'utf8'), view.files['wrangler.jsonc']);
  assert.equal(readFileSync(join(view.root, '.wrangler', 'existing-state.txt'), 'utf8'), 'KEEP_EXISTING_STATE');
  const second = prepareVerification(view.root);
  assert.notEqual(second.runDirectory, prepared.runDirectory);
  assert.notEqual(readFileSync(join(second.runDirectory, '.dev.vars.production'), 'utf8'), secrets);
});

test('child environment excludes credentials and dotenv injection and isolates npm and Wrangler homes', t => {
  const view = fixture(t);
  const prepared = prepareVerification(view.root, { environment: {
    PATH: 'synthetic-path', SystemRoot: 'synthetic-system',
    CLOUDFLARE_API_TOKEN: 'NEVER_INHERIT', CF_API_KEY: 'NEVER_INHERIT',
    CLOUDFLARE_ACCOUNT_ID: 'NEVER_INHERIT', CLOUDFLARE_GATEWAY_API_TOKEN: 'NEVER_INHERIT',
    SESSION_SECRET: 'NEVER_INHERIT', SETUP_TOKEN: 'NEVER_INHERIT',
    NODE_OPTIONS: '--env-file=.dev.vars.production', NPM_TOKEN: 'NEVER_INHERIT',
    NPM_CONFIG_USERCONFIG: 'private-user-config', NPM_CONFIG_GLOBALCONFIG: 'private-global-config',
    HOME: 'private-home', USERPROFILE: 'private-profile', APPDATA: 'private-appdata',
  } });
  const env = prepared.environment;
  assert.equal(env.PATH, 'synthetic-path');
  assert.equal(env.SystemRoot, 'synthetic-system');
  assert.equal(JSON.stringify(env).includes('NEVER_INHERIT'), false);
  assert.equal(JSON.stringify(env).includes('private-'), false);
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.CLOUDFLARE_API_BASE_URL, 'http://127.0.0.1:9/client/v4');
  assert.equal(env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV, 'false');
  assert.equal(env.WRANGLER_SEND_METRICS, 'false');
  assert.equal(env.WRANGLER_SEND_ERROR_REPORTS, 'false');
  assert.notEqual(env.NPM_CONFIG_USERCONFIG, env.NPM_CONFIG_GLOBALCONFIG);
  for (const path of [env.HOME, env.USERPROFILE, env.APPDATA, env.LOCALAPPDATA, env.XDG_CONFIG_HOME,
    env.NPM_CONFIG_USERCONFIG, env.NPM_CONFIG_GLOBALCONFIG]) {
    assert.equal(relative(prepared.runDirectory, path).startsWith('..'), false);
  }
});

test('Windows Unicode checkout uses a fresh ASCII temporary directory where deletion really works',
  { skip: process.platform !== 'win32' }, t => {
    const view = fixture(t, { unicode: true });
    const prepared = prepareVerification(view.root);
    const temporary = prepared.environment.TEMP;
    assert.equal(temporary, prepared.environment.TMP);
    assert.match(temporary, /^[\x00-\x7f]+$/);
    assert.equal(relative(prepared.runDirectory, temporary).startsWith('..'), true);
    t.after(() => {
      assert.equal(dirname(temporary), tmpdir());
      assert.match(basename(temporary), /^subhub-verification-temp-/);
      rmSync(temporary, { recursive: true, force: true });
    });
    const probe = join(temporary, 'synthetic-delete-probe.txt');
    writeFileSync(probe, 'synthetic');
    rmSync(probe);
    assert.throws(() => readFileSync(probe), { code: 'ENOENT' });
  });

test('enabled remote HTTP, external source paths, missing inputs and symlinked output roots fail closed', t => {
  const view = fixture(t);
  for (const config of [
    { ...sourceConfig, vars: { REMOTE_HTTP_ENABLED: 'true' } },
    { ...sourceConfig, main: '../outside.ts' },
    { ...sourceConfig, assets: { ...sourceConfig.assets, directory: '../outside' } },
    { ...sourceConfig, services: [{ binding: 'REMOTE', service: 'other' }] },
  ]) {
    writeFileSync(join(view.root, 'wrangler.jsonc'), JSON.stringify(config));
    assert.throws(() => prepareVerification(view.root), /UNSAFE_VERIFICATION_CONFIG/);
  }
  writeFileSync(join(view.root, 'wrangler.jsonc'), view.files['wrangler.jsonc']);
  rmSync(join(view.root, 'README.md'));
  assert.throws(() => prepareVerification(view.root), /MISSING_VERIFICATION_INPUT/);
  writeFileSync(join(view.root, 'README.md'), view.files['README.md']);
  const target = join(view.root, 'other-output');
  mkdirSync(target);
  symlinkSync(target, join(view.root, '.wrangler', 'local-verification'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => prepareVerification(view.root), /UNSAFE_VERIFICATION_OUTPUT/);
  assert.equal(readdirSync(target).length, 0);
});

test('nested source symlinks are skipped instead of following them into unrelated data', t => {
  const view = fixture(t);
  const target = join(view.root, 'unrelated');
  mkdirSync(target);
  writeFileSync(join(target, 'private.json'), 'NEVER_COPY_LINK_TARGET');
  symlinkSync(target, join(view.root, 'qa', 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const prepared = prepareVerification(view.root);
  assert.equal(prepared.copiedFiles.some(path => path.startsWith('qa/linked')), false);
});

test('runner executes the unchanged gate in the copy and preserves its failure status and evidence', t => {
  const view = fixture(t);
  const childOutput = [
    'X'.repeat(20000),
    'Authorization: Bearer ' + 'synthetic-boundary-secret-marker'.repeat(600),
    'SESSION_SECRET=synthetic-secret-marker',
    'Authorization: Bearer synthetic-bearer-marker',
    'Authorization: Basic synthetic-basic-marker',
    'Proxy-Authorization: Basic synthetic-proxy-marker',
    '\u001b[32mAuthor\u001b[0mization: Bearer synthetic-ansi-marker',
    'Cookie: sid=synthetic-cookie-first; refresh=synthetic-cookie-second with spaces',
    'Set-Cookie: sid=synthetic-set-cookie-first; Path=/, refresh=synthetic-set-cookie-second; Path=/',
    JSON.stringify({ authorization: 'Bearer synthetic-json-auth-marker', detail: 'SYNTHETIC_JSON_DIAGNOSTIC' }),
    JSON.stringify({ cookie: 'sid=synthetic-json-cookie-first; refresh=synthetic-json-cookie-second', detail: 'SYNTHETIC_COOKIE_DIAGNOSTIC' }),
    JSON.stringify({ 'set-cookie': ['sid=synthetic-json-set-cookie-first', 'refresh=synthetic-json-set-cookie-second'], detail: 'SYNTHETIC_ARRAY_DIAGNOSTIC' }),
    JSON.stringify({ headers: { Authorization: 'Basic synthetic-nested-json-auth-marker' }, detail: 'SYNTHETIC_NESTED_DIAGNOSTIC' }),
    JSON.stringify({ authorization: 'Bearer synthetic-escaped-json-marker" escaped value', detail: 'SYNTHETIC_ESCAPED_DIAGNOSTIC' }),
    String.raw`{"authoriz\u0061tion":"Bearer synthetic-unicode-key-marker","detail":"SYNTHETIC_KEY_DIAGNOSTIC"}`,
    JSON.stringify({ 'set-cookie': ['sid=synthetic-multiline-cookie-first', 'refresh=synthetic-multiline-cookie-second'] }, null, 2),
    'SYNTHETIC_EXPECTED_FAILURE',
  ].join('\n');
  writeFileSync(join(view.root, 'scripts', 'predeploy-check.mjs'),
    `console.log(${JSON.stringify(childOutput)}); process.exitCode = 7;`);
  const output = [];
  const result = runVerification(view.root, { environment: process.env, log: { log(message) { output.push(message); } } });
  assert.equal(result.exitCode, 7);
  assert.equal(result.passed, false);
  assert.match(readFileSync(result.logPath, 'utf8'), /SYNTHETIC_EXPECTED_FAILURE/);
  const failureDetails = output.find(message => message.startsWith('Isolated verification failed;'));
  assert.match(failureDetails, /SYNTHETIC_EXPECTED_FAILURE/);
  assert.match(failureDetails, /SESSION_SECRET=\[REDACTED\]/);
  assert.doesNotMatch(failureDetails, /synthetic-(?:secret|bearer|basic|proxy|ansi|cookie|set-cookie|json|nested|escaped|unicode|multiline|boundary)/);
  for (const kind of ['JSON', 'COOKIE', 'ARRAY', 'NESTED', 'ESCAPED', 'KEY']) {
    assert.match(failureDetails, new RegExp(`SYNTHETIC_${kind}_DIAGNOSTIC`));
  }
  assert.match(failureDetails, /\[Earlier verification output truncated\]/);
  assert.ok(failureDetails.length <= 12_100);
  const evidence = JSON.parse(readFileSync(result.evidencePath, 'utf8'));
  assert.equal(evidence.exitCode, 7);
  assert.equal(evidence.passed, false);
  assert.equal(evidence.scope.includes('npm audit'), true);
  assert.equal(readFileSync(join(view.root, '.dev.vars.production'), 'utf8'), view.files['.dev.vars.production']);
});

test('CLI help is read only and a synthetic successful gate produces separate result artifacts', t => {
  const view = fixture(t);
  const invoke = args => spawnSync(process.execPath, [script, ...args], {
    cwd: view.root, encoding: 'utf8', windowsHide: true,
  });
  const help = invoke(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--project-root/);
  assert.equal(readdirSync(join(view.root, '.wrangler')).length, 1);
  const run = invoke([]);
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout.trim().split('\n').at(-1));
  assert.equal(result.passed, true);
  assert.match(readFileSync(result.logPath, 'utf8'), /SYNTHETIC_GATE_EXECUTED/);
  assert.equal(invoke(['--skip-audit']).status, 1);
});
