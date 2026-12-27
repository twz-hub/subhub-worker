import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { parse } from 'yaml';
import { FINGERPRINT_VERSION } from '../src/parser';
import { advanceCleanupEscalation, CAPACITY_CLEANUP_METRICS, CAPACITY_RETRY_INDEX, CAPACITY_RETRY_LIMIT, capacityCleanupView,
  cleanupAlarmAt, cleanupEscalationAt, cleanupFailed, normalizeCapacityCleanup, updateCleanupEscalation } from '../src/capacity-retries';
import { NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS, NEGOTIATION_AUDIT_RETENTION_MS } from '../src/export-negotiation-audit';
import { DAY_MS } from '../src/free-policy';
import { allocateProbes, normalizeProbeFairness, PROBE_STARVATION_AGE_MS } from '../src/probe-fairness';
import { createSchedulerState } from '../src/scheduler';
import { recordHealthAlertInboxEvaluation } from '../src/health-alert-inbox';
import type { Context, Env } from '../src/types';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {url:'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}',shortCircuit:true};
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');
const { appendChainedAuditEntry, AUDIT_CHAIN_GENESIS } = await import('../src/audit-chain');
const origin = 'https://backend-policy.example.invalid';
const secret = 'synthetic-backend-policy-secret-at-least-32-characters';
const paths = ['/subs/quality', '/health/scores', '/nodes/dedup-preview', '/nodes/dedup-plan-v2', '/export/compatibility',
  '/distribution/template', '/config/history', '/config/rollback/audit', '/usage', '/ops/consistency-audit', '/export/preflight',
  '/subs/conflicts/trends', '/analytics/probes', '/subs/changes',
  '/subs/changes/delivery', '/subs/changes/redrive-budget', '/subs/changes/redrive-budget/report', '/export/profiles/audit', '/export/profiles/audit/archive',
  '/export/profiles/audit/archive/export', '/ops/capacity-alerts',
  '/health/probe-decisions', '/health/probe-fairness', '/health/probe-fairness/emergency-recovery/review',
  '/ops/capacity-alerts/idempotency/cleanup', '/subs/changes/redrive-budget/subscriptions'];

function fixture(context: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash', '0005_backup_integrity', '0006_backup_chunk_integrity', '0007_source_change_outbox',
    '0008_health_probe_order', '0009_source_change_dead_letters', '0010_source_change_auto_redrive', '0011_source_redrive_policy']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  for (const [account, role] of [['admin', 'admin'], ['reader', 'user']]) sqlite.prepare(
    'INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run(account, account, 'PRIVATE_PASSWORD_SHA', role, '', 'v1');
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', JSON.stringify(FINGERPRINT_VERSION));
  for (const [nodeId, country, marker] of [['node-us', 'US', 'a'], ['node-jp', 'JP', 'b']]) {
    const detail = { type: 'trojan', server: 'endpoint.private.invalid', port: 443, password: 'PRIVATE_PASSWORD_' + marker, tls: true };
    sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,created) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(nodeId, nodeId, JSON.stringify(detail), 'trojan', detail.server, 443, marker.repeat(64), country, '2026-12-01');
  }
  sqlite.prepare('INSERT INTO subscriptions(id,name,url,created) VALUES(?,?,?,?)')
    .run('source-a', 'PRIVATE_SOURCE_NAME', 'https://source.private.invalid/PRIVATE_TOKEN', '2026-12-01');
  const changes = () => Number(sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const queries: string[] = [];
  const db = { prepare(sql: string) {
    let values: any[] = [];
    const execute = () => {
      queries.push(sql);
      const before = changes(), results = sqlite.prepare(sql).all(...values);
      return { results, success: true, meta: { changes: changes() - before, rows_written: changes() - before, rows_read: results.length } };
    };
    const statement = { bind(...args: any[]) { values = args; return statement; }, all: async () => execute(),
      run: async () => execute(), first: async () => execute().results[0] ?? null };
    return statement;
  }, batch: async (statements: Array<{ all(): Promise<unknown> }>) => {
    sqlite.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.all());
      sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  } };
  const stored = new Map<string, unknown>();
  let rejectCapacityWrite = false;
  let rejectArchiveWrite = false;
  let rejectFairnessWrite = false;
  let rejectReviewWrite = false;
  let rejectCleanup = false;
  let rejectCleanupMetrics = false;
  let rejectShareWrite = false;
  let rejectRollbackAuditWrite = false;
  let alarm: number | null = null;
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[] | string) => typeof keys === 'string' ? structuredClone(stored.get(keys)) :
      new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
    list: async ({ prefix, limit }: { prefix?: string; limit?: number } = {}) => new Map([...stored.entries()]
      .filter(([key]) => !prefix || key.startsWith(prefix)).sort(([left], [right]) => left.localeCompare(right))
      .slice(0, limit).map(([key, value]) => [key, structuredClone(value)])),
    put: async (values: Record<string, unknown>) => {
      if (rejectRollbackAuditWrite && values['config-rollback-audit']) {
        rejectRollbackAuditWrite = false;
        throw new Error('ROLLBACK_AUDIT_UNAVAILABLE');
      }
      if (rejectShareWrite && values['cleanup-template-shares']) {
        rejectShareWrite = false;
        throw new Error('TEMPLATE_SHARE_UNAVAILABLE');
      }
      if (rejectCleanupMetrics && values[CAPACITY_CLEANUP_METRICS]) {
        rejectCleanupMetrics = false;
        throw new Error('CLEANUP_METRICS_UNAVAILABLE');
      }
      if (rejectReviewWrite && values['probe-recovery-reviews']) {
        rejectReviewWrite = false;
        throw new Error('REVIEW_STORE_UNAVAILABLE');
      }
      if (rejectFairnessWrite && values['probe-fairness']) {
        rejectFairnessWrite = false;
        throw new Error('PROBE_STORE_UNAVAILABLE');
      }
      if (rejectArchiveWrite && values['export-negotiation-archive']) {
        rejectArchiveWrite = false;
        assert.ok(values['export-negotiation-audit']);
        throw new Error('ARCHIVE_STORE_UNAVAILABLE');
      }
      if (rejectCapacityWrite && values['capacity-alerts']) {
        rejectCapacityWrite = false;
        throw new Error('CAPACITY_STORE_UNAVAILABLE');
      }
      for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value));
    },
    delete: async (keys: string[]) => { for (const key of keys) stored.delete(key); },
    transaction: async (work: (transaction: unknown) => Promise<unknown>) => {
      const writes = new Map<string, unknown>(), removals = new Set<string>();
      const result = await work({
        get: async (key: string) => structuredClone(stored.get(key)),
        list: async ({ prefix, limit }: { prefix?: string; limit?: number } = {}) => new Map([...stored.entries()]
          .filter(([key]) => !prefix || key.startsWith(prefix)).sort(([left], [right]) => left.localeCompare(right))
          .slice(0, limit).map(([key, value]) => [key, structuredClone(value)])),
        delete: async (keys: string[]) => { for (const key of keys) removals.add(key); },
        put: async (values: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(values)) writes.set(key, structuredClone(value));
        },
      });
      if (rejectCleanup) {
        rejectCleanup = false;
        throw new Error('CLEANUP_COMMIT_UNAVAILABLE');
      }
      for (const key of removals) stored.delete(key);
      for (const [key, value] of writes) stored.set(key, value);
      return result;
    },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  let coordinator = new SubHubCoordinator(state, env);
  return { sqlite, db, queries, changes, stored, restart() { coordinator = new SubHubCoordinator(state, env); },
    tick: () => coordinator.alarm(),
    alarm: () => alarm,
    dropAlarm() { alarm = null; },
    failCleanup() { rejectCleanup = true; },
    failCleanupMetrics() { rejectCleanupMetrics = true; },
    failShareWrite() { rejectShareWrite = true; },
    failRollbackAuditWrite() { rejectRollbackAuditWrite = true; },
    failFairnessWrite() { rejectFairnessWrite = true; },
    failReviewWrite() { rejectReviewWrite = true; },
    failCapacityWrite() { rejectCapacityWrite = true; },
    failArchiveWrite() { rejectArchiveWrite = true; },
    async waitForAudit() { await (coordinator as unknown as { auditPersistence: Promise<void> }).auditPersistence; },
    call(path: string, account?: string, body?: unknown, requestOrigin = origin, userAgent?: string, retryKey?: string) {
      const headers = new Headers({ Origin: requestOrigin });
      if (userAgent) headers.set('User-Agent', userAgent);
      if (retryKey !== undefined) headers.set('Idempotency-Key', retryKey);
      if (account) {
        const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
        headers.set('Cookie', '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex'));
      }
      if (body !== undefined) headers.set('Content-Type', 'application/json');
      return coordinator.fetch(new Request(origin + path, { method: body === undefined ? 'GET' : 'POST', headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    } };
}

test('backend policy APIs authorize legacy and v1 aliases before reading inventory or storing policy', async context => {
  const view = fixture(context), before = view.changes();
  for (const prefix of ['/api', '/api/v1']) for (const path of paths) {
    for (const account of [undefined, 'reader']) assert.equal((await view.call(prefix + path, account)).status, account ? 403 : 401);
  }
  for (const account of [undefined, 'reader']) {
    assert.equal((await view.call('/api/ops/capacity-alerts/idempotency/cleanup?shareStats=1', account)).status, account ? 403 : 401);
  }
  for (const path of ['/api/distribution/template', '/api/config/rollback', '/api/export/validate', '/api/alerts/channels/preview']) {
    for (const account of [undefined, 'reader']) assert.equal((await view.call(path, account, {})).status, account ? 403 : 401);
  }
  for (const account of [undefined, 'reader']) assert.equal((await view.call('/api/export/profiles/migrate', account, { profile: {} })).status, account ? 403 : 401);
  for (const account of [undefined, 'reader']) assert.equal((await view.call('/api/subs/failover/preview', account, { policy: {} })).status, account ? 403 : 401);
  assert.ok(view.queries.every(query => !/FROM (nodes|subscriptions)/.test(query)));
  assert.equal(view.changes(), before);
});

test('export preflight uses actual template selection, rejects ambiguous pagination and returns no node content', async context => {
  const view = fixture(context);
  const path = '/api/v1/export/preflight';
  for (const query of ['limit=0', 'limit=51', 'offset=-1', 'offset=5000', 'format=', 'format=links&format=links', 'raw=1']) {
    assert.equal((await view.call(`${path}?${query}`, 'admin')).status, 400, query);
  }
  assert.equal(view.queries.some(sql => sql.includes('FROM nodes')), false);
  const policy = { version: 1, enabled: true, target: 'clash', includeCountries: ['US'], includeProtocols: [], namePrefix: 'PRIVATE_PREFIX' };
  assert.equal((await view.call('/api/distribution/template', 'admin', { policy })).status, 200);
  const before = view.changes();
  const response = await view.call(path + '?limit=1', 'admin');
  assert.equal(response.status, 200);
  const report = await response.json() as any;
  assert.deepEqual(report.reports.map((item: any) => [item.format, item.selectedNodes, item.nextOffset, item.pageVerified]), [
    ['clash', 1, null, true], ['mihomo', 1, null, true], ['singbox', 2, 1, true], ['links', 2, 1, true], ['base64', 2, 1, true],
  ]);
  assert.equal(report.reports[0].checks[0].id, 'node-us');
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|endpoint|\.invalid|password|fingerprint/);
  const next = await (await view.call(path + '?format=links&offset=1', 'admin')).json() as any;
  assert.equal(next.reports[0].nextOffset, null);
  assert.equal(next.reports[0].checks[0].id, 'node-us');
  const profile = await view.call(path + '?client=singbox&version=1.12.3', 'admin');
  assert.equal(profile.status, 200);
  const profileReport = await profile.json() as any;
  assert.deepEqual(profileReport.clientProfile, { schemaVersion: 2, profileId: 'singbox-1-12', revision: 1,
    client: 'singbox', version: '1.12', format: 'singbox',
    scope: 'conservative_backend_policy', protocols: ['ss', 'vmess', 'trojan', 'http', 'socks5', 'vless', 'hysteria', 'hysteria2', 'tuic', 'anytls'], reviewNetworks: [] });
  assert.doesNotMatch(JSON.stringify(profileReport), /PRIVATE|endpoint|\.invalid|password|fingerprint/);
  const detected = await view.call(path + '?client=auto', 'admin', undefined, origin, 'Clash/1.18.0');
  assert.equal(detected.status, 200);
  const detectedReport = await detected.json() as any;
  assert.equal(detectedReport.clientProfile.profileId, 'clash-1-18');
  assert.deepEqual(detectedReport.clientDetection, { source: 'user_agent_signature', verified: false });
  assert.equal((await view.call(path + '?client=auto', 'admin', undefined, origin, 'UnknownClient/1.18')).status, 400);
  const explicit = await view.call(path + '?client=singbox&version=1.12', 'admin', undefined, origin, 'Clash/1.18.0');
  assert.equal((await explicit.json() as any).clientProfile.profileId, 'singbox-1-12');
  const legacyProfile = { client: 'singbox', version: '1.12', format: 'singbox', scope: 'conservative_backend_policy',
    protocols: ['ss', 'vmess', 'trojan', 'http', 'socks5', 'vless', 'hysteria', 'hysteria2', 'tuic', 'anytls'], reviewNetworks: [] };
  const migrated = await view.call('/api/export/profiles/migrate', 'admin', { profile: legacyProfile });
  assert.equal(migrated.status, 200);
  const migratedProfile = (await migrated.json() as any).clientProfile;
  assert.equal(migratedProfile.schemaVersion, 2);
  assert.equal(migratedProfile.profileId, 'singbox-1-12');
  assert.deepEqual((await (await view.call('/api/export/profiles/migrate', 'admin', { profile: migratedProfile })).json() as any).clientProfile,
    migratedProfile);
  assert.equal((await view.call('/api/export/profiles/migrate?extra=1', 'admin', { profile: legacyProfile })).status, 400);
  assert.equal((await view.call('/api/export/profiles/migrate', 'admin', { profile: { ...legacyProfile, protocols: ['ss'] } })).status, 400);
  assert.equal(view.changes(), before);
});

test('export validation and conflict trend APIs are admin-only, bounded and do not write D1', async context => {
  const view = fixture(context), before = view.changes();
  const links = await (await view.call('/api/export/links', 'admin')).text();
  for (const account of [undefined, 'reader']) {
    assert.equal((await view.call('/api/export/validate', account, { format: 'links', text: links })).status, account ? 403 : 401);
  }
  const validated = await view.call('/api/export/validate', 'admin', { format: 'links', text: links });
  assert.equal(validated.status, 200);
  const validation = await validated.json() as any;
  assert.equal(validation.valid, true);
  assert.equal(validation.nodeCount, 2);
  assert.doesNotMatch(JSON.stringify(validation), /PRIVATE|endpoint|\.invalid|password/);
  const defaultStats = await view.call('/api/export/validation/statistics?days=1', 'admin');
  assert.equal(defaultStats.status, 200);
  const defaultReport = await defaultStats.json() as any;
  assert.equal(defaultReport.matchingEntries, 1);
  assert.equal(defaultReport.daily[0].valid, 1);
  assert.doesNotMatch(JSON.stringify(defaultReport), /PRIVATE|endpoint|\.invalid|password/);
  assert.equal((await view.call('/api/export/validate?format=links', 'admin', { format: 'links', text: links })).status, 400);

  const rulePath = '/api/export/validation-rules';
  const rule = { action: 'create', id: 'release-links', name: 'Release links', formats: ['links'],
    enabled: true, requireExpected: true, maxNodes: 10, rejectLossy: true };
  assert.equal((await view.call(rulePath, undefined, rule)).status, 401);
  assert.equal((await view.call(rulePath, 'reader', rule)).status, 403);
  const created = await view.call(rulePath, 'admin', rule);
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.equal(createdBody.result.rule.revision, 1);
  const validatedByRule = await view.call('/api/export/validate', 'admin', { format: 'links', text: links, ruleId: 'release-links' });
  assert.equal(validatedByRule.status, 200);
  assert.equal((await validatedByRule.json() as any).rule.violations[0].code, 'RULE_EXPECTED_REQUIRED');
  view.restart();
  const ruleStats = await view.call('/api/export/validation/statistics?days=1&ruleId=release-links', 'admin');
  const ruleReport = await ruleStats.json() as any;
  assert.equal(ruleReport.matchingEntries, 1);
  assert.equal(ruleReport.daily[0].invalid, 1);
  assert.deepEqual(ruleReport.daily[0].violations, [{ code: 'RULE_EXPECTED_REQUIRED', count: 1 }]);
  const actionableStats = await view.call('/api/export/validation/statistics?days=1&ruleId=release-links&valid=invalid&violation=RULE_EXPECTED_REQUIRED', 'admin');
  assert.equal(actionableStats.status, 200);
  const actionableReport = await actionableStats.json() as any;
  assert.equal(actionableReport.matchingEntries, 1);
  assert.deepEqual(actionableReport.filters, { ruleId: 'release-links', valid: 'invalid', violation: 'RULE_EXPECTED_REQUIRED' });
  assert.deepEqual(actionableReport.nextActions, [{ code: 'RULE_EXPECTED_REQUIRED', action: 'provide_expected',
    instruction: '提交 expected 连接身份集后重试' }]);
  const exactFrom = new Date(Date.now() - 60_000).toISOString();
  const exactThrough = new Date().toISOString();
  const exactStats = await view.call(`/api/export/validation/statistics?from=${encodeURIComponent(exactFrom)}&through=${encodeURIComponent(exactThrough)}&exportFormat=links&ruleRevision=1&ruleId=release-links`, 'admin');
  assert.equal(exactStats.status, 200);
  const exactReport = await exactStats.json() as any;
  assert.equal(exactReport.matchingEntries, 1);
  assert.equal(exactReport.filters.exportFormat, 'links');
  assert.equal(exactReport.filters.ruleRevision, 1);
  assert.equal((await view.call(`/api/export/validation/statistics?days=1&from=${encodeURIComponent(exactFrom)}&through=${encodeURIComponent(exactThrough)}`, 'admin')).status, 400);
  assert.equal((await view.call('/api/export/validation/statistics?exportFormat=bad', 'admin')).status, 400);
  const statsCsv = await view.call('/api/export/validation/statistics?days=1&format=csv', 'admin');
  const statsBytes = Buffer.from(await statsCsv.arrayBuffer());
  assert.match(statsCsv.headers.get('Content-Disposition') || '', /subhub-export-validation-statistics\.csv/);
  assert.equal(statsCsv.headers.get('X-Subhub-Statistics-Bytes'), String(statsBytes.length));
  assert.equal(statsCsv.headers.get('X-Subhub-Statistics-SHA256'), createHash('sha256').update(statsBytes).digest('hex'));
  assert.equal((await view.call(rulePath, 'admin', { action: 'update', id: 'release-links', expectedRevision: 1,
    maxNodes: 9 })).status, 200);
  assert.equal((await view.call(rulePath, 'admin', { action: 'disable', id: 'release-links', expectedRevision: 1 })).status, 409);
  const listed = await (await view.call(rulePath, 'admin')).json() as any;
  assert.equal(listed.state.rules[0].maxNodes, 9);

  const trends = await view.call('/api/subs/conflicts/trends?days=2', 'admin');
  assert.equal(trends.status, 200);
  const report = await trends.json() as any;
  assert.deepEqual(report.series.map((row: any) => row.changes), [0, 0]);
  assert.equal(report.partial, false);
  assert.equal((await view.call('/api/subs/conflicts/trends?days=31', 'admin')).status, 400);
  const trendCsv = await view.call('/api/subs/conflicts/trends?days=2&format=csv', 'admin');
  assert.equal(trendCsv.status, 200);
  assert.match(trendCsv.headers.get('Content-Disposition')!, /subhub-source-conflict-trends\.csv/);
  assert.match(await trendCsv.text(), /record_type/);
  assert.equal(view.changes(), before);
});

