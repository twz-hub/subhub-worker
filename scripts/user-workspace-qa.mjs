import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createQaConfiguration, qaEnvironment, stopQaPreview } from './auth-viewport-qa.mjs';
import { assertLocalOrigin } from './auth-viewport-check.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const USER_QA_SPACE = 'SubHub user workspace QA';

export function createUserQaConfiguration(project, directory, secrets) {
  const config = createQaConfiguration(project, directory, secrets);
  config.name = 'subhub-user-workspace-qa';
  config.vars.APP_VERSION = 'isolated-user-workspace-qa';
  config.d1_databases[0].database_name = 'subhub-user-workspace-qa';
  config.d1_databases[0].database_id = '00000000-0000-4000-8000-000000000031';
  return config;
}

export function userQaBackup(at = '2026-12-12 12:00:00') {
  const countries = ['US', 'JP', 'HK'];
  const nodes = Array.from({ length: 65 }, (_, index) => {
    const country = countries[index % countries.length];
    const detail = { type: index === 64 ? 'ssr' : 'ss',
      server: `user-qa-${index}.example.invalid`, port: 443,
      cipher: index === 64 ? 'aes-128-cfb' : 'aes-128-gcm', password: 'synthetic-node-password',
      ...(index === 64 ? { protocol: 'origin', obfs: 'plain' } : {}) };
    return { id: `user-qa-${String(index).padStart(3, '0')}`,
      name: `${country} QA ${String(index).padStart(3, '0')}`,
      detail, country, status: ['alive', 'dead', 'unknown'][index % 3],
      latency_ms: index % 3 === 0 ? 15 + index : null,
      last_check: index % 3 === 2 ? null : at,
      disabled: index === 0, pinned: false, source: 'manual',
      group: `QA ${country}`, created: at, history: [] };
  });
  return { version: 3, nodes, tokens: [], subs: [],
    settings: { check_interval_min: 0, auto_backup: false, auto_sync_min: 0,
      clash_sync_min: 0, exclude_dead_in_sub: false } };
}

export function reusableUserQaSpace(spaces) {
  const previous = spaces.find(space => space.name === USER_QA_SPACE);
  if (previous && ['user', 'agentDelegatedToUser'].includes(previous.ownership)) {
    throw new Error('QA_BROWSER_USER_CONTROL');
  }
  return previous?.id;
}

export function decodeWindowsProcessOutput(value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? ''), 'utf8');
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le').replace(/^\uFEFF/, '');
  let zeroes = 0;
  for (const byte of bytes) if (byte === 0) zeroes++;
  if (bytes.length >= 2 && bytes.length % 2 === 0 && zeroes * 4 >= bytes.length) return bytes.toString('utf16le').replace(/^\uFEFF/, '');
  return bytes.toString('utf8').replace(/^\uFEFF/, '');
}

async function freePort() {
  const server = createServer();
  await new Promise((accept, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', accept); });
  const port = server.address().port;
  await new Promise((accept, reject) => server.close(error => error ? reject(error) : accept()));
  return port;
}

export async function seedUserQa(origin, setupToken, credentials) {
  origin = assertLocalOrigin(origin);
  async function call(path, body, cookie = '') {
    const response = await fetch(origin + path, { method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30000), redirect: 'error' });
    const data = await response.json();
    if (!response.ok || data.ok !== true) throw new Error('QA_SEED_' + path.split('/').at(-1).toUpperCase() + '_FAILED');
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] || '' };
  }
  const admin = await call('/api/setup', { username: credentials.adminUsername,
    password: credentials.adminPassword, setup_token: setupToken });
  if (!admin.cookie) throw new Error('QA_ADMIN_COOKIE_MISSING');
  await call('/api/settings', { check_interval_min: 0, auto_backup: false,
    auto_sync_min: 0, clash_sync_min: 0 }, admin.cookie);
  const restored = await call('/api/restore', userQaBackup(), admin.cookie);
  if (restored.data.restored_nodes !== 65) throw new Error('QA_SYNTHETIC_INVENTORY_INCOMPLETE');
  const first = await call('/api/users/create', { username: credentials.username,
    password: credentials.password, role: 'user' }, admin.cookie);
  const second = await call('/api/users/create', { username: credentials.secondUsername,
    password: credentials.password, role: 'user' }, admin.cookie);
  return { adminCookie: admin.cookie, userId: first.data.user.id, secondUserId: second.data.user.id };
}

