import assert from 'node:assert/strict';
import test from 'node:test';
import { NODE_POOL_LIMITS, parseNodePoolMaxAge, parseNodePoolMaxStale, parseNodePoolPinned, parseNodePoolPriority, parseNodePoolStrategy, planNodePoolBatch } from '../src/node-pool-optimizer';

const compare = (left: any, right: any) => {
  const value = (item: any) => [item.lastCheckAt === null ? 0 : 1, item.pinned ? 0 : 1, item.lastCheckAt ?? 0, item.id] as const;
  const a = value(left), b = value(right);
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return Number(a[index]) - Number(b[index]);
  return a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0;
};

test('pool planning prioritizes never checked, pinned and stale nodes deterministically', () => {
  const nodes = [
    { id: 'recent-pin', lastCheckAt: 90, pinned: true },
    { id: 'never-z', lastCheckAt: null, pinned: false },
    { id: 'never-a', lastCheckAt: null, pinned: true },
    { id: 'old', lastCheckAt: 1, pinned: false },
  ];
  const plan = planNodePoolBatch(nodes, 3);
  assert.deepEqual(plan.candidates.map(node => node.id), ['never-a', 'never-z', 'recent-pin']);
  assert.deepEqual(plan, planNodePoolBatch([...nodes].reverse(), 3));
  assert.equal(plan.nextCursorId, 'recent-pin');
  assert.equal(plan.wrap, true);
  assert.equal(plan.cursorStatus, 'initial');
  assert.deepEqual(plan.candidates.map(node => node.selectionReason), ['never_checked', 'never_checked', 'pinned']);
  assert.deepEqual(plan.candidates.map(node => node.cursorWrapped), [false, false, false]);
  assert.equal(plan.metrics.cursorWrappedSelected, 0);
  assert.equal(plan.metrics.cursorWrappedPercent, 0);
  assert.equal(plan.metrics.selectedInventoryPercent, 75);
  assert.equal(plan.metrics.deferredCount, 1);
  assert.equal(plan.metrics.deferredInventoryPercent, 25);
  assert.equal(plan.metrics.limitReached, true);
  assert.equal(plan.metrics.nextDeferredPriority, 'oldest_check');
});

test('age-first strategy prevents recent pins from preempting older checks and paginates in that order', () => {
  const nodes = [
    { id: 'recent-pin', lastCheckAt: 90, pinned: true },
    { id: 'never', lastCheckAt: null, pinned: false },
    { id: 'old', lastCheckAt: 1, pinned: false },
    { id: 'same-time-pin', lastCheckAt: 10, pinned: true },
    { id: 'same-time-regular', lastCheckAt: 10, pinned: false },
  ];
  const plan = planNodePoolBatch(nodes, 3, null, true, null, undefined, null, 'age_first');
  assert.deepEqual(plan.candidates.map(node => node.id), ['never', 'old', 'same-time-pin']);
  assert.equal(plan.order, 'never-checked,oldest,pinned-tiebreak,cursor-id');
  const first = planNodePoolBatch(nodes, 1, null, false, null, undefined, null, 'age_first');
  const second = planNodePoolBatch(nodes, 1, first.nextCursorId, false, null, undefined, null, 'age_first');
  assert.deepEqual([first.candidates[0].id, second.candidates[0].id], ['never', 'old']);
  assert.equal(parseNodePoolStrategy(null), 'priority');
  assert.equal(parseNodePoolStrategy('age_first'), 'age_first');
  assert.throws(() => parseNodePoolStrategy('recent-first'), /节点池/);
  assert.throws(() => planNodePoolBatch(nodes, 1, null, true, null, undefined, null, 'invalid' as never), /节点池/);
});

test('age-first cursor wrapping uses its own order and retains safe stale and input handling', () => {
  const nodes = [
    { id: 'old', lastCheckAt: 1, pinned: false },
    { id: 'pin', lastCheckAt: 10, pinned: true },
    { id: 'same', lastCheckAt: 10, pinned: false },
    { id: 'recent', lastCheckAt: 90, pinned: true },
  ];
  const afterPin = planNodePoolBatch(nodes, 1, 'pin', true, null, undefined, null, 'age_first');
  assert.deepEqual(afterPin.candidates.map(row => [row.id, row.cursorWrapped]), [['same', false]]);
  const afterRecent = planNodePoolBatch(nodes, 1, 'recent', true, null, undefined, null, 'age_first');
  assert.deepEqual(afterRecent.candidates.map(row => [row.id, row.cursorWrapped]), [['old', true]]);
  const stale = planNodePoolBatch(nodes, 1, 'removed', true, null, undefined, null, 'age_first');
  assert.equal(stale.cursorStatus, 'stale_restart');
  assert.equal(stale.candidates[0].id, 'old');
  assert.throws(() => planNodePoolBatch(nodes, 1, 'unsafe/id', true, null, undefined, null, 'age_first'), /节点池/);
  const filteredCursor = planNodePoolBatch(nodes, 1, 'old', true, 'pinned', undefined, null, 'age_first');
  assert.equal(filteredCursor.cursorStatus, 'stale_restart');
  assert.equal(filteredCursor.candidates[0].id, 'pin');
});

test('pool plan gives fixed bounded reasons without exposing candidate input fields', () => {
  const plan = planNodePoolBatch([
    { id: 'never', lastCheckAt: null, pinned: false, server: 'private.invalid' },
    { id: 'pinned', lastCheckAt: 20, pinned: true, password: 'PRIVATE_PASSWORD' },
    { id: 'oldest', lastCheckAt: 10, pinned: false, detail: 'PRIVATE_DETAIL' },
  ], 3);
  assert.deepEqual(plan.candidates.map(row => [row.id, row.selectionReason]), [
    ['never', 'never_checked'], ['pinned', 'pinned'], ['oldest', 'oldest_check'],
  ]);
  assert.doesNotMatch(JSON.stringify(plan), /private\.invalid|PRIVATE_PASSWORD|PRIVATE_DETAIL|server|password|detail/);
});

