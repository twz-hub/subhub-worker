import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { Context, Env } from '../src/types.ts';
import { ApplicationCache, invalidateHealthViews } from '../src/cloud-runtime.ts';
import { errorResponse } from '../src/error-response.ts';
import { parsePayload } from '../src/parser.ts';
import { parse as parseYAML } from 'yaml';

// This test exercises a read-only route. Any accidental socket use must fail.
register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { apiRoutes } = await import('../src/api.ts');

class MemoryD1 {
  private db = new DatabaseSync(':memory:');

  constructor() {
    this.db.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
  }

  addNode(id: string, detail: Record<string, unknown>, patch: Record<string, unknown> = {}) {
    const values = { id, name: id, detail: JSON.stringify(detail), type: detail.type, server: detail.server, port: detail.port,
      fingerprint: id, country: 'OTHER', status: 'unknown', source: 'text', created: '2026-11-21', ...patch };
    const columns = Object.keys(values);
    this.db.prepare(`INSERT INTO nodes(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`).run(...Object.values(values));
  }

  setHealth(id: string, status: string, disabled = 0) {
    this.db.prepare('UPDATE nodes SET status=?,disabled=? WHERE id=?').run(status, disabled, id);
  }

  addSubscription(id: string, name: string, nodeIds: string[], traffic: Record<string, unknown> = {}) {
    this.db.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created,traffic) VALUES(?,?,?,?,?,?)')
      .run(id, name, `https://${id}.example.invalid/sub?token=synthetic-only`, JSON.stringify(nodeIds), '2026-11-29', JSON.stringify(traffic));
  }

  excludeDead() { this.db.prepare("INSERT INTO settings(key,value) VALUES('exclude_dead_in_sub','true')").run(); }
  close() { this.db.close(); }

  prepare(sql: string) {
    const statement = this.db.prepare(sql);
    let values: unknown[] = [];
    const bound = {
      bind: (...args: unknown[]) => { values = args; return bound; },
      all: async () => ({ results: statement.all(...values) }),
      first: async () => statement.get(...values) ?? null,
    };
    return bound;
  }
}

test('package preview reports format-specific losses for the same enabled inventory', async () => {
  const db = new MemoryD1();
  db.addNode('ech-anytls', { type: 'anytls', server: 'anytls.example.test', port: 443, password: 'synthetic-password',
    sni: 'tls.example.test', 'ech-opts': { enable: true, config: 'c3ludGhldGljLWVjaC1jb25maWc=' } });
  db.addNode('xhttp-vless', { type: 'vless', server: 'vless.example.test', port: 443, uuid: 'synthetic-uuid', network: 'httpupgrade' });
  db.addNode('disabled-anytls', { type: 'anytls', server: 'disabled.example.test', port: 443, password: 'synthetic-password' }, { disabled: 1 });
  const ctx = { env: { DB: db } as unknown as Env, url: new URL('http://local/api/preview'),
    request: new Request('http://local/api/preview'), data: {} } as Context;

  const response = await apiRoutes['GET /api/preview'](ctx);
  const data = await response.json() as { info: Record<string, number | string[]> };

  assert.equal(data.info.proxy_count, 2);
  assert.equal(data.info.singbox_skipped, 1);
  assert.equal(data.info.links_skipped, 2);
});

test('preview separates policy exclusions from skipped candidates for every target', async context => {
  const db = new MemoryD1();
  context.after(() => db.close());
  db.excludeDead();
  const detail = { type: 'trojan', server: 'test.example.invalid', port: 443, password: 'test-password' };
  db.addNode('valid', detail);
  db.addNode('disabled', detail, { disabled: 1 });
  db.addNode('dead', detail, { status: 'dead' });
  db.addNode('missing-server', { ...detail, server: '' }, { server: detail.server });
  db.addNode('missing-port', { ...detail, port: 0 }, { port: detail.port });
  db.addNode('clash-only', { ...detail, type: 'vless', uuid: 'test-uuid', network: 'httpupgrade' });
  for (const target of ['clash', 'singbox', 'base64']) {
    const url = new URL('https://test.example.invalid/api/preview');
    url.searchParams.set('target', target);
    const response = await apiRoutes['GET /api/preview']({ env: { DB: db } as unknown as Env,
      url, request: new Request(url), data: {} } as Context);
    const { info } = await response.json() as { info: Record<string, number> };
    assert.equal(info.excluded_count, 2, target);
    assert.equal(info.skipped, target === 'clash' ? 2 : 3, target);
    assert.equal(info.singbox_skipped, 3, target);
    assert.equal(info.links_skipped, 3, target);
    assert.equal(info.proxy_count + info.skipped + info.excluded_count, 6, target);
  }
});

