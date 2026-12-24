import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { API_RATE_LIMITS, type ApiRateLimitState } from '../src/api-rate-limits';
import { FINGERPRINT_VERSION } from '../src/parser';
import type { Env } from '../src/types';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {url:'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}',shortCircuit:true};
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');

test('v1 and legacy coordinator aliases share admission, recovery and prequeue small-body limits', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash', '0005_backup_integrity']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('owner', 'owner', 'unused', 'admin', '', 'version');
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', JSON.stringify(FINGERPRINT_VERSION));
  const changes = () => Number(sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const baseline = changes();
  const db = { prepare(sql: string) {
    let args: any[] = [];
    const execute = () => {
      const before = changes(), results = sqlite.prepare(sql).all(...args);
      return { results, success: true, meta: { rows_read: results.length, rows_written: changes() - before, changes: changes() - before } };
    };
    const statement = { bind(...values: any[]) { args = values; return statement; }, all: async () => execute(),
      run: async () => execute(), first: async () => execute().results[0] ?? null };
    return statement;
  } };
  const stored = new Map<string, unknown>();
  let alarm: number | null = null;
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[] | string) => typeof keys === 'string' ? structuredClone(stored.get(keys)) :
      new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
    put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
    delete: async (keys: string[]) => { for (const key of keys) stored.delete(key); },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const origin = 'https://version.example.invalid', secret = 'synthetic-version-secret-at-least-32-characters';
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  let coordinator = new SubHubCoordinator(state, env);
  const request = (path: string, body?: unknown) => {
    const payload = Buffer.from(JSON.stringify({ id: 'owner', version: 'version', exp: Date.now() + 60_000 })).toString('base64url');
    const headers = new Headers({ Origin: origin, Cookie: '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex') });
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return coordinator.fetch(new Request(origin + path, { method: body === undefined ? 'GET' : 'POST', headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  };
  for (let index = 0; index < API_RATE_LIMITS.write.owner; index++) {
    if (index === 30) coordinator = new SubHubCoordinator(state, env);
    const response = await request(index % 2 ? '/api/v1/retention' : '/api/retention', { policy: { mode: 'standard' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Subhub-API-Version'), '1');
  }
  assert.equal((stored.get('api-rate-limits') as ApiRateLimitState).global.write?.count, API_RATE_LIMITS.write.owner);
  assert.equal((await request('/api/v1/retention', { policy: { mode: 'standard' } })).status, 429);
  assert.equal((await request('/api/retention', { policy: { mode: 'standard' } })).status, 429);
  assert.equal((await request('/api/v1/me/sessions')).status, 200);
  assert.equal((await request('/api/v1/subs/sync/staged/cancel', {})).status, 200);
  const beforeOversize = JSON.stringify(stored.get('api-rate-limits'));
  const oversize = await request('/api/v1/me/sessions/revoke', { id: 'x'.repeat(9000) });
  assert.equal(oversize.status, 413);
  assert.equal(oversize.headers.get('X-Subhub-API-Version'), '1');
  assert.equal(JSON.stringify(stored.get('api-rate-limits')), beforeOversize);
  assert.equal((await request('/api/v2/retention')).status, 404);
  assert.equal((await request('/api/v1/v1/me/sessions')).status, 404);
  assert.equal((await request('/api/v1/me%2Fsessions')).status, 404);
  assert.equal(changes(), baseline);
});
