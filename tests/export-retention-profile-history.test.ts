import test from 'node:test';
import assert from 'node:assert/strict';
import { updateExportRetentionProfiles } from '../src/export-retention-profiles';
import { appendExportRetentionProfileHistory, queryExportRetentionProfileHistory,
  EXPORT_RETENTION_PROFILE_HISTORY_LIMITS, parseExportRetentionProfileHistoryQuery,
  readExportRetentionProfileHistory, rollbackExportRetentionProfileVersion } from '../src/export-retention-profile-history';

const now = Date.parse('2026-12-17T12:00:00.000Z');

function createProfile(input: unknown, name: string, maxEntries: number, at = now) {
  return updateExportRetentionProfiles(input, { action: 'create', expectedStateRevision: 0, name,
    policy: { maxEntries } }, at);
}

test('profile history captures CRUD and legacy baseline events, pages backwards, and compares retained snapshots', () => {
  const legacy = createProfile(undefined, 'Legacy policy', 10);
  const changedLegacy = updateExportRetentionProfiles(legacy.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'retention-1', policy: { maxEntries: 8 } }, now + 1);
  let history = appendExportRetentionProfileHistory(undefined, legacy.state, changedLegacy.state, 'update', now + 1).state;
  assert.equal(history.entries[0]?.source, 'baseline');
  assert.equal(history.entries[0]?.snapshot.policy.maxEntries, 10);
  assert.equal(history.entries[1]?.source, 'update');
  assert.deepEqual(history.entries[1]?.changedFields, ['policy']);

  const deleted = updateExportRetentionProfiles(changedLegacy.state, { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 2, id: 'retention-1', confirmed: true }, now + 2);
  history = appendExportRetentionProfileHistory(history, changedLegacy.state, deleted.state, 'delete', now + 2).state;
  const page = queryExportRetentionProfileHistory(deleted.state, history,
    parseExportRetentionProfileHistoryQuery(new URLSearchParams('id=retention-1&limit=2')),
    now + 2);
  assert.deepEqual(page.entries.map(entry => entry.sequence), [3, 2]);
  assert.equal(page.hasMore, true);
  assert.equal(page.nextBefore, 2);
  const comparison = queryExportRetentionProfileHistory(deleted.state, history,
    parseExportRetentionProfileHistoryQuery(new URLSearchParams('id=retention-1&compareSequence=2')), now + 2);
  assert.equal((comparison.comparison as any).deletedSinceVersion, true);
  assert.deepEqual((comparison.comparison as any).changedFields.map((field: any) => field.field), ['name', 'policy']);
  assert.doesNotMatch(JSON.stringify(page), /password|token|nodeId|subscriptionKey|executionHistory/i);
});

test('rollback restores deleted or edited profiles as a new revision and is repeatable', () => {
  const created = createProfile(undefined, 'Short retention', 20);
  const edited = updateExportRetentionProfiles(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'retention-1', policy: { maxEntries: 5 } }, now + 1);
  const deleted = updateExportRetentionProfiles(edited.state, { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 2, id: 'retention-1', confirmed: true }, now + 2);
  let history = appendExportRetentionProfileHistory(undefined, created.state, edited.state, 'update', now + 1).state;
  history = appendExportRetentionProfileHistory(history, edited.state, deleted.state, 'delete', now + 2).state;

  const restored = rollbackExportRetentionProfileVersion(deleted.state, history, { action: 'rollback', confirmed: true,
    id: 'retention-1', sequence: 1, expectedStateRevision: 3, expectedHistoryRevision: history.revision,
    expectedRevision: null }, now + 3);
  assert.equal(restored.result.profile.revision, 3);
  assert.equal(restored.result.profile.policy.maxEntries, 20);
  assert.equal(restored.result.restoredFrom.sequence, 1);
  assert.equal(restored.historyState.entries.at(-1)?.source, 'rollback');

  const rolledBackAgain = rollbackExportRetentionProfileVersion(restored.state, restored.historyState, { action: 'rollback',
    confirmed: true, id: 'retention-1', sequence: 2, expectedStateRevision: 4,
    expectedHistoryRevision: restored.historyState.revision, expectedRevision: 3 }, now + 4);
  assert.equal(rolledBackAgain.result.profile.revision, 4);
  assert.equal(rolledBackAgain.result.profile.policy.maxEntries, 5);
  assert.equal(rolledBackAgain.historyState.entries.at(-1)?.profileRevision, 4);
  assert.equal(readExportRetentionProfileHistory(rolledBackAgain.historyState, now + 4).degraded, false);
});

