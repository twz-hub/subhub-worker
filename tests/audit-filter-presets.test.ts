import assert from 'node:assert/strict';
import test from 'node:test';
import { appendAuditLog } from '../src/audit-log';
import { applyAuditFilterPreset, AUDIT_FILTER_PRESET_LIMITS, filterAuditFilterPresets, parseAuditFilterPresetListQuery,
  parseAuditFilterPresetBundleExportQuery, parseAuditFilterPresetStatisticsQuery, readAuditFilterPresets,
  auditFilterPresetBundleDownload, auditFilterPresetStatistics, auditFilterPresetStatisticsDownload,
  exportAuditFilterPresetBundle, importAuditFilterPresetBundle, readAuditFilterPresetHistory,
  resolveAuditFilterPreset, restoreAuditFilterPresetRevision, updateAuditFilterPresets }
  from '../src/audit-filter-presets';

const now = Date.parse('2026-12-16T12:00:00.000Z');
const filters = { action: 'POST /api/nodes/import', actionPrefix: null, outcome: 'rejected', status: 422,
  statusClass: null, lookbackDays: 3 };
const create = (overrides: Record<string, unknown> = {}) => ({ action: 'create', expectedStateRevision: 0,
  id: 'failed-imports', name: 'Failed imports', filters, ...overrides });

function parseCsvRow(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const character = line[index];
    if (character === '"' && quoted && line[index + 1] === '"') {
      cell += '"';
      index++;
    } else if (character === '"') quoted = !quoted;
    else if (character === ',' && !quoted) {
      cells.push(cell);
      cell = '';
    } else cell += character;
  }
  cells.push(cell);
  return cells;
}

function parseCsvValue(value: string): unknown {
  if (value === '') return null;
  try { return JSON.parse(value); } catch { return value; }
}

test('missing preset state defaults empty and valid persisted state reads without degradation', () => {
  assert.deepEqual(readAuditFilterPresets(null, now), {
    state: { version: 2, revision: 0, presets: [], history: [], historyTruncatedBefore: null },
    degraded: false, migrated: false,
  });
  const created = updateAuditFilterPresets(null, create(), now)!;
  const read = readAuditFilterPresets(created.state, now);
  assert.equal(read.degraded, false);
  assert.equal(read.migrated, false);
  assert.equal(read.state.revision, 1);
  assert.deepEqual(resolveAuditFilterPreset(read.state, 'failed-imports', now), created.result.preset);
});

test('preset history migrates legacy state, retains revisions and returns newest revisions first', () => {
  const created = updateAuditFilterPresets(null, create(), now)!;
  const updated = updateAuditFilterPresets(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'failed-imports', name: 'Recent failed imports',
    filters: { outcome: 'failed', lookbackDays: 1 } }, now + 1)!;
  const history = readAuditFilterPresetHistory(updated.state, 'failed-imports', now + 1);
  assert.equal(history.stateRevision, 2);
  assert.equal(history.currentRevision, 2);
  assert.equal(history.partial, false);
  assert.deepEqual(history.history.map(entry => [entry.stateRevision, entry.action, entry.preset?.revision]), [
    [2, 'updated', 2], [1, 'created', 1],
  ]);

  const legacy = { version: 1, revision: created.state.revision, presets: created.state.presets };
  const migrated = readAuditFilterPresets(legacy, now + 1);
  assert.equal(migrated.degraded, false);
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.state.historyTruncatedBefore, 1);
  assert.deepEqual(migrated.state.history.map(entry => [entry.action, entry.stateRevision]), [['baseline', 1]]);
  assert.equal(readAuditFilterPresetHistory(legacy, 'failed-imports', now + 1).partial, true);
});

test('preset history restores an old revision with a new item revision and optimistic guards', () => {
  const created = updateAuditFilterPresets(null, create(), now)!;
  const updated = updateAuditFilterPresets(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'failed-imports', name: 'Recent failed imports',
    filters: { outcome: 'failed', lookbackDays: 1 } }, now + 1)!;
  const command = { action: 'restore', expectedStateRevision: 2, expectedRevision: 2,
    targetStateRevision: 1, id: 'failed-imports' };
  assert.throws(() => restoreAuditFilterPresetRevision(updated.state, { ...command,
    expectedStateRevision: 1 }, now + 2), /状态版本冲突/);
  assert.throws(() => restoreAuditFilterPresetRevision(updated.state, { ...command,
    expectedRevision: 1 }, now + 2), /版本冲突/);
  const restored = restoreAuditFilterPresetRevision(updated.state, command, now + 2);
  assert.equal(restored.state.revision, 3);
  assert.equal(restored.result.restoredFromStateRevision, 1);
  assert.deepEqual(restored.result.preset, { ...created.result.preset, revision: 3, updatedAt: now + 2 });
  const history = readAuditFilterPresetHistory(restored.state, 'failed-imports', now + 2);
  assert.deepEqual(history.history.map(entry => entry.action), ['restored', 'updated', 'created']);
});

test('deleted presets can be restored and evicted history cannot be restored', () => {
  const created = updateAuditFilterPresets(null, create(), now)!;
  const deleted = updateAuditFilterPresets(created.state, { action: 'delete', expectedStateRevision: 1,
    expectedRevision: 1, id: 'failed-imports' }, now + 1)!;
  const deletedHistory = readAuditFilterPresetHistory(deleted.state, 'failed-imports', now + 1);
  assert.equal(deletedHistory.currentRevision, null);
  assert.deepEqual(deletedHistory.history.map(entry => entry.action), ['deleted', 'created']);
  const restored = restoreAuditFilterPresetRevision(deleted.state, { action: 'restore', expectedStateRevision: 2,
    expectedRevision: null, targetStateRevision: 1, id: 'failed-imports' }, now + 2);
  assert.equal(restored.result.preset.revision, 2);
  assert.equal(restored.state.presets.length, 1);

  let state = created.state;
  for (let index = 0; index < AUDIT_FILTER_PRESET_LIMITS.historyEntries; index++) {
    const current = state.presets[0];
    state = updateAuditFilterPresets(state, { action: 'update', expectedStateRevision: state.revision,
      expectedRevision: current.revision, id: current.id, name: `Revision ${index}` }, now + index + 1)!.state;
  }
  const truncated = readAuditFilterPresetHistory(state, 'failed-imports', now + 300);
  assert.equal(truncated.partial, true);
  assert.equal(truncated.history.length, AUDIT_FILTER_PRESET_LIMITS.historyEntries);
  assert.throws(() => restoreAuditFilterPresetRevision(state, { action: 'restore',
    expectedStateRevision: state.revision, expectedRevision: state.presets[0].revision,
    targetStateRevision: 1, id: 'failed-imports' }, now + 300), /不存在或已淘汰/);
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
    expectedRevision: 1, id: 'missing' }, now + 3), null);
});

test('confirmed preset batch creation validates the complete set and commits one revision with per-preset history', () => {
  const initial = updateAuditFilterPresets(null, create(), now)!.state;
  const presets = [
    { id: 'new-alpha', name: 'New alpha', filters: { outcome: 'failed', lookbackDays: 2 } },
    { id: 'new-beta', name: 'New, "beta"', filters: { status: 503 } },
  ];
  const beforeFailure = structuredClone(initial);
  const base = { action: 'create-many', expectedStateRevision: initial.revision, confirmed: true };
  const invalidCommands = [
    { ...base, confirmed: false, presets },
    { ...base, presets: [presets[0], { ...presets[1], id: 'new-alpha' }] },
    { ...base, presets: [presets[0], { ...presets[1], id: 'failed-imports' }] },
    { ...base, presets: [presets[0], { ...presets[1], filters: { status: 99 } }] },
    { ...base, presets: [] },
    { ...base, presets: [{ ...presets[0], extra: true }] },
  ];
  const errors = [/无效/, /编号重复/, /编号已存在/, /无效/, /无效/, /无效/];
  invalidCommands.forEach((command, index) => {
    assert.throws(() => updateAuditFilterPresets(initial, command, now + 1), errors[index]);
    assert.deepEqual(initial, beforeFailure);
  });

  const created = updateAuditFilterPresets(initial, { ...base, presets }, now + 1)!;
  assert.equal(created.state.revision, initial.revision + 1);
  assert.deepEqual(created.result.created.map(preset => [preset.id, preset.revision, preset.createdAt]), [
    ['new-alpha', 1, now + 1], ['new-beta', 1, now + 1],
  ]);
  assert.deepEqual(created.state.history.slice(-2).map(entry => [entry.id, entry.stateRevision, entry.action]), [
    ['new-alpha', created.state.revision, 'created'], ['new-beta', created.state.revision, 'created'],
  ]);
  assert.deepEqual(readAuditFilterPresetHistory(created.state, 'new-beta', now + 1).history.map(entry => entry.action), ['created']);
  assert.throws(() => updateAuditFilterPresets(created.state, { ...base,
    expectedStateRevision: created.state.revision - 1, presets }, now + 2), /状态版本冲突/);

  const full = updateAuditFilterPresets(null, { action: 'create-many', expectedStateRevision: 0, confirmed: true,
    presets: Array.from({ length: AUDIT_FILTER_PRESET_LIMITS.presets }, (_value, index) => ({
      id: `preset-${index}`, name: `Preset ${index}`, filters: { statusClass: '5xx' },
    })) }, now)!;
  assert.equal(full.state.presets.length, AUDIT_FILTER_PRESET_LIMITS.presets);
  assert.throws(() => updateAuditFilterPresets(full.state, { action: 'create-many',
    expectedStateRevision: full.state.revision, confirmed: true,
    presets: [{ id: 'overflow', name: 'Overflow', filters: { outcome: 'failed' } }] }, now + 1), /数量已达上限/);
});

