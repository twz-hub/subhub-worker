import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceRecoveryDrill, buildRecoveryPlan, confirmRecoveryDrill, createRecoveryDrill,
  getRecoveryDrill, listRecoveryDrills, parseRecoveryDrillListQuery } from '../src/recovery-plan.ts';

function memoryStore() {
  const entries = new Map<string, unknown>();
  let failNextPut = false;
  return { entries,
    async get<T>(key: string) { return entries.get(key) as T | undefined; },
    async list({ prefix, limit }: { prefix: string; limit: number }) {
      return new Map([...entries.entries()].filter(([key]) => key.startsWith(prefix)).sort(([left], [right]) => left.localeCompare(right)).slice(0, limit));
    },
    async put(values: Record<string, unknown>) { for (const [key, value] of Object.entries(values)) entries.set(key, value); },
    async delete(keys: string[]) { for (const key of keys) entries.delete(key); },
    transaction: async <Value>(work: (store: any) => Promise<Value>) => {
      const pending = new Map(entries);
      const transactionStore = {
        async get<T>(key: string) { return pending.get(key) as T | undefined; },
        async list({ prefix, limit }: { prefix: string; limit: number }) {
          return new Map([...pending.entries()].filter(([key]) => key.startsWith(prefix)).sort(([left], [right]) => left.localeCompare(right)).slice(0, limit));
        },
        async put(values: Record<string, unknown>) {
          if (failNextPut) { failNextPut = false; throw new Error('RECOVERY_STORE_WRITE_FAILED'); }
          for (const [key, value] of Object.entries(values)) pending.set(key, structuredClone(value));
        },
        async delete(keys: string[]) { for (const key of keys) pending.delete(key); },
      };
      const result = await work(transactionStore);
      entries.clear();
      for (const [key, value] of pending) entries.set(key, value);
      return result;
    },
    failNextPut() { failNextPut = true; } };
}

test('recovery plan orders all synthetic checks with dependencies and a pre-restore checkpoint', () => {
  const plan = buildRecoveryPlan({ version: 1 });
  assert.equal(plan.dryRun, true);
  assert.deepEqual(plan.steps.map(step => step.id), [
    'archive_authentication', 'backup_integrity', 'target_checkpoint', 'business_restore', 'account_retention', 'transaction_rollback',
  ]);
  assert.deepEqual(plan.steps.map(step => step.order), [1, 2, 3, 4, 5, 6]);
  assert.ok(plan.steps.every(step => step.status === 'planned'));
  for (const [index, step] of plan.steps.entries()) {
    for (const dependency of step.dependsOn) {
      assert.ok(plan.steps.slice(0, index).some(previous => previous.id === dependency));
    }
  }
  assert.deepEqual(plan.steps[3].dependsOn, ['backup_integrity', 'target_checkpoint']);
  assert.deepEqual(plan.checkpoints, [{ id: 'before_synthetic_restore', afterStep: 'target_checkpoint',
    protects: 'synthetic_target_business_inventory' }]);
  assert.equal(plan.steps[3].failureRollbackPoint, 'restore_transaction');
  assert.equal(plan.steps[4].failureRollbackPoint, 'before_synthetic_restore');
  assert.equal(plan.failure, null);
  assert.equal(plan.mutationsPerformed, false);
  assert.equal(plan.externalAccess, false);
});

test('every modeled failure stops all subsequent steps including the synthetic checkpoint', () => {
  for (const [failAt, reachedSteps, rollbackPoint] of [
    ['archive_authentication', 1, 'none'], ['backup_integrity', 2, 'none'],
    ['business_restore', 4, 'restore_transaction'], ['account_retention', 5, 'before_synthetic_restore'],
    ['transaction_rollback', 6, 'before_synthetic_restore'],
  ] as const) {
    const plan = buildRecoveryPlan({ version: 1, checks: ['transaction_rollback', 'account_retention'], failAt });
    assert.deepEqual(plan.failure, { atStepId: failAt, stopAfterStep: true, rollbackPoint });
    assert.equal(plan.steps[reachedSteps - 1].id, failAt);
    assert.equal(plan.steps[reachedSteps - 1].failureRollbackPoint, rollbackPoint);
    assert.deepEqual(plan.steps.map(step => step.status), [
      ...Array(reachedSteps).fill('planned'), ...Array(6 - reachedSteps).fill('not_reached'),
    ]);
  }
});

