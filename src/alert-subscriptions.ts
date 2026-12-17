import { ALERT_CHANNEL_CODES, type AlertChannelCode } from './alert-channels-v2';
import { PublicError } from './util';

export const ALERT_SUBSCRIPTION_LIMITS = Object.freeze({
  subscriptions: 32,
  idLength: 32,
  nameLength: 80,
  events: 200,
});

export type AlertSubscriptionSeverity = 'notice' | 'alert' | 'critical';

export interface AlertSubscription {
  id: string;
  name: string;
  enabled: boolean;
  codes: AlertChannelCode[];
  minimumSeverity: AlertSubscriptionSeverity;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface AlertSubscriptionsState {
  version: 1;
  revision: number;
  subscriptions: AlertSubscription[];
}

export interface AlertSubscriptionEvent {
  code: AlertChannelCode;
  severity: AlertSubscriptionSeverity;
}

export type AlertSubscriptionCommand =
  | { action: 'create'; expectedStateRevision: number; id: string; name: string; enabled: boolean;
      codes: AlertChannelCode[]; minimumSeverity: AlertSubscriptionSeverity }
  | { action: 'update'; expectedStateRevision: number; expectedRevision: number; id: string; name?: string;
      enabled?: boolean; codes?: AlertChannelCode[]; minimumSeverity?: AlertSubscriptionSeverity }
  | { action: 'delete'; expectedStateRevision: number; expectedRevision: number; id: string };

const severities: AlertSubscriptionSeverity[] = ['notice', 'alert', 'critical'];
const codes = new Set<string>(ALERT_CHANNEL_CODES);
const idPattern = /^[a-z][a-z0-9_-]{0,31}$/;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const timestamp = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 &&
  Number(value) <= 8_640_000_000_000_000;
const revision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const itemRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 1;
const invalid = () => new PublicError('告警订阅参数无效');

function exact(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

function onlyKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key));
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= ALERT_SUBSCRIPTION_LIMITS.idLength && idPattern.test(value);
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= ALERT_SUBSCRIPTION_LIMITS.nameLength &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function normalizeCodes(value: unknown): AlertChannelCode[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > ALERT_CHANNEL_CODES.length ||
      value.some(code => typeof code !== 'string' || !codes.has(code)) || new Set(value).size !== value.length) return null;
  return ALERT_CHANNEL_CODES.filter(code => value.includes(code));
}

function copySubscription(subscription: AlertSubscription): AlertSubscription {
  return { ...subscription, codes: [...subscription.codes] };
}

function parseSubscription(value: unknown, nowMs: number): AlertSubscription | null {
  if (!record(value) || !exact(value, ['id', 'name', 'enabled', 'codes', 'minimumSeverity', 'revision', 'createdAt', 'updatedAt']) ||
      !validId(value.id) || !validName(value.name) || typeof value.enabled !== 'boolean' ||
      !severities.includes(value.minimumSeverity as AlertSubscriptionSeverity) || !itemRevision(value.revision) ||
      !timestamp(value.createdAt) || value.createdAt > nowMs || !timestamp(value.updatedAt) ||
      value.updatedAt < value.createdAt || value.updatedAt > nowMs) return null;
  const normalizedCodes = normalizeCodes(value.codes);
  if (!normalizedCodes) return null;
  return { id: value.id, name: value.name, enabled: value.enabled, codes: normalizedCodes,
    minimumSeverity: value.minimumSeverity as AlertSubscriptionSeverity, revision: value.revision,
    createdAt: value.createdAt, updatedAt: value.updatedAt };
}

function emptyState(): AlertSubscriptionsState {
  return { version: 1, revision: 0, subscriptions: [] };
}