test('pool plan reports selected and deferred priority coverage without changing ranking', () => {
  const plan = planNodePoolBatch([
    { id: 'never-a', lastCheckAt: null, pinned: false },
    { id: 'never-b', lastCheckAt: null, pinned: true },
    { id: 'pin', lastCheckAt: 20, pinned: true },
    { id: 'old-a', lastCheckAt: 10, pinned: false },
    { id: 'old-b', lastCheckAt: 11, pinned: false },
  ], 3);
  assert.deepEqual(plan.candidates.map(row => row.id), ['never-b', 'never-a', 'pin']);
  assert.deepEqual(plan.metrics.priorityBuckets, [
    { reason: 'never_checked', eligible: 2, selected: 2, deferred: 0, selectedPercent: 100, deferredPercent: 0, selectedBatchPercent: 66.7, deferredInventoryPercent: 0,
      checkAtRanges: { eligible: null, selected: null, deferred: null } },
    { reason: 'pinned', eligible: 1, selected: 1, deferred: 0, selectedPercent: 100, deferredPercent: 0, selectedBatchPercent: 33.3, deferredInventoryPercent: 0,
      checkAtRanges: { eligible: { oldest: 20, newest: 20 }, selected: { oldest: 20, newest: 20 }, deferred: null } },
    { reason: 'oldest_check', eligible: 2, selected: 0, deferred: 2, selectedPercent: 0, deferredPercent: 100, selectedBatchPercent: 0, deferredInventoryPercent: 40,
      checkAtRanges: { eligible: { oldest: 10, newest: 11 }, selected: null, deferred: { oldest: 10, newest: 11 } } },
  ]);
  assert.equal(plan.metrics.deferredPriorityBuckets, 1);
});

test('empty priority buckets use null coverage rather than a fabricated percentage', () => {
  const plan = planNodePoolBatch([{ id: 'never', lastCheckAt: null, pinned: false }], 1);
  assert.deepEqual(plan.metrics.priorityBuckets, [
    { reason: 'never_checked', eligible: 1, selected: 1, deferred: 0, selectedPercent: 100, deferredPercent: 0, selectedBatchPercent: 100, deferredInventoryPercent: 0,
      checkAtRanges: { eligible: null, selected: null, deferred: null } },
    { reason: 'pinned', eligible: 0, selected: 0, deferred: 0, selectedPercent: null, deferredPercent: null, selectedBatchPercent: 0, deferredInventoryPercent: 0,
      checkAtRanges: { eligible: null, selected: null, deferred: null } },
    { reason: 'oldest_check', eligible: 0, selected: 0, deferred: 0, selectedPercent: null, deferredPercent: null, selectedBatchPercent: 0, deferredInventoryPercent: 0,
      checkAtRanges: { eligible: null, selected: null, deferred: null } },
  ]);
});

test('selected batch percentages sum to one hundred with deterministic rounding and are null when the batch is empty', () => {
  const plan = planNodePoolBatch([
    { id: 'never', lastCheckAt: null, pinned: false },
    { id: 'pinned', lastCheckAt: 2, pinned: true },
    { id: 'old', lastCheckAt: 1, pinned: false },
  ], 3);
  assert.deepEqual(plan.metrics.priorityBuckets.map(bucket => bucket.selectedBatchPercent), [33.4, 33.3, 33.3]);
  assert.equal(Math.round(plan.metrics.priorityBuckets.reduce((sum, bucket) => sum + bucket.selectedBatchPercent!, 0) * 10) / 10, 100);
  const empty = planNodePoolBatch([], 3);
  assert.ok(empty.metrics.priorityBuckets.every(bucket => bucket.selectedBatchPercent === null));
  assert.ok(empty.metrics.priorityBuckets.every(bucket => bucket.checkAtRanges.eligible === null &&
    bucket.checkAtRanges.selected === null && bucket.checkAtRanges.deferred === null));
});

test('selected inventory coverage is rounded and unknown for an empty inventory', () => {
  const partial = planNodePoolBatch([
    { id: 'a', lastCheckAt: null, pinned: false },
    { id: 'b', lastCheckAt: 1, pinned: false },
    { id: 'c', lastCheckAt: 2, pinned: false },
  ], 1);
  assert.equal(partial.metrics.selectedInventoryPercent, 33.3);
  assert.equal(partial.metrics.deferredCount, 2);
  assert.equal(partial.metrics.deferredInventoryPercent, 66.7);
  assert.equal(partial.metrics.deferredPriorityBuckets, 1);
  assert.equal(partial.metrics.limitReached, true);
  assert.equal(planNodePoolBatch([], 1).metrics.selectedInventoryPercent, null);
  assert.equal(planNodePoolBatch([], 1).metrics.deferredCount, 0);
  assert.equal(planNodePoolBatch([], 1).metrics.deferredInventoryPercent, null);
  assert.equal(planNodePoolBatch([], 1).metrics.deferredPriorityBuckets, 0);
  assert.equal(planNodePoolBatch([], 1).metrics.limitReached, false);
  assert.equal(planNodePoolBatch([], 1).metrics.nextDeferredPriority, null);
  assert.equal(planNodePoolBatch([], 1).metrics.cursorWrappedPercent, null);
  assert.equal(planNodePoolBatch([{ id: 'a', lastCheckAt: null, pinned: false }], 3).metrics.limitReached, false);
  assert.equal(planNodePoolBatch([{ id: 'a', lastCheckAt: null, pinned: false }], 3).metrics.nextDeferredPriority, null);
});

