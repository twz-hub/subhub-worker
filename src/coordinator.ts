import { DurableObject } from 'cloudflare:workers';
import type { Env, Settings } from './types';
import { applicationFetch } from './application';
import { ApplicationCache, CACHE_TTL_MS, D1UsageGuard, invalidateHealthViews, meteredDatabase, type Usage } from './cloud-runtime';
import { invalidateSchedulerInventory, normalizeSchedulerState, reserveHealthQueue,
  extendQuotaPause, isValidSchedulerTimestamp, runScheduledStep, safeAlarmTimestamp, schedulerRecoveryAlarmAt,
  type SchedulerState } from './scheduler';
import { FREE_HEALTH_DAILY_WRITES, getFreePolicy, nextUtcDay } from './free-policy';
import { AppSignal } from './util';

export class SubHubCoordinator extends DurableObject<Env> {
  private ready: Promise<void>;
  private tail: Promise<unknown> = Promise.resolve();
  private scheduler!: SchedulerState;
  private guard!: D1UsageGuard;
  private application!: Env;
  private cache = new ApplicationCache();
  private savedScheduler = '';
  private savedUsage = '';

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const stored = await ctx.storage.get<Usage | SchedulerState>(['usage', 'scheduler']);
      const persistedScheduler = stored.get('scheduler') as SchedulerState | undefined;
      this.scheduler = normalizeSchedulerState(stored.has('scheduler') ? persistedScheduler ?? {} : undefined);
      this.guard = new D1UsageGuard(stored.get('usage') as Usage | undefined);
      if (stored.has('scheduler')) this.savedScheduler = JSON.stringify(stored.get('scheduler'));
      if (stored.has('usage')) this.savedUsage = JSON.stringify(stored.get('usage'));
      // Recover a lost alarm after a restart, but preserve any alarm already
      // persisted by the Durable Object.
      if (stored.has('scheduler')) {
        const alarm = await ctx.storage.getAlarm();
        if (alarm === null) await ctx.storage.setAlarm(schedulerRecoveryAlarmAt(this.scheduler));
      }
      this.application = { ...env, DB: meteredDatabase(env.DB, this.guard), CLOUD: {
        memo: (key, ttl, load) => this.cache.memo(key, ttl, load),
        invalidate: key => key ? this.cache.delete(key) : this.cache.clear(),
        status: settings => this.status(settings),
        reserveHealthQueue: async count => {
          const reservation = reserveHealthQueue(this.scheduler, count);
          this.scheduler = reservation.state;
          await this.ctx.storage.put('scheduler', this.scheduler);
          this.savedScheduler = JSON.stringify(this.scheduler);
          if (!reservation.allowed) throw new AppSignal('FREE_HEALTH_BUDGET');
        },
      } };
    });
  }

  private async serialized<T>(work: () => Promise<T>): Promise<T> {
    await this.ready;
    const operation = this.tail.then(work, work);
    this.tail = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private status(settings: Settings): Record<string, unknown> {
    const policy = getFreePolicy(this.scheduler.nodeCount, settings.check_interval_min, settings.check_concurrency);
    const paused = Math.max(this.scheduler.healthPausedUntil, this.scheduler.quotaPausedUntil);
    return { ...policy, limited_reason: policy.explanation,
      health_budget_remaining: Math.max(0, FREE_HEALTH_DAILY_WRITES - this.scheduler.healthWrites),
      health_paused_until: paused > Date.now() ? paused : null,
      usage: this.guard.view(), cache_ttl_s: CACHE_TTL_MS / 1000,
      scheduler: { next_health_at: this.scheduler.due.health, last_phase: this.scheduler.lastPhase,
        last_error: this.scheduler.lastError || null },
    };
  }

  private async saveState() {
    const scheduler = JSON.stringify(this.scheduler), usage = JSON.stringify(this.guard.usage);
    const update: Record<string, SchedulerState | Usage> = {};
    if (scheduler !== this.savedScheduler) update.scheduler = this.scheduler;
    if (usage !== this.savedUsage) update.usage = this.guard.usage;
    if (Object.keys(update).length) await this.ctx.storage.put(update);
    this.savedScheduler = scheduler; this.savedUsage = usage;
  }

  private async ensureAlarm(at = Date.now() + 1000, expedite = false) {
    const alarm = await this.ctx.storage.getAlarm();
    const safeAt = safeAlarmTimestamp(at);
    if (alarm === null || expedite && alarm > safeAt) {
      await this.ctx.storage.setAlarm(safeAt);
    }
  }

  async fetch(request: Request): Promise<Response> {
    return this.serialized(async () => {
      const path = new URL(request.url).pathname;
      const mutation = request.method === 'POST' && !['/api/login', '/api/nodes/preview-import', '/api/health/advance'].includes(path);
      const before = this.guard.writeGeneration;
      this.guard.essential = ['/api/login', '/api/logout', '/api/users/password', '/api/setup', '/api/me', '/api/panel/status'].includes(path);
      try {
        const response = await applicationFetch(request, this.application);
        return response;
      } finally {
        this.guard.essential = false;
        const changed = mutation && this.guard.writeGeneration !== before;
        if (changed) { this.cache.clear(); this.scheduler = invalidateSchedulerInventory(this.scheduler); }
        await this.saveState();
        await this.ensureAlarm(Math.max(Date.now() + 1000, this.scheduler.quotaPausedUntil), changed);
      }
    });
  }

  async alarm(): Promise<void> {
    return this.serialized(async () => {
      // Keep the currently firing alarm intact while its phase runs. Replacing
      // it here can cancel the active SQLite-backed alarm dispatch locally;
      // save and schedule the next alarm after the phase completes below.
      let next = Date.now() + 60_000;
      try {
        const result = await runScheduledStep(this.application, this.scheduler);
        this.scheduler = result.state; next = result.nextAlarmMs;
        if (result.changed || result.error) {
          if (result.phase === 'health' && result.state.due.health <= Date.now() + 2000) {
            invalidateHealthViews(this.cache);
          }
          else this.cache.clear();
        }
      } catch {
        this.scheduler.lastError = { phase: this.scheduler.lastPhase || 'inventory', code: 'scheduler_failed', at: Date.now() };
      } finally {
        const usage = this.guard.view();
        if (usage.rows_read >= usage.read_soft_limit) {
          this.scheduler.quotaPausedUntil = extendQuotaPause(this.scheduler.quotaPausedUntil, nextUtcDay());
          next = this.scheduler.quotaPausedUntil;
        }
        await this.saveState();
        const now = Date.now();
        const fallbackAt = Math.max(now + 60_000, this.scheduler.quotaPausedUntil);
        const requestedAt = Math.max(isValidSchedulerTimestamp(next) ? next : fallbackAt,
          this.scheduler.quotaPausedUntil);
        await this.ctx.storage.setAlarm(safeAlarmTimestamp(requestedAt, now));
      }
    });
  }

  // Bound RPC only: no public URL/header can invoke internal scheduler work.
  async wake(): Promise<void> {
    return this.serialized(async () => { await this.ensureAlarm(Math.max(Date.now() + 1000, this.scheduler.quotaPausedUntil)); });
  }
}