test('client previews match downloaded groups and share one cached inventory snapshot', async t => {
  const db = new MemoryD1();
  t.after(() => db.close());
  db.excludeDead();
  for (const [id, patch] of [
    ['custom-a', { country: 'US', node_group: 'Work' }],
    ['custom-b', { country: 'JP', node_group: 'Work' }],
    ['hong-kong-a', { country: 'HK' }],
    ['hong-kong-b', { country: 'US' }],
    ['disabled', { country: 'DE', disabled: 1 }],
    ['dead', { country: 'FR', status: 'dead' }],
  ] as const) {
    db.addNode(id, { type: 'ss', server: `${id}.example.invalid`, port: 443,
      cipher: 'aes-128-gcm', password: 'synthetic-password' }, patch);
  }
  db.addNode('unsupported', { type: 'vless', server: 'unsupported.example.invalid', port: 443,
    uuid: '11111111-1111-4111-8111-111111111111', network: 'httpupgrade' }, { node_group: 'Clash only' });
  db.addSubscription('source-a', 'Provider A', ['hong-kong-a', 'hong-kong-b', 'unsupported']);
  const cache = new ApplicationCache();
  let previewLoads = 0;
  const env = { DB: db, CLOUD: { memo: (key: string, ttl: number, load: () => Promise<unknown>) =>
    cache.memo(key, ttl, async () => { if (key === 'preview') previewLoads++; return load(); }) } } as unknown as Env;
  const context = (path: string) => ({ env, url: new URL(path, 'https://groups.example.invalid'),
    request: new Request(new URL(path, 'https://groups.example.invalid')), data: {} } as Context);
  const preview = async (target: string) => await (await apiRoutes['GET /api/preview'](
    context('/api/preview?target=' + target))).json() as any;
  const clash = await preview('clash');
  const singbox = await preview('singbox');
  const base64 = await preview('base64');
  assert.equal(previewLoads, 1);
  assert.equal(clash.info.proxy_count, 5);
  assert.equal(singbox.info.proxy_count, 4);
  assert.equal(base64.info.proxy_count, 4);
  assert.equal(base64.info.skipped, 1);
  assert.equal(base64.info.group_count, 0);
  assert.deepEqual(base64.groups, []);
  assert.deepEqual(base64.info.countries, []);
  for (const view of [clash, singbox, base64]) {
    assert.equal(view.info.excluded_count, 2);
    assert.equal(view.info.singbox_skipped, 1);
    assert.equal(view.info.links_skipped, 1);
  }
  assert.deepEqual(singbox.info.countries.map((group: any) => [group.key, group.count]), [['G|Work', 2], ['S|source-a', 2]]);
  assert.ok(clash.groups.some((group: any) => group.name.includes('Clash only')));
  assert.ok(singbox.groups.every((group: any) => !group.name.includes('Clash only')));

  const yaml = parseYAML(await (await apiRoutes['GET /api/export/yaml'](context('/api/export/yaml'))).text());
  const json = await (await apiRoutes['GET /api/export/singbox'](context('/api/export/singbox'))).json() as any;
  const encoded = await (await apiRoutes['GET /api/export/links'](context('/api/export/links?format=base64'))).text();
  assert.deepEqual(clash.groups, yaml['proxy-groups'].map((group: any) =>
    ({ name: group.name, type: group.type, count: group.proxies.length })));
  assert.deepEqual(singbox.groups, json.outbounds.filter((group: any) => ['selector', 'urltest'].includes(group.type))
    .map((group: any) => ({ name: group.tag, type: group.type, count: group.outbounds.length })));
  assert.equal(Buffer.from(encoded, 'base64').toString('utf8').trim().split('\n').length, base64.info.proxy_count);
  assert.deepEqual(await preview('unexpected'), clash);

  db.setHealth('custom-a', 'alive', 1);
  db.setHealth('custom-b', 'alive', 1);
  invalidateHealthViews(cache);
  const updated = await preview('singbox');
  assert.equal(previewLoads, 2);
  assert.equal(updated.info.proxy_count, 2);
  assert.equal(updated.info.excluded_count, 4);
  assert.ok(updated.groups.every((group: any) => !group.name.includes('Work')));
  assert.equal((await preview('clash')).info.proxy_count, 3);
  assert.equal(previewLoads, 2);
});

