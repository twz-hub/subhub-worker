import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateExportValidationRule, findExportValidationRule, readExportValidationRules,
  updateExportValidationRules } from '../src/export-validation-rules';
import type { ExportValidationResult } from '../src/export-validation';

const now = Date.parse('2026-12-15T12:00:00.000Z');
const create = (overrides: Record<string, unknown> = {}) => ({ action: 'create', id: 'strict-clash', name: 'Strict Clash',
  formats: ['clash'], requireExpected: true, maxNodes: 3, rejectLossy: true, rejectDuplicates: false, ...overrides });
const result = (overrides: Partial<ExportValidationResult> = {}): ExportValidationResult => ({ version: 1,
  scope: 'export_text_validation', format: 'clash', parsedKind: 'clash', valid: true, bytes: 16, nodeCount: 2,
  expectedCount: 2, matchedCount: 2, missingCount: 0, unexpectedCount: 0, duplicateConnectionCount: 0,
  compatibility: { lossless: 2, partial: 0, unsupported: 0, issueCodes: [] }, issues: [], ...overrides });

test('creates bounded named rules and tracks global and per-rule revisions', () => {
  const created = updateExportValidationRules(null, create(), now)!;
  assert.equal(created.state.version, 3);
  assert.equal(created.state.revision, 1);
  assert.equal(created.result.rule.revision, 1);
  assert.equal(created.result.rule.updatedAt, now);
  assert.deepEqual(findExportValidationRule(created.state, 'strict-clash', now), created.result.rule);

  const updated = updateExportValidationRules(created.state, { action: 'update', id: 'strict-clash', expectedRevision: 1,
    maxNodes: 2, formats: ['clash', 'mihomo'] }, now + 1)!;
  assert.equal(updated.state.revision, 2);
  assert.equal(updated.result.rule.revision, 2);
  assert.equal(updated.result.rule.updatedAt, now + 1);
  assert.deepEqual(updated.result.rule.formats, ['clash', 'mihomo']);
});

test('enforces expected identities, formats, node ceilings, lossy rejection and disabled state', () => {
  const state = updateExportValidationRules(null, create(), now)!.state;
  const rule = findExportValidationRule(state, 'strict-clash', now)!;
  const missingExpected = evaluateExportValidationRule(rule, 'clash', result({ expectedCount: null }),);
  assert.equal(missingExpected.valid, false);
  assert.deepEqual(missingExpected.violations, [{ code: 'RULE_EXPECTED_REQUIRED', count: 1 }]);

  const wrongFormat = evaluateExportValidationRule(rule, 'mihomo', result({ nodeCount: 5,
    compatibility: { lossless: 3, partial: 2, unsupported: 0, issueCodes: [] } }));
  assert.equal(wrongFormat.valid, false);
  assert.deepEqual(wrongFormat.violations, [
    { code: 'RULE_FORMAT_NOT_ALLOWED', count: 1 },
    { code: 'RULE_NODE_LIMIT', count: 2 },
    { code: 'RULE_LOSSY_REJECTED', count: 2 },
  ]);

  const disabled = updateExportValidationRules(state, { action: 'disable', id: 'strict-clash', expectedRevision: 1 }, now + 1)!;
  assert.equal(evaluateExportValidationRule(disabled.result.rule, 'clash', result()).valid, false);
  assert.deepEqual(evaluateExportValidationRule(disabled.result.rule, 'clash', result()).violations,
    [{ code: 'RULE_DISABLED', count: 1 }]);
});

