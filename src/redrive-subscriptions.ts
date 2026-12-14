import { DAY_MS, utcDay } from './free-policy';
import { redriveReport, type RedriveHistory } from './redrive-history';
import { compareRedriveRates, SOURCE_REDRIVE_MIN_SAMPLES } from './sync-observations';
import { PublicError } from './util';

const LIMIT = 8;
const REPORT_LIMIT = 12;
const LOW = 'REDRIVE_SUCCESS_LOW';
const DROP = 'REDRIVE_SUCCESS_DROP';
type AlertCode = typeof LOW | typeof DROP;
interface Policy {
  id: string;
  cadence: 'daily' | 'weekly';
  sourceId: string | null;
  minimumSamples: number;
  minSuccessPercent: number;
  dropPercentagePoints: number | null;
}
type Counts = { samples: number; successes: number } | null;
interface Delivery {
  scheduledAt: number;
  generatedAt: number;
  current: Counts;
  previous: Counts;
  wasActive: AlertCode[];
}
interface Subscription extends Policy { nextAt: number; reports: Delivery[] }
export interface RedriveSubscriptions { version: 1; subscriptions: Subscription[] }

const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][\w-]{0,31}$/.test(value);
const integer = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
const periodDays = (policy: Policy) => policy.cadence === 'daily' ? 1 : 7;
const dayStart = (nowMs: number) => Math.floor(nowMs / DAY_MS) * DAY_MS;

function nextDelivery(policy: Policy, nowMs: number) {
  const days = policy.cadence === 'daily' ? 1 : 7 - (new Date(nowMs).getUTCDay() + 6) % 7;
  return dayStart(nowMs) + days * DAY_MS;
}

function readPolicy(input: Partial<Policy>): Policy | null {
  const { id, cadence, sourceId = null, minimumSamples = SOURCE_REDRIVE_MIN_SAMPLES, minSuccessPercent, dropPercentagePoints = null } = input;
  if (!validId(id) || cadence !== 'daily' && cadence !== 'weekly' ||
      sourceId !== null && (typeof sourceId !== 'string' || !/^[\w-]{1,128}$/.test(sourceId)) ||
      !integer(minimumSamples, 1, 1000) || !integer(minSuccessPercent, 1, 100) ||
      dropPercentagePoints !== null && !integer(dropPercentagePoints, 1, 100)) return null;
  return { id, cadence, sourceId, minimumSamples, minSuccessPercent, dropPercentagePoints };
}

function counts(input: Counts): Counts {
  return input && integer(input.samples, 0, 30_000_000) && integer(input.successes, 0, input.samples)
    ? { samples: input.samples, successes: input.successes } : null;
}

export function normalizeRedriveSubscriptions(input: unknown, nowMs = Date.now()): RedriveSubscriptions {
  const raw = input as Partial<RedriveSubscriptions> | undefined;
  const subscriptions: Subscription[] = [];
  if (raw?.version === 1 && Array.isArray(raw.subscriptions)) for (const row of raw.subscriptions.slice(0, LIMIT)) {
    const policy = row && readPolicy(row);
    if (!policy || subscriptions.some(item => item.id === policy.id) || !integer(row.nextAt, DAY_MS, nextDelivery(policy, nowMs)) ||
        nextDelivery(policy, row.nextAt - 1) !== row.nextAt || !Array.isArray(row.reports)) continue;
    const reports: Delivery[] = [];
    for (const record of row.reports.slice(-REPORT_LIMIT)) {
      if (!record || !integer(record.scheduledAt, Math.max(dayStart(nowMs) - 29 * DAY_MS, (reports.at(-1)?.scheduledAt ?? 0) + 1), row.nextAt - 1) ||
          nextDelivery(policy, record.scheduledAt - 1) !== record.scheduledAt || !integer(record.generatedAt, record.scheduledAt, nowMs) ||
          !Array.isArray(record.wasActive)) continue;
      const wasActive = ([LOW, DROP] as AlertCode[]).filter(code => record.wasActive.includes(code) && (code === LOW || policy.dropPercentagePoints !== null));
      reports.push({ scheduledAt: record.scheduledAt, generatedAt: record.generatedAt,
        current: counts(record.current), previous: counts(record.previous), wasActive });
    }
    subscriptions.push({ ...policy, nextAt: row.nextAt, reports });
  }
  return { version: 1, subscriptions };
}

