import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchSubscription, MAX_DNS_ANSWERS, MAX_DNS_BODY, readLimited } from '../src/fetch.ts';

const PUBLIC_A = [{ type: 1, data: '93.184.216.34' }];

async function withTransport(action: () => Promise<void>, transport: typeof fetch) {
  const original = globalThis.fetch;
  globalThis.fetch = transport;
  try { await action(); }
  finally { globalThis.fetch = original; }
}

function hostname(input: Parameters<typeof fetch>[0]) {
  return new URL(input instanceof Request ? input.url : String(input));
}

function dns(input: Parameters<typeof fetch>[0]) {
  const url = hostname(input);
  return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A' ? PUBLIC_A : [] });
}

test('outbound DNS rejects malformed root values and excessive answer records without upstream access', async () => {
  for (const value of [null, [], 0, 'dns', {}, { Status: '0' },
    { Status: 0, Answer: Array.from({ length: MAX_DNS_ANSWERS + 1 }, () => PUBLIC_A[0]) }]) {
    let upstream = 0;
    await withTransport(async () => {
      await assert.rejects(fetchSubscription({ REMOTE_HTTP_ENABLED: 'true' }, 'https://synthetic.example.invalid/feed'), /DNS 响应无效/);
      assert.equal(upstream, 0);
    }, async input => {
      if (hostname(input).hostname === 'cloudflare-dns.com') return Response.json(value);
      upstream++;
      throw new Error('must not connect upstream');
    });
  }
});

test('outbound DNS bounds actual streamed bytes before parsing JSON', async () => {
  let upstream = 0, cancelled = 0;
  await withTransport(async () => {
    await assert.rejects(fetchSubscription({ REMOTE_HTTP_ENABLED: 'true' }, 'https://synthetic.example.invalid/feed'), /DNS 响应无效/);
    assert.equal(upstream, 0);
    assert.ok(cancelled > 0);
  }, async input => {
    if (hostname(input).hostname !== 'cloudflare-dns.com') {
      upstream++;
      throw new Error('must not connect upstream');
    }
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(MAX_DNS_BODY + 1)); },
      cancel() { cancelled++; },
    }));
  });
});

test('DNS answer screening normalizes whitespace before testing private IPv4 or IPv6 literals', async () => {
  for (const address of [' 10.0.0.1 ', '\t127.0.0.1\n', ' 169.254.1.1 ', ' fc00::1 ', ' ::1 ']) {
    let upstreamCalls = 0;
    await withTransport(async () => {
      await assert.rejects(fetchSubscription({ REMOTE_HTTP_ENABLED: 'true' }, 'https://synthetic.example.invalid/feed'), /内网或保留地址/);
      assert.equal(upstreamCalls, 0);
    }, async input => {
      if (hostname(input).hostname !== 'cloudflare-dns.com') {
        upstreamCalls++;
        return new Response('must not reach upstream');
      }
      const type = hostname(input).searchParams.get('type');
      return Response.json({ Status: 0, Answer: type === 'A' ? [...PUBLIC_A,
        ...(address.includes(':') ? [] : [{ type: 1, data: address }])]
        : address.includes(':') ? [{ type: 28, data: address }] : [] });
    });
  }
});

test('whitespace around valid public DNS literals remains compatible', async () => {
  let upstreamCalls = 0;
  await withTransport(async () => {
    const result = await fetchSubscription({ REMOTE_HTTP_ENABLED: 'true' }, 'https://synthetic.example.invalid/feed');
    assert.equal(result.text, 'synthetic nodes');
    assert.equal(upstreamCalls, 1);
  }, async input => {
    if (hostname(input).hostname === 'cloudflare-dns.com') {
      return Response.json({ Status: 0, Answer: hostname(input).searchParams.get('type') === 'A'
        ? [{ type: 1, data: ' 93.184.216.34 ' }] : [{ type: 28, data: ' 2606:4700::1111 ' }] });
    }
    upstreamCalls++;
    return new Response('synthetic nodes');
  });
});

test('outbound DNS cancels a response rejected by its declared size or status', async () => {
  for (const options of [{ status: 503 }, { status: 302, headers: { Location: 'https://other.example.invalid/dns' } },
    { headers: { 'Content-Length': String(MAX_DNS_BODY + 1) } }]) {
    let cancelled = 0;
    await withTransport(async () => {
      await assert.rejects(fetchSubscription({ REMOTE_HTTP_ENABLED: 'true' }, 'https://synthetic.example.invalid/feed'), /DNS 响应无效|无法验证/);
      assert.ok(cancelled > 0);
    }, async input => {
      assert.equal(hostname(input).hostname, 'cloudflare-dns.com');
      return new Response(new ReadableStream({ cancel() { cancelled++; } }), options);
    });
  }
});

