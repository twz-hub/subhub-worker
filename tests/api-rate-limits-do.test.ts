import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { API_RATE_LIMITS, type apiRateLimitView, type ApiRateLimitState } from '../src/api-rate-limits';
import { FINGERPRINT_VERSION } from '../src/parser';
import type { Env } from '../src/types';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true };
    if (specifier === 'cloudflare:sockets') return { url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET")}', shortCircuit: true };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');
const origin = 'https://panel.example.invalid';

function fixture(context: TestContext, overrides: Partial<Env> = {}) {
  context.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash', '0005_backup_integrity']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('private-owner', 'private-username', 'unused', 'admin', '', 'v1');
  sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('private-user', 'private-user-name', 'unused', 'user', '', 'v1');
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', JSON.stringify(FINGERPRINT_VERSION));
  const changes = () => Number(sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const execute = (sql: string, args: any[]) => {
    const before = changes(), results = sqlite.prepare(sql).all(...args);
    return { results, success: true, meta: { changes: changes() - before, rows_written: changes() - before, rows_read: results.length } };
  };
  const db = { prepare(sql: string) {
    let args: any[] = [];
    const statement = { bind(...values: any[]) { args = values; return statement; },
      all: async () => execute(sql, args), run: async () => execute(sql, args), first: async () => execute(sql, args).results[0] ?? null };
    return statement;
  } };
  const stored = new Map<string, unknown>();
  let alarm: number | null = null;
  let failTransactionPutKey: string | null = null;
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[] | string) => typeof keys === 'string' ? structuredClone(stored.get(keys))
      : new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
    put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
    delete: async (keys: string[]) => { for (const key of keys) stored.delete(key); },
    transaction: async (operation: (transaction: any) => Promise<unknown>) => {
      const working = new Map([...stored].map(([key, value]) => [key, structuredClone(value)]));
      const transaction = {
        get: async (keys: string | string[]) => typeof keys === 'string' ? structuredClone(working.get(keys))
          : new Map(keys.filter(key => working.has(key)).map(key => [key, structuredClone(working.get(key))])),
        put: async (values: Record<string, unknown>) => {
          if (failTransactionPutKey && Object.hasOwn(values, failTransactionPutKey)) {
            failTransactionPutKey = null;
            throw new Error('INJECTED_TRANSACTION_FAILURE');
          }
          for (const [key, value] of Object.entries(values)) working.set(key, structuredClone(value));
        },
        delete: async (keys: string | string[]) => { for (const key of typeof keys === 'string' ? [keys] : keys) working.delete(key); },
      };
      const result = await operation(transaction);
      stored.clear();
      for (const [key, value] of working) stored.set(key, structuredClone(value));
      return result;
    },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const secret = 'synthetic-api-rate-do-secret-at-least-32-characters';
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false', ...overrides } as unknown as Env;
  let coordinator = new SubHubCoordinator(state, env);
  return { stored, changes, alarm: () => alarm, failNextTransactionPut(key: string) { failTransactionPutKey = key; },
    cloud: async () => { await (coordinator as any).ready; return (coordinator as any).application.CLOUD; },
    wake: async () => (coordinator as any).wake(), runAlarm: async () => (coordinator as any).alarm(),
    restart() { coordinator = new SubHubCoordinator(state, env); },
    call(path: string, body?: unknown, account = 'private-owner') {
      const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
      const headers = new Headers({ Origin: origin, Cookie: '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex') });
      if (body !== undefined) headers.set('Content-Type', 'application/json');
      return coordinator.fetch(new Request(origin + path, { method: body === undefined ? 'GET' : 'POST', headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    },
  };
}

test('delivery retry policy is configurable and backoff recovers after a coordinator restart', async context => {
  const view = fixture(context);
  const cloud = await view.cloud();
  const subscription = await cloud.updateRateLimitAlertReportSubscriptions({ action: 'subscribe', expectedStateRevision: 0,
    id: 'retry-heavy', name: 'Retry heavy', cadence: 'daily', ruleId: null, category: null });
  await cloud.updateRateLimitAlertReportSubscriptions({ action: 'subscribe', expectedStateRevision: 1,
    id: 'retry-ops', groupId: 'ops', name: 'Retry ops', cadence: 'daily', ruleId: null, category: null });
  const filteredSubscriptions = await view.call('/api/rate-limits/alerts/report-subscriptions?groupId=ops');
  assert.equal(filteredSubscriptions.status, 200, await filteredSubscriptions.clone().text());
  assert.deepEqual(((await filteredSubscriptions.json() as any).subscriptions as any[]).map(item => item.id), ['retry-ops']);
  assert.equal((await view.call('/api/rate-limits/alerts/report-subscriptions?unknown=1')).status, 400);
  const policyResponse = await view.call('/api/rate-limits/alerts/report-subscriptions/retry-policy');
  assert.equal(policyResponse.status, 200, await policyResponse.clone().text());
  const policy = (await policyResponse.json() as any).policy;
  assert.deepEqual(policy, { initialDelayMs: 60_000, maxDelayMs: 3_600_000, multiplier: 2, maxAttempts: 8 });
  const updated = await view.call('/api/rate-limits/alerts/report-subscriptions/retry-policy', {
    expectedRevision: 0, initialDelayMs: 2_000, maxDelayMs: 8_000, multiplier: 2, maxAttempts: 3,
  });
  assert.equal(updated.status, 200, await updated.clone().text());
  assert.equal((await updated.json() as any).revision, 1);
  assert.equal((await view.call('/api/rate-limits/alerts/report-subscriptions/retry-policy', {
    expectedRevision: 0, initialDelayMs: 3_000, maxDelayMs: 8_000, multiplier: 2, maxAttempts: 3,
  })).status, 409);

  await view.wake();
  context.mock.timers.tick(subscription.subscriptions[0].nextAt - Date.now());
  view.failNextTransactionPut('api-rate-limit-alert-report-subscriptions');
  await view.runAlarm();
  let retryView = await (await view.call('/api/rate-limits/alerts/report-subscriptions/retry-policy')).json() as any;
  assert.equal(retryView.attempts, 1);
  assert.equal(retryView.retryAt, Date.now() + 2_000);
  assert.equal(retryView.history.at(-1).action, 'failed');

  view.restart();
  await view.cloud();
  await view.runAlarm();
  retryView = await (await view.call('/api/rate-limits/alerts/report-subscriptions/retry-policy')).json() as any;
  assert.equal(retryView.attempts, 1);
  context.mock.timers.tick(2_000);
  await view.runAlarm();
  const delivered = await (await view.cloud()).rateLimitAlertReportSubscriptions();
  assert.equal(delivered.subscriptions[0].reports.length, 1);
  retryView = await (await view.call('/api/rate-limits/alerts/report-subscriptions/retry-policy')).json() as any;
  assert.equal(retryView.attempts, 0);
  assert.equal(retryView.retryAt, null);
  assert.equal(retryView.history.at(-1).action, 'recovered');
  assert.equal(view.stored.has('api-rate-limit-alert-delivery-retry'), true);
});

test('DO stores silence transition audits and scheduled alert reports across restart', async context => {
  const view = fixture(context);
  const cloud = await view.cloud();
  const silenceUntil = Date.now() + 60_000;
  const thresholds = (utilizationPercent: number | null) => ({ utilizationPercent, blockedByGlobal: null,
    blockedByOwner: null, blockedByFairness: null, globalPressure: null });
  const configured = await cloud.configureRateLimitAlerts({ action: 'configure', expectedRevision: 0,
    config: { enabled: true, rules: [{ id: 'heavy_usage', category: 'heavy', warning: thresholds(80),
      critical: thresholds(95), recovery: thresholds(60), reminderSeconds: 60, silenceUntil }] } });
  assert.equal(configured.silenceAudit.recorded, 1);
  const query = { beforeId: null, ruleId: 'heavy_usage', category: 'heavy', fromAt: null, throughAt: null, limit: 25 };
  assert.equal((await cloud.rateLimitAlertSilenceAudit(query)).entries.length, 1);
  const created = await cloud.updateRateLimitAlertReportSubscriptions({ action: 'subscribe', expectedStateRevision: 0,
    id: 'daily-heavy', name: 'Daily heavy', cadence: 'daily', ruleId: 'heavy_usage', category: 'heavy' });
  assert.equal(created.subscriptions.length, 1);
  await view.wake();
  assert.ok(view.alarm() !== null);
  context.mock.timers.tick(created.subscriptions[0].nextAt - Date.now());
  await view.runAlarm();
  const delivered = await cloud.rateLimitAlertReportSubscriptions();
  assert.equal(delivered.subscriptions[0].reports.length, 1);
  assert.equal(delivered.subscriptions[0].reports[0].scheduledAt, created.subscriptions[0].nextAt);
  const deliveryAudit = await (await view.call('/api/rate-limits/alerts/report-subscriptions/delivery-audit')).json() as any;
  assert.equal(deliveryAudit.sequence, 1);
  assert.equal(deliveryAudit.entries[0].subscriptionId, 'daily-heavy');
  assert.equal(deliveryAudit.entries[0].reportsGenerated, 1);
  const auditCsvResponse = await view.call('/api/rate-limits/alerts/report-subscriptions/delivery-audit?format=csv');
  assert.equal(auditCsvResponse.status, 200, await auditCsvResponse.clone().text());
  assert.match(auditCsvResponse.headers.get('X-Subhub-Audit-Signature') ?? '', /^[A-Za-z0-9_-]{43}$/);
  assert.equal(auditCsvResponse.headers.get('X-Subhub-Audit-Filename'), 'api-rate-limit-report-delivery-audit.csv');
  assert.match(await auditCsvResponse.text(), /daily-heavy/);
  assert.equal((await view.call('/api/rate-limits/alerts/report-subscriptions/delivery-audit?format=xml')).status, 400);

  view.restart();
  const restarted = await view.cloud();
  assert.equal((await restarted.rateLimitAlertSilenceAudit(query)).entries[0].silenceUntil, silenceUntil);
  const subscriptions = await restarted.rateLimitAlertReportSubscriptions();
  assert.equal(subscriptions.subscriptions[0].id, 'daily-heavy');
  assert.equal(subscriptions.subscriptions[0].reports.length, 1);
  const deliveryAuditAfterRestart = await (await view.call('/api/rate-limits/alerts/report-subscriptions/delivery-audit')).json() as any;
  assert.deepEqual(deliveryAuditAfterRestart.entries.map((entry: any) => entry.id), [1]);
  assert.equal(deliveryAuditAfterRestart.entries[0].subscriptionId, 'daily-heavy');
  assert.equal(view.stored.has('api-rate-limit-alert-silence-audit'), true);
  assert.equal(view.stored.has('api-rate-limit-alert-report-subscriptions'), true);
});

test('report group grants gate user reads and retain an administrator permission audit', async context => {
  const view = fixture(context);
  const cloud = await view.cloud();
  await cloud.updateRateLimitAlertReportSubscriptions({ action: 'subscribe', expectedStateRevision: 0,
    id: 'ops-report', groupId: 'ops', name: 'Ops report', cadence: 'daily', ruleId: null, category: null });
  await cloud.updateRateLimitAlertReportSubscriptions({ action: 'subscribe', expectedStateRevision: 1,
    id: 'security-report', groupId: 'security', name: 'Security report', cadence: 'daily', ruleId: null, category: null });

  const granted = await view.call('/api/rate-limits/alerts/report-groups/permissions', {
    action: 'grant', expectedRevision: 0, groupId: 'ops', userId: 'private-user',
  });
  assert.equal(granted.status, 200, await granted.clone().text());
  assert.equal((await granted.json() as any).revision, 1);
  const allowed = await view.call('/api/rate-limits/alerts/report-subscriptions?groupId=ops', undefined, 'private-user');
  assert.equal(allowed.status, 200, await allowed.clone().text());
  assert.deepEqual(((await allowed.json() as any).subscriptions as any[]).map(entry => entry.id), ['ops-report']);
  assert.equal((await view.call('/api/rate-limits/alerts/report-subscriptions?groupId=security', undefined,
    'private-user')).status, 403);
  const allowedAudit = await view.call('/api/rate-limits/alerts/report-subscriptions/delivery-audit?groupId=ops', undefined,
    'private-user');
  assert.equal(allowedAudit.status, 200, await allowedAudit.clone().text());
  assert.equal(Object.hasOwn(await allowedAudit.json() as object, 'sequence'), false);
  assert.equal((await view.call('/api/rate-limits/alerts/report-subscriptions/delivery-audit?groupId=security', undefined,
    'private-user')).status, 403);

  const revoked = await view.call('/api/rate-limits/alerts/report-groups/permissions', {
    action: 'revoke', expectedRevision: 1, groupId: 'ops', userId: 'private-user',
  });
  assert.equal(revoked.status, 200, await revoked.clone().text());
  assert.equal((await view.call('/api/rate-limits/alerts/report-subscriptions?groupId=ops', undefined,
    'private-user')).status, 403);
  const audit = await view.call('/api/rate-limits/alerts/report-groups/permissions/audit?groupId=ops');
  assert.equal(audit.status, 200, await audit.clone().text());
  assert.deepEqual(((await audit.json() as any).entries as any[]).map(entry => entry.action), ['revoked', 'granted']);
  assert.equal(view.stored.has('api-rate-limit-alert-report-group-permissions'), true);
});

test('exhausted report delivery is dead-lettered and an audited admin retry resolves it', async context => {
  const view = fixture(context);
  const cloud = await view.cloud();
  const configured = await cloud.updateRateLimitAlertDeliveryRetryPolicy({ expectedRevision: 0,
    initialDelayMs: 1_000, maxDelayMs: 1_000, multiplier: 1, maxAttempts: 1 });
  assert.equal(configured.revision, 1);
  const subscription = await cloud.updateRateLimitAlertReportSubscriptions({ action: 'subscribe', expectedStateRevision: 0,
    id: 'dead-letter-report', groupId: 'ops', name: 'Dead letter report', cadence: 'daily', ruleId: null, category: null });
  await cloud.updateRateLimitAlertReportSubscriptions({ action: 'subscribe', expectedStateRevision: 1,
    id: 'dead-letter-report-secondary', groupId: 'ops', name: 'Secondary dead letter report', cadence: 'daily',
    ruleId: null, category: null });
  await view.wake();
  context.mock.timers.tick(subscription.subscriptions[0]!.nextAt - Date.now());
  view.failNextTransactionPut('api-rate-limit-alert-report-subscriptions');
  await view.runAlarm();

  const queueResponse = await view.call('/api/rate-limits/alerts/report-subscriptions/dead-letters?status=pending');
  assert.equal(queueResponse.status, 200, await queueResponse.clone().text());
  const queue = await queueResponse.json() as any;
  assert.equal(queue.entries.length, 2);
  const entry = queue.entries[0];
  assert.ok(['dead-letter-report', 'dead-letter-report-secondary'].includes(entry.subscriptionId));
  assert.equal(entry.failureKind, 'attempts_exhausted');
  assert.equal(entry.attempts, 1);

  const retry = await view.call('/api/rate-limits/alerts/report-subscriptions/dead-letters/retry', {
    id: entry.id, expectedRevision: queue.revision, expectedEntryRevision: entry.revision,
  });
  assert.equal(retry.status, 200, await retry.clone().text());
  assert.equal((await retry.json() as any).entry.status, 'retrying');
  await view.runAlarm();

  const resolvedResponse = await view.call('/api/rate-limits/alerts/report-subscriptions/dead-letters?status=resolved');
  assert.equal(resolvedResponse.status, 200, await resolvedResponse.clone().text());
  const resolved = await resolvedResponse.json() as any;
  assert.equal(resolved.entries.length, 2);
  assert.ok(resolved.entries.every((item: any) => item.status === 'resolved'));
  const audit = await view.call('/api/rate-limits/alerts/report-subscriptions/dead-letters/audit?action=retry_succeeded');
  assert.equal(audit.status, 200, await audit.clone().text());
  assert.equal((await audit.json() as any).entries[0].actorId, null);
  const adminAudit = await view.call('/api/rate-limits/alerts/report-subscriptions/dead-letters/audit?action=retry_requested');
  assert.equal((await adminAudit.json() as any).entries[0].actorId, 'private-owner');
  assert.equal(view.stored.has('api-rate-limit-alert-delivery-dead-letters'), true);

  view.restart();
  const afterRestart = await view.call('/api/rate-limits/alerts/report-subscriptions/dead-letters?status=resolved');
  assert.equal((await afterRestart.json() as any).entries[0].id, entry.id);
});

test('integrity reports include the three source checks and rotation notices persist through acknowledgement', async context => {
  const now = 1_800_000_000_000;
  const view = fixture(context, { AUDIT_EXPORT_SIGNING_ROTATION_SCHEDULE: JSON.stringify({ version: 1,
    warningBeforeMs: 60_000, grace: [{ keyId: 'fedcba9876543210', expiresAt: now + 120_000 }] }) });
  const reportResponse = await view.call('/api/audit/export/integrity-report');
  assert.equal(reportResponse.status, 200, await reportResponse.clone().text());
  const report = await reportResponse.json() as any;
  assert.ok(['verified', 'partial', 'invalid'].includes(report.integrity));
  assert.ok(report.checks.rawAuditEvidence);
  assert.ok(report.checks.auditChain);
  assert.ok(report.checks.retentionLedger);
  const exported = await view.call('/api/audit/export/integrity-report?format=ndjson');
  assert.equal(exported.status, 200, await exported.clone().text());
  assert.match(exported.headers.get('X-Subhub-Audit-Signature') ?? '', /^[A-Za-z0-9_-]{43}$/);

  const inboxResponse = await view.call('/api/audit/export/signature/rotation-notices');
  assert.equal(inboxResponse.status, 200, await inboxResponse.clone().text());
  const inbox = await inboxResponse.json() as any;
  assert.equal(inbox.degraded, false);
  assert.equal(inbox.notices.length, 0);
  assert.equal(inbox.preview.notices[0].status, 'scheduled');
  context.mock.timers.tick(60_000);
  await view.runAlarm();
  const dueInbox = await (await view.call('/api/audit/export/signature/rotation-notices')).json() as any;
  assert.equal(dueInbox.notices.length, 1);
  assert.equal(dueInbox.notices[0].status, 'pending');
  assert.doesNotMatch(JSON.stringify(dueInbox), /secret|private-key-material/);
  const acknowledged = await view.call('/api/audit/export/signature/rotation-notices/ack', { id: dueInbox.notices[0].id });
  assert.equal(acknowledged.status, 200, await acknowledged.clone().text());
  assert.equal((await acknowledged.json() as any).notice.status, 'acknowledged');
  view.restart();
  const persisted = await view.call('/api/audit/export/signature/rotation-notices');
  assert.equal((await persisted.json() as any).notices[0].status, 'acknowledged');
});

test('DO charges body preauthorization once, persists account allowance across restart and expires it without D1 writes', async context => {
  const view = fixture(context), before = view.changes();
  const setPolicy = () => view.call('/api/retention', { policy: { mode: 'standard' } });
  assert.equal((await setPolicy()).status, 200);
  let limits = view.stored.get('api-rate-limits') as ApiRateLimitState;
  assert.equal(limits.global.write?.count, 1);
  assert.equal(limits.owners[0].windows.write?.count, 1);
  for (let index = 1; index < API_RATE_LIMITS.write.owner; index++) {
    if (index === 30) view.restart();
    assert.equal((await setPolicy()).status, 200);
  }
  view.restart();
  const denied = await setPolicy();
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('Retry-After'), '60');
  assert.doesNotMatch(await denied.text(), /private-owner|private-username|v1|[a-f0-9]{64}/);
  assert.equal((await view.call('/api/me/sessions')).status, 200);
  assert.equal(view.changes(), before);
  limits = view.stored.get('api-rate-limits') as ApiRateLimitState;
  assert.doesNotMatch(JSON.stringify(limits), /private-owner|private-username|\/api\/|Cookie|token|password/);
  context.mock.timers.tick(60_000);
  view.restart();
  assert.equal((await setPolicy()).status, 200);
  assert.equal((view.stored.get('api-rate-limits') as ApiRateLimitState).global.write?.count, 1);
  assert.equal(view.changes(), before);
});

test('DO normal API saturation preserves staged cancellation and device recovery', async context => {
  const view = fixture(context), before = view.changes();
  view.stored.set('api-rate-limits', { version: 1, owners: [], global: {
    read: { at: Date.now(), count: API_RATE_LIMITS.read.global },
    write: { at: Date.now(), count: API_RATE_LIMITS.write.global },
    heavy: { at: Date.now(), count: API_RATE_LIMITS.heavy.global },
  } });
  view.restart();
  assert.equal((await view.call('/api/subs/sync/staged')).status, 429);
  assert.equal((await view.call('/api/retention', { policy: { mode: 'standard' } })).status, 429);
  assert.equal((await view.call('/api/subs/sync/staged/cancel', {})).status, 200);
  assert.equal((await view.call('/api/me/sessions')).status, 200);
  assert.equal(view.changes(), before);
  assert.equal((view.stored.get('api-rate-limits') as ApiRateLimitState).global.recovery?.count, 2);
});

test('admin pressure view follows independent owner and global expiries across coordinator restarts', async context => {
  const view = fixture(context), before = view.changes();
  view.stored.set('api-rate-limits', { version: 1, global: { heavy: { at: Date.now() - 30_000, count: 80 } },
    owners: [9, 10, 20].map((count, index) => ({ key: String(index).repeat(64), windows: {
      heavy: { at: Date.now() - 20_000, count },
    } })) });
  const readHeavy = async (path: string) => {
    view.restart();
    const response = await view.call(path);
    assert.equal(response.status, 200);
    const result = await response.json() as ReturnType<typeof apiRateLimitView>;
    assert.doesNotMatch(JSON.stringify(result), /private-|[a-f0-9]{64}/);
    return result.classes.find(item => item.category === 'heavy')!;
  };
  const reserved = await readHeavy('/api/rate-limits');
  assert.equal(reserved.globalPressure, 'fairness');
  assert.deepEqual(reserved.activeOwnerAdmission, { blockedByGlobal: 0, blockedByOwner: 1, blockedByFairness: 1, allowed: 1 });
  assert.deepEqual(reserved.blockedOwnerRecovery, { firstWaitMs: 30_000, firstOwners: 1, allWaitMs: 40_000 });
  assert.deepEqual(reserved.newOwnerAdmission, { state: 'allowed', waitMs: 0 });
  context.mock.timers.tick(30_000);
  const reset = await readHeavy('/api/v1/rate-limits');
  assert.equal(reset.globalPressure, 'normal');
  assert.deepEqual(reset.activeOwnerAdmission, { blockedByGlobal: 0, blockedByOwner: 1, blockedByFairness: 0, allowed: 2 });
  assert.deepEqual(reset.blockedOwnerRecovery, { firstWaitMs: 10_000, firstOwners: 1, allWaitMs: 10_000 });
  context.mock.timers.tick(10_000);
  const empty = await readHeavy('/api/rate-limits');
  assert.deepEqual(empty.activeOwnerAdmission, { blockedByGlobal: 0, blockedByOwner: 0, blockedByFairness: 0, allowed: 0 });
  assert.equal(empty.blockedOwnerRecovery, null);
  assert.doesNotMatch(JSON.stringify(view.stored.get('api-rate-limits')), /globalPressure|activeOwnerAdmission|blockedOwnerRecovery|newOwnerAdmission|ownerSlotWaitMs/);
  assert.equal(view.changes(), before);
});
