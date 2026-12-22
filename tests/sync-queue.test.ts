import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateSyncWrites, selectSyncSource } from '../src/sync-queue.ts';
import { nextUtcDay } from '../src/free-policy.ts';
import { createSchedulerState, normalizeSchedulerState, runScheduledStep, syncResultChanged } from '../src/scheduler.ts';
import type { Env } from '../src/types.ts';

const now = Date.parse('2026-12-12T12:00:00Z');
const sources = [
  { id: 'large', lastAttemptAt: 0, nodeCount: 5000 },
  { id: 'small', lastAttemptAt: 1, nodeCount: 10 },
];

test('budget queue admits affordable work without erasing the oldest large source priority', () => {
  const constrained = selectSyncSource(sources, 60, now, { remaining: 2000, limit: 45000 });
  assert.equal(constrained.sourceId, 'small');
  assert.equal(constrained.deferred, 1);
  assert.equal(sources[0].lastAttemptAt, 0);
  const afterReset = selectSyncSource(sources, 60, nextUtcDay(now), { remaining: 45000, limit: 45000 });
  assert.equal(afterReset.sourceId, 'large');
  assert.equal(estimateSyncWrites(5000), 40064);
  assert.equal(estimateSyncWrites(0), 1064);
});

test('all deferred sources wait for reset while oversized and invalid budgets fail closed', () => {
  const deferred = selectSyncSource(sources, 60, now, { remaining: 0, limit: 45000 });
  assert.equal(deferred.sourceId, null);
  assert.equal(deferred.nextAt, nextUtcDay(now));
  assert.equal(deferred.reason, 'budget_deferred');
  assert.equal(selectSyncSource([sources[0]], 60, now, { remaining: 1000, limit: 1000 }).reason, 'oversized');
  assert.equal(selectSyncSource(sources, 60, now, { remaining: NaN, limit: 45000 }).sourceId, null);
});

test('all sources retain deterministic fairness across JSON restarts and future work stays scheduled', () => {
  let rows = Array.from({ length: 250 }, (_, index) => ({ id: 'source-' + String(index).padStart(3, '0'), lastAttemptAt: 0, nodeCount: 1 }));
  const visited: string[] = [];
  for (let index = 0; index < 250; index++) {
    const selected = selectSyncSource(rows, 60, now + index * 60000, { remaining: 45000, limit: 45000 });
    assert.ok(selected.sourceId);
    visited.push(selected.sourceId!);
    rows = JSON.parse(JSON.stringify(rows.map(row => row.id === selected.sourceId ? { ...row, lastAttemptAt: now + index * 60000 } : row)));
  }
  assert.equal(new Set(visited).size, 250);
  const state = createSchedulerState(now);
  state.syncAttempts = Object.fromEntries(rows.map(row => [row.id, row.lastAttemptAt]));
  state.syncSelections = Object.fromEntries(rows.map((row, index) => [row.id, index]));
  assert.equal(Object.keys(normalizeSchedulerState(JSON.parse(JSON.stringify(state)), now).syncAttempts!).length, 250);
  assert.equal(Object.keys(normalizeSchedulerState(JSON.parse(JSON.stringify(state)), now).syncSelections!).length, 250);
  const future = selectSyncSource([{ id: '__proto__', lastAttemptAt: now, nodeCount: 1 }], 60, now);
  assert.equal(future.sourceId, null);
  assert.equal(future.nextAt, now + 3600000);
});

test('sync contention uses configured quota strategy and stable persisted service counts', () => {
  const candidates = [
    { id: 'heavy', lastAttemptAt: 0, nodeCount: 8 },
    { id: 'light', lastAttemptAt: 0, nodeCount: 2 },
  ];
  const policy = { strategy: 'weighted_share' as const, weights: { heavy: 3 } };
  assert.equal(selectSyncSource(candidates, 1, now, undefined, policy, { heavy: 2, light: 1 }).sourceId, 'heavy');
  assert.equal(selectSyncSource(candidates, 1, now, undefined, policy, { heavy: 4, light: 1 }).sourceId, 'light');
  assert.equal(selectSyncSource(candidates, 1, now, undefined,
    { strategy: 'proportional_demand', weights: {} }, { heavy: 3, light: 1 }).sourceId, 'heavy');
  assert.equal(selectSyncSource(candidates, 1, now, undefined,
    { strategy: 'equal_share', weights: {} }, { heavy: 3, light: 1 }).sourceId, 'light');
});

test('prototype-shaped source IDs use own fairness counts and weights only', () => {
  const ordinary = { id: 'ordinary', lastAttemptAt: 0, nodeCount: 1 };
  const constructor = { id: 'constructor', lastAttemptAt: 0, nodeCount: 1 };
  assert.equal(selectSyncSource([ordinary, constructor], 1, now, undefined, undefined, { ordinary: 1 }).sourceId, 'constructor');
  assert.equal(selectSyncSource([constructor, ordinary], 1, now, undefined,
    { strategy: 'priority_first', weights: { ordinary: 5 } }).sourceId, 'ordinary');
  const proto = { id: '__proto__', lastAttemptAt: 0, nodeCount: 1 };
  assert.equal(selectSyncSource([ordinary, proto], 1, now, undefined, undefined, { ordinary: 1 }).sourceId, '__proto__');
});

