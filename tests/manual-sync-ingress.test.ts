import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { FINGERPRINT_VERSION } from '../src/parser';
import type { Env } from '../src/types';
import { sha256 } from '../src/util';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {
      url: 'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true
    };
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);

const { SubHubCoordinator } = await import('../src/coordinator');

const origin = 'https://panel.example.invalid';
const password = 'synthetic-manual-sync-password';
const secret = 'synthetic-manual-sync-session-secret-at-least-32-characters';

class TestD1 {
  readonly sqlite = new DatabaseSync(':memory:');

  constructor() {
    this.sqlite.exec('PRAGMA foreign_keys=ON');
    for (const name of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash', '0007_source_change_outbox',
      '0009_source_change_dead_letters', '0010_source_change_auto_redrive', '0011_source_redrive_policy']) {
      this.sqlite.exec(readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));
    }
  }

  prepare(sql: string) {
    const database = this;
    return {
      sql, args: [] as any[],
      bind(...args: any[]) { this.args = args; return this; },
      async all() { return database.execute(this); },
      async run() { return database.execute(this); },
      async first() { return database.execute(this).results[0] ?? null; },
    };
  }

  execute(statement: { sql: string; args: any[] }) {
    const before = Number(this.sqlite.prepare('SELECT total_changes() AS n').get()!.n);
    const results = this.sqlite.prepare(statement.sql).all(...statement.args);
    const changes = Number(this.sqlite.prepare('SELECT total_changes() AS n').get()!.n) - before;
    return { results, success: true, meta: { changes, rows_read: results.length, rows_written: changes } };
  }

  async batch(statements: Array<{ sql: string; args: any[] }>) {
    this.sqlite.exec('BEGIN');
    try {
      const results = statements.map(statement => this.execute(statement));
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
}

async function fixture(t: TestContext) {
  const db = new TestD1();
  t.after(() => db.sqlite.close());
  for (const [user, role] of [['admin', 'admin'], ['reader', 'user']]) {
    db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
      .run(user, user, await sha256(password), role, '2026-12-12', `synthetic-${user}-version`);
  }
  db.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', String(FINGERPRINT_VERSION));

  const stored = new Map<string, unknown>();
  let alarm: number | null = null;
  const state = {
    blockConcurrencyWhile: (work: () => Promise<void>) => work(),
    storage: {
      get: async (keys: string[]) => new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
      put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
      getAlarm: async () => alarm,
      setAlarm: async (value: number) => { alarm = value; },
    },
  } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  let coordinator = new SubHubCoordinator(state, env);
  const signedCookie = (user: string) => {
    const payload = Buffer.from(JSON.stringify({ id: user, version: `synthetic-${user}-version`, exp: Date.now() + 60_000 })).toString('base64url');
    return '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex');
  };
  const cookie = signedCookie('admin');
  const request = (path: string, body: unknown) => new Request(origin + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie },
    body: JSON.stringify(body),
  });
  const send = async (path: string, body: unknown) => {
    const response = await coordinator.fetch(request(path, body));
    return { response, data: await response.json() as Record<string, any> };
  };
  const get = async (path: string, user: string | null = 'admin') => {
    const response = await coordinator.fetch(new Request(origin + path, {
      headers: user ? { Cookie: signedCookie(user) } : {},
    }));
    return { response, data: await response.json() as Record<string, any> };
  };
  return { db, get coordinator() { return coordinator; }, send, get, cookie,
    restart: () => { coordinator = new SubHubCoordinator(state, env); } };
}

const feed = (label: string) => `trojan://synthetic-password@${label}.example.invalid:443#${label}`;

