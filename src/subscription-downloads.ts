import { utcDay } from './free-policy';
import { fail } from './util';

const WINDOW_MS = 60_000;
const TOKEN_LIMIT = 60;
const TOTAL_LIMIT = 600;
const COUNTER_INTERVAL_MS = 10 * 60_000;
const COUNTER_UPDATES_PER_DAY = 500;
const MAX_TOKENS = 2048;

export interface DownloadBudget { day: string; updates: number }
interface Entry { window: number; requests: number; pending: number; lastHit: number; persisted: number }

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
    const day = utcDay(current);
    if (this.budget.day !== day) this.budget = { day, updates: 0 };
    const entry = this.entries.get(id) || this.createEntry(id, current);
    if (!entry) return;
    await this.record(id, entry, current);
  }

  async admit(id: string, recordStatistics = true, countGlobal = true): Promise<Response | null> {
    const current = this.clock();
    const day = utcDay(current);
    if (this.budget.day !== day) this.budget = { day, updates: 0 };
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
