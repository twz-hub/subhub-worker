import assert from 'node:assert/strict';
import test from 'node:test';
import { ApplicationCache } from '../src/cloud-runtime.ts';
import { buildHealthAnalytics, buildProbeAggregates, healthAnalytics, healthAnalyticsRoutes, probeAnalytics } from '../src/health-analytics.ts';
import type { Context, Env } from '../src/types';

const NOW = Date.parse('2026-12-05T12:00:00.000Z');

test('health analytics aggregates status, latency percentiles, safe failure buckets, and country health', () => {
  const report = buildHealthAnalytics([
    { name: 'fast', country: 'JP', status: 'alive', latency_ms: 20, fail_streak: 0 },
    { name: 'slow', country: 'JP', status: 'alive', latency_ms: 80, fail_streak: 0 },
    { name: 'down', country: 'US', status: 'dead', latency_ms: null, fail_reason: 'timeout', fail_streak: 3 },
    { name: 'waiting', country: 'US', status: 'unknown', latency_ms: null, fail_reason: 'private-host' },
    { name: 'disabled', country: '?? invalid', status: 'checking', disabled: 1, latency_ms: 1 },
  ], 7, NOW);

  assert.deepEqual(report.status, { alive: 2, dead: 1, unknown: 1, checking: 1, disabled: 1 });
  assert.equal(report.checked, 3);
  assert.equal(report.alive_pct, 66.7);
  assert.deepEqual(report.latency, { count: 2, avg_ms: 50, p50_ms: 20, p95_ms: 80, min_ms: 20, max_ms: 80 });
  assert.deepEqual(report.failure_reasons, [{ reason: 'timeout', count: 1 }, { reason: 'other', count: 1 }]);
  assert.equal(report.countries[0].country, 'JP');
  assert.equal(report.countries[0].avg_latency_ms, 50);
  assert.equal(report.countries[0].alive_pct, 100);
  assert.ok(report.countries.some(item => item.country === 'OTHER'));
  assert.equal(report.slow_nodes[0].name, 'slow');
  assert.equal('detail' in report.slow_nodes[0], false);
  assert.equal('fingerprint' in report.slow_nodes[0], false);
});

test('health trends group checks by Beijing date, exclude old and future samples, and fill idle days', () => {
  const report = buildHealthAnalytics([
    { name: 'node', country: 'SG', status: 'alive', latency_ms: 15, history: [
      { t: '2026-12-04 08:00:00', ok: 1, ms: 15 },
      { t: '2026-12-04 09:00:00', ok: 0, ms: null },
      { t: '2026-11-01 08:00:00', ok: 1, ms: 20 },
      { t: '2026-12-06 08:00:00', ok: 1, ms: 10 },
      { t: '2026-02-30T08:00:00Z', ok: 1, ms: 10 },
      { t: 'not a date', ok: 1, ms: 10 },
    ] },
  ], 7, NOW);

  assert.equal(report.trend.length, 7);
  const active = report.trend.find(item => item.day === '2026-12-04');
  assert.deepEqual(active && { checks: active.checks, alive: active.alive, dead: active.dead, alive_pct: active.alive_pct,
    avg_latency_ms: active.avg_latency_ms }, { checks: 2, alive: 1, dead: 1, alive_pct: 50, avg_latency_ms: 15 });
  assert.equal(report.trend.at(-1)?.day, '2026-12-05');
  assert.equal(report.trend.at(-1)?.checks, 0);
  assert.equal(report.trend.at(-1)?.alive_pct, null);
});

test('health analytics rejects non-canonical timestamps instead of Date.parse coercion', () => {
  const report = buildHealthAnalytics([{ history: [
    { t: '2026-12-04T08:00', ok: 1, ms: 10 },
    { t: '2026-12-04T08:00:00.1234', ok: 1, ms: 10 },
    { t: '2026-12-04T08:00:00', ok: 1, ms: 10 },
  ] }], 7, NOW);
  const day = report.trend.find(item => item.day === '2026-12-04');
  assert.deepEqual(day && { checks: day.checks, alive: day.alive }, { checks: 1, alive: 1 });
});