test('same manual source body is an end-to-end zero-D1-write hash hit with remote HTTP disabled', async t => {
  const view = await fixture(t);
  const originalFetch = globalThis.fetch;
  let networkRequests = 0;
  t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    networkRequests++;
    throw new Error(`UNEXPECTED_NETWORK_REQUEST:${String(args[0])}`);
  });

  const imported = await view.send('/api/nodes/import', {
    mode: 'text', value: feed('stable'), source_url: 'https://manual.example.invalid/feed', name: 'Manual feed',
    subscription_userinfo: 'upload=10;download=20;total=1000',
  });
  assert.equal(imported.response.status, 200);
  const sourceId = imported.data.sub_id as string;
  view.db.sqlite.prepare('UPDATE subscriptions SET last_sync=?,last_attempt=?,traffic_updated=? WHERE id=?')
    .run('2026-11-17 01:00:00', '2026-11-17 01:00:00', '2026-11-17 01:00:00', sourceId);
  const before = Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n);

  const synced = await view.send('/api/subs/sync', { id: sourceId, value: feed('stable'), subscription_userinfo: 'upload=50;download=50;total=1000' });

  assert.equal(synced.response.status, 200);
  assert.equal(synced.data.unchanged, true);
  assert.equal(Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n), before);
  assert.deepEqual(JSON.parse(String(view.db.sqlite.prepare('SELECT traffic FROM subscriptions WHERE id=?').get(sourceId)!.traffic)),
    { upload: 10, download: 20, total: 1000 });
  const refreshed = view.db.sqlite.prepare('SELECT last_sync,last_attempt,traffic_updated FROM subscriptions WHERE id=?').get(sourceId) as any;
  assert.equal(refreshed.last_sync, '2026-11-17 01:00:00');
  assert.equal(refreshed.last_attempt, '2026-11-17 01:00:00');
  assert.equal(refreshed.traffic_updated, '2026-11-17 01:00:00');
  assert.equal(networkRequests, 0);
  globalThis.fetch = originalFetch;
});

test('concurrent identical manual source sync commits once and returns a hash hit for the queued duplicate', async t => {
  const view = await fixture(t);
  const imported = await view.send('/api/nodes/import', {
    mode: 'text', value: feed('before'), source_url: 'https://manual.example.invalid/feed', name: 'Manual feed',
  });
  assert.equal(imported.response.status, 200);
  const sourceId = imported.data.sub_id as string;
  const before = Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n);

  const payload = { id: sourceId, value: feed('after') };
  const results = await Promise.all([
    view.send('/api/subs/sync', payload),
    view.send('/api/subs/sync', payload),
  ]);

  assert.deepEqual(results.map(result => result.response.status).sort(), [200, 429]);
  const accepted = results.find(result => result.response.status === 200)!;
  const busy = results.find(result => result.response.status === 429)!;
  assert.equal(accepted.data.added, 1);
  assert.equal(accepted.data.removed, 1);
  assert.equal(busy.response.headers.get('Retry-After'), '1');
  assert.equal(view.db.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 1);
  assert.equal(Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n) - before, 5,
    'source update, insert, delete, durable notification and delivery acknowledgment');
  const after = Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const retry = await view.send('/api/subs/sync', payload);
  assert.equal(retry.response.status, 200);
  assert.equal(retry.data.unchanged, true);
  assert.equal(Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n), after);
});

test('oversized manual sync body is rejected before mutation or network access', async t => {
  const view = await fixture(t);
  const imported = await view.send('/api/nodes/import', {
    mode: 'text', value: feed('large-body'), source_url: 'https://manual.example.invalid/feed', name: 'Manual feed',
  });
  assert.equal(imported.response.status, 200);
  const sourceId = imported.data.sub_id as string;
  const beforeWrites = Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const beforeHash = view.db.sqlite.prepare('SELECT content_hash FROM subscriptions WHERE id=?').get(sourceId)!.content_hash;
  const response = await view.coordinator.fetch(new Request(origin + '/api/subs/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: view.cookie },
    body: JSON.stringify({ id: sourceId, value: 'x'.repeat(8 * 1024 * 1024 + 1) }),
  }));

  assert.equal(response.status, 400, 'authorized oversized JSON must be rejected by the 8 MiB body limit');
  assert.equal(Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n), beforeWrites);
  assert.equal(view.db.sqlite.prepare('SELECT content_hash FROM subscriptions WHERE id=?').get(sourceId)!.content_hash, beforeHash);
});

