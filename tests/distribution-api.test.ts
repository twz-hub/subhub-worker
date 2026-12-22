import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { parse as parseYAML } from 'yaml';
import { FINGERPRINT_VERSION } from '../src/parser.ts';
import type { Context, Env } from '../src/types.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { subscriptionResponse } = await import('../src/api.ts');

function fixture(cleanup: (callback: () => void) => void) {
  const database = new DatabaseSync(':memory:');
  cleanup(() => database.close());
  for (const migration of ['0001_initial', '0003_subscription_access']) {
    database.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  database.prepare("INSERT INTO settings(key,value) VALUES('fingerprint_version',?)").run(String(FINGERPRINT_VERSION));
  const token = 'sk-' + 'a'.repeat(20);
  database.prepare('INSERT INTO tokens(id,token,remark,created) VALUES(?,?,?,?)').run('admin-token', token, '', '2026-12-12');
  const userToken = 'uk-' + 'b'.repeat(48);
  database.prepare('INSERT INTO users(id,username,password_sha,role,created) VALUES(?,?,?,?,?)').run('reader', 'reader', 'synthetic', 'user', '2026-12-12');
  database.prepare('INSERT INTO user_subscriptions(user_id,status,token,created,updated) VALUES(?,?,?,?,?)')
    .run('reader', 'approved', userToken, '2026-12-12', '2026-12-12');
  const detail = { type: 'ss', server: 'synthetic.example.invalid', port: 443, cipher: 'aes-128-gcm', password: 'synthetic-password' };
  database.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,source,created) VALUES(?,?,?,?,?,?,?,?,?)')
    .run('node', 'Synthetic', JSON.stringify(detail), detail.type, detail.server, detail.port, 'synthetic-fingerprint', 'manual', '2026-12-12');
  const events: string[] = [];
  const outcomes: Array<{ outcome: string; format?: string }> = [];
  const transfers: Array<{ bytes: number; notModified: boolean } | undefined> = [];
  const cache = new Map<string, unknown>();
  let failExport = false;
  const env = {
    DB: { prepare(sql: string) {
      const statement = database.prepare(sql);
      let values: any[] = [];
      const prepared = {
        bind(...bound: any[]) { values = bound; return prepared; },
        async first() { events.push('query:' + sql); return statement.get(...values) ?? null; },
        async all() { events.push('query:' + sql); return { results: statement.all(...values) }; },
      };
      return prepared;
    } },
    CLOUD: {
      async subscriptionDownload() { return null; },
      recordDistributionOutcome(outcome: string, format?: string, transfer?: { bytes: number; notModified: boolean }) {
        outcomes.push({ outcome, format }); transfers.push(transfer);
      },
      async memo(key: string, ttl: number, load: () => Promise<unknown>) {
        events.push('memo:' + key);
        if (failExport && key.startsWith('export-')) throw new Error('synthetic-export-failure');
        if (!cache.has(key)) cache.set(key, await load());
        return cache.get(key);
      },
    },
  } as unknown as Env;
  function download(key = token, query = '', agent?: string, etag?: string) {
    const url = new URL('https://panel.example.invalid/sub/' + key + query);
    return subscriptionResponse({ env, url, request: new Request(url, {
      headers: { ...(agent === undefined ? {} : { 'User-Agent': agent }), ...(etag ? { 'If-None-Match': etag } : {}) },
    }), data: {} } as Context);
  }
  return { database, events, outcomes, transfers, download, token, userToken, clear: () => cache.clear(), fail: () => { failExport = true; } };
}