test('negotiated downloads recheck client capabilities, omit unsupported nodes and preserve the default export', async context => {
  const view = fixture(context);
  const path = '/api/v1/export/profiles/negotiate';
  const input = { client: 'auto', capabilities: { protocols: ['trojan'], networks: ['tcp'] } };
  const run = (options = {}) => view.call(path, 'admin', { ...input, ...options }, origin, 'clash/1.18.2 PRIVATE_BUILD');
  for (const account of [undefined, 'reader']) assert.equal((await view.call(path, account, input)).status, account ? 403 : 401);
  assert.equal((await run({ strategy: 'strip_tls' })).status, 400);
  assert.equal((await view.call(path + '?download=1', 'admin', input)).status, 400);
  assert.equal(view.queries.some(sql => sql.includes('FROM nodes')), false);
  const preview = await (await run()).json() as any;
  assert.equal(preview.outcome, 'accepted');
  assert.deepEqual(preview.nodeIds, ['node-jp', 'node-us']);
  view.sqlite.prepare('UPDATE nodes SET detail=? WHERE id=?').run(JSON.stringify({ type: 'trojan', server: 'example.invalid',
    port: 443, password: 'PRIVATE_PASSWORD_b', network: 'ws', 'ws-opts': { path: '/' } }), 'node-jp');
  const before = view.changes();
  const blocked = await run({ download: true });
  assert.equal(blocked.status, 409);
  const refusal = await blocked.json() as any;
  assert.doesNotMatch(JSON.stringify(refusal), /PRIVATE|\.invalid/);
  assert.deepEqual(refusal.report.excluded, [{ id: 'node-jp', codes: ['NETWORK_NOT_NEGOTIATED'] }]);
  const response = await run({ strategy: 'omit_unsupported', download: true,
    capabilities: { protocols: ['trojan', 'anytls'], networks: ['tcp', 'xhttp'] } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Subhub-Export-Selection'), 'degraded');
  assert.equal(response.headers.get('X-Subhub-Export-Excluded'), '1');
  assert.match(response.headers.get('Content-Disposition')!, /clash-1-18\.yaml/);
  const { proxies } = parse(await response.text());
  assert.deepEqual(proxies.map((row: any) => [row.name, row.tls, row.password]), [['node-us', true, 'PRIVATE_PASSWORD_a']]);
  const ordinary = parse(await (await view.call('/api/export/yaml', 'admin')).text());
  assert.equal(ordinary.proxies.length, 2);
  view.restart();
  const auditPath = '/api/export/profiles/audit';
  const audit = await (await view.call(`${auditPath}?profileId=clash-1-18&limit=2`, 'admin')).json() as any;
  assert.equal(audit.summary.total, 3);
  assert.deepEqual(audit.entries.map((entry: any) => [entry.outcome, entry.nodeCount, entry.excludedCount]),
    [['degraded', 2, 1], ['blocked', 2, 1]]);
  assert.ok(audit.entries.every((entry: any) => entry.download === true));
  assert.ok(audit.entries.every((entry: any) => entry.source === 'user_agent_signature'));
  assert.deepEqual(audit.summary.degradedNodeReasons, [{ code: 'NETWORK_NOT_NEGOTIATED', count: 1 }]);
  assert.deepEqual(audit.summary.blockedNodeReasons, audit.summary.degradedNodeReasons);
  assert.deepEqual(audit.summary.degradedCapabilityReasons, [
    { reason: 'CLIENT_TRANSPORT_REVIEW', count: 1 }, { reason: 'OUTSIDE_CLIENT_PROFILE', count: 1 },
  ]);
  assert.deepEqual(audit.summary.blockedCapabilityReasons, []);
  const older = await (await view.call(`/api/v1/export/profiles/audit?before=${audit.nextBefore}`, 'admin')).json() as any;
  assert.deepEqual(older.entries.map((entry: any) => entry.outcome), ['accepted']);
  assert.equal(older.entries[0].download, false);
  assert.deepEqual(older.summary, audit.summary);
  assert.equal(older.nextBefore, null);
  const degraded = await (await view.call(`${auditPath}?outcome=degraded`, 'admin')).json() as any;
  assert.equal(degraded.summary.total, 1);
  assert.equal(degraded.summary.blocked, 0);
  assert.equal((await view.call(`${auditPath}?limit=1&limit=2`, 'admin')).status, 400);
  assert.doesNotMatch(JSON.stringify([audit, older, view.stored.get('export-negotiation-audit')]),
    /PRIVATE|endpoint|\.invalid|node-us|node-jp|password|xhttp|anytls|clash\/1\.18/i);
  assert.equal(view.changes(), before);
});

test('negotiation evidence moves to a separate archive at seven days and expires at thirty days without new negotiations', async context => {
  let now = Date.parse('2026-12-15T12:00:00.000Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context);
  const auditPath = '/api/export/profiles/audit';
  const request = { client: 'clash', version: '1.18', capabilities: { protocols: ['trojan'], networks: ['tcp'] } };
  const stored = () => view.stored.get('export-negotiation-audit') as any;
  const storedArchive = () => view.stored.get('export-negotiation-archive') as any[];
  const startedAt = now;
  for (const sequence of [1, 2]) {
    assert.equal((await view.call('/api/export/profiles/negotiate', 'admin', request)).status, 200);
    assert.equal(stored().entries[0].id, sequence);
    now += NEGOTIATION_AUDIT_RETENTION_MS - 1;
    assert.equal((await (await view.call(auditPath, 'admin')).json() as any).summary.total, 1);
    now++;
    if (sequence === 2) {
      view.failArchiveWrite();
      await assert.rejects(view.call('/api/usage', 'admin'), /ARCHIVE_STORE_UNAVAILABLE/);
      assert.deepEqual(stored().entries.map((entry: any) => entry.id), [2]);
      assert.deepEqual(storedArchive().map(entry => entry.id), [1]);
      view.restart();
    }
    const archived = await (await view.call(`${auditPath}/archive?limit=10`, 'admin')).json() as any;
    assert.equal(archived.scope, 'bounded_export_negotiation_audit_archive');
    assert.deepEqual(archived.entries.map((entry: any) => entry.id), sequence === 1 ? [1] : [2, 1]);
    assert.equal((await view.call('/api/usage', 'admin')).status, 200);
    assert.deepEqual(stored().entries, []);
    assert.equal(stored().archive, undefined);
    assert.deepEqual(storedArchive().map(entry => entry.id), sequence === 1 ? [1] : [1, 2]);
  }
  view.restart();
  const path = '/api/v1/export/profiles/audit/archive';
  const page = await (await view.call(`${path}?profileId=clash-1-18&outcome=accepted&limit=1`, 'admin')).json() as any;
  assert.equal(page.nextBefore, 2);
  assert.equal(page.summary.total, 2);
  assert.equal(page.entries[0].archivedAt, now);
  assert.doesNotMatch(JSON.stringify([page, storedArchive()]), /PRIVATE|node-us|node-jp|password|endpoint/i);
  assert.equal((await view.call(`${path}?before=2&before=1`, 'admin')).status, 400);
  now = startedAt + NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS;
  assert.equal((await view.call('/api/usage', 'admin')).status, 200);
  assert.deepEqual(storedArchive().map(entry => entry.id), [2]);
  now += NEGOTIATION_AUDIT_RETENTION_MS;
  view.restart();
  assert.equal((await (await view.call(path, 'admin')).json() as any).summary.total, 0);
  assert.deepEqual(storedArchive(), []);
  assert.equal(stored().sequence, 2);
});

test('negotiation archive and active records stay below the DO value limit after a high volume restart', async context => {
  const view = fixture(context);
  const request = { client: 'clash', version: '1.18', capabilities: { protocols: ['trojan'], networks: ['tcp'] } };
  assert.equal((await view.call('/api/export/profiles/negotiate', 'admin', request)).status, 200);
  const key = 'export-negotiation-audit';
  const sample = (view.stored.get(key) as any).entries[0];
  view.stored.set(key, { version: 1, sequence: 600,
    entries: Array.from({ length: 600 }, (_, index) => ({ ...sample, id: index + 1 })) });
  view.restart();
  const get = async (suffix: string) => (await (await view.call('/api/export/profiles/audit' + suffix, 'admin')).json() as any);
  const active = await get('');
  const archived = await get('/archive');
  assert.equal(active.entries[0].id, 600);
  assert.equal(archived.entries[0].id, 600 - active.summary.total);
  assert.ok(archived.summary.total > 0);
  for (const name of [key, 'export-negotiation-archive']) {
    assert.ok(Buffer.byteLength(JSON.stringify(view.stored.get(name))) < 128 * 1024);
  }
  const saved = view.stored.get('export-negotiation-archive');
  view.restart();
  assert.deepEqual((await get('/archive')).entries, archived.entries);
  assert.equal(view.stored.get('export-negotiation-archive'), saved);
});

test('archive downloads are private, audited attachments across aliases and only include eligible retained rows', async context => {
  let now = Date.parse('2026-12-15T12:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context);
  const negotiate = () => view.call('/api/export/profiles/negotiate', 'admin', {
    client: 'auto', capabilities: { protocols: ['trojan'], networks: ['tcp'] },
  }, origin, 'clash/1.18.2 PRIVATE_BUILD');
  assert.equal((await negotiate()).status, 200);
  now += NEGOTIATION_AUDIT_RETENTION_MS;
  assert.equal((await negotiate()).status, 200);
  view.restart();
  const path = '/api/export/profiles/audit/archive/export';
  const before = view.changes();
  const response = await view.call(path + '?profileId=clash-1-18&outcome=accepted', 'admin');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Disposition'), 'attachment; filename="subhub-negotiation-archive.json"');
  assert.match(response.headers.get('Cache-Control')!, /no-store/);
  assert.match(response.headers.get('Content-Type')!, /^application\/json/);
  assert.match(response.headers.get('X-Subhub-Audit-Signature') || '', /^[A-Za-z0-9_-]{43}$/);
  assert.equal(response.headers.get('X-Subhub-Audit-Filename'), 'subhub-negotiation-archive.json');
  const archiveText = await response.text();
  assert.equal(response.headers.get('X-Subhub-Archive-SHA256'), createHash('sha256').update(archiveText).digest('hex'));
  const report = JSON.parse(archiveText);
  assert.equal(report.count, 1);
  assert.deepEqual(report.entries.map((entry: any) => entry.id), [1]);
  const alternate = await view.call('/api/v1/export/profiles/audit/archive/export?format=ndjson', 'admin');
  assert.equal(alternate.status, 200);
  assert.match(alternate.headers.get('Content-Type')!, /^application\/x-ndjson/);
  assert.match(alternate.headers.get('Content-Disposition')!, /archive\.ndjson/);
  assert.match(alternate.headers.get('X-Subhub-Audit-Signature') || '', /^[A-Za-z0-9_-]{43}$/);
  const ndjson = await alternate.text();
  assert.equal(alternate.headers.get('X-Subhub-Archive-SHA256'), createHash('sha256').update(ndjson).digest('hex'));
  const lines = ndjson.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[1], { type: 'entry', ...report.entries[0] });

  const csvResponse = await view.call(path + '?format=csv&profileId=clash-1-18&outcome=accepted', 'admin');
  assert.equal(csvResponse.status, 200);
  assert.match(csvResponse.headers.get('Content-Type')!, /^text\/csv/);
  const csvBytes = Buffer.from(await csvResponse.arrayBuffer());
  const csv = csvBytes.toString('utf8');
  assert.equal(csvResponse.headers.get('X-Subhub-Archive-SHA256'), createHash('sha256').update(csvBytes).digest('hex'));
  assert.equal(csvResponse.headers.get('X-Subhub-Archive-Bytes'), String(csvBytes.byteLength));
  const parseCsv = (line: string) => {
    const values: string[] = [];
    let value = '', quoted = false;
    for (let index = 0; index < line.length; index++) {
      const character = line[index];
      if (quoted && character === '"' && line[index + 1] === '"') { value += '"'; index++; }
      else if (character === '"') quoted = !quoted;
      else if (character === ',' && !quoted) { values.push(value); value = ''; }
      else value += character;
    }
    assert.equal(quoted, false);
    values.push(value);
    return values;
  };
  const csvRows = csv.slice(1).trimEnd().split('\r\n').map(parseCsv);
  assert.ok(csvRows.every(row => row.length === csvRows[0].length));
  assert.deepEqual(csvRows[0], ['record_type', 'version', 'scope', 'generated_at', 'count', 'next_before', 'retention_ms',
    'filters_json', 'id', 'at', 'archived_at', 'profile_id', 'revision', 'format', 'source', 'download', 'strategy',
    'outcome', 'node_count', 'excluded_count', 'node_reason_counts_json', 'capability_reason_counts_json']);
  const csvMetadata = Object.fromEntries(csvRows[0].map((column, index) => [column, csvRows[1][index]]));
  const csvEntry = Object.fromEntries(csvRows[0].map((column, index) => [column, csvRows[2][index]]));
  assert.equal(csvMetadata.count, '1');
  assert.deepEqual(JSON.parse(csvMetadata.filters_json), report.filters);
  assert.equal(csvEntry.id, '1');
  assert.equal(csvEntry.outcome, 'accepted');
  assert.deepEqual(JSON.parse(csvEntry.node_reason_counts_json), report.entries[0].nodeReasonCounts);
  assert.doesNotMatch(JSON.stringify([report, lines]), /PRIVATE|node-us|node-jp|\.invalid|password/i);
  const invalid = await view.call(path + '?format=json&format=ndjson', 'admin');
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.has('Content-Disposition'), false);
  assert.equal(view.changes(), before);
  await view.waitForAudit();
  const audited = (view.stored.get('audit-log') as any).entries.filter((row: any) => row.action === 'GET ' + path);
  assert.deepEqual(audited.map((row: any) => row.status), [200, 200, 200, 400]);
  assert.doesNotMatch(JSON.stringify(audited), /clash-1-18|format=|PRIVATE/);
});

test('capacity alert actions persist across coordinator restart and never expose threshold suggestions as mutations', async context => {
  const view = fixture(context);
  const day = new Date(Date.now()).toISOString().slice(0, 10);
  view.stored.set('usage', { day, rows_read: 3_600_000, rows_written: 40_500 });
  view.restart();
  const initial = await view.call('/api/ops/capacity-alerts?days=7', 'admin');
  assert.equal(initial.status, 200);
  const report = await initial.json() as any;
  assert.equal(report.incidents.length, 2);
  assert.equal(report.scaleRecommendations.length, 2);
  assert.ok(report.scaleRecommendations.every((item: any) => !item.automaticScaling && item.requiresOperatorReview));
  assert.equal(report.executions.filter((item: any) => item.action === 'scale_recommendation').length, 2);
  assert.equal(report.requestedDays, 7);
  const incidentId = report.incidents[0].id;
  const incidentResource = report.incidents[0].resource;
  const silence = await view.call('/api/ops/capacity-alerts', 'admin', { action: 'silence', id: incidentId, minutes: 15 });
  assert.equal(silence.status, 200);
  assert.equal((await silence.json() as any).incidents.find((row: any) => row.id === incidentId).status, 'silenced');
  view.restart();
  const restored = await (await view.call('/api/ops/capacity-alerts', 'admin')).json() as any;
  assert.equal(restored.incidents.find((row: any) => row.id === incidentId).status, 'silenced');
  assert.equal(restored.executions.length, report.executions.length + 1);
  assert.equal(restored.executions.at(-1).action, 'silence');
  assert.equal(restored.executions.at(-1).incidentId, incidentId);
  assert.equal((await view.call('/api/ops/capacity-alerts?days=1&days=2', 'admin')).status, 400);
  assert.equal((await view.call('/api/ops/capacity-alerts?unknown=1', 'admin')).status, 400);
  const observability = await (await view.call('/api/ops/observability', 'admin')).json() as any;
  assert.ok(observability.capacity.resources.some((resource: any) => resource.id === incidentResource));
  assert.equal(observability.capacity.incidents.find((row: any) => row.id === incidentId).status, 'silenced');
  assert.equal(observability.capacity.alerts.some((alert: any) => alert.resource === incidentResource), false);
  const resume = await view.call('/api/ops/capacity-alerts', 'admin', { action: 'resume', id: incidentId });
  assert.equal(resume.status, 200);
  const resumed = await resume.json() as any;
  assert.equal(resumed.executions.at(-1).action, 'resume');
  assert.equal(resumed.incidents.find((row: any) => row.id === incidentId).status, 'open');
  assert.equal(resumed.suggestions[0].actionable, false);
});

test('capacity actions revalidate the target, persist before changing the guard and roll back after a restart', async context => {
  const view = fixture(context);
  const path = '/api/ops/capacity-alerts';
  const get = async (url = path) => (await (await view.call(url, 'admin')).json() as any);
  view.stored.set('usage', { day: new Date().toISOString().slice(0, 10), rows_read: 1234, rows_written: 40_500 });
  view.restart();
  const initial = await get();
  const suggestion = initial.scaleRecommendations[0];
  const apply = { action: 'apply_scale', id: suggestion.executionId, limit: suggestion.applicableLimit, confirmed: true,
    expectedRevision: initial.revision };
  for (const account of [undefined, 'reader']) assert.equal((await view.call(path, account, apply)).status, account ? 403 : 401);
  for (const invalid of [{ confirmed: false }, { limit: 90_000 }, { limit: '54000' }, { extra: 1 }]) {
    assert.equal((await view.call(path, 'admin', { ...apply, ...invalid })).status, 400);
  }
  view.failCapacityWrite();
  assert.equal((await view.call(path, 'admin', apply)).status, 500);
  const failed = await get();
  assert.deepEqual(failed.targets, []);
  assert.equal(failed.revision, initial.revision);
  const results = await Promise.all([view.call(path, 'admin', apply), view.call(path, 'admin', apply)]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const conflict = await results.find(result => result.status === 409)!.json() as any;
  await view.waitForAudit();
  view.restart();
  const increased = await get();
  assert.equal(conflict.currentRevision, increased.revision);
  assert.deepEqual(conflict.guidance, { code: 'CAPACITY_REVISION_STALE', retryable: false });
  assert.match(conflict.retry.instruction, /请勿重放/);
  assert.doesNotMatch(JSON.stringify(conflict), /execution-|d1_|54000|apply_scale/);
  assert.ok(increased.revision > initial.revision);
  assert.equal(increased.resources[1].limit, 54_000);
  assert.equal(increased.incidents.length, 0);
  assert.equal((await get('/api/usage')).softLimits.rows_written, 54_000);
  assert.equal((await get('/api/ops/observability')).capacity.resources[1].limit, 54_000);
  const rollback = { action: 'rollback', id: increased.targets[0].executionId, confirmed: true, expectedRevision: increased.revision };
  assert.equal((await view.call(path, 'admin', { ...rollback, confirmed: false })).status, 400);
  assert.equal((await view.call(path, 'admin', { ...rollback, expectedRevision: initial.revision })).status, 409);
  assert.deepEqual((await get()).targets, increased.targets);
  const attempts = await Promise.all([view.call(path, 'admin', rollback), view.call('/api/v1/ops/capacity-alerts', 'admin', rollback)]);
  assert.deepEqual(attempts.map(result => result.status).sort(), [200, 409]);
  const duplicate = await attempts.find(result => result.status === 409)!.json() as any;
  assert.equal(duplicate.guidance.retryable, false);
  await view.waitForAudit();
  view.restart();
  const restored = await get();
  assert.equal(duplicate.currentRevision, restored.revision);
  assert.equal(restored.resources[1].limit, 45_000);
  assert.ok(restored.revision > increased.revision);
  assert.equal(restored.executions.filter((item: any) => item.action === 'rollback').length, 1);
  assert.equal(restored.incidents.length, 1);
  assert.equal(restored.executions.find((row: any) => row.action === 'rollback').sourceExecutionId, rollback.id);
  assert.equal((await get('/api/usage')).softLimits.rows_written, 45_000);
  assert.equal((view.stored.get('audit-log') as any).entries.filter((entry: any) =>
    entry.action === 'POST /api/ops/capacity-alerts' && entry.status === 200).length, 2);
  assert.equal((view.stored.get('audit-log') as any).entries.filter((entry: any) =>
    entry.action === 'POST /api/ops/capacity-alerts' && entry.status === 409).length, 3);
});

test('capacity rollback rejects a stale view even when the target remains active and rejects malformed versions', async context => {
  const view = fixture(context), path = '/api/ops/capacity-alerts';
  view.stored.set('usage', { day: new Date().toISOString().slice(0, 10), rows_read: 3_600_000, rows_written: 40_500 });
  view.restart();
  const initial = await (await view.call(path, 'admin')).json() as any;
  const acknowledge = { action: 'acknowledge', id: initial.incidents[0].id };
  for (const expectedRevision of [-1, 1.2, '0', null, [], {}, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await view.call(path, 'admin', { ...acknowledge, expectedRevision })).status, 400);
  }
  const first = await (await view.call(path, 'admin', { ...acknowledge, expectedRevision: initial.revision })).json() as any;
  const rollback = { action: 'rollback', id: first.incidents[0].lastActionId, confirmed: true, expectedRevision: first.revision };
  const second = await (await view.call(path, 'admin', { action: 'silence', id: first.incidents[1].id, minutes: 10,
    expectedRevision: first.revision })).json() as any;
  await view.waitForAudit();
  view.restart();
  const stale = await view.call('/api/v1/ops/capacity-alerts', 'admin', rollback);
  assert.equal(stale.status, 409);
  const staleBody = await stale.json() as any;
  assert.equal(staleBody.currentRevision, second.revision);
  assert.deepEqual(staleBody.retry, { method: 'GET', path: '/api/ops/capacity-alerts', expectedRevisionField: 'expectedRevision',
    instruction: '刷新并复核处置目标，仍适用时使用最新 revision 重试' });
  assert.deepEqual(staleBody.guidance, { code: 'CAPACITY_REVISION_STALE', retryable: true });
  assert.doesNotMatch(JSON.stringify(staleBody), /execution-|d1_|limit|incidentId|rollback/);
  const refreshed = await (await view.call(staleBody.retry.path, 'admin')).json() as any;
  assert.equal(refreshed.revision, staleBody.currentRevision);
  assert.equal(refreshed.incidents[0].lastActionId, rollback.id);
  const retry = await (await view.call(path, 'admin', { ...rollback, [staleBody.retry.expectedRevisionField]: refreshed.revision })).json() as any;
  assert.deepEqual(retry.incidents.map((row: any) => row.status), ['open', 'silenced']);
  assert.equal(retry.revision, second.revision + 1);
  assert.equal((await view.call(path, 'admin', { action: 'rollback', id: rollback.id, confirmed: true })).status, 400);
});

test('keyed capacity actions commit once, return the exact original result across aliases and never restore a rolled back target', async context => {
  const view = fixture(context), path = '/api/ops/capacity-alerts';
  view.stored.set('usage', { day: new Date().toISOString().slice(0, 10), rows_read: 123, rows_written: 40_500 });
  view.restart();
  const get = async () => await (await view.call(path, 'admin')).json() as any;
  const initial = await get();
  const target = initial.scaleRecommendations[0];
  const key = 'PRIVATE_RETRY_20261215';
  const apply = { action: 'apply_scale', id: target.executionId, limit: target.applicableLimit, confirmed: true,
    expectedRevision: initial.revision };
  const retry = () => view.call(path, 'admin', apply, origin, undefined, key);
  view.failCapacityWrite();
  assert.equal((await retry()).status, 500);
  assert.equal(view.stored.has('capacity-retry-index'), false);
  view.restart();
  const results = await Promise.all([retry(), view.call('/api/v1/ops/capacity-alerts', 'admin', { idempotencyKey: key, ...apply })]);
  assert.deepEqual(results.map(result => result.status), [200, 200]);
  assert.deepEqual(results.map(result => result.headers.get('Idempotency-Replayed')).sort(), ['false', 'true']);
  const [original, duplicate] = await Promise.all(results.map(result => result.text()));
  assert.equal(duplicate, original);
  const increased = JSON.parse(original);
  assert.equal(increased.executions.filter((entry: any) => entry.action === 'apply_scale').length, 1);
  assert.equal((await get()).revision, increased.revision);
  const rollback = { action: 'rollback', id: increased.targets[0].executionId, confirmed: true, expectedRevision: increased.revision,
    idempotencyKey: 'PRIVATE_UNDO_20261215' };
  const reverted = await (await view.call(path, 'admin', rollback)).json() as any;
  assert.deepEqual(reverted.targets, []);
  await view.waitForAudit();
  view.restart();
  const late = await retry();
  assert.equal(late.headers.get('Idempotency-Replayed'), 'true');
  assert.equal(await late.text(), original);
  const undoAgain = await view.call(path, 'admin', rollback);
  assert.equal(undoAgain.headers.get('Idempotency-Replayed'), 'true');
  assert.deepEqual(await undoAgain.json(), reverted);
  const latest = await get();
  assert.equal(latest.revision, reverted.revision);
  assert.equal(latest.resources[1].limit, 45_000);
  assert.equal(latest.executions.filter((entry: any) => entry.action === 'rollback').length, 1);
  assert.doesNotMatch(JSON.stringify([...view.stored]), /PRIVATE_(?:RETRY|UNDO)_20261215/);
});

test('capacity retries reject conflicting payloads and ambiguous keys without claiming keys on stale revisions', async context => {
  const view = fixture(context), path = '/api/ops/capacity-alerts';
  view.stored.set('usage', { day: new Date().toISOString().slice(0, 10), rows_read: 3_600_000, rows_written: 40_500 });
  view.restart();
  const initial = await (await view.call(path, 'admin')).json() as any;
  const action = { action: 'silence', id: initial.incidents[0].id, minutes: 5, expectedRevision: initial.revision };
  const key = 'silence-request:01';
  for (const idempotencyKey of [null, true, 'short', 'contains space', 'a'.repeat(129)]) {
    assert.equal((await view.call(path, 'admin', { ...action, idempotencyKey })).status, 400);
  }
  assert.equal((await view.call(path, 'admin', { ...action, idempotencyKey: key }, origin, undefined, key)).status, 400);
  const stale = await view.call(path, 'admin', { ...action, expectedRevision: 0, idempotencyKey: key });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json() as any).guidance.code, 'CAPACITY_REVISION_STALE');
  assert.equal(view.stored.has('capacity-retry-index'), false);
  const silenced = await (await view.call(path, 'admin', { ...action, idempotencyKey: key })).json() as any;
  assert.equal(silenced.incidents[0].status, 'silenced');
  for (const request of [{ ...action, minutes: 6 }, { ...action, id: initial.incidents[1].id },
    { ...action, expectedRevision: silenced.revision }, { action: 'resume', id: action.id }]) {
    const response = await view.call(path, 'admin', { ...request, idempotencyKey: key });
    assert.equal(response.status, 409);
    const conflict = await response.json() as any;
    assert.deepEqual(conflict.guidance, { code: 'CAPACITY_IDEMPOTENCY_CONFLICT', retryable: false });
    assert.doesNotMatch(JSON.stringify(conflict), /silence-request|d1_reads|execution-/);
  }
  const current = await (await view.call(path, 'admin')).json() as any;
  assert.equal(current.revision, silenced.revision);
  assert.deepEqual(current.incidents, silenced.incidents);
});

