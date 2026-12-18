import { PublicError, textEncoder } from './util';

export const ALERT_CHANNEL_CODES = Object.freeze([
  'WORKER_UNAVAILABLE', 'PUBLIC_SMOKE_FAILED', 'NODE_ALIVE_BELOW_50_PERCENT',
  'APPLICATION_BUDGET_ABOVE_80_PERCENT', 'BACKUP_MISSING_OR_OLDER_THAN_48_HOURS',
  'BACKUP_LAST_ATTEMPT_FAILED', 'DISTRIBUTION_RATE_LIMIT_BURST',
  'DISTRIBUTION_INVALID_ACCESS_BURST', 'METRICS_UNAVAILABLE', 'SUBSCRIPTION_SYNC_STALE',
  'SYNC_STATUS_UNAVAILABLE', 'HEALTH_SUCCESS_RATE_LOW', 'HEALTH_LATENCY_HIGH',
  'HEALTH_SUCCESS_RATE_DECLINING', 'HEALTH_LATENCY_RECOVERED', 'HEALTH_SUCCESS_RATE_RECOVERED',
  'HEALTH_RULES_UNAVAILABLE', 'SCORE_SNAPSHOT_SCORE_DROP',
  'SCORE_SNAPSHOT_SUCCESS_RATE_DROP', 'SCORE_SNAPSHOT_SCORE_RECOVERED', 'SCORE_SNAPSHOT_SUCCESS_RATE_RECOVERED',
  'EXPORT_RETENTION_ANOMALY', 'EXPORT_RETENTION_EVALUATION_FAILED', 'EXPORT_RETENTION_RECOVERED',
  'BACKUP_COMPARISON_ANOMALY', 'BACKUP_COMPARISON_RECOVERED',
] as const);
export type AlertChannelCode = typeof ALERT_CHANNEL_CODES[number];
export type AlertChannelKind = 'webhook' | 'email' | 'log';

export const ALERT_CHANNEL_LIMITS = Object.freeze({ channels: 16, events: 100, stateEntries: ALERT_CHANNEL_CODES.length * 16, stateBytes: 32 * 1024,
  idLength: 32, priority: 100, minWindowSeconds: 0, maxWindowSeconds: 7 * 86_400 });

export interface AlertChannel {
  id: string;
  kind: AlertChannelKind;
  enabled: boolean;
  priority: number;
  codes: AlertChannelCode[];
  dedupeSeconds: number;
  suppressSeconds: number;
  endpoint: string | null;
}
export interface AlertChannelPolicy { version: 1; enabled: boolean; channels: AlertChannel[] }
export interface AlertChannelEvent { code: AlertChannelCode; fingerprint?: string; details?: AlertChannelEventDetails }
export interface AlertChannelEventDetails {
  profileId?: string;
  issue?: 'remove_spike' | 'empty_history';
  currentCount?: number;
  removeCount?: number;
  retainedCount?: number;
  trendDelta?: number;
  consecutiveFailures?: number;
  resolvedCode?: 'EXPORT_RETENTION_ANOMALY' | 'EXPORT_RETENTION_EVALUATION_FAILED' | 'BACKUP_COMPARISON_ANOMALY';
  evidenceSequence?: number;
  evidenceAnomaly?: 'change_spike' | 'size_drift' | 'integrity_legacy' | 'empty_history';
  addedCount?: number;
  removedCount?: number;
  changedCount?: number;
  integrityFailures?: number;
  bytesDelta?: number;
}
export interface AlertChannelStateEntry { key: string; lastDeliveredAt: number; suppressedUntil: number }
export interface AlertChannelState { version: 1; entries: AlertChannelStateEntry[] }
export interface AlertChannelRoute {
  channelId: string;
  kind: AlertChannelKind;
  code: AlertChannelCode;
  priority: number;
  action: 'send' | 'deduplicated' | 'suppressed';
  configured: boolean;
  details?: AlertChannelEventDetails;
}
export interface AlertChannelReport {
  version: 1;
  scope: 'bounded_alert_channel_routing';
  generatedAt: number;
  enabled: boolean;
  routes: AlertChannelRoute[];
  notifications: number;
  state: AlertChannelState;
}

