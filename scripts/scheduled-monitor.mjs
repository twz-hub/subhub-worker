import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import '../static/node-quality.js';
import { normalizeTarget, runPublicSmoke } from './public-smoke.mjs';
import { deliverQueuedWebhook, HEALTH_NOTIFICATION_CODES, HEALTH_RECOVERY_CODES } from './webhook-retry-queue.mjs';

const CLOCK_SKEW_MS = 5 * 60_000;

const usage = 'Usage: node scripts/scheduled-monitor.mjs --url https://host [--interval-seconds 900] [--runs 1] [--format json|text] [--full-smoke true]';

export function parseArguments(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  const names = { '--url': 'url', '--interval-seconds': 'intervalSeconds', '--runs': 'runs', '--format': 'format', '--full-smoke': 'fullSmoke' };
  const result = { runs: 1, intervalSeconds: 900, format: 'json', fullSmoke: false };
  const seen = new Set();
  for (let index = 0; index < args.length; index += 2) {
    const name = names[args[index]], value = args[index + 1];
    if (!name || seen.has(name) || !value) throw new Error('INVALID_ARGUMENTS');
    seen.add(name);
    if (name === 'intervalSeconds' || name === 'runs') {
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('INVALID_ARGUMENTS');
      result[name] = Number(value);
    } else if (name === 'fullSmoke') {
      if (!['true', 'false'].includes(value)) throw new Error('INVALID_ARGUMENTS');
      result[name] = value === 'true';
    } else result[name] = value;
  }
  normalizeTarget(result.url);
  if (result.intervalSeconds < 300 || result.intervalSeconds > 86400 || result.runs < 0 ||
      !['json', 'text'].includes(result.format)) throw new Error('INVALID_ARGUMENTS');
  return result;
}

async function requestJSON(fetcher, url, cookie) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  const deadline = new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(new Error('TIMEOUT')), { once: true }));
  let reader, response;
  try {
    response = await Promise.race([
      fetcher(url, { method: 'GET', redirect: 'manual', credentials: 'omit',
        headers: { Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, signal: controller.signal }),
      deadline,
    ]);
    if (response.status !== 200 || !response.body) throw new Error('HTTP_STATUS');
    reader = response.body.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), deadline]);
      if (done) break;
      size += value.byteLength;
      if (size > 1024 * 1024) throw new Error('BODY_LIMIT');
      parts.push(Buffer.from(value));
    }
    const data = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (!data || data.ok !== true) throw new Error('API_SHAPE');
    return data;
  } finally {
    clearTimeout(timer);
    if (reader) Promise.resolve(reader.cancel()).catch(() => {});
    else if (response?.body) Promise.resolve(response.body.cancel()).catch(() => {});
  }
}

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('API_SHAPE');
  return value;
}

export function backupTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:[T ][\d:.+Z-]+)?$/.test(value)) return null;
  if (!globalThis.SubHubTime.validCalendarDate(value)) return null;
  const normalized = value.length === 10 ? value + 'T00:00:00+08:00' :
    value.replace(' ', 'T') + (/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? '' : '+08:00');
  const date = new Date(normalized);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function syncTimestamp(value, latest = Infinity) {
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error('API_SHAPE');
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.getTime() > latest || parsed.toISOString() !== value) throw new Error('API_SHAPE');
  return value;
}