test('cursor continues after the selected ID, wraps deterministically and preserves base order', () => {
  const nodes = ['a', 'b', 'c', 'd'].map(id => ({ id, lastCheckAt: 100, pinned: false }))
    .concat([{ id: 'z-stale', lastCheckAt: 100, pinned: false }]);
  const first = planNodePoolBatch(nodes, 2);
  assert.deepEqual(first.candidates.map(node => node.id), ['a', 'b']);
  const second = planNodePoolBatch(nodes, 2, first.nextCursorId);
  assert.deepEqual(second.candidates.map(node => node.id), ['c', 'd']);
  assert.equal(second.nextCursorId, 'd');
  assert.equal(second.cursorStatus, 'continued');
  assert.equal(second.metrics.cursorEligibleAfter, 3);
  assert.equal(second.metrics.cursorEligibleBefore, 2);
  assert.throws(() => planNodePoolBatch(nodes, 2, '../bad'), /节点池/);
  const wrapped = planNodePoolBatch(nodes, 2, 'd').candidates;
  assert.deepEqual(planNodePoolBatch(nodes, 2, 'd', true), planNodePoolBatch(nodes, 2, 'd'));
  assert.deepEqual(wrapped.map(node => node.id), ['z-stale', 'a']);
  assert.deepEqual(wrapped.map(node => node.cursorWrapped), [false, true]);
  assert.equal(planNodePoolBatch(nodes, 2, 'd').metrics.cursorWrappedSelected, 1);
  assert.equal(planNodePoolBatch(nodes, 2, 'd').metrics.cursorWrappedPercent, 50);
  assert.equal(planNodePoolBatch(nodes, 2, 'd').metrics.cursorEligibleAfter, 1);
  assert.equal(planNodePoolBatch(nodes, 2, 'd').metrics.cursorEligibleBefore, 4);
  const initial = planNodePoolBatch(nodes, 2);
  assert.equal(initial.metrics.cursorEligibleAfter, null);
  assert.equal(initial.metrics.cursorEligibleBefore, null);
  assert.equal(planNodePoolBatch(nodes, 2, 'removed-node').cursorStatus, 'stale_restart');
});

const fullPool = () => Array.from({ length: NODE_POOL_LIMITS.nodes }, (_, index) => ({ id: 'node-' + String(index).padStart(4, '0'),
  lastCheckAt: index % 17 === 0 ? null : (index * 7919) % 100_000, pinned: index % 37 === 0 }));
const range = (values: Array<{ lastCheckAt: number | null }>) => {
  const timestamps = values.flatMap(value => value.lastCheckAt === null ? [] : [value.lastCheckAt]);
  return timestamps.length ? { oldest: Math.min(...timestamps), newest: Math.max(...timestamps) } : null;
};

test('bounded heap returns the same top batch as full deterministic ranking for a 5,000-node pool', () => {
  const nodes = fullPool();
  const expected = [...nodes].sort(compare).slice(0, 3).map(node => node.id);
  const plan = planNodePoolBatch(nodes, 3);
  assert.deepEqual(plan.candidates.map(node => node.id), expected);
  const selectedIds = new Set(expected);
  const expectedRanges = (reason: string) => {
    const bucket = nodes.filter(node => (node.lastCheckAt === null ? 'never_checked' : node.pinned ? 'pinned' : 'oldest_check') === reason);
    return { eligible: range(bucket), selected: range(bucket.filter(node => selectedIds.has(node.id))),
      deferred: range(bucket.filter(node => !selectedIds.has(node.id))) };
  };
  assert.deepEqual(plan.metrics, { inventorySize: 5000, examined: 5000, retained: 3, deferredCount: 4997, deferredInventoryPercent: 99.9,
    maxBatch: 3, limitReached: true, cursorWrappedSelected: 0,
    cursorWrappedPercent: 0,
    selectedInventoryPercent: 0.1,
    cursorEligibleAfter: null, cursorEligibleBefore: null, remainingAfterPage: null, remainingTraversal: null,
    nextPage: { byPriority: { never_checked: 3, pinned: 0, oldest_check: 0 }, cursorWrappedSelected: 0 },
    nextPageOverlap: { repeatedNodes: 0, newNodes: 3 },
    nextDeferredPriority: 'never_checked',
    ageEligibilityForecast: null,
    deferredPageRanges: { never_checked: { first: 1, last: 98 }, pinned: { first: 98, last: 140 },
      oldest_check: { first: 141, last: 1666 } },
    deferredPriorityBuckets: 3,
    priorityBuckets: [
      { reason: 'never_checked', eligible: 295, selected: 3, deferred: 292, selectedPercent: 1, deferredPercent: 99, selectedBatchPercent: 100, deferredInventoryPercent: 5.8,
        checkAtRanges: expectedRanges('never_checked') },
      { reason: 'pinned', eligible: 128, selected: 0, deferred: 128, selectedPercent: 0, deferredPercent: 100, selectedBatchPercent: 0, deferredInventoryPercent: 2.6,
        checkAtRanges: expectedRanges('pinned') },
      { reason: 'oldest_check', eligible: 4577, selected: 0, deferred: 4577, selectedPercent: 0, deferredPercent: 100, selectedBatchPercent: 0, deferredInventoryPercent: 91.5,
        checkAtRanges: expectedRanges('oldest_check') },
    ] });
});