test('confirmed batch deletion preflights every revision and commits one history revision', () => {
  let state = updateAuditFilterPresets(null, create(), now)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: state.revision,
    id: 'recent-errors', name: 'Recent errors', filters: { outcome: 'failed', lookbackDays: 1 } }, now + 1)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: state.revision,
    id: 'server-errors', name: 'Server errors', filters: { statusClass: '5xx' } }, now + 2)!.state;

  const deleted = updateAuditFilterPresets(state, { action: 'delete-many', expectedStateRevision: state.revision,
    confirmed: true, presets: [{ id: 'server-errors', expectedRevision: 1 },
      { id: 'failed-imports', expectedRevision: 1 }] }, now + 3)!;

  assert.equal(deleted.state.revision, state.revision + 1);
  assert.deepEqual(deleted.state.presets.map(preset => preset.id), ['recent-errors']);
  assert.deepEqual(deleted.result.deleted.map(preset => preset.id), ['server-errors', 'failed-imports']);
  assert.deepEqual(deleted.state.history.slice(-2).map(entry => [entry.id, entry.stateRevision, entry.action, entry.preset]), [
    ['server-errors', deleted.state.revision, 'deleted', null],
    ['failed-imports', deleted.state.revision, 'deleted', null],
  ]);
  assert.equal(readAuditFilterPresetHistory(deleted.state, 'server-errors', now + 3).currentRevision, null);
});

test('batch deletion rejects invalid, duplicate, missing and stale targets without partial changes', () => {
  let state = updateAuditFilterPresets(null, create(), now)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: state.revision,
    id: 'recent-errors', name: 'Recent errors', filters: { outcome: 'failed', lookbackDays: 1 } }, now + 1)!.state;
  const before = structuredClone(state);
  const base = { action: 'delete-many', expectedStateRevision: state.revision, confirmed: true };
  const commands = [
    { ...base, presets: [{ id: 'failed-imports', expectedRevision: 1 }, { id: 'failed-imports', expectedRevision: 1 }] },
    { ...base, presets: [{ id: 'failed-imports', expectedRevision: 1 }, { id: 'missing', expectedRevision: 1 }] },
    { ...base, presets: [{ id: 'failed-imports', expectedRevision: 1 }, { id: 'recent-errors', expectedRevision: 2 }] },
    { ...base, confirmed: false, presets: [{ id: 'failed-imports', expectedRevision: 1 }] },
    { ...base, presets: [] },
    { ...base, presets: Array.from({ length: AUDIT_FILTER_PRESET_LIMITS.presets + 1 }, (_value, index) => ({
      id: `preset-${index}`, expectedRevision: 1,
    })) },
  ];
  const errors = [/无效/, /编号不存在/, /版本冲突/, /无效/, /无效/, /无效/];
  commands.forEach((command, index) => {
    assert.throws(() => updateAuditFilterPresets(state, command, now + 2), errors[index]);
    assert.deepEqual(state, before);
  });
});

test('confirmed batch updates preflight every preset and commit one auditable state revision', () => {
  let state = updateAuditFilterPresets(null, create(), now)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: state.revision,
    id: 'recent-errors', name: 'Recent errors', filters: { outcome: 'failed', lookbackDays: 1 } }, now + 1)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: state.revision,
    id: 'server-errors', name: 'Server errors', filters: { statusClass: '5xx' } }, now + 2)!.state;

  const changed = updateAuditFilterPresets(state, { action: 'update-many', expectedStateRevision: state.revision,
    confirmed: true, presets: [
      { id: 'server-errors', expectedRevision: 1, name: 'Critical server errors', filters: { status: 503 } },
      { id: 'failed-imports', expectedRevision: 1, filters: { outcome: 'failed', lookbackDays: 1 } },
    ] }, now + 3)!;

  assert.equal(changed.state.revision, state.revision + 1);
  assert.deepEqual(changed.state.presets.map(preset => [preset.id, preset.revision, preset.name]), [
    ['failed-imports', 2, 'Failed imports'],
    ['recent-errors', 1, 'Recent errors'],
    ['server-errors', 2, 'Critical server errors'],
  ]);
  assert.deepEqual(changed.result.updated.map(preset => [preset.id, preset.revision]), [
    ['server-errors', 2], ['failed-imports', 2],
  ]);
  assert.deepEqual(changed.state.history.slice(-2).map(entry => [entry.id, entry.stateRevision, entry.action,
    entry.preset?.revision, entry.preset?.updatedAt]), [
    ['server-errors', changed.state.revision, 'updated', 2, now + 3],
    ['failed-imports', changed.state.revision, 'updated', 2, now + 3],
  ]);
  assert.deepEqual(readAuditFilterPresetHistory(changed.state, 'server-errors', now + 3).history
    .map(entry => [entry.action, entry.preset?.revision]), [['updated', 2], ['created', 1]]);
});

test('batch updates reject duplicate, missing, stale, invalid, unconfirmed and no-op targets atomically', () => {
  let state = updateAuditFilterPresets(null, create(), now)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: state.revision,
    id: 'recent-errors', name: 'Recent errors', filters: { outcome: 'failed', lookbackDays: 1 } }, now + 1)!.state;
  const before = structuredClone(state);
  const base = { action: 'update-many', expectedStateRevision: state.revision, confirmed: true };
  const commands = [
    { ...base, presets: [{ id: 'failed-imports', expectedRevision: 1, name: 'New import name' },
      { id: 'failed-imports', expectedRevision: 1, name: 'Another name' }] },
    { ...base, presets: [{ id: 'failed-imports', expectedRevision: 1, name: 'New import name' },
      { id: 'missing', expectedRevision: 1, name: 'Missing' }] },
    { ...base, presets: [{ id: 'failed-imports', expectedRevision: 1, name: 'New import name' },
      { id: 'recent-errors', expectedRevision: 2, name: 'Stale' }] },
    { ...base, presets: [{ id: 'failed-imports', expectedRevision: 1, name: 'Failed imports' }] },
    { ...base, presets: [{ id: 'failed-imports', expectedRevision: 1, extra: true }] },
    { ...base, confirmed: false, presets: [{ id: 'failed-imports', expectedRevision: 1, name: 'New name' }] },
    { ...base, presets: [] },
    { ...base, presets: Array.from({ length: AUDIT_FILTER_PRESET_LIMITS.presets + 1 }, (_value, index) => ({
      id: `preset-${index}`, expectedRevision: 1, name: `Preset ${index}`,
    })) },
  ];
  const errors = [/无效/, /编号不存在/, /版本冲突/, /没有任何变更/, /无效/, /无效/, /无效/, /无效/];
  commands.forEach((command, index) => {
    assert.throws(() => updateAuditFilterPresets(state, command, now + 2), errors[index]);
    assert.deepEqual(state, before);
  });
  assert.throws(() => updateAuditFilterPresets(state, { ...base, expectedStateRevision: state.revision - 1,
    presets: [{ id: 'failed-imports', expectedRevision: 1, name: 'New name' }] }, now + 2), /状态版本冲突/);
  assert.deepEqual(state, before);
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
    create({ filters: { actionPrefix: 'POST /api/private' } }),
    create({ filters: { action: 'POST /api/nodes/import', actionPrefix: 'POST /api/settings' } }),
    create({ filters: { status: 422, statusClass: '5xx' } }),
    create({ filters: { lookbackDays: 0 } }),
    create({ filters: { lookbackDays: AUDIT_FILTER_PRESET_LIMITS.lookbackDays + 1 } }),
    create({ filters: { action: null, actionPrefix: null, outcome: null, status: null, statusClass: null, lookbackDays: null } }),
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