test('summary traffic excludes incomplete counters and does not publish overflowed totals', async t => {
  const db = new MemoryD1();
  t.after(() => db.close());
  db.addSubscription('valid', 'Provider A', [], { upload: 60, download: 40, total: 200, expire: 500 });
  db.addSubscription('missing', 'Provider B', [], { upload: 50, total: 100 });
  db.addSubscription('invalid', 'Provider C', [], { upload: 1, download: 1, total: 1.5 });
  db.addSubscription('oversized', 'Provider D', [], { upload: Number.MAX_SAFE_INTEGER + 1, download: 1, total: 100 });
  const ctx = { env: { DB: db } as unknown as Env, url: new URL('http://local/api/summary'),
    request: new Request('http://local/api/summary'), data: {} } as Context;
  const summary = await apiRoutes['GET /api/summary'](ctx);
  const traffic = (await summary.json() as any).traffic;
  assert.equal(traffic.tracked, 1);
  assert.deepEqual(traffic.items, [{ id: 'valid', name: 'Provider A', used: 100, total: 200, expire: 500 }]);
  assert.equal(traffic.used, 100);
  assert.equal(traffic.total, 200);
  assert.equal(traffic.pct, 50);
});

test('summary traffic keeps unknown snapshots null and retains individually safe source counters', async t => {
  const db = new MemoryD1();
  t.after(() => db.close());
  const ctx = { env: { DB: db } as unknown as Env, url: new URL('http://local/api/summary'),
    request: new Request('http://local/api/summary'), data: {} } as Context;
  const readTraffic = async () => (await (await apiRoutes['GET /api/summary'](ctx)).json() as any).traffic;
  const empty = { subs: 0, tracked: 0, items: [], used: null, total: null, pct: null, expire: null };
  assert.deepEqual(await readTraffic(), empty);
  db.addSubscription('unlimited', 'Unknown quota', [], { upload: 10, download: 20, total: 0 });
  assert.deepEqual(await readTraffic(), { ...empty, subs: 1 });
  db.addSubscription('overflow', 'Large usage', [], { upload: Number.MAX_SAFE_INTEGER, download: 1, total: 100 });
  const traffic = await readTraffic();
  assert.equal(traffic.tracked, 1);
  assert.deepEqual(traffic.items, [{ id: 'overflow', name: 'Large usage', used: null, total: 100, expire: 0 }]);
  assert.equal(traffic.used, null);
  assert.equal(traffic.total, 100);
  assert.equal(traffic.pct, null);
});

test('format export can opt into lossless credential-complete nodes only', async t => {
  const db = new MemoryD1();
  t.after(() => db.close());
  db.addNode('complete-ss', { type: 'ss', server: 'complete.example.test', port: 443,
    cipher: 'aes-128-gcm', password: 'synthetic-password' });
  db.addNode('partial-vless', { type: 'vless', server: 'partial.example.test', port: 443,
    uuid: '11111111-1111-4111-8111-111111111111', network: 'ws', path: '/', flow: '' });
  const env = { DB: db } as unknown as Env;
  const context = (path: string) => ({ env, url: new URL(path, 'https://exports.example.invalid'),
    request: new Request(new URL(path, 'https://exports.example.invalid')), data: {} } as Context);
  const regular = await apiRoutes['GET /api/export/yaml'](context('/api/export/yaml'));
  const selected = await apiRoutes['GET /api/export/yaml'](context('/api/export/yaml?readyOnly=1'));
  const regularText = await regular.text(), selectedText = await selected.text();
  assert.match(regularText, /partial-vless/);
  assert.match(selectedText, /complete-ss/);
  assert.doesNotMatch(selectedText, /partial-vless/);
  assert.equal(selected.headers.get('X-Subhub-Export-Selection'), 'ready-only');
  assert.deepEqual(JSON.parse(selected.headers.get('X-Subhub-Export-Excluded') || '{}'),
    { partial: 1, unsupported: 0, missingCredentials: 0 });
  await assert.rejects(apiRoutes['GET /api/export/yaml'](context('/api/export/yaml?readyOnly=0')), /无损导出筛选参数无效/);
});

