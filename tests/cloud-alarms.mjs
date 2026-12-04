import { readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { createConnection } from 'node:net';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const TARGET = 'http://127.0.0.1:8798';
const QA_NAME = 'subhub-free-qa';
const QA_USER = 'qa_admin';
const EXPECTED_QA_DIRECTORY = resolve(dirname(fileURLToPath(import.meta.url)), '..', '.wrangler', 'free-qa');
const RESULT_FILE = 'cloud-alarm-results.json';
const RESTART_FILE = '.cloud-alarm-restart.json';
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const STOPPED_OBSERVATION_MS = 15_000;
const STOPPED_SAMPLE_INTERVAL_MS = 500;
const checks = [];
let qaDirectory;
let qa;

function requireCondition(condition, code) {
  if (!condition) throw new Error(code);
}

function safeErrorCode(error) {
  return error instanceof Error && /^[A-Z][A-Z0-9_]{2,90}$/.test(error.message)
    ? error.message : 'UNEXPECTED_QA_FAILURE';
}

async function check(name, action) {
  const started = performance.now();
  try {
    const metrics = await action();
    checks.push({ name, status: 'passed', duration_ms: Math.round(performance.now() - started), ...(metrics || {}) });
  } catch (error) {
    checks.push({ name, status: 'failed', code: safeErrorCode(error), duration_ms: Math.round(performance.now() - started) });
    throw error;
  }
}

async function loadQa(directory, { needsCredentials = true } = {}) {
  requireCondition(isAbsolute(directory), 'QA_DIRECTORY_MUST_BE_ABSOLUTE');
  qaDirectory = await realpath(directory);
  if (!needsCredentials) {
    const expectedDirectory = await realpath(EXPECTED_QA_DIRECTORY);
    requireCondition(qaDirectory === expectedDirectory, 'REFUSING_NON_QA_TARGET');
    return;
  }
  const configPath = join(qaDirectory, 'runtime.json');
  const configStat = await stat(configPath);
  requireCondition(configStat.isFile() && configStat.size <= 64 * 1024, 'INVALID_QA_RUNTIME_FILE');
  try { qa = JSON.parse(await readFile(configPath, 'utf8')); }
  catch { throw new Error('INVALID_QA_RUNTIME_JSON'); }
  requireCondition(qa?.name === QA_NAME && qa?.baseUrl === TARGET, 'REFUSING_NON_QA_TARGET');
  requireCondition(qa?.adminUsername === QA_USER, 'INVALID_QA_ADMIN_USER');
  requireCondition(typeof qa?.adminPassword === 'string' && qa.adminPassword.length >= 12 && qa.adminPassword.length <= 256,
    'INVALID_QA_ADMIN_PASSWORD');
  requireCondition(typeof qa?.setupToken === 'string' && qa.setupToken.length >= 32, 'INVALID_QA_SETUP_TOKEN');
}

async function request(path, { method = 'GET', cookie, body, expected = 200, timeout = 30_000 } = {}) {
  const url = new URL(path, TARGET);
  requireCondition(url.origin === TARGET && (url.pathname.startsWith('/api/') || url.pathname.startsWith('/sub/')),
    'UNSAFE_QA_REQUEST_TARGET');
  const headers = new Headers({ Accept: 'application/json' });
  if (cookie) headers.set('Cookie', cookie);
  let payload;
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    headers.set('Origin', TARGET);
    payload = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(url, { method, headers, body: payload, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
  } catch { throw new Error('QA_SERVER_REQUEST_FAILED'); }
  const text = await response.text();
  requireCondition(Buffer.byteLength(text) <= MAX_RESPONSE_BYTES, 'QA_RESPONSE_TOO_LARGE');
  requireCondition(response.status === expected, 'UNEXPECTED_QA_HTTP_STATUS');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('INVALID_QA_JSON_RESPONSE'); }
  if (expected === 200) requireCondition(data?.ok === true, 'QA_API_REPORTED_FAILURE');
  return { response, data };
}

function sessionCookie(response) {
  const values = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie() : [response.headers.get('Set-Cookie') || ''];
  const value = values.find(item => item.startsWith('__Host-subhub_panel=') || item.startsWith('subhub_panel='));
  requireCondition(Boolean(value), 'QA_SESSION_COOKIE_MISSING');
  return value.split(';')[0];
}

async function login() {
  const status = await request('/api/panel/status');
  requireCondition(status.data.protected === true, 'QA_PANEL_NOT_PROTECTED');
  if (status.data.setup_required) {
    const setup = await request('/api/setup', { method: 'POST', body: {
      setup_token: qa.setupToken, username: qa.adminUsername, password: qa.adminPassword,
    } });
    requireCondition(setup.data.role === 'admin', 'QA_ADMIN_SETUP_FAILED');
    return sessionCookie(setup.response);
  }
  const loginResult = await request('/api/login', { method: 'POST', body: {
    username: qa.adminUsername, password: qa.adminPassword,
  } });
  requireCondition(loginResult.data.role === 'admin', 'QA_ADMIN_LOGIN_FAILED');
  return sessionCookie(loginResult.response);
}

function syntheticBackup(count, runId) {
  const now = new Date().toISOString();
  const nodes = Array.from({ length: count }, (_, index) => ({
    id: `${runId}-${index + 1}`,
    name: `QA UDP ${index + 1}`,
    detail: { type: 'hysteria2', server: `qa-${index + 1}.example.invalid`, port: 443, password: 'synthetic-only' },
    source: 'sample',
    status: 'unknown', country: 'OTHER', created: now, history: [],
    fail_streak: 0, disabled: false, pinned: false, group: 'Cloud Alarm QA',
  }));
  return {
    version: 3, exported_at: now, nodes, tokens: [], subs: [],
    settings: {
      check_interval_min: 10, check_timeout_s: 1, check_concurrency: 3,
      auto_backup: false, auto_sync_min: 0, clash_sync_min: 0,
      clash_api_url: '', clash_api_secret: '', last_check: '', last_backup_date: now.slice(0, 10),
      last_clash_sync: '', last_summary: null,
    },
  };
}

async function seedAndQueue(cookie, count, runId) {
  const backup = syntheticBackup(count, runId);
  await request('/api/restore', { method: 'POST', cookie, body: backup, timeout: 60_000 });
  const queued = await request('/api/nodes/test', { method: 'POST', cookie, body: {} });
  requireCondition(queued.data.queued === true && queued.data.total === count, 'QA_HEALTH_JOB_NOT_QUEUED');
  requireCondition(typeof queued.data.job_id === 'string' && /^[\w-]{1,128}$/.test(queued.data.job_id), 'QA_HEALTH_JOB_ID_INVALID');
  return queued.data.job_id;
}

async function readIsolatedHealthJob(jobId, runId) {
  requireCondition(/^[\w-]{1,128}$/.test(jobId) && /^qafree-restart-[\w-]+$/.test(runId), 'INVALID_SYNTHETIC_JOB_MARKER');
  const statePath = resolve(qaDirectory, 'state');
  const d1Path = resolve(statePath, 'v3', 'd1', 'miniflare-D1DatabaseObject');
  const actualStatePath = await realpath(statePath);
  requireCondition(actualStatePath === statePath, 'QA_STATE_PATH_REDIRECTED');
  const actualD1Path = await realpath(d1Path);
  const relD1 = relative(actualStatePath, actualD1Path);
  requireCondition(relD1 && !relD1.startsWith('..' + sep) && relD1 !== '..' && !isAbsolute(relD1), 'QA_D1_PATH_ESCAPED');
  const entries = await readdir(actualD1Path, { withFileTypes: true });
  const matches = entries.filter(entry => entry.isFile() && /^[a-f0-9]{64}\.sqlite$/i.test(entry.name));
  requireCondition(matches.length === 1, 'QA_D1_DATABASE_AMBIGUOUS');
  const path = join(actualD1Path, matches[0].name);
  requireCondition(await realpath(path) === path, 'QA_D1_DATABASE_PATH_REDIRECTED');
  const database = new DatabaseSync(path, { readOnly: true });
  let inReadTransaction = false;
  try {
    database.exec('BEGIN');
    inReadTransaction = true;
    const row = database.prepare(`SELECT h.id,h.state,h.total,h.done,h.reason,
      (SELECT COUNT(*) FROM health_items i JOIN nodes n ON n.id=i.node_id
        WHERE i.job_id=h.id AND n.id LIKE ?) AS synthetic_items
      FROM health_jobs h WHERE h.id=?`).get(runId + '-%', jobId);
    requireCondition(Boolean(row), 'QA_HEALTH_JOB_NOT_PERSISTED');
    requireCondition(row.synthetic_items === 72 && row.total === 72, 'QA_HEALTH_JOB_INVENTORY_MISMATCH');
    requireCondition(row.reason === 'manual', 'QA_HEALTH_JOB_REASON_MISMATCH');
    const items = database.prepare(`SELECT i.node_id,i.done FROM health_items i
      JOIN nodes n ON n.id=i.node_id WHERE i.job_id=? AND n.id LIKE ? ORDER BY i.node_id`).all(jobId, runId + '-%');
    requireCondition(items.length === 72, 'QA_HEALTH_JOB_ITEM_COUNT_MISMATCH');
    const itemDone = items.reduce((count, item) => count + (item.done === 1 ? 1 : 0), 0);
    requireCondition(itemDone === row.done, 'QA_HEALTH_JOB_DONE_COUNT_MISMATCH');
    const itemDigest = createHash('sha256').update(JSON.stringify(items)).digest('hex');
    return { job_id: row.id, state: row.state, total: row.total, done: row.done,
      synthetic_items: row.synthetic_items, reason: row.reason, item_digest: itemDigest };
  } finally {
    if (inReadTransaction) database.exec('ROLLBACK');
    database.close();
  }
}

async function loadRestartMarker() {
  const markerPath = join(qaDirectory, RESTART_FILE);
  const markerStat = await stat(markerPath);
  requireCondition(markerStat.isFile() && markerStat.size <= 4096, 'INVALID_QA_RESTART_MARKER');
  let marker;
  try { marker = JSON.parse(await readFile(markerPath, 'utf8')); }
  catch { throw new Error('INVALID_QA_RESTART_MARKER'); }
  requireCondition(marker?.qa === QA_NAME && marker?.expected_total === 72 &&
    /^qafree-restart-[\w-]+$/.test(marker?.run_id) && /^[\w-]{1,128}$/.test(marker?.job_id) &&
    Number.isInteger(marker?.baseline_done) && marker.baseline_done > 0 && marker.baseline_done < marker.expected_total,
    'REFUSING_INVALID_RESTART_MARKER');
  if (marker.stopped_snapshot !== undefined) {
    const snapshot = marker.stopped_snapshot;
    requireCondition(snapshot?.state === 'running' && Number.isInteger(snapshot?.done) && snapshot.done > 0 &&
      snapshot.done < marker.expected_total && snapshot.total === marker.expected_total && snapshot.synthetic_items === 72 &&
      snapshot.reason === 'manual' && /^[a-f0-9]{64}$/.test(snapshot?.item_digest) &&
      Number.isFinite(Date.parse(snapshot?.captured_at)), 'INVALID_QA_STOPPED_SNAPSHOT');
  }
  if (marker.stopped_verified_at !== undefined) {
    requireCondition(Number.isFinite(Date.parse(marker.stopped_verified_at)) &&
      Date.parse(marker.stopped_verified_at) - Date.parse(marker.stopped_snapshot?.captured_at) >= STOPPED_OBSERVATION_MS &&
      marker.stopped_verified_done === marker.stopped_snapshot?.done, 'INVALID_QA_STOPPED_VERIFICATION');
  }
  return marker;
}

async function requireQaStopped() {
  await new Promise((resolvePromise, rejectPromise) => {
    const socket = createConnection({ host: '127.0.0.1', port: 8798 });
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      callback(value);
    };
    const timer = setTimeout(() => finish(rejectPromise, new Error('QA_WRANGLER_STOP_STATUS_UNKNOWN')), 1500);
    socket.once('connect', () => finish(rejectPromise, new Error('QA_WRANGLER_STILL_RUNNING')));
    socket.once('error', error => finish(error?.code === 'ECONNREFUSED' ? resolvePromise : rejectPromise,
      error?.code === 'ECONNREFUSED' ? undefined : new Error('QA_WRANGLER_STOP_STATUS_UNKNOWN')));
  });
}

