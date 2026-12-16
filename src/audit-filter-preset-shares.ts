import { AUDIT_FILTER_PRESET_LIMITS, normalizeAuditFilterPresetFilters, type AuditFilterPresetBundle,
  type AuditFilterPresetFilters } from './audit-filter-presets';
import { PublicError, randomHex, safeEqual, sha256 } from './util';

export const AUDIT_FILTER_PRESET_SHARE_LIMITS = Object.freeze({
  shares: 32,
  events: 1024,
  statisticsDays: 30,
  tokenLength: 64,
  tokenHashLength: 64,
  minTtlMinutes: 5,
  maxTtlMinutes: 7 * 24 * 60,
  maxUses: 32,
  bundleBytes: AUDIT_FILTER_PRESET_LIMITS.bundleBytes,
});

export interface AuditFilterPresetShareBundle extends AuditFilterPresetBundle {}

export interface AuditFilterPresetShare {
  version: 1;
  shareId: string;
  tokenHash: string;
  bundle: AuditFilterPresetShareBundle;
  createdAt: number;
  expiresAt: number;
  maxUses: number;
  usedCount: number;
  revokedAt: number | null;
  revision: number;
}

export interface AuditFilterPresetShareState {
  version: 2;
  revision: number;
  shares: AuditFilterPresetShare[];
  events: AuditFilterPresetShareEvent[];
  historyTruncatedThrough: number | null;
}

export interface AuditFilterPresetShareEvent {
  action: 'created' | 'redeemed' | 'revoked' | 'updated';
  shareId: string;
  at: number;
  maxUses: number;
  remainingUses: number;
  expiresAt?: number;
}

export interface AuditFilterPresetShareRead {
  state: AuditFilterPresetShareState;
  degraded: boolean;
  expired: number;
}

export interface AuditFilterPresetShareView {
  shareId: string;
  createdAt: number;
  expiresAt: number;
  maxUses: number;
  usedCount: number;
  remainingUses: number;
  revoked: boolean;
  bundlePresetCount: number;
  revision: number;
}

export interface AuditFilterPresetShareListQuery {
  q: string | null;
  status: 'active' | 'revoked' | 'exhausted' | null;
  minRemainingUses: number | null;
  expiresWithinMinutes: number | null;
  createdFrom: string | null;
  createdThrough: string | null;
  usedCountMin: number | null;
  usedCountMax: number | null;
  lastAction: AuditFilterPresetShareEvent['action'] | null;
  lastActivityFrom: string | null;
  lastActivityThrough: string | null;
}

export interface AuditFilterPresetShareExportQuery extends AuditFilterPresetShareListQuery {
  format: 'json' | 'csv';
}

export interface AuditFilterPresetShareStatisticsQuery {
  days: number;
  shareId: string | null;
  createdFrom?: string | null;
  createdThrough?: string | null;
  action?: AuditFilterPresetShareEvent['action'] | null;
  format: 'json' | 'ndjson' | 'csv';
  compare?: 'previous';
  groupBy?: AuditFilterPresetShareStatisticsGroupBy;
  cohort?: 'created';
}

export type AuditFilterPresetShareStatisticsGroupBy = 'day' | 'action' | 'shareId' | 'day,action' | 'day,shareId' |
  'action,shareId' | 'day,action,shareId';

export type AuditFilterPresetShareCommand =
  | { action: 'create'; expectedStateRevision: number; bundle: unknown; ttlMinutes: number; maxUses: number }
  | { action: 'update'; expectedStateRevision: number; expectedRevision: number; shareId: string;
      expiresAt?: number; maxUses?: number }
  | { action: 'update-many'; expectedStateRevision: number; confirmed: true;
      shares: { shareId: string; expectedRevision: number; expiresAt?: number; maxUses?: number }[] }
  | { action: 'revoke'; expectedStateRevision: number; expectedRevision: number; shareId: string }
  | { action: 'revoke-many'; expectedStateRevision: number; confirmed: true;
      shares: { shareId: string; expectedRevision: number }[] };

const legacyStateKeys = new Set(['version', 'revision', 'shares']);
const stateKeys = new Set(['version', 'revision', 'shares', 'events', 'historyTruncatedThrough']);
const shareKeys = new Set(['version', 'shareId', 'tokenHash', 'bundle', 'createdAt', 'expiresAt', 'maxUses',
  'usedCount', 'revokedAt', 'revision']);
const shareEventKeys = new Set(['action', 'shareId', 'at', 'maxUses', 'remainingUses']);
const shareUpdatedEventKeys = new Set([...shareEventKeys, 'expiresAt']);
const bundleKeys = new Set(['version', 'presets']);
const bundlePresetKeys = new Set(['id', 'name', 'filters']);
const commandKeys: Record<AuditFilterPresetShareCommand['action'], Set<string>> = {
  create: new Set(['action', 'expectedStateRevision', 'bundle', 'ttlMinutes', 'maxUses']),
  update: new Set(['action', 'expectedStateRevision', 'expectedRevision', 'shareId', 'expiresAt', 'maxUses']),
  'update-many': new Set(['action', 'expectedStateRevision', 'confirmed', 'shares']),
  revoke: new Set(['action', 'expectedStateRevision', 'expectedRevision', 'shareId']),
  'revoke-many': new Set(['action', 'expectedStateRevision', 'confirmed', 'shares']),
};
const updateTargetKeys = new Set(['shareId', 'expectedRevision', 'expiresAt', 'maxUses']);
const revokeTargetKeys = new Set(['shareId', 'expectedRevision']);
const shareIdPattern = /^[0-9a-f]{32}$/;
const tokenPattern = /^[0-9a-f]{64}$/;
const DAY_MS = 86_400_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

function validNow(nowMs: number): boolean {
  return isSafeInteger(nowMs) && nowMs >= 0 && nowMs <= 8_640_000_000_000_000;
}

