import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { parseJsonc } from './deploy-readiness.mjs';

const SOURCE_DIRECTORIES = ['src', 'static', 'migrations', 'scripts', 'tests', 'qa'];
// Tests read documentation and the verify workflow; copy them when present so
// isolated runs (e.g. the alt-mirror CI) do not fail with ENOENT.
const OPTIONAL_DIRECTORIES = ['docs'];
const OPTIONAL_FILES = ['.github/workflows/verify.yml'];
const ROOT_FILES = ['package.json', 'package-lock.json', 'tsconfig.json', 'README.md'];
const CONFIG_KEYS = new Set(['$schema', 'name', 'account_id', 'main', 'compatibility_date', 'compatibility_flags',
  'workers_dev', 'routes', 'dev', 'vars', 'assets', 'd1_databases', 'durable_objects', 'exports', 'triggers', 'observability']);
const FAILURE_LOG_CHAR_LIMIT = 12_000;
const FAILURE_LOG_LINE_LIMIT = 80;
const SENSITIVE_LOG_KEY = /secret|token|password|api[_-]?key|private[_-]?key|^(?:proxy[-_])?authorization$|^(?:set[-_])?cookie$/i;
const JSON_LOG_STRING = String.raw`"(?:\\[\s\S]|[^"\\])*"`;
const JSON_LOG_FIELD = new RegExp(`(${JSON_LOG_STRING})(\\s*:\\s*)(${JSON_LOG_STRING}|\\[\\s*(?:${JSON_LOG_STRING}(?:\\s*,\\s*${JSON_LOG_STRING})*)?\\s*\\])`, 'g');
const SAFE_ENV_KEYS = new Set(['path', 'pathext', 'systemroot', 'windir', 'comspec', 'systemdrive',
  'os', 'processor_architecture', 'processor_identifier', 'number_of_processors',
  'programfiles', 'programfiles(x86)', 'programdata', 'lang', 'lc_all', 'term', 'no_color', 'force_color']);

function requireCondition(condition, code) {
  if (!condition) throw new Error(code);
}

function failureLogTail(path) {
  const contents = readFileSync(path, 'utf8');
  // Redact whole values before truncating so a long header cannot lose its key
  // at the output boundary. JSON arrays cover multi-value Set-Cookie logs.
  const sanitized = stripVTControlCharacters(contents)
    .replace(JSON_LOG_FIELD, (field, key, separator) => {
      try { return SENSITIVE_LOG_KEY.test(JSON.parse(key)) ? `${key}${separator}"[REDACTED]"` : field; }
      catch { return field; }
    })
    .replace(/\b((?:(?:PROXY[-_])?AUTHORIZATION|(?:SET[-_])?COOKIE)[ \t]*[:=][ \t]*)[^\r\n]*/gi,
      '$1[REDACTED]')
    .replace(/\b([A-Z0-9_.-]*(?:SECRET|TOKEN|PASSWORD|API[_-]?KEY|PRIVATE[_-]?KEY)[A-Z0-9_.-]*[ \t]*[:=][ \t]*)[^\r\n]*/gi,
      '$1[REDACTED]');
  const lines = sanitized.split(/\r?\n/);
  const tail = lines.slice(-FAILURE_LOG_LINE_LIMIT).join('\n');
  const truncated = lines.length > FAILURE_LOG_LINE_LIMIT || tail.length > FAILURE_LOG_CHAR_LIMIT;
  return `${truncated ? '[Earlier verification output truncated]\n' : ''}${tail.slice(-FAILURE_LOG_CHAR_LIMIT).trim()}`;
}

function inputFile(path) {
  try { requireCondition(lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink(), 'MISSING_VERIFICATION_INPUT'); }
  catch { throw new Error('MISSING_VERIFICATION_INPUT'); }
}

