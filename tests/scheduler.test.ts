import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import type { Env, Settings } from '../src/types.ts';
import { defaults } from '../src/store.ts';
import {
  FREE_HEALTH_DAILY_WRITES, getFreePolicy, nextUtcDay,
} from '../src/free-policy.ts';
import {
  createSchedulerState, invalidateSchedulerInventory, isQuotaError, normalizeSchedulerState,
  extendQuotaPause, reserveHealthQueue, runScheduledStep, safeAlarmTimestamp, schedulerAlarmRepairAt, schedulerRecoveryAlarmAt,
  cleanupExpiredRows, type SchedulerDependencies, type SchedulerPhase, type SchedulerState,
} from '../src/scheduler.ts';
import { AppSignal } from '../src/util.ts';
import { syntheticEgress } from './helpers/synthetic-egress.ts';

const START = Date.parse('2026-11-19T01:00:00Z');
const env = { REMOTE_HTTP_ENABLED: 'true', EGRESS: syntheticEgress } as Env;

function dependencies(patch: Partial<SchedulerDependencies> = {}): SchedulerDependencies {
  return {
    settings: async () => ({ ...defaults }),
    inventory: async () => 100,
    runningHealth: async () => null,
    queueHealth: async () => ({ queued: true, checking: true }),
    advanceHealth: async () => ({ advanced: true, progress: { done: 3, total: 100 } }),
    sync: async (_env, _interval, now) => ({ nextAt: now + 60_000, changed: true }),
    backup: async () => {}, clash: async () => {}, cleanup: async () => {},
    ...patch,
  };
}

function only(phase: SchedulerPhase, patch: Partial<SchedulerState> = {}, now = START): SchedulerState {
  const state = createSchedulerState(now);
  for (const key of Object.keys(state.due) as SchedulerPhase[]) state.due[key] = now + 3600_000;
  state.due[phase] = now;
  return { ...state, nodeCount: 100, ...patch };
}

test('Free policy scales automatically with inventory and preserves explicit off', () => {
  const tiny = getFreePolicy(1, 10), medium = getFreePolicy(100, 10), large = getFreePolicy(5000, 10);
  assert.equal(tiny.effective_check_interval_min, 10);
  assert.ok(medium.effective_check_interval_min > tiny.effective_check_interval_min);
  assert.ok(large.effective_check_interval_min > medium.effective_check_interval_min);
  assert.equal(large.node_count, 5000);
  assert.equal(large.estimated_health_writes_per_round, 80_064);
  assert.equal(getFreePolicy(5000, 0).effective_check_interval_min, 0);
  assert.equal(getFreePolicy(0, 10).effective_check_interval_min, 0);
  assert.equal(getFreePolicy(1, 120).effective_check_interval_min, 120);
});

test('manual queue reserves indexed-write allowance without mutating its input', () => {
  const state = createSchedulerState(START);
  const result = reserveHealthQueue(state, 5000, START);
  assert.equal(result.allowed, true);
  assert.equal(result.estimatedWrites, 15_016);
  assert.equal(result.state.healthWrites, 15_016);
  assert.equal(state.healthWrites, 0);
  const blocked = reserveHealthQueue(result.state, 5000, START);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.state.healthWrites, 15_016);
  assert.equal(blocked.nextAvailableMs, nextUtcDay(START));
});

test('persisted subscription attempt clocks are bounded and copied independently', () => {
  const state = createSchedulerState(START);
  state.syncAttempts = { 'valid-source': START, bad: -1, invalid: Infinity };
  const repaired = normalizeSchedulerState(JSON.parse(JSON.stringify(state)), START);
  assert.deepEqual(repaired.syncAttempts, { 'valid-source': START });
  repaired.syncAttempts!['valid-source']++;
  assert.equal(state.syncAttempts['valid-source'], START);
});

test('health allowance resets at the UTC day boundary and retains progress state', () => {
  const state = createSchedulerState(START);
  state.healthWrites = FREE_HEALTH_DAILY_WRITES;
  state.nodeCount = 5000;
  state.healthPausedUntil = nextUtcDay(START);
  const result = reserveHealthQueue(state, 3, nextUtcDay(START));
  assert.equal(result.allowed, true);
  assert.equal(result.state.healthWrites, 25);
  assert.equal(result.state.nodeCount, 5000);
  assert.equal(result.state.day, '2026-11-20');
});

