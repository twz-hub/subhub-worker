import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import type { Env } from '../src/types.ts';
import { auditExport } from '../src/audit-export.ts';
import { appendAuditLog, auditLogPage, type AdminAuditEvent } from '../src/audit-log.ts';
import { auditRetentionStatus, DEFAULT_AUDIT_RETENTION_POLICY, previewAuditRetention, updateAuditRetentionPolicy } from '../src/audit-retention.ts';
import { appendAuditRetentionHistory, exportAuditRetentionHistory, parseAuditRetentionHistoryExportQuery,
  queryAuditRetentionHistory } from '../src/audit-retention-history.ts';
import { FINGERPRINT_VERSION } from '../src/parser.ts';
import { PublicError } from '../src/util.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application.ts');
const secret = 'synthetic-audit-secret-with-at-least-32-characters';
function fixture(role: 'admin' | 'user') {
  const events: AdminAuditEvent[] = [];
  let failAudit = false;
  const env = { SESSION_SECRET: secret, CLOUD: {
    recordAdminAudit: (event: AdminAuditEvent) => { if (failAudit) throw new Error('PRIVATE_ERROR'); events.push(event); },
    revokeSignedLink: () => {},
  }, DB: { prepare(sql: string) {
    const statement = { bind(..._values: unknown[]) { return statement; }, async first() {
      if (sql.startsWith('SELECT id,username,role,session_version FROM users')) return { id: 'PRIVATE_ID', username: 'PRIVATE_USER', role, session_version: 'v1' };
      if (sql === 'SELECT value FROM settings WHERE key=?') return { value: JSON.stringify(FINGERPRINT_VERSION) };
      if (sql === 'SELECT 1 FROM users LIMIT 1') return { '1': 1 };
      throw new Error('PRIVATE_DATABASE_ERROR');
    } }; return statement;
  } } } as unknown as Env;
  const payload = Buffer.from(JSON.stringify({ id: 'PRIVATE_ID', version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('hex');
  const cookie = `__Host-subhub_panel=${payload}.${signature}`;
  const request = (path: string, data: unknown, authenticated = true) => applicationFetch(new Request('https://panel.invalid' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://panel.invalid', ...(authenticated ? { Cookie: cookie } : {}) },
    body: JSON.stringify(data),
  }), env);
  const read = (path: string, authenticated = true) => applicationFetch(new Request('https://panel.invalid' + path, {
    headers: authenticated ? { Cookie: cookie } : {},
  }), env);
  return { env, events, request, read, failAudit: () => { failAudit = true; } };
}

test('audit coverage endpoint is administrator-only, fixed and read-only', async () => {
  const admin = fixture('admin');
  assert.equal((await admin.read('/api/audit/coverage', false)).status, 401);
  assert.equal((await fixture('user').read('/api/audit/coverage')).status, 403);
  const response = await admin.read('/api/v1/audit/coverage');
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.scope, 'admin_audit_action_coverage');
  assert.equal(body.version, 1);
  assert.equal(body.totalActions, body.actions.length);
  assert.ok(body.actions.some((entry: any) => entry.action === 'POST /api/audit/filter-presets/restore'));
  assert.equal(body.guarantees.queryAndRequestBodyExcluded, true);
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE/);
  assert.deepEqual(admin.events, []);
  assert.equal((await admin.read('/api/audit/coverage?secret=PRIVATE')).status, 400);
  assert.deepEqual(admin.events, []);
});

test('new administrator mutation actions record success, validation, conflict, unavailable and rate-limit outcomes only', async () => {
  const admin = fixture('admin');
  const action = 'POST /api/rate-limits/alerts/report-subscriptions';
  const cloud = admin.env.CLOUD as any;
  cloud.updateRateLimitAlertReportSubscriptions = async () => ({ version: 1, revision: 2 });
  assert.equal((await admin.request('/api/rate-limits/alerts/report-subscriptions', { action: 'update' })).status, 200);
  assert.equal((await admin.request('/api/rate-limits/alerts/report-subscriptions?secret=PRIVATE', {})).status, 400);
  delete cloud.updateRateLimitAlertReportSubscriptions;
  assert.equal((await admin.request('/api/rate-limits/alerts/report-subscriptions', {})).status, 503);
  cloud.updateRateLimitAlertReportSubscriptions = async () => { throw new PublicError('版本冲突'); };
  assert.equal((await admin.request('/api/rate-limits/alerts/report-subscriptions', {})).status, 409);
  cloud.admitApiRequest = () => 7;
  const limited = await admin.request('/api/rate-limits/alerts/report-subscriptions', { action: 'update' });
  assert.equal(limited.status, 429);
  assert.deepEqual(admin.events, [200, 400, 503, 409, 429].map(status => ({ action, status })));
  assert.doesNotMatch(JSON.stringify(admin.events), /PRIVATE|secret|update/);
});

