import assert from 'node:assert/strict';
import test from 'node:test';
import { admitApiRequest, apiRateLimitView, apiRateLimitClass, normalizeApiRateLimits } from '../src/api-rate-limits';

const now = 1_800_000_000_000;
const owner = (index: number) => index.toString(16).padStart(64, '0');

test('heavy fairness reserve admits new accounts after repeated active accounts are held back', () => {
  let state = normalizeApiRateLimits(undefined, now);
  for (let account = 0; account < 4; account++) {
    for (let request = 0; request < 20; request++) {
      const result = admitApiRequest(state, 'GET', '/api/health/report', owner(account), now);
      assert.equal(result.retrySeconds, 0);
      state = result.state;
    }
  }
  for (let request = 0; request < 10; request++) state = admitApiRequest(state, 'GET', '/api/health/report', owner(4), now).state;
  const denied = admitApiRequest(JSON.parse(JSON.stringify(state)), 'GET', '/api/health/report', owner(4), now + 1000);
  assert.equal(denied.retrySeconds, 59);
  assert.equal(denied.state.global.heavy?.count, 90);
  assert.equal(admitApiRequest(denied.state, 'GET', '/api/v1/health/report', owner(5), now + 1000).retrySeconds, 0);
  assert.equal(admitApiRequest(denied.state, 'POST', '/api/me/sessions/revoke', owner(4), now + 1000).retrySeconds, 0);
  assert.equal(admitApiRequest(denied.state, 'GET', '/api/health/report', owner(4), now + 60_000).retrySeconds, 0);
});

test('rate status is bounded read-only and strips account hashes across restart and expiry', () => {
  const state = admitApiRequest(undefined, 'GET', '/api/health/report', owner(1), now).state;
  const before = JSON.stringify(state);
  const report = apiRateLimitView(JSON.parse(before), now + 1000);
  assert.equal(report.activeOwners, 1);
  assert.equal(report.classes.find(item => item.category === 'heavy')?.remaining, 99);
  assert.equal(report.classes.find(item => item.category === 'heavy')?.resetAt, now + 60_000);
  assert.equal(report.classes.find(item => item.category === 'recovery')?.fairnessReserved, 0);
  assert.doesNotMatch(JSON.stringify(report), /[a-f0-9]{64}|ownerKey|cookie|password|token/);
  assert.equal(JSON.stringify(state), before);
  assert.equal(apiRateLimitView(state, now + 60_000).activeOwners, 0);
  assert.equal(apiRateLimitView(state, now + 60_000).classes.find(item => item.category === 'heavy')?.count, 0);
});

test('new bounded reports and conflict previews share heavy budgets across API aliases', () => {
  for (const path of ['/api/nodes/history/replay', '/api/health/report', '/api/subs/conflicts/preview']) {
    assert.equal(apiRateLimitClass('GET', path), 'heavy');
    assert.equal(apiRateLimitClass('GET', path.replace('/api/', '/api/v1/')), 'heavy');
  }
});

test('read classes reserve capacity for accounts that have not consumed their share', () => {
  const state = normalizeApiRateLimits({ version: 1,
    global: { read: { at: now, count: 1080 } },
    owners: [{ key: owner(1), windows: { read: { at: now, count: 120 } } }] }, now);
  assert.equal(admitApiRequest(state, 'GET', '/api/nodes', owner(1), now + 1000).retrySeconds, 59);
  assert.equal(admitApiRequest(state, 'GET', '/api/nodes', owner(2), now + 1000).retrySeconds, 0);
  const view = apiRateLimitView(state, now + 1000);
  assert.equal(view.classes.find(item => item.category === 'read')?.fairnessReserved, 120);
  assert.equal(view.classes.find(item => item.category === 'public_read')?.fairnessReserved, 0);
});

test('public-read traffic retains its documented global allowance', () => {
  let state = normalizeApiRateLimits(undefined, now);
  for (let index = 0; index < 600; index++) {
    const result = admitApiRequest(state, 'GET', '/api/me', '', now);
    assert.equal(result.retrySeconds, 0);
    state = result.state;
  }
  const denied = admitApiRequest(state, 'GET', '/api/me', '', now + 1000);
  assert.equal(denied.retrySeconds, 59);
  assert.equal(denied.state.global.public_read?.count, 600);
});
