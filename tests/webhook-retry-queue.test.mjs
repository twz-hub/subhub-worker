import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { deliverQueuedWebhook, queuedReport } from '../scripts/webhook-retry-queue.mjs';
import { main } from '../scripts/scheduled-monitor.mjs';

const report = { checkedAt: '2026-12-12T00:00:00.000Z', healthy: false, worker: { status: 'unavailable' },
  metrics: { cookie: 'SECRET_COOKIE' }, alerts: ['WORKER_UNAVAILABLE', 'SECRET_ALERT'], url: 'https://SECRET_SOURCE' };
const now = Date.parse(report.checkedAt);

test('queued report rejects impossible calendar timestamps', () => {
  assert.equal(queuedReport({ ...report, checkedAt: '2026-02-30T12:00:00Z' }).checkedAt, null);
  assert.equal(queuedReport({ ...report, checkedAt: '2024-02-29T12:00:00Z' }).checkedAt, '2024-02-29T12:00:00.000Z');
});

async function fixture(run) {
  const directory = await mkdtemp(join(tmpdir(), 'subhub-webhook-'));
  try { await run(join(directory, 'queue.json')); } finally { await rm(directory, { recursive: true, force: true }); }
}

test('webhook queue defaults off without touching disk or calling sender', async () => {
  await fixture(async path => {
    assert.equal(await deliverQueuedWebhook(report, { path, send: () => assert.fail('send') }), 'disabled');
    await assert.rejects(stat(path), { code: 'ENOENT' });
  });
});

test('relative queue paths fail closed without delivering or creating queue state', async () => {
  await fixture(async path => {
    const calls = [];
    const relativePath = relative(process.cwd(), path);
    const result = await deliverQueuedWebhook(report, {
      enabled: 'true', url: 'https://hooks.invalid/notify', path: relativePath, now,
      send: async () => { calls.push(true); return 'sent'; },
    });

    assert.equal(result, 'failed');
    assert.deepEqual(calls, []);
    await assert.rejects(stat(relativePath), { code: 'ENOENT' });
  });
});

test('persistent retries back off across restarts with stable key and sanitized data', async () => {
  await fixture(async path => {
    const calls = [], options = { enabled: 'true', url: 'https://hooks.invalid/SECRET_HOOK?key=SECRET_TOKEN', path, now,
      send: async (value, delivery) => { calls.push({ value, delivery }); return 'failed'; } };
    assert.equal(await deliverQueuedWebhook(report, options), 'queued');
    const stored = await readFile(path, 'utf8'), queue = JSON.parse(stored);
    assert.doesNotMatch(stored, /SECRET|hooks.invalid/);
    assert.equal(queue.entries[0].attempts, 1);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal(await deliverQueuedWebhook(report, options), 'queued');
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(await readFile(path, 'utf8')).entries.length, 1);
    const retryAt = queue.entries[0].nextAt;
    assert.equal(await deliverQueuedWebhook(report, { ...options, now: retryAt,
      send: async (value, delivery) => { calls.push({ value, delivery }); return 'sent'; } }), 'sent');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].delivery.idempotencyKey, calls[1].delivery.idempotencyKey);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).entries, []);
  });
});

test('health recovery codes survive queue sanitization and a durable retry', async () => {
  await fixture(async path => {
    const recoveries = ['HEALTH_LATENCY_RECOVERED', 'HEALTH_SUCCESS_RATE_RECOVERED'];
    const recovery = { ...report, healthy: true, worker: { status: 'ok' }, alerts: [],
      notices: [...recoveries, 'SUBSCRIPTION_SYNC_HASH_HIT_HIGH', 'UNKNOWN_EVENT'] };
    const options = { enabled: 'true', url: 'https://hooks.invalid/', path, now };
    assert.equal(await deliverQueuedWebhook(recovery, { ...options, send: async () => 'failed' }), 'queued');
    const [pending] = JSON.parse(await readFile(path, 'utf8')).entries;
    assert.deepEqual(pending.report.alerts, []);
    assert.deepEqual(pending.report.notices, recoveries);
    assert.equal(pending.report.alertSeverity, 'notice');
    const sent = [];
    assert.equal(await deliverQueuedWebhook(recovery, { ...options, now: pending.nextAt,
      send: async (payload, delivery) => { sent.push({ payload, delivery }); return 'sent'; } }), 'sent');
    assert.deepEqual(sent, [{ payload: pending.report, delivery: { idempotencyKey: pending.id } }]);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).entries, []);
  });
});

