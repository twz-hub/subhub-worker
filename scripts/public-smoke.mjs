import { createHash } from 'node:crypto';
import { lstat, open, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ASSETS = ['index.html', 'app.js', 'style.css'];
const PATHS = ['/', ...ASSETS.map(name => `/${name}`),
  '/api/panel/status', '/api/me', '/api/nodes', '/api/public-smoke-missing'];
const CODES = new Set(['TIMEOUT', 'BODY_LIMIT', 'HTTP_STATUS', 'SECURITY_HEADERS', 'API_SHAPE',
  'EMPTY_BODY', 'ASSET_MISMATCH', 'INVALID_ARGUMENTS', 'INVALID_TARGET', 'INVALID_ASSETS',
  'OUTPUT_EXISTS', 'OUTPUT_FAILED']);
const usage = `Usage: node scripts/public-smoke.mjs --url https://host [--assets-from path/to/static] [--output report.json] [--timeout-ms 10000]

Read-only, anonymous GETs only. Exit 0 means all checks passed; exit 1 means a failure.
HTTP is permitted only for literal 127.0.0.1 or [::1] test origins.
No credentials, response bodies, raw errors or secret headers are reported.
Reports are created exclusively; existing files are never overwritten.`;

export function normalizeTarget(value) {
  if (typeof value !== 'string' || !/^https?:\/\/[^/?#\s]+\/?$/.test(value)) throw new Error('INVALID_TARGET');
  let url;
  try { url = new URL(value); } catch { throw new Error('INVALID_TARGET'); }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
    (url.protocol !== 'https:' && !/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(value))) {
    throw new Error('INVALID_TARGET');
  }
  return url.origin;
}

export function parseArguments(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  const names = { '--url': 'url', '--assets-from': 'assetsFrom', '--output': 'output', '--timeout-ms': 'timeoutMs' };
  const values = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = names[args[index]], value = args[index + 1];
    if (!name || Object.hasOwn(values, name) || !value || value.startsWith('--')) throw new Error('INVALID_ARGUMENTS');
    values[name] = value;
  }
  if (!values.url) throw new Error('INVALID_ARGUMENTS');
  if (values.timeoutMs !== undefined) {
    if (!/^\d+$/.test(values.timeoutMs)) throw new Error('INVALID_ARGUMENTS');
    values.timeoutMs = Number(values.timeoutMs);
    validateTimeout(values.timeoutMs);
  }
  return values;
}

function validateTimeout(value) {
  if (!Number.isSafeInteger(value) || value < 250 || value > 30000) throw new Error('INVALID_ARGUMENTS');
}

async function assetDigests(directory) {
  const result = {};
  try {
    for (let current = resolve(directory);;) {
      const metadata = await lstat(current);
      if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error();
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    for (const name of ASSETS) {
      const path = resolve(directory, name);
      const metadata = await lstat(path);
      // Only fixed asset names are read; a symlink may not redirect a read to a secret.
      if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 2 * 1024 * 1024) throw new Error();
      result[`/${name}`] = createHash('sha256').update(await readFile(path)).digest('hex');
    }
    result['/'] = result['/index.html'];
  } catch { throw new Error('INVALID_ASSETS'); }
  return result;
}

function canonicalIndexRedirect(path, response, origin) {
  if (path !== '/index.html' || ![307, 308].includes(response.status)) return false;
  const location = response.headers.get('location');
  if (location === '/') return true;
  try { return normalizeTarget(location) === origin; } catch { return false; }
}

function securityHeaders(headers) {
  return {
    csp: Boolean(headers.get('content-security-policy')?.trim()),
    nosniff: headers.get('x-content-type-options')?.toLowerCase() === 'nosniff',
    hsts: /(?:^|;)\s*max-age=[1-9]\d*(?:\s*;|\s*$)/i.test(headers.get('strict-transport-security') ?? ''),
  };
}

function safeCode(error) { return CODES.has(error?.message) ? error.message : 'REQUEST_FAILED'; }

async function readLimited(response, maximum, deadline) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader(), parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), deadline]);
      if (done) return Buffer.concat(parts, size);
      size += value.byteLength;
      if (size > maximum) throw new Error('BODY_LIMIT');
      parts.push(Buffer.from(value));
    }
  } catch (error) {
    // A broken stream's cancellation promise must not extend the request deadline.
    Promise.resolve(reader.cancel()).catch(() => {});
    throw error;
  }
}

