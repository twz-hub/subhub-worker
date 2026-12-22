import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { appendImportStatistic, importStatisticsDownload, importStatisticsView, manageImportStatistics } from '../src/import-statistics';
import type { Env } from '../src/types';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application.ts');

class MemoryD1 {
  readonly db = new DatabaseSync(':memory:');
  constructor() {
    this.db.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
    this.db.exec(readFileSync(new URL('../migrations/0004_subscription_content_hash.sql', import.meta.url), 'utf8'));
    this.db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', '2');
  }
  prepare(sql: string) {
    const execute = (values: unknown[]) => {
      const statement = this.db.prepare(sql);
      if (statement.columns().length) return { results: statement.all(...values), success: true, meta: { changes: 0 } };
      const result = statement.run(...values);
      return { results: [], success: true, meta: { changes: Number(result.changes) } };
    };
    let values: unknown[] = [];
    return { bind(...args: unknown[]) { values = args; return this; }, all: async () => execute(values),
      first: async () => execute(values).results[0] ?? null, run: async () => execute(values) };
  }
  async batch(statements: Array<{ all: () => Promise<unknown> }>) {
    this.db.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.all());
      this.db.exec('COMMIT');
      return results;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}

const secret = 'synthetic-import-statistics-session-secret-at-least-32-characters';
const origin = 'https://panel.example.invalid';