const codeSet = new Set<string>(ALERT_CHANNEL_CODES);
const channelKinds = new Set<AlertChannelKind>(['webhook', 'email', 'log']);
const idPattern = /^[a-z][a-z0-9_-]{0,31}$/;
const fingerprintPattern = /^[a-f\d]{64}$/i;
const retentionProfilePattern = /^retention-[1-9a-z][0-9a-z]{0,12}$/;
const timestamp = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 8_640_000_000_000_000;
const invalid = (message = '告警渠道配置无效') => new PublicError(message);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).sort().join(',') === [...keys].sort().join(',');

function windowSeconds(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= ALERT_CHANNEL_LIMITS.minWindowSeconds && Number(value) <= ALERT_CHANNEL_LIMITS.maxWindowSeconds;
}

function validateEndpoint(kind: AlertChannelKind, value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length < 1 || value.length > 512) throw invalid('告警渠道目标无效');
  if (kind === 'log') throw invalid('日志渠道不接受目标地址');
  if (kind === 'webhook') {
    let target: URL;
    try { target = new URL(value); } catch { throw invalid('Webhook 地址无效'); }
    if (target.protocol !== 'https:' || target.username || target.password || target.hash) throw invalid('Webhook 地址无效');
  } else if (!/^[^@\s]{1,128}@[A-Za-z0-9.-]{1,128}\.[A-Za-z]{2,63}$/.test(value)) throw invalid('邮件渠道地址无效');
  return value;
}

function validateEventDetails(value: unknown): AlertChannelEventDetails {
  if (!record(value) || Object.keys(value).some(key => !['profileId', 'issue', 'currentCount', 'removeCount', 'retainedCount',
    'trendDelta', 'consecutiveFailures', 'resolvedCode', 'evidenceSequence', 'evidenceAnomaly', 'addedCount', 'removedCount',
    'changedCount', 'integrityFailures', 'bytesDelta'].includes(key))) throw invalid('告警事件载荷无效');
  const counters = ['currentCount', 'removeCount', 'retainedCount', 'consecutiveFailures'];
  if (Object.keys(value).some(key => key === 'profileId' && (typeof value.profileId !== 'string' || !retentionProfilePattern.test(value.profileId)) ||
      counters.includes(key) && (!Number.isSafeInteger(value[key]) || Number(value[key]) < 0 || Number(value[key]) > 1_000_000) ||
      ['addedCount', 'removedCount', 'changedCount'].includes(key) && (!Number.isSafeInteger(value[key]) || Number(value[key]) < 0 || Number(value[key]) > 1_000_000) ||
      key === 'evidenceSequence' && (!Number.isSafeInteger(value.evidenceSequence) || Number(value.evidenceSequence) < 1) ||
      key === 'integrityFailures' && (!Number.isSafeInteger(value.integrityFailures) || Number(value.integrityFailures) < 0 || Number(value.integrityFailures) > 2) ||
      key === 'bytesDelta' && (!Number.isSafeInteger(value.bytesDelta) || Math.abs(Number(value.bytesDelta)) > 64 * 1024 * 1024) ||
      key === 'evidenceAnomaly' && !['change_spike', 'size_drift', 'integrity_legacy', 'empty_history'].includes(String(value.evidenceAnomaly)) ||
      key === 'trendDelta' && (!Number.isSafeInteger(value.trendDelta) || Math.abs(Number(value.trendDelta)) > 512) ||
      key === 'issue' && value.issue !== 'remove_spike' && value.issue !== 'empty_history' ||
      key === 'resolvedCode' && value.resolvedCode !== 'EXPORT_RETENTION_ANOMALY' &&
        value.resolvedCode !== 'EXPORT_RETENTION_EVALUATION_FAILED' && value.resolvedCode !== 'BACKUP_COMPARISON_ANOMALY')) {
    throw invalid('告警事件载荷无效');
  }
  return { ...value } as AlertChannelEventDetails;
}