function summarizeSync(sources, now = Date.now()) {
  if (!Array.isArray(sources) || sources.length > 100) throw new Error('API_SHAPE');
  const latest = now + CLOCK_SKEW_MS;
  let ratedSuccesses = 0, weightedHashRate = 0, ratedSources = 0;
  let highHashHitSources = 0, lowHashHitSources = 0, staleSources = 0, unknownSources = 0;
  for (const source of sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source) ||
        !Number.isSafeInteger(source.lastHashHit) || source.lastHashHit < 0 ||
        !Number.isSafeInteger(source.attempts) || source.attempts < 0 ||
        !Number.isSafeInteger(source.successes) || source.successes < 0 || source.successes > source.attempts ||
        source.lastHashHit > source.successes ||
        !['scheduled', 'remote_disabled', 'auto_sync_disabled', 'quota_paused'].includes(source.scheduleReason) ||
        typeof source.observationAvailable !== 'boolean') throw new Error('API_SHAPE');
    const lastSuccess = syncTimestamp(source.lastSyncAt, latest);
    const observedSince = syncTimestamp(source.observedSince, latest);
    syncTimestamp(source.lastContentChangedAt, latest);
    syncTimestamp(source.lastAttemptAt, latest);
    syncTimestamp(source.lastHashHitAt, latest);
    syncTimestamp(source.nextSyncAt);
    if (source.lastError !== null) {
      if (!source.lastError || typeof source.lastError !== 'object' || Array.isArray(source.lastError) ||
          typeof source.lastError.code !== 'string' || !/^[a-z0-9_]{1,48}$/.test(source.lastError.code)) throw new Error('API_SHAPE');
      syncTimestamp(source.lastError.at, latest);
    }
    const rate = source.hashHitRate;
    if (rate !== null && (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 1)) throw new Error('API_SHAPE');
    if (rate !== null && source.successes > 0) {
      ratedSources++;
      ratedSuccesses += source.successes;
      weightedHashRate += rate * source.successes;
      if (source.successes >= 10 && rate >= 0.95) highHashHitSources++;
      if (source.successes >= 10 && rate <= 0.05) lowHashHitSources++;
    }
    if (['scheduled', 'quota_paused'].includes(source.scheduleReason)) {
      const observed = lastSuccess || observedSince;
      if (!observed) unknownSources++;
      else if (now - Date.parse(observed) > 48 * 3600000) staleSources++;
    }
  }
  return { status: 'ok', sourceCount: sources.length, staleSources, unknownSources,
    highHashHitSources, lowHashHitSources,
    hashHitRate: ratedSources && ratedSuccesses ? weightedHashRate / ratedSuccesses : null };
}