test('retries accept previously stored recovery codes in legacy alerts without dropping the entry', async () => {
  await fixture(async path => {
    const url = 'https://hooks.invalid/test';
    const target = createHash('sha256').update(url).digest('hex');
    const id = createHash('sha256').update('legacy-recovery').digest('hex');
    const stored = { checkedAt: report.checkedAt, healthy: false, worker: { status: 'ok' }, metrics: { status: 'omitted' },
      alerts: ['HEALTH_LATENCY_RECOVERED'], alertSeverity: 'alert' };
    const queue = { version: 1, entries: [{ id, target, createdAt: now - 60000, nextAt: now, attempts: 1, report: stored }],
      alertState: { target, streams: [{ code: 'HEALTH_LATENCY_RECOVERED', lastEventAt: now - 60000,
        lastNotifiedAt: now - 60000, severity: 'alert', events: [now - 60000] }] } };
    await writeFile(path, JSON.stringify(queue), { mode: 0o600 });
    const calls = [];
    assert.equal(await deliverQueuedWebhook(stored, { enabled: 'true', url, path, now,
      send: async (payload, delivery) => { calls.push({ payload, delivery }); return 'sent'; } }), 'sent');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].delivery.idempotencyKey, id);
    assert.deepEqual(calls[0].payload, stored);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).entries, []);
  });
});

test('health recovery notifications do not lower concurrent alert severity', async () => {
  await fixture(async path => {
    const reportWithBoth = { ...report, alerts: ['PUBLIC_SMOKE_FAILED'], notices: ['HEALTH_LATENCY_RECOVERED'] };
    let delivered;
    assert.equal(await deliverQueuedWebhook(reportWithBoth, { enabled: 'true', url: 'https://hooks.invalid/test', path, now,
      send: async value => { delivered = value; return 'sent'; } }), 'sent');
    assert.deepEqual(delivered.alerts, ['PUBLIC_SMOKE_FAILED']);
    assert.deepEqual(delivered.notices, ['HEALTH_LATENCY_RECOVERED']);
    assert.equal(delivered.alertSeverity, 'critical');
  });
});

test('a new alert does not resend a suppressed recovery notice', async () => {
  await fixture(async path => {
    const calls = [], options = { enabled: 'true', url: 'https://hooks.invalid/test', path, now,
      send: async payload => { calls.push(payload); return 'sent'; } };
    const recovery = { ...report, alerts: [], notices: ['HEALTH_SUCCESS_RATE_RECOVERED'] };
    assert.equal(await deliverQueuedWebhook(recovery, options), 'sent');
    assert.equal(await deliverQueuedWebhook({ ...recovery, alerts: ['HEALTH_LATENCY_HIGH'] },
      { ...options, now: now + 60000 }), 'sent');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].alerts, ['HEALTH_LATENCY_HIGH']);
    assert.equal(calls[1].notices, undefined);
    assert.equal(calls[1].alertSeverity, 'alert');
  });
});

test('same-source alert repeats merge, cooldown suppresses sends, and sustained events escalate', async () => {
  await fixture(async path => {
    const calls = [], options = { enabled: 'true', url: 'https://hooks.invalid/', path, now,
      send: async (value, delivery) => { calls.push({ value, delivery }); return 'sent'; } };
    const sendAt = async offset => deliverQueuedWebhook({ ...report, alerts: ['SUBSCRIPTION_SYNC_STALE', 'SUBSCRIPTION_SYNC_STALE'] },
      { ...options, now: now + offset });

    assert.equal(await sendAt(0), 'sent');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].value.alerts, ['SUBSCRIPTION_SYNC_STALE']);
    assert.equal(calls[0].value.alertSeverity, 'alert');
    assert.equal(await sendAt(5 * 60_000), 'suppressed');
    assert.equal(calls.length, 1);
    assert.equal(await sendAt(10 * 60_000), 'sent');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].value.alertSeverity, 'critical');
    assert.equal(await sendAt(30 * 60_000), 'sent');
    assert.equal(calls.length, 3);
    assert.equal(calls[2].value.alertSeverity, 'critical');

    const state = JSON.parse(await readFile(path, 'utf8')).alertState;
    assert.equal(state.streams.length, 1);
    assert.equal(state.streams[0].code, 'SUBSCRIPTION_SYNC_STALE');
    assert.equal(state.streams[0].events.length, 3);
  });
});