function ego(script) {
  const result = spawnSync('ego-browser', ['nodejs', '-e', `await import('${pathToFileURL(script).href}')`], {
    windowsHide: true, stdio: 'inherit', timeout: 10 * 60 * 1000,
  });
  if (result.error || result.status !== 0) throw new Error('USER_WORKSPACE_BROWSER_CHECK_FAILED');
}

export async function stopUserPreview(value) {
  if (typeof value !== 'string' || !isAbsolute(value)) throw new Error('QA_PREVIEW_ABSOLUTE_DIRECTORY_REQUIRED');
  const [workspace, allowed, directory] = await Promise.all([realpath(root),
    realpath(join(root, '.wrangler', 'user-workspace-qa')), realpath(value)]);
  const child = relative(allowed, directory), parent = relative(workspace, allowed);
  if (!child || child === '..' || child.startsWith('..' + sep) || isAbsolute(child) ||
    parent === '..' || parent.startsWith('..' + sep) || isAbsolute(parent)) throw new Error('QA_PREVIEW_OUTSIDE_WORKSPACE');
  const contextPath = join(directory, 'preview-context.json');
  const context = JSON.parse(await readFile(contextPath, 'utf8'));
  const origin = assertLocalOrigin(context.origin);
  const markerUrl = new URL(context.markerUrl);
  if (!context.syntheticOnly || !Number.isSafeInteger(context.pid) || context.pid <= 0 ||
      markerUrl.origin !== origin || !/^\/user-qa-instance-[a-f0-9]{24}\.txt$/.test(markerUrl.pathname) ||
      markerUrl.search || markerUrl.hash || !/^[a-f0-9]{48}$/.test(context.marker) ||
      resolve(context.configPath) !== join(directory, 'wrangler.json') ||
      resolve(context.statePath) !== join(directory, 'state')) throw new Error('QA_PREVIEW_CONTEXT_INVALID');
  const response = await fetch(markerUrl, { redirect: 'error', signal: AbortSignal.timeout(2000) });
  if (!response.ok || await response.text() !== context.marker) throw new Error('QA_PREVIEW_MARKER_MISMATCH');
  let command;
  if (process.platform === 'win32') {
    const processInfo = spawnSync('powershell.exe', ['-NoProfile', '-Command',
      `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${context.pid}').CommandLine`],
    { windowsHide: true, encoding: 'buffer', timeout: 10000 });
    if (processInfo.error || processInfo.status !== 0) throw new Error('QA_PREVIEW_PROCESS_UNCONFIRMED');
    command = decodeWindowsProcessOutput(processInfo.stdout);
  } else command = (await readFile(`/proc/${context.pid}/cmdline`, 'utf8')).replaceAll('\0', ' ');
  if (!command.includes(join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')) ||
      !command.includes(context.configPath) || !command.includes(context.statePath)) throw new Error('QA_PREVIEW_PROCESS_UNCONFIRMED');
  const server = { pid: context.pid, exitCode: null,
    kill(signal) { process.kill(context.pid, signal); } };
  const cleanup = await stopQaPreview(server, markerUrl.href, context.marker, {
    fetcher: async (...args) => {
      try { process.kill(context.pid, 0); } catch { server.exitCode = 0; }
      return fetch(...args);
    },
  });
  await writeFile(join(directory, 'preview-cleanup.json'), JSON.stringify({ ...cleanup,
    stoppedAt: new Date().toISOString(), pid: context.pid }) + '\n', { flag: 'wx' });
  console.log('Synthetic user preview stopped.');
  return cleanup;
}

export async function runUserQa(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node scripts/user-workspace-qa.mjs [--preview] [--output NEW_DIRECTORY]\n       node scripts/user-workspace-qa.mjs --stop-preview ABSOLUTE_QA_DIRECTORY\nCreates synthetic local resources. Default runs Ego interaction checks and 40 layouts, then stops the preview. --preview leaves an approved demo running with context in preview-context.json.');
    return;
  }
  if (args[0] === '--stop-preview') {
    if (args.length !== 2) throw new Error('INVALID_QA_ARGUMENTS');
    return stopUserPreview(args[1]);
  }
  const preview = args[0] === '--preview';
  const rest = preview ? args.slice(1) : args;
  if (rest.length && (rest.length !== 2 || rest[0] !== '--output' || !rest[1])) throw new Error('INVALID_QA_ARGUMENTS');
  const parent = join(root, '.wrangler', 'user-workspace-qa');
  await mkdir(parent, { recursive: true });
  const directory = rest.length ? resolve(rest[1]) : await mkdtemp(join(parent, 'run-'));
  if (rest.length) await mkdir(directory, { recursive: false });
  if (preview) {
    const child = relative(await realpath(parent), await realpath(directory));
    if (!child || child === '..' || child.startsWith('..' + sep) || isAbsolute(child)) {
      throw new Error('QA_PREVIEW_OUTSIDE_WORKSPACE');
    }
  }
  const configPath = join(directory, 'wrangler.json'), statePath = join(directory, 'state');
  const secrets = { session: randomBytes(32).toString('hex'), setup: randomBytes(32).toString('hex') };
  const environment = qaEnvironment();
  await cp(join(root, 'static'), join(directory, 'static'), { recursive: true, errorOnExist: true, force: false });
  const markerName = `user-qa-instance-${randomBytes(12).toString('hex')}.txt`;
  const marker = randomBytes(24).toString('hex');
  await writeFile(join(directory, 'static', markerName), marker, { flag: 'wx' });
  await writeFile(configPath, JSON.stringify(createUserQaConfiguration(root, directory, secrets), null, 2), { flag: 'wx' });
  const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const common = ['--config', configPath, '--persist-to', statePath];
  const migration = spawnSync(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', ...common], {
    cwd: directory, env: environment, windowsHide: true, encoding: 'utf8', timeout: 60000,
  });
  await writeFile(join(directory, 'migration.log'), (migration.stdout || '') + (migration.stderr || ''));
  if (migration.error || migration.status !== 0) throw new Error('QA_LOCAL_MIGRATION_FAILED');
  const port = await freePort(), origin = `http://127.0.0.1:${port}`;
  const descriptor = openSync(join(directory, 'server.log'), 'wx');
  let server;
  try {
    server = spawn(process.execPath, [wrangler, 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), ...common], {
      cwd: directory, env: environment, detached: preview, windowsHide: true,
      stdio: ['ignore', descriptor, descriptor],
    });
  } finally { closeSync(descriptor); }
  let spawnError, keep = false;
  server.on('error', error => { spawnError = error; });
  const markerUrl = `${origin}/${markerName}`;
  try {
    let ready = false;
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline && !spawnError && server.exitCode === null) {
      try {
        const response = await fetch(markerUrl, { redirect: 'error', signal: AbortSignal.timeout(1000) });
        ready = response.ok && await response.text() === marker;
        if (ready) break;
      } catch { /* The isolated preview is still starting. */ }
      await new Promise(accept => setTimeout(accept, 250));
    }
    if (!ready) throw new Error('QA_LOCAL_SERVER_NOT_READY');
    const credentials = { adminUsername: 'user_workspace_admin', adminPassword: randomBytes(24).toString('hex'),
      username: 'workspace_demo', secondUsername: 'workspace_second', password: 'Local-demo-user-2026' };
    const seeded = await seedUserQa(origin, secrets.setup, credentials);
    if (preview) {
      const login = await fetch(origin + '/api/login', { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: credentials.username, password: credentials.password }),
        signal: AbortSignal.timeout(30000) });
      if (!login.ok) throw new Error('QA_DEMO_LOGIN_FAILED');
      const cookie = login.headers.get('set-cookie')?.split(';')[0];
      const request = await fetch(origin + '/api/my/subscription/request', { method: 'POST',
        headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ note: 'Synthetic local preview' }),
        signal: AbortSignal.timeout(30000) });
      if (!request.ok) throw new Error('QA_DEMO_REQUEST_FAILED');
      const approve = await fetch(origin + '/api/subscription-requests/review', { method: 'POST',
        headers: { 'content-type': 'application/json', cookie: seeded.adminCookie },
        body: JSON.stringify({ user_id: seeded.userId, action: 'approve', note: 'Synthetic local preview' }),
        signal: AbortSignal.timeout(30000) });
      if (!approve.ok) throw new Error('QA_DEMO_APPROVAL_FAILED');
      await writeFile(join(directory, 'preview-context.json'), JSON.stringify({ origin, pid: server.pid,
        markerUrl, marker, configPath, statePath, syntheticOnly: true,
        username: credentials.username, password: credentials.password }, null, 2) + '\n', { flag: 'wx' });
      server.unref();
      keep = true;
      console.log(`Synthetic user preview: ${origin}\nPreview context: ${join(directory, 'preview-context.json')}`);
      return { origin, directory, pid: server.pid };
    }
    const browserPath = join(directory, 'browser-check.mjs');
    const options = { origin, outputDirectory: directory, ...credentials, ...seeded };
    await writeFile(browserPath, `const { runUserWorkspaceChecks } = await import(${JSON.stringify(pathToFileURL(join(root, 'scripts', 'user-workspace-check.mjs')).href)});
const { reusableUserQaSpace, USER_QA_SPACE } = await import(${JSON.stringify(pathToFileURL(import.meta.filename).href)});
const { writeFile } = await import('node:fs/promises');
const task = await taskSpace(reusableUserQaSpace(await listTaskSpaces()) ?? USER_QA_SPACE);
const page = (await task.pages())[0] ?? await task.newPage();
await writeFile(${JSON.stringify(join(directory, 'browser-context.json'))}, JSON.stringify({ spaceId: task.spaceId, page: page.label }));
await runUserWorkspaceChecks(page, ${JSON.stringify(options)});
`, { flag: 'wx' });
    console.log(`Isolated user QA evidence: ${directory}`);
    ego(browserPath);
    const result = JSON.parse(await readFile(join(directory, 'user-workspace-result.json'), 'utf8'));
    if (result.layouts.total !== 40 || result.layouts.passed !== 40 || result.errors.length) {
      throw new Error('USER_WORKSPACE_RESULT_VERIFICATION_FAILED');
    }
    const context = JSON.parse(await readFile(join(directory, 'browser-context.json'), 'utf8'));
    const finishPath = join(directory, 'browser-finish.mjs');
    await writeFile(finishPath, `const task = await taskSpace(${context.spaceId});\nawait task.finish({ keep: [] });\n`, { flag: 'wx' });
    ego(finishPath);
  } finally {
    if (!keep) {
      const cleanup = await stopQaPreview(server, markerUrl, marker);
      await writeFile(join(directory, 'cleanup.json'), JSON.stringify(cleanup) + '\n');
    }
  }
  console.log('User workspace QA passed: interactions and 40/40 layouts; preview stopped.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runUserQa().catch(error => {
    console.error(/^[A-Z_]+$/.test(error.message) ? error.message : 'USER_WORKSPACE_QA_FAILED');
    process.exitCode = 1;
  });
}