test('requested checks add prerequisites and omit unrelated checks', () => {
  const plan = buildRecoveryPlan({ version: 1, checks: ['account_retention'], failAt: 'account_retention' });
  assert.deepEqual(plan.steps.map(step => step.id), [
    'archive_authentication', 'backup_integrity', 'target_checkpoint', 'business_restore', 'account_retention',
  ]);
  assert.equal(plan.steps[4].status, 'planned');
  assert.equal(plan.failure?.rollbackPoint, 'before_synthetic_restore');
  assert.deepEqual(plan.failure, { atStepId: 'account_retention', stopAfterStep: true,
    rollbackPoint: 'before_synthetic_restore' });
  assert.equal(plan.checkpoints.length, 1);
});

test('pre-restore failure requires no rollback checkpoint', () => {
  const plan = buildRecoveryPlan({ version: 1, checks: ['backup_integrity'], failAt: 'backup_integrity' });
  assert.deepEqual(plan.steps.map(step => [step.id, step.status]), [
    ['archive_authentication', 'planned'], ['backup_integrity', 'planned'],
  ]);
  assert.deepEqual(plan.checkpoints, []);
  assert.deepEqual(plan.failure, { atStepId: 'backup_integrity', stopAfterStep: true, rollbackPoint: 'none' });
});

test('recovery plan rejects ambiguous or unbounded requests with a fixed error', () => {
  for (const input of [null, {}, { version: 2 }, { version: 1, extra: 'PRIVATE' },
    { version: 1, checks: [] }, { version: 1, checks: ['account_retention', 'account_retention'] },
    { version: 1, checks: ['restore'] }, { version: 1, checks: ['backup_integrity'], failAt: 'transaction_rollback' },
    { version: 1, checks: 'business_restore' }, { version: 1, checks: ['target_checkpoint'] },
    { version: 1, failAt: 'target_checkpoint' }]) {
    assert.throws(() => buildRecoveryPlan(input), /^PublicError: 恢复演练计划参数无效$/);
  }
  assert.doesNotMatch(JSON.stringify(buildRecoveryPlan({ version: 1 })), /PRIVATE|password|provider\.example/);
});

test('recovery drill requires confirmation and advances one persisted synthetic step at a time', async () => {
  const entries = new Map<string, unknown>();
  const store = { async get<T>(key: string) { return entries.get(key) as T | undefined; },
    async list({ prefix, limit }: { prefix: string; limit: number }) {
      return new Map([...entries.entries()].filter(([key]) => key.startsWith(prefix)).sort(([left], [right]) => left.localeCompare(right)).slice(0, limit));
    },
    async put(values: Record<string, unknown>) { for (const [key, value] of Object.entries(values)) entries.set(key, value); } };
  const dryRun = await createRecoveryDrill(store, { version: 1, checks: ['backup_integrity'] }, 100);
  assert.equal(dryRun.phase, 'awaiting_confirmation');
  assert.equal(dryRun.plan.mutationsPerformed, false);
  await assert.rejects(advanceRecoveryDrill(store, dryRun.id), /恢复演练尚未确认或已结束/);
  await assert.rejects(confirmRecoveryDrill(store, dryRun.id, false), /恢复演练确认无效/);
  const ready = await confirmRecoveryDrill(store, dryRun.id, true, 101);
  assert.equal(ready.phase, 'ready');
  const first = await advanceRecoveryDrill(store, dryRun.id, 102);
  assert.equal(first.phase, 'running');
  assert.equal(first.nextStep, 1);
  assert.deepEqual(first.completedSteps, ['archive_authentication']);
  assert.equal(first.startedAt, 102);
  assert.equal((await getRecoveryDrill(store, dryRun.id))?.nextStep, 1);
  const second = await advanceRecoveryDrill(store, dryRun.id, 103);
  assert.equal(second.phase, 'completed');
  assert.deepEqual(second.completedSteps, ['archive_authentication', 'backup_integrity']);
  await assert.rejects(advanceRecoveryDrill(store, dryRun.id), /恢复演练尚未确认或已结束/);
});

test('failed recovery step stops execution and records the modeled rollback point', async () => {
  const entries = new Map<string, unknown>();
  const store = { async get<T>(key: string) { return entries.get(key) as T | undefined; },
    async list({ prefix, limit }: { prefix: string; limit: number }) {
      return new Map([...entries.entries()].filter(([key]) => key.startsWith(prefix)).sort(([left], [right]) => left.localeCompare(right)).slice(0, limit));
    },
    async put(values: Record<string, unknown>) { for (const [key, value] of Object.entries(values)) entries.set(key, value); } };
  const dryRun = await createRecoveryDrill(store, { version: 1, checks: ['account_retention'], failAt: 'business_restore' });
  await confirmRecoveryDrill(store, dryRun.id, true);
  for (let index = 0; index < 3; index++) await advanceRecoveryDrill(store, dryRun.id);
  const failed = await advanceRecoveryDrill(store, dryRun.id);
  assert.equal(failed.phase, 'failed');
  assert.equal(failed.rollbackPoint, 'restore_transaction');
  assert.equal(failed.errorCode, 'STEP_FAILED');
  assert.equal(failed.activeStep, 'business_restore');
  await assert.rejects(advanceRecoveryDrill(store, dryRun.id), /恢复演练尚未确认或已结束/);
});

