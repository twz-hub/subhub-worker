import assert from 'node:assert/strict';
import test from 'node:test';
import { appendExportExecutionHistory, readExportExecutionHistory } from '../src/export-execution-history';
import { manageExportExecutionHistory, parseExportHistoryPruneCommand } from '../src/export-history-management';

const now = Date.parse('2026-12-16T12:00:00.000Z');
const event = { format: 'clash' as const, status: 'completed' as const, outcome: 'ready' as const,
  selectedCount: 2, bytes: 100, durationMs: 5 };

function history() {
  const first = appendExportExecutionHistory(null, event, now - 1000).state;
  const second = appendExportExecutionHistory(first, event, now - 500).state;
  return appendExportExecutionHistory(second, event, now).state;
}

test('history management previews without mutation and prunes only a confirmed contiguous prefix', async () => {
  const input = history();
  const original = JSON.stringify(input);
  const preview = await manageExportExecutionHistory(input, { action: 'preview', throughId: 2 }, now);
  assert.equal(preview.changed, false);
  assert.equal(JSON.stringify(input), original);
  assert.equal(preview.result.plan.removeCount, 2);
  assert.equal(preview.result.plan.retainedCount, 1);
  assert.match(preview.result.plan.fingerprint, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(preview.result), /format|durationMs|bytes|server|password/);
  const plan = preview.result.plan;
  const applied = await manageExportExecutionHistory(input, { action: 'apply', throughId: 2,
    expectedSequence: plan.expectedSequence, fingerprint: plan.fingerprint, confirmed: true }, now);
  assert.equal(applied.changed, true);
  assert.equal(applied.result.removedCount, 2);
  assert.deepEqual(applied.state.entries.map(entry => entry.id), [3]);
  assert.equal(applied.state.sequence, 3);
  assert.equal(readExportExecutionHistory(applied.state, now).degraded, false);
  assert.equal(readExportExecutionHistory(applied.state, now).partial, true);
  assert.equal(JSON.stringify(input), original);
  const appended = appendExportExecutionHistory(applied.state, event, now + 1);
  assert.equal(appended.appended, true);
  assert.deepEqual(appended.state.entries.map(entry => entry.id), [3, 4]);
});

test('history cleanup binds both concurrent sequence and retained contents to the preview', async () => {
  const input = history();
  const plan = (await manageExportExecutionHistory(input, { action: 'preview', throughId: 2 }, now)).result.plan;
  const command = { action: 'apply', throughId: 2, expectedSequence: plan.expectedSequence,
    fingerprint: plan.fingerprint, confirmed: true };
  const appended = appendExportExecutionHistory(input, event, now + 1).state;
  await assert.rejects(manageExportExecutionHistory(appended, command, now + 1), /版本冲突/);
  const changed = structuredClone(input);
  changed.entries[0].durationMs++;
  await assert.rejects(manageExportExecutionHistory(changed, command, now), /预览已变更/);
  await assert.rejects(manageExportExecutionHistory(input, { ...command, throughId: 3 }, now), /预览已变更/);
  await assert.rejects(manageExportExecutionHistory(input, { ...command, fingerprint: '0'.repeat(64) }, now), /预览已变更/);
  const expired = structuredClone(input);
  expired.entries[0].at = now - 90 * 86_400_000;
  await assert.rejects(manageExportExecutionHistory(expired, command, now), /预览已变更/);
});