function fixture(t: TestContext) {
  const database = new MemoryD1();
  t.after(() => database.db.close());
  for (const [id, role] of [['admin-id', 'admin'], ['user-id', 'user']]) {
    database.db.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
      .run(id, id, 'unused', role, '2026-12-16', 'version-' + id);
  }
  let state: unknown;
  let writeFailure = false;
  const cloud = {
    recordImportStatistic: async (event: Parameters<typeof appendImportStatistic>[1]) => {
      if (writeFailure) throw new Error('synthetic storage unavailable');
      const next = appendImportStatistic(state, event);
      if (next.appended) state = next.state;
      return next.appended;
    },
    importStatistics: async (query: Parameters<typeof importStatisticsView>[1]) => importStatisticsView(state, query),
    downloadImportStatistics: async (query: Parameters<typeof importStatisticsDownload>[1]) => importStatisticsDownload(state, query),
    manageImportStatistics: async (command: unknown) => {
      const change = await manageImportStatistics(state, command);
      if (change.changed) state = change.state;
      return change.result;
    },
  };
  const env = { DB: database, SESSION_SECRET: secret, CLOUD: cloud } as unknown as Env;
  const cookie = (id: string) => {
    const payload = Buffer.from(JSON.stringify({ id, version: 'version-' + id, exp: Date.now() + 600_000 })).toString('base64url');
    return `__Host-subhub_panel=${payload}.${createHmac('sha256', secret).update(payload).digest('hex')}`;
  };
  const request = async (path: string, options: { method?: string; body?: unknown; role?: 'admin' | 'user' | null } = {}) => {
    const id = options.role === 'user' ? 'user-id' : 'admin-id';
    const response = await applicationFetch(new Request(origin + path, { method: options.method ?? 'GET',
      headers: { ...(options.role === null ? {} : { Cookie: cookie(id) }),
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json', Origin: origin }) },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }) }), env);
    return response;
  };
  return { database, request, setWriteFailure: (value: boolean) => { writeFailure = value; }, state: () => state };
}

test('successful imports feed admin-only, filtered import statistics without persisting source details', async t => {
  const now = Date.UTC(2026, 11, 21, 12);
  t.mock.method(Date, 'now', () => now);
  const view = fixture(t);
  const imported = await view.request('/api/nodes/import', { method: 'POST', body: { mode: 'text',
    value: 'trojan://synthetic-password@private-node.example.invalid:443#Private-node' } });
  assert.equal(imported.status, 200);
  const importedBody = await imported.json() as any;
  assert.equal(importedBody.statistics_recorded, true);
  assert.equal(importedBody.added, 1);

  const forbidden = await view.request('/api/nodes/import/statistics', { role: 'user' });
  assert.equal(forbidden.status, 403);
  const response = await view.request('/api/nodes/import/statistics?days=1&sourceType=manual');
  assert.equal(response.status, 200);
  const report = await response.json() as any;
  assert.equal(report.summary.batches, 1);
  assert.equal(report.summary.added, 1);
  assert.equal(report.entries[0].kind, 'links');
  assert.equal(report.entries[0].sourceType, 'manual');
  assert.doesNotMatch(JSON.stringify({ report, state: view.state() }), /synthetic-password|private-node|example\.invalid|Private-node/);

  const day = new Date(now).toISOString().slice(0, 10);
  const exactWindow = await view.request(`/api/nodes/import/statistics?from=${day}&through=${day}&outcome=clean`);
  assert.equal(exactWindow.status, 200);
  const exactReport = await exactWindow.json() as any;
  assert.deepEqual(exactReport.window, { from: day, through: day, days: 1, timezone: 'UTC' });
  assert.equal(exactReport.summary.batches, 1);
  assert.deepEqual(exactReport.summary.byOutcome.map((row: any) => [row.outcome, row.batches]), [
    ['clean', 1], ['skipped', 0], ['errors', 0],
  ]);
  const comparedResponse = await view.request(`/api/nodes/import/statistics?from=${day}&through=${day}&compare=previous`);
  assert.equal(comparedResponse.status, 200);
  const comparedReport = await comparedResponse.json() as any;
  assert.equal(comparedReport.comparison.mode, 'previous');
  assert.equal(comparedReport.comparison.complete, true);
  assert.equal(comparedReport.comparison.current.batches, 1);
  assert.equal(comparedReport.comparison.previous.batches, 0);
  assert.equal(comparedReport.comparison.delta.batches, 1);
  assert.equal(comparedReport.comparison.trend.length, 1);
  assert.equal(comparedReport.comparison.trend[0].relativeDay, 1);
  assert.equal((await view.request(`/api/nodes/import/statistics?from=${day}&through=${day}&days=1`)).status, 400);
  assert.equal((await view.request(`/api/nodes/import/statistics?from=${day}&through=${day}&compare=unsupported`)).status, 400);

  const csv = await view.request('/api/nodes/import/statistics?format=csv&kind=links');
  assert.equal(csv.status, 200, await csv.clone().text());
  assert.match(csv.headers.get('Content-Type') ?? '', /text\/csv/);
  assert.ok(csv.headers.has('X-Subhub-Import-Statistics-SHA256'));
  assert.match(await csv.text(), /"links","manual","1","0","1","0"/);
});

test('import statistics API cursor pages exclude batches committed after the first page', async t => {
  const now = Date.UTC(2026, 11, 21, 12);
  t.mock.method(Date, 'now', () => now);
  const view = fixture(t);
  for (const value of ['trojan://first@first.example.invalid:443', 'trojan://second@second.example.invalid:443']) {
    const imported = await view.request('/api/nodes/import', { method: 'POST', body: { mode: 'text', value } });
    assert.equal(imported.status, 200);
  }
  const day = new Date(now).toISOString().slice(0, 10);
  const firstResponse = await view.request(`/api/nodes/import/statistics?from=${day}&through=${day}&limit=1`);
  assert.equal(firstResponse.status, 200);
  const firstPage = await firstResponse.json() as any;
  assert.equal(firstPage.totalEntries, 2);
  assert.equal(firstPage.entries[0].id, 1);
  assert.equal(typeof firstPage.nextCursor, 'string');

  const laterImport = await view.request('/api/nodes/import', { method: 'POST', body: { mode: 'text',
    value: 'trojan://later@later.example.invalid:443' } });
  assert.equal(laterImport.status, 200);
  const secondResponse = await view.request(`/api/nodes/import/statistics?from=${day}&through=${day}&limit=1&cursor=${encodeURIComponent(firstPage.nextCursor)}`);
  assert.equal(secondResponse.status, 200);
  const secondPage = await secondResponse.json() as any;
  assert.equal(secondPage.totalEntries, 2);
  assert.equal(secondPage.summary.batches, 2);
  assert.deepEqual(secondPage.entries.map((entry: any) => entry.id), [2]);
  assert.equal(secondPage.nextOffset, null);
  assert.equal(secondPage.nextCursor, null);
});

test('import statistics write failure does not disguise a committed node import', async t => {
  const view = fixture(t);
  view.setWriteFailure(true);
  const imported = await view.request('/api/nodes/import', { method: 'POST', body: { mode: 'text',
    value: 'trojan://synthetic-password@committed-node.example.invalid:443#Committed' } });
  assert.equal(imported.status, 200);
  const body = await imported.json() as any;
  assert.equal(body.ok, true);
  assert.equal(body.statistics_recorded, false);
  assert.equal(view.database.db.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 1);
});

test('import statistics prune requires admin and a fresh confirmed preview before deleting batches', async t => {
  const view = fixture(t);
  for (const value of ['trojan://first@first.example.invalid:443', 'trojan://second@second.example.invalid:443']) {
    const response = await view.request('/api/nodes/import', { method: 'POST', body: { mode: 'text', value } });
    assert.equal(response.status, 200);
  }
  const forbidden = await view.request('/api/nodes/import/statistics/prune', { role: 'user', method: 'POST', body: {
    action: 'preview', throughId: 1,
  } });
  assert.equal(forbidden.status, 403);
  const previewResponse = await view.request('/api/nodes/import/statistics/prune', { method: 'POST', body: {
    action: 'preview', throughId: 1,
  } });
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json() as any;
  assert.equal(preview.plan.removeCount, 1);
  const stale = await view.request('/api/nodes/import/statistics/prune', { method: 'POST', body: {
    action: 'apply', throughId: 1, expectedSequence: preview.plan.expectedSequence + 1,
    fingerprint: preview.plan.fingerprint, confirmed: true,
  } });
  assert.equal(stale.status, 409);
  const applied = await view.request('/api/nodes/import/statistics/prune', { method: 'POST', body: {
    action: 'apply', throughId: 1, expectedSequence: preview.plan.expectedSequence,
    fingerprint: preview.plan.fingerprint, confirmed: true,
  } });
  assert.equal(applied.status, 200);
  const statistics = await view.request('/api/nodes/import/statistics?days=1');
  const report = await statistics.json() as any;
  assert.equal(report.totalEntries, 1);
  assert.equal(report.entries[0].id, 2);
});