test('audit query exposes inclusive since and matching counts only to administrators without recording reads', async () => {
  const view = fixture('admin');
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  const since = new Date(now).toISOString();
  const event = { action: 'POST /api/settings', status: 200 };
  const state = appendAuditLog(appendAuditLog(null, event, now - 1), event, now);
  view.env.CLOUD!.adminAuditLog = url => auditLogPage(state, url, now);
  for (const prefix of ['/api', '/api/v1']) {
    const path = `${prefix}/audit?since=${since}&until=${since}`;
    assert.equal((await view.read(path, false)).status, 401);
    assert.equal((await fixture('user').read(path)).status, 403);
    const response = await view.read(path);
    assert.equal(response.status, 200);
    const body = await response.json() as ReturnType<typeof auditLogPage>;
    assert.deepEqual(body.filters, { since, until: since, action: null, outcome: null });
    assert.equal(body.matchingEntries, 1);
    assert.deepEqual(body.matchingSummary, { byAction: [{ action: event.action, count: 1 }],
      byActionOutcome: [{ action: event.action, success: 1, rejected: 0, failed: 0, total: 1 }],
      longestFailureRunByAction: [], longestFailureRunElapsedByAction: [], failureRunOutcomesByAction: [],
      byStatus: [{ status: 200, count: 1 }], byOutcome: { success: 1, rejected: 0, failed: 0 },
      byUtcDay: [{ day: '2026-12-12', count: 1, byOutcome: { success: 1, rejected: 0, failed: 0 } }],
      longestFailureRun: null });
    assert.equal(body.retention.retainedEntries, 2);
    assert.deepEqual(body.retention.sequenceGaps, { adjacentGapCount: 0, omittedIdCount: 0, largestGap: null });
    assert.deepEqual(body.retention.recentActivity, { since: '2026-12-11T12:00:00.000Z', until: since,
      entries: 2, byOutcome: { success: 2, rejected: 0, failed: 0 },
      byAction: [{ action: 'POST /api/settings', count: 2 }] });
    assert.deepEqual(body.retention.expiringByAction, []);
    assert.deepEqual(body.entries.map(entry => entry.id), [2]);
    assert.doesNotMatch(JSON.stringify(body), /PRIVATE/);
    const rejected = await view.read(`${prefix}/audit?since=PRIVATE_VALUE`);
    assert.equal(rejected.status, 400);
    assert.doesNotMatch(await rejected.text(), /PRIVATE/);
  }
  assert.deepEqual(view.events, []);
});