test('non-wrapping pages walk every candidate once in full priority order and stop on an exactly full page', () => {
  const nodes = fullPool(), expected = [...nodes].sort(compare);
  const limit = NODE_POOL_LIMITS.maxBatch;
  let after: string | null = null;
  for (let offset = 0; offset < nodes.length; offset += limit) {
    const page = planNodePoolBatch(nodes, limit, after, false);
    const next = expected[offset + limit];
    assert.equal(page.wrap, false);
    assert.equal(page.cursorStatus, offset ? 'continued' : 'initial');
    assert.equal(page.metrics.cursorEligibleBefore, offset || null);
    assert.equal(page.metrics.remainingAfterPage, nodes.length - offset - limit);
    const remaining = expected.slice(offset + limit);
    assert.deepEqual(page.metrics.remainingTraversal, { pages: Math.ceil(remaining.length / limit), byPriority: {
      never_checked: remaining.filter(node => node.lastCheckAt === null).length,
      pinned: remaining.filter(node => node.lastCheckAt !== null && node.pinned).length,
      oldest_check: remaining.filter(node => node.lastCheckAt !== null && !node.pinned).length,
    } });
    assert.equal(page.metrics.deferredCount, nodes.length - limit);
    assert.equal(page.metrics.limitReached, true);
    assert.equal(page.metrics.cursorWrappedSelected, 0);
    assert.deepEqual(page.candidates.map(row => row.id), expected.slice(offset, offset + limit).map(row => row.id));
    assert.equal(page.metrics.nextDeferredPriority, !next ? null : next.lastCheckAt === null ? 'never_checked' : next.pinned ? 'pinned' : 'oldest_check');
    assert.equal(page.nextCursorId, next ? expected[offset + limit - 1].id : null);
    after = page.nextCursorId;
  }
});

test('non-wrapping tail skips prior rows for selection while retaining inventory and bucket counts', () => {
  const nodes = [
    { id: 'old', lastCheckAt: 1, pinned: false },
    { id: 'never', lastCheckAt: null, pinned: false },
    { id: 'pin', lastCheckAt: 2, pinned: true },
  ];
  const page = planNodePoolBatch(nodes, 2, 'pin', false);
  assert.deepEqual(page.candidates.map(row => row.id), ['old']);
  assert.equal(page.candidates[0].cursorWrapped, false);
  assert.equal(page.metrics.limitReached, false);
  assert.equal(page.metrics.cursorEligibleAfter, 1);
  assert.equal(page.metrics.cursorEligibleBefore, 2);
  assert.equal(page.metrics.remainingAfterPage, 0);
  assert.equal(page.metrics.nextDeferredPriority, null);
  assert.equal(page.nextCursorId, null);
  assert.equal(page.metrics.deferredCount, 2);
  assert.deepEqual(page.metrics.priorityBuckets.map(bucket => bucket.deferred), [1, 1, 0]);
  assert.deepEqual(page.metrics.priorityBuckets.map(bucket => bucket.deferredInventoryPercent), [33.3, 33.3, 0]);
  assert.equal(planNodePoolBatch(nodes, 3, 'pin').nextCursorId, 'pin');
  const restart = planNodePoolBatch(nodes, 2, 'removed', false);
  assert.equal(restart.cursorStatus, 'stale_restart');
  assert.deepEqual(restart.candidates.map(row => row.id), ['never', 'pin']);
  assert.equal(restart.metrics.remainingAfterPage, 1);
  assert.deepEqual(restart.metrics.remainingTraversal, { pages: 1, byPriority: { never_checked: 0, pinned: 0, oldest_check: 1 } });
  assert.equal(restart.nextCursorId, 'pin');
  for (const empty of [planNodePoolBatch(nodes, 2, 'old', false), planNodePoolBatch([], 2, null, false)]) {
    assert.deepEqual(empty.candidates, []);
    assert.equal(empty.nextCursorId, null);
    assert.equal(empty.metrics.nextDeferredPriority, null);
    assert.equal(empty.metrics.remainingAfterPage, 0);
    assert.deepEqual(empty.metrics.remainingTraversal, { pages: 0, byPriority: { never_checked: 0, pinned: 0, oldest_check: 0 } });
  }
  assert.throws(() => planNodePoolBatch([...nodes, nodes[1]], 2, 'pin', false), /节点池/);
});

test('next deferred priority describes the first omitted candidate without changing selection', () => {
  const nodes = [
    { id: 'never', lastCheckAt: null, pinned: false },
    { id: 'pinned', lastCheckAt: 20, pinned: true },
    { id: 'deferred-old', lastCheckAt: 10, pinned: false },
    { id: 'later-recent', lastCheckAt: 30, pinned: false },
  ];
  const plan = planNodePoolBatch(nodes, 2);
  assert.deepEqual(plan.candidates.map(row => row.id), ['never', 'pinned']);
  assert.equal(plan.metrics.nextDeferredPriority, 'oldest_check');
  assert.doesNotMatch(JSON.stringify(plan), /deferred-old|later-recent/);
  assert.equal(planNodePoolBatch(nodes, 2, 'pinned').metrics.nextDeferredPriority, 'never_checked');
  assert.equal(planNodePoolBatch(nodes, 2, 'deferred-old').metrics.nextDeferredPriority, 'pinned');
  assert.equal(planNodePoolBatch(nodes, 2, 'removed').metrics.nextDeferredPriority, 'oldest_check');
  assert.equal(planNodePoolBatch(nodes, nodes.length, 'pinned').metrics.nextDeferredPriority, null);
});

