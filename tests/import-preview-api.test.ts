import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { Env } from '../src/types.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application.ts');

class MemoryD1 {
  readonly db = new DatabaseSync(':memory:');

  constructor() {
    this.db.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
    this.db.exec(readFileSync(new URL('../migrations/0004_subscription_content_hash.sql', import.meta.url), 'utf8'));
    this.db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', '2');
  }

  prepare(sql: string) {
    const execute = (values: any[]) => {
      const statement = this.db.prepare(sql);
      if (statement.columns().length) return { results: statement.all(...values), success: true, meta: { changes: 0 } };
      const result = statement.run(...values);
      return { results: [], success: true, meta: { changes: Number(result.changes) } };
    };
    let values: any[] = [];
    return {
      bind(...args: any[]) { values = args; return this; },
      all: async () => execute(values),
      first: async () => execute(values).results[0] ?? null,
      run: async () => execute(values),
    };
  }

  async batch(statements: Array<{ all: () => Promise<unknown> }>) {
    this.db.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.all());
      this.db.exec('COMMIT');
      return results;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}

async function fixture(t: TestContext) {
  const database = new MemoryD1();
  t.after(() => database.db.close());
  const env = { DB: database, SESSION_SECRET: 'synthetic-import-preview-session-only-abcdefghijklmnopqrstuvwxyz' } as unknown as Env;
  database.db.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('admin', 'qa_admin', 'unused', 'admin', '2026-11-21', 'synthetic-version');
  const payload = Buffer.from(JSON.stringify({ id: 'admin', version: 'synthetic-version', exp: Date.now() + 600_000 })).toString('base64url');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET!), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)))]
    .map(value => value.toString(16).padStart(2, '0')).join('');
  const cookie = 'subhub_panel=' + payload + '.' + signature;
  let networkCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { networkCalls++; throw new Error('UNEXPECTED_NETWORK_CALL'); });
  const post = async (path: string, body: unknown) => {
    const response = await applicationFetch(new Request('http://127.0.0.1:8798' + path, { method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:8798' },
      body: JSON.stringify(body) }), env);
    return { status: response.status, data: await response.json() as Record<string, any> };
  };
  const get = async (path: string) => {
    const response = await applicationFetch(new Request('http://127.0.0.1:8798' + path, { headers: { Cookie: cookie } }), env);
    return { status: response.status, data: await response.json() as Record<string, any> };
  };
  return { database, post, get, networkCalls: () => networkCalls };
}

const invalidYaml = `proxies:
  - {name: first-invalid, type: unknown, server: first.example.invalid, port: 443}
  - {name: second-invalid, type: trojan, server: second.example.invalid, port: 0, password: synthetic-only}`;

test('all-invalid manual preview returns both parser errors without importing nodes', async t => {
  const view = await fixture(t);
  const preview = await view.post('/api/nodes/preview-import', { mode: 'text', value: invalidYaml });

  assert.equal(preview.status, 200);
  assert.equal(preview.data.ok, true);
  assert.equal(preview.data.count, 0);
  assert.equal(preview.data.new_count, 0);
  assert.equal(preview.data.dup_count, 0);
  assert.deepEqual(preview.data.errors, ['第 1 项节点配置无效', '第 2 项节点配置无效']);
  assert.deepEqual(preview.data.items, []);
  assert.equal(view.database.db.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 0);
  assert.equal(view.networkCalls(), 0);
});

test('confirming an all-invalid manual import remains rejected without node writes', async t => {
  const view = await fixture(t);
  const imported = await view.post('/api/nodes/import', { mode: 'text', value: invalidYaml });

  assert.equal(imported.status, 400);
  assert.equal(imported.data.ok, false);
  assert.match(imported.data.error, /第 1 项节点配置无效/);
  assert.equal(view.database.db.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 0);
  assert.equal(view.database.db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get()!.n, 0);
  assert.equal(view.networkCalls(), 0);
});

test('invalid XHTTP links preview with guidance and cannot create incomplete nodes', async t => {
  const view = await fixture(t);
  const value = 'vless://11111111-1111-4111-8111-111111111111@edge.example.invalid:443?' +
    'security=tls&type=xhttp&path=%2Frequired&host=front.example.invalid&mode=invalid';
  const preview = await view.post('/api/nodes/preview-import', { mode: 'text', value });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.count, 0);
  assert.equal(preview.data.new_count, 0);
  assert.deepEqual(preview.data.items, []);
  assert.match(preview.data.errors[0], /XHTTP mode/);

  const imported = await view.post('/api/nodes/import', { mode: 'text', value });
  assert.equal(imported.status, 400);
  assert.match(imported.data.error, /XHTTP mode/);
  assert.equal(view.database.db.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 0);
  assert.equal(view.networkCalls(), 0);
});

test('invalid Hysteria2 pins are rejected without creating a downgraded node', async t => {
  const view = await fixture(t);
  for (const scheme of ['hy2', 'hysteria2']) {
    const uri = `${scheme}://synthetic-password@pinned.example.invalid:443/?insecure=1&pinSHA256=invalid`;
    for (const value of [uri, Buffer.from(uri).toString('base64')]) {
      const preview = await view.post('/api/nodes/preview-import', { mode: 'text', value });
      assert.equal(preview.status, 200);
      assert.equal(preview.data.count, 0);
      assert.equal(preview.data.new_count, 0);
      assert.deepEqual(preview.data.items, []);
      assert.ok(preview.data.errors.some((error: string) => error.includes('pinSHA256')));
      const imported = await view.post('/api/nodes/import', { mode: 'text', value });
      assert.equal(imported.status, 400);
      assert.match(imported.data.error, /pinSHA256/);
    }
  }
  assert.equal(view.database.db.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 0);
  assert.equal(view.database.db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get()!.n, 0);
  assert.equal(view.networkCalls(), 0);
});