test('one alarm performs one phase and round robin lets every due task run', async () => {
  const calls: string[] = [];
  const deps = dependencies({
    inventory: async () => { calls.push('inventory'); return 100; },
    queueHealth: async () => { calls.push('health'); return { queued: true, checking: true }; },
    sync: async (_env, _interval, now) => { calls.push('sync'); return { nextAt: now + 60_000, changed: true }; },
    backup: async () => { calls.push('backup'); },
    clash: async () => { calls.push('clash'); },
    cleanup: async () => { calls.push('cleanup'); },
    settings: async () => ({ ...defaults, auto_sync_min: 1, clash_api_url: 'https://example.com', clash_sync_min: 1 }),
  });
  let state = createSchedulerState(START);
  const phases: Array<SchedulerPhase | null> = [];
  for (let i = 0; i < 6; i++) {
    const previousCalls = calls.length;
    const result = await runScheduledStep(env, state, { nowMs: START + i * 1000, dependencies: deps });
    phases.push(result.phase);
    assert.equal(calls.length, previousCalls + 1);
    state = result.state;
  }
  assert.deepEqual(phases, ['inventory', 'health', 'sync', 'backup', 'clash', 'cleanup']);
  assert.deepEqual(calls, phases);
});

test('each health alarm advances only one bounded batch', async () => {
  let advances = 0;
  const deps = dependencies({
    runningHealth: async () => ({ total: 5000, done: 100 }),
    advanceHealth: async () => { advances++; return { advanced: true, progress: { total: 5000, done: 103 } }; },
  });
  const result = await runScheduledStep(env, only('health'), { nowMs: START, dependencies: deps });
  assert.equal(advances, 1);
  assert.equal(result.state.healthWrites, 32);
  assert.equal(result.state.due.health, START + 1000);
  assert.equal(result.changed, true);
});

test('automatic health queue plans adaptive candidates and reserves budget only for selected probes', async () => {
  let observedInterval = 0, observedSlots = 0;
  let queued: string[] | undefined;
  const deps = dependencies({
    planHealth: async (_env, interval, _now, slots) => {
      observedInterval = interval; observedSlots = slots;
      return { ids: ['node-a', 'node-b'], due: 5, selected: 2, deferredByBudget: 3, isolated: 1, recovery: 1, nextDueAt: START + 1_000 };
    },
    queueHealth: async (_env, ids) => { queued = ids; return { queued: true, checking: true }; },
  });
  const result = await runScheduledStep(env, only('health'), { nowMs: START, dependencies: deps });
  assert.equal(observedInterval, getFreePolicy(100, defaults.check_interval_min, defaults.check_concurrency).effective_check_interval_min);
  assert.ok(observedSlots > 2);
  assert.deepEqual(queued, ['node-a', 'node-b']);
  assert.equal(result.state.healthWrites, 22);
});

test('health retries clear stale errors even when there is no work to queue', async () => {
  const failed = await runScheduledStep(env, only('health'), { nowMs: START, dependencies: dependencies({
    planHealth: async () => { throw new Error('test-plan-failure'); },
  }) });
  assert.equal(failed.state.lastError?.code, 'task_failed');
  const retry = { nowMs: failed.state.due.health, dependencies: dependencies({
    planHealth: async () => ({ ids: [], due: 0, selected: 0, deferredByBudget: 0, isolated: 0, recovery: 0, nextDueAt: START + 600_000 }),
  }) };
  for (const healthWrites of [0, FREE_HEALTH_DAILY_WRITES]) {
    const result = await runScheduledStep(env, { ...failed.state, healthWrites }, retry);
    assert.equal(result.phase, 'health');
    assert.equal(result.changed, false);
    assert.equal(result.state.failures.health, 0);
    assert.equal(result.state.lastError, undefined);
  }
  const lastError = { phase: 'sync' as const, code: 'task_failed', at: START };
  const unrelated = await runScheduledStep(env, { ...failed.state, lastError }, retry);
  assert.deepEqual(unrelated.state.lastError, lastError);
});

test('failed health queue does not advance persisted source fairness', async () => {
  const previous = { lastSource: 'source-a', cursors: { 'source-a': 1 }, recent: [], sourceLedger: [] };
  const planned = { lastSource: 'source-b', cursors: { 'source-b': 2 }, recent: [], sourceLedger: [] };
  const deps = dependencies({
    planHealth: async () => ({ ids: ['node-b'], due: 1, selected: 1, deferredByBudget: 0, isolated: 0,
      recovery: 0, nextDueAt: START + 1000, fairness: planned }),
    queueHealth: async () => ({ queued: false, checking: false }),
  });
  const result = await runScheduledStep(env, only('health', { probeFairness: previous }), { nowMs: START, dependencies: deps });
  assert.deepEqual(result.state.probeFairness, previous);
});

