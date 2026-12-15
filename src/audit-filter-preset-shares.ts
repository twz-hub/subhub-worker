import { isAuditedAction } from './audit-log';
import { AUDIT_FILTER_PRESET_LIMITS, type AuditFilterOutcome, type AuditFilterPresetBundle, type AuditFilterPresetFilters } from './audit-filter-presets';
import { PublicError, randomHex, safeEqual, sha256 } from './util';

export const AUDIT_FILTER_PRESET_SHARE_LIMITS = Object.freeze({
  shares: 32,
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
  version: 1;
  revision: number;
  shares: AuditFilterPresetShare[];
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
}

export type AuditFilterPresetShareCommand =
  | { action: 'create'; expectedStateRevision: number; bundle: unknown; ttlMinutes: number; maxUses: number }
  | { action: 'revoke'; expectedStateRevision: number; expectedRevision: number; shareId: string };

const stateKeys = new Set(['version', 'revision', 'shares']);
const shareKeys = new Set(['version', 'shareId', 'tokenHash', 'bundle', 'createdAt', 'expiresAt', 'maxUses',
  'usedCount', 'revokedAt', 'revision']);
const bundleKeys = new Set(['version', 'presets']);
const bundlePresetKeys = new Set(['id', 'name', 'filters']);
const filterKeys = new Set(['action', 'outcome', 'status', 'lookbackDays']);
const commandKeys: Record<AuditFilterPresetShareCommand['action'], Set<string>> = {
  create: new Set(['action', 'expectedStateRevision', 'bundle', 'ttlMinutes', 'maxUses']),
  revoke: new Set(['action', 'expectedStateRevision', 'expectedRevision', 'shareId']),
};
const shareIdPattern = /^[0-9a-f]{32}$/;
const tokenPattern = /^[0-9a-f]{64}$/;
const outcomes = new Set<AuditFilterOutcome>(['success', 'rejected', 'failed']);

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

function normalizeFilters(value: unknown): AuditFilterPresetFilters | null {
  if (!isRecord(value) || !exactKeys(value, filterKeys)) return null;
  const action = value.action === undefined || value.action === null ? null : value.action;
  const outcome = value.outcome === undefined || value.outcome === null ? null : value.outcome;
  const status = value.status === undefined || value.status === null ? null : value.status;
  const lookbackDays = value.lookbackDays === undefined || value.lookbackDays === null ? null : value.lookbackDays;
  if (action !== null && (typeof action !== 'string' || !isAuditedAction(action)) ||
      outcome !== null && (typeof outcome !== 'string' || !outcomes.has(outcome as AuditFilterOutcome)) ||
      status !== null && (!isSafeInteger(status) || status < 100 || status > 599) ||
      lookbackDays !== null && (!isSafeInteger(lookbackDays) || lookbackDays < 1 ||
        lookbackDays > AUDIT_FILTER_PRESET_LIMITS.lookbackDays) ||
      action === null && outcome === null && status === null && lookbackDays === null) return null;
  return { action: action as string | null, outcome: outcome as AuditFilterOutcome | null,
    status: status as number | null, lookbackDays: lookbackDays as number | null };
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
    const filters = normalizeFilters(candidate.filters);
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
  return { version: 1, revision: 0, shares: [] };
}

function validShare(value: unknown, nowMs: number): value is AuditFilterPresetShare {
  if (!isRecord(value) || !exactKeys(value, shareKeys) || value.version !== 1 ||
      typeof value.shareId !== 'string' || !shareIdPattern.test(value.shareId) ||
      typeof value.tokenHash !== 'string' || !tokenPattern.test(value.tokenHash) ||
      !isSafeInteger(value.createdAt) || value.createdAt < 0 || value.createdAt > nowMs ||
      !isSafeInteger(value.expiresAt) || value.expiresAt <= value.createdAt ||
      value.expiresAt > value.createdAt + AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes * 60_000 ||
      !isSafeInteger(value.maxUses) || value.maxUses < 1 || value.maxUses > AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses ||
      !isSafeInteger(value.usedCount) || value.usedCount < 0 || value.usedCount > value.maxUses ||
      value.revokedAt !== null && (!isSafeInteger(value.revokedAt) || value.revokedAt < value.createdAt ||
        value.revokedAt > nowMs) || !isSafeInteger(value.revision) || value.revision < 1) return false;
  const ttlMinutes = (value.expiresAt - value.createdAt) / 60_000;
  if (!Number.isInteger(ttlMinutes) || ttlMinutes < AUDIT_FILTER_PRESET_SHARE_LIMITS.minTtlMinutes) return false;
  return normalizeBundle(value.bundle) !== null;
}

export function readAuditFilterPresetShares(input: unknown, nowMs = Date.now(), writing = false): AuditFilterPresetShareRead {
  if (!validNow(nowMs)) return { state: emptyState(), degraded: true, expired: 0 };
  if (input === null || input === undefined) return { state: emptyState(), degraded: false, expired: 0 };
  if (!isRecord(input) || !exactKeys(input, stateKeys) || input.version !== 1 || !isSafeInteger(input.revision) ||
      input.revision < 0 || !Array.isArray(input.shares) || input.shares.length > AUDIT_FILTER_PRESET_SHARE_LIMITS.shares) {
    if (writing) invalid('预设分享存储版本不兼容或已损坏');
    return { state: emptyState(), degraded: true, expired: 0 };
  }
  const shares: AuditFilterPresetShare[] = [];
  let expired = 0;
  for (const candidate of input.shares) {
    if (!validShare(candidate, nowMs) || Number(candidate.revision) > Number(input.revision) ||
        shares.some(share => share.shareId === candidate.shareId || share.tokenHash === candidate.tokenHash)) {
      if (writing) invalid('预设分享存储版本不兼容或已损坏');
      return { state: emptyState(), degraded: true, expired };
    }
    if (candidate.expiresAt <= nowMs) {
      expired++;
      continue;
    }
    shares.push({ ...candidate, bundle: cloneBundle(candidate.bundle) });
  }
  return { state: { version: 1, revision: Number(input.revision), shares }, degraded: false, expired };
}

function view(share: AuditFilterPresetShare): AuditFilterPresetShareView {
  return { shareId: share.shareId, createdAt: share.createdAt, expiresAt: share.expiresAt, maxUses: share.maxUses,
    usedCount: share.usedCount, remainingUses: share.maxUses - share.usedCount, revoked: share.revokedAt !== null,
    bundlePresetCount: share.bundle.presets.length, revision: share.revision };
}

export function parseAuditFilterPresetShareListQuery(params: URLSearchParams): AuditFilterPresetShareListQuery {
  const allowed = new Set(['q', 'status', 'minRemainingUses', 'expiresWithinMinutes']);
  let invalidQuery = false;
  params.forEach((_value, key) => { if (!allowed.delete(key)) invalidQuery = true; });
  const q = params.get('q');
  const status = params.get('status');
  const remainingText = params.get('minRemainingUses');
  const expiryText = params.get('expiresWithinMinutes');
  const minRemainingUses = remainingText === null ? null : /^(?:0|[1-9]\d{0,1})$/.test(remainingText)
    ? Number(remainingText) : null;
  const expiresWithinMinutes = expiryText === null ? null : /^(?:[1-9]\d{0,3}|[1-9]\d{4})$/.test(expiryText)
    ? Number(expiryText) : null;
  if (invalidQuery || q !== null && (!/^[0-9a-f]{1,32}$/.test(q) || q.trim() !== q) ||
      status !== null && status !== 'active' && status !== 'revoked' && status !== 'exhausted' ||
      remainingText !== null && (minRemainingUses === null || minRemainingUses > AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses) ||
      expiryText !== null && (expiresWithinMinutes === null || expiresWithinMinutes > AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes)) {
    invalid('预设分享查询参数无效');
  }
  return { q, status: status as AuditFilterPresetShareListQuery['status'], minRemainingUses, expiresWithinMinutes };
}

function validListQuery(query: AuditFilterPresetShareListQuery): boolean {
  return isRecord(query) && exactKeys(query, new Set(['q', 'status', 'minRemainingUses', 'expiresWithinMinutes'])) &&
    (query.q === null || typeof query.q === 'string' && /^[0-9a-f]{1,32}$/.test(query.q)) &&
    (query.status === null || query.status === 'active' || query.status === 'revoked' || query.status === 'exhausted') &&
    (query.minRemainingUses === null || isSafeInteger(query.minRemainingUses) && query.minRemainingUses >= 0 &&
      query.minRemainingUses <= AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses) &&
    (query.expiresWithinMinutes === null || isSafeInteger(query.expiresWithinMinutes) &&
      query.expiresWithinMinutes >= 1 && query.expiresWithinMinutes <= AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes);
}

export function listAuditFilterPresetShares(input: unknown, nowMs = Date.now(),
  query?: AuditFilterPresetShareListQuery): AuditFilterPresetShareView[] {
  if (!validNow(nowMs) || query !== undefined && !validListQuery(query)) invalid('预设分享查询参数无效');
  const read = readAuditFilterPresetShares(input, nowMs);
  if (read.degraded) return [];
  const needle = query?.q ?? null;
  return read.state.shares.filter(share => {
    const remainingUses = share.maxUses - share.usedCount;
    const status = share.revokedAt !== null ? 'revoked' : remainingUses === 0 ? 'exhausted' : 'active';
    return (needle === null || share.shareId.startsWith(needle)) &&
      (query?.status === null || query?.status === undefined || status === query.status) &&
      (query?.minRemainingUses === null || query?.minRemainingUses === undefined ||
        remainingUses >= query.minRemainingUses) &&
      (query?.expiresWithinMinutes === null || query?.expiresWithinMinutes === undefined ||
        share.expiresAt <= nowMs + query.expiresWithinMinutes * 60_000);
  }).map(view);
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
  return value === 'create' || value === 'revoke';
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
  const active = read.state.shares.filter(share => share.revokedAt === null);
  if (active.length >= AUDIT_FILTER_PRESET_SHARE_LIMITS.shares) invalid('有效预设分享数量已达上限');
  const token = makeToken();
  const tokenHash = await sha256(token);
  if (read.state.shares.some(share => safeEqual(share.tokenHash, tokenHash))) invalid('预设分享令牌生成失败');
  const share: AuditFilterPresetShare = { version: 1, shareId: randomHex(16), tokenHash, bundle,
    createdAt: nowMs, expiresAt: nowMs + Number(command.ttlMinutes) * 60_000, maxUses: Number(command.maxUses),
    usedCount: 0, revokedAt: null, revision: 1 };
  const state: AuditFilterPresetShareState = { version: 1, revision: read.state.revision + 1,
    shares: [share, ...read.state.shares] };
  return { state, token, share: view(share) };
}

export function revokeAuditFilterPresetShare(input: unknown, command: unknown, nowMs = Date.now()) {
  if (!validNow(nowMs) || !isRecord(command) || command.action !== 'revoke' ||
      !exactKeys(command, commandKeys.revoke) || typeof command.shareId !== 'string' ||
      !shareIdPattern.test(command.shareId)) invalid();
  const read = readAuditFilterPresetShares(input, nowMs, true);
  if (expectedRevision(command.expectedStateRevision) !== read.state.revision) invalid('预设分享状态版本冲突');
  const current = read.state.shares.find(share => share.shareId === command.shareId);
  if (!current || current.revokedAt !== null) return { state: null, revoked: false, share: current ? view(current) : null };
  if (current.revision !== expectedShareRevision(command.expectedRevision)) invalid('预设分享版本冲突');
  if (read.state.revision >= Number.MAX_SAFE_INTEGER) invalid('预设分享状态版本已达上限');
  const revoked = { ...current, revokedAt: nowMs, revision: current.revision + 1 };
  const state: AuditFilterPresetShareState = { version: 1, revision: read.state.revision + 1,
    shares: read.state.shares.map(share => share.shareId === current.shareId ? revoked : share) };
  return { state, revoked: true, share: view(revoked) };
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
  const state: AuditFilterPresetShareState = { version: 1, revision: read.state.revision + 1,
    shares: read.state.shares.map(share => share.shareId === current.shareId ? redeemed : share) };
  return { state, bundle: cloneBundle(redeemed.bundle), share: view(redeemed) };
}

export async function updateAuditFilterPresetShares(input: unknown, command: unknown, nowMs = Date.now()) {
  if (!isRecord(command) || !commandAction(command.action)) invalid();
  if (command.action === 'create') return createAuditFilterPresetShare(input, command, nowMs);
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