function apiShape(path, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (path === '/api/panel/status') return data.ok === true && data.protected === true && data.setup_required === false;
  if (path === '/api/me') return data.ok === false && data.auth === true && data.authenticated === false && data.setup_required === false;
  if (path === '/api/nodes') return data.ok === false && data.auth === true && data.setup_required === false;
  return data.ok === false;
}

export async function runPublicSmoke(options) {
  const origin = normalizeTarget(options.url);
  const timeoutMs = options.timeoutMs ?? 10000;
  validateTimeout(timeoutMs);
  const expected = options.assetsFrom ? await assetDigests(options.assetsFrom) : {};
  const fetcher = options.fetch ?? globalThis.fetch, checks = [];
  for (const path of PATHS) {
    const started = performance.now(), controller = new AbortController();
    const check = { path, status: null, durationMs: 0, passed: false };
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('TIMEOUT')); }, timeoutMs);
    });
    try {
      const response = await Promise.race([fetcher(`${origin}${path}`, {
        method: 'GET', redirect: 'manual', credentials: 'omit',
        headers: { Accept: 'application/json, text/html, */*' }, signal: controller.signal,
      }), deadline]);
      check.status = response.status;
      check.securityHeaders = securityHeaders(response.headers);
      const bytes = await readLimited(response, path.startsWith('/api/') ? 64 * 1024 : 2 * 1024 * 1024, deadline);
      const canonicalRoot = canonicalIndexRedirect(path, response, origin);
      const expectedStatus = ['/api/me', '/api/nodes'].includes(path) ? 401 :
        path === '/api/public-smoke-missing' ? 404 : 200;
      if (response.status !== expectedStatus && !canonicalRoot) throw new Error('HTTP_STATUS');
      if (!check.securityHeaders.csp || !check.securityHeaders.nosniff ||
          (origin.startsWith('https:') && !check.securityHeaders.hsts)) throw new Error('SECURITY_HEADERS');
      if (!bytes.length && !canonicalRoot) throw new Error('EMPTY_BODY');
      if (path.startsWith('/api/')) {
        let data;
        try { data = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('API_SHAPE'); }
        if (!apiShape(path, data)) throw new Error('API_SHAPE');
      }
      if (canonicalRoot) check.canonicalRoot = true;
      if (Object.hasOwn(expected, path) && !canonicalRoot) {
        check.sha256 = createHash('sha256').update(bytes).digest('hex');
        check.matchesLocal = check.sha256 === expected[path];
        if (!check.matchesLocal) throw new Error('ASSET_MISMATCH');
      }
      check.passed = true;
    } catch (error) {
      check.code = controller.signal.aborted ? 'TIMEOUT' : safeCode(error);
    } finally {
      clearTimeout(timer);
      check.durationMs = Math.round(performance.now() - started);
    }
    checks.push(check);
  }
  const passed = checks.filter(check => check.passed).length;
  return { checkedAt: new Date().toISOString(), origin, healthy: passed === checks.length,
    total: checks.length, passed, checks };
}

export async function main(args = process.argv.slice(2), options = {}) {
  const log = options.log ?? console;
  let file;
  try {
    const parsed = parseArguments(args);
    if (parsed.help) { log.log(usage); return 0; }
    normalizeTarget(parsed.url);
    if (parsed.assetsFrom) await assetDigests(parsed.assetsFrom);
    if (parsed.output) {
      try { file = await open(resolve(parsed.output), 'wx', 0o600); }
      catch (error) { throw new Error(error?.code === 'EEXIST' ? 'OUTPUT_EXISTS' : 'OUTPUT_FAILED'); }
    }
    const report = await runPublicSmoke({ ...parsed, fetch: options.fetch });
    const json = JSON.stringify(report, null, 2);
    if (file) await file.writeFile(`${json}\n`);
    log.log(json);
    return report.healthy ? 0 : 1;
  } catch (error) {
    log.error(`Public smoke failed: ${safeCode(error)}`);
    return 1;
  } finally { await file?.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await main();