test('large jobs pause before the health allowance is exceeded and resume the next UTC day', async () => {
  let advances = 0;
  const deps = dependencies({
    runningHealth: async () => ({ total: 5000, done: advances * 3 }),
    advanceHealth: async () => { advances++; return { advanced: true, progress: { total: 5000, done: advances * 3 } }; },
  });
  const reserved = reserveHealthQueue(only('health', { nodeCount: 5000 }), 5000, START);
  let state = reserved.state;
  let now = START;
  while (!state.healthPausedUntil) {
    const result = await runScheduledStep(env, state, { nowMs: now, dependencies: deps });
    state = result.state; now += 1000;
    assert.ok(state.healthWrites <= FREE_HEALTH_DAILY_WRITES);
    assert.ok(advances < 500);
  }
  const stoppedAt = advances;
  const paused = await runScheduledStep(env, state, { nowMs: now, dependencies: deps });
  assert.equal(advances, stoppedAt);
  assert.equal(paused.phase, null);
  const nextDay = nextUtcDay(START);
  let resumed = await runScheduledStep(env, state, { nowMs: nextDay, dependencies: deps });
  // Other due tasks keep their fair turns when a day rolls over.
  for (let turn = 0; advances === stoppedAt && turn < 6; turn++) {
    resumed = await runScheduledStep(env, resumed.state, { nowMs: nextDay + turn * 1000 + 1000, dependencies: deps });
  }
  assert.equal(resumed.phase, 'health');
  assert.equal(advances, stoppedAt + 1);
  assert.equal(resumed.state.healthWrites, 32);
});

test('automatic checks off still permits an already queued manual job to finish', async () => {
  let advances = 0, queues = 0;
  const settings = { ...defaults, check_interval_min: 0 } as Settings;
  const deps = dependencies({
    settings: async () => settings,
    runningHealth: async () => ({ total: 3, done: 0 }),
    advanceHealth: async () => { advances++; return { advanced: true, progress: { total: 3, done: 3 } }; },
    queueHealth: async () => { queues++; return { queued: true, checking: true }; },
  });
  await runScheduledStep(env, only('health'), { nowMs: START, dependencies: deps });
  assert.equal(advances, 1);
  assert.equal(queues, 0);
  const noJob = await runScheduledStep(env, only('health'), {
    nowMs: START, dependencies: { ...deps, runningHealth: async () => null },
  });
  assert.equal(queues, 0);
  assert.ok(noJob.state.due.health > START);
});

test('automatic schedule uses effective interval rather than the unsafe requested interval', async () => {
  let queues = 0;
  const deps = dependencies({
    settings: async () => ({ ...defaults, last_check: '2026-11-19T00:45:00Z' }),
    queueHealth: async () => { queues++; return { queued: true, checking: true }; },
  });
  const result = await runScheduledStep(env, only('health', { nodeCount: 5000 }), { nowMs: START, dependencies: deps });
  assert.equal(queues, 0);
  assert.ok(result.state.due.health > START + 24 * 3600_000);
});

test('future persisted health timestamps do not block automatic checks', async () => {
  let queues = 0;
  const deps = dependencies({
    settings: async () => ({ ...defaults, last_check: '2099-01-01T00:00:00Z' }),
    queueHealth: async () => { queues++; return { queued: true, checking: true }; },
  });
  const result = await runScheduledStep(env, only('health', { nodeCount: 1 }), { nowMs: START, dependencies: deps });
  assert.equal(queues, 1);
  assert.equal(result.changed, true);
});

test('sync and Clash use Free minimum intervals', async () => {
  let syncInterval = 0, clashes = 0;
  const deps = dependencies({
    settings: async () => ({ ...defaults, auto_sync_min: 1, clash_sync_min: 1,
      clash_api_url: 'https://example.com', last_clash_sync: '2026-11-19T00:45:00Z' }),
    sync: async (_env, interval, now) => { syncInterval = interval; return { nextAt: now + 60_000, changed: true }; },
    clash: async () => { clashes++; },
  });
  const syncResult = await runScheduledStep(env, only('sync'), { nowMs: START, dependencies: deps });
  assert.equal(syncInterval, 60);
  assert.equal(syncResult.state.due.inventory, START);
  const clashResult = await runScheduledStep(env, only('clash'), { nowMs: START, dependencies: deps });
  assert.equal(clashes, 0);
  assert.equal(clashResult.state.due.clash, Date.parse('2026-11-19T01:45:00Z'));
});