test('recovery drill history is newest-first, phase-filterable and cursor-paginated', async () => {
  const store = memoryStore();
  const first = await createRecoveryDrill(store, { version: 1, checks: ['archive_authentication'] }, 100);
  const second = await createRecoveryDrill(store, { version: 1, checks: ['backup_integrity'] }, 101);
  const ready = await confirmRecoveryDrill(store, second.id, true, 102);
  const third = await createRecoveryDrill(store, { version: 1, checks: ['account_retention'] }, 103);

  const page = await listRecoveryDrills(store, parseRecoveryDrillListQuery(new URLSearchParams('limit=2')));
  assert.deepEqual(page.entries.map(drill => drill.id), [third.id, ready.id]);
  assert.equal(page.retained, 3);
  assert.equal(page.total, 3);
  assert.equal(page.nextBefore, ready.id);
  const older = await listRecoveryDrills(store, parseRecoveryDrillListQuery(new URLSearchParams(`before=${ready.id}&limit=2`)));
  assert.deepEqual(older.entries.map(drill => drill.id), [first.id]);
  assert.equal(older.nextBefore, null);
  const readyOnly = await listRecoveryDrills(store, parseRecoveryDrillListQuery(new URLSearchParams('phase=ready')));
  assert.deepEqual(readyOnly.entries.map(drill => drill.id), [ready.id]);
  assert.equal(readyOnly.total, 1);
  assert.deepEqual(parseRecoveryDrillListQuery(new URLSearchParams()), { before: null, limit: 16, phase: null });
});

test('recovery drill history fails closed for corrupt indexes and missing or invalid records', async () => {
  const store = memoryStore();
  const requestId = '00000000-0000-4000-8000-000000000001';
  const created = await createRecoveryDrill(store, { version: 1 }, requestId, 100);
  const list = () => listRecoveryDrills(store, parseRecoveryDrillListQuery(new URLSearchParams()));

  const originalIndex = structuredClone(store.entries.get('recovery-drill:index'));
  store.entries.delete('recovery-drill:index');
  await assert.rejects(list(), /存储损坏/);
  await assert.rejects(getRecoveryDrill(store, created.id), /存储损坏/);
  await assert.rejects(createRecoveryDrill(store, { version: 1 }, requestId, 101), /存储损坏/);
  store.entries.set('recovery-drill:index', originalIndex);

  store.entries.set('recovery-drill:index', [created.id, created.id]);
  await assert.rejects(list(), /存储损坏/);
  store.entries.set('recovery-drill:index', [created.id]);
  store.entries.delete(`recovery-drill:${created.id}`);
  await assert.rejects(list(), /存储损坏/);
  store.entries.set(`recovery-drill:${created.id}`, { ...created, phase: 'completed' });
  await assert.rejects(list(), /存储损坏/);
  await assert.rejects(getRecoveryDrill(store, created.id), /存储损坏/);
});

test('recovery drill phase validation matches injected failures and completed steps', async () => {
  const store = memoryStore();
  const noFailure = await createRecoveryDrill(store, { version: 1, checks: ['archive_authentication'] }, 100);
  store.entries.set(`recovery-drill:${noFailure.id}`, { ...noFailure, phase: 'failed', activeStep: 'archive_authentication',
    startedAt: 101, errorCode: 'STEP_FAILED' });
  await assert.rejects(getRecoveryDrill(store, noFailure.id), /存储损坏/);
  store.entries.set(`recovery-drill:${noFailure.id}`, noFailure);

  const configuredFailure = await createRecoveryDrill(store,
    { version: 1, checks: ['backup_integrity'], failAt: 'backup_integrity' }, 102);
  await confirmRecoveryDrill(store, configuredFailure.id, true, 103);
  const running = await advanceRecoveryDrill(store, configuredFailure.id, 104);
  assert.equal(running.phase, 'running');
  const skippedFailure = { ...running, phase: 'running', nextStep: 2, completedSteps: ['archive_authentication', 'backup_integrity'] };
  store.entries.set(`recovery-drill:${configuredFailure.id}`, skippedFailure);
  await assert.rejects(getRecoveryDrill(store, configuredFailure.id), /存储损坏/);

  const falseCompletion = { ...configuredFailure, phase: 'completed', nextStep: configuredFailure.plan.steps.length,
    completedSteps: configuredFailure.plan.steps.map(step => step.id), startedAt: 105 };
  store.entries.set(`recovery-drill:${configuredFailure.id}`, falseCompletion);
  await assert.rejects(getRecoveryDrill(store, configuredFailure.id), /存储损坏/);

  store.entries.set(`recovery-drill:${configuredFailure.id}`, running);
  const next = await advanceRecoveryDrill(store, configuredFailure.id, 105);
  assert.equal(next.phase, 'failed');
  assert.equal((await getRecoveryDrill(store, configuredFailure.id))?.phase, 'failed');
});