test('malformed histories and attacker-controlled metadata are safely bounded and reduced', () => {
  const report = buildHealthAnalytics([
    { name: '<script>alert(1)</script>', country: '<img src=x>', status: '<script>', latency_ms: -1,
      fail_reason: 'https://secret.example.invalid/?token=abc', history: '{bad json', fail_streak: 'NaN' },
  ], 999, NOW);

  assert.equal(report.days, 14);
  assert.equal(report.total, 1);
  assert.equal(report.status.unknown, 1);
  assert.equal(report.latency.count, 0);
  assert.deepEqual(report.failure_reasons, [{ reason: 'other', count: 1 }]);
  assert.equal(report.countries[0].country, 'OTHER');
  assert.equal(report.trend.length, 14);
  assert.doesNotMatch(JSON.stringify(report), /secret\.example|token=abc|detail|fingerprint/);
});

test('valid JSON with a non-array history never breaks analytics for the remaining inventory', () => {
  const histories: unknown[] = ['null', '{}', '42', 'true', 'false', '"history"', null, {}, 42, true, false, undefined];
  for (const history of histories) {
    const report = buildHealthAnalytics([
      { name: 'old-row', country: 'JP', status: 'dead', history },
      { name: 'good-row', country: 'JP', status: 'alive', latency_ms: 25,
        history: '[{"t":"2026-12-04 08:00:00","ok":1,"ms":25}]' },
    ], 7, NOW);
    assert.equal(report.total, 2, String(history));
    assert.equal(report.status.alive, 1, String(history));
    assert.equal(report.status.dead, 1, String(history));
    assert.equal(report.trend.reduce((sum, point) => sum + point.checks, 0), 1, String(history));
    assert.equal(report.trend.find(point => point.day === '2026-12-04')?.avg_latency_ms, 25, String(history));
  }
});

test('history aggregation ignores non-object and array entries while retaining only the last forty positions', () => {
  const disguisedArray = Object.assign([], { t: '2026-12-04 08:00:00', ok: 1, ms: 999 });
  const mixed: unknown[] = [null, true, 42, 'history', [], disguisedArray, {},
    { t: '2026-12-04 08:00:00', ok: 1, ms: 15 },
    { t: '2026-12-04 09:00:00', ok: 0, ms: null }];
  for (const history of [mixed, JSON.stringify(mixed)]) {
    const report = buildHealthAnalytics([{ history }], 7, NOW);
    const point = report.trend.find(item => item.day === '2026-12-04');
    assert.deepEqual(point && { checks: point.checks, alive: point.alive, dead: point.dead, avg_latency_ms: point.avg_latency_ms },
      { checks: 2, alive: 1, dead: 1, avg_latency_ms: 15 });
  }
  const history = [
    { t: '2026-12-04 08:00:00', ok: 1, ms: 999 },
    ...Array.from({ length: 39 }, () => null),
    { t: '2026-12-04 09:00:00', ok: 0, ms: null },
  ];
  const report = buildHealthAnalytics([{ history }], 7, NOW);
  const point = report.trend.find(item => item.day === '2026-12-04');
  assert.deepEqual(point && { checks: point.checks, alive: point.alive, dead: point.dead },
    { checks: 1, alive: 0, dead: 1 });
});

test('health endpoint returns a complete response for database histories with valid non-array JSON', async () => {
  for (const history of ['null', '{}', '42', 'true']) {
    const rows = [{ name: 'damaged-node', country: 'JP', status: 'alive', latency_ms: 25, history }];
    const env = { DB: { prepare: () => ({ all: async () => ({ results: rows }) }) } } as unknown as Env;
    const url = new URL('https://panel.example.invalid/api/analytics/health?days=7');
    const ctx: Context = { env, url, request: new Request(url), data: {},
      session: { id: 'admin-id', username: 'admin', role: 'admin', version: 'synthetic-version' } };
    const response = await healthAnalyticsRoutes['GET /api/analytics/health'](ctx);
    assert.equal(response.status, 200, history);
    const body = await response.json() as any;
    assert.equal(body.ok, true, history);
    assert.equal(body.analytics.total, 1, history);
    assert.equal(body.analytics.status.alive, 1, history);
    assert.equal(body.analytics.trend.length, 7, history);
    assert.equal(body.analytics.trend.reduce((sum: number, point: any) => sum + point.checks, 0), 0, history);
  }
});