test('threshold changes are snapshotted, diffed, and restored by a version rollback', () => {
  const firstThreshold = { minimumRemovals: 8, minimumDelta: 4, increasePercent: 75 };
  const secondThreshold = { minimumRemovals: 12, minimumDelta: 6, increasePercent: 90 };
  const created = updateExportRetentionProfiles(undefined, { action: 'create', expectedStateRevision: 0,
    name: 'Threshold versions', policy: { maxEntries: 10 }, spikeThreshold: firstThreshold }, now);
  const updated = updateExportRetentionProfiles(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'retention-1', spikeThreshold: secondThreshold }, now + 1);
  const history = appendExportRetentionProfileHistory(undefined, created.state, updated.state, 'update', now + 1).state;
  const page = queryExportRetentionProfileHistory(updated.state, history,
    parseExportRetentionProfileHistoryQuery(new URLSearchParams('id=retention-1&compareSequence=1')), now + 1);
  assert.deepEqual(page.entries[0]?.changedFields, ['spikeThreshold']);
  assert.deepEqual(page.comparison?.changedFields, [{ field: 'spikeThreshold', from: firstThreshold, to: secondThreshold }]);
  const rolledBack = rollbackExportRetentionProfileVersion(updated.state, history, { action: 'rollback', confirmed: true,
    id: 'retention-1', sequence: 1, expectedStateRevision: 2, expectedHistoryRevision: history.revision,
    expectedRevision: 2 }, now + 2);
  assert.deepEqual(rolledBack.result.profile.spikeThreshold, firstThreshold);
  assert.equal(rolledBack.historyState.entries.at(-1)?.changedFields.includes('spikeThreshold'), true);
});

test('a validly shaped history that disagrees with the profile state is never queried or overwritten', () => {
  const created = createProfile(undefined, 'Consistency guard', 20);
  const history = appendExportRetentionProfileHistory(undefined, undefined, created.state, 'create', now).state;
  const damaged = structuredClone(history);
  damaged.entries[0]!.snapshot.policy.maxEntries = 15;
  assert.equal(readExportRetentionProfileHistory(damaged, now).degraded, false);
  assert.throws(() => queryExportRetentionProfileHistory(created.state, damaged,
    { id: 'retention-1', limit: 25 }, now), /存储损坏/);
  assert.throws(() => appendExportRetentionProfileHistory(damaged, created.state, created.state, 'update', now + 1), /存储损坏/);
  assert.equal(damaged.entries[0]?.snapshot.policy.maxEntries, 15);
  assert.equal(created.state.profiles[0]?.policy.maxEntries, 20);
});

test('legacy profiles receive their own baseline even after another profile has history', () => {
  const first = createProfile(undefined, 'Tracked first', 20);
  const firstHistory = appendExportRetentionProfileHistory(undefined, undefined, first.state, 'create', now).state;
  const legacySecond = updateExportRetentionProfiles(first.state, { action: 'create', expectedStateRevision: 1,
    name: 'Legacy second', policy: { maxEntries: 10 } }, now + 1).state;
  const updatedSecond = updateExportRetentionProfiles(legacySecond, { action: 'update', expectedStateRevision: 2,
    expectedRevision: 1, id: 'retention-2', policy: { maxEntries: 5 } }, now + 2).state;
  const withBaselines = appendExportRetentionProfileHistory(firstHistory, legacySecond, updatedSecond, 'update', now + 2).state;
  assert.deepEqual(withBaselines.entries.filter(entry => entry.profileId === 'retention-2').map(entry => entry.source),
    ['baseline', 'update']);
  assert.deepEqual(withBaselines.entries.filter(entry => entry.profileId === 'retention-2')[0]?.snapshot.policy,
    { maxEntries: 10 });
});

