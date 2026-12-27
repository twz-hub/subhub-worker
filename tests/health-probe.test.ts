import assert from 'node:assert/strict';
import test from 'node:test';
import { probeTcpHost, resolvePublicProbeAddresses, type ProbeSocket } from '../src/health-probe.ts';
import { MAX_DNS_BODY } from '../src/fetch.ts';

type FetchCall = { url: URL; redirect: RequestRedirect | undefined };

async function withDnsMock(
  answer: (hostname: string, type: 'A' | 'AAAA') => unknown,
  action: () => Promise<void>,
) {
  const originalFetch = globalThis.fetch;
  const calls: FetchCall[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push({ url, redirect: init?.redirect });
    assert.equal(init?.redirect, 'manual');
    if (url.origin !== 'https://cloudflare-dns.com') throw new Error('unexpected network request');
    const type = url.searchParams.get('type');
    assert.ok(type === 'A' || type === 'AAAA');
    const records = answer(url.searchParams.get('name')!, type);
    return Response.json({ Status: 0, ...(records === undefined ? {} : { Answer: records }) });
  };
  try { await action(); } finally { globalThis.fetch = originalFetch; }
}

class FakeSocket implements ProbeSocket {
  readonly closed: Promise<unknown>;
  private readonly finish: (value?: unknown) => void;
  closedState = false;
  constructor(readonly opened: Promise<unknown>) {
    this.closed = new Promise(resolve => { this.finish = resolve; });
  }
  async close() { this.closedState = true; this.finish(undefined); }
}

test('resolves only public numeric addresses and rejects private DNS answers', async () => {
  await withDnsMock(
    (_hostname, type) => type === 'A' ? [{ type: 1, data: '93.184.216.34' }] : undefined,
    async () => assert.deepEqual(await resolvePublicProbeAddresses('edge.example.test'), ['93.184.216.34']),
  );
  await withDnsMock(
    (_hostname, type) => type === 'A' ? [{ type: 1, data: '10.0.0.8' }] : undefined,
    async () => await assert.rejects(resolvePublicProbeAddresses('edge.example.test'), /PROBE_TARGET_RESTRICTED/),
  );
});

test('normalizes DNS address whitespace before deduplication and socket connection', async () => {
  await withDnsMock(
    (_hostname, type) => type === 'A'
      ? [{ type: 1, data: ' 93.184.216.34\t' }, { type: 1, data: '93.184.216.34' }]
      : [{ type: 28, data: '\t2606:4700:4700::1111 ' }],
    async () => {
      assert.deepEqual(await resolvePublicProbeAddresses('edge.example.test'), [
        '93.184.216.34', '2606:4700:4700::1111',
      ]);
      const connected: string[] = [];
      const result = await probeTcpHost('edge.example.test', 443, 3, hostname => {
        connected.push(hostname);
        return new FakeSocket(Promise.resolve());
      });
      assert.equal(result.alive, true);
      assert.deepEqual(connected, ['93.184.216.34']);
    },
  );
});

test('rejects mixed public and whitespace-padded private DNS answers before connecting', async () => {
  let attempts = 0;
  for (const address of ['\t10.0.0.8 ', ' fd00::1\t']) {
    const privateType = address.includes(':') ? 'AAAA' : 'A';
    await withDnsMock(
      (_hostname, type) => [
        ...(type === 'A' ? [{ type: 1, data: '93.184.216.34' }] : []),
        ...(type === privateType ? [{ type: type === 'A' ? 1 : 28, data: address }] : []),
      ],
      async () => {
        await assert.rejects(resolvePublicProbeAddresses('edge.example.test'), /PROBE_TARGET_RESTRICTED/);
        const result = await probeTcpHost('edge.example.test', 443, 3, () => {
          attempts++;
          return new FakeSocket(Promise.resolve());
        });
        assert.deepEqual(result, { alive: null, ms: null, reason: 'platform_restricted' });
      },
    );
  }
  assert.equal(attempts, 0);
});

test('bounds DoH response bytes before JSON parsing and cancels oversized bodies', async () => {
  const originalFetch = globalThis.fetch;
  let cancelled = 0;
  globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new Uint8Array(MAX_DNS_BODY + 1)); },
    cancel() { cancelled++; },
  }));
  try {
    await assert.rejects(resolvePublicProbeAddresses('edge.example.test'), /DNS_RESPONSE_INVALID/);
  } finally { globalThis.fetch = originalFetch; }
  assert.ok(cancelled > 0);
});

test('a failed probe lookup immediately cancels its unfinished sibling', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let cancelled = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.searchParams.get('type') === 'AAAA') return new Response(null, { status: 503 });
    return new Response(new ReadableStream<Uint8Array>({
      cancel() { cancelled = true; return new Promise<void>(() => {}); },
    }));
  };
  try {
    await assert.rejects(resolvePublicProbeAddresses('edge.example.test'), /DNS_LOOKUP_FAILED/);
    assert.equal(cancelled, true);
  } finally { globalThis.fetch = originalFetch; }
});

test('connects to the checked numeric address instead of re-resolving a hostname', async () => {
  const connected: Array<{ hostname: string; port: number }> = [];
  const socket = new FakeSocket(Promise.resolve());
  const result = await probeTcpHost(
    'edge.example.test', 443, 3,
    (hostname, port) => { connected.push({ hostname, port }); return socket; },
    async () => ['93.184.216.34'],
  );
  assert.equal(result.alive, true);
  assert.deepEqual(connected, [{ hostname: '93.184.216.34', port: 443 }]);
  assert.equal(socket.closedState, true);
});

test('does not connect when DNS resolution is restricted or empty', async () => {
  let attempts = 0;
  const connect = () => { attempts++; return new FakeSocket(Promise.resolve()); };
  const restricted = await probeTcpHost('internal.example.test', 443, 3, connect, async () => { throw new Error('PROBE_TARGET_RESTRICTED'); });
  const missing = await probeTcpHost('missing.example.test', 443, 3, connect, async () => { throw new Error('DNS_LOOKUP_FAILED'); });
  assert.deepEqual(restricted, { alive: null, ms: null, reason: 'platform_restricted' });
  assert.deepEqual(missing, { alive: null, ms: null, reason: 'dns' });
  assert.equal(attempts, 0);
});

test('rejects invalid probe ports without opening a socket', async () => {
  let attempts = 0;
  const result = await probeTcpHost('93.184.216.34', 0, 3, () => {
    attempts++;
    return new FakeSocket(Promise.resolve());
  });
  assert.deepEqual(result, { alive: null, ms: null, reason: 'platform_restricted' });
  assert.equal(attempts, 0);
});
