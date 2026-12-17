import { DAY_MS } from './free-policy';
import { apiRateLimitAlertEscalationReport, readApiRateLimitAlertState, type ApiRateLimitAlertEscalationReportQuery } from './api-rate-limit-alerts';
import { API_RATE_LIMITS } from './api-rate-limits';
import type { ApiRateLimitReportCategory } from './api-rate-limit-reports';
import { PublicError } from './util';

const SUBSCRIPTION_LIMIT = 8;
const REPORT_LIMIT = 12;
const MAX_TIMESTAMP = 8_640_000_000_000_000;
const categories = Object.keys(API_RATE_LIMITS).filter(category => category !== 'external_auth');
const countKeys = ['events', 'opened', 'escalated', 'reminders', 'recovered', 'delivered', 'silenced'] as const;
type Cadence = 'daily' | 'weekly';

interface Policy {
  id: string;
  name: string;
  cadence: Cadence;
  ruleId: string | null;
  category: ApiRateLimitReportCategory | null;
}

interface ReportGroup {
  ruleId: string;
  category: ApiRateLimitReportCategory;
  events: number;
  opened: number;
  escalated: number;
  reminders: number;
  recovered: number;
  delivered: number;
  silenced: number;
  escalationDelay: { paired: number; averageMs: number | null; maxMs: number | null; unpaired: number };
  recoveryDuration: { paired: number; averageMs: number | null; maxMs: number | null; unpaired: number };
}

interface SavedReport {
  partial: boolean;
  coverage: { sequence: number; retainedEvents: number; retainedFromId: number | null; retainedThroughId: number | null; truncated: boolean };
  totals: Record<(typeof countKeys)[number], number>;
  groups: ReportGroup[];
}

interface Delivery {
  scheduledAt: number;
  generatedAt: number;
  fromAt: number;
  throughAt: number;
  report: SavedReport;
}

interface Subscription extends Policy {
  revision: number;
  createdAt: number;
  updatedAt: number;
  nextAt: number;
  skippedPeriods: number;
  reports: Delivery[];
}

export interface ApiRateLimitAlertReportSubscriptions {
  version: 1;
  revision: number;
  subscriptions: Subscription[];
}

const empty = (): ApiRateLimitAlertReportSubscriptions => ({ version: 1, revision: 0, subscriptions: [] });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const timestamp = (value: unknown): value is number => integer(value, 0, MAX_TIMESTAMP);
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const dayStart = (at: number) => Math.floor(at / DAY_MS) * DAY_MS;
const interval = (cadence: Cadence) => cadence === 'daily' ? DAY_MS : 7 * DAY_MS;

function nextDelivery(cadence: Cadence, nowMs: number): number {
  const start = dayStart(nowMs);
  if (cadence === 'daily') return start + DAY_MS;
  const daysToMonday = (8 - new Date(nowMs).getUTCDay()) % 7 || 7;
  return start + daysToMonday * DAY_MS;
}

function parsePolicy(value: unknown): Policy | null {
  if (!isRecord(value) || !validId(value.id) || typeof value.name !== 'string' || value.name.length < 1 ||
      value.name.length > 80 || value.name.trim() !== value.name || /[\u0000-\u001f\u007f]/.test(value.name) ||
      value.cadence !== 'daily' && value.cadence !== 'weekly' ||
      value.ruleId !== null && !validId(value.ruleId) ||
      value.category !== null && !categories.includes(String(value.category))) return null;
  return { id: value.id, name: value.name, cadence: value.cadence,
    ruleId: value.ruleId as string | null, category: value.category as ApiRateLimitReportCategory | null };
}

function readDurations(value: unknown) {
  if (!isRecord(value) || !exactKeys(value, ['paired', 'averageMs', 'maxMs', 'unpaired']) ||
      !integer(value.paired) || !integer(value.unpaired) ||
      value.averageMs !== null && !integer(value.averageMs) || value.maxMs !== null && !integer(value.maxMs) ||
      (value.paired === 0) !== (value.averageMs === null && value.maxMs === null)) return null;
  return { paired: Number(value.paired), averageMs: value.averageMs as number | null,
    maxMs: value.maxMs as number | null, unpaired: Number(value.unpaired) };
}

