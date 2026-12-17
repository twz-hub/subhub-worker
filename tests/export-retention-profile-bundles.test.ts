import assert from 'node:assert/strict';
import test from 'node:test';
import { EXPORT_RETENTION_PROFILE_BUNDLE_LIMITS, EXPORT_RETENTION_PROFILE_BUNDLE_SCHEMA,
  EXPORT_RETENTION_PROFILE_BUNDLE_SCOPE, applyExportRetentionProfileImport, exportRetentionProfileBundle,
  inspectExportRetentionProfileBundle, parseExportRetentionProfileBundle, previewExportRetentionProfileImport } from '../src/export-retention-profile-bundles';
import { EXPORT_RETENTION_PROFILE_LIMITS, readExportRetentionProfiles, updateExportRetentionProfiles,
  type ExportRetentionProfileState } from '../src/export-retention-profiles';

const now = Date.parse('2026-12-18T01:08:00.000Z');

function create(state: unknown, name: string, policy: { maxAgeDays?: number; maxEntries?: number }, at = now) {
  const revision = (state as ExportRetentionProfileState | undefined)?.revision ?? 0;
  return updateExportRetentionProfiles(state, { action: 'create', expectedStateRevision: revision, name, policy }, at).state;
}

function bundle(profiles: Array<{ id: string; name: string; policy?: unknown; createdAt?: number; updatedAt?: number;
  spikeThreshold?: unknown }>) {
  return JSON.stringify({ schema: EXPORT_RETENTION_PROFILE_BUNDLE_SCHEMA, version: 1,
    scope: EXPORT_RETENTION_PROFILE_BUNDLE_SCOPE,
    profiles: profiles.map(profile => ({ id: profile.id, name: profile.name, policy: profile.policy ?? { maxEntries: 10 },
      createdAt: profile.createdAt ?? now - 1000, updatedAt: profile.updatedAt ?? now - 500,
      ...(profile.spikeThreshold === undefined ? {} : { spikeThreshold: profile.spikeThreshold }) })) });
}

test('multi-profile imports commit under one global revision and survive state validation', async () => {
  const input = bundle([{ id: 'retention-1', name: 'First' }, { id: 'retention-2', name: 'Second' }]);
  const preview = await previewExportRetentionProfileImport(undefined, { action: 'preview', confirmed: true,
    expectedStateRevision: 0, bundle: input, conflictStrategy: 'reject' }, now);
  assert.equal(preview.canApply, true);
  const imported = await applyExportRetentionProfileImport(undefined, { action: 'apply', confirmed: true,
    expectedStateRevision: 0, asOf: now, fingerprint: preview.fingerprint, bundle: input,
    conflictStrategy: 'reject' }, now);
  assert.equal(imported.state.revision, 1);
  assert.equal(imported.state.profiles.length, 2);
  assert.equal(readExportRetentionProfiles(imported.state, now).degraded, false);
  assert.deepEqual(imported.state.profiles.map(profile => profile.revision), [1, 1]);
});

test('bundle thresholds round-trip while legacy overwrites preserve local threshold settings', async () => {
  const threshold = { minimumRemovals: 3, minimumDelta: 2, increasePercent: 125 };
  const source = updateExportRetentionProfiles(undefined, { action: 'create', expectedStateRevision: 0,
    name: 'Configured', policy: { maxEntries: 10 }, spikeThreshold: threshold }, now).state;
  const portable = exportRetentionProfileBundle(source, now);
  assert.deepEqual(JSON.parse(portable.text).profiles[0].spikeThreshold, threshold);
  const roundTripPreview = await previewExportRetentionProfileImport(undefined, { action: 'preview', confirmed: true,
    expectedStateRevision: 0, bundle: portable.text, conflictStrategy: 'reject' }, now);
  const roundTrip = await applyExportRetentionProfileImport(undefined, { action: 'apply', confirmed: true,
    expectedStateRevision: 0, asOf: now, fingerprint: roundTripPreview.fingerprint, bundle: portable.text,
    conflictStrategy: 'reject' }, now);
  assert.deepEqual(roundTrip.state.profiles[0]?.spikeThreshold, threshold);
  assert.throws(() => parseExportRetentionProfileBundle(bundle([{ id: 'retention-1', name: 'Invalid threshold',
    spikeThreshold: { minimumRemovals: 513, minimumDelta: 1, increasePercent: 50 } }]), now), /记录无效/);
  const legacyInput = bundle([{ id: 'retention-1', name: 'Configured', policy: { maxEntries: 5 } }]);
  const target = updateExportRetentionProfiles(undefined, { action: 'create', expectedStateRevision: 0,
    name: 'Configured', policy: { maxEntries: 20 }, spikeThreshold: threshold }, now).state;
  const preview = await previewExportRetentionProfileImport(target, { action: 'preview', confirmed: true,
    expectedStateRevision: 1, bundle: legacyInput, conflictStrategy: 'overwrite' }, now);
  const applied = await applyExportRetentionProfileImport(target, { action: 'apply', confirmed: true,
    expectedStateRevision: 1, asOf: now, fingerprint: preview.fingerprint, bundle: legacyInput,
    conflictStrategy: 'overwrite' }, now);
  assert.deepEqual(applied.state.profiles[0]?.spikeThreshold, threshold);
});