test('configured duplicate rejection blocks duplicate identities while legacy rules remain compatible', () => {
  const configured = updateExportValidationRules(null, create({ rejectDuplicates: true }), now)!.result.rule;
  const duplicate = evaluateExportValidationRule(configured, 'clash', result({ duplicateConnectionCount: 2 }));
  assert.equal(duplicate.valid, false);
  assert.deepEqual(duplicate.violations, [{ code: 'RULE_DUPLICATE_REJECTED', count: 2 }]);
  const compatible = evaluateExportValidationRule({ ...configured, rejectDuplicates: false }, 'clash',
    result({ duplicateConnectionCount: 2 }));
  assert.equal(compatible.valid, true);

  const state = updateExportValidationRules(null, create(), now)!.state;
  const updated = updateExportValidationRules(state, { action: 'update', id: 'strict-clash', expectedRevision: 1,
    rejectDuplicates: true }, now + 1)!;
  assert.equal(updated.result.rule.rejectDuplicates, true);
  assert.equal(evaluateExportValidationRule(updated.result.rule, 'clash', result({ duplicateConnectionCount: 1 })).valid, false);
});

test('migrates legacy persisted rules and reads corrupt state safely', () => {
  const legacy = { version: 1, rules: [{ id: 'old-rule', name: 'Old rule', formats: ['links'], requireExpected: false,
    maxNodes: 20, rejectLossy: false }] };
  const read = readExportValidationRules(legacy, now);
  assert.equal(read.degraded, false);
  assert.equal(read.migrated, true);
  assert.equal(read.state.version, 3);
  assert.equal(read.state.revision, 1);
  assert.equal(read.state.rules[0].enabled, true);
  assert.equal(read.state.rules[0].updatedAt, 0);
  assert.equal(read.state.rules[0].rejectDuplicates, false);
  const versionTwo = { version: 2, revision: 4, rules: [{ id: 'old-v2', name: 'Old v2 rule', enabled: true,
    formats: ['links'], requireExpected: false, maxNodes: 20, rejectLossy: false, revision: 3, updatedAt: now }] };
  const migrated = readExportValidationRules(versionTwo, now);
  assert.equal(migrated.degraded, false);
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.state.rules[0].rejectDuplicates, false);
  assert.equal(readExportValidationRules({ version: 3, revision: 4, rules: [{ ...read.state.rules[0], secret: true }] }, now).degraded, true);
  assert.deepEqual(readExportValidationRules({ version: 3, revision: 4, rules: [] }, now).state.rules, []);
});

test('refuses writes to corrupt storage and rejects unknown, duplicate or out-of-range input', () => {
  assert.throws(() => updateExportValidationRules({ version: 2, revision: 1, rules: [{ id: 'bad' }] },
    create({ id: 'other' }), now), /存储损坏/);
  for (const command of [
    create({ extra: 'nope' }),
    create({ id: 'bad/id' }),
    create({ name: '   ' }),
    create({ formats: ['clash', 'clash'] }),
    create({ maxNodes: 5001 }),
    create({ requireExpected: 'yes' }),
    create({ rejectDuplicates: 'yes' }),
  ]) assert.throws(() => updateExportValidationRules(null, command, now), /无效/);
  const state = updateExportValidationRules(null, create(), now)!.state;
  assert.throws(() => updateExportValidationRules(state, create(), now), /已存在/);
});

test('uses optimistic revisions for update, enable and delete and supports absent IDs', () => {
  const state = updateExportValidationRules(null, create(), now)!.state;
  assert.throws(() => updateExportValidationRules(state, { action: 'update', id: 'strict-clash', expectedRevision: 2,
    name: 'Wrong version' }, now), /版本冲突/);
  assert.throws(() => updateExportValidationRules(state, { action: 'enable', id: 'strict-clash', expectedRevision: 1 }, now), /已经启用/);
  const disabled = updateExportValidationRules(state, { action: 'disable', id: 'strict-clash', expectedRevision: 1 }, now)!;
  assert.equal(disabled.result.rule.revision, 2);
  const deleted = updateExportValidationRules(disabled.state, { action: 'delete', id: 'strict-clash', expectedRevision: 2 }, now + 1)!;
  assert.equal(deleted.state.rules.length, 0);
  assert.equal(updateExportValidationRules(deleted.state, { action: 'delete', id: 'absent', expectedRevision: 1 }, now), null);
});