test('capacity keys are isolated per administrator and expire exactly at 24 hours without sliding on replay', async context => {
  let now = Date.parse('2026-12-15T12:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), path = '/api/ops/capacity-alerts';
  view.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('operator', 'operator', 'PRIVATE_PASSWORD_SHA', 'admin', '', 'v1');
  view.stored.set('usage', { day: '2026-12-15', rows_read: 123, rows_written: 40_500 });
  view.restart();
  const initial = await (await view.call(path, 'admin')).json() as any;
  const action = { action: 'silence', id: initial.incidents[0].id, minutes: 5, idempotencyKey: 'same-key-for-two-admins' };
  const first = await view.call(path, 'admin', action);
  assert.equal(first.headers.get('Idempotency-Replayed'), 'false');
  const second = await view.call(path, 'operator', { ...action, minutes: 10 });
  assert.equal(second.headers.get('Idempotency-Replayed'), 'false');
  assert.equal((view.stored.get('capacity-retry-index') as any[]).length, 2);
  now += 86_400_000 - 1;
  const replay = await view.call(path, 'admin', action);
  assert.equal(replay.headers.get('Idempotency-Replayed'), 'true');
  assert.equal(await replay.text(), await first.text());
  now++;
  const expired = await view.call(path, 'admin', action);
  assert.equal(expired.status, 400);
  assert.equal(expired.headers.has('Idempotency-Replayed'), false);
  await view.tick();
  assert.equal(view.stored.has(CAPACITY_RETRY_INDEX), false);
  for (const slot of [0, 1]) assert.equal(view.stored.has(`capacity-retry-response:${slot}`), false);
});

test('capacity expiry repairs its alarm, retries rolled back cleanup and deletes only due receipts during a D1 pause', async context => {
  let now = Date.parse('2026-12-15T12:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), path = '/api/ops/capacity-alerts';
  view.stored.set('usage', { day: '2026-12-15', rows_read: 123, rows_written: 40_500 });
  view.restart();
  const initial = await (await view.call(path, 'admin')).json() as any;
  const action = { action: 'silence', id: initial.incidents[0].id, minutes: 30 };
  const firstExpiry = now + 86_400_000;
  assert.equal((await view.call(path, 'admin', { ...action, idempotencyKey: 'first-expiring' })).status, 200);
  now += 10 * 60_000;
  const secondExpiry = now + 86_400_000;
  const second = { ...action, idempotencyKey: 'second-expiring' };
  const original = await (await view.call(path, 'admin', second)).text();
  const pausedThrough = secondExpiry + 60_000;
  view.stored.set('scheduler', { ...createSchedulerState(now), quotaPausedUntil: pausedThrough });
  view.stored.set('backend-policies', { cleanup: { nextAt: pausedThrough, metadataAt: pausedThrough, cursor: '' } });
  view.dropAlarm();
  view.restart();
  const replay = await view.call(path, 'admin', second);
  assert.equal(replay.headers.get('Idempotency-Replayed'), 'true');
  assert.equal(await replay.text(), original);
  assert.equal(view.alarm(), firstExpiry);
  const before = view.queries.length;
  now = firstExpiry;
  view.failCleanup();
  await view.tick();
  assert.equal(view.alarm(), now + 60_000);
  assert.equal((view.stored.get(CAPACITY_RETRY_INDEX) as any[]).length, 2);
  assert.equal(view.stored.has('capacity-retry-response:0'), true);
  now += 60_000;
  await view.tick();
  assert.equal(view.alarm(), secondExpiry);
  assert.equal((view.stored.get(CAPACITY_RETRY_INDEX) as any[]).length, 1);
  assert.equal(view.stored.has('capacity-retry-response:0'), false);
  assert.equal(view.stored.has('capacity-retry-response:1'), true);
  assert.equal(view.queries.length, before);
  assert.equal(await (await view.call(path, 'admin', second)).text(), original);
  now = secondExpiry;
  await view.tick();
  assert.equal(view.alarm(), pausedThrough);
  assert.equal([...view.stored.keys()].some(key => key.startsWith('capacity-retry-')), false);
});

test('cleanup telemetry survives transaction rollback, concurrent reads, backoff and restart without leaking receipts', async context => {
  let now = Date.parse('2026-12-15T12:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), path = '/api/ops/capacity-alerts';
  const metrics = `${path}/idempotency/cleanup`;
  const read = async () => (await (await view.call(metrics, 'admin')).json() as any);
  const expiry = now + 86_400_000;
  const until = expiry + 3_600_000;
  view.stored.set('usage', { day: '2026-12-15', rows_read: 123, rows_written: 40_500 });
  view.stored.set('scheduler', { ...createSchedulerState(now), quotaPausedUntil: until });
  view.stored.set('backend-policies', { cleanup: { nextAt: until, metadataAt: until, cursor: '' } });
  view.restart();
  const initial = await (await view.call(path, 'admin')).json() as any;
  assert.equal((await view.call(metrics + '?keys=true', 'admin')).status, 400);
  assert.equal((await read()).nextExpiryAt, null);
  const action = { action: 'silence', id: initial.incidents[0].id, minutes: 30, idempotencyKey: 'private-cleanup' };
  assert.equal((await view.call(path, 'admin', action)).status, 200);
  assert.equal((await read()).active, 1);
  now = expiry;
  for (const attempt of [1, 2]) {
    view.failCleanup();
    await view.tick();
    const [snapshot, alias] = await Promise.all([read(), view.call(metrics.replace('/api/', '/api/v1/'), 'admin')]);
    assert.deepEqual(await alias.json(), snapshot);
    assert.equal(snapshot.consecutiveFailures, attempt);
    assert.equal(snapshot.lastFailureAt, now);
    assert.equal(snapshot.active, 0);
    assert.equal(snapshot.overdue, 1);
    assert.equal(snapshot.oldestOverdueMs, now - expiry);
    assert.deepEqual(snapshot.alarm, { completed: 0, failures: attempt, expired: 0 });
    assert.equal(snapshot.nextCleanupAt, now + 60_000 * attempt);
    assert.doesNotMatch(JSON.stringify(snapshot), /private-cleanup|[a-f0-9]{64}|slot|keyHash|responseHash|incidents/);
    assert.equal(view.stored.has('capacity-retry-response:0'), true);
    view.dropAlarm();
    await view.waitForAudit();
    view.restart();
    assert.deepEqual(await read(), snapshot);
    assert.equal(view.alarm(), snapshot.nextCleanupAt);
    now = snapshot.nextCleanupAt;
  }
  await view.tick();
  view.restart();
  const recovered = await read();
  assert.equal(recovered.consecutiveFailures, 0);
  assert.equal(recovered.lastSuccessAt, now);
  assert.equal(recovered.maxDelayMs, 180_000);
  assert.deepEqual(recovered.alarm, { completed: 1, failures: 2, expired: 1 });
  assert.equal(recovered.overdue, 0);
  assert.equal(recovered.nextCleanupAt, null);
  assert.equal(view.stored.has('capacity-retry-response:0'), false);
});

test('damaged receipt index is visible to admins and failed cleanup never deletes unknown slots', async context => {
  const view = fixture(context);
  view.stored.set(CAPACITY_RETRY_INDEX, [{ slot: 90, keyHash: 'PRIVATE_KEY' }]);
  view.stored.set('capacity-retry-response:0', 'PRIVATE_RESPONSE');
  view.restart();
  await view.tick();
  const metrics = await (await view.call('/api/ops/capacity-alerts/idempotency/cleanup', 'admin')).json() as any;
  assert.equal(metrics.indexValid, false);
  assert.equal(metrics.active, null);
  assert.equal(metrics.overdue, null);
  assert.equal(metrics.nextExpiryAt, null);
  assert.equal(metrics.nextCleanupAt, metrics.lastFailureAt + 60_000);
  assert.equal(metrics.consecutiveFailures, 1);
  assert.equal(metrics.backlogAlert.level, 'critical');
  assert.deepEqual(metrics.backlogEvents.map((event: any) => [event.transition, event.reasons]), [['opened', ['invalid_index']]]);
  assert.equal(view.stored.get('capacity-retry-response:0'), 'PRIVATE_RESPONSE');
  assert.doesNotMatch(JSON.stringify(metrics), /PRIVATE|keyHash|slot/);
});

test('unreadable cleanup state never reports a recovery or a fabricated count and damaged event data is discarded', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const initial = normalizeCapacityCleanup(undefined, now);
  const failed = cleanupFailed(initial, 'request', now);
  assert.deepEqual(failed.backlogEvents, []);
  const warned = cleanupFailed(failed, 'request', now + 1);
  assert.deepEqual(warned.backlogEvents, [{ transition: 'opened', trigger: 'request', indexValid: null,
    openedAt: now + 1, at: now + 1, overdue: null, oldestOverdueMs: null, consecutiveFailures: 2, policy: initial.escalationPolicy, ordinal: 0 }]);
  const previous = cleanupFailed(warned, 'alarm', now + 2);
  assert.equal(previous.backlogEvents, warned.backlogEvents);
  const damaged = { ...previous, backlogEvents: [null, { ...warned.backlogEvents[0], transition: 'recovered' },
    { ...warned.backlogEvents[0], indexValid: true, overdue: 33, oldestOverdueMs: 0 },
    { ...warned.backlogEvents[0], private: 'PRIVATE_VALUE' }, { ...warned.backlogEvents[0], at: now + 10 }] };
  const restored = normalizeCapacityCleanup(damaged, now + 2);
  assert.deepEqual(restored, previous);
  const report = capacityCleanupView(undefined, restored, now + 2);
  assert.equal(report.backlogAlert.level, 'warning');
  assert.equal(report.backlogEvents[0].overdue, null);
  assert.equal(report.nextCleanupAt, cleanupAlarmAt(Infinity, restored));
  assert.equal(report.nextCleanupAt, now + 2 + 4 * 60_000);
});

test('cleanup backlog opens, escalates once and recovers only on a committed transaction across restarts', async context => {
  let now = Date.parse('2026-12-15T12:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const logs = context.mock.method(console, 'warn', () => {});
  const view = fixture(context), path = '/api/ops/capacity-alerts';
  const read = async () => await (await view.call(path + '/idempotency/cleanup', 'admin')).json() as any;
  const expiry = now + 86_400_000, until = expiry + 3_600_000;
  view.stored.set('usage', { day: '2026-12-15', rows_read: 123, rows_written: 40_500 });
  view.stored.set('scheduler', { ...createSchedulerState(now), quotaPausedUntil: until });
  view.stored.set('backend-policies', { cleanup: { nextAt: until, metadataAt: until, cursor: '' } });
  view.restart();
  const initial = await (await view.call(path, 'admin')).json() as any;
  const action = { action: 'silence', id: initial.incidents[0].id, minutes: 30, idempotencyKey: 'private-backlog' };
  assert.equal((await view.call(path, 'admin', action)).status, 200);
  now = expiry;
  for (const attempts of [1, 2, 3, 4, 5]) {
    view.failCleanup();
    await view.tick();
    const snapshot = await read();
    assert.equal(snapshot.backlogAlert.level, attempts === 1 ? 'normal' : attempts < 4 ? 'warning' : 'critical');
    assert.equal(snapshot.backlogAlert.openedAt, attempts === 1 ? null : expiry + 60_000);
    assert.equal(snapshot.backlogEvents.length, attempts === 1 ? 0 : attempts < 4 ? 1 : 2);
    assert.equal(snapshot.backlogEvents.some((event: any) => event.transition === 'recovered'), false);
    assert.equal(snapshot.overdue, 1);
    view.dropAlarm();
    view.restart();
    assert.deepEqual(await read(), snapshot);
    assert.equal(view.alarm(), snapshot.nextCleanupAt);
    now = snapshot.nextCleanupAt;
  }
  await view.tick();
  view.restart();
  const recovered = await read();
  assert.equal(recovered.backlogAlert.level, 'normal');
  assert.equal(recovered.backlogAlert.openedAt, null);
  assert.deepEqual(recovered.backlogEvents.map((event: any) => [event.transition, event.level]),
    [['recovered', 'normal'], ['escalated', 'critical'], ['opened', 'warning']]);
  assert.equal(recovered.backlogEvents[0].durationMs, now - expiry - 60_000);
  assert.equal(recovered.nextCleanupAt, null);
  assert.equal(recovered.escalationEffect, undefined);
  const effects = await (await view.call(path + '/idempotency/cleanup?effectDays=1', 'admin')).json() as any;
  const { overall, byPolicy } = effects.escalationEffect;
  assert.equal(overall.thresholdEscalations, 1);
  assert.equal(overall.timedEscalations, 0);
  assert.equal(overall.timers.recoveryRate, null);
  assert.equal(overall.toCriticalMs.p50, 6 * 60_000);
  assert.equal(overall.recoveryMs.max, recovered.backlogEvents[0].durationMs);
  assert.deepEqual(byPolicy, [{ group: 'single', policy: recovered.escalationPolicy, ...overall }]);
  const notices = logs.mock.calls.map(call => call.arguments).filter(args => args[0] === 'capacity_cleanup_backlog');
  assert.deepEqual(notices.map(([, event]) => event.transition), ['opened', 'escalated', 'recovered']);
  assert.doesNotMatch(JSON.stringify([notices, recovered]), /private-backlog|[a-f0-9]{64}|slot|keyHash|incidents/);
});

const cleanupPath = '/api/ops/capacity-alerts/idempotency/cleanup';
const escalation = { expectedRevision: 0, escalateAfterMinutes: 1, reminderMinutes: 5, maxReminders: 1 };

async function readComparisonCsv(response: Response) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'text/csv; charset=utf-8');
  assert.equal(response.headers.get('Cache-Control'), 'no-store, private');
  assert.match(response.headers.get('Content-Disposition') ?? '', /^attachment; filename="capacity-cleanup-comparison-\d+d\.csv"$/);
  const csv = await response.text();
  assert.ok(csv.endsWith('\r\n'));
  assert.doesNotMatch(csv, /PRIVATE|keyHash|receipt|trigger|overdue|NaN|undefined|null|\.invalid/i);
  const [header, ...rows] = csv.slice(0, -2).split('\r\n').map(line => line.slice(1, -1).split('","'));
  assert.deepEqual(header, ['scope', 'policy_revision', 'escalate_after_minutes', 'reminder_minutes', 'max_reminders',
    'status', 'metric', 'current', 'previous', 'delta', 'current_from_utc', 'current_through_utc', 'current_partial',
    'current_excluded_events', 'previous_from_utc', 'previous_through_utc', 'previous_partial', 'previous_excluded_events']);
  return rows.map(row => {
    assert.equal(row.length, header.length);
    return Object.fromEntries(header.map((key, index) => [key, row[index]]));
  });
}

test('shared templates recompute current comparison data for admins and cannot be overridden or used after expiry', async context => {
  let now = Date.parse('2026-12-15T12:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), alias = cleanupPath.replace('/api/', '/api/v1/');
  const request = { action: 'share_template', effectDays: 1, template: 'custom', metrics: 'opened,recoveryMs.p95', ttlMinutes: 1 };
  const list = async () => (await (await view.call(alias + '?shares=1', 'admin')).json() as any).shares;
  for (const account of [undefined, 'reader']) {
    const denied = account ? 403 : 401;
    assert.equal((await view.call(alias, account, request)).status, denied);
    assert.equal((await view.call(cleanupPath + '?shares=1', account)).status, denied);
  }
  assert.equal((await view.call(alias, 'admin', { ...request, metrics: 'PRIVATE' })).status, 400);
  assert.deepEqual(await list(), []);
  view.failShareWrite();
  assert.equal((await view.call(cleanupPath, 'admin', request)).status, 500);
  assert.deepEqual(await list(), []);
  const { share, downloadPath } = await (await view.call(alias, 'admin', request)).json() as any;
  assert.equal(share.expiresAt, now + 60_000);
  const link = '?shareId=' + share.shareId;
  assert.equal(downloadPath, cleanupPath + link);
  assert.equal((await view.call(cleanupPath + link)).status, 401);
  assert.equal((await view.call(alias + link, 'reader')).status, 403);
  for (const query of ['?shares=0', '?shares=1&shares=1', '?shareId=invalid', link + link.replace('?', '&'),
    link + '&template=full', link + '&metrics=opened', link + '&effectDays=30', link + '&shares=1']) {
    assert.equal((await view.call(alias + query, 'admin')).status, 400);
  }
  const rows = await readComparisonCsv(await view.call(downloadPath, 'admin'));
  assert.deepEqual(rows.map(row => row.metric), ['opened', 'recoveryMs.p95', 'recoveryMs.samples']);
  assert.equal(rows[0].current, '0');
  await view.waitForAudit();
  now += 20_000;
  const metrics = cleanupFailed(cleanupFailed(normalizeCapacityCleanup(undefined, now), 'alarm', now), 'alarm', now);
  view.stored.set(CAPACITY_CLEANUP_METRICS, metrics);
  view.restart();
  assert.deepEqual(await list(), [share]);
  const fresh = await readComparisonCsv(await view.call(alias + link, 'admin'));
  const direct = cleanupPath + '?effectDays=1&compare=previous&format=csv&template=custom&metrics=opened,recoveryMs.p95';
  assert.deepEqual(fresh, await readComparisonCsv(await view.call(direct, 'admin')));
  assert.equal(fresh[0].current, '1');
  const accessStats = await (await view.call(cleanupPath + '?shareStats=1', 'admin')).json() as any;
  assert.deepEqual(accessStats.stats, [{ shareId: share.shareId, views: 2, lastViewedAt: now, failedViews: 4 }]);
  const accessTrend = await (await view.call(cleanupPath + '?shareTrend=1&days=1', 'admin')).json() as any;
  assert.deepEqual(accessTrend.trend.totals, { views: 2, failedViews: 4, attempts: 6 });
  assert.equal(accessTrend.trend.shares[0].shareId, share.shareId);
  assert.doesNotMatch(JSON.stringify(view.stored.get('cleanup-template-shares')), /PRIVATE|backlogEvents|current|\.csv/);
  now = share.expiresAt;
  assert.equal((await view.call(cleanupPath + link, 'admin')).status, 404);
  assert.deepEqual(await list(), []);
});

test('template revocation is durable, idempotent, audited and isolated from escalation policy changes', async context => {
  const view = fixture(context), alias = cleanupPath.replace('/api/', '/api/v1/');
  const request = { action: 'share_template', effectDays: 7, template: 'overview' };
  const policy = async () => (await (await view.call(cleanupPath, 'admin')).json() as any).escalationPolicy;
  const original = await policy();
  const created = await Promise.all([cleanupPath, alias].map(route => view.call(route, 'admin', request)));
  const [first, second] = await Promise.all(created.map(async response => (await response.json() as any).share));
  assert.notEqual(first.shareId, second.shareId);
  const revoke = { action: 'revoke_template', shareId: first.shareId };
  const link = cleanupPath + '?shareId=' + first.shareId;
  assert.equal((await view.call(alias, 'reader', revoke)).status, 403);
  assert.equal((await view.call(alias + '?shares=1', 'admin', revoke)).status, 400);
  view.failShareWrite();
  assert.equal((await view.call(cleanupPath, 'admin', revoke)).status, 500);
  assert.equal((await view.call(link, 'admin')).status, 200);
  assert.deepEqual(await (await view.call(alias, 'admin', revoke)).json(), { ok: true, revoked: true });
  await view.waitForAudit();
  view.restart();
  assert.equal((await view.call(link, 'admin')).status, 404);
  assert.deepEqual(await (await view.call(alias, 'admin', revoke)).json(), { ok: true, revoked: false });
  assert.deepEqual(await (await view.call(alias + '?shares=1', 'admin')).json(), { ok: true, shares: [second] });
  assert.deepEqual(await policy(), original);
  await view.waitForAudit();
  const events = (view.stored.get('audit-log') as any).entries.filter((entry: any) =>
    entry.action === `POST ${cleanupPath}`);
  assert.deepEqual(events.map((entry: any) => entry.status), [200, 200, 400, 500, 200, 200]);
  assert.doesNotMatch(JSON.stringify(events), /shareId|share_template|overview|revoke_template/);
});

test('renewal and link rotation are guarded across aliases, write failures and coordinator restarts', async context => {
  const now = Date.parse('2026-12-15T01:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), alias = cleanupPath.replace('/api/', '/api/v1/');
  const request = { action: 'share_template', effectDays: 1, template: 'latency', ttlMinutes: 5 };
  const { share, downloadPath } = await (await view.call(alias, 'admin', request)).json() as any;
  const extend = { action: 'extend_template', shareId: share.shareId, expectedExpiresAt: share.expiresAt, extendMinutes: 5 };
  assert.equal((await view.call(alias, 'reader', extend)).status, 403);
  const concurrent = await Promise.all([alias, cleanupPath].map(route => view.call(route, 'admin', extend)));
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409]);
  const replacement = await concurrent.find(response => response.ok)!.json() as any;
  assert.equal(replacement.downloadPath, downloadPath);
  assert.deepEqual(replacement.share, { ...share, expiresAt: now + 600_000 });
  const rotate = { action: 'rotate_template', shareId: share.shareId, expectedExpiresAt: replacement.share.expiresAt };
  assert.equal((await view.call(cleanupPath, 'admin', { ...rotate, expectedExpiresAt: share.expiresAt })).status, 409);
  view.failShareWrite();
  assert.equal((await view.call(alias, 'admin', rotate)).status, 500);
  const initial = await readComparisonCsv(await view.call(downloadPath, 'admin'));
  const rotated = await (await view.call(alias, 'admin', rotate)).json() as any;
  assert.notEqual(rotated.downloadPath, downloadPath);
  assert.deepEqual(rotated.share, { ...replacement.share, shareId: rotated.share.shareId });
  await view.waitForAudit();
  view.restart();
  assert.equal((await view.call(downloadPath, 'admin')).status, 404);
  assert.deepEqual(await readComparisonCsv(await view.call(rotated.downloadPath, 'admin')), initial);
  assert.equal((await view.call(cleanupPath, 'admin', rotate)).status, 409);
  const list = async (query: string) => (await (await view.call(alias + '?shares=1&' + query, 'admin')).json() as any).shares;
  assert.deepEqual(await list('expiringMinutes=9'), []);
  assert.deepEqual(await list('expiringMinutes=10&template=latency'), [rotated.share]);
  assert.deepEqual(await list('template=full'), []);
});

test('bulk revocation previews never write shares and all targets must still match on confirmation', async context => {
  const view = fixture(context), alias = cleanupPath.replace('/api/', '/api/v1/');
  const create = async () => (await (await view.call(cleanupPath, 'admin', {
    action: 'share_template', template: 'overview', effectDays: 3,
  })).json() as any).share;
  const first = await create(), second = await create(), kept = await create();
  const targets = [first, second].map(item => ({ shareId: item.shareId, expectedExpiresAt: item.expiresAt }));
  const preview = { action: 'preview_revoke_templates', targets };
  const confirm = { action: 'revoke_templates', confirmed: true, targets };
  const list = async () => (await (await view.call(cleanupPath + '?shares=1', 'admin')).json() as any).shares;
  for (const request of [preview, confirm]) {
    assert.equal((await view.call(alias, undefined, request)).status, 401);
    assert.equal((await view.call(alias, 'reader', request)).status, 403);
  }
  view.failShareWrite();
  const report = await (await view.call(alias, 'admin', preview)).json() as any;
  assert.deepEqual(report.preview, { canRevoke: true, targets: targets.map((target, index) => ({
    index, status: 'ready', expiresAt: target.expectedExpiresAt, template: 'overview',
  })) });
  assert.equal((await view.call(cleanupPath, 'admin', confirm)).status, 500);
  assert.deepEqual(await list(), [kept, second, first]);
  const extend = { action: 'extend_template', ...targets[1], extendMinutes: 10 };
  const { share: changed } = await (await view.call(alias, 'admin', extend)).json() as any;
  const stale = await (await view.call(cleanupPath, 'admin', preview)).json() as any;
  assert.equal(stale.preview.canRevoke, false);
  assert.equal(stale.preview.targets[1].status, 'changed');
  assert.equal(stale.preview.targets[1].expiresAt, changed.expiresAt);
  assert.equal((await view.call(alias, 'admin', confirm)).status, 409);
  assert.deepEqual(await list(), [kept, changed, first]);
  targets[1].expectedExpiresAt = changed.expiresAt;
  assert.deepEqual(await (await view.call(alias, 'admin', confirm)).json(), { ok: true, revokedCount: 2 });
  await view.waitForAudit();
  view.restart();
  assert.deepEqual(await list(), [kept]);
  const missing = await (await view.call(alias, 'admin', preview)).json() as any;
  assert.equal(missing.preview.canRevoke, false);
  assert.deepEqual(missing.preview.targets.map((item: any) => item.status), ['unavailable', 'unavailable']);
  assert.doesNotMatch(JSON.stringify(view.stored.get('audit-log')), /shareId|expectedExpiresAt|overview/);
});

test('cleanup comparisons measure independent UTC cohorts at each cutoff and match complete policy snapshots', async context => {
  const midnight = Date.parse('2026-12-15T00:00:00Z'), now = midnight + 3_600_000;
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), alias = cleanupPath.replace('/api/', '/api/v1/');
  const metrics = updateCleanupEscalation(normalizeCapacityCleanup(undefined, now), escalation)!;
  const policy = metrics.escalationPolicy;
  const opened = (at: number) => cleanupFailed(cleanupFailed(metrics, 'alarm', at), 'alarm', at).backlogEvents[0];
  const closed = (opening: ReturnType<typeof opened>, delay: number, ordinal: number) => ({ ...opening, transition: 'recovered',
    at: opening.at + delay, ordinal, indexValid: true, overdue: 0, oldestOverdueMs: null, consecutiveFailures: 0 });
  const timed = (opening: ReturnType<typeof opened>, delay: number, reminder = 0) => ({ ...opening, at: opening.at + delay,
    transition: reminder ? 'reminder' : 'escalated', ordinal: 1 + reminder, policy: undefined,
    timer: { reminder, policyRevision: policy.revision, afterMinutes: reminder ? 5 : 1 } });
  const outside = opened(midnight - DAY_MS - 5), first = opened(midnight - DAY_MS), straddling = opened(midnight - 60_001);
  const current = opened(midnight + 1), last = opened(midnight + 600_000);
  const backlogEvents = [outside, closed(outside, 4, 1), first, timed(first, 60_000), timed(first, 360_000, 1), closed(first, 380_000, 3),
    straddling, timed(straddling, 60_000), closed(straddling, 60_001, 2), current, timed(current, 70_000), closed(current, 80_000, 2),
    last, closed(last, 1_000, 1)];
  view.stored.set(CAPACITY_CLEANUP_METRICS, { ...metrics, backlogEvents });
  view.restart();
  const writes = view.changes();
  const plain = await (await view.call(cleanupPath + '?effectDays=1', 'admin')).json() as any;
  assert.equal(plain.escalationComparison, undefined);
  const report = await (await view.call(alias + '?compare=previous&effectDays=1', 'admin')).json() as any;
  assert.deepEqual(report.escalationEffect, plain.escalationEffect);
  assert.equal(report.escalationEffect.from, midnight);
  assert.equal(report.escalationEffect.through, now);
  const { previous, partial, change, byPolicy } = report.escalationComparison;
  assert.equal(partial, false);
  assert.equal(previous.from, midnight - DAY_MS);
  assert.equal(previous.through, midnight - 1);
  assert.equal(previous.overall.opened, 2);
  assert.equal(previous.overall.active, 1);
  assert.equal(previous.overall.timers.pending, 1);
  assert.equal(previous.overall.timers.recoveryRate, 0.5);
  assert.equal(change.opened, 0);
  assert.equal(change.active, -1);
  assert.equal(change.recovered, 1);
  assert.equal(change.resolvedBeforeEscalation, 1);
  assert.deepEqual(change.recoveryMs, { samples: 1, p50: -379_000, p95: -300_000, max: -300_000 });
  assert.equal(change.timers.previousDecided, 2);
  assert.equal(change.timers.currentDecided, 1);
  assert.equal(change.timers.recoveryRateDeltaPercentagePoints, 50);
  assert.equal(change.timers.latenessMs.p95, 10_000);
  assert.equal(change.timers.afterNoticeMs.p50, -10_000);
  assert.deepEqual(byPolicy, [{ group: 'single', policy, status: 'matched', change }]);
  const file = await view.call(alias + '?format=csv&compare=previous&effectDays=1', 'admin');
  assert.equal(file.headers.get('X-Subhub-API-Version'), '1');
  const rows = await readComparisonCsv(file);
  assert.equal(rows.length, 68);
  for (const scope of ['overall', 'single']) {
    const entries = rows.filter(row => row.scope === scope);
    assert.equal(new Set(entries.map(row => row.metric)).size, 34);
    assert.ok(entries.every(row => row.status === 'matched' && row.current_through_utc === new Date(now).toISOString() &&
      row.previous_through_utc === new Date(midnight - 1).toISOString() && row.policy_revision === (scope === 'single' ? '1' : '')));
    const values = (name: string) => {
      const row = entries.find(entry => entry.metric === name)!;
      return [row.current, row.previous, row.delta];
    };
    assert.deepEqual(values('active'), ['0', '1', '-1']);
    assert.deepEqual(values('timers.decided'), ['1', '2', '-1']);
    assert.deepEqual(values('timers.recoveryPercent'), ['100', '50', '50']);
    assert.deepEqual(values('recoveryMs.p50'), ['1000', '380000', '-379000']);
  }
  assert.deepEqual(view.stored.get(CAPACITY_CLEANUP_METRICS), { ...metrics, backlogEvents });
  assert.equal(view.changes(), writes);
});

test('comparison templates are opt-in CSV projections on both admin routes with safe denominators', async context => {
  const view = fixture(context), before = view.changes();
  for (const path of [cleanupPath, cleanupPath.replace('/api/', '/api/v1/')]) {
    const csv = path + '?effectDays=7&compare=previous&format=csv';
    const custom = csv + '&template=custom&metrics=timers.recoveryPercent%2CrecoveryMs.p95%2Cactive';
    assert.equal((await view.call(custom)).status, 401);
    assert.equal((await view.call(custom, 'reader')).status, 403);
    const selected = await readComparisonCsv(await view.call(custom, 'admin'));
    assert.deepEqual(selected.map(row => row.metric), ['timers.recoveryPercent', 'recoveryMs.p95', 'active', 'timers.decided', 'recoveryMs.samples']);
    assert.deepEqual(selected.map(row => row.current), ['', '', '0', '0', '0']);
    const latency = await readComparisonCsv(await view.call(csv + '&template=latency', 'admin'));
    assert.equal(latency.length, 20);
    const overview = await readComparisonCsv(await view.call(csv + '&template=overview', 'admin'));
    assert.equal(overview.length, 8);
    for (const query of ['&template=overview&metrics=active', '&template=custom&metrics=unknown', '&template=latency&template=full']) {
      assert.equal((await view.call(csv + query, 'admin')).status, 400);
    }
    assert.equal((await view.call(path + '?effectDays=7&compare=previous&template=overview', 'admin')).status, 400);
  }
  assert.equal(view.changes(), before);
});

test('comparison queries require a single valid window, and absent samples never produce rates or duration deltas', async context => {
  const view = fixture(context);
  for (const path of [cleanupPath, cleanupPath.replace('/api/', '/api/v1/')]) {
    const query = path + '?effectDays=30&compare=previous';
    assert.equal((await view.call(query)).status, 401);
    assert.equal((await view.call(query, 'reader')).status, 403);
    for (const suffix of ['compare=previous', 'effectDays=1&compare=', 'effectDays=30&compare=weekly',
      'effectDays=30&compare=previous&compare=previous', 'effectDays=3&effectDays=3&compare=previous',
      'effectDays=7&compare=previous&other=true', 'effectDays=7&format=csv', 'format=csv&compare=previous',
      'effectDays=7&compare=previous&format=json', 'format=csv&compare=previous&effectDays=7&format=csv']) {
      assert.equal((await view.call(`${path}?${suffix}`, 'admin')).status, 400);
    }
    const { escalationEffect, escalationComparison } = await (await view.call(query, 'admin')).json() as any;
    assert.equal(escalationComparison.previous.from, escalationEffect.from - 30 * DAY_MS);
    assert.equal(escalationComparison.previous.through, escalationEffect.from - 1);
    assert.equal(escalationComparison.change.timers.recoveryRateDeltaPercentagePoints, null);
    assert.deepEqual(escalationComparison.change.afterCriticalMs, { samples: 0, p50: null, p95: null, max: null });
    assert.deepEqual(escalationComparison.byPolicy, []);
    const download = query + '&format=csv';
    assert.equal((await view.call(download)).status, 401);
    assert.equal((await view.call(download, 'reader')).status, 403);
    const rows = await readComparisonCsv(await view.call(download, 'admin'));
    assert.equal(rows.length, 34);
    assert.ok(rows.every(row => row.scope === 'overall'));
    assert.equal(rows.find(row => row.metric === 'timers.decided')?.delta, '0');
    for (const name of ['timers.recoveryPercent', 'recoveryMs.p50', 'timers.latenessMs.max']) {
      const row = rows.find(entry => entry.metric === name)!;
      assert.deepEqual([row.current, row.previous, row.delta], ['', '', '']);
    }
  }
});

test('cleanup comparisons refuse to attribute changes to mismatched, mixed or unknown policy versions', async context => {
  const midnight = Date.parse('2026-12-15T00:00:00Z'), now = midnight + 3_600_000;
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context);
  const metrics = updateCleanupEscalation(normalizeCapacityCleanup(undefined, now), escalation)!;
  const policy = metrics.escalationPolicy, changed = { ...policy, maxReminders: 2 };
  const pair = (at: number, opening?: typeof policy, closing = opening) => {
    const event = cleanupFailed(cleanupFailed(metrics, 'alarm', at), 'alarm', at).backlogEvents[0];
    return [{ ...event, policy: opening }, { ...event, policy: closing, at: at + 10, transition: 'recovered', ordinal: 1,
      indexValid: true, overdue: 0, oldestOverdueMs: null, consecutiveFailures: 0 }];
  };
  const backlogEvents = [...pair(midnight - 6000, policy), ...pair(midnight - 4000, policy, { ...policy, revision: 2 }),
    ...pair(midnight - 1000), ...pair(midnight, changed), ...pair(midnight + 1000, policy, changed), ...pair(midnight + 2000)];
  const read = async () => (await (await view.call(cleanupPath + '?effectDays=1&compare=previous', 'admin')).json() as any).escalationComparison;
  view.stored.set(CAPACITY_CLEANUP_METRICS, { ...metrics, backlogEvents });
  view.restart();
  const comparison = await read();
  assert.deepEqual(comparison.byPolicy, [
    { group: 'single', policy: changed, status: 'current_only', change: null },
    { group: 'mixed', policy: null, status: 'unattributed', change: null },
    { group: 'unknown', policy: null, status: 'unattributed', change: null },
    { group: 'single', policy, status: 'previous_only', change: null },
  ]);
  assert.equal(comparison.change.recovered, 0);
  const download = async () => readComparisonCsv(await view.call(cleanupPath + '?effectDays=1&compare=previous&format=csv', 'admin'));
  const rows = await download();
  assert.deepEqual(rows.filter(row => row.metric === 'opened' && row.scope === 'single')
    .map(row => [row.status, row.max_reminders, row.current, row.previous, row.delta]),
    [['current_only', '2', '1', '', ''], ['previous_only', '1', '', '1', '']]);
  assert.ok(rows.filter(row => row.scope !== 'overall').every(row => row.delta === ''));
  view.stored.set(CAPACITY_CLEANUP_METRICS, { ...metrics, backlogEvents: backlogEvents.slice(1) });
  view.restart();
  const broken = await read();
  assert.equal(broken.previous.excludedEvents, 1);
  assert.equal(broken.partial, true);
  assert.equal(broken.change, null);
  assert.ok(broken.byPolicy.every((row: any) => row.status === 'partial' && row.change === null));
  const partial = await download();
  assert.ok(partial.every(row => row.status === 'partial' && row.previous_excluded_events === '1' &&
    row.previous_partial === 'true' && row.current_partial === 'false' && row.delta === ''));
});

test('cleanup effects use the original policy and opening UTC day, separate old snapshots and reject malformed windows', async context => {
  const now = Date.parse('2026-12-15T01:00:00Z'), midnight = now - 3_600_000;
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), alias = cleanupPath.replace('/api/', '/api/v1/');
  const initial = normalizeCapacityCleanup(undefined, now);
  const configured = updateCleanupEscalation(initial, escalation)!;
  const policy = configured.escalationPolicy;
  const opened = (at: number) => cleanupFailed(cleanupFailed(configured, 'request', at), 'alarm', at).backlogEvents[0];
  const recovered = (openedAt: number, at: number, ordinal = 1) => ({ trigger: 'alarm', transition: 'recovered', indexValid: true,
    overdue: 0, oldestOverdueMs: null, consecutiveFailures: 0, openedAt, at, policy, ordinal });
  const first = opened(midnight - 1), second = opened(midnight + 1), third = opened(midnight + 120_000);
  const metrics = { ...configured, backlogEvents: [
    { ...first, policy: undefined, ordinal: undefined }, { ...recovered(first.at, midnight), policy: undefined, ordinal: undefined },
    second, recovered(second.at, midnight + 30_001), third,
    { ...third, transition: 'escalated', at: third.at + 60_000, policy: undefined, ordinal: 1,
      timer: { policyRevision: 1, reminder: 0, afterMinutes: 1 } },
    { ...third, transition: 'reminder', at: third.at + 360_000, policy: undefined, ordinal: 2,
      timer: { policyRevision: 1, reminder: 1, afterMinutes: 5 } },
    recovered(third.at, third.at + 450_000, 3),
  ] };
  view.stored.set(CAPACITY_CLEANUP_METRICS, metrics);
  view.restart();
  const read = async (days: number) => (await (await view.call(`${alias}?effectDays=${days}`, 'admin')).json() as any).escalationEffect;
  for (const path of [cleanupPath, alias]) {
    assert.equal((await view.call(path + '?effectDays=7', 'reader')).status, 403);
    assert.equal((await view.call(path + '?effectDays=7')).status, 401);
    for (const query of ['effectDays=', 'effectDays=01', 'effectDays=0', 'effectDays=31', 'effectDays=1.2',
      'effectDays=2&effectDays=1', 'effectDays=2&extra=true']) {
      assert.equal((await view.call(`${path}?${query}`, 'admin')).status, 400);
    }
  }
  const before = view.changes();
  const today = await read(1);
  assert.equal(today.from, midnight);
  assert.equal(today.partial, false);
  assert.equal(today.overall.opened, 2);
  assert.equal(today.overall.resolvedBeforeEscalation, 1);
  assert.equal(today.overall.timedEscalations, 1);
  assert.equal(today.overall.timers.recoveryRate, 0.5);
  assert.equal(today.overall.timers.followedByReminder, 1);
  assert.equal(today.overall.timers.followedByRecovery, 1);
  assert.equal(today.overall.timers.afterNoticeMs.max, 90_000);
  assert.deepEqual(today.overall.recoveryMs, { samples: 2, p50: 30_000, p95: 450_000, max: 450_000 });
  assert.deepEqual(today.byPolicy, [{ group: 'single', policy, ...today.overall }]);
  const all = await read(30);
  assert.equal(all.overall.opened, 3);
  assert.equal(all.byPolicy[0].group, 'unknown');
  assert.equal(all.byPolicy[0].policy, null);
  assert.equal(all.byPolicy[0].recoveryMs.p50, 1);
  assert.deepEqual(all.byPolicy[1], today.byPolicy[0]);
  assert.deepEqual(view.stored.get(CAPACITY_CLEANUP_METRICS), metrics);
  assert.equal((await view.call(cleanupPath, 'admin', { ...escalation, expectedRevision: 1, maxReminders: 4 })).status, 200);
  await view.waitForAudit();
  view.restart();
  assert.deepEqual(await read(30), all);
  assert.equal(view.changes(), before);
});

