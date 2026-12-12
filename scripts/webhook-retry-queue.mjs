import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, unlink, lstat } from 'node:fs/promises';
import { resolve } from 'node:path';

export const WEBHOOK_QUEUE_LIMITS = Object.freeze({ entries: 64, bytes: 262144, attempts: 5, ageMs: 86400000, batch: 4 });
const digest = value => createHash('sha256').update(value).digest('hex');
const codes = new Set(['WORKER_UNAVAILABLE', 'PUBLIC_SMOKE_FAILED', 'NODE_ALIVE_BELOW_50_PERCENT',
  'APPLICATION_BUDGET_ABOVE_80_PERCENT', 'BACKUP_MISSING_OR_OLDER_THAN_48_HOURS', 'BACKUP_LAST_ATTEMPT_FAILED',
  'DISTRIBUTION_RATE_LIMIT_BURST', 'DISTRIBUTION_INVALID_ACCESS_BURST', 'METRICS_UNAVAILABLE',
  'SUBSCRIPTION_SYNC_STALE', 'SYNC_STATUS_UNAVAILABLE', 'HEALTH_SUCCESS_RATE_LOW', 'HEALTH_LATENCY_HIGH',
  'HEALTH_SUCCESS_RATE_DECLINING', 'HEALTH_RULES_UNAVAILABLE']);

export function queuedReport(report) {
  const date = typeof report?.checkedAt === 'string' ? Date.parse(report.checkedAt) : NaN;
  return { checkedAt: Number.isFinite(date) ? new Date(date).toISOString() : null,
    healthy: report?.healthy === true, worker: { status: report?.worker?.status === 'ok' ? 'ok' : 'unavailable' },
    metrics: { status: 'omitted' }, alerts: Array.isArray(report?.alerts) ? [...new Set(report.alerts.filter(code => codes.has(code)))].slice(0, 20) : [] };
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
      if (!/^[a-f0-9]{64}$/.test(entry.id) || !/^[a-f0-9]{64}$/.test(entry.target) ||
          !Number.isSafeInteger(entry.createdAt) || entry.createdAt < 0 || !Number.isSafeInteger(entry.nextAt) || entry.nextAt < entry.createdAt ||
          !Number.isSafeInteger(entry.attempts) || entry.attempts < 0 || entry.attempts > WEBHOOK_QUEUE_LIMITS.attempts ||
          JSON.stringify(entry.report) !== JSON.stringify(queuedReport(entry.report))) throw new Error('INVALID_QUEUE');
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

async function lockQueue(path) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const file = await open(path, 'wx', 0o600);
      await file.writeFile(String(process.pid));
      await file.close();
      return;
    } catch (error) {
      if (error.code !== 'EEXIST' || attempt) throw error;
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      let owner;
      try {
        if ((await file.stat()).size > 16) throw new Error('QUEUE_BUSY');
        owner = Number(await file.readFile('utf8'));
      } finally { await file.close(); }
      if (!Number.isSafeInteger(owner) || owner < 1) throw new Error('QUEUE_BUSY');
      try { process.kill(owner, 0); throw new Error('QUEUE_BUSY'); }
      catch (failure) { if (failure.code !== 'ESRCH') throw failure; }
      await unlink(path);
    }
  }
}

export async function deliverQueuedWebhook(report, options = {}) {
  if (options.enabled !== 'true') return 'disabled';
  let locked = false;
  const path = typeof options.path === 'string' && options.path ? resolve(options.path) : null;
  if (!path) return 'failed';
  const lock = path + '.lock';
  try {
    const target = new URL(options.url);
    if (target.protocol !== 'https:' || target.username || target.password || target.hash) throw new Error('INVALID_TARGET');
    const now = options.now ?? Date.now();
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('INVALID_TIME');
    await lockQueue(lock); locked = true;
    const stat = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw new Error('INVALID_QUEUE');
    const queue = await readQueue(path), targetId = digest(target.href), summary = queuedReport(report);
    const id = digest(targetId + '\n' + JSON.stringify(summary));
    queue.entries = queue.entries.filter(entry => entry.target === targetId && now >= entry.createdAt &&
      now - entry.createdAt < WEBHOOK_QUEUE_LIMITS.ageMs);
    const deferred = !queue.entries.some(entry => entry.id === id) && queue.entries.length >= WEBHOOK_QUEUE_LIMITS.entries;
    if (!deferred && !queue.entries.some(entry => entry.id === id)) {
      queue.entries.push({ id, target: targetId, createdAt: now, nextAt: now, attempts: 0, report: summary });
    }
    await saveQueue(path, queue);
    let processed = 0;
    for (const entry of [...queue.entries]) {
      if (entry.nextAt > now || entry.attempts >= WEBHOOK_QUEUE_LIMITS.attempts || processed >= WEBHOOK_QUEUE_LIMITS.batch) continue;
      processed++;
      entry.attempts++;
      entry.nextAt = now + Math.min(3600000, 300000 * 2 ** (entry.attempts - 1)) + parseInt(entry.id.slice(0, 4), 16) % 30000;
      await saveQueue(path, queue);
      let result = 'failed';
      try { result = await options.send(entry.report, { idempotencyKey: entry.id }); } catch {}
      if (result === 'sent') queue.entries = queue.entries.filter(item => item.id !== entry.id);
      await saveQueue(path, queue);
    }
    if (deferred) {
      if (queue.entries.length >= WEBHOOK_QUEUE_LIMITS.entries) return 'failed';
      queue.entries.push({ id, target: targetId, createdAt: now, nextAt: now, attempts: 0, report: summary });
      await saveQueue(path, queue);
    }
    return queue.entries.some(entry => entry.attempts >= WEBHOOK_QUEUE_LIMITS.attempts) ? 'failed' : queue.entries.length ? 'queued' : 'sent';
  } catch { return 'failed'; }
  finally { if (locked) await unlink(lock).catch(() => {}); }
}
