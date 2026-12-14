import assert from 'node:assert/strict';
import test from 'node:test';
import { AUTO_RECOVERY_SUCCESS_THRESHOLD, evaluateHealthGovernance } from '../src/health-governance.ts';

test('automatic isolation obeys the configured failure streak and leaves manual disable untouched', () => {
  assert.equal(evaluateHealthGovernance({ disabled: false, automaticProbe: true, failStreak: 2,
    autoDisableAfter: 3, history: [], alive: false }).autoDisable, false);
  assert.equal(evaluateHealthGovernance({ disabled: false, automaticProbe: true, failStreak: 3,
    autoDisableAfter: 3, history: [], alive: false }).autoDisable, true);
  assert.equal(evaluateHealthGovernance({ disabled: true, automaticProbe: true, failStreak: 10,
    autoDisableAfter: 3, history: [], alive: false }).autoDisable, false);
});

test('automatically isolated nodes require two consecutive recovery successes with auditable evidence', () => {
  const base = { disabled: true, automaticProbe: true, failStreak: 0, autoDisableAfter: 3 };
  const first = evaluateHealthGovernance({ ...base, history: [{ ok: 0, auto_disabled: true }], alive: true });
  assert.equal(first.autoRecover, false);
  assert.equal(first.recoverySuccesses, 1);
  const success = { ok: 1, auto_disabled: true, recovery_probe: true };
  const second = evaluateHealthGovernance({ ...base, history: [{ ok: 0, auto_disabled: true }, success], alive: true });
  assert.equal(second.autoRecover, true);
  assert.equal(second.recoverySuccesses, AUTO_RECOVERY_SUCCESS_THRESHOLD);
  for (const previous of [{ ok: 1 }, { ok: 1, auto_disabled: true }, { ...success, manual_disabled: true },
    { ...success, manual_disabled: 1 }, { ...success, ok: 0 }]) {
    assert.equal(evaluateHealthGovernance({ ...base, history: [success, previous], alive: true }).autoRecover, false);
  }
  assert.equal(evaluateHealthGovernance({ ...base, automaticProbe: false, history: [success], alive: true }).autoRecover, false);
});