test('future persisted Clash timestamps do not block remote sync', async () => {
  let clashes = 0;
  const deps = dependencies({
    settings: async () => ({ ...defaults, clash_api_url: 'https://example.com', clash_sync_min: 60,
      last_clash_sync: '2099-01-01T00:00:00Z' }),
    clash: async () => { clashes++; },
  });
  const result = await runScheduledStep(env, only('clash'), { nowMs: START, dependencies: deps });
  assert.equal(clashes, 1);
  assert.equal(result.changed, true);
});

test('manual deployment skips remote phases before settings or remote work is read', async () => {
  let settingsCalls = 0, syncCalls = 0, clashCalls = 0;
  const deps = dependencies({
    settings: async () => { settingsCalls++; throw new Error('unexpected settings read'); },
    sync: async () => { syncCalls++; throw new Error('unexpected subscription sync'); },
    clash: async () => { clashCalls++; throw new Error('unexpected Clash request'); },
  });
  for (const value of [undefined, 'false', 'TRUE', '1', 'true ']) {
    const manualEnv = { REMOTE_HTTP_ENABLED: value } as Env;
    for (const phase of ['sync', 'clash'] as const) {
      const state = only(phase, { failures: { [phase]: 5 },
        lastError: { phase, code: 'task_failed', at: START - 1000 } });
      const result = await runScheduledStep(manualEnv, state, { nowMs: START, dependencies: deps });
      assert.equal(result.phase, phase);
      assert.equal(result.changed, false);
      assert.equal(result.error, undefined);
      assert.equal(result.state.failures[phase], 0);
      assert.equal(result.state.lastError, undefined);
      assert.equal(result.state.due[phase], START + 15 * 60_000);
      assert.ok(result.nextAlarmMs >= START + 1000);
    }
  }
  assert.equal(settingsCalls, 0);
  assert.equal(syncCalls, 0);
  assert.equal(clashCalls, 0);
});

test('manual deployment still schedules inventory, health, backups and cleanup fairly', async () => {
  const calls: string[] = [];
  let settingsCalls = 0;
  const deps = dependencies({
    inventory: async () => { calls.push('inventory'); return 100; },
    queueHealth: async () => { calls.push('health'); return { queued: true, checking: true }; },
    sync: async () => { throw new Error('unexpected remote sync'); },
    backup: async () => { calls.push('backup'); },
    clash: async () => { throw new Error('unexpected remote Clash'); },
    cleanup: async () => { calls.push('cleanup'); },
    settings: async () => { settingsCalls++; return { ...defaults, auto_sync_min: 1,
      clash_api_url: 'https://example.com', clash_sync_min: 1 }; },
  });
  let state = createSchedulerState(START);
  const phases: Array<SchedulerPhase | null> = [];
  for (let turn = 0; turn < 6; turn++) {
    const result = await runScheduledStep({} as Env, state, { nowMs: START + turn * 1000, dependencies: deps });
    assert.equal(result.error, undefined);
    phases.push(result.phase);
    state = result.state;
  }
  assert.deepEqual(phases, ['inventory', 'health', 'sync', 'backup', 'clash', 'cleanup']);
  assert.deepEqual(calls, ['inventory', 'health', 'backup', 'cleanup']);
  assert.equal(settingsCalls, 2);
});

test('manual deployment clears stale remote errors without changing budgets or unrelated failures', async () => {
  const input = only('inventory', { healthWrites: 1234, failures: { sync: 4, clash: 2, health: 3 },
    lastError: { phase: 'sync', code: 'task_failed', at: START - 1000 } });
  const result = await runScheduledStep({} as Env, input, { nowMs: START, dependencies: dependencies() });
  assert.equal(result.phase, 'inventory');
  assert.equal(result.state.failures.sync, 0);
  assert.equal(result.state.failures.clash, 0);
  assert.equal(result.state.failures.health, 3);
  assert.equal(result.state.lastError, undefined);
  assert.equal(result.state.healthWrites, 1234);
  assert.equal(input.failures.sync, 4);
  assert.equal(input.lastError?.phase, 'sync');

  const healthError = { phase: 'health', code: 'task_failed', at: START - 1000 } as const;
  const other = await runScheduledStep({} as Env, { ...input, lastError: healthError }, {
    nowMs: START, dependencies: dependencies(),
  });
  assert.deepEqual(other.state.lastError, healthError);
});

