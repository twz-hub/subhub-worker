import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findAuditTrendComparison,
  listAuditTrendComparisons,
  manageAuditTrendComparisons,
  parseAuditTrendComparisonListQuery,
  readAuditTrendComparisons,
} from '../src/audit-trend-comparison-management';

const now = Date.UTC(2026, 11, 15, 12, 0, 0);

function create(state: unknown, id: string, leftId: string, rightId: string, at = now) {
  const change = manageAuditTrendComparisons(state, { action: 'create', expectedStateRevision: 0,
    id, name: `Comparison ${id}`, leftId, rightId }, at);
  return change.state;
}

function twoComparisonsState() {
  const first = create(null, 'one', 'left-one', 'right-one');
  return manageAuditTrendComparisons(first, { action: 'create', expectedStateRevision: 1,
    id: 'two', name: 'Comparison two', leftId: 'left-two', rightId: 'right-two' }, now).state;
}

test('saved comparisons validate exact state and definition envelopes', () => {
  assert.deepEqual(readAuditTrendComparisons(undefined, now), {
    state: { version: 1, revision: 0, comparisons: [] }, degraded: false,
  });
  const state = create(null, 'imports-vs-failures', 'imports', 'failures');
  assert.equal(readAuditTrendComparisons(state, now).degraded, false);
  for (const damaged of [
    { ...state, version: 2 },
    { ...state, untrusted: true },
    { ...state, revision: 0 },
    { ...state, comparisons: [{ ...state.comparisons[0], rightId: state.comparisons[0].leftId }] },
    { ...state, comparisons: [{ ...state.comparisons[0], name: 'bad\nname' }] },
    { ...state, comparisons: [{ ...state.comparisons[0], revision: 2 }] },
  ]) assert.equal(readAuditTrendComparisons(damaged, now).degraded, true);
  assert.deepEqual(findAuditTrendComparison(state, 'imports-vs-failures', now), state.comparisons[0]);
  assert.throws(() => findAuditTrendComparison(state, 'missing', now), /编号不存在/);
  assert.throws(() => findAuditTrendComparison({ ...state, version: 7 }, 'imports-vs-failures', now), /存储损坏/);
});

test('comparison definitions use optimistic revisions and preserve timestamps', () => {
  const created = manageAuditTrendComparisons(null, { action: 'create', expectedStateRevision: 0,
    id: 'one', name: 'Import failures', leftId: 'imports', rightId: 'failures' }, now);
  assert.equal(created.changed, true);
  assert.deepEqual(created.result, { id: 'one', name: 'Import failures', leftId: 'imports', rightId: 'failures',
    revision: 1, createdAt: now, updatedAt: now });
  const noOp = manageAuditTrendComparisons(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'one', name: 'Import failures' }, now);
  assert.equal(noOp.changed, false);
  assert.equal(noOp.state.revision, 1);
  const updated = manageAuditTrendComparisons(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'one', name: 'All failures', leftId: 'all', rightId: 'failures' }, now);
  assert.equal(updated.changed, true);
  assert.equal(updated.state.revision, 2);
  assert.deepEqual(updated.result, { id: 'one', name: 'All failures', leftId: 'all', rightId: 'failures',
    revision: 2, createdAt: now, updatedAt: now });
  assert.throws(() => manageAuditTrendComparisons(updated.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 2, id: 'one', name: 'Stale write' }, now + 1), /版本冲突/);
  assert.throws(() => manageAuditTrendComparisons(updated.state, { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 1, id: 'one' }, now + 1), /版本冲突/);
  const removed = manageAuditTrendComparisons(updated.state, { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 2, id: 'one' }, now + 1);
  assert.equal(removed.state.revision, 3);
  assert.deepEqual(removed.state.comparisons, []);
});

