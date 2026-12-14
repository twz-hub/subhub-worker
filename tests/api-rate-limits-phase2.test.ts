import assert from 'node:assert/strict';
import test from 'node:test';
import { admitApiRequest, apiRateLimitView, apiRateLimitClass, API_RATE_LIMITS, API_RATE_OWNER_LIMIT,
  API_RATE_WINDOW_MS, normalizeApiRateLimits } from '../src/api-rate-limits';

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

test('high-pressure fairness scales tenant burst allowance to active multi-tenant demand', () => {
  let state = normalizeApiRateLimits({ version: 1,
    global: { heavy: { at: now, count: 80 } },
    owners: Array.from({ length: 20 }, (_, index) => ({ key: owner(index),
      windows: { heavy: { at: now, count: 4 } } })) }, now);
  const report = apiRateLimitView(state, now).classes.find(item => item.category === 'heavy');
  assert.equal(report?.fairnessPerOwnerThreshold, 6);
  assert.equal(report?.fairnessBurstAllowance, 2);
  for (let count = 0; count < 3; count++) {
    const result = admitApiRequest(state, 'GET', '/api/health/report', owner(0), now);
    assert.equal(result.retrySeconds, 0);
    state = result.state;
  }
  const blocked = admitApiRequest(state, 'GET', '/api/health/report', owner(0), now + 1000);
  assert.equal(blocked.retrySeconds, 59);
  assert.equal(blocked.state.global.heavy?.count, 83);
  const newTenant = admitApiRequest(blocked.state, 'GET', '/api/health/report', owner(20), now + 1000);
  assert.equal(newTenant.retrySeconds, 0);
  assert.equal(newTenant.state.owners.find(entry => entry.key === owner(20))?.windows.heavy?.count, 1);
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
  const publicRead = apiRateLimitView(state, now + 1000).classes.find(item => item.category === 'public_read')!;
  assert.equal(publicRead.globalPressure, 'exhausted');
  assert.deepEqual(publicRead.activeOwnerAdmission, { blockedByGlobal: 0, blockedByOwner: 0, blockedByFairness: 0, allowed: 0 });
  assert.equal(publicRead.blockedOwnerRecovery, null);
  assert.equal(publicRead.newOwnerAdmission, null);
});

test('active owner counts match independent admissions at coordinator, owner and fairness boundaries', () => {
  for (const [category, method, path, reserveStart] of [
    ['read', 'GET', '/api/nodes', 1080], ['write', 'POST', '/api/retention', 240],
    ['heavy', 'GET', '/api/v1/health/report', 80], ['recovery', 'POST', '/api/logout', null],
  ] as const) {
    const limits = API_RATE_LIMITS[category], half = Math.ceil(limits.owner / 2);
    const counts = [1, half - 1, half, limits.owner - 1, limits.owner, limits.owner + 1];
    const owners = [...counts, 0].map((count, index) => ({ key: owner(index), windows: { [category]: { at: now - 20_000, count } } }));
    const boundaries = reserveStart === null ? [] : [reserveStart - 1, reserveStart];
    for (const count of [...boundaries, limits.global - 1, limits.global]) {
      const state = { version: 1, global: { [category]: { at: now - 30_000, count } }, owners };
      const before = JSON.stringify(state);
      const item = apiRateLimitView(state, now).classes.find(entry => entry.category === category)!;
      const exhausted = count === limits.global, reserved = reserveStart !== null && count >= reserveStart;
      assert.equal(item.globalPressure, exhausted ? 'exhausted' : reserved ? 'fairness' : 'normal');
      assert.equal(item.activeOwners, counts.length);
      assert.equal(item.ownerCappedOwners, 2);
      assert.equal(item.fairnessGatedOwners, reserved ? 2 : 0);
      const expected = { blockedByGlobal: 0, blockedByOwner: 0, blockedByFairness: 0, allowed: 0 };
      for (const [index, ownerCount] of counts.entries()) {
        const { retrySeconds } = admitApiRequest(state, method, path, owner(index), now);
        if (!retrySeconds) expected.allowed++;
        else if (retrySeconds === 40) expected.blockedByOwner++;
        else {
          assert.equal(retrySeconds, 30);
          if (exhausted) expected.blockedByGlobal++;
          else expected.blockedByFairness++;
        }
        assert.equal(retrySeconds, exhausted ? 30 : ownerCount >= limits.owner ? 40 : reserved && ownerCount >= half ? 30 : 0);
      }
      assert.deepEqual(item.activeOwnerAdmission, expected, `${category} at ${count}`);
      assert.equal(JSON.stringify(state), before);
      assert.doesNotMatch(JSON.stringify(item), /[a-f0-9]{64}|ownerKey/);
    }
  }
});