test('preset application leaves matching explicit filters alone and rejects conflicting selectors', () => {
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

test('action prefixes and status classes persist, apply, filter, export and count retained audit evidence', () => {
  const configured = updateAuditFilterPresets(null, create({ id: 'node-rejections', name: 'Node rejections',
    filters: { actionPrefix: 'POST /api/nodes/', outcome: 'rejected', statusClass: '4xx', lookbackDays: 3 } }), now)!;
  assert.deepEqual(configured.result.preset.filters, { action: null, actionPrefix: 'POST /api/nodes/', outcome: 'rejected',
    status: null, statusClass: '4xx', lookbackDays: 3 });
  const applied = applyAuditFilterPreset(new URL('https://panel.invalid/api/audit?presetId=node-rejections&actionPrefix=POST%20%2Fapi%2F'),
    configured.state, now);
  assert.equal(applied.searchParams.get('actionPrefix'), 'POST /api/nodes/');
  assert.equal(applied.searchParams.get('statusClass'), '4xx');
  assert.throws(() => applyAuditFilterPreset(new URL('https://panel.invalid/api/audit?presetId=node-rejections&statusClass=5xx'),
    configured.state, now), /显式筛选冲突/);

  const query = parseAuditFilterPresetListQuery(new URLSearchParams('actionPrefix=POST%20%2Fapi%2Fnodes%2F&statusClass=4xx'));
  assert.deepEqual(query, { q: null, requires: null, excludes: null, action: null, actionPrefix: 'POST /api/nodes/', outcome: null, status: null,
    statusClass: '4xx', lookbackDays: null });
  assert.deepEqual(filterAuditFilterPresets(configured.state, query, now).state.presets.map(item => item.id), ['node-rejections']);
  assert.equal(filterAuditFilterPresets(configured.state, parseAuditFilterPresetListQuery(
    new URLSearchParams('actionPrefix=POST%20%2Fapi%2Fsettings')), now).state.presets.length, 0);

  let audit = appendAuditLog(null, { action: 'POST /api/nodes/import', status: 422 }, now - 1_000);
  audit = appendAuditLog(audit, { action: 'POST /api/nodes/delete', status: 500 }, now - 500);
  audit = appendAuditLog(audit, { action: 'POST /api/settings', status: 422 }, now - 250);
  const report = auditFilterPresetStatistics(configured.state, audit, now);
  assert.equal(report.statistics[0].matchingEntries, 1);
  assert.deepEqual(report.statistics[0].byStatus, [{ status: 422, count: 1 }]);

  const bundle = JSON.parse(auditFilterPresetBundleDownload(configured.state,
    parseAuditFilterPresetBundleExportQuery(new URLSearchParams('actionPrefix=POST%20%2Fapi%2Fnodes%2F&statusClass=4xx')), now).text);
  assert.equal(bundle.presets[0].filters.actionPrefix, 'POST /api/nodes/');
  assert.equal(bundle.presets[0].filters.statusClass, '4xx');
  assert.throws(() => parseAuditFilterPresetListQuery(new URLSearchParams('actionPrefix=POST%20%2Fapi%2Fprivate')),
    /查询参数无效/);
  assert.throws(() => parseAuditFilterPresetListQuery(new URLSearchParams(
    'actionPrefix=POST%20%2Fapi%2Fnodes&actionPrefix=POST%20%2Fapi%2Fnodes')), /查询参数无效/);
});

test('legacy v1 filters normalize new optional criteria without losing revisions', () => {
  const created = updateAuditFilterPresets(null, create(), now)!;
  const legacyState = structuredClone(created.state);
  for (const preset of legacyState.presets) {
    const { actionPrefix: _actionPrefix, statusClass: _statusClass, ...legacyFilters } = preset.filters;
    preset.filters = legacyFilters as typeof preset.filters;
  }
  for (const historyEntry of legacyState.history) {
    if (!historyEntry.preset) continue;
    const { actionPrefix: _actionPrefix, statusClass: _statusClass, ...legacyFilters } = historyEntry.preset.filters;
    historyEntry.preset.filters = legacyFilters as typeof historyEntry.preset.filters;
  }
  const read = readAuditFilterPresets(legacyState, now);
  assert.equal(read.degraded, false);
  assert.equal(read.state.revision, created.state.revision);
  assert.deepEqual(read.state.presets[0].filters, filters);
});

test('multiple presets intersect exact filters and choose the narrowest relative window', () => {
  let state = updateAuditFilterPresets(null, create(), now)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: 1, id: 'recent-rejections',
    name: 'Recent rejections', filters: { outcome: 'rejected', lookbackDays: 1 } }, now + 1)!.state;
  const input = new URL('https://panel.invalid/api/audit?presetId=failed-imports&presetId=recent-rejections&status=422&limit=10');
  const applied = applyAuditFilterPreset(input, state, now + 2);
  assert.equal(input.searchParams.getAll('presetId').length, 2);
  assert.deepEqual([...applied.searchParams.entries()].sort(), [
    ['action', 'POST /api/nodes/import'], ['limit', '10'], ['outcome', 'rejected'], ['since',
      new Date(now + 2 - 86_400_000).toISOString()], ['status', '422'],
  ]);
  const conflicting = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: 2, id: 'other-action',
    name: 'Other action', filters: { action: 'POST /api/settings' } }, now + 2)!.state;
  assert.throws(() => applyAuditFilterPreset(new URL('https://panel.invalid/api/audit?presetId=failed-imports&presetId=other-action'),
    conflicting, now + 2), /显式筛选冲突/);
  const tooMany = new URL('https://panel.invalid/api/audit');
  for (let index = 0; index <= AUDIT_FILTER_PRESET_LIMITS.presets; index++) {
    tooMany.searchParams.append('presetId', `preset-${index}`);
  }
  assert.throws(() => applyAuditFilterPreset(tooMany, conflicting, now), /查询无效/);
});

test('preset application intersects collection selectors with exact preset constraints', () => {
  const state = updateAuditFilterPresets(null, create({ filters: {
    action: 'POST /api/settings', outcome: 'success', status: 200,
  } }), now)!.state;
  const query = new URL('https://panel.invalid/api/audit?presetId=failed-imports&actions=POST%20%2Fapi%2Fsettings,POST%20%2Fapi%2Frestore&outcomes=success,rejected&statuses=200,403');
  const applied = applyAuditFilterPreset(query, state, now);
  assert.deepEqual([...applied.searchParams.entries()].sort(), [
    ['action', 'POST /api/settings'], ['outcome', 'success'], ['status', '200'],
  ]);
  assert.throws(() => applyAuditFilterPreset(new URL('https://panel.invalid/api/audit?presetId=failed-imports&actions=POST%20%2Fapi%2Frestore'),
    state, now), /筛选预设与显式筛选冲突/);
  assert.throws(() => applyAuditFilterPreset(new URL('https://panel.invalid/api/audit?presetId=failed-imports&action=POST%20%2Fapi%2Fsettings&actions=POST%20%2Fapi%2Fsettings'),
    state, now), /查询无效/);
});

test('preset listing applies strict text and exact filter criteria without mutating persisted state', () => {
  let state = updateAuditFilterPresets(null, create(), now)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: 1, id: 'server-errors',
    name: 'Server errors', filters: { status: 503 } }, now + 1)!.state;
  const query = parseAuditFilterPresetListQuery(new URLSearchParams('q=errors&status=503'));
  assert.deepEqual(query, { q: 'errors', requires: null, excludes: null, action: null, actionPrefix: null, outcome: null, status: 503,
    statusClass: null, lookbackDays: null });
  const result = filterAuditFilterPresets(state, query, now + 2);
  assert.equal(result.degraded, false);
  assert.deepEqual(result.state.presets.map(preset => preset.id), ['server-errors']);
  assert.equal(result.state.revision, 2);
  assert.equal(state.presets.length, 2);
  const byAction = filterAuditFilterPresets(state, parseAuditFilterPresetListQuery(
    new URLSearchParams('action=POST%20%2Fapi%2Fnodes%2Fimport&outcome=rejected&lookbackDays=3')), now + 2);
  assert.deepEqual(byAction.state.presets.map(preset => preset.id), ['failed-imports']);
  for (const value of ['status=200&status=200', 'q=%20errors', 'q=', 'unknown=1', 'lookbackDays=8',
    'action=POST%20%2Fapi%2Flogin']) {
    assert.throws(() => parseAuditFilterPresetListQuery(new URLSearchParams(value)), /查询参数无效/);
  }
  assert.throws(() => filterAuditFilterPresets(state, { ...query, status: 600 }, now), /查询参数无效/);
});