test('an escalation observed in the same cleanup as recovery earns no credit and expired history is not extrapolated', async context => {
  let now = Date.parse('2026-12-15T01:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context);
  const until = now + 3_600_000;
  view.stored.set('scheduler', { ...createSchedulerState(now), quotaPausedUntil: until });
  view.stored.set('backend-policies', { cleanup: { nextAt: until, metadataAt: until, cursor: '' } });
  const configured = updateCleanupEscalation(normalizeCapacityCleanup(undefined, now), escalation)!;
  const warning = cleanupFailed(cleanupFailed(configured, 'alarm', now), 'alarm', now);
  view.stored.set(CAPACITY_CLEANUP_METRICS, warning);
  view.restart();
  const effect = async () => (await (await view.call(cleanupPath + '?effectDays=1', 'admin')).json() as any).escalationEffect;
  now += 120_000;
  await view.tick();
  const observed = await effect();
  assert.equal(observed.overall.recovered, 1);
  assert.equal(observed.overall.timers.coincidentRecoveries, 1);
  assert.equal(observed.overall.timers.latenessMs.p50, 60_000);
  assert.equal(observed.overall.timers.recoveryRate, null);
  assert.equal(observed.overall.timers.afterNoticeMs.samples, 0);
  const stored = view.stored.get(CAPACITY_CLEANUP_METRICS) as any;
  const events = Array.from({ length: 9 }, (_, index) => stored.backlogEvents.map((event: any) =>
    ({ ...structuredClone(event), openedAt: event.openedAt + (index - 8) * 180_000, at: event.at + (index - 8) * 180_000 }))).flat();
  view.stored.set(CAPACITY_CLEANUP_METRICS, { ...stored, backlogEvents: events });
  view.restart();
  const capped = await effect();
  assert.equal(capped.partial, true);
  assert.equal(capped.eventLimit, 24);
  assert.equal(capped.overall.recovered, 8);
  const { escalationComparison } = await (await view.call(cleanupPath + '?effectDays=1&compare=previous', 'admin')).json() as any;
  assert.equal(escalationComparison.partial, true);
  assert.equal(escalationComparison.previous.partial, true);
  assert.equal(escalationComparison.change, null);
  assert.equal(escalationComparison.byPolicy[0].change, null);
  const truncated = events.slice(-23);
  truncated[3].timer.policyRevision = -1;
  truncated[3].timer.private = 'PRIVATE';
  truncated[5].policy.private = 'PRIVATE';
  view.stored.set(CAPACITY_CLEANUP_METRICS, { ...stored, backlogEvents: truncated });
  view.restart();
  const partial = await effect();
  assert.equal(partial.partial, true);
  assert.equal(partial.excludedEvents, 4);
  assert.equal(partial.overall.recovered, 6);
  assert.equal(partial.overall.resolvedBeforeEscalation, 0);
  assert.equal(partial.byPolicy.find((row: any) => row.group === 'unknown').recovered, 1);
  assert.doesNotMatch(JSON.stringify(partial), /PRIVATE|slot|keyHash/);
});

test('cleanup escalation policy is audited, rejects invalid and stale writes and commits before updating memory', async context => {
  const view = fixture(context), alias = cleanupPath.replace('/api/', '/api/v1/');
  const read = async () => (await (await view.call(cleanupPath, 'admin')).json() as any).escalationPolicy;
  const before = view.changes();
  const original = await read();
  assert.deepEqual(original, { revision: 0, escalateAfterMinutes: 15, reminderMinutes: 60, maxReminders: 3 });
  for (const path of [cleanupPath, alias]) {
    assert.equal((await view.call(path, undefined, escalation)).status, 401);
    assert.equal((await view.call(path, 'reader', escalation)).status, 403);
    assert.equal((await view.call(path + '?force=true', 'admin', escalation)).status, 400);
  }
  for (const invalid of [{ maxReminders: -1 }, { maxReminders: 7 }, { maxReminders: '0' }, { escalateAfterMinutes: 0 },
    { escalateAfterMinutes: 1441 }, { reminderMinutes: 4 }, { reminderMinutes: 1441 }, { reminderMinutes: 10.5 },
    { expectedRevision: -1 }, { revision: 0 }, { extra: true }, { expectedRevision: undefined }]) {
    assert.equal((await view.call(alias, 'admin', { ...escalation, ...invalid })).status, 400);
  }
  view.failCleanupMetrics();
  assert.equal((await view.call(alias, 'admin', escalation)).status, 500);
  assert.deepEqual(await read(), original);
  const results = await Promise.all([view.call(alias, 'admin', escalation),
    view.call(cleanupPath, 'admin', { ...escalation, maxReminders: 0 })]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const current = (await results.find(response => response.ok)!.json() as any).escalationPolicy;
  assert.equal(current.revision, 1);
  await view.waitForAudit();
  const edits = (view.stored.get('audit-log') as any).entries.filter((entry: any) => entry.action === `POST ${cleanupPath}`);
  assert.deepEqual(edits.slice(-3).map((entry: any) => entry.status), [500, 200, 409]);
  view.restart();
  assert.deepEqual(await read(), current);
  assert.equal((await view.call(alias, 'admin', { ...escalation, expectedRevision: 1, maxReminders: current.maxReminders })).status, 200);
  assert.deepEqual(await read(), current);
  assert.equal(view.changes(), before);
});

test('time-based escalation preempts a paused cleanup retry without consuming attempts and a coincident success cancels reminders', async context => {
  const start = Date.parse('2026-12-15T12:00:00Z');
  let now = start;
  context.mock.method(Date, 'now', () => now);
  const logs = context.mock.method(console, 'warn', () => {});
  const view = fixture(context), until = start + 3_600_000;
  const read = async () => await (await view.call(cleanupPath, 'admin')).json() as any;
  view.stored.set('scheduler', { ...createSchedulerState(now), quotaPausedUntil: until });
  view.stored.set('backend-policies', { cleanup: { nextAt: until, metadataAt: until, cursor: '' } });
  const index = [{ slot: 1, expiresAt: now, keyHash: 'a'.repeat(64), requestHash: 'b'.repeat(64), responseHash: 'c'.repeat(64) }];
  view.stored.set(CAPACITY_RETRY_INDEX, index);
  view.restart();
  for (const minute of [0, 1]) {
    now = start + minute * 60_000;
    view.failCleanup();
    await view.tick();
  }
  assert.equal(view.alarm(), start + 3 * 60_000);
  const original = await read();
  assert.equal(original.backlogAlert.nextEscalationAt, start + 16 * 60_000);
  assert.equal((await view.call(cleanupPath, 'admin', escalation)).status, 200);
  const warning = await read();
  assert.equal(warning.backlogAlert.nextEscalationAt, start + 2 * 60_000);
  assert.equal(view.alarm(), warning.backlogAlert.nextEscalationAt);
  await view.waitForAudit();
  view.dropAlarm();
  view.restart();
  assert.deepEqual(await read(), warning);
  now = view.alarm()!;
  const before = view.queries.length;
  await view.tick();
  assert.equal(view.queries.length, before);
  assert.equal(view.alarm(), warning.nextCleanupAt);
  const urgent = await read();
  assert.equal(urgent.backlogAlert.level, 'critical');
  assert.deepEqual(urgent.backlogEvents[0].reasons, ['cleanup_failures', 'warning_timeout']);
  assert.equal(urgent.backlogEvents[0].durationMs, 60_000);
  assert.equal(urgent.backlogEvents[0].timer.policyRevision, 1);
  assert.deepEqual(urgent.alarm, warning.alarm);
  assert.equal(urgent.nextCleanupAt, warning.nextCleanupAt);
  assert.deepEqual(view.stored.get(CAPACITY_RETRY_INDEX), index);
  view.restart();
  assert.deepEqual(await read(), urgent);
  now = urgent.nextCleanupAt;
  view.failCleanup();
  await view.tick();
  const failed = await read();
  assert.equal(failed.nextCleanupAt, start + 7 * 60_000);
  assert.equal(failed.backlogAlert.nextEscalationAt, failed.nextCleanupAt);
  now = failed.nextCleanupAt;
  await view.tick();
  const recovered = await read();
  assert.equal(recovered.backlogAlert.nextEscalationAt, null);
  assert.equal(recovered.nextCleanupAt, null);
  assert.equal(view.alarm(), until);
  assert.deepEqual(recovered.backlogEvents.map((event: any) => event.transition), ['recovered', 'escalated', 'opened']);
  assert.equal(logs.mock.calls.filter(call => call.arguments[0] === 'capacity_cleanup_backlog').length, 3);
  const mixed = (await (await view.call(cleanupPath + '?effectDays=7', 'admin')).json() as any).escalationEffect;
  assert.equal(mixed.overall.timedEscalations, 1);
  assert.equal(mixed.overall.timers.recoveryRate, 1);
  assert.equal(mixed.overall.timers.afterNoticeMs.p50, 5 * 60_000);
  assert.deepEqual(mixed.byPolicy, [{ group: 'mixed', policy: null, ...mixed.overall }]);
  view.restart();
  assert.deepEqual((await (await view.call(cleanupPath + '?effectDays=7', 'admin')).json() as any).escalationEffect, mixed);
});

test('critical reminders retry failed saves, survive restart and stop at the per-incident cap during backoff', async context => {
  const start = Date.parse('2026-12-15T12:00:00Z');
  let now = start;
  context.mock.method(Date, 'now', () => now);
  const logs = context.mock.method(console, 'warn', () => {});
  const view = fixture(context), until = now + 2 * 3_600_000;
  const read = async () => await (await view.call(cleanupPath, 'admin')).json() as any;
  view.stored.set('scheduler', { ...createSchedulerState(now), quotaPausedUntil: until });
  view.stored.set('backend-policies', { cleanup: { nextAt: until, metadataAt: until, cursor: '' } });
  const initial = normalizeCapacityCleanup(undefined, now);
  const failed = cleanupFailed({ ...initial, consecutiveFailures: 6 }, 'alarm', now, { index: [{ slot: -1 }] });
  view.stored.set(CAPACITY_CLEANUP_METRICS, failed);
  view.stored.set(CAPACITY_RETRY_INDEX, [{ slot: -1 }]);
  view.restart();
  assert.equal((await view.call(cleanupPath, 'admin', { ...escalation, maxReminders: 2 })).status, 200);
  await view.waitForAudit();
  const original = await read();
  assert.equal(original.nextCleanupAt, start + 3_600_000);
  assert.equal(original.backlogAlert.nextEscalationAt, start + 5 * 60_000);
  now = start + 5 * 60_000;
  view.failCleanupMetrics();
  await view.tick();
  assert.equal(view.alarm(), now + 60_000);
  const pending = await read();
  assert.deepEqual(pending.backlogEvents, original.backlogEvents);
  assert.equal(pending.backlogAlert.nextEscalationAt, now + 60_000);
  const effect = async () => (await (await view.call(cleanupPath + '?effectDays=1', 'admin')).json() as any).escalationEffect.overall;
  assert.equal((await effect()).timers.reminders, 0);
  now += 60_000;
  await view.tick();
  const first = await read();
  assert.equal(first.backlogEvents[0].timer.reminder, 1);
  assert.equal(first.backlogAlert.nextEscalationAt, now + 5 * 60_000);
  view.dropAlarm();
  view.restart();
  assert.deepEqual(await read(), first);
  assert.equal(view.alarm(), first.backlogAlert.nextEscalationAt);
  now += 30 * 60_000;
  await view.tick();
  const final = await read();
  assert.equal(final.backlogEvents[0].timer.reminder, 2);
  assert.equal(final.backlogEvents[0].at, now);
  assert.equal(final.backlogAlert.nextEscalationAt, null);
  assert.equal(view.alarm(), original.nextCleanupAt);
  assert.deepEqual(final.alarm, original.alarm);
  assert.deepEqual(final.backlogEvents.map((event: any) => event.transition), ['reminder', 'reminder', 'opened']);
  const unresolved = await effect();
  assert.equal(unresolved.active, 1);
  assert.equal(unresolved.directCritical, 1);
  assert.equal(unresolved.timers.pending, 1);
  assert.equal(unresolved.timers.followedByReminder, 1);
  assert.equal(unresolved.timers.recoveryRate, 0);
  assert.deepEqual(unresolved.timers.latenessMs, { samples: 2, p50: 60_000, p95: 1_500_000, max: 1_500_000 });
  const notices = logs.mock.calls.filter(call => call.arguments[0] === 'capacity_cleanup_backlog');
  assert.equal(notices.length, 2);
  assert.ok(notices.every(call => call.arguments[1].reasons.includes('critical_reminder')));
  assert.doesNotMatch(JSON.stringify(notices), /slot|keyHash|requestHash/);
});

test('disabled reminders preserve timed escalation and changing policy leaves historical timer evidence intact', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const initial = normalizeCapacityCleanup(undefined, now);
  const missing = normalizeCapacityCleanup({ ...initial, escalationPolicy: { ...initial.escalationPolicy, reminderMinutes: 0 } }, now);
  assert.deepEqual(missing, initial);
  const disabled = updateCleanupEscalation(initial, { ...escalation, maxReminders: 0 })!;
  const warning = cleanupFailed(cleanupFailed(disabled, 'request', now), 'request', now);
  const deadline = cleanupEscalationAt(warning);
  assert.equal(deadline, now + 60_000);
  assert.equal(advanceCleanupEscalation(warning, undefined, deadline - 1), warning);
  const timed = advanceCleanupEscalation(warning, undefined, deadline);
  assert.equal(cleanupEscalationAt(timed), Infinity);
  const enabled = updateCleanupEscalation(timed, { ...escalation, expectedRevision: 1, escalateAfterMinutes: 90 })!;
  assert.equal(cleanupEscalationAt(enabled), deadline + 5 * 60_000);
  assert.deepEqual(normalizeCapacityCleanup(enabled, deadline), enabled);
  const reminded = advanceCleanupEscalation(enabled, undefined, deadline + 5 * 60_000);
  assert.equal(cleanupEscalationAt(reminded), Infinity);
  const after = capacityCleanupView(undefined, reminded, deadline + 5 * 60_000);
  assert.deepEqual(after.backlogEvents.map(event => event.timer?.policyRevision), [2, 1, undefined]);
  assert.equal(after.backlogAlert.level, 'critical');
  assert.equal(after.backlogAlert.nextEscalationAt, null);
});

test('overdue batch size and age trigger even on immediate catch-up without alerting for on-time batches', async context => {
  let now = Date.parse('2026-12-15T12:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), path = '/api/ops/capacity-alerts/idempotency/cleanup';
  const read = async () => await (await view.call(path, 'admin')).json() as any;
  const until = now + 3_600_000;
  view.stored.set('scheduler', { ...createSchedulerState(now), quotaPausedUntil: until });
  view.stored.set('backend-policies', { cleanup: { nextAt: until, metadataAt: until, cursor: '' } });
  const seed = (count: number, delay: number) => {
    view.stored.set(CAPACITY_RETRY_INDEX, Array.from({ length: count }, (_, slot) => ({ slot, expiresAt: now - delay,
      keyHash: slot.toString(16).padStart(64, '0'), responseHash: 'c'.repeat(64), requestHash: 'd'.repeat(64) })));
    view.restart();
  };
  seed(32, 59_999);
  await view.tick();
  assert.deepEqual((await read()).backlogEvents, []);
  for (const [count, delay, level, reason] of [[8, 60_000, 'warning', 'overdue_count'], [24, 60_000, 'critical', 'overdue_count'],
    [1, 300_000, 'warning', 'overdue_age'], [1, 3_600_000, 'critical', 'overdue_age']] as const) {
    now += 1000;
    seed(count, delay);
    const before = await read();
    assert.equal(before.backlogAlert.level, level);
    assert.deepEqual(before.backlogAlert.reasons, [reason]);
    assert.equal(before.backlogAlert.openedAt, null);
    await view.tick();
    const snapshot = await read();
    assert.equal(snapshot.backlogAlert.level, 'normal');
    assert.equal(snapshot.backlogEvents.length, before.backlogEvents.length + 2);
    assert.equal(snapshot.backlogEvents[0].transition, 'recovered');
    assert.equal(snapshot.backlogEvents[1].overdue, count);
    assert.equal(snapshot.backlogEvents[1].oldestOverdueMs, delay);
    assert.deepEqual(snapshot.backlogEvents[1].reasons, [reason]);
  }
});

test('expired capacity slots are physically reclaimed before a successful key reuse even without an alarm', async context => {
  let now = Date.parse('2026-12-15T12:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), path = '/api/ops/capacity-alerts';
  const raise = async (day: string) => {
    view.stored.set('usage', { day, rows_read: 123, rows_written: 40_500 });
    view.restart();
    const current = await (await view.call(path, 'admin')).json() as any;
    return { action: 'silence', id: current.incidents[0].id, minutes: 5 };
  };
  const action = await raise('2026-12-15');
  for (const idempotencyKey of ['clean-first', 'clean-second']) {
    assert.equal((await view.call(path, 'admin', { ...action, idempotencyKey })).status, 200);
  }
  now += 86_400_000;
  const next = await raise('2026-12-16');
  view.failCleanup();
  const failed = await view.call(path, 'admin', { ...next, minutes: 10, idempotencyKey: 'clean-first' });
  assert.equal(failed.status, 500);
  assert.equal((view.stored.get(CAPACITY_RETRY_INDEX) as any[]).length, 2);
  const reuse = await view.call(path, 'admin', { ...next, minutes: 10, idempotencyKey: 'clean-first' });
  assert.equal(reuse.headers.get('Idempotency-Replayed'), 'false');
  assert.equal(view.stored.has('capacity-retry-response:1'), false);
  assert.equal((view.stored.get(CAPACITY_RETRY_INDEX) as any[]).length, 1);
  assert.equal((view.stored.get(CAPACITY_RETRY_INDEX) as any[])[0].expiresAt, now + 86_400_000);
  const telemetry = await (await view.call(path + '/idempotency/cleanup', 'admin')).json() as any;
  assert.deepEqual(telemetry.request, { completed: 1, failures: 1, expired: 2 });
  assert.equal(telemetry.lastTrigger, 'request');
  assert.equal(telemetry.lastExpired, 2);
  assert.equal(telemetry.active, 1);
  assert.equal(telemetry.consecutiveFailures, 0);
  assert.equal(telemetry.nextCleanupAt, now + 86_400_000);
});

test('capacity receipt slots evict the oldest success without overwriting newer responses', async context => {
  let now = Date.parse('2026-12-15T12:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), path = '/api/ops/capacity-alerts';
  view.stored.set('usage', { day: '2026-12-15', rows_read: 123, rows_written: 40_500 });
  view.restart();
  const initial = await (await view.call(path, 'admin')).json() as any;
  const silence = (index: number) => view.call(path, 'admin', { action: 'silence', id: initial.incidents[0].id,
    minutes: 60, idempotencyKey: `slot-key-${index}` });
  const results: string[] = [];
  for (let index = 0; index <= CAPACITY_RETRY_LIMIT; index++) {
    now += 61_000;
    const result = await silence(index);
    assert.equal(result.status, 200);
    results.push(await result.text());
  }
  await view.waitForAudit();
  view.restart();
  const slots = [...view.stored.keys()].filter(key => key.startsWith('capacity-retry-response:'));
  assert.equal(slots.length, CAPACITY_RETRY_LIMIT);
  assert.equal((view.stored.get('capacity-retry-index') as any[]).length, CAPACITY_RETRY_LIMIT);
  assert.equal(await (await silence(1)).text(), results[1]);
  assert.equal(await (await silence(CAPACITY_RETRY_LIMIT)).text(), results.at(-1));
  const evicted = await silence(0);
  assert.equal(evicted.headers.get('Idempotency-Replayed'), 'false');
  assert.equal((await evicted.json() as any).revision, JSON.parse(results.at(-1)!).revision + 1);
});

test('a missing or damaged capacity receipt fails closed before another silence can run', async context => {
  const view = fixture(context), path = '/api/ops/capacity-alerts';
  view.stored.set('usage', { day: new Date().toISOString().slice(0, 10), rows_read: 123, rows_written: 40_500 });
  view.restart();
  const initial = await (await view.call(path, 'admin')).json() as any;
  const action = { action: 'silence', id: initial.incidents[0].id, minutes: 5, idempotencyKey: 'lost-response' };
  const first = await (await view.call(path, 'admin', action)).json() as any;
  for (const damage of [undefined, '{"revision":123}']) {
    view.stored.set('capacity-retry-response:0', damage);
    view.restart();
    assert.equal((await view.call(path, 'admin', action)).status, 500);
    assert.equal((view.stored.get('capacity-alerts') as any).revision, first.revision);
  }
});

test('probe fairness audit is admin-only, query-free and reports the persisted scheduler state', async context => {
  const view = fixture(context);
  for (const account of [undefined, 'reader']) assert.equal((await view.call('/api/health/probe-fairness', account)).status, account ? 403 : 401);
  const response = await view.call('/api/v1/health/probe-fairness', 'admin');
  assert.equal(response.status, 200);
  const report = await response.json() as any;
  assert.equal(report.strategy, 'source_round_robin');
  assert.equal(report.metrics.activeSources, 0);
  assert.deepEqual(report.alerts, []);
  assert.equal((await view.call('/api/health/probe-fairness?source=source-a', 'admin')).status, 400);
});

test('probe decisions and fairness agree on the latest applied rollback policy after a coordinator restart', async context => {
  const view = fixture(context);
  const deadline = Date.now() - 5000;
  const backlog = (sourceId: string) => Array.from({ length: 8 }, (_, index) => ({ id: `${sourceId}-${index}`,
    sourceId, status: 'alive', checkedAtMs: 0, failStreak: 0, disabled: false, pinned: false }));
  const due = [...backlog('alpha'), ...backlog('zulu')];
  let fairness = allocateProbes(backlog('zulu'), 0, deadline - PROBE_STARVATION_AGE_MS).fairness;
  for (const [round, budget] of [5, 5, 6].entries()) fairness = allocateProbes(due, budget, deadline + round, fairness).fairness;
  view.stored.set('scheduler', { ...createSchedulerState(deadline), probeFairness: fairness });
  view.restart();
  const audit = await (await view.call('/api/health/probe-fairness', 'admin')).json() as any;
  assert.equal(audit.weighting, 'equal_surplus');
  assert.equal(audit.weightRollback.latest.rollbackRoundsRemaining, 2);
  assert.equal(audit.weightRollback.latest.rollbackCooldownUntil, deadline + 1 + 30 * 60_000);
  assert.equal(audit.weightRollback.latest.adaptiveShadowFairnessIndex, 0.9);
  assert.equal(audit.weightRollback.latest.shadowRecoveryRounds, 1);
  assert.equal(audit.weightRollback.nextWeighting, 'equal_surplus');
  view.restart();
  const history = await (await view.call('/api/v1/health/probe-decisions', 'admin')).json() as any;
  assert.equal(history.weighting, audit.weighting);
  assert.deepEqual(history.decisions[0].weightEffect, audit.weightRollback.latest);
  assert.equal(history.decisions[1].weightEffect.weighting, 'adaptive_starvation');
  assert.deepEqual(history.decisions[0].quotas.map((row: any) => row.selected), [3, 3]);
});

test('emergency recovery requires a live confirmed decision, is atomic across aliases and persists only a successful approval', async context => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), deadline = now - 5000;
  const backlog = (sourceId: string) => Array.from({ length: 8 }, (_, index) => ({ id: `${sourceId}-${index}`,
    sourceId, status: 'alive', checkedAtMs: 0, failStreak: 0, disabled: false, pinned: false }));
  const due = [...backlog('alpha'), ...backlog('zulu')];
  let fairness = allocateProbes(backlog('zulu'), 0, deadline - PROBE_STARVATION_AGE_MS).fairness;
  for (const [round, budget] of [5, 5, 6, 6, 6].entries()) fairness = allocateProbes(due, budget, deadline + round, fairness).fairness;
  view.stored.set('scheduler', { ...createSchedulerState(deadline), probeFairness: fairness });
  view.restart();
  const path = '/api/health/probe-fairness', approve = path + '/emergency-recovery';
  const alias = approve.replace('/api/', '/api/v1/');
  const read = async () => (await (await view.call(path, 'admin')).json() as any).weightRollback;
  const rollback = await read();
  assert.equal(rollback.emergencyEligible, true);
  const request = { expectedDecisionAt: rollback.decisionAt, expectedCooldownUntil: rollback.latest.rollbackCooldownUntil, confirmed: true };
  const before = view.changes();
  for (const route of [approve, alias]) {
    assert.equal((await view.call(route, undefined, request)).status, 401);
    assert.equal((await view.call(route, 'reader', request)).status, 403);
  }
  for (const fields of [{ confirmed: false }, { expectedDecisionAt: null }, { expectedCooldownUntil: 'invalid' }, { force: true }]) {
    assert.equal((await view.call(approve, 'admin', { ...request, ...fields })).status, 400);
  }
  assert.equal((await view.call(approve + '?force=true', 'admin', request)).status, 400);
  assert.equal((await view.call(approve, 'admin', { ...request, expectedDecisionAt: deadline })).status, 409);
  view.failFairnessWrite();
  assert.equal((await view.call(approve, 'admin', request)).status, 500);
  assert.deepEqual(await read(), rollback);
  await view.waitForAudit();
  view.restart();
  const results = await Promise.all([view.call(approve, 'admin', request), view.call(alias, 'admin', request)]);
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  const approved = (await results.find(response => response.ok)!.json() as any).weightRollback;
  assert.equal(approved.latest.emergencyApprovedAt, now);
  assert.equal(approved.latest.rollbackCooldownUntil, rollback.latest.rollbackCooldownUntil);
  assert.equal(approved.emergencyEligible, false);
  assert.equal(approved.nextWeighting, 'adaptive_starvation');
  await view.waitForAudit();
  const audit = (view.stored.get('audit-log') as any).entries.filter((entry: any) => entry.action === `POST ${approve}`);
  assert.equal(audit.filter((entry: any) => entry.status === 200).length, 1);
  assert.equal(audit.filter((entry: any) => entry.status === 409).length, 2);
  view.restart();
  assert.deepEqual(await read(), approved);
  assert.equal((await view.call(alias, 'admin', request)).status, 409);
  assert.equal(view.changes(), before);
  const review = await (await view.call(alias + '/review', 'admin')).json() as any;
  assert.deepEqual(review.entries.map((entry: any) => entry.reason),
    ['already_approved', 'already_approved', 'approved', 'decision_changed']);
  const approval = review.entries.find((entry: any) => entry.status === 200);
  assert.equal(approval.auditId, audit.find((entry: any) => entry.status === 200).id);
  assert.equal(approval.outcome, 'pending');
  assert.equal(approval.waivedMs, request.expectedCooldownUntil - now);
  assert.ok(review.entries.every((entry: any) => entry.auditRetained));
  assert.doesNotMatch(JSON.stringify(review), /alpha|zulu|nodeId|sourceId|PRIVATE/);
  assert.equal((await view.call(approve + '/review?actor=admin', 'admin')).status, 400);
});

test('review sensitivity is admin-only, independently versioned and durable even with no recovery records', async context => {
  const view = fixture(context), path = '/api/health/probe-fairness/emergency-recovery/review';
  const alias = path.replace('/api/', '/api/v1/');
  const read = async () => await (await view.call(path + '?trendDays=7', 'admin')).json() as any;
  const body = { action: 'set_sensitivity', expectedRevision: 0, rapidFlipThreshold: 2, spikeMinimum: 2, spikePeakMargin: 1 };
  const before = view.changes();
  const initial = await read();
  assert.deepEqual(initial.sensitivity, { revision: 0, rapidFlipThreshold: 4, spikeMinimum: 4, spikePeakMargin: 2 });
  for (const route of [path, alias]) {
    assert.equal((await view.call(route, undefined, { action: 'calibrate_sensitivity' })).status, 401);
    assert.equal((await view.call(route, 'reader', { action: 'calibrate_sensitivity' })).status, 403);
    assert.equal((await view.call(route + '?trendDays=2', 'admin', { action: 'calibrate_sensitivity' })).status, 400);
  }
  const calibration = await (await view.call(alias, 'admin', { action: 'calibrate_sensitivity' })).json() as any;
  assert.equal(calibration.status, 'insufficient_history');
  assert.equal(calibration.proposal, null);
  assert.equal(calibration.replay, null);
  assert.deepEqual(calibration.current, initial.sensitivity);
  for (const route of [path, alias]) {
    assert.equal((await view.call(route, undefined, body)).status, 401);
    assert.equal((await view.call(route, 'reader', body)).status, 403);
    assert.equal((await view.call(route + '?trendDays=2', 'admin', body)).status, 400);
    assert.equal((await view.call(route, 'admin', { ...body, tags: ['PRIVATE'] })).status, 400);
    assert.equal((await view.call(route, 'admin', { ...body, rapidFlipThreshold: 1 })).status, 400);
  }
  view.failReviewWrite();
  assert.equal((await view.call(alias, 'admin', body)).status, 500);
  assert.deepEqual((await read()).sensitivity, initial.sensitivity);
  const requests = [body, { ...body, spikeMinimum: 10 }];
  const results = await Promise.all(requests.map((input, index) => view.call(index ? path : alias, 'admin', input)));
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  const winner = results.findIndex(response => response.ok);
  assert.match(await results[1 - winner].text(), /异常检测配置版本/);
  const saved = (await results[winner].json() as any).sensitivity;
  assert.deepEqual(saved, { revision: 1, rapidFlipThreshold: 2, spikeMinimum: requests[winner].spikeMinimum, spikePeakMargin: 1 });
  await view.waitForAudit();
  view.restart();
  const restarted = await read();
  assert.deepEqual(restarted.sensitivity, saved);
  assert.deepEqual(restarted.entries, []);
  assert.deepEqual(restarted.tagTrend.anomalies, []);
  view.failReviewWrite();
  const retry = await view.call(path, 'admin', requests[winner]);
  assert.equal(retry.status, 200);
  assert.deepEqual((await retry.json() as any).sensitivity, saved);
  assert.equal((await view.call(path, 'admin', { ...body, expectedRevision: 1, spikePeakMargin: 8 })).status, 500);
  assert.deepEqual((await read()).sensitivity, saved);
  await view.waitForAudit();
  const events = (view.stored.get('audit-log') as any).entries.filter((event: any) => event.action === `POST ${path}`);
  assert.deepEqual(events.slice(-5).map((event: any) => event.status), [500, 200, 409, 200, 500]);
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE|rapidFlipThreshold|spikeMinimum/);
  assert.equal(view.changes(), before);
});

test('scheduled sensitivity calibration commits once despite a failed write and quota pause, then yields to manual settings', async context => {
  const midnight = Date.parse('2026-12-15T00:00:00Z');
  let now = midnight - 4 * DAY_MS;
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), recovery = '/api/health/probe-fairness/emergency-recovery';
  const path = recovery + '/review', alias = path.replace('/api/', '/api/v1/');
  const read = async () => await (await view.call(path, 'admin')).json() as any;
  const configure = { action: 'set_auto_calibration', expectedRevision: 0, enabled: true };
  for (const route of [path, alias]) {
    assert.equal((await view.call(route, undefined, configure)).status, 401);
    assert.equal((await view.call(route, 'reader', configure)).status, 403);
    assert.equal((await view.call(route, 'admin', { ...configure, enabled: 1 })).status, 400);
    assert.equal((await view.call(route, 'admin', { action: 'calibrate_sensitivity', enabled: true })).status, 400);
  }
  for (let day = 0; day < 3; day++) {
    now += DAY_MS;
    const request = { expectedDecisionAt: now - 1, expectedCooldownUntil: now + 1000, confirmed: true };
    assert.equal((await view.call(recovery, 'admin', request)).status, 409);
    const { auditId } = (await read()).entries[0];
    for (const [expectedRevision, tags] of [['confirmed'], []].entries()) {
      assert.equal((await view.call(path, 'admin', { auditId, expectedRevision, tags })).status, 200);
    }
  }
  const initial = await read();
  assert.equal(initial.autoCalibration, null);
  const effect = async () => (await (await view.call(alias + '?calibrationDays=4&trendDays=3&outcome=rejected', 'admin')).json() as any).calibrationEffect;
  assert.equal(initial.calibrationEffect, undefined);
  assert.equal((await effect()).status, 'no_application');
  assert.equal((await view.call(path + '?calibrationDays=1')).status, 401);
  assert.equal((await view.call(alias + '?calibrationDays=1', 'reader')).status, 403);
  assert.equal((await view.call(path + '?calibrationDays=5', 'admin')).status, 400);
  assert.equal((await view.call(alias + '?calibrationDays=1&calibrationDays=2', 'admin')).status, 400);
  assert.equal((await view.call(alias, 'admin', configure)).status, 200);
  assert.equal((await view.call(path, 'admin', configure)).status, 409);
  const enabled = await read();
  assert.deepEqual(enabled.autoCalibration, { nextAt: midnight, lastRun: null });
  assert.deepEqual(enabled.sensitivity, { ...initial.sensitivity, revision: 1 });
  await view.waitForAudit();
  const pause = midnight + 2 * DAY_MS;
  view.stored.set('scheduler', { ...createSchedulerState(now), quotaPausedUntil: pause });
  view.stored.set('backend-policies', { cleanup: { nextAt: pause, metadataAt: pause, cursor: '' } });
  view.dropAlarm();
  view.restart();
  assert.deepEqual((await read()).autoCalibration, enabled.autoCalibration);
  assert.equal(view.alarm(), midnight);
  now = midnight;
  const body = { action: 'calibrate_sensitivity' };
  const preview = await (await view.call(alias, 'admin', body)).json() as any;
  assert.equal(preview.status, 'ready');
  assert.deepEqual(preview.proposal, { action: 'set_sensitivity', expectedRevision: 1, rapidFlipThreshold: 3,
    spikeMinimum: 2, spikePeakMargin: 1 });
  assert.doesNotMatch(JSON.stringify(preview), /auditId|tagEdits|confirmed|sourceId|PRIVATE/);
  assert.deepEqual((await read()).sensitivity, enabled.sensitivity);
  view.failReviewWrite();
  const queries = view.queries.length;
  await view.tick();
  assert.equal(view.alarm(), midnight + 60_000);
  assert.deepEqual((view.stored.get('probe-recovery-reviews') as any).autoCalibration, enabled.autoCalibration);
  now = view.alarm()!;
  await view.tick();
  assert.equal(view.alarm(), midnight + DAY_MS);
  assert.equal(view.queries.length, queries);
  await view.waitForAudit();
  const history = (view.stored.get('audit-log') as any).entries.filter((event: any) => event.action === `ALARM ${path}`);
  assert.deepEqual(history.map((event: any) => event.status), [500, 200]);
  view.restart();
  const applied = await read();
  assert.deepEqual(applied.sensitivity, { revision: 2, rapidFlipThreshold: 3, spikeMinimum: 2, spikePeakMargin: 1 });
  assert.deepEqual(applied.autoCalibration, { nextAt: midnight + DAY_MS,
    lastRun: { at: now, outcome: 'applied', previous: enabled.sensitivity } });
  assert.deepEqual(applied.entries, enabled.entries);
  assert.equal((await effect()).status, 'insufficient_history');
  const entry = applied.entries[0];
  for (const [offset, tags] of [['resolved'], [], ['resolved']].entries()) {
    now += 1000;
    assert.equal((await view.call(path, 'admin', { auditId: entry.auditId, expectedRevision: entry.revision + offset, tags })).status, 200);
  }
  await view.waitForAudit();
  view.restart();
  const stored = structuredClone(view.stored.get('probe-recovery-reviews'));
  const evaluated = await effect();
  assert.equal(evaluated.status, 'ready');
  assert.deepEqual(evaluated.previous, enabled.sensitivity);
  assert.deepEqual(evaluated.current, applied.sensitivity);
  assert.deepEqual(evaluated.comparison.rapid_flip, { previous: 0, current: 1, introduced: 1, cleared: 0, retained: 0 });
  assert.equal(evaluated.edits, 3);
  assert.doesNotMatch(JSON.stringify(evaluated), /auditId|sourceId|resolved|confirmed|PRIVATE/);
  assert.deepEqual(view.stored.get('probe-recovery-reviews'), stored);
  assert.equal((await view.call(alias, 'admin', preview.proposal)).status, 409);
  assert.equal((await view.call(alias, 'admin', { ...preview.proposal, expectedRevision: 2, rapidFlipThreshold: 6 })).status, 200);
  await view.waitForAudit();
  view.restart();
  now += DAY_MS;
  await view.tick();
  const manual = await read();
  assert.equal(manual.autoCalibration, null);
  assert.equal((await effect()).status, 'no_application');
  assert.deepEqual(manual.sensitivity, { ...applied.sensitivity, revision: 3, rapidFlipThreshold: 6 });
});