function sourcePath(value, prefix) {
  if (typeof value !== 'string' || value.includes('\\') || isAbsolute(value)) return false;
  const path = value.replace(/^\.\//, '');
  return path.startsWith(`${prefix}/`) && !path.split('/').some(part => !part || part.startsWith('.'));
}

function syntheticConfig(original) {
  requireCondition(original && typeof original === 'object' && !Array.isArray(original) &&
    Object.keys(original).every(key => CONFIG_KEYS.has(key)) &&
    (original.vars?.REMOTE_HTTP_ENABLED === undefined || original.vars.REMOTE_HTTP_ENABLED === 'false') &&
    !Object.keys(original.vars ?? {}).some(key => /SECRET|TOKEN|PASSWORD|API_KEY/i.test(key)) &&
    sourcePath(original.main, 'src') &&
    (original.assets?.directory === './static' || original.assets?.directory === 'static') &&
    Array.isArray(original.d1_databases) && original.d1_databases.length === 1 &&
    original.d1_databases[0].binding === 'DB' && original.d1_databases[0].migrations_dir === 'migrations',
  'UNSAFE_VERIFICATION_CONFIG');
  const config = structuredClone(original);
  config.name = 'subhub-local-verification';
  config.account_id = '00000000000000000000000000000001';
  config.workers_dev = false;
  delete config.routes;
  config.d1_databases = [{ ...config.d1_databases[0], database_name: 'subhub-local-verification',
    database_id: '00000000-0000-4000-8000-000000000001', remote: false }];
  if (config.d1_databases[0].preview_database_id !== undefined) {
    config.d1_databases[0].preview_database_id = '00000000-0000-4000-8000-000000000001';
  }
  return config;
}

function excluded(name) {
  const lower = name.toLowerCase();
  return name.startsWith('.') || ['node_modules', 'backups', 'backup-data', 'credentials', 'secrets'].includes(lower) ||
    /^(?:secrets?|credentials?)(?:[._-].*)?\.(?:json|toml|ya?ml|txt)$/.test(lower) ||
    /\.(?:pem|key|pfx|p12|sqlite\d?|db(?:-shm|-wal)?|log|bak|backup|zip|gz)$/.test(lower);
}

function copyDirectory(source, destination, prefix, copiedFiles) {
  const stat = lstatSync(source);
  requireCondition(stat.isDirectory() && !stat.isSymbolicLink(), 'MISSING_VERIFICATION_INPUT');
  mkdirSync(destination, { recursive: true });
  for (const name of readdirSync(source).sort()) {
    if (excluded(name)) continue;
    const from = join(source, name), to = join(destination, name);
    const entry = lstatSync(from);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) copyDirectory(from, to, `${prefix}/${name}`, copiedFiles);
    else if (entry.isFile()) {
      copyFileSync(from, to);
      copiedFiles.push(`${prefix}/${name}`);
    }
  }
}

function outputParent(root) {
  let path = root;
  for (const name of ['.wrangler', 'local-verification']) {
    path = join(path, name);
    try {
      const stat = lstatSync(path);
      requireCondition(stat.isDirectory() && !stat.isSymbolicLink(), 'UNSAFE_VERIFICATION_OUTPUT');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      mkdirSync(path);
    }
  }
  return path;
}

function childEnvironment(runDirectory, inherited) {
  const env = Object.fromEntries(Object.entries(inherited)
    .filter(([key, value]) => SAFE_ENV_KEYS.has(key.toLowerCase()) && typeof value === 'string'));
  const home = join(runDirectory, 'isolated-home');
  let temp = join(runDirectory, 'temp');
  // This Windows Node build silently fails rmSync on Unicode paths. Keep test
  // fixtures in their own ASCII OS-temp directory while retaining source/logs.
  if (process.platform === 'win32' && /[^\x00-\x7f]/.test(temp)) {
    requireCondition(/^[\x00-\x7f]+$/.test(tmpdir()), 'ASCII_TEMP_DIRECTORY_REQUIRED');
    temp = mkdtempSync(join(tmpdir(), 'subhub-verification-temp-'));
  }
  const paths = {
    HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'), XDG_CONFIG_HOME: join(home, '.config'),
    TEMP: temp, TMP: temp, NPM_CONFIG_CACHE: join(runDirectory, 'npm-cache'),
    NPM_CONFIG_PREFIX: join(runDirectory, 'npm-prefix'),
  };
  for (const path of Object.values(paths)) mkdirSync(path, { recursive: true });
  Object.assign(env, paths, {
    CI: 'true', WRANGLER_SEND_METRICS: 'false', WRANGLER_SEND_ERROR_REPORTS: 'false',
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false', CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false',
    CLOUDFLARE_API_BASE_URL: 'http://127.0.0.1:9/client/v4',
    WRANGLER_LOG_SANITIZE: 'true', WRANGLER_LOG_PATH: join(runDirectory, 'wrangler.log'),
    NPM_CONFIG_USERCONFIG: join(runDirectory, 'npm-user.config'),
    NPM_CONFIG_GLOBALCONFIG: join(runDirectory, 'npm-global.config'),
  });
  writeFileSync(env.NPM_CONFIG_USERCONFIG, 'registry=https://registry.npmjs.org/\naudit=true\nfund=false\n', { flag: 'wx' });
  writeFileSync(env.NPM_CONFIG_GLOBALCONFIG, '# Isolated global npm config.\n', { flag: 'wx' });
  return env;
}