test('cleanup supports removing the whole retained prefix without resetting IDs and fails closed on corrupt state', async () => {
  const input = history();
  const plan = (await manageExportExecutionHistory(input, { action: 'preview', throughId: 3 }, now)).result.plan;
  const cleared = await manageExportExecutionHistory(input, { action: 'apply', throughId: 3,
    expectedSequence: 3, fingerprint: plan.fingerprint, confirmed: true }, now);
  assert.deepEqual(cleared.state.entries, []);
  assert.equal(readExportExecutionHistory(cleared.state, now).partial, true);
  assert.equal(appendExportExecutionHistory(cleared.state, event, now + 1).state.entries[0].id, 4);
  await assert.rejects(manageExportExecutionHistory(input, { action: 'preview', throughId: 4 }, now), /边界/);
  await assert.rejects(manageExportExecutionHistory(cleared.state, { action: 'preview', throughId: 1 }, now), /没有保留记录/);
  await assert.rejects(manageExportExecutionHistory({ ...input, secret: 'private' }, { action: 'preview', throughId: 1 }, now), /存储损坏/);
  await assert.rejects(manageExportExecutionHistory(input, { action: 'preview', throughId: 1 }, Number.NaN), /存储损坏/);
});

test('cleanup can preview and atomically apply an age-based prefix without removing the cutoff instant', async () => {
  const firstAt = now - 3 * 86_400_000;
  let input = appendExportExecutionHistory(null, event, firstAt).state;
  input = appendExportExecutionHistory(input, event, firstAt + 1000).state;
  input = appendExportExecutionHistory(input, event, now - 86_400_000).state;
  input = appendExportExecutionHistory(input, event, now).state;
  const cutoff = new Date(now - 2 * 86_400_000).toISOString();
  const preview = await manageExportExecutionHistory(input, { action: 'preview', before: cutoff }, now);
  assert.deepEqual(preview.result.plan.selector, { type: 'before', before: cutoff });
  assert.equal(preview.result.plan.version, 2);
  assert.equal(preview.result.plan.throughId, 2);
  assert.equal(preview.result.plan.removeCount, 2);
  const applied = await manageExportExecutionHistory(input, { action: 'apply', before: cutoff,
    expectedSequence: preview.result.plan.expectedSequence, fingerprint: preview.result.plan.fingerprint, confirmed: true }, now);
  assert.deepEqual(applied.state.entries.map(entry => entry.id), [3, 4]);
  assert.equal(applied.state.sequence, 4);
  assert.equal(readExportExecutionHistory(applied.state, now).partial, true);
});

test('age based cleanup refuses fresh, discontinuous, and noncanonical timestamp cutoffs', async () => {
  const input = history();
  const recentCutoff = new Date(now + 1).toISOString();
  assert.equal((await manageExportExecutionHistory(input, { action: 'preview', before: recentCutoff }, now))
    .result.plan.throughId, 3);
  await assert.rejects(manageExportExecutionHistory(input, { action: 'preview', before: new Date(now - 5000).toISOString() }, now),
    /没有达到保留期限/);
  for (const command of [
    { action: 'preview', before: '2026-02-30T00:00:00.000Z' },
    { action: 'preview', before: '2026-12-16T12:00:00Z' },
    { action: 'preview', before: '2026-12-16T12:00:00.000Z', throughId: 1 },
    { action: 'preview' },
  ]) assert.throws(() => parseExportHistoryPruneCommand(command), /清理/);
});