export function readAlertSubscriptions(input: unknown, nowMs = Date.now()): { state: AlertSubscriptionsState; degraded: boolean } {
  if (!timestamp(nowMs)) return { state: emptyState(), degraded: true };
  if (input === undefined || input === null) return { state: emptyState(), degraded: false };
  if (!record(input) || !exact(input, ['version', 'revision', 'subscriptions']) || input.version !== 1 ||
      !revision(input.revision) || !Array.isArray(input.subscriptions) ||
      input.subscriptions.length > ALERT_SUBSCRIPTION_LIMITS.subscriptions) {
    return { state: emptyState(), degraded: true };
  }
  const subscriptions: AlertSubscription[] = [];
  for (const candidate of input.subscriptions) {
    const subscription = parseSubscription(candidate, nowMs);
    if (!subscription || subscription.revision > Number(input.revision) ||
        subscriptions.some(item => item.id === subscription.id)) return { state: emptyState(), degraded: true };
    subscriptions.push(subscription);
  }
  subscriptions.sort((first, second) => first.id.localeCompare(second.id, 'en'));
  return { state: { version: 1, revision: Number(input.revision), subscriptions }, degraded: false };
}

function parseCommand(value: unknown): AlertSubscriptionCommand {
  if (!record(value) || typeof value.action !== 'string' || !revision(value.expectedStateRevision)) throw invalid();
  if (value.action === 'create') {
    if (!exact(value, ['action', 'expectedStateRevision', 'id', 'name', 'enabled', 'codes', 'minimumSeverity']) ||
        !validId(value.id) || !validName(value.name) || typeof value.enabled !== 'boolean' ||
        !severities.includes(value.minimumSeverity as AlertSubscriptionSeverity)) throw invalid();
    const normalizedCodes = normalizeCodes(value.codes);
    if (!normalizedCodes) throw invalid();
    return { action: 'create', expectedStateRevision: value.expectedStateRevision, id: value.id, name: value.name,
      enabled: value.enabled, codes: normalizedCodes, minimumSeverity: value.minimumSeverity as AlertSubscriptionSeverity };
  }
  if (value.action === 'update') {
    if (!onlyKeys(value, ['action', 'expectedStateRevision', 'expectedRevision', 'id', 'name', 'enabled', 'codes', 'minimumSeverity']) ||
        !validId(value.id) || !itemRevision(value.expectedRevision) ||
        value.name !== undefined && !validName(value.name) || value.enabled !== undefined && typeof value.enabled !== 'boolean' ||
        value.minimumSeverity !== undefined && !severities.includes(value.minimumSeverity as AlertSubscriptionSeverity)) throw invalid();
    const normalizedCodes = value.codes === undefined ? undefined : normalizeCodes(value.codes);
    if (value.codes !== undefined && !normalizedCodes ||
        value.name === undefined && value.enabled === undefined && value.codes === undefined && value.minimumSeverity === undefined) throw invalid();
    return { action: 'update', expectedStateRevision: value.expectedStateRevision, expectedRevision: value.expectedRevision,
      id: value.id, ...(value.name === undefined ? {} : { name: value.name as string }),
      ...(value.enabled === undefined ? {} : { enabled: value.enabled as boolean }),
      ...(value.codes === undefined ? {} : { codes: normalizedCodes! }),
      ...(value.minimumSeverity === undefined ? {} : { minimumSeverity: value.minimumSeverity as AlertSubscriptionSeverity }) };
  }
  if (value.action === 'delete' && exact(value, ['action', 'expectedStateRevision', 'expectedRevision', 'id']) &&
      validId(value.id) && itemRevision(value.expectedRevision)) {
    return { action: 'delete', expectedStateRevision: value.expectedStateRevision, expectedRevision: value.expectedRevision, id: value.id };
  }
  throw invalid();
}

function compareSubscriptions(first: AlertSubscription, second: AlertSubscription): boolean {
  return first.name === second.name && first.enabled === second.enabled && first.minimumSeverity === second.minimumSeverity &&
    JSON.stringify(first.codes) === JSON.stringify(second.codes);
}

