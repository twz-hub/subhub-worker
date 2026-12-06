import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function createQaConfiguration(root, directory, secrets) {
  return {
    name: 'subhub-auth-viewport-qa', main: join(root, 'src/index.ts'),
    compatibility_date: '2026-11-17', compatibility_flags: ['nodejs_compat', 'global_fetch_strictly_public'],
    workers_dev: false,
    vars: { APP_VERSION: 'isolated-auth-viewport-qa', REMOTE_HTTP_ENABLED: 'false',
      SESSION_SECRET: secrets.session, SETUP_TOKEN: secrets.setup },
    assets: { binding: 'ASSETS', directory: join(directory, 'static'), run_worker_first: true, not_found_handling: 'none' },
    d1_databases: [{ binding: 'DB', database_name: 'subhub-auth-viewport-qa',
      database_id: '00000000-0000-4000-8000-000000000021', migrations_dir: join(root, 'migrations'), remote: false }],
    durable_objects: { bindings: [{ name: 'COORDINATOR', class_name: 'SubHubCoordinator' }] },
    exports: { SubHubCoordinator: { type: 'durable-object', storage: 'sqlite' } },
    observability: { enabled: false },
  };
}

export function qaEnvironment(source = process.env) {
  return {
    ...Object.fromEntries(Object.entries(source).filter(([key]) =>
      !/^(CLOUDFLARE_|CF_|WRANGLER_|DOTENV_)/i.test(key) && !/^(SESSION_SECRET|SETUP_TOKEN)$/i.test(key))),
    WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false', WRANGLER_LOG: 'error',
  };
}

export function reusableQaSpace(spaces) {
  const previous = spaces.find(space => space.name === 'SubHub repeatable authentication regression');
  if (previous && ['user', 'agentDelegatedToUser'].includes(previous.ownership)) {
    throw new Error('QA_BROWSER_USER_CONTROL');
  }
  return previous?.id;
}

