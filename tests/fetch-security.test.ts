import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchSubscription } from '../src/fetch.ts';
import { PublicError } from '../src/util.ts';
import { syntheticEgress } from './helpers/synthetic-egress.ts';

const environment = { REMOTE_HTTP_ENABLED: 'true', EGRESS: syntheticEgress };

type FetchCall = { url: URL; headers: Headers; redirect: RequestRedirect | undefined };

async function withMockFetch(
  resolver: (hostname: string, type: 'A' | 'AAAA') => unknown,
  upstream: (url: URL, init: RequestInit | undefined, calls: FetchCall[]) => Response,
  action: (calls: FetchCall[]) => Promise<void>,
) {
  const originalFetch = globalThis.fetch;
  const calls: FetchCall[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === 'https://cloudflare-dns.com') {
      const type = url.searchParams.get('type');
      assert.ok(type === 'A' || type === 'AAAA');
      const answer = resolver(url.searchParams.get('name')!, type);
      return Response.json({ Status: 0, ...(answer === undefined ? {} : { Answer: answer }) });
    }
    calls.push({ url, headers: new Headers(init?.headers), redirect: init?.redirect });
    return upstream(url, init, calls);
  };
  try { await action(calls); }
  finally { globalThis.fetch = originalFetch; }
}

function publicAnswer(type: 'A' | 'AAAA') {
  return type === 'A' ? [{ type: 1, data: '93.184.216.34' }] : undefined;
}

test('rejects malformed DNS answer records before connecting upstream', async () => {
  await withMockFetch(
    (_hostname, type) => type === 'A' ? [{ type: 1, data: 'not-an-ip' }] : undefined,
    () => { throw new Error('upstream must not be reached'); },
    async calls => {
      await assert.rejects(fetchSubscription(environment, 'https://subscription.example.test/feed'), /DNS 响应无效/);
      assert.equal(calls.length, 0);
    },
  );
});

test('blocks documentation-range DNS answers before connecting upstream', async () => {
  await withMockFetch(
    (_hostname, type) => type === 'A' ? [{ type: 1, data: '192.0.2.123' }] : undefined,
    () => { throw new Error('upstream must not be reached'); },
    async calls => {
      await assert.rejects(fetchSubscription(environment, 'https://subscription.example.test/feed'), /内网或保留地址/);
      assert.equal(calls.length, 0);
    },
  );
});

test('blocks mixed public and private DNS answers before connecting upstream', async () => {
  await withMockFetch(
    (_hostname, type) => type === 'A'
      ? [...publicAnswer('A')!, { type: 1, data: '10.0.0.8' }]
      : undefined,
    () => { throw new Error('upstream must not be reached'); },
    async calls => {
      await assert.rejects(fetchSubscription(environment, 'https://subscription.example.test/feed'), /内网或保留地址/);
      assert.equal(calls.length, 0);
    },
  );
});

test('rejects malformed AAAA records before connecting upstream', async () => {
  await withMockFetch(
    (_hostname, type) => type === 'AAAA' ? [{ type: 28, data: '2606:4700::not-ip' }] : publicAnswer(type),
    () => { throw new Error('upstream must not be reached'); },
    async calls => {
      await assert.rejects(fetchSubscription(environment, 'https://subscription.example.test/feed'), /DNS 响应无效/);
      assert.equal(calls.length, 0);
    },
  );
});

test('cross-origin redirects do not forward caller supplied headers', async () => {
  await withMockFetch(
    (_hostname, type) => publicAnswer(type),
    (url, _init, calls) => calls.length === 1
      ? new Response(null, { status: 302, headers: { Location: 'https://cdn.example.test/feed' } })
      : new Response('nodes', { status: 200 }),
    async calls => {
      const result = await fetchSubscription(environment, 'https://subscription.example.test/feed', {
        headers: { Authorization: 'Bearer local-secret', 'X-Import-Key': 'local-secret' },
      });
      assert.equal(result.text, 'nodes');
      assert.equal(calls.length, 2);
      assert.equal(calls[0].headers.get('Authorization'), 'Bearer local-secret');
      assert.equal(calls[0].headers.get('X-Import-Key'), 'local-secret');
      assert.equal(calls[1].headers.has('Authorization'), false);
      assert.equal(calls[1].headers.has('X-Import-Key'), false);
      assert.equal(calls[1].headers.get('User-Agent'), 'clash-verge/v2.0.0 SubHub-Worker');
      assert.equal(calls.every(call => call.redirect === 'manual'), true);
    },
  );
});