test('cleanup can protect the latest rejected executions without creating holes in retained history', async () => {
  const rows = [event, { ...event, status: 'rejected' as const, outcome: 'blocked' as const,
    selectedCount: 0, bytes: null, reason: 'blocked_plan' as const }, event,
  { ...event, status: 'rejected' as const, outcome: 'review_required' as const,
    selectedCount: 0, bytes: null, reason: 'review_required' as const }, event];
  let input = null;
  for (const [index, row] of rows.entries()) input = appendExportExecutionHistory(input, row, now - 4000 + index).state;
  const preview = await manageExportExecutionHistory(input, { action: 'preview', throughId: 5, keepLatestRejected: 1 }, now);
  const plan = preview.result.plan;
  assert.equal(plan.throughId, 3);
  assert.deepEqual(plan.protection, { keepLatestRejected: 1, protectedCount: 1, firstProtectedId: 4, requestedThroughId: 5 });
  assert.equal(plan.removeCount, 3);
  const applied = await manageExportExecutionHistory(input, { action: 'apply', throughId: 5, keepLatestRejected: 1,
    expectedSequence: plan.expectedSequence, fingerprint: plan.fingerprint, confirmed: true }, now);
  assert.deepEqual(applied.state.entries.map(entry => entry.id), [4, 5]);
  assert.equal(applied.state.sequence, 5);
  assert.equal(readExportExecutionHistory(applied.state, now).degraded, false);
  await assert.rejects(manageExportExecutionHistory(input, { action: 'apply', throughId: 5, keepLatestRejected: 2,
    expectedSequence: plan.expectedSequence, fingerprint: plan.fingerprint, confirmed: true }, now), /预览已变更/);
  const protectAll = await manageExportExecutionHistory(input, { action: 'preview', throughId: 5, keepLatestRejected: 3 }, now);
  assert.equal(protectAll.result.plan.throughId, 1);
  assert.equal(protectAll.result.plan.protection?.protectedCount, 2);
  await assert.rejects(manageExportExecutionHistory(applied.state, { action: 'preview', throughId: 5, keepLatestRejected: 3 }, now),
    /保护策略覆盖/);
});

test('rejected history protection intersects the resolved age prefix without extending it or protecting older rejections', async () => {
  const rejected = { ...event, status: 'rejected' as const, outcome: 'blocked' as const,
    selectedCount: 0, bytes: null, reason: 'blocked_plan' as const };
  let input = appendExportExecutionHistory(null, event, now - 4000).state;
  for (const [index, row] of [rejected, event, rejected, event].entries()) {
    input = appendExportExecutionHistory(input, row, now - 3000 + index * 1000).state;
  }
  const before = new Date(now).toISOString();
  const plan = (await manageExportExecutionHistory(input, { action: 'preview', before, keepLatestRejected: 1 }, now)).result.plan;
  assert.deepEqual(plan.selector, { type: 'before', before });
  assert.equal(plan.throughId, 3);
  assert.equal(plan.protection?.requestedThroughId, 4);
  const applied = await manageExportExecutionHistory(input, { action: 'apply', before, keepLatestRejected: 1,
    expectedSequence: plan.expectedSequence, fingerprint: plan.fingerprint, confirmed: true }, now);
  assert.deepEqual(applied.state.entries.map(entry => entry.id), [4, 5]);
  const outside = (await manageExportExecutionHistory(input, { action: 'preview', throughId: 3, keepLatestRejected: 1 }, now)).result.plan;
  assert.equal(outside.throughId, 3);
  assert.deepEqual(outside.protection, { keepLatestRejected: 1, protectedCount: 0, firstProtectedId: null, requestedThroughId: 3 });
  const cutoff = (await manageExportExecutionHistory(input, { action: 'preview',
    before: new Date(now - 1000).toISOString(), keepLatestRejected: 1 }, now)).result.plan;
  assert.equal(cutoff.throughId, 3);
  assert.equal(cutoff.protection?.protectedCount, 0);
});

test('protection policy stays bound to previews even with no rejected entries and does not mask an empty cleanup range', async () => {
  const input = history();
  const protectedPlan = (await manageExportExecutionHistory(input,
    { action: 'preview', throughId: 2, keepLatestRejected: 1 }, now)).result.plan;
  const plainPlan = (await manageExportExecutionHistory(input, { action: 'preview', throughId: 2 }, now)).result.plan;
  assert.equal(protectedPlan.throughId, plainPlan.throughId);
  assert.notEqual(protectedPlan.fingerprint, plainPlan.fingerprint);
  assert.equal(protectedPlan.protection?.protectedCount, 0);
  const command = { action: 'apply', throughId: 2, expectedSequence: protectedPlan.expectedSequence,
    fingerprint: protectedPlan.fingerprint, confirmed: true };
  await assert.rejects(manageExportExecutionHistory(input, command, now), /预览已变更/);
  await assert.rejects(manageExportExecutionHistory(input, { ...command, keepLatestRejected: 2 }, now), /预览已变更/);
  const applied = await manageExportExecutionHistory(input, { ...command, keepLatestRejected: 1 }, now);
  assert.deepEqual(applied.state.entries.map(entry => entry.id), [3]);
  await assert.rejects(manageExportExecutionHistory(applied.state,
    { action: 'preview', throughId: 1, keepLatestRejected: 1 }, now), /没有保留记录/);
  for (const keepLatestRejected of [undefined, null, '1', 0, -1, 1.5, 513, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => parseExportHistoryPruneCommand({ action: 'preview', throughId: 2, keepLatestRejected }), /清理/);
  }
});

