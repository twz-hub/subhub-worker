import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { FINGERPRINT_VERSION } from '../src/parser';
import { createSchedulerState } from '../src/scheduler';
import { appendExportExecutionHistory } from '../src/export-execution-history';
import type { Env } from '../src/types';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true };
    if (specifier === 'cloudflare:sockets') return { url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET")}', shortCircuit: true };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');
const origin = 'https://panel.example.invalid';
const token = 'sk-' + 'a'.repeat(32);
const policy = { version: 1, enabled: true, nodeAffinities: { 'node-us': { regions: ['US'], carriers: ['carrier-a'] } } };

function fixture(context: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash', '0005_backup_integrity']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  for (const [id, role] of [['admin', 'admin'], ['reader', 'user']]) sqlite.prepare(
    'INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)').run(id, id, 'unused', role, '', 'v1');
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', JSON.stringify(FINGERPRINT_VERSION));
  for (const country of ['JP', 'US']) {
    const id = 'node-' + country.toLowerCase();
    const detail = { type: 'trojan', server: id + '.example.invalid', port: 443, password: 'synthetic-only', tls: true };
    sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,created) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, id, JSON.stringify(detail), 'trojan', detail.server, 443, id, country, '');
  }
  sqlite.prepare('INSERT INTO tokens(id,token,created) VALUES(?,?,?)').run('distribution-token', token, '');
  const queries: string[] = [];
  const changes = () => Number(sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const execute = (sql: string, args: any[]) => {
    queries.push(sql);
    const before = changes(), results = sqlite.prepare(sql).all(...args);
    return { results, success: true, meta: { changes: changes() - before, rows_written: changes() - before, rows_read: results.length } };
  };
  const db = { prepare(sql: string) {
    let args: any[] = [];
    const statement = { bind(...values: any[]) { args = values; return statement; },
      all: async () => execute(sql, args), run: async () => execute(sql, args), first: async () => execute(sql, args).results[0] ?? null };
    return statement;
  }, async batch(statements: Array<{ all(): Promise<unknown> }>) { return Promise.all(statements.map(statement => statement.all())); } };
  const stored = new Map<string, unknown>();
  let alarm: number | null = null;
  let failedTransactions = 0;
  let storage: any;
  storage = {
    get: async (keys: string[] | string) => typeof keys === 'string' ? structuredClone(stored.get(keys))
      : new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
    put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
    delete: async (keys: string[] | string) => { for (const key of typeof keys === 'string' ? [keys] : keys) stored.delete(key); },
    transaction: async (work: (transaction: any) => Promise<unknown>) => {
      if (failedTransactions > 0) { failedTransactions--; throw new Error('injected transient transaction failure'); }
      return work(storage);
    },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  };
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage } as unknown as DurableObjectState;
  const secret = 'synthetic-backend-policy-secret-at-least-32-characters';
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  let coordinator = new SubHubCoordinator(state, env);
  return { sqlite, queries, changes, stored, env, failNextTransaction() { failedTransactions++; },
    restart() { coordinator = new SubHubCoordinator(state, env); },
    alarm: () => coordinator.alarm(),
    call(path: string, options: { account?: string; body?: unknown; etag?: string } = {}) {
      const headers = new Headers({ Origin: origin });
      if (options.account) {
        const payload = Buffer.from(JSON.stringify({ id: options.account, version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
        headers.set('Cookie', '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex'));
      }
      if (options.body !== undefined) headers.set('Content-Type', 'application/json');
      if (options.etag) headers.set('If-None-Match', options.etag);
      return coordinator.fetch(new Request(origin + path, { method: options.body === undefined ? 'GET' : 'POST', headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }) }));
    },
  };
}

test('policy APIs deny anonymous and ordinary users before reading inventory or policy data', async context => {
  const view = fixture(context), before = view.changes();
  for (const account of [undefined, 'reader']) for (const path of ['/api/distribution/order', '/api/retention']) {
    for (const body of [undefined, { policy: path.endsWith('order') ? policy : { mode: 'compact' } }]) {
      assert.equal((await view.call(path, { account, body })).status, account ? 403 : 401);
    }
  }
  assert.equal(view.changes(), before);
  assert.ok(view.queries.every(sql => !/FROM nodes/.test(sql)));
  assert.equal(view.stored.has('backend-policies'), true);
});

test('preset share batch updates persist through one coordinator transaction', async context => {
  const view = fixture(context);
  const created = await view.call('/api/audit/filter-presets/shares', { account: 'admin', body: {
    action: 'create', expectedStateRevision: 0, ttlMinutes: 60, maxUses: 2,
    bundle: { version: 1, presets: [{ id: 'shared', name: 'Shared preset', filters: { status: 500 } }] },
  } });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  const expiresAt = createdBody.share.createdAt + 2 * 60 * 60_000;
  const updated = await view.call('/api/audit/filter-presets/shares/update', { account: 'admin', body: {
    action: 'update-many', expectedStateRevision: 1, confirmed: true,
    shares: [{ shareId: createdBody.share.shareId, expectedRevision: 1, expiresAt }],
  } });
  assert.equal(updated.status, 200);
  const updatedBody = await updated.json() as any;
  assert.equal(updatedBody.stateRevision, 2);
  assert.equal(updatedBody.shares[0].revision, 2);
  assert.equal(updatedBody.shares[0].expiresAt, expiresAt);
  assert.doesNotMatch(JSON.stringify(updatedBody), /"(?:token|tokenHash|bundle|filters)"\s*:/);
  const persisted = view.stored.get('audit-filter-preset-shares') as any;
  assert.equal(persisted.revision, 2);
  assert.deepEqual(persisted.events.map((event: any) => event.action), ['created', 'updated']);
  view.restart();
  const listed = await view.call('/api/audit/filter-presets/shares', { account: 'admin' });
  assert.equal(listed.status, 200);
  const listedBody = await listed.json() as any;
  assert.equal(listedBody.stateRevision, 2, JSON.stringify(listedBody));
});

test('export history cleanup requires admin preview confirmation, detects concurrent writes and persists an audited prefix deletion', async context => {
  const view = fixture(context);
  const before = view.changes();
  const at = Date.now() - 10_000;
  const event = { format: 'singbox' as const, status: 'completed' as const, outcome: 'ready' as const,
    selectedCount: 2, bytes: 100, durationMs: 10 };
  let history = appendExportExecutionHistory(null, event, at).state;
  history = appendExportExecutionHistory(history, event, at + 1).state;
  view.stored.set('export-execution-history', history);
  const path = '/api/export/plans/history/prune';
  for (const account of [undefined, 'reader']) {
    assert.equal((await view.call(path, { account, body: { action: 'preview', throughId: 1 } })).status, account ? 403 : 401);
  }
  const preview = await view.call('/api/v1/export/plans/history/prune', { account: 'admin', body: { action: 'preview', throughId: 1 } });
  assert.equal(preview.status, 200);
  const plan = (await preview.json() as any).plan;
  assert.equal(plan.removeCount, 1);
  assert.equal((view.stored.get('export-execution-history') as any).entries.length, 2);
  const command = { action: 'apply', throughId: 1, expectedSequence: plan.expectedSequence,
    fingerprint: plan.fingerprint, confirmed: true };
  assert.equal((await view.call(path, { account: 'admin', body: { ...command, confirmed: false } })).status, 400);
  history = appendExportExecutionHistory(history, event, at + 2).state;
  view.stored.set('export-execution-history', history);
  assert.equal((await view.call(path, { account: 'admin', body: command })).status, 409);
  const latest = (await (await view.call(path, { account: 'admin', body: { action: 'preview', throughId: 1 } })).json() as any).plan;
  const apply = await view.call(path, { account: 'admin', body: { ...command, expectedSequence: latest.expectedSequence,
    fingerprint: latest.fingerprint } });
  assert.equal(apply.status, 200);
  assert.equal((await apply.json() as any).removedCount, 1);
  view.restart();
  const report = await (await view.call('/api/export/plans/history?days=1', { account: 'admin' })).json() as any;
  assert.deepEqual(report.entries.map((entry: any) => entry.id), [3, 2]);
  assert.equal(report.partial, true);
  const audit = await (await view.call('/api/audit', { account: 'admin' })).json() as any;
  assert.ok(audit.entries.some((entry: any) => entry.action === 'POST /api/export/plans/history/prune' && entry.status === 200));
  assert.equal(view.changes(), before);
  assert.equal((await view.call(path + '?unexpected=1', { account: 'admin', body: command })).status, 400);
  view.stored.set('export-execution-history', { version: 99 });
  assert.equal((await view.call(path, { account: 'admin', body: { action: 'preview', throughId: 1 } })).status, 503);
});

