import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { fetchSubscription, MAX_BODY } from '../src/fetch.ts';
import type { RemoteHttpEgress, RemoteHttpPolicy } from '../src/outbound-policy.ts';

const FEED = 'https://provider.example.invalid/feed';

function resolverOnly(t: TestContext) {
  const queries: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    queries.push(url);
    assert.equal(url.origin, 'https://cloudflare-dns.com', 'global fetch must never receive a subscription target');
    assert.equal(url.pathname, '/dns-query');
    assert.equal(init?.redirect, 'manual');
    return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A'
      ? [{ type: 1, data: '93.184.216.34' }] : [] });
  });
  return queries;
}

function enabled(egress: RemoteHttpEgress): RemoteHttpPolicy {
  return { REMOTE_HTTP_ENABLED: 'true', EGRESS: egress };
}

test('enabled HTTP without a valid egress binding fails before URL parsing or any DNS request', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('UNEXPECTED_GLOBAL_FETCH'); });
  for (const egress of [undefined, null, false, 'binding', [], {}, { fetch: null }, { fetch: 'fetch' }]) {
    for (const input of [FEED, 'https://93.184.216.34/feed', 'invalid']) {
      const env = { REMOTE_HTTP_ENABLED: 'true', EGRESS: egress } as unknown as RemoteHttpPolicy;
      await assert.rejects(fetchSubscription(env, input), /安全出站服务未配置/);
    }
  }
  assert.equal(calls, 0);
});

test('hostname, public IPv4 and IPv6 requests use only the bound egress method', async t => {
  const queries = resolverOnly(t), targets: string[] = [];
  const egress: RemoteHttpEgress = {
    async fetch(input, init) {
      assert.equal(this, egress, 'Fetcher methods must retain their binding receiver');
      assert.equal(init?.redirect, 'manual');
      assert.ok(init?.signal instanceof AbortSignal);
      assert.equal(init.signal.aborted, false);
      targets.push(String(input));
      return new Response('synthetic feed', { headers: { 'subscription-userinfo': 'upload=1;download=2;total=10' } });
    },
  };
  for (const target of [FEED, 'https://93.184.216.34/feed', 'https://[2606:4700::1111]/feed']) {
    const result = await fetchSubscription(enabled(egress), target);
    assert.equal(result.text, 'synthetic feed');
    assert.equal(result.headers.get('subscription-userinfo'), 'upload=1;download=2;total=10');
  }
  assert.deepEqual(targets, [FEED, 'https://93.184.216.34/feed', 'https://[2606:4700::1111]/feed']);
  assert.equal(queries.length, 2, 'only the hostname requires the fixed DoH resolver');
});

test('each redirect remains on egress while origin-scoped credentials are removed', async t => {
  const queries = resolverOnly(t), targets: string[] = [];
  const egress: RemoteHttpEgress = {
    async fetch(input, init) {
      assert.equal(this, egress);
      assert.equal(init?.redirect, 'manual');
      const headers = new Headers(init?.headers);
      targets.push(String(input));
      if (targets.length === 1) {
        assert.equal(headers.get('Authorization'), 'Bearer synthetic-only');
        return new Response(null, { status: 302, headers: { Location: '/second' } });
      }
      if (targets.length === 2) {
        assert.equal(headers.get('Authorization'), 'Bearer synthetic-only');
        return new Response(null, { status: 307, headers: { Location: 'https://cdn.example.invalid/final' } });
      }
      assert.equal(headers.has('Authorization'), false);
      assert.equal(headers.has('X-Import-Key'), false);
      return new Response('nodes');
    },
  };
  const result = await fetchSubscription(enabled(egress), FEED, {
    headers: { Authorization: 'Bearer synthetic-only', 'X-Import-Key': 'synthetic-only' },
  });
  assert.equal(result.text, 'nodes');
  assert.deepEqual(targets, [FEED, 'https://provider.example.invalid/second', 'https://cdn.example.invalid/final']);
  assert.equal(queries.length, 6);
});

test('an egress exception rejects without a global-fetch fallback or leaking provider details', async t => {
  const queries = resolverOnly(t);
  let calls = 0;
  const egress: RemoteHttpEgress = {
    async fetch() { calls++; throw new Error('Gateway policy blocked synthetic-secret'); },
  };
  await assert.rejects(fetchSubscription(enabled(egress), FEED), error => {
    assert.match((error as Error).message, /无法连接远程服务或请求超时/);
    assert.doesNotMatch((error as Error).message, /Gateway|synthetic-secret/);
    return true;
  });
  assert.equal(calls, 1);
  assert.equal(queries.length, 2);
});

test('an egress block response is rejected without fetching the target again', async t => {
  resolverOnly(t);
  let calls = 0, cancelled = false;
  const egress: RemoteHttpEgress = {
    async fetch() {
      calls++;
      return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 403 });
    },
  };
  await assert.rejects(fetchSubscription(enabled(egress), FEED), /远程服务返回 HTTP 403/);
  assert.equal(calls, 1);
  assert.equal(cancelled, true);
});

test('a timed-out egress header request aborts and cancels a response arriving after the deadline', async t => {
  resolverOnly(t);
  let finish!: (response: Response) => void, signal: AbortSignal | null | undefined, cancelled = false;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  const egress: RemoteHttpEgress = {
    async fetch(_input, init) { signal = init?.signal; return pending; },
  };
  await assert.rejects(fetchSubscription(enabled(egress), FEED, { timeout: 25 }), /请求超时/);
  assert.equal(signal?.aborted, true);
  finish(new Response(new ReadableStream({ cancel() { cancelled = true; } })));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(cancelled, true);
});

test('an egress response body remains within the shared deadline', async t => {
  resolverOnly(t);
  let cancelled = false;
  const egress: RemoteHttpEgress = {
    async fetch() {
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode('partial')); },
        cancel() { cancelled = true; },
      }));
    },
  };
  await assert.rejects(fetchSubscription(enabled(egress), FEED, { timeout: 25 }), /请求超时/);
  assert.equal(cancelled, true);
});

test('oversized egress bodies are cancelled without waiting for an untrusted cancellation hook', async t => {
  resolverOnly(t);
  let cancelled = false;
  const egress: RemoteHttpEgress = {
    async fetch() {
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(MAX_BODY + 1)); },
        cancel() { cancelled = true; return new Promise<void>(() => {}); },
      }));
    },
  };
  await assert.rejects(fetchSubscription(enabled(egress), FEED), /响应超过/);
  assert.equal(cancelled, true);
});