test('calibration rollback is versioned, admin-only and durable when concurrent writes race', async context => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), path = '/api/health/probe-fairness/emergency-recovery/review';
  const alias = path.replace('/api/', '/api/v1/');
  const previous = { revision: 1, rapidFlipThreshold: 4, spikeMinimum: 4, spikePeakMargin: 2 };
  const current = { revision: 2, rapidFlipThreshold: 3, spikeMinimum: 2, spikePeakMargin: 1 };
  const appliedAt = now - 1000;
  const nextAt = Math.floor(appliedAt / DAY_MS) * DAY_MS + DAY_MS;
  const autoCalibration = { nextAt, lastRun: { at: appliedAt, outcome: 'applied', previous },
    applied: { at: appliedAt, previous, current } };
  view.stored.set('probe-recovery-reviews', { version: 1, entries: [], tagEdits: [], sensitivity: current, autoCalibration });
  view.restart();
  const read = async () => await (await view.call(alias, 'admin')).json() as any;
  const initial = await read();
  const rollback = { action: 'rollback_calibration', expectedRevision: 2, confirmed: true };
  assert.deepEqual(initial.calibrationRollback, { appliedAt, expectedRevision: 2,
    restore: { ...previous, revision: 3 } });
  for (const account of [undefined, 'reader']) {
    assert.equal((await view.call(path, account, rollback)).status, account ? 403 : 401);
    assert.equal((await view.call(path, account, { ...rollback, confirmed: false })).status, account ? 403 : 401);
  }
  assert.equal((await view.call(path, 'admin', { ...rollback, expectedRevision: 1 })).status, 409);
  assert.equal((await view.call(path, 'admin', { ...rollback, extra: true })).status, 400);
  view.failReviewWrite();
  assert.equal((await view.call(alias, 'admin', rollback)).status, 500);
  assert.deepEqual((await read()).calibrationRollback, initial.calibrationRollback);
  assert.deepEqual((await (await view.call(path + '?history=rollbacks', 'admin')).json() as any).entries, []);
  const results = await Promise.all([path, alias].map(route => view.call(route, 'admin', rollback)));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  await view.waitForAudit();
  view.restart();
  const restored = await read();
  assert.deepEqual(restored.sensitivity, { ...previous, revision: 3 });
  assert.equal(restored.autoCalibration, null);
  assert.equal(restored.calibrationRollback, null);
  const rollbackHistory = await (await view.call(alias + '?history=rollbacks&limit=1', 'admin')).json() as any;
  assert.deepEqual(rollbackHistory.entries, [{ at: now, appliedAt, before: current, after: { ...previous, revision: 3 } }]);
  assert.equal(rollbackHistory.nextBefore, null);
  assert.equal((await view.call(alias + '?history=rollbacks&tag=confirmed', 'admin')).status, 400);
  assert.equal((await view.call(path + '?history=rollbacks')).status, 401);
  assert.equal((await view.call(alias + '?history=rollbacks', 'reader')).status, 403);
  assert.deepEqual(restored.entries, []);
  const records = (view.stored.get('probe-recovery-reviews') as any);
  assert.equal(records.autoCalibration, undefined);
  const audit = (view.stored.get('audit-log') as any).entries.filter((entry: any) => entry.action === `POST ${path}`);
  assert.deepEqual(audit.map((entry: any) => entry.status), [409, 400, 500, 200, 409]);
  assert.doesNotMatch(JSON.stringify(audit), /expectedRevision|rapidFlipThreshold|appliedAt|spikeMinimum/);
});

test('review tags enforce revisions across aliases, isolate failed writes and audit changes without free text', async context => {
  let now = Date.parse('2026-12-15T12:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), path = '/api/health/probe-fairness/emergency-recovery', review = path + '/review';
  const alias = review.replace('/api/', '/api/v1/');
  const read = async (suffix = '') => await (await view.call(review + suffix, 'admin')).json() as any;
  const approval = { expectedDecisionAt: now - 1000, expectedCooldownUntil: now + 60_000, confirmed: true };
  assert.equal((await view.call(path, 'admin', approval)).status, 409);
  const initial = await read();
  const { auditId, revision: expectedRevision } = initial.entries[0];
  const body = { auditId, expectedRevision, tags: ['needs_follow_up', 'policy_tuning'] };
  for (const route of [alias, review]) {
    assert.equal((await view.call(route, undefined, body)).status, 401);
    assert.equal((await view.call(route, 'reader', body)).status, 403);
    assert.equal((await view.call(route + '?tag=confirmed', 'admin', body)).status, 400);
  }
  assert.equal((await view.call(alias, 'admin', { ...body, tags: ['PRIVATE_FREE_TEXT'] })).status, 400);
  assert.equal((await view.call(alias, 'admin', { ...body, reason: 'PRIVATE_FREE_TEXT' })).status, 400);
  view.failReviewWrite();
  assert.equal((await view.call(alias, 'admin', body)).status, 500);
  assert.deepEqual(await read(), initial);
  const alternatives = [body, { ...body, tags: ['confirmed'] }];
  const attempts = await Promise.all(alternatives.map((input, index) => view.call(index ? alias : review, 'admin', input)));
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409]);
  const winner = attempts.findIndex(response => response.ok);
  const result = await attempts[winner].json() as any;
  const [entry] = result.entries;
  assert.equal(entry.revision, 1);
  assert.equal(entry.auditId, auditId);
  assert.equal(entry.auditRetained, true);
  assert.deepEqual(entry.tags, alternatives[winner].tags);
  await view.waitForAudit();
  view.restart();
  now += 1000;
  const retry = await view.call(alias, 'admin', alternatives[winner]);
  assert.deepEqual((await retry.json() as any).entries, [entry]);
  const filtered = await read(`?tag=${entry.tags[0]}&outcome=rejected`);
  assert.deepEqual(filtered.entries, [entry]);
  assert.equal(filtered.statistics.byTag[entry.tags[0]].byOutcome.rejected, 1);
  assert.equal((await read('?tag=untagged')).statistics.total, 0);
  const trend = (await read('?outcome=rejected&trendDays=2')).tagTrend;
  assert.deepEqual(trend.series.map((day: any) => day.edits), [0, 1]);
  assert.equal(trend.partial, false);
  assert.deepEqual(trend.series[1].byTag[entry.tags[0]], { added: 1, removed: 0, net: 1 });
  now += 86_400_000;
  assert.equal((await view.call(review, 'admin', { ...body, expectedRevision: 1, tags: [] })).status, 200);
  assert.equal((await read('?tag=untagged')).statistics.total, 1);
  await view.waitForAudit();
  const edits = (view.stored.get('audit-log') as any).entries.filter((item: any) => item.action === `POST ${review}`);
  assert.deepEqual(edits.slice(-5).map((item: any) => item.status), [500, 200, 409, 200, 200]);
  assert.doesNotMatch(JSON.stringify([edits, view.stored.get('probe-recovery-reviews')]), /PRIVATE_FREE_TEXT/);
  view.restart();
  const report = await (await view.call(alias + '?trendDays=2&tag=untagged', 'admin')).json() as any;
  assert.deepEqual(report.tagTrend.series.map((day: any) => [day.edits, day.cleared]), [[1, 0], [1, 1]]);
  assert.deepEqual(report.tagTrend.series[1].byTag[entry.tags[0]], { added: 0, removed: 1, net: -1 });
  assert.doesNotMatch(JSON.stringify(report), /tagEdits|PRIVATE/);
  assert.equal((await view.call(alias + '?trendDays=8', 'admin')).status, 400);
  assert.deepEqual(report.tagTrend.anomalies, []);
  for (let revision = 2; revision < 6; revision++) {
    const tags = revision % 2 ? [] : ['resolved'];
    assert.equal((await view.call(alias, 'admin', { auditId, expectedRevision: revision, tags })).status, 200);
  }
  await view.waitForAudit();
  view.restart();
  const anomalies = (await read('?trendDays=1&outcome=rejected')).tagTrend.anomalies;
  assert.deepEqual(anomalies, [{ day: '2026-12-16', tag: 'resolved', kind: 'rapid_flip', observed: 4, threshold: 4, windowMs: 600_000 }]);
  assert.deepEqual((await read('?trendDays=1&tag=resolved')).tagTrend.anomalies, []);
  const configure = { action: 'set_sensitivity', expectedRevision: 0, rapidFlipThreshold: 5, spikeMinimum: 4, spikePeakMargin: 2 };
  assert.equal((await view.call(alias, 'admin', configure)).status, 200);
  await view.waitForAudit();
  view.restart();
  const adjusted = await read('?trendDays=1&outcome=rejected');
  assert.deepEqual(adjusted.tagTrend.anomalies, []);
  assert.equal(adjusted.entries[0].revision, 6);
  assert.equal(adjusted.sensitivity.revision, 1);
  now += 7 * 86_400_000;
  assert.equal((await view.call(review, 'admin', { ...body, expectedRevision: 6 })).status, 409);
  assert.deepEqual((await read()).entries, []);
  assert.deepEqual((await read()).sensitivity, adjusted.sensitivity);
});

test('an interrupted asynchronous audit write cannot link an older recovery review to a later decision', async context => {
  const view = fixture(context), path = '/api/health/probe-fairness/emergency-recovery';
  const expectedDecisionAt = Date.now() - 1000;
  const request = { expectedDecisionAt, expectedCooldownUntil: expectedDecisionAt + 60_000, confirmed: true };
  const auditKeys = ['audit-log', 'audit-chain', 'audit-chain-head', 'audit-chain-initialized'];
  await view.call(path + '/review', 'admin');
  await view.waitForAudit();
  const checkpoint = auditKeys.map(key => structuredClone(view.stored.get(key)));
  assert.equal((await view.call(path, 'admin', request)).status, 409);
  await view.waitForAudit();
  for (const [index, key] of auditKeys.entries()) view.stored.set(key, checkpoint[index]);
  view.restart();
  assert.equal((await view.call(path, 'admin', request)).status, 409);
  await view.waitForAudit();
  view.restart();
  const report = await (await view.call(path + '/review', 'admin')).json() as any;
  assert.deepEqual(report.entries.map((entry: any) => [entry.auditId, entry.auditRetained]), [[2, true], [1, false]]);
  const chain = await (await view.call('/api/audit/chain/verify', 'admin')).json() as any;
  assert.equal(chain.integrity, 'verified');
  assert.equal(chain.retainedEntries, 1);
});

test('emergency approval review follows only scheduled probe allocations across two restarts and expires with audit retention', async context => {
  let now = Date.parse('2026-12-15T12:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const view = fixture(context), start = now - 60_000;
  const backlog = (sourceId: string) => Array.from({ length: 8 }, (_, index) => ({ id: `${sourceId}-${index}`,
    sourceId, status: 'alive', checkedAtMs: 0, failStreak: 0, disabled: false, pinned: false }));
  let fairness = allocateProbes(backlog('zulu'), 0, start - PROBE_STARVATION_AGE_MS).fairness;
  const due = [...backlog('alpha'), ...backlog('zulu')];
  for (const [round, budget] of [5, 5, 6, 6, 6].entries()) fairness = allocateProbes(due, budget, start + round, fairness).fairness;
  const decision = fairness.recent.at(-1)!;
  const scheduled = { ...createSchedulerState(now), probeFairness: fairness, nodeCount: 2, cursor: 1 };
  view.stored.set('scheduler', scheduled);
  view.restart();
  const path = '/api/health/probe-fairness/emergency-recovery';
  const read = async () => (await (await view.call(path + '/review', 'admin')).json() as any).entries;
  const result = await view.call(path, 'admin', { expectedDecisionAt: decision.at,
    expectedCooldownUntil: decision.weightEffect!.rollbackCooldownUntil, confirmed: true });
  assert.equal(result.status, 200);
  await view.waitForAudit();
  const approvedAt = now;
  for (const round of [1, 2]) {
    now += 1000;
    await view.tick();
    assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS total FROM health_items').get()!.total, 2);
    await view.waitForAudit();
    const snapshot = (view.stored.get('probe-recovery-reviews') as any).entries[0];
    assert.equal(snapshot.rounds.length, round);
    assert.equal(snapshot.rounds.at(-1).selected, 2);
    assert.equal(snapshot.rounds.at(-1).weightEffect.weighting, 'adaptive_starvation');
    view.sqlite.exec("DELETE FROM health_items; DELETE FROM health_jobs; DELETE FROM settings WHERE key='last_check'");
    const scheduler = view.stored.get('scheduler') as any;
    scheduler.cursor = 1;
    scheduler.due.health = now;
    view.restart();
    const [review] = await read();
    assert.equal(review.outcome, round === 1 ? 'pending' : 'stable');
    assert.equal(review.rounds.length, round);
    assert.equal(review.auditRetained, true);
    assert.deepEqual(await read(), [review]);
  }
  now = approvedAt + 7 * 86_400_000;
  assert.deepEqual(await read(), []);
  assert.deepEqual((view.stored.get('probe-recovery-reviews') as any).entries, []);
});

test('coordinator splits probe history and the full source ledger below the storage limit and restores both', async context => {
  const view = fixture(context);
  const start = Date.now() - 4 * 60_000;
  const due = Array.from({ length: 256 }, (_, index) => ({ id: String(index).padStart(128, 'n'),
    sourceId: String(index).padStart(128, 's'), status: 'alive', checkedAtMs: 0, failStreak: 0, disabled: false, pinned: false }));
  let fairness = normalizeProbeFairness(undefined);
  for (let round = 0; round < 4; round++) fairness = allocateProbes(due, 16, start + round * 60_000, fairness).fairness;
  view.stored.set('scheduler', { ...createSchedulerState(start), probeFairness: fairness,
    syncAttempts: Object.fromEntries(due.map(node => [node.sourceId, start])),
    syncSelections: Object.fromEntries(due.map(node => [node.sourceId, 1])) });
  view.restart();
  const audit = async () => (await (await view.call('/api/health/probe-fairness', 'admin')).json() as any);
  const initial = await audit();
  assert.equal(initial.metrics.activeSources, 256);
  assert.equal(initial.metrics.fairnessIndex, 0.0625);
  assert.equal(initial.alerts.length, 256 - 3 * 16);
  for (const key of ['scheduler', 'probe-fairness', 'probe-source-ledger']) {
    assert.ok(view.stored.has(key));
    assert.ok(Buffer.byteLength(JSON.stringify(view.stored.get(key))) < 128 * 1024, key);
  }
  view.restart();
  const restored = await audit();
  assert.deepEqual(restored.sources, initial.sources);
  assert.equal(restored.weightStability.sourceTransitions, 3 * 256);
  assert.equal(restored.weightStability.waitingServed, 3 * 16);
  assert.deepEqual(restored.weightStability, initial.weightStability);
  assert.deepEqual(restored.alerts.map((row: any) => row.sourceId), initial.alerts.map((row: any) => row.sourceId));
  const history = await (await view.call('/api/health/probe-decisions', 'admin')).json() as any;
  assert.equal(history.decisions.length, 4);
  assert.ok(history.decisions.every((decision: any) => decision.quotas.length === 32 && decision.picks.length === 16));
});

test('new second-phase preview routes remain administrator-only, bounded and non-mutating', async context => {
  const view = fixture(context), before = view.changes();
  for (const path of ['/api/subs/failover/preview', '/api/alerts/channels/preview']) {
    assert.equal((await view.call(path, undefined, path.endsWith('failover/preview') ? { policy: {
      version: 1, enabled: false, groups: [], minAttempts: 3, maxFailureRate: 0.5, maxStaleSeconds: 3600, cooldownSeconds: 600,
    } } : { policy: { version: 1, enabled: false, channels: [] }, events: [] })).status, 401);
    assert.equal((await view.call(path, 'reader', path.endsWith('failover/preview') ? { policy: {
      version: 1, enabled: false, groups: [], minAttempts: 3, maxFailureRate: 0.5, maxStaleSeconds: 3600, cooldownSeconds: 600,
    } } : { policy: { version: 1, enabled: false, channels: [] }, events: [] })).status, 403);
  }
  const failover = await view.call('/api/v1/subs/failover/preview', 'admin', { policy: {
    version: 1, enabled: true, groups: [{ id: 'main', primarySourceId: 'source-a', backupSourceIds: ['source-b'] }],
    minAttempts: 3, maxFailureRate: 0.5, maxStaleSeconds: 3600, cooldownSeconds: 600,
  } });
  assert.equal(failover.status, 200);
  const failoverReport = await failover.json() as any;
  assert.equal(failoverReport.automaticSwitching, false);
  assert.equal(failoverReport.decisions[0].eligibleBackupAlternativesAfterSelection, null);
  assert.equal(failoverReport.decisions[0].cooldownEndProjection, null);
  assert.deepEqual(failoverReport.decisions[0].backupBlockerCounts, {
    INSUFFICIENT_ATTEMPTS: 1, NO_SUCCESS: 1, FAILURE_RATE_EXCEEDED: 0,
    SUCCESS_TIME_UNKNOWN: 0, SUCCESS_STALE: 0, ACTIVE_SYNC_ERROR: 0,
  });
  const alert = await view.call('/api/alerts/channels/preview', 'admin', { policy: { version: 1, enabled: true, channels: [{
    id: 'ops', kind: 'webhook', enabled: true, priority: 1, codes: ['WORKER_UNAVAILABLE'], dedupeSeconds: 60,
    suppressSeconds: 300, endpoint: 'https://hooks.invalid/private-token',
  }] }, events: [{ code: 'WORKER_UNAVAILABLE', fingerprint: 'a'.repeat(64) }] });
  const alertBody = await alert.json() as any;
  assert.equal(alert.status, 200);
  assert.equal(alertBody.notifications, 1);
  assert.doesNotMatch(JSON.stringify(alertBody), /hooks\.invalid|private-token|a{64}/);
  assert.equal(view.changes(), before);
});

test('source change notifications survive restart, exclude retries and errors, and expire with the source', async context => {
  const view = fixture(context), path = '/api/subs/changes';
  const input = { id: 'source-a', value: 'trojan://PRIVATE_PASSWORD@secret.invalid:443#PRIVATE_LABEL' };
  const committed = await (await view.call('/api/subs/sync', 'admin', input)).json() as any;
  assert.equal(committed.added, 1);
  assert.equal((await (await view.call('/api/subs/sync', 'admin', input)).json() as any).unchanged, true);
  assert.equal((await view.call('/api/subs/sync', 'admin', { ...input, value: 'broken!' })).status, 400);
  view.restart();
  const changes = await (await view.call(path + '?sourceId=source-a', 'admin')).json() as any;
  assert.equal(changes.changes.length, 1);
  assert.equal(changes.changes[0].type, 'source_content_changed');
  assert.deepEqual(changes.changes[0].counts, { ...committed.change.counts, nameConflicts: 0 });
  assert.doesNotMatch(JSON.stringify(view.stored.get('sync-observations')), /PRIVATE|secret\.invalid|[0-9a-f]{64}/);
  assert.equal((await view.call(path + '?sourceId=&sourceId=source-a', 'admin')).status, 400);
  assert.deepEqual((await (await view.call(path + '?sourceId=other', 'admin')).json() as any).changes, []);
  assert.equal((await view.call('/api/subs/delete', 'admin', { id: 'source-a' })).status, 200);
  view.restart();
  assert.deepEqual((await (await view.call(path, 'admin')).json() as any).changes, []);
});

test('source governance exposes quality-based suspension and merges duplicate feeds only after signed confirmation', async context => {
  const view = fixture(context);
  for (const account of [undefined, 'reader']) {
    assert.equal((await view.call('/api/subs/governance', account)).status, account ? 403 : 401);
    assert.equal((await view.call('/api/subs/governance', account, { action: 'suggest' })).status, account ? 403 : 401);
  }
  const now = Date.now();
  view.stored.set('source-governance', { version: 1, sources: { 'source-a': { attempts: 5, successes: 0, failures: 5,
    consecutiveFailures: 5, consecutiveSuccesses: 0, lastOutcomeAt: now, lastSuccessAt: null,
    suspendedUntil: now + 30_000, suspensionCount: 1 } } });
  view.restart();
  const governance = await (await view.call('/api/subs/governance', 'admin')).json() as any;
  assert.equal(governance.sources[0].tier, 'suspended');
  assert.equal(governance.sources[0].suspended, true);

  view.sqlite.prepare('UPDATE subscriptions SET node_ids=? WHERE id=?').run('["node-us"]', 'source-a');
  view.sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source-b', 'duplicate', 'https://source.private.invalid/PRIVATE_TOKEN#mirror', '["node-jp"]', '2026-12-02');
  view.sqlite.prepare('UPDATE nodes SET source=? WHERE id=?').run('sub:source-b', 'node-jp');
  const suggestions = await (await view.call('/api/subs/governance', 'admin', { action: 'suggest' })).json() as any;
  assert.equal(suggestions.dryRun, true);
  assert.equal(suggestions.suggestions.length, 1);
  const planResponse = await view.call('/api/subs/governance', 'admin', { action: 'plan', keepId: 'source-a', removeId: 'source-b' });
  assert.equal(planResponse.status, 200);
  const plan = await planResponse.json() as any;
  assert.equal((await view.call('/api/subs/governance', 'admin', { action: 'apply', planToken: plan.planToken })).status, 400);
  const applied = await view.call('/api/subs/governance', 'admin', { action: 'apply', confirmed: true, planToken: plan.planToken });
  assert.equal(applied.status, 200, await applied.clone().text());
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM subscriptions WHERE id=?').get('source-b')!.count, 0);
  assert.deepEqual(JSON.parse(view.sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids as string), ['node-us', 'node-jp']);
  assert.equal(view.sqlite.prepare('SELECT source FROM nodes WHERE id=?').get('node-jp')!.source, 'sub:source-a');
  assert.ok((view.stored.get('audit-log') as any).entries.some((entry: any) => entry.action === 'POST /api/subs/governance' && entry.status === 200));
});

test('duplicate source confirmation stays within the request limit and binds large membership snapshots', async context => {
  const view = fixture(context);
  const nodeIds = Array.from({ length: 100 }, (_, index) => `member-${String(index).padStart(3, '0')}-${'x'.repeat(110)}`);
  for (const [index, nodeId] of nodeIds.entries()) {
    const fingerprintPart = index.toString(16).padStart(2, '0');
    view.sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,created) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(nodeId, nodeId, '{}', 'trojan', 'local', 443, fingerprintPart.repeat(32), 'US', '2026-12-01');
  }
  const keepIds = nodeIds.slice(0, 75);
  const removeIds = nodeIds.slice(25);
  const keepSnapshot = JSON.stringify(keepIds);
  const removeSnapshot = JSON.stringify(removeIds);
  view.sqlite.prepare('UPDATE subscriptions SET url=?,node_ids=? WHERE id=?')
    .run('https://feed.example.invalid/shared', keepSnapshot, 'source-a');
  view.sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source-b', 'duplicate', 'https://feed.example.invalid/shared#duplicate', removeSnapshot, '2026-12-02');
  view.sqlite.prepare('UPDATE nodes SET source=? WHERE id IN (SELECT value FROM json_each(?))')
    .run('sub:source-b', removeSnapshot);

  const planResponse = await view.call('/api/subs/governance', 'admin', { action: 'plan', keepId: 'source-a', removeId: 'source-b' });
  assert.equal(planResponse.status, 200);
  const stalePlan = await planResponse.json() as any;
  view.sqlite.prepare('UPDATE subscriptions SET node_ids=? WHERE id=?')
    .run(JSON.stringify([...removeIds.slice(1), nodeIds[0]]), 'source-b');
  assert.equal((await view.call('/api/subs/governance', 'admin', {
    action: 'apply', confirmed: true, planToken: stalePlan.planToken,
  })).status, 400);

  view.sqlite.prepare('UPDATE subscriptions SET node_ids=? WHERE id=?').run(removeSnapshot, 'source-b');
  const currentPlanResponse = await view.call('/api/subs/governance', 'admin', { action: 'plan', keepId: 'source-a', removeId: 'source-b' });
  assert.equal(currentPlanResponse.status, 200);
  const currentPlan = await currentPlanResponse.json() as any;
  const applied = await view.call('/api/subs/governance', 'admin', {
    action: 'apply', confirmed: true, planToken: currentPlan.planToken,
  });
  assert.equal(applied.status, 200);
  assert.equal(JSON.parse(view.sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids as string).length, 100);
});

test('duplicate source confirmation cannot be reused after both feeds move to another duplicate URL', async context => {
  const view = fixture(context);
  view.sqlite.exec(`INSERT INTO subscriptions(id,name,url,node_ids,created)
    SELECT 'source-b','duplicate',url || '#copy','["node-jp"]',created FROM subscriptions WHERE id='source-a'`);
  const planResponse = await view.call('/api/subs/governance', 'admin', { action: 'plan', keepId: 'source-a', removeId: 'source-b' });
  assert.equal(planResponse.status, 200);
  const plan = await planResponse.json() as any;
  for (const id of ['source-a', 'source-b']) {
    const update = await view.call('/api/subs/update', 'admin', { id, url: `https://replacement.example.invalid/synthetic#${id}` });
    assert.equal(update.status, 200);
  }
  const applied = await view.call('/api/subs/governance', 'admin', { action: 'apply', confirmed: true, planToken: plan.planToken });
  assert.equal(applied.status, 400);
  assert.match((await applied.json() as any).error, /来源已变化/);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM subscriptions').get()!.count, 2);
});

test('duplicate source apply does not report success when membership changes during the write batch', async context => {
  const view = fixture(context);
  view.sqlite.prepare('UPDATE subscriptions SET node_ids=? WHERE id=?').run('[]', 'source-a');
  view.sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source-b', 'duplicate', 'https://source.private.invalid/PRIVATE_TOKEN#mirror', '["node-jp"]', '2026-12-02');
  view.sqlite.prepare('UPDATE nodes SET source=? WHERE id=?').run('sub:source-b', 'node-jp');
  const planResponse = await view.call('/api/subs/governance', 'admin', { action: 'plan', keepId: 'source-a', removeId: 'source-b' });
  assert.equal(planResponse.status, 200);
  const plan = await planResponse.json() as any;
  const originalBatch = view.db.batch;
  view.db.batch = async statements => {
    view.sqlite.prepare('UPDATE subscriptions SET node_ids=? WHERE id=?').run('["node-us"]', 'source-a');
    return originalBatch.call(view.db, statements);
  };
  const applied = await view.call('/api/subs/governance', 'admin', { action: 'apply', confirmed: true, planToken: plan.planToken });
  assert.equal(applied.status, 409);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM subscriptions WHERE id=?').get('source-b')!.count, 1);
  assert.equal(view.sqlite.prepare('SELECT source FROM nodes WHERE id=?').get('node-jp')!.source, 'sub:source-b');
});

test('duplicate source apply does not continue after a stale plan reaches its desired membership', async context => {
  const view = fixture(context);
  view.sqlite.prepare('UPDATE subscriptions SET node_ids=? WHERE id=?').run('[]', 'source-a');
  view.sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source-b', 'duplicate', 'https://source.private.invalid/PRIVATE_TOKEN#mirror', '["node-jp"]', '2026-12-02');
  view.sqlite.prepare('UPDATE nodes SET source=? WHERE id=?').run('sub:source-b', 'node-jp');
  const planResponse = await view.call('/api/subs/governance', 'admin', { action: 'plan', keepId: 'source-a', removeId: 'source-b' });
  assert.equal(planResponse.status, 200);
  const plan = await planResponse.json() as any;
  const originalBatch = view.db.batch;
  view.db.batch = async statements => {
    view.sqlite.prepare('UPDATE subscriptions SET node_ids=? WHERE id=?').run('["node-jp"]', 'source-a');
    return originalBatch.call(view.db, statements);
  };
  const applied = await view.call('/api/subs/governance', 'admin', { action: 'apply', confirmed: true, planToken: plan.planToken });
  assert.equal(applied.status, 409);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM subscriptions WHERE id=?').get('source-b')!.count, 1);
  assert.equal(view.sqlite.prepare('SELECT source FROM nodes WHERE id=?').get('node-jp')!.source, 'sub:source-b');
});

test('duplicate source apply rejects a URL change during the write batch', async context => {
  for (const changedId of ['source-a', 'source-b']) {
    const view = fixture(context);
    view.sqlite.prepare('UPDATE subscriptions SET node_ids=? WHERE id=?').run('[]', 'source-a');
    view.sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source-b', 'duplicate', 'https://source.private.invalid/PRIVATE_TOKEN#mirror', '["node-jp"]', '2026-12-02');
    view.sqlite.prepare('UPDATE nodes SET source=? WHERE id=?').run('sub:source-b', 'node-jp');
    const planResponse = await view.call('/api/subs/governance', 'admin', { action: 'plan', keepId: 'source-a', removeId: 'source-b' });
    assert.equal(planResponse.status, 200);
    const plan = await planResponse.json() as any;
    const originalBatch = view.db.batch;
    view.db.batch = async statements => {
      view.sqlite.prepare('UPDATE subscriptions SET url=? WHERE id=?')
        .run('https://unrelated.example.invalid/feed', changedId);
      return originalBatch.call(view.db, statements);
    };
    const applied = await view.call('/api/subs/governance', 'admin', { action: 'apply', confirmed: true, planToken: plan.planToken });
    assert.equal(applied.status, 409);
    assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM subscriptions WHERE id=?').get('source-b')!.count, 1);
    assert.equal(view.sqlite.prepare('SELECT source FROM nodes WHERE id=?').get('node-jp')!.source, 'sub:source-b');
  }
});

