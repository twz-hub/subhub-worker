import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAuditFilterPreset, AUDIT_FILTER_PRESET_LIMITS, readAuditFilterPresets,
  resolveAuditFilterPreset, updateAuditFilterPresets } from '../src/audit-filter-presets';

const now = Date.parse('2026-12-16T12:00:00.000Z');
const filters = { action: 'POST /api/nodes/import', outcome: 'rejected', status: 422, lookbackDays: 3 };
const create = (overrides: Record<string, unknown> = {}) => ({ action: 'create', expectedStateRevision: 0,
  id: 'failed-imports', name: 'Failed imports', filters, ...overrides });

test('missing preset state defaults empty and valid persisted state reads without degradation', () => {
  assert.deepEqual(readAuditFilterPresets(null, now), {
    state: { version: 1, revision: 0, presets: [] }, degraded: false, migrated: false,
  });
  const created = updateAuditFilterPresets(null, create(), now)!;
  const read = readAuditFilterPresets(created.state, now);
  assert.equal(read.degraded, false);
  assert.equal(read.migrated, false);
  assert.equal(read.state.revision, 1);
  assert.deepEqual(resolveAuditFilterPreset(read.state, 'failed-imports', now), created.result.preset);
});

test('create, update and delete use global and preset revisions and preserve creation time', () => {
  const created = updateAuditFilterPresets(null, create(), now)!;
  const updated = updateAuditFilterPresets(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'failed-imports', name: 'Recent failed imports',
    filters: { action: 'POST /api/nodes/import', outcome: 'failed', lookbackDays: 1 } }, now + 1)!;
  assert.equal(updated.state.revision, 2);
  assert.equal(updated.result.preset.revision, 2);
  assert.equal(updated.result.preset.createdAt, now);
  assert.equal(updated.result.preset.updatedAt, now + 1);
  assert.equal(updated.result.preset.filters.status, null);

  const deleted = updateAuditFilterPresets(updated.state, { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 2, id: 'failed-imports' }, now + 2)!;
  assert.equal(deleted.state.revision, 3);
  assert.deepEqual(deleted.state.presets, []);
  assert.equal(updateAuditFilterPresets(deleted.state, { action: 'delete', expectedStateRevision: 3,
    expectedRevision: 1, id: 'missing' }, now), null);
});

test('stale global or item revisions and no-op updates reject without changing state', () => {
  const created = updateAuditFilterPresets(null, create(), now)!.state;
  assert.throws(() => updateAuditFilterPresets(created, { action: 'create', expectedStateRevision: 0,
    id: 'another', name: 'Another', filters }, now), /状态版本冲突/);
  assert.throws(() => updateAuditFilterPresets(created, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 4, id: 'failed-imports', name: 'New name' }, now), /预设版本冲突/);
  assert.throws(() => updateAuditFilterPresets(created, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'failed-imports', name: 'Failed imports' }, now), /没有任何变更/);
  assert.deepEqual(created.presets[0].name, 'Failed imports');
});

test('preset fields and commands are exact, bounded and only accept audited actions', () => {
  for (const command of [
    create({ extra: true }),
    create({ id: 'bad/id' }),
    create({ name: ' padded ' }),
    create({ filters: { action: 'POST /internal/secret' } }),
    create({ filters: { outcome: 'unknown' } }),
    create({ filters: { status: 99 } }),
    create({ filters: { status: 600 } }),
    create({ filters: { status: 200.5 } }),
    create({ filters: { lookbackDays: 0 } }),
    create({ filters: { lookbackDays: AUDIT_FILTER_PRESET_LIMITS.lookbackDays + 1 } }),
    create({ filters: { action: null, outcome: null, status: null, lookbackDays: null } }),
    create({ filters: { action: 'POST /api/settings', secret: 'never' } }),
  ]) assert.throws(() => updateAuditFilterPresets(null, command, now), /无效/);
  const state = updateAuditFilterPresets(null, create(), now)!.state;
  assert.throws(() => updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: 1,
    id: 'failed-imports', name: 'Duplicate', filters }, now), /编号已存在/);
});

test('corrupt or future state is readable as degraded but cannot be overwritten', () => {
  const corrupt = { version: 1, revision: 4, presets: [{ ...updateAuditFilterPresets(null, create(), now)!.result.preset,
    privateValue: 'must-not-persist' }] };
  const read = readAuditFilterPresets(corrupt, now);
  assert.equal(read.degraded, true);
  assert.deepEqual(read.state.presets, []);
  assert.throws(() => updateAuditFilterPresets(corrupt, create(), now), /存储损坏/);
  assert.equal(readAuditFilterPresets({ version: 9, revision: 1, presets: [] }, now).degraded, true);
});

test('preset application resolves relative windows on a cloned URL and preserves query inputs', () => {
  const state = updateAuditFilterPresets(null, create(), now)!.state;
  const input = new URL('https://panel.invalid/api/audit?presetId=failed-imports&limit=10');
  const applied = applyAuditFilterPreset(input, state, now);
  assert.notEqual(applied, input);
  assert.equal(input.search, '?presetId=failed-imports&limit=10');
  assert.equal(applied.searchParams.has('presetId'), false);
  assert.equal(applied.searchParams.get('limit'), '10');
  assert.equal(applied.searchParams.get('action'), filters.action);
  assert.equal(applied.searchParams.get('outcome'), filters.outcome);
  assert.equal(applied.searchParams.get('status'), String(filters.status));
  assert.equal(applied.searchParams.get('since'), new Date(now - 3 * 86_400_000).toISOString());
});

test('preset application leaves matching explicit filters alone and rejects conflicting or repeated selectors', () => {
  const state = updateAuditFilterPresets(null, create(), now)!.state;
  const same = applyAuditFilterPreset(new URL('https://panel.invalid/api/audit?presetId=failed-imports&status=422'), state, now);
  assert.equal(same.searchParams.get('status'), '422');
  assert.throws(() => applyAuditFilterPreset(new URL('https://panel.invalid/api/audit?presetId=failed-imports&status=500'), state, now),
    /显式筛选冲突/);
  assert.throws(() => applyAuditFilterPreset(new URL('https://panel.invalid/api/audit?presetId=failed-imports&since=2026-12-15T00%3A00%3A00.000Z'), state, now),
    /显式筛选冲突/);
  assert.throws(() => applyAuditFilterPreset(new URL('https://panel.invalid/api/audit?presetId=failed-imports&presetId=failed-imports'), state, now),
    /查询无效/);
  assert.throws(() => applyAuditFilterPreset(new URL('https://panel.invalid/api/audit?presetId=absent'), state, now), /不存在/);
});