function exactKeys(value: Record<string, unknown>, keys: Set<string>): boolean {
  return Object.keys(value).every(key => keys.has(key));
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= AUDIT_FILTER_PRESET_LIMITS.idLength &&
    /^[A-Za-z0-9_-]+$/.test(value);
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= AUDIT_FILTER_PRESET_LIMITS.nameLength &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function serializedBytes(value: unknown): number {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? Number.POSITIVE_INFINITY : new TextEncoder().encode(serialized).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function normalizeBundle(value: unknown): AuditFilterPresetShareBundle | null {
  if (!isRecord(value) || !exactKeys(value, bundleKeys) || value.version !== 1 || !Array.isArray(value.presets) ||
      value.presets.length < 1 || value.presets.length > AUDIT_FILTER_PRESET_LIMITS.presets ||
      serializedBytes(value) > AUDIT_FILTER_PRESET_SHARE_LIMITS.bundleBytes) return null;
  const presets: AuditFilterPresetShareBundle['presets'] = [];
  for (const candidate of value.presets) {
    if (!isRecord(candidate) || !exactKeys(candidate, bundlePresetKeys) || !validId(candidate.id) ||
        !validName(candidate.name) || presets.some(preset => preset.id === candidate.id)) return null;
    const filters = normalizeAuditFilterPresetFilters(candidate.filters);
    if (!filters) return null;
    presets.push({ id: candidate.id, name: candidate.name, filters });
  }
  return { version: 1, presets };
}

function cloneBundle(bundle: AuditFilterPresetShareBundle): AuditFilterPresetShareBundle {
  return { version: 1, presets: bundle.presets.map(preset => ({ id: preset.id, name: preset.name,
    filters: { ...preset.filters } })) };
}

function invalid(message = '预设分享请求无效'): never {
  throw new PublicError(message);
}

function emptyState(): AuditFilterPresetShareState {
  return { version: 2, revision: 0, shares: [], events: [], historyTruncatedThrough: null };
}

function validEvent(value: unknown, nowMs: number): value is AuditFilterPresetShareEvent {
  if (!isRecord(value) || (value.action === 'updated'
    ? !exactKeys(value, shareUpdatedEventKeys) : !exactKeys(value, shareEventKeys))) return false;
  return (value.action === 'created' || value.action === 'redeemed' || value.action === 'revoked' ||
      value.action === 'updated') &&
    typeof value.shareId === 'string' && shareIdPattern.test(value.shareId) && isSafeInteger(value.at) &&
    value.at >= 0 && value.at <= nowMs && isSafeInteger(value.maxUses) && value.maxUses >= 1 &&
    value.maxUses <= AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses && isSafeInteger(value.remainingUses) &&
    value.remainingUses >= 0 && value.remainingUses <= value.maxUses &&
    (value.action !== 'created' || value.remainingUses === value.maxUses) &&
    (value.action !== 'redeemed' || value.remainingUses < value.maxUses) &&
    (value.action !== 'updated' || isSafeInteger(value.expiresAt) && value.expiresAt > value.at &&
      value.expiresAt <= value.at + AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes * 60_000);
}

function appendEvent(state: AuditFilterPresetShareState, event: AuditFilterPresetShareEvent): Pick<AuditFilterPresetShareState,
  'events' | 'historyTruncatedThrough'> {
  const events = [...state.events, event].sort((left, right) => left.at - right.at || left.action.localeCompare(right.action));
  let historyTruncatedThrough = state.historyTruncatedThrough;
  while (events.length > AUDIT_FILTER_PRESET_SHARE_LIMITS.events) {
    const removed = events.shift()!;
    historyTruncatedThrough = Math.max(historyTruncatedThrough ?? 0, removed.at);
  }
  return { events, historyTruncatedThrough };
}

function normalizeShare(value: unknown, nowMs: number): AuditFilterPresetShare | null {
  if (!isRecord(value) || !exactKeys(value, shareKeys) || value.version !== 1 ||
      typeof value.shareId !== 'string' || !shareIdPattern.test(value.shareId) ||
      typeof value.tokenHash !== 'string' || !tokenPattern.test(value.tokenHash) ||
      !isSafeInteger(value.createdAt) || value.createdAt < 0 || value.createdAt > nowMs ||
      !isSafeInteger(value.expiresAt) || value.expiresAt <= value.createdAt ||
      value.expiresAt > value.createdAt + AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes * 60_000 ||
      !isSafeInteger(value.maxUses) || value.maxUses < 1 || value.maxUses > AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses ||
      !isSafeInteger(value.usedCount) || value.usedCount < 0 || value.usedCount > value.maxUses ||
      value.revokedAt !== null && (!isSafeInteger(value.revokedAt) || value.revokedAt < value.createdAt ||
      value.revokedAt > nowMs) || !isSafeInteger(value.revision) || value.revision < 1) return null;
  const ttlMinutes = (value.expiresAt - value.createdAt) / 60_000;
  if (!Number.isInteger(ttlMinutes) || ttlMinutes < AUDIT_FILTER_PRESET_SHARE_LIMITS.minTtlMinutes) return null;
  const bundle = normalizeBundle(value.bundle);
  if (!bundle) return null;
  return { version: 1, shareId: value.shareId, tokenHash: value.tokenHash, bundle,
    createdAt: value.createdAt, expiresAt: value.expiresAt, maxUses: value.maxUses,
    usedCount: value.usedCount, revokedAt: value.revokedAt, revision: value.revision };
}

export function readAuditFilterPresetShares(input: unknown, nowMs = Date.now(), writing = false): AuditFilterPresetShareRead {
  if (!validNow(nowMs)) return { state: emptyState(), degraded: true, expired: 0 };
  if (input === null || input === undefined) return { state: emptyState(), degraded: false, expired: 0 };
  const legacy = isRecord(input) && input.version === 1 && exactKeys(input, legacyStateKeys);
  const current = isRecord(input) && input.version === 2 && exactKeys(input, stateKeys) &&
    Array.isArray(input.events) && input.events.length <= AUDIT_FILTER_PRESET_SHARE_LIMITS.events &&
    (input.historyTruncatedThrough === null || isSafeInteger(input.historyTruncatedThrough) &&
      input.historyTruncatedThrough >= 0 && input.historyTruncatedThrough <= nowMs);
  if (!isRecord(input) || (!legacy && !current) || !isSafeInteger(input.revision) || input.revision < 0 ||
      !Array.isArray(input.shares) || input.shares.length > AUDIT_FILTER_PRESET_SHARE_LIMITS.shares) {
    if (writing) invalid('预设分享存储版本不兼容或已损坏');
    return { state: emptyState(), degraded: true, expired: 0 };
  }
  const events: AuditFilterPresetShareEvent[] = [];
  let previousEventAt = -1;
  if (current && Array.isArray(input.events)) {
    for (const candidate of input.events) {
      if (!validEvent(candidate, nowMs) || candidate.at < previousEventAt) {
        if (writing) invalid('预设分享存储版本不兼容或已损坏');
        return { state: emptyState(), degraded: true, expired: 0 };
      }
      events.push({ ...candidate });
      previousEventAt = candidate.at;
    }
  }
  const shares: AuditFilterPresetShare[] = [];
  let expired = 0;
  for (const candidate of input.shares) {
    const share = normalizeShare(candidate, nowMs);
    if (!share || share.revision > Number(input.revision) ||
        shares.some(existing => existing.shareId === share.shareId || existing.tokenHash === share.tokenHash)) {
      if (writing) invalid('预设分享存储版本不兼容或已损坏');
      return { state: emptyState(), degraded: true, expired };
    }
    if (share.expiresAt <= nowMs) {
      expired++;
      continue;
    }
    shares.push(share);
  }
  return { state: { version: 2, revision: Number(input.revision), shares, events,
    historyTruncatedThrough: current ? input.historyTruncatedThrough as number | null : nowMs }, degraded: false, expired };
}

function view(share: AuditFilterPresetShare): AuditFilterPresetShareView {
  return { shareId: share.shareId, createdAt: share.createdAt, expiresAt: share.expiresAt, maxUses: share.maxUses,
    usedCount: share.usedCount, remainingUses: share.maxUses - share.usedCount, revoked: share.revokedAt !== null,
    bundlePresetCount: share.bundle.presets.length, revision: share.revision };
}

export function auditFilterPresetShareListing(input: unknown, nowMs = Date.now(),
  query?: AuditFilterPresetShareListQuery) {
  const read = readAuditFilterPresetShares(input, nowMs);
  return { stateRevision: read.state.revision, degraded: read.degraded, expired: read.expired,
    historyPartial: read.degraded || read.state.historyTruncatedThrough !== null,
    shares: listSharesFromState(read.state, nowMs, query) };
}

function parseShareListTimestamp(value: string | null, nowMs: number): string | null {
  if (value === null || typeof value !== 'string') return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const timestamp = Date.parse(value);
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > nowMs || new Date(timestamp).toISOString() !== value) return null;
  return value;
}

function parseAuditFilterPresetShareListQueryAt(params: URLSearchParams, nowMs: number): AuditFilterPresetShareListQuery {
  const allowed = new Set(['q', 'status', 'minRemainingUses', 'expiresWithinMinutes',
    'createdFrom', 'createdThrough', 'usedCountMin', 'usedCountMax', 'lastAction', 'lastActivityFrom',
    'lastActivityThrough']);
  let invalidQuery = false;
  params.forEach((_value, key) => { if (!allowed.delete(key)) invalidQuery = true; });
  const q = params.get('q');
  const status = params.get('status');
  const remainingText = params.get('minRemainingUses');
  const expiryText = params.get('expiresWithinMinutes');
  const createdFromText = params.get('createdFrom');
  const createdThroughText = params.get('createdThrough');
  const usedCountMinText = params.get('usedCountMin');
  const usedCountMaxText = params.get('usedCountMax');
  const lastAction = params.get('lastAction');
  const lastActivityFromText = params.get('lastActivityFrom');
  const lastActivityThroughText = params.get('lastActivityThrough');
  const minRemainingUses = remainingText === null ? null : /^(?:0|[1-9]\d{0,1})$/.test(remainingText)
    ? Number(remainingText) : null;
  const expiresWithinMinutes = expiryText === null ? null : /^(?:[1-9]\d{0,3}|[1-9]\d{4})$/.test(expiryText)
    ? Number(expiryText) : null;
  const createdFrom = parseShareListTimestamp(createdFromText, nowMs);
  const createdThrough = parseShareListTimestamp(createdThroughText, nowMs);
  const usedCountMin = usedCountMinText === null ? null : /^(?:0|[1-9]\d?)$/.test(usedCountMinText)
    ? Number(usedCountMinText) : null;
  const usedCountMax = usedCountMaxText === null ? null : /^(?:0|[1-9]\d?)$/.test(usedCountMaxText)
    ? Number(usedCountMaxText) : null;
  const lastActivityFrom = parseShareListTimestamp(lastActivityFromText, nowMs);
  const lastActivityThrough = parseShareListTimestamp(lastActivityThroughText, nowMs);
  if (invalidQuery || q !== null && (!/^[0-9a-f]{1,32}$/.test(q) || q.trim() !== q) ||
      status !== null && status !== 'active' && status !== 'revoked' && status !== 'exhausted' ||
      remainingText !== null && (minRemainingUses === null || minRemainingUses > AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses) ||
      expiryText !== null && (expiresWithinMinutes === null || expiresWithinMinutes > AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes) ||
      !validNow(nowMs) || createdFromText !== null && createdFrom === null ||
      createdThroughText !== null && createdThrough === null || createdFrom !== null && createdThrough !== null &&
        Date.parse(createdFrom) > Date.parse(createdThrough) ||
      usedCountMinText !== null && (usedCountMin === null || usedCountMin > AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses) ||
      usedCountMaxText !== null && (usedCountMax === null || usedCountMax > AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses) ||
      usedCountMin !== null && usedCountMax !== null && usedCountMin > usedCountMax ||
      lastAction !== null && lastAction !== 'created' && lastAction !== 'redeemed' && lastAction !== 'revoked' &&
        lastAction !== 'updated' || lastActivityFromText !== null && lastActivityFrom === null ||
      lastActivityThroughText !== null && lastActivityThrough === null ||
      lastActivityFrom !== null && lastActivityThrough !== null &&
        Date.parse(lastActivityFrom) > Date.parse(lastActivityThrough)) {
    invalid('预设分享查询参数无效');
  }
  return { q, status: status as AuditFilterPresetShareListQuery['status'], minRemainingUses, expiresWithinMinutes,
    createdFrom, createdThrough, usedCountMin, usedCountMax,
    lastAction: lastAction as AuditFilterPresetShareListQuery['lastAction'], lastActivityFrom, lastActivityThrough };
}

export function parseAuditFilterPresetShareListQuery(params: URLSearchParams, nowMs = Date.now()): AuditFilterPresetShareListQuery {
  return parseAuditFilterPresetShareListQueryAt(params, nowMs);
}

export function parseAuditFilterPresetShareExportQuery(params: URLSearchParams,
  nowMs = Date.now()): AuditFilterPresetShareExportQuery {
  const formats = params.getAll('format');
  if (formats.length > 1 || formats.length === 1 && formats[0] !== 'json' && formats[0] !== 'csv') {
    invalid('预设分享导出格式无效');
  }
  const filters = new URLSearchParams(params);
  filters.delete('format');
  return { ...parseAuditFilterPresetShareListQueryAt(filters, nowMs), format: (formats[0] ?? 'json') as 'json' | 'csv' };
}

function validListQuery(query: AuditFilterPresetShareListQuery, nowMs: number): boolean {
  if (!isRecord(query)) return false;
  const createdFrom = query.createdFrom === null ? null : parseShareListTimestamp(query.createdFrom, nowMs);
  const createdThrough = query.createdThrough === null ? null : parseShareListTimestamp(query.createdThrough, nowMs);
  const lastActivityFrom = query.lastActivityFrom === null ? null : parseShareListTimestamp(query.lastActivityFrom, nowMs);
  const lastActivityThrough = query.lastActivityThrough === null ? null : parseShareListTimestamp(query.lastActivityThrough, nowMs);
  return exactKeys(query, new Set(['q', 'status', 'minRemainingUses', 'expiresWithinMinutes',
    'createdFrom', 'createdThrough', 'usedCountMin', 'usedCountMax', 'lastAction', 'lastActivityFrom',
    'lastActivityThrough'])) &&
    (query.q === null || typeof query.q === 'string' && /^[0-9a-f]{1,32}$/.test(query.q)) &&
    (query.status === null || query.status === 'active' || query.status === 'revoked' || query.status === 'exhausted') &&
    (query.minRemainingUses === null || isSafeInteger(query.minRemainingUses) && query.minRemainingUses >= 0 &&
      query.minRemainingUses <= AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses) &&
    (query.expiresWithinMinutes === null || isSafeInteger(query.expiresWithinMinutes) &&
      query.expiresWithinMinutes >= 1 && query.expiresWithinMinutes <= AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes) &&
    (query.createdFrom === null || createdFrom !== null) && (query.createdThrough === null || createdThrough !== null) &&
    (createdFrom === null || createdThrough === null || Date.parse(createdFrom) <= Date.parse(createdThrough)) &&
    (query.usedCountMin === null || isSafeInteger(query.usedCountMin) && query.usedCountMin >= 0 &&
      query.usedCountMin <= AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses) &&
    (query.usedCountMax === null || isSafeInteger(query.usedCountMax) && query.usedCountMax >= 0 &&
      query.usedCountMax <= AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses) &&
    (query.usedCountMin === null || query.usedCountMax === null || query.usedCountMin <= query.usedCountMax) &&
    (query.lastAction === null || query.lastAction === 'created' || query.lastAction === 'redeemed' ||
      query.lastAction === 'revoked' || query.lastAction === 'updated') &&
    (query.lastActivityFrom === null || lastActivityFrom !== null) &&
    (query.lastActivityThrough === null || lastActivityThrough !== null) &&
    (lastActivityFrom === null || lastActivityThrough === null ||
      Date.parse(lastActivityFrom) <= Date.parse(lastActivityThrough));
}

function latestActivity(state: AuditFilterPresetShareState, shareId: string) {
  let at = -1;
  let action: AuditFilterPresetShareEvent['action'] | null = null;
  let ambiguous = false;
  for (const event of state.events) {
    if (event.shareId !== shareId) continue;
    if (event.at > at) {
      at = event.at;
      action = event.action;
      ambiguous = false;
    } else if (event.at === at) {
      action = null;
      ambiguous = true;
    }
  }
  return { at, action, ambiguous };
}

function listSharesFromState(state: AuditFilterPresetShareState, nowMs: number,
  query?: AuditFilterPresetShareListQuery): AuditFilterPresetShareView[] {
  if (!validNow(nowMs) || query !== undefined && !validListQuery(query, nowMs)) invalid('预设分享查询参数无效');
  const needle = query?.q ?? null;
  const activityFiltered = query?.lastAction !== null && query?.lastAction !== undefined ||
    query?.lastActivityFrom !== null && query?.lastActivityFrom !== undefined ||
    query?.lastActivityThrough !== null && query?.lastActivityThrough !== undefined;
  return state.shares.filter(share => {
    const remainingUses = share.maxUses - share.usedCount;
    const status = share.revokedAt !== null ? 'revoked' : remainingUses === 0 ? 'exhausted' : 'active';
    const matchesShare = (needle === null || share.shareId.startsWith(needle)) &&
      (query?.status === null || query?.status === undefined || status === query.status) &&
      (query?.minRemainingUses === null || query?.minRemainingUses === undefined ||
        remainingUses >= query.minRemainingUses) &&
      (query?.expiresWithinMinutes === null || query?.expiresWithinMinutes === undefined ||
        share.expiresAt <= nowMs + query.expiresWithinMinutes * 60_000) &&
      (query?.createdFrom === null || query?.createdFrom === undefined || share.createdAt >= Date.parse(query.createdFrom)) &&
      (query?.createdThrough === null || query?.createdThrough === undefined || share.createdAt <= Date.parse(query.createdThrough)) &&
      (query?.usedCountMin === null || query?.usedCountMin === undefined || share.usedCount >= query.usedCountMin) &&
      (query?.usedCountMax === null || query?.usedCountMax === undefined || share.usedCount <= query.usedCountMax);
    if (!matchesShare) return false;
    if (!activityFiltered) return true;
    const activity = latestActivity(state, share.shareId);
    if (activity.at < 0 || state.historyTruncatedThrough !== null && activity.at <= state.historyTruncatedThrough ||
        query?.lastAction !== null && query?.lastAction !== undefined &&
          (activity.ambiguous || activity.action !== query.lastAction) ||
        query?.lastActivityFrom !== null && query?.lastActivityFrom !== undefined &&
          activity.at < Date.parse(query.lastActivityFrom) ||
        query?.lastActivityThrough !== null && query?.lastActivityThrough !== undefined &&
          activity.at > Date.parse(query.lastActivityThrough)) return false;
    return true;
  }).map(view);
}

function validShareExportQuery(query: AuditFilterPresetShareExportQuery, nowMs: number): boolean {
  return isRecord(query) && exactKeys(query, new Set(['q', 'status', 'minRemainingUses', 'expiresWithinMinutes',
    'createdFrom', 'createdThrough', 'usedCountMin', 'usedCountMax', 'lastAction', 'lastActivityFrom',
    'lastActivityThrough', 'format'])) && (query.format === 'json' || query.format === 'csv') &&
    validListQuery({ q: query.q, status: query.status, minRemainingUses: query.minRemainingUses,
      expiresWithinMinutes: query.expiresWithinMinutes, createdFrom: query.createdFrom,
      createdThrough: query.createdThrough, usedCountMin: query.usedCountMin, usedCountMax: query.usedCountMax,
      lastAction: query.lastAction, lastActivityFrom: query.lastActivityFrom,
      lastActivityThrough: query.lastActivityThrough }, nowMs);
}

function exportedShare(share: AuditFilterPresetShareView) {
  const status = share.revoked ? 'revoked' : share.remainingUses === 0 ? 'exhausted' : 'active';
  return { shareId: share.shareId, status, createdAt: new Date(share.createdAt).toISOString(),
    expiresAt: new Date(share.expiresAt).toISOString(), maxUses: share.maxUses, usedCount: share.usedCount,
    remainingUses: share.remainingUses, bundlePresetCount: share.bundlePresetCount, revision: share.revision };
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : String(value);
  const safe = /^[\u0000-\u0020\uFEFF]*[=+@-]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function auditFilterPresetShareCsv(shares: readonly AuditFilterPresetShareView[]): string {
  const columns = ['share_id', 'status', 'created_at_utc', 'expires_at_utc', 'max_uses', 'used_count',
    'remaining_uses', 'bundle_preset_count', 'revision'];
  const row = (values: unknown[]) => `${values.map(csvCell).join(',')}\r\n`;
  return '\uFEFF' + row(columns) + shares.map(share => {
    const exported = exportedShare(share);
    return row([exported.shareId, exported.status, exported.createdAt, exported.expiresAt, exported.maxUses,
      exported.usedCount, exported.remainingUses, exported.bundlePresetCount, exported.revision]);
  }).join('');
}

export function auditFilterPresetShareListDownload(input: unknown, query: AuditFilterPresetShareExportQuery,
  nowMs = Date.now()) {
  if (!validNow(nowMs) || !validShareExportQuery(query, nowMs)) invalid('预设分享导出查询参数无效');
  const read = readAuditFilterPresetShares(input, nowMs);
  const filters: AuditFilterPresetShareListQuery = { q: query.q, status: query.status,
    minRemainingUses: query.minRemainingUses, expiresWithinMinutes: query.expiresWithinMinutes,
    createdFrom: query.createdFrom, createdThrough: query.createdThrough, usedCountMin: query.usedCountMin,
    usedCountMax: query.usedCountMax, lastAction: query.lastAction,
    lastActivityFrom: query.lastActivityFrom, lastActivityThrough: query.lastActivityThrough };
  const selected = listSharesFromState(read.state, nowMs, filters);
  return auditFilterPresetShareListingDownload({ stateRevision: read.state.revision, degraded: read.degraded,
    expired: read.expired, historyPartial: read.degraded || read.state.historyTruncatedThrough !== null, shares: selected }, query, nowMs);
}

export function auditFilterPresetShareListingDownload(input: ReturnType<typeof auditFilterPresetShareListing>,
  query: AuditFilterPresetShareExportQuery, nowMs = Date.now()) {
  if (!validNow(nowMs) || !validShareExportQuery(query, nowMs) || !isRecord(input) || !Array.isArray(input.shares) ||
      input.shares.length > AUDIT_FILTER_PRESET_SHARE_LIMITS.shares || !isSafeInteger(input.stateRevision) ||
      typeof input.degraded !== 'boolean' || typeof input.expired !== 'number' || typeof input.historyPartial !== 'boolean') {
    invalid('预设分享导出查询参数无效');
  }
  const rows = input.shares.map(share => exportedShare(share));
  const base = 'subhub-audit-filter-preset-shares';
  if (query.format === 'json') {
    const report = { schema: 'subhub.audit-filter-preset-shares.v1', version: 1,
      stateRevision: input.stateRevision, degraded: input.degraded, expired: input.expired,
      historyPartial: input.historyPartial,
      filters: { q: query.q, status: query.status, minRemainingUses: query.minRemainingUses,
        expiresWithinMinutes: query.expiresWithinMinutes, createdFrom: query.createdFrom,
        createdThrough: query.createdThrough, usedCountMin: query.usedCountMin, usedCountMax: query.usedCountMax,
        lastAction: query.lastAction, lastActivityFrom: query.lastActivityFrom,
        lastActivityThrough: query.lastActivityThrough }, shares: rows };
    return { format: query.format, filename: `${base}.json`, contentType: 'application/json; charset=utf-8',
      text: JSON.stringify(report) };
  }
  return { format: query.format, filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8',
    text: auditFilterPresetShareCsv(input.shares) };
}

export function listAuditFilterPresetShares(input: unknown, nowMs = Date.now(),
  query?: AuditFilterPresetShareListQuery): AuditFilterPresetShareView[] {
  if (!validNow(nowMs)) invalid('预设分享查询参数无效');
  const read = readAuditFilterPresetShares(input, nowMs);
  if (read.degraded) {
    if (query !== undefined && !validListQuery(query, nowMs)) invalid('预设分享查询参数无效');
    return [];
  }
  return listSharesFromState(read.state, nowMs, query);
}

export function parseAuditFilterPresetShareStatisticsQuery(params: URLSearchParams): AuditFilterPresetShareStatisticsQuery {
  const allowed = new Set(['days', 'shareId', 'createdFrom', 'createdThrough', 'action', 'format', 'compare', 'groupBy', 'cohort']);
  let invalidQuery = false;
  params.forEach((_value, key) => { if (!allowed.delete(key)) invalidQuery = true; });
  const daysText = params.get('days') ?? '7';
  const shareId = params.get('shareId');
  const createdFrom = params.get('createdFrom');
  const createdThrough = params.get('createdThrough');
  const createdFromAt = parseShareStatisticsUtcInstant(createdFrom);
  const createdThroughAt = parseShareStatisticsUtcInstant(createdThrough);
  const action = params.get('action');
  const format = params.get('format') ?? 'json';
  const compare = params.get('compare');
  const groupByText = params.get('groupBy');
  const cohort = params.get('cohort');
  const groupBy = parseShareStatisticsGroupBy(groupByText);
  if (invalidQuery || !/^(?:[1-9]|[12]\d|30)$/.test(daysText) ||
      shareId !== null && !shareIdPattern.test(shareId) ||
      createdFrom !== null && createdFromAt === null ||
      createdThrough !== null && createdThroughAt === null ||
      createdFromAt !== null && createdThroughAt !== null && createdFromAt > createdThroughAt ||
      action !== null && action !== 'created' && action !== 'redeemed' && action !== 'revoked' && action !== 'updated' ||
      format !== 'json' && format !== 'ndjson' && format !== 'csv' ||
      compare !== null && compare !== 'previous' || groupByText !== null && groupBy === null ||
      cohort !== null && cohort !== 'created' || cohort !== null &&
        (action !== null || groupByText !== null)) {
    invalid('预设分享统计查询参数无效');
  }
  return { days: Number(daysText), shareId, createdFrom, createdThrough,
    action: action as AuditFilterPresetShareStatisticsQuery['action'],
    format: format as AuditFilterPresetShareStatisticsQuery['format'],
    ...(compare === null ? {} : { compare: compare as 'previous' }), ...(groupBy === null ? {} : { groupBy }),
    ...(cohort === null ? {} : { cohort: cohort as 'created' }) };
}

function parseShareStatisticsUtcInstant(value: string | null): number | null {
  if (value === null || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const at = Date.parse(value);
  return Number.isSafeInteger(at) && new Date(at).toISOString() === value ? at : null;
}

const shareStatisticsDimensions = ['day', 'action', 'shareId'] as const;

function parseShareStatisticsGroupBy(value: string | null): AuditFilterPresetShareStatisticsGroupBy | null {
  if (value === null) return null;
  const dimensions = value.split(',');
  if (dimensions.length < 1 || dimensions.length > shareStatisticsDimensions.length ||
      dimensions.some(dimension => !shareStatisticsDimensions.includes(dimension as typeof shareStatisticsDimensions[number])) ||
      new Set(dimensions).size !== dimensions.length) return null;
  return shareStatisticsDimensions.filter(dimension => dimensions.includes(dimension)).join(',') as
    AuditFilterPresetShareStatisticsGroupBy;
}

function validStatisticsQuery(query: AuditFilterPresetShareStatisticsQuery): boolean {
  if (!isRecord(query) || !exactKeys(query, new Set(['days', 'shareId', 'createdFrom', 'createdThrough',
    'action', 'format', 'compare', 'groupBy', 'cohort'])) || !isSafeInteger(query.days) || query.days < 1 ||
      query.days > AUDIT_FILTER_PRESET_SHARE_LIMITS.statisticsDays ||
      query.shareId !== null && (typeof query.shareId !== 'string' || !shareIdPattern.test(query.shareId)) ||
      query.action !== undefined && query.action !== null && query.action !== 'created' && query.action !== 'redeemed' &&
        query.action !== 'revoked' && query.action !== 'updated' ||
      query.format !== 'json' && query.format !== 'ndjson' && query.format !== 'csv' ||
      query.compare !== undefined && query.compare !== 'previous' ||
      query.groupBy !== undefined && (typeof query.groupBy !== 'string' || parseShareStatisticsGroupBy(query.groupBy) !== query.groupBy) ||
      query.cohort !== undefined && query.cohort !== 'created' ||
      query.cohort === 'created' && (query.action !== undefined && query.action !== null || query.groupBy !== undefined)) return false;
  const createdFromAt = query.createdFrom === undefined || query.createdFrom === null ? null :
    typeof query.createdFrom === 'string' ? parseShareStatisticsUtcInstant(query.createdFrom) : null;
  const createdThroughAt = query.createdThrough === undefined || query.createdThrough === null ? null :
    typeof query.createdThrough === 'string' ? parseShareStatisticsUtcInstant(query.createdThrough) : null;
  if (query.createdFrom !== undefined && query.createdFrom !== null && createdFromAt === null ||
      query.createdThrough !== undefined && query.createdThrough !== null && createdThroughAt === null ||
      createdFromAt !== null && createdThroughAt !== null && createdFromAt > createdThroughAt) return false;
  return true;
}

interface AuditFilterPresetShareCohortRow {
  day: string;
  createdShares: number | null;
  redeemedShares: number | null;
  conversionRate: number | null;
  firstRedemptionLatencyMs: { sampleCount: number | null; p50: number | null; p90: number | null };
  mature: boolean;
  partial: boolean;
}

interface AuditFilterPresetShareCohortComparable {
  matureCohorts: number;
  completeCohorts: number;
  createdShares: number | null;
  redeemedShares: number | null;
  conversionRate: number | null;
  partial: boolean;
}

interface AuditFilterPresetShareCohortComparison {
  window: {
    current: { from: string; through: string; days: number };
    previous: { from: string; through: string; days: number };
  };
  current: AuditFilterPresetShareCohortComparable;
  previous: AuditFilterPresetShareCohortComparable;
  partial: boolean;
  delta: { createdShares: number; redeemedShares: number; conversionRate: number } | null;
}

interface AuditFilterPresetShareCohortReport {
  maturityDays: number;
  partial: boolean;
  cohorts: AuditFilterPresetShareCohortRow[];
  comparable: AuditFilterPresetShareCohortComparable;
  comparison?: AuditFilterPresetShareCohortComparison;
}

function firstRedemptionLatencySummary(latencies: number[] | null) {
  if (latencies === null) return { sampleCount: null, p50: null, p90: null };
  if (!latencies.length) return { sampleCount: 0, p50: null, p90: null };
  const sorted = [...latencies].sort((left, right) => left - right);
  const nearestRank = (percentile: number) => sorted[Math.ceil(sorted.length * percentile) - 1];
  return { sampleCount: sorted.length, p50: nearestRank(0.5), p90: nearestRank(0.9) };
}

function auditFilterPresetShareCreatedCohorts(state: AuditFilterPresetShareState,
  query: AuditFilterPresetShareStatisticsQuery, fromAt: number, throughAt: number, nowMs: number,
  degraded: boolean): AuditFilterPresetShareCohortReport {
  const rows = new Map<string, { dayStart: number; created: Set<string>; redeemed: Set<string>;
    firstRedemptionLatencyMs: Map<string, number>; partial: boolean }>();
  const createdByShare = new Map<string, { at: number; day: string }>();
  const eventsByShare = new Map<string, AuditFilterPresetShareEvent[]>();
  const ensureRow = (at: number) => {
    const dayStart = Math.floor(at / DAY_MS) * DAY_MS;
    const day = new Date(dayStart).toISOString().slice(0, 10);
    let row = rows.get(day);
    if (!row) {
      row = { dayStart, created: new Set(), redeemed: new Set(), firstRedemptionLatencyMs: new Map(), partial: false };
      rows.set(day, row);
    }
    return { day, row };
  };
  const selectedShare = (shareId: string) => {
    if (query.shareId !== null && query.shareId !== shareId) return false;
    if (query.createdFrom == null && query.createdThrough == null) return true;
    const share = state.shares.find(candidate => candidate.shareId === shareId);
    if (!share) return false;
    const from = query.createdFrom === undefined || query.createdFrom === null ? null : Date.parse(query.createdFrom);
    const through = query.createdThrough === undefined || query.createdThrough === null ? null : Date.parse(query.createdThrough);
    return (from === null || share.createdAt >= from) && (through === null || share.createdAt <= through);
  };
  for (const event of state.events) {
    if (!selectedShare(event.shareId)) continue;
    const shareEvents = eventsByShare.get(event.shareId) ?? [];
    shareEvents.push(event);
    eventsByShare.set(event.shareId, shareEvents);
  }
  for (const event of state.events) {
    if (event.action !== 'created' || event.at < fromAt || event.at > throughAt || !selectedShare(event.shareId)) continue;
    const { day, row } = ensureRow(event.at);
    const previous = createdByShare.get(event.shareId);
    if (previous) {
      rows.get(previous.day)!.partial = true;
      row.partial = true;
      continue;
    }
    createdByShare.set(event.shareId, { at: event.at, day });
    row.created.add(event.shareId);
  }

  for (const [shareId, created] of createdByShare) {
    const history = eventsByShare.get(shareId) ?? [];
    const row = rows.get(created.day)!;
    const actionsAtTime = new Map<number, Set<AuditFilterPresetShareEvent['action']>>();
    let capacity = 0;
    let remaining = 0;
    let createdSeen = false;
    let revoked = false;
    let consistent = true;
    for (const event of history) {
      const actions = actionsAtTime.get(event.at) ?? new Set<AuditFilterPresetShareEvent['action']>();
      actions.add(event.action);
      actionsAtTime.set(event.at, actions);
      if (event.at < created.at || revoked) {
        consistent = false;
        continue;
      }
      if (event.action === 'created') {
        if (createdSeen || event.at !== created.at) consistent = false;
        createdSeen = true;
        capacity = event.maxUses;
        remaining = event.remainingUses;
      } else if (!createdSeen || event.action === 'redeemed' &&
          (event.maxUses !== capacity || remaining < 1 || event.remainingUses !== remaining - 1)) {
        consistent = false;
      } else if (event.action === 'redeemed') {
        remaining = event.remainingUses;
      } else if (event.action === 'updated') {
        const used = capacity - remaining;
        if (event.remainingUses !== event.maxUses - used || event.maxUses < used) consistent = false;
        capacity = event.maxUses;
        remaining = event.remainingUses;
      } else if (event.action === 'revoked') {
        if (event.maxUses !== capacity || event.remainingUses !== remaining) consistent = false;
        revoked = true;
      }
    }
    if (!createdSeen || [...actionsAtTime.values()].some(actions => actions.size > 1) || !consistent) row.partial = true;
  }

  for (const share of state.shares) {
    if (share.createdAt < fromAt || share.createdAt > throughAt || !selectedShare(share.shareId)) continue;
    const { row } = ensureRow(share.createdAt);
    const created = createdByShare.get(share.shareId);
    if (!created || created.at !== share.createdAt) {
      row.partial = true;
      if (created) rows.get(created.day)!.partial = true;
      continue;
    }
    const events = (eventsByShare.get(share.shareId) ?? []).filter(event => event.at >= created.at && event.at <= nowMs);
    const redemptions = events.filter(event => event.action === 'redeemed');
    const revocations = events.filter(event => event.action === 'revoked');
    const latestCapacity = events.filter(event => event.action === 'created' || event.action === 'updated').at(-1)?.maxUses;
    if (redemptions.length !== share.usedCount ||
        (share.revokedAt === null ? revocations.length !== 0 : revocations.length !== 1 || revocations[0].at !== share.revokedAt) ||
        latestCapacity !== share.maxUses) row.partial = true;
  }

  for (const event of state.events) {
    if (event.action !== 'redeemed' || event.at > nowMs || !selectedShare(event.shareId)) continue;
    const created = createdByShare.get(event.shareId);
    if (!created) {
      const share = state.shares.find(candidate => candidate.shareId === event.shareId);
      if (share && share.createdAt >= fromAt && share.createdAt <= nowMs) ensureRow(share.createdAt).row.partial = true;
      continue;
    }
    if (event.at < created.at) {
      rows.get(created.day)!.partial = true;
      continue;
    }
    const cohort = rows.get(created.day)!;
    cohort.redeemed.add(event.shareId);
    if (!cohort.firstRedemptionLatencyMs.has(event.shareId)) {
      cohort.firstRedemptionLatencyMs.set(event.shareId, event.at - created.at);
    }
  }

  const unknownFilteredHistory = (query.createdFrom != null || query.createdThrough != null) && state.events.some(event =>
    event.at >= fromAt && event.at <= throughAt &&
    (query.shareId === null || event.shareId === query.shareId) &&
    !state.shares.some(share => share.shareId === event.shareId));
  if (unknownFilteredHistory) for (const row of rows.values()) row.partial = true;
  const historyTruncated = state.historyTruncatedThrough !== null && state.historyTruncatedThrough >= fromAt;
  const orphanedRedemption = state.events.some(event => event.action === 'redeemed' && selectedShare(event.shareId) &&
    !(eventsByShare.get(event.shareId) ?? []).some(candidate => candidate.action === 'created')) &&
    (state.historyTruncatedThrough === null || historyTruncated);
  if (orphanedRedemption) for (const row of rows.values()) row.partial = true;
  const maturityMs = AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes * 60_000;
  const cohorts: AuditFilterPresetShareCohortRow[] = [...rows].sort(([left], [right]) => left.localeCompare(right))
    .map(([day, row]) => {
      const dayEnd = row.dayStart + DAY_MS - 1;
      const mature = nowMs >= dayEnd + maturityMs;
      const partial = degraded || historyTruncated || row.partial || !mature;
      const complete = !degraded && !historyTruncated && !row.partial;
      const createdShares = complete ? row.created.size : null;
      const redeemedShares = complete ? row.redeemed.size : null;
      const latencySummary = complete && mature
        ? firstRedemptionLatencySummary([...row.firstRedemptionLatencyMs.values()])
        : firstRedemptionLatencySummary(null);
      return { day, createdShares, redeemedShares,
        conversionRate: mature && complete && row.created.size > 0 ? row.redeemed.size / row.created.size : null,
        firstRedemptionLatencyMs: latencySummary, mature, partial };
    });
  const matureCohorts = cohorts.filter(cohort => cohort.mature);
  const comparablePartial = degraded || historyTruncated || unknownFilteredHistory || matureCohorts.some(cohort => cohort.partial);
  const comparableCreated = matureCohorts.reduce((total, cohort) => total + (cohort.createdShares ?? 0), 0);
  const comparableRedeemed = matureCohorts.reduce((total, cohort) => total + (cohort.redeemedShares ?? 0), 0);
  const hasMatureCohorts = matureCohorts.length > 0;
  const comparable: AuditFilterPresetShareCohortComparable = {
    matureCohorts: matureCohorts.length,
    completeCohorts: matureCohorts.filter(cohort => !cohort.partial).length,
    createdShares: hasMatureCohorts && !comparablePartial ? comparableCreated : null,
    redeemedShares: hasMatureCohorts && !comparablePartial ? comparableRedeemed : null,
    conversionRate: hasMatureCohorts && !comparablePartial && comparableCreated > 0
      ? comparableRedeemed / comparableCreated : null,
    partial: comparablePartial,
  };
  return { maturityDays: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes / (24 * 60),
    partial: degraded || historyTruncated || unknownFilteredHistory || orphanedRedemption || cohorts.some(cohort => cohort.partial),
    cohorts, comparable };
}

export function auditFilterPresetShareStatistics(input: unknown, query: AuditFilterPresetShareStatisticsQuery,
  nowMs = Date.now()) {
  if (!validNow(nowMs) || !validStatisticsQuery(query)) invalid('预设分享统计查询参数无效');
  const read = readAuditFilterPresetShares(input, nowMs);
  const action = query.action ?? null;
  const todayStart = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const fromAt = todayStart - (query.days - 1) * DAY_MS;
  const currentDurationMs = nowMs - fromAt + 1;
  const previousFromAt = fromAt - currentDurationMs;
  const previousThroughAt = fromAt - 1;
  const createdFromAt = query.createdFrom == null ? null : Date.parse(query.createdFrom);
  const createdThroughAt = query.createdThrough == null ? null : Date.parse(query.createdThrough);
  const creationFiltered = createdFromAt !== null || createdThroughAt !== null;
  const sharesById = new Map(read.state.shares.map(share => [share.shareId, share]));
  const matchesShareSelection = (shareId: string) => {
    if (query.shareId !== null && query.shareId !== shareId) return false;
    if (!creationFiltered) return true;
    const share = sharesById.get(shareId);
    return share !== undefined && (createdFromAt === null || share.createdAt >= createdFromAt) &&
      (createdThroughAt === null || share.createdAt <= createdThroughAt);
  };
  const daily = new Map<string, { day: string; created: number; redeemed: number; revoked: number; updated: number }>();
  for (let offset = 0; offset < query.days; offset++) {
    const day = new Date(fromAt + offset * DAY_MS).toISOString().slice(0, 10);
    daily.set(day, { day, created: 0, redeemed: 0, revoked: 0, updated: 0 });
  }
  const shares = new Map<string, { shareId: string; created: number; redeemed: number; revoked: number;
    updated: number; lastEventAt: number }>();
  const groups = new Map<string, { key: string; dimensions?: Record<string, string>; created: number; redeemed: number;
    revoked: number; updated: number; lastEventAt: number }>();
  const groupDimensions = query.groupBy?.split(',') as Array<'day' | 'action' | 'shareId'> | undefined;
  const events = read.state.events.filter(event => event.at >= fromAt && event.at <= nowMs &&
    matchesShareSelection(event.shareId) && (action === null || event.action === action));
  const totals = { created: 0, redeemed: 0, revoked: 0, updated: 0 };
  for (const event of events) {
    const day = new Date(event.at).toISOString().slice(0, 10);
    const dayRow = daily.get(day);
    if (!dayRow) continue;
    const shareRow = shares.get(event.shareId) ?? { shareId: event.shareId, created: 0, redeemed: 0, revoked: 0,
      updated: 0, lastEventAt: event.at };
    dayRow[event.action]++;
    shareRow[event.action]++;
    shareRow.lastEventAt = Math.max(shareRow.lastEventAt, event.at);
    shares.set(event.shareId, shareRow);
    totals[event.action]++;
    if (groupDimensions !== undefined) {
      const values = Object.fromEntries(groupDimensions.map(dimension => [dimension,
        dimension === 'day' ? day : dimension === 'action' ? event.action : event.shareId])) as Record<string, string>;
      const key = groupDimensions.length === 1 ? values[groupDimensions[0]] : JSON.stringify(values);
      const group = groups.get(key) ?? { key, ...(groupDimensions.length === 1 ? {} : { dimensions: values }),
        created: 0, redeemed: 0, revoked: 0, updated: 0, lastEventAt: event.at };
      group[event.action]++;
      group.lastEventAt = Math.max(group.lastEventAt, event.at);
      groups.set(key, group);
    }
  }
  const previousEvents = query.compare === 'previous' ? read.state.events.filter(event =>
    event.at >= previousFromAt && event.at <= previousThroughAt &&
    matchesShareSelection(event.shareId) && (action === null || event.action === action)) : [];
  const previousTotals = { created: 0, redeemed: 0, revoked: 0, updated: 0 };
  for (const event of previousEvents) previousTotals[event.action]++;
  const unknownCurrentFilteredShares = creationFiltered && read.state.events.some(event => event.at >= fromAt &&
    event.at <= nowMs && (query.shareId === null || event.shareId === query.shareId) &&
    (action === null || event.action === action) && !sharesById.has(event.shareId));
  const unknownPreviousFilteredShares = creationFiltered && query.compare === 'previous' && read.state.events.some(event =>
    event.at >= previousFromAt && event.at <= previousThroughAt &&
    (query.shareId === null || event.shareId === query.shareId) &&
    (action === null || event.action === action) && !sharesById.has(event.shareId));
  const currentPartial = read.degraded || unknownCurrentFilteredShares || read.state.historyTruncatedThrough !== null &&
    fromAt <= read.state.historyTruncatedThrough;
  let cohortReport = query.cohort === 'created'
    ? auditFilterPresetShareCreatedCohorts(read.state, query, fromAt, nowMs, nowMs, read.degraded) : null;
  if (cohortReport && query.compare === 'previous') {
    const previousCohortFromAt = fromAt - query.days * DAY_MS;
    const previousCohortThroughAt = fromAt - 1;
    const previousCohortReport = auditFilterPresetShareCreatedCohorts(read.state, query, previousCohortFromAt,
      previousCohortThroughAt, nowMs, read.degraded);
    const current = { ...cohortReport.comparable, partial: cohortReport.partial };
    const previous = { ...previousCohortReport.comparable, partial: previousCohortReport.partial };
    const comparable = !current.partial && !previous.partial && current.matureCohorts > 0 &&
      previous.matureCohorts > 0 && current.conversionRate !== null && previous.conversionRate !== null;
    cohortReport.comparison = {
      window: {
        current: { from: new Date(fromAt).toISOString().slice(0, 10),
          through: new Date(nowMs).toISOString().slice(0, 10), days: query.days },
        previous: { from: new Date(previousCohortFromAt).toISOString().slice(0, 10),
          through: new Date(previousCohortThroughAt).toISOString().slice(0, 10), days: query.days },
      },
      current,
      previous,
      partial: !comparable,
      delta: comparable ? {
        createdShares: current.createdShares! - previous.createdShares!,
        redeemedShares: current.redeemedShares! - previous.redeemedShares!,
        conversionRate: current.conversionRate! - previous.conversionRate!,
      } : null,
    };
  }
  const previousPartial = read.degraded || unknownPreviousFilteredShares || read.state.historyTruncatedThrough !== null &&
    previousFromAt <= read.state.historyTruncatedThrough;
  const comparison = query.compare === 'previous' ? {
    window: { from: new Date(previousFromAt).toISOString().slice(0, 10),
      through: new Date(previousThroughAt).toISOString().slice(0, 10), days: query.days,
      fromAt: new Date(previousFromAt).toISOString(), throughAt: new Date(previousThroughAt).toISOString(),
      durationMs: currentDurationMs },
    degraded: read.degraded, partial: previousPartial,
    matchingEvents: previousEvents.length, totals: previousTotals,
    delta: currentPartial || previousPartial ? null : {
      created: totals.created - previousTotals.created,
      redeemed: totals.redeemed - previousTotals.redeemed,
      revoked: totals.revoked - previousTotals.revoked,
      updated: totals.updated - previousTotals.updated,
    },
  } : null;
  return { version: 1 as const, scope: 'audit_filter_preset_share_statistics' as const,
    generatedAt: new Date(nowMs).toISOString(), window: { from: new Date(fromAt).toISOString().slice(0, 10),
      through: new Date(nowMs).toISOString().slice(0, 10), days: query.days,
      fromAt: new Date(fromAt).toISOString(), throughAt: new Date(nowMs).toISOString(), durationMs: currentDurationMs },
    filters: { shareId: query.shareId, createdFrom: query.createdFrom ?? null, createdThrough: query.createdThrough ?? null,
      action, ...(query.groupBy === undefined ? {} : { groupBy: query.groupBy }),
      ...(query.cohort === undefined ? {} : { cohort: query.cohort }) },
    degraded: read.degraded, partial: currentPartial || (cohortReport?.partial ?? false),
    matchingEvents: events.length, totals, comparison,
    daily: [...daily.values()], shares: [...shares.values()].sort((left, right) => left.shareId.localeCompare(right.shareId)),
    groups: [...groups.values()].sort((left, right) => left.key.localeCompare(right.key)),
    ...(cohortReport === null ? {} : { cohort: cohortReport }) };
}

export function auditFilterPresetShareStatisticsDownload(input: unknown, query: AuditFilterPresetShareStatisticsQuery,
  nowMs = Date.now()) {
  const report = auditFilterPresetShareStatistics(input, query, nowMs);
  const base = 'subhub-audit-filter-preset-share-statistics';
  if (query.format === 'json') return { format: query.format, filename: `${base}.json`,
    contentType: 'application/json; charset=utf-8', text: JSON.stringify(report) };
  if (query.format === 'ndjson') return { format: query.format, filename: `${base}.ndjson`,
    contentType: 'application/x-ndjson; charset=utf-8', text: [JSON.stringify({ type: 'metadata', ...report,
      daily: undefined, shares: undefined, groups: undefined,
      ...(report.cohort ? { cohort: { ...report.cohort, cohorts: undefined } } : {}) }),
      ...report.daily.map(row => JSON.stringify({ type: 'daily', ...row })),
      ...report.shares.map(row => JSON.stringify({ type: 'share', ...row })),
      ...report.groups.map(row => JSON.stringify({ type: 'group', ...row })),
      ...(report.cohort?.cohorts ?? []).map(row => JSON.stringify({ type: 'cohort', ...row }))].join('\n') + '\n' };
  const columns = ['record_type', 'day', 'share_id', 'created', 'redeemed', 'revoked', 'updated', 'last_event_at', 'partial',
    'comparison', 'group_key', 'group_dimensions', 'filters', 'group_by', 'window', 'cohort_report', 'cohort_conversion_rate',
    'cohort_mature', 'first_redemption_latency_sample_count', 'first_redemption_latency_p50_ms',
    'first_redemption_latency_p90_ms'];
  const cell = (value: unknown) => `"${(value === null || value === undefined ? '' :
    typeof value === 'string' ? value : JSON.stringify(value)).replaceAll('"', '""')}"`;
  const row = (values: unknown[]) => `${values.map(cell).join(',')}\r\n`;
  const text = '\uFEFF' + row(columns) + row(['metadata', report.generatedAt, null, report.totals.created,
    report.totals.redeemed, report.totals.revoked, report.totals.updated, null, report.partial, report.comparison, null, null,
    report.filters, query.groupBy, report.window, report.cohort ? { maturityDays: report.cohort.maturityDays,
      partial: report.cohort.partial, comparable: report.cohort.comparable,
      ...(report.cohort.comparison ? { comparison: report.cohort.comparison } : {}) } : null, null, null, null, null, null]) +
    report.daily.map(item => row(['daily', item.day, null, item.created, item.redeemed, item.revoked, item.updated, null,
      report.partial, null, null, null, null, null, null, null, null, null, null, null, null])).join('') +
    report.shares.map(item => row(['share', null, item.shareId, item.created, item.redeemed, item.revoked, item.updated,
      new Date(item.lastEventAt).toISOString(), report.partial, null, null, null, null, null, null, null, null, null, null, null, null])).join('') +
    report.groups.map(item => row(['group', null, null, item.created, item.redeemed, item.revoked, item.updated,
      new Date(item.lastEventAt).toISOString(), report.partial, null, item.key, item.dimensions ?? null,
      null, query.groupBy, null, null, null, null, null, null, null])).join('') +
    (report.cohort?.cohorts ?? []).map(item => row(['cohort', item.day, null, item.createdShares, item.redeemedShares,
      null, null, null, item.partial, null, null, null, null, null, null, null, item.conversionRate, item.mature,
      item.firstRedemptionLatencyMs.sampleCount, item.firstRedemptionLatencyMs.p50, item.firstRedemptionLatencyMs.p90])).join('');
  return { format: query.format, filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', text };
}

function expectedRevision(value: unknown): number {
  if (!isSafeInteger(value) || Number(value) < 0) invalid('预设分享状态版本无效');
  return Number(value);
}

function expectedShareRevision(value: unknown): number {
  if (!isSafeInteger(value) || Number(value) < 1) invalid('预设分享版本无效');
  return Number(value);
}

function commandAction(value: unknown): value is AuditFilterPresetShareCommand['action'] {
  return value === 'create' || value === 'update' || value === 'update-many' || value === 'revoke' ||
    value === 'revoke-many';
}

function makeToken(): string {
  return randomHex(AUDIT_FILTER_PRESET_SHARE_LIMITS.tokenLength / 2);
}

export async function createAuditFilterPresetShare(input: unknown, command: unknown, nowMs = Date.now()) {
  if (!validNow(nowMs) || !isRecord(command) || command.action !== 'create' ||
      !exactKeys(command, commandKeys.create) || !isSafeInteger(command.ttlMinutes) ||
      command.ttlMinutes < AUDIT_FILTER_PRESET_SHARE_LIMITS.minTtlMinutes ||
      command.ttlMinutes > AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes || !isSafeInteger(command.maxUses) ||
      command.maxUses < 1 || command.maxUses > AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses) invalid();
  const read = readAuditFilterPresetShares(input, nowMs, true);
  if (expectedRevision(command.expectedStateRevision) !== read.state.revision) invalid('预设分享状态版本冲突');
  if (read.state.revision >= Number.MAX_SAFE_INTEGER) invalid('预设分享状态版本已达上限');
  const bundle = normalizeBundle(command.bundle);
  if (!bundle) invalid('预设分享导入包无效');
  const active = read.state.shares.filter(share => share.revokedAt === null && share.usedCount < share.maxUses);
  if (active.length >= AUDIT_FILTER_PRESET_SHARE_LIMITS.shares) invalid('有效预设分享数量已达上限');
  const retainedShares = [...read.state.shares];
  while (retainedShares.length >= AUDIT_FILTER_PRESET_SHARE_LIMITS.shares) {
    const removable = retainedShares.filter(share => share.revokedAt !== null || share.usedCount >= share.maxUses)
      .sort((left, right) => left.createdAt - right.createdAt || left.shareId.localeCompare(right.shareId))[0];
    if (!removable) invalid('有效预设分享数量已达上限');
    retainedShares.splice(retainedShares.indexOf(removable), 1);
  }
  const token = makeToken();
  const tokenHash = await sha256(token);
  if (read.state.shares.some(share => safeEqual(share.tokenHash, tokenHash))) invalid('预设分享令牌生成失败');
  const share: AuditFilterPresetShare = { version: 1, shareId: randomHex(16), tokenHash, bundle,
    createdAt: nowMs, expiresAt: nowMs + Number(command.ttlMinutes) * 60_000, maxUses: Number(command.maxUses),
    usedCount: 0, revokedAt: null, revision: 1 };
  const eventHistory = appendEvent(read.state, { action: 'created', shareId: share.shareId, at: nowMs,
    maxUses: share.maxUses, remainingUses: share.maxUses });
  const state: AuditFilterPresetShareState = { ...read.state, revision: read.state.revision + 1,
    shares: [share, ...retainedShares], ...eventHistory };
  return { state, token, share: view(share) };
}

export function updateAuditFilterPresetShare(input: unknown, command: unknown, nowMs = Date.now()) {
  if (!validNow(nowMs) || !isRecord(command) || command.action !== 'update' ||
      !exactKeys(command, commandKeys.update) || typeof command.shareId !== 'string' ||
      !shareIdPattern.test(command.shareId) || !Object.hasOwn(command, 'expiresAt') && !Object.hasOwn(command, 'maxUses') ||
      Object.hasOwn(command, 'expiresAt') && !isSafeInteger(command.expiresAt) ||
      Object.hasOwn(command, 'maxUses') && (!isSafeInteger(command.maxUses) || command.maxUses < 1 ||
        command.maxUses > AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses)) invalid();
  const read = readAuditFilterPresetShares(input, nowMs, true);
  if (expectedRevision(command.expectedStateRevision) !== read.state.revision) invalid('预设分享状态版本冲突');
  const current = read.state.shares.find(share => share.shareId === command.shareId);
  if (!current) invalid('预设分享不存在或已过期');
  if (current.revision !== expectedShareRevision(command.expectedRevision)) invalid('预设分享版本冲突');
  if (current.revokedAt !== null || current.usedCount >= current.maxUses) invalid('预设分享已撤销或已耗尽');
  const expiresAt = Object.hasOwn(command, 'expiresAt') ? Number(command.expiresAt) : current.expiresAt;
  const maxUses = Object.hasOwn(command, 'maxUses') ? Number(command.maxUses) : current.maxUses;
  const minimumExpiresAt = current.createdAt + AUDIT_FILTER_PRESET_SHARE_LIMITS.minTtlMinutes * 60_000;
  const maximumExpiresAt = current.createdAt + AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes * 60_000;
  if (expiresAt <= nowMs || expiresAt < minimumExpiresAt || expiresAt > maximumExpiresAt ||
      (expiresAt - current.createdAt) % 60_000 !== 0 ||
      maxUses < current.usedCount) {
    invalid('预设分享期限或使用上限无效');
  }
  if (expiresAt === current.expiresAt && maxUses === current.maxUses) invalid('预设分享没有任何变更');
  if (read.state.revision >= Number.MAX_SAFE_INTEGER || current.revision >= Number.MAX_SAFE_INTEGER) {
    invalid('预设分享版本已达上限');
  }
  const updated: AuditFilterPresetShare = { ...current, expiresAt, maxUses, revision: current.revision + 1 };
  const eventHistory = appendEvent(read.state, { action: 'updated', shareId: current.shareId, at: nowMs,
    expiresAt, maxUses, remainingUses: maxUses - current.usedCount });
  const state: AuditFilterPresetShareState = { ...read.state, revision: read.state.revision + 1,
    shares: read.state.shares.map(share => share.shareId === current.shareId ? updated : share), ...eventHistory };
  return { state, updated: true, share: view(updated) };
}

export function updateAuditFilterPresetSharesMany(input: unknown, command: unknown, nowMs = Date.now()) {
  if (!validNow(nowMs) || !isRecord(command) || command.action !== 'update-many' ||
      !exactKeys(command, commandKeys['update-many']) || command.confirmed !== true ||
      !Array.isArray(command.shares) || command.shares.length < 1 ||
      command.shares.length > AUDIT_FILTER_PRESET_SHARE_LIMITS.shares) invalid();
  const targets = new Map<string, { expectedRevision: number; expiresAt?: number; maxUses?: number }>();
  for (const target of command.shares) {
    if (!isRecord(target) || !exactKeys(target, updateTargetKeys) || typeof target.shareId !== 'string' ||
        !shareIdPattern.test(target.shareId) || targets.has(target.shareId) ||
        !Object.hasOwn(target, 'expiresAt') && !Object.hasOwn(target, 'maxUses') ||
        Object.hasOwn(target, 'expiresAt') && !isSafeInteger(target.expiresAt) ||
        Object.hasOwn(target, 'maxUses') && (!isSafeInteger(target.maxUses) || target.maxUses < 1 ||
          target.maxUses > AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses)) invalid();
    targets.set(target.shareId, { expectedRevision: expectedShareRevision(target.expectedRevision),
      ...(Object.hasOwn(target, 'expiresAt') ? { expiresAt: Number(target.expiresAt) } : {}),
      ...(Object.hasOwn(target, 'maxUses') ? { maxUses: Number(target.maxUses) } : {}) });
  }

  const read = readAuditFilterPresetShares(input, nowMs, true);
  if (expectedRevision(command.expectedStateRevision) !== read.state.revision) invalid('预设分享状态版本冲突');
  const selected: { current: AuditFilterPresetShare; expiresAt: number; maxUses: number }[] = [];
  for (const [shareId, target] of targets) {
    const current = read.state.shares.find(share => share.shareId === shareId);
    if (!current) invalid('预设分享不存在或已过期');
    if (current.revision !== target.expectedRevision) invalid('预设分享版本冲突');
    if (current.revokedAt !== null || current.usedCount >= current.maxUses) invalid('预设分享已撤销或已耗尽');
    const expiresAt = target.expiresAt ?? current.expiresAt;
    const maxUses = target.maxUses ?? current.maxUses;
    const minimumExpiresAt = current.createdAt + AUDIT_FILTER_PRESET_SHARE_LIMITS.minTtlMinutes * 60_000;
    const maximumExpiresAt = current.createdAt + AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes * 60_000;
    if (expiresAt <= nowMs || expiresAt < minimumExpiresAt || expiresAt > maximumExpiresAt ||
        (expiresAt - current.createdAt) % 60_000 !== 0 ||
        maxUses < current.usedCount) invalid('预设分享期限或使用上限无效');
    if (expiresAt === current.expiresAt && maxUses === current.maxUses) invalid('预设分享没有任何变更');
    if (current.revision >= Number.MAX_SAFE_INTEGER) invalid('预设分享版本已达上限');
    selected.push({ current, expiresAt, maxUses });
  }
  if (read.state.revision >= Number.MAX_SAFE_INTEGER) invalid('预设分享状态版本已达上限');

  const updated = selected.map(({ current, expiresAt, maxUses }) => ({ ...current, expiresAt, maxUses,
    revision: current.revision + 1 }));
  let eventHistory = { events: read.state.events, historyTruncatedThrough: read.state.historyTruncatedThrough };
  for (const share of updated) {
    eventHistory = appendEvent({ ...read.state, ...eventHistory }, { action: 'updated', shareId: share.shareId,
      at: nowMs, expiresAt: share.expiresAt, maxUses: share.maxUses,
      remainingUses: share.maxUses - share.usedCount });
  }
  const updatedById = new Map(updated.map(share => [share.shareId, share]));
  const state: AuditFilterPresetShareState = { ...read.state, ...eventHistory, revision: read.state.revision + 1,
    shares: read.state.shares.map(share => updatedById.get(share.shareId) ?? share) };
  return { state, updated: true, stateRevision: state.revision,
    shares: updated.map(view) };
}

export type AuditFilterPresetShareUpdateResult = ReturnType<typeof updateAuditFilterPresetShare> |
  ReturnType<typeof updateAuditFilterPresetSharesMany>;

export async function updateAuditFilterPresetShareCommand(input: unknown, command: unknown,
  nowMs = Date.now()): Promise<AuditFilterPresetShareUpdateResult> {
  if (!isRecord(command)) invalid();
  if (command.action === 'update') return updateAuditFilterPresetShare(input, command, nowMs);
  if (command.action === 'update-many') return updateAuditFilterPresetSharesMany(input, command, nowMs);
  invalid('预设分享更新命令无效');
}

export function revokeAuditFilterPresetShare(input: unknown, command: unknown, nowMs = Date.now()) {
  if (isRecord(command) && command.action === 'revoke-many') return revokeAuditFilterPresetShares(input, command, nowMs);
  if (!validNow(nowMs) || !isRecord(command) || command.action !== 'revoke' ||
      !exactKeys(command, commandKeys.revoke) || typeof command.shareId !== 'string' ||
      !shareIdPattern.test(command.shareId)) invalid();
  const read = readAuditFilterPresetShares(input, nowMs, true);
  if (expectedRevision(command.expectedStateRevision) !== read.state.revision) invalid('预设分享状态版本冲突');
  const current = read.state.shares.find(share => share.shareId === command.shareId);
  if (!current || current.revokedAt !== null) return { state: null, revoked: false, share: current ? view(current) : null };
  if (current.revision !== expectedShareRevision(command.expectedRevision)) invalid('预设分享版本冲突');
  if (read.state.revision >= Number.MAX_SAFE_INTEGER || current.revision >= Number.MAX_SAFE_INTEGER) {
    invalid('预设分享版本已达上限');
  }
  const revoked = { ...current, revokedAt: nowMs, revision: current.revision + 1 };
  const eventHistory = appendEvent(read.state, { action: 'revoked', shareId: current.shareId, at: nowMs,
    maxUses: current.maxUses, remainingUses: current.maxUses - current.usedCount });
  const state: AuditFilterPresetShareState = { ...read.state, revision: read.state.revision + 1,
    shares: read.state.shares.map(share => share.shareId === current.shareId ? revoked : share), ...eventHistory };
  return { state, revoked: true, share: view(revoked) };
}

export function revokeAuditFilterPresetShares(input: unknown, command: unknown, nowMs = Date.now()) {
  if (!validNow(nowMs) || !isRecord(command) || command.action !== 'revoke-many' ||
      !exactKeys(command, commandKeys['revoke-many']) || command.confirmed !== true ||
      !Array.isArray(command.shares) || command.shares.length < 1 ||
      command.shares.length > AUDIT_FILTER_PRESET_SHARE_LIMITS.shares) invalid();
  const targets = new Map<string, number>();
  for (const target of command.shares) {
    if (!isRecord(target) || !exactKeys(target, revokeTargetKeys) || typeof target.shareId !== 'string' ||
        !shareIdPattern.test(target.shareId) || targets.has(target.shareId)) invalid();
    targets.set(target.shareId, expectedShareRevision(target.expectedRevision));
  }
  const read = readAuditFilterPresetShares(input, nowMs, true);
  if (expectedRevision(command.expectedStateRevision) !== read.state.revision) invalid('预设分享状态版本冲突');
  const selected: AuditFilterPresetShare[] = [];
  for (const [shareId, revision] of targets) {
    const current = read.state.shares.find(share => share.shareId === shareId);
    if (!current) invalid('预设分享不存在或已过期');
    if (current.revision !== revision) invalid('预设分享版本冲突');
    if (current.revokedAt === null && current.revision >= Number.MAX_SAFE_INTEGER) invalid('预设分享版本已达上限');
    selected.push(current);
  }
  const active = selected.filter(share => share.revokedAt === null);
  if (!active.length) return { state: null, revoked: false, stateRevision: read.state.revision,
    shares: selected.map(view) };
  if (read.state.revision >= Number.MAX_SAFE_INTEGER) invalid('预设分享状态版本已达上限');
  let eventHistory = { events: read.state.events, historyTruncatedThrough: read.state.historyTruncatedThrough };
  for (const current of active) {
    eventHistory = appendEvent({ ...read.state, ...eventHistory }, { action: 'revoked', shareId: current.shareId,
      at: nowMs, maxUses: current.maxUses, remainingUses: current.maxUses - current.usedCount });
  }
  const state: AuditFilterPresetShareState = { ...read.state, ...eventHistory, revision: read.state.revision + 1,
    shares: read.state.shares.map(share => targets.has(share.shareId) && share.revokedAt === null
      ? { ...share, revokedAt: nowMs, revision: share.revision + 1 } : share) };
  return { state, revoked: true, stateRevision: state.revision,
    shares: selected.map(share => view(state.shares.find(candidate => candidate.shareId === share.shareId)!)) };
}

export async function redeemAuditFilterPresetShare(input: unknown, token: unknown, nowMs = Date.now()) {
  if (!validNow(nowMs) || typeof token !== 'string' || !tokenPattern.test(token)) {
    invalid('预设分享令牌无效或已失效');
  }
  const read = readAuditFilterPresetShares(input, nowMs, true);
  const tokenHash = await sha256(token);
  const current = read.state.shares.find(share => safeEqual(share.tokenHash, tokenHash));
  if (!current || current.revokedAt !== null || current.expiresAt <= nowMs || current.usedCount >= current.maxUses) {
    invalid('预设分享令牌无效或已失效');
  }
  if (read.state.revision >= Number.MAX_SAFE_INTEGER || current.revision >= Number.MAX_SAFE_INTEGER) {
    invalid('预设分享版本已达上限');
  }
  const redeemed = { ...current, usedCount: current.usedCount + 1, revision: current.revision + 1 };
  const eventHistory = appendEvent(read.state, { action: 'redeemed', shareId: current.shareId, at: nowMs,
    maxUses: current.maxUses, remainingUses: current.maxUses - redeemed.usedCount });
  const state: AuditFilterPresetShareState = { ...read.state, revision: read.state.revision + 1,
    shares: read.state.shares.map(share => share.shareId === current.shareId ? redeemed : share), ...eventHistory };
  return { state, bundle: cloneBundle(redeemed.bundle), share: view(redeemed) };
}

export async function updateAuditFilterPresetShares(input: unknown, command: unknown, nowMs = Date.now()) {
  if (!isRecord(command) || !commandAction(command.action)) invalid();
  if (command.action === 'create') return createAuditFilterPresetShare(input, command, nowMs);
  if (command.action === 'update') return updateAuditFilterPresetShare(input, command, nowMs);
  if (command.action === 'update-many') return updateAuditFilterPresetSharesMany(input, command, nowMs);
  return revokeAuditFilterPresetShare(input, command, nowMs);
}

export function shareAuditFilterPresetBundle(input: unknown): AuditFilterPresetShareBundle {
  const bundle = normalizeBundle(input);
  if (!bundle) invalid('预设分享导入包无效');
  return cloneBundle(bundle);
}

export function isAuditFilterPresetShareBundle(value: unknown): value is AuditFilterPresetShareBundle {
  return normalizeBundle(value) !== null;
}