test('bundle export is stable, bounded, and contains only the documented profile projection', () => {
  let state: unknown = create(undefined, 'Zeta', { maxEntries: 2 });
  state = create(state, 'Alpha', { maxAgeDays: 5 });
  const first = exportRetentionProfileBundle(state, now);
  const second = exportRetentionProfileBundle(state, now);
  assert.deepEqual(first, second);
  assert.equal(first.filename, 'subhub-export-retention-profiles.json');
  assert.match(first.contentType, /^application\/json/);
  assert.equal(first.profileCount, 2);
  assert.ok(new TextEncoder().encode(first.text).byteLength <= EXPORT_RETENTION_PROFILE_BUNDLE_LIMITS.bytes);
  const parsed = parseExportRetentionProfileBundle(first.text, now);
  assert.deepEqual(parsed.profiles.map(profile => profile.id), [...parsed.profiles.map(profile => profile.id)].sort());
  assert.deepEqual(parsed.profiles.map(profile => profile.name), ['Zeta', 'Alpha']);
  assert.deepEqual(Object.keys(parsed.profiles[0]!).sort(), ['createdAt', 'id', 'name', 'policy', 'updatedAt']);
  assert.doesNotMatch(first.text, /revision|nextId|password|secret|token|nodes|content/i);
});

test('bundle parser accepts JSON only and rejects malformed, oversized, unexpected, and invalid records', () => {
  assert.throws(() => parseExportRetentionProfileBundle({ version: 1 }, now), /正文无效/);
  assert.throws(() => parseExportRetentionProfileBundle('{', now), /JSON 无效/);
  assert.throws(() => parseExportRetentionProfileBundle(' '.repeat(EXPORT_RETENTION_PROFILE_BUNDLE_LIMITS.bytes + 1), now), /大小/);
  assert.throws(() => parseExportRetentionProfileBundle(JSON.stringify({ schema: EXPORT_RETENTION_PROFILE_BUNDLE_SCHEMA,
    version: 1, scope: EXPORT_RETENTION_PROFILE_BUNDLE_SCOPE, profiles: [], private: true }), now), /结构/);
  assert.throws(() => parseExportRetentionProfileBundle(bundle([
    { id: 'retention-1', name: 'Same' }, { id: 'retention-1', name: 'Other' },
  ]), now), /重复编号或名称/);
  assert.throws(() => parseExportRetentionProfileBundle(bundle([
    { id: 'retention-1', name: 'Ａlpha' }, { id: 'retention-2', name: 'alpha' },
  ]), now), /重复编号或名称/);
  assert.throws(() => parseExportRetentionProfileBundle(bundle([{ id: 'retention-1', name: 'Bad policy', policy: { maxEntries: 0, password: 'secret' } }]), now), /记录无效/);
  assert.throws(() => parseExportRetentionProfileBundle(bundle([{ id: 'retention-1', name: 'Future', createdAt: now + 1 }]), now), /记录无效/);
  const tooMany = Array.from({ length: EXPORT_RETENTION_PROFILE_LIMITS.profiles + 1 }, (_, index) => ({
    id: `retention-${(index + 1).toString(36)}`, name: `Profile ${index}`,
  }));
  assert.throws(() => parseExportRetentionProfileBundle(bundle(tooMany), now), /结构/);
});