function sameStoppedSnapshot(actual, expected) {
  return actual.job_id === expected.job_id && actual.state === expected.state && actual.total === expected.total &&
    actual.done === expected.done && actual.synthetic_items === expected.synthetic_items &&
    actual.reason === expected.reason && actual.item_digest === expected.item_digest;
}

async function snapshotStopped() {
  await requireQaStopped();
  const marker = await loadRestartMarker();
  requireCondition(marker.stopped_verified_at === undefined, 'QA_STOPPED_SNAPSHOT_ALREADY_VERIFIED');
  const current = await readIsolatedHealthJob(marker.job_id, marker.run_id);
  requireCondition(current.state === 'running' && current.done >= marker.baseline_done && current.done < current.total,
    'QA_STOPPED_JOB_NOT_PENDING');

  const observationStarted = Date.now();
  const snapshot = { state: current.state, done: current.done, total: current.total,
    synthetic_items: current.synthetic_items, reason: current.reason, item_digest: current.item_digest,
    captured_at: new Date(observationStarted).toISOString() };
  let samples = 0;
  while (Date.now() - observationStarted < STOPPED_OBSERVATION_MS) {
    await waitWithoutRequests(STOPPED_SAMPLE_INTERVAL_MS);
    await requireQaStopped();
    const sample = await readIsolatedHealthJob(marker.job_id, marker.run_id);
    requireCondition(sameStoppedSnapshot(sample, { ...snapshot, job_id: marker.job_id }),
      'QA_JOB_CHANGED_WHILE_WRANGLER_STOPPED');
    samples += 1;
  }
  await requireQaStopped();
  const finalSnapshot = await readIsolatedHealthJob(marker.job_id, marker.run_id);
  requireCondition(sameStoppedSnapshot(finalSnapshot, { ...snapshot, job_id: marker.job_id }),
    'QA_JOB_CHANGED_WHILE_WRANGLER_STOPPED');
  const capturedAt = new Date();
  marker.stopped_snapshot = snapshot;
  marker.stopped_verified_at = capturedAt.toISOString();
  marker.stopped_verified_done = finalSnapshot.done;
  await writeFile(join(qaDirectory, RESTART_FILE), JSON.stringify(marker, null, 2));
  const result = { mode: 'snapshot-stopped', status: 'passed',
    job_id: finalSnapshot.job_id, stopped_done: finalSnapshot.done,
    unchanged_for_ms: capturedAt.getTime() - observationStarted,
    samples,
    same_job_unchanged: true, wrangler_stopped: true };
  await writeResults(result);
  console.log(JSON.stringify(result));
}