test('cleanup commands reject unknown properties, unsafe IDs, missing guards and unconfirmed writes', () => {
  for (const command of [null, [], {}, { action: 'delete', throughId: 1 }, { action: 'preview', throughId: 0 },
    { action: 'preview', throughId: '1' }, { action: 'preview', throughId: Number.MAX_SAFE_INTEGER + 1 },
    { action: 'preview', throughId: 1, extra: true }, { action: 'apply', throughId: 1 },
    { action: 'apply', throughId: 1, expectedSequence: 3, fingerprint: 'x', confirmed: true },
    { action: 'apply', throughId: 1, expectedSequence: 3, fingerprint: 'a'.repeat(64), confirmed: false }]) {
    assert.throws(() => parseExportHistoryPruneCommand(command), /清理/);
  }
});

test('retention simulation combines age and count limits and reports the exact per-format prefix impact', async () => {
  const day = 86_400_000;
  const rows = [
    { ...event, format: 'clash' as const },
    { ...event, format: 'links' as const },
    { ...event, format: 'singbox' as const },
    { ...event, format: 'mihomo' as const },
    { ...event, format: 'clash' as const },
  ];
  let input = null;
  const timestamps = [now - 20 * day, now - 10 * day, now - 2 * day, now - day, now];
  for (const [index, row] of rows.entries()) input = appendExportExecutionHistory(input, row, timestamps[index]).state;

  const retention = { maxAgeDays: 14, maxEntries: 3 };
  const preview = await manageExportExecutionHistory(input, { action: 'preview', retention }, now);
  const plan = preview.result.plan;
  assert.equal(plan.version, 3);
  assert.deepEqual(plan.selector, { type: 'retention', policy: retention });
  assert.equal(plan.throughId, 2);
  assert.equal(plan.removeCount, 2);
  assert.equal(plan.retainedCount, 3);
  assert.deepEqual(plan.retention, { policy: retention, evaluatedAt: now, ageCutoffBefore: now - 14 * day,
    ageEligibleCount: 1, countEligibleCount: 2, requestedThroughId: 2 });
  assert.deepEqual(plan.byFormat, [
    { format: 'clash', currentCount: 2, removeCount: 1, retainedCount: 1 },
    { format: 'mihomo', currentCount: 1, removeCount: 0, retainedCount: 1 },
    { format: 'singbox', currentCount: 1, removeCount: 0, retainedCount: 1 },
    { format: 'links', currentCount: 1, removeCount: 1, retainedCount: 0 },
    { format: 'base64', currentCount: 0, removeCount: 0, retainedCount: 0 },
  ]);
  assert.equal(preview.changed, false);

  const command = { action: 'apply', retention, asOf: plan.retention!.evaluatedAt,
    expectedSequence: plan.expectedSequence, fingerprint: plan.fingerprint, confirmed: true } as const;
  const applied = await manageExportExecutionHistory(input, command, now + 60_000);
  assert.equal(applied.changed, true);
  assert.equal(applied.result.plan.fingerprint, plan.fingerprint);
  assert.equal(applied.result.removedCount, plan.removeCount);
  assert.deepEqual(applied.state.entries.map(entry => entry.id), [3, 4, 5]);
  assert.equal(applied.state.sequence, 5);
  assert.equal(readExportExecutionHistory(applied.state, now + 60_000).partial, true);
  await assert.rejects(manageExportExecutionHistory(input, { ...command, asOf: now + 1 }, now + 60_000), /预览已变更/);
  await assert.rejects(manageExportExecutionHistory(input, { ...command, retention: { maxEntries: 2 } }, now + 60_000),
    /预览已变更/);
});