test('audit retention API previews exact pruning and atomically applies only the confirmed current sequence', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  const now = Date.now() - 60_000;
  let policy: unknown = { ...DEFAULT_AUDIT_RETENTION_POLICY };
  let state: unknown = null;
  let history: unknown = null;
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 5 * 86_400_000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 2 * 86_400_000);
  admin.env.CLOUD!.auditRetentionPolicy = () => auditRetentionStatus(policy, state, now);
  admin.env.CLOUD!.previewAuditRetentionPolicy = (days, horizonDays) => previewAuditRetention(policy, state, days, now, horizonDays);
  admin.env.CLOUD!.auditRetentionHistory = query => queryAuditRetentionHistory(history, query, now);
  admin.env.CLOUD!.updateAuditRetentionPolicy = async command => {
    const change = updateAuditRetentionPolicy(policy, state, command, now);
    history = appendAuditRetentionHistory(history, { policyRevision: change.policy.revision,
      previousMaxAgeDays: change.result.previousMaxAgeDays, maxAgeDays: change.result.maxAgeDays,
      expectedSequence: change.result.expectedSequence, entriesBeforeApply: change.result.entriesBeforeApply,
      prunedEntries: change.result.prunedEntries, retainedEntries: change.result.retainedEntries }, now).state;
    policy = change.policy;
    state = change.auditLog;
    return { ...change.result, policy: change.policy, status: auditRetentionStatus(policy, state, now).status };
  };
  assert.equal((await user.read('/api/audit/retention-policy?maxAgeDays=3')).status, 403);
  assert.equal((await user.request('/api/audit/retention-policy', {})).status, 403);
  const previewResponse = await admin.read('/api/audit/retention-policy?maxAgeDays=3');
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json() as any;
  assert.equal(preview.dryRun, true);
  assert.equal(preview.entriesToPrune, 1);
  const simulationCsv = await admin.read('/api/audit/retention-policy?maxAgeDays=3&horizonDays=2&format=csv');
  assert.equal(simulationCsv.status, 200, await simulationCsv.clone().text());
  assert.match(simulationCsv.headers.get('Content-Disposition') ?? '', /audit-retention-simulation\.csv/);
  const simulationRows = (await simulationCsv.text()).trim().split('\r\n');
  assert.equal(simulationRows.length, 5);
  assert.match(simulationRows[0], /projected_retained_entries/);
  assert.match(simulationRows[1], /summary/);
  const simulationNdjson = await admin.read('/api/audit/retention-policy?maxAgeDays=3&horizonDays=1&format=ndjson');
  assert.equal(simulationNdjson.status, 200);
  assert.equal((await simulationNdjson.text()).trim().split('\n').length, 3);
  assert.equal((await admin.read('/api/audit/retention-policy?maxAgeDays=3&format=csv&format=json')).status, 400);
  assert.equal((await admin.read('/api/audit/retention-policy?horizonDays=2')).status, 400);
  const applied = await admin.request('/api/audit/retention-policy', { expectedRevision: preview.policy.revision,
    maxAgeDays: 3, expectedSequence: preview.expectedSequence, expectedPrunedEntries: preview.entriesToPrune, confirmed: true });
  assert.equal(applied.status, 200, await applied.clone().text());
  assert.equal((await applied.json() as any).prunedEntries, 1);
  assert.equal(auditRetentionStatus(policy, state, now).status.retainedEntries, 1);
  const historyResponse = await admin.read('/api/audit/retention-policy/audit?maxAgeDays=3&limit=1');
  assert.equal(historyResponse.status, 200, await historyResponse.clone().text());
  const audit = await historyResponse.json() as any;
  assert.equal(audit.scope, 'audit_retention_policy_changes');
  assert.equal(audit.entries.length, 1);
  assert.deepEqual({ previous: audit.entries[0].previousMaxAgeDays, next: audit.entries[0].maxAgeDays,
    pruned: audit.entries[0].prunedEntries, retained: audit.entries[0].retainedEntries },
  { previous: 7, next: 3, pruned: 1, retained: 1 });
  assert.equal((await admin.read('/api/audit/retention-policy/audit?limit=51')).status, 400);
  assert.equal((await admin.read('/api/audit/retention-policy/audit', false)).status, 401);
  const stale = await admin.request('/api/audit/retention-policy', { expectedRevision: 0, maxAgeDays: 1,
    expectedSequence: preview.expectedSequence, expectedPrunedEntries: 1, confirmed: true });
  assert.equal(stale.status, 409);
});

test('retention policy audit export is administrator-only and verifies the exact attachment bytes', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  let history: unknown = null;
  history = appendAuditRetentionHistory(history, { policyRevision: 1, previousMaxAgeDays: 7, maxAgeDays: 3,
    expectedSequence: 2, entriesBeforeApply: 5, prunedEntries: 2, retainedEntries: 3 }, Date.now() - 1000).state;
  admin.env.CLOUD!.exportAuditRetentionHistory = async (query, format) => exportAuditRetentionHistory(history,
    query, format, Date.now());
  const path = '/api/audit/retention-policy/audit/export?format=csv&maxAgeDays=3';
  assert.equal((await admin.read(path, false)).status, 401);
  assert.equal((await user.read(path)).status, 403);
  const response = await admin.read(path);
  assert.equal(response.status, 200, await response.clone().text());
  assert.match(response.headers.get('Content-Disposition') ?? '', /audit-retention-policy-history\.csv/);
  const attachment = Buffer.from(await response.arrayBuffer());
  assert.match(response.headers.get('X-Subhub-Audit-Signature') || '', /^[A-Za-z0-9_-]{43}$/);
  assert.equal(response.headers.get('X-Subhub-Audit-Filename'), 'audit-retention-policy-history.csv');
  assert.equal(response.headers.get('X-Subhub-Audit-Retention-History-Bytes'), String(attachment.length));
  assert.equal(response.headers.get('X-Subhub-Audit-Retention-History-SHA256'), createHash('sha256').update(attachment).digest('hex'));
  assert.equal(response.headers.get('X-Subhub-Audit-Retention-History-Sequence'), '1');
  assert.match(attachment.toString(), /audit_retention_policy_changes/);
  assert.deepEqual(admin.events, [{ action: 'GET /api/audit/retention-policy/audit/export', status: 200 }]);
  assert.equal((await admin.read('/api/audit/retention-policy/audit/export?format=csv&format=json')).status, 400);
  assert.equal((await admin.read('/api/audit/retention-policy/audit/export?format=xml')).status, 400);
  assert.equal(parseAuditRetentionHistoryExportQuery(new URLSearchParams('format=ndjson')).format, 'ndjson');
});

