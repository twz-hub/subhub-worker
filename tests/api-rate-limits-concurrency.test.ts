import assert from 'node:assert/strict';
import test from 'node:test';
import { admitApiRequest, API_RATE_LIMITS, normalizeApiRateLimits } from '../src/api-rate-limits';

const now = 1_800_000_000_000;
const tokenOwner = (index: number) => index.toString(16).padStart(64, '0');

test('concurrent token contention gives equal heavy-route capacity and reports reproducible pressure', async t => {
  const tokenCount = 20, requestsPerToken = 10;
  const acceptedByToken = new Array<number>(tokenCount).fill(0);
  let state = normalizeApiRateLimits(undefined, now);
  const startedAt = performance.now();

  for (let round = 0; round < requestsPerToken; round++) {
    await Promise.all(Array.from({ length: tokenCount }, async (_unused, token) => {
      const result = admitApiRequest(state, 'GET', '/api/health/report', tokenOwner(token), now);
      state = result.state;
      if (!result.retrySeconds) acceptedByToken[token]++;
    }));
  }

  const elapsedMs = performance.now() - startedAt;
  const admitted = acceptedByToken.reduce((sum, count) => sum + count, 0);
  const minPerToken = Math.min(...acceptedByToken), maxPerToken = Math.max(...acceptedByToken);
  assert.equal(admitted, API_RATE_LIMITS.heavy.global);
  assert.deepEqual(acceptedByToken, new Array(tokenCount).fill(API_RATE_LIMITS.heavy.global / tokenCount));
  assert.equal(state.global.heavy?.count, API_RATE_LIMITS.heavy.global);
  assert.equal(state.owners.length, tokenCount);
  t.diagnostic(JSON.stringify({ scenario: '20 concurrent tokens × 10 heavy requests, 60s fixed window',
    admitted, denied: tokenCount * requestsPerToken - admitted, minPerToken, maxPerToken,
    fairnessSpread: maxPerToken - minPerToken, elapsedMs: Math.round(elapsedMs * 100) / 100 }));
});

test('concurrent owner saturation keeps independent token windows and admits recovery operations', async () => {
  const tokenCount = 4, requestsPerToken = API_RATE_LIMITS.heavy.owner + 2;
  let state = normalizeApiRateLimits(undefined, now);
  const admittedByToken = new Array<number>(tokenCount).fill(0);
  const operations = Array.from({ length: requestsPerToken }, async (_unused, requestIndex) => {
    await Promise.all(Array.from({ length: tokenCount }, async (_unusedInner, token) => {
      const result = admitApiRequest(state, 'POST', '/api/subs/sync', tokenOwner(token), now);
      state = result.state;
      if (!result.retrySeconds) admittedByToken[token]++;
    }));
  });
  await Promise.all(operations);
  assert.deepEqual(admittedByToken, new Array(tokenCount).fill(API_RATE_LIMITS.heavy.owner));
  assert.equal(state.global.heavy?.count, API_RATE_LIMITS.heavy.owner * tokenCount);
  const newToken = admitApiRequest(state, 'POST', '/api/subs/sync', tokenOwner(tokenCount), now);
  assert.equal(newToken.retrySeconds, 0, 'new tokens consume the reserved share after existing owners are capped');
  assert.equal(newToken.state.global.heavy?.count, API_RATE_LIMITS.heavy.owner * tokenCount + 1);
  const recovery = admitApiRequest(state, 'POST', '/api/me/sessions/revoke', tokenOwner(0), now);
  assert.equal(recovery.retrySeconds, 0);
});