test('private redirect destinations are rejected before the redirected request', async () => {
  await withMockFetch(
    (_hostname, type) => publicAnswer(type),
    () => new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/admin' } }),
    async calls => {
      await assert.rejects(fetchSubscription(environment, 'https://subscription.example.test/feed'), /公网 HTTP\/HTTPS 地址/);
      assert.equal(calls.length, 1);
    },
  );
});

test('malformed redirect locations become upstream errors without a second request', async () => {
  await withMockFetch(
    (_hostname, type) => publicAnswer(type),
    () => new Response(null, { status: 302, headers: { Location: 'http://[' } }),
    async calls => {
      await assert.rejects(fetchSubscription(environment, 'https://subscription.example.test/feed'),
        error => error instanceof PublicError && error.message === '远程服务重定向地址无效');
      assert.equal(calls.length, 1);
    },
  );
});

test('HTTPS redirects cannot downgrade to HTTP', async () => {
  await withMockFetch(
    (_hostname, type) => publicAnswer(type),
    () => new Response(null, { status: 302, headers: { Location: 'http://subscription.example.test/feed' } }),
    async calls => {
      await assert.rejects(fetchSubscription(environment, 'https://subscription.example.test/feed'), /不允许从 HTTPS 降级到 HTTP/);
      assert.equal(calls.length, 1);
    },
  );
});

test('rechecks DNS after redirects and rejects a hostname resolving to a private address', async () => {
  await withMockFetch(
    (hostname, type) => hostname === 'cdn.example.test' && type === 'A'
      ? [{ type: 1, data: '10.0.0.8' }]
      : publicAnswer(type),
    () => new Response(null, { status: 302, headers: { Location: 'https://cdn.example.test/feed' } }),
    async calls => {
      await assert.rejects(fetchSubscription(environment, 'https://subscription.example.test/feed'), /内网或保留地址/);
      assert.equal(calls.length, 1);
    },
  );
});

test('retries one transient upstream failure inside the deadline and rechecks the destination', async () => {
  await withMockFetch(
    (_hostname, type) => publicAnswer(type),
    (_url, _init, calls) => calls.length === 1
      ? new Response(null, { status: 503 })
      : new Response('recovered feed', { status: 200 }),
    async calls => {
      const result = await fetchSubscription(environment, 'https://subscription.example.test/feed');
      assert.equal(result.text, 'recovered feed');
      assert.equal(calls.length, 2);
      assert.ok(calls.every(call => call.redirect === 'manual'));
    },
  );
});

test('does not retry permanent upstream errors', async () => {
  await withMockFetch(
    (_hostname, type) => publicAnswer(type),
    () => new Response(null, { status: 500 }),
    async calls => {
      await assert.rejects(fetchSubscription(environment, 'https://subscription.example.test/feed'), /HTTP 500/);
      assert.equal(calls.length, 1);
    },
  );
});

test('retries one transient transport exception without leaving its explicit egress transport', async () => {
  await withMockFetch(
    (_hostname, type) => publicAnswer(type),
    (_url, _init, calls) => {
      if (calls.length === 1) throw new TypeError('synthetic upstream reset');
      return new Response('recovered feed', { status: 200 });
    },
    async calls => {
      const result = await fetchSubscription(environment, 'https://subscription.example.test/feed');
      assert.equal(result.text, 'recovered feed');
      assert.equal(calls.length, 2);
    },
  );
});

test('response body stream failures become bounded public errors without retrying', async () => {
  await withMockFetch(
    (_hostname, type) => publicAnswer(type),
    () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new TypeError('synthetic body reset')); },
    })),
    async calls => {
      await assert.rejects(fetchSubscription(environment, 'https://subscription.example.test/feed'),
        error => error instanceof PublicError && error.message === '无法连接远程服务或请求超时' &&
          !error.message.includes('synthetic body reset'));
      assert.equal(calls.length, 1);
    },
  );
});
