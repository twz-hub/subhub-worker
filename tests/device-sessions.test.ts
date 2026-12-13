import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import { authRoutes, authorize, getSession } from '../src/auth';
import { checkSession, deviceCategory, listSessions, normalizeDeviceSessions, registerSession, revokeSession, type DeviceSession } from '../src/device-sessions';
import type { Context, Env } from '../src/types';
import { sha256 } from '../src/util';
import { accountSecurityRoutes } from '../src/account-security';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true };
    if (specifier === 'cloudflare:sockets') return { url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');

const current = 1_800_000_000_000;
function entry(index = 1, userId = 'owner'): DeviceSession {
  return { sid: index.toString(16).padStart(32, '0'), userId, version: 'version', device: 'desktop',
    createdAt: current, lastSeenAt: current, expiresAt: current + 7 * 86400_000 };
}

test('device registry bounds ownership, expiration, version rotation and sparse touches', () => {
  const state: DeviceSession[] = [];
  for (let index = 1; index <= 20; index++) assert.equal(registerSession(state, entry(index), current), true);
  assert.equal(registerSession(state, entry(21), current), false);
  assert.equal(registerSession(state, entry(1), current), false);
  assert.equal(checkSession(state, 'other', 'version', entry().sid, current), false);
  assert.equal(checkSession(state, 'owner', 'wrong', entry().sid, current), false);
  assert.equal(checkSession(state, 'owner', 'version', entry().sid, current + 1000), true);
  assert.equal(state[0].lastSeenAt, current);
  assert.equal(checkSession(state, 'owner', 'version', entry().sid, current + 900_000), true);
  assert.equal(state[0].lastSeenAt, current + 900_000);
  assert.equal(revokeSession(state, 'other', 'version', entry().sid), false);
  assert.equal(revokeSession(state, 'owner', 'version', entry().sid), true);
  assert.equal(checkSession(state, 'owner', 'version', entry().sid, current + 900_001), false);
  assert.equal(registerSession(state, { ...entry(21), version: 'new' }, current + 900_001), true);
  assert.equal(listSessions(state, 'owner', 'version', undefined, current + 900_001).length, 0);
  assert.equal(normalizeDeviceSessions(state, current + 7 * 86400_000).length, 0);
});

test('registry normalizes untrusted state and strips identifying metadata', () => {
  const input = { ...entry(), ip: 'secret-ip', userAgent: 'private-agent', cookie: 'secret-cookie' };
  assert.deepEqual(normalizeDeviceSessions([null, input, input, { ...entry(2), expiresAt: Infinity }], current), [entry()]);
  const report = listSessions([input, entry(2, 'other')], 'owner', 'version', entry().sid, current);
  assert.equal(report[0].current, true);
  assert.doesNotMatch(JSON.stringify(report), /secret|private|userId|version/);
  assert.equal(deviceCategory('Mozilla iPad'), 'tablet');
  assert.equal(deviceCategory('Mozilla Android Mobile'), 'mobile');
  assert.equal(deviceCategory('Mozilla X11 Linux'), 'desktop');
  assert.equal(deviceCategory(null), 'unknown');
});

test('global session capacity fails closed without evicting live devices', () => {
  const state = Array.from({ length: 2000 }, (_, index) => entry(index + 1, `owner-${index}`));
  assert.equal(registerSession(state, entry(2001, 'new-owner'), current), false);
  assert.equal(state.length, 2000);
  assert.equal(checkSession(state, 'owner-0', 'version', entry().sid, current), true);
  assert.equal(registerSession(state, { ...entry(2001, 'new-owner'), expiresAt: current + 7 * 86400_000 + 1 }, current), false);
});

class MemoryD1 {
  sqlite = new DatabaseSync(':memory:');
  writes = 0;
  constructor() { this.sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8')); }
  prepare(sql: string) {
    const database = this;
    return {
      sql, args: [] as any[],
      bind(...args: any[]) { this.args = args; return this; },
      async first() { if (/^INSERT|^UPDATE/.test(sql)) database.writes++; return database.sqlite.prepare(sql).get(...this.args) ?? null; },
      async all() { return { results: database.sqlite.prepare(sql).all(...this.args), meta: { changes: 0 } }; },
      async run() { database.writes++; return { meta: { changes: Number(database.sqlite.prepare(sql).run(...this.args).changes) } }; },
    };
  }
  async batch(statements: Array<{ sql: string; args: any[] }>) {
    return statements.map(statement => {
      const write = /^UPDATE|^INSERT|^DELETE/.test(statement.sql);
      if (write) this.writes++;
      return { results: this.sqlite.prepare(statement.sql).all(...statement.args), meta: { changes: write ? 1 : 0 } };
    });
  }
}

test('real login cookies support owner-only device listing/revocation with zero D1 writes on access', async context => {
  const database = new MemoryD1();
  context.after(() => database.sqlite.close());
  database.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('owner', 'reader', await sha256('valid-device-password'), 'user', '', 'version');
  const sessions: DeviceSession[] = [];
  const cloud = {
    registerDeviceSession: async (value: DeviceSession) => registerSession(sessions, value),
    checkDeviceSession: async (userId: string, version: string, sid: string) => checkSession(sessions, userId, version, sid),
    deviceSessions: async (userId: string, version: string, sid?: string) => listSessions(sessions, userId, version, sid),
    revokeDeviceSession: async (userId: string, version: string, sid: string) => revokeSession(sessions, userId, version, sid),
  };
  const env = { DB: database, SESSION_SECRET: 'synthetic-device-session-secret-32-characters', CLOUD: cloud } as unknown as Env;
  function request(method: string, path: string, data: Record<string, unknown> = {}, cookie = ''): Context {
    const url = new URL(path, 'https://panel.invalid');
    return { env, url, data, request: new Request(url, { method, headers: { Cookie: cookie, 'User-Agent': 'private-device Windows' } }) };
  }
  const login = await authRoutes['POST /api/login'](request('POST', '/api/login', { username: 'reader', password: 'valid-device-password' }));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('Set-Cookie')!.split(';')[0];
  assert.equal(sessions.length, 1);
  const writes = database.writes;
  const list = request('GET', '/api/me/sessions', {}, cookie);
  assert.equal(await authorize(list), null);
  const body = await (await authRoutes['GET /api/me/sessions'](list)).json() as any;
  assert.equal(body.sessions[0].current, true);
  assert.equal(body.currentSessionManaged, true);
  assert.doesNotMatch(JSON.stringify(body), /private-device|owner|version/);
  assert.equal(database.writes, writes);
  assert.equal((await authRoutes['GET /api/me/sessions'](request('GET', '/api/me/sessions'))).status, 401);
  const malformed = request('POST', '/api/me/sessions/revoke', { id: {} }, cookie);
  assert.equal(await authorize(malformed), null);
  assert.equal((await authRoutes['POST /api/me/sessions/revoke'](malformed)).status, 400);
  const revoke = request('POST', '/api/me/sessions/revoke', { id: body.sessions[0].id }, cookie);
  assert.equal(await authorize(revoke), null);
  const revoked = await authRoutes['POST /api/me/sessions/revoke'](revoke);
  assert.equal(revoked.status, 200);
  assert.match(revoked.headers.get('Set-Cookie')!, /Max-Age=0/);
  assert.equal(await getSession(request('GET', '/api/me', {}, cookie)), null);
  assert.equal(database.writes, writes);
  env.CLOUD = undefined;
  assert.equal(await getSession(request('GET', '/api/me', {}, cookie)), null);
  const legacy = await authRoutes['POST /api/login'](request('POST', '/api/login', { username: 'reader', password: 'valid-device-password' }));
  const legacyCookie = legacy.headers.get('Set-Cookie')!.split(';')[0];
  assert.equal((await getSession(request('GET', '/api/me', {}, legacyCookie)))?.sid, undefined);
  assert.equal((await getSession(request('GET', '/api/me', {}, legacyCookie)))?.id, 'owner');
});

test('DO persists managed devices across restart, scopes revocation and keeps legacy global revoke authoritative', async context => {
  const database = new MemoryD1();
  context.after(() => database.sqlite.close());
  for (const name of ['owner', 'other']) database.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run(name, name, await sha256('valid-device-password'), 'user', '', 'version');
  const stored = new Map<string, unknown>();
  let alarm: number | null = null;
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[] | string) => Array.isArray(keys)
      ? new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))]))
      : structuredClone(stored.get(keys)),
    put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const secret = 'synthetic-device-session-secret-32-characters';
  const env = { DB: database, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  let coordinator = new SubHubCoordinator(state, env);
  const request = (path: string, cookie = '', body?: unknown) => new Request('https://panel.invalid' + path, {
    method: body ? 'POST' : 'GET', headers: { Origin: 'https://panel.invalid', Cookie: cookie, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  async function login(username: string) {
    const response = await coordinator.fetch(request('/api/login', '', { username, password: 'valid-device-password' }));
    assert.equal(response.status, 200);
    return response.headers.get('Set-Cookie')!.split(';')[0];
  }
  const owner = await login('owner'), other = await login('other');
  assert.ok(stored.has('device-sessions'));
  coordinator = new SubHubCoordinator(state, env);
  const list = await (await coordinator.fetch(request('/api/me/sessions', owner))).json() as any;
  assert.equal(list.sessions.length, 1);
  const sid = list.sessions[0].id, writes = database.writes;
  const foreign = await coordinator.fetch(request('/api/me/sessions/revoke', other, { id: sid }));
  assert.equal(foreign.status, 404);
  const revoke = await coordinator.fetch(request('/api/me/sessions/revoke', owner, { id: sid }));
  assert.equal(revoke.status, 200);
  coordinator = new SubHubCoordinator(state, env);
  assert.equal((await coordinator.fetch(request('/api/me', owner))).status, 401);
  assert.equal((await coordinator.fetch(request('/api/me', other))).status, 200);
  assert.equal(database.writes, writes);
  const payload = Buffer.from(JSON.stringify({ id: 'other', version: 'version', exp: Date.now() + 60_000 })).toString('base64url');
  const legacy = '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex');
  assert.equal((await coordinator.fetch(request('/api/me', legacy))).status, 200);
  assert.equal((await coordinator.fetch(request('/api/me/sessions/revoke-all', legacy, {}))).status, 200);
  coordinator = new SubHubCoordinator(state, env);
  assert.equal((await coordinator.fetch(request('/api/me', legacy))).status, 401);
  assert.equal((await coordinator.fetch(request('/api/me', other))).status, 401);
});

test('login work saturation remains enforced and audit exposes only aggregate live reservations', async context => {
  const database = new MemoryD1();
  context.after(() => database.sqlite.close());
  database.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('owner', 'owner', await sha256('valid-device-password'), 'admin', '', 'version');
  const currentSeconds = Math.floor(Date.now() / 1000);
  database.sqlite.prepare('INSERT INTO login_attempts(username,failures,locked_until,updated_at) VALUES(?,?,?,?)')
    .run('auth-work:login', 60, currentSeconds + 30, currentSeconds);
  const url = new URL('https://panel.invalid/api/login');
  const ctx: Context = { env: { DB: database, SESSION_SECRET: 'synthetic-session-secret-at-least-32-characters' } as unknown as Env,
    url, request: new Request(url, { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.99' } }),
    data: { username: 'owner', password: 'valid-device-password' } };
  const response = await authRoutes['POST /api/login'](ctx);
  assert.equal(response.status, 429);
  assert.ok(Number(response.headers.get('Retry-After')) > 0);
  const reservations = database.sqlite.prepare("SELECT username,failures FROM login_attempts WHERE username <> 'auth-work:login'").all();
  assert.ok(reservations.every(row => row.failures === 0));
  ctx.session = { id: 'owner', username: 'owner', role: 'admin', version: 'version' };
  const audit = await (await accountSecurityRoutes['GET /api/security/summary'](ctx)).json() as any;
  assert.deepEqual(audit.login_audit, { scope: 'active_reservation_windows', password_work_window_seconds: 60,
    password_work_limit: 60, password_work_reserved: 60, password_work_throttled: true, stores_rejected_request_history: false });
  assert.doesNotMatch(JSON.stringify(audit), /198\.51|owner|valid-device|session_version/);
});