test('quota failures persist only a safe code and defer all work to UTC reset', async () => {
  const deps = dependencies({ inventory: async () => { throw new AppSignal('FREE_D1_QUOTA'); } });
  const result = await runScheduledStep(env, only('inventory'), { nowMs: START, dependencies: deps });
  assert.equal(result.error, 'daily_quota');
  assert.equal(result.nextAlarmMs, nextUtcDay(START));
  assert.equal(result.state.quotaPausedUntil, nextUtcDay(START));
  assert.ok(!JSON.stringify(result.state).includes('do-not-log'));
  assert.equal(isQuotaError(new Error('D1_ERROR: Your account has exceeded its daily D1 read limit')), true);
  assert.equal(isQuotaError(new Error('An upstream timeout')), false);
  const paused = await runScheduledStep(env, result.state, { nowMs: START + 60_000, dependencies: deps });
  assert.equal(paused.phase, null);
});

test('ordinary upstream failures back off exponentially and do not starve other phases', async () => {
  let state = only('sync');
  const deps = dependencies({
    settings: async () => ({ ...defaults, auto_sync_min: 1 }),
    sync: async () => { throw new Error('secret upstream failure'); },
  });
  const first = await runScheduledStep(env, state, { nowMs: START, dependencies: deps });
  assert.equal(first.error, 'task_failed');
  assert.equal(first.state.due.sync, START + 60_000);
  state = first.state;
  const second = await runScheduledStep(env, state, { nowMs: START + 60_000, dependencies: deps });
  assert.equal(second.state.due.sync, START + 60_000 + 120_000);
  assert.equal(second.state.failures.sync, 2);
});

test('data lock contention retries without recording a permanent failure', async () => {
  const result = await runScheduledStep(env, only('inventory'), {
    nowMs: START, dependencies: dependencies({ inventory: async () => { throw new Error('BUSY_DATA_WRITE'); } }),
  });
  assert.equal(result.error, 'data_busy');
  assert.equal(result.state.due.inventory, START + 15_000);
  assert.equal(result.state.failures.inventory, undefined);
});

test('cleanup deletes bounded batches and signals that another pass is due', async context => {
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
  const nowMs = Date.parse('2026-12-12T12:00:00Z'), now = Math.floor(nowMs / 1000);
  const insertLogin = sqlite.prepare('INSERT INTO login_attempts(username,failures,locked_until,updated_at) VALUES(?,?,?,?)');
  const insertHealth = sqlite.prepare("INSERT INTO health_jobs(id,state,reason,created,updated_at,total) VALUES(?,'done','manual','',?,0)");
  for (let index = 0; index < 503; index++) {
    insertLogin.run(`user-${index}`, 1, now - 7200, now - 7200);
  }
  for (let index = 0; index < 3; index++) insertHealth.run(`job-${index}`, now - 90_000);
  const env = { DB: { prepare(sql: string) {
    let bindings: unknown[] = [];
    const statement = { bind(...values: unknown[]) { bindings = values; return statement; }, async run() {
      const result = sqlite.prepare(sql).run(...bindings as any[]);
      return { meta: { changes: Number(result.changes) } };
    } };
    return statement;
  }, async batch(statements: Array<{ run(): Promise<unknown> }>) {
    return Promise.all(statements.map(statement => statement.run()));
  } } } as unknown as Env;
  assert.equal(await cleanupExpiredRows(env, nowMs), true);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM login_attempts').get()!.count, 3);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM health_jobs').get()!.count, 2);
  assert.equal(await cleanupExpiredRows(env, nowMs), true);
  assert.equal(await cleanupExpiredRows(env, nowMs), true);
  assert.equal(await cleanupExpiredRows(env, nowMs), false);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM login_attempts').get()!.count, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM health_jobs').get()!.count, 0);
});

test('cleanup removes expired registration throttles but retains live ones', async context => {
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
  const nowMs = Date.parse('2026-12-12T12:00:00Z'), now = Math.floor(nowMs / 1000);
  const insert = sqlite.prepare('INSERT INTO login_attempts(username,failures,locked_until,updated_at) VALUES(?,?,?,?)');
  insert.run('register-attempt:expired', 30, now - 1, now);
  insert.run('register-attempt:live', 30, now + 300, now - 7200);
  const env = { DB: { prepare(sql: string) {
    let bindings: unknown[] = [];
    const statement = { bind(...values: unknown[]) { bindings = values; return statement; }, async run() {
      const result = sqlite.prepare(sql).run(...bindings as any[]);
      return { meta: { changes: Number(result.changes) } };
    } };
    return statement;
  }, async batch(statements: Array<{ run(): Promise<unknown> }>) {
    return Promise.all(statements.map(statement => statement.run()));
  } } } as unknown as Env;

  assert.equal(await cleanupExpiredRows(env, nowMs), false);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM login_attempts WHERE username='register-attempt:expired'").get()!.count, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM login_attempts WHERE username='register-attempt:live'").get()!.count, 1);
});

