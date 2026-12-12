import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { buildNodeHistoryReplay, nodeHistoryReplay } from '../src/node-history-replay.ts';
import type { Env } from '../src/types.ts';

const now = Date.parse('2026-12-12T12:00:00Z');
const cutoff = Date.parse('2026-12-12T00:00:00Z');

test('replay reconstructs only retained evidence through the requested instant without inventing state', () => {
  const rows = [{ id: 'a', history: [
    { t: '2026-12-12T11:00:00Z', ok: 0, ms: 123, detail: 'PRIVATE' },
    { t: '2026-12-12 09:00:00', ok: 1, ms: 8 },
    { t: '2026-12-12T02:00:00Z', ok: 1, reason: 'udp_unsupported' },
    { t: '2026-12-12T13:00:00Z', ok: 1 },
    { t: '2026-02-30T01:00:00Z', ok: 1 },
    { t: '2026-12-12T01:00:00Z', ok: '1' }, null,
  ] }, { id: 'empty', history: '{}' }];
  const result = buildNodeHistoryReplay(rows, cutoff, Date.parse('2026-12-12T10:00:00Z'), now);
  assert.deepEqual(result[0].samples, [
    { at: '2026-12-12T01:00:00.000Z', status: 'measured', ok: true, latencyMs: 8 },
    { at: '2026-12-12T02:00:00.000Z', status: 'skipped', ok: null, latencyMs: null },
  ]);
  assert.equal(result[0].stateAt?.status, 'skipped');
  assert.equal(result[0].coverage.invalidSamples, 4);
  assert.equal(result[1].stateAt, null);
  assert.equal(result[1].coverage.state, 'unknown');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|detail/);
  assert.equal(buildNodeHistoryReplay([{ id: 'a', history: Array(60).fill({ t: '2026-12-12T01:00:00Z', ok: 1 }) }], cutoff, now, now)[0].samples.length, 40);
});

test('history query uses bounded projections, pagination and IDs while remaining read-only', async context => {
  const database = new DatabaseSync(':memory:');
  context.after(() => database.close());
  database.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
  for (const id of ['a', 'b', 'c']) database.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,history,created)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(id, 'PRIVATE_NAME', '{"password":"PRIVATE_SECRET"}', 'trojan', 'PRIVATE_HOST', 443, id,
    id === 'c' ? 'x'.repeat(65_537) : JSON.stringify([{ t: '2026-12-12T01:00:00Z', ok: 1, ms: 1 }]), '2026-12-12');
  const queries: string[] = [];
  const env = { DB: { prepare(query: string) {
    queries.push(query);
    let bindings: unknown[] = [];
    const statement = { bind(...values: unknown[]) { bindings = values; return statement; },
      async all() { return { results: database.prepare(query).all(...bindings as any[]) }; } };
    return statement;
  } } } as unknown as Env;
  const url = (query: string) => new URL('https://panel.invalid/api/nodes/history/replay?' + query);
  const before = database.prepare('SELECT total_changes() AS n').get()!.n;
  const first = await nodeHistoryReplay(env, url('limit=2&at=2026-12-12T10:00:00Z'), now);
  assert.deepEqual(first.nodes.map(node => node.id), ['a', 'b']);
  assert.equal(first.nextCursor, 'b');
  const second = await nodeHistoryReplay(env, url('limit=2&after=b'), now);
  assert.equal(second.nodes[0].coverage.historyOversized, true);
  assert.equal(second.nodes[0].stateAt, null);
  const selected = await nodeHistoryReplay(env, url('ids=c,a'), now);
  assert.deepEqual(selected.nodes.map(node => node.id), ['a', 'c']);
  assert.equal(database.prepare('SELECT total_changes() AS n').get()!.n, before);
  assert.ok(queries.every(query => /^SELECT id,CASE WHEN length\(history\)/.test(query) && !/name|detail|server|SELECT \*/.test(query)));
  assert.doesNotMatch(JSON.stringify([first, second, selected]), /PRIVATE|password/);
});

test('invalid time windows and unbounded or ambiguous selections fail before database access', async () => {
  const env = { DB: { prepare() { throw new Error('UNEXPECTED_DB'); } } } as unknown as Env;
  for (const query of ['limit=101', 'days=31', 'ids=', 'ids=a,a', 'ids=a&limit=1', 'ids=a&after=', 'after=',
    'at=2026-12-13T00:00:00Z', 'at=2026-02-30T00:00:00Z', 'at=2026-12-01T00:00:00Z',
    'at=2026-12-12', 'at=2026-12-12T00:00:00%2B08:00', 'days=7&days=1', 'unknown=x']) {
    await assert.rejects(nodeHistoryReplay(env, new URL('https://panel.invalid/api/nodes/history/replay?' + query), now), /历史回放/);
  }
});
