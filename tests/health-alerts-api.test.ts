import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import type { Env } from '../src/types.ts';
import { FINGERPRINT_VERSION } from '../src/parser.ts';
import { evaluateHealthAlerts, previewHealthAlerts, type HealthAlertState } from '../src/health-alerts.ts';
import { parseHealthAlertInboxQuery, queryHealthAlertInbox, readHealthAlertInbox,
  recordHealthAlertInboxEvaluation, updateHealthAlertInbox } from '../src/health-alert-inbox.ts';
import { buildHealthAlertInboxIntegrityReport } from '../src/health-alert-inbox-integrity.ts';
import { matchAlertSubscriptions, readAlertSubscriptions, updateAlertSubscriptions } from '../src/alert-subscriptions.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application.ts');
const secret = 'synthetic-health-alert-session-secret';
const validConfig = { enabled: true, rules: [{ id: 'low-rate', metric: 'success-rate-below', threshold: 80, minSamples: 3, suppressSeconds: 300 }] };

function fixture(role: 'admin' | 'user', config: unknown = validConfig, withCoordinator = true) {
  let healthReads = 0;
  let samples = [0, 0, 0];
  let latencies: Array<number | null> = [null, null, null];
  let configValue = config;
  let state: HealthAlertState | undefined;
  let inboxState: unknown;
  let subscriptionState: unknown;
  const matchModes: boolean[] = [];
  const statements: string[] = [];
  const env = { SESSION_SECRET: secret, DB: { prepare(sql: string) {
    statements.push(sql);
    const statement = { bind(...values: unknown[]) { return statement; },
      async first() {
        if (sql.startsWith('SELECT id,username,role,session_version FROM users')) return { id: 'account', username: 'account', role, session_version: 'v1' };
        if (sql === 'SELECT value FROM settings WHERE key=?') return { value: JSON.stringify(FINGERPRINT_VERSION) };
        if (sql === 'SELECT 1 FROM users LIMIT 1') return { '1': 1 };
        throw new Error('Unexpected query');
      },
      async all() {
        if (sql === 'SELECT key, value FROM settings') return { results: [{ key: 'health_alert_rules', value: JSON.stringify(configValue) }] };
        assert.match(sql, /^SELECT id,CASE WHEN length\(history\)/);
        healthReads++;
        if (!samples.length) return { results: [] };
        return { results: [{ id: 'PRIVATE_NODE', history: JSON.stringify(samples.map((ok, index) => ({
          t: new Date(Date.now() - (index + 1) * 1000).toISOString(), ok, ms: latencies[index] ?? null,
        }))), history_oversized: 0, password: 'PRIVATE_PASSWORD', server: 'PRIVATE_HOST' }] };
      } };
    return statement;
  } } } as unknown as Env;
  if (withCoordinator) env.CLOUD = {
    memo: async (key, ttl, load) => load(),
    previewHealthAlerts: (rules, trends) => previewHealthAlerts(rules, trends, state),
    evaluateHealthAlerts: (rules, trends) => {
      const result = evaluateHealthAlerts(rules, trends, state);
      state = JSON.parse(JSON.stringify(result.state));
      return result.report;
    },
    evaluateHealthAlertsWithInbox: async (rules, trends) => {
      const result = evaluateHealthAlerts(rules, trends, state);
      const update = recordHealthAlertInboxEvaluation(inboxState, result.report);
      state = JSON.parse(JSON.stringify(result.state));
      if (update.changed) inboxState = structuredClone(update.state);
      return result.report;
    },
    healthAlertInbox: query => queryHealthAlertInbox(inboxState, query),
    healthAlertInboxIntegrity: () => buildHealthAlertInboxIntegrityReport(inboxState),
    updateHealthAlertInbox: async command => {
      const update = updateHealthAlertInbox(inboxState, command);
      if (update?.changed) inboxState = structuredClone(update.state);
      return update;
    },
    alertSubscriptions: async () => readAlertSubscriptions(subscriptionState),
    updateAlertSubscriptions: async command => {
      const change = updateAlertSubscriptions(subscriptionState, command);
      if (change) subscriptionState = structuredClone(change.state);
      return change;
    },
    matchAlertSubscriptions: (events, recordAudit = true) => {
      matchModes.push(recordAudit);
      return matchAlertSubscriptions(subscriptionState, events);
    },
  } as Env['CLOUD'];
  const payload = Buffer.from(JSON.stringify({ id: 'account', version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('hex');
  const request = (authorized = true, query = '', prefix = '/api', method = 'GET', body?: unknown, fetchSite?: string, origin?: string) => applicationFetch(new Request(`https://panel.example.invalid${prefix}/health/alerts${query}`, {
    method,
    headers: { ...(authorized ? { Cookie: `__Host-subhub_panel=${payload}.${signature}` } : {}),
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}), ...(fetchSite ? { 'Sec-Fetch-Site': fetchSite } : {}),
      ...(origin ? { Origin: origin } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env);
  const requestPath = (path: string, authorized = true, method = 'GET', body?: unknown) => applicationFetch(new Request(`https://panel.example.invalid${path}`, {
    method,
    headers: { ...(authorized ? { Cookie: `__Host-subhub_panel=${payload}.${signature}` } : {}),
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env);
  return { request, requestPath, env, reads: () => healthReads, statements, state: () => state, inboxState: () => inboxState, matchModes,
    setSamples(values: number[]) { samples = values; }, setLatencies(values: Array<number | null>) { latencies = values; },
    setConfig(value: unknown) { configValue = value; },
    setInboxState(value: unknown) { inboxState = value; } };
}

test('candidate alert rules preview is admin-only and never consumes incident state', async () => {
  const view = fixture('admin');
  const candidate = { enabled: true, rules: [{ id: 'candidate', metric: 'success-rate-below', threshold: 90, minSamples: 3, suppressSeconds: 300 }] };
  assert.equal((await view.request(false, '/preview', '/api', 'POST', candidate)).status, 401);
  const response = await view.request(true, '/preview', '/api', 'POST', candidate);
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json() as any;
  assert.equal(result.preview, true);
  assert.equal(result.evaluations[0].ruleId, 'candidate');
  assert.deepEqual(result.notifications, []);
  assert.equal(view.state(), undefined);
});

test('health alert route denies anonymous and ordinary users before history reads', async () => {
  for (const authorized of [false, true]) {
    const view = fixture('user');
    const response = await view.request(authorized);
    assert.equal(response.status, authorized ? 403 : 401);
    assert.equal((await view.request(authorized, '?preview=1', '/api/v1')).status, authorized ? 403 : 401);
    assert.equal(view.reads(), 0);
  }
});

test('invalid server channel policy fails before reading alert history and never echoes the secret', async () => {
  const view = fixture('admin');
  view.env.ALERT_CHANNEL_POLICY_JSON = '{"version":1,"enabled":true,"endpoint":"PRIVATE_CHANNEL_SECRET"';
  const response = await view.request(true);
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /PRIVATE_CHANNEL_SECRET/);
  assert.equal(view.reads(), 0);
  assert.deepEqual(view.state(), undefined);
});

test('enabled channel policy requires persistent routing before evaluating health evidence', async () => {
  const view = fixture('admin', validConfig, false);
  view.env.ALERT_CHANNEL_POLICY_JSON = JSON.stringify({ version: 1, enabled: true, channels: [{ id: 'operations',
    kind: 'log', enabled: true, priority: 1, codes: ['HEALTH_SUCCESS_RATE_LOW'], dedupeSeconds: 60,
    suppressSeconds: 300, endpoint: null }] });
  const response = await view.request(true);
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /endpoint|operations/);
  assert.equal(view.reads(), 0);
  assert.deepEqual(view.state(), undefined);
});

test('preview shows prospective alerts and recoveries without consuming them or updating incidents', async () => {
  const view = fixture('admin');
  const preview = async () => {
    const response = await view.request(true, '?ids=PRIVATE_NODE&preview=1&days=7', '/api/v1');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Cache-Control') || '', /no-store/);
    const result = await response.json() as any;
    assert.equal(result.preview, true);
    assert.deepEqual(result.notifications, []);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|password|server|signature/);
    return result;
  };
  const prospective = await preview();
  assert.deepEqual(prospective.wouldNotify, ['HEALTH_SUCCESS_RATE_LOW']);
  assert.deepEqual(view.matchModes, [false]);
  assert.deepEqual(prospective.summary, { rules: 1, matchedRules: 1, matchedRuleNodePairs: 1, unknownRules: 0,
    nodeImpact: { matched: 1, multipleRules: 0, unknownWithoutMatch: 0, clear: 0, unevaluated: 0 },
    recoveryPendingRules: 0, suppressedRules: 0, notifyingRules: 1, notificationCodes: 1 });
  assert.equal(prospective.active[0].notify, false);
  assert.equal(prospective.active[0].wouldNotify, true);
  assert.deepEqual(prospective.active[0].suppressionEndProjection,
    { afterMs: 300_000, matchedEvidenceValid: 1, matchedEvidenceExpired: 0 });
  assert.deepEqual(Object.keys(prospective.active[0].matchedEvidenceAgeMs).sort(), ['median', 'oldest', 'p90']);
  assert.ok(prospective.active[0].matchedEvidenceAgeMs.oldest >= prospective.active[0].matchedEvidenceAgeMs.p90);
  assert.deepEqual(prospective.evaluations[0].thresholdApproach,
    { margin: 8, approachingNodes: 0, closestGap: null });
  assert.deepEqual(prospective.evaluations[0].evidenceExpiry,
    { withinHour: 0, matchedWithinHour: 0, firstInMs: 86_400_001 - prospective.evaluations[0].oldestEligibleEvidenceAgeMs });
  assert.deepEqual(prospective.evaluations[0].retestPlan,
    { minimumMeasurements: 0, unestimatedNodes: 0, byMinimum: [] });
  assert.deepEqual(prospective.evaluations[0].matchedThresholdExcess, { max: 80, median: 80, p90: 80 });
  assert.equal(view.state(), undefined);
  const opened = await (await view.request(true, '?preview=0')).json() as any;
  assert.deepEqual(opened.notifications, prospective.wouldNotify);
  assert.deepEqual(opened.summary.nodeImpact, prospective.summary.nodeImpact);
  assert.equal(opened.evaluations[0].evidenceExpiry.firstInMs, 86_400_001 - opened.evaluations[0].oldestEligibleEvidenceAgeMs);
  assert.deepEqual(opened.evaluations[0].retestPlan, prospective.evaluations[0].retestPlan);
  assert.deepEqual(opened.evaluations[0].matchedThresholdExcess, prospective.evaluations[0].matchedThresholdExcess);
  assert.equal(opened.active[0].notify, true);
  assert.deepEqual(opened.active[0].suppressionEndProjection, prospective.active[0].suppressionEndProjection);
  assert.equal('preview' in opened || 'wouldNotify' in opened.active[0], false);
  const original = structuredClone(view.state());
  const repeated = await preview();
  assert.deepEqual(repeated.wouldNotify, []);
  assert.equal(repeated.active[0].suppressed, true);
  assert.equal(repeated.summary.suppressedRules, 1);
  assert.deepEqual(repeated.summary.nodeImpact, opened.summary.nodeImpact);
  assert.equal(repeated.summary.notifyingRules, 0);
  assert.equal(repeated.active[0].wouldNotify, false);
  assert.deepEqual(repeated.active[0].suppressionEndProjection,
    { afterMs: repeated.active[0].suppressionRemainingMs, matchedEvidenceValid: 1, matchedEvidenceExpired: 0 });
  view.setSamples([1]);
  const incomplete = await preview();
  assert.equal(incomplete.evaluations[0].incidentStatus, 'recovery_pending');
  assert.deepEqual(incomplete.evaluations[0].retestPlan,
    { minimumMeasurements: 2, unestimatedNodes: 0, byMinimum: [{ measurements: 2, nodes: 1 }] });
  assert.deepEqual((await (await view.request()).json() as any).evaluations[0].retestPlan, incomplete.evaluations[0].retestPlan);
  assert.deepEqual(view.state(), original);
  assert.equal((view.inboxState() as any)?.entries[0]?.status, 'open');
  view.setSamples([1, 1, 1]);
  const recovery = await preview();
  assert.deepEqual(recovery.wouldNotify, ['HEALTH_SUCCESS_RATE_RECOVERED']);
  assert.equal(recovery.evaluations[0].incidentStatus, 'recovered');
  assert.deepEqual(recovery.evaluations[0].retestPlan,
    { minimumMeasurements: 0, unestimatedNodes: 0, byMinimum: [] });
  assert.deepEqual(recovery.summary.nodeImpact, { matched: 0, multipleRules: 0, unknownWithoutMatch: 0, clear: 1, unevaluated: 0 });
  assert.deepEqual(recovery.evaluations[0].thresholdApproach, { margin: 8, approachingNodes: 0, closestGap: 20 });
  assert.deepEqual(view.state(), original);
  assert.deepEqual((await (await view.request()).json() as any).notifications, recovery.wouldNotify);
  assert.equal(view.state()?.rules[0].active, false);
  assert.ok(view.statements.every(sql => sql.startsWith('SELECT ')));
});

test('health alert inbox is admin-only, records only real evaluations and applies revision-guarded actions', async () => {
  const view = fixture('admin');
  const path = '/api/health/alerts/inbox';
  assert.equal((await view.requestPath(path, false)).status, 401);
  const ordinary = fixture('user');
  assert.equal((await ordinary.requestPath(path)).status, 403);
  assert.equal((await view.request(true, '?preview=1')).status, 200);
  assert.equal(view.inboxState(), undefined);
  const real = await view.request(true, '?preview=0');
  assert.equal(real.status, 200);
  let page = await view.requestPath(path);
  assert.equal(page.status, 200);
  let body = await page.json() as any;
  assert.equal(body.total, 1);
  assert.equal(body.entries[0].code, 'HEALTH_SUCCESS_RATE_LOW');
  assert.equal(body.entries[0].status, 'open');
  assert.equal(body.entries[0].occurrences, 1);
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE|password|server|ruleId|nodeIds/);
  await view.request(true, '?preview=0');
  body = await (await view.requestPath(path + '?status=open&limit=1')).json() as any;
  assert.equal(body.entries[0].occurrences, 2);
  const incident = body.entries[0];
  const actionPath = path + '/actions';
  const command = { action: 'acknowledge', id: incident.id, expectedStateRevision: body.revision,
    expectedRevision: incident.revision };
  assert.equal((await view.requestPath(actionPath, false, 'POST', command)).status, 401);
  const stale = await view.requestPath(actionPath, true, 'POST', { ...command, expectedRevision: incident.revision + 1 });
  assert.equal(stale.status, 409, await stale.clone().text());
  assert.equal((await view.requestPath(actionPath + '?unexpected=1', true, 'POST', command)).status, 400);
  const acknowledged = await view.requestPath(actionPath, true, 'POST', command);
  assert.equal(acknowledged.status, 200, await acknowledged.clone().text());
  const result = await acknowledged.json() as any;
  assert.equal(result.incident.status, 'acknowledged');
  assert.equal(result.incident.audit.at(-1).actor, 'admin');
  view.setSamples([1, 1, 1]);
  await view.request(true, '?preview=0');
  body = await (await view.requestPath(path)).json() as any;
  assert.equal(body.entries[0].status, 'recovered');
  assert.equal(body.entries[0].audit.at(-1).action, 'recovered');
});

test('health alert inbox integrity is admin-only, read-only, downloadable and fails closed', async () => {
  const view = fixture('admin');
  const path = '/api/health/alerts/inbox/integrity';
  assert.equal((await view.requestPath(path, false)).status, 401);
  assert.equal((await fixture('user').requestPath(path)).status, 403);
  let response = await view.requestPath(path);
  assert.equal(response.status, 200, await response.clone().text());
  let body = await response.json() as any;
  assert.equal(body.ok, true);
  assert.equal(body.integrity, 'verified');
  assert.equal(body.retainedIncidents, 0);
  assert.equal(view.inboxState(), undefined);

  await view.request(true, '?preview=0');
  response = await view.requestPath(path);
  body = await response.json() as any;
  assert.equal(body.integrity, 'verified');
  assert.equal(body.retainedIncidents, 1);
  assert.equal(body.checks.audit.statusAligned, true);
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE|password|server|ruleId|nodeIds/);
  for (const format of ['json', 'ndjson', 'csv']) {
    const download = await view.requestPath(`${path}?format=${format}`);
    assert.equal(download.status, 200, await download.clone().text());
    assert.match(download.headers.get('Content-Disposition') || '', /health-alert-inbox-integrity/);
    assert.ok(download.headers.get('X-Subhub-Health-Alert-Inbox-Integrity-SHA256'));
    assert.ok(download.headers.get('X-Subhub-Health-Alert-Inbox-Integrity-Bytes'));
    assert.equal(download.headers.get('X-Subhub-Health-Alert-Inbox-Integrity'), 'verified');
  }
  assert.equal((await view.requestPath(`${path}?format=xml`)).status, 400);
  view.setInboxState({ version: 2, revision: 1, sequence: 1,
    entries: [{ ...(view.inboxState() as any).entries[0], status: 'acknowledged' }] });
  response = await view.requestPath(path);
  assert.equal(response.status, 503);
  body = await response.json() as any;
  assert.equal(body.ok, false);
  assert.equal(body.report.integrity, 'invalid');
  assert.ok(body.report.reasons.includes('AUDIT_STATUS_MISMATCH'));
  assert.equal((await view.requestPath(`${path}?format=csv`)).status, 503);
});

test('health alert inbox batches mixed actions atomically with one revision increment', async () => {
  const view = fixture('admin');
  const now = Date.now();
  const opened = recordHealthAlertInboxEvaluation(undefined, {
    active: [{ code: 'HEALTH_SUCCESS_RATE_LOW', matchedNodes: 2 }, { code: 'HEALTH_LATENCY_HIGH', matchedNodes: 1 }],
    notifications: [], evaluations: [
      { ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', incidentStatus: 'ongoing' },
      { ruleId: 'latency', code: 'HEALTH_LATENCY_HIGH', incidentStatus: 'ongoing' },
    ],
  }, now).state;
  view.setInboxState(opened);
  const [rate, latency] = opened.entries;
  const command = { action: 'batch', expectedStateRevision: opened.revision, items: [
    { action: 'resolve', id: rate.id, expectedRevision: rate.revision, confirmed: true },
    { action: 'snooze', id: latency.id, expectedRevision: latency.revision, until: now + 120_000 },
  ] };
  const path = '/api/health/alerts/inbox/actions';
  const response = await view.requestPath(path, true, 'POST', command);
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json() as any;
  assert.deepEqual(result.incidents.map((entry: any) => [entry.id, entry.status]), [
    [rate.id, 'resolved'], [latency.id, 'snoozed'],
  ]);
  assert.equal(result.state.revision, opened.revision + 1);
  assert.equal(result.state.entries.find((entry: any) => entry.id === rate.id).revision, result.state.revision);
  assert.equal(result.state.entries.find((entry: any) => entry.id === latency.id).revision, result.state.revision);
  assert.equal(view.inboxState() && (view.inboxState() as any).revision, result.state.revision);

  const currentRate = result.state.entries.find((entry: any) => entry.id === rate.id);
  const currentLatency = result.state.entries.find((entry: any) => entry.id === latency.id);
  const staleItemBatch = { action: 'batch', expectedStateRevision: result.state.revision, items: [
    { action: 'acknowledge', id: currentLatency.id, expectedRevision: currentLatency.revision },
    { action: 'acknowledge', id: currentRate.id, expectedRevision: currentRate.revision + 1 },
  ] };
  const staleItem = await view.requestPath(path, true, 'POST', staleItemBatch);
  assert.equal(staleItem.status, 409, await staleItem.clone().text());
  assert.deepEqual(view.inboxState(), result.state);

  const stale = await view.requestPath(path, true, 'POST', command);
  assert.equal(stale.status, 409, await stale.clone().text());
  assert.equal((view.inboxState() as any).revision, result.state.revision);
});

test('health alert inbox can find a continuing incident by its recent occurrence time', async () => {
  const view = fixture('admin');
  const firstSeenAt = Date.now() - 86_400_000;
  view.setInboxState(recordHealthAlertInboxEvaluation(undefined, {
    active: [{ code: 'HEALTH_SUCCESS_RATE_LOW', matchedNodes: 1 }], notifications: [],
    evaluations: [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', incidentStatus: 'ongoing' }],
  }, firstSeenAt).state);

  const evaluated = await view.request(true, '?preview=0');
  assert.equal(evaluated.status, 200, await evaluated.clone().text());
  const lastSeenAt = (view.inboxState() as any).entries[0].lastSeenAt as number;
  assert.ok(lastSeenAt > firstSeenAt);
  const recentPoint = new Date(lastSeenAt).toISOString();
  const recent = await view.requestPath('/api/health/alerts/inbox?' + new URLSearchParams({
    lastSeenFrom: recentPoint, lastSeenThrough: recentPoint,
  }));
  assert.equal(recent.status, 200);
  assert.deepEqual((await recent.json() as any).entries.map((entry: any) => entry.id), [1]);

  const firstSeenPoint = new Date(firstSeenAt).toISOString();
  const originalWindow = await view.requestPath('/api/health/alerts/inbox?' + new URLSearchParams({
    from: firstSeenPoint, through: firstSeenPoint,
  }));
  assert.equal(originalWindow.status, 200);
  assert.deepEqual((await originalWindow.json() as any).entries.map((entry: any) => entry.id), [1]);

  const noFirstOccurrence = await view.requestPath('/api/health/alerts/inbox?' + new URLSearchParams({
    from: recentPoint, through: recentPoint, lastSeenFrom: recentPoint, lastSeenThrough: recentPoint,
  }));
  assert.equal(noFirstOccurrence.status, 200);
  assert.deepEqual((await noFirstOccurrence.json() as any).entries, []);
});

test('health alert inbox rejects malformed cursors and returns 503 for corrupt persisted state', async () => {
  const view = fixture('admin');
  for (const query of ['unknown=1', 'limit=0', 'beforeId=0', 'status=private',
    'from=2026-12-18T12%3A00%3A00.000Z&through=2026-12-18T11%3A00%3A00.000Z',
    'lastSeenFrom=2026-12-18T12%3A00%3A00.000Z&lastSeenThrough=2026-12-18T11%3A00%3A00.000Z',
    'lastSeenFrom=2026-12-18T11%3A00%3A00.000Z&lastSeenFrom=2026-12-18T12%3A00%3A00.000Z']) {
    assert.equal((await view.requestPath('/api/health/alerts/inbox?' + query)).status, 400, query);
  }
  const parsed = parseHealthAlertInboxQuery(new URLSearchParams('limit=1'));
  assert.equal(parsed.limit, 1);
  view.env.CLOUD!.healthAlertInbox = () => queryHealthAlertInbox({ version: 1, revision: 0, sequence: 0,
    entries: [{ invalid: true }] }, parsed);
  const corrupt = await view.requestPath('/api/health/alerts/inbox');
  assert.equal(corrupt.status, 503);
});

test('a failed inbox commit leaves health alert suppression state unchanged', async () => {
  const view = fixture('admin');
  view.setInboxState(null);
  const failed = await view.request(true, '?preview=0');
  assert.equal(failed.status, 503, await failed.clone().text());
  assert.equal(view.state(), undefined);
  assert.equal(view.inboxState(), null);
});

test('preview validates selection and never falls back to a stateful coordinator method', async () => {
  const view = fixture('admin');
  for (const query of ['preview=', 'preview=01', 'preview=2', 'preview=true', 'preview=1&preview=1', 'preview=0&preview=1',
    'preview=1&limit=101', 'preview=1&days=2', 'preview=1&extra=1', 'preview=1&ids=node&after=node']) {
    assert.equal((await view.request(true, '?' + query)).status, 400, query);
  }
  delete view.env.CLOUD!.previewHealthAlerts;
  assert.equal((await view.request(true, '?preview=1')).status, 503);
  assert.equal(view.reads(), 0);
  assert.equal(view.state(), undefined);
  const offline = fixture('admin', validConfig, false);
  assert.equal((await offline.request(true, '?preview=1')).status, 503);
  assert.equal(offline.reads(), 0);
  const disabled = fixture('admin', { enabled: false, rules: [] }, false);
  const body = await (await disabled.request(true, '?preview=1')).json() as any;
  assert.equal(body.enabled, false);
  assert.equal(body.preview, true);
  assert.deepEqual([body.notifications, body.wouldNotify, body.active, body.evaluations], [[], [], [], []]);
});

test('administrator alert evaluation persists suppression without exposing nodes or D1 writes', async () => {
  const view = fixture('admin');
  const first = await view.request();
  assert.equal(first.status, 200);
  assert.match(first.headers.get('Cache-Control') || '', /no-store/);
  const firstBody = await first.json() as any;
  assert.deepEqual(firstBody.notifications, ['HEALTH_SUCCESS_RATE_LOW']);
  assert.equal(firstBody.active[0].notify, true);
  assert.equal(firstBody.active[0].matchedNodes, 1);
  assert.equal(firstBody.evaluations[0].incidentStatus, 'opened');
  assert.equal(firstBody.evaluations[0].incidentLastNotifiedAt, firstBody.evaluatedAt);
  assert.deepEqual(firstBody.evaluations[0].thresholdApproach,
    { margin: 8, approachingNodes: 0, closestGap: null });
  const second = await (await view.request()).json() as any;
  assert.deepEqual(second.notifications, []);
  assert.equal(second.active[0].suppressed, true);
  assert.equal(second.evaluations[0].incidentStatus, 'ongoing');
  assert.equal(second.evaluations[0].incidentLastNotifiedAt, firstBody.evaluatedAt);
  assert.equal(view.state()?.rules.length, 1);
  assert.doesNotMatch(JSON.stringify([firstBody, second, view.state()]), /PRIVATE|password|server/);
  assert.ok(view.statements.every(sql => sql.startsWith('SELECT ')));
});

test('stateful health alert evaluation rejects cross-site requests before changing suppression or inbox state', async () => {
  const view = fixture('admin');
  const sameSite = await view.request(true, '?preview=0', '/api', 'GET', undefined, 'same-site');
  assert.equal(sameSite.status, 403);
  assert.equal(view.state(), undefined);
  assert.equal(view.inboxState(), undefined);
  assert.equal(view.reads(), 0);
  const crossOrigin = await view.request(true, '?preview=0', '/api', 'GET', undefined, undefined, 'https://attacker.example.invalid');
  assert.equal(crossOrigin.status, 403);
  const sameOrigin = await view.request(true, '?preview=0', '/api', 'GET', undefined, 'same-origin');
  assert.equal(sameOrigin.status, 200);
});

test('administrator can distinguish an empty alert page from confirmed recovery', async () => {
  const view = fixture('admin');
  const opened = await (await view.request()).json() as any;
  const initialState = view.state();
  view.setSamples([]);
  const pending = await (await view.request()).json() as any;
  assert.equal(pending.nodeCount, 0);
  assert.deepEqual(pending.active, []);
  assert.deepEqual(pending.notifications, []);
  assert.equal(pending.evaluations[0].incidentStatus, 'recovery_pending');
  assert.equal(pending.evaluations[0].incidentLastNotifiedAt, opened.evaluatedAt);
  assert.equal(pending.evaluations[0].incidentResetByRuleChange, false);
  assert.deepEqual(view.state(), initialState);

  view.setSamples([1, 1, 1]);
  const recovered = await (await view.request()).json() as any;
  assert.equal(recovered.evaluations[0].incidentStatus, 'recovered');
  assert.equal(recovered.evaluations[0].incidentLastNotifiedAt, opened.evaluatedAt);
  assert.deepEqual(recovered.active, []);
  assert.deepEqual(recovered.notifications, ['HEALTH_SUCCESS_RATE_RECOVERED']);
  assert.equal(view.state()?.rules[0].active, false);
  assert.doesNotMatch(JSON.stringify([pending, recovered]), /PRIVATE|password|server|signature/);
  assert.equal(view.reads(), 3);
  assert.ok(view.statements.every(sql => sql.startsWith('SELECT ')));
});

test('policy disable closes the old inbox incident and re-enable starts a distinct incident', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-21T12:00:00.000Z') });
  const view = fixture('admin');
  const opened = await (await view.request()).json() as any;
  assert.equal(opened.evaluations[0].incidentStatus, 'opened');
  let page = await (await view.requestPath('/api/health/alerts/inbox')).json() as any;
  assert.deepEqual(page.entries.map((entry: any) => [entry.id, entry.status]), [[1, 'open']]);

  view.setConfig({ enabled: false, rules: [] });
  const disabled = await (await view.request()).json() as any;
  assert.deepEqual(disabled.policyResets, [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'alerts_disabled' }]);
  assert.deepEqual(disabled.notifications, []);
  page = await (await view.requestPath('/api/health/alerts/inbox?status=policy_changed')).json() as any;
  assert.deepEqual(page.entries.map((entry: any) => [entry.id, entry.status, entry.policyChangedAt]),
    [[1, 'policy_changed', Date.parse(disabled.evaluatedAt)]]);
  assert.deepEqual(page.entries[0].policyChanges, [{ ruleId: 'low-rate', reason: 'alerts_disabled' }]);
  assert.deepEqual(page.entries[0].audit.at(-1), { action: 'policy_changed', at: Date.parse(disabled.evaluatedAt), actor: 'system' });

  view.setConfig(validConfig);
  const reenabled = await (await view.request()).json() as any;
  assert.deepEqual(reenabled.notifications, ['HEALTH_SUCCESS_RATE_LOW']);
  page = await (await view.requestPath('/api/health/alerts/inbox')).json() as any;
  assert.deepEqual(page.entries.map((entry: any) => [entry.id, entry.status]), [[2, 'open'], [1, 'policy_changed']]);
});

test('changing an active rule signature terminates its inbox event before opening the replacement', async () => {
  const view = fixture('admin');
  await view.request();
  view.setConfig({ enabled: true, rules: [{ ...validConfig.rules[0], threshold: 70 }] });
  const changed = await (await view.request()).json() as any;
  assert.deepEqual(changed.policyResets, [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'rule_changed' }]);
  assert.deepEqual(changed.notifications, ['HEALTH_SUCCESS_RATE_LOW']);
  const inbox = await (await view.requestPath('/api/health/alerts/inbox')).json() as any;
  assert.deepEqual(inbox.entries.map((entry: any) => [entry.id, entry.status]), [[2, 'open'], [1, 'policy_changed']]);
  assert.deepEqual(inbox.entries[1].policyChanges, [{ ruleId: 'low-rate', reason: 'rule_changed' }]);
});

test('enabled configuration requires persistent coordinator and invalid stored rules default disabled', async () => {
  const uncoordinated = fixture('admin', validConfig, false);
  assert.equal((await uncoordinated.request()).status, 503);
  assert.equal(uncoordinated.reads(), 0);
  const invalid = fixture('admin', { enabled: true, rules: [{ arbitrary: 'PRIVATE_SETTING' }] }, false);
  const response = await invalid.request();
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.enabled, false);
  assert.deepEqual(body.notifications, []);
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE/);
});

