import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT_FILES = ['wrangler.jsonc', 'package.json', 'package-lock.json', 'tsconfig.json'];
const DIRECTORIES = ['src', 'static', 'migrations'];
const SOURCE_PATHS = [...ROOT_FILES, ...DIRECTORIES.map(name => `${name}/`)];
const COMMIT = /^[0-9a-f]{40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;

function requireCondition(condition, code) {
  if (!condition) throw new Error(code);
}

function validTimestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return false;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth && hour <= 23 && minute <= 59 && second <= 59;
}

function git(root, args, { binary = false, allowNonzero = false } = {}) {
  const result = spawnSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', ...args], {
    cwd: root, encoding: binary ? undefined : 'utf8', maxBuffer: 64 * 1024 * 1024,
    timeout: 30_000, windowsHide: true,
  });
  requireCondition(!result.error && (allowNonzero || result.status === 0), 'SOURCE_GIT_COMMAND_FAILED');
  return allowNonzero ? result : result.stdout;
}

function allowedPath(path) {
  if (typeof path !== 'string' || path.length > 512 || path.includes('\\') || path.includes(':') || path.includes('\0')) return false;
  const segments = path.split('/');
  if (segments.some(segment => !segment || segment.startsWith('.') || /[\x00-\x1f]/.test(segment))) return false;
  return ROOT_FILES.includes(path) || segments.length >= 2 && DIRECTORIES.includes(segments[0]);
}

function validateMetadata(metadata, code = 'INVALID_RELEASE_METADATA') {
  requireCondition(metadata && /^[a-z0-9][a-z0-9-]{0,62}$/.test(metadata.worker ?? '') &&
    UUID.test(metadata.version ?? '') && UUID.test(metadata.previousVersion ?? '') &&
    metadata.version !== metadata.previousVersion && validTimestamp(metadata.deployedAt) && typeof metadata.evidence === 'string' &&
    metadata.evidence.trim().length > 0 && metadata.evidence.length <= 512 &&
    !/[\x00-\x1f\x7f]/.test(metadata.evidence), code);
}

function sourceEntries(root, commit) {
  const listing = git(root, ['ls-tree', '-r', '-z', commit, '--', ...SOURCE_PATHS]);
  const paths = listing.split('\0').filter(Boolean).map(entry => {
    const match = /^(100644|100755) blob [0-9a-f]{40}\t(.+)$/.exec(entry);
    requireCondition(match && allowedPath(match[2]), 'UNSUPPORTED_SOURCE_ENTRY');
    return match[2];
  }).sort();
  requireCondition(ROOT_FILES.every(path => paths.includes(path)) &&
    DIRECTORIES.every(name => paths.some(path => path.startsWith(`${name}/`))), 'INCOMPLETE_SOURCE_SNAPSHOT');
  return paths;
}