test('resolver requests use Workers-supported manual redirects and never follow a resolver redirect', async () => {
  let calls = 0;
  await withTransport(async () => {
    await assert.rejects(fetchSubscription({ REMOTE_HTTP_ENABLED: 'true' }, 'https://synthetic.example.invalid/feed'), /无法验证/);
    assert.equal(calls, 2);
  }, async (input, options) => {
    assert.equal(hostname(input).hostname, 'cloudflare-dns.com');
    assert.equal(options?.redirect, 'manual');
    calls++;
    return new Response(null, { status: 302, headers: { Location: 'https://unexpected.example.invalid/dns' } });
  });
});

test('the whole outbound budget cancels a DNS body which never ends', async () => {
  let upstream = 0, cancelled = 0;
  await withTransport(async () => {
    await assert.rejects(fetchSubscription({ REMOTE_HTTP_ENABLED: 'true' }, 'https://synthetic.example.invalid/feed', { timeout: 25 }), /超时|DNS 响应无效/);
    assert.equal(upstream, 0);
    assert.equal(cancelled, 2);
  }, async input => {
    if (hostname(input).hostname !== 'cloudflare-dns.com') {
      upstream++;
      throw new Error('must not connect upstream');
    }
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{')); },
      cancel() { cancelled++; },
    }));
  });
});

test('the whole outbound budget cancels an upstream body which never ends', async () => {
  let cancelled = false;
  await withTransport(async () => {
    await assert.rejects(fetchSubscription({ REMOTE_HTTP_ENABLED: 'true' }, 'https://synthetic.example.invalid/feed', { timeout: 25 }), /请求超时/);
    assert.equal(cancelled, true);
  }, async input => {
    if (hostname(input).hostname === 'cloudflare-dns.com') return dns(input);
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('partial')); },
      cancel() { cancelled = true; },
    }));
  });
});

test('outbound fetch aborts a pending header request and closes a response delivered after its deadline', async () => {
  let signal: AbortSignal | undefined, finish!: (value: Response) => void, cancelled = false;
  const late = new Promise<Response>(resolve => { finish = resolve; });
  await withTransport(async () => {
    await assert.rejects(fetchSubscription({ REMOTE_HTTP_ENABLED: 'true' }, 'https://synthetic.example.invalid/feed', { timeout: 25 }), /请求超时/);
    assert.equal(signal?.aborted, true);
    finish(new Response(new ReadableStream({ cancel() { cancelled = true; } })));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(cancelled, true);
  }, async (input, options) => {
    if (hostname(input).hostname === 'cloudflare-dns.com') return dns(input);
    signal = options?.signal ?? undefined;
    return late;
  });
});

test('oversized stream cancellation does not await an untrusted hanging cancel hook', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(2)); },
    cancel() { cancelled = true; return new Promise<void>(() => {}); },
  });
  await assert.rejects(readLimited(body, 1), /响应超过/);
  assert.equal(cancelled, true);
});

test('a redirect does not wait forever for the previous response cancel hook', async () => {
  let upstreamCalls = 0, cancelled = false;
  await withTransport(async () => {
    const result = await fetchSubscription({ REMOTE_HTTP_ENABLED: 'true' }, 'https://synthetic.example.invalid/feed');
    assert.equal(result.text, 'synthetic nodes');
    assert.equal(upstreamCalls, 2);
    assert.equal(cancelled, true);
  }, async input => {
    if (hostname(input).hostname === 'cloudflare-dns.com') return dns(input);
    if (++upstreamCalls > 1) return new Response('synthetic nodes');
    return new Response(new ReadableStream({ cancel() { cancelled = true; return new Promise<void>(() => {}); } }),
      { status: 302, headers: { Location: 'https://synthetic.example.invalid/second' } });
  });
});

test('a successful bounded fetch retains ordinary subscription contents and response headers', async () => {
  await withTransport(async () => {
    const result = await fetchSubscription({ REMOTE_HTTP_ENABLED: 'true' }, 'https://synthetic.example.invalid/feed');
    assert.equal(result.text, 'synthetic nodes');
    assert.equal(result.headers.get('subscription-userinfo'), 'upload=1;download=2;total=10');
  }, async input => hostname(input).hostname === 'cloudflare-dns.com' ? dns(input)
    : new Response('synthetic nodes', { headers: { 'subscription-userinfo': 'upload=1;download=2;total=10' } }));
});