test('confirmed comparison creation preflights every target and commits one revision', () => {
  const original = create(null, 'existing', 'imports', 'errors');
  const created = manageAuditTrendComparisons(original, { action: 'create-many', expectedStateRevision: 1,
    confirmed: true, comparisons: [
      { id: 'latency', name: 'Latency trend', leftId: 'latency-p50', rightId: 'latency-p99' },
      { id: 'traffic', name: 'Traffic trend', leftId: 'requests', rightId: 'errors' },
    ] }, now + 500);

  assert.equal(created.changed, true);
  assert.equal(created.state.revision, 2);
  assert.equal(created.state.comparisons.length, 3);
  assert.deepEqual(created.state.comparisons.map(item => item.id), ['existing', 'latency', 'traffic']);
  assert.deepEqual(created.result, { action: 'create-many', created: [
    { id: 'latency', name: 'Latency trend', leftId: 'latency-p50', rightId: 'latency-p99', revision: 1,
      createdAt: now + 500, updatedAt: now + 500 },
    { id: 'traffic', name: 'Traffic trend', leftId: 'requests', rightId: 'errors', revision: 1,
      createdAt: now + 500, updatedAt: now + 500 },
  ], stateRevision: 2 });
  assert.equal(readAuditTrendComparisons(original, now).state.comparisons.length, 1);
});

test('bulk comparison creation rejects unconfirmed, duplicate, conflicting and invalid items atomically', () => {
  const original = create(null, 'existing', 'imports', 'errors');
  const commands = [
    { confirmed: false, comparisons: [{ id: 'one', name: 'One', leftId: 'left', rightId: 'right' }] },
    { confirmed: true, comparisons: [{ id: 'one', name: 'One', leftId: 'left', rightId: 'right' },
      { id: 'one', name: 'Duplicate', leftId: 'left-2', rightId: 'right-2' }] },
    { confirmed: true, comparisons: [{ id: 'one', name: 'One', leftId: 'left', rightId: 'right' },
      { id: 'existing', name: 'Existing', leftId: 'left-2', rightId: 'right-2' }] },
    { confirmed: true, comparisons: [{ id: 'one', name: 'One', leftId: 'left', rightId: 'left' }] },
    { confirmed: true, comparisons: [{ id: 'one', name: 'One\nTwo', leftId: 'left', rightId: 'right' }] },
    { confirmed: true, comparisons: [{ id: 'one', name: 'One', leftId: 'left', rightId: 'right', extra: true }] },
  ];
  const expectedErrors = [/确认/, /编号重复/, /编号已存在/, /编号无效/, /项目无效/, /项目无效/];
  for (const [index, command] of commands.entries()) {
    const snapshot = structuredClone(original);
    assert.throws(() => manageAuditTrendComparisons(original, { action: 'create-many', expectedStateRevision: 1,
      ...command }, now + 1), expectedErrors[index]);
    assert.deepEqual(original, snapshot);
  }
  assert.throws(() => manageAuditTrendComparisons(original, { action: 'create-many', expectedStateRevision: 0,
    confirmed: true, comparisons: [{ id: 'one', name: 'One', leftId: 'left', rightId: 'right' }] }, now + 1), /版本冲突/);
});

test('confirmed bulk comparison updates preflight all revisions and commit one state revision', () => {
  const original = twoComparisonsState();
  const updated = manageAuditTrendComparisons(original, { action: 'update-many', expectedStateRevision: 2,
    confirmed: true, comparisons: [
      { id: 'one', expectedRevision: 1, name: 'Renamed first', rightId: 'new-right-one' },
      { id: 'two', expectedRevision: 1, leftId: 'new-left-two' },
    ] }, now + 1_000);

  assert.equal(updated.changed, true);
  assert.equal(updated.state.revision, 3);
  assert.deepEqual(updated.state.comparisons, [
    { id: 'one', name: 'Renamed first', leftId: 'left-one', rightId: 'new-right-one', revision: 2,
      createdAt: now, updatedAt: now + 1_000 },
    { id: 'two', name: 'Comparison two', leftId: 'new-left-two', rightId: 'right-two', revision: 2,
      createdAt: now, updatedAt: now + 1_000 },
  ]);
  assert.deepEqual(updated.result, { action: 'update-many', updated: updated.state.comparisons, stateRevision: 3 });
  assert.equal(readAuditTrendComparisons(original, now).state.revision, 2);
  assert.equal(readAuditTrendComparisons(original, now).state.comparisons[0].name, 'Comparison one');
});

