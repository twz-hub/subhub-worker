import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import type { Env } from '../src/types.ts';
import { createSchedulerState } from '../src/scheduler.ts';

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
const NOW = Date.now();

function storageFixture(scheduler: unknown, alarm: number | null) {
  const values = new Map<string, unknown>([['scheduler', scheduler]]);
  let currentAlarm = alarm;
  const state = {
    blockConcurrencyWhile: (work: () => Promise<void>) => work(),
    storage: {
      get: async (keys: string[]) => new Map(keys.filter(key => values.has(key)).map(key => [key, values.get(key)])),
      put: async (update: Record<string, unknown>) => { for (const [key, value] of Object.entries(update)) values.set(key, value); },
      getAlarm: async () => currentAlarm,
      setAlarm: async (value: number) => { currentAlarm = value; },
    },
  } as unknown as DurableObjectState;
  const env = { DB: {}, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  return {
    state,
    env,
    values,
    alarm: () => currentAlarm,
    restart: async () => {
      const coordinator = new SubHubCoordinator(state, env);
      await coordinator.wake();
      return coordinator;
    },
  };
}

function futureDue(now = NOW) {
  const scheduler = createSchedulerState(now);
  for (const phase of Object.keys(scheduler.due)) scheduler.due[phase as keyof typeof scheduler.due] = now + 60_000;
  return scheduler;
}

test('Durable Object restart restores a missing alarm from persisted due work', async () => {
  const scheduler = futureDue();
  scheduler.due.inventory = NOW + 90_000;
  const fixture = storageFixture(scheduler, null);
  await fixture.restart();
  assert.equal(fixture.alarm(), NOW + 60_000);
  assert.deepEqual(fixture.values.get('scheduler'), scheduler);
});

test('Durable Object restart repairs an alarm later than persisted work', async () => {
  const scheduler = futureDue();
  scheduler.due.inventory = NOW + 30_000;
  const fixture = storageFixture(scheduler, NOW + 2 * 60_000);
  await fixture.restart();
  assert.equal(fixture.alarm(), NOW + 30_000);
});

test('Durable Object restart preserves an earlier valid alarm and global quota pause', async () => {
  const scheduler = futureDue();
  scheduler.due.inventory = NOW + 30_000;
  const early = storageFixture(scheduler, NOW + 5_000);
  await early.restart();
  assert.equal(early.alarm(), NOW + 5_000);

  const pausedScheduler = futureDue();
  pausedScheduler.quotaPausedUntil = NOW + 24 * 60 * 60_000;
  const duringPause = storageFixture(pausedScheduler, NOW + 60_000);
  await duringPause.restart();
  assert.equal(duringPause.alarm(), NOW + 60_000);
  const lateDuringPause = storageFixture(pausedScheduler, NOW + 48 * 60 * 60_000);
  await lateDuringPause.restart();
  assert.equal(lateDuringPause.alarm(), NOW + 24 * 60 * 60_000);
});

test('Durable Object restart does not use stale due dates to bypass a future health pause', async () => {
  const scheduler = futureDue();
  scheduler.due.inventory = NOW + 30_000;
  scheduler.due.health = NOW;
  scheduler.healthPausedUntil = NOW + 60_000;
  const fixture = storageFixture(scheduler, null);
  await fixture.restart();
  assert.equal(fixture.alarm(), NOW + 30_000);
});
