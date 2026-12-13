import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import type { Env } from '../src/types.ts';
import { FINGERPRINT_VERSION } from '../src/parser.ts';
import { evaluateHealthAlerts, type HealthAlertState } from '../src/health-alerts.ts';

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
  let state: HealthAlertState | undefined;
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
        if (sql === 'SELECT key, value FROM settings') return { results: [{ key: 'health_alert_rules', value: JSON.stringify(config) }] };
        assert.match(sql, /^SELECT id,CASE WHEN length\(history\)/);
        healthReads++;
        if (!samples.length) return { results: [] };
        return { results: [{ id: 'PRIVATE_NODE', history: JSON.stringify(samples.map((ok, index) => ({
          t: new Date(Date.now() - (index + 1) * 1000).toISOString(), ok, ms: null,
        }))), history_oversized: 0, password: 'PRIVATE_PASSWORD', server: 'PRIVATE_HOST' }] };
      } };
    return statement;
  } } } as unknown as Env;
  if (withCoordinator) env.CLOUD = {
    memo: async (key, ttl, load) => load(),
    evaluateHealthAlerts: (rules, trends) => {
      const result = evaluateHealthAlerts(rules, trends, state);
      state = JSON.parse(JSON.stringify(result.state));
      return result.report;
    },
  } as Env['CLOUD'];
  const payload = Buffer.from(JSON.stringify({ id: 'account', version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('hex');
  const request = (authorized = true) => applicationFetch(new Request('https://panel.example.invalid/api/health/alerts', {
    headers: authorized ? { Cookie: `__Host-subhub_panel=${payload}.${signature}` } : {},
  }), env);
  return { request, reads: () => healthReads, statements, state: () => state, setSamples(values: number[]) { samples = values; } };
}

test('health alert route denies anonymous and ordinary users before history reads', async () => {
  for (const authorized of [false, true]) {
    const view = fixture('user');
    const response = await view.request(authorized);
    assert.equal(response.status, authorized ? 403 : 401);
    assert.equal(view.reads(), 0);
  }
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
  const second = await (await view.request()).json() as any;
  assert.deepEqual(second.notifications, []);
  assert.equal(second.active[0].suppressed, true);
  assert.equal(second.evaluations[0].incidentStatus, 'ongoing');
  assert.equal(second.evaluations[0].incidentLastNotifiedAt, firstBody.evaluatedAt);
  assert.equal(view.state()?.rules.length, 1);
  assert.doesNotMatch(JSON.stringify([firstBody, second, view.state()]), /PRIVATE|password|server/);
  assert.ok(view.statements.every(sql => sql.startsWith('SELECT ')));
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
