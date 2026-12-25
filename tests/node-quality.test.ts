import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { scoreNodeQuality } from '../src/node-quality.ts';

const now = Date.parse('2026-12-12T12:00:00Z');
const healthy = { status: 'alive', latency_ms: 100, fail_streak: 0, last_check: '2026-12-12T11:00:00Z',
  history: Array.from({ length: 14 }, () => ({ t: '2026-12-12T11:00:00Z', ok: 1, ms: 100 })) };

test('missing measurements remain unscored rather than looking healthy or failed', () => {
  for (const node of [undefined, null, {}, { status: 'unknown' }, { latency_ms: NaN, history: [null, {}, { ok: 1, t: 'bad' }] }]) {
    const result = scoreNodeQuality(node, now);
    assert.equal(result.score, null);
    assert.equal(result.grade, 'unknown');
    assert.ok(result.reasons.length);
  }
});

test('impossible history dates are excluded from quality evidence', () => {
  const result = scoreNodeQuality({ ...healthy, history: [{ t: '2026-02-30T12:00:00Z', ok: 1, ms: 1 }] }, now);
  assert.equal(result.samples, 0);
});

test('recent successful TCP measurements receive an explained excellent score without mutating input', () => {
  const original = JSON.stringify(healthy);
  assert.deepEqual(scoreNodeQuality(healthy, now), { score: 100, grade: 'excellent', label: '优秀',
    reasons: ['近期 TCP 测活表现良好，无扣分项'], deductions: [], samples: 14 });
  assert.equal(JSON.stringify(healthy), original);
});

test('latency thresholds, zero and extreme finite values have bounded scores', () => {
  for (const [latency, expected] of [[0, 100], [200, 100], [201, 95], [500, 95], [501, 85], [1000, 85], [1001, 75], [3000, 75], [3001, 65], [Number.MAX_VALUE, 65]]) {
    assert.equal(scoreNodeQuality({ ...healthy, latency_ms: latency }, now).score, expected);
  }
  for (const latency of [undefined, null, -1, NaN, Infinity, '100']) {
    assert.equal(scoreNodeQuality({ ...healthy, latency_ms: latency }, now).score, 85);
  }
});

test('failures, consecutive failure and recent unavailability each explain their penalty', () => {
  const result = scoreNodeQuality({ ...healthy, status: 'dead', latency_ms: null, fail_streak: Number.MAX_VALUE,
    history: healthy.history.map(entry => ({ ...entry, ok: 0 })) }, now);
  assert.equal(result.score, 0);
  assert.equal(result.grade, 'poor');
  assert.deepEqual(result.deductions.map(item => item.code), ['unavailable', 'latency_missing', 'stability', 'fail_streak']);
  assert.equal(scoreNodeQuality({ ...healthy, status: 'dead' }, now).grade, 'poor');
  assert.equal(scoreNodeQuality({ ...healthy, fail_streak: Infinity }, now).score, 100);
});

test('stale, absent and future measurement times reduce confidence', () => {
  for (const [hours, points] of [[24, 0], [25, 5], [73, 15], [169, 25]]) {
    assert.equal(scoreNodeQuality({ ...healthy, last_check: new Date(now - hours * 3600000).toISOString() }, now).score, 100 - points);
  }
  assert.equal(scoreNodeQuality({ ...healthy, history: [], last_check: null }, now).score, 80);
  assert.equal(scoreNodeQuality({ ...healthy, last_check: '2099-01-01T00:00:00Z' }, now).score, 90);
  assert.equal(scoreNodeQuality({ ...healthy, last_check: null }, now).score, 100);
});

test('sparse history and invalid entries never imply proven long term stability', () => {
  assert.equal(scoreNodeQuality({ ...healthy, history: [] }, now).score, 90);
  assert.equal(scoreNodeQuality({ ...healthy, history: healthy.history.slice(0, 2) }, now).samples, 2);
  assert.equal(scoreNodeQuality({ ...healthy, history: [null, {}, { ok: '1', t: healthy.last_check }, { ok: 0, t: '2099-01-01' }] }, now).samples, 0);
  const result = scoreNodeQuality({ ...healthy, history: [{ t: healthy.last_check, ok: 0 }, ...healthy.history] }, now);
  assert.equal(result.score, 100);
  assert.equal(result.samples, 14);
});

test('Shanghai database timestamps are deterministic and skipped probes do not refresh old evidence', () => {
  assert.equal(scoreNodeQuality({ ...healthy, last_check: '2026-12-12 19:00:00',
    history: healthy.history.map(entry => ({ ...entry, t: '2026-12-12 19:00:00' })) }, now).score, 100);
  const staleHistory = healthy.history.map(entry => ({ ...entry, t: '2026-12-01T00:00:00Z' }));
  const result = scoreNodeQuality({ ...healthy, status: 'unknown', history: staleHistory }, now);
  assert.equal(result.deductions.find(item => item.code === 'freshness')?.points, 25);
  for (const reason of ['udp_unsupported', 'platform_restricted', 'dns']) {
    assert.equal(scoreNodeQuality({ status: 'unknown', fail_reason: reason,
      history: [{ t: healthy.last_check, ok: 0, reason }] }, now).grade, 'unknown');
  }
});

test('protocol, provider identifiers, creation date and manual disabled state do not invent quality evidence', () => {
  const expected = scoreNodeQuality(healthy, now);
  for (const type of ['ss', 'vmess', 'trojan', 'vless', 'hysteria2', '', undefined]) {
    assert.deepEqual(scoreNodeQuality({ ...healthy, type, source: 'subscription', created: '2000-01-01', disabled: 1 }, now), expected);
  }
});

test('measured probe replay keeps latency and availability calibration stable and ordered', () => {
  const replay = (latency: number, failures: number) => ({
    status: 'alive', latency_ms: latency, fail_streak: 0,
    last_check: new Date(now - 5 * 60_000).toISOString(),
    history: Array.from({ length: 14 }, (_, index) => ({
      t: new Date(now - (14 - index) * 6 * 3600_000).toISOString(),
      ok: index < failures ? 0 : 1,
      ms: latency,
    })),
  });
  const latencyReplay = [100, 250, 600, 1200, 3200].map(value => scoreNodeQuality(replay(value, 0), now).score);
  assert.deepEqual(latencyReplay, [100, 95, 85, 75, 65]);
  assert.ok(latencyReplay.every((value, index) => index === 0 || value < latencyReplay[index - 1]!));

  const availabilityReplay = [0, 1, 3, 7, 14].map(value => scoreNodeQuality(replay(100, value), now).score);
  assert.deepEqual(availabilityReplay, [100, 98, 94, 85, 70]);
  assert.ok(availabilityReplay.every((value, index) => index === 0 || value < availabilityReplay[index - 1]!));

  const combinedDegradation = scoreNodeQuality(replay(1200, 3), now).score;
  assert.equal(combinedDegradation, 69);
});

test('browser and TypeScript entrypoints return identical results', () => {
  const context = { Date } as any;
  runInNewContext(readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8'), context);
  for (const node of [healthy, {}, { ...healthy, status: 'dead', fail_streak: 3 }]) {
    assert.deepEqual(JSON.parse(JSON.stringify(context.SubHubNodeQuality.scoreNodeQuality(node, now))), scoreNodeQuality(node, now));
  }
});