export async function runMonitor(options) {
  const origin = normalizeTarget(options.url), fetcher = options.fetch ?? globalThis.fetch;
  const report = { checkedAt: new Date().toISOString(), origin, healthy: false,
    worker: { status: 'unavailable' }, metrics: { status: 'not_configured' }, alerts: [] };
  try {
    const health = await requestJSON(fetcher, `${origin}/healthz`);
    if (health.service !== 'subhub-worker' || health.scope !== 'worker') throw new Error('API_SHAPE');
    report.worker.status = 'ok';
    report.healthy = true;
  } catch { report.alerts.push('WORKER_UNAVAILABLE'); }
  if (options.fullSmoke) {
    const smoke = await runPublicSmoke({ url: origin, fetch: fetcher });
    report.smoke = { healthy: smoke.healthy, total: smoke.total, passed: smoke.passed };
    if (!smoke.healthy) report.alerts.push('PUBLIC_SMOKE_FAILED');
  }
  if (options.cookie) {
    try {
      const summary = await requestJSON(fetcher, `${origin}/api/summary`, options.cookie);
      const backups = await requestJSON(fetcher, `${origin}/api/backups`, options.cookie);
      const total = count(summary.total), alive = count(summary.alive), dead = count(summary.dead);
      if (alive + dead > total || !Array.isArray(backups.backups)) throw new Error('API_SHAPE');
      const usage = summary.runtime?.cloud?.usage;
      if (!usage || usage.scope !== 'this_application_observed_d1') throw new Error('API_SHAPE');
      const rowsRead = count(usage.rows_read), rowsWritten = count(usage.rows_written);
      const readLimit = count(usage.read_soft_limit), writeLimit = count(usage.write_soft_limit);
      if (!readLimit || !writeLimit) throw new Error('API_SHAPE');
      const retained = backups.retained === undefined ? backups.backups.length : count(backups.retained);
      if (retained < backups.backups.length) throw new Error('API_SHAPE');
      const dates = backups.backups.filter(item => item && (item.state === undefined || item.state === 'ready' || item.state === 'review') &&
        item.integrity !== 'invalid' && item.chunkIntegrity !== 'invalid').map(item => backupTimestamp(item.mtime))
        .filter(value => value && Date.parse(value) <= Date.now() + CLOCK_SKEW_MS).sort();
      const latestAt = dates.at(-1) ?? null;
      const stale = !latestAt || Date.now() - Date.parse(latestAt) > 48 * 3600000;
      const backupStatus = summary.runtime?.cloud?.backup;
      let backupFailure = null;
      if (backupStatus?.lastError) {
        const failure = backupStatus.lastError;
        if (!Number.isSafeInteger(failure.at) || failure.at < 0 || typeof failure.code !== 'string' ||
            !/^[a-z0-9_]{1,48}$/.test(failure.code)) throw new Error('API_SHAPE');
        backupFailure = { at: new Date(failure.at).toISOString(), code: 'backup_failed' };
      }
      const distribution = summary.runtime?.cloud?.distribution;
      let distributionMetrics = null;
      if (distribution !== undefined) {
        const counters = ['requests', 'served', 'denied', 'failed', 'throttled'];
        if (!distribution || distribution.scope !== 'this_coordinator_observed_subscription_requests' ||
            counters.some(key => !Number.isSafeInteger(distribution[key]) || distribution[key] < 0) ||
            !Array.isArray(distribution.alerts) || distribution.alerts.some(alert =>
              !['DISTRIBUTION_RATE_LIMIT_BURST', 'DISTRIBUTION_INVALID_ACCESS_BURST'].includes(alert))) throw new Error('API_SHAPE');
        distributionMetrics = { requests: distribution.requests, served: distribution.served,
          denied: distribution.denied, failed: distribution.failed, throttled: distribution.throttled,
          bodyBytes: count(distribution.bodyBytes ?? 0), notModified: count(distribution.notModified ?? 0),
          alerts: distribution.alerts };
      }
      report.metrics = { status: 'ok', nodes: { total, alive, dead,
        alivePercent: alive + dead ? Math.round(alive * 1000 / (alive + dead)) / 10 : null },
        usage: { scope: usage.scope, rowsRead, rowsWritten, readLimit, writeLimit,
          readPercent: Math.round(rowsRead * 1000 / readLimit) / 10,
          writePercent: Math.round(rowsWritten * 1000 / writeLimit) / 10 },
        backups: { count: retained, latestAt, stale, lastFailure: backupFailure }, distribution: distributionMetrics };
      if (alive + dead > 0 && alive / (alive + dead) < 0.5) report.alerts.push('NODE_ALIVE_BELOW_50_PERCENT');
      if (rowsRead >= readLimit * 0.8 || rowsWritten >= writeLimit * 0.8) report.alerts.push('APPLICATION_BUDGET_ABOVE_80_PERCENT');
      if (stale) report.alerts.push('BACKUP_MISSING_OR_OLDER_THAN_48_HOURS');
      if (backupFailure) report.alerts.push('BACKUP_LAST_ATTEMPT_FAILED');
      for (const alert of distributionMetrics?.alerts || []) report.alerts.push(alert);
    } catch {
      report.metrics = { status: 'unavailable' };
      report.alerts.push('METRICS_UNAVAILABLE');
    }
    try {
      const status = await requestJSON(fetcher, `${origin}/api/subs/status`, options.cookie);
      report.sync = summarizeSync(status.sources);
      if (report.sync.staleSources > 0) report.alerts.push('SUBSCRIPTION_SYNC_STALE');
      if (report.sync.highHashHitSources > 0) report.notices = [...(report.notices || []), 'SUBSCRIPTION_SYNC_HASH_HIT_HIGH'];
      if (report.sync.lowHashHitSources > 0) report.notices = [...(report.notices || []), 'SUBSCRIPTION_SYNC_HASH_HIT_LOW'];
    } catch {
      report.sync = { status: 'unavailable' };
      report.alerts.push('SYNC_STATUS_UNAVAILABLE');
    }
  }
  if (options.cookie && options.healthAlerts) {
    try {
      const result = await requestJSON(fetcher, `${origin}/api/health/alerts`, options.cookie);
      if (typeof result.enabled !== 'boolean' || !Array.isArray(result.notifications) ||
          result.notifications.length > 8 || result.notifications.some(code => !HEALTH_NOTIFICATION_CODES.includes(code)) ||
          !Number.isSafeInteger(result.nodeCount) || result.nodeCount < 0 || result.nodeCount > 100) throw new Error('API_SHAPE');
      report.healthRules = { enabled: result.enabled, nodeCount: result.nodeCount, notifications: result.notifications };
      report.alerts.push(...result.notifications.filter(code => !HEALTH_RECOVERY_CODES.includes(code)));
      report.notices = [...(report.notices || []), ...result.notifications.filter(code => HEALTH_RECOVERY_CODES.includes(code))];
    } catch { report.alerts.push('HEALTH_RULES_UNAVAILABLE'); }
  }
  report.healthy = report.healthy && report.alerts.length === 0;
  return report;
}