test('retention simulation exposes no-op previews, supports clearing by count, and composes rejection protection', async () => {
  const noEntries = await manageExportExecutionHistory(null, { action: 'preview', retention: { maxEntries: 0 } }, now);
  assert.equal(noEntries.result.plan.throughId, 0);
  assert.equal(noEntries.result.plan.removeCount, 0);
  assert.equal(noEntries.result.plan.byFormat?.every(row => row.currentCount === 0 && row.removeCount === 0), true);
  const noOp = await manageExportExecutionHistory(null, { action: 'apply', retention: { maxEntries: 0 },
    asOf: now, expectedSequence: 0, fingerprint: noEntries.result.plan.fingerprint, confirmed: true }, now + 1);
  assert.equal(noOp.changed, false);
  assert.equal(noOp.result.removedCount, 0);

  const rejected = { ...event, status: 'rejected' as const, outcome: 'blocked' as const,
    selectedCount: 0, bytes: null, reason: 'blocked_plan' as const };
  let input = appendExportExecutionHistory(null, event, now - 5000).state;
  input = appendExportExecutionHistory(input, rejected, now - 4000).state;
  input = appendExportExecutionHistory(input, event, now - 3000).state;
  input = appendExportExecutionHistory(input, rejected, now - 2000).state;
  input = appendExportExecutionHistory(input, event, now - 1000).state;
  const preview = await manageExportExecutionHistory(input,
    { action: 'preview', retention: { maxEntries: 1 }, keepLatestRejected: 1 }, now);
  const plan = preview.result.plan;
  assert.equal(plan.retention?.countEligibleCount, 4);
  assert.equal(plan.retention?.requestedThroughId, 4);
  assert.deepEqual(plan.protection, { keepLatestRejected: 1, protectedCount: 1, firstProtectedId: 4, requestedThroughId: 4 });
  assert.equal(plan.throughId, 3);
  assert.equal(plan.removeCount, 3);
  assert.equal(plan.byFormat?.find(row => row.format === 'clash')?.removeCount, 3);
  const applied = await manageExportExecutionHistory(input, { action: 'apply', retention: { maxEntries: 1 },
    keepLatestRejected: 1, asOf: plan.retention!.evaluatedAt, expectedSequence: plan.expectedSequence,
    fingerprint: plan.fingerprint, confirmed: true }, now);
  assert.deepEqual(applied.state.entries.map(entry => entry.id), [4, 5]);
});

test('retention command validation rejects ambiguous or unbounded policies and requires the preview evaluation time', () => {
  for (const command of [
    { action: 'preview', retention: {} },
    { action: 'preview', retention: { maxAgeDays: 0 } },
    { action: 'preview', retention: { maxAgeDays: 91 } },
    { action: 'preview', retention: { maxEntries: 513 } },
    { action: 'preview', retention: { maxEntries: 1, format: 'clash' } },
    { action: 'preview', retention: { maxEntries: 1 }, asOf: now },
    { action: 'preview', retention: { maxEntries: 1 }, throughId: 1 },
    { action: 'apply', retention: { maxEntries: 1 }, expectedSequence: 0,
      fingerprint: 'a'.repeat(64), confirmed: true },
    { action: 'apply', retention: { maxEntries: 1 }, asOf: Number.MAX_SAFE_INTEGER + 1,
      expectedSequence: 0, fingerprint: 'a'.repeat(64), confirmed: true },
    { action: 'apply', retention: { maxEntries: 1 }, asOf: now, throughId: 1,
      expectedSequence: 0, fingerprint: 'a'.repeat(64), confirmed: true },
  ]) assert.throws(() => parseExportHistoryPruneCommand(command), /清理/);
  assert.deepEqual(parseExportHistoryPruneCommand({ action: 'preview', retention: { maxEntries: 0, maxAgeDays: 90 } }),
    { action: 'preview', retention: { maxEntries: 0, maxAgeDays: 90 } });
});