test('alert subscriptions are admin-managed and filter live and preview notifications', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  const path = '/api/health/alert-subscriptions';
  assert.equal((await admin.requestPath(path, false)).status, 401);
  assert.equal((await user.requestPath(path)).status, 403);
  const created = await admin.requestPath(path, true, 'POST', { action: 'create', expectedStateRevision: 0,
    id: 'low-rate', name: 'Low success rate', enabled: true, codes: ['HEALTH_SUCCESS_RATE_LOW'], minimumSeverity: 'alert' });
  assert.equal(created.status, 200, await created.clone().text());
  const state = (await created.json() as any).state;
  assert.equal(state.revision, 1);
  assert.equal((await admin.requestPath(path)).status, 200);
  assert.equal((await user.requestPath(path, true, 'POST', { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'low-rate', enabled: false })).status, 403);

  const preview = await admin.request(true, '?preview=1&days=7');
  assert.equal(preview.status, 200);
  const previewBody = await preview.json() as any;
  assert.deepEqual(previewBody.notifications, []);
  assert.deepEqual(previewBody.subscriptionRouting.routes.map((route: any) => [route.subscriptionId, route.code]),
    [['low-rate', 'HEALTH_SUCCESS_RATE_LOW']]);
  assert.equal(previewBody.subscriptionRouting.routes[0].severity, 'alert');
  const conflict = await admin.requestPath(path, true, 'POST', { action: 'update', expectedStateRevision: 1,
    expectedRevision: 9, id: 'low-rate', enabled: false });
  assert.equal(conflict.status, 409);
  const muted = await admin.requestPath(path, true, 'POST', { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'low-rate', minimumSeverity: 'critical' });
  assert.equal(muted.status, 200, await muted.clone().text());
  const quiet = await (await admin.request(true, '?preview=1&days=7')).json() as any;
  assert.deepEqual(quiet.subscriptionRouting.routes, []);
  assert.equal(quiet.subscriptionRouting.matched, 0);
  assert.deepEqual(admin.matchModes, [false, false]);
});

