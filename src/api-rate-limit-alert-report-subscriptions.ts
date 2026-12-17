import { DAY_MS } from './free-policy';
import { apiRateLimitAlertEscalationReport, readApiRateLimitAlertState, type ApiRateLimitAlertEscalationReportQuery } from './api-rate-limit-alerts';
import { API_RATE_LIMITS } from './api-rate-limits';
import type { ApiRateLimitReportCategory } from './api-rate-limit-reports';
import { PublicError } from './util';

const SUBSCRIPTION_LIMIT = 8;
const REPORT_LIMIT = 12;
const DELIVERY_AUDIT_LIMIT = 128;
const MAX_TIMESTAMP = 8_640_000_000_000_000;
const categories = Object.keys(API_RATE_LIMITS).filter(category => category !== 'external_auth');
const countKeys = ['events', 'opened', 'escalated', 'reminders', 'recovered', 'delivered', 'silenced'] as const;
type Cadence = 'daily' | 'weekly';

interface Policy {
  id: string;
  groupId: string;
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
  groupId: string;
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

export interface ApiRateLimitAlertReportDeliveryAuditEntry {
  id: number;
  at: number;
  subscriptionId: string;
  groupId: string;
  cadence: Cadence;
  firstScheduledAt: number;
  lastScheduledAt: number;
  fromAt: number;
  throughAt: number;
  duePeriods: number;
  reportsGenerated: number;
  skippedPeriods: number;
  partial: boolean;
  coverage: { sequence: number; retainedEvents: number; retainedFromId: number | null;
    retainedThroughId: number | null; truncated: boolean };
  totals: Record<(typeof countKeys)[number], number>;
}

export interface ApiRateLimitAlertReportDeliveryAuditQuery {
  beforeId: number | null;
  subscriptionId: string | null;
  groupId: string | null;
  fromAt: number | null;
  throughAt: number | null;
  limit: number;
  format?: 'json' | 'ndjson' | 'csv';
}

export interface ApiRateLimitAlertReportSubscriptionQuery {
  groupId: string | null;
}

export interface ApiRateLimitAlertReportSubscriptions {
  version: 3;
  revision: number;
  subscriptions: Subscription[];
  auditSequence: number;
  deliveryAudit: ApiRateLimitAlertReportDeliveryAuditEntry[];
}

const empty = (): ApiRateLimitAlertReportSubscriptions => ({ version: 3, revision: 0, subscriptions: [],
  auditSequence: 0, deliveryAudit: [] });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const timestamp = (value: unknown): value is number => integer(value, 0, MAX_TIMESTAMP);
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');
function validCoverage(value: unknown): value is NonNullable<SavedReport['coverage']> {
  if (!isRecord(value) || !exactKeys(value, ['sequence', 'retainedEvents', 'retainedFromId', 'retainedThroughId', 'truncated']) ||
      !integer(value.sequence) || !integer(value.retainedEvents, 0, 256) ||
      value.retainedFromId !== null && !integer(value.retainedFromId, 1) ||
      value.retainedThroughId !== null && !integer(value.retainedThroughId, 1) || typeof value.truncated !== 'boolean') return false;
  if (value.retainedEvents === 0) return value.retainedFromId === null && value.retainedThroughId === null;
  return value.retainedFromId !== null && value.retainedThroughId !== null &&
    Number(value.retainedFromId) <= Number(value.retainedThroughId) && Number(value.retainedThroughId) <= Number(value.sequence) &&
    Number(value.retainedEvents) <= Number(value.retainedThroughId) - Number(value.retainedFromId) + 1;
}
const dayStart = (at: number) => Math.floor(at / DAY_MS) * DAY_MS;
const interval = (cadence: Cadence) => cadence === 'daily' ? DAY_MS : 7 * DAY_MS;

function nextDelivery(cadence: Cadence, nowMs: number): number {
  const start = dayStart(nowMs);
  if (cadence === 'daily') return start + DAY_MS;
  const daysToMonday = (8 - new Date(nowMs).getUTCDay()) % 7 || 7;
  return start + daysToMonday * DAY_MS;
}

function parsePolicy(value: unknown): Policy | null {
  if (!isRecord(value) || !validId(value.id) || value.groupId !== undefined && !validId(value.groupId) ||
      typeof value.name !== 'string' || value.name.length < 1 ||
      value.name.length > 80 || value.name.trim() !== value.name || /[\u0000-\u001f\u007f]/.test(value.name) ||
      value.cadence !== 'daily' && value.cadence !== 'weekly' ||
      value.ruleId !== null && !validId(value.ruleId) ||
      value.category !== null && !categories.includes(String(value.category))) return null;
  return { id: value.id, groupId: value.groupId === undefined ? 'default' : value.groupId as string,
    name: value.name, cadence: value.cadence,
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
      !validCoverage(value.coverage) || !isRecord(value.totals) ||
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

function readDelivery(value: unknown, policy: Policy, previousScheduledAt: number, nowMs: number,
  stateVersion: number): Delivery | null {
  if (!isRecord(value) || !exactKeys(value, stateVersion >= 3
    ? ['groupId', 'scheduledAt', 'generatedAt', 'fromAt', 'throughAt', 'report']
    : ['scheduledAt', 'generatedAt', 'fromAt', 'throughAt', 'report']) ||
      (value.groupId === undefined ? stateVersion >= 3 : !validId(value.groupId)) ||
      !integer(value.scheduledAt, interval(policy.cadence), nowMs) || value.scheduledAt <= previousScheduledAt ||
      value.scheduledAt % DAY_MS !== 0 || policy.cadence === 'weekly' && new Date(value.scheduledAt).getUTCDay() !== 1 ||
      !integer(value.generatedAt, value.scheduledAt, nowMs) ||
      value.fromAt !== value.scheduledAt - interval(policy.cadence) || value.throughAt !== value.scheduledAt - 1) return null;
  const report = readSavedReport(value.report);
  if (!report) return null;
  return { groupId: value.groupId === undefined ? 'default' : value.groupId as string,
    scheduledAt: Number(value.scheduledAt), generatedAt: Number(value.generatedAt), fromAt: Number(value.fromAt),
    throughAt: Number(value.throughAt), report };
}

function readSubscription(value: unknown, stateRevision: number, nowMs: number, stateVersion: number): Subscription | null {
  const policy = parsePolicy(value);
  if (!policy || !isRecord(value) || !exactKeys(value, stateVersion >= 3
    ? ['id', 'groupId', 'name', 'cadence', 'ruleId', 'category', 'revision', 'createdAt', 'updatedAt', 'nextAt',
      'skippedPeriods', 'reports']
    : ['id', 'name', 'cadence', 'ruleId', 'category', 'revision', 'createdAt', 'updatedAt', 'nextAt', 'skippedPeriods', 'reports']) ||
      (value.groupId === undefined ? stateVersion >= 3 : !validId(value.groupId)) ||
      !integer(value.revision, 1, stateRevision) ||
      !timestamp(value.createdAt) || value.createdAt > nowMs || !timestamp(value.updatedAt) || value.updatedAt < value.createdAt ||
      value.updatedAt > nowMs || !timestamp(value.nextAt) || value.nextAt < interval(policy.cadence) || value.nextAt % DAY_MS !== 0 ||
      nextDelivery(policy.cadence, value.nextAt - 1) !== value.nextAt || !integer(value.skippedPeriods) ||
      !Array.isArray(value.reports) || value.reports.length > REPORT_LIMIT) return null;
  const reports: Delivery[] = [];
  for (const raw of value.reports) {
    const delivery = readDelivery(raw, policy, reports.at(-1)?.scheduledAt ?? 0, nowMs, stateVersion);
    if (!delivery) return null;
    reports.push(delivery);
  }
  return { ...policy, revision: Number(value.revision), createdAt: Number(value.createdAt), updatedAt: Number(value.updatedAt),
    nextAt: Number(value.nextAt), skippedPeriods: Number(value.skippedPeriods), reports };
}

function readDeliveryAuditEntry(value: unknown, expectedId: number, previousAt: number, nowMs: number, stateVersion: number):
  ApiRateLimitAlertReportDeliveryAuditEntry | null {
  if (!isRecord(value) || !exactKeys(value, stateVersion >= 3
    ? ['id', 'at', 'subscriptionId', 'groupId', 'cadence', 'firstScheduledAt', 'lastScheduledAt', 'fromAt',
      'throughAt', 'duePeriods', 'reportsGenerated', 'skippedPeriods', 'partial', 'coverage', 'totals']
    : ['id', 'at', 'subscriptionId', 'cadence', 'firstScheduledAt', 'lastScheduledAt', 'fromAt', 'throughAt',
      'duePeriods', 'reportsGenerated', 'skippedPeriods', 'partial', 'coverage', 'totals']) ||
      value.id !== expectedId || !timestamp(value.at) || value.at < previousAt || value.at > nowMs ||
      !validId(value.subscriptionId) || (value.groupId === undefined ? stateVersion >= 3 : !validId(value.groupId)) ||
      value.cadence !== 'daily' && value.cadence !== 'weekly' ||
      !timestamp(value.firstScheduledAt) || !timestamp(value.lastScheduledAt) ||
      value.firstScheduledAt > value.lastScheduledAt || value.lastScheduledAt > value.at ||
      value.firstScheduledAt % DAY_MS !== 0 || value.lastScheduledAt % DAY_MS !== 0 ||
      value.cadence === 'weekly' && (new Date(value.firstScheduledAt).getUTCDay() !== 1 ||
        new Date(value.lastScheduledAt).getUTCDay() !== 1) ||
      (value.lastScheduledAt - value.firstScheduledAt) % interval(value.cadence) !== 0 ||
      value.fromAt !== value.firstScheduledAt - interval(value.cadence) || value.throughAt !== value.lastScheduledAt - 1 ||
      !integer(value.duePeriods, 1) || !integer(value.reportsGenerated, 1, REPORT_LIMIT) ||
      !integer(value.skippedPeriods) || Number(value.reportsGenerated) + Number(value.skippedPeriods) !== Number(value.duePeriods) ||
      typeof value.partial !== 'boolean' || !isRecord(value.coverage) ||
      !validCoverage(value.coverage) || !isRecord(value.totals) ||
      !exactKeys(value.totals, [...countKeys]) || countKeys.some(key =>
        !integer((value.totals as Record<string, unknown>)[key], 0, REPORT_LIMIT * 256))) return null;
  const totals = Object.fromEntries(countKeys.map(key => [key, Number((value.totals as Record<string, unknown>)[key])])) as
    ApiRateLimitAlertReportDeliveryAuditEntry['totals'];
  if (totals.events !== totals.opened + totals.escalated + totals.reminders + totals.recovered ||
      totals.delivered + totals.silenced !== totals.events) return null;
  return { id: expectedId, at: Number(value.at), subscriptionId: value.subscriptionId,
    groupId: value.groupId === undefined ? 'default' : value.groupId as string, cadence: value.cadence,
    firstScheduledAt: Number(value.firstScheduledAt), lastScheduledAt: Number(value.lastScheduledAt),
    fromAt: Number(value.fromAt), throughAt: Number(value.throughAt), duePeriods: Number(value.duePeriods),
    reportsGenerated: Number(value.reportsGenerated), skippedPeriods: Number(value.skippedPeriods), partial: value.partial,
    coverage: { sequence: Number(value.coverage.sequence), retainedEvents: Number(value.coverage.retainedEvents),
      retainedFromId: value.coverage.retainedFromId as number | null,
      retainedThroughId: value.coverage.retainedThroughId as number | null, truncated: value.coverage.truncated }, totals };
}

export function readApiRateLimitAlertReportSubscriptions(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: empty(), degraded: true });
  if (!timestamp(nowMs)) return fail();
  if (input === undefined || input === null) return { state: empty(), degraded: false };
  if (!isRecord(input) || (input.version === 1
      ? !exactKeys(input, ['version', 'revision', 'subscriptions'])
      : (input.version !== 2 && input.version !== 3) ||
        !exactKeys(input, ['version', 'revision', 'subscriptions', 'auditSequence', 'deliveryAudit'])) ||
      !integer(input.revision) || !Array.isArray(input.subscriptions) || input.subscriptions.length > SUBSCRIPTION_LIMIT) return fail();
  const stateVersion = Number(input.version);
  const subscriptions = input.subscriptions.map(value => readSubscription(value, Number(input.revision), nowMs, stateVersion));
  if (subscriptions.some(value => !value) || new Set(subscriptions.map(value => value!.id)).size !== subscriptions.length) return fail();
  const auditSequence = input.version === 1 ? 0 : input.auditSequence;
  const rawAudit = input.version === 1 ? [] : input.deliveryAudit;
  if (!integer(auditSequence) || !Array.isArray(rawAudit) || rawAudit.length > DELIVERY_AUDIT_LIMIT || rawAudit.length > auditSequence) return fail();
  const firstId = Number(auditSequence) - rawAudit.length + 1;
  const deliveryAudit: ApiRateLimitAlertReportDeliveryAuditEntry[] = [];
  for (const [index, raw] of rawAudit.entries()) {
    const entry = readDeliveryAuditEntry(raw, firstId + index, deliveryAudit.at(-1)?.at ?? 0, nowMs, stateVersion);
    if (!entry) return fail();
    deliveryAudit.push(entry);
  }
  return { state: { version: 3 as const, revision: Number(input.revision),
    subscriptions: (subscriptions as Subscription[]).sort((a, b) => a.id.localeCompare(b.id, 'en')),
    auditSequence: Number(auditSequence), deliveryAudit }, degraded: false };
}

function commandPolicy(value: Record<string, unknown>): Policy | null {
  return parsePolicy({ id: value.id, groupId: value.groupId, name: value.name, cadence: value.cadence,
    ruleId: value.ruleId ?? null, category: value.category ?? null });
}

function reportScopeChanged(previous: Policy, next: Policy): boolean {
  return previous.cadence !== next.cadence || previous.ruleId !== next.ruleId || previous.category !== next.category;
}

function applySubscriptionPolicy(previous: Subscription, policy: Policy, nowMs: number): Subscription {
  const scopeChanged = reportScopeChanged(previous, policy);
  return { ...policy, revision: previous.revision + 1, createdAt: previous.createdAt, updatedAt: nowMs,
    nextAt: scopeChanged ? nextDelivery(policy.cadence, nowMs) : previous.nextAt,
    skippedPeriods: previous.skippedPeriods, reports: scopeChanged ? [] : previous.reports };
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
    if (!exactKeys(command, ['action', 'expectedStateRevision', 'id', 'name', 'cadence', 'ruleId', 'category']) &&
        !exactKeys(command, ['action', 'expectedStateRevision', 'id', 'groupId', 'name', 'cadence', 'ruleId', 'category'])) {
      throw new PublicError('限流预警报表订阅参数无效');
    }
    const policy = commandPolicy(command);
    if (!policy) throw new PublicError('限流预警报表订阅参数无效');
    if (current.subscriptions.some(item => item.id === policy.id)) throw new PublicError('限流预警报表订阅编号冲突');
    if (current.subscriptions.length >= SUBSCRIPTION_LIMIT) throw new PublicError('限流预警报表订阅数量已达上限');
    const subscription: Subscription = { ...policy, revision: 1, createdAt: nowMs, updatedAt: nowMs,
      nextAt: nextDelivery(policy.cadence, nowMs), skippedPeriods: 0, reports: [] };
    return { changed: true, state: { ...current, revision,
      version: 3 as const, subscriptions: [...current.subscriptions, subscription].sort((a, b) => a.id.localeCompare(b.id, 'en')) } };
  }
  if (command.action === 'unsubscribe') {
    if (!exactKeys(command, ['action', 'expectedStateRevision', 'expectedRevision', 'id']) ||
        !validId(command.id) || !integer(command.expectedRevision, 1)) throw new PublicError('限流预警报表订阅参数无效');
    const subscription = current.subscriptions.find(item => item.id === command.id);
    if (!subscription) return { changed: false, state: current };
    if (subscription.revision !== command.expectedRevision) throw new PublicError('限流预警报表订阅版本冲突');
    return { changed: true, state: { ...current, revision, version: 3 as const,
      subscriptions: current.subscriptions.filter(item => item.id !== subscription.id) } };
  }
  if (command.action === 'update-many') {
    if (!exactKeys(command, ['action', 'expectedStateRevision', 'updates']) || !Array.isArray(command.updates) ||
        command.updates.length < 1 || command.updates.length > SUBSCRIPTION_LIMIT) {
      throw new PublicError('限流预警报表订阅批量更新参数无效');
    }
    const ids = new Set<string>();
    const targets: Array<{ previous: Subscription; policy: Policy }> = [];
    for (const update of command.updates) {
      if (!isRecord(update) || !validId(update.id) || !integer(update.expectedRevision, 1) ||
          Object.keys(update).some(key => !['id', 'expectedRevision', 'groupId', 'name', 'cadence', 'ruleId', 'category'].includes(key)) ||
          ids.has(update.id) || !['groupId', 'name', 'cadence', 'ruleId', 'category'].some(key => Object.hasOwn(update, key))) {
        throw new PublicError('限流预警报表订阅批量更新项目无效或重复');
      }
      ids.add(update.id);
      const previous = current.subscriptions.find(item => item.id === update.id);
      if (!previous) throw new PublicError('限流预警报表订阅不存在');
      if (previous.revision !== update.expectedRevision) throw new PublicError('限流预警报表订阅版本冲突');
      if (previous.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('限流预警报表订阅版本已达上限');
      const policy = commandPolicy({ id: previous.id,
        groupId: update.groupId === undefined ? previous.groupId : update.groupId,
        name: update.name === undefined ? previous.name : update.name,
        cadence: update.cadence === undefined ? previous.cadence : update.cadence,
        ruleId: update.ruleId === undefined ? previous.ruleId : update.ruleId,
        category: update.category === undefined ? previous.category : update.category });
      if (!policy) throw new PublicError('限流预警报表订阅批量更新项目无效');
      const previousPolicy: Policy = { id: previous.id, groupId: previous.groupId, name: previous.name,
        cadence: previous.cadence, ruleId: previous.ruleId, category: previous.category };
      if (JSON.stringify(policy) === JSON.stringify(previousPolicy)) throw new PublicError('限流预警报表订阅批量更新没有实际变更');
      targets.push({ previous, policy });
    }
    return { changed: true, state: { ...current, version: 3 as const, revision,
      subscriptions: current.subscriptions.map(item => {
        const target = targets.find(candidate => candidate.previous.id === item.id);
        return target ? applySubscriptionPolicy(target.previous, target.policy, nowMs) : item;
      }) } };
  }
  if (command.action !== 'update' ||
      (!exactKeys(command, ['action', 'expectedStateRevision', 'expectedRevision', 'id', 'name', 'cadence', 'ruleId', 'category']) &&
        !exactKeys(command, ['action', 'expectedStateRevision', 'expectedRevision', 'id', 'groupId', 'name', 'cadence',
          'ruleId', 'category'])) || !validId(command.id) || !integer(command.expectedRevision, 1)) {
    throw new PublicError('限流预警报表订阅参数无效');
  }
  const previous = current.subscriptions.find(item => item.id === command.id);
  if (!previous) return { changed: false, state: current };
  if (previous.revision !== command.expectedRevision) throw new PublicError('限流预警报表订阅版本冲突');
  if (previous.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('限流预警报表订阅版本已达上限');
  const policy = commandPolicy({ id: command.id, groupId: command.groupId === undefined ? previous.groupId : command.groupId,
    name: command.name ?? previous.name,
    cadence: command.cadence ?? previous.cadence, ruleId: command.ruleId === undefined ? previous.ruleId : command.ruleId,
    category: command.category === undefined ? previous.category : command.category });
  if (!policy) throw new PublicError('限流预警报表订阅参数无效');
  const previousPolicy: Policy = { id: previous.id, groupId: previous.groupId, name: previous.name, cadence: previous.cadence,
    ruleId: previous.ruleId, category: previous.category };
  if (JSON.stringify(policy) === JSON.stringify(previousPolicy)) {
    throw new PublicError('限流预警报表订阅没有任何变更');
  }
  const subscription = applySubscriptionPolicy(previous, policy, nowMs);
  return { changed: true, state: { ...current, revision, version: 3 as const,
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
  const processed = read.state.subscriptions.map(subscription => {
    if (subscription.nextAt > nowMs) return { subscription, audit: null };
    const duration = interval(subscription.cadence);
    const firstDueAt = subscription.nextAt;
    const nextAt = nextDelivery(subscription.cadence, nowMs);
    const totalDue = Math.max(0, Math.floor((nextAt - firstDueAt) / duration));
    const omitted = Math.max(0, totalDue - REPORT_LIMIT);
    const reports = subscription.reports.filter(report => report.scheduledAt < firstDueAt || report.scheduledAt >= firstDueAt + totalDue * duration);
    const firstRetainedAt = firstDueAt + omitted * duration;
    const generated: Delivery[] = [];
    for (let scheduledAt = firstRetainedAt; scheduledAt < nextAt; scheduledAt += duration) {
      const query: ApiRateLimitAlertEscalationReportQuery = { ruleId: subscription.ruleId, category: subscription.category,
        fromAt: scheduledAt - duration, throughAt: scheduledAt - 1 };
      const report = apiRateLimitAlertEscalationReport(stateRead.state, query, nowMs);
      const projection: SavedReport = { partial: report.partial, coverage: { ...report.coverage }, totals: { ...report.totals },
        groups: report.groups.map(group => ({ ...group, escalationDelay: { ...group.escalationDelay },
          recoveryDuration: { ...group.recoveryDuration } })) };
      generated.push({ groupId: subscription.groupId, scheduledAt, generatedAt: nowMs, fromAt: query.fromAt!,
        throughAt: query.throughAt!, report: projection });
    }
    if (subscription.skippedPeriods > Number.MAX_SAFE_INTEGER - omitted) throw new PublicError('限流预警报表订阅跳过周期计数已达上限');
    const newest = [...reports, ...generated].sort((a, b) => a.scheduledAt - b.scheduledAt).slice(-REPORT_LIMIT);
    const totals = Object.fromEntries(countKeys.map(key => [key,
      generated.reduce((sum, delivery) => sum + delivery.report.totals[key], 0)])) as SavedReport['totals'];
    const duePeriods = totalDue;
    const coverage = generated.reduce<ApiRateLimitAlertReportDeliveryAuditEntry['coverage']>((current, delivery) => ({
      sequence: Math.max(current.sequence, delivery.report.coverage.sequence),
      retainedEvents: Math.max(current.retainedEvents, delivery.report.coverage.retainedEvents),
      retainedFromId: current.retainedFromId === null ? delivery.report.coverage.retainedFromId :
        delivery.report.coverage.retainedFromId === null ? current.retainedFromId :
          Math.min(current.retainedFromId, delivery.report.coverage.retainedFromId),
      retainedThroughId: Math.max(current.retainedThroughId ?? 0, delivery.report.coverage.retainedThroughId ?? 0) || null,
      truncated: current.truncated || delivery.report.coverage.truncated }), {
      sequence: 0, retainedEvents: 0, retainedFromId: null, retainedThroughId: null, truncated: false });
    const auditEntry: Omit<ApiRateLimitAlertReportDeliveryAuditEntry, 'id'> = { at: nowMs,
      subscriptionId: subscription.id, groupId: subscription.groupId, cadence: subscription.cadence, firstScheduledAt: firstDueAt,
      lastScheduledAt: nextAt - duration, fromAt: firstDueAt - duration, throughAt: nextAt - duration - 1,
      duePeriods, reportsGenerated: generated.length, skippedPeriods: omitted,
      partial: generated.some(delivery => delivery.report.partial), coverage, totals };
    return { subscription: { ...subscription, nextAt, skippedPeriods: subscription.skippedPeriods + omitted, reports: newest },
      audit: auditEntry };
  });
  const due = processed.filter((item): item is typeof item & { audit: Omit<ApiRateLimitAlertReportDeliveryAuditEntry, 'id'> } =>
    item.audit !== null);
  if (!due.length) return read.state;
  let auditSequence = read.state.auditSequence;
  if (auditSequence > Number.MAX_SAFE_INTEGER - due.length) throw new PublicError('限流预警报表投递审计序号已达上限');
  const auditEntries = due.map(({ audit }) => ({ ...audit, id: ++auditSequence }));
  const subscriptions = processed.map(item => item.subscription);
  return { ...read.state, version: 3 as const, auditSequence,
    deliveryAudit: [...read.state.deliveryAudit, ...auditEntries].slice(-DELIVERY_AUDIT_LIMIT), subscriptions };
}

function parsePositive(value: string | null): number | null | undefined {
  if (value === null) return null;
  return /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}

function parseTime(value: string | null): number | null | undefined {
  if (value === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return undefined;
  const parsed = Date.parse(value);
  return timestamp(parsed) && new Date(parsed).toISOString() === value ? parsed : undefined;
}

export function parseApiRateLimitAlertReportDeliveryAuditQuery(params: URLSearchParams): ApiRateLimitAlertReportDeliveryAuditQuery {
  const allowed = new Set(['beforeId', 'subscriptionId', 'groupId', 'from', 'through', 'limit', 'format']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const beforeId = parsePositive(params.get('beforeId'));
  const subscriptionIdText = params.get('subscriptionId');
  const subscriptionId = subscriptionIdText === null ? null : validId(subscriptionIdText) ? subscriptionIdText : undefined;
  const groupIdText = params.get('groupId');
  const groupId = groupIdText === null ? null : validId(groupIdText) ? groupIdText : undefined;
  const fromAt = parseTime(params.get('from'));
  const throughAt = parseTime(params.get('through'));
  const limitText = params.get('limit') ?? '25';
  const limit = /^(?:[1-9]|[1-4]\d|50)$/.test(limitText) ? Number(limitText) : undefined;
  const formatText = params.get('format');
  const format = formatText === null ? undefined : ['json', 'ndjson', 'csv'].includes(formatText)
    ? formatText as NonNullable<ApiRateLimitAlertReportDeliveryAuditQuery['format']> : undefined;
  if (invalid || beforeId === undefined || subscriptionId === undefined || groupId === undefined || fromAt === undefined || throughAt === undefined ||
      fromAt !== null && throughAt !== null && fromAt > throughAt || limit === undefined ||
      formatText !== null && format === undefined) {
    throw new PublicError('限流预警报表投递审计查询参数无效');
  }
  return { beforeId, subscriptionId, groupId, fromAt, throughAt, limit, ...(format && { format }) };
}

export function queryApiRateLimitAlertReportDeliveryAudit(input: unknown, query: ApiRateLimitAlertReportDeliveryAuditQuery,
  nowMs = Date.now()) {
  const read = readApiRateLimitAlertReportSubscriptions(input, nowMs);
  if (!query || typeof query !== 'object' || query.beforeId !== null && !integer(query.beforeId, 1) ||
      query.subscriptionId !== null && !validId(query.subscriptionId) || query.groupId !== null && !validId(query.groupId) ||
      query.fromAt !== null && !timestamp(query.fromAt) ||
      query.throughAt !== null && !timestamp(query.throughAt) ||
      query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt || !integer(query.limit, 1, 50)) {
    throw new PublicError('限流预警报表投递审计查询参数无效');
  }
  const selected = read.state.deliveryAudit.filter(entry => (query.subscriptionId === null || entry.subscriptionId === query.subscriptionId) &&
    (query.groupId === null || entry.groupId === query.groupId) &&
    (query.fromAt === null || entry.at >= query.fromAt) && (query.throughAt === null || entry.at <= query.throughAt));
  const before = query.beforeId === null ? selected : selected.filter(entry => entry.id < query.beforeId!);
  const entries = before.slice(-query.limit).reverse();
  return { version: 1 as const, scope: 'api_rate_limit_alert_report_delivery_audit' as const, generatedAt: nowMs,
    sequence: read.state.auditSequence, degraded: read.degraded, partial: read.state.auditSequence > read.state.deliveryAudit.length,
    total: selected.length, filter: { subscriptionId: query.subscriptionId, groupId: query.groupId,
      from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString(),
      beforeId: query.beforeId, limit: query.limit },
    entries: read.degraded ? [] : entries, nextBefore: !read.degraded && before.length > entries.length ? entries.at(-1)?.id ?? null : null };
}

export function parseApiRateLimitAlertReportSubscriptionQuery(params: URLSearchParams): ApiRateLimitAlertReportSubscriptionQuery {
  let invalid = false;
  params.forEach((_value, key) => { if (key !== 'groupId' || params.getAll(key).length !== 1) invalid = true; });
  const text = params.get('groupId');
  const groupId = text === null ? null : validId(text) ? text : undefined;
  if (invalid || groupId === undefined) throw new PublicError('限流预警报表订阅查询参数无效');
  return { groupId };
}

function csvCell(value: unknown): string {
  let text = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+@\-]/.test(text)) text = `\t${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function exportApiRateLimitAlertReportDeliveryAudit(report: ReturnType<typeof queryApiRateLimitAlertReportDeliveryAudit>,
  format: NonNullable<ApiRateLimitAlertReportDeliveryAuditQuery['format']>) {
  if (!report || report.scope !== 'api_rate_limit_alert_report_delivery_audit' || !['json', 'ndjson', 'csv'].includes(format)) {
    throw new PublicError('限流预警报表投递审计导出参数无效');
  }
  const filename = `api-rate-limit-report-delivery-audit.${format}`;
  if (format === 'json') return { format, filename, contentType: 'application/json; charset=utf-8',
    text: JSON.stringify(report, null, 2) + '\n' };
  if (format === 'ndjson') {
    const { entries, ...metadata } = report;
    return { format, filename, contentType: 'application/x-ndjson; charset=utf-8',
      text: [JSON.stringify({ recordType: 'manifest', ...metadata }), ...entries.map(entry =>
        JSON.stringify({ recordType: 'delivery', ...entry }))].join('\n') + '\n' };
  }
  const columns = ['record_type', 'version', 'scope', 'generated_at', 'sequence', 'degraded', 'partial', 'total',
    'filter_subscription_id', 'filter_group_id', 'filter_from', 'filter_through', 'before_id', 'page_limit', 'next_before', 'id', 'at',
    'subscription_id', 'group_id', 'cadence', 'first_scheduled_at', 'last_scheduled_at', 'from_at', 'through_at', 'due_periods',
    'reports_generated', 'skipped_periods', 'partial_reports', 'coverage_sequence', 'coverage_retained_events',
    'coverage_retained_from_id', 'coverage_retained_through_id', 'coverage_truncated', 'events', 'opened', 'escalated',
    'reminders', 'recovered', 'delivered', 'silenced'];
  const metadata = ['manifest', report.version, report.scope, new Date(report.generatedAt).toISOString(), report.sequence,
    report.degraded, report.partial, report.total, report.filter.subscriptionId, report.filter.groupId, report.filter.from,
    report.filter.through, report.filter.beforeId, report.filter.limit, report.nextBefore];
  const rows: unknown[][] = [columns, [...metadata, ...Array(columns.length - metadata.length).fill(null)]];
  for (const entry of report.entries) rows.push(['delivery', report.version, report.scope,
    new Date(report.generatedAt).toISOString(), report.sequence, report.degraded, report.partial, report.total,
    report.filter.subscriptionId, report.filter.groupId, report.filter.from, report.filter.through, report.filter.beforeId,
    report.filter.limit, report.nextBefore, entry.id, new Date(entry.at).toISOString(), entry.subscriptionId, entry.groupId,
    entry.cadence, new Date(entry.firstScheduledAt).toISOString(), new Date(entry.lastScheduledAt).toISOString(),
    new Date(entry.fromAt).toISOString(), new Date(entry.throughAt).toISOString(), entry.duePeriods,
    entry.reportsGenerated, entry.skippedPeriods, entry.partial, entry.coverage.sequence, entry.coverage.retainedEvents,
    entry.coverage.retainedFromId, entry.coverage.retainedThroughId, entry.coverage.truncated, entry.totals.events,
    entry.totals.opened, entry.totals.escalated, entry.totals.reminders, entry.totals.recovered,
    entry.totals.delivered, entry.totals.silenced]);
  return { format, filename, contentType: 'text/csv; charset=utf-8',
    text: rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n' };
}

export function apiRateLimitAlertReportSubscriptionsView(input: unknown, nowMs = Date.now(), query: ApiRateLimitAlertReportSubscriptionQuery = { groupId: null }) {
  if (!query || typeof query !== 'object' || query.groupId !== null && !validId(query.groupId)) {
    throw new PublicError('限流预警报表订阅查询参数无效');
  }
  const read = readApiRateLimitAlertReportSubscriptions(input, nowMs);
  return { version: 1 as const, scope: 'api_rate_limit_alert_report_subscriptions' as const, generatedAt: nowMs,
    revision: read.state.revision, degraded: read.degraded, channel: 'coordinator_inbox' as const,
    limit: SUBSCRIPTION_LIMIT, reportLimit: REPORT_LIMIT,
    nextAt: nextApiRateLimitAlertReportSubscriptionAt(read.state) === Infinity ? null : nextApiRateLimitAlertReportSubscriptionAt(read.state),
    subscriptions: read.degraded ? [] : read.state.subscriptions.filter(item => query.groupId === null || item.groupId === query.groupId).map(item => ({ ...item,
      reports: item.reports.map(report => ({ ...report, report: { ...report.report, coverage: { ...report.report.coverage },
        totals: { ...report.report.totals }, groups: report.report.groups.map(group => ({ ...group,
          escalationDelay: { ...group.escalationDelay }, recoveryDuration: { ...group.recoveryDuration } })) } })) })) };
}
