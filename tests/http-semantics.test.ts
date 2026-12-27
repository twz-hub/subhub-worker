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
const { applicationFetch } = await import('../src/application.ts');

const env = {} as never;

test('method-not-allowed responses advertise the methods accepted by known paths', async () => {
  for (const [method, path, allow] of [
    ['HEAD', '/api/me', 'GET'],
    ['OPTIONS', '/api/me', 'GET'],
    ['HEAD', '/sub/test-token', 'GET'],
    ['OPTIONS', '/sub/test-token', 'GET'],
  ] as const) {
    const response = await applicationFetch(new Request(`https://panel.example.invalid${path}`, { method }), env);
    assert.equal(response.status, 405, `${method} ${path}`);
    assert.equal(response.headers.get('Allow'), allow, `${method} ${path}`);
  }
});
