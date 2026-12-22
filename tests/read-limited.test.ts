import assert from 'node:assert/strict';
import test from 'node:test';
import { INBOUND_BODY_TIMEOUT_MS, readLimited, readLimitedData } from '../src/fetch.ts';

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

test('a decoding failure cancels the unfinished source and releases its reader without waiting', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array([0xff])); },
    cancel() { cancelled = true; return new Promise<void>(() => {}); },
  });
  await assert.rejects(readLimited(body), /无效 UTF-8/);
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test('data reflects each read even when the source reuses its buffer', async () => {
  const buffer = new Uint8Array(1), expected = new TextEncoder().encode('a中b');
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      buffer[0] = expected[offset++];
      controller.enqueue(buffer);
      if (offset === expected.byteLength) controller.close();
    },
  }, { highWaterMark: 0 });
  const data = await readLimitedData(body, expected.byteLength, 1000);
  assert.equal(data.text, 'a中b');
  assert.deepEqual(data.bytes, expected);
});

test('a continuously readable stream of empty chunks still allows the deadline to fire', async () => {
  let pulls = 0, cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (++pulls > 16_384) controller.close();
      else controller.enqueue(new Uint8Array());
    },
    cancel() { cancelled = true; },
  });
  await assert.rejects(readLimited(body, 1024, 1), { message: 'REQUEST_BODY_TIMEOUT' });
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});