test('health analytics route rejects duplicate or unknown period parameters', async () => {
  const env = { DB: { prepare: () => ({ all: async () => ({ results: [] }) }) } } as unknown as Env;
  const session = { id: 'admin-id', username: 'admin', role: 'admin', version: 'synthetic-version' } as const;
  for (const query of ['days=7&days=30', 'period=7', 'days=']) {
    const url = new URL('https://panel.example.invalid/api/analytics/health?' + query);
    const response = await healthAnalyticsRoutes['GET /api/analytics/health']({ env, url,
      request: new Request(url), data: {}, session } as Context);
    assert.equal(response.status, 400, query);
  }
  const defaultUrl = new URL('https://panel.example.invalid/api/analytics/health');
  const defaultResponse = await healthAnalyticsRoutes['GET /api/analytics/health']({ env, url: defaultUrl,
    request: new Request(defaultUrl), data: {}, session } as Context);
  assert.equal(defaultResponse.status, 200);
});

test('health analytics never processes more than the inventory safety bound', () => {
  const input = Array.from({ length: 5_250 }, (_, index) => ({ name: String(index), country: 'US', status: 'alive', latency_ms: index }));
  const report = buildHealthAnalytics(input, 30, NOW);
  assert.equal(report.total, 5000);
  assert.equal(report.latency.count, 5000);
  assert.equal(report.days, 30);
});

test('quality scoring trends use confidence, detect declining nodes and recommend fixed actions', () => {
  const history = [
    ...Array.from({ length: 8 }, (_, index) => ({ t: `2026-12-01 0${index}:00:00`, ok: 1, ms: 50 })),
    ...Array.from({ length: 4 }, (_, index) => ({ t: `2026-12-04 0${index}:00:00`, ok: 0, ms: null })),
  ];
  const report = buildHealthAnalytics([
    { id: 'declining', name: 'edge-a', country: 'SG', status: 'dead', fail_streak: 4, history: [...history].reverse() },
    { id: 'isolated', name: 'edge-b', country: 'JP', status: 'unknown', disabled: 1,
      history: [{ t: '2026-12-04 08:00:00', ok: 1, ms: 20, auto_disabled: true }] },
    { id: 'manual', country: 'JP', status: 'dead', disabled: 1,
      history: [{ t: '2026-12-04 08:00:00', ok: 0, auto_disabled: true, manual_disabled: 1 }] },
    { id: 'new', name: 'edge-c', country: 'US', status: 'alive', history: [{ t: '2026-12-04 08:00:00', ok: 1, ms: 20 }] },
  ], 7, NOW);
  assert.equal(report.quality_nodes.find(item => item.id === 'declining')?.action, 'review_isolation');
  assert.ok(report.quality_nodes.find(item => item.id === 'declining')!.drift! < -15);
  assert.equal(report.quality_nodes.find(item => item.id === 'isolated')?.action, 'recovery_probe');
  assert.equal(report.quality_nodes.find(item => item.id === 'manual')?.action, 'observe');
  assert.equal(report.quality_nodes.find(item => item.id === 'new')?.confidence, 10);
  assert.ok(report.trend.some(point => point.quality_score !== null && point.quality_nodes > 0));
  assert.doesNotMatch(JSON.stringify(report.quality_nodes), /server|password|fingerprint|detail/);
});

test('probe aggregation reports bounded day, country and reason buckets without raw node details', () => {
  const rows = [
    { country: 'JP', history: [{ t: '2026-12-04 08:00:00', ok: 1, ms: 12 },
      { t: '2026-12-04 09:00:00', ok: 0, reason: 'timeout' }, { t: '2026-11-01 08:00:00', ok: 0, reason: 'refused' }] },
    { country: 'US', history: '[{"t":"2026-12-04 10:00:00","ok":0,"reason":"dns"}]' },
  ];
  const days = buildProbeAggregates(rows, 7, 'day', NOW);
  assert.equal(days.scanned_probes, 3);
  assert.equal(days.older_samples_ignored, 1);
  assert.equal(days.buckets.find(item => item.key === '2026-12-04')?.probes, 3);
  const reasons = buildProbeAggregates(rows, 7, 'reason', NOW);
  assert.ok(reasons.buckets.some(item => item.key === 'timeout' && item.dead === 1));
  assert.ok(reasons.buckets.some(item => item.key === 'dns' && item.dead === 1));
  assert.doesNotMatch(JSON.stringify(days), /name|server|detail|password/);
});