function checkCompleted(data, expectedCount, expectedReason) {
  const runtime = data.runtime;
  requireCondition(runtime?.checking === false, 'QA_ALARM_JOB_STILL_RUNNING');
  requireCondition(runtime?.last_summary?.reason === expectedReason, 'QA_ALARM_SUMMARY_REASON_MISMATCH');
  requireCondition(runtime.last_summary.total === expectedCount, 'QA_ALARM_SUMMARY_COUNT_MISMATCH');
}

async function waitWithoutRequests(ms) {
  // Intentional quiet period: no page or API calls can advance this job.
  await new Promise(resolve => setTimeout(resolve, ms));
}

async function normal(cookie) {
  const runId = `qafree-${crypto.randomUUID()}`;
  await check('queue synthetic manual health job', async () => {
    const job = await seedAndQueue(cookie, 12, runId);
    return { synthetic_nodes: 12, job_id_present: Boolean(job) };
  });
  await check('Durable Object Alarm progresses after 25 seconds without API calls', async () => {
    await waitWithoutRequests(25_000);
    const { data } = await request('/api/summary', { cookie });
    checkCompleted(data, 12, 'manual');
    return { synthetic_nodes: 12, no_requests_during_wait: true, completed: true };
  });

  await check('queue synthetic auto health job', async () => {
    const backup = syntheticBackup(12, `${runId}-auto`);
    await request('/api/restore', { method: 'POST', cookie, body: backup, timeout: 60_000 });
    return { synthetic_nodes: 12 };
  });
  await check('Durable Object Alarm queues and finishes auto job without browser assistance', async () => {
    await waitWithoutRequests(30_000);
    const { data } = await request('/api/summary', { cookie });
    checkCompleted(data, 12, 'auto');
    return { synthetic_nodes: 12, no_requests_during_wait: true, completed: true };
  });
}