test('audit API supports an after cursor for newer entries while preserving the full match count', async () => {
  const view = fixture('admin');
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 3);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 500 }, now - 2);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 200 }, now - 1);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now);
  view.env.CLOUD!.adminAuditLog = url => auditLogPage(state, url, now);
  for (const prefix of ['/api', '/api/v1']) {
    const response = await view.read(`${prefix}/audit?after=2&limit=1`);
    assert.equal(response.status, 200);
    const body = await response.json() as ReturnType<typeof auditLogPage>;
    assert.deepEqual(body.entries.map(entry => entry.id), [4]);
    assert.equal(body.matchingEntries, 4);
    assert.equal(body.nextCursor, '4');
  }
  assert.equal((await view.read('/api/audit?after=3&before=3')).status, 400);
});

test('audit endpoint applies action prefix and status class before pagination', async () => {
  const view = fixture('admin');
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 4);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 503 }, now - 3);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now - 2);
  state = appendAuditLog(state, { action: 'GET /api/backup', status: 404 }, now - 1);
  view.env.CLOUD!.adminAuditLog = url => auditLogPage(state, url, now);
  const response = await view.read('/api/v1/audit?actionPrefix=POST%20%2Fapi%2F&statusClass=5xx&limit=1');
  assert.equal(response.status, 200);
  const report = await response.json() as any;
  assert.deepEqual(report.entries.map((entry: { id: number }) => entry.id), [3]);
  assert.equal(report.matchingEntries, 2);
  assert.equal(report.nextCursor, '3');
  assert.equal((await view.read('/api/audit?actionPrefix=GET%20%2Fapi%2Fabsent')).status, 400);
  assert.equal((await view.read('/api/audit?statusClass=6xx')).status, 400);
});

test('audit endpoint applies bounded OR selectors and cross-dimension intersections', async () => {
  const view = fixture('admin');
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 3);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 403 }, now - 2);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 500 }, now - 1);
  view.env.CLOUD!.adminAuditLog = url => auditLogPage(state, url, now);
  const response = await view.read('/api/audit?actions=POST%20%2Fapi%2Fsettings,POST%20%2Fapi%2Frestore&outcomes=rejected,success&statuses=200,403&limit=1');
  assert.equal(response.status, 200);
  const report = await response.json() as any;
  assert.equal(report.matchingEntries, 2);
  assert.deepEqual(report.entries.map((entry: { id: number }) => entry.id), [2]);
  assert.deepEqual(report.filters.actions, ['POST /api/restore', 'POST /api/settings']);
  assert.deepEqual(report.filters.outcomes, ['success', 'rejected']);
  assert.deepEqual(report.filters.statuses, [200, 403]);
  assert.equal((await view.read('/api/audit?actions=POST%20%2Fapi%2Fprivate')).status, 400);
  assert.equal((await view.read('/api/audit?action=POST%20%2Fapi%2Fsettings&actions=POST%20%2Fapi%2Fsettings')).status, 400);
});