test('subscription API chooses UA formats, preserves no-UA output and honors explicit overrides', async context => {
  const view = fixture(callback => context.after(callback));
  for (const [agent, query, format] of [
    ['Clash/1', '?download=1', 'clash'], ['sing-box/1.12', '?download=1', 'singbox'], ['v2rayN/7', '?download=1', 'base64'],
    [undefined, '?download=1', 'clash'], ['sing-box/1.12', '?target=clash&download=1', 'clash'],
    ['Clash/1', '?target=singbox&download=1', 'singbox'], ['Clash/1', '?format=base64&download=1', 'base64'],
    ['Clash/1', '?target=links&format=singbox&download=1', 'links'],
  ] as const) {
    const response = await view.download(view.token, query, agent);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Vary'), 'User-Agent');
    assert.equal(response.headers.get('Cache-Control'), 'no-store, private');
    const filename = format === 'clash' ? 'subhub-clash.yaml' : format === 'singbox' ? 'subhub-singbox.json'
      : format === 'base64' ? 'subhub-base64.txt' : 'subhub-links.txt';
    const contentType = format === 'clash' ? 'text/yaml; charset=utf-8'
      : format === 'singbox' ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8';
    assert.equal(response.headers.get('Content-Type'), contentType);
    assert.equal(response.headers.get('Content-Disposition'), `attachment; filename="${filename}"`);
    const body = await response.text();
    if (format === 'clash') assert.equal(parseYAML(body).proxies[0].server, 'synthetic.example.invalid');
    if (format === 'singbox') assert.ok(JSON.parse(body).outbounds.some((outbound: any) => outbound.type === 'shadowsocks'));
    if (format === 'base64') assert.match(Buffer.from(body, 'base64').toString('utf8'), /^ss:\/\//);
    if (format === 'links') assert.match(body, /^ss:\/\//);
    assert.deepEqual(view.outcomes.at(-1), { outcome: 'served', format });
  }
  const inline = await view.download(view.token, '?target=links');
  assert.equal(inline.status, 200);
  assert.equal(inline.headers.get('Content-Type'), 'text/plain; charset=utf-8');
  assert.equal(inline.headers.get('Content-Disposition'), null);
  assert.equal(inline.headers.get('Cache-Control'), 'no-store, private');
});

test('subscription responses expose profile and aggregated quota headers, including on 304', async context => {
  const view = fixture(callback => context.after(callback));
  for (const [id, traffic] of [
    ['source-a', { upload: 100, download: 200, total: 2000, expire: 9000 }],
    ['source-b', { upload: 50, download: 30, total: 1000, expire: 8000 }],
    ['source-no-quota', { upload: 999, download: 999, total: 0, expire: 0 }],
  ] as const) {
    view.database.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created,traffic) VALUES(?,?,?,?,?,?)')
      .run(id, id, `https://${id}.example.invalid/feed`, '[]', '2026-12-12', JSON.stringify(traffic));
  }

  const response = await view.download(view.token, '?target=clash');
  const rawTitle = response.headers.get('profile-title')!;
  assert.equal(new TextDecoder().decode(Uint8Array.from(rawTitle, character => character.charCodeAt(0))), 'WZ PROXY 订阅管家');
  assert.equal(response.headers.get('subscription-userinfo'), 'upload=150; download=230; total=3000; expire=8000');

  const etag = response.headers.get('ETag')!;
  const notModified = await view.download(view.token, '?target=clash', undefined, etag);
  assert.equal(notModified.status, 304);
  assert.equal(notModified.headers.get('profile-title'), rawTitle);
  assert.equal(notModified.headers.get('subscription-userinfo'), 'upload=150; download=230; total=3000; expire=8000');

  view.database.prepare('DELETE FROM subscriptions').run();
  view.clear();
  const withoutQuota = await view.download(view.token, '?target=clash');
  assert.equal(withoutQuota.headers.get('subscription-userinfo'), null);
});

test('subscription API reauthorizes personal and administrator links before cached exports', async context => {
  const view = fixture(callback => context.after(callback));
  for (const token of [view.token, view.userToken]) {
    assert.equal((await view.download(token)).status, 200);
  }
  assert.equal(view.outcomes.filter(entry => entry.outcome === 'served').length, 2);
  view.database.prepare('DELETE FROM tokens').run();
  view.database.prepare("UPDATE user_subscriptions SET status='rejected',token=NULL").run();
  for (const token of [view.token, view.userToken, 'invalid']) {
    view.events.length = 0;
    const response = await view.download(token);
    assert.equal(response.status, 403);
    assert.ok(!view.events.some(event => event.startsWith('memo:')));
    assert.deepEqual(view.outcomes.at(-1), { outcome: 'denied', format: undefined });
  }
});

test('subscription API records output failures without successful-download observations', async context => {
  const view = fixture(callback => context.after(callback));
  view.fail();
  await assert.rejects(view.download(view.token, '', 'sing-box/1'), /synthetic-export-failure/);
  assert.deepEqual(view.outcomes, [{ outcome: 'failed', format: undefined }]);
});

test('conditional subscription responses authenticate every request and isolate format validators', async context => {
  const view = fixture(callback => context.after(callback));
  const first = await view.download(view.token, '?target=links');
  const etag = first.headers.get('ETag')!;
  const text = await first.text();
  assert.match(etag, /^"[a-f0-9]{64}"$/);
  assert.deepEqual(view.transfers.at(-1), { bytes: Buffer.byteLength(text), notModified: false });
  for (const condition of [etag, 'W/' + etag, '"other", W/' + etag, '*']) {
    const response = await view.download(view.token, '?target=links', undefined, condition);
    assert.equal(response.status, 304);
    assert.equal(response.body, null);
    assert.equal(response.headers.get('ETag'), etag);
    assert.equal(response.headers.get('Content-Length'), null);
    assert.equal(response.headers.get('Content-Type'), 'text/plain; charset=utf-8');
    assert.equal(response.headers.get('Content-Disposition'), null);
    assert.equal(response.headers.get('Cache-Control'), 'no-store, private');
    assert.equal(response.headers.get('Vary'), 'User-Agent');
    assert.deepEqual(view.transfers.at(-1), { bytes: 0, notModified: true });
  }
  const otherFormat = await view.download(view.token, '?target=base64', undefined, etag);
  assert.equal(otherFormat.status, 200);
  assert.notEqual(otherFormat.headers.get('ETag'), etag);
  view.database.prepare('DELETE FROM tokens').run();
  view.events.length = 0;
  assert.equal((await view.download(view.token, '?target=links', undefined, etag)).status, 403);
  assert.ok(!view.events.some(event => event.startsWith('memo:')));
  view.database.prepare("UPDATE user_subscriptions SET status='rejected',token=NULL").run();
  assert.equal((await view.download(view.userToken, '?target=links', undefined, '*')).status, 403);
});

test('conditional cache refresh changes validators together with the representation', async context => {
  const view = fixture(callback => context.after(callback));
  const initial = await view.download(view.token, '?target=clash');
  const etag = initial.headers.get('ETag')!;
  view.database.prepare("UPDATE nodes SET name='Changed node'").run();
  view.clear();
  const response = await view.download(view.token, '?target=clash', undefined, etag);
  assert.equal(response.status, 200);
  assert.notEqual(response.headers.get('ETag'), etag);
  assert.match(await response.text(), /Changed node/);
});

test('conditional subscription responses refresh when only traffic metadata changes', async context => {
  const view = fixture(callback => context.after(callback));
  const first = await view.download(view.token, '?target=links');
  const etag = first.headers.get('ETag')!;
  view.database.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created,traffic) VALUES(?,?,?,?,?,?)')
    .run('traffic', 'Traffic', 'https://traffic.example.invalid/sub', '[]', '2026-12-12',
      JSON.stringify({ upload: 20, download: 30, total: 100 }));
  view.clear();
  const response = await view.download(view.token, '?target=links', undefined, etag);
  assert.equal(response.status, 200);
  assert.notEqual(response.headers.get('ETag'), etag);
  assert.equal(response.headers.get('subscription-userinfo'), 'upload=20; download=30; total=100');
});