async function prepareRestart(cookie) {
  const runId = `qafree-restart-${crypto.randomUUID()}`;
  const jobId = await seedAndQueue(cookie, 72, runId);
  let baseline;
  const waitStarted = Date.now();
  do {
    await waitWithoutRequests(1000);
    baseline = await readIsolatedHealthJob(jobId, runId);
  } while (baseline.done === 0 && Date.now() - waitStarted < 15_000);
  requireCondition(baseline.state === 'running' && baseline.done > 0 && baseline.done < baseline.total,
    'QA_JOB_NOT_PARTIALLY_RUNNING_FOR_RESTART');
  const marker = { qa: QA_NAME, run_id: runId, job_id: jobId, expected_total: 72,
    baseline_done: baseline.done, prepared_at: new Date().toISOString() };
  await writeFile(join(qaDirectory, RESTART_FILE), JSON.stringify(marker, null, 2), { flag: 'wx' });
  const result = { mode: 'prepare-restart', status: 'passed', expected_total: 72,
    baseline_done: baseline.done, partially_running: true, prepared_at: marker.prepared_at };
  await writeResults(result);
  console.log(JSON.stringify(result));
}

async function verifyRestart() {
  const marker = await loadRestartMarker();
  requireCondition(marker.stopped_snapshot && marker.stopped_verified_at, 'QA_STOPPED_SNAPSHOT_REQUIRED');
  await check('exact persisted job remains pending after restart and advances with no HTTP requests', async () => {
    const beforeQuiet = await readIsolatedHealthJob(marker.job_id, marker.run_id);
    requireCondition((beforeQuiet.state === 'running' || beforeQuiet.state === 'done') &&
      beforeQuiet.done >= marker.stopped_snapshot.done && beforeQuiet.done <= beforeQuiet.total &&
      (beforeQuiet.state !== 'done' || beforeQuiet.done === beforeQuiet.total), 'QA_RESTART_JOB_NOT_PENDING');
    await waitWithoutRequests(90_000);
    const afterQuiet = await readIsolatedHealthJob(marker.job_id, marker.run_id);
    requireCondition(afterQuiet.state === 'done' && afterQuiet.done === marker.expected_total,
      'QA_RESTART_JOB_DID_NOT_COMPLETE_AUTONOMOUSLY');
    requireCondition(afterQuiet.job_id === marker.job_id, 'QA_RESTART_JOB_ID_CHANGED');
    requireCondition(afterQuiet.done > marker.stopped_snapshot.done, 'QA_RESTART_JOB_DID_NOT_ADVANCE');
    // Only query the HTTP surface after the independent database proof; the
    // quiet interval itself contains no browser/API requests or DB mutations.
    const cookie = await login();
    const { data } = await request('/api/summary', { cookie });
    checkCompleted(data, marker.expected_total, 'manual');
    return { synthetic_nodes: marker.expected_total, no_requests_during_wait: true,
      persisted_job_completed: true, same_job_verified: true, stopped_done: marker.stopped_snapshot.done,
      resumed_done_before_quiet: beforeQuiet.done };
  });
  await writeFile(join(qaDirectory, RESTART_FILE), JSON.stringify({ ...marker, verified_at: new Date().toISOString() }, null, 2));
  const result = { mode: 'verify-restart', status: 'passed', checks, finished_at: new Date().toISOString() };
  await writeResults(result);
  console.log(JSON.stringify(result));
}