test('each filtered traversal of a 5,000-node pool agrees with a full sort and counts all inventory buckets', () => {
  const nodes = fullPool().reverse(), ranked = [...nodes].sort(compare);
  const groups = {
    never_checked: ranked.filter(node => node.lastCheckAt === null),
    pinned: ranked.filter(node => node.lastCheckAt !== null && node.pinned),
    oldest_check: ranked.filter(node => node.lastCheckAt !== null && !node.pinned),
  };
  const limit = 64;
  for (const priority of ['never_checked', 'pinned', 'oldest_check'] as const) {
    const expected = groups[priority];
    let after: string | null = null;
    for (let offset = 0; offset < expected.length; offset += limit) {
      const page = planNodePoolBatch(nodes, limit, after, false, priority);
      const batch = expected.slice(offset, offset + limit);
      const remaining = expected.length - offset - batch.length;
      assert.deepEqual(page.candidates.map(node => node.id), batch.map(node => node.id));
      assert.ok(page.candidates.every(node => node.selectionReason === priority && !node.cursorWrapped));
      assert.deepEqual(page.filter, { priority, matchingNodes: expected.length, excludedNodes: nodes.length - expected.length });
      assert.equal(page.cursorStatus, offset ? 'continued' : 'initial');
      assert.equal(page.metrics.cursorEligibleBefore, offset || null);
      assert.equal(page.metrics.cursorEligibleAfter, offset ? expected.length - offset : null);
      assert.equal(page.metrics.remainingAfterPage, remaining);
      assert.deepEqual(page.metrics.remainingTraversal, { pages: Math.ceil(remaining / limit),
        byPriority: { never_checked: 0, pinned: 0, oldest_check: 0, [priority]: remaining } });
      assert.equal(page.metrics.nextDeferredPriority, remaining ? priority : null);
      assert.equal(page.nextCursorId, remaining ? batch.at(-1)!.id : null);
      assert.equal(page.metrics.examined, nodes.length);
      assert.equal(page.metrics.inventorySize, nodes.length);
      assert.equal(page.metrics.deferredCount, nodes.length - batch.length);
      for (const bucket of page.metrics.priorityBuckets) {
        assert.equal(bucket.eligible, groups[bucket.reason].length);
        assert.equal(bucket.selected, bucket.reason === priority ? batch.length : 0);
        assert.equal(bucket.deferred, bucket.eligible - bucket.selected);
        assert.deepEqual(bucket.checkAtRanges.eligible, range(groups[bucket.reason]));
        assert.deepEqual(bucket.checkAtRanges.selected, range(groups[bucket.reason].filter(node => batch.some(selected => selected.id === node.id))));
        assert.deepEqual(bucket.checkAtRanges.deferred, range(groups[bucket.reason].filter(node => !batch.some(selected => selected.id === node.id))));
      }
      const batchShare = page.metrics.priorityBuckets.reduce((sum, bucket) => sum + (bucket.selectedBatchPercent ?? 0), 0);
      assert.equal(Math.round(batchShare * 10) / 10, batch.length ? 100 : 0);
      after = page.nextCursorId;
    }
  }
});

test('priority rotation stays in its bucket and restarts after a cursor leaves the bucket', () => {
  const nodes = [
    { id: 'never-pin', pinned: true, lastCheckAt: null },
    { id: 'checked', pinned: true, lastCheckAt: 0 },
    { id: 'never', pinned: false, lastCheckAt: null },
    { id: 'excluded', pinned: false, lastCheckAt: 10 },
  ];
  assert.deepEqual(planNodePoolBatch(nodes), planNodePoolBatch(nodes, 3, null, true, null));
  assert.equal(Object.hasOwn(planNodePoolBatch(nodes), 'filter'), false);
  const rotated = planNodePoolBatch(nodes, 3, 'never-pin', true, 'never_checked');
  assert.deepEqual(rotated.candidates.map(node => [node.id, node.cursorWrapped]), [['never', false], ['never-pin', true]]);
  assert.equal(rotated.nextCursorId, 'never-pin');
  assert.equal(rotated.metrics.cursorWrappedPercent, 50);
  assert.equal(rotated.metrics.selectedInventoryPercent, 50);
  assert.equal(rotated.metrics.remainingAfterPage, null);
  assert.equal(rotated.metrics.nextDeferredPriority, null);
  assert.doesNotMatch(JSON.stringify(rotated), /"excluded"|"checked"/);
  for (const wrap of [true, false]) {
    const restart = planNodePoolBatch(nodes, 1, 'never-pin', wrap, 'pinned');
    assert.equal(restart.cursorStatus, 'stale_restart');
    assert.equal(restart.metrics.cursorEligibleBefore, null);
    assert.equal(restart.metrics.cursorEligibleAfter, null);
    assert.deepEqual(restart.candidates.map(node => node.id), ['checked']);
    assert.equal(restart.nextCursorId, wrap ? 'checked' : null);
    const empty = planNodePoolBatch(nodes.slice(0, 3), 1, 'excluded', wrap, 'oldest_check');
    assert.equal(empty.cursorStatus, 'stale_restart');
    assert.deepEqual(empty.filter, { priority: 'oldest_check', matchingNodes: 0, excludedNodes: 3 });
    assert.deepEqual(empty.candidates, []);
    assert.equal(empty.nextCursorId, null);
    assert.equal(empty.metrics.remainingAfterPage, wrap ? null : 0);
    assert.equal(empty.metrics.deferredInventoryPercent, 100);
  }
});

