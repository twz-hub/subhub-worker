import { utcDay } from './free-policy';
import { fail } from './util';

const WINDOW_MS = 60_000;
const TOKEN_LIMIT = 60;
const TOTAL_LIMIT = 600;
const COUNTER_INTERVAL_MS = 10 * 60_000;
const COUNTER_UPDATES_PER_DAY = 500;
const MAX_TOKENS = 2048;

type DistributionFormat = 'clash' | 'singbox' | 'base64' | 'links';
interface DownloadActivity {
  requests: number; served: number; denied: number; failed: number; throttled: number;
  bodyBytes?: number; notModified?: number;
  formats: Record<DistributionFormat, number>;
  windowAt: number; windowRequests: number; windowDenied: number; windowThrottled: number;
}
export interface DownloadBudget { day: string; updates: number; activity?: DownloadActivity }
interface Entry { window: number; requests: number; pending: number; lastHit: number; persisted: number }

function count(value: unknown): number {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
}

function activity(input: DownloadActivity | undefined, current: number): DownloadActivity {
  const validWindow = count(input?.windowAt) <= current && current - count(input?.windowAt) < WINDOW_MS;
  return { requests: count(input?.requests), served: count(input?.served), denied: count(input?.denied),
    failed: count(input?.failed), throttled: count(input?.throttled),
    bodyBytes: count(input?.bodyBytes), notModified: count(input?.notModified),
    formats: { clash: count(input?.formats?.clash), singbox: count(input?.formats?.singbox),
      base64: count(input?.formats?.base64), links: count(input?.formats?.links) },
    windowAt: validWindow ? count(input?.windowAt) : current,
    windowRequests: validWindow ? count(input?.windowRequests) : 0,
    windowDenied: validWindow ? count(input?.windowDenied) : 0,
    windowThrottled: validWindow ? count(input?.windowThrottled) : 0 };
}

function increment(value: number): number { return Math.min(Number.MAX_SAFE_INTEGER, value + 1); }

export class SubscriptionDownloads {
  private entries = new Map<string, Entry>();
  private window = 0;
  private requests = 0;
  private lastCounterAttempt = -Infinity;
  budget: DownloadBudget;

  constructor(private persist: (id: string, count: number, at: string) => Promise<void>,
    private canPersist: () => boolean, budget?: DownloadBudget, private clock = Date.now) {
    const day = utcDay(clock());
    this.budget = { day, updates: budget?.day === day && Number.isSafeInteger(budget.updates)
      ? Math.max(0, Math.min(COUNTER_UPDATES_PER_DAY, budget.updates)) : 0 };
    this.budget.activity = activity(budget?.day === day ? budget.activity : undefined, clock());
  }

  private currentActivity(current = this.clock()): DownloadActivity {
    const day = utcDay(current);
    if (this.budget.day !== day) this.budget = { day, updates: 0 };
    if (!this.budget.activity) this.budget.activity = activity(undefined, current);
    const currentActivity = this.budget.activity;
    if (current < currentActivity.windowAt || current - currentActivity.windowAt >= WINDOW_MS) {
      currentActivity.windowAt = current;
      currentActivity.windowRequests = currentActivity.windowDenied = currentActivity.windowThrottled = 0;
    }
    return currentActivity;
  }

  recordOutcome(outcome: 'served' | 'denied' | 'failed', format?: DistributionFormat,
    transfer?: { bytes: number; notModified: boolean }): void {
    const current = this.currentActivity();
    current[outcome] = increment(current[outcome]);
    if (outcome === 'denied') current.windowDenied = increment(current.windowDenied);
    if (outcome === 'served' && format && Object.hasOwn(current.formats, format)) current.formats[format] = increment(current.formats[format]);
    if (outcome === 'served' && transfer) {
      current.bodyBytes = Math.min(Number.MAX_SAFE_INTEGER, count(current.bodyBytes) + count(transfer.bytes));
      if (transfer.notModified) current.notModified = increment(count(current.notModified));
    }
  }

  view() {
    const current = this.currentActivity();
    const alerts: string[] = [];
    if (current.windowThrottled >= 30) alerts.push('DISTRIBUTION_RATE_LIMIT_BURST');
    if (current.windowDenied >= 20 && current.windowDenied >= current.windowRequests / 2) alerts.push('DISTRIBUTION_INVALID_ACCESS_BURST');
    return { scope: 'this_coordinator_observed_subscription_requests', day: this.budget.day,
      requests: current.requests, served: current.served, denied: current.denied, failed: current.failed,
      throttled: current.throttled, formats: { ...current.formats },
      bodyBytes: count(current.bodyBytes), notModified: count(current.notModified),
      window: { startedAt: new Date(current.windowAt).toISOString(), requests: current.windowRequests,
        denied: current.windowDenied, throttled: current.windowThrottled }, alerts };
  }

  private createEntry(id: string, current: number): Entry | undefined {
    if (this.entries.size >= MAX_TOKENS) {
      // Churn in unknown keys must not erase an account's active limit.
      for (const [key, entry] of this.entries) {
        if (current - entry.window < WINDOW_MS) continue;
        this.entries.delete(key);
        break;
      }
    }
    if (this.entries.size >= MAX_TOKENS) return undefined;
    const entry = { window: current, requests: 0, pending: 0, lastHit: current, persisted: -Infinity };
    this.entries.set(id, entry);
    return entry;
  }

  private throttled(): Response {
    const current = this.currentActivity();
    current.throttled = increment(current.throttled);
    current.windowThrottled = increment(current.windowThrottled);
    const response = fail('订阅下载过于频繁，请稍后重试', 429);
    response.headers.set('Retry-After', '60');
    return response;
  }

  private async record(id: string, entry: Entry, current: number): Promise<void> {
    entry.pending++;
    entry.lastHit = current;
    if (current - entry.persisted < COUNTER_INTERVAL_MS || current - this.lastCounterAttempt < WINDOW_MS ||
        this.budget.updates >= COUNTER_UPDATES_PER_DAY || !this.canPersist()) return;
    this.lastCounterAttempt = current;
    entry.persisted = current;
    this.budget.updates++;
    const pending = entry.pending;
    try {
      const at = new Date(entry.lastHit + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 19);
      await this.persist(id, pending, at);
      entry.pending -= pending;
    } catch { console.error('subscription_counter_deferred'); }
  }

  async recordDownload(id: string): Promise<void> {
    const current = this.clock();
    this.currentActivity(current);
    const entry = this.entries.get(id) || this.createEntry(id, current);
    if (!entry) return;
    await this.record(id, entry, current);
  }

  async admit(id: string, recordStatistics = true, countGlobal = true): Promise<Response | null> {
    const current = this.clock();
    const observation = this.currentActivity(current);
    if (countGlobal) {
      observation.requests = increment(observation.requests);
      observation.windowRequests = increment(observation.windowRequests);
    }
    if (current - this.window >= WINDOW_MS) { this.window = current; this.requests = 0; }
    let entry = this.entries.get(id);
    if (entry && current - entry.window >= WINDOW_MS) { entry.window = current; entry.requests = 0; }
    if ((countGlobal && this.requests >= TOTAL_LIMIT) || (entry && entry.requests >= TOKEN_LIMIT)) {
      return this.throttled();
    }
    entry ||= this.createEntry(id, current);
    if (!entry) return this.throttled();
    if (countGlobal) this.requests++;
    entry.requests++;
    entry.lastHit = current;
    // Statistics must not consume the recovery reserve or reject downloads.
    if (recordStatistics) await this.record(id, entry, current);
    return null;
  }
}
