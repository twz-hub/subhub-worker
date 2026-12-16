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

test('cleanup commands reject unknown properties, unsafe IDs, missing guards and unconfirmed writes', () => {
  for (const command of [null, [], {}, { action: 'delete', throughId: 1 }, { action: 'preview', throughId: 0 },
    { action: 'preview', throughId: '1' }, { action: 'preview', throughId: Number.MAX_SAFE_INTEGER + 1 },
    { action: 'preview', throughId: 1, extra: true }, { action: 'apply', throughId: 1 },
    { action: 'apply', throughId: 1, expectedSequence: 3, fingerprint: 'x', confirmed: true },
    { action: 'apply', throughId: 1, expectedSequence: 3, fingerprint: 'a'.repeat(64), confirmed: false }]) {
    assert.throws(() => parseExportHistoryPruneCommand(command), /清理/);
  }
});