export function textReport(report) {
  const metrics = report.metrics;
  return [`SubHub ${report.healthy ? 'OK' : 'ALERT'} ${report.checkedAt}`, `Worker: ${report.worker.status}`,
    metrics.status === 'ok' ? `Nodes: ${metrics.nodes.alive}/${metrics.nodes.total} alive; tested alive rate ${metrics.nodes.alivePercent ?? 'unknown'}%` : `Metrics: ${metrics.status}`,
    ...(metrics.status === 'ok' ? [`D1 observed: read ${metrics.usage.readPercent}%, write ${metrics.usage.writePercent}% of application soft budget`,
      `Backup: ${metrics.backups.latestAt ?? 'missing'}; stale=${metrics.backups.stale}; last-failure=${metrics.backups.lastFailure?.at ?? 'none'}`] : []),
    ...(metrics.status === 'ok' && metrics.distribution ? [`Distribution: ${metrics.distribution.served}/${metrics.distribution.requests} served; denied=${metrics.distribution.denied}; throttled=${metrics.distribution.throttled}`] : []),
    ...(report.sync?.status === 'ok' ? [`Sync: ${report.sync.sourceCount} sources; stale=${report.sync.staleSources}; unknown=${report.sync.unknownSources}; hash-hit-rate=${report.sync.hashHitRate === null ? 'unknown' : (report.sync.hashHitRate * 100).toFixed(1) + '%'}`] : []),
    ...(report.notices?.length ? [`Notices: ${report.notices.join(', ')}`] : []),
    `Alerts: ${report.alerts.join(', ') || 'none'}`, `Notification: ${report.notification ?? 'pending'}`].join('\n');
}

export async function notifyWebhook(report, options = {}) {
  if (options.enabled !== 'true') return 'disabled';
  try {
    const target = new URL(options.url);
    if (target.protocol !== 'https:' || target.username || target.password || target.hash) throw new Error('INVALID_WEBHOOK');
    const signal = AbortSignal.timeout(10000);
    const response = await Promise.race([
      (options.fetch ?? globalThis.fetch)(target.href, { method: 'POST', redirect: 'manual',
        headers: { 'Content-Type': 'application/json', ...(options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}) }, body: JSON.stringify({ report, text: textReport(report) }), signal }),
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('TIMEOUT')), { once: true })),
    ]);
    if (response.body) Promise.resolve(response.body.cancel()).catch(() => {});
    return response.ok ? 'sent' : 'failed';
  } catch { return 'failed'; }
}

export async function main(args = process.argv.slice(2), options = {}) {
  const log = options.log ?? console, env = options.env ?? process.env;
  try {
    const parsed = parseArguments(args);
    if (parsed.help) { log.log(usage); return 0; }
    let exitCode = 0;
    for (let run = 0; parsed.runs === 0 || run < parsed.runs; run++) {
      if (options.signal?.aborted) break;
      const report = await runMonitor({ ...parsed, cookie: env.SUBHUB_MONITOR_COOKIE,
        healthAlerts: env.SUBHUB_MONITOR_HEALTH_ALERTS_ENABLED === 'true', fetch: options.fetch });
      const webhook = { enabled: env.SUBHUB_MONITOR_WEBHOOK_ENABLED, url: env.SUBHUB_MONITOR_WEBHOOK_URL, fetch: options.fetch };
      report.notification = webhook.enabled === 'true'
        ? await deliverQueuedWebhook(report, { ...webhook, path: env.SUBHUB_MONITOR_WEBHOOK_QUEUE_FILE,
          send: (summary, delivery) => notifyWebhook(summary, { ...webhook, ...delivery }) })
        : 'disabled';
      if (!report.healthy || ['failed', 'queued'].includes(report.notification)) exitCode = 1;
      log.log(parsed.format === 'json' ? JSON.stringify(report) : textReport(report));
      if (parsed.runs !== 0 && run + 1 >= parsed.runs) break;
      try { await (options.wait ?? delay)(parsed.intervalSeconds * 1000, undefined, { signal: options.signal }); }
      catch { if (options.signal?.aborted) break; throw new Error('SCHEDULE_FAILED'); }
    }
    return exitCode;
  } catch { log.error('Monitor failed: invalid configuration or execution failure'); return 1; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const controller = new AbortController();
  for (const name of ['SIGTERM', 'SIGINT']) process.once(name, () => controller.abort());
  process.exitCode = await main(undefined, { signal: controller.signal });
}