test('sync status records hash successes across DO restart and exposes only the stable safe contract', async t => {
  const view = await fixture(t);
  const body = feed('private-node');
  const provider = 'https://manual.example.invalid/private-feed?token=synthetic-provider-secret';
  const imported = await view.send('/api/nodes/import', {
    mode: 'text', value: body, source_url: provider, name: 'Private source label',
  });
  assert.equal(imported.response.status, 200);
  const sourceId = imported.data.sub_id as string;
  for (const ignored of [1, 2]) {
    const synced = await view.send('/api/subs/sync', { id: sourceId, value: body });
    assert.equal(synced.response.status, 200);
    assert.equal(synced.data.unchanged, true);
  }

  const before = await view.get('/api/subs/status');
  assert.equal(before.response.status, 200);
  const source = before.data.sources[0];
  assert.equal(source.id, sourceId);
  assert.equal(source.lastHashHit, 2);
  assert.equal(source.attempts, 2);
  assert.equal(source.successes, 2);
  assert.equal(source.hashHitRate, 1);
  assert.equal(source.observationAvailable, true);
  assert.equal(source.lastError, null);
  assert.equal(source.scheduleReason, 'remote_disabled');
  assert.equal(source.nextSyncAt, null);
  assert.ok(Number.isFinite(Date.parse(source.lastSyncAt)));
  assert.ok(Number.isFinite(Date.parse(source.lastHashHitAt)));
  assert.deepEqual(Object.keys(source).sort(), ['attempts', 'hashHitRate', 'id', 'lastAttemptAt', 'lastContentChangedAt',
    'lastError', 'lastHashHit', 'lastHashHitAt', 'lastSyncAt', 'nextSyncAt', 'observationAvailable', 'observedSince',
    'scheduleReason', 'successes'].sort());
  const serialized = JSON.stringify(before.data);
  for (const sensitive of [body, provider, 'synthetic-password', 'Private source label', 'synthetic-provider-secret', 'content_hash', 'node_ids']) {
    assert.equal(serialized.includes(sensitive), false);
  }

  view.restart();
  const after = await view.get('/api/subs/status');
  assert.equal(after.response.status, 200);
  assert.deepEqual(after.data, before.data);
  assert.equal((await view.get('/api/subs/status', 'reader')).response.status, 403);
  assert.equal((await view.get('/api/subs/status', null)).response.status, 401);
});

test('manual sync admission remains enforced after DO restart and rejected requests leave D1 unchanged', async t => {
  const view = await fixture(t);
  const body = feed('rate-limited');
  const imported = await view.send('/api/nodes/import', {
    mode: 'text', value: body, source_url: 'https://manual.example.invalid/feed', name: 'Manual feed',
  });
  assert.equal(imported.response.status, 200);
  const sourceId = imported.data.sub_id as string;
  const before = Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  for (let requestIndex = 0; requestIndex < 19; requestIndex++) {
    const synced = await view.send('/api/subs/sync', { id: sourceId, value: body });
    assert.equal(synced.response.status, 200);
    assert.equal(synced.data.unchanged, true);
  }
  assert.equal(Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n), before);

  view.restart();
  const denied = await view.send('/api/subs/sync', { id: sourceId, value: feed('must-not-write') });
  assert.equal(denied.response.status, 429);
  const retry = Number(denied.response.headers.get('Retry-After'));
  assert.ok(retry >= 1 && retry <= 60);
  assert.equal(denied.data.retry_after, retry);
  assert.equal(Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n), before);
  const status = await view.get('/api/subs/status');
  assert.equal(status.response.status, 200);
  assert.equal(status.data.sources[0].attempts, 19);
  assert.equal(status.data.sources[0].lastHashHit, 19);
});

test('manual sync failures expose a fixed parse error and a later hash success clears it', async t => {
  const view = await fixture(t);
  const body = feed('parse-health');
  const imported = await view.send('/api/nodes/import', {
    mode: 'text', value: body, source_url: 'https://manual.example.invalid/feed', name: 'Manual feed',
  });
  assert.equal(imported.response.status, 200);
  const sourceId = imported.data.sub_id as string;
  const before = Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const malformed = 'trojan://synthetic-private-password@private.example.invalid:invalid#private-name';
  const rejected = await view.send('/api/subs/sync', { id: sourceId, value: `${body}\n${malformed}` });
  assert.equal(rejected.response.status, 400);
  assert.equal(Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n), before);
  const failed = await view.get('/api/subs/status');
  const failedSource = failed.data.sources[0];
  assert.equal(failedSource.attempts, 1);
  assert.equal(failedSource.successes, 0);
  assert.equal(failedSource.lastError.code, 'parse_failed');
  assert.ok(Number.isFinite(Date.parse(failedSource.lastError.at)));
  for (const sensitive of ['synthetic-private-password', 'private.example.invalid', 'private-name', malformed]) {
    assert.equal(JSON.stringify(failed.data).includes(sensitive), false);
  }

  const recovered = await view.send('/api/subs/sync', { id: sourceId, value: body });
  assert.equal(recovered.response.status, 200);
  assert.equal(recovered.data.unchanged, true);
  const healthy = await view.get('/api/subs/status');
  assert.equal(healthy.data.sources[0].lastError, null);
  assert.equal(healthy.data.sources[0].attempts, 2);
  assert.equal(healthy.data.sources[0].successes, 1);
  assert.equal(healthy.data.sources[0].lastHashHit, 1);
  assert.equal(Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n), before);
});