test('protected export cleanup survives preview restart and preserves rejected evidence with an audit trail', async context => {
  const view = fixture(context);
  const before = view.changes();
  const at = Date.now() - 10_000;
  const event = { format: 'clash' as const, status: 'completed' as const, outcome: 'ready' as const,
    selectedCount: 1, bytes: 100, durationMs: 5 };
  const rejected = { ...event, status: 'rejected' as const, outcome: 'blocked' as const,
    selectedCount: 0, bytes: null, reason: 'blocked_plan' as const };
  let history = appendExportExecutionHistory(null, event, at).state;
  for (const [index, row] of [rejected, event, rejected, event].entries()) {
    history = appendExportExecutionHistory(history, row, at + index + 1).state;
  }
  view.stored.set('export-execution-history', history);
  const path = '/api/export/plans/history/prune';
  const selector = { throughId: 5, keepLatestRejected: 1 };
  const preview = await view.call(path, { account: 'admin', body: { action: 'preview', ...selector } });
  assert.equal(preview.status, 200);
  const plan = (await preview.json() as any).plan;
  assert.equal(plan.throughId, 3);
  assert.equal(plan.removeCount, 3);
  assert.equal((view.stored.get('export-execution-history') as any).entries.length, 5);
  view.restart();
  const command = { action: 'apply', ...selector, expectedSequence: plan.expectedSequence,
    fingerprint: plan.fingerprint, confirmed: true };
  const alteredPolicy = await view.call(path, { account: 'admin', body: { ...command, keepLatestRejected: 2 } });
  assert.equal(alteredPolicy.status, 409);
  assert.equal((view.stored.get('export-execution-history') as any).entries.length, 5);
  const applied = await view.call('/api/v1/export/plans/history/prune', { account: 'admin', body: command });
  assert.equal(applied.status, 200);
  assert.equal((await applied.json() as any).removedCount, 3);
  let auditState: any;
  for (let attempt = 0; attempt < 20; attempt++) {
    auditState = view.stored.get('audit-log');
    if (auditState?.entries?.some((entry: any) => entry.action === 'POST /api/export/plans/history/prune')) break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.ok(auditState?.entries?.some((entry: any) => entry.action === 'POST /api/export/plans/history/prune'));
  view.restart();
  const report = await (await view.call('/api/export/plans/history?days=1', { account: 'admin' })).json() as any;
  assert.deepEqual(report.entries.map((entry: any) => [entry.id, entry.status]), [[5, 'completed'], [4, 'rejected']]);
  assert.equal((view.stored.get('export-execution-history') as any).sequence, 5);
  assert.equal(report.degraded, false);
  const persistedAudit = view.stored.get('audit-log') as any;
  assert.ok(persistedAudit.entries.some((entry: any) => entry.action === 'POST /api/export/plans/history/prune'));
  assert.equal(view.changes(), before);
});

test('export history retention preview survives restart and applies the same age/count format plan atomically', async context => {
  const view = fixture(context);
  const now = Date.now();
  const day = 86_400_000;
  const path = '/api/export/plans/history/prune';
  const event = (format: 'clash' | 'links') => ({ format, status: 'completed' as const,
    outcome: 'ready' as const, selectedCount: 1, bytes: 64, durationMs: 3 });
  let history = appendExportExecutionHistory(null, event('clash'), now - 20 * day).state;
  history = appendExportExecutionHistory(history, event('links'), now - 10 * day).state;
  history = appendExportExecutionHistory(history, event('clash'), now - day).state;
  history = appendExportExecutionHistory(history, event('links'), now).state;
  view.stored.set('export-execution-history', history);

  const selector = { retention: { maxAgeDays: 14, maxEntries: 2 } };
  const preview = await view.call(path, { account: 'admin', body: { action: 'preview', ...selector } });
  assert.equal(preview.status, 200);
  const plan = (await preview.json() as any).plan;
  assert.equal(plan.version, 3);
  assert.equal(plan.throughId, 2);
  assert.deepEqual(plan.byFormat.map((row: any) => [row.format, row.currentCount, row.removeCount, row.retainedCount]), [
    ['clash', 2, 1, 1], ['mihomo', 0, 0, 0], ['singbox', 0, 0, 0], ['links', 2, 1, 1], ['base64', 0, 0, 0],
  ]);
  assert.deepEqual((view.stored.get('export-execution-history') as any).entries.map((entry: any) => entry.id), [1, 2, 3, 4]);
  view.restart();

  const command = { action: 'apply', ...selector, asOf: plan.retention.evaluatedAt,
    expectedSequence: plan.expectedSequence, fingerprint: plan.fingerprint, confirmed: true };
  const stale = await view.call(path, { account: 'admin', body: { ...command,
    retention: { maxAgeDays: 14, maxEntries: 1 } } });
  assert.equal(stale.status, 409);
  assert.deepEqual((view.stored.get('export-execution-history') as any).entries.map((entry: any) => entry.id), [1, 2, 3, 4]);

  const applied = await view.call(path, { account: 'admin', body: command });
  assert.equal(applied.status, 200);
  const result = await applied.json() as any;
  assert.equal(result.removedCount, 2);
  assert.equal(result.plan.fingerprint, plan.fingerprint);
  assert.deepEqual((view.stored.get('export-execution-history') as any).entries.map((entry: any) => entry.id), [3, 4]);
  assert.equal((view.stored.get('export-execution-history') as any).sequence, 4);
  view.restart();
  const report = await (await view.call('/api/export/plans/history?days=30', { account: 'admin' })).json() as any;
  assert.deepEqual(report.entries.map((entry: any) => entry.id), [4, 3]);
  assert.equal(report.partial, true);
});

test('named export retention profiles persist, bind atomic prune previews, and generate read-only daily projections', async context => {
  const now = Date.UTC(2026, 11, 21, 12);
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context);
  const profilePath = '/api/export/plans/history/retention-profiles';
  const evaluationPath = '/api/export/plans/history/retention-evaluations';
  const runPath = evaluationPath + '/run';
  const prunePath = '/api/export/plans/history/prune';
  const at = now;
  let history: unknown = appendExportExecutionHistory(undefined, { format: 'clash', status: 'completed', outcome: 'ready',
    selectedCount: 1, bytes: 64, durationMs: 2 }, at - 10 * 86_400_000).state;
  history = appendExportExecutionHistory(history, { format: 'links', status: 'completed', outcome: 'ready',
    selectedCount: 1, bytes: 48, durationMs: 3 }, at - 86_400_000).state;
  view.stored.set('export-execution-history', history);

  assert.equal((await view.call(profilePath)).status, 401);
  assert.equal((await view.call(profilePath, { account: 'reader' })).status, 403);
  const created = await view.call(profilePath, { account: 'admin', body: { action: 'create', expectedStateRevision: 0,
    name: 'Keep one recent', policy: { maxAgeDays: 5, maxEntries: 1 } } });
  assert.equal(created.status, 200, await created.clone().text());
  const createdBody = await created.json() as any;
  assert.equal(createdBody.stateRevision, 1);
  assert.equal(createdBody.profile.id, 'retention-1');
  assert.equal((await view.call(profilePath, { account: 'admin', body: { action: 'create', expectedStateRevision: 1,
    name: ' keep ONE recent ', policy: { maxEntries: 1 } } })).status, 409);

  view.restart();
  const listed = await view.call(profilePath, { account: 'admin' });
  assert.equal(listed.status, 200);
  assert.equal(((await listed.json() as any).state.profiles[0]).revision, 1);
  await view.alarm();
  assert.equal((view.stored.get('export-retention-evaluations') as any).reports.length, 1);
  const beforeEvaluationHistory = structuredClone(view.stored.get('export-execution-history'));
  const evaluated = await view.call(runPath, { account: 'admin', body: {} });
  assert.equal(evaluated.status, 200, await evaluated.clone().text());
  const report = await evaluated.json() as any;
  assert.equal(report.day, new Date(now).toISOString().slice(0, 10));
  assert.equal(report.profiles[0].currentCount, 2);
  assert.equal(report.profiles[0].removeCount, 1);
  assert.equal(report.profiles[0].retainedCount, 1);
  assert.equal(report.profiles[0].byFormat.length, 5);
  assert.deepEqual(view.stored.get('export-execution-history'), beforeEvaluationHistory);

  const jsonResponse = await view.call(evaluationPath + '?days=7', { account: 'admin' });
  assert.equal(jsonResponse.status, 200);
  assert.equal(((await jsonResponse.json() as any).reports.length), 1);
  const csvResponse = await view.call(evaluationPath + '?format=csv', { account: 'admin' });
  assert.equal(csvResponse.status, 200);
  assert.match(csvResponse.headers.get('content-type') ?? '', /text\/csv/);
  assert.equal(csvResponse.headers.get('X-Subhub-Retention-Evaluation-SHA256')?.length, 64);
  assert.match(await csvResponse.text(), /byFormat/);
  const ndjsonResponse = await view.call(evaluationPath + '?format=ndjson', { account: 'admin' });
  assert.equal(ndjsonResponse.status, 200);
  assert.equal(JSON.parse(await ndjsonResponse.text()).type, 'evaluation');
  const trendResponse = await view.call(evaluationPath + '/trends?profileId=retention-1&days=30', { account: 'admin' });
  assert.equal(trendResponse.status, 200, await trendResponse.clone().text());
  const trendBody = await trendResponse.json() as any;
  assert.equal(trendBody.pointCount, 1);
  assert.equal(trendBody.points[0].profileId, 'retention-1');
  assert.deepEqual(trendBody.points[0].anomalyCodes, []);
  const trendCsv = await view.call(evaluationPath + '/trends?profileId=retention-1&format=csv', { account: 'admin' });
  assert.equal(trendCsv.status, 200);
  assert.equal(trendCsv.headers.get('X-Subhub-Retention-Trend-SHA256')?.length, 64);
  assert.match(await trendCsv.text(), /requiredSpikeDelta/);

  const reference = { id: createdBody.profile.id, revision: createdBody.profile.revision };
  const previewResponse = await view.call(prunePath, { account: 'admin', body: { action: 'preview', retentionProfile: reference } });
  assert.equal(previewResponse.status, 200);
  const plan = (await previewResponse.json() as any).plan;
  assert.equal(plan.version, 4);
  assert.equal(plan.retentionProfile.revision, 1);
  const staleApply = { action: 'apply', retentionProfile: reference, asOf: plan.retention.evaluatedAt,
    expectedSequence: plan.expectedSequence, fingerprint: plan.fingerprint, confirmed: true };
  const changed = await view.call(profilePath, { account: 'admin', body: { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: reference.id, name: 'Keep recent' } });
  assert.equal(changed.status, 200, await changed.clone().text());
  assert.equal((await view.call(prunePath, { account: 'admin', body: staleApply })).status, 409);
  assert.deepEqual((view.stored.get('export-execution-history') as any).entries.map((entry: any) => entry.id), [1, 2]);

  assert.equal((await view.call(profilePath, { account: 'admin', body: { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 2, id: reference.id, confirmed: false } })).status, 400);
  const corruptProfiles = { version: 1, unexpected: true };
  view.stored.set('export-retention-profiles', corruptProfiles);
  assert.equal((await view.call(profilePath, { account: 'admin' })).status, 503);
  assert.equal((await view.call(profilePath, { account: 'admin', body: { action: 'create', expectedStateRevision: 2,
    name: 'Must not replace damage', policy: { maxEntries: 1 } } })).status, 503);
  assert.deepEqual(view.stored.get('export-retention-profiles'), corruptProfiles);
});