test('preset list dimension filters select configured facets and reject contradictory requests', () => {
  let state = updateAuditFilterPresets(null, create(), now)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: 1, id: 'server-errors',
    name: 'Server errors', filters: { statusClass: '5xx' } }, now + 1)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: 2, id: 'all-errors',
    name: 'All errors', filters: { outcome: 'failed', lookbackDays: 2 } }, now + 2)!.state;

  const requires = parseAuditFilterPresetListQuery(new URLSearchParams('requires=action,status'));
  assert.deepEqual(requires.requires, ['action', 'status']);
  assert.deepEqual(filterAuditFilterPresets(state, requires, now + 3).state.presets.map(preset => preset.id), ['failed-imports']);
  const excludes = parseAuditFilterPresetListQuery(new URLSearchParams('requires=outcome&excludes=action,status'));
  assert.deepEqual(filterAuditFilterPresets(state, excludes, now + 3).state.presets.map(preset => preset.id), ['all-errors']);
  const noWindow = filterAuditFilterPresets(state, parseAuditFilterPresetListQuery(
    new URLSearchParams('excludes=window')), now + 3);
  assert.deepEqual(noWindow.state.presets.map(preset => preset.id), ['server-errors']);
  for (const value of ['requires=', 'requires=action,action', 'requires=action&excludes=action',
    'requires=unknown', 'excludes=action&excludes=status']) {
    assert.throws(() => parseAuditFilterPresetListQuery(new URLSearchParams(value)), /维度无效|查询参数无效/);
  }
  assert.throws(() => filterAuditFilterPresets(state, { ...requires, excludes: ['action'] }, now), /查询参数无效/);
});

test('preset statistics derive outcome, status and latest match from retained audit entries', () => {
  const state = updateAuditFilterPresets(null, create(), now)!.state;
  let audit = appendAuditLog(null, { action: 'POST /api/nodes/import', status: 422 }, now - 3 * 86_400_000 - 1);
  audit = appendAuditLog(audit, { action: 'POST /api/nodes/import', status: 422 }, now - 1_000);
  audit = appendAuditLog(audit, { action: 'POST /api/settings', status: 200 }, now - 500);
  const report = auditFilterPresetStatistics(state, audit, now);
  assert.equal(report.scope, 'audit_filter_preset_statistics');
  assert.equal(report.auditRetainedEntries, 3);
  assert.deepEqual(report.statistics, [{ id: 'failed-imports', name: 'Failed imports', revision: 1, matchingEntries: 1,
    window: { from: new Date(now - 3 * 86_400_000).toISOString(), through: new Date(now).toISOString() },
    byOutcome: { success: 0, rejected: 1, failed: 0 }, byStatus: [{ status: 422, count: 1 }],
    lastMatch: { id: 2, at: new Date(now - 1_000).toISOString(), action: 'POST /api/nodes/import', status: 422,
      outcome: 'rejected' } }]);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|password|server/);
});

test('preset statistics support bounded filters and deterministic CSV export', () => {
  let state = updateAuditFilterPresets(null, create(), now)!.state;
  const formulaName = '=HYPERLINK("https://example.invalid")';
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: 1, id: 'server-errors', name: formulaName, filters: { status: 503 } }, now + 1)!.state;
  let audit = appendAuditLog(null, { action: 'POST /api/nodes/import', status: 422 }, now - 1000);
  audit = appendAuditLog(audit, { action: 'POST /api/settings', status: 503 }, now - 500);
  const query = parseAuditFilterPresetStatisticsQuery(new URLSearchParams('q=server&minMatchingEntries=1&statusClass=5xx'));
  assert.deepEqual(query, { presetIds: null, requires: null, excludes: null, q: 'server', minMatchingEntries: 1, minSuccessEntries: null,
    minRejectedEntries: null, minFailedEntries: null, outcome: null, statusClass: '5xx',
    since: null, until: null, compare: null, format: 'json' });
  const report = auditFilterPresetStatistics(state, audit, now + 1, query);
  assert.equal(report.matchedPresets, 1);
  assert.deepEqual(report.statistics.map(item => item.id), ['server-errors']);
  const csv = auditFilterPresetStatisticsDownload(state, audit, { ...query, format: 'csv' }, now + 1);
  assert.match(csv.text, /^\uFEFF"record_type","generated_at","scope"/);
  assert.match(csv.text, /"server-errors"/);
  assert.ok(csv.text.includes(`"'${formulaName.replaceAll('"', '""')}"`));
  for (const value of ['q=', 'minMatchingEntries=1000', 'outcome=unknown', 'statusClass=6xx', 'format=xml',
    'minSuccessEntries=1000', 'minRejectedEntries=-1', 'minFailedEntries=1.5', 'minFailedEntries=01',
    'minSuccessEntries=0&minSuccessEntries=1',
    'since=bad', 'until=2026-12-17T00%3A00%3A00.000Z',
    'since=2026-12-15T12%3A00%3A00.000Z&until=2026-12-15T11%3A00%3A00.000Z', 'q=errors&q=server']) {
    assert.throws(() => parseAuditFilterPresetStatisticsQuery(new URLSearchParams(value), now), /查询参数无效/);
  }
  assert.throws(() => parseAuditFilterPresetStatisticsQuery(new URLSearchParams('compare=previous')),
    /查询参数无效/);
  assert.throws(() => parseAuditFilterPresetStatisticsQuery(new URLSearchParams(
    'since=2026-12-15T00%3A00%3A00.000Z&until=2026-12-16T00%3A00%3A00.000Z&compare=other')),
  /查询参数无效/);
  assert.throws(() => parseAuditFilterPresetStatisticsQuery(new URLSearchParams(
    'since=2026-12-08T00%3A00%3A00.000Z&until=2026-12-16T00%3A00%3A00.000Z&compare=previous')),
  /对比窗口不能超过七天/);
});

test('preset statistics filter by bounded per-outcome minimums in every output format', () => {
  const current = Date.now() - 1000;
  const allActions = { action: 'POST /api/nodes/import', actionPrefix: null, outcome: null, status: null,
    statusClass: null, lookbackDays: null };
  let state = updateAuditFilterPresets(null, create({ id: 'all-actions', name: 'All actions', filters: allActions }), current)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: 1, id: 'rejected-only',
    name: 'Rejected only', filters: { ...allActions, outcome: 'rejected' } }, current)!.state;
  let audit = appendAuditLog(null, { action: 'POST /api/nodes/import', status: 200 }, current - 4000);
  audit = appendAuditLog(audit, { action: 'POST /api/nodes/import', status: 422 }, current - 3000);
  audit = appendAuditLog(audit, { action: 'POST /api/nodes/import', status: 422 }, current - 2000);
  audit = appendAuditLog(audit, { action: 'POST /api/nodes/import', status: 500 }, current - 1000);
  const query = parseAuditFilterPresetStatisticsQuery(new URLSearchParams(
    'minSuccessEntries=1&minRejectedEntries=2&minFailedEntries=1&minMatchingEntries=4'));
  assert.deepEqual(query, { presetIds: null, requires: null, excludes: null, q: null, minMatchingEntries: 4, minSuccessEntries: 1, minRejectedEntries: 2,
    minFailedEntries: 1, outcome: null, statusClass: null, since: null, until: null, compare: null, format: 'json' });

  const report = auditFilterPresetStatistics(state, audit, current, query);
  assert.equal(report.matchedPresets, 1);
  assert.deepEqual(report.statistics.map(item => item.id), ['all-actions']);
  assert.deepEqual(report.statistics[0].byOutcome, { success: 1, rejected: 2, failed: 1 });
  assert.deepEqual(report.filters, { presetIds: null, requires: null, excludes: null, q: null, minMatchingEntries: 4, minSuccessEntries: 1, minRejectedEntries: 2,
    minFailedEntries: 1, outcome: null, statusClass: null, since: null, until: null, compare: null });
  assert.equal(auditFilterPresetStatistics(state, audit, current, { ...query, minRejectedEntries: 3 }).matchedPresets, 0);
  assert.equal(auditFilterPresetStatistics(state, audit, current, { ...query, minFailedEntries: 0 }).matchedPresets, 1);
  assert.throws(() => auditFilterPresetStatistics(state, audit, current,
    { ...query, minFailedEntries: 1000 }), /查询参数无效/);
  assert.throws(() => auditFilterPresetStatistics(state, audit, current,
    { ...query, minSuccessEntries: '1' as never }), /查询参数无效/);
  assert.throws(() => auditFilterPresetStatistics(state, audit, current,
    { ...query, unrecognized: 1 } as never), /查询参数无效/);

  const json = JSON.parse(auditFilterPresetStatisticsDownload(state, audit, { ...query, format: 'json' }, current).text);
  assert.deepEqual(json.statistics, report.statistics);
  const ndjson = auditFilterPresetStatisticsDownload(state, audit, { ...query, format: 'ndjson' }, current).text
    .trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ndjson[0].filters, report.filters);
  assert.deepEqual(ndjson.slice(1).map(line => line.id), ['all-actions']);
  const csv = auditFilterPresetStatisticsDownload(state, audit, { ...query, format: 'csv' }, current).text;
  assert.match(csv, /minSuccessEntries/);
  assert.match(csv, /all-actions/);
  assert.doesNotMatch(csv, /rejected-only/);
  const empty = auditFilterPresetStatistics(state, audit, current,
    parseAuditFilterPresetStatisticsQuery(new URLSearchParams('minSuccessEntries=999')));
  assert.equal(empty.matchedPresets, 0);
});