test('saved-source preview is a read-only exact plan and its fingerprint binds the apply', async t => {
  const view = await fixture(t);
  const provider = 'https://manual.example.invalid/feed?token=synthetic-provider-secret';
  const imported = await view.send('/api/nodes/import', { mode: 'text', value: feed('before-preview'), source_url: provider,
    name: 'Private source name' });
  assert.equal(imported.response.status, 200);
  const sourceId = imported.data.sub_id as string;
  const candidate = feed('after-preview');
  const beforePreview = Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const preview = await view.send('/api/subs/sync/preview', { id: sourceId, value: candidate,
    subscription_userinfo: 'upload=50;download=60;total=1000;token=synthetic-traffic-secret' });
  assert.equal(preview.response.status, 200);
  assert.equal(preview.data.scope, 'saved_subscription_sync_preview');
  assert.equal(preview.data.dryRun, true);
  assert.equal(preview.data.mutationsPerformed, false);
  assert.equal(preview.data.action, 'apply');
  assert.match(preview.data.expectedFingerprint, /^[a-f0-9]{64}$/);
  assert.deepEqual(preview.data.summary, { added: 1, removed: 1, renamed: 0, retained: 0, linked: 0, unlinked: 0,
    skipped: 0, nameConflicts: 0 });
  assert.deepEqual(preview.data.added, { total: 1, items: [{ name: 'after-preview', type: 'trojan' }], truncated: 0 });
  assert.deepEqual(preview.data.removed.items.map((item: any) => item.name), ['before-preview']);
  assert.equal(Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n), beforePreview,
    'preview must not mutate D1 business data');
  const serializedPreview = JSON.stringify(preview.data);
  for (const sensitive of [provider, 'synthetic-password', 'synthetic-provider-secret', 'synthetic-traffic-secret', candidate,
    'server', 'port', 'password']) assert.equal(serializedPreview.includes(sensitive), false);

  const applied = await view.send('/api/subs/sync', { id: sourceId, value: candidate,
    subscription_userinfo: 'upload=50;download=60;total=1000;token=synthetic-traffic-secret',
    expectedFingerprint: preview.data.expectedFingerprint });
  assert.equal(applied.response.status, 200);
  assert.equal(applied.data.added, 1);
  assert.equal(applied.data.removed, 1);
  assert.deepEqual(applied.data.change.counts, { added: 1, removed: 1, renamed: 0, retained: 0, linked: 0, unlinked: 0,
    nameConflicts: 0 });

  view.db.sqlite.prepare('UPDATE subscriptions SET last_sync=?,last_attempt=?,traffic=?,traffic_updated=? WHERE id=?')
    .run('2026-11-17 01:00:00', '2026-11-17 01:00:00', '{"total":1000}', '2026-11-17 01:00:00', sourceId);
  const beforeUnchanged = Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const unchanged = await view.send('/api/subs/sync/preview', { id: sourceId, value: candidate,
    subscription_userinfo: 'upload=61;download=62;total=1000' });
  assert.equal(unchanged.response.status, 200);
  assert.equal(unchanged.data.action, 'unchanged');
  const unchangedApply = await view.send('/api/subs/sync', { id: sourceId, value: candidate,
    subscription_userinfo: 'upload=61;download=62;total=1000',
    expectedFingerprint: unchanged.data.expectedFingerprint });
  assert.equal(unchangedApply.response.status, 200);
  assert.equal(unchangedApply.data.unchanged, true);
  const refreshed = view.db.sqlite.prepare('SELECT last_sync,last_attempt,traffic,traffic_updated FROM subscriptions WHERE id=?').get(sourceId) as any;
  assert.equal(refreshed.last_sync, '2026-11-17 01:00:00');
  assert.equal(refreshed.last_attempt, '2026-11-17 01:00:00');
  assert.deepEqual(JSON.parse(refreshed.traffic), { total: 1000 });
  assert.equal(refreshed.traffic_updated, '2026-11-17 01:00:00');
  assert.equal(Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n), beforeUnchanged);
});