test('bulk updates reject invalid or stale targets without partially changing the input state', () => {
  const commands = [
    { confirmed: false, comparisons: [{ id: 'one', expectedRevision: 1, name: 'New one' }] },
    { confirmed: true, comparisons: [{ id: 'one', expectedRevision: 1, name: 'New one' },
      { id: 'one', expectedRevision: 1, name: 'Another name' }] },
    { confirmed: true, comparisons: [{ id: 'one', expectedRevision: 1, name: 'New one' },
      { id: 'missing', expectedRevision: 1, name: 'Missing comparison' }] },
    { confirmed: true, comparisons: [{ id: 'one', expectedRevision: 1, name: 'New one' },
      { id: 'two', expectedRevision: 9, name: 'Stale comparison' }] },
    { confirmed: true, comparisons: [{ id: 'one', expectedRevision: 1, name: 'New one' },
      { id: 'two', expectedRevision: 1, rightId: 'left-two' }] },
    { confirmed: true, comparisons: [{ id: 'one', expectedRevision: 1, name: 'Comparison one' }] },
    { confirmed: true, comparisons: [{ id: 'one', expectedRevision: 1, name: 'New one', extra: true }] },
  ];
  const expectedErrors = [/确认/, /重复/, /编号不存在/, /版本冲突/, /编号无效/, /无变化/, /项目无效/];
  for (const [index, command] of commands.entries()) {
    const state = twoComparisonsState();
    const snapshot = structuredClone(state);
    assert.throws(() => manageAuditTrendComparisons(state, { action: 'update-many', expectedStateRevision: 2,
      ...command }, now + 1), expectedErrors[index]);
    assert.deepEqual(state, snapshot);
  }
  assert.throws(() => manageAuditTrendComparisons(twoComparisonsState(), { action: 'update-many',
    expectedStateRevision: 1, confirmed: true, comparisons: [{ id: 'one', expectedRevision: 1, name: 'New one' }] }, now + 1),
  /版本冲突/);
});

test('confirmed bulk comparison deletion preflights every item and commits one state revision', () => {
  const original = twoComparisonsState();
  const deleted = manageAuditTrendComparisons(original, { action: 'delete-many', expectedStateRevision: 2,
    confirmed: true, comparisons: [
      { id: 'one', expectedRevision: 1 },
      { id: 'two', expectedRevision: 1 },
    ] }, now + 1_000);

  assert.equal(deleted.changed, true);
  assert.equal(deleted.state.revision, 3);
  assert.deepEqual(deleted.state.comparisons, []);
  assert.deepEqual(deleted.result, { action: 'delete-many', deleted: original.comparisons, stateRevision: 3 });
  assert.equal(readAuditTrendComparisons(original, now).state.comparisons.length, 2);
});

