import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import '../static/node-quality.js';

export const WEBHOOK_QUEUE_LIMITS = Object.freeze({ entries: 64, bytes: 262144, attempts: 5, ageMs: 86400000, batch: 4,
  dedupeMs: 30000, cooldownMs: 900000, escalationWindowMs: 3600000, escalationThreshold: 3 });
const digest = value => createHash('sha256').update(value).digest('hex');
export const HEALTH_NOTIFICATION_CODES = Object.freeze(['HEALTH_SUCCESS_RATE_LOW', 'HEALTH_LATENCY_HIGH',
  'HEALTH_SUCCESS_RATE_DECLINING', 'HEALTH_SUCCESS_RATE_RECOVERED', 'HEALTH_LATENCY_RECOVERED']);
export const HEALTH_RECOVERY_CODES = Object.freeze(['HEALTH_SUCCESS_RATE_RECOVERED', 'HEALTH_LATENCY_RECOVERED']);
const codes = new Set(['WORKER_UNAVAILABLE', 'PUBLIC_SMOKE_FAILED', 'NODE_ALIVE_BELOW_50_PERCENT',
  'APPLICATION_BUDGET_ABOVE_80_PERCENT', 'BACKUP_MISSING_OR_OLDER_THAN_48_HOURS', 'BACKUP_LAST_ATTEMPT_FAILED',
  'DISTRIBUTION_RATE_LIMIT_BURST', 'DISTRIBUTION_INVALID_ACCESS_BURST', 'METRICS_UNAVAILABLE',
  'SUBSCRIPTION_SYNC_STALE', 'SYNC_STATUS_UNAVAILABLE', ...HEALTH_NOTIFICATION_CODES, 'HEALTH_RULES_UNAVAILABLE']);
const criticalCodes = new Set(['WORKER_UNAVAILABLE', 'PUBLIC_SMOKE_FAILED', 'BACKUP_LAST_ATTEMPT_FAILED']);

export function queuedReport(report) {
  const dateValue = report?.checkedAt;
  const date = globalThis.SubHubTime.validCalendarDate(dateValue) ? Date.parse(dateValue) : NaN;
  const rawAlerts = Array.isArray(report?.alerts) ? report.alerts.filter(code => codes.has(code)) : [];
  const alerts = [...new Set(rawAlerts.filter(code => !HEALTH_RECOVERY_CODES.includes(code)))].slice(0, 20);
  const notices = [...new Set([
    ...(Array.isArray(report?.notices) ? report.notices.filter(code => HEALTH_RECOVERY_CODES.includes(code)) : []),
    ...rawAlerts.filter(code => HEALTH_RECOVERY_CODES.includes(code)),
  ])].slice(0, 8);
  const severity = alerts.length ? (alerts.some(code => criticalCodes.has(code)) ? 'critical' : 'alert') : 'notice';
  return { checkedAt: Number.isFinite(date) ? new Date(date).toISOString() : null,
    healthy: report?.healthy === true, worker: { status: report?.worker?.status === 'ok' ? 'ok' : 'unavailable' },
    metrics: { status: 'omitted' }, alerts, ...(notices.length ? { notices } : {}), alertSeverity: severity };
}

function legacyQueuedReport(report) {
  const dateValue = report?.checkedAt;
  const date = globalThis.SubHubTime.validCalendarDate(dateValue) ? Date.parse(dateValue) : NaN;
  const alerts = Array.isArray(report?.alerts) ? [...new Set(report.alerts.filter(code => codes.has(code)))].slice(0, 20) : [];
  return { checkedAt: Number.isFinite(date) ? new Date(date).toISOString() : null,
    healthy: report?.healthy === true, worker: { status: report?.worker?.status === 'ok' ? 'ok' : 'unavailable' },
    metrics: { status: 'omitted' }, alerts };
}

function normalizeAlertState(input, target, now) {
  if (input === undefined) return { target, streams: [] };
  if (input?.target !== target) return { target, streams: [] };
  if (!Array.isArray(input.streams) || input.streams.length > codes.size) throw new Error('INVALID_ALERT_STATE');
  if (input.streams.some(entry => !entry || !codes.has(entry.code) || !Number.isSafeInteger(entry.lastEventAt) ||
    entry.lastEventAt < 0 || entry.lastEventAt > now || !Number.isSafeInteger(entry.lastNotifiedAt) || entry.lastNotifiedAt < 0 ||
    entry.lastNotifiedAt > now || !['notice', 'alert', 'critical'].includes(entry.severity) || !Array.isArray(entry.events) ||
    entry.events.length > WEBHOOK_QUEUE_LIMITS.escalationThreshold ||
    entry.events.some(at => !Number.isSafeInteger(at) || at < 0 || at > now))) throw new Error('INVALID_ALERT_STATE');
  const streams = input.streams.filter(entry => codes.has(entry.code) && Number.isSafeInteger(entry.lastEventAt) &&
    entry.lastEventAt >= 0 && Number.isSafeInteger(entry.lastNotifiedAt) && entry.lastNotifiedAt >= 0 &&
    ['notice', 'alert', 'critical'].includes(entry.severity) && Array.isArray(entry.events) && entry.events.length <= WEBHOOK_QUEUE_LIMITS.escalationThreshold &&
    entry.events.every(at => Number.isSafeInteger(at) && at >= 0 && at <= now));
  return { target, streams };
}