function sourceFiles(root, commit, paths = sourceEntries(root, commit)) {
  return paths.map(path => {
    // Reading Git objects avoids dotenv files, working tree symlinks and filters.
    const bytes = git(root, ['show', `${commit}:${path}`], { binary: true });
    return { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
}

function ordinarySourceTree(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return false;
  if (stat.isFile()) return true;
  return stat.isDirectory() && readdirSync(path).every(name => ordinarySourceTree(resolve(path, name)));
}

function currentSourceMatches(root, commit) {
  // Git omits ignored files and can hide replaced paths via index flags. Check
  // only deployment inputs, using metadata without following links or reading them.
  try {
    if (!ROOT_FILES.every(path => lstatSync(resolve(root, path)).isFile()) ||
        !DIRECTORIES.every(path => lstatSync(resolve(root, path)).isDirectory()) ||
        ![...ROOT_FILES, ...DIRECTORIES].every(path => ordinarySourceTree(resolve(root, path)))) return false;
  } catch { return false; }
  const ignored = git(root, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', ...SOURCE_PATHS]);
  if (ignored.length > 0) return false;
  const status = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...SOURCE_PATHS]);
  if (status.length > 0) return false;
  const tracked = git(root, ['ls-files', '-v', '-z', '--cached', '--', ...SOURCE_PATHS]);
  if (tracked.split('\0').some(entry => /^[a-zS] /.test(entry))) return false;
  const diff = git(root, ['diff', '--quiet', '--no-ext-diff', '--no-textconv', commit, 'HEAD', '--', ...SOURCE_PATHS], { allowNonzero: true });
  requireCondition(diff.status === 0 || diff.status === 1, 'SOURCE_GIT_COMMAND_FAILED');
  return diff.status === 0;
}

export function createReleaseRecord(projectRoot, metadata, options = {}) {
  const root = resolve(projectRoot);
  validateMetadata(metadata);
  const head = git(root, ['rev-parse', '--verify', 'HEAD']).trim();
  const commit = options.commit ?? head;
  requireCondition(typeof commit === 'string' && COMMIT.test(commit), 'INVALID_SOURCE_COMMIT');
  git(root, ['cat-file', '-e', `${commit}^{commit}`]);
  const paths = sourceEntries(root, commit);
  const matches = currentSourceMatches(root, commit);
  requireCondition(options.commit !== undefined || matches, 'SOURCE_WORKTREE_DIRTY');
  const files = sourceFiles(root, commit, paths);
  requireCondition(git(root, ['rev-parse', '--verify', 'HEAD']).trim() === head && currentSourceMatches(root, commit) === matches,
    'SOURCE_CHANGED_DURING_CAPTURE');
  return {
    schemaVersion: 1, recordedAt: new Date().toISOString(),
    source: { kind: 'git-commit', commit, clean: true, byteEncoding: 'git-blob' },
    workingTreeMatchesSource: matches,
    deployment: {
      worker: metadata.worker, version: metadata.version, previousVersion: metadata.previousVersion,
      deployedAt: metadata.deployedAt,
      evidence: { kind: 'operator-supplied', reference: metadata.evidence },
      remoteVerification: 'not-performed-by-this-tool',
    },
    files,
  };
}

export function verifyReleaseRecord(projectRoot, record) {
  const root = resolve(projectRoot);
  requireCondition(record?.schemaVersion === 1 && record.source?.kind === 'git-commit' &&
    record.source.clean === true && record.source.byteEncoding === 'git-blob' &&
    COMMIT.test(record.source.commit ?? '') && Array.isArray(record.files) && record.files.length <= 10_000 &&
    record.files.every(file => allowedPath(file?.path) && Number.isSafeInteger(file.bytes) && file.bytes >= 0 && HASH.test(file.sha256 ?? '')) &&
    new Set(record.files.map(file => file.path)).size === record.files.length &&
    record.deployment?.evidence?.kind === 'operator-supplied' &&
    record.deployment.remoteVerification === 'not-performed-by-this-tool', 'INVALID_RELEASE_RECORD');
  validateMetadata({ ...record.deployment, evidence: record.deployment.evidence.reference }, 'INVALID_RELEASE_RECORD');
  git(root, ['cat-file', '-e', `${record.source.commit}^{commit}`]);
  const actual = sourceFiles(root, record.source.commit);
  const expected = [...record.files].sort((a, b) => a.path.localeCompare(b.path, 'en'));
  const actualByPath = new Map(actual.map(file => [file.path, file]));
  const committedSourceMatches = actual.length === expected.length && expected.every(file => {
    const source = actualByPath.get(file.path);
    return source?.bytes === file.bytes && source?.sha256 === file.sha256;
  });
  return {
    valid: committedSourceMatches, committedSourceMatches,
    workingTreeMatchesSource: currentSourceMatches(root, record.source.commit),
    sourceCommit: record.source.commit, fileCount: record.files.length,
  };
}

function jsonPath(root, value) {
  requireCondition(typeof value === 'string' && value.length > 0 && value.endsWith('.json'), 'INVALID_RECORD_PATH');
  const path = resolve(root, value);
  const local = relative(root, path);
  requireCondition(local && !isAbsolute(local) && local !== '..' && !local.startsWith(`..${sep}`) &&
    !allowedPath(local.split(sep).join('/')), 'INVALID_RECORD_PATH');
  let parent = dirname(path);
  while (parent !== root) {
    try { requireCondition(!lstatSync(parent).isSymbolicLink(), 'INVALID_RECORD_PATH'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    parent = dirname(parent);
  }
  return path;
}

export function main(args = process.argv.slice(2)) {
  const [command, ...rest] = args;
  requireCondition(command === 'create' || command === 'check', 'INVALID_RELEASE_COMMAND');
  const accepted = new Set(command === 'create'
    ? ['project-root', 'worker', 'version', 'previous-version', 'deployed-at', 'evidence', 'output', 'commit']
    : ['project-root', 'record']);
  const options = {};
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index];
    const key = flag?.startsWith('--') ? flag.slice(2) : '';
    requireCondition(accepted.has(key) && options[key] === undefined && typeof rest[index + 1] === 'string' &&
      !rest[index + 1].startsWith('--'), 'INVALID_RELEASE_ARGUMENT');
    options[key] = rest[index + 1];
  }
  const root = resolve(options['project-root'] ?? process.cwd());
  if (command === 'check') {
    const path = jsonPath(root, options.record);
    requireCondition(!lstatSync(path).isSymbolicLink() && statSync(path).size <= 4 * 1024 * 1024, 'INVALID_RELEASE_RECORD');
    let record;
    try { record = JSON.parse(readFileSync(path, 'utf8')); } catch { throw new Error('INVALID_RELEASE_RECORD'); }
    const checked = verifyReleaseRecord(root, record);
    console.log(JSON.stringify(checked, null, 2));
    return checked.valid ? 0 : 1;
  }
  const output = jsonPath(root, options.output);
  const record = createReleaseRecord(root, {
    worker: options.worker, version: options.version, previousVersion: options['previous-version'],
    deployedAt: options['deployed-at'], evidence: options.evidence,
  }, { commit: options.commit });
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ sourceCommit: record.source.commit, fileCount: record.files.length,
    workingTreeMatchesSource: record.workingTreeMatchesSource, output }, null, 2));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode = main(); }
  catch (error) {
    console.error(/^[A-Z][A-Z0-9_]+$/.test(error?.message ?? '') ? error.message : 'RELEASE_RECORD_FAILED');
    process.exitCode = 1;
  }
}