test('next-page projection matches the next request across wrap, filter, singleton and finite-tail cases', () => {
  const nodes = [
    { id: 'never-a', lastCheckAt: null, pinned: false },
    { id: 'never-b', lastCheckAt: null, pinned: true },
    { id: 'pin-a', lastCheckAt: 1, pinned: true },
    { id: 'old-a', lastCheckAt: 2, pinned: false },
    { id: 'old-b', lastCheckAt: 3, pinned: false },
  ];
  for (const filter of [null, 'never_checked', 'pinned', 'oldest_check'] as const) {
    for (const after of [null, 'stale', ...nodes.map(node => node.id)]) {
      for (const wrap of [false, true]) {
        for (const limit of [1, 2, 3, 5, 100]) {
          const page = planNodePoolBatch(nodes, limit, after, wrap, filter);
          if (page.nextCursorId === null) {
            assert.equal(page.metrics.nextPage, null);
            assert.equal(page.metrics.nextPageOverlap, null);
            continue;
          }
          const next = planNodePoolBatch(nodes, limit, page.nextCursorId, wrap, filter);
          const currentIds = new Set(page.candidates.map(node => node.id));
          const repeatedNodes = next.candidates.filter(node => currentIds.has(node.id)).length;
          assert.deepEqual(page.metrics.nextPageOverlap, { repeatedNodes, newNodes: next.candidates.length - repeatedNodes });
          assert.deepEqual(page.metrics.nextPage, {
            byPriority: Object.fromEntries(next.metrics.priorityBuckets.map(bucket => [bucket.reason, bucket.selected])),
            cursorWrappedSelected: next.metrics.cursorWrappedSelected,
          });
        }
      }
    }
  }
  assert.equal(planNodePoolBatch([], 1).metrics.nextPage, null);
  assert.equal(planNodePoolBatch([], 1).metrics.nextPageOverlap, null);
  const singleton = planNodePoolBatch(nodes.slice(0, 1), 1);
  assert.deepEqual(singleton.metrics.nextPage, { byPriority: { never_checked: 1, pinned: 0, oldest_check: 0 }, cursorWrappedSelected: 1 });
});

test('deferred page ranges match first visits through a finite tail or one rotation', () => {
  const nodes = [
    { id: 'never', lastCheckAt: null, pinned: false },
    ...[1, 2, 3, 4, 5].map(lastCheckAt => ({ id: `pin-${lastCheckAt}`, lastCheckAt, pinned: true })),
    { id: 'old', lastCheckAt: 0, pinned: false },
  ];
  const empty = { never_checked: null, pinned: null, oldest_check: null };
  assert.deepEqual(planNodePoolBatch([], 2).metrics.deferredPageRanges, empty);
  assert.deepEqual(planNodePoolBatch(nodes, 2, 'pin-2').metrics.deferredPageRanges, {
    never_checked: { first: 2, last: 2 }, pinned: { first: 1, last: 3 }, oldest_check: { first: 1, last: 1 },
  });
  for (const filter of [null, 'never_checked', 'pinned', 'oldest_check'] as const) {
    for (const after of [null, 'stale', ...nodes.map(node => node.id)]) {
      for (const wrap of [false, true]) for (const limit of [1, 2, 3, 7, 100]) {
        const page = planNodePoolBatch(nodes, limit, after, wrap, filter);
        const expected: typeof page.metrics.deferredPageRanges = { ...empty };
        const seen = new Set(page.candidates.map(row => row.id));
        let cursor = page.nextCursorId;
        for (let number = 1; cursor !== null && number <= nodes.length; number++) {
          const next = planNodePoolBatch(nodes, limit, cursor, wrap, filter);
          if (next.candidates.every(row => seen.has(row.id))) break;
          for (const row of next.candidates) {
            if (seen.has(row.id)) continue;
            seen.add(row.id);
            const reason = row.selectionReason;
            expected[reason] = { first: expected[reason]?.first ?? number, last: number };
          }
          cursor = next.nextCursorId;
        }
        assert.deepEqual(page.metrics.deferredPageRanges, expected, JSON.stringify({ filter, after, wrap, limit }));
      }
    }
  }
});

test('age filter includes unchecked nodes and checks strictly older than the cutoff while retaining inventory metrics', () => {
  const age = { nowMs: 120_000, maxAgeMinutes: 1 };
  const nodes = [
    { id: 'never', lastCheckAt: null, pinned: true },
    { id: 'old', lastCheckAt: 59_999, pinned: false },
    { id: 'pin', lastCheckAt: 1, pinned: true },
    { id: 'boundary', lastCheckAt: 60_000, pinned: true },
    { id: 'recent', lastCheckAt: 60_001, pinned: false },
  ];
  const plan = planNodePoolBatch(nodes, 3, 'boundary', false, null, age);
  assert.deepEqual(plan.filter, { priority: null, maxAgeMinutes: 1, cutoffAt: 60_000, matchingNodes: 3, excludedNodes: 2 });
  assert.equal(plan.cursorStatus, 'stale_restart');
  assert.deepEqual(plan.candidates.map(node => node.id), ['never', 'pin', 'old']);
  assert.equal(plan.nextCursorId, null);
  assert.equal(plan.metrics.remainingAfterPage, 0);
  assert.equal(plan.metrics.deferredCount, 2);
  assert.deepEqual(plan.metrics.priorityBuckets.map(bucket => bucket.eligible), [1, 2, 2]);
  assert.deepEqual(plan.metrics.priorityBuckets[1].checkAtRanges.deferred, { oldest: 60_000, newest: 60_000 });
  assert.doesNotMatch(JSON.stringify(plan), /boundary|recent/);
  const empty = planNodePoolBatch(nodes, 3, null, true, 'pinned', { ...age, maxAgeMinutes: 2 });
  assert.deepEqual(empty.filter, { priority: 'pinned', maxAgeMinutes: 2, cutoffAt: 0, matchingNodes: 0, excludedNodes: 5 });
  assert.deepEqual(empty.candidates, []);
  assert.equal(empty.nextCursorId, null);
});