export function updateRedriveSubscriptions(state: RedriveSubscriptions, input: Record<string, unknown>, nowMs = Date.now()): RedriveSubscriptions {
  if (!validId(input.id)) throw new PublicError('重投报告订阅标识无效');
  const subscriptions = state.subscriptions.filter(item => item.id !== input.id);
  if (input.action === 'unsubscribe' && Object.keys(input).length === 2) return { version: 1, subscriptions };
  const allowed = ['action', 'id', 'cadence', 'sourceId', 'minimumSamples', 'minSuccessPercent', 'dropPercentagePoints'];
  const policy = readPolicy(input);
  if (input.action !== 'subscribe' || !policy || Object.keys(input).some(key => !allowed.includes(key))) {
    throw new PublicError('重投报告订阅周期或阈值无效');
  }
  const existing = state.subscriptions.find(item => item.id === policy.id);
  if (existing && JSON.stringify(readPolicy(existing)) === JSON.stringify(policy)) return state;
  if (subscriptions.length >= LIMIT) throw new PublicError('重投报告订阅数量已达上限');
  subscriptions.push({ ...policy, nextAt: nextDelivery(policy, nowMs), reports: [] });
  return { version: 1, subscriptions };
}

function rate(value: Counts) {
  return value && { ...value, successRate: value.samples ? value.successes / value.samples : null };
}

function evaluate(policy: Policy, record: Delivery) {
  const current = rate(record.current), previous = rate(record.previous);
  const activeAlerts = new Set(record.wasActive);
  const events: { code: AlertCode; transition: 'opened' | 'recovered' }[] = [];
  const insufficient: AlertCode[] = [];
  const check = (code: AlertCode, breached: boolean | null) => {
    if (breached === null) { insufficient.push(code); return; }
    if (breached === activeAlerts.has(code)) return;
    if (breached) activeAlerts.add(code);
    else activeAlerts.delete(code);
    events.push({ code, transition: breached ? 'opened' : 'recovered' });
  };
  check(LOW, current && current.samples >= policy.minimumSamples ? current.successes * 100 < current.samples * policy.minSuccessPercent : null);
  const delta = current && previous ? compareRedriveRates(previous, current).deltaPercentagePoints : null;
  if (policy.dropPercentagePoints !== null) {
    check(DROP, current && previous && Math.min(current.samples, previous.samples) >= policy.minimumSamples && delta !== null
      ? delta <= -policy.dropPercentagePoints : null);
  }
  return { scheduledAt: record.scheduledAt, generatedAt: record.generatedAt,
    from: utcDay(record.scheduledAt - periodDays(policy) * DAY_MS), through: utcDay(record.scheduledAt - DAY_MS),
    current, previous, deltaPercentagePoints: delta, insufficient, activeAlerts: [...activeAlerts], events };
}

export function nextSubscriptionAt(state: RedriveSubscriptions) {
  return Math.min(...state.subscriptions.map(item => item.nextAt));
}

export function deliverRedriveReports(state: RedriveSubscriptions, history: RedriveHistory, nowMs = Date.now()): RedriveSubscriptions {
  if (nextSubscriptionAt(state) > nowMs) return state;
  const subscriptions = state.subscriptions.map(item => {
    if (item.nextAt > nowMs) return item;
    const days = periodDays(item), interval = days * DAY_MS;
    const nextAt = nextDelivery(item, nowMs);
    const earliest = dayStart(nowMs) - (29 - 2 * days) * DAY_MS;
    const reports = item.reports.filter(record => record.scheduledAt >= dayStart(nowMs) - 29 * DAY_MS);
    const params = new URLSearchParams({ days: String(days) });
    if (item.sourceId !== null) params.set('sourceId', item.sourceId);
    for (let scheduledAt = Math.max(item.nextAt, nextAt - REPORT_LIMIT * interval); scheduledAt < nextAt; scheduledAt += interval) {
      if (scheduledAt < earliest) continue;
      params.set('through', utcDay(scheduledAt - DAY_MS));
      const report = redriveReport(history, params, nowMs);
      const previous = reports.at(-1);
      reports.push({ scheduledAt, generatedAt: nowMs, current: counts(report.current.totals), previous: counts(report.previous.totals),
        wasActive: previous ? evaluate(item, previous).activeAlerts : [] });
    }
    return { ...item, nextAt, reports: reports.slice(-REPORT_LIMIT) };
  });
  return { version: 1, subscriptions };
}

export function redriveSubscriptionView(state: RedriveSubscriptions, nowMs = Date.now()) {
  return { version: 1, generatedAt: nowMs, channel: 'inbox', limit: LIMIT, subscriptions: state.subscriptions.map(item => {
    const reports = item.reports.filter(record => record.scheduledAt >= dayStart(nowMs) - 29 * DAY_MS)
      .map(record => evaluate(item, record)).reverse();
    return { ...item, activeAlerts: reports[0]?.activeAlerts ?? [], reports };
  }) };
}
