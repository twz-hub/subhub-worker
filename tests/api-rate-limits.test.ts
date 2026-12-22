import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import { admitApiRequest, apiRateLimitClass, apiRateLimitView, API_RATE_LIMITS, API_RATE_OWNER_LIMIT, normalizeApiRateLimits } from '../src/api-rate-limits';
import { FINGERPRINT_VERSION } from '../src/parser';
import type { Env } from '../src/types';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return { url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch, preauthorizeApplicationRequest } = await import('../src/application');
const current = 1_800_000_000_000;
const owner = 'a'.repeat(64);

test('matrix classifies every composed route with a bounded default for future routes', () => {
  for (const module of ['api', 'auth', 'account-security', 'subscription-access', 'subscription-tools', 'health-analytics', 'user-portal']) {
    const source = readFileSync(new URL('../src/' + module + '.ts', import.meta.url), 'utf8');
    for (const match of source.matchAll(/^  '(GET|POST) (\/api\/[^']+)':/gm)) {
      const category = apiRateLimitClass(match[1], match[2]);
      assert.ok(category === 'external_auth' || Object.hasOwn(API_RATE_LIMITS, category));
    }
  }
  assert.equal(apiRateLimitClass('POST', '/api/login'), 'external_auth');
  assert.equal(apiRateLimitClass('POST', '/api/me/sessions/revoke'), 'recovery');
  assert.equal(apiRateLimitClass('GET', '/api/backups/recovery-drill/events'), 'recovery');
  assert.equal(apiRateLimitClass('GET', '/api/v1/backups/recovery-drill/events'), 'recovery');
  assert.equal(apiRateLimitClass('GET', '/api/backups'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/v1/backups'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/health/alerts/inbox/export'), 'recovery');
  assert.equal(apiRateLimitClass('GET', '/api/v1/health/alerts/inbox/export'), 'recovery');
  assert.equal(apiRateLimitClass('GET', '/api/subs/sync/staged/history/export'), 'recovery');
  assert.equal(apiRateLimitClass('GET', '/api/v1/subs/sync/staged/history/export'), 'recovery');
  assert.equal(apiRateLimitClass('GET', '/api/subs/sync/history/export'), 'recovery');
  assert.equal(apiRateLimitClass('GET', '/api/v1/subs/sync/history/export'), 'recovery');
  assert.equal(apiRateLimitClass('GET', '/api/health/alerts/inbox/audit'), 'recovery');
  assert.equal(apiRateLimitClass('GET', '/api/v1/health/alerts/inbox/audit/export'), 'recovery');
  assert.equal(apiRateLimitClass('GET', '/api/export/links'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/subs/sync/staged'), 'read');
  assert.equal(apiRateLimitClass('POST', '/api/subs/sync/staged'), 'heavy');
  assert.equal(apiRateLimitClass('POST', '/api/subs/sync/staged/cancel'), 'recovery');
  assert.equal(apiRateLimitClass('POST', '/api/subs/sync/circuit/repair'), 'recovery');
  assert.equal(apiRateLimitClass('POST', '/api/v1/subs/sync/circuit/repair'), 'recovery');
  assert.equal(apiRateLimitClass('POST', '/api/subscriptions/signed-link/revoke-token'), 'recovery');
  assert.equal(apiRateLimitClass('POST', '/api/v1/subscriptions/signed-link/revoke-token'), 'recovery');
  assert.equal(apiRateLimitClass('GET', '/api/my/subscription/check'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/v1/my/subscription/check'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/health/trends'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/v1/health/trends'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/audit/trends/profiles/compare'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/v1/audit/trends/profiles/compare'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/nodes/import/statistics'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/v1/nodes/import/statistics'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/health/alerts'), 'alert_match');
  assert.equal(apiRateLimitClass('GET', '/api/v1/health/alerts'), 'alert_match');
  assert.equal(apiRateLimitClass('POST', '/api/health/alerts/preview'), 'alert_match');
  assert.equal(apiRateLimitClass('POST', '/api/backups/refresh'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/backups/protections'), 'heavy');
  assert.equal(apiRateLimitClass('POST', '/api/v1/backups/protections'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/subscription-requests/history'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/v1/subscription-requests/history'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/backups/compare/evidence/attestation'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/backups/compare/evidence/attestation/keys'), 'heavy');
  assert.equal(apiRateLimitClass('POST', '/api/backups/compare/evidence/attestation/verify'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/v1/backups/compare/evidence/attestation'), 'heavy');
  assert.equal(apiRateLimitClass('GET', '/api/v1/backups/compare/evidence/attestation/keys'), 'heavy');
  assert.equal(apiRateLimitClass('POST', '/api/v1/backups/compare/evidence/attestation/verify'), 'heavy');
  for (const prefix of ['/api', '/api/v1']) {
    assert.equal(apiRateLimitClass('GET', `${prefix}/ops/consistency-audit`), 'heavy');
    for (const path of ['/backups/recovery-plan', '/alerts/dedup/preview', '/nodes/pool-fairness', '/backups/restore-preview',
      '/subs/sla/preview', '/subs/sync/preview']) {
      assert.equal(apiRateLimitClass('POST', prefix + path), 'heavy');
    }
  }
  assert.equal(apiRateLimitClass('POST', '/api/future'), 'write');
});

test('persisted owner/global budgets are isolated by class, bounded and reset by time', () => {
  let state = normalizeApiRateLimits(undefined, current);
  for (let index = 0; index < API_RATE_LIMITS.heavy.owner; index++) {
    const result = admitApiRequest(state, 'POST', '/api/subs/sync', owner, current);
    assert.equal(result.retrySeconds, 0);
    state = JSON.parse(JSON.stringify(result.state));
  }
  assert.equal(admitApiRequest(state, 'GET', '/api/backup', owner, current + 1000).retrySeconds, 59);
  assert.equal(admitApiRequest(state, 'POST', '/api/me/sessions/revoke', owner, current).retrySeconds, 0);
  assert.equal(admitApiRequest(state, 'POST', '/api/login', owner, current).retrySeconds, 0);
  assert.equal(admitApiRequest(state, 'POST', '/api/subs/sync', owner, current + 60_000).retrySeconds, 0);
  assert.equal(normalizeApiRateLimits(state, current - 1).owners.length, 0);
  let saturated = normalizeApiRateLimits(undefined, current);
  for (let index = 0; index < API_RATE_OWNER_LIMIT; index++) saturated = admitApiRequest(saturated, 'GET', '/api/nodes', index.toString(16).padStart(64, '0'), current).state;
  assert.equal(admitApiRequest(saturated, 'GET', '/api/nodes', owner, current).retrySeconds, 60);
  assert.equal(admitApiRequest(saturated, 'POST', '/api/me/sessions/revoke', owner, current).retrySeconds, 0);
  assert.equal(saturated.owners.length, API_RATE_OWNER_LIMIT);
  const fullyPopulated = { version: 1, global: {}, owners: Array.from({ length: API_RATE_OWNER_LIMIT }, (_, index) => ({
    key: index.toString(16).padStart(64, '0'), windows: Object.fromEntries(Object.keys(API_RATE_LIMITS).map(category => [category, { at: current, count: 1200 }])),
  })) };
  assert.ok(Buffer.byteLength(JSON.stringify(normalizeApiRateLimits(fullyPopulated, current))) < 128 * 1024);
  assert.doesNotMatch(JSON.stringify(saturated), /\/api\/|cookie|password|username/);
  let global = normalizeApiRateLimits(undefined, current);
  for (let index = 0; index < API_RATE_LIMITS.public_read.global; index++) global = admitApiRequest(global, 'GET', '/api/me', '', current).state;
  assert.equal(admitApiRequest(global, 'GET', '/api/me', '', current).retrySeconds, 60);
  assert.equal(admitApiRequest(global, 'POST', '/api/login', '', current).retrySeconds, 0);
});

test('anonymous protected external-auth routes use the write budget without changing public auth admission', () => {
  const paths = ['/api/me/password', '/api/users/password', '/api/users/create'];
  for (const path of paths) {
    const admitted = admitApiRequest(undefined, 'POST', path, '', current);
    assert.equal(admitted.retrySeconds, 0);
    assert.equal(admitted.state.global.write?.count, 1);
  }
  const login = admitApiRequest(undefined, 'POST', '/api/login', '', current);
  assert.equal(login.retrySeconds, 0);
  assert.equal(login.state.global.write, undefined);

  let state = normalizeApiRateLimits(undefined, current);
  for (let index = 0; index < API_RATE_LIMITS.write.global; index++) {
    state = admitApiRequest(state, 'POST', paths[index % paths.length], '', current).state;
  }
  assert.equal(admitApiRequest(state, 'POST', paths[0], '', current).retrySeconds, 60);
});

test('protected external-auth routes also consume the owner write budget', () => {
  const first = admitApiRequest(undefined, 'POST', '/api/users/create', owner, current);
  assert.equal(first.retrySeconds, 0);
  assert.equal(first.state.global.write?.count, 1);
  assert.equal(first.state.owners[0].windows.write?.count, 1);
});

test('staged history export aliases share the fixed per-owner and global recovery quotas', () => {
  const path = '/api/subs/sync/staged/history/export';
  let ownerState = normalizeApiRateLimits(undefined, current);
  for (let index = 0; index < API_RATE_LIMITS.recovery.owner; index++) {
    const alias = index % 2 ? path : path.replace('/api/', '/api/v1/');
    const admitted = admitApiRequest(ownerState, 'GET', alias, owner, current);
    assert.equal(admitted.retrySeconds, 0);
    ownerState = admitted.state;
  }
  const ownerDenied = admitApiRequest(ownerState, 'GET', path, owner, current);
  assert.equal(ownerDenied.retrySeconds, 60);
  assert.equal(ownerDenied.state.global.recovery?.count, API_RATE_LIMITS.recovery.owner);
  assert.equal(ownerDenied.state.owners.find(item => item.key === owner)?.windows.recovery?.count,
    API_RATE_LIMITS.recovery.owner);

  let globalState = normalizeApiRateLimits(undefined, current);
  for (let index = 0; index < API_RATE_LIMITS.recovery.global; index++) {
    const account = index.toString(16).padStart(64, '0');
    const admitted = admitApiRequest(globalState, 'GET', path, account, current);
    assert.equal(admitted.retrySeconds, 0);
    globalState = admitted.state;
  }
  const globalDenied = admitApiRequest(globalState, 'GET', path.replace('/api/', '/api/v1/'), owner, current);
  assert.equal(globalDenied.retrySeconds, 60);
  assert.equal(globalDenied.state.global.recovery?.count, API_RATE_LIMITS.recovery.global);
});

test('live subscription matching has a dedicated conservative persisted per-account and global budget', () => {
  let state = normalizeApiRateLimits(undefined, current);
  for (let count = 0; count < API_RATE_LIMITS.alert_match.owner; count++) {
    state = admitApiRequest(state, 'GET', '/api/health/alerts', owner, current).state;
  }
  const limited = admitApiRequest(state, 'GET', '/api/v1/health/alerts', owner, current + 1000);
  assert.equal(limited.retrySeconds, 59);
  assert.equal(limited.state.owners[0].windows.alert_match?.count, API_RATE_LIMITS.alert_match.owner);
  assert.equal(admitApiRequest(limited.state, 'GET', '/api/health/trends', owner, current + 1000).retrySeconds, 0);
  let anonymous = normalizeApiRateLimits(undefined, current);
  for (let count = 0; count < API_RATE_LIMITS.alert_match.global; count++) {
    anonymous = admitApiRequest(anonymous, 'GET', '/api/health/alerts', '', current).state;
  }
  assert.equal(admitApiRequest(anonymous, 'GET', '/api/health/alerts', '', current + 1000).retrySeconds, 59);
  const report = apiRateLimitView(state, current + 1000).classes.find(item => item.category === 'alert_match');
  assert.deepEqual({ limit: report?.limit, perOwnerLimit: report?.perOwnerLimit, count: report?.count },
    { limit: 120, perOwnerLimit: 12, count: 12 });
});

test('rate limit view explains fixed fairness eligibility thresholds without owner data', () => {
  const classes = apiRateLimitView(undefined, current).classes;
  const read = classes.find(entry => entry.category === 'read');
  const heavy = classes.find(entry => entry.category === 'heavy');
  const publicRead = classes.find(entry => entry.category === 'public_read');
  assert.deepEqual({ reserved: read?.fairnessReserved, starts: read?.fairnessStartsAtGlobalCount, owner: read?.fairnessPerOwnerThreshold },
    { reserved: 120, starts: 1080, owner: 120 });
  assert.deepEqual({ reserved: heavy?.fairnessReserved, starts: heavy?.fairnessStartsAtGlobalCount, owner: heavy?.fairnessPerOwnerThreshold },
    { reserved: 20, starts: 80, owner: 10 });
  assert.deepEqual({ reserved: publicRead?.fairnessReserved, starts: publicRead?.fairnessStartsAtGlobalCount, owner: publicRead?.fairnessPerOwnerThreshold },
    { reserved: 0, starts: null, owner: null });
  assert.doesNotMatch(JSON.stringify(classes), /owner hash|[a-f0-9]{64}/);
});

test('rate limit view exposes the fixed window start and expiry without exposing owner windows', () => {
  const state = { version: 1, global: { heavy: { at: current - 12_000, count: 7 } },
    owners: [{ key: owner, windows: { heavy: { at: current - 5_000, count: 2 } } }] };
  const heavy = apiRateLimitView(state, current).classes.find(entry => entry.category === 'heavy');
  assert.equal(heavy?.windowStartedAt, current - 12_000);
  assert.equal(heavy?.resetAt, current + 48_000);
  assert.equal(apiRateLimitView(undefined, current).classes.find(entry => entry.category === 'heavy')?.windowStartedAt, null);
  assert.doesNotMatch(JSON.stringify(heavy), new RegExp(owner));
});

test('rate limit view summarizes remaining bounded owner-registry slots without exposing keys', () => {
  const empty = apiRateLimitView(undefined, current);
  assert.equal(empty.ownerSlotsRemaining, API_RATE_OWNER_LIMIT);
  const state = { version: 1, global: {}, owners: Array.from({ length: API_RATE_OWNER_LIMIT }, (_, index) => ({
    key: index.toString(16).padStart(64, '0'), windows: { read: { at: current, count: 1 } },
  })) };
  const full = apiRateLimitView(state, current);
  assert.equal(full.activeOwners, API_RATE_OWNER_LIMIT);
  assert.equal(full.ownerSlotsRemaining, 0);
  assert.doesNotMatch(JSON.stringify(full), /[a-f0-9]{64}/);
});

test('rate limit view reports rounded global-window utilization without owner activity', () => {
  const state = { version: 1, global: { heavy: { at: current, count: 1 } },
    owners: [{ key: owner, windows: { heavy: { at: current, count: 19 } } }] };
  const view = apiRateLimitView(state, current);
  const heavy = view.classes.find(entry => entry.category === 'heavy');
  assert.equal(heavy?.utilizationPercent, 1);
  assert.equal(apiRateLimitView(undefined, current).classes.find(entry => entry.category === 'heavy')?.utilizationPercent, 0);
  assert.doesNotMatch(JSON.stringify(view), new RegExp(owner));
});

test('rate limit view counts owners currently subject to the fairness reserve without exposing identities', () => {
  const state = { version: 1, global: { heavy: { at: current, count: 80 } }, owners: [
    { key: 'a'.repeat(64), windows: { heavy: { at: current, count: 10 } } },
    { key: 'b'.repeat(64), windows: { heavy: { at: current, count: 19 } } },
    { key: 'c'.repeat(64), windows: { heavy: { at: current, count: 20 } } },
    { key: 'd'.repeat(64), windows: { heavy: { at: current, count: 9 } } },
  ] };
  const view = apiRateLimitView(state, current);
  assert.equal(view.classes.find(entry => entry.category === 'heavy')?.fairnessGatedOwners, 2);
  assert.equal(view.classes.find(entry => entry.category === 'write')?.fairnessGatedOwners, 0);
  assert.equal(apiRateLimitView({ ...state, global: { heavy: { at: current, count: 79 } } }, current)
    .classes.find(entry => entry.category === 'heavy')?.fairnessGatedOwners, 0);
  assert.doesNotMatch(JSON.stringify(view), /[a-d]{64}/);
});

test('rate limit view counts owners at their class caps without disclosing per-owner activity', () => {
  const state = { version: 1, global: {}, owners: [
    { key: 'e'.repeat(64), windows: { heavy: { at: current, count: API_RATE_LIMITS.heavy.owner } } },
    { key: 'f'.repeat(64), windows: { heavy: { at: current, count: API_RATE_LIMITS.heavy.owner - 1 } } },
    { key: '1'.repeat(64), windows: { read: { at: current, count: API_RATE_LIMITS.read.owner } } },
  ] };
  const view = apiRateLimitView(state, current);
  assert.equal(view.classes.find(entry => entry.category === 'heavy')?.ownerCappedOwners, 1);
  assert.equal(view.classes.find(entry => entry.category === 'read')?.ownerCappedOwners, 1);
  assert.equal(view.classes.find(entry => entry.category === 'write')?.ownerCappedOwners, 0);
  assert.doesNotMatch(JSON.stringify(view), /[a-f0-9]{64}/);
});

test('rate limit view reports peak owner utilization without exposing identities or counts', () => {
  const state = { version: 1, global: {}, owners: [
    { key: 'a'.repeat(64), windows: { heavy: { at: current, count: 9 } } },
    { key: 'b'.repeat(64), windows: { heavy: { at: current, count: 19 } } },
    { key: 'c'.repeat(64), windows: { heavy: { at: current, count: 0 } } },
  ] };
  const view = apiRateLimitView(state, current);
  assert.equal(view.classes.find(entry => entry.category === 'heavy')?.activeOwners, 2);
  assert.equal(view.classes.find(entry => entry.category === 'write')?.activeOwners, 0);
  assert.equal(apiRateLimitView(undefined, current).classes.find(entry => entry.category === 'heavy')?.activeOwners, 0);
  assert.equal(view.classes.find(entry => entry.category === 'heavy')?.maxOwnerUtilizationPercent, 95);
  assert.equal(view.classes.find(entry => entry.category === 'write')?.maxOwnerUtilizationPercent, null);
  assert.equal(apiRateLimitView(undefined, current).classes.find(entry => entry.category === 'heavy')?.maxOwnerUtilizationPercent, null);
  assert.doesNotMatch(JSON.stringify(view), /[a-f0-9]{64}/);
});

test('rate limit view counts owners active in multiple classes without exposing identities', () => {
  const state = { version: 1, global: {}, owners: [
    { key: 'a'.repeat(64), windows: { read: { at: current, count: 1 }, heavy: { at: current, count: 1 } } },
    { key: 'b'.repeat(64), windows: { write: { at: current, count: 2 }, recovery: { at: current, count: 1 } } },
    { key: 'c'.repeat(64), windows: { read: { at: current, count: 3 } } },
  ] };
  const view = apiRateLimitView(state, current);
  assert.equal(view.ownersWithMultipleActiveClasses, 2);
  assert.doesNotMatch(JSON.stringify(view), /[a-f0-9]{64}|ownerKey/);
});

test('rate limit view counts owners capped in any class once across categories', () => {
  const state = { version: 1, global: {}, owners: [
    { key: 'a'.repeat(64), windows: { read: { at: current, count: API_RATE_LIMITS.read.owner }, heavy: { at: current, count: API_RATE_LIMITS.heavy.owner } } },
    { key: 'b'.repeat(64), windows: { write: { at: current, count: API_RATE_LIMITS.write.owner - 1 } } },
    { key: 'c'.repeat(64), windows: { recovery: { at: current, count: API_RATE_LIMITS.recovery.owner } } },
  ] };
  const view = apiRateLimitView(state, current);
  assert.equal(view.ownersCappedInAnyClass, 2);
  assert.equal(apiRateLimitView(undefined, current).ownersCappedInAnyClass, 0);
  assert.doesNotMatch(JSON.stringify(view), /[a-f0-9]{64}|ownerKey/);
});

test('rate limit view counts owners at the per-class halfway threshold without identities', () => {
  const state = { version: 1, global: {}, owners: [
    { key: 'a'.repeat(64), windows: { heavy: { at: current, count: 10 } } },
    { key: 'b'.repeat(64), windows: { heavy: { at: current, count: 9 } } },
    { key: 'c'.repeat(64), windows: { read: { at: current, count: 120 } } },
  ] };
  const view = apiRateLimitView(state, current);
  assert.equal(view.classes.find(entry => entry.category === 'heavy')?.ownersAtHalfLimit, 1);
  assert.equal(view.classes.find(entry => entry.category === 'read')?.ownersAtHalfLimit, 1);
  assert.equal(view.classes.find(entry => entry.category === 'write')?.ownersAtHalfLimit, 0);
  assert.doesNotMatch(JSON.stringify(view), /[a-f0-9]{64}|ownerKey/);
});

test('rate limit view counts owners at three quarters of class capacity without identities', () => {
  const state = { version: 1, global: {}, owners: [
    { key: 'a'.repeat(64), windows: { heavy: { at: current, count: 15 } } },
    { key: 'b'.repeat(64), windows: { heavy: { at: current, count: 14 } } },
    { key: 'c'.repeat(64), windows: { read: { at: current, count: 180 } } },
  ] };
  const view = apiRateLimitView(state, current);
  assert.equal(view.classes.find(entry => entry.category === 'heavy')?.ownersAtThreeQuarterLimit, 1);
  assert.equal(view.classes.find(entry => entry.category === 'read')?.ownersAtThreeQuarterLimit, 1);
  assert.equal(view.classes.find(entry => entry.category === 'write')?.ownersAtThreeQuarterLimit, 0);
  assert.doesNotMatch(JSON.stringify(view), /[a-f0-9]{64}|ownerKey/);
});

test('rate limit view aggregates remaining requests for active owners only', () => {
  const state = { version: 1, global: {}, owners: [
    { key: 'a'.repeat(64), windows: { heavy: { at: current, count: 2 }, read: { at: current, count: 4 } } },
    { key: 'b'.repeat(64), windows: { heavy: { at: current, count: 19 } } },
    { key: 'c'.repeat(64), windows: { heavy: { at: current, count: API_RATE_LIMITS.heavy.owner } } },
    { key: 'd'.repeat(64), windows: { heavy: { at: current, count: 1200 } } },
    { key: 'e'.repeat(64), windows: { write: { at: current, count: 5 } } },
  ] };
  const view = apiRateLimitView(state, current);
  assert.equal(view.classes.find(entry => entry.category === 'heavy')?.ownerRemainingRequests, 19);
  assert.equal(view.classes.find(entry => entry.category === 'read')?.ownerRemainingRequests, API_RATE_LIMITS.read.owner - 4);
  assert.equal(view.classes.find(entry => entry.category === 'write')?.ownerRemainingRequests, API_RATE_LIMITS.write.owner - 5);
  assert.equal(apiRateLimitView(undefined, current).classes.find(entry => entry.category === 'heavy')?.ownerRemainingRequests, 0);
  assert.doesNotMatch(JSON.stringify(view), /[a-f0-9]{64}|ownerKey/);
});

function fixture(denied = false) {
  let admissions = 0, identityReads = 0;
  const secret = 'synthetic-api-rate-secret-at-least-32-characters';
  const env = { SESSION_SECRET: secret, CLOUD: { admitApiRequest(method: string, path: string, account: string) {
    admissions++;
    assert.equal(method, 'GET'); assert.equal(path, '/api/me/sessions'); assert.match(account, /^[a-f0-9]{64}$/);
    return denied ? 17 : 0;
  }, deviceSessions: async () => [] }, DB: { prepare(sql: string) { return { bind() { return this; }, async first() {
    if (sql.startsWith('SELECT id,username,role,session_version FROM users')) return { id: 'private-owner', username: 'private-user', role: 'user', session_version: 'v1' };
    if (sql === 'SELECT value FROM settings WHERE key=?') { identityReads++; return { value: JSON.stringify(FINGERPRINT_VERSION) }; }
    throw new Error('UNEXPECTED_DATABASE_QUERY');
  } }; } } } as unknown as Env;
  const payload = Buffer.from(JSON.stringify({ id: 'private-owner', version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
  const cookie = '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex');
  const request = () => new Request('https://panel.invalid/api/me/sessions', { headers: { Cookie: cookie } });
  return { env, request, admissions: () => admissions, identityReads: () => identityReads };
}

test('preauthorization and dispatch charge once but independent requests cannot bypass limits', async () => {
  const view = fixture(), request = view.request();
  assert.equal(await preauthorizeApplicationRequest(request, view.env), null);
  assert.equal((await applicationFetch(request, view.env)).status, 200);
  assert.equal(view.admissions(), 1);
  assert.equal((await applicationFetch(view.request(), view.env)).status, 200);
  assert.equal(view.admissions(), 2);
});

test('denied admission occurs before identity reads and returns retry without identifying fields', async () => {
  const view = fixture(true), response = await applicationFetch(view.request(), view.env);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('Retry-After'), '17');
  assert.equal(view.identityReads(), 0);
  assert.doesNotMatch(await response.text(), /private|cookie|[a-f0-9]{64}/);
});