test('SLA and stored restore previews authenticate and reject invalid input before reading business data', async context => {
  const view = fixture(context), before = view.changes();
  for (const prefix of ['/api', '/api/v1']) {
    for (const path of ['/subs/sla/preview', '/backups/restore-preview']) {
      assert.equal((await view.call(prefix + path, undefined, {})).status, 401);
      assert.equal((await view.call(prefix + path, 'reader', {})).status, 403);
      const valid = path.startsWith('/subs') ? { version: 1, staleAfterMs: 60_000, minimumAttempts: 1, maximumFailureRate: 0.25 }
        : { name: 'subhub-auto-20261214.json' };
      assert.equal((await view.call(prefix + path + '?apply=1', 'admin', valid)).status, 400);
      assert.equal((await view.call(prefix + path, 'admin', { ...valid, apply: true })).status, 400);
    }
  }
  for (const name of ['../PRIVATE.json', 'subhub-.json', ['subhub-auto.json']]) {
    const response = await view.call('/api/backups/restore-preview', 'admin', { name });
    assert.equal(response.status, 400);
    assert.doesNotMatch(await response.text(), /PRIVATE/);
  }
  assert.ok(view.queries.every(query => !/FROM (subscriptions|backups|backup_chunks)/.test(query)));
  assert.equal(view.changes(), before);
});

test('SLA policy preview respects disabled sync on both aliases and leaves the live policy unchanged', async context => {
  const view = fixture(context), before = view.changes();
  const policy = { version: 1, staleAfterMs: 60_000, minimumAttempts: 1, maximumFailureRate: 0 };
  for (const prefix of ['/api', '/api/v1']) {
    const response = await view.call(prefix + '/subs/sla/preview', 'admin', policy);
    assert.equal(response.status, 200);
    const report = await response.json() as any;
    assert.equal(report.dryRun, true);
    assert.equal(report.enabledSources, 0);
    assert.deepEqual(report.changes, []);
    assert.deepEqual(report.candidate, { policy, withinSla: 0, unknown: 1, breached: 0 });
    const live = await (await view.call(prefix + '/subs/sla', 'admin')).json() as any;
    assert.deepEqual(report.baseline.policy, live.policy);
    assert.notDeepEqual(live.policy, policy);
    assert.deepEqual(live.summary.withinSlaFailureBreachDistance,
      { oneFailure: 0, twoFailures: 0, threeOrMoreFailures: 0, noFiniteBreach: 0, counterLimit: 0 });
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|source-a|private\.invalid/);
  }
  assert.equal(view.changes(), before);
});

test('stored restore preview verifies chunks and redacts both backup impact and target fingerprint', async context => {
  const view = fixture(context);
  const name = 'subhub-auto-20261214.json';
  const node = { id: 'original', name: 'PRIVATE_NAME', detail: {
    type: 'trojan', server: 'endpoint.private.invalid', port: 443, password: 'PRIVATE_PASSWORD', tls: true } };
  const body = JSON.stringify({ nodes: [node, { ...node, id: 'second' }], tokens: [],
    subs: [{ id: 'PRIVATE_SUB', url: 'https://source.private.invalid/PRIVATE_TOKEN', node_ids: ['original', 'second', 'gone'] }] });
  view.sqlite.prepare('INSERT INTO backups(name,size,created,sha256) VALUES(?,?,?,?)')
    .run(name, Buffer.byteLength(body), '2026-12-14 01:00:00', createHash('sha256').update(body).digest('hex'));
  view.sqlite.prepare('INSERT INTO backup_chunks(name,part,body) VALUES(?,?,?)').run(name, 0, body);
  const before = view.changes();
  const path = '/backups/restore-preview';
  for (const prefix of ['/api', '/api/v1']) {
    const response = await view.call(prefix + path, 'admin', { name });
    assert.equal(response.status, 200);
    const preview = await response.json() as any;
    assert.equal(preview.integrity, 'sha256');
    assert.match(preview.contentSha256, /^[a-f0-9]{64}$/);
    assert.match(preview.targetSha256, /^[a-f0-9]{64}$/);
    assert.equal(preview.dryRun, true);
    assert.equal(preview.mutationsPerformed, false);
    assert.equal(preview.impact.restored_nodes, 1);
    assert.equal(preview.impact.merged_duplicate_nodes, 1);
    assert.deepEqual(preview.impact.subscription_node_references, { total: 3, restored: 1, missing_nodes: 1, duplicates_removed: 1 });
    assert.ok(preview.reviewReasons.includes('TOKENS_CLEARED'));
    assert.doesNotMatch(JSON.stringify(preview), /PRIVATE|private\.invalid|original|second|subhub-auto|password/);
  }
  assert.equal((await view.call('/api' + path, 'admin', { name: 'subhub-missing.json' })).status, 404);
  assert.equal(view.changes(), before);
  assert.ok(view.queries.some(query => /FROM nodes/i.test(query)));
  assert.ok(view.queries.some(query => /FROM tokens/i.test(query)));
  assert.ok(view.queries.some(query => /FROM subscriptions/i.test(query)));
  assert.ok(view.queries.every(query => !/INTO leases|^(?:DELETE|UPDATE|INSERT)\b/i.test(query)));
  view.sqlite.prepare('UPDATE backups SET sha256=?').run('a'.repeat(64));
  const corrupt = await view.call('/api' + path, 'admin', { name });
  assert.equal(corrupt.status, 400);
  assert.doesNotMatch(await corrupt.text(), /PRIVATE|private\.invalid/);
  view.sqlite.exec('UPDATE backups SET sha256=NULL');
  const legacy = await (await view.call('/api' + path, 'admin', { name })).json() as any;
  assert.equal(legacy.integrity, 'legacy-size');
  assert.ok(legacy.reviewReasons.includes('LEGACY_SIZE_ONLY'));
  assert.equal(view.changes(), before + 2);
});

test('cross-domain audit and dry-run tools are admin-only, bounded and non-mutating', async context => {
  const view = fixture(context), before = view.changes();
  for (const prefix of ['/api', '/api/v1']) {
    for (const path of ['/backups/recovery-plan', '/nodes/pool-fairness', '/alerts/dedup/preview', '/ops/consistency-repair']) {
      assert.equal((await view.call(prefix + path, undefined, {})).status, 401);
      assert.equal((await view.call(prefix + path, 'reader', {})).status, 403);
      const invalid = await view.call(prefix + path, 'admin', { private: 'PRIVATE' });
      assert.equal(invalid.status, 400);
      assert.doesNotMatch(await invalid.text(), /PRIVATE/);
    }
  }
  const audit = await (await view.call('/api/v1/ops/consistency-audit', 'admin')).json() as any;
  assert.equal(audit.scope, 'bounded_read_only_cross_domain_audit');
  assert.equal(audit.counts.nodes, 2);
  assert.equal(audit.findings.find((finding: any) => finding.code === 'BACKUP_NOT_FOUND').suggestion.path, '/api/backups/recovery-plan');
  assert.doesNotMatch(JSON.stringify(audit), /source-a|node-us|node-jp|PRIVATE|private\.invalid|password|SLA_BREACH/);
  for (const { suggestion } of audit.findings) {
    assert.equal(suggestion.method, suggestion.body ? 'POST' : 'GET');
    assert.equal((await view.call(suggestion.path, 'admin', suggestion.body)).status, 200);
  }
  assert.equal((await view.call('/api/ops/consistency-audit?private=1', 'admin')).status, 400);
  const drill = await (await view.call('/api/v1/backups/recovery-plan', 'admin', {
    version: 1, checks: ['account_retention'], failAt: 'account_retention',
  })).json() as any;
  assert.equal(drill.dryRun, true);
  assert.equal(drill.failure.atStepId, 'account_retention');
  assert.equal(drill.mutationsPerformed, false);
  const fairness = await (await view.call('/api/nodes/pool-fairness', 'admin', { capacity: 1,
    subscriptions: [{ id: 'sub-a', demand: 1 }, { id: 'sub-b', demand: 1 }] })).json() as any;
  assert.equal(fairness.schedulerChanged, false);
  assert.equal(fairness.strategies.length, 4);
  assert.doesNotMatch(JSON.stringify(fairness), /sub-a|sub-b/);
  const nowMs = Date.now();
  const dedup = await (await view.call('/api/v1/alerts/dedup/preview', 'admin', { version: 1,
    nowMs, policy: { dedupeSeconds: 30, cooldownSeconds: 120, escalationThreshold: 3, escalationWindowSeconds: 300 },
    events: [130, 110, 70, 0].map(age => ({ sourceId: 'source-a', occurredAt: nowMs - age * 1000,
      code: 'WORKER_UNAVAILABLE', severity: 'alert' })) })).json() as any;
  assert.equal(dedup.dryRun, true);
  assert.deepEqual(dedup.totals, { sourceGroups: 1, events: 4, deduplicated: 1, notifications: 1, suppressed: 1, escalations: 1 });
  assert.deepEqual(dedup.decisions.map((row: any) => row.action), ['notify', 'deduplicated', 'suppressed', 'escalate']);
  assert.doesNotMatch(JSON.stringify(dedup), /source-a/);
  assert.equal(view.stored.has('health-alerts'), false);
  assert.ok(view.queries.every(query => !/backup_chunks|INTO leases/.test(query)));
  assert.equal(view.changes(), before);
});

test('consistency repair requires a signed dry-run plan and applies missing-reference cleanup with an audit entry', async context => {
  const view = fixture(context);
  const original = '["node-us","node-us","missing","missing"]';
  view.sqlite.prepare('UPDATE subscriptions SET node_ids=? WHERE id=?').run(original, 'source-a');
  const before = view.changes();
  const denied = await view.call('/api/ops/consistency-repair', 'admin', { action: 'apply', confirmed: true, planToken: 'forged' });
  assert.equal(denied.status, 400);
  assert.equal(view.changes(), before);
  const dryRun = await (await view.call('/api/v1/ops/consistency-repair', 'admin', { action: 'plan' })).json() as any;
  assert.equal(dryRun.dryRun, true);
  assert.equal(dryRun.removedMissingReferences, 2);
  assert.equal(dryRun.removedDuplicateReferences, 1);
  assert.doesNotMatch(JSON.stringify(dryRun), /node-us|missing|source-a/);
  const applied = await (await view.call('/api/ops/consistency-repair', 'admin', {
    action: 'apply', confirmed: true, planToken: dryRun.planToken,
  })).json() as any;
  assert.equal(applied.applied, true);
  assert.equal(applied.affectedSubscriptions, 1);
  assert.equal(applied.removedDuplicateReferences, 1);
  assert.deepEqual(JSON.parse(view.sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids as string), ['node-us']);
  const replay = await view.call('/api/ops/consistency-repair', 'admin', {
    action: 'apply', confirmed: true, planToken: dryRun.planToken,
  });
  assert.equal(replay.status, 400);
  const rolledBack = await (await view.call('/api/ops/consistency-repair', 'admin', {
    action: 'rollback', confirmed: true, planToken: applied.rollbackToken,
  })).json() as any;
  assert.equal(rolledBack.rolledBack, true);
  assert.equal(view.sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids, original);
  assert.equal((await view.call('/api/ops/consistency-repair', 'admin', {
    action: 'rollback', confirmed: true, planToken: applied.rollbackToken,
  })).status, 400);
  const log = await (await view.call('/api/audit', 'admin')).json() as any;
  assert.equal(log.entries.filter((entry: any) => entry.action === 'POST /api/ops/consistency-repair' && entry.outcome === 'success').length, 3);
});

test('recovery drill API persists dry-run, confirmation, one-step advances and queryable synthetic failures', async context => {
  const view = fixture(context);
  assert.equal((await view.call('/api/backups/recovery-drill', undefined, { action: 'create', plan: { version: 1 } })).status, 401);
  assert.equal((await view.call('/api/backups/recovery-drill', 'reader', { action: 'create', plan: { version: 1 } })).status, 403);
  assert.equal((await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'create', requestId: 123, plan: { version: 1 },
  })).status, 400);
  const created = await (await view.call('/api/v1/backups/recovery-drill', 'admin', {
    action: 'create', requestId: '11111111-1111-4111-8111-111111111111', plan: { version: 1, failAt: 'business_restore' },
  })).json() as any;
  assert.equal(created.phase, 'awaiting_confirmation');
  assert.equal(created.plan.mutationsPerformed, false);
  view.restart();
  const duplicate = await (await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'create', requestId: '11111111-1111-4111-8111-111111111111', plan: { version: 1, failAt: 'business_restore' },
  })).json() as any;
  assert.equal(duplicate.id, created.id);
  assert.equal((await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'create', requestId: '11111111-1111-4111-8111-111111111111', plan: { version: 1, checks: ['backup_integrity'] },
  })).status, 400);
  const queryPath = `/api/backups/recovery-drill?id=${created.id}`;
  assert.equal((await view.call(queryPath, 'admin')).status, 200);
  assert.equal((await view.call('/api/backups/recovery-drill', 'admin', { action: 'advance', id: created.id })).status, 400);
  const confirmed = await (await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'confirm', id: created.id, confirmed: true,
  })).json() as any;
  assert.equal(confirmed.phase, 'ready');
  const first = await (await view.call('/api/backups/recovery-drill', 'admin', { action: 'advance', id: created.id })).json() as any;
  assert.equal(first.phase, 'running');
  assert.equal(first.completedSteps.length, 1);
  const second = await (await view.call('/api/backups/recovery-drill', 'admin', { action: 'advance', id: created.id })).json() as any;
  assert.equal(second.phase, 'running');
  const checkpoint = await (await view.call('/api/backups/recovery-drill', 'admin', { action: 'advance', id: created.id })).json() as any;
  assert.equal(checkpoint.phase, 'running');
  const failed = await (await view.call('/api/backups/recovery-drill', 'admin', { action: 'advance', id: created.id })).json() as any;
  assert.equal(failed.phase, 'failed');
  assert.equal(failed.errorCode, 'STEP_FAILED');
  assert.equal(failed.rollbackPoint, 'restore_transaction');
  const queried = await (await view.call(queryPath, 'admin')).json() as any;
  assert.equal(queried.phase, 'failed');
  view.restart();
  const afterRestart = await (await view.call(queryPath, 'admin')).json() as any;
  assert.equal(afterRestart.phase, 'failed');
  assert.equal(afterRestart.errorCode, 'STEP_FAILED');
  assert.deepEqual(afterRestart.timeline.events.map((event: any) => event.action), [
    'created', 'confirmed', 'step_succeeded', 'step_succeeded', 'step_succeeded', 'step_failed',
  ]);
  assert.equal((await view.call(queryPath + '&extra=1', 'admin')).status, 400);
});

test('recovery drill API replays the expected step cursor without advancing twice', async context => {
  const view = fixture(context);
  const created = await (await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'create', plan: { version: 1, checks: ['backup_integrity'] },
  })).json() as any;
  assert.equal((await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'confirm', id: created.id, confirmed: true,
  })).status, 200);

  const firstResponse = await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'advance', id: created.id, expectedNextStep: 0,
  });
  assert.equal(firstResponse.status, 200);
  const first = await firstResponse.json() as any;
  const retryResponse = await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'advance', id: created.id, expectedNextStep: 0,
  });
  assert.equal(retryResponse.status, 200);
  assert.deepEqual(await retryResponse.json(), first);

  const future = await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'advance', id: created.id, expectedNextStep: 2,
  });
  assert.equal(future.status, 409);
  const next = await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'advance', id: created.id, expectedNextStep: 1,
  });
  assert.equal(next.status, 200);
  assert.equal((await next.json() as any).phase, 'completed');
  const stale = await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'advance', id: created.id, expectedNextStep: 0,
  });
  assert.equal(stale.status, 409);
});

test('recovery drill timeline export enforces admin access, stable projections and integrity headers', async context => {
  const view = fixture(context);
  const id = '00000000-0000-4000-8000-000000000099';
  assert.equal((await view.call(`/api/backups/recovery-drill/events?id=${id}`)).status, 401);
  assert.equal((await view.call(`/api/backups/recovery-drill/events?id=${id}`, 'reader')).status, 403);
  for (const query of [`id=${id}&id=${id}`, `id=${id}&format=xml`, `id=${id}&private=1`, 'format=json']) {
    assert.equal((await view.call(`/api/backups/recovery-drill/events?${query}`, 'admin')).status, 400, query);
  }

  const created = await (await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'create', plan: { version: 1, checks: ['archive_authentication'] },
  })).json() as any;
  await view.call('/api/backups/recovery-drill', 'admin', { action: 'confirm', id: created.id, confirmed: true });
  await view.call('/api/backups/recovery-drill', 'admin', { action: 'advance', id: created.id });

  const jsonResponse = await view.call(`/api/backups/recovery-drill/events?id=${created.id}`, 'admin');
  assert.equal(jsonResponse.status, 200);
  assert.match(jsonResponse.headers.get('Content-Type') ?? '', /^application\/json; charset=utf-8/);
  assert.match(jsonResponse.headers.get('Content-Disposition') ?? '', /^attachment; filename="recovery-drill-/);
  const jsonText = await jsonResponse.text();
  const report = JSON.parse(jsonText);
  assert.equal(report.completeness, 'complete');
  assert.equal(report.eventCount, 3);
  assert.deepEqual(report.events.map((event: any) => event.action), ['created', 'confirmed', 'step_succeeded']);
  assert.equal(jsonResponse.headers.get('X-Subhub-Recovery-Drill-Timeline-SHA256'),
    createHash('sha256').update(jsonText, 'utf8').digest('hex'));
  assert.equal(jsonResponse.headers.get('X-Subhub-Recovery-Drill-Timeline-Bytes'), String(Buffer.byteLength(jsonText, 'utf8')));
  assert.doesNotMatch(jsonText, /PRIVATE_SOURCE_NAME|PRIVATE_PASSWORD|source\.private\.invalid/);

  const ndjsonResponse = await view.call(`/api/v1/backups/recovery-drill/events?id=${created.id}&format=ndjson`, 'admin');
  assert.equal(ndjsonResponse.status, 200);
  assert.match(ndjsonResponse.headers.get('Content-Type') ?? '', /^application\/x-ndjson; charset=utf-8/);
  const ndjsonRows = (await ndjsonResponse.text()).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(ndjsonRows[0].type, 'summary');
  assert.equal(ndjsonRows[0].eventCount, report.eventCount);
  assert.deepEqual(ndjsonRows.slice(1).map((event: any) => [event.sequence, event.action]),
    report.events.map((event: any) => [event.sequence, event.action]));

  const csvResponse = await view.call(`/api/backups/recovery-drill/events?id=${created.id}&format=csv`, 'admin');
  assert.equal(csvResponse.status, 200);
  assert.match(csvResponse.headers.get('Content-Type') ?? '', /^text\/csv; charset=utf-8/);
  const csvRows = (await csvResponse.text()).trimEnd().split('\r\n');
  assert.equal(csvRows[0], '"recordType","version","scope","drillId","currentPhase","completeness","eventCount","sequence","at","action","phase","stepId","rollbackPoint"');
  assert.equal(csvRows.length, report.eventCount + 2);
  assert.equal(csvRows[1].split(',')[6], '"3"');
  assert.ok(csvRows.slice(2).every(row => row.split(',')[6] === '"3"'));
  assert.equal((await view.call(`/api/backups/recovery-drill/events?id=${id}&format=json`, 'admin')).status, 404);
  await view.waitForAudit();
  const audit = await (await view.call('/api/audit?action=GET%20%2Fapi%2Fbackups%2Frecovery-drill%2Fevents', 'admin')).json() as any;
  assert.ok(audit.entries.some((entry: any) => entry.status === 200));
  assert.ok(audit.entries.some((entry: any) => entry.status === 404));

  const key = `recovery-drill:${created.id}`;
  const corrupt = structuredClone(view.stored.get(key)) as any;
  corrupt.timeline.events[0].sequence = 2;
  view.stored.set(key, corrupt);
  view.restart();
  const before = structuredClone(view.stored.get(key));
  const damaged = await view.call(`/api/backups/recovery-drill/events?id=${created.id}`, 'admin');
  assert.equal(damaged.status, 503, await damaged.clone().text());
  assert.deepEqual(view.stored.get(key), before);
});

test('recovery drill timeline downloads keep legacy history partial after restart and first mutation', async context => {
  const view = fixture(context);
  const created = await (await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'create', plan: { version: 1, checks: ['archive_authentication'] },
  })).json() as any;
  const key = `recovery-drill:${created.id}`;
  const legacy = structuredClone(view.stored.get(key)) as any;
  delete legacy.timeline;
  view.stored.set(key, legacy);
  view.restart();
  const eventsPath = `/api/backups/recovery-drill/events?id=${created.id}`;
  const original = await (await view.call(eventsPath, 'admin')).json() as any;
  assert.equal(original.completeness, 'partial');
  assert.equal(original.eventCount, 0);
  assert.deepEqual(original.events, []);
  assert.deepEqual(view.stored.get(key), legacy);
  await view.call('/api/backups/recovery-drill', 'admin', { action: 'confirm', id: created.id, confirmed: true });
  await view.call('/api/backups/recovery-drill', 'admin', { action: 'advance', id: created.id });
  view.restart();
  const resumed = await (await view.call(eventsPath, 'admin')).json() as any;
  assert.equal(resumed.completeness, 'partial');
  assert.deepEqual(resumed.events.map((event: any) => event.action), ['confirmed', 'step_succeeded']);
});

test('recovery drill timeline download fails closed when the coordinator capability is unavailable', async () => {
  const { apiRoutes } = await import('../src/api');
  const url = new URL('https://backend-policy.example.invalid/api/backups/recovery-drill/events?id=00000000-0000-4000-8000-000000000099');
  for (const cloud of [undefined, {}]) {
    const ctx = { request: new Request(url), url, data: {},
      env: { CLOUD: cloud, DB: { prepare() { throw new Error('UNEXPECTED_DATABASE_ACCESS'); } } },
      session: { id: 'admin', username: 'admin', role: 'admin', version: 'v1' } } as unknown as Context;
    const response = await apiRoutes['GET /api/backups/recovery-drill/events'](ctx);
    assert.equal(response.status, 503);
  }
});

test('recovery drill API lists retained runs after restart with phase filters and stable cursors', async context => {
  const view = fixture(context);
  assert.equal((await view.call('/api/backups/recovery-drill')).status, 401);
  assert.equal((await view.call('/api/backups/recovery-drill', 'reader')).status, 403);
  const create = async (checks: string[]) => await (await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'create', plan: { version: 1, checks },
  })).json() as any;
  const first = await create(['archive_authentication']);
  const second = await create(['backup_integrity']);
  await view.call('/api/backups/recovery-drill', 'admin', { action: 'confirm', id: second.id, confirmed: true });
  const third = await create(['account_retention']);

  const firstPageResponse = await view.call('/api/v1/backups/recovery-drill?limit=2', 'admin');
  assert.equal(firstPageResponse.status, 200, await firstPageResponse.clone().text());
  const firstPage = await firstPageResponse.json() as any;
  assert.equal(firstPage.scope, 'retained_backup_recovery_drills');
  assert.deepEqual(firstPage.entries.map((entry: any) => entry.id), [third.id, second.id]);
  assert.equal(firstPage.total, 3);
  assert.equal(firstPage.nextBefore, second.id);
  const older = await (await view.call(`/api/backups/recovery-drill?before=${second.id}&limit=2`, 'admin')).json() as any;
  assert.deepEqual(older.entries.map((entry: any) => entry.id), [first.id]);
  assert.equal(older.nextBefore, null);
  const ready = await (await view.call('/api/backups/recovery-drill?phase=ready', 'admin')).json() as any;
  assert.deepEqual(ready.entries.map((entry: any) => entry.id), [second.id]);
  const expiredCursor = await view.call('/api/backups/recovery-drill?before=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'admin');
  assert.equal(expiredCursor.status, 409, await expiredCursor.clone().text());
  for (const query of ['limit=0', 'limit=17', 'phase=private', 'limit=1&limit=2', `before=${first.id}&phase=ready&phase=failed`]) {
    assert.equal((await view.call(`/api/backups/recovery-drill?${query}`, 'admin')).status, 400, query);
  }
  view.restart();
  const afterRestart = await (await view.call('/api/backups/recovery-drill', 'admin')).json() as any;
  assert.deepEqual(afterRestart.entries.map((entry: any) => entry.id), [third.id, second.id, first.id]);
  assert.equal((await view.call('/api/backups/recovery-drill?id=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'admin')).status, 404);

  view.stored.set('recovery-drill:index', [first.id, first.id]);
  view.restart();
  const corruptIndex = await view.call('/api/backups/recovery-drill', 'admin');
  assert.equal(corruptIndex.status, 503, await corruptIndex.clone().text());
  view.stored.set('recovery-drill:index', [first.id, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']);
  view.restart();
  const missingRecord = await view.call('/api/backups/recovery-drill', 'admin');
  assert.equal(missingRecord.status, 503, await missingRecord.clone().text());

  view.stored.set('recovery-drill:index', [first.id, second.id, third.id]);
  view.restart();
  const requestId = '00000000-0000-4000-8000-000000000099';
  const idempotentRun = await (await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'create', requestId, plan: { version: 1, checks: ['archive_authentication'] },
  })).json() as any;
  view.stored.delete('recovery-drill:index');
  view.restart();
  const missingIndex = await view.call('/api/backups/recovery-drill', 'admin');
  assert.equal(missingIndex.status, 503, await missingIndex.clone().text());
  const damagedReplay = await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'create', requestId, plan: { version: 1, checks: ['archive_authentication'] },
  });
  assert.equal(damagedReplay.status, 503, await damagedReplay.clone().text());
  const damagedConfirm = await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'confirm', id: idempotentRun.id, confirmed: true,
  });
  assert.equal(damagedConfirm.status, 503, await damagedConfirm.clone().text());
  const damagedAdvance = await view.call('/api/backups/recovery-drill', 'admin', {
    action: 'advance', id: idempotentRun.id,
  });
  assert.equal(damagedAdvance.status, 503, await damagedAdvance.clone().text());
  assert.equal(view.stored.has('recovery-drill:index'), false);
  assert.ok(view.stored.has(`recovery-drill:${idempotentRun.id}`));
});

test('audit correlates pool evidence with scheduler and source observations without triggering a drill', async context => {
  const nowMs = Date.parse('2026-12-13T12:00:00Z');
  context.mock.timers.enable({ apis: ['Date'], now: nowMs });
  const view = fixture(context);
  view.sqlite.prepare('UPDATE nodes SET last_check=? WHERE id=?').run('2026-12-13 19:59:59', 'node-jp');
  view.sqlite.prepare('UPDATE subscriptions SET node_ids=?').run('["node-jp","gone","gone"]');
  view.sqlite.prepare('INSERT INTO backups(name,size,created) VALUES(?,?,?)').run('PRIVATE', 500, '2026-12-13 19:00:00');
  view.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('health_alert_rules', JSON.stringify({ enabled: true,
    rules: [{ id: 'rule', metric: 'success-rate-below', threshold: 75, minSamples: 3, suppressSeconds: 300 }] }));
  view.stored.set('scheduler', { version: 1, backupStatus: { lastError: { at: nowMs - 100, code: 'task_failed' } } });
  view.stored.set('sync-observations', { sources: { 'source-a': { attempts: 5, successes: 1, lastSyncAt: nowMs - 1000 } } });
  view.restart();
  const before = view.changes();
  const audit = await (await view.call('/api/ops/consistency-audit', 'admin')).json() as any;
  assert.equal(audit.latestBackupAgeMs, 3_600_000);
  assert.deepEqual(Object.fromEntries(audit.findings.map((row: any) => [row.code, row.count])), {
    SUBSCRIPTION_NODE_REFERENCE_MISSING: 1, NODE_WITHOUT_SUBSCRIPTION: 1, NODE_POOL_CHECK_STALE: 1,
    SLA_SUCCESS_AFTER_BACKUP: 1, BACKUP_LAST_RUN_FAILED: 1, ALERT_EVIDENCE_GAP: 1,
  });
  for (const { suggestion } of audit.findings) {
    assert.equal((await view.call(suggestion.path, 'admin', suggestion.body)).status, 200);
  }
  assert.equal(view.stored.has('health-alerts'), false);
  assert.equal(view.changes(), before);
});