test('mixed Hysteria2 import persists both unpinned and pinned nodes', async t => {
  const view = await fixture(t);
  const value = 'hy2://synthetic-password@valid.example.invalid:443/#valid\n' +
    `hy2://synthetic-password@pinned.example.invalid:443/?insecure=1&pinSHA256=${'ab'.repeat(32)}#pinned`;
  const preview = await view.post('/api/nodes/preview-import', { mode: 'text', value });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.count, 2);
  assert.equal(preview.data.new_count, 2);
  assert.deepEqual(preview.data.errors, []);
  const imported = await view.post('/api/nodes/import', { mode: 'text', value });
  assert.equal(imported.status, 200);
  assert.equal(imported.data.added, 2);
  assert.deepEqual(imported.data.errors, preview.data.errors);
  const rows = view.database.db.prepare('SELECT server,detail FROM nodes').all();
  assert.equal(rows.length, 2);
  const pinned = rows.find(row => row.server === 'pinned.example.invalid')!;
  assert.equal(JSON.parse(String(pinned.detail)).fingerprint, 'ab'.repeat(32));
  assert.equal(JSON.parse(String(pinned.detail))['skip-cert-verify'], true);
  assert.equal(view.networkCalls(), 0);
});

test('mixed manual preview and confirmation retain matching new and duplicate counts', async t => {
  const view = await fixture(t);
  const existing = 'trojan://synthetic-password@existing.example.invalid:443#existing';
  const first = await view.post('/api/nodes/import', { mode: 'text', value: existing });
  assert.equal(first.status, 200);
  assert.equal(first.data.added, 1);
  const value = existing + '\ntrojan://synthetic-password@new.example.invalid:443#new\ninvalid-synthetic-line';
  const preview = await view.post('/api/nodes/preview-import', { mode: 'text', value });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.count, 2);
  assert.equal(preview.data.new_count, 1);
  assert.equal(preview.data.dup_count, 1);
  assert.deepEqual(preview.data.errors, ['第 3 行链接无法解析']);

  const imported = await view.post('/api/nodes/import', { mode: 'text', value });
  assert.equal(imported.status, 200);
  assert.equal(imported.data.added, preview.data.new_count);
  assert.equal(imported.data.skipped, preview.data.dup_count);
  assert.deepEqual(imported.data.errors, preview.data.errors);
  assert.equal(view.database.db.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 2);
  assert.equal(view.networkCalls(), 0);
});

test('allowing empty previews does not grant the deployment remote HTTP capability', async t => {
  const view = await fixture(t);
  const preview = await view.post('/api/nodes/preview-import', { mode: 'sub', value: 'https://provider.example.invalid/feed',
    allowEmpty: true, REMOTE_HTTP_ENABLED: 'true', remote_http_enabled: true });

  assert.equal(preview.status, 403);
  assert.equal(preview.data.remote_http_enabled, false);
  assert.equal(view.database.db.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 0);
  assert.equal(view.networkCalls(), 0);
});

test('manual import batches persist independently, keep deduplicated ownership, and survive backup restore', async t => {
  const view = await fixture(t);
  const uri = (name: string, region: string) => `trojan://synthetic-only@${name}.example.invalid:443#${region}-${name}`;
  const first = await view.post('/api/nodes/import', { mode: 'text', value: uri('a', 'HK') + '\n' + uri('b', 'US') });
  const second = await view.post('/api/nodes/import', { mode: 'text', value: uri('c', 'HK') + '\n' + uri('d', 'JP') });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.notEqual(first.data.group, second.data.group);
  const rows = () => view.database.db.prepare('SELECT id,name,source,node_group FROM nodes ORDER BY name').all();
  const before = rows();
  const firstSources = before.filter(node => /-[ab]$/.test(String(node.name))).map(node => node.source);
  const secondSources = before.filter(node => /-[cd]$/.test(String(node.name))).map(node => node.source);
  assert.equal(new Set(firstSources).size, 1);
  assert.equal(new Set(secondSources).size, 1);
  assert.notEqual(firstSources[0], secondSources[0]);
  assert.match(String(firstSources[0]), /^batch:/);
  const duplicate = await view.post('/api/nodes/import', { mode: 'text', value: uri('a', 'HK'), group: 'Do not move existing node' });
  assert.equal(duplicate.data.added, 0);
  assert.equal(duplicate.data.skipped, 1);
  assert.deepEqual(rows(), before);

  const preview = await view.get('/api/preview');
  assert.equal(preview.status, 200);
  assert.equal(preview.data.info.countries.length, 2);
  assert.deepEqual(preview.data.info.countries.map((group: any) => group.count), [2, 2]);
  const backup = await view.get('/api/backup');
  assert.equal((await view.post('/api/restore', backup.data)).status, 200);
  assert.deepEqual(rows(), before);
  assert.deepEqual((await view.get('/api/preview')).data, preview.data);

  const named = await view.post('/api/nodes/import', { mode: 'text', value: uri('named', 'US'), group: '  Provider C  ' });
  assert.equal(named.data.group, 'Provider C');
  assert.equal(rows().find(node => node.name === 'US-named')?.node_group, 'Provider C');
  assert.equal(view.networkCalls(), 0);
});

test('invalid batch names do not create nodes or silently truncate the group', async t => {
  const view = await fixture(t);
  for (const group of [null, 7, {}, 'x'.repeat(41)]) {
    assert.equal((await view.post('/api/nodes/import', {
      mode: 'text', value: 'trojan://synthetic-only@never.example.invalid:443#never', group,
    })).status, 400);
  }
  assert.equal(view.database.db.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 0);
});