test('blocked recovery matches the first successful independent admission across staggered window expiries', () => {
  for (const [category, method, path, reserveStart] of [
    ['read', 'GET', '/api/nodes', 1080], ['write', 'POST', '/api/retention', 240],
    ['heavy', 'GET', '/api/v1/health/report', 80], ['recovery', 'POST', '/api/logout', null],
  ] as const) {
    const limits = API_RATE_LIMITS[category], half = Math.ceil(limits.owner / 2);
    const expiry = [1, 1234, 1234, 40_000, 19_999, 60_000];
    const owners = [1, half, half + 1, limits.owner - 1, limits.owner, limits.owner + 1].map((count, index) => ({
      key: owner(index), windows: { [category]: { at: now - API_RATE_WINDOW_MS + expiry[index], count } },
    }));
    const boundaries = reserveStart === null ? [] : [reserveStart - 1, reserveStart];
    for (const count of [...boundaries, limits.global - 1, limits.global]) {
      const state = { version: 1, global: { [category]: { at: now - 30_000, count } }, owners };
      const item = apiRateLimitView(state, now).classes.find(entry => entry.category === category)!;
      const waits = [];
      for (const entry of owners) {
        const allowed = (delay: number) => admitApiRequest(state, method, path, entry.key, now + delay).retrySeconds === 0;
        if (allowed(0)) continue;
        const waitMs = [1, 1234, 19_999, 30_000, 40_000, 60_000].find(allowed)!;
        assert.ok(waitMs && !allowed(waitMs - 1));
        waits.push(waitMs);
      }
      const firstWaitMs = Math.min(...waits);
      assert.deepEqual(item.blockedOwnerRecovery, {
        firstWaitMs, firstOwners: waits.filter(wait => wait === firstWaitMs).length, allWaitMs: Math.max(...waits),
      }, `${category} at ${count}`);
      assert.equal(item.activeOwners - item.activeOwnerAdmission.allowed, waits.length);
      assert.equal(apiRateLimitView(state, now + Math.max(...waits)).classes.find(entry => entry.category === category)!.blockedOwnerRecovery, null);
    }
  }
});

test('new accounts wait for both registry and global capacity while recovery needs only global capacity', () => {
  const owners = Array.from({ length: API_RATE_OWNER_LIMIT }, (_, index) => ({ key: owner(index), windows:
    index === 0 ? { heavy: { at: now - 59_999, count: 1 }, read: { at: now - 52_000, count: 0 } }
      : { write: { at: index === 1 ? now - 53_000 : now, count: 1 } } }));
  const state = { version: 1, owners, global: {
    heavy: { at: now - 55_000, count: 100 }, read: { at: now - 46_000, count: 1200 }, write: { at: now, count: 240 },
  } };
  const original = JSON.stringify(state);
  const view = apiRateLimitView(state, now);
  assert.equal(view.ownerSlotWaitMs, 7000);
  assert.equal(apiRateLimitView(state, now + 6999).ownerSlotWaitMs, 1);
  assert.equal(apiRateLimitView(state, now + 7000).ownerSlotWaitMs, 0);
  const newKey = owner(API_RATE_OWNER_LIMIT);
  for (const [category, method, path, status, waitMs] of [
    ['heavy', 'GET', '/api/health/report', 'blockedByGlobal', 7000],
    ['read', 'GET', '/api/nodes', 'blockedByGlobal', 14_000],
    ['write', 'POST', '/api/retention', 'blockedByRegistry', 7000],
    ['recovery', 'POST', '/api/logout', 'allowed', 0],
  ] as const) {
    const item = view.classes.find(entry => entry.category === category)!;
    assert.deepEqual(item.newOwnerAdmission, { state: status, waitMs });
    if (waitMs) assert.ok(admitApiRequest(state, method, path, newKey, now + waitMs - 1).retrySeconds > 0);
    assert.equal(admitApiRequest(state, method, path, newKey, now + waitMs).retrySeconds, 0);
  }
  const exhaustedRecovery = { ...state, global: { recovery: { at: now - 59_999, count: 120 } } };
  const recovery = apiRateLimitView(exhaustedRecovery, now).classes.find(entry => entry.category === 'recovery')!;
  assert.deepEqual(recovery.newOwnerAdmission, { state: 'blockedByGlobal', waitMs: 1 });
  assert.equal(admitApiRequest(exhaustedRecovery, 'POST', '/api/logout', newKey, now).retrySeconds, 1);
  assert.equal(admitApiRequest(exhaustedRecovery, 'POST', '/api/logout', newKey, now + 1).retrySeconds, 0);
  assert.equal(JSON.stringify(state), original);
  assert.doesNotMatch(JSON.stringify(view), /[a-f0-9]{64}|ownerKey|windows/);
});