test('a stale source-sync preview fingerprint rejects with zero D1 writes while legacy sync remains available', async t => {
  const view = await fixture(t);
  const imported = await view.send('/api/nodes/import', { mode: 'text', value: feed('stale-before'),
    source_url: 'https://manual.example.invalid/stale', name: 'Stale source' });
  assert.equal(imported.response.status, 200);
  const sourceId = imported.data.sub_id as string;
  const candidate = feed('stale-candidate');
  const preview = await view.send('/api/subs/sync/preview', { id: sourceId, value: candidate });
  assert.equal(preview.response.status, 200);
  const intervening = await view.send('/api/subs/sync', { id: sourceId, value: feed('intervening') });
  assert.equal(intervening.response.status, 200);
  const beforeStaleApply = Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const stale = await view.send('/api/subs/sync', { id: sourceId, value: candidate,
    expectedFingerprint: preview.data.expectedFingerprint });
  assert.equal(stale.response.status, 409);
  assert.equal(Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n), beforeStaleApply);
  const legacy = await view.send('/api/subs/sync', { id: sourceId, value: candidate });
  assert.equal(legacy.response.status, 200);
});

test('source preview models shared-node unlink and pinned rename policy without applying either change', async t => {
  const view = await fixture(t);
  const stableBefore = 'trojan://same-password@stable.example.invalid:443#before-name';
  const stableAfter = 'trojan://same-password@stable.example.invalid:443#after-name';
  const first = await view.send('/api/nodes/import', { mode: 'text', value: stableBefore,
    source_url: 'https://manual.example.invalid/shared-one', name: 'First source' });
  const second = await view.send('/api/nodes/import', { mode: 'text', value: stableBefore,
    source_url: 'https://manual.example.invalid/shared-two', name: 'Second source' });
  assert.equal(first.response.status, 200);
  assert.equal(second.response.status, 200);
  const sourceId = first.data.sub_id as string;
  const nodeId = String(view.db.sqlite.prepare('SELECT id FROM nodes').get()!.id);
  const sharedPreview = await view.send('/api/subs/sync/preview', { id: sourceId, value: feed('replacement') });
  assert.equal(sharedPreview.response.status, 200);
  assert.equal(sharedPreview.data.summary.removed, 0);
  assert.equal(sharedPreview.data.summary.unlinked, 1);
  assert.deepEqual(sharedPreview.data.unlinked.items.map((item: any) => item.id), [nodeId]);

  const policy = await view.send('/api/settings', { node_merge_policy: { nameConflict: 'preserve-pinned', countryConflict: 'follow-name' } });
  assert.equal(policy.response.status, 200);
  view.db.sqlite.prepare('UPDATE nodes SET pinned=1 WHERE id=?').run(nodeId);
  const pinnedPreview = await view.send('/api/subs/sync/preview', { id: sourceId, value: stableAfter });
  assert.equal(pinnedPreview.response.status, 200);
  assert.equal(pinnedPreview.data.summary.renamed, 0);
  assert.equal(pinnedPreview.data.retained.total, 1);
  assert.equal(pinnedPreview.data.renamed.total, 0);
  assert.equal(view.db.sqlite.prepare('SELECT name FROM nodes WHERE id=?').get(nodeId)!.name, 'before-name');
});

test('damaged saved-source membership fails closed without preview or apply writes', async t => {
  const view = await fixture(t);
  const imported = await view.send('/api/nodes/import', { mode: 'text', value: feed('damaged-membership'),
    source_url: 'https://manual.example.invalid/damaged-membership', name: 'Damaged source' });
  assert.equal(imported.response.status, 200);
  const sourceId = imported.data.sub_id as string;
  view.db.sqlite.prepare('UPDATE subscriptions SET node_ids=? WHERE id=?').run('{not-json', sourceId);
  const beforeFailedOperations = Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n);

  const preview = await view.send('/api/subs/sync/preview', { id: sourceId, value: feed('candidate') });
  assert.equal(preview.response.status, 503);
  const apply = await view.send('/api/subs/sync', { id: sourceId, value: feed('candidate') });
  assert.equal(apply.response.status, 503);
  assert.equal(Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n), beforeFailedOperations);
});
