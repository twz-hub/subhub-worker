import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deliverQueuedWebhook } from '../scripts/webhook-retry-queue.mjs';
import { main } from '../scripts/scheduled-monitor.mjs';

const report = { checkedAt: '2026-12-12T00:00:00.000Z', healthy: false, worker: { status: 'unavailable' },
  metrics: { cookie: 'SECRET_COOKIE' }, alerts: ['WORKER_UNAVAILABLE', 'SECRET_ALERT'], url: 'https://SECRET_SOURCE' };
const now = Date.parse(report.checkedAt);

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
    const options = { enabled: 'true', url: 'https://hooks.invalid/one', path, now, send: async () => 'failed' };
    await deliverQueuedWebhook(report, options);
    await deliverQueuedWebhook({ ...report, checkedAt: '2026-12-12T00:01:00Z' }, { ...options, url: 'https://hooks.invalid/two' });
    let queue = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(queue.entries.length, 1);
    for (let attempt = 1; attempt < 5; attempt++) {
      await deliverQueuedWebhook({ ...report, checkedAt: '2026-12-12T00:01:00Z' }, { ...options, url: 'https://hooks.invalid/two', now: queue.entries[0].nextAt });
      queue = JSON.parse(await readFile(path, 'utf8'));
    }
    assert.equal(queue.entries[0].attempts, 5);
    assert.equal(await deliverQueuedWebhook({ ...report, checkedAt: '2026-12-12T00:01:00Z' },
      { ...options, url: 'https://hooks.invalid/two', now: queue.entries[0].nextAt, send: () => assert.fail('sixth attempt') }), 'failed');
    assert.equal(await deliverQueuedWebhook({ ...report, checkedAt: '2026-12-12T23:59:00Z' },
      { ...options, now: now + 86400000, send: async () => 'sent' }), 'sent');
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).entries, []);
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
    assert.equal(await deliverQueuedWebhook(report, { ...options, send: () => assert.fail('concurrent send') }), 'failed');
    release();
    assert.equal(await pending, 'sent');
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