export function prepareVerification(projectRoot = process.cwd(), options = {}) {
  const root = realpathSync(resolve(projectRoot));
  const configPath = join(root, 'wrangler.jsonc');
  inputFile(configPath);
  let original;
  try { original = parseJsonc(readFileSync(configPath, 'utf8')); }
  catch { throw new Error('UNSAFE_VERIFICATION_CONFIG'); }
  const config = syntheticConfig(original);
  for (const name of ROOT_FILES) inputFile(join(root, name));
  for (const name of SOURCE_DIRECTORIES) {
    const stat = lstatSync(join(root, name));
    requireCondition(stat.isDirectory() && !stat.isSymbolicLink(), 'MISSING_VERIFICATION_INPUT');
  }
  const modules = join(root, 'node_modules');
  requireCondition(lstatSync(realpathSync(modules)).isDirectory(), 'MISSING_LOCAL_DEPENDENCIES');
  const runDirectory = mkdtempSync(join(outputParent(root), 'run-'));
  requireCondition(!relative(root, runDirectory).startsWith(`..${sep}`), 'UNSAFE_VERIFICATION_OUTPUT');
  const copiedFiles = [];
  for (const name of SOURCE_DIRECTORIES) copyDirectory(join(root, name), join(runDirectory, name), name, copiedFiles);
  for (const name of OPTIONAL_DIRECTORIES) {
    try {
      const stat = lstatSync(join(root, name));
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        copyDirectory(join(root, name), join(runDirectory, name), name, copiedFiles);
      }
    } catch { /* optional input absent */ }
  }
  for (const name of OPTIONAL_FILES) {
    try {
      const from = join(root, ...name.split('/'));
      if (lstatSync(from).isFile() && !lstatSync(from).isSymbolicLink()) {
        const to = join(runDirectory, ...name.split('/'));
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to);
        copiedFiles.push(name);
      }
    } catch { /* optional input absent */ }
  }
  for (const name of ROOT_FILES) {
    copyFileSync(join(root, name), join(runDirectory, name));
    copiedFiles.push(name);
  }
  writeFileSync(join(runDirectory, 'wrangler.jsonc'), `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx' });
  copiedFiles.push('wrangler.jsonc (synthetic deployment identifiers)');
  writeFileSync(join(runDirectory, '.dev.vars.production'),
    `SESSION_SECRET=${randomBytes(32).toString('hex')}\nSETUP_TOKEN=${randomBytes(32).toString('hex')}\n`, { flag: 'wx', mode: 0o600 });
  symlinkSync(realpathSync(modules), join(runDirectory, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const environment = childEnvironment(runDirectory, options.environment ?? process.env);
  return { runDirectory, copiedFiles: copiedFiles.sort(), environment };
}

export function runVerification(projectRoot = process.cwd(), options = {}) {
  const prepared = prepareVerification(projectRoot, options);
  const { runDirectory } = prepared;
  const logPath = join(runDirectory, 'deploy-check.log');
  const evidencePath = join(runDirectory, 'verification-result.json');
  const log = options.log ?? console;
  log.log(`Isolated verification started; log: ${logPath}`);
  const startedAt = new Date().toISOString();
  const descriptor = openSync(logPath, 'wx', 0o600);
  let result;
  try {
    result = (options.run ?? spawnSync)(process.execPath, [join(runDirectory, 'scripts', 'predeploy-check.mjs')], {
      cwd: runDirectory, env: prepared.environment, stdio: ['ignore', descriptor, descriptor],
      windowsHide: true, timeout: 15 * 60 * 1000,
    });
  } finally { closeSync(descriptor); }
  const exitCode = Number.isInteger(result.status) && result.status >= 0 ? result.status : 1;
  const evidence = {
    startedAt, finishedAt: new Date().toISOString(), passed: !result.error && exitCode === 0,
    exitCode: result.error ? exitCode || 1 : exitCode, signal: result.signal ?? null,
    runDirectory, logPath, evidencePath, temporaryDirectory: prepared.environment.TEMP,
    copiedFiles: prepared.copiedFiles,
    scope: 'Local source-copy gate including npm audit and Wrangler dry-run; synthetic secrets and identifiers; no deployment or remote D1 operation.',
    isolation: { sharedDependencies: true, productionDotenvCopied: false, cloudflareApi: 'loopback',
      inheritedCredentials: false, externalNetwork: 'npm audit registry access remains enabled' },
  };
  writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  log.log(JSON.stringify(evidence));
  if (!evidence.passed) {
    let details;
    try { details = failureLogTail(logPath); }
    catch { details = 'Unable to read the isolated verification log.'; }
    log.log(`Isolated verification failed; bounded log tail follows:\n${details || '(log was empty)'}`);
  }
  return evidence;
}

export function main(args = process.argv.slice(2)) {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log('Usage: node scripts/verify-isolated.mjs [--project-root PATH]\nRuns the unchanged deploy:check gate in a fresh local source copy. npm audit uses the network.');
    return 0;
  }
  requireCondition(args.length === 0 || args.length === 2 && args[0] === '--project-root' &&
    typeof args[1] === 'string' && !args[1].startsWith('--'), 'INVALID_VERIFICATION_ARGUMENT');
  return runVerification(args[1] ?? process.cwd()).exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode = main(); }
  catch (error) {
    console.error(/^[A-Z][A-Z0-9_]+$/.test(error?.message ?? '') ? error.message : 'ISOLATED_VERIFICATION_FAILED');
    process.exitCode = 1;
  }
}
