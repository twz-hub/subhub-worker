import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {
      url: 'data:text/javascript,export class DurableObject{}', shortCircuit: true
    };
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { default: worker } = await import('../src/index');

test('healthz handles GET and HEAD without touching any binding', async () => {
  const env = new Proxy({}, { get() { throw new Error('BINDING_ACCESSED'); } });
  for (const method of ['GET', 'HEAD']) {
    const response = await worker.fetch(new Request('https://health.example.invalid/healthz', { method }), env as never);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store, private');
    assert.equal(response.headers.get('Strict-Transport-Security'), 'max-age=31536000');
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    if (method === 'GET') assert.deepEqual(await response.json(), { ok: true, service: 'subhub-worker', scope: 'worker' });
    else assert.equal(await response.text(), '');
  }
});

test('healthz rejects writes without touching bindings', async () => {
  const env = new Proxy({}, { get() { throw new Error('BINDING_ACCESSED'); } });
  const response = await worker.fetch(new Request('https://health.example.invalid/healthz', { method: 'POST' }), env as never);
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('Allow'), 'GET, HEAD');
});