function validateChannel(value: unknown): AlertChannel {
  if (!record(value) || !exact(value, ['id', 'kind', 'enabled', 'priority', 'codes', 'dedupeSeconds', 'suppressSeconds', 'endpoint'])) throw invalid();
  const id = value.id, kind = value.kind, enabled = value.enabled, priority = value.priority, codes = value.codes;
  if (typeof id !== 'string' || !idPattern.test(id) || !channelKinds.has(kind as AlertChannelKind) ||
      typeof enabled !== 'boolean' || !Number.isInteger(priority) || (priority as number) < 0 || (priority as number) > ALERT_CHANNEL_LIMITS.priority ||
      !Array.isArray(codes) || codes.length < 1 || codes.length > ALERT_CHANNEL_CODES.length ||
      codes.some(code => typeof code !== 'string' || !codeSet.has(code)) || new Set(codes).size !== codes.length ||
      !windowSeconds(value.dedupeSeconds) || !windowSeconds(value.suppressSeconds)) throw invalid();
  return { id, kind: kind as AlertChannelKind, enabled, priority: priority as number,
    codes: [...codes] as AlertChannelCode[], dedupeSeconds: value.dedupeSeconds as number, suppressSeconds: value.suppressSeconds as number,
    endpoint: validateEndpoint(kind as AlertChannelKind, value.endpoint) };
}

export function validateAlertChannelPolicy(input: unknown = { version: 1, enabled: false, channels: [] }): AlertChannelPolicy {
  if (!record(input) || !exact(input, ['version', 'enabled', 'channels']) || input.version !== 1 || typeof input.enabled !== 'boolean' ||
      !Array.isArray(input.channels) || input.channels.length > ALERT_CHANNEL_LIMITS.channels) throw invalid();
  const ids = new Set<string>();
  const channels = input.channels.map(value => {
    const channel = validateChannel(value);
    if (ids.has(channel.id)) throw invalid('告警渠道标识重复');
    ids.add(channel.id);
    return channel;
  });
  return { version: 1, enabled: input.enabled, channels };
}

export function readConfiguredAlertChannelPolicy(input: unknown): AlertChannelPolicy {
  if (input === undefined) return validateAlertChannelPolicy();
  if (typeof input !== 'string' || input.length > ALERT_CHANNEL_LIMITS.stateBytes) throw invalid('告警渠道策略配置无效');
  let parsed: unknown;
  try { parsed = JSON.parse(input); } catch { throw invalid('告警渠道策略配置无效'); }
  try { return validateAlertChannelPolicy(parsed); } catch { throw invalid('告警渠道策略配置无效'); }
}

export function readAlertChannelState(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: { version: 1 as const, entries: [] as AlertChannelStateEntry[] }, degraded: true });
  if (!timestamp(nowMs)) return fail();
  if (input === undefined) return { state: { version: 1 as const, entries: [] as AlertChannelStateEntry[] }, degraded: false };
  if (!record(input) || !exact(input, ['version', 'entries']) || input.version !== 1 || !Array.isArray(input.entries) ||
      input.entries.length > ALERT_CHANNEL_LIMITS.stateEntries) return fail();
  const entries: AlertChannelStateEntry[] = [];
  const seen = new Set<string>();
  let previousKey = '';
  for (const value of input.entries) {
    if (!record(value) || !exact(value, ['key', 'lastDeliveredAt', 'suppressedUntil']) ||
        typeof value.key !== 'string' || !/^[a-f0-9]{16}$/.test(value.key) || seen.has(value.key) ||
        previousKey !== '' && value.key.localeCompare(previousKey) <= 0 ||
        !timestamp(value.lastDeliveredAt) || value.lastDeliveredAt > nowMs || !timestamp(value.suppressedUntil) ||
        value.suppressedUntil < value.lastDeliveredAt ||
        value.suppressedUntil - value.lastDeliveredAt > ALERT_CHANNEL_LIMITS.maxWindowSeconds * 1000) return fail();
    seen.add(value.key);
    previousKey = value.key;
    entries.push({ key: value.key, lastDeliveredAt: value.lastDeliveredAt, suppressedUntil: value.suppressedUntil });
  }
  const state: AlertChannelState = { version: 1, entries };
  if (textEncoder.encode(JSON.stringify(state)).byteLength > ALERT_CHANNEL_LIMITS.stateBytes) return fail();
  return { state, degraded: false };
}