test('ready-only exports diagnose only active nodes and refresh bodies and exclusions after health changes', async context => {
  const db = new MemoryD1();
  context.after(() => db.close());
  db.excludeDead();
  const detail = { type: 'trojan', server: 'valid.example.invalid', port: 443, password: 'synthetic-password' };
  db.addNode('kept', detail);
  db.addNode('removed', { ...detail, server: 'removed.example.invalid' });
  db.addNode('unsupported', { ...detail, tls: 'false' });
  const cache = new ApplicationCache();
  const env = { DB: db, CLOUD: { memo: cache.memo.bind(cache) } } as unknown as Env;
  const download = async (path: string) => {
    const url = new URL(path, 'https://exports.example.invalid');
    url.searchParams.set('readyOnly', '1');
    const response = await apiRoutes['GET ' + url.pathname]({ env, url, request: new Request(url), data: {} } as Context);
    const text = await response.text();
    return { body: url.searchParams.has('format') ? Buffer.from(text, 'base64').toString('utf8') : text,
      etag: response.headers.get('ETag'), excluded: JSON.parse(response.headers.get('X-Subhub-Export-Excluded')!) };
  };
  const paths = ['/api/export/yaml', '/api/export/singbox', '/api/export/links', '/api/export/links?format=base64'];
  const before = await Promise.all(paths.map(download));
  db.setHealth('removed', 'dead');
  db.setHealth('unsupported', 'alive', 1);
  assert.deepEqual(await Promise.all(paths.map(download)), before);
  invalidateHealthViews(cache);
  for (const [index, path] of paths.entries()) {
    const updated = await download(path);
    assert.match(before[index].body, /removed\.example\.invalid/);
    assert.match(updated.body, /valid\.example\.invalid/);
    assert.doesNotMatch(updated.body, /removed\.example\.invalid/);
    assert.notEqual(updated.etag, before[index].etag);
    assert.deepEqual(before[index].excluded, { partial: 0, unsupported: 1, missingCredentials: 0 });
    assert.deepEqual(updated.excluded, { partial: 0, unsupported: 0, missingCredentials: 0 });
  }
});

for (const firstTarget of ['clash', 'base64']) {
  test(`Base64 preview survives grouped export limits when ${firstTarget} is requested first`, async t => {
    const db = new MemoryD1();
    t.after(() => db.close());
    const nodeIds = Array.from({ length: 201 }, (_, i) => 'shared-' + i);
    for (const id of nodeIds) {
      db.addNode(id, { type: 'ss', server: `${id}.example.invalid`, port: 443,
        cipher: 'aes-128-gcm', password: 'synthetic-password' });
    }
    for (let i = 0; i < 100; i++) db.addSubscription('source-' + i, 'Provider ' + i, nodeIds);
    const cache = new ApplicationCache();
    let previewLoads = 0;
    const env = { DB: db, CLOUD: { memo: (key: string, ttl: number, load: () => Promise<unknown>) =>
      cache.memo(key, ttl, async () => { if (key === 'preview') previewLoads++; return load(); }) } } as unknown as Env;
    const context = (path: string) => ({ env, url: new URL(path, 'https://groups.example.invalid'),
      request: new Request(new URL(path, 'https://groups.example.invalid')), data: {} } as Context);
    const preview = async (target: string) => await (await apiRoutes['GET /api/preview'](
      context('/api/preview?target=' + target))).json() as any;

    if (firstTarget === 'clash') await assert.rejects(preview('clash'), /20,000/);
    const base64 = await preview('base64');
    assert.equal(base64.info.proxy_count, 201);
    assert.equal(base64.info.group_count, 0);
    assert.equal(base64.info.excluded_count, 0);
    assert.equal(base64.info.links_skipped, 0);
    assert.equal(base64.info.singbox_skipped, null);
    assert.deepEqual(base64.groups, []);
    assert.deepEqual(base64.info.countries, []);
    for (const target of ['clash', 'singbox']) await assert.rejects(preview(target), /20,000/);
    assert.equal(previewLoads, 1);
    const encoded = await (await apiRoutes['GET /api/export/links'](
      context('/api/export/links?format=base64'))).text();
    assert.equal(Buffer.from(encoded, 'base64').toString('utf8').trim().split('\n').length, base64.info.proxy_count);

    db.setHealth(nodeIds[0], 'alive', 1);
    invalidateHealthViews(cache);
    const recovered = await preview('singbox');
    assert.equal(recovered.info.proxy_count, 200);
    assert.equal(recovered.info.countries.length, 100);
    assert.equal(recovered.info.excluded_count, 1);
    assert.equal((await preview('clash')).info.proxy_count, 200);
    const updatedLinks = await preview('base64');
    assert.equal(updatedLinks.info.proxy_count, 200);
    assert.equal(updatedLinks.info.singbox_skipped, 0);
    assert.equal(previewLoads, 2);
  });
}