test('dedupe and cooldown state is isolated by alert code and destination', async () => {
  await fixture(async path => {
    const calls = [], options = { enabled: 'true', url: 'https://hooks.invalid/one', path, now,
      send: async value => { calls.push(value); return 'sent'; } };
    assert.equal(await deliverQueuedWebhook({ ...report, alerts: ['WORKER_UNAVAILABLE'] }, options), 'sent');
    assert.equal(await deliverQueuedWebhook({ ...report, alerts: ['WORKER_UNAVAILABLE', 'PUBLIC_SMOKE_FAILED'] },
      { ...options, now: now + 1000 }), 'sent');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].alerts, ['PUBLIC_SMOKE_FAILED']);
    assert.equal(await deliverQueuedWebhook({ ...report, alerts: ['WORKER_UNAVAILABLE'] },
      { ...options, url: 'https://hooks.invalid/two', now: now + 2000 }), 'sent');
    assert.equal(calls.length, 3);
  });
});

async function fillQueue(path, targetUrl, firstDue = false) {
  const target = createHash('sha256').update(new URL(targetUrl).href).digest('hex');
  const entries = Array.from({ length: 64 }, (_, index) => ({
    id: createHash('sha256').update(String(index)).digest('hex'), target, createdAt: now,
    nextAt: firstDue && index === 0 ? now : now + 60000, attempts: 0,
    report: queuedReport({ ...report, checkedAt: new Date(now - index).toISOString(), alerts: [] }),
  }));
  await writeFile(path, JSON.stringify({ version: 1, entries, alertState: { target, streams: [] } }), { mode: 0o600 });
}

test('fixed code severity overrides caller input and a full queue does not consume cooldown', async () => {
  await fixture(async path => {
    const targetUrl = 'https://hooks.invalid/full';
    await fillQueue(path, targetUrl);
    const event = { checkedAt: new Date(now).toISOString(), healthy: false, worker: { status: 'ok' },
      alerts: ['METRICS_UNAVAILABLE'], alertSeverity: 'critical' };
    const options = { enabled: 'true', url: targetUrl, path, now };
    assert.equal(await deliverQueuedWebhook(event, { ...options, send: async () => 'sent' }), 'failed');
    let queue = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(queue.alertState.streams.length, 0);
    queue.entries.pop();
    await writeFile(path, JSON.stringify(queue), { mode: 0o600 });
    const calls = [];
    assert.equal(await deliverQueuedWebhook(event, { ...options, send: async payload => {
      calls.push(payload);
      return 'sent';
    } }), 'queued');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].alertSeverity, 'alert');
    queue = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(queue.entries.length, 63);
    assert.equal(queue.alertState.streams.length, 1);
  });
});

test('a deferred alert is not marked notified on disk before its queue entry fits', async () => {
  await fixture(async path => {
    const url = 'https://test.invalid/webhook';
    await fillQueue(path, url, true);
    let duringSend;
    const result = await deliverQueuedWebhook(report, { enabled: 'true', url, path, now, send: async () => {
      duringSend = JSON.parse(await readFile(path, 'utf8'));
      return 'sent';
    } });
    assert.equal(result, 'queued');
    assert.equal(duringSend.entries.length, 64);
    assert.equal(duringSend.alertState.streams.length, 0);
    const saved = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(saved.entries.length, 64);
    assert.deepEqual(saved.entries.at(-1).report.alerts, ['WORKER_UNAVAILABLE']);
    assert.equal(saved.alertState.streams[0].lastNotifiedAt, now);
  });
});

test('invalid targets and corrupt queues fail closed with no delivery or secret output', async () => {
  await fixture(async path => {
    const options = { enabled: 'true', url: 'https://hooks.invalid/', path, now, send: () => assert.fail('send') };
    assert.equal(await deliverQueuedWebhook(report, { ...options, url: 'http://hooks.invalid/' }), 'failed');
    await writeFile(path, 'SECRET_CORRUPT');
    assert.equal(await deliverQueuedWebhook(report, options), 'failed');
    assert.equal(await readFile(path, 'utf8'), 'SECRET_CORRUPT');
  });
});