test('retention profile history records imports, compares versions, and atomically restores deleted profiles', async context => {
  const view = fixture(context);
  const profilePath = '/api/export/plans/history/retention-profiles';
  const historyPath = profilePath + '/history';
  const rollbackPath = profilePath + '/rollback';
  const created = await view.call(profilePath, { account: 'admin', body: { action: 'create', expectedStateRevision: 0,
    name: 'Original policy', policy: { maxEntries: 20 },
    spikeThreshold: { minimumRemovals: 8, minimumDelta: 4, increasePercent: 75 } } });
  assert.equal(created.status, 200, await created.clone().text());
  const changed = await view.call(profilePath, { account: 'admin', body: { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'retention-1', name: 'Updated policy', policy: { maxEntries: 5 },
    spikeThreshold: { minimumRemovals: 12, minimumDelta: 6, increasePercent: 90 } } });
  assert.equal(changed.status, 200, await changed.clone().text());
  const listed = await view.call(historyPath + '?id=retention-1&limit=1', { account: 'reader' });
  assert.equal(listed.status, 403);
  const comparisonResponse = await view.call(historyPath + '?id=retention-1&compareSequence=1', { account: 'admin' });
  assert.equal(comparisonResponse.status, 200, await comparisonResponse.clone().text());
  const comparison = await comparisonResponse.json() as any;
  assert.deepEqual(comparison.entries.map((entry: any) => entry.source), ['update', 'create']);
  assert.deepEqual(comparison.comparison.changedFields.map((field: any) => field.field), ['name', 'policy', 'spikeThreshold']);
  assert.equal(comparison.comparison.version.policy.maxEntries, 20);
  assert.equal(comparison.comparison.current.policy.maxEntries, 5);
  assert.deepEqual(comparison.comparison.version.spikeThreshold,
    { minimumRemovals: 8, minimumDelta: 4, increasePercent: 75 });

  const stale = await view.call(rollbackPath, { account: 'admin', body: { action: 'rollback', confirmed: true,
    id: 'retention-1', sequence: 1, expectedStateRevision: 2, expectedHistoryRevision: 1, expectedRevision: 2 } });
  assert.equal(stale.status, 409);
  const deleted = await view.call(profilePath, { account: 'admin', body: { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 2, id: 'retention-1', confirmed: true } });
  assert.equal(deleted.status, 200, await deleted.clone().text());
  view.restart();
  const tombstone = await view.call(historyPath + '?id=retention-1&limit=1', { account: 'admin' });
  assert.equal(tombstone.status, 200);
  assert.equal(((await tombstone.json() as any).entries[0]).deleted, true);
  const restored = await view.call(rollbackPath, { account: 'admin', body: { action: 'rollback', confirmed: true,
    id: 'retention-1', sequence: 1, expectedStateRevision: 3, expectedHistoryRevision: 3, expectedRevision: null } });
  assert.equal(restored.status, 200, await restored.clone().text());
  const restoredBody = await restored.json() as any;
  assert.equal(restoredBody.profile.revision, 3);
  assert.equal(restoredBody.profile.name, 'Original policy');
  assert.equal(restoredBody.profile.policy.maxEntries, 20);
  assert.deepEqual(restoredBody.profile.spikeThreshold, { minimumRemovals: 8, minimumDelta: 4, increasePercent: 75 });
  assert.equal(restoredBody.historyRevision, 4);
  const latestHistory = await view.call(historyPath + '?id=retention-1&limit=1', { account: 'admin' });
  assert.equal(((await latestHistory.json() as any).entries[0]).source, 'rollback');

  const corruptHistory = { schema: 'subhub.export-retention-profile-history.v1', version: 1, revision: 8,
    entries: [{ sequence: 8, profileId: 'retention-1', privateMaterial: 'must remain intact' }] };
  view.stored.set('export-retention-profile-history', corruptHistory);
  assert.equal((await view.call(historyPath + '?id=retention-1', { account: 'admin' })).status, 503);
  const blockedUpdate = await view.call(profilePath, { account: 'admin', body: { action: 'update', expectedStateRevision: 4,
    expectedRevision: 3, id: 'retention-1', name: 'Must not write without history' } });
  assert.equal(blockedUpdate.status, 503);
  assert.deepEqual(view.stored.get('export-retention-profile-history'), corruptHistory);
  assert.equal((view.stored.get('export-retention-profiles') as any).profiles[0].name, 'Original policy');
});

test('retention profile bundles export safely and import by revision-bound atomic preview', async context => {
  const view = fixture(context);
  const profilePath = '/api/export/plans/history/retention-profiles';
  const bundlePath = profilePath + '/export';
  const importPath = profilePath + '/import';
  const created = await view.call(profilePath, { account: 'admin', body: { action: 'create', expectedStateRevision: 0,
    name: 'Portable policy', policy: { maxAgeDays: 7, maxEntries: 25 } } });
  assert.equal(created.status, 200, await created.clone().text());

  assert.equal((await view.call(bundlePath)).status, 401);
  const downloaded = await view.call(bundlePath, { account: 'admin' });
  assert.equal(downloaded.status, 200);
  assert.match(downloaded.headers.get('content-disposition') ?? '', /subhub-export-retention-profiles\.json/);
  assert.equal(downloaded.headers.get('X-Subhub-Retention-Profile-Bundle-SHA256')?.length, 64);
  const bundle = await downloaded.text();
  const projection = JSON.parse(bundle);
  assert.deepEqual(Object.keys(projection), ['schema', 'version', 'scope', 'profiles']);
  assert.deepEqual(Object.keys(projection.profiles[0]), ['id', 'name', 'policy', 'createdAt', 'updatedAt']);
  assert.doesNotMatch(bundle, /secret|token|node|subscription|content/i);

  const previewResponse = await view.call(importPath, { account: 'admin', body: { action: 'preview', confirmed: true,
    expectedStateRevision: 1, bundle, conflictStrategy: 'rename' } });
  assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
  const preview = await previewResponse.json() as any;
  assert.equal(preview.canApply, true);
  assert.deepEqual(preview.renamedIds, ['retention-1']);
  assert.equal(preview.plannedImports[0].targetName, 'Portable policy (import 1)');
  const imported = await view.call(importPath, { account: 'admin', body: { action: 'apply', confirmed: true,
    expectedStateRevision: preview.expectedStateRevision, asOf: preview.asOf, fingerprint: preview.fingerprint,
    bundle, conflictStrategy: 'rename' } });
  assert.equal(imported.status, 200, await imported.clone().text());
  assert.equal((await imported.json() as any).stateRevision, 2);
  assert.deepEqual((view.stored.get('export-retention-profiles') as any).profiles.map((profile: any) => profile.name),
    ['Portable policy', 'Portable policy (import 1)']);

  const overwritePreviewResponse = await view.call(importPath, { account: 'admin', body: { action: 'preview', confirmed: true,
    expectedStateRevision: 2, bundle, conflictStrategy: 'overwrite' } });
  const overwritePreview = await overwritePreviewResponse.json() as any;
  assert.equal(overwritePreviewResponse.status, 200);
  const overwritten = await view.call(importPath, { account: 'admin', body: { action: 'apply', confirmed: true,
    expectedStateRevision: overwritePreview.expectedStateRevision, asOf: overwritePreview.asOf,
    fingerprint: overwritePreview.fingerprint, bundle, conflictStrategy: 'overwrite' } });
  assert.equal(overwritten.status, 200, await overwritten.clone().text());
  assert.equal((await overwritten.json() as any).stateRevision, 3);
  const importedHistory = await view.call(profilePath + '/history?id=retention-1', { account: 'admin' });
  assert.equal(importedHistory.status, 200);
  assert.deepEqual(((await importedHistory.json() as any).entries as any[]).map(entry => entry.source), ['import', 'create']);

  const stalePreviewResponse = await view.call(importPath, { account: 'admin', body: { action: 'preview', confirmed: true,
    expectedStateRevision: 3, bundle, conflictStrategy: 'skip' } });
  const stalePreview = await stalePreviewResponse.json() as any;
  assert.equal(stalePreviewResponse.status, 200);
  assert.equal(stalePreview.canApply, false);
  assert.equal(stalePreview.issues.includes('no_changes'), true);
  assert.equal((await view.call(importPath, { account: 'admin', body: { action: 'apply', confirmed: true,
    expectedStateRevision: 3, asOf: stalePreview.asOf, fingerprint: stalePreview.fingerprint, bundle,
    conflictStrategy: 'skip' } })).status, 400);
  assert.equal((view.stored.get('export-retention-profiles') as any).revision, 3);

  const corruptProfiles = { version: 1, unexpected: true };
  view.stored.set('export-retention-profiles', corruptProfiles);
  assert.equal((await view.call(bundlePath, { account: 'admin' })).status, 503);
  const failedImport = await view.call(importPath, { account: 'admin', body: { action: 'preview', confirmed: true,
    expectedStateRevision: 3, bundle, conflictStrategy: 'overwrite' } });
  assert.equal(failedImport.status, 503);
  assert.deepEqual(view.stored.get('export-retention-profiles'), corruptProfiles);
});