test('latency alert subscriptions use the monitor alert severity instead of being silently filtered', async () => {
  const view = fixture('admin', { enabled: true, rules: [{ id: 'high-latency', metric: 'latency-above', threshold: 1000,
    minSamples: 3, suppressSeconds: 300 }] });
  view.setSamples([1, 1, 1]);
  view.setLatencies([2000, 2500, 3000]);
  const created = await view.requestPath('/api/health/alert-subscriptions', true, 'POST', { action: 'create', expectedStateRevision: 0,
    id: 'latency', name: 'Latency alerts', enabled: true, codes: ['HEALTH_LATENCY_HIGH'], minimumSeverity: 'alert' });
  assert.equal(created.status, 200, await created.clone().text());
  const preview = await view.request(true, '?preview=1&days=7');
  assert.equal(preview.status, 200, await preview.clone().text());
  const report = await preview.json() as any;
  assert.deepEqual(report.wouldNotify, ['HEALTH_LATENCY_HIGH']);
  assert.deepEqual(report.subscriptionRouting.routes.map((route: any) => [route.code, route.severity]), [['HEALTH_LATENCY_HIGH', 'alert']]);
  const live = await view.request(true, '?days=7');
  assert.equal(live.status, 200, await live.clone().text());
  assert.deepEqual(view.matchModes, [false, true]);
});