test('Base64 preview skips invalid TLS nodes when structured exports reject them', async t => {
  const db = new MemoryD1();
  t.after(() => db.close());
  db.addNode('valid', { type: 'trojan', server: 'valid.example.invalid', port: 443, password: 'synthetic-password' });
  db.addNode('invalid', { type: 'trojan', server: 'invalid.example.invalid', port: 443, password: 'synthetic-password',
    'skip-cert-verify': 'false' });
  const context = (target: string) => ({ env: { DB: db } as unknown as Env,
    url: new URL('https://groups.example.invalid/api/preview?target=' + target),
    request: new Request('https://groups.example.invalid/api/preview'), data: {} } as Context);
  const base64 = await (await apiRoutes['GET /api/preview'](context('base64'))).json() as any;
  assert.equal(base64.info.proxy_count, 1);
  assert.equal(base64.info.links_skipped, 1);
  assert.equal(base64.info.singbox_skipped, null);
  await assert.rejects(apiRoutes['GET /api/preview'](context('clash')), /TLS/);
});

test('plain and Base64 link downloads reject empty output after every candidate is skipped', async t => {
  const db = new MemoryD1();
  t.after(() => db.close());
  db.addNode('udp-disabled', { type: 'vless', server: 'udp-disabled.example.invalid', port: 443,
    uuid: 'test-uuid-udp-disabled', tls: true, udp: false });
  const context = (path: string) => ({ env: { DB: db } as unknown as Env,
    url: new URL(path, 'https://synthetic.example.invalid'),
    request: new Request(new URL(path, 'https://synthetic.example.invalid')), data: {} } as Context);

  for (const format of ['links', 'base64']) {
    const response = await apiRoutes['GET /api/export/links'](context('/api/export/links?format=' + format));
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ok: false, error: '没有可导出的节点' });
  }
});

test('Clash downloads skip invalid TLS nodes and return validated YAML attachment headers', async t => {
  const db = new MemoryD1();
  t.after(() => db.close());
  db.addNode('valid', { type: 'trojan', server: 'valid.example.invalid', port: 443, password: 'synthetic-password' });
  db.addNode('invalid-tls', { type: 'trojan', server: 'invalid.example.invalid', port: 443,
    password: 'synthetic-password', 'skip-cert-verify': 'false' });
  db.addSubscription('traffic', 'Provider', [], { upload: 20, download: 30, total: 100, expire: 1790000000 });
  const env = { DB: db } as unknown as Env;
  const context = (path: string) => ({ env, url: new URL(path, 'https://groups.example.invalid'),
    request: new Request(new URL(path, 'https://groups.example.invalid')), data: {} } as Context);

  const response = await apiRoutes['GET /api/export/yaml'](context('/api/export/yaml?download=1'));
  const text = await response.text();
  const yaml = parseYAML(text) as Record<string, any>;
  const parsed = parsePayload(text);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'text/yaml; charset=utf-8');
  assert.equal(response.headers.get('Content-Disposition'), 'attachment; filename="subhub-clash.yaml"');
  assert.equal(response.headers.get('Content-Length'), String(new TextEncoder().encode(text).byteLength));
  assert.equal(new TextDecoder().decode(Uint8Array.from(response.headers.get('profile-title')!, character => character.charCodeAt(0))),
    'WZ PROXY 订阅管家');
  assert.equal(response.headers.get('subscription-userinfo'), 'upload=20; download=30; total=100; expire=1790000000');
  assert.equal(yaml.proxies.length, 1);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.kind, 'clash');
  assert.equal(parsed.nodes[0].name, 'valid');

  const inline = await apiRoutes['GET /api/export/yaml'](context('/api/export/yaml'));
  assert.equal(inline.headers.get('Content-Type'), 'text/yaml; charset=utf-8');
  assert.equal(inline.headers.get('Content-Disposition'), null);

  const ambiguous = await apiRoutes['GET /api/export/yaml'](
    context('/api/export/yaml?download=0&download=1')).catch(errorResponse);
  assert.equal(ambiguous.status, 400);
});