test('probe aggregate route is admin-only, bounded and validates grouping parameters', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: NOW });
  const rows = [{ country: 'JP', history: '[{"t":"2026-12-04 08:00:00","ok":1,"ms":25}]' }];
  const env = { DB: { prepare: () => ({ all: async () => ({ results: rows }) }) } } as unknown as Env;
  const url = new URL('https://panel.example.invalid/api/analytics/probes?days=7&group=country');
  const unauthenticated = await healthAnalyticsRoutes['GET /api/analytics/probes']({ env, url,
    request: new Request(url), data: {} } as Context);
  assert.equal(unauthenticated.status, 401);
  const admin = { env, url, request: new Request(url), data: {},
    session: { id: 'admin-id', username: 'admin', role: 'admin', version: 'synthetic-version' } } as Context;
  const response = await healthAnalyticsRoutes['GET /api/analytics/probes'](admin);
  assert.equal(response.status, 200);
  const payload = await response.json() as any;
  assert.deepEqual(payload, { ok: true, probes: payload.probes });
  assert.equal(payload.probes.group, 'country');
  assert.ok(Array.isArray(payload.probes.buckets));
  assert.equal(payload.probes.buckets.length, 1);
  assert.deepEqual(payload.probes.buckets[0], {
    key: 'JP', probes: 1, alive: 1, dead: 0, skipped: 0, alive_pct: 100,
    avg_latency_ms: 25, p95_latency_ms: 25, reasons: [{ reason: 'success', count: 1 }],
  });
  for (const query of ['raw=1', 'days=7&days=7', 'group=day&group=country', 'group=', 'days=', 'days=1']) {
    const invalid = { ...admin, url: new URL('?' + query, url) } as Context;
    assert.equal((await healthAnalyticsRoutes['GET /api/analytics/probes'](invalid)).status, 400);
  }
});

for (const report of ['health', 'probes']) {
  test(`${report} cache reuses the same day but rolls the seven-day window at Beijing midnight`, async context => {
    context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T15:59:59Z') });
    const cache = new ApplicationCache();
    let reads = 0;
    const rows = [{ history: [{ t: '2026-12-25 23:59:59', ok: 1, ms: 20 }] }];
    const env = { CLOUD: cache, DB: { prepare: () => ({ all: async () => {
      reads++;
      return { results: rows };
    } }) } } as unknown as Env;
    const sampleCount = async () => report === 'health'
      ? (await healthAnalytics(env, 7)).trend.reduce((total, day) => total + day.checks, 0)
      : (await probeAnalytics(env, 7, 'day')).scanned_probes;

    assert.equal(await sampleCount(), 1);
    context.mock.timers.tick(999);
    assert.equal(await sampleCount(), 1);
    assert.equal(reads, 1);
    context.mock.timers.tick(1);
    assert.equal(await sampleCount(), 0);
    assert.equal(reads, 2);
  });
}

test('quality and probe windows agree at Beijing midnight and exclude unmeasurable probes', () => {
  const rows = [{ history: [
    { t: '2026-11-28 23:59:59', ok: 0 }, { t: '2026-11-29 00:00:00', ok: 1, ms: 25 },
    { t: '2026-11-29 00:00:01', ok: 0, reason: 'udp_unsupported' }, { t: '2026-12-05 20:00:01', ok: 0 },
  ] }];
  const analytics = buildHealthAnalytics(rows, 7, NOW);
  assert.equal(analytics.quality_nodes[0].samples, 1);
  const report = buildProbeAggregates(rows, 7, 'day', NOW);
  assert.equal(report.scanned_probes, 2);
  assert.equal(report.buckets[0].alive_pct, 100);
  assert.equal(report.buckets[0].skipped, 1);
  assert.equal(report.buckets[0].key, analytics.trend[0].day);
});