test('multi-profile import and version history persist atomically across a coordinator restart', async context => {
  const view = fixture(context);
  const profilePath = '/api/export/plans/history/retention-profiles';
  const importPath = profilePath + '/import';
  const at = Date.now() - 1000;
  const bundle = JSON.stringify({ schema: 'subhub.export-retention-profile-bundle.v1', version: 1,
    scope: 'export_retention_profiles', profiles: [
      { id: 'retention-1', name: 'Batch first', policy: { maxEntries: 3 }, createdAt: at, updatedAt: at },
      { id: 'retention-2', name: 'Batch second', policy: { maxAgeDays: 7 }, createdAt: at, updatedAt: at },
    ] });
  const previewResponse = await view.call(importPath, { account: 'admin', body: { action: 'preview', confirmed: true,
    expectedStateRevision: 0, bundle, conflictStrategy: 'reject' } });
  assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
  const preview = await previewResponse.json() as any;
  assert.equal(preview.canApply, true);
  const applied = await view.call(importPath, { account: 'admin', body: { action: 'apply', confirmed: true,
    expectedStateRevision: 0, asOf: preview.asOf, fingerprint: preview.fingerprint, bundle,
    conflictStrategy: 'reject' } });
  assert.equal(applied.status, 200, await applied.clone().text());
  assert.equal((view.stored.get('export-retention-profiles') as any).revision, 1);
  assert.equal((view.stored.get('export-retention-profiles') as any).profiles.length, 2);
  assert.equal((view.stored.get('export-retention-profile-history') as any).entries.length, 2);
  view.restart();
  const listed = await view.call(profilePath, { account: 'admin' });
  assert.equal(listed.status, 200, await listed.clone().text());
  assert.equal((await listed.json() as any).state.revision, 1);
  for (const id of ['retention-1', 'retention-2']) {
    const response = await view.call(profilePath + '/history?id=' + id, { account: 'admin' });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json() as any).entries[0].source, 'import');
  }
});

test('retention bundle integrity and alert batch rollback APIs are read-only or atomic', async context => {
  const view = fixture(context);
  const profilePath = '/api/export/plans/history/retention-profiles';
  const integrityPath = profilePath + '/integrity';
  const created = await view.call(profilePath, { account: 'admin', body: { action: 'create', expectedStateRevision: 0,
    name: 'Integrity and alert route', policy: { maxEntries: 5 } } });
  assert.equal(created.status, 200, await created.clone().text());
  const downloaded = await view.call(profilePath + '/export', { account: 'admin' });
  const bundle = await downloaded.text();
  const checked = await view.call(integrityPath, { account: 'admin', body: { bundle } });
  assert.equal(checked.status, 200, await checked.clone().text());
  const checkedBody = await checked.json() as any;
  assert.equal(checkedBody.report.integrity, 'verified');
  assert.equal(checked.headers.get('X-Subhub-Retention-Profile-Bundle-SHA256')?.length, 64);
  assert.equal(Number(checked.headers.get('X-Subhub-Retention-Profile-Bundle-Bytes')), new TextEncoder().encode(bundle).byteLength);
  const malformed = await view.call(integrityPath, { account: 'admin', body: { bundle: '{' } });
  assert.equal(malformed.status, 200);
  assert.equal((await malformed.json() as any).report.integrity, 'invalid');
  assert.equal((await view.call(integrityPath, { account: 'reader', body: { bundle } })).status, 403);
  const beforeProfiles = structuredClone(view.stored.get('export-retention-profiles'));
  assert.equal((await view.call(integrityPath, { account: 'admin', body: { bundle, extra: true } })).status, 400);
  assert.deepEqual(view.stored.get('export-retention-profiles'), beforeProfiles);

  const run = await view.call('/api/export/plans/history/retention-evaluations/run', { account: 'admin', body: {} });
  assert.equal(run.status, 200, await run.clone().text());
  const incident = (view.stored.get('export-retention-alert-state') as any).incidents[0];
  assert.equal(incident.issue, 'empty_history');
  const batchPath = '/api/export/plans/history/retention-alerts/batch';
  const selection = [{ code: 'EXPORT_RETENTION_ANOMALY', profileId: incident.profileId, issue: incident.issue }];
  const preview = await view.call(batchPath, { account: 'admin', body: { action: 'preview', confirmed: true,
    expectedRevision: 0, operation: 'resolve', selection } });
  assert.equal(preview.status, 200, await preview.clone().text());
  const plan = await preview.json() as any;
  assert.equal(plan.canApply, true);
  assert.equal(plan.selectedCount, 1);
  const applied = await view.call(batchPath, { account: 'admin', body: { action: 'apply', confirmed: true,
    expectedRevision: 0, operation: 'resolve', selection, fingerprint: plan.fingerprint } });
  assert.equal(applied.status, 200, await applied.clone().text());
  const appliedBody = await applied.json() as any;
  assert.equal(appliedBody.resolvedCount, 1);
  assert.equal(appliedBody.channelRouting.routes.length, 0);
  assert.equal((view.stored.get('export-retention-alert-state') as any).incidents.length, 0);
  assert.equal((view.stored.get('export-retention-alert-actions') as any).revision, 1);

  const rollbackPreviewPath = '/api/export/plans/history/retention-alerts/rollback-preview';
  const rollbackPreview = await view.call(rollbackPreviewPath, { account: 'admin', body: {
    action: 'rollback-preview', confirmed: true, expectedRevision: 1, operationId: appliedBody.operationId,
  } });
  assert.equal(rollbackPreview.status, 200, await rollbackPreview.clone().text());
  const rollbackPlan = await rollbackPreview.json() as any;
  assert.equal(rollbackPlan.action, 'rollback');
  const rollback = await view.call(batchPath, { account: 'admin', body: { action: 'rollback', confirmed: true,
    expectedRevision: 1, operationId: appliedBody.operationId, fingerprint: rollbackPlan.fingerprint } });
  assert.equal(rollback.status, 200, await rollback.clone().text());
  assert.equal((await rollback.json() as any).restoredCount, 1);
  assert.equal((view.stored.get('export-retention-alert-state') as any).incidents.length, 1);
  assert.equal((view.stored.get('export-retention-alert-actions') as any).revision, 2);
  const stale = await view.call(batchPath, { account: 'admin', body: { action: 'apply', confirmed: true,
    expectedRevision: 0, operation: 'resolve', selection, fingerprint: plan.fingerprint } });
  assert.equal(stale.status, 409);
  assert.equal((view.stored.get('export-retention-alert-actions') as any).revision, 2);
});