export function normalizeAlertChannelState(input: unknown, nowMs = Date.now()): AlertChannelState {
  const entries: AlertChannelStateEntry[] = [];
  if (!record(input) || input.version !== 1 || !Array.isArray(input.entries) || !timestamp(nowMs)) return { version: 1, entries };
  const seen = new Set<string>();
  for (const value of input.entries.slice(0, ALERT_CHANNEL_LIMITS.stateEntries)) {
    if (!record(value) || typeof value.key !== 'string' || !/^[a-f0-9]{16}$/.test(value.key) || seen.has(value.key) ||
        !timestamp(value.lastDeliveredAt) || value.lastDeliveredAt > nowMs || !timestamp(value.suppressedUntil) ||
        value.suppressedUntil < value.lastDeliveredAt ||
        value.suppressedUntil - value.lastDeliveredAt > ALERT_CHANNEL_LIMITS.maxWindowSeconds * 1000) continue;
    seen.add(value.key); entries.push({ key: value.key, lastDeliveredAt: value.lastDeliveredAt, suppressedUntil: value.suppressedUntil });
  }
  return { version: 1, entries };
}

// A stable non-cryptographic key keeps event fingerprints out of the persisted view.
function routeKey(channelId: string, code: string, fingerprint: string): string {
  let first = 0x811c9dc5, second = 0x01000193;
  for (const char of channelId + '|' + code + '|' + fingerprint) {
    first = Math.imul(first ^ char.charCodeAt(0), 0x01000193);
    second = Math.imul(second ^ char.charCodeAt(0), 0x85ebca6b);
  }
  return (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0');
}

export function routeAlertChannels(policyInput: unknown, eventsInput: unknown, stateInput: unknown = undefined, nowMs = Date.now()): AlertChannelReport {
  if (!timestamp(nowMs)) throw invalid('告警渠道时间无效');
  const policy = validateAlertChannelPolicy(policyInput);
  if (!Array.isArray(eventsInput) || eventsInput.length > ALERT_CHANNEL_LIMITS.events) throw invalid('告警事件数量无效');
  const events: AlertChannelEvent[] = eventsInput.map(value => {
    if (!record(value) || Object.keys(value).some(key => !['code', 'fingerprint', 'details'].includes(key)) ||
        typeof value.code !== 'string' || !codeSet.has(value.code) ||
        value.fingerprint !== undefined && (typeof value.fingerprint !== 'string' || !fingerprintPattern.test(value.fingerprint))) throw invalid('告警事件无效');
    return { code: value.code as AlertChannelCode, fingerprint: value.fingerprint?.toLowerCase(),
      ...(value.details === undefined ? {} : { details: validateEventDetails(value.details) }) };
  });
  const state = normalizeAlertChannelState(stateInput, nowMs);
  const activeEntries = state.entries.filter(entry => nowMs - entry.lastDeliveredAt < ALERT_CHANNEL_LIMITS.maxWindowSeconds * 1000);
  const byKey = new Map(activeEntries.map(entry => [entry.key, entry]));
  const routes: AlertChannelRoute[] = [];
  const channels = policy.channels.filter(channel => policy.enabled && channel.enabled).sort((left, right) => right.priority - left.priority || left.id.localeCompare(right.id));
  for (const event of events) for (const channel of channels) {
    if (!channel.codes.includes(event.code)) continue;
    const key = routeKey(channel.id, event.code, event.fingerprint || event.code);
    const previous = byKey.get(key);
    let action: AlertChannelRoute['action'] = 'send';
    if (previous && nowMs - previous.lastDeliveredAt < channel.dedupeSeconds * 1000) action = 'deduplicated';
    else if (previous && nowMs < previous.suppressedUntil) action = 'suppressed';
    else byKey.set(key, { key, lastDeliveredAt: nowMs, suppressedUntil: nowMs + channel.suppressSeconds * 1000 });
    routes.push({ channelId: channel.id, kind: channel.kind, code: event.code, priority: channel.priority, action,
      configured: channel.endpoint !== null, ...(event.details === undefined ? {} : { details: event.details }) });
  }
  const normalized = [...byKey.values()].sort((left, right) => right.lastDeliveredAt - left.lastDeliveredAt || left.key.localeCompare(right.key))
    .slice(0, ALERT_CHANNEL_LIMITS.stateEntries).sort((left, right) => left.key.localeCompare(right.key));
  return { version: 1, scope: 'bounded_alert_channel_routing', generatedAt: nowMs, enabled: policy.enabled,
    routes, notifications: routes.filter(route => route.action === 'send').length, state: { version: 1, entries: normalized } };
}