test('audit query exposes internal sequence-gap sides consistently on page and export APIs', async () => {
  const view = fixture('admin');
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  const state = { version: 1, sequence: 7, entries: [
    { id: 3, at: new Date(now - 3).toISOString(), action: 'POST /api/settings', status: 200 },
    { id: 7, at: new Date(now - 2).toISOString(), action: 'POST /api/restore', status: 500 },
  ] };
  view.env.CLOUD!.adminAuditLog = url => auditLogPage(state, url, now);
  view.env.CLOUD!.exportAdminAudit = async url => auditExport(state, url, now);
  for (const prefix of ['/api', '/api/v1']) {
    const response = await view.read(`${prefix}/audit?gap=before&gapMinMissing=3&gapMaxMissing=3`);
    const download = await view.read(`${prefix}/audit/export?gap=before&gapMinMissing=3&gapMaxMissing=3&scope=entries`);
    assert.equal(response.status, 200);
    assert.equal(download.status, 200);
    const page = await response.json() as any;
    const exportBody = await download.json() as any;
    assert.deepEqual(page.entries.map((entry: { id: number }) => entry.id), [3]);
    assert.deepEqual(exportBody.entries.map((entry: { id: number }) => entry.id), [3]);
    assert.equal(page.filters.gap, 'before');
    assert.equal(exportBody.filters.gap, 'before');
    assert.equal(page.filters.gapMinMissing, 3);
    assert.equal(exportBody.filters.gapMinMissing, 3);
    assert.equal(page.filters.gapMaxMissing, 3);
    assert.equal(exportBody.filters.gapMaxMissing, 3);
    const empty = await (await view.read(`${prefix}/audit?gap=after&gapMinMissing=4`)).json() as any;
    assert.deepEqual(empty.entries, []);
    assert.equal((await view.read(`${prefix}/audit?gap=either&gapMinMissing=4&gapMaxMissing=3`)).status, 400);
    assert.equal((await view.read(`${prefix}/audit?gap=before&gap=after`)).status, 400);
    assert.equal((await view.read(`${prefix}/audit?gapMinMissing=1`)).status, 400);
    assert.equal((await view.read(`${prefix}/audit/export?gap=unknown`)).status, 400);
  }
});

test('only authenticated admin actions are audited, without request bodies or identities', async () => {
  const view = fixture('admin');
  assert.equal((await view.request('/api/users/wipe', { password: 'PRIVATE_PASSWORD' })).status, 409);
  assert.equal((await view.request('/api/subscriptions/signed-link/revoke', { nonce: 'a'.repeat(32) })).status, 200);
  assert.deepEqual(view.events, [{ action: 'POST /api/users/wipe', status: 409 }, { action: 'POST /api/subscriptions/signed-link/revoke', status: 200 }]);
  assert.doesNotMatch(JSON.stringify(view.events), /PRIVATE|password|nonce/);
  assert.equal((await view.request('/api/users/wipe', {}, false)).status, 401);
  assert.equal((await fixture('user').request('/api/users/wipe', {})).status, 403);
  assert.equal((await view.request('/api/unknown', {})).status, 404);
  assert.equal(view.events.length, 2);
});

test('audit failure cannot turn a completed operation into an error', async t => {
  const view = fixture('admin');
  view.failAudit();
  const errors: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { errors.push(args); });
  assert.equal((await view.request('/api/subscriptions/signed-link/revoke', { nonce: 'a'.repeat(32) })).status, 200);
  assert.deepEqual(errors, [['audit_record_deferred']]);
});

test('a pending asynchronous audit sink does not hold the completed request open', async () => {
  const view = fixture('admin');
  view.env.CLOUD!.recordAdminAudit = (() => new Promise<void>(() => {})) as any;
  const response = await Promise.race([
    view.request('/api/subscriptions/signed-link/revoke', { nonce: 'a'.repeat(32) }),
    new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('audit sink blocked request')), 250)),
  ]);
  assert.equal(response.status, 200);
});

test('thrown administrative failures are recorded with status only and preserve sanitized errors', async t => {
  const view = fixture('admin');
  view.env.CLOUD!.revokeSignedLink = () => { throw new Error('PRIVATE_INTERNAL_TOKEN'); };
  const errors: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { errors.push(args); });
  const response = await view.request('/api/subscriptions/signed-link/revoke', { nonce: 'PRIVATE_REQUEST_NONCE' });
  assert.equal(response.status, 500);
  assert.deepEqual(view.events, [{ action: 'POST /api/subscriptions/signed-link/revoke', status: 500 }]);
  assert.deepEqual(errors, [['application_request_failed']]);
  assert.doesNotMatch(await response.text() + JSON.stringify(view.events), /PRIVATE/);
});