test('target change discards old deliveries and bounded retry exhaustion expires entries', async () => {
  await fixture(async path => {
    const baseNow = Date.now();
    const options = { enabled: 'true', url: 'https://hooks.invalid/one', path, now: baseNow, send: async () => 'failed' };
    await deliverQueuedWebhook(report, options);
    await deliverQueuedWebhook({ ...report, checkedAt: '2026-12-12T00:01:00Z' }, { ...options, url: 'https://hooks.invalid/two', now: baseNow + 1000 });
    let queue = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(queue.entries.length, 1);
    for (let attempt = 1; attempt < 5; attempt++) {
      await deliverQueuedWebhook({ ...report, checkedAt: '2026-12-12T00:01:00Z' }, { ...options, url: 'https://hooks.invalid/two', now: queue.entries[0].nextAt });
      queue = JSON.parse(await readFile(path, 'utf8'));
    }
    assert.equal(queue.entries[0].attempts, 5);
    const deliveries = [];
    assert.equal(await deliverQueuedWebhook({ ...report, checkedAt: '2026-12-12T00:01:00Z', alerts: [] },
      { ...options, url: 'https://hooks.invalid/two', now: queue.entries[0].nextAt,
        send: async value => { deliveries.push(value); return 'sent'; } }), 'failed');
    assert.equal(deliveries.length, 1);
    assert.deepEqual(deliveries[0].alerts, []);
    assert.equal(deliveries[0].alertSeverity, 'notice');
    assert.equal(await deliverQueuedWebhook({ ...report, checkedAt: '2026-12-12T23:59:00Z' },
      { ...options, now: baseNow + 86400000, send: async () => 'sent' }), 'sent');
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).entries, []);
  });
});

test('exhausted retries release bounded queue capacity and never block a fresh alert', async () => {
  await fixture(async path => {
    const targetUrl = 'https://hooks.invalid/exhausted';
    const target = createHash('sha256').update(targetUrl).digest('hex');
    const deadLetters = Array.from({ length: 64 }, (_, index) => {
      const value = { checkedAt: new Date(now - index).toISOString(), healthy: false,
        worker: { status: 'unavailable' }, metrics: { status: 'omitted' }, alerts: ['METRICS_UNAVAILABLE'], alertSeverity: 'alert' };
      return { id: createHash('sha256').update(String(index)).digest('hex'), target, createdAt: now - 1000,
        nextAt: now - 1, attempts: 5, report: value };
    });
    await writeFile(path, JSON.stringify({ version: 1, entries: deadLetters, alertState: { target, streams: [] } }), { mode: 0o600 });
    const calls = [];
    const result = await deliverQueuedWebhook({ ...report, alerts: ['METRICS_UNAVAILABLE'] }, {
      enabled: 'true', url: targetUrl, path, now, send: async value => { calls.push(value); return 'sent'; },
    });
    assert.equal(result, 'failed');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].alerts, ['METRICS_UNAVAILABLE']);
    const queue = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(queue.entries.length, 0);
  });
});

test('concurrent monitor processes share an exclusive queue lock', async () => {
  await fixture(async path => {
    let release, entered;
    const enteredSend = new Promise(resolve => { entered = resolve; });
    const paused = new Promise(resolve => { release = resolve; });
    const options = { enabled: 'true', url: 'https://hooks.invalid/', path, now };
    const pending = deliverQueuedWebhook(report, { ...options, send: async () => { entered(); await paused; return 'sent'; } });
    await enteredSend;
    let concurrentAttempts = 0;
    assert.equal(await deliverQueuedWebhook(report, { ...options, send: () => { concurrentAttempts++; return 'sent'; } }), 'failed');
    assert.equal(concurrentAttempts, 0);
    release();
    assert.equal(await pending, 'sent');
  });
});

test('legacy queue locks recover dead owners but reject live and malformed owners', async () => {
  await fixture(async path => {
    const lock = path + '.lock';
    let sends = 0;
    const options = { enabled: 'true', url: 'https://hooks.invalid/', path, now,
      send: async () => { sends++; return 'sent'; } };
    for (const owner of [String(process.pid), '', 'malformed']) {
      await writeFile(lock, owner, { mode: 0o600 });
      assert.equal(await deliverQueuedWebhook(report, options), 'failed');
      assert.equal(await readFile(lock, 'utf8'), owner);
    }
    assert.equal(sends, 0);
    await writeFile(lock, '2000000000', { mode: 0o600 });
    assert.equal(await deliverQueuedWebhook(report, options), 'sent');
    assert.equal(sends, 1);
    await assert.rejects(stat(lock), { code: 'ENOENT' });
  });
});