test('bulk comparison deletion rejects stale, duplicate, missing, or unconfirmed targets atomically', () => {
  const commands = [
    { confirmed: false, comparisons: [{ id: 'one', expectedRevision: 1 }] },
    { confirmed: true, comparisons: [{ id: 'one', expectedRevision: 1 }, { id: 'one', expectedRevision: 1 }] },
    { confirmed: true, comparisons: [{ id: 'one', expectedRevision: 1 }, { id: 'missing', expectedRevision: 1 }] },
    { confirmed: true, comparisons: [{ id: 'one', expectedRevision: 1 }, { id: 'two', expectedRevision: 2 }] },
    { confirmed: true, comparisons: [{ id: 'one', expectedRevision: 1, name: 'extra' }] },
  ];
  const expectedErrors = [/确认/, /重复/, /编号不存在/, /版本冲突/, /项目无效/];
  for (const [index, command] of commands.entries()) {
    const state = twoComparisonsState();
    const snapshot = structuredClone(state);
    assert.throws(() => manageAuditTrendComparisons(state, { action: 'delete-many', expectedStateRevision: 2,
      ...command }, now + 1), expectedErrors[index]);
    assert.deepEqual(state, snapshot);
  }
  assert.throws(() => manageAuditTrendComparisons(twoComparisonsState(), { action: 'delete-many',
    expectedStateRevision: 1, confirmed: true, comparisons: [{ id: 'one', expectedRevision: 1 }] }, now + 1), /版本冲突/);
});

test('compare management rejects malformed writes and refuses to overwrite corrupt state', () => {
  assert.throws(() => manageAuditTrendComparisons(null,
    { action: 'create', expectedStateRevision: 0, id: 'same', name: 'Bad', leftId: 'same', rightId: 'same' }, now), /编号无效/);
  assert.throws(() => manageAuditTrendComparisons(null,
    { action: 'create', expectedStateRevision: 0, id: 'bad/id', name: 'Bad', leftId: 'left', rightId: 'right' }, now), /编号或名称无效/);
  assert.throws(() => manageAuditTrendComparisons(null,
    { action: 'create', expectedStateRevision: 0, id: 'one', name: 'Bad\nName', leftId: 'left', rightId: 'right' }, now), /编号或名称无效/);
  assert.throws(() => manageAuditTrendComparisons({ version: 9 },
    { action: 'create', expectedStateRevision: 0, id: 'one', name: 'Good', leftId: 'left', rightId: 'right' }, now), /存储损坏/);
  const state = create(null, 'one', 'left', 'right');
  assert.throws(() => manageAuditTrendComparisons(state,
    { action: 'update', expectedStateRevision: 1, expectedRevision: 1, id: 'one', rightId: 'left' }, now), /编号无效/);
  assert.throws(() => manageAuditTrendComparisons(state,
    { action: 'update', expectedStateRevision: 1, expectedRevision: 1, id: 'one', extra: true }, now), /参数无效/);
  assert.throws(() => manageAuditTrendComparisons(state,
    { action: 'delete', expectedStateRevision: 1, expectedRevision: 1, id: 'missing' }, now), /编号不存在/);
});

test('comparison listing intersects profile and text filters before stable pagination', () => {
  let state: unknown = null;
  state = create(state, 'one', 'imports', 'failures', now - 2_000);
  state = manageAuditTrendComparisons(state, { action: 'create', expectedStateRevision: 1,
    id: 'two', name: 'Import successes', leftId: 'imports', rightId: 'successes' }, now - 1_000).state;
  state = manageAuditTrendComparisons(state, { action: 'create', expectedStateRevision: 2,
    id: 'three', name: 'Delete failures', leftId: 'deletes', rightId: 'failures' }, now).state;
  const query = parseAuditTrendComparisonListQuery(new URLSearchParams('profileId=imports&q=s&limit=1'));
  const first = listAuditTrendComparisons(state, query, now);
  assert.equal(first.total, 2);
  assert.equal(first.comparisons[0].id, 'two');
  assert.equal(first.nextOffset, 1);
  const second = listAuditTrendComparisons(state, { ...query, offset: 1 }, now);
  assert.equal(second.comparisons[0].id, 'one');
  assert.equal(second.nextOffset, null);
  assert.equal(listAuditTrendComparisons(state, { ...query, q: 'delete', profileId: 'imports' }, now).total, 0);
  for (const invalidQuery of ['q=%20name', 'offset=33', 'limit=0', 'profileId=bad/id', 'q=x&q=y', 'unknown=1']) {
    assert.throws(() => parseAuditTrendComparisonListQuery(new URLSearchParams(invalidQuery)));
  }
});
