import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import { SECURITY_CSP } from '../src/util';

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
const { default: gateway } = await import('../src/index');
const { applicationFetch } = await import('../src/application');

function fixture() {
  const assets: string[] = [], requests: string[] = [];
  let unavailable = false;
  const env = {
    ASSETS: { async fetch(request: Request) {
      const path = new URL(request.url).pathname;
      assets.push(path);
      if (unavailable) throw new Error('private-asset-internal-error');
      if (path === '/' || path === '/index.html') return new Response('<title>中文面板</title>', {
        headers: { 'Content-Type': 'text/html', 'Cache-Control': 'public, max-age=0' },
      });
      if (path === '/app.js') return new Response('const app = true;', { headers: { 'Content-Type': 'application/javascript' } });
      return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
    } },
    COORDINATOR: { getByName(name: string) {
      assert.equal(name, 'subhub-v1');
      return { async fetch(request: Request) {
        requests.push(new URL(request.url).pathname);
        if (unavailable) throw new Error('private-coordinator-internal-error');
        return Response.json({ ok: false, error: '接口不存在' }, { status: 404 });
      } };
    } },
  } as unknown as Parameters<typeof gateway.fetch>[1];
  return { env, assets, requests, unavailable: () => { unavailable = true; } };
}

function assertSecurity(response: Response, https = true) {
  assert.equal(response.headers.get('Content-Security-Policy'), SECURITY_CSP);
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
  assert.equal(response.headers.get('Strict-Transport-Security'), https ? 'max-age=31536000' : null);
}

test('gateway sends UTF-8 HTML and HTTPS security headers while preserving static caching and script MIME', async () => {
  const { env } = fixture();
  const response = await gateway.fetch(new Request('https://panel.example.invalid/'), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'text/html; charset=utf-8');
  assert.equal(await response.text(), '<title>中文面板</title>');
  assert.equal(response.headers.get('Cache-Control'), 'public, max-age=0');
  assertSecurity(response);
  const script = await gateway.fetch(new Request('https://panel.example.invalid/static/app.js'), env);
  assert.equal(script.status, 200);
  assert.equal(script.headers.get('Content-Type'), 'application/javascript');
  assertSecurity(script);
});

test('unknown pages and missing assets keep 404 instead of a successful homepage', async () => {
  const { env, assets } = fixture();
  for (const path of ['/does-not-exist', '/missing.js', '/static/missing.css']) {
    const response = await gateway.fetch(new Request('https://panel.example.invalid' + path), env);
    assert.equal(response.status, 404, path);
    assert.equal(await response.text(), 'Not found');
    assertSecurity(response);
  }
  assert.deepEqual(assets, ['/does-not-exist', '/missing.js', '/missing.css']);
});

test('bare API and subscription roots use backend errors without requesting static HTML', async () => {
  const { env, assets, requests } = fixture();
  for (const path of ['/api', '/api/', '/api/missing', '/sub', '/sub/', '/sub/missing']) {
    const response = await gateway.fetch(new Request('https://panel.example.invalid' + path), env);
    assert.equal(response.status, 404, path);
    assert.match(response.headers.get('Content-Type') || '', /^application\/json/);
    assertSecurity(response);
  }
  assert.deepEqual(assets, []);
  assert.deepEqual(requests, ['/api', '/api/', '/api/missing', '/sub', '/sub/', '/sub/missing']);
});

test('gateway HEAD responses preserve status and headers with no response body', async () => {
  const { env } = fixture();
  for (const [path, status] of [['/', 200], ['/missing.js', 404], ['/api/missing', 404]] as const) {
    const response = await gateway.fetch(new Request('https://panel.example.invalid' + path, { method: 'HEAD' }), env);
    assert.equal(response.status, status);
    assert.equal(await response.text(), '');
    assertSecurity(response);
  }
});

test('gateway HEAD cancels the discarded response stream without awaiting it', async () => {
  let cancelled = false;
  const upstream = new Response(new ReadableStream<Uint8Array>({
    cancel() { cancelled = true; return new Promise<void>(() => {}); },
  }));
  const env = { ASSETS: { async fetch() { return upstream; } } } as never;
  const response = await gateway.fetch(new Request('https://panel.example.invalid/', { method: 'HEAD' }), env);
  assert.equal(response.body, null);
  assert.equal(cancelled, true);
});

test('HTTPS backend and asset failures receive protected 503 responses without exposing internals', async () => {
  const view = fixture();
  view.unavailable();
  for (const path of ['/api/me', '/api/v1/me', '/sub/missing', '/']) {
    const response = await gateway.fetch(new Request('https://panel.example.invalid' + path), view.env);
    assert.equal(response.status, 503);
    assertSecurity(response);
    assert.equal(response.headers.get('X-Subhub-API-Version'), path.startsWith('/api/') ? '1' : null, path);
    assert.equal(response.headers.get('Cache-Control'), 'no-store, private');
    assert.doesNotMatch(await response.text(), /private-(asset|coordinator)-internal-error/);
  }
});

test('HTTP development responses omit HSTS, including application errors', async () => {
  const { env } = fixture();
  const response = await gateway.fetch(new Request('http://127.0.0.1:8797/'), env);
  assertSecurity(response, false);
  const httpError = await applicationFetch(new Request('http://127.0.0.1:8797/api/missing'), {} as never);
  assert.equal(httpError.status, 404);
  assertSecurity(httpError, false);
  const httpsError = await applicationFetch(new Request('https://panel.example.invalid/api/missing'), {} as never);
  assert.equal(httpsError.status, 404);
  assertSecurity(httpsError);
});

test('deployment invokes the gateway for every request and disables hash-router history fallback', () => {
  const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  assert.equal(config.assets.run_worker_first, true);
  assert.equal(config.assets.not_found_handling, 'none');
});