test('retention alert strategy templates, signed audit export, and scheduled bundle inspection survive restart', async context => {
  const view = fixture(context);
  const profilePath = '/api/export/plans/history/retention-profiles';
  const strategyPath = '/api/export/plans/history/retention-alert-strategies';
  const integrityPath = '/api/export/plans/history/retention-integrity/scheduler';
  const created = await view.call(profilePath, { account: 'admin', body: { action: 'create', expectedStateRevision: 0,
    name: 'Strategy target', policy: { maxEntries: 10 } } });
  assert.equal(created.status, 200, await created.clone().text());
  assert.equal((await view.call('/api/export/plans/history/retention-evaluations/run', { account: 'admin', body: {} })).status, 200);

  assert.equal((await view.call(strategyPath)).status, 401);
  assert.equal((await view.call(strategyPath, { account: 'reader' })).status, 403);
  const createdStrategy = await view.call(strategyPath, { account: 'admin', body: { action: 'create',
    expectedStateRevision: 0, name: 'Resolve empty history', enabled: true, disposition: 'resolve',
    rollbackOperationId: null, match: { codes: ['EXPORT_RETENTION_ANOMALY'], issues: ['empty_history'],
      minConsecutiveFailures: 0, maxRemoveCount: null } } });
  assert.equal(createdStrategy.status, 200, await createdStrategy.clone().text());
  const strategy = (await createdStrategy.json() as any).strategy;
  const listed = await view.call(strategyPath, { account: 'admin' });
  assert.equal((await listed.json() as any).state.strategies[0].id, strategy.id);

  const previewResponse = await view.call(strategyPath + '/preview', { account: 'admin', body: { action: 'preview',
    confirmed: true, strategyId: strategy.id, expectedStateRevision: 1, expectedActionRevision: 0 } });
  assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
  const preview = await previewResponse.json() as any;
  assert.equal(preview.canApply, true);
  assert.deepEqual(preview.selected.map((incident: any) => incident.issue), ['empty_history']);
  const stale = await view.call(strategyPath + '/apply', { account: 'admin', body: { action: 'apply', confirmed: true,
    strategyId: strategy.id, expectedStateRevision: 1, expectedActionRevision: 0, fingerprint: 'f'.repeat(64) } });
  assert.equal(stale.status, 409);
  assert.equal((view.stored.get('export-retention-alert-actions') as any)?.revision ?? 0, 0);

  const applied = await view.call(strategyPath + '/apply', { account: 'admin', body: { action: 'apply', confirmed: true,
    strategyId: strategy.id, expectedStateRevision: 1, expectedActionRevision: 0, fingerprint: preview.fingerprint } });
  assert.equal(applied.status, 200, await applied.clone().text());
  assert.equal((view.stored.get('export-retention-alert-actions') as any).revision, 1);
  assert.equal((view.stored.get('export-retention-alert-state') as any).incidents.length, 0);
  const audit = await view.call('/api/export/plans/history/retention-alert-audit?operation=resolve', { account: 'admin' });
  assert.equal(audit.status, 200, await audit.clone().text());
  assert.equal((await audit.json() as any).rows[0].selectionCount, 1);
  const auditDownload = await view.call('/api/export/plans/history/retention-alert-audit/download?format=csv', { account: 'admin' });
  assert.equal(auditDownload.status, 200, await auditDownload.clone().text());
  assert.equal(auditDownload.headers.get('X-Subhub-Retention-Alert-Audit-SHA256')?.length, 64);
  assert.ok(auditDownload.headers.get('X-Subhub-Audit-Signature'));
  assert.doesNotMatch(await auditDownload.text(), /node-|subscription|synthetic-only/);

  const rollbackStrategyResponse = await view.call(strategyPath, { account: 'admin', body: { action: 'create',
    expectedStateRevision: 1, name: 'Undo last resolution', enabled: true, disposition: 'rollback',
    rollbackOperationId: 1, match: { codes: ['EXPORT_RETENTION_ANOMALY'], issues: ['empty_history'],
      minConsecutiveFailures: 0, maxRemoveCount: null } } });
  assert.equal(rollbackStrategyResponse.status, 200, await rollbackStrategyResponse.clone().text());
  const rollbackStrategy = (await rollbackStrategyResponse.json() as any).strategy;
  const rollbackPreviewResponse = await view.call(strategyPath + '/preview', { account: 'admin', body: { action: 'preview',
    confirmed: true, strategyId: rollbackStrategy.id, expectedStateRevision: 2, expectedActionRevision: 1 } });
  assert.equal(rollbackPreviewResponse.status, 200, await rollbackPreviewResponse.clone().text());
  const rollbackPreview = await rollbackPreviewResponse.json() as any;
  assert.equal(rollbackPreview.canApply, true);
  assert.deepEqual(rollbackPreview.selected, []);
  const rollbackApplied = await view.call(strategyPath + '/apply', { account: 'admin', body: { action: 'apply',
    confirmed: true, strategyId: rollbackStrategy.id, expectedStateRevision: 2, expectedActionRevision: 1,
    fingerprint: rollbackPreview.fingerprint } });
  assert.equal(rollbackApplied.status, 200, await rollbackApplied.clone().text());
  assert.equal((view.stored.get('export-retention-alert-actions') as any).revision, 2);
  assert.equal((view.stored.get('export-retention-alert-state') as any).incidents.length, 1);

  const missingRollbackResponse = await view.call(strategyPath, { account: 'admin', body: { action: 'create',
    expectedStateRevision: 2, name: 'Expired rollback', enabled: true, disposition: 'rollback',
    rollbackOperationId: 999, match: { codes: ['EXPORT_RETENTION_ANOMALY'], issues: ['empty_history'],
      minConsecutiveFailures: 0, maxRemoveCount: null } } });
  assert.equal(missingRollbackResponse.status, 200, await missingRollbackResponse.clone().text());
  const missingRollback = (await missingRollbackResponse.json() as any).strategy;
  const unavailableRollback = await view.call(strategyPath + '/preview', { account: 'admin', body: { action: 'preview',
    confirmed: true, strategyId: missingRollback.id, expectedStateRevision: 3, expectedActionRevision: 2 } });
  assert.equal(unavailableRollback.status, 404);

  const initialScheduler = await view.call(integrityPath, { account: 'admin' });
  assert.equal(initialScheduler.status, 200, await initialScheduler.clone().text());
  assert.equal((await initialScheduler.json() as any).state.enabled, false);
  const configured = await view.call(integrityPath, { account: 'admin', body: { action: 'configure',
    expectedRevision: 0, enabled: true, intervalMs: 15 * 60_000 } });
  assert.equal(configured.status, 200, await configured.clone().text());
  const manual = await view.call('/api/export/plans/history/retention-integrity/run', { account: 'admin', body: {} });
  assert.equal(manual.status, 200, await manual.clone().text());
  assert.equal((view.stored.get('export-retention-integrity-scheduler') as any).history[0].status, 'verified');
  assert.equal((view.stored.get('export-retention-integrity-scheduler') as any).history[0].profileCount, 1);

  const secondProfile = await view.call(profilePath, { account: 'admin', body: { action: 'create', expectedStateRevision: 1,
    name: 'Second strategy target', policy: { maxAgeDays: 3 } } });
  assert.equal(secondProfile.status, 200, await secondProfile.clone().text());
  const integrityAudit = await view.call('/api/export/plans/history/retention-alert-audit', { account: 'admin' });
  assert.equal((await integrityAudit.json() as any).integritySnapshot.profileCount, 1);

  const dueState = structuredClone(view.stored.get('export-retention-integrity-scheduler')) as any;
  dueState.nextAt = Date.now() - 1;
  view.stored.set('export-retention-integrity-scheduler', dueState);
  view.restart();
  await view.alarm();
  assert.equal((view.stored.get('export-retention-integrity-scheduler') as any).history.length, 2);
  assert.equal((view.stored.get('export-retention-integrity-scheduler') as any).history[1].profileCount, 2);
  const afterRestart = await view.call(integrityPath, { account: 'admin' });
  assert.equal((await afterRestart.json() as any).state.history.length, 2);
});

test('retention integrity history report enforces admin access and exports a bounded cursor view', async context => {
  const view = fixture(context);
  const profilePath = '/api/export/plans/history/retention-profiles';
  const schedulerPath = '/api/export/plans/history/retention-integrity/scheduler';
  assert.equal((await view.call('/api/export/plans/history/retention-integrity/history', { account: 'reader' })).status, 403);
  assert.equal((await view.call(profilePath, { account: 'admin', body: { action: 'create', expectedStateRevision: 0,
    name: 'Integrity report target', policy: { maxEntries: 10 } } })).status, 200);
  assert.equal((await view.call(schedulerPath, { account: 'admin', body: { action: 'configure', expectedRevision: 0,
    enabled: true, intervalMs: 15 * 60_000 } })).status, 200);
  assert.equal((await view.call('/api/export/plans/history/retention-integrity/run', { account: 'admin', body: {} })).status, 200);
  const historyReport = await view.call('/api/export/plans/history/retention-integrity/history?limit=1', { account: 'admin' });
  assert.equal(historyReport.status, 200, await historyReport.clone().text());
  const historyBody = await historyReport.json() as any;
  assert.equal(historyBody.sequence, 1);
  assert.equal(historyBody.rows.length, 1);
  assert.equal(historyBody.rows[0].id, 1);
  assert.equal(historyBody.rows[0].status, 'verified');
  assert.equal(historyBody.nextBefore, null);
  const historyDownload = await view.call('/api/export/plans/history/retention-integrity/history/download?format=ndjson&status=verified', { account: 'admin' });
  assert.equal(historyDownload.status, 200, await historyDownload.clone().text());
  assert.equal(historyDownload.headers.get('X-Subhub-Retention-Integrity-SHA256')?.length, 64);
  assert.equal(historyDownload.headers.get('X-Subhub-Retention-Integrity-Sequence'), '1');
  assert.match(await historyDownload.text(), /"type":"manifest"/);
});