test('cleanup schedules a short retry while bounded work remains', async () => {
  let calls = 0;
  const deps = dependencies({ cleanup: async () => ++calls === 1 });
  const first = await runScheduledStep(env, only('cleanup'), { nowMs: START, dependencies: deps });
  assert.equal(first.state.due.cleanup, START + 60_000);
  const second = await runScheduledStep(env, first.state, { nowMs: START + 60_000, dependencies: deps });
  assert.equal(second.state.due.cleanup, START + 6 * 60 * 60_000 + 60_000);
});

test('inventory invalidation schedules cloud work immediately without resetting budgets', () => {
  const state = only('cleanup', { healthWrites: 1234 });
  const result = invalidateSchedulerInventory(state, START + 123);
  assert.equal(result.due.inventory, START + 123);
  assert.equal(result.due.health, START + 123);
  assert.equal(result.healthWrites, 1234);
  assert.notEqual(result.due, state.due);
});

test('persisted scheduler recovery repairs invalid due times but preserves valid pauses', () => {
  const persisted = createSchedulerState(START);
  persisted.due.inventory = Number.NaN;
  persisted.due.health = 1e100;
  persisted.due.sync = undefined as unknown as number;
  persisted.quotaPausedUntil = START + 60_000;
  persisted.healthPausedUntil = START + 120_000;

  const state = normalizeSchedulerState(persisted, START);
  assert.equal(state.due.inventory, START);
  assert.equal(state.due.health, START);
  assert.equal(state.due.sync, START);
  assert.equal(state.quotaPausedUntil, START + 60_000);
  assert.equal(state.healthPausedUntil, START + 120_000);
  assert.equal(schedulerRecoveryAlarmAt(state, START), START + 60_000);
  assert.equal(schedulerRecoveryAlarmAt({ ...persisted, quotaPausedUntil: 0 }, START), START + 1_000);
});

test('alarm timestamps are bounded, finite and at least one second ahead', () => {
  assert.equal(safeAlarmTimestamp(Number.NaN, START), START + 60_000);
  assert.equal(safeAlarmTimestamp(1e100, START), START + 60_000);
  assert.equal(safeAlarmTimestamp(START - 1, START), START + 1_000);
  assert.equal(safeAlarmTimestamp(START + 5_000, START), START + 5_000);
});

test('lost or late alarms recover from persisted due times without shortening retry or quota pauses', () => {
  const persisted = only('inventory');
  persisted.due.inventory = START + 60_000;
  assert.equal(schedulerAlarmRepairAt(persisted, null, START), START + 60_000);
  assert.equal(schedulerAlarmRepairAt(persisted, START + 3600_000, START), START + 60_000);
  assert.equal(schedulerAlarmRepairAt(persisted, START + 30_000, START), null);
  assert.equal(schedulerAlarmRepairAt(persisted, START + 60_000, START), null);
  assert.equal(schedulerAlarmRepairAt(persisted, Infinity, START), START + 60_000);
  persisted.quotaPausedUntil = nextUtcDay(START);
  assert.equal(schedulerAlarmRepairAt(persisted, null, START), nextUtcDay(START));
  assert.equal(schedulerAlarmRepairAt(persisted, START + 30_000, START), null);
});

test('round-robin cursor survives every restart while health stays continuously due', async () => {
  const phases: Array<SchedulerPhase | null> = [];
  let state = { ...createSchedulerState(START), nodeCount: 100 };
  const deps = dependencies({
    settings: async () => ({ ...defaults, auto_sync_min: 1, clash_sync_min: 1, clash_api_url: 'https://synthetic.example.invalid' }),
    runningHealth: async () => ({ total: 100, done: 0 }),
    sync: async (_env, _interval, now) => ({ nextAt: now + 60_000, changed: false }),
  });
  for (let step = 0; step < 12; step++) {
    const now = START + step * 1000;
    state = normalizeSchedulerState(JSON.parse(JSON.stringify(state)), now);
    const result = await runScheduledStep(env, state, { nowMs: now, dependencies: deps });
    phases.push(result.phase);
    state = result.state;
  }
  assert.deepEqual(phases.slice(0, 6), ['inventory', 'health', 'sync', 'backup', 'clash', 'cleanup']);
  assert.ok(phases.slice(6).every(phase => phase === 'health'));
  assert.equal(state.healthWrites, 7 * 32);
});