test('preset statistics filter by exact status frequency in every output format', () => {
  const allStatuses = { action: null, actionPrefix: null, outcome: null, status: null, statusClass: null, lookbackDays: 7 };
  let state = updateAuditFilterPresets(null, create({ id: 'all-actions', name: 'All actions', filters: allStatuses }), now)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: state.revision,
    id: 'server-errors', name: 'Server errors', filters: { ...allStatuses, statusClass: '5xx' } }, now)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: state.revision,
    id: 'bad-gateway', name: 'Bad gateway', filters: { ...allStatuses, status: 502 } }, now)!.state;
  let audit = appendAuditLog(null, { action: 'POST /api/settings', status: 503 }, now - 5);
  audit = appendAuditLog(audit, { action: 'POST /api/settings', status: 503 }, now - 4);
  audit = appendAuditLog(audit, { action: 'POST /api/settings', status: 503 }, now - 3);
  audit = appendAuditLog(audit, { action: 'POST /api/settings', status: 500 }, now - 2);
  audit = appendAuditLog(audit, { action: 'POST /api/settings', status: 200 }, now - 1);

  const query = parseAuditFilterPresetStatisticsQuery(new URLSearchParams('status=503&minStatusEntries=3'));
  const report = auditFilterPresetStatistics(state, audit, now, query);
  assert.deepEqual(report.statistics.map(item => item.id), ['all-actions', 'server-errors']);
  assert.deepEqual(report.statistics[0].byStatus, [{ status: 200, count: 1 }, { status: 500, count: 1 }, { status: 503, count: 3 }]);
  assert.deepEqual(report.filters, { presetIds: null, requires: null, excludes: null, q: null, minMatchingEntries: null,
    minSuccessEntries: null, minRejectedEntries: null, minFailedEntries: null, outcome: null, statusClass: null,
    since: null, until: null, status: 503, minStatusEntries: 3, compare: null });
  assert.equal(auditFilterPresetStatistics(state, audit, now,
    parseAuditFilterPresetStatisticsQuery(new URLSearchParams('status=503'))).matchedPresets, 2);

  for (const format of ['json', 'ndjson', 'csv'] as const) {
    const download = auditFilterPresetStatisticsDownload(state, audit, { ...query, format }, now);
    if (format === 'json') assert.deepEqual(JSON.parse(download.text).filters, report.filters);
    if (format === 'ndjson') assert.deepEqual(JSON.parse(download.text.trimEnd().split('\n')[0]).filters, report.filters);
    if (format === 'csv') assert.match(download.text, /minStatusEntries/);
  }
  for (const value of ['minStatusEntries=2', 'status=503&minStatusEntries=0', 'status=503&minStatusEntries=201',
    'status=503&statusClass=4xx', 'status=503&status=503', 'status=600']) {
    assert.throws(() => parseAuditFilterPresetStatisticsQuery(new URLSearchParams(value)), /查询参数无效/);
  }
  assert.throws(() => auditFilterPresetStatistics(state, audit, now, { ...query, minStatusEntries: 201 }), /查询参数无效/);
});

test('preset statistics intersect exact IDs and configured dimensions in every export format', () => {
  const allFilters = { action: 'POST /api/nodes/import', actionPrefix: null, outcome: 'failed', status: 500,
    statusClass: '5xx', lookbackDays: 2 };
  let state = updateAuditFilterPresets(null, create({ id: 'all-filters', name: 'All filters', filters: allFilters }), now)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: state.revision,
    id: 'status-only', name: 'Status only', filters: { statusClass: '5xx' } }, now + 1)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: state.revision,
    id: 'window-only', name: 'Window only', filters: { lookbackDays: 2 } }, now + 2)!.state;
  const audit = appendAuditLog(null, { action: 'POST /api/nodes/import', status: 500 }, now - 1000);
  const query = parseAuditFilterPresetStatisticsQuery(new URLSearchParams(
    'presetId=status-only&presetId=window-only&requires=status&excludes=window'));
  const report = auditFilterPresetStatistics(state, audit, now + 3, query);
  assert.deepEqual(report.statistics.map(item => item.id), ['status-only']);
  assert.deepEqual(report.filters, { presetIds: ['status-only', 'window-only'], requires: ['status'], excludes: ['window'],
    q: null, minMatchingEntries: null, minSuccessEntries: null, minRejectedEntries: null, minFailedEntries: null,
    outcome: null, statusClass: null, since: null, until: null, compare: null });
  for (const format of ['json', 'ndjson', 'csv'] as const) {
    const download = auditFilterPresetStatisticsDownload(state, audit, { ...query, format }, now + 3);
    if (format === 'json') assert.deepEqual(JSON.parse(download.text).statistics.map((item: { id: string }) => item.id), ['status-only']);
    if (format === 'ndjson') assert.deepEqual(download.text.trimEnd().split('\n').slice(1).map(line => JSON.parse(line).id), ['status-only']);
    if (format === 'csv') {
      assert.match(download.text, /status-only/);
      assert.equal(download.text.split('\r\n').filter(line => line.startsWith('"statistic",')).length, 1);
    }
  }
  for (const value of ['presetId=status-only&presetId=status-only', 'presetId=bad%2Fid',
    'requires=', 'requires=status&excludes=status', 'requires=unknown', 'excludes=window&excludes=outcome']) {
    assert.throws(() => parseAuditFilterPresetStatisticsQuery(new URLSearchParams(value)), /查询参数无效|维度无效/);
  }
  const missingQuery = parseAuditFilterPresetStatisticsQuery(new URLSearchParams('presetId=missing'));
  assert.equal(auditFilterPresetStatistics(state, audit, now + 3, missingQuery).matchedPresets, 0);
});

test('preset statistics constrain retained matches to inclusive UTC instants and export the evaluated window', () => {
  const state = updateAuditFilterPresets(null, create({ filters: { ...filters, lookbackDays: null } }), now)!.state;
  const audit = { version: 1, sequence: 5, entries: [now - 5 * 86_400_000, now - 3, now - 2, now - 1, now].map((at, index) => ({
    id: index + 1, at: new Date(at).toISOString(), actor: 'admin', action: 'POST /api/nodes/import', status: 422,
    outcome: 'rejected',
  })) };
  const query = parseAuditFilterPresetStatisticsQuery(new URLSearchParams(
    `since=${encodeURIComponent(new Date(now - 2).toISOString())}&until=${encodeURIComponent(new Date(now).toISOString())}`), now);
  const report = auditFilterPresetStatistics(state, audit, now, query);
  assert.equal(report.statistics[0].matchingEntries, 3);
  assert.deepEqual(report.statistics[0].window, { from: new Date(now - 2).toISOString(), through: new Date(now).toISOString() });
  assert.equal(report.filters.since, new Date(now - 2).toISOString());
  const ndjson = auditFilterPresetStatisticsDownload(state, audit, { ...query, format: 'ndjson' }, now);
  const lines = ndjson.text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.map(line => line.type), ['metadata', 'statistic']);
  assert.equal(lines[1].matchingEntries, 3);
  assert.equal(lines[1].window.through, new Date(now).toISOString());
  const csv = auditFilterPresetStatisticsDownload(state, audit, { ...query, format: 'csv' }, now);
  const rows = csv.text.slice(1).trimEnd().split('\r\n').map(row => row.match(/"(?:[^"]|"")*"/g)?.length);
  assert.deepEqual(rows, [22, 22, 22]);
  const boundaryQuery = { ...query, since: new Date(now - 3).toISOString(), until: new Date(now - 3).toISOString() };
  assert.equal(auditFilterPresetStatistics(state, audit, now, boundaryQuery)
    .statistics[0].matchingEntries, 1);
  const recentState = updateAuditFilterPresets(null, create(), now)!.state;
  const wideQuery = parseAuditFilterPresetStatisticsQuery(new URLSearchParams(
    `since=${encodeURIComponent(new Date(now - 5 * 86_400_000).toISOString())}&until=${encodeURIComponent(new Date(now).toISOString())}`), now);
  const recentReport = auditFilterPresetStatistics(recentState, audit, now, wideQuery);
  assert.equal(recentReport.statistics[0].matchingEntries, 4);
  assert.deepEqual(recentReport.statistics[0].window, {
    from: new Date(now - 3 * 86_400_000).toISOString(), through: new Date(now).toISOString(),
  });
});