test('retention integrity recovery previews and atomically reclaims an interrupted disabled lease', async context => {
  const view = fixture(context);
  const profilePath = '/api/export/plans/history/retention-profiles';
  const schedulerPath = '/api/export/plans/history/retention-integrity/scheduler';
  const recoveryPath = '/api/export/plans/history/retention-integrity/recover';
  assert.equal((await view.call(recoveryPath, { account: 'reader', body: { action: 'preview', expectedRevision: 0 } })).status, 403);
  assert.equal((await view.call(profilePath, { account: 'admin', body: { action: 'create', expectedStateRevision: 0,
    name: 'Recovery target', policy: { maxEntries: 5 } } })).status, 200);
  const configured = await view.call(schedulerPath, { account: 'admin', body: { action: 'configure', expectedRevision: 0,
    enabled: false, intervalMs: 15 * 60_000 } });
  assert.equal(configured.status, 200, await configured.clone().text());
  const now = Date.now();
  const current = structuredClone(view.stored.get('export-retention-integrity-scheduler')) as any;
  current.revision += 1;
  current.nextId = 2;
  current.active = { id: 1, startedAt: now - 2_000, leaseUntil: now - 1 };
  current.last = null;
  current.history = [];
  current.nextAt = null;
  view.stored.set('export-retention-integrity-scheduler', current);
  const previewResponse = await view.call(recoveryPath, { account: 'admin', body: { action: 'preview', expectedRevision: current.revision } });
  assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
  const preview = await previewResponse.json() as any;
  assert.equal(preview.inspectionId, 1);
  assert.equal(preview.result.status, 'failed');
  assert.equal(preview.historyLengthAfter, 1);
  const stale = await view.call(recoveryPath, { account: 'admin', body: { action: 'apply', expectedRevision: current.revision,
    asOf: preview.asOf, inspectionId: 1, fingerprint: '0'.repeat(64), confirmed: true } });
  assert.equal(stale.status, 409);
  assert.equal((view.stored.get('export-retention-integrity-scheduler') as any).active.id, 1);
  const applied = await view.call(recoveryPath, { account: 'admin', body: { action: 'apply', expectedRevision: preview.expectedRevision,
    asOf: preview.asOf, inspectionId: preview.inspectionId, fingerprint: preview.fingerprint, confirmed: true } });
  assert.equal(applied.status, 200, await applied.clone().text());
  const recovered = view.stored.get('export-retention-integrity-scheduler') as any;
  assert.equal(recovered.active, null);
  assert.equal(recovered.history[0].status, 'failed');
  assert.equal(recovered.failureStreak, 1);
  const repeated = await view.call(recoveryPath, { account: 'admin', body: { action: 'preview', expectedRevision: recovered.revision } });
  assert.equal(repeated.status, 409);
});

test('retention integrity corruption fails closed across reports, recovery and scheduler writes', async context => {
  const view = fixture(context);
  const schedulerKey = 'export-retention-integrity-scheduler';
  const corrupt = { schema: 'corrupt', version: 99 };
  view.stored.set(schedulerKey, corrupt);
  const history = await view.call('/api/export/plans/history/retention-integrity/history', { account: 'admin' });
  assert.equal(history.status, 503);
  for (const format of ['json', 'ndjson', 'csv']) {
    const download = await view.call(`/api/export/plans/history/retention-integrity/history/download?format=${format}`, { account: 'admin' });
    assert.equal(download.status, 503);
  }
  const recovery = await view.call('/api/export/plans/history/retention-integrity/recover', { account: 'admin',
    body: { action: 'preview', expectedRevision: 0 } });
  assert.equal(recovery.status, 503);
  const configure = await view.call('/api/export/plans/history/retention-integrity/scheduler', { account: 'admin',
    body: { action: 'configure', expectedRevision: 0, enabled: true, intervalMs: 15 * 60_000 } });
  assert.equal(configure.status, 503);
  assert.deepEqual(view.stored.get(schedulerKey), corrupt);
});

test('alarm persists an expired integrity lease failure before scheduling its backoff', async context => {
  const view = fixture(context);
  const schedulerPath = '/api/export/plans/history/retention-integrity/scheduler';
  const configured = await view.call(schedulerPath, { account: 'admin', body: { action: 'configure', expectedRevision: 0,
    enabled: true, intervalMs: 15 * 60_000 } });
  assert.equal(configured.status, 200, await configured.clone().text());
  const now = Date.now();
  const state = structuredClone(view.stored.get('export-retention-integrity-scheduler')) as any;
  state.revision += 1;
  state.nextId = 2;
  state.nextAt = now - 1;
  state.active = { id: 1, startedAt: now - 2_000, leaseUntil: now - 1 };
  state.last = null;
  state.history = [];
  view.stored.set('export-retention-integrity-scheduler', state);
  view.restart();
  await view.alarm();
  const recovered = view.stored.get('export-retention-integrity-scheduler') as any;
  assert.equal(recovered.active, null);
  assert.equal(recovered.history[0].id, 1);
  assert.equal(recovered.history[0].status, 'failed');
  assert.ok(recovered.nextAt >= now + 15 * 60_000 - 1_000);
  assert.ok(recovered.nextAt <= Date.now() + 15 * 60_000);
});

test('retention evaluation routes fixed anomaly and recovery alerts through durable channel deduplication', async context => {
  const view = fixture(context);
  view.env.ALERT_CHANNEL_POLICY_JSON = JSON.stringify({ version: 1, enabled: true, channels: [{ id: 'retention-log', kind: 'log',
    enabled: true, priority: 5, codes: ['EXPORT_RETENTION_ANOMALY', 'EXPORT_RETENTION_EVALUATION_FAILED', 'EXPORT_RETENTION_RECOVERED'],
    dedupeSeconds: 86_400, suppressSeconds: 86_400, endpoint: null }] });
  const profilePath = '/api/export/plans/history/retention-profiles';
  const runPath = '/api/export/plans/history/retention-evaluations/run';
  const created = await view.call(profilePath, { account: 'admin', body: { action: 'create', expectedStateRevision: 0,
    name: 'Watch empty history', policy: { maxEntries: 10 } } });
  assert.equal(created.status, 200, await created.clone().text());
  const before = structuredClone(view.stored.get('export-execution-history'));

  const opened = await view.call(runPath, { account: 'admin', body: {} });
  assert.equal(opened.status, 200, await opened.clone().text());
  const openedReport = await opened.json() as any;
  assert.deepEqual(openedReport.alerts.map((event: any) => [event.code, event.profileId, event.issue]), [
    ['EXPORT_RETENTION_ANOMALY', 'retention-1', 'empty_history'],
  ]);
  assert.equal(openedReport.channelRouting.routes[0].action, 'send');
  assert.deepEqual(openedReport.channelRouting.routes[0].details, { profileId: 'retention-1', issue: 'empty_history',
    currentCount: 0, removeCount: 0, retainedCount: 0 });
  const firstRouteState = structuredClone(view.stored.get('alert-channel-routing-state')) as any;
  assert.equal(firstRouteState.entries.length, 1);
  assert.equal((view.stored.get('export-retention-alert-state') as any).incidents.length, 1);
  assert.deepEqual(view.stored.get('export-execution-history'), before);

  const repeated = await view.call(runPath, { account: 'admin', body: {} });
  assert.equal(repeated.status, 200);
  assert.equal(((await repeated.json() as any).channelRouting.routes[0].action), 'deduplicated');
  assert.equal((view.stored.get('alert-channel-routing-state') as any).entries[0].lastDeliveredAt,
    firstRouteState.entries[0].lastDeliveredAt);

  const event = { format: 'clash' as const, status: 'completed' as const, outcome: 'ready' as const,
    selectedCount: 1, bytes: 24, durationMs: 1 };
  view.stored.set('export-execution-history', appendExportExecutionHistory(undefined, event).state);
  const recovery = await view.call(runPath, { account: 'admin', body: {} });
  assert.equal(recovery.status, 200, await recovery.clone().text());
  const recoveredReport = await recovery.json() as any;
  assert.equal(recoveredReport.alerts[0].code, 'EXPORT_RETENTION_RECOVERED');
  assert.equal(recoveredReport.channelRouting.routes[0].action, 'send');
  assert.equal(recoveredReport.channelRouting.routes[0].details.resolvedCode, 'EXPORT_RETENTION_ANOMALY');
  assert.equal((view.stored.get('export-retention-alert-state') as any).incidents.length, 0);
  assert.equal((view.stored.get('export-execution-history') as any).entries.length, 1);
  assert.doesNotMatch(JSON.stringify(recoveredReport), /synthetic-only|PRIVATE_PASSWORD|PRIVATE_HOST|tokenHash|subscriptionKey/i);

  for (let attempt = 0; attempt < 3; attempt++) {
    view.failNextTransaction();
    assert.equal((await view.call(runPath, { account: 'admin', body: {} })).status, 500);
  }
  const failedState = view.stored.get('export-retention-alert-state') as any;
  assert.equal(failedState.consecutiveFailures, 3);
  assert.equal(failedState.incidents[0].code, 'EXPORT_RETENTION_EVALUATION_FAILED');
  const failureRouteState = structuredClone(view.stored.get('alert-channel-routing-state')) as any;
  assert.equal(failureRouteState.entries.length, 3);

  const recoveredFailure = await view.call(runPath, { account: 'admin', body: {} });
  assert.equal(recoveredFailure.status, 200, await recoveredFailure.clone().text());
  const recoveredFailureReport = await recoveredFailure.json() as any;
  assert.equal(recoveredFailureReport.alerts[0].code, 'EXPORT_RETENTION_RECOVERED');
  assert.equal(recoveredFailureReport.channelRouting.routes[0].details.resolvedCode, 'EXPORT_RETENTION_EVALUATION_FAILED');
  assert.equal((view.stored.get('export-retention-alert-state') as any).consecutiveFailures, 0);
  assert.equal((view.stored.get('alert-channel-routing-state') as any).entries.length, 4);

  const corruptAlertState = { schema: 'bad', version: 7, injected: true };
  const savedEvaluations = structuredClone(view.stored.get('export-retention-evaluations'));
  view.stored.set('export-retention-alert-state', corruptAlertState);
  assert.equal((await view.call(runPath, { account: 'admin', body: {} })).status, 503);
  assert.deepEqual(view.stored.get('export-retention-alert-state'), corruptAlertState);
  assert.deepEqual(view.stored.get('export-retention-evaluations'), savedEvaluations);
});