function applyAlertPolicy(report, state, now) {
  const input = queuedReport(report), streams = new Map(state.streams.map(entry => [entry.code, entry]));
  if (!input.alerts.length && !input.notices?.length) return { ...input, alertSeverity: 'notice' };
  const alerts = [], notices = [];
  let severity = 'notice';
  const rank = value => ['notice', 'alert', 'critical'].indexOf(value);
  const recoveryCodes = new Set(HEALTH_RECOVERY_CODES);
  const inputCodes = new Map(input.alerts.map(code => [code, true]));
  for (const code of input.notices ?? []) {
    inputCodes.set(code, inputCodes.get(code) === true || !recoveryCodes.has(code));
  }
  for (const [code, isAlert] of inputCodes) {
    const previous = streams.get(code);
    const stream = previous ?? { code, lastEventAt: 0, lastNotifiedAt: 0, severity: 'notice', events: [] };
    const duplicate = previous && now >= stream.lastEventAt && now - stream.lastEventAt <= WEBHOOK_QUEUE_LIMITS.dedupeMs;
    stream.lastEventAt = now;
    stream.events = stream.events.filter(at => now >= at && now - at <= WEBHOOK_QUEUE_LIMITS.escalationWindowMs);
    stream.events.push(now);
    if (stream.events.length > WEBHOOK_QUEUE_LIMITS.escalationThreshold) stream.events.shift();
    const desiredSeverity = recoveryCodes.has(code) ? 'notice' :
      criticalCodes.has(code) || stream.events.length >= WEBHOOK_QUEUE_LIMITS.escalationThreshold ? 'critical' : 'alert';
    const escalation = rank(desiredSeverity) > rank(previous?.severity || 'notice');
    if (!duplicate) {
      const cooling = previous && now >= stream.lastNotifiedAt &&
        now - stream.lastNotifiedAt < WEBHOOK_QUEUE_LIMITS.cooldownMs;
      if (!cooling || escalation) {
        stream.severity = desiredSeverity;
        stream.lastNotifiedAt = now;
        (isAlert ? alerts : notices).push(code);
        if (isAlert && rank(stream.severity) > rank(severity)) severity = stream.severity;
      }
    }
    streams.set(code, stream);
  }
  state.streams = [...streams.values()];
  if (!alerts.length && !notices.length) return null;
  const result = { ...input };
  delete result.notices;
  delete result.alertSeverity;
  return { ...result, alerts, ...(notices.length ? { notices } : {}), alertSeverity: severity };
}

async function readQueue(path) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > WEBHOOK_QUEUE_LIMITS.bytes) throw new Error('INVALID_QUEUE');
    const value = JSON.parse(await file.readFile('utf8'));
    if (value?.version !== 1 || !Array.isArray(value.entries) || value.entries.length > WEBHOOK_QUEUE_LIMITS.entries) throw new Error('INVALID_QUEUE');
    for (const entry of value.entries) {
      const storedSeverity = entry.report?.alertSeverity;
      if (storedSeverity !== undefined && !['notice', 'alert', 'critical'].includes(storedSeverity)) throw new Error('INVALID_QUEUE');
      const expectedReports = [queuedReport(entry.report), legacyQueuedReport(entry.report)].map(canonical =>
        storedSeverity === undefined ? canonical : { ...canonical, alertSeverity: storedSeverity });
      if (!expectedReports.some(expected => JSON.stringify(entry.report) === JSON.stringify(expected))) throw new Error('INVALID_QUEUE');
      if (!/^[a-f0-9]{64}$/.test(entry.id) || !/^[a-f0-9]{64}$/.test(entry.target) ||
          !Number.isSafeInteger(entry.createdAt) || entry.createdAt < 0 || !Number.isSafeInteger(entry.nextAt) || entry.nextAt < entry.createdAt ||
          !Number.isSafeInteger(entry.attempts) || entry.attempts < 0 || entry.attempts > WEBHOOK_QUEUE_LIMITS.attempts) throw new Error('INVALID_QUEUE');
    }
    return value;
  } catch (error) { if (error.code === 'ENOENT') return { version: 1, entries: [] }; throw error; }
  finally { await file?.close(); }
}

async function saveQueue(path, queue) {
  const temporary = path + '.' + process.pid + '.tmp';
  let file;
  try {
    file = await open(temporary, 'wx', 0o600);
    await file.writeFile(JSON.stringify(queue));
    await file.sync();
    await file.close(); file = undefined;
    await rename(temporary, path);
  } finally { await file?.close(); await unlink(temporary).catch(() => {}); }
}

async function releaseLock(path, marker) {
  await unlink(join(path, marker));
  try { await rmdir(path); }
  catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
}