for (const change of ['dead', 'disabled'] as const) {
  test(`health ${change} changes refresh package preview along with exported nodes`, async t => {
    const db = new MemoryD1();
    t.after(() => db.close());
    db.excludeDead();
    db.addNode('ech-anytls', { type: 'anytls', server: 'anytls.example.test', port: 443, password: 'synthetic-password',
      sni: 'tls.example.test', 'ech-opts': { enable: true, config: 'c3ludGhldGljLWVjaC1jb25maWc=' } });
    db.addNode('keep-trojan', { type: 'trojan', server: 'keep.example.test', port: 443, password: 'synthetic-password' });
    const cache = new ApplicationCache();
    const env = { DB: db, CLOUD: { memo: cache.memo.bind(cache) } } as unknown as Env;
    const context = (path: string) => ({ env, url: new URL(path, 'https://preview.example.test'),
      request: new Request(new URL(path, 'https://preview.example.test')), data: {} } as Context);
    const preview = async () => (await (await apiRoutes['GET /api/preview'](context('/api/preview'))).json()) as {
      info: { proxy_count: number; singbox_skipped: number; links_skipped: number } };
    const before = await preview();
    assert.equal(before.info.proxy_count, 2);
    assert.equal(before.info.links_skipped, 1);

    // Match an in-progress scheduler health batch: invalidate only health views.
    db.setHealth('ech-anytls', change === 'dead' ? 'dead' : 'alive', change === 'disabled' ? 1 : 0);
    invalidateHealthViews(cache);
    const after = await preview();
    assert.equal(after.info.proxy_count, 1);
    assert.equal(after.info.links_skipped, 0);
    const links = await (await apiRoutes['GET /api/export/links'](context('/api/export/links'))).text();
    assert.equal(links.trim().split('\n').length, after.info.proxy_count);
    assert.match(links, /^trojan:\/\//);
  });
}

test('protocol distribution endpoint restricts access and reports enabled normalized types', async t => {
  const db = new MemoryD1();
  t.after(() => db.close());
  db.addNode('vless-a', { type: 'VLESS', server: 'vless-a.example.test', port: 443 });
  db.addNode('vless-b', { type: 'vless', server: 'vless-b.example.test', port: 443 });
  db.addNode('hysteria', { type: 'hysteria2', server: 'hysteria.example.test', port: 443 });
  db.addNode('disabled', { type: 'trojan', server: 'disabled.example.test', port: 443 }, { disabled: 1 });
  const env = { DB: db } as unknown as Env;
  const context = (role: 'admin' | 'user' | null) => {
    const url = new URL('https://overview.example.test/api/overview/protocol-distribution');
    return { env, url, request: new Request(url), data: {},
      session: role ? { id: 'synthetic-user', username: 'synthetic', role, version: 'synthetic-version' } : undefined } as Context;
  };

  assert.equal((await apiRoutes['GET /api/overview/protocol-distribution'](context(null))).status, 401);
  assert.equal((await apiRoutes['GET /api/overview/protocol-distribution'](context('user'))).status, 403);
  const response = await apiRoutes['GET /api/overview/protocol-distribution'](context('admin'));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, total: 3, protocols: [
    { type: 'vless', count: 2, share: 0.667 },
    { type: 'hysteria2', count: 1, share: 0.333 },
  ] });
});
