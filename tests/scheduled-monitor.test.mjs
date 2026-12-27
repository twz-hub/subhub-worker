import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { main, notifyWebhook, parseArguments, runMonitor, textReport } from '../scripts/scheduled-monitor.mjs';

const url = 'https://monitor.example.invalid';
const privateValue = 'SENTINEL_PRIVATE_SECRET';

test('backup timestamps preserve Shanghai wall time independently of scheduler timezone', () => {
  const moduleURL = new URL('../scripts/scheduled-monitor.mjs', import.meta.url).href;
  const source = `import { backupTimestamp } from ${JSON.stringify(moduleURL)};
    console.log(JSON.stringify([
      backupTimestamp('2026-12-12 08:30:45'),
      backupTimestamp('2026-12-12T08:30:45'),
      backupTimestamp('2026-12-12T00:30:45Z'),
      backupTimestamp('2026-12-12T08:30:45+08:00'),
      backupTimestamp('2026-12-12T02:30:45+02:00'),
      backupTimestamp('2026-12-12'),
      backupTimestamp('2026-02-30T12:00:00Z'),
      backupTimestamp('2026-02-30'),
      backupTimestamp('invalid')
    ]));`;
  for (const timezone of ['UTC', 'America/Los_Angeles', 'Asia/Shanghai']) {
    const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '--eval', source], {
      encoding: 'utf8', env: { ...process.env, TZ: timezone },
    }));
    assert.deepEqual(result, Array(5).fill('2026-12-12T00:30:45.000Z').concat(['2026-12-11T16:00:00.000Z', null, null, null]), timezone);
  }
});
function fixture(overrides = {}) {
  const calls = [];
  const fetch = async (target, options) => {
    calls.push({ target: String(target), options });
    const path = new URL(target).pathname;
    const data = {
      '/healthz': { ok: true, service: 'subhub-worker', scope: 'worker' },
      '/api/summary': { ok: true, total: 10, alive: 8, dead: 2, country_stats: privateValue,
        runtime: { cloud: { usage: { scope: 'this_application_observed_d1', rows_read: 100, rows_written: 200,
          read_soft_limit: 4000000, write_soft_limit: 45000 } } } },
      '/api/backups': { ok: true, backups: [{ name: privateValue, mtime: new Date().toISOString(), size: 100 }] },
      '/api/subs/status': { ok: true, sources: [] },
    };
    return Response.json(Object.hasOwn(overrides, path) ? overrides[path] : data[path]);
  };
  return { calls, fetch };
}

test('health rules are opt-in, use fixed codes and omit backend metadata', async () => {
  const view = fixture({ '/api/health/alerts': { ok: true, enabled: true, nodeCount: 3,
    notifications: ['HEALTH_SUCCESS_RATE_LOW', 'HEALTH_SUCCESS_RATE_RECOVERED'], private: privateValue } });
  const report = await runMonitor({ url, cookie: privateValue, healthAlerts: true, fetch: view.fetch });
  assert.deepEqual(report.alerts, ['HEALTH_SUCCESS_RATE_LOW']);
  assert.deepEqual(report.notices, ['HEALTH_SUCCESS_RATE_RECOVERED']);
  assert.equal(report.healthy, false);
  assert.doesNotMatch(JSON.stringify(report), /SENTINEL_PRIVATE/);
  const invalid = await runMonitor({ url, cookie: privateValue, healthAlerts: true,
    fetch: fixture({ '/api/health/alerts': { ok: true, enabled: true, nodeCount: 1, notifications: [privateValue] } }).fetch });
  assert.ok(invalid.alerts.includes('HEALTH_RULES_UNAVAILABLE'));
  assert.doesNotMatch(JSON.stringify(invalid), /SENTINEL_PRIVATE/);
});