async function reclaimLock(path) {
  const stat = await lstat(path);
  let marker, owner;
  if (stat.isDirectory()) {
    const entries = await readdir(path, { withFileTypes: true });
    if (!entries.length) return rmdir(path);
    if (entries.length !== 1 || !entries[0].isFile()) throw new Error('QUEUE_BUSY');
    marker = entries[0].name;
    owner = /^(\d+)-[a-f0-9-]{36}$/.exec(marker)?.[1];
  } else if (stat.isFile() && stat.size <= 16) {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { owner = await file.readFile('utf8'); }
    finally { await file.close(); }
  }
  if (!/^[1-9]\d*$/.test(owner) || !Number.isSafeInteger(Number(owner))) throw new Error('QUEUE_BUSY');
  try { process.kill(Number(owner), 0); throw new Error('QUEUE_BUSY'); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
  if (marker) await releaseLock(path, marker);
  else await unlink(path);
}

async function lockQueue(path) {
  const marker = `${process.pid}-${randomUUID()}`;
  const temporary = `${path}.${marker}.tmp`;
  await mkdir(temporary, { mode: 0o700 });
  try {
    await writeFile(join(temporary, marker), '', { flag: 'wx', mode: 0o600 });
    try { await rename(temporary, path); }
    catch (error) {
      if (!['ENOTEMPTY', 'EEXIST', 'ENOTDIR', 'EPERM'].includes(error.code)) throw error;
      await reclaimLock(path);
      await rename(temporary, path);
    }
    return marker;
  } catch (error) {
    await unlink(join(temporary, marker)).catch(() => {});
    await rmdir(temporary).catch(() => {});
    throw error;
  }
}

export async function deliverQueuedWebhook(report, options = {}) {
  if (options.enabled !== 'true') return 'disabled';
  const path = typeof options.path === 'string' && isAbsolute(options.path) ? options.path : null;
  if (!path) return 'failed';
  const lock = path + '.lock';
  let marker;
  try {
    const target = new URL(options.url);
    if (target.protocol !== 'https:' || target.username || target.password || target.hash) throw new Error('INVALID_TARGET');
    const now = options.now ?? Date.now();
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('INVALID_TIME');
    marker = await lockQueue(lock);
    const stat = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw new Error('INVALID_QUEUE');
    const queue = await readQueue(path), targetId = digest(target.href);
    queue.alertState = normalizeAlertState(queue.alertState, targetId, now);
    const nextAlertState = structuredClone(queue.alertState);
    const summary = applyAlertPolicy(report, nextAlertState, now);
    const targetSummary = summary ?? queuedReport({ ...report, alerts: [] });
    const id = digest(targetId + '\n' + JSON.stringify(targetSummary));
    queue.entries = queue.entries.filter(entry => entry.target === targetId && now >= entry.createdAt &&
      now - entry.createdAt < WEBHOOK_QUEUE_LIMITS.ageMs);
    const exhausted = queue.entries.some(entry => entry.attempts >= WEBHOOK_QUEUE_LIMITS.attempts);
    queue.entries = queue.entries.filter(entry => entry.attempts < WEBHOOK_QUEUE_LIMITS.attempts);
    const pending = summary && !queue.entries.some(entry => entry.id === id)
      ? { id, target: targetId, createdAt: now, nextAt: now, attempts: 0, report: summary } : null;
    const deferred = pending && queue.entries.length >= WEBHOOK_QUEUE_LIMITS.entries;
    if (!deferred) {
      queue.alertState = nextAlertState;
      if (pending) queue.entries.push(pending);
    }
    await saveQueue(path, queue);
    let processed = 0, sentCount = 0;
    for (const entry of [...queue.entries]) {
      if (entry.nextAt > now || entry.attempts >= WEBHOOK_QUEUE_LIMITS.attempts || processed >= WEBHOOK_QUEUE_LIMITS.batch) continue;
      processed++;
      entry.attempts++;
      entry.nextAt = now + Math.min(3600000, 300000 * 2 ** (entry.attempts - 1)) + parseInt(entry.id.slice(0, 4), 16) % 30000;
      await saveQueue(path, queue);
      let result = 'failed';
      try { result = await options.send(entry.report, { idempotencyKey: entry.id }); } catch {}
      if (result === 'sent') {
        sentCount++;
        queue.entries = queue.entries.filter(item => item.id !== entry.id);
      }
      await saveQueue(path, queue);
    }
    if (deferred) {
      if (queue.entries.length >= WEBHOOK_QUEUE_LIMITS.entries) return 'failed';
      queue.alertState = nextAlertState;
      queue.entries.push(pending);
      await saveQueue(path, queue);
    }
    return exhausted || queue.entries.some(entry => entry.attempts >= WEBHOOK_QUEUE_LIMITS.attempts) ? 'failed' :
      queue.entries.length ? 'queued' : sentCount || summary ? 'sent' : 'suppressed';
  } catch { return 'failed'; }
  finally {
    if (marker) {
      try { await releaseLock(lock, marker); }
      catch { return 'failed'; }
    }
  }
}