async function writeResults(result) {
  const path = join(qaDirectory, RESULT_FILE);
  const finalPath = await realpath(qaDirectory);
  requireCondition(finalPath === qaDirectory && path.startsWith(finalPath + '\\'), 'UNSAFE_QA_RESULT_PATH');
  await writeFile(path, JSON.stringify(result, null, 2));
}

async function main() {
  const args = process.argv.slice(2);
  requireCondition(args.length === 2 && ['normal', '--prepare-restart', '--snapshot-stopped', '--verify-restart'].includes(args[1]),
    'USAGE_ABSOLUTE_QA_DIRECTORY_AND_MODE');
  const mode = args[1];
  await loadQa(args[0], { needsCredentials: mode !== '--snapshot-stopped' });
  if (mode === '--snapshot-stopped') {
    await snapshotStopped();
    return;
  }
  if (mode === '--verify-restart') {
    await verifyRestart();
    return;
  }
  const cookie = await login();
  if (mode === '--prepare-restart') {
    await prepareRestart(cookie);
    return;
  }
  await normal(cookie);
  const result = { mode, status: 'passed', checks, finished_at: new Date().toISOString() };
  await writeResults(result);
  console.log(JSON.stringify(result));
}

main().catch(async error => {
  const result = { status: 'failed', code: safeErrorCode(error), checks, finished_at: new Date().toISOString() };
  if (qaDirectory) await writeResults(result).catch(() => {});
  console.error(JSON.stringify(result));
  process.exitCode = 1;
});