test('an interrupted queue release leaves a recoverable empty directory, not a reusable malformed lock', async () => {
  await fixture(async path => {
    const lock = path + '.lock';
    let sends = 0;
    const options = { enabled: 'true', url: 'https://hooks.invalid/', path, now,
      send: async () => { sends++; return 'sent'; } };
    await mkdir(lock);
    assert.equal(await deliverQueuedWebhook(report, options), 'sent');
    await mkdir(lock);
    await writeFile(join(lock, 'unknown'), '');
    assert.equal(await deliverQueuedWebhook({ ...report, alerts: ['METRICS_UNAVAILABLE'] }, options), 'failed');
    assert.equal(sends, 1);
    assert.deepEqual(await readdir(lock), ['unknown']);
  });
});

test('queue cleanup reports lost ownership and preserves a replacement lock', async () => {
  await fixture(async path => {
    const lock = path + '.lock', replacement = `${process.pid}-${randomUUID()}`;
    const result = await deliverQueuedWebhook(report, { enabled: 'true', url: 'https://hooks.invalid/', path, now,
      send: async () => {
        await rename(lock, lock + '.old');
        await mkdir(lock);
        await writeFile(join(lock, replacement), '');
        return 'sent';
      } });
    assert.equal(result, 'failed');
    assert.deepEqual(await readdir(lock), [replacement]);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).entries, []);
  });
});

test('concurrent stale-lock reclaimers never enter the queue sender together', { timeout: 5000 }, async () => {
  await fixture(async path => {
    const lock = path + '.lock';
    await mkdir(lock);
    await writeFile(join(lock, `2000000000-${randomUUID()}`), '');
    let release;
    const paused = new Promise(resolve => { release = resolve; });
    let sends = 0;
    const options = { enabled: 'true', url: 'https://hooks.invalid/', path, now,
      send: async () => {
        if (++sends === 1) await paused;
        return 'sent';
      } };
    const first = deliverQueuedWebhook(report, options);
    const second = deliverQueuedWebhook({ ...report, alerts: ['METRICS_UNAVAILABLE'],
      checkedAt: new Date(now + 1).toISOString() }, options);
    const earliest = await Promise.race([first, second]);
    release();
    const results = await Promise.all([first, second]);
    assert.equal(earliest, 'failed');
    assert.equal(sends, 1);
    assert.deepEqual(results.sort(), ['failed', 'sent']);
    await assert.rejects(stat(lock), { code: 'ENOENT' });
  });
});

test('scheduled monitor opt-in queue sets idempotency header and preserves default disabled webhook', async () => {
  await fixture(async path => {
    const messages = [], calls = [];
    const options = { env: { SUBHUB_MONITOR_WEBHOOK_QUEUE_FILE: path }, log: { log: value => messages.push(JSON.parse(value)) },
      fetch: async (url, request) => {
        calls.push({ url, request });
        if (request.method === 'POST') return new Response(null, { status: 204 });
        return Response.json({ ok: true, service: 'subhub-worker', scope: 'worker' });
      } };
    assert.equal(await main(['--url', 'https://subhub.invalid'], options), 0);
    assert.equal(messages[0].notification, 'disabled');
    assert.equal(calls.length, 1);
    await assert.rejects(stat(path), { code: 'ENOENT' });
    options.env.SUBHUB_MONITOR_WEBHOOK_ENABLED = 'true';
    options.env.SUBHUB_MONITOR_WEBHOOK_URL = 'https://hooks.invalid/SECRET_TOKEN';
    assert.equal(await main(['--url', 'https://subhub.invalid'], options), 0);
    assert.equal(messages[1].notification, 'sent');
    const post = calls.find(call => call.request.method === 'POST');
    assert.match(post.request.headers['Idempotency-Key'], /^[a-f0-9]{64}$/);
    assert.equal(post.request.redirect, 'manual');
    assert.doesNotMatch(post.request.body, /SECRET_TOKEN/);
  });
});

test('scheduled monitor refuses enabled webhook delivery without persistent policy state', async () => {
  const messages = [], calls = [];
  const result = await main(['--url', 'https://subhub.invalid'], {
    env: { SUBHUB_MONITOR_WEBHOOK_ENABLED: 'true', SUBHUB_MONITOR_WEBHOOK_URL: 'https://hooks.invalid/' },
    log: { log: value => messages.push(JSON.parse(value)) },
    fetch: async (url, request) => { calls.push({ url, request }); return Response.json({ ok: true,
      service: 'subhub-worker', scope: 'worker' }); },
  });
  assert.equal(result, 1);
  assert.equal(messages[0].notification, 'failed');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].request.method, 'GET');
});
