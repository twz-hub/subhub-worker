import assert from 'node:assert/strict';
import test from 'node:test';
import { INBOUND_BODY_TIMEOUT_MS, readLimited } from '../src/fetch.ts';

test('inbound body timeout cancels a stream that never finishes', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"partial":')); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(readLimited(body, 1024, 20), { message: 'REQUEST_BODY_TIMEOUT' });
  assert.equal(cancelled, true);
});

test('inbound timeout is a whole-body deadline and rejects a slow drip', async () => {
  let cancelled = false;
  let ticker: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{'));
      ticker = setInterval(() => controller.enqueue(new TextEncoder().encode(' ')), 10);
    },
    cancel() {
      cancelled = true;
      if (ticker) clearInterval(ticker);
    },
  });
  await assert.rejects(readLimited(body, 1024, 35), { message: 'REQUEST_BODY_TIMEOUT' });
  assert.equal(cancelled, true);
});

test('client cancellation has its own response and does not await an untrusted cancel hook', async () => {
  const controller = new AbortController();
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(value) { value.enqueue(new TextEncoder().encode('{"partial":')); },
    cancel() { cancelled = true; return new Promise<void>(() => {}); },
  });
  const pending = readLimited(body, 1024, 60_000, controller.signal);
  controller.abort();
  await assert.rejects(pending, { message: 'REQUEST_CANCELLED' });
  assert.equal(cancelled, true);
});

test('request body accepts the exact byte limit and cancels a body that exceeds it', async () => {
  const exact = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('test'));
      controller.close();
    },
  });
  assert.equal(await readLimited(exact, 4), 'test');

  let cancelled = false;
  const oversized = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('tests'));
    },
    cancel() { cancelled = true; },
  });
  await assert.rejects(readLimited(oversized, 4), /响应超过/);
  assert.equal(cancelled, true);
});

test('the configured inbound timeout remains finite and remote response callers can omit it', async () => {
  assert.ok(INBOUND_BODY_TIMEOUT_MS >= 1000 && INBOUND_BODY_TIMEOUT_MS <= 60_000);
  assert.equal(await readLimited(new Blob(['synthetic response']).stream()), 'synthetic response');
});

test('invalid UTF-8 is rejected instead of being replaced', async () => {
  const malformed = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array([0xc3, 0x28])); controller.close(); },
  });
  await assert.rejects(readLimited(malformed), /无效 UTF-8/);
});