test('a failing phase preserves backoff across restarts and cannot starve due peers', async () => {
  let state = createSchedulerState(START);
  const phases: Array<SchedulerPhase | null> = [];
  const deps = dependencies({ inventory: async () => { throw new Error('synthetic-private-failure'); } });
  for (let step = 0; step < 6; step++) {
    const now = START + step * 1000;
    const result = await runScheduledStep(env, normalizeSchedulerState(JSON.parse(JSON.stringify(state)), now), {
      nowMs: now, dependencies: deps,
    });
    phases.push(result.phase);
    state = result.state;
  }
  assert.deepEqual(phases, ['inventory', 'health', 'sync', 'backup', 'clash', 'cleanup']);
  assert.equal(state.due.inventory, START + 60_000);
  assert.equal(state.failures.inventory, 1);
  const restarted = normalizeSchedulerState(JSON.parse(JSON.stringify(state)), START + 60_000);
  const second = await runScheduledStep(env, restarted, { nowMs: START + 60_000, dependencies: deps });
  assert.equal(second.phase, 'inventory');
  assert.equal(second.state.failures.inventory, 2);
  assert.equal(second.state.due.inventory, START + 180_000);
  assert.doesNotMatch(JSON.stringify(second.state), /synthetic-private-failure/);
});

test('invalid persisted pauses fail closed and read-limit pauses never shorten a later pause', async () => {
  const persisted = createSchedulerState(START);
  persisted.quotaPausedUntil = Number.NaN;
  persisted.healthPausedUntil = 1e100;
  const state = normalizeSchedulerState(persisted, START);
  const reset = nextUtcDay(START);
  assert.equal(state.quotaPausedUntil, reset);
  assert.equal(state.healthPausedUntil, reset);
  const paused = await runScheduledStep(env, state, { nowMs: START + 1000, dependencies: dependencies() });
  assert.equal(paused.phase, null);
  assert.equal(paused.nextAlarmMs, reset);
  assert.equal(extendQuotaPause(reset + 60_000, reset), reset + 60_000);
  assert.equal(extendQuotaPause(0, reset), reset);
});

test('invalid persisted budget day fails closed even when its counter is zero', async () => {
  const persisted = createSchedulerState(START);
  persisted.day = 'not-a-utc-day';
  persisted.healthWrites = 0;
  for (const phase of Object.keys(persisted.due) as SchedulerPhase[]) persisted.due[phase] = START + 3600_000;
  persisted.due.health = START;
  const state = normalizeSchedulerState(persisted, START);
  assert.equal(state.healthWrites, FREE_HEALTH_DAILY_WRITES);
  assert.equal(state.healthPausedUntil, nextUtcDay(START));
  assert.equal(state.quotaPausedUntil, nextUtcDay(START));
  const step = await runScheduledStep(env, state, { nowMs: START, dependencies: dependencies() });
  assert.equal(step.phase, null);
  assert.equal(step.nextAlarmMs, nextUtcDay(START));

  const futureDay = normalizeSchedulerState({ ...persisted, day: '2026-11-21', healthWrites: 0 }, START);
  assert.equal(futureDay.healthWrites, FREE_HEALTH_DAILY_WRITES);
  assert.equal(futureDay.healthPausedUntil, nextUtcDay(START));
  assert.equal(futureDay.quotaPausedUntil, nextUtcDay(START));
  const futureStep = await runScheduledStep(env, futureDay, { nowMs: START, dependencies: dependencies() });
  assert.equal(futureStep.phase, null);
  assert.equal(futureStep.nextAlarmMs, nextUtcDay(START));

  const invalidVersion = normalizeSchedulerState({
    ...createSchedulerState(START), version: 2, healthWrites: 0,
  }, START);
  assert.equal(invalidVersion.healthWrites, FREE_HEALTH_DAILY_WRITES);
  assert.equal(invalidVersion.healthPausedUntil, nextUtcDay(START));
  assert.equal(invalidVersion.quotaPausedUntil, nextUtcDay(START));
  const versionStep = await runScheduledStep(env, invalidVersion, { nowMs: START, dependencies: dependencies() });
  assert.equal(versionStep.phase, null);
  assert.equal(versionStep.nextAlarmMs, nextUtcDay(START));
});

