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
