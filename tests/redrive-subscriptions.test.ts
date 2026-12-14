import assert from 'node:assert/strict';
import test from 'node:test';
import { DAY_MS, utcDay } from '../src/free-policy';
import { normalizeRedriveHistory, recordRedriveBatch } from '../src/redrive-history';
import { deliverRedriveReports, nextSubscriptionAt, normalizeRedriveSubscriptions, redriveSubscriptionView,
  updateRedriveSubscriptions } from '../src/redrive-subscriptions';

const monday = Date.parse('2026-12-14T00:00:00Z');
const subscribe = { action: 'subscribe', id: 'daily', cadence: 'daily', minSuccessPercent: 80, dropPercentagePoints: 30 };
const empty = normalizeRedriveSubscriptions(null, monday);

test('subscriptions close complete UTC periods, keep independent scope and send only threshold transitions', () => {
  const global = updateRedriveSubscriptions(empty, subscribe, monday - 1);
  const state = updateRedriveSubscriptions(global, { ...subscribe, id: 'weekly', cadence: 'weekly', sourceId: 'source' }, monday - 1);
  assert.equal(nextSubscriptionAt(state), monday);
  let history = normalizeRedriveHistory(null, monday);
  for (const [day, successes] of [[-2, 10], [-1, 7], [0, 1], [2, 8], [3, 10]] as const) {
    const at = monday + day * DAY_MS;
    for (const success of [true, false]) {
      history = recordRedriveBatch(history, { at, success, results: Array.from({ length: success ? successes : 10 - successes }, () =>
        ({ sourceId: 'source', globalAdaptive: false, sourceAdaptive: true })) });
    }
  }
  assert.equal(deliverRedriveReports(state, history, monday - 1), state);
  const delivered = deliverRedriveReports(state, history, monday);
  const [daily, weekly] = redriveSubscriptionView(delivered, monday).subscriptions;
  assert.equal(daily.nextAt, monday + DAY_MS);
  assert.equal(weekly.nextAt, monday + 7 * DAY_MS);
  assert.equal(weekly.reports[0].from, '2026-12-07');
  assert.equal(weekly.reports[0].through, '2026-12-13');
  assert.equal(weekly.reports[0].current?.samples, 20);
  assert.equal(weekly.reports[0].current?.successRate, 0.85);
  assert.deepEqual(weekly.reports[0].events, []);
  assert.deepEqual(daily.reports[0].current, { samples: 10, successes: 7, successRate: 0.7 });
  assert.equal(daily.reports[0].deltaPercentagePoints, -30);
  assert.deepEqual(daily.reports[0].events, [{ code: 'REDRIVE_SUCCESS_LOW', transition: 'opened' },
    { code: 'REDRIVE_SUCCESS_DROP', transition: 'opened' }]);
  const now = monday + 4 * DAY_MS;
  const restarted = normalizeRedriveSubscriptions(structuredClone(delivered), now);
  const backfilled = deliverRedriveReports(restarted, history, now);
  const [recovered] = redriveSubscriptionView(backfilled, now).subscriptions;
  assert.equal(recovered.reports.length, 5);
  assert.deepEqual(recovered.reports[3].events, []);
  assert.deepEqual(recovered.reports[2].insufficient, daily.activeAlerts);
  assert.deepEqual(recovered.reports[2].activeAlerts, daily.activeAlerts);
  assert.deepEqual(recovered.reports[1].events, [{ code: 'REDRIVE_SUCCESS_LOW', transition: 'recovered' }]);
  assert.deepEqual(recovered.reports[0].events, [{ code: 'REDRIVE_SUCCESS_DROP', transition: 'recovered' }]);
  assert.deepEqual(recovered.activeAlerts, []);
  assert.equal(deliverRedriveReports(backfilled, history, now), backfilled);
  assert.equal(updateRedriveSubscriptions(backfilled, subscribe, now), backfilled);
});

test('scoped redrive thresholds distinguish missing details, empty samples and the comparison sample floor', () => {
  const state = updateRedriveSubscriptions(empty, { ...subscribe, sourceId: 'source', minimumSamples: 1 }, monday - 1);
  const now = monday + 2 * DAY_MS;
  const history = normalizeRedriveHistory({ version: 1, days: [
    { day: utcDay(monday - DAY_MS), total: [20, 19, 0, 0, 0, 0], sources: {
      source: [1, 0, 0, 0, 0, 0], other: [19, 19, 0, 0, 0, 0] } },
    { day: utcDay(monday), total: [20, 20, 0, 0, 0, 0], sources: null },
  ] }, now);
  const deliveries = deliverRedriveReports(state, history, now);
  const [subscription] = redriveSubscriptionView(deliveries, now).subscriptions;
  const [emptyPeriod, missing, initial] = subscription.reports;
  assert.equal(initial.current?.samples, 1);
  assert.deepEqual(initial.insufficient, ['REDRIVE_SUCCESS_DROP']);
  assert.equal(missing.current, null);
  assert.equal(emptyPeriod.current?.samples, 0);
  assert.equal(emptyPeriod.current?.successRate, null);
  assert.deepEqual(subscription.activeAlerts, ['REDRIVE_SUCCESS_LOW']);
  assert.doesNotMatch(JSON.stringify(subscription), /other/);
  const revised = updateRedriveSubscriptions(deliveries, { ...subscribe, minSuccessPercent: 90 }, now);
  assert.equal(revised.subscriptions.length, 1);
  assert.deepEqual(revised.subscriptions[0].reports, []);
  assert.equal(nextSubscriptionAt(revised), now + DAY_MS);
  const removed = updateRedriveSubscriptions(revised, { action: 'unsubscribe', id: subscribe.id }, now);
  assert.equal(nextSubscriptionAt(removed), Infinity);
});

test('subscription storage is bounded, long outages keep only recoverable reports and restored fields are sanitized', () => {
  let state = empty;
  for (let index = 0; index < 8; index++) {
    state = updateRedriveSubscriptions(state, { ...subscribe, id: `scope-${index}`, sourceId: 'x'.repeat(128),
      cadence: index ? 'daily' : 'weekly' }, monday - 1);
  }
  assert.throws(() => updateRedriveSubscriptions(state, subscribe, monday), /上限/);
  const now = monday + 84 * DAY_MS;
  const delivered = deliverRedriveReports(state, normalizeRedriveHistory(null), now);
  assert.equal(delivered.subscriptions[0].reports.length, 3);
  assert.equal(delivered.subscriptions[1].reports.length, 12);
  assert.equal(nextSubscriptionAt(delivered), now + DAY_MS);
  assert.ok(Buffer.byteLength(JSON.stringify(delivered)) < 96 * 1024);
  const damaged = structuredClone(delivered) as any;
  damaged.subscriptions[1].reports[0].wasActive = ['PRIVATE_VALUE'];
  damaged.subscriptions[1].reports[1].current = { samples: 1, successes: 2, secret: 'PRIVATE_VALUE' };
  damaged.subscriptions[1].reports[2].current.token = 'PRIVATE_VALUE';
  damaged.subscriptions[2].nextAt++;
  damaged.subscriptions[3].id = 'scope-1';
  damaged.subscriptions[4].minSuccessPercent = 101;
  const safe = normalizeRedriveSubscriptions(damaged, now);
  assert.equal(safe.subscriptions.length, 5);
  assert.doesNotMatch(JSON.stringify(safe), /PRIVATE_VALUE/);
  assert.equal(safe.subscriptions[1].reports[1].current, null);
  assert.deepEqual(normalizeRedriveSubscriptions(safe, now + 30 * DAY_MS).subscriptions[1].reports, []);
});