test('preset statistics compare adjacent equal UTC windows with consistent outcome deltas', () => {
  const duration = 86_400_000;
  const currentFrom = now - 3 * duration;
  const currentThrough = currentFrom + duration;
  const previousFrom = currentFrom - (duration + 1);
  const state = updateAuditFilterPresets(null, create({ filters: { action: 'POST /api/nodes/import', actionPrefix: null,
    outcome: null, status: null, statusClass: null, lookbackDays: null } }), now)!.state;
  let audit = appendAuditLog(null, { action: 'POST /api/nodes/import', status: 200 }, previousFrom);
  audit = appendAuditLog(audit, { action: 'POST /api/nodes/import', status: 422 }, previousFrom + 1);
  audit = appendAuditLog(audit, { action: 'POST /api/nodes/import', status: 422 }, currentFrom);
  audit = appendAuditLog(audit, { action: 'POST /api/nodes/import', status: 500 }, currentThrough);
  const query = parseAuditFilterPresetStatisticsQuery(new URLSearchParams(
    `since=${encodeURIComponent(new Date(currentFrom).toISOString())}&until=${encodeURIComponent(new Date(currentThrough).toISOString())}&compare=previous`), now);
  const report = auditFilterPresetStatistics(state, audit, now, query);
  const comparison = report.statistics[0].comparison;
  assert.equal(comparison.complete, true);
  assert.deepEqual(comparison.current, { matchingEntries: 2, byOutcome: { success: 0, rejected: 1, failed: 1 } });
  assert.deepEqual(comparison.previous, { matchingEntries: 2, byOutcome: { success: 1, rejected: 1, failed: 0 } });
  assert.deepEqual(comparison.delta, { matchingEntries: 0, byOutcome: { success: -1, rejected: 0, failed: 1 } });
  assert.deepEqual(comparison.previousWindow, { from: new Date(previousFrom).toISOString(),
    through: new Date(currentFrom - 1).toISOString() });

  const json = JSON.parse(auditFilterPresetStatisticsDownload(state, audit, { ...query, format: 'json' }, now).text);
  assert.deepEqual(json.statistics[0].comparison, comparison);
  const ndjson = auditFilterPresetStatisticsDownload(state, audit, { ...query, format: 'ndjson' }, now).text
    .trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(ndjson[0].filters.compare, 'previous');
  assert.deepEqual(ndjson[1].comparison, comparison);
  const csv = auditFilterPresetStatisticsDownload(state, audit, { ...query, format: 'csv' }, now).text;
  assert.match(csv.split('\r\n')[0], /"comparison"/);
  assert.match(csv, /""method"":""previous_window"",""complete"":true/);
});

test('preset statistics withhold deltas when either comparison window is incomplete', () => {
  const currentFrom = now - 6 * 86_400_000;
  const state = updateAuditFilterPresets(null, create({ filters: { action: 'POST /api/nodes/import', actionPrefix: null,
    outcome: null, status: null, statusClass: null, lookbackDays: null } }), now)!.state;
  const audit = appendAuditLog(null, { action: 'POST /api/nodes/import', status: 422 }, currentFrom);
  const query = parseAuditFilterPresetStatisticsQuery(new URLSearchParams(
    `since=${encodeURIComponent(new Date(currentFrom).toISOString())}&until=${encodeURIComponent(new Date(currentFrom + 86_400_000).toISOString())}&compare=previous`), now);
  const report = auditFilterPresetStatistics(state, audit, now, query);
  assert.equal(report.statistics[0].comparison.complete, false);
  assert.equal(report.statistics[0].comparison.reason, 'outside_retention');
  assert.equal(report.statistics[0].comparison.delta, null);
  assert.equal(Object.hasOwn(report.statistics[0].comparison, 'previous'), false);

  const gapAudit = { version: 1, sequence: 3, entries: [
    { id: 1, at: new Date(now - 2_500).toISOString(), actor: 'admin', action: 'POST /api/nodes/import', status: 422,
      outcome: 'rejected' },
    { id: 3, at: new Date(now - 1_500).toISOString(), actor: 'admin', action: 'POST /api/nodes/import', status: 422,
      outcome: 'rejected' },
  ] };
  const gapQuery = parseAuditFilterPresetStatisticsQuery(new URLSearchParams(
    `since=${encodeURIComponent(new Date(now - 2_000).toISOString())}&until=${encodeURIComponent(new Date(now - 1_000).toISOString())}&compare=previous`), now);
  const gapReport = auditFilterPresetStatistics(state, gapAudit, now, gapQuery);
  assert.equal(gapReport.statistics[0].comparison.complete, false);
  assert.equal(gapReport.statistics[0].comparison.reason, 'sequence_gap');
  assert.equal(gapReport.statistics[0].comparison.delta, null);

  const saturatedEntries = Array.from({ length: 200 }, (_value, index) => ({ id: index + 51,
    at: new Date(now - 2_000 + index).toISOString(), actor: 'admin' as const,
    action: 'POST /api/nodes/import', status: 422, outcome: 'rejected' as const }));
  const saturated = auditFilterPresetStatistics(state, { version: 1, sequence: 250, entries: saturatedEntries }, now,
    parseAuditFilterPresetStatisticsQuery(new URLSearchParams(
      `since=${encodeURIComponent(new Date(now - 2_500).toISOString())}&until=${encodeURIComponent(new Date(now - 2_000).toISOString())}&compare=previous`), now));
  assert.equal(saturated.statistics[0].comparison.reason, 'audit_capacity');
  assert.equal(saturated.statistics[0].comparison.delta, null);
});

test('preset statistics evaluate recent complete UTC outcome-rate trends and serialize them consistently', () => {
  const utcToday = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const state = updateAuditFilterPresets(null, create({ filters: { action: 'POST /api/nodes/import', actionPrefix: null,
    outcome: 'failed', status: null, statusClass: null, lookbackDays: null } }), now)!.state;
  let audit: ReturnType<typeof appendAuditLog> = null as never;
  for (const [dayOffset, statuses] of [[3, [200, 200]], [2, [500, 200]], [1, [500, 500]]] as const) {
    for (const [index, status] of statuses.entries()) {
      audit = appendAuditLog(audit, { action: 'POST /api/nodes/import', status }, utcToday - dayOffset * 86_400_000 + index * 60_000);
    }
  }
  const query = parseAuditFilterPresetStatisticsQuery(new URLSearchParams(
    'trendDays=3&trendOutcome=failed&trendDirection=rising&trendThresholdPercentagePoints=20'), now);
  assert.deepEqual(query, { presetIds: null, requires: null, excludes: null, q: null, minMatchingEntries: null,
    minSuccessEntries: null, minRejectedEntries: null, minFailedEntries: null, outcome: null, statusClass: null,
    since: null, until: null, compare: null, trendDays: 3, trendOutcome: 'failed', trendDirection: 'rising',
    trendThresholdPercentagePoints: 20, format: 'json' });
  const report = auditFilterPresetStatistics(state, audit, now, query);
  assert.equal(report.matchedPresets, 1);
  const statistic = report.statistics[0];
  assert.equal(statistic.matchingEntries, 3);
  assert.deepEqual(statistic.dailyTrend.series.map(({ day, sampleEntries, outcomeEntries, ratePercentage, partial }) =>
    [day, sampleEntries, outcomeEntries, ratePercentage, partial]), [
    ['2026-12-13', 2, 0, 0, false], ['2026-12-14', 2, 1, 50, false], ['2026-12-15', 2, 2, 100, false],
  ]);
  assert.deepEqual({ direction: statistic.dailyTrend.direction, complete: statistic.dailyTrend.complete,
    baselineDay: statistic.dailyTrend.baselineDay, comparisonDay: statistic.dailyTrend.comparisonDay,
    baselineRatePercentage: statistic.dailyTrend.baselineRatePercentage,
    comparisonRatePercentage: statistic.dailyTrend.comparisonRatePercentage,
    deltaPercentagePoints: statistic.dailyTrend.deltaPercentagePoints }, {
    direction: 'rising', complete: true, baselineDay: '2026-12-13', comparisonDay: '2026-12-15',
    baselineRatePercentage: 0, comparisonRatePercentage: 100, deltaPercentagePoints: 100,
  });

  const selectedStable = auditFilterPresetStatistics(state, audit, now,
    { ...query, trendDirection: 'stable' });
  assert.equal(selectedStable.matchedPresets, 0);
  for (const format of ['json', 'ndjson', 'csv'] as const) {
    const download = auditFilterPresetStatisticsDownload(state, audit, { ...query, format }, now);
    if (format === 'json') assert.deepEqual(JSON.parse(download.text).statistics[0].dailyTrend, statistic.dailyTrend);
    if (format === 'ndjson') {
      const rows = download.text.trimEnd().split('\n').map(line => JSON.parse(line));
      assert.deepEqual(rows[0].filters, report.filters);
      assert.deepEqual(rows[1].dailyTrend, statistic.dailyTrend);
    }
    if (format === 'csv') {
      const [headerLine, metadataLine, statisticLine] = download.text.slice(1).trimEnd().split('\r\n');
      const header = parseCsvRow(headerLine);
      const metadata = parseCsvRow(metadataLine).map(parseCsvValue);
      const row = parseCsvRow(statisticLine).map(parseCsvValue);
      assert.equal((metadata[header.indexOf('filters')] as { trendDays: number }).trendDays, 3);
      assert.deepEqual(row[header.indexOf('daily_trend')], statistic.dailyTrend);
    }
  }

  for (const value of ['trendDays=0', 'trendDays=8', 'trendOutcome=unknown', 'trendDirection=up',
    'trendThresholdPercentagePoints=101', 'trendDays=2&trendDays=3']) {
    assert.throws(() => parseAuditFilterPresetStatisticsQuery(new URLSearchParams(value), now), /查询参数无效/);
  }
});