test('age-only simulation uses a strict cutoff and summarizes every format without leaking execution entries', async () => {
  const cutoff = now - 2 * 86_400_000;
  let input = appendExportExecutionHistory(null, { ...event, format: 'base64' }, cutoff - 1).state;
  input = appendExportExecutionHistory(input, { ...event, format: 'clash' }, cutoff).state;
  input = appendExportExecutionHistory(input, { ...event, format: 'singbox' }, cutoff + 1).state;
  const preview = await manageExportExecutionHistory(input, { action: 'preview', retention: { maxAgeDays: 2 } }, now);
  const plan = preview.result.plan;
  assert.equal(plan.throughId, 1);
  assert.equal(plan.retention?.ageEligibleCount, 1);
  assert.equal(plan.retention?.countEligibleCount, 0);
  assert.equal(plan.byFormat?.reduce((sum, row) => sum + row.currentCount, 0), 3);
  assert.equal(plan.byFormat?.reduce((sum, row) => sum + row.removeCount, 0), 1);
  assert.equal(plan.byFormat?.reduce((sum, row) => sum + row.retainedCount, 0), 2);
  assert.equal(plan.byFormat?.find(row => row.format === 'base64')?.removeCount, 1);
  assert.equal(plan.byFormat?.find(row => row.format === 'clash')?.removeCount, 0);
  assert.equal(plan.byFormat?.find(row => row.format === 'singbox')?.removeCount, 0);
  assert.doesNotMatch(JSON.stringify(plan), /durationMs|selectedCount|bytes|reason|password|nodeId/);
});

test('count simulation respects an already-pruned sequence and detects same-sequence content changes', async () => {
  let input = history();
  const legacy = (await manageExportExecutionHistory(input, { action: 'preview', throughId: 1 }, now)).result.plan;
  input = (await manageExportExecutionHistory(input, { action: 'apply', throughId: 1, expectedSequence: legacy.expectedSequence,
    fingerprint: legacy.fingerprint, confirmed: true }, now)).state;
  assert.deepEqual(input.entries.map(entry => entry.id), [2, 3]);
  assert.equal(input.sequence, 3);

  const preview = await manageExportExecutionHistory(input, { action: 'preview', retention: { maxEntries: 1 } }, now);
  const plan = preview.result.plan;
  assert.equal(plan.retention?.countEligibleCount, 1);
  assert.equal(plan.throughId, 2);
  assert.equal(plan.byFormat?.find(row => row.format === 'clash')?.removeCount, 1);
  const changed = structuredClone(input);
  changed.entries[0].durationMs++;
  await assert.rejects(manageExportExecutionHistory(changed, { action: 'apply', retention: { maxEntries: 1 },
    asOf: plan.retention!.evaluatedAt, expectedSequence: plan.expectedSequence, fingerprint: plan.fingerprint,
    confirmed: true }, now), /预览已变更/);
  const applied = await manageExportExecutionHistory(input, { action: 'apply', retention: { maxEntries: 1 },
    asOf: plan.retention!.evaluatedAt, expectedSequence: plan.expectedSequence, fingerprint: plan.fingerprint,
    confirmed: true }, now);
  assert.deepEqual(applied.state.entries.map(entry => entry.id), [3]);
  assert.equal(applied.state.sequence, 3);
  assert.equal(readExportExecutionHistory(applied.state, now).partial, true);
});