test('preview and apply deterministically overwrite and add while preserving target identity and advancing revisions', async () => {
  let state: unknown = create(undefined, 'Keep', { maxEntries: 1 }, now - 2000);
  state = create(state, 'Other', { maxEntries: 3 }, now - 1000);
  const input = bundle([
    { id: 'retention-1', name: ' keep ', policy: { maxEntries: 2 } },
    { id: 'retention-3', name: 'Imported', policy: { maxAgeDays: 7 } },
  ]);
  const command = { action: 'preview', confirmed: true, expectedStateRevision: 2, bundle: input,
    conflictStrategy: 'overwrite' } as const;
  const preview = await previewExportRetentionProfileImport(state, command, now);
  assert.equal(preview.canApply, true);
  assert.deepEqual(preview.updatedIds, ['retention-1']);
  assert.deepEqual(preview.addedIds, ['retention-3']);
  assert.deepEqual(preview.conflictingIds, ['retention-1']);
  assert.deepEqual(preview.plannedImports.map(item => item.action), ['updated', 'added']);
  assert.equal(preview.fingerprint, (await previewExportRetentionProfileImport(state, command, now)).fingerprint);

  const original = structuredClone(state);
  const applied = await applyExportRetentionProfileImport(state, { ...command, action: 'apply', asOf: now,
    fingerprint: preview.fingerprint }, now);
  assert.equal(applied.changed, true);
  assert.equal(applied.state.revision, 3);
  assert.equal(applied.state.nextId, 4);
  assert.deepEqual(applied.state.profiles.map(profile => [profile.id, profile.name, profile.revision,
    profile.createdAt, profile.updatedAt, profile.policy]), [
    ['retention-1', 'keep', 2, now - 2000, now, { maxEntries: 2 }],
    ['retention-2', 'Other', 1, now - 1000, now - 1000, { maxEntries: 3 }],
    ['retention-3', 'Imported', 1, now - 1000, now - 500, { maxAgeDays: 7 }],
  ]);
  assert.deepEqual(state, original);
});

test('reject and skip conflicts never partially apply; skip-all reports a non-applicable plan', async () => {
  const state = create(undefined, 'Existing', { maxEntries: 1 });
  const input = bundle([
    { id: 'retention-1', name: 'Existing', policy: { maxEntries: 2 } },
    { id: 'retention-2', name: 'Fresh', policy: { maxEntries: 3 } },
  ]);
  const reject = { action: 'preview', confirmed: true, expectedStateRevision: 1, bundle: input,
    conflictStrategy: 'reject' } as const;
  const rejectPlan = await previewExportRetentionProfileImport(state, reject, now);
  assert.equal(rejectPlan.canApply, false);
  assert.ok(rejectPlan.issues.includes('conflicts_rejected'));
  assert.deepEqual(rejectPlan.addedIds, ['retention-2']);
  assert.deepEqual(rejectPlan.conflictingIds, ['retention-1']);
  await assert.rejects(applyExportRetentionProfileImport(state, { ...reject, action: 'apply', asOf: now,
    fingerprint: rejectPlan.fingerprint }, now), /不可应用/);
  assert.deepEqual(state, create(undefined, 'Existing', { maxEntries: 1 }));

  const skipInput = bundle([{ id: 'retention-1', name: 'Existing', policy: { maxEntries: 2 } }]);
  const skip = await previewExportRetentionProfileImport(state, { ...reject, bundle: skipInput, conflictStrategy: 'skip' }, now);
  assert.equal(skip.canApply, false);
  assert.deepEqual(skip.skippedIds, ['retention-1']);
  assert.ok(skip.issues.includes('no_changes'));
});

test('rename assigns deterministic fresh identity and an unambiguous bounded name', async () => {
  const state = create(undefined, 'Existing', { maxEntries: 1 });
  const input = bundle([{ id: 'retention-1', name: 'Existing', policy: { maxEntries: 2 } }]);
  const command = { action: 'preview', confirmed: true, expectedStateRevision: 1, bundle: input,
    conflictStrategy: 'rename' } as const;
  const first = await previewExportRetentionProfileImport(state, command, now);
  const second = await previewExportRetentionProfileImport(state, command, now);
  assert.equal(first.canApply, true);
  assert.deepEqual(first.renamedIds, ['retention-1']);
  assert.equal(first.plannedImports[0]?.targetId, 'retention-2');
  assert.equal(first.plannedImports[0]?.targetName, 'Existing (import 1)');
  assert.equal(first.fingerprint, second.fingerprint);
});

