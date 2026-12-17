import { ALERT_CHANNEL_CODES, type AlertChannelCode } from './alert-channels-v2';
import { PublicError } from './util';

const MAX_EVENTS = 200;
const MAX_WINDOW_SECONDS = 7 * 86_400;
const MAX_LOOKBACK_MS = MAX_WINDOW_SECONDS * 1000;
const fingerprintPattern = /^[a-f\d]{64}$/i;
const sourcePattern = /^[a-z][a-z0-9_-]{0,63}$/;
const severities = ['notice', 'alert', 'critical'] as const;
type Severity = typeof severities[number];

interface EventInput {
  sourceId: string;
  code: AlertChannelCode;
  fingerprint?: string;
  occurredAt: number;
  severity: Severity;
}

interface PolicyInput {
  dedupeSeconds: number;
  cooldownSeconds: number;
  escalationThreshold: number;
  escalationWindowSeconds: number;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function exact(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function timestamp(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 8_640_000_000_000_000;
}

function windowSeconds(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0 && Number(value) <= MAX_WINDOW_SECONDS;
}

function validatePolicy(value: unknown): PolicyInput {
  if (!record(value) || !exact(value, ['dedupeSeconds', 'cooldownSeconds', 'escalationThreshold', 'escalationWindowSeconds']) ||
      !windowSeconds(value.dedupeSeconds) || !windowSeconds(value.cooldownSeconds) ||
      !Number.isInteger(value.escalationThreshold) || Number(value.escalationThreshold) < 2 || Number(value.escalationThreshold) > MAX_EVENTS ||
      !windowSeconds(value.escalationWindowSeconds)) throw new PublicError('告警去重策略无效');
  return { dedupeSeconds: Number(value.dedupeSeconds), cooldownSeconds: Number(value.cooldownSeconds),
    escalationThreshold: Number(value.escalationThreshold), escalationWindowSeconds: Number(value.escalationWindowSeconds) };
}

function validateEvent(value: unknown, nowMs: number): EventInput {
  if (!record(value) || !exact(value, ['sourceId', 'code', 'fingerprint', 'occurredAt', 'severity']) &&
      !exact(value, ['sourceId', 'code', 'occurredAt', 'severity'])) throw new PublicError('告警去重事件无效');
  if (typeof value.sourceId !== 'string' || !sourcePattern.test(value.sourceId) ||
      typeof value.code !== 'string' || !(ALERT_CHANNEL_CODES as readonly string[]).includes(value.code) ||
      value.fingerprint !== undefined && (typeof value.fingerprint !== 'string' || !fingerprintPattern.test(value.fingerprint)) ||
      !timestamp(value.occurredAt) || Number(value.occurredAt) > nowMs || nowMs - Number(value.occurredAt) > MAX_LOOKBACK_MS ||
      typeof value.severity !== 'string' || !(severities as readonly string[]).includes(value.severity)) {
    throw new PublicError('告警去重事件无效');
  }
  return { sourceId: value.sourceId, code: value.code as AlertChannelCode,
    ...(value.fingerprint === undefined ? {} : { fingerprint: value.fingerprint.toLowerCase() }),
    occurredAt: Number(value.occurredAt), severity: value.severity as Severity };
}

function nextSeverity(severity: Severity): Severity {
  return severities[Math.min(severities.length - 1, severities.indexOf(severity) + 1)];
}

interface StreamState {
  lastEventAt: number | null;
  lastNotifiedAt: number | null;
  notifiedSeverity: Severity | null;
  groupIndex: number;
  window: EventInput[];
}

interface Decision {
  index: number;
  action: 'notify' | 'escalate' | 'deduplicated' | 'suppressed';
  mergedIntoIndex: number | null;
  cooldownRemainingMs: number;
  windowEvents: number;
  severity: Severity | null;
}

interface Group {
  code: AlertChannelCode;
  firstIndex: number;
  lastIndex: number;
  eventIndices: number[];
  firstOccurredAt: number;
  lastOccurredAt: number;
  eventCount: number;
  deduplicatedEvents: number;
  suppressedEvents: number;
  escalations: number;
  highestInputSeverity: Severity;
  highestNotificationSeverity: Severity | null;
}

export function planAlertDedup(input: unknown) {
  if (!record(input) || !exact(input, ['version', 'nowMs', 'policy', 'events']) || input.version !== 1 ||
      !timestamp(input.nowMs) || !Array.isArray(input.events) || input.events.length > MAX_EVENTS) {
    throw new PublicError('告警去重预览参数无效');
  }
  const nowMs = input.nowMs;
  const policy = validatePolicy(input.policy);
  const events = input.events.map(value => validateEvent(value, nowMs))
    .map((event, index) => ({ ...event, index }))
    .sort((first, second) => first.occurredAt - second.occurredAt || first.index - second.index);
  const streams = new Map<string, StreamState>();
  const decisions: Decision[] = [];
  const groups = new Map<number, Group>();
  const totals = new Map<AlertChannelCode, { sourceGroups: number; events: number; deduplicated: number;
    suppressed: number; notifications: number; escalations: number; highestSeverity: Severity | null }>();
  const severityRank = (severity: Severity) => severities.indexOf(severity);
  for (const event of events) {
    const key = `${event.sourceId}\u0000${event.code}\u0000${event.fingerprint || ''}`;
    const current: StreamState = streams.get(key) ?? { lastEventAt: null, lastNotifiedAt: null, notifiedSeverity: null,
      groupIndex: event.index, window: [] };
    const aggregate = totals.get(event.code) ?? { sourceGroups: 0, events: 0, deduplicated: 0, suppressed: 0,
      notifications: 0, escalations: 0, highestSeverity: null };
    aggregate.events++;
    if (current.lastEventAt === null) aggregate.sourceGroups++;
    const duplicate = current.lastEventAt !== null && event.occurredAt - current.lastEventAt <= policy.dedupeSeconds * 1000;
    if (!duplicate) current.groupIndex = event.index;
    current.lastEventAt = event.occurredAt;
    current.window = current.window.filter(previous => event.occurredAt - previous.occurredAt <= policy.escalationWindowSeconds * 1000);
    current.window.push(event);
    const cooldownRemainingMs = current.lastNotifiedAt === null ? 0 :
      Math.max(0, policy.cooldownSeconds * 1000 - (event.occurredAt - current.lastNotifiedAt));
    const severityUpgrade = cooldownRemainingMs > 0 && current.notifiedSeverity !== null &&
      severityRank(event.severity) > severityRank(current.notifiedSeverity);
    let action: Decision['action'];
    let severity: Severity | null = null;
    if (duplicate && !severityUpgrade) {
      aggregate.deduplicated++;
      action = 'deduplicated';
    } else if (severityUpgrade) {
      aggregate.escalations++;
      action = 'escalate';
      const next = nextSeverity(current.notifiedSeverity!);
      severity = severityRank(event.severity) > severityRank(next) ? event.severity : next;
      current.lastNotifiedAt = event.occurredAt;
      current.notifiedSeverity = severity;
      if (aggregate.highestSeverity === null || severityRank(severity) > severityRank(aggregate.highestSeverity)) {
        aggregate.highestSeverity = severity;
      }
    } else if (cooldownRemainingMs > 0) {
      aggregate.suppressed++;
      action = 'suppressed';
    } else {
      const escalated = current.window.length >= policy.escalationThreshold;
      action = escalated ? 'escalate' : 'notify';
      if (escalated) aggregate.escalations++;
      else aggregate.notifications++;
      current.lastNotifiedAt = event.occurredAt;
      const highest = current.window.reduce<Severity>((level, previous) =>
        severityRank(previous.severity) > severityRank(level) ? previous.severity : level, event.severity);
      severity = escalated ? nextSeverity(highest) : highest;
      current.notifiedSeverity = severity;
      if (aggregate.highestSeverity === null || severityRank(severity) > severityRank(aggregate.highestSeverity)) {
        aggregate.highestSeverity = severity;
      }
    }
    decisions[event.index] = { index: event.index, action, mergedIntoIndex: duplicate ? current.groupIndex : null,
      cooldownRemainingMs, windowEvents: current.window.length, severity };
    const group = groups.get(current.groupIndex) ?? { code: event.code, firstIndex: event.index, lastIndex: event.index,
      eventIndices: [], firstOccurredAt: event.occurredAt, lastOccurredAt: event.occurredAt, eventCount: 0,
      deduplicatedEvents: 0, suppressedEvents: 0, escalations: 0, highestInputSeverity: event.severity,
      highestNotificationSeverity: null };
    group.eventIndices.push(event.index);
    group.eventCount++;
    group.lastIndex = event.index;
    group.lastOccurredAt = event.occurredAt;
    if (severityRank(event.severity) > severityRank(group.highestInputSeverity)) group.highestInputSeverity = event.severity;
    if (duplicate) group.deduplicatedEvents++;
    if (action === 'suppressed') group.suppressedEvents++;
    if (action === 'escalate') group.escalations++;
    if (severity !== null && (group.highestNotificationSeverity === null ||
        severityRank(severity) > severityRank(group.highestNotificationSeverity))) group.highestNotificationSeverity = severity;
    groups.set(current.groupIndex, group);
    streams.set(key, current);
    totals.set(event.code, aggregate);
  }
  return { version: 1 as const, scope: 'bounded_alert_dedup_preview' as const, dryRun: true as const, generatedAt: nowMs, decisions,
    groups: [...groups.values()].sort((first, second) => first.firstIndex - second.firstIndex),
    events: events.length, policy: { ...policy }, byCode: [...totals].sort(([first], [second]) =>
      first < second ? -1 : first > second ? 1 : 0).map(([code, counts]) => ({ code, ...counts })),
    totals: [...totals.values()].reduce((result, row) => ({ sourceGroups: result.sourceGroups + row.sourceGroups,
      events: result.events + row.events, deduplicated: result.deduplicated + row.deduplicated,
      suppressed: result.suppressed + row.suppressed, notifications: result.notifications + row.notifications,
      escalations: result.escalations + row.escalations }),
    { sourceGroups: 0, events: 0, deduplicated: 0, suppressed: 0, notifications: 0, escalations: 0 }) };
}