test('age-filtered cursors and projections agree with traversing only the stale subset', () => {
  const nodes = fullPool();
  const age = { nowMs: 110_000, maxAgeMinutes: 1 };
  const stale = nodes.filter(node => node.lastCheckAt === null || node.lastCheckAt < 50_000);
  for (const priority of [null, 'pinned', 'oldest_check', 'never_checked'] as const) {
    const first = planNodePoolBatch(stale, 100, null, false, priority);
    for (const wrap of [true, false]) for (const after of [null, first.candidates.at(-1)!.id, 'missing']) {
      const actual = planNodePoolBatch(nodes, 100, after, wrap, priority, age);
      const expected = planNodePoolBatch(stale, 100, after, wrap, priority);
      assert.equal(actual.filter?.matchingNodes, expected.filter?.matchingNodes ?? stale.length);
      assert.deepEqual(actual.candidates, expected.candidates);
      assert.equal(actual.cursorStatus, expected.cursorStatus);
      assert.equal(actual.nextCursorId, expected.nextCursorId);
      for (const field of ['cursorEligibleAfter', 'cursorEligibleBefore', 'remainingAfterPage', 'remainingTraversal',
        'nextPage', 'nextPageOverlap', 'nextDeferredPriority', 'deferredPageRanges'] as const) {
        assert.deepEqual(actual.metrics[field], expected.metrics[field], field);
      }
    }
  }
});

test('age eligibility forecast reports the first strict-stale boundary and respects priority intersection', () => {
  const age = { nowMs: 120_000, maxAgeMinutes: 1 };
  const nodes = [
    { id: 'never', lastCheckAt: null, pinned: true },
    { id: 'old', lastCheckAt: 59_999, pinned: false },
    { id: 'boundary-pinned', lastCheckAt: 60_000, pinned: true },
    { id: 'boundary-pinned-tie', lastCheckAt: 60_000, pinned: true },
    { id: 'boundary-old', lastCheckAt: 60_000, pinned: false },
    { id: 'recent', lastCheckAt: 60_001, pinned: false },
  ];
  assert.deepEqual(planNodePoolBatch(nodes, 2, null, true, null, age).metrics.ageEligibilityForecast, {
    nextAt: 120_001, inMs: 1, nodes: 3, byPriority: { never_checked: 0, pinned: 2, oldest_check: 1 },
  });
  assert.deepEqual(planNodePoolBatch(nodes, 2, null, true, 'pinned', age).metrics.ageEligibilityForecast, {
    nextAt: 120_001, inMs: 1, nodes: 2, byPriority: { never_checked: 0, pinned: 2, oldest_check: 0 },
  });
  assert.equal(planNodePoolBatch(nodes, 2).metrics.ageEligibilityForecast, null);
  assert.equal(planNodePoolBatch([{ id: 'only-stale', lastCheckAt: 0, pinned: false }], 1, null, true, null,
    { nowMs: 60_001, maxAgeMinutes: 1 }).metrics.ageEligibilityForecast, null);
});

test('age parameters reject ambiguous query values and invalid clocks and preserve validation on excluded rows', () => {
  assert.equal(parseNodePoolMaxAge(null), null);
  assert.equal(parseNodePoolMaxAge('1'), 1);
  assert.equal(parseNodePoolMaxAge('43200'), 43_200);
  for (const invalid of ['', '0', '01', ' 1', '1.0', '+1', '1e2', '43201', '100000', '1,2', 1, ['1']]) {
    assert.throws(() => parseNodePoolMaxAge(invalid as string), /节点池/);
  }
  const age = { nowMs: 100_000, maxAgeMinutes: 1 };
  for (const invalid of [null, {}, { ...age, nowMs: NaN }, { ...age, nowMs: -1 }, { ...age, nowMs: Number.MAX_SAFE_INTEGER },
    { ...age, maxAgeMinutes: 0 }, { ...age, maxAgeMinutes: 1.5 }, { ...age, maxAgeMinutes: 43_201 }]) {
    assert.throws(() => planNodePoolBatch([], 1, null, true, null, invalid as typeof age), /节点池/);
  }
  const recent = { id: 'recent', lastCheckAt: age.nowMs, pinned: false };
  assert.throws(() => planNodePoolBatch([recent, recent], 1, null, true, null, age), /节点池/);
});

test('priority validation rejects unsupported values and still validates every excluded row', () => {
  assert.equal(parseNodePoolPriority(null), null);
  for (const priority of ['', 'all', 'pinned ', 'Pinned', 'never_checked,pinned', 'constructor', false, [], {}]) {
    assert.throws(() => parseNodePoolPriority(priority as string), /节点池/);
    assert.throws(() => planNodePoolBatch([], 1, null, true, priority as 'pinned'), /节点池/);
  }
  const excluded = { id: 'excluded', pinned: false, lastCheckAt: 1 };
  for (const invalid of [[excluded, excluded], [excluded, { ...excluded, pinned: true }], [{ ...excluded, lastCheckAt: -1 }],
    [...fullPool(), excluded]]) {
    assert.throws(() => planNodePoolBatch(invalid, 1, null, false, 'pinned'), /节点池/);
  }
});

test('pinned policy can isolate protected nodes or keep them out of routine probe batches', () => {
  const nodes = [
    { id: 'pin-old', pinned: true, lastCheckAt: 10 },
    { id: 'pin-never', pinned: true, lastCheckAt: null },
    { id: 'regular-old', pinned: false, lastCheckAt: 5 },
    { id: 'regular-never', pinned: false, lastCheckAt: null },
  ];
  assert.equal(parseNodePoolPinned(null), null);
  assert.equal(parseNodePoolPinned('any'), null);
  assert.equal(parseNodePoolPinned('only'), 'only');
  assert.equal(parseNodePoolPinned('exclude'), 'exclude');
  for (const invalid of ['', 'true', 'false', 'pinned', '__proto__']) {
    assert.throws(() => parseNodePoolPinned(invalid), /节点池/);
    assert.throws(() => planNodePoolBatch(nodes, 10, null, true, null, undefined, invalid as never), /节点池/);
  }
  const protectedOnly = planNodePoolBatch(nodes, 10, null, true, null, undefined, 'only');
  assert.deepEqual(protectedOnly.candidates.map(row => row.id), ['pin-never', 'pin-old']);
  assert.deepEqual(protectedOnly.filter, { priority: null, pinned: 'only', matchingNodes: 2, excludedNodes: 2 });
  const routine = planNodePoolBatch(nodes, 10, null, true, null, undefined, 'exclude');
  assert.deepEqual(routine.candidates.map(row => row.id), ['regular-never', 'regular-old']);
  assert.equal(routine.filter?.matchingNodes, 2);
  assert.equal(routine.filter?.excludedNodes, 2);
  assert.deepEqual(planNodePoolBatch(nodes, 10), planNodePoolBatch(nodes, 10, null, true, null, undefined, 'any'));
});

