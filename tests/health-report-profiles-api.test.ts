import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import type { Env } from '../src/types';
import { filterHealthReportProfiles, readHealthReportProfiles, updateHealthReportProfiles } from '../src/health-report-profiles';
import { FINGERPRINT_VERSION } from '../src/parser';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {
      url: 'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true
    };
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application');

const secret = 'synthetic-health-report-profiles-secret-at-least-32-characters';
const now = Date.parse('2026-12-16T12:00:00.000Z');
const sampleAt = new Date(now - 1000).toISOString();

function fixture(role: 'admin' | 'user') {
  let state: unknown;
  const rows = [
    { id: 'health-a', history: JSON.stringify([{ t: sampleAt, ok: 1, ms: 14 }]), country: 'JP', node_group: 'edge-east', disabled: 1 },
    { id: 'health-b', history: JSON.stringify([{ t: sampleAt, ok: 0, ms: 20 }]), country: 'US', node_group: 'edge-west', disabled: 0 },
  ];
  const env = { SESSION_SECRET: secret, CLOUD: {
    healthReportProfiles: async (query: Parameters<typeof filterHealthReportProfiles>[1]) =>
      filterHealthReportProfiles(state, query, now),
    updateHealthReportProfiles: async (command: unknown) => {
      const change = updateHealthReportProfiles(state, command, now);
      if (change) state = structuredClone(change.state);
      return change;
    },
    memo: async <Value>(_key: string, _ttl: number, load: () => Promise<Value>) => load(),
  }, DB: { prepare(sql: string) {
    let values: unknown[] = [];
    const statement = {
      bind(...bound: unknown[]) { values = bound; return statement; },
      async first() {
        if (sql.startsWith('SELECT id,username,role,session_version FROM users')) {
          return { id: 'private-id', username: 'private-user', role, session_version: 'v1' };
        }
        if (sql === 'SELECT value FROM settings WHERE key=?') return { value: JSON.stringify(FINGERPRINT_VERSION) };
        if (sql === 'SELECT 1 FROM users LIMIT 1') return { '1': 1 };
        throw new Error('UNEXPECTED_D1_FIRST');
      },
      async all() {
        if (sql.startsWith('SELECT id,CASE WHEN length(history)')) {
          let selectedRows = rows;
          if (sql.includes('json_each')) {
            const ids = JSON.parse(String(values[0])) as string[];
            selectedRows = selectedRows.filter(row => ids.includes(row.id));
          }
          let valueIndex = 1;
          for (const [column, key] of [['country', 'country'], ['node_group', 'node_group'], ['disabled', 'disabled']] as const) {
            if (!sql.includes(`${column}=?`)) continue;
            selectedRows = selectedRows.filter(row => row[key] === values[valueIndex]);
            valueIndex++;
          }
          return { results: selectedRows };
        }
        throw new Error('UNEXPECTED_D1_ALL');
      },
    };
    return statement;
  } } } as unknown as Env;
  const payload = Buffer.from(JSON.stringify({ id: 'private-id', version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
  const cookie = `__Host-subhub_panel=${payload}.${createHmac('sha256', secret).update(payload).digest('hex')}`;
  const request = (path: string, data: unknown, authenticated = true) => applicationFetch(new Request('https://panel.invalid' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://panel.invalid',
      ...(authenticated ? { Cookie: cookie } : {}) }, body: JSON.stringify(data),
  }), env);
  const read = (path: string, authenticated = true) => applicationFetch(new Request('https://panel.invalid' + path, {
    headers: authenticated ? { Cookie: cookie } : {},
  }), env);
  return { request, read };
}

test('health report definitions are admin-managed and run against live selected inventory', async context => {
  context.mock.timers.enable({ apis: ['Date'], now });
  const admin = fixture('admin');
  const user = fixture('user');
  assert.equal((await admin.read('/api/health/report/profiles', false)).status, 401);
  assert.equal((await user.read('/api/health/report/profiles')).status, 403);
  assert.equal((await user.request('/api/health/report/profiles', { action: 'create' })).status, 403);
  assert.equal((await user.read('/api/health/report?profileId=selected')).status, 403);

  const created = await admin.request('/api/health/report/profiles', { action: 'create', expectedStateRevision: 0,
    id: 'selected', name: 'Selected nodes', query: { days: 1, ids: ['health-a'] } });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.equal(createdBody.state.revision, 1);
  assert.deepEqual(createdBody.result.profile.query.ids, ['health-a']);
  const listed = await admin.read('/api/health/report/profiles?q=selected&sortBy=id&order=asc');
  assert.equal(listed.status, 200);
  assert.equal(((await listed.json() as any).state.profiles[0].id), 'selected');
  assert.equal((await admin.read('/api/health/report/profiles?country=bad')).status, 400);
  const exported = await admin.read('/api/health/report/profiles/export');
  assert.equal(exported.status, 200, await exported.clone().text());
  const bundle = await exported.json() as any;
  assert.equal(bundle.schema, 'subhub.health-report-profiles.v1');
  assert.equal(bundle.profiles[0].id, 'selected');
  assert.equal(exported.headers.get('X-Subhub-Health-Report-Profiles-SHA256')?.length, 64);

  const reportResponse = await admin.read('/api/health/report?profileId=selected');
  assert.equal(reportResponse.status, 200);
  const report = await reportResponse.json() as any;
  assert.equal(report.coverage.selectedNodes, 1);
  assert.equal(report.statistics.successes, 1);
  assert.equal((await admin.read('/api/health/report?profileId=selected&days=30')).status, 400);
  assert.equal((await admin.read('/api/health/report?profileId=missing')).status, 404);
  assert.equal((await admin.request('/api/health/report/profiles?unexpected=1', {})).status, 400);

  const updated = await admin.request('/api/health/report/profiles', { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'selected', name: 'Updated selection' });
  assert.equal(updated.status, 200);
  assert.equal((await admin.request('/api/health/report/profiles', { action: 'delete', expectedStateRevision: 1,
    expectedRevision: 2, id: 'selected' })).status, 409);
  assert.equal((await admin.request('/api/health/report/profiles', { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 2, id: 'selected' })).status, 200);
  assert.equal((await admin.read('/api/health/report?profileId=selected')).status, 404);

  const managed = await admin.request('/api/health/report/profiles', { action: 'import', expectedStateRevision: 3,
    mode: 'replace', bundle: { ...bundle, profiles: [{ id: 'japan', name: 'Japan',
      query: { days: 1, country: 'JP', group: 'edge-east', disabled: true } }] } });
  assert.equal(managed.status, 200);
  const filteredReportResponse = await admin.read('/api/health/report?profileId=japan');
  assert.equal(filteredReportResponse.status, 200);
  const filteredReport = await filteredReportResponse.json() as any;
  assert.equal(filteredReport.coverage.selectedNodes, 1, JSON.stringify(filteredReport));
  assert.equal(filteredReport.statistics.successes, 1);
});

test('health report definition mutations reject stale revisions and invalid query state', async context => {
  context.mock.timers.enable({ apis: ['Date'], now });
  const admin = fixture('admin');
  assert.equal((await admin.request('/api/health/report/profiles', { action: 'create', expectedStateRevision: 0,
    id: 'daily', name: 'Daily', query: { from: '2026-12-10', through: '2026-12-12', days: 7 } })).status, 400);
  assert.equal((await admin.request('/api/health/report/profiles', { action: 'create', expectedStateRevision: 0,
    id: 'daily', name: 'Daily', query: { days: 7 } })).status, 200);
  assert.equal((await admin.request('/api/health/report/profiles', { action: 'update', expectedStateRevision: 0,
    expectedRevision: 1, id: 'daily', name: 'Stale' })).status, 409);
  assert.equal((await admin.request('/api/health/report/profiles', { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'daily', query: { ids: ['node-a'], limit: 10 } })).status, 400);
});