test('rollback checks current state, target version, and normalized-name collisions before changing anything', () => {
  const first = createProfile(undefined, 'First', 20);
  const second = updateExportRetentionProfiles(first.state, { action: 'create', expectedStateRevision: 1,
    name: 'Second', policy: { maxEntries: 15 } }, now + 1);
  const history = appendExportRetentionProfileHistory(undefined, first.state, second.state, 'create', now + 1).state;
  const command = { action: 'rollback', confirmed: true, id: 'retention-1', sequence: 1,
    expectedStateRevision: 2, expectedHistoryRevision: history.revision, expectedRevision: 1 };
  assert.throws(() => rollbackExportRetentionProfileVersion(second.state, history,
    { ...command, expectedStateRevision: 1 }, now + 2), /版本冲突/);
  assert.throws(() => rollbackExportRetentionProfileVersion(second.state, history,
    { ...command, sequence: 99 }, now + 2), /版本不存在/);
  assert.throws(() => rollbackExportRetentionProfileVersion(second.state, history,
    { ...command, id: 'retention-3' }, now + 2), /版本不存在/);
  const renamedFirst = updateExportRetentionProfiles(second.state, { action: 'update', expectedStateRevision: 2,
    expectedRevision: 1, id: 'retention-1', name: 'Other' }, now + 2);
  const firstHistory = appendExportRetentionProfileHistory(history, second.state, renamedFirst.state, 'update', now + 2).state;
  const renamedSecond = updateExportRetentionProfiles(renamedFirst.state, { action: 'update', expectedStateRevision: 3,
    expectedRevision: 1, id: 'retention-2', name: 'First' }, now + 3);
  const changedHistory = appendExportRetentionProfileHistory(firstHistory, renamedFirst.state, renamedSecond.state,
    'update', now + 3).state;
  assert.throws(() => rollbackExportRetentionProfileVersion(renamedSecond.state, changedHistory, { ...command,
    sequence: 2, expectedStateRevision: 4, expectedHistoryRevision: changedHistory.revision, expectedRevision: 2 }, now + 4), /名称已存在/);
  assert.equal(renamedSecond.state.profiles[0]?.name, 'Other');
});

test('profile history is fail-closed on corruption and bounded per profile', () => {
  const profile = createProfile(undefined, 'Rolling', 20);
  let state = profile.state;
  let history: unknown = appendExportRetentionProfileHistory(undefined, undefined, state, 'create', now).state;
  for (let index = 0; index < 20; index++) {
    const before = state;
    state = updateExportRetentionProfiles(state, { action: 'update', expectedStateRevision: before.revision,
      expectedRevision: before.profiles[0]!.revision, id: 'retention-1', name: `Rolling ${index}` }, now + index + 1).state;
    history = appendExportRetentionProfileHistory(history, before, state, 'update', now + index + 1).state;
  }
  const read = readExportRetentionProfileHistory(history, now + 30);
  assert.equal(read.degraded, false);
  assert.equal(read.state.entries.length, EXPORT_RETENTION_PROFILE_HISTORY_LIMITS.versionsPerProfile);
  assert.equal(read.state.entries.at(-1)?.snapshot.name, 'Rolling 19');

  const corrupt = { ...read.state, entries: [...read.state.entries, { sequence: 999, privateMaterial: 'must stay untouched' }] };
  assert.equal(readExportRetentionProfileHistory(corrupt, now + 30).degraded, true);
  assert.throws(() => appendExportRetentionProfileHistory(corrupt, state, state, 'update', now + 31), /存储损坏/);
  assert.equal((corrupt.entries.at(-1) as any).privateMaterial, 'must stay untouched');
  assert.equal(readExportRetentionProfileHistory(null, now + 30).degraded, true);
  const valid = history as any;
  const nullName = structuredClone(valid);
  nullName.entries.at(-1).snapshot.name = null;
  assert.equal(readExportRetentionProfileHistory(nullName, now + 30).degraded, true);
  const mismatchedDeletion = structuredClone(valid);
  mismatchedDeletion.entries.at(-1).source = 'delete';
  mismatchedDeletion.entries.at(-1).deleted = false;
  assert.equal(readExportRetentionProfileHistory(mismatchedDeletion, now + 30).degraded, true);
  assert.throws(() => parseExportRetentionProfileHistoryQuery(new URLSearchParams('id=retention-1&limit=0')));
  assert.throws(() => parseExportRetentionProfileHistoryQuery(new URLSearchParams('id=retention-1&id=retention-2')));
});