function readSavedReport(value: unknown): SavedReport | null {
  if (!isRecord(value) || !exactKeys(value, ['partial', 'coverage', 'totals', 'groups']) || typeof value.partial !== 'boolean' ||
      !isRecord(value.coverage) || !exactKeys(value.coverage, ['sequence', 'retainedEvents', 'retainedFromId', 'retainedThroughId', 'truncated']) ||
      !integer(value.coverage.sequence) || !integer(value.coverage.retainedEvents, 0, 256) ||
      value.coverage.retainedFromId !== null && !integer(value.coverage.retainedFromId, 1) ||
      value.coverage.retainedThroughId !== null && !integer(value.coverage.retainedThroughId, 1) ||
      typeof value.coverage.truncated !== 'boolean' || !isRecord(value.totals) ||
      !exactKeys(value.totals, [...countKeys]) || countKeys.some(key => !integer((value.totals as Record<string, unknown>)[key], 0, 256)) ||
      !Array.isArray(value.groups) || value.groups.length > 8) return null;
  const groups: ReportGroup[] = [];
  for (const candidate of value.groups) {
    if (!isRecord(candidate) || !exactKeys(candidate, ['ruleId', 'category', ...countKeys, 'escalationDelay', 'recoveryDuration']) ||
        !validId(candidate.ruleId) || !categories.includes(String(candidate.category)) ||
        countKeys.some(key => !integer(candidate[key], 0, 256))) return null;
    const escalationDelay = readDurations(candidate.escalationDelay);
    const recoveryDuration = readDurations(candidate.recoveryDuration);
    if (!escalationDelay || !recoveryDuration || Number(candidate.events) !== Number(candidate.opened) + Number(candidate.escalated) +
        Number(candidate.reminders) + Number(candidate.recovered) ||
        Number(candidate.delivered) + Number(candidate.silenced) !== Number(candidate.events)) return null;
    groups.push({ ruleId: candidate.ruleId, category: candidate.category as ApiRateLimitReportCategory,
      events: Number(candidate.events), opened: Number(candidate.opened), escalated: Number(candidate.escalated),
      reminders: Number(candidate.reminders), recovered: Number(candidate.recovered), delivered: Number(candidate.delivered),
      silenced: Number(candidate.silenced), escalationDelay, recoveryDuration });
  }
  const totalsInput = value.totals as Record<string, unknown>;
  const totals = Object.fromEntries(countKeys.map(key => [key, Number(totalsInput[key])])) as SavedReport['totals'];
  if (groups.some(group => countKeys.some(key => group[key] > totals[key])) ||
      countKeys.some(key => groups.reduce((sum, group) => sum + group[key], 0) !== totals[key])) return null;
  return { partial: value.partial, coverage: { sequence: Number(value.coverage.sequence), retainedEvents: Number(value.coverage.retainedEvents),
    retainedFromId: value.coverage.retainedFromId as number | null, retainedThroughId: value.coverage.retainedThroughId as number | null,
    truncated: value.coverage.truncated }, totals, groups };
}

function readDelivery(value: unknown, policy: Policy, previousScheduledAt: number, nowMs: number): Delivery | null {
  if (!isRecord(value) || !exactKeys(value, ['scheduledAt', 'generatedAt', 'fromAt', 'throughAt', 'report']) ||
      !integer(value.scheduledAt, interval(policy.cadence), nowMs) || value.scheduledAt <= previousScheduledAt ||
      value.scheduledAt % DAY_MS !== 0 || policy.cadence === 'weekly' && new Date(value.scheduledAt).getUTCDay() !== 1 ||
      !integer(value.generatedAt, value.scheduledAt, nowMs) ||
      value.fromAt !== value.scheduledAt - interval(policy.cadence) || value.throughAt !== value.scheduledAt - 1) return null;
  const report = readSavedReport(value.report);
  if (!report) return null;
  return { scheduledAt: Number(value.scheduledAt), generatedAt: Number(value.generatedAt), fromAt: Number(value.fromAt),
    throughAt: Number(value.throughAt), report };
}

function readSubscription(value: unknown, stateRevision: number, nowMs: number): Subscription | null {
  const policy = parsePolicy(value);
  if (!policy || !isRecord(value) || !exactKeys(value, ['id', 'name', 'cadence', 'ruleId', 'category', 'revision', 'createdAt',
    'updatedAt', 'nextAt', 'skippedPeriods', 'reports']) || !integer(value.revision, 1, stateRevision) ||
      !timestamp(value.createdAt) || value.createdAt > nowMs || !timestamp(value.updatedAt) || value.updatedAt < value.createdAt ||
      value.updatedAt > nowMs || !timestamp(value.nextAt) || value.nextAt < interval(policy.cadence) || value.nextAt % DAY_MS !== 0 ||
      nextDelivery(policy.cadence, value.nextAt - 1) !== value.nextAt || !integer(value.skippedPeriods) ||
      !Array.isArray(value.reports) || value.reports.length > REPORT_LIMIT) return null;
  const reports: Delivery[] = [];
  for (const raw of value.reports) {
    const delivery = readDelivery(raw, policy, reports.at(-1)?.scheduledAt ?? 0, nowMs);
    if (!delivery) return null;
    reports.push(delivery);
  }
  return { ...policy, revision: Number(value.revision), createdAt: Number(value.createdAt), updatedAt: Number(value.updatedAt),
    nextAt: Number(value.nextAt), skippedPeriods: Number(value.skippedPeriods), reports };
}