test('preset trend completeness follows the active one- and three-day audit TTL', () => {
  const presetState = updateAuditFilterPresets(null, create({ filters: { action: 'POST /api/nodes/import', actionPrefix: null,
    outcome: null, status: null, statusClass: null, lookbackDays: null } }), now)!.state;
  const query = parseAuditFilterPresetStatisticsQuery(new URLSearchParams('trendDays=3'));
  const oneDay = auditFilterPresetStatistics(presetState, { version: 1, sequence: 0, entries: [] }, now, query, 86_400_000);
  assert.equal(oneDay.statistics[0].dailyTrend.direction, 'unknown');
  assert.ok(oneDay.statistics[0].dailyTrend.series.every(dayBucket => dayBucket.reason === 'outside_retention'));

  const threeDay = auditFilterPresetStatistics(presetState, { version: 1, sequence: 0, entries: [] }, now, query, 3 * 86_400_000);
  assert.equal(threeDay.statistics[0].dailyTrend.direction, 'unknown');
  assert.equal(threeDay.statistics[0].dailyTrend.series[0].reason, 'outside_retention');
  assert.equal(threeDay.statistics[0].dailyTrend.series[1].partial, false);
});

test('preset trend direction fails closed on sequence gaps, malformed evidence and empty samples', () => {
  const utcToday = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const state = updateAuditFilterPresets(null, create({ filters: { action: 'POST /api/nodes/import', actionPrefix: null,
    outcome: null, status: null, statusClass: null, lookbackDays: null } }), now)!.state;
  const query = parseAuditFilterPresetStatisticsQuery(new URLSearchParams('trendDays=3&trendDirection=unknown'), now);
  const entry = (id: number, at: number, status = 500) => ({ id, at: new Date(at).toISOString(), actor: 'admin',
    action: 'POST /api/nodes/import', status, outcome: status < 400 ? 'success' : status < 500 ? 'rejected' : 'failed' });
  const gap = { version: 1, sequence: 3, entries: [
    entry(1, utcToday - 3 * 86_400_000 + 1000), entry(3, utcToday - 2 * 86_400_000 + 1000),
  ] };
  const gapReport = auditFilterPresetStatistics(state, gap, now, query);
  assert.equal(gapReport.statistics[0].dailyTrend.direction, 'unknown');
  assert.equal(gapReport.statistics[0].dailyTrend.complete, false);
  assert.equal(gapReport.statistics[0].dailyTrend.reason, 'insufficient_complete_days');
  assert.equal(gapReport.statistics[0].dailyTrend.series[1].partial, true);
  assert.equal(gapReport.statistics[0].dailyTrend.series[1].reason, 'sequence_gap');

  const malformed = { version: 1, sequence: 2, entries: [entry(1, utcToday - 3 * 86_400_000 + 1000),
    { ...entry(2, utcToday - 86_400_000 + 1000), actor: 'secret' }] };
  const malformedReport = auditFilterPresetStatistics(state, malformed, now, query);
  assert.equal(malformedReport.statistics[0].dailyTrend.direction, 'unknown');
  assert.ok(malformedReport.statistics[0].dailyTrend.series.every(period => period.reason === 'malformed_history'));
  assert.equal(JSON.stringify(malformedReport).includes('secret'), false);

  const empty = { version: 1, sequence: 0, entries: [] };
  const emptyReport = auditFilterPresetStatistics(state, empty, now,
    parseAuditFilterPresetStatisticsQuery(new URLSearchParams('trendDays=2'), now));
  assert.equal(emptyReport.statistics[0].dailyTrend.reason, 'no_samples');
  assert.equal(emptyReport.statistics[0].dailyTrend.direction, 'unknown');
  assert.equal(emptyReport.statistics[0].dailyTrend.series.every(period => period.partial), false);
});

test('preset bundles export only portable filters and never source revisions or timestamps', () => {
  const state = updateAuditFilterPresets(null, create(), now)!.state;
  const bundle = exportAuditFilterPresetBundle(state, now);
  assert.deepEqual(bundle, { version: 1, presets: [{ id: 'failed-imports', name: 'Failed imports', filters }] });
  assert.notEqual(bundle.presets[0].filters, state.presets[0].filters);
  assert.equal(Object.hasOwn(bundle.presets[0], 'revision'), false);
  assert.equal(Object.hasOwn(bundle.presets[0], 'createdAt'), false);
  assert.equal(Object.hasOwn(bundle.presets[0], 'updatedAt'), false);
  assert.throws(() => exportAuditFilterPresetBundle({ version: 1, revision: 0, presets: [{}] }, now), /损坏/);
});

test('preset bundle export selects requested presets and emits stable CSV without local metadata', () => {
  let state = updateAuditFilterPresets(null, create(), now)!.state;
  state = updateAuditFilterPresets(state, { action: 'create', expectedStateRevision: 1, id: 'unicode-errors',
    name: 'Errors, "reviewed"', filters: { action: 'POST /api/settings', status: 503 } }, now + 1)!.state;
  const query = parseAuditFilterPresetBundleExportQuery(new URLSearchParams('id=unicode-errors&format=csv'));
  assert.deepEqual(query, { ids: ['unicode-errors'], q: null, requires: null, excludes: null, action: null, actionPrefix: null, outcome: null, status: null,
    statusClass: null, lookbackDays: null, format: 'csv' });
  const csv = auditFilterPresetBundleDownload(state, query, now + 1);
  assert.match(csv.text, /^\uFEFF"preset_id","preset_name","action","action_prefix","outcome","status","status_class","lookback_days"\r\n/);
  assert.match(csv.text, /"unicode-errors","Errors, ""reviewed""","POST \/api\/settings","","","503","",""/);
  assert.doesNotMatch(csv.text, /failed-imports|createdAt|revision/);
  const selectedJson = auditFilterPresetBundleDownload(state,
    parseAuditFilterPresetBundleExportQuery(new URLSearchParams('id=unicode-errors')), now + 1);
  assert.deepEqual(JSON.parse(selectedJson.text), { version: 1, presets: [{ id: 'unicode-errors', name: 'Errors, "reviewed"',
    filters: { action: 'POST /api/settings', actionPrefix: null, outcome: null, status: 503, statusClass: null,
      lookbackDays: null } }] });
  assert.deepEqual(JSON.parse(auditFilterPresetBundleDownload(state,
    parseAuditFilterPresetBundleExportQuery(new URLSearchParams('q=reviewed&status=503')), now + 1).text).presets
    .map((preset: { id: string }) => preset.id), ['unicode-errors']);
  assert.throws(() => auditFilterPresetBundleDownload(state, { ids: ['missing'], q: null, requires: null, excludes: null,
    action: null, actionPrefix: null,
    outcome: null, status: null, statusClass: null, lookbackDays: null, format: 'json' }, now + 1), /编号不存在/);
  for (const value of ['id=', 'id=failed-imports&id=failed-imports', 'format=ndjson', 'format=csv&format=json',
    'id=%20failed-imports', 'q=errors&q=reviewed', 'status=99', 'lookbackDays=8', 'action=POST%20%2Fapi%2Fprivate']) {
    assert.throws(() => parseAuditFilterPresetBundleExportQuery(new URLSearchParams(value)), /查询参数无效/);
  }
});