export function updateAlertSubscriptions(input: unknown, commandInput: unknown, nowMs = Date.now()) {
  if (!timestamp(nowMs)) throw invalid();
  const command = parseCommand(commandInput);
  const read = readAlertSubscriptions(input, nowMs);
  if (read.degraded) throw new PublicError('告警订阅存储损坏');
  const state = read.state;
  if (state.revision !== command.expectedStateRevision) throw new PublicError('告警订阅状态版本冲突');
  if (state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('告警订阅状态版本已达上限');
  const current = state.subscriptions.find(subscription => subscription.id === command.id);
  if (command.action === 'create') {
    if (current) throw new PublicError('告警订阅编号冲突');
    if (state.subscriptions.length >= ALERT_SUBSCRIPTION_LIMITS.subscriptions) throw new PublicError('告警订阅数量已达上限');
    const subscription: AlertSubscription = { id: command.id, name: command.name, enabled: command.enabled,
      codes: [...command.codes], minimumSeverity: command.minimumSeverity, revision: 1, createdAt: nowMs, updatedAt: nowMs };
    return { state: { version: 1 as const, revision: state.revision + 1,
      subscriptions: [...state.subscriptions.map(copySubscription), subscription].sort((first, second) => first.id.localeCompare(second.id, 'en')) },
    result: { action: 'created' as const, subscription: copySubscription(subscription) } };
  }
  if (!current) return null;
  if (current.revision !== command.expectedRevision) throw new PublicError('告警订阅版本冲突');
  if (command.action === 'delete') return { state: { version: 1 as const, revision: state.revision + 1,
    subscriptions: state.subscriptions.filter(subscription => subscription.id !== command.id).map(copySubscription) },
  result: { action: 'deleted' as const, id: command.id, revision: state.revision + 1 } };
  if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('告警订阅版本已达上限');
  if (nowMs < current.updatedAt) throw new PublicError('告警订阅更新时间不能倒退');
  const subscription: AlertSubscription = { ...current, name: command.name ?? current.name,
    enabled: command.enabled ?? current.enabled, codes: command.codes ? [...command.codes] : [...current.codes],
    minimumSeverity: command.minimumSeverity ?? current.minimumSeverity,
    revision: current.revision + 1, updatedAt: nowMs };
  if (compareSubscriptions(current, subscription)) throw new PublicError('告警订阅没有任何变更');
  const next = state.subscriptions.map(item => item.id === command.id ? subscription : copySubscription(item));
  return { state: { version: 1 as const, revision: state.revision + 1, subscriptions: next },
    result: { action: 'updated' as const, subscription: copySubscription(subscription) } };
}

function severityAtLeast(actual: AlertSubscriptionSeverity, minimum: AlertSubscriptionSeverity): boolean {
  return severities.indexOf(actual) >= severities.indexOf(minimum);
}

function parseEvent(value: unknown): AlertSubscriptionEvent | null {
  if (!record(value) || !exact(value, ['code', 'severity']) || typeof value.code !== 'string' || !codes.has(value.code) ||
      !severities.includes(value.severity as AlertSubscriptionSeverity)) return null;
  return { code: value.code as AlertChannelCode, severity: value.severity as AlertSubscriptionSeverity };
}

export function matchAlertSubscriptions(input: unknown, eventsInput: unknown, nowMs = Date.now()) {
  if (!timestamp(nowMs)) throw new PublicError('告警订阅匹配时间无效');
  if (!Array.isArray(eventsInput) || eventsInput.length > ALERT_SUBSCRIPTION_LIMITS.events) throw new PublicError('告警订阅事件数量无效');
  const events = eventsInput.map(parseEvent);
  if (events.some(event => event === null)) throw new PublicError('告警订阅事件无效');
  const read = readAlertSubscriptions(input, nowMs);
  const routes: Array<{ subscriptionId: string; eventIndex: number; code: AlertChannelCode; severity: AlertSubscriptionSeverity }> = [];
  if (!read.degraded) {
    for (const subscription of read.state.subscriptions) {
      if (!subscription.enabled) continue;
      for (const [eventIndex, event] of (events as AlertSubscriptionEvent[]).entries()) {
        if (subscription.codes.includes(event.code) && severityAtLeast(event.severity, subscription.minimumSeverity)) {
          routes.push({ subscriptionId: subscription.id, eventIndex, code: event.code, severity: event.severity });
        }
      }
    }
  }
  return { version: 1 as const, scope: 'configured_alert_subscriptions' as const, generatedAt: nowMs,
    degraded: read.degraded, subscriptionRevision: read.degraded ? null : read.state.revision,
    eventCount: events.length, matched: routes.length, routes };
}