test('recovery drill list query rejects duplicate, unsupported and out-of-range parameters', () => {
  for (const value of ['limit=0', 'limit=17', 'limit=2&limit=3', 'phase=private', 'before=not-a-uuid', 'unknown=1']) {
    assert.throws(() => parseRecoveryDrillListQuery(new URLSearchParams(value)), /查询参数无效/, value);
  }
});

test('recovery drill eviction commits the index, new run and cleanup atomically', async () => {
  const store = memoryStore();
  const created: Awaited<ReturnType<typeof createRecoveryDrill>>[] = [];
  for (let index = 0; index < 16; index++) {
    const requestId = `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
    created.push(await createRecoveryDrill(store, { version: 1, checks: ['archive_authentication'] }, requestId, 100 + index));
  }
  const previousIndex = structuredClone(store.entries.get('recovery-drill:index'));
  const previousIds = created.map(drill => drill.id);
  store.failNextPut();
  await assert.rejects(createRecoveryDrill(store, { version: 1, checks: ['backup_integrity'] }, 200), /RECOVERY_STORE_WRITE_FAILED/);
  assert.deepEqual(store.entries.get('recovery-drill:index'), previousIndex);
  assert.ok(store.entries.has(`recovery-drill:${previousIds[0]}`));
  assert.equal((await listRecoveryDrills(store, parseRecoveryDrillListQuery(new URLSearchParams()))).entries.length, 16);

  const seventeenth = await createRecoveryDrill(store, { version: 1, checks: ['backup_integrity'] }, 201);
  const list = await listRecoveryDrills(store, parseRecoveryDrillListQuery(new URLSearchParams()));
  assert.equal(list.entries.length, 16);
  assert.equal(list.entries[0].id, seventeenth.id);
  assert.equal(list.entries.some(drill => drill.id === previousIds[0]), false);
  assert.equal(store.entries.has(`recovery-drill:${previousIds[0]}`), false);
  assert.equal(store.entries.has('recovery-drill:request:00000000-0000-4000-8000-000000000000'), false);
});

test('recovery drill creation accepts only valid request IDs and non-negative safe integer timestamps', async () => {
  const store = memoryStore();
  const plan = { version: 1, checks: ['archive_authentication'] };
  for (const value of [-1, Number.MAX_SAFE_INTEGER + 1, 1.5, Number.NaN]) {
    await assert.rejects(createRecoveryDrill(store, plan, value), /时间无效/);
  }
  await assert.rejects(createRecoveryDrill(store, plan, { requestId: 'not-a-string' }), /请求编号无效/);
  const created = await createRecoveryDrill(store, plan, 0);
  assert.equal(created.updatedAt, 0);
  await assert.rejects(confirmRecoveryDrill(store, created.id, true, -1), /确认参数无效/);
  await assert.rejects(advanceRecoveryDrill(store, created.id, Number.MAX_SAFE_INTEGER + 1), /推进参数无效/);
});

test('recovery drill persistence failures escape the synthetic step failure handler', async () => {
  const store = memoryStore();
  const created = await createRecoveryDrill(store, { version: 1, checks: ['archive_authentication'] }, 100);
  await confirmRecoveryDrill(store, created.id, true, 101);
  store.failNextPut();
  await assert.rejects(advanceRecoveryDrill(store, created.id, 102), /RECOVERY_STORE_WRITE_FAILED/);
  assert.equal((await getRecoveryDrill(store, created.id))?.phase, 'ready');
  assert.equal((await getRecoveryDrill(store, created.id))?.nextStep, 0);

  const awaiting = await createRecoveryDrill(store, { version: 1, checks: ['archive_authentication'] }, 103);
  store.failNextPut();
  await assert.rejects(confirmRecoveryDrill(store, awaiting.id, true, 104), /RECOVERY_STORE_WRITE_FAILED/);
  assert.equal((await getRecoveryDrill(store, awaiting.id))?.phase, 'awaiting_confirmation');
});