test('recovery-only health notifications are delivered without failing monitor health or exit status', async () => {
  const recoveries = ['HEALTH_LATENCY_RECOVERED', 'HEALTH_SUCCESS_RATE_RECOVERED'];
  const view = fixture({ '/api/health/alerts': { ok: true, enabled: true, nodeCount: 1, notifications: recoveries } });
  const directory = await mkdtemp(join(tmpdir(), 'subhub-monitor-recovery-'));
  const messages = [], deliveries = [];
  const fetch = async (target, options) => {
    if (options?.method === 'POST') {
      deliveries.push(JSON.parse(options.body));
      return new Response(null, { status: 204 });
    }
    return view.fetch(target, options);
  };
  try {
    const exitCode = await main(['--url', url, '--format', 'json'], { fetch, env: {
      SUBHUB_MONITOR_COOKIE: privateValue,
      SUBHUB_MONITOR_HEALTH_ALERTS_ENABLED: 'true',
      SUBHUB_MONITOR_WEBHOOK_ENABLED: 'true',
      SUBHUB_MONITOR_WEBHOOK_URL: 'https://hooks.invalid/test',
      SUBHUB_MONITOR_WEBHOOK_QUEUE_FILE: join(directory, 'queue'),
    }, log: { log: value => messages.push(value) } });
    const report = JSON.parse(messages[0]);
    assert.equal(exitCode, 0);
    assert.equal(report.healthy, true);
    assert.deepEqual(report.alerts, []);
    assert.deepEqual(report.notices, recoveries);
    assert.deepEqual(report.healthRules.notifications, recoveries);
    assert.equal(report.notification, 'sent');
    assert.equal(deliveries.length, 1);
    assert.deepEqual(deliveries[0].report.alerts, []);
    assert.deepEqual(deliveries[0].report.notices, recoveries);
    assert.ok(deliveries[0].text.includes(`Notices: ${recoveries.join(', ')}`));
    assert.ok(deliveries[0].text.includes('Alerts: none'));
    assert.equal(deliveries[0].report.alertSeverity, 'notice');
    assert.equal(deliveries[0].report.healthy, true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('scheduled monitor defaults to one anonymous healthz request and no notification', async () => {
  const view = fixture();
  const messages = [];
  assert.equal(await main(['--url', url], { fetch: view.fetch, env: {}, log: { log: value => messages.push(value) } }), 0);
  const report = JSON.parse(messages[0]);
  assert.equal(report.healthy, true);
  assert.equal(report.metrics.status, 'not_configured');
  assert.equal(report.notification, 'disabled');
  assert.deepEqual(view.calls.map(call => call.target), [url + '/healthz']);
  assert.equal(view.calls[0].options.headers.Cookie, undefined);
});

test('scheduled monitor reports only counts, measured alive rate, budget and backup timestamps', async () => {
  const view = fixture();
  const report = await runMonitor({ url, cookie: privateValue, fetch: view.fetch });
  assert.equal(report.healthy, true);
  assert.equal(report.metrics.nodes.alivePercent, 80);
  assert.equal(report.metrics.backups.stale, false);
  assert.equal(report.metrics.usage.scope, 'this_application_observed_d1');
  assert.equal(view.calls[0].options.headers.Cookie, undefined);
  assert.equal(view.calls[1].options.headers.Cookie, privateValue);
  assert.ok(view.calls.every(call => call.options.redirect === 'manual' && call.options.method === 'GET'));
  assert.equal(view.calls[3].target, url + '/api/subs/status');
  assert.deepEqual(report.sync, { status: 'ok', sourceCount: 0, staleSources: 0, unknownSources: 0,
    highHashHitSources: 0, lowHashHitSources: 0, hashHitRate: null });
  assert.doesNotMatch(JSON.stringify(report) + textReport(report), /SENTINEL_PRIVATE|country_stats/);
});

test('unknown health, expired auth, invalid usage and stale backups become bounded alerts', async () => {
  for (const data of [{ '/healthz': { ok: true } }, { '/api/summary': { ok: false, error: privateValue } },
    { '/api/summary': { ok: true, total: 0, alive: 0, dead: 0, runtime: { cloud: { usage: { rows_read: -1 } } } } }]) {
    const report = await runMonitor({ url, cookie: privateValue, fetch: fixture(data).fetch });
    assert.equal(report.healthy, false);
    assert.doesNotMatch(JSON.stringify(report), /SENTINEL_PRIVATE/);
  }
  const view = fixture({ '/api/backups': { ok: true, backups: [] } });
  const report = await runMonitor({ url, cookie: privateValue, fetch: view.fetch });
  assert.ok(report.alerts.includes('BACKUP_MISSING_OR_OLDER_THAN_48_HOURS'));
});

test('damaged recovery points cannot make stale backups look fresh and retained totals survive paging', async () => {
  const fresh = new Date().toISOString(), old = new Date(Date.now() - 49 * 3600000).toISOString();
  const monitor = backups => runMonitor({ url, cookie: privateValue,
    fetch: fixture({ '/api/backups': { ok: true, backups, retained: 21 } }).fetch });
  const damaged = { mtime: fresh, state: 'damaged', integrity: 'invalid', failure: { code: privateValue } };
  const stale = await monitor([damaged, { mtime: old, state: 'ready' }]);
  assert.equal(stale.healthy, false);
  assert.ok(stale.alerts.includes('BACKUP_MISSING_OR_OLDER_THAN_48_HOURS'));
  assert.deepEqual(stale.metrics.backups, { count: 21, latestAt: old, stale: true, lastFailure: null });
  assert.equal(JSON.stringify(stale).includes(privateValue), false);
  const missing = await monitor([damaged]);
  assert.equal(missing.metrics.backups.latestAt, null);
  assert.equal(missing.metrics.backups.stale, true);
  const review = await monitor([{ mtime: fresh, state: 'review', integrity: 'legacy-size' }]);
  assert.equal(review.healthy, true);
  assert.equal(review.metrics.backups.latestAt, fresh);
});

test('zero tested nodes have an unknown alive rate and quota thresholds trigger an alert', async () => {
  const view = fixture({ '/api/summary': { ok: true, total: 5, alive: 0, dead: 0,
    runtime: { cloud: { usage: { scope: 'this_application_observed_d1', rows_read: 100, rows_written: 36000,
      read_soft_limit: 4000000, write_soft_limit: 45000 } } } } });
  const report = await runMonitor({ url, cookie: privateValue, fetch: view.fetch });
  assert.equal(report.metrics.nodes.alivePercent, null);
  assert.ok(report.alerts.includes('APPLICATION_BUDGET_ABOVE_80_PERCENT'));
  assert.ok(!report.alerts.includes('NODE_ALIVE_BELOW_50_PERCENT'));
});

test('backup failure remains an alert even when recent backup exists and failure messages stay redacted', async () => {
  const summary = { ok: true, total: 0, alive: 0, dead: 0, runtime: { cloud: {
    usage: { scope: 'this_application_observed_d1', rows_read: 1, rows_written: 1, read_soft_limit: 4000000, write_soft_limit: 45000 },
    backup: { lastSuccessAt: Date.now() - 1000, lastError: { code: 'unexpected_error', at: Date.now(), message: privateValue } },
  } } };
  const report = await runMonitor({ url, cookie: privateValue, fetch: fixture({ '/api/summary': summary }).fetch });
  assert.ok(report.alerts.includes('BACKUP_LAST_ATTEMPT_FAILED'));
  assert.equal(report.metrics.backups.lastFailure.code, 'backup_failed');
  assert.doesNotMatch(JSON.stringify(report) + textReport(report), /SENTINEL_PRIVATE/);
  delete summary.runtime.cloud.backup.lastError;
  assert.equal((await runMonitor({ url, cookie: privateValue, fetch: fixture({ '/api/summary': summary }).fetch })).healthy, true);
});

test('distribution reports only aggregate counters and fixed alert codes', async () => {
  const summary = { ok: true, total: 0, alive: 0, dead: 0, runtime: { cloud: {
    usage: { scope: 'this_application_observed_d1', rows_read: 1, rows_written: 1, read_soft_limit: 4000000, write_soft_limit: 45000 },
    distribution: { scope: 'this_coordinator_observed_subscription_requests', requests: 40, served: 10,
      denied: 20, failed: 1, throttled: 30, alerts: ['DISTRIBUTION_RATE_LIMIT_BURST', 'DISTRIBUTION_INVALID_ACCESS_BURST'],
      secret: privateValue },
  } } };
  const report = await runMonitor({ url, cookie: privateValue, fetch: fixture({ '/api/summary': summary }).fetch });
  assert.equal(report.metrics.distribution.requests, 40);
  assert.ok(report.alerts.includes('DISTRIBUTION_RATE_LIMIT_BURST'));
  assert.ok(report.alerts.includes('DISTRIBUTION_INVALID_ACCESS_BURST'));
  assert.doesNotMatch(JSON.stringify(report) + textReport(report), /SENTINEL_PRIVATE|secret/);
  summary.runtime.cloud.distribution.alerts = ['UNTRUSTED'];
  const invalid = await runMonitor({ url, cookie: privateValue, fetch: fixture({ '/api/summary': summary }).fetch });
  assert.ok(invalid.alerts.includes('METRICS_UNAVAILABLE'));
  assert.doesNotMatch(JSON.stringify(invalid), /UNTRUSTED|SENTINEL_PRIVATE/);
});

test('sync status alerts only scheduled work stale over 48 hours and leaves unknown observation alone', async () => {
  const old = new Date(Date.now() - 49 * 3600000).toISOString();
  const source = (patch = {}) => ({ id: privateValue, lastSyncAt: null, lastContentChangedAt: null,
    lastAttemptAt: null, lastHashHit: 0, attempts: 0, successes: 0, hashHitRate: null, observedSince: null,
    lastHashHitAt: null, lastError: null, nextSyncAt: null, scheduleReason: 'scheduled', observationAvailable: true, ...patch });
  const onlyStatus = sources => ({ '/api/subs/status': { ok: true, sources } });
  const unknown = await runMonitor({ url, cookie: privateValue, fetch: fixture(onlyStatus([
    source(), source({ scheduleReason: 'remote_disabled', observedSince: old }),
    source({ scheduleReason: 'auto_sync_disabled', observedSince: old }),
  ])).fetch });
  assert.equal(unknown.sync.unknownSources, 1);
  assert.ok(!unknown.alerts.includes('SUBSCRIPTION_SYNC_STALE'));
  const stale = await runMonitor({ url, cookie: privateValue, fetch: fixture(onlyStatus([
    source({ observedSince: old }), source({ scheduleReason: 'quota_paused', lastSyncAt: old }),
  ])).fetch });
  assert.equal(stale.sync.staleSources, 2);
  assert.ok(stale.alerts.includes('SUBSCRIPTION_SYNC_STALE'));
  assert.doesNotMatch(JSON.stringify(stale), /SENTINEL_PRIVATE/);
});

test('sync monitoring rejects future evidence and impossible success counts but allows future schedules', async () => {
  const future = new Date(Date.now() + 86400000).toISOString();
  const source = { lastSyncAt: null, lastContentChangedAt: null, lastAttemptAt: null, lastHashHit: 0,
    attempts: 1, successes: 0, hashHitRate: null, observedSince: new Date().toISOString(), lastHashHitAt: null,
    lastError: null, nextSyncAt: future, scheduleReason: 'scheduled', observationAvailable: true };
  const monitor = patch => runMonitor({ url, cookie: privateValue,
    fetch: fixture({ '/api/subs/status': { ok: true, sources: [{ ...source, ...patch }] } }).fetch });
  assert.equal((await monitor({})).healthy, true);
  for (const patch of [{ lastSyncAt: future }, { observedSince: future }, { successes: 2 }]) {
    const report = await monitor(patch);
    assert.equal(report.healthy, false);
    assert.deepEqual(report.alerts, ['SYNC_STATUS_UNAVAILABLE']);
    assert.equal(report.metrics.status, 'ok');
    assert.equal(report.sync.status, 'unavailable');
  }
});

test('sync hash-hit notices require ten successes and never make the monitor unhealthy', async () => {
  const source = successes => ({ id: privateValue, lastSyncAt: new Date().toISOString(), lastContentChangedAt: null,
    lastAttemptAt: null, lastHashHit: successes, attempts: successes, successes, hashHitRate: 1,
    observedSince: new Date().toISOString(), lastHashHitAt: new Date().toISOString(), lastError: null,
    nextSyncAt: null, scheduleReason: 'scheduled', observationAvailable: true });
  const report = await runMonitor({ url, cookie: privateValue,
    fetch: fixture({ '/api/subs/status': { ok: true, sources: [source(9), source(20)] } }).fetch });
  assert.equal(report.sync.highHashHitSources, 1);
  assert.ok(report.notices.includes('SUBSCRIPTION_SYNC_HASH_HIT_HIGH'));
  assert.equal(report.healthy, true);
});

test('sync status failure is isolated and API error details are redacted', async () => {
  const view = fixture({ '/api/subs/status': { ok: false, error: privateValue } });
  const report = await runMonitor({ url, cookie: privateValue, fetch: view.fetch });
  assert.equal(report.metrics.status, 'ok');
  assert.equal(report.sync.status, 'unavailable');
  assert.ok(report.alerts.includes('SYNC_STATUS_UNAVAILABLE'));
  assert.doesNotMatch(JSON.stringify(report), /SENTINEL_PRIVATE/);
});

test('metrics response bodies are bounded and failures do not retain backend content', async () => {
  const good = fixture();
  const report = await runMonitor({ url, cookie: privateValue, fetch: async (target, options) => {
    if (new URL(target).pathname === '/api/summary') return new Response(privateValue.repeat(80000));
    return good.fetch(target, options);
  } });
  assert.equal(report.metrics.status, 'unavailable');
  assert.deepEqual(report.alerts, ['METRICS_UNAVAILABLE']);
  assert.doesNotMatch(JSON.stringify(report), /SENTINEL_PRIVATE/);
});

test('worker request deadline bounds a fetch that ignores its abort signal', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = runMonitor({ url, fetch: async () => new Promise(() => {}) });
  t.mock.timers.tick(10000);
  const report = await pending;
  assert.equal(report.healthy, false);
  assert.deepEqual(report.alerts, ['WORKER_UNAVAILABLE']);
});

test('webhook requires explicit enablement, uses POST without redirects and redacts failures', async () => {
  const calls = [];
  const fetch = async (...args) => { calls.push(args); return new Response('', { status: 204 }); };
  assert.equal(await notifyWebhook({}, { url: 'https://hooks.invalid/' + privateValue, fetch }), 'disabled');
  assert.equal(calls.length, 0);
  const report = await runMonitor({ url, fetch: fixture().fetch });
  assert.equal(await notifyWebhook(report, { enabled: 'true', url: 'http://hooks.invalid', fetch }), 'failed');
  assert.equal(calls.length, 0);
  const sent = await notifyWebhook(report, { enabled: 'true', url: 'https://hooks.invalid/' + privateValue,
    fetch: async (...args) => { calls.push(args); return new Response(null, { status: 204 }); } });
  assert.equal(sent, 'sent');
  assert.equal(calls[0][1].method, 'POST');
  assert.equal(calls[0][1].redirect, 'manual');
  assert.doesNotMatch(calls[0][1].body, /SENTINEL_PRIVATE/);
  assert.equal(await notifyWebhook(report, { enabled: 'true', url: 'https://hooks.invalid/',
    fetch: async () => { throw new Error(privateValue); } }), 'failed');
});

test('scheduler waits between completed runs and validates low-frequency configuration', async () => {
  const waits = [], reports = [];
  assert.equal(await main(['--url', url, '--runs', '3', '--interval-seconds', '300', '--format', 'text'], {
    fetch: fixture().fetch, env: {}, wait: async milliseconds => waits.push(milliseconds),
    log: { log: value => reports.push(value) },
  }), 0);
  assert.deepEqual(waits, [300000, 300000]);
  assert.equal(reports.length, 3);
  assert.ok(reports.every(value => value.startsWith('SubHub OK')));
  for (const args of [['--url', url, '--interval-seconds', '10'], ['--url', url, '--format', 'html'],
    ['--url', url, '--runs', '-1'], ['--url', url, '--cookie', privateValue], ['--url', url, '--full-smoke', 'yes']]) {
    assert.throws(() => parseArguments(args));
  }
});

test('schedule cancellation interrupts the wait and does not start another run', async () => {
  const controller = new AbortController(), view = fixture();
  assert.equal(await main(['--url', url, '--runs', '0'], { env: {}, fetch: view.fetch, signal: controller.signal,
    wait: async () => { controller.abort(); throw new Error('AbortError'); }, log: { log() {} },
  }), 0);
  assert.equal(view.calls.length, 1);
});