test('source governance applies suspension, adaptive intervals and quality-weighted service', () => {
  const suspended = selectSyncSource([{ id: 'suspended', lastAttemptAt: now - 60_000, nodeCount: 1,
    suspendedUntil: now + 10_000 }], 1, now);
  assert.equal(suspended.sourceId, null);
  assert.equal(suspended.nextAt, now + 10_000);
  const degraded = selectSyncSource([{ id: 'degraded', lastAttemptAt: now - 60_000, nodeCount: 1,
    intervalMultiplier: 2, qualityWeight: 0.5 }], 1, now);
  assert.equal(degraded.sourceId, null);
  assert.equal(degraded.nextAt, now + 60_000);
  const fair = selectSyncSource([
    { id: 'degraded', lastAttemptAt: 0, nodeCount: 1, qualityWeight: 0.5 },
    { id: 'trusted', lastAttemptAt: 0, nodeCount: 1, qualityWeight: 1.25 },
  ], 1, now, undefined, undefined, { degraded: 1, trusted: 1 });
  assert.equal(fair.sourceId, 'trusted');
});

test('future persisted attempts do not suppress a source indefinitely', () => {
  const result = selectSyncSource([{ id: 'future', lastAttemptAt: now + 60 * 60_000, nodeCount: 1 }], 60, now);
  assert.equal(result.sourceId, 'future');
  assert.equal(result.nextAt, now + 60_000);
});

test('250-source benchmark compares throttling intervals and priority-weighted service under a daily write budget', () => {
  const simulate = (intervalMin: number, strategy: 'equal_share' | 'priority_first', dailyLimit = 1_000_000) => {
    const sources = Array.from({ length: 250 }, (_, index) => ({
      id: 'source-' + String(index).padStart(3, '0'), lastAttemptAt: 0, nodeCount: 10,
    }));
    const weights = Object.fromEntries(sources.slice(225).map(source => [source.id, 100]));
    const selections: Record<string, number> = {};
    let dailyWrites = 0, previousDay = -1, completed = 0, deferred = 0;
    const counts = new Map<string, number>();
    for (let minute = 0; minute < 60 * 24; minute++) {
      const benchmarkNow = now + minute * 60_000;
      const day = Math.floor(minute / 1440);
      if (day !== previousDay) { dailyWrites = 0; previousDay = day; }
      const result = selectSyncSource(sources, intervalMin, benchmarkNow,
        { remaining: Math.max(0, dailyLimit - dailyWrites), limit: dailyLimit }, { strategy, weights }, selections);
      deferred += result.deferred;
      if (!result.sourceId) continue;
      const selected = sources.find(source => source.id === result.sourceId)!;
      const writes = estimateSyncWrites(selected.nodeCount);
      dailyWrites += writes;
      selected.lastAttemptAt = benchmarkNow;
      selections[selected.id] = (selections[selected.id] || 0) + 1;
      counts.set(selected.id, (counts.get(selected.id) || 0) + 1);
      completed++;
    }
    const priority = sources.slice(225).reduce((sum, source) => sum + (counts.get(source.id) || 0), 0);
    const ordinary = sources.slice(0, 225).reduce((sum, source) => sum + (counts.get(source.id) || 0), 0);
    return { completed, deferred, priority, ordinary };
  };
  const baseline = simulate(360, 'equal_share');
  const slower = simulate(720, 'equal_share');
  const prioritized = simulate(360, 'priority_first');
  const budgetCapped = simulate(60, 'equal_share', 45_000);
  assert.ok(baseline.completed > slower.completed, 'longer source throttle lowers scheduled throughput');
  assert.ok(prioritized.priority / baseline.priority > prioritized.ordinary / baseline.ordinary,
    `configured weights grant higher service share to priority sources (${prioritized.priority}/${prioritized.ordinary} vs ${baseline.priority}/${baseline.ordinary})`);
  assert.ok(budgetCapped.deferred > 0, '250-source workload exercises the write-budget throttle');
});

test('an affordable source beyond a hundred blocked sources is admitted', () => {
  const blocked = Array.from({ length: 150 }, (_, index) => ({ id: 'blocked-' + index, lastAttemptAt: 0, nodeCount: 5000 }));
  const result = selectSyncSource([...blocked, { id: 'affordable', lastAttemptAt: 1, nodeCount: 1 }], 60, now,
    { remaining: 2000, limit: 45000 });
  assert.equal(result.sourceId, 'affordable');
  assert.equal(result.deferred, 150);
});

for (const membership of [JSON.stringify(Array(5000).fill('node')), 'null', '{}']) test('production scheduler safely defers membership ' + membership.slice(0, 20), async () => {
  const statements: string[] = [];
  const env = { REMOTE_HTTP_ENABLED: 'true', CLOUD: {
    memo: async (_key: string, _ttl: number, load: () => Promise<unknown>) => load(),
    syncWriteBudget: () => ({ remaining: 2000, limit: 45000 }),
  }, DB: { prepare(sql: string) {
    statements.push(sql);
    return { all: async () => ({ results: sql.includes('FROM settings') ? [{ key: 'auto_sync_min', value: '60' }]
      : [{ id: 'large', node_ids: membership, last_sync: null }] }) };
  } } } as unknown as Env;
  const state = createSchedulerState(now);
  for (const phase of Object.keys(state.due) as Array<keyof typeof state.due>) state.due[phase] = now + 86400000;
  state.due.sync = now;
  const result = await runScheduledStep(env, state, { nowMs: now });
  assert.equal(result.error, undefined);
  assert.equal(result.changed, false);
  assert.equal(result.state.due.sync, nextUtcDay(now));
  assert.deepEqual(result.state.syncAttempts, {});
  assert.ok(statements.every(sql => sql.startsWith('SELECT')));
});

test('resumable fetch progress is not reported as a subscription change', () => {
  assert.equal(syncResultChanged({ added: 0, removed: 0, skipped: 0 }), false);
  assert.equal(syncResultChanged({ added: 1, removed: 0, skipped: 0, change: { type: 'source_content_changed' } }), true);
  assert.equal(syncResultChanged(Object.create({ change: {} })), false);
});