test('pin filtering intersects priority and age before cursor traversal and expiry forecasts', () => {
  const nodes = [
    { id: 'pin-never', pinned: true, lastCheckAt: null },
    { id: 'pin-due', pinned: true, lastCheckAt: 1 },
    { id: 'pin-fresh', pinned: true, lastCheckAt: 20 },
    { id: 'regular-never', pinned: false, lastCheckAt: null },
    { id: 'regular-fresh', pinned: false, lastCheckAt: 10 },
  ];
  const age = { nowMs: 60_010, maxAgeMinutes: 1 };
  const page = planNodePoolBatch(nodes, 1, 'regular-never', false, null, age, 'only');
  assert.equal(page.cursorStatus, 'stale_restart');
  assert.equal(page.nextCursorId, 'pin-never');
  assert.equal(page.metrics.remainingAfterPage, 1);
  assert.deepEqual(page.metrics.ageEligibilityForecast, { nextAt: 60_021, inMs: 11, nodes: 1,
    byPriority: { never_checked: 0, pinned: 1, oldest_check: 0 } });
  const next = planNodePoolBatch(nodes, 1, page.nextCursorId, false, null, age, 'only');
  assert.equal(next.cursorStatus, 'continued');
  assert.deepEqual(next.candidates.map(row => row.id), ['pin-due']);
  assert.equal(next.nextCursorId, null);
  const empty = planNodePoolBatch(nodes, 1, null, true, 'pinned', age, 'exclude');
  assert.deepEqual(empty.candidates, []);
  assert.equal(empty.metrics.ageEligibilityForecast, null);
});

test('bounded stale-age windows select only nodes between the due and abandonment thresholds', () => {
  assert.equal(parseNodePoolMaxStale(null, null), null);
  assert.equal(parseNodePoolMaxStale('30', 10), 30);
  for (const [input, minimum] of [[null, 10], ['10', 10], ['9', 10], ['43201', 10], ['01', 10], [' 30', 10], ['30', null]] as const) {
    if (input === null && minimum === 10) continue;
    assert.throws(() => parseNodePoolMaxStale(input, minimum), /节点池/);
  }
  const nowMs = 60 * 60_000;
  const nodes = [
    { id: 'age-9', lastCheckAt: nowMs - 9 * 60_000, pinned: false },
    { id: 'age-10', lastCheckAt: nowMs - 10 * 60_000, pinned: false },
    { id: 'age-20', lastCheckAt: nowMs - 20 * 60_000, pinned: false },
    { id: 'age-30', lastCheckAt: nowMs - 30 * 60_000, pinned: false },
    { id: 'age-31', lastCheckAt: nowMs - 31 * 60_000, pinned: false },
    { id: 'never', lastCheckAt: null, pinned: false },
  ];
  const age = { nowMs, maxAgeMinutes: 10, maxStaleMinutes: 30 };
  const plan = planNodePoolBatch(nodes, 10, null, true, null, age);
  assert.deepEqual(plan.candidates.map(row => row.id), ['age-30', 'age-20']);
  assert.deepEqual(plan.filter, { priority: null, maxAgeMinutes: 10, cutoffAt: nowMs - 10 * 60_000,
    maxStaleMinutes: 30, maxStaleCutoffAt: nowMs - 30 * 60_000, matchingNodes: 2, excludedNodes: 4 });
  assert.deepEqual(plan.metrics.ageEligibilityForecast, { nextAt: nowMs + 1, inMs: 1, nodes: 1,
    byPriority: { never_checked: 0, pinned: 0, oldest_check: 1 } });
  const next = planNodePoolBatch(nodes, 1, null, true, 'oldest_check', age);
  assert.deepEqual(next.candidates.map(row => row.id), ['age-30']);
  assert.throws(() => planNodePoolBatch(nodes, 10, null, true, null, { ...age, maxStaleMinutes: 10 }), /节点池/);
  assert.throws(() => planNodePoolBatch(nodes, 10, null, true, null, { ...age, maxStaleMinutes: 43_201 }), /节点池/);
});

test('input and batch limits reject invalid, duplicate, future and oversized candidates', () => {
  for (const input of [null, {}, [{ id: '../a', lastCheckAt: null, pinned: false }],
    [{ id: 'a', lastCheckAt: null, pinned: false }, { id: 'a', lastCheckAt: 1, pinned: true }],
    [{ id: 'a', lastCheckAt: Number.MAX_SAFE_INTEGER, pinned: false }],
    Array.from({ length: NODE_POOL_LIMITS.nodes + 1 }, (_, index) => ({ id: 'node-' + index, lastCheckAt: null, pinned: false }))]) {
    assert.throws(() => planNodePoolBatch(input), /节点池/);
  }
  for (const limit of [0, 101, 1.5, NaN]) assert.throws(() => planNodePoolBatch([], limit), /节点池/);
  for (const wrap of [0, 1, null, 'false', 'true', {}]) assert.throws(() => planNodePoolBatch([], 1, null, wrap as boolean), /节点池/);
});