test('scheduler repair does not clear an active pause at a UTC day transition', async () => {
  const nextDay = nextUtcDay(START);
  const state = createSchedulerState(START);
  state.day = '2026-11-19';
  state.healthPausedUntil = nextDay + 30_000;
  state.quotaPausedUntil = nextDay + 60_000;
  const repaired = normalizeSchedulerState(state, nextDay);
  const step = await runScheduledStep(env, repaired, { nowMs: nextDay + 1_000, dependencies: dependencies() });
  assert.equal(step.phase, null);
  assert.equal(step.nextAlarmMs, nextDay + 60_000);
  assert.equal(step.state.quotaPausedUntil, nextDay + 60_000);
  assert.equal(step.state.healthPausedUntil, nextDay + 30_000);
});

test('manual retries in the UTC reset grace minute do not extend a pause by a day', () => {
  const reset = nextUtcDay(START);
  for (const field of ['healthPausedUntil', 'quotaPausedUntil'] as const) {
    const state = createSchedulerState(START);
    state.healthWrites = FREE_HEALTH_DAILY_WRITES;
    state[field] = reset;
    const blocked = reserveHealthQueue(state, 1, reset - 30_000);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.state.healthWrites, 0);
    assert.equal(blocked.nextAvailableMs, reset);
    assert.equal(reserveHealthQueue(blocked.state, 1, reset).allowed, true);
  }
});

test('manual retries cannot bypass a recorded health or global daily pause', () => {
  const state = createSchedulerState(START);
  state.healthPausedUntil = nextUtcDay(START);
  assert.equal(reserveHealthQueue(state, 1, START).allowed, false);
  const later = nextUtcDay(START) + 60 * 60_000;
  state.healthPausedUntil = later;
  const retried = reserveHealthQueue(state, 1, START);
  assert.equal(retried.allowed, false);
  assert.equal(retried.state.healthPausedUntil, later);
  state.healthPausedUntil = 0;
  state.quotaPausedUntil = nextUtcDay(START);
  assert.equal(reserveHealthQueue(state, 1, START).allowed, false);
});

test('backup scheduling retains the existing Shanghai calendar independently of UTC quota days', async () => {
  const now = Date.parse('2026-11-19T20:00:00Z'); // Nov 20, 04:00 in Shanghai.
  let backups = 0;
  const result = await runScheduledStep(env, only('backup', {}, now), {
    nowMs: now,
    dependencies: dependencies({
      settings: async () => ({ ...defaults, last_backup_date: '2026-11-20' }),
      backup: async () => { backups++; },
    }),
  });
  assert.equal(backups, 0);
  assert.equal(result.state.due.backup, Date.parse('2026-11-20T16:01:00Z'));
});

test('backup-specific failures survive unrelated phase errors and clear only after a successful backup', async () => {
  const failed = await runScheduledStep(env, only('backup'), { nowMs: START, dependencies: dependencies({
    backup: async () => { throw new Error('synthetic-secret-provider-url'); },
  }) });
  assert.deepEqual(failed.state.backupStatus, { lastError: { code: 'task_failed', at: START } });
  assert.equal(JSON.stringify(failed.state).includes('synthetic-secret-provider-url'), false);
  const restarted = normalizeSchedulerState(JSON.parse(JSON.stringify(failed.state)), START + 1000);
  const other = await runScheduledStep(env, only('clash', { ...restarted, due: only('clash').due }), {
    nowMs: START + 1000, dependencies: dependencies({
      settings: async () => ({ ...defaults, clash_api_url: 'https://synthetic.example.invalid', clash_sync_min: 60 }),
      clash: async () => { throw new Error('unrelated_failure'); },
    }),
  });
  assert.deepEqual(other.state.backupStatus, failed.state.backupStatus);
  const succeeded = await runScheduledStep(env, only('backup', { ...other.state, due: only('backup').due }), {
    nowMs: START + 2000, dependencies: dependencies(),
  });
  assert.deepEqual(succeeded.state.backupStatus, { lastSuccessAt: START + 2000 });
  const repaired = normalizeSchedulerState({ ...succeeded.state,
    backupStatus: { lastSuccessAt: Infinity, lastError: { code: 'raw-secret', at: START } } }, START);
  assert.equal(repaired.backupStatus, undefined);
});