export function readApiRateLimitAlertReportSubscriptions(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: empty(), degraded: true });
  if (!timestamp(nowMs)) return fail();
  if (input === undefined || input === null) return { state: empty(), degraded: false };
  if (!isRecord(input) || !exactKeys(input, ['version', 'revision', 'subscriptions']) || input.version !== 1 ||
      !integer(input.revision) || !Array.isArray(input.subscriptions) || input.subscriptions.length > SUBSCRIPTION_LIMIT) return fail();
  const subscriptions = input.subscriptions.map(value => readSubscription(value, Number(input.revision), nowMs));
  if (subscriptions.some(value => !value) || new Set(subscriptions.map(value => value!.id)).size !== subscriptions.length) return fail();
  return { state: { version: 1 as const, revision: Number(input.revision),
    subscriptions: (subscriptions as Subscription[]).sort((a, b) => a.id.localeCompare(b.id, 'en')) }, degraded: false };
}

function commandPolicy(value: Record<string, unknown>): Policy | null {
  return parsePolicy({ id: value.id, name: value.name, cadence: value.cadence,
    ruleId: value.ruleId ?? null, category: value.category ?? null });
}

export function updateApiRateLimitAlertReportSubscriptions(input: unknown, command: unknown, nowMs = Date.now()) {
  if (!timestamp(nowMs) || !isRecord(command) || !integer(command.expectedStateRevision)) throw new PublicError('限流预警报表订阅参数无效');
  const read = readApiRateLimitAlertReportSubscriptions(input, nowMs);
  if (read.degraded) throw new PublicError('限流预警报表订阅存储损坏');
  const current = read.state;
  if (command.expectedStateRevision !== current.revision) throw new PublicError('限流预警报表订阅状态版本冲突');
  if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('限流预警报表订阅版本已达上限');
  const revision = current.revision + 1;
  if (command.action === 'subscribe') {
    if (!exactKeys(command, ['action', 'expectedStateRevision', 'id', 'name', 'cadence', 'ruleId', 'category'])) {
      throw new PublicError('限流预警报表订阅参数无效');
    }
    const policy = commandPolicy(command);
    if (!policy) throw new PublicError('限流预警报表订阅参数无效');
    if (current.subscriptions.some(item => item.id === policy.id)) throw new PublicError('限流预警报表订阅编号冲突');
    if (current.subscriptions.length >= SUBSCRIPTION_LIMIT) throw new PublicError('限流预警报表订阅数量已达上限');
    const subscription: Subscription = { ...policy, revision: 1, createdAt: nowMs, updatedAt: nowMs,
      nextAt: nextDelivery(policy.cadence, nowMs), skippedPeriods: 0, reports: [] };
    return { changed: true, state: { version: 1 as const, revision,
      subscriptions: [...current.subscriptions, subscription].sort((a, b) => a.id.localeCompare(b.id, 'en')) } };
  }
  if (command.action === 'unsubscribe') {
    if (!exactKeys(command, ['action', 'expectedStateRevision', 'expectedRevision', 'id']) ||
        !validId(command.id) || !integer(command.expectedRevision, 1)) throw new PublicError('限流预警报表订阅参数无效');
    const subscription = current.subscriptions.find(item => item.id === command.id);
    if (!subscription) return { changed: false, state: current };
    if (subscription.revision !== command.expectedRevision) throw new PublicError('限流预警报表订阅版本冲突');
    return { changed: true, state: { version: 1 as const, revision,
      subscriptions: current.subscriptions.filter(item => item.id !== subscription.id) } };
  }
  if (command.action !== 'update' || !exactKeys(command, ['action', 'expectedStateRevision', 'expectedRevision', 'id', 'name',
    'cadence', 'ruleId', 'category']) || !validId(command.id) || !integer(command.expectedRevision, 1)) {
    throw new PublicError('限流预警报表订阅参数无效');
  }
  const previous = current.subscriptions.find(item => item.id === command.id);
  if (!previous) return { changed: false, state: current };
  if (previous.revision !== command.expectedRevision) throw new PublicError('限流预警报表订阅版本冲突');
  if (previous.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('限流预警报表订阅版本已达上限');
  const policy = commandPolicy({ id: command.id, name: command.name ?? previous.name,
    cadence: command.cadence ?? previous.cadence, ruleId: command.ruleId === undefined ? previous.ruleId : command.ruleId,
    category: command.category === undefined ? previous.category : command.category });
  if (!policy) throw new PublicError('限流预警报表订阅参数无效');
  const previousPolicy: Policy = { id: previous.id, name: previous.name, cadence: previous.cadence,
    ruleId: previous.ruleId, category: previous.category };
  if (JSON.stringify(policy) === JSON.stringify(previousPolicy)) {
    throw new PublicError('限流预警报表订阅没有任何变更');
  }
  const subscription: Subscription = { ...policy, revision: previous.revision + 1, createdAt: previous.createdAt,
    updatedAt: nowMs, nextAt: nextDelivery(policy.cadence, nowMs), skippedPeriods: previous.skippedPeriods, reports: [] };
  return { changed: true, state: { version: 1 as const, revision,
    subscriptions: current.subscriptions.map(item => item.id === subscription.id ? subscription : item) } };
}

export function nextApiRateLimitAlertReportSubscriptionAt(state: ApiRateLimitAlertReportSubscriptions): number {
  return Math.min(...state.subscriptions.map(subscription => subscription.nextAt), Infinity);
}

export function deliverApiRateLimitAlertReports(input: unknown, alertStateInput: unknown, nowMs = Date.now()) {
  const read = readApiRateLimitAlertReportSubscriptions(input, nowMs);
  if (read.degraded) throw new PublicError('限流预警报表订阅存储损坏');
  if (nextApiRateLimitAlertReportSubscriptionAt(read.state) > nowMs) return read.state;
  const stateRead = readApiRateLimitAlertState(alertStateInput, nowMs);
  if (stateRead.degraded) throw new PublicError('限流预警历史存储损坏');
  const subscriptions = read.state.subscriptions.map(subscription => {
    if (subscription.nextAt > nowMs) return subscription;
    const duration = interval(subscription.cadence);
    const firstDueAt = subscription.nextAt;
    const nextAt = nextDelivery(subscription.cadence, nowMs);
    const totalDue = Math.max(0, Math.floor((nextAt - firstDueAt) / duration));
    const omitted = Math.max(0, totalDue - REPORT_LIMIT);
    const reports = subscription.reports.filter(report => report.scheduledAt < firstDueAt || report.scheduledAt >= firstDueAt + totalDue * duration);
    const firstRetainedAt = firstDueAt + omitted * duration;
    for (let scheduledAt = firstRetainedAt; scheduledAt < nextAt; scheduledAt += duration) {
      const query: ApiRateLimitAlertEscalationReportQuery = { ruleId: subscription.ruleId, category: subscription.category,
        fromAt: scheduledAt - duration, throughAt: scheduledAt - 1 };
      const report = apiRateLimitAlertEscalationReport(stateRead.state, query, nowMs);
      const projection: SavedReport = { partial: report.partial, coverage: { ...report.coverage }, totals: { ...report.totals },
        groups: report.groups.map(group => ({ ...group, escalationDelay: { ...group.escalationDelay },
          recoveryDuration: { ...group.recoveryDuration } })) };
      reports.push({ scheduledAt, generatedAt: nowMs, fromAt: query.fromAt!, throughAt: query.throughAt!, report: projection });
    }
    if (subscription.skippedPeriods > Number.MAX_SAFE_INTEGER - omitted) throw new PublicError('限流预警报表订阅跳过周期计数已达上限');
    return { ...subscription, nextAt, skippedPeriods: subscription.skippedPeriods + omitted, reports: reports.sort((a, b) =>
      a.scheduledAt - b.scheduledAt).slice(-REPORT_LIMIT) };
  });
  if (subscriptions.every((item, index) => item === read.state.subscriptions[index])) return read.state;
  return { ...read.state, subscriptions };
}

export function apiRateLimitAlertReportSubscriptionsView(input: unknown, nowMs = Date.now()) {
  const read = readApiRateLimitAlertReportSubscriptions(input, nowMs);
  return { version: 1 as const, scope: 'api_rate_limit_alert_report_subscriptions' as const, generatedAt: nowMs,
    revision: read.state.revision, degraded: read.degraded, channel: 'coordinator_inbox' as const,
    limit: SUBSCRIPTION_LIMIT, reportLimit: REPORT_LIMIT,
    nextAt: nextApiRateLimitAlertReportSubscriptionAt(read.state) === Infinity ? null : nextApiRateLimitAlertReportSubscriptionAt(read.state),
    subscriptions: read.degraded ? [] : read.state.subscriptions.map(item => ({ ...item,
      reports: item.reports.map(report => ({ ...report, report: { ...report.report, coverage: { ...report.report.coverage },
        totals: { ...report.report.totals }, groups: report.report.groups.map(group => ({ ...group,
          escalationDelay: { ...group.escalationDelay }, recoveryDuration: { ...group.recoveryDuration } })) } })) })) };
}