test('preset bundle CSV prefixes formula-like user names as text', () => {
  const state = updateAuditFilterPresets(null, create({ id: 'formula', name: '=1+1' }), now)!.state;
  const query = parseAuditFilterPresetBundleExportQuery(new URLSearchParams('id=formula&format=csv'));
  const csv = auditFilterPresetBundleDownload(state, query, now).text;
  assert.ok(csv.includes("\"'=1+1\""));
});

test('bundle merge imports atomically with local revisions and timestamps', () => {
  const initial = updateAuditFilterPresets(null, create(), now)!.state;
  const bundle = { version: 1, presets: [
    { id: 'service-errors', name: 'Service errors', filters: { action: 'POST /api/settings', status: 503 } },
    { id: 'failed-syncs', name: 'Failed syncs', filters: { action: 'POST /api/subs/sync', outcome: 'failed' } },
  ] };
  const importedAt = now + 60_000;
  const result = importAuditFilterPresetBundle(initial, { mode: 'merge', expectedStateRevision: 1, bundle }, importedAt);
  assert.equal(result.state.revision, 2);
  assert.deepEqual(result.result, { action: 'import', mode: 'merge', imported: 2 });
  assert.deepEqual(result.state.presets.map(preset => preset.id), ['failed-imports', 'service-errors', 'failed-syncs']);
  assert.deepEqual(result.state.presets.slice(1).map(({ revision, createdAt, updatedAt }) => ({ revision, createdAt, updatedAt })), [
    { revision: 1, createdAt: importedAt, updatedAt: importedAt },
    { revision: 1, createdAt: importedAt, updatedAt: importedAt },
  ]);
});

test('bundle merge rejects stale revisions, ID conflicts and excess count without changing input', () => {
  const initial = updateAuditFilterPresets(null, create(), now)!.state;
  const snapshot = structuredClone(initial);
  const conflict = { version: 1, presets: [{ id: 'failed-imports', name: 'Overwrite attempt', filters: { status: 500 } }] };
  assert.throws(() => importAuditFilterPresetBundle(initial, { mode: 'merge', expectedStateRevision: 0, bundle: conflict }, now), /版本冲突/);
  assert.throws(() => importAuditFilterPresetBundle(initial, { mode: 'merge', expectedStateRevision: 1, bundle: conflict }, now), /编号冲突/);
  assert.deepEqual(initial, snapshot);

  let full = updateAuditFilterPresets(null, create(), now)!.state;
  for (let index = 1; index < AUDIT_FILTER_PRESET_LIMITS.presets; index++) {
    const change = updateAuditFilterPresets(full, { action: 'create', expectedStateRevision: full.revision,
      id: `preset-${index}`, name: `Preset ${index}`, filters: { outcome: 'failed' } }, now + index);
    full = change!.state;
  }
  const extra = { version: 1, presets: [{ id: 'one-more', name: 'One more', filters: { status: 500 } }] };
  assert.throws(() => importAuditFilterPresetBundle(full, { mode: 'merge', expectedStateRevision: full.revision,
    bundle: extra }, now + 100), /数量已达上限/);
  assert.equal(full.presets.length, AUDIT_FILTER_PRESET_LIMITS.presets);
});

test('bundle validation rejects unknown versions, extra data, invalid filters, duplicates and oversized payloads', () => {
  const empty = null;
  const invalidBundles = [
    { version: 2, presets: [] },
    { version: 1, presets: [], exportedAt: now },
    { version: 1, presets: [{ id: 'one', name: 'One', filters: { status: 500 }, revision: 9 }] },
    { version: 1, presets: [{ id: 'one', name: 'One', filters: { status: 500, token: 'secret' } }] },
    { version: 1, presets: [{ id: 'one', name: 'One', filters: { status: 500 } },
      { id: 'one', name: 'Duplicate', filters: { outcome: 'failed' } }] },
    { version: 1, presets: [{ id: 'one', name: 'x'.repeat(AUDIT_FILTER_PRESET_LIMITS.nameLength + 1), filters: { status: 500 } }] },
    { version: 1, presets: Array.from({ length: AUDIT_FILTER_PRESET_LIMITS.presets + 1 }, (_, index) =>
      ({ id: `preset-${index}`, name: `Preset ${index}`, filters: { status: 500 } })) },
    { version: 1, presets: [{ id: 'one', name: 'x'.repeat(AUDIT_FILTER_PRESET_LIMITS.bundleBytes), filters: { status: 500 } }] },
  ];
  for (const bundle of invalidBundles) {
    assert.throws(() => importAuditFilterPresetBundle(empty, { mode: 'merge', expectedStateRevision: 0, bundle }, now), /导入包无效/);
  }
  assert.throws(() => importAuditFilterPresetBundle(empty, { mode: 'merge', expectedStateRevision: 0,
    bundle: { version: 1, presets: [] }, extra: true }, now), /请求无效/);
});

test('explicit replace atomically normalizes imported metadata and can intentionally clear the collection', () => {
  const initial = updateAuditFilterPresets(null, create(), now)!.state;
  const replacement = { version: 1, presets: [{ id: 'new-default', name: 'New default', filters: { lookbackDays: 1 } }] };
  const replacedAt = now + 5_000;
  const replaced = importAuditFilterPresetBundle(initial, { mode: 'replace', expectedStateRevision: 1,
    bundle: replacement }, replacedAt);
  assert.deepEqual(replaced.result, { action: 'import', mode: 'replace', imported: 1 });
  assert.deepEqual(replaced.state.presets, [{ id: 'new-default', name: 'New default', filters: {
    action: null, actionPrefix: null, outcome: null, status: null, statusClass: null, lookbackDays: 1,
  }, revision: 1, createdAt: replacedAt, updatedAt: replacedAt }]);

  const cleared = importAuditFilterPresetBundle(replaced.state, { mode: 'replace', expectedStateRevision: 2,
    bundle: { version: 1, presets: [] } }, replacedAt + 1);
  assert.equal(cleared.state.revision, 3);
  assert.deepEqual(cleared.state.presets, []);
  assert.throws(() => importAuditFilterPresetBundle(initial, { mode: 'replace', bundle: replacement }, now), /状态版本无效/);
  assert.throws(() => importAuditFilterPresetBundle(initial, { mode: 'replace', expectedStateRevision: 1,
    bundle: { version: 1, presets: [{ id: 'new-default', name: 'New default', filters: { status: 500 },
      revision: 99, createdAt: 1, updatedAt: 2 }] } }, now), /导入包无效/);
});

test('invalid bundle rows never partially import and degraded or exhausted states stay untouched', () => {
  const state = updateAuditFilterPresets(null, create(), now)!.state;
  const snapshot = structuredClone(state);
  const bundle = { version: 1, presets: [
    { id: 'valid-first', name: 'Valid first', filters: { outcome: 'failed' } },
    { id: 'invalid-last', name: 'Invalid last', filters: { action: 'POST /internal/unknown' } },
  ] };
  for (const mode of ['merge', 'replace']) {
    assert.throws(() => importAuditFilterPresetBundle(state, { mode, expectedStateRevision: 1, bundle }, now), /导入包无效/);
  }
  assert.deepEqual(state, snapshot);
  assert.throws(() => importAuditFilterPresetBundle({ version: 9, revision: 1, presets: [] }, {
    mode: 'replace', expectedStateRevision: 1, bundle: { version: 1, presets: [] },
  }, now), /存储损坏/);
  assert.throws(() => importAuditFilterPresetBundle({ version: 1, revision: Number.MAX_SAFE_INTEGER, presets: [] }, {
    mode: 'merge', expectedStateRevision: Number.MAX_SAFE_INTEGER, bundle: { version: 1, presets: [] },
  }, now), /版本已达上限/);
});

test('empty merge and unchanged replacement reject rather than silently rotating revisions', () => {
  const state = updateAuditFilterPresets(null, create(), now)!.state;
  assert.throws(() => importAuditFilterPresetBundle(state, { mode: 'merge', expectedStateRevision: 1,
    bundle: { version: 1, presets: [] } }, now), /没有任何变更/);
  assert.throws(() => importAuditFilterPresetBundle(state, { mode: 'replace', expectedStateRevision: 1,
    bundle: exportAuditFilterPresetBundle(state, now) }, now), /没有任何变更/);
});
