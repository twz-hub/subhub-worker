import assert from 'node:assert/strict';
import test from 'node:test';
import { appendSigningRotationAudit, parseSigningRotationReportQuery, readSigningRotationAudit,
  signingRotationReport } from '../src/audit-signing-rotation.ts';

const dayOne = Date.parse('2026-12-17T11:00:00.000Z');
const dayTwo = Date.parse('2026-12-18T11:00:00.000Z');

test('signing rotation audit retains key disposition and content-verification outcomes', () => {
  const currentKey = '0123456789abcdef';
  const graceKey = 'fedcba9876543210';
  const unknownKey = '0011223344556677';
  let state = appendSigningRotationAudit(null, { kind: 'signed', keyId: currentKey, disposition: 'current',
    valid: true, contentIntegrity: null }, dayOne);
  state = appendSigningRotationAudit(state, { kind: 'verified', keyId: graceKey, disposition: 'grace',
    valid: true, contentIntegrity: 'verified' }, dayOne + 1);
  state = appendSigningRotationAudit(state, { kind: 'verified', keyId: unknownKey, disposition: 'unknown',
    valid: false, contentIntegrity: 'mismatch' }, dayTwo);
  const query = parseSigningRotationReportQuery(new URLSearchParams('granularity=day'));
  const report = signingRotationReport(JSON.parse(JSON.stringify(state)), query, dayTwo + 1);
  assert.deepEqual(report.totals, { events: 3, signed: 1, verified: 2, valid: 1, invalid: 1, current: 1,
    grace: 1, unknown: 1, contentVerified: 1, contentMismatch: 1, contentNotProvided: 0 });
  assert.deepEqual(report.groups.map(group => [group.period, group.keyId]), [
    ['2026-12-18', unknownKey], ['2026-12-17', currentKey], ['2026-12-17', graceKey],
  ]);
  assert.equal(readSigningRotationAudit(JSON.parse(JSON.stringify(state)), dayTwo + 1).degraded, false);
  const narrowed = signingRotationReport(state, { ...query, keyId: graceKey }, dayTwo + 1);
  assert.equal(narrowed.totals.events, 1);
  assert.equal(narrowed.groups[0].grace, 1);
});

test('signing rotation report rejects malformed filters and corrupt history fails closed', () => {
  assert.throws(() => parseSigningRotationReportQuery(new URLSearchParams('keyId=bad')), /参数无效/);
  assert.throws(() => parseSigningRotationReportQuery(new URLSearchParams('granularity=month')), /参数无效/);
  const state = appendSigningRotationAudit(null, { kind: 'verified', keyId: 'fedcba9876543210', disposition: 'grace',
    valid: true, contentIntegrity: 'not_provided' }, dayOne);
  const damaged = { ...state, entries: [{ ...state.entries[0], keyId: 'bad' }] };
  assert.equal(readSigningRotationAudit(damaged, dayOne + 1).degraded, true);
  const report = signingRotationReport(damaged, { keyId: null, fromAt: null, throughAt: null, granularity: 'day' }, dayOne + 1);
  assert.equal(report.degraded, true);
  assert.deepEqual(report.groups, []);
});