test('coordinator persists health alert inbox acknowledgements atomically across restart and denies non-admins', async context => {
  const view = fixture(context), at = Date.now() - 1_000;
  const stored = recordHealthAlertInboxEvaluation(undefined, { active: [{ code: 'HEALTH_SUCCESS_RATE_LOW', matchedNodes: 2 }],
    notifications: ['HEALTH_SUCCESS_RATE_LOW'], evaluations: [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', incidentStatus: 'opened' }] }, at).state;
  view.stored.set('health-alert-inbox', stored);
  view.restart();
  const path = '/api/health/alerts/inbox';
  assert.equal((await view.call(path)).status, 401);
  assert.equal((await view.call(path, 'reader')).status, 403);
  const page = await (await view.call(path + '?status=open', 'admin')).json() as any;
  assert.equal(page.total, 1);
  const action = await view.call(path + '/actions', 'admin', { action: 'acknowledge', id: page.entries[0].id,
    expectedStateRevision: page.revision, expectedRevision: page.entries[0].revision });
  assert.equal(action.status, 200, await action.clone().text());
  assert.equal((view.stored.get('health-alert-inbox') as any).entries[0].status, 'acknowledged');
  view.restart();
  const persisted = await (await view.call(path, 'admin')).json() as any;
  assert.equal(persisted.entries[0].status, 'acknowledged');
  assert.equal(persisted.entries[0].audit.at(-1).actor, 'admin');
  view.stored.set('health-alert-inbox', { ...stored, entries: [{ ...stored.entries[0], occurrences: -1 }] });
  view.restart();
  assert.equal((await view.call(path, 'admin')).status, 503);
  const corruptAction = await view.call(path + '/actions', 'admin', { action: 'acknowledge', id: 1,
    expectedStateRevision: stored.revision, expectedRevision: stored.entries[0].revision });
  assert.equal(corruptAction.status, 503);
  assert.equal((view.stored.get('health-alert-inbox') as any).entries[0].occurrences, -1);
});

test('health alert inbox export is admin-only, redacted, cursor-compatible and integrity-addressed', async context => {
  const view = fixture(context);
  const at = Date.now() - 2_000;
  const state = recordHealthAlertInboxEvaluation(undefined, {
    active: [{ code: 'HEALTH_SUCCESS_RATE_LOW', matchedNodes: 2, ruleId: 'private-rule-id', nodeIds: ['PRIVATE_NODE'],
      evidence: { password: 'PRIVATE_PASSWORD' } }], notifications: ['HEALTH_SUCCESS_RATE_LOW'],
    evaluations: [{ ruleId: 'private-rule-id', code: 'HEALTH_SUCCESS_RATE_LOW', incidentStatus: 'opened' }],
  }, at).state;
  view.stored.set('health-alert-inbox', state);
  view.restart();
  const path = '/api/health/alerts/inbox/export';
  assert.equal((await view.call(path)).status, 401);
  assert.equal((await view.call(path, 'reader')).status, 403);
  for (const query of ['format=xml', 'format=json&format=csv', 'private=1', 'limit=0', 'limit=101']) {
    assert.equal((await view.call(`${path}?${query}`, 'admin')).status, 400, query);
  }
  const jsonResponse = await view.call(`${path}?format=json&limit=1`, 'admin');
  assert.equal(jsonResponse.status, 200, await jsonResponse.clone().text());
  assert.match(jsonResponse.headers.get('Content-Disposition') ?? '', /attachment; filename="health-alert-inbox\.json"/);
  const jsonText = await jsonResponse.text();
  const json = JSON.parse(jsonText);
  assert.equal(json.scope, 'retained_health_alert_inbox_export');
  assert.equal(json.entries.length, 1);
  assert.equal(json.entries[0].matchedNodes, 2);
  assert.equal(json.entries[0].audit[0].action, 'opened');
  assert.equal(json.nextBefore, null);
  assert.doesNotMatch(jsonText, /PRIVATE|private-rule-id|private\.invalid|password|nodeIds|evidence/);
  assert.equal(jsonResponse.headers.get('X-Subhub-Health-Alert-Inbox-SHA256'),
    createHash('sha256').update(jsonText, 'utf8').digest('hex'));
  assert.equal(jsonResponse.headers.get('X-Subhub-Health-Alert-Inbox-Bytes'), String(Buffer.byteLength(jsonText, 'utf8')));
  assert.equal(jsonResponse.headers.get('X-Subhub-Health-Alert-Inbox-Sequence'), String(state.sequence));
  const ndjsonResponse = await view.call(`${path}?format=ndjson`, 'admin');
  assert.equal(ndjsonResponse.status, 200);
  const records = (await ndjsonResponse.text()).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(records[0].type, 'summary');
  assert.equal(records[1].type, 'incident');
  const csvResponse = await view.call(`${path}?format=csv&code=HEALTH_SUCCESS_RATE_LOW`, 'admin');
  assert.equal(csvResponse.status, 200);
  const csvRows = (await csvResponse.text()).trimEnd().split('\r\n');
  assert.match(csvRows[0], /^"recordType","version","scope"/);
  assert.equal(csvRows.length, 3);
  assert.match(csvRows[2], /HEALTH_SUCCESS_RATE_LOW/);
  assert.doesNotMatch(csvRows[2], /private-rule-id|PRIVATE_PASSWORD/);
  await view.waitForAudit();
  const audit = await (await view.call('/api/audit?action=GET%20%2Fapi%2Fhealth%2Falerts%2Finbox%2Fexport', 'admin')).json() as any;
  assert.ok(audit.entries.some((entry: any) => entry.status === 200));
  view.stored.set('health-alert-inbox', { ...state, entries: [{ ...state.entries[0], occurrences: -1 }] });
  view.restart();
  const before = structuredClone(view.stored.get('health-alert-inbox'));
  const damaged = await view.call(path, 'admin');
  assert.equal(damaged.status, 503, await damaged.clone().text());
  assert.deepEqual(view.stored.get('health-alert-inbox'), before);
});

test('health alert inbox audit query and export are admin-only, paged and corruption-safe', async context => {
  const view = fixture(context);
  const at = Date.now() - 2_000;
  let state = recordHealthAlertInboxEvaluation(undefined, {
    active: [{ code: 'HEALTH_SUCCESS_RATE_LOW', matchedNodes: 2 }, { code: 'HEALTH_LATENCY_HIGH', matchedNodes: 1 }],
    notifications: ['HEALTH_SUCCESS_RATE_LOW'],
    evaluations: [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', incidentStatus: 'opened' },
      { ruleId: 'latency', code: 'HEALTH_LATENCY_HIGH', incidentStatus: 'opened' }],
  }, at).state;
  const action = state.entries[0];
  state = recordHealthAlertInboxEvaluation(state, {
    active: [{ code: 'HEALTH_SUCCESS_RATE_LOW', matchedNodes: 2 }],
    notifications: ['HEALTH_LATENCY_RECOVERED'],
    evaluations: [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', incidentStatus: 'ongoing' },
      { ruleId: 'latency', code: 'HEALTH_LATENCY_HIGH', incidentStatus: 'recovered' }],
  }, at + 1).state;
  view.stored.set('health-alert-inbox', state);
  view.restart();
  const ack = await view.call('/api/health/alerts/inbox/actions', 'admin', { action: 'acknowledge', id: action.id,
    expectedStateRevision: state.revision, expectedRevision: state.entries[0].revision });
  assert.equal(ack.status, 200, await ack.clone().text());
  assert.equal((view.stored.get('health-alert-inbox') as any).entries[0].status, 'acknowledged');
  assert.equal((await view.call('/api/health/alerts/inbox/audit?limit=1')).status, 401);
  assert.equal((await view.call('/api/health/alerts/inbox/audit?limit=1', 'reader')).status, 403);
  for (const query of ['limit=0', 'limit=101', 'actor=admin&actor=system', 'before=bad', 'private=1']) {
    assert.equal((await view.call(`/api/health/alerts/inbox/audit?${query}`, 'admin')).status, 400, query);
  }
  const page = await view.call('/api/health/alerts/inbox/audit?limit=1', 'admin');
  assert.equal(page.status, 200, await page.clone().text());
  const pageJson = await page.json() as any;
  assert.equal(pageJson.scope, 'retained_health_alert_inbox_audit');
  assert.equal(pageJson.rows.length, 1);
  assert.equal(pageJson.rows[0].action, 'acknowledged');
  assert.equal(pageJson.rows[0].actor, 'admin');
  assert.equal(pageJson.rows[0].status, 'acknowledged');
  assert.ok(pageJson.nextBefore);
  const next = await (await view.call(`/api/health/alerts/inbox/audit?before=${encodeURIComponent(pageJson.nextBefore)}&limit=10`, 'admin')).json() as any;
  assert.ok(next.rows.some((row: any) => row.action === 'opened' && row.actor === 'system'));
  const changedAt = Date.now() + 1;
  const changedState = recordHealthAlertInboxEvaluation(view.stored.get('health-alert-inbox'), {
    active: [{ code: 'HEALTH_SUCCESS_RATE_LOW', matchedNodes: 3 }], notifications: [], evaluations: [
      { ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', incidentStatus: 'ongoing' },
    ],
  }, changedAt).state;
  view.stored.set('health-alert-inbox', changedState);
  view.restart();
  const stale = await view.call(`/api/health/alerts/inbox/audit?before=${encodeURIComponent(pageJson.nextBefore)}&limit=10`, 'admin');
  assert.equal(stale.status, 409, await stale.clone().text());
  const exportPath = '/api/health/alerts/inbox/audit/export';
  const staleExport = await view.call(`${exportPath}?before=${encodeURIComponent(pageJson.nextBefore)}`, 'admin');
  assert.equal(staleExport.status, 409, await staleExport.clone().text());
  const jsonResponse = await view.call(`${exportPath}?format=json&actor=admin`, 'admin');
  assert.equal(jsonResponse.status, 200, await jsonResponse.clone().text());
  assert.match(jsonResponse.headers.get('Content-Disposition') ?? '', /attachment; filename="health-alert-inbox-audit\.json"/);
  const jsonText = await jsonResponse.text();
  const exported = JSON.parse(jsonText);
  assert.equal(exported.rows.length, 1);
  assert.equal(exported.rows[0].action, 'acknowledged');
  assert.equal(jsonResponse.headers.get('X-Subhub-Health-Alert-Inbox-Audit-SHA256'),
    createHash('sha256').update(jsonText, 'utf8').digest('hex'));
  assert.equal(jsonResponse.headers.get('X-Subhub-Health-Alert-Inbox-Audit-Bytes'), String(Buffer.byteLength(jsonText, 'utf8')));
  const ndjsonResponse = await view.call(`${exportPath}?format=ndjson&action=opened`, 'admin');
  assert.equal(ndjsonResponse.status, 200);
  const records = (await ndjsonResponse.text()).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(records[0].type, 'summary');
  assert.ok(records.slice(1).every((record: any) => record.type === 'audit' && record.action === 'opened'));
  const csvResponse = await view.call(`${exportPath}?format=csv`, 'admin');
  assert.equal(csvResponse.status, 200);
  assert.match((await csvResponse.text()).split('\r\n')[0], /^"recordType","version","scope"/);
  await view.waitForAudit();
  const audit = await (await view.call('/api/audit?action=GET%20%2Fapi%2Fhealth%2Falerts%2Finbox%2Faudit%2Fexport', 'admin')).json() as any;
  assert.ok(audit.entries?.some((entry: any) => entry.status === 200), JSON.stringify(audit));
  view.stored.set('health-alert-inbox', { ...state, entries: [{ ...state.entries[0], occurrences: -1 }] });
  view.restart();
  assert.equal((await view.call('/api/health/alerts/inbox/audit', 'admin')).status, 503);
  assert.equal((await view.call(exportPath, 'admin')).status, 503);
});

test('health alert recovery remains retryable when its atomic state and inbox transaction rolls back', async context => {
  const view = fixture(context);
  const rules = { enabled: true, rules: [{ id: 'low-rate', metric: 'success-rate-below', threshold: 80,
    minSamples: 3, suppressSeconds: 300 }] };
  view.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('health_alert_rules', JSON.stringify(rules));
  const setHistory = (ok: number) => {
    const history = JSON.stringify([1, 2, 3].map(minutes => ({ t: new Date(Date.now() - minutes * 60_000).toISOString(), ok, ms: 500 })));
    view.sqlite.prepare('UPDATE nodes SET history=?').run(history);
  };
  setHistory(0);
  const opened = await view.call('/api/health/alerts', 'admin');
  assert.equal(opened.status, 200, await opened.clone().text());
  assert.equal((view.stored.get('health-alert-inbox') as any).entries[0].status, 'open');
  assert.equal((view.stored.get('health-alerts') as any).rules[0].active, true);

  setHistory(1);
  view.restart();
  view.failCleanup();
  const failedRecovery = await view.call('/api/health/alerts', 'admin');
  assert.equal(failedRecovery.status, 500);
  assert.equal((view.stored.get('health-alert-inbox') as any).entries[0].status, 'open');
  assert.equal((view.stored.get('health-alerts') as any).rules[0].active, true);

  const retried = await view.call('/api/health/alerts', 'admin');
  assert.equal(retried.status, 200, await retried.clone().text());
  assert.deepEqual((await retried.json() as any).notifications, ['HEALTH_SUCCESS_RATE_RECOVERED']);
  assert.equal((view.stored.get('health-alert-inbox') as any).entries[0].status, 'recovered');
  assert.equal((view.stored.get('health-alerts') as any).rules[0].active, false);
});

test('coordinator migrates legacy inbox state and atomically closes disabled policy incidents', async context => {
  const view = fixture(context);
  const rules = { enabled: true, rules: [{ id: 'low-rate', metric: 'success-rate-below', threshold: 80,
    minSamples: 3, suppressSeconds: 300 }] };
  view.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('health_alert_rules', JSON.stringify(rules));
  const history = JSON.stringify([1, 2, 3].map(minutes => ({ t: new Date(Date.now() - minutes * 60_000).toISOString(), ok: 0, ms: 500 })));
  view.sqlite.prepare('UPDATE nodes SET history=?').run(history);
  const opened = await view.call('/api/health/alerts', 'admin');
  assert.equal(opened.status, 200, await opened.clone().text());
  const current = structuredClone(view.stored.get('health-alert-inbox') as any);
  const legacyEntry = { ...current.entries[0] };
  delete legacyEntry.policyChangedAt;
  delete legacyEntry.policyChanges;
  view.stored.set('health-alert-inbox', { version: 1, revision: current.revision,
    sequence: current.sequence, entries: [legacyEntry] });
  view.sqlite.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify({ enabled: false, rules: [] }), 'health_alert_rules');
  view.restart();

  const disabled = await view.call('/api/health/alerts', 'admin');
  assert.equal(disabled.status, 200, await disabled.clone().text());
  const report = await disabled.json() as any;
  assert.deepEqual(report.notifications, []);
  assert.deepEqual(report.policyResets, [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'alerts_disabled' }]);
  const migrated = view.stored.get('health-alert-inbox') as any;
  assert.equal(migrated.version, 2);
  assert.equal(migrated.entries[0].status, 'policy_changed');
  assert.equal(migrated.entries[0].policyChangedAt, migrated.entries[0].audit.at(-1).at);
  assert.ok(Math.abs(migrated.entries[0].policyChangedAt - Date.parse(report.evaluatedAt)) < 100);
  assert.deepEqual(migrated.entries[0].policyChanges, [{ ruleId: 'low-rate', reason: 'alerts_disabled' }]);
  assert.equal((view.stored.get('health-alerts') as any).rules.length, 0);
});

test('failed policy reset transaction leaves the prior incident and suppression state intact for retry', async context => {
  const view = fixture(context);
  const rules = { enabled: true, rules: [{ id: 'low-rate', metric: 'success-rate-below', threshold: 80,
    minSamples: 3, suppressSeconds: 300 }] };
  view.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('health_alert_rules', JSON.stringify(rules));
  const history = JSON.stringify([1, 2, 3].map(minutes => ({ t: new Date(Date.now() - minutes * 60_000).toISOString(), ok: 0, ms: 500 })));
  view.sqlite.prepare('UPDATE nodes SET history=?').run(history);
  const first = await view.call('/api/health/alerts', 'admin');
  assert.equal(first.status, 200, await first.clone().text());
  const inboxBefore = structuredClone(view.stored.get('health-alert-inbox'));
  const alertStateBefore = structuredClone(view.stored.get('health-alerts'));
  assert.equal((inboxBefore as any).entries[0].status, 'open');
  assert.equal((alertStateBefore as any).rules[0].active, true);
  view.sqlite.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify({ enabled: false, rules: [] }), 'health_alert_rules');
  view.restart();
  view.failCleanup();

  const failed = await view.call('/api/health/alerts', 'admin');
  assert.equal(failed.status, 500);
  assert.deepEqual(view.stored.get('health-alert-inbox'), inboxBefore);
  assert.deepEqual(view.stored.get('health-alerts'), alertStateBefore);

  const retried = await view.call('/api/health/alerts', 'admin');
  assert.equal(retried.status, 200, await retried.clone().text());
  assert.deepEqual((await retried.json() as any).policyResets,
    [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'alerts_disabled' }]);
  assert.equal((view.stored.get('health-alert-inbox') as any).entries[0].status, 'policy_changed');
});

test('failover previews project the same backup freshness after restart without persisting a recommendation', async context => {
  const now = Date.parse('2026-12-13T12:00:00Z');
  context.mock.timers.enable({ apis: ['Date'], now });
  const view = fixture(context);
  for (const id of ['source-b', 'source-c']) view.sqlite.prepare('INSERT INTO subscriptions(id,name,url,created) VALUES(?,?,?,?)')
    .run(id, 'PRIVATE_SOURCE', `https://source.private.invalid/${id}`, '2026-12-01');
  view.stored.set('sync-observations', { sources: {
    'source-a': { attempts: 5, successes: 1, lastSyncAt: now - 1000 },
    'source-b': { attempts: 4, successes: 4, lastSyncAt: now - 3_000_000 },
    'source-c': { attempts: 4, successes: 4, lastSyncAt: now - 3_000_001 },
  } });
  const before = view.changes();
  const policy = { version: 1, enabled: true, minAttempts: 3, maxFailureRate: 0.5, maxStaleSeconds: 3600, cooldownSeconds: 600,
    groups: [{ id: 'main', primarySourceId: 'source-a', backupSourceIds: ['missing', 'source-c', 'source-b'] }] };
  for (const prefix of ['/api', '/api/v1']) {
    view.restart();
    const result = await view.call(`${prefix}/subs/failover/preview`, 'admin', { policy });
    assert.equal(result.status, 200);
    const body = await result.json() as any;
    assert.doesNotMatch(JSON.stringify(body), /PRIVATE|private\.invalid/);
    const decision = body.decisions[0];
    assert.equal(decision.status, 'failover_recommended');
    assert.equal(decision.selectedSourceId, 'source-c');
    assert.deepEqual(body.selectionDependencies, [
      { sourceId: 'source-c', selectedAsPrimary: 0, selectedAsBackup: 1, groupsWithoutAlternative: 0 },
    ]);
    assert.deepEqual(body.selectionLossScenarios, [
      { unavailableSourceId: 'source-c', groupsWithoutAlternative: 0,
        replacements: [{ sourceId: 'source-b', redirectedGroups: 1, totalSelectedGroups: 1, deepestBackupPriorityIndex: 2 }],
        worstAdditionalLoss: { sourceId: 'source-b', additionalUnselectedGroups: 1, tiedSources: 1 },
        projectedSelectionCoverage: { unselectedGroups: 0, singleSourceGroups: 1, redundantGroups: 0 },
        projectedSelectionConcentration: { selectedGroups: 1, distinctSelectedSources: 1,
          largestSourceSharePercent: 100, herfindahlIndex: 10_000 } },
    ]);
    assert.deepEqual(body.selectionConcentration, {
      selectedGroups: 1, distinctSelectedSources: 1, largestSourceSharePercent: 100, herfindahlIndex: 10_000,
    });
    assert.equal(decision.eligibleBackupAlternativesAfterSelection, 1);
    assert.equal(decision.primary.consecutiveSuccessesToEligibility, 3);
    assert.equal(decision.primary.eligibilityRecoveryUnavailableReason, null);
    assert.equal(decision.backups.find((source: any) => source.sourceId === 'source-b').consecutiveSuccessesToEligibility, 0);
    assert.deepEqual(body.recoverySummary, { alreadyEligible: 2, oneSuccess: 0, multipleSuccesses: 2, failureRateZero: 0, counterLimit: 0 });
    assert.deepEqual(decision.cooldownEndProjection, { afterMs: 600_000, selectedBackupFresh: false, eligibleAlternatives: 1 });
  }
  assert.equal(view.queries.filter(query => query.includes('FROM subscriptions')).length, 2);
  assert.equal(view.changes(), before);
});

test('dedup finds same-name endpoint conflicts in a unique-fingerprint inventory without exposing the name', async context => {
  const view = fixture(context);
  view.sqlite.prepare('UPDATE nodes SET name=?,source=?').run('PRIVATE_SHARED_NAME', 'sub:source-a');
  const before = view.changes();
  const result = await view.call('/api/v1/nodes/dedup-plan-v2', 'admin');
  assert.equal(result.status, 200);
  const body = await result.json() as any;
  assert.deepEqual(body.groups, []);
  assert.deepEqual(body.counts.keeperConflictBalance, { missing: 0, minority: 0, tied: 0, majority: 0 });
  assert.equal(body.counts.groupsWithKeeperOnlyFields, 0);
  assert.equal(body.counts.groupsWithDuplicateOnlyFields, 0);
  assert.equal(body.counts.groupsWithComplementaryFields, 0);
  assert.equal(body.counts.conflictGroupsWithSharedNames, 1);
  assert.equal(body.counts.conflictGroupsWithCommonSources, 1);
  assert.equal(body.conflicts[0].commonSourceCount, 1);
  assert.equal(body.conflicts[0].maxIdentitiesPerSource, 2);
  assert.equal(body.conflicts[0].identitiesWithoutSource, 0);
  assert.equal(body.conflicts[0].identitiesWithExactlyOneSource, 2);
  assert.equal(body.conflicts[0].identitiesWithMultipleSources, 0);
  assert.deepEqual(body.conflicts[0].identityPairSourceOverlap, {
    possiblePairs: 1, overlappingPairs: 1, disjointPairs: 0, overlappingPairPercent: 100,
  });
  assert.equal(body.counts.conflictGroupsWithSameSourceNameCollisions, 1);
  assert.equal(body.conflicts[0].sharedNameCount, 1);
  assert.equal(body.conflicts[0].identitiesWithSharedNames, 2);
  assert.equal(body.conflicts[0].sameSourceNameCount, 1);
  assert.equal(body.conflicts[0].sourcesWithNameCollisions, 1);
  assert.deepEqual(body.conflicts[0].ids, ['node-jp', 'node-us']);
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE|source-a|private\.invalid|[a-f0-9]{64}/);
  assert.equal(view.changes(), before);
});

test('export template changes invalidate format cache and rollback survives restart without D1 writes', async context => {
  const view = fixture(context), before = view.changes();
  const original = await view.call('/api/export/yaml', 'admin');
  const originalConfig = parse(await original.text());
  assert.equal(originalConfig.proxies.length, 2);
  const initial = await (await view.call('/api/config/history', 'admin')).json() as any;
  assert.equal(initial.revision, 0);
  const policy = { version: 1, enabled: true, target: 'clash', includeCountries: ['US'], includeProtocols: ['trojan'], namePrefix: 'Template · ' };
  assert.equal((await view.call('/api/distribution/template', 'admin', { policy }, 'https://foreign.invalid')).status, 403);
  assert.equal((await view.call('/api/v1/distribution/template', 'admin', { policy })).status, 200);
  const rendered = await view.call('/api/export/yaml', 'admin');
  const config = parse(await rendered.text());
  assert.equal(config.proxies.length, 1);
  assert.equal(config.proxies[0].name, 'Template · node-us');
  assert.notEqual(rendered.headers.get('ETag'), original.headers.get('ETag'));
  const history = await (await view.call('/api/config/history', 'admin')).json() as any;
  assert.equal(history.revision, 1);
  assert.doesNotMatch(JSON.stringify(history), /namePrefix|PRIVATE|password|private\.invalid/);
  assert.equal((await view.call('/api/distribution/template', 'admin', { policy })).status, 200);
  await view.waitForAudit();
  assert.equal((await (await view.call('/api/config/history', 'admin')).json() as any).revision, 1);
  view.restart();
  assert.deepEqual((await (await view.call('/api/distribution/template', 'admin')).json() as any).policy, policy);
  assert.equal((await view.call('/api/config/rollback', 'admin', { targetRevision: 0, expectedRevision: 0 })).status, 400);
  assert.equal((await view.call('/api/config/rollback', 'admin', { targetRevision: 0, expectedRevision: 1 })).status, 200);
  view.restart();
  const restored = await view.call('/api/export/yaml', 'admin');
  assert.deepEqual(parse(await restored.text()), originalConfig);
  assert.equal(restored.headers.get('ETag'), original.headers.get('ETag'));
  assert.equal((await (await view.call('/api/config/history', 'admin')).json() as any).revision, 2);
  const audit = await (await view.call('/api/config/rollback/audit?limit=2', 'admin')).json() as any;
  assert.deepEqual(audit.entries.map((entry: any) => [entry.status, entry.reason ?? null, entry.resultingRevision]), [
    ['success', null, 2], ['rejected', 'stale_revision', null],
  ]);
  const auditFile = await view.call('/api/config/rollback/audit?format=jsonl', 'admin');
  assert.match(auditFile.headers.get('Content-Disposition')!, /subhub-config-rollback-audit\.ndjson/);
  assert.equal((await auditFile.text()).trim().split('\n').length, 2);
  assert.equal((await view.call('/api/distribution/template', 'admin', { policy: { ...policy, namePrefix: '\u0000' } })).status, 400);
  assert.equal((await view.call('/api/config/rollback', 'admin', { targetRevision: 0, expectedRevision: 2, secret: 'PRIVATE' })).status, 400);
  assert.equal(view.changes(), before);
});

test('cached previews follow each download template and smart group without filtering unrelated formats', async context => {
  const view = fixture(context);
  const preview = async (target: string) => {
    const response = await view.call('/api/preview?target=' + target, 'admin');
    assert.equal(response.status, 200);
    return await response.json() as any;
  };
  assert.equal((await preview('clash')).info.proxy_count, 2);
  assert.equal((await view.call('/api/distribution/groups', 'admin', {
    policy: { version: 1, enabled: true, dimension: 'country' },
  })).status, 200);
  for (const target of ['clash', 'singbox', 'base64']) {
    const policy = { version: 1, enabled: true, target, includeCountries: ['JP'], includeProtocols: [], namePrefix: '' };
    assert.equal((await view.call('/api/distribution/template', 'admin', { policy })).status, 200);
    const clash = await preview('clash'), singbox = await preview('singbox'), base64 = await preview('base64');
    const yaml = parse(await (await view.call('/api/export/yaml', 'admin')).text());
    const json = await (await view.call('/api/export/singbox', 'admin')).json() as any;
    const encoded = await (await view.call('/api/export/links?format=base64', 'admin')).text();
    assert.equal(clash.info.proxy_count, yaml.proxies.length);
    assert.deepEqual(clash.groups.map((group: any) => group.name), yaml['proxy-groups'].map((group: any) => group.name));
    assert.equal(singbox.info.proxy_count, json.outbounds.filter((item: any) => item.type === 'trojan').length);
    assert.deepEqual(singbox.groups.map((group: any) => group.name), json.outbounds
      .filter((item: any) => ['selector', 'urltest'].includes(item.type)).map((item: any) => item.tag));
    assert.equal(base64.info.proxy_count, Buffer.from(encoded, 'base64').toString('utf8').split('\n').filter(Boolean).length);
    for (const report of [clash, singbox, base64]) {
      assert.equal(report.info.proxy_count, report.target === target ? 1 : 2);
      assert.equal(report.info.excluded_count, report.target === target ? 1 : 0);
    }
  }
});

test('configuration rollback and its audit commit together and recover after storage failure', async context => {
  const view = fixture(context);
  const policy = { version: 1, enabled: true, target: 'clash', includeCountries: ['US'], includeProtocols: [], namePrefix: 'Changed · ' };
  assert.equal((await view.call('/api/distribution/template', 'admin', { policy })).status, 200);
  view.failRollbackAuditWrite();
  await assert.rejects(
    () => view.call('/api/config/rollback', 'admin', { targetRevision: 0, expectedRevision: 1 }),
    /ROLLBACK_AUDIT_UNAVAILABLE/,
  );

  view.restart();
  assert.equal((await (await view.call('/api/config/history', 'admin')).json() as any).revision, 1);
  assert.deepEqual((await (await view.call('/api/config/rollback/audit', 'admin')).json() as any).entries, []);
  assert.equal((await view.call('/api/config/rollback', 'admin', { targetRevision: 0, expectedRevision: 1 })).status, 200);
  view.restart();
  assert.equal((await (await view.call('/api/config/history', 'admin')).json() as any).revision, 2);
  const audit = await (await view.call('/api/config/rollback/audit', 'admin')).json() as any;
  assert.deepEqual(audit.entries.map((entry: any) => entry.status), ['success']);
});

test('summary-only compatibility matches each filtered format, omits node metadata and distinguishes inventory overflow', async context => {
  const view = fixture(context), before = view.changes();
  const policy = { version: 1, enabled: true, target: 'clash', includeCountries: ['US'], includeProtocols: [], namePrefix: '' };
  assert.equal((await view.call('/api/distribution/template', 'admin', { policy })).status, 200);
  const path = '/export/compatibility?limit=1';
  for (const account of [undefined, 'reader']) {
    assert.equal((await view.call('/api' + path + '&summary=1', account)).status, account ? 403 : 401);
  }
  const full = await (await view.call('/api' + path, 'admin')).json() as any;
  const assignment = await (await view.call('/api/export/compatibility?assignment=1&formatOrder=links,singbox,clash&limit=2', 'admin')).json() as any;
  assert.deepEqual(assignment.assignmentPlan.formats, ['links', 'singbox', 'clash']);
  const assignedCount = assignment.assignmentPlan.assignments.reduce((sum: number, item: any) => sum + item.nodeIds.length, 0);
  assert.ok(assignedCount + assignment.assignmentPlan.unassignedNodeIds.length <= 2);
  assert.equal(assignedCount, assignment.assignmentPlan.assignedNodes);
  assert.doesNotMatch(JSON.stringify(assignment.assignmentPlan), /private\.invalid|PRIVATE/);
  assert.equal((await view.call('/api/export/compatibility?assignment=1&formatOrder=links,links', 'admin')).status, 400);
  assert.equal((await view.call('/api/export/compatibility?formatOrder=links', 'admin')).status, 400);
  const summary = await (await view.call('/api/v1' + path + '&summary=1', 'admin')).json() as any;
  assert.equal(summary.summaryOnly, true);
  assert.equal(Object.hasOwn(summary, 'nodes'), false);
  assert.doesNotMatch(JSON.stringify(summary), /node-us|node-jp|PRIVATE|private\.invalid|preservedFields|droppedFields/);
  assert.deepEqual(summary.summary, full.summary);
  assert.deepEqual(summary.byFormat, full.byFormat);
  assert.deepEqual(summary.formatReadinessComparisons, full.formatReadinessComparisons);
  assert.deepEqual(summary.fallbackRecommendations, full.fallbackRecommendations);
  assert.equal(summary.formatReadinessComparisons.length, 10);
  assert.deepEqual(summary.formatReadinessComparisons[0], { from: 'clash', to: 'mihomo', bothReady: 1,
    fromOnlyReady: 0, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 });
  const defaultLimit = await (await view.call('/api/export/compatibility?summary=1', 'admin')).json() as any;
  assert.deepEqual(defaultLimit.formatReadinessComparisons[1], { from: 'clash', to: 'singbox', bothReady: 1,
    fromOnlyReady: 0, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 1 });
  assert.deepEqual(summary.summary, { lossless: 5, partial: 0, unsupported: 0 });
  assert.equal(summary.limits.truncated, true);
  assert.deepEqual(summary.byFormat.map((item: any) => [item.format, item.selectedNodes, item.evaluatedNodes, item.truncated]), [
    ['clash', 1, 1, false], ['mihomo', 1, 1, false], ['singbox', 2, 1, true], ['links', 2, 1, true], ['base64', 2, 1, true],
  ]);
  for (const item of summary.byFormat) {
    assert.equal(item.coverageBand, 'all_lossless');
    assert.equal(item.losslessPercent, 100);
    assert.equal(item.issueNodes, 0);
    assert.deepEqual(item.droppedFieldCategories, []);
  }
  const one = await (await view.call('/api' + path + '&summary=1&format=mihomo', 'admin')).json() as any;
  assert.deepEqual(one.byFormat, [summary.byFormat[1]]);
  assert.deepEqual(one.formatReadinessComparisons, []);
  assert.deepEqual(one.fallbackRecommendations, []);
  assert.deepEqual(one.summary, { lossless: 1, partial: 0, unsupported: 0 });
  assert.equal((await view.call('/api/distribution/template', 'admin', { policy: { ...policy, includeCountries: ['DE'] } })).status, 200);
  const empty = await (await view.call('/api' + path + '&summary=1&format=clash', 'admin')).json() as any;
  assert.equal(empty.byFormat[0].evaluatedNodes, 0);
  assert.equal(empty.byFormat[0].coverageBand, 'no_samples');
  assert.equal(empty.byFormat[0].losslessPercent, null);
  assert.equal(empty.byFormat[0].truncated, false);
  assert.deepEqual(empty.byFormat[0].codeCounts, []);
  for (const query of ['summary=0', 'summary=', 'summary=1&summary=1', 'summary=1&limit=1']) {
    assert.equal((await view.call('/api' + path + '&' + query, 'admin')).status, 400);
  }
  assert.equal(view.changes(), before);
});