export async function stopQaPreview(server, markerUrl, marker, options = {}) {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? spawnSync;
  const fetcher = options.fetcher ?? fetch;
  const pause = options.pause ?? (() => new Promise(accept => setTimeout(accept, 100)));
  let processTreeStopped = !server.pid || server.exitCode !== null;
  if (server.pid && server.exitCode === null) {
    if (platform === 'win32') {
      const result = run('taskkill.exe', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      processTreeStopped = !result.error && result.status === 0;
    }
    else server.kill('SIGTERM');
  }
  for (let attempt = 0; attempt < (options.attempts ?? 20); attempt++) {
    let markerGone = false;
    try {
      const response = await fetcher(markerUrl, { redirect: 'error', signal: AbortSignal.timeout(400) });
      markerGone = !response.ok || await response.text() !== marker;
    } catch { markerGone = true; }
    if (markerGone && (processTreeStopped || server.exitCode !== null)) return { stopped: true };
    await pause();
  }
  throw new Error('QA_PREVIEW_STOP_FAILED');
}

async function freePort() {
  const socket = createServer();
  await new Promise((accept, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', accept); });
  const port = socket.address().port;
  await new Promise((accept, reject) => socket.close(error => error ? reject(error) : accept()));
  return port;
}

function ego(script) {
  const result = spawnSync('ego-browser', ['nodejs', '-e', `await import('${pathToFileURL(script).href}')`], {
    stdio: 'inherit', windowsHide: true, timeout: 8 * 60 * 1000,
  });
  if (result.error || result.status !== 0) throw new Error('EGO_BROWSER_CHECK_FAILED');
}

export async function runQa(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node scripts/auth-viewport-qa.mjs [--output NEW_DIRECTORY]\nRequires ego-browser; creates isolated local resources, runs 60 layouts and interactions, then stops its preview.');
    return;
  }
  if (args.length && (args.length !== 2 || args[0] !== '--output' || !args[1])) throw new Error('INVALID_QA_ARGUMENTS');
  const parent = join(projectRoot, '.wrangler', 'auth-viewport-qa');
  await mkdir(parent, { recursive: true });
  let directory;
  if (args.length) {
    directory = resolve(args[1]);
    await mkdir(directory, { recursive: false });
  } else directory = await mkdtemp(join(parent, 'run-'));
  const configPath = join(directory, 'wrangler.json');
  const state = join(directory, 'state');
  const secrets = { session: randomBytes(32).toString('hex'), setup: randomBytes(32).toString('hex') };
  const environment = qaEnvironment();
  await cp(join(projectRoot, 'static'), join(directory, 'static'), { recursive: true, errorOnExist: true, force: false });
  const markerName = `qa-instance-${randomBytes(12).toString('hex')}.txt`;
  const marker = randomBytes(24).toString('hex');
  await writeFile(join(directory, 'static', markerName), marker, { flag: 'wx' });
  await writeFile(configPath, JSON.stringify(createQaConfiguration(projectRoot, directory, secrets), null, 2), { flag: 'wx' });
  const wrangler = join(projectRoot, 'node_modules/wrangler/bin/wrangler.js');
  const common = ['--config', configPath, '--persist-to', state];
  const migrated = spawnSync(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', ...common], {
    cwd: directory, env: environment, encoding: 'utf8', windowsHide: true, timeout: 60000,
  });
  await writeFile(join(directory, 'migration.log'), (migrated.stdout || '') + (migrated.stderr || ''));
  if (migrated.error || migrated.status !== 0) throw new Error('QA_LOCAL_MIGRATION_FAILED');
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, [wrangler, 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), ...common], {
    cwd: directory, env: environment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let serverLog = '';
  server.stdout.on('data', data => { serverLog = (serverLog + data).slice(-128000); });
  server.stderr.on('data', data => { serverLog = (serverLog + data).slice(-128000); });
  let spawnError;
  server.on('error', error => { spawnError = error; });
  try {
    let ready = false;
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline && !spawnError && server.exitCode === null) {
      try {
        const response = await fetch(`${origin}/${markerName}`, { redirect: 'error', signal: AbortSignal.timeout(1000) });
        ready = response.ok && await response.text() === marker;
        if (ready) break;
      } catch { /* The owned local process may still be starting. */ }
      await new Promise(accept => setTimeout(accept, 300));
    }
    if (!ready) throw new Error('QA_LOCAL_SERVER_NOT_READY');
    const browserScript = join(directory, 'browser-check.mjs');
    const options = { origin, outputDirectory: directory, setupToken: secrets.setup,
      adminPassword: randomBytes(24).toString('hex'), userPassword: randomBytes(24).toString('hex') };
    await writeFile(browserScript, `const { runAuthViewportChecks } = await import(${JSON.stringify(pathToFileURL(join(projectRoot, 'scripts/auth-viewport-check.mjs')).href)});
const { writeFile } = await import('node:fs/promises');
const { reusableQaSpace } = await import(${JSON.stringify(pathToFileURL(join(projectRoot, 'scripts/auth-viewport-qa.mjs')).href)});
const task = await taskSpace(reusableQaSpace(await listTaskSpaces()) ?? 'SubHub repeatable authentication regression');
const page = task.page('p1');
await writeFile(${JSON.stringify(join(directory, 'browser-context.json'))}, JSON.stringify({ spaceId: task.spaceId, page: page.label }));
await runAuthViewportChecks(page, ${JSON.stringify(options)});
`, { flag: 'wx' });
    console.log(`Isolated QA evidence: ${directory}`);
    ego(browserScript);
    const matrix = JSON.parse(await readFile(join(directory, 'viewport-matrix.json'), 'utf8'));
    const interactions = JSON.parse(await readFile(join(directory, 'interactions.json'), 'utf8'));
    if (matrix.total !== 60 || matrix.passed !== 60 || matrix.errors.length || interactions.errors.length) {
      throw new Error('QA_RESULT_VERIFICATION_FAILED');
    }
    const context = JSON.parse(await readFile(join(directory, 'browser-context.json'), 'utf8'));
    const finishScript = join(directory, 'browser-finish.mjs');
    await writeFile(finishScript, `const task = await taskSpace(${context.spaceId});\nawait task.finish({ keep: [] });\n`, { flag: 'wx' });
    ego(finishScript);
  } finally {
    const cleanup = await stopQaPreview(server, `${origin}/${markerName}`, marker);
    await writeFile(join(directory, 'server.log'), serverLog);
    await writeFile(join(directory, 'cleanup.json'), JSON.stringify(cleanup) + '\n');
  }
  console.log('Authentication viewport QA passed: 60/60 layouts and all interaction checks; preview stopped.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runQa().catch(error => {
    console.error(/^[A-Z_]+$/.test(error.message) ? error.message : 'QA_FAILED');
    process.exitCode = 1;
  });
}