test('admin policies persist across coordinator restart with no D1 mutations and reject malformed or missing node configuration', async context => {
  const view = fixture(context), before = view.changes();
  assert.equal((await view.call('/api/distribution/order', { account: 'admin', body: { policy } })).status, 200);
  assert.equal((await view.call('/api/retention', { account: 'admin', body: { policy: { mode: 'compact' } } })).status, 200);
  view.restart();
  const distribution = await (await view.call('/api/distribution/order', { account: 'admin' })).json() as any;
  const retention = await (await view.call('/api/retention', { account: 'admin' })).json() as any;
  assert.deepEqual(distribution.policy, policy);
  assert.equal(retention.policy.mode, 'compact');
  assert.equal(retention.limits.historyDays, 7);
  assert.equal(retention.limits.regionalDays, 1);
  assert.equal(retention.limits.auditDays, 7);
  for (const body of [{ policy: { ...policy, version: 2 } }, { policy, extra: true },
    { policy: { ...policy, nodeAffinities: { missing: { regions: ['US'], carriers: [] } } } }]) {
    assert.equal((await view.call('/api/distribution/order', { account: 'admin', body })).status, 400);
  }
  assert.equal((await view.call('/api/retention', { account: 'admin', body: { policy: { mode: 'forever' } } })).status, 400);
  assert.equal(view.changes(), before);
  assert.doesNotMatch(JSON.stringify(distribution), /synthetic-only|example\.invalid|session_version/);
});

test('export validation rule changes and audit evidence persist atomically across restart', async context => {
  const view = fixture(context), before = view.changes();
  const command = { action: 'create', id: 'strict-rule', name: 'Strict rule', formats: ['links'],
    requireExpected: true, maxNodes: 20, rejectLossy: true, rejectDuplicates: true };
  assert.equal((await view.call('/api/export/validation-rules/audit', { account: 'admin' })).status, 200);
  for (const account of [undefined, 'reader']) {
    assert.equal((await view.call('/api/export/validation-rules/audit', { account })).status, account ? 403 : 401);
  }
  assert.equal((await view.call('/api/export/validation-rules', { account: 'admin', body: command })).status, 200);
  const duplicateBody = { format: 'links', text: 'trojan://private-password@edge.example.invalid:443#one\ntrojan://private-password@edge.example.invalid:443#two',
    expected: [{ detail: { type: 'trojan', server: 'edge.example.invalid', port: 443, password: 'private-password' } },
      { detail: { type: 'trojan', server: 'edge.example.invalid', port: 443, password: 'private-password' } }], ruleId: 'strict-rule' };
  const checked = await (await view.call('/api/export/validate', { account: 'admin', body: duplicateBody })).json() as any;
  assert.equal(checked.valid, false);
  assert.deepEqual(checked.rule.violations, [{ code: 'RULE_DUPLICATE_REJECTED', count: 1 }]);
  assert.equal((await view.call('/api/export/validation-rules', { account: 'admin', body: { action: 'update', id: 'strict-rule',
    expectedRevision: 99, name: 'Stale name' } })).status, 409);
  const audit = await (await view.call('/api/export/validation-rules/audit?ruleId=strict-rule', { account: 'admin' })).json() as any;
  assert.equal(audit.matchingEntries, 2);
  assert.deepEqual(audit.summary, { success: 1, rejected: 1,
    byAction: [{ action: 'create', count: 1 }, { action: 'update', count: 1 }],
    byReason: [{ reason: 'revision_conflict', count: 1 }] });
  assert.deepEqual(audit.entries.map((entry: any) => entry.status), ['rejected', 'success']);
  assert.doesNotMatch(JSON.stringify(audit), /Strict rule|Stale name|singbox|secret|password/);
  const download = await view.call('/api/export/validation-rules/audit?format=ndjson&status=rejected', { account: 'admin' });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('Content-Disposition') || '', /subhub-export-validation-rules-audit\.ndjson/);
  assert.equal(download.headers.get('X-Subhub-Audit-Bytes'), String(Buffer.byteLength(await download.clone().text())));
  const [metadata, rejected] = (await download.text()).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(metadata.matchingEntries, 1);
  assert.equal(rejected.reason, 'revision_conflict');
  view.restart();
  const restored = await (await view.call('/api/export/validation-rules', { account: 'admin' })).json() as any;
  assert.equal(restored.state.rules[0].id, 'strict-rule');
  assert.equal(restored.state.rules[0].rejectDuplicates, true);
  const persisted = await (await view.call('/api/export/validation-rules/audit', { account: 'admin' })).json() as any;
  assert.equal(persisted.matchingEntries, 2);
  assert.equal(view.changes(), before);
});

test('corrupt export rule audit fails closed without overwriting retained bytes or changing rules', async context => {
  const view = fixture(context);
  const corrupt = { version: 2, sequence: 9, entries: [{ private: 'keep' }] };
  view.stored.set('export-validation-rule-audit', structuredClone(corrupt));
  const response = await view.call('/api/export/validation-rules', { account: 'admin', body: {
    action: 'create', id: 'blocked-rule', name: 'Blocked rule', formats: ['singbox'], requireExpected: false,
    maxNodes: 10, rejectLossy: false,
  } });
  assert.equal(response.status, 400);
  assert.deepEqual(view.stored.get('export-validation-rule-audit'), corrupt);
  assert.equal(view.stored.has('export-validation-rules'), false);
  const audit = await (await view.call('/api/export/validation-rules/audit', { account: 'admin' })).json() as any;
  assert.equal(audit.degraded, true);
  assert.equal(audit.matchingEntries, 0);
});

test('audit filter presets persist through the coordinator and corrupt storage cannot be overwritten', async context => {
  const view = fixture(context);
  const command = { action: 'create', expectedStateRevision: 0, id: 'rejected-exports', name: 'Rejected exports',
    filters: { action: 'POST /api/export/plans/execute', outcome: 'rejected', lookbackDays: 2 } };
  assert.equal((await view.call('/api/audit/filter-presets', { account: 'reader' })).status, 403);
  assert.equal((await view.call('/api/audit/filter-presets', { account: 'admin', body: command })).status, 200);
  view.restart();
  const restored = await (await view.call('/api/audit/filter-presets', { account: 'admin' })).json() as any;
  assert.equal(restored.state.revision, 1);
  assert.equal(restored.state.presets[0].filters.action, command.filters.action);
  assert.equal((await view.call('/api/audit/filter-presets', { account: 'admin', body: command })).status, 409);
  const corrupt = { version: 1, revision: 1, presets: [{ id: 'private', value: 'must not be replaced' }] };
  view.stored.set('audit-filter-presets', structuredClone(corrupt));
  assert.equal((await view.call('/api/audit/filter-presets', { account: 'admin' })).status, 200);
  const degraded = await (await view.call('/api/audit/filter-presets', { account: 'admin' })).json() as any;
  assert.equal(degraded.degraded, true);
  const attempted = await view.call('/api/audit/filter-presets', { account: 'admin', body: { ...command, expectedStateRevision: 1, id: 'another' } });
  assert.equal(attempted.status, 503);
  assert.deepEqual(view.stored.get('audit-filter-presets'), corrupt);
});

