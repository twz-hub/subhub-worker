import assert from 'node:assert/strict';
import test from 'node:test';
import { apiRateLimitAlertDeliveryRetryView, readApiRateLimitAlertDeliveryRetryState,
  recordApiRateLimitAlertDeliveryFailure, recordApiRateLimitAlertDeliverySuccess,
  updateApiRateLimitAlertDeliveryRetryPolicy } from '../src/api-rate-limit-alert-delivery-retry.ts';

const start = Date.parse('2026-12-17T12:00:00.000Z');

test('delivery retries use persisted exponential backoff, cap attempts and report recovery', () => {
  const configured = updateApiRateLimitAlertDeliveryRetryPolicy(null, { expectedRevision: 0,
    initialDelayMs: 2_000, maxDelayMs: 5_000, multiplier: 2, maxAttempts: 4 }, start);
  assert.equal(configured.changed, true);
  assert.equal(configured.state.revision, 1);
  const first = recordApiRateLimitAlertDeliveryFailure(configured.state, start + 1);
  assert.equal(first.attempts, 1);
  assert.equal(first.nextAt, start + 2_001);
  const persisted = readApiRateLimitAlertDeliveryRetryState(JSON.parse(JSON.stringify(first)), start + 2);
  assert.equal(persisted.degraded, false);
  const second = recordApiRateLimitAlertDeliveryFailure(persisted.state, start + 2_002);
  assert.equal(second.attempts, 2);
  assert.equal(second.nextAt, start + 6_002);
  const third = recordApiRateLimitAlertDeliveryFailure(second, start + 6_003);
  assert.equal(third.attempts, 3);
  assert.equal(third.nextAt, start + 11_003);
  const exhausted = recordApiRateLimitAlertDeliveryFailure(third, start + 11_004);
  assert.equal(exhausted.attempts, 4);
  assert.equal(exhausted.exhausted, true);
  assert.equal(exhausted.nextAt, null);
  assert.equal(apiRateLimitAlertDeliveryRetryView(exhausted, start + 11_005).history.at(-1)?.action, 'exhausted');

  const reset = updateApiRateLimitAlertDeliveryRetryPolicy(exhausted, { action: 'retry-now', expectedRevision: 1 }, start + 12_000);
  assert.equal(reset.state.revision, 2);
  assert.equal(reset.state.attempts, 0);
  assert.equal(reset.state.nextAt, null);
  assert.equal(reset.state.exhausted, false);
  assert.equal(reset.state.events.at(-1)?.nextAt, null);
  const recovered = recordApiRateLimitAlertDeliveryFailure(reset.state, start + 12_001);
  const success = recordApiRateLimitAlertDeliverySuccess(recovered, start + 12_500);
  assert.equal(success.attempts, 0);
  assert.equal(success.lastSuccessAt, start + 12_500);
  assert.equal(success.events.at(-1)?.action, 'recovered');
  assert.equal(readApiRateLimitAlertDeliveryRetryState(success, start + 12_501).degraded, false);
});

test('retry policy updates are revision guarded and invalid durable state fails closed', () => {
  const initial = readApiRateLimitAlertDeliveryRetryState(null, start).state;
  assert.throws(() => updateApiRateLimitAlertDeliveryRetryPolicy(initial, { action: 'retry-now', expectedRevision: 0 }, start), /没有待重试/);
  assert.throws(() => updateApiRateLimitAlertDeliveryRetryPolicy(initial, { expectedRevision: 1,
    initialDelayMs: 1_000, maxDelayMs: 60_000, multiplier: 2, maxAttempts: 4 }, start), /版本冲突/);
  assert.throws(() => updateApiRateLimitAlertDeliveryRetryPolicy(initial, { expectedRevision: 0,
    initialDelayMs: 60_000, maxDelayMs: 1_000, multiplier: 2, maxAttempts: 4 }, start), /参数无效/);
  const failed = recordApiRateLimitAlertDeliveryFailure(initial, start);
  assert.equal(readApiRateLimitAlertDeliveryRetryState({ ...failed, nextAt: null }, start + 1).degraded, true);
  assert.equal(readApiRateLimitAlertDeliveryRetryState({ ...failed,
    events: [{ ...failed.events[0], policyRevision: 1 }] }, start + 1).degraded, true);
});
