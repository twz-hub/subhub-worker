import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import type { Env } from '../src/types.ts';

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
const { SubHubCoordinator } = await import('../src/coordinator.ts');

function fixture(stored = new Map<string, unknown>()) {
  let alarm: number | null = null;
  const state = {
    blockConcurrencyWhile: (work: () => Promise<void>) => work(),
    storage: {
      get: async (keys: string[]) => new Map(keys.filter(key => stored.has(key)).map(key => [key, stored.get(key)])),
      put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, value); },
      getAlarm: async () => alarm,
      setAlarm: async (value: number) => { alarm = value; },
    },
  } as unknown as DurableObjectState;
  const env = { DB: {} } as unknown as Env;
  const coordinator = new SubHubCoordinator(state, env);
  return { state, stored, coordinator };
}

test('coordinator persists source sync outcomes and fixed-window admissions across restart', async () => {
  const view = fixture();
  const internal = view.coordinator as any;
  await internal.ready;
  const cloud = internal.application.CLOUD;
  cloud.recordSourceSync('source-a', 'changed');
  cloud.recordSourceSync('source-a', 'unchanged');
  cloud.recordSourceSync('source-a', 'parse_failed');
  assert.equal(cloud.admitSourceMutation(), null);
  await internal.saveState();

  const restored = fixture(view.stored);
  const restarted = restored.coordinator as any;
  await restarted.ready;
  const status = restarted.application.CLOUD.sourceSyncStatus('source-a');
  assert.equal(status.attempts, 3);
  assert.equal(status.successes, 2);
  assert.equal(status.lastHashHit, 1);
  assert.equal(status.lastError.code, 'parse_failed');
  assert.equal(status.scheduledAttemptAt, null);
  assert.equal(status.quotaPausedUntil, 0);
  assert.equal(restarted.application.CLOUD.admitSourceMutation(), null);
  restarted.application.CLOUD.forgetSourceSync('source-a');
  await restarted.saveState();
  const finalState = JSON.parse(JSON.stringify(view.stored.get('sync-observations')));
  assert.equal(finalState.mutationWindow.count, 2);
  assert.equal(Object.hasOwn(finalState.sources, 'source-a'), false);
});

test('old DO storage without sync observations initializes compatibly', async () => {
  const restored = fixture(new Map([['usage', { day: '2026-12-12', rows_read: 0, rows_written: 0 }]]));
  const coordinator = restored.coordinator as any;
  await coordinator.ready;
  assert.equal(coordinator.application.CLOUD.sourceSyncStatus('__proto__').lastSyncAt, null);
  assert.equal(coordinator.application.CLOUD.admitSourceMutation(), null);
  await coordinator.saveState();
  assert.ok(restored.stored.has('sync-observations'));
});