test('ambiguous id/name identity and stale state or fingerprint reject the whole import', async () => {
  let state: unknown = create(undefined, 'First', { maxEntries: 1 });
  state = create(state, 'Second', { maxEntries: 2 });
  const ambiguous = bundle([{ id: 'retention-1', name: 'Second' }]);
  await assert.rejects(previewExportRetentionProfileImport(state, { action: 'preview', confirmed: true,
    expectedStateRevision: 2, bundle: ambiguous, conflictStrategy: 'overwrite' }, now), /分别指向不同档案/);

  const validInput = bundle([{ id: 'retention-3', name: 'Third' }]);
  const previewCommand = { action: 'preview', confirmed: true, expectedStateRevision: 2,
    bundle: validInput, conflictStrategy: 'reject' } as const;
  const preview = await previewExportRetentionProfileImport(state, previewCommand, now);
  const snapshot = structuredClone(state);
  await assert.rejects(applyExportRetentionProfileImport(state, { ...previewCommand, action: 'apply', asOf: now,
    fingerprint: '0'.repeat(64) }, now), /预览已变更/);
  await assert.rejects(applyExportRetentionProfileImport(state, { ...previewCommand, action: 'apply', asOf: now,
    fingerprint: preview.fingerprint, expectedStateRevision: 1 }, now), /版本冲突/);
  assert.deepEqual(state, snapshot);
  await assert.rejects(previewExportRetentionProfileImport({ version: 1, damaged: true }, { ...previewCommand,
    expectedStateRevision: 0 }, now), /存储损坏/);
  await assert.rejects(previewExportRetentionProfileImport(state, { ...previewCommand, confirmed: false }, now), /命令无效/);
});

test('imports never reuse consumed profile ids and fail capacity checks without partial state', async () => {
  let state: unknown = create(undefined, 'Temporary', { maxEntries: 1 });
  state = create(state, 'Retained', { maxEntries: 2 });
  state = updateExportRetentionProfiles(state, { action: 'delete', expectedStateRevision: 2, expectedRevision: 1,
    id: 'retention-1', confirmed: true }, now + 1).state;
  const input = bundle([{ id: 'retention-1', name: 'Reimported' }]);
  const preview = await previewExportRetentionProfileImport(state, { action: 'preview', confirmed: true,
    expectedStateRevision: 3, bundle: input, conflictStrategy: 'reject' }, now + 2);
  assert.equal(preview.plannedImports[0]?.targetId, 'retention-3');

  let full: unknown;
  for (let index = 0; index < EXPORT_RETENTION_PROFILE_LIMITS.profiles; index++) {
    full = create(full, `Profile ${index}`, { maxEntries: index }, now - 1000 + index);
  }
  const before = structuredClone(full);
  const overflow = await previewExportRetentionProfileImport(full, { action: 'preview', confirmed: true,
    expectedStateRevision: EXPORT_RETENTION_PROFILE_LIMITS.profiles, bundle: bundle([{ id: 'retention-z', name: 'Overflow' }]),
    conflictStrategy: 'reject' }, now);
  assert.equal(overflow.canApply, false);
  assert.ok(overflow.issues.includes('profile_count_exceeded'));
  await assert.rejects(applyExportRetentionProfileImport(full, { action: 'apply', confirmed: true,
    expectedStateRevision: EXPORT_RETENTION_PROFILE_LIMITS.profiles, bundle: bundle([{ id: 'retention-z', name: 'Overflow' }]),
    conflictStrategy: 'reject', asOf: now, fingerprint: overflow.fingerprint }, now), /不可应用/);
  assert.deepEqual(full, before);
});

test('bundle integrity inspection reports a stable digest before and after strict parsing', async () => {
  const valid = bundle([{ id: 'retention-1', name: 'Integrity', policy: { maxEntries: 4 } }]);
  const report = await inspectExportRetentionProfileBundle(valid, now);
  assert.equal(report.integrity, 'verified');
  assert.equal(report.schema, EXPORT_RETENTION_PROFILE_BUNDLE_SCHEMA);
  assert.equal(report.version, 1);
  assert.equal(report.scope, EXPORT_RETENTION_PROFILE_BUNDLE_SCOPE);
  assert.equal(report.profileCount, 1);
  assert.equal(report.bytes, new TextEncoder().encode(valid).byteLength);
  assert.match(report.sha256 ?? '', /^[a-f0-9]{64}$/);
  assert.deepEqual(report.issues, []);
  assert.doesNotMatch(JSON.stringify(report), /password|secret|content/i);
});

test('bundle integrity inspection is fail-closed and still returns evidence for malformed JSON', async () => {
  const malformed = '{"schema":"subhub.export-retention-profile-bundle.v1",';
  const report = await inspectExportRetentionProfileBundle(malformed, now);
  assert.equal(report.integrity, 'invalid');
  assert.equal(report.profileCount, null);
  assert.ok(report.issues.includes('invalid_json'));
  assert.equal(report.bytes, new TextEncoder().encode(malformed).byteLength);
  assert.match(report.sha256 ?? '', /^[a-f0-9]{64}$/);
  const nonText = await inspectExportRetentionProfileBundle({ bundle: true }, now);
  assert.equal(nonText.integrity, 'invalid');
  assert.deepEqual(nonText.issues, ['input_not_string']);
  assert.equal(nonText.sha256, null);
});
