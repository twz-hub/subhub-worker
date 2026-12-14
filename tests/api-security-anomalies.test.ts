import assert from 'node:assert/strict';
import test from 'node:test';
import { admitSecurityPrincipal, normalizeApiSecurityState, recordApiSecurityOutcome } from '../src/api-security-anomalies.ts';

const key = 'a'.repeat(64), now = 1_800_000_000_000;

test('repeated client rejections trigger a bounded temporary block linked to principal rate admission', () => {
  let state = normalizeApiSecurityState(undefined, now);
  for (let index = 0; index < 4; index++) {
    const result = recordApiSecurityOutcome(state, key, index % 2 ? 401 : 403, now + index * 1000);
    state = result.state;
    assert.equal(result.anomalous, false);
  }
  const triggered = recordApiSecurityOutcome(state, key, 404, now + 4000);
  state = triggered.state;
  assert.equal(triggered.anomalous, true);
  assert.equal(triggered.blockedUntil, now + 304_000);
  const blocked = admitSecurityPrincipal(state, key, now + 5000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 299);
  assert.equal(admitSecurityPrincipal(state, key, triggered.blockedUntil).allowed, true);
});

test('ordinary input errors and normal rate-limit responses do not trigger anomaly blocks', () => {
  let state = normalizeApiSecurityState(undefined, now);
  for (let index = 0; index < 20; index++) {
    state = recordApiSecurityOutcome(state, key, index % 2 ? 400 : 429, now + index).state;
  }
  assert.equal(admitSecurityPrincipal(state, key, now + 30).allowed, true);
});

test('successful requests clear rejection streak and server failures are not counted as client anomalies', () => {
  let state = recordApiSecurityOutcome(undefined, key, 403, now).state;
  state = recordApiSecurityOutcome(state, key, 500, now + 1).state;
  state = recordApiSecurityOutcome(state, key, 200, now + 2).state;
  for (let index = 0; index < 4; index++) state = recordApiSecurityOutcome(state, key, 401, now + 10 + index).state;
  assert.equal(admitSecurityPrincipal(state, key, now + 20).allowed, true);
});

test('state normalizes untrusted records to bounded hashed principals and recent statuses', () => {
  const state = normalizeApiSecurityState({ version: 1, principals: [
    { key: 'account@example.invalid', observations: Array(10).fill({ at: now - 1, status: 403 }), blockedUntil: 0 },
    { key, observations: [{ at: now - 1, status: 403 }, { at: now - 1, status: 503 }, { at: now + 1, status: 401 }], blockedUntil: 0 },
  ] }, now);
  assert.equal(state.principals.length, 1);
  assert.deepEqual(state.principals[0].observations, [{ at: now - 1, status: 403 }]);
});