test('export plan API revalidates current inventory before returning attachment bytes', async context => {
  const view = fixture(context), before = view.changes();
  const intent = { format: 'singbox', limit: 1, offset: 0 };
  for (const account of [undefined, 'reader']) {
    const denied = await view.call('/api/export/plans', { account, body: intent });
    assert.equal(denied.status, account ? 403 : 401);
  }
  const planResponse = await view.call('/api/export/plans', { account: 'admin', body: intent });
  assert.equal(planResponse.status, 200);
  const plan = (await planResponse.json() as any).plan;
  assert.equal(plan.outcome, 'ready');
  assert.equal(plan.executable, true);
  assert.equal(plan.selectedNodeIds.length, 1);
  assert.equal(typeof plan.nextCursor, 'string');
  assert.doesNotMatch(JSON.stringify(plan), /synthetic-only|example\.invalid/);
  const nextPlanResponse = await view.call('/api/export/plans', { account: 'admin', body: {
    ...intent, offset: plan.nextOffset, cursor: plan.nextCursor,
  } });
  assert.equal(nextPlanResponse.status, 200);
  const nextPlan = (await nextPlanResponse.json() as any).plan;
  assert.equal(nextPlan.selectedCount, 2);
  assert.equal(nextPlan.selectedNodeIds.length, 1);
  assert.notDeepEqual(nextPlan.selectedNodeIds, plan.selectedNodeIds);
  assert.doesNotMatch(JSON.stringify(nextPlan), /synthetic-only|example\.invalid/);
  const download = await view.call('/api/export/plans/execute', { account: 'admin', body: { plan } });
  assert.equal(download.status, 200);
  const bytes = Buffer.from(await download.arrayBuffer());
  assert.match(download.headers.get('Content-Disposition') || '', /subhub-singbox\.json/);
  assert.equal(download.headers.get('X-Subhub-Export-Plan-Bytes'), String(bytes.length));
  assert.equal(download.headers.get('X-Subhub-Export-Plan-SHA256'), createHash('sha256').update(bytes).digest('hex'));
  const serialized = JSON.parse(bytes.toString('utf8'));
  assert.equal(serialized.outbounds.filter((outbound: any) => outbound.type === 'trojan').length, 1);
  view.sqlite.prepare('UPDATE nodes SET detail=? WHERE id=?').run(JSON.stringify({ type: 'trojan', server: 'changed.example.invalid',
    port: 443, password: 'synthetic-only', tls: true }), plan.selectedNodeIds[0]);
  const stale = await view.call('/api/export/plans/execute', { account: 'admin', body: { plan } });
  assert.equal(stale.status, 400);
  assert.doesNotMatch(await stale.text(), /changed\.example\.invalid|synthetic-only/);
  view.restart();
  const history = await view.call('/api/export/plans/history?days=1', { account: 'admin' });
  assert.equal(history.status, 200);
  const report = await history.json() as any;
  assert.equal(report.matchingEntries, 2);
  assert.deepEqual(report.entries.map((entry: any) => entry.status), ['rejected', 'completed']);
  assert.equal(report.summary.attempts, 2);
  assert.equal(report.summary.completed, 1);
  assert.equal(report.summary.rejected, 1);
  assert.equal(report.daily.find((row: any) => row.format === 'singbox').attempts, 2);
  assert.doesNotMatch(JSON.stringify(report), /node-us|node-jp|changed\.example|synthetic-only|password/);
  const firstAt = new Date(report.entries[1].at).toISOString();
  const lastAt = new Date(report.entries[0].at).toISOString();
  const exactWindow = await view.call(`/api/export/plans/history?from=${encodeURIComponent(firstAt)}&through=${encodeURIComponent(lastAt)}&scope=summary`,
    { account: 'admin' });
  assert.equal(exactWindow.status, 200);
  const exactReport = await exactWindow.json() as any;
  assert.equal(exactReport.matchingEntries, 2);
  assert.deepEqual(exactReport.window, { from: firstAt.slice(0, 10), through: lastAt.slice(0, 10), days: 1,
    fromAt: firstAt, throughAt: lastAt });
  const reasonStats = await view.call('/api/export/plans/history?days=1&scope=statistics&groupBy=reason', { account: 'admin' });
  assert.equal(reasonStats.status, 200);
  const reasonReport = await reasonStats.json() as any;
  assert.equal(reasonReport.statistics.groupBy, 'reason');
  assert.deepEqual(reasonReport.statistics.groups.map((row: any) => row.key), ['completed', 'stale_plan']);
  assert.deepEqual(reasonReport.entries, []);
  const historyCsv = await view.call('/api/export/plans/history?days=1&format=csv', { account: 'admin' });
  const historyBytes = Buffer.from(await historyCsv.arrayBuffer());
  assert.match(historyCsv.headers.get('Content-Disposition') || '', /subhub-export-execution-history\.csv/);
  assert.equal(historyCsv.headers.get('X-Subhub-History-Bytes'), String(historyBytes.length));
  assert.equal(historyCsv.headers.get('X-Subhub-History-SHA256'), createHash('sha256').update(historyBytes).digest('hex'));
  assert.equal((await view.call('/api/export/plans/history', { account: 'reader' })).status, 403);
  assert.equal((await view.call('/api/export/plans?unexpected=1', { account: 'admin', body: intent })).status, 400);
  assert.equal(view.changes(), before + 1);
});

test('hinted subscriptions separate representations and conditional requests while rechecking token authorization', async context => {
  const view = fixture(context);
  assert.equal((await view.call('/api/distribution/order', { account: 'admin', body: { policy } })).status, 200);
  const base = '/sub/' + token + '?target=links';
  const ordinary = await view.call(base), ordinaryText = await ordinary.text();
  assert.equal(ordinary.status, 200);
  assert.ok(ordinaryText.indexOf('node-jp') < ordinaryText.indexOf('node-us'));
  const us = await view.call(base + '&region=US'), usText = await us.text();
  assert.equal(us.status, 200);
  assert.ok(usText.indexOf('node-us') < usText.indexOf('node-jp'));
  const usTag = us.headers.get('ETag')!;
  assert.notEqual(usTag, ordinary.headers.get('ETag'));
  assert.equal((await view.call(base + '&region=US', { etag: usTag })).status, 304);
  const jp = await view.call(base + '&region=JP', { etag: usTag });
  assert.equal(jp.status, 200);
  assert.equal(await jp.text(), ordinaryText);
  assert.equal((await view.call(base, { etag: ordinary.headers.get('ETag')! })).status, 304);
  assert.equal((await view.call(base + '&carrier=carrier-a')).status, 200);
  assert.equal((await view.call(base + '&region=US&region=JP')).status, 400);
  view.sqlite.prepare('DELETE FROM tokens WHERE token=?').run(token);
  assert.equal((await view.call(base + '&region=US', { etag: usTag })).status, 403);
});

test('alarm cleanup persists a bounded cursor across restart and complete sweeps avoid repeated writes', async context => {
  let current = Date.now();
  context.mock.method(Date, 'now', () => current);
  const day = 86_400_000, view = fixture(context);
  const history = JSON.stringify([{ t: new Date(current - 31 * day).toISOString(), ok: 0 },
    { t: new Date(current - 1000).toISOString(), ok: 1 }]);
  const insert = view.sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,history,created) VALUES(?,?,?,?,?,?,?,?,?)');
  for (let index = 0; index < 50; index++) {
    const id = 'retention-' + String(index).padStart(3, '0');
    insert.run(id, id, '{}', 'trojan', 'synthetic.invalid', 443, id, history, '');
  }
  const scheduler = createSchedulerState(current);
  for (const phase of Object.keys(scheduler.due) as Array<keyof typeof scheduler.due>) scheduler.due[phase] = current + 10 * day;
  view.stored.set('scheduler', scheduler);
  view.restart();
  const before = view.changes();
  await view.alarm();
  assert.equal(view.changes(), before);
  const planned = view.stored.get('retention-pending-plan') as any;
  assert.equal(planned.stage, 'scheduled-pending');
  assert.equal(planned.cursorAfter, 'retention-047');
  const first = view.stored.get('backend-policies') as any;
  assert.equal(first.cleanup.cursor, '');
  assert.equal(first.cleanup.nextAt, current + 60_000);
  current += 60_000;
  view.restart();
  await view.alarm();
  assert.equal(view.changes() - before, 48);
  const applied = view.stored.get('backend-policies') as any;
  assert.equal(applied.cleanup.cursor, 'retention-047');
  assert.equal(applied.cleanup.nextAt, current + 60_000);
  current += 60_000;
  view.restart();
  await view.alarm();
  const finalPlan = view.stored.get('retention-pending-plan') as any;
  assert.equal(finalPlan.cursorAfter, '');
  assert.equal(finalPlan.complete, true);
  current += 60_000;
  view.restart();
  await view.alarm();
  assert.equal(view.changes() - before, 50);
  const complete = view.stored.get('backend-policies') as any;
  assert.equal(complete.cleanup.cursor, '');
  assert.equal(complete.cleanup.nextAt, current + day);
  const rows = view.sqlite.prepare("SELECT history FROM nodes WHERE id LIKE 'retention-%'").all();
  assert.ok(rows.every(row => JSON.parse(String(row.history)).length === 1));
  const completedWrites = view.changes();
  await view.alarm();
  assert.equal(view.changes(), completedWrites);
  current += day;
  view.restart();
  await view.alarm();
  current += 60_000;
  await view.alarm();
  assert.equal(view.changes(), completedWrites);
});

test('cleanup defers under the observed write budget without advancing its persisted cursor', async context => {
  const current = Date.now(), view = fixture(context), day = 86_400_000;
  context.mock.method(Date, 'now', () => current);
  const history = JSON.stringify([{ t: new Date(current - 31 * day).toISOString(), ok: 0 }]);
  view.sqlite.prepare('UPDATE nodes SET history=?').run(history);
  const scheduler = createSchedulerState(current);
  for (const phase of Object.keys(scheduler.due) as Array<keyof typeof scheduler.due>) scheduler.due[phase] = current + day;
  view.stored.set('scheduler', scheduler);
  view.stored.set('usage', { day: new Date(current).toISOString().slice(0, 10), rows_read: 0, rows_written: 44_001 });
  view.restart();
  const before = view.changes();
  await view.alarm();
  assert.equal(view.changes(), before);
  assert.equal((view.stored.get('backend-policies') as any).cleanup.cursor, '');
  assert.ok(view.sqlite.prepare('SELECT history FROM nodes').all().every(row => row.history === history));
  assert.ok(view.queries.every(sql => !sql.startsWith('SELECT id,CASE WHEN length(history)')));
});