test('compatibility issue view keeps sample totals and includes only affected node-format pairs', async context => {
  const view = fixture(context);
  const detail = { type: 'vless', server: 'endpoint.private.invalid', port: 443, uuid: 'PRIVATE_UUID',
    network: 'xhttp', 'xhttp-opts': { path: '/PRIVATE_PATH' } };
  view.sqlite.prepare('UPDATE nodes SET type=?,detail=? WHERE id=?').run(detail.type, JSON.stringify(detail), 'node-us');
  const before = view.changes();
  const path = '/export/compatibility';
  for (const account of [undefined, 'reader']) {
    assert.equal((await view.call('/api' + path + '?issues=1', account)).status, account ? 403 : 401);
  }
  const full = await (await view.call('/api' + path, 'admin')).json() as any;
  const issues = await (await view.call('/api/v1' + path + '?issues=1', 'admin')).json() as any;
  assert.equal(issues.issuesOnly, true);
  assert.deepEqual(issues.summary, full.summary);
  assert.deepEqual(issues.byFormat, full.byFormat);
  assert.deepEqual(issues.formatReadinessComparisons, full.formatReadinessComparisons);
  assert.deepEqual(issues.fallbackRecommendations, full.fallbackRecommendations);
  const singboxFallback = full.fallbackRecommendations.find((item: any) => item.format === 'singbox');
  assert.ok(singboxFallback);
  assert.equal(singboxFallback.alternatives.find((item: any) => item.format === 'links').recoveredNodes, 1);
  assert.doesNotMatch(JSON.stringify(full.fallbackRecommendations), /PRIVATE|private\.invalid|node-us/);
  assert.deepEqual(issues.formatReadinessComparisons[1], { from: 'clash', to: 'singbox', bothReady: 1,
    fromOnlyReady: 1, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 });
  assert.deepEqual(issues.limits, full.limits);
  assert.equal(issues.nodes.length, 1);
  assert.equal(issues.nodes[0].id, 'node-us');
  assert.deepEqual(issues.nodes[0].diagnostics.map((item: any) => item.format), ['singbox']);
  assert.deepEqual(issues.byFormat.map((item: any) => item.issueNodes), [0, 0, 1, 0, 0]);
  assert.equal(issues.byFormat[2].coverageBand, 'evenly_split');
  assert.deepEqual(issues.byFormat[2].singleBlockedIssueCounts, [{ code: 'TRANSPORT_UNSUPPORTED', count: 1 }]);
  assert.equal(issues.byFormat[2].multipleBlockedIssueNodes, 0);
  assert.deepEqual(issues.byFormat[2].blockedCauses, { credentialsOnly: 0, credentialsWithLoss: 0, unsupportedOnly: 1, both: 0 });
  assert.deepEqual(issues.byFormat[2].droppedFieldCategories, [
    { category: 'authentication', count: 1 }, { category: 'endpoint', count: 1 },
    { category: 'protocol', count: 1 }, { category: 'transport', count: 1 },
  ]);
  const summary = await (await view.call('/api' + path + '?summary=1', 'admin')).json() as any;
  assert.deepEqual(summary.formatReadinessComparisons, full.formatReadinessComparisons);
  assert.deepEqual(summary.byFormat, full.byFormat);
  assert.doesNotMatch(JSON.stringify(summary), /uuid|xhttp-opts|PRIVATE|node-us/);
  assert.doesNotMatch(JSON.stringify(issues), /node-jp|PRIVATE|private\.invalid/);
  const clean = await (await view.call('/api' + path + '?issues=1&format=links', 'admin')).json() as any;
  assert.deepEqual(clean.nodes, []);
  for (const query of ['issues=', 'issues=0', 'issues=1&issues=1', 'issues=1&summary=1']) {
    assert.equal((await view.call(`/api${path}?${query}`, 'admin')).status, 400);
  }
  assert.equal(view.changes(), before);
});

test('compatibility API includes persisted invalid endpoints in diagnostics and assignments', async context => {
  const view = fixture(context);
  const invalid = { type: 'ss', server: '', port: 0, cipher: 'aes-128-gcm', password: 'PRIVATE' };
  view.sqlite.prepare('UPDATE nodes SET type=?,detail=? WHERE id=?').run(invalid.type, JSON.stringify(invalid), 'node-us');
  const result = await (await view.call('/api/export/compatibility?format=clash&limit=10', 'admin')).json() as any;
  const report = result.byFormat[0];
  assert.equal(report.selectedNodes, 2);
  assert.equal(report.evaluatedNodes, 2);
  assert.equal(report.unsupported, 1);
  assert.equal(report.unsupportedPercent, 50);
  assert.ok(result.nodes.some((node: any) => node.id === 'node-us' && node.diagnostics[0].codes.includes('HOST_INVALID')));
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);

  const assignment = await (await view.call('/api/export/compatibility?assignment=1&formatOrder=links,clash&limit=10', 'admin')).json() as any;
  assert.ok(assignment.assignmentPlan.unassignedNodeIds.includes('node-us'));
});

test('an otherwise lossless node with missing credentials is included once per affected format', async context => {
  const view = fixture(context);
  const detail = { type: 'snell', server: 'endpoint.private.invalid', port: 443 };
  view.sqlite.prepare('UPDATE nodes SET type=?,detail=? WHERE id=?').run(detail.type, JSON.stringify(detail), 'node-us');
  const before = view.changes();
  const issues = await (await view.call('/api/export/compatibility?issues=1', 'admin')).json() as any;
  assert.equal(issues.nodes.length, 1);
  assert.deepEqual(issues.nodes[0].diagnostics.map((item: any) => item.status), ['lossless', 'lossless', 'unsupported', 'unsupported', 'unsupported']);
  assert.equal(issues.byFormat[0].coverageBand, 'all_lossless');
  const summary = await (await view.call('/api/v1/export/compatibility?summary=1', 'admin')).json() as any;
  assert.deepEqual(summary.byFormat, issues.byFormat);
  for (const item of issues.byFormat) {
    assert.equal(item.issueNodes, 1);
    assert.equal(item.missingCredentialNodes, 1);
    assert.deepEqual([item.readyNodes, item.degradedNodes, item.blockedNodes], [1, 0, 1]);
    const credentialOnly = item.format === 'clash' || item.format === 'mihomo';
    assert.equal(item.multipleMissingCredentialNodes, 0);
    assert.deepEqual(item.blockedCauses, { credentialsOnly: credentialOnly ? 1 : 0, credentialsWithLoss: 0,
      unsupportedOnly: 0, both: credentialOnly ? 0 : 1 });
    assert.deepEqual(item.singleBlockedIssueCounts, credentialOnly ? [{ code: 'AUTHENTICATION_FIELD_EMPTY', count: 1 }] : []);
    assert.equal(item.multipleBlockedIssueNodes, credentialOnly ? 0 : 1);
  }
  assert.equal(view.changes(), before);
});

test('audit page and export use the same filtered evidence across a coordinator restart', async context => {
  const view = fixture(context), before = view.changes();
  const policy = { version: 1, enabled: true, target: 'links', includeCountries: [], includeProtocols: [], namePrefix: '' };
  assert.equal((await view.call('/api/distribution/template', 'admin', { policy })).status, 200);
  const initial = await (await view.call('/api/audit', 'admin')).json() as any;
  assert.equal(initial.matchingEntries, 1);
  view.restart();
  const filters = new URLSearchParams({ since: initial.entries[0].at, outcome: 'success' });
  const page = await (await view.call(`/api/v1/audit?${filters}`, 'admin')).json() as any;
  const exported = await (await view.call(`/api/audit/export?${filters}`, 'admin')).json() as any;
  assert.equal(page.matchingEntries, 1);
  assert.equal(exported.count, page.matchingEntries);
  assert.deepEqual(exported.entries, page.entries);
  assert.deepEqual(exported.filters, page.filters);
  const afterExport = await (await view.call('/api/audit?limit=1', 'admin')).json() as any;
  assert.equal(afterExport.matchingEntries, 2);
  assert.equal(afterExport.entries[0].action, 'GET /api/audit/export');
  assert.equal(view.changes(), before);
});

test('recent activity bounds reproduce the retained sample after restart without including newer operations', async context => {
  const now = Date.parse('2026-12-13T12:00:00Z');
  context.mock.timers.enable({ apis: ['Date'], now });
  const view = fixture(context), before = view.changes();
  view.stored.set('audit-log', { version: 1, entries: [
    { id: 1, at: new Date(now).toISOString(), action: 'POST /api/restore', status: 503 },
    { id: 2, at: new Date(now - 86_400_001).toISOString(), action: 'POST /api/settings', status: 200 },
    { id: 3, at: new Date(now - 86_400_000).toISOString(), action: 'POST /api/settings', status: 403 },
  ] });
  view.restart();
  const page = await (await view.call('/api/audit?outcome=success', 'admin')).json() as any;
  assert.deepEqual(page.entries.map((entry: any) => entry.id), [2]);
  const recent = page.retention.recentActivity;
  const query = new URLSearchParams({ since: recent.since, until: recent.until });
  const preview = await (await view.call(`/api/audit?${query}&limit=1&before=3`, 'admin')).json() as any;
  assert.deepEqual(preview.entries.map((entry: any) => entry.id), [1]);
  assert.equal(preview.matchingEntries, 2);
  assert.deepEqual(preview.matchingSummary.byStatus, [{ status: 403, count: 1 }, { status: 503, count: 1 }]);
  assert.deepEqual(preview.matchingSummary.longestFailureRunByAction, [
    { action: 'POST /api/restore', count: 1, from: recent.until, through: recent.until },
  ]);
  assert.deepEqual(preview.matchingSummary.failureRunOutcomesByAction, [
    { action: 'POST /api/restore', followedBySuccess: 0, followedByRejection: 0,
      trailing: { count: 1, from: recent.until, through: recent.until } },
  ]);
  assert.deepEqual(preview.matchingSummary.byActionOutcome, [
    { action: 'POST /api/restore', success: 0, rejected: 0, failed: 1, total: 1 },
    { action: 'POST /api/settings', success: 0, rejected: 1, failed: 0, total: 1 },
  ]);
  context.mock.timers.tick(1);
  for (const prefix of ['/api', '/api/v1']) {
    view.restart();
    const exported = await (await view.call(`${prefix}/audit/export?${query}`, 'admin')).json() as any;
    assert.deepEqual(exported.entries.map((entry: any) => entry.id), [1, 3]);
    assert.equal(exported.count, recent.entries);
    assert.deepEqual(exported.summary, preview.matchingSummary);
    assert.deepEqual(exported.summary.byOutcome, recent.byOutcome);
    assert.deepEqual(exported.summary.byAction, recent.byAction);
  }
  assert.equal(view.changes(), before);
});

test('audit chain reports invalid when all retained audit events disappear', async context => {
  const view = fixture(context);
  view.restart();
  await view.call('/api/settings', 'admin', {});
  await view.waitForAudit();
  const chained = view.stored.get('audit-chain') as { entries: unknown[] };
  assert.ok(chained.entries.length > 0);
  view.stored.set('audit-log', { version: 1, sequence: 100, entries: [] });
  view.restart();
  const page = await (await view.call('/api/audit', 'admin')).json() as any;
  assert.equal(page.chainIntegrity, 'invalid');
});

test('audit chain rejects a shortened retained suffix while tolerating expired leading entries', async context => {
  const view = fixture(context);
  view.restart();
  await view.call('/api/settings', 'admin', {});
  await view.waitForAudit();
  await view.call('/api/settings', 'admin', {});
  await view.waitForAudit();
  const log = view.stored.get('audit-log') as { version: number; sequence: number; entries: unknown[] };
  assert.equal(log.entries.length, 2);
  view.stored.set('audit-log', { ...log, entries: log.entries.slice(0, -1) });
  view.restart();
  const verified = await (await view.call('/api/audit/chain/verify', 'admin')).json() as any;
  assert.equal(verified.integrity, 'invalid');
});

test('live audit verification retains and checks a large segmented chain beyond the displayed log window', async context => {
  const view = fixture(context);
  const count = 1031, at = new Date().toISOString();
  const chain: any[] = [];
  for (let id = 1; id <= count; id++) chain.push(await appendChainedAuditEntry(chain, {
    id, at, action: 'POST /api/settings', status: 200, actor: 'admin', outcome: 'success',
  }));
  const entries = chain.slice(-200).map(({ id, at: timestamp, action, status, actor, outcome }) => ({
    id, at: timestamp, action, status, actor, outcome,
  }));
  view.stored.set('audit-log', { version: 1, sequence: count, entries });
  view.stored.set('audit-chain', { anchor: AUDIT_CHAIN_GENESIS, entries: chain });
  view.stored.set('audit-chain-head', chain.at(-1).hash);
  view.stored.set('audit-chain-initialized', true);
  view.restart();
  const verified = await (await view.call('/api/audit/chain/verify', 'admin')).json() as any;
  assert.equal(verified.integrity, 'verified', JSON.stringify(verified));
  assert.equal(verified.chainEntries, count);
  const prefix = await (await view.call('/api/audit/chain/verify?fromId=1&throughId=64', 'admin')).json() as any;
  assert.equal(prefix.integrity, 'partial');
  assert.equal(prefix.rangeIntegrity, 'verified');
  assert.equal(prefix.globalHeadChecked, false);
  assert.deepEqual(prefix.range, { fromId: 1, throughId: 64, entries: 64 });
  assert.equal(prefix.verifiedPrefixEntries, 64);
  assert.equal(prefix.retainedMatches, true);
  const truncated = chain.slice(0, -1);
  view.stored.set('audit-chain', { anchor: AUDIT_CHAIN_GENESIS, entries: truncated });
  view.restart();
  const stillVerifiedPrefix = await (await view.call('/api/audit/chain/verify?fromId=1&throughId=64', 'admin')).json() as any;
  assert.equal(stillVerifiedPrefix.integrity, 'partial');
  assert.equal(stillVerifiedPrefix.rangeIntegrity, 'verified');
  assert.equal(stillVerifiedPrefix.globalHeadChecked, false);
  const invalid = await (await view.call('/api/audit/chain/verify', 'admin')).json() as any;
  assert.equal(invalid.integrity, 'invalid');
});

test('audit chain verification is admin-only, live and rejects parameters', async context => {
  const view = fixture(context);
  view.restart();
  await view.call('/api/settings', 'admin', {});
  await view.waitForAudit();
  const route = '/api/audit/chain/verify';
  assert.equal((await view.call(route)).status, 401);
  assert.equal((await view.call(route, 'reader')).status, 403);
  const verified = await (await view.call(route, 'admin')).json() as any;
  assert.equal(verified.integrity, 'verified');
  assert.ok(verified.chainEntries > 0);
  const storedChain = view.stored.get('audit-chain') as { entries: Array<{ id: number }> };
  const firstId = storedChain.entries[0].id;
  const range = await (await view.call(`${route}?fromId=${firstId}&throughId=${firstId}`, 'admin')).json() as any;
  assert.equal(range.rangeIntegrity, 'verified');
  assert.equal(range.globalHeadChecked, storedChain.entries.length === 1);
  assert.equal(range.integrity, storedChain.entries.length === 1 ? 'verified' : 'partial');
  assert.equal((await view.call(`${route}?fromId=${firstId}`, 'admin')).status, 400);
  assert.equal((await view.call(`${route}?throughId=${firstId}`, 'admin')).status, 400);
  assert.equal((await view.call(`${route}?fromId=0&throughId=${firstId}`, 'admin')).status, 400);
  assert.equal((await view.call(`${route}?fromId=${firstId}&throughId=${firstId}&fromId=${firstId}`, 'admin')).status, 400);
  assert.equal((await view.call(`${route}?fromId=${firstId + 1}&throughId=${firstId}`, 'admin')).status, 400);
  assert.equal((await view.call(`${route}?fromId=999999999&throughId=999999999`, 'admin')).status, 400);
  view.stored.set('audit-log', { version: 1, sequence: 100, entries: [] });
  view.restart();
  const invalid = await (await view.call(route, 'admin')).json() as any;
  assert.equal(invalid.integrity, 'invalid');
  assert.equal((await view.call(route + '?debug=1', 'admin')).status, 400);
});

test('operations observability tracks actual request latency and applies bounded capacity warning policy', async context => {
  const view = fixture(context);
  assert.equal((await view.call('/api/ops/observability')).status, 401);
  assert.equal((await view.call('/api/ops/observability', 'reader')).status, 403);
  assert.equal((await view.call('/api/ops/observability', 'admin', { policy: {
    slowMs: 100, warningPercent: 60, criticalPercent: 90,
  } })).status, 200);
  assert.equal((await view.call('/api/ops/observability?windowMinutes=0', 'admin')).status, 400);
  assert.equal((await view.call('/api/ops/observability?windowMinutes=1441', 'admin')).status, 400);
  assert.equal((await view.call('/api/ops/observability?windowMinutes=1&windowMinutes=1', 'admin')).status, 400);
  assert.equal((await view.call('/api/ops/observability', 'admin', { policy: null })).status, 400);
  await view.call('/sub/sk-PRIVATE_SUB_KEY?signature=PRIVATE_SIGNATURE');
  await view.call('/api/PRIVATE_ROUTE');
  const stored = view.stored.get('operation-observations') as any;
  assert.doesNotMatch(JSON.stringify(stored), /PRIVATE/);
  assert.deepEqual(stored.recent.slice(-2).map((row: any) => row.path), ['/sub/{token}', '/{unknown}']);
  assert.equal((await view.call('/api/settings', 'admin')).status, 200);
  view.restart();
  const report = await (await view.call('/api/ops/observability?windowMinutes=60', 'admin')).json() as any;
  assert.ok(report.window.observedRequests >= 4);
  assert.ok(report.totals.observedRequests >= report.window.observedRequests);
  assert.equal(report.capacity.policy.slowMs, 100);
  assert.ok(Array.isArray(report.window.slowSamples));
  assert.ok(report.window.slowSamples.every((sample: any) => !Object.hasOwn(sample, 'url') && !Object.hasOwn(sample, 'body')));
  assert.equal((await view.call('/api/ops/observability', 'admin', { policy: {
    slowMs: 10, warningPercent: 95, criticalPercent: 90,
  } })).status, 400);
  const audit = await (await view.call('/api/audit', 'admin')).json() as any;
  assert.ok(audit.entries.some((entry: any) => entry.action === 'POST /api/ops/observability'));
});

test('audit expiry cutoff retrieves the same evidence in JSON and NDJSON despite later export events', async context => {
  const now = Date.parse('2026-12-13T12:00:00Z');
  context.mock.timers.enable({ apis: ['Date'], now });
  const view = fixture(context), before = view.changes();
  const cutoff = new Date(now - 6 * 86_400_000).toISOString();
  view.stored.set('audit-log', { version: 1, entries: [
    { id: 1, at: cutoff, action: 'POST /api/settings', status: 403, detail: 'PRIVATE_DETAIL' },
    { id: 2, at: new Date(now).toISOString(), action: 'POST /api/settings', status: 200 },
  ] });
  view.restart();
  const page = await (await view.call('/api/audit?outcome=success', 'admin')).json() as any;
  assert.equal(page.matchingEntries, 1);
  assert.equal(page.retention.expiringThrough, cutoff);
  assert.deepEqual(page.retention.expiryByAction, [
    { action: 'POST /api/settings', retained: 2, expiringWithin24Hours: 1, nextExpiryAt: new Date(now + 86_400_000).toISOString() },
  ]);
  const query = new URLSearchParams({ until: page.retention.expiringThrough });
  const exported = await (await view.call(`/api/audit/export?${query}`, 'admin')).json() as any;
  await view.waitForAudit();
  assert.equal(exported.count, 1);
  assert.equal(exported.entries[0].id, 1);
  assert.deepEqual(exported.summary.byAction, page.retention.expiringByAction);
  assert.doesNotMatch(JSON.stringify(exported), /PRIVATE/);
  view.restart();
  const download = await view.call(`/api/v1/audit/export?format=ndjson&${query}`, 'admin');
  assert.equal(download.status, 200);
  await view.waitForAudit();
  const lines = (await download.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0].summary, exported.summary);
  assert.deepEqual(lines[1], { type: 'entry', ...exported.entries[0] });
  const after = await (await view.call(`/api/v1/audit?${query}`, 'admin')).json() as any;
  assert.deepEqual(after.entries, exported.entries);
  assert.deepEqual(after.matchingSummary, lines[0].summary);
  await view.waitForAudit();
  view.restart();
  const afterPersist = await (await view.call(`/api/v1/audit?${query}`, 'admin')).json() as any;
  assert.equal(afterPersist.retention.retainedEntries, 4);
  assert.equal(view.changes(), before);
});

test('score and report reuse a page of evidence while forecast and rate diagnostics use coordinator counters', async context => {
  const now = Date.parse('2026-12-13T12:00:00Z');
  context.mock.timers.enable({ apis: ['Date'], now });
  const view = fixture(context), before = view.changes();
  view.stored.set('sync-observations', { sources: { 'source-a': { attempts: 4, successes: 3, lastSyncAt: now - 1000,
    lastAttemptAt: now, lastError: { code: 'fetch_failed', at: now, message: 'PRIVATE' } } } });
  view.restart();
  const read = async (path: string) => {
    const response = await view.call(path, 'admin');
    assert.equal(response.status, 200, path);
    const body = await response.json() as any;
    assert.doesNotMatch(JSON.stringify(body), /PRIVATE|private\.invalid|[a-f0-9]{64}/);
    return body;
  };
  const scores = await read('/api/health/scores?days=7&limit=1');
  assert.equal(scores.snapshotSummary.noBaseline, 1);
  assert.equal(scores.nodes[0].snapshotHistory.priorSnapshots, 0);
  assert.equal(scores.nextCursor, 'node-jp');
  const filtered = await read('/api/v1/health/scores?minDrops=1&days=7&limit=1');
  assert.deepEqual(filtered.filter, { minDrops: 1, selectedNodes: 1, matchingNodes: 0 });
  assert.equal(filtered.nextCursor, scores.nextCursor);
  assert.deepEqual(filtered.snapshotSummary, scores.snapshotSummary);
  const report = await read('/api/v1/health/report?days=7&limit=1');
  assert.equal(report.nextCursor, scores.nextCursor);
  assert.equal(report.dailyCoverage.trailingEmptyDays, 7);
  assert.equal(report.dailyCoverage.allFailedDays, 0);
  assert.equal(report.statistics.perMeasuredNodeSuccessRatePercent.nodes, 0);
  assert.equal(report.statistics.perMeasuredNodeSuccessRatePercent.mean, null);
  assert.equal(report.completedPeriodComparison.complete, false);
  assert.equal(report.completedPeriodComparison.successRateDeltaPercentagePoints, null);
  const text = await view.call('/api/health/report?format=text&days=7&limit=1', 'admin');
  assert.equal(text.status, 200);
  const body = await text.text();
  assert.match(body, /Longest run of empty UTC days: 7 \(2026-12-07 through 2026-12-13\)/);
  assert.match(body, /Completed period change in percentage points=unknown \(missing sample days\)/);
  assert.doesNotMatch(body, /node-jp|PRIVATE|private\.invalid/);
  const forecast = await read('/api/v1/subs/forecast');
  assert.equal(forecast.summary.highRiskBelowHighFailureRate, 1);
  assert.equal(forecast.summary.highRiskClearedByOneSuccess, 1);
  assert.deepEqual(forecast.sources[0].nextAttemptRisk, { ifSuccess: 'low', ifFailure: 'high' });
  assert.equal(forecast.sources[0].consecutiveSuccessesToClearHighFailureRate, 0);
  assert.equal(forecast.sources[0].consecutiveSuccessesToClearElevatedFailureRate, 1);
  const limits = await read('/api/rate-limits');
  assert.equal(limits.ownerSlotWaitMs, 0);
  const heavy = limits.classes.find((item: any) => item.category === 'heavy');
  assert.equal(heavy.count, 2);
  assert.equal(heavy.globalPressure, 'normal');
  assert.equal(heavy.activeOwnerAdmission.allowed, 1);
  assert.deepEqual(heavy.newOwnerAdmission, { state: 'allowed', waitMs: 0 });
  assert.equal(heavy.blockedOwnerRecovery, null);
  assert.equal(view.queries.filter(query => query.includes('length(history)')).length, 1);
  assert.equal(view.queries.filter(query => query.includes('FROM subscriptions')).length, 1);
  assert.equal(view.changes(), before);
});

test('source prediction, dedup plans, export diagnostics and usage reports expose bounded data without credentials', async context => {
  const view = fixture(context), before = view.changes();
  for (const path of ['/api/v1/subs/quality', '/api/v1/nodes/dedup-preview', '/api/v1/nodes/dedup-plan-v2', '/api/v1/export/compatibility', '/api/v1/usage']) {
    const response = await view.call(path, 'admin');
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('X-Subhub-API-Version'), '1');
    const payload = await response.json() as any;
    assert.equal(payload.ok, true);
    if (path.endsWith('/nodes/dedup-plan-v2')) {
      assert.equal(payload.counts.fieldComplementarity.length, 6);
      assert.deepEqual(payload.counts.fieldComplementarity.map((item: any) => item.fillableKeeperGaps), [0, 0, 0, 0, 0, 0]);
    }
    if (path.endsWith('/export/compatibility')) {
      for (const format of payload.byFormat) {
        const partition = [...format.blockedIssueCounts, ...format.degradedIssueCounts]
          .sort((first: any, second: any) => first.code < second.code ? -1 : first.code > second.code ? 1 : 0);
        assert.deepEqual(partition, format.issueCounts);
      }
    }
    assert.doesNotMatch(JSON.stringify(payload), /PRIVATE|private\.invalid|session_version|fingerprint|endpointFingerprint/);
  }
  const preview = await (await view.call('/api/nodes/dedup-preview', 'admin')).json() as any;
  assert.equal(preview.counts.nodes, 2);
  assert.equal(preview.conflicts.length, 1);
  assert.deepEqual(preview.conflicts[0].ids, ['node-jp', 'node-us']);
  const dedupPlan = await (await view.call('/api/nodes/dedup-plan-v2', 'admin')).json() as any;
  assert.equal(dedupPlan.metrics.inventoryNodeCount, 2);
  assert.equal(dedupPlan.scope, 'complete_bounded_inventory_dedup_plan');
  assert.equal(dedupPlan.counts.groupsWithDuplicateOnlySources, 0);
  assert.equal(dedupPlan.counts.conflictGroupsWithSharedSources, 1);
  assert.deepEqual(dedupPlan.counts.keeperReasons,
    { field_completeness: 0, manual_priority: 0, pinned_priority: 0, configured_source_priority: 0, created_order: 0, stable_id: 0 });
  const compatibility = await (await view.call('/api/export/compatibility', 'admin')).json() as any;
  assert.equal(compatibility.nodes.length, 2);
  assert.deepEqual(compatibility.formats, ['clash', 'mihomo', 'singbox', 'links', 'base64']);
  assert.ok(compatibility.byFormat.every((format: any) => Array.isArray(format.issueCounts)));
  const diagnostics = compatibility.nodes.flatMap((node: any) => node.diagnostics);
  assert.ok(diagnostics.every((diagnostic: any) => Array.isArray(diagnostic.issues)));
  const issues = diagnostics.flatMap((diagnostic: any) => diagnostic.issues);
  assert.ok(issues.every((issue: any) => Object.keys(issue).sort().join(',') === 'code,fields' && Array.isArray(issue.fields)));
  assert.ok(issues.flatMap((issue: any) => issue.fields)
    .every((field: string) => /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(field)));
  const quality = await (await view.call('/api/subs/quality', 'admin')).json() as any;
  assert.deepEqual(quality.sources.map((source: any) => source.sourceId), ['source-a']);
  assert.equal(quality.sources[0].status, 'unknown');
  assert.equal(quality.sources[0].score, null);
  const usage = await (await view.call('/api/usage?days=30', 'admin')).json() as any;
  assert.equal(usage.scope, 'this_application_observed');
  assert.equal(usage.coverage.requests, 'coordinator_dispatched_only');
  assert.equal(usage.coverage.d1, 'metered_database_only');
  assert.equal(usage.coverage.requestedDays, 30);
  assert.ok(usage.days.length <= 30);
  assert.equal(usage.totals.rows_written, 0);
  for (const query of ['days=0', 'days=31', 'days=1&days=2', 'token=PRIVATE']) {
    assert.equal((await view.call('/api/usage?' + query, 'admin')).status, 400);
  }
  assert.equal(view.changes(), before);
});


test('phase 12 advisory APIs are authenticated, bounded and read-only', async context => {
  const view = fixture(context), before = view.changes();
  for (const path of ['/api/nodes/dedup-plan-v2', '/api/export/compatibility']) {
    const response = await view.call(path, 'admin');
    assert.equal(response.status, 200, path);
    const payload = await response.json() as any;
    assert.equal(payload.ok, true);
    assert.doesNotMatch(JSON.stringify(payload), /PRIVATE|private\.invalid|PRIVATE_PASSWORD|endpointFingerprint|fingerprint/);
  }
  const policy = { version: 1, enabled: true, groups: [{ id: 'primary', primarySourceId: 'source-a', backupSourceIds: [] }],
    minAttempts: 3, maxFailureRate: 0.5, maxStaleSeconds: 3600, cooldownSeconds: 300 };
  const failover = await view.call('/api/subs/failover/preview', 'admin', { policy });
  assert.equal(failover.status, 200);
  const report = await failover.json() as any;
  assert.equal(report.automaticSwitching, false);
  assert.equal(report.decisions[0].status, 'held');
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|private\.invalid|https?:\/\//);
  assert.equal((await view.call('/api/nodes/dedup-plan-v2?limit=501', 'admin')).status, 400);
  assert.equal((await view.call('/api/export/compatibility?format=surge', 'admin')).status, 400);
  assert.equal((await view.call('/api/subs/failover/preview', 'admin', { policy: { ...policy, secret: 'PRIVATE' } })).status, 400);
  assert.equal(view.changes(), before);
});
