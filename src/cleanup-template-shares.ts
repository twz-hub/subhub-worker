import { cleanupEffectQuery } from './cleanup-effectiveness';
import { PublicError } from './util';

const SHARE_LIMIT = 16;
const MAX_TTL_MINUTES = 7 * 1440;
const SHARE_STATS_LIMIT = 64;
const definitionKeys = ['effectDays', 'template', 'metrics'];
const createKeys = new Set(['action', 'ttlMinutes', ...definitionKeys]);
const storedKeys = new Set(['version', 'shareId', 'createdAt', 'expiresAt', ...definitionKeys]);
export const templateShareActions = ['share_template', 'revoke_template', 'extend_template', 'rotate_template',
  'preview_revoke_templates', 'revoke_templates'] as const;

interface TemplateDefinition {
  effectDays: number;
  template: 'full' | 'overview' | 'latency' | 'custom';
  metrics?: string;
}

interface TemplateShare extends TemplateDefinition {
  version: 1;
  shareId: string;
  createdAt: number;
  expiresAt: number;
}

function validTemplate(value: unknown): value is TemplateDefinition['template'] {
  return value === 'full' || value === 'overview' || value === 'latency' || value === 'custom';
}

function validShareId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

function comparisonQuery({ effectDays, template, metrics }: TemplateDefinition) {
  const params = new URLSearchParams({ effectDays: String(effectDays), compare: 'previous', format: 'csv', template });
  if (metrics !== undefined) params.set('metrics', metrics);
  return cleanupEffectQuery(params)!;
}

function definition(input: Record<string, unknown>): TemplateDefinition {
  const { effectDays, template, metrics } = input;
  if (typeof effectDays !== 'number' || !Number.isSafeInteger(effectDays) ||
      !validTemplate(template) ||
      metrics !== undefined && (typeof metrics !== 'string' || metrics.length > 512)) {
    throw new PublicError('分享的对比模板参数无效');
  }
  const result: TemplateDefinition = { effectDays, template, ...(metrics !== undefined && { metrics }) };
  comparisonQuery(result);
  return result;
}

function readShare(raw: Record<string, unknown>, nowMs: number): TemplateShare | null {
  const { shareId, createdAt, expiresAt } = raw;
  if (raw.version !== 1 || !validShareId(shareId) || Object.keys(raw).some(key => !storedKeys.has(key)) ||
      typeof createdAt !== 'number' || !Number.isSafeInteger(createdAt) || createdAt < 0 || createdAt > nowMs ||
      typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= nowMs) return null;
  const ttlMinutes = (expiresAt - createdAt) / 60_000;
  if (!Number.isInteger(ttlMinutes) || ttlMinutes > MAX_TTL_MINUTES) return null;
  try {
    return { version: 1, shareId, createdAt, expiresAt, ...definition(raw) };
  } catch (error) {
    if (error instanceof PublicError) return null;
    throw error;
  }
}

function readShares(raw: unknown, nowMs: number, writing = false): TemplateShare[] {
  if (raw == null) return [];
  const state = raw as { version?: unknown; shares?: unknown };
  const rows = state.shares;
  if (state.version !== 1 || !Array.isArray(rows) || rows.length > SHARE_LIMIT) {
    if (writing) throw new PublicError('模板分享存储版本不兼容或已损坏');
    return [];
  }
  const active: TemplateShare[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const share = readShare(row, nowMs);
    if (share && rows.filter(item => item?.shareId === share.shareId).length === 1) active.push(share);
  }
  return active;
}

export function templateShares(raw: unknown, nowMs = Date.now(), params?: URLSearchParams) {
  const active = readShares(raw, nowMs);
  if (!params) return active;
  const template = params.get('template'), minutes = params.get('expiringMinutes');
  if (params.get('shares') !== '1' || params.getAll('shares').length !== 1 ||
      template !== null && params.getAll('template').length !== 1 ||
      minutes !== null && params.getAll('expiringMinutes').length !== 1 ||
      params.size !== 1 + Number(template !== null) + Number(minutes !== null) ||
      template !== null && !validTemplate(template) ||
      minutes !== null && (!/^[1-9]\d{0,4}$/.test(minutes) || Number(minutes) > MAX_TTL_MINUTES)) {
    throw new PublicError('模板分享列表请求无效');
  }
  const matching = template === null ? active : active.filter(item => item.template === template);
  if (minutes === null) return matching;
  const cutoff = nowMs + Number(minutes) * 60_000;
  return matching.filter(item => item.expiresAt <= cutoff).sort((left, right) => left.expiresAt - right.expiresAt);
}

export function createTemplateShare(raw: unknown, input: Record<string, unknown>, nowMs = Date.now()) {
  const { ttlMinutes = 1440 } = input;
  if (input.action !== 'share_template' || Object.keys(input).some(key => !createKeys.has(key)) ||
      typeof ttlMinutes !== 'number' || !Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > MAX_TTL_MINUTES) {
    throw new PublicError('对比模板分享请求或有效期无效');
  }
  const template = definition(input);
  const active = readShares(raw, nowMs, true);
  if (active.length >= SHARE_LIMIT) throw new PublicError('有效模板分享数量已达上限');
  const share: TemplateShare = { version: 1, shareId: crypto.randomUUID(), createdAt: nowMs,
    expiresAt: nowMs + ttlMinutes * 60_000, ...template };
  return { state: { version: 1, shares: [share, ...active] }, share };
}

export function revokeTemplateShare(raw: unknown, input: Record<string, unknown>, nowMs = Date.now()) {
  if (input.action !== 'revoke_template' || Object.keys(input).length !== 2 || !validShareId(input.shareId)) {
    throw new PublicError('撤销模板分享请求无效');
  }
  const active = readShares(raw, nowMs, true);
  const shares = active.filter(share => share.shareId !== input.shareId);
  return { state: { version: 1, shares }, revoked: shares.length !== active.length };
}

interface ShareTarget {
  shareId: string;
  expectedExpiresAt: number;
}

interface RevocationPreview {
  canRevoke: boolean;
  targets: {
    index: number;
    status: 'ready' | 'changed' | 'unavailable';
    expiresAt: number | null;
    template: TemplateDefinition['template'] | null;
  }[];
}

export type TemplateShareResult = { share: TemplateShare } | { revoked: boolean } | { revokedCount: number } |
  { preview: RevocationPreview };

function shareTarget(value: unknown): ShareTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2) {
    throw new PublicError('请指定模板分享编号和原到期时间');
  }
  const { shareId, expectedExpiresAt } = value as Partial<ShareTarget>;
  if (!validShareId(shareId) || typeof expectedExpiresAt !== 'number' ||
      !Number.isSafeInteger(expectedExpiresAt) || expectedExpiresAt < 1) {
    throw new PublicError('模板分享编号或原到期时间无效');
  }
  return { shareId, expectedExpiresAt };
}

function matchesShare(item: TemplateShare, target: ShareTarget) {
  return item.shareId === target.shareId && item.expiresAt === target.expectedExpiresAt;
}

function previewRevocations(active: TemplateShare[], selected: ShareTarget[]): RevocationPreview {
  const byId = new Map(active.map(item => [item.shareId, item]));
  const targets = selected.map((target, index): RevocationPreview['targets'][number] => {
    const item = byId.get(target.shareId);
    if (!item) return { index, status: 'unavailable', expiresAt: null, template: null };
    return { index, status: matchesShare(item, target) ? 'ready' : 'changed',
      expiresAt: item.expiresAt, template: item.template };
  });
  return { canRevoke: targets.every(target => target.status === 'ready'), targets };
}

function revokeBatch(active: TemplateShare[], input: Record<string, unknown>) {
  const { action, targets, confirmed } = input;
  const previewOnly = action === 'preview_revoke_templates';
  if (Object.keys(input).length !== (previewOnly ? 2 : 3) || !previewOnly && confirmed !== true ||
      !Array.isArray(targets) || !targets.length || targets.length > SHARE_LIMIT) {
    throw new PublicError('请指定 1–16 个分享，执行批量撤销时需要明确确认');
  }
  const selected = targets.map(shareTarget);
  const ids = new Set(selected.map(target => target.shareId));
  if (ids.size !== selected.length) throw new PublicError('批量撤销不能包含重复的分享');
  const preview = previewRevocations(active, selected);
  if (previewOnly) return { state: null, result: { preview } };
  if (!preview.canRevoke) return null;
  const shares = active.filter(item => !ids.has(item.shareId));
  return { state: { version: 1, shares }, result: { revokedCount: ids.size } };
}

function replaceShare(active: TemplateShare[], input: Record<string, unknown>) {
  const { action, ...fields } = input;
  if (action !== 'extend_template' && action !== 'rotate_template') throw new PublicError('模板分享操作无效');
  let extension = 0;
  if (action === 'extend_template') {
    const minutes = fields.extendMinutes;
    if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_TTL_MINUTES) {
      throw new PublicError('延期分钟数无效');
    }
    extension = minutes * 60_000;
    delete fields.extendMinutes;
  }
  const target = shareTarget(fields);
  const current = active.find(item => matchesShare(item, target));
  if (!current) return null;
  if (current.expiresAt + extension > current.createdAt + MAX_TTL_MINUTES * 60_000) {
    throw new PublicError('分享有效期从创建起不能超过七天');
  }
  const share = action === 'rotate_template'
    ? { ...current, shareId: crypto.randomUUID() }
    : { ...current, expiresAt: current.expiresAt + extension };
  const shares = active.map(item => item === current ? share : item);
  return { state: { version: 1, shares }, result: { share } };
}

export function updateTemplateShares(raw: unknown, input: Record<string, unknown>, nowMs = Date.now()):
    { state: { version: number; shares: TemplateShare[] } | null; result: TemplateShareResult } | null {
  if (input.action === 'share_template') {
    const { state, share } = createTemplateShare(raw, input, nowMs);
    return { state, result: { share } };
  }
  if (input.action === 'revoke_template') {
    const { state, revoked } = revokeTemplateShare(raw, input, nowMs);
    return { state: revoked ? state : null, result: { revoked } };
  }
  const active = readShares(raw, nowMs, true);
  if (input.action === 'revoke_templates' || input.action === 'preview_revoke_templates') return revokeBatch(active, input);
  return replaceShare(active, input);
}

export function sharedTemplateQuery(raw: unknown, shareId: string, nowMs = Date.now()) {
  if (!validShareId(shareId)) throw new PublicError('模板分享编号无效');
  const share = templateShares(raw, nowMs).find(item => item.shareId === shareId);
  return share ? comparisonQuery(share) : null;
}

interface TemplateShareStat {
  shareId: string;
  views: number;
  lastViewedAt: number | null;
  failedViews: number;
}

function validStat(value: unknown, nowMs: number): value is TemplateShareStat {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return validShareId(row.shareId) && Number.isSafeInteger(row.views) && Number(row.views) >= 0 &&
    Number.isSafeInteger(row.failedViews) && Number(row.failedViews) >= 0 &&
    (row.lastViewedAt === null || Number.isSafeInteger(row.lastViewedAt) && Number(row.lastViewedAt) <= nowMs && Number(row.lastViewedAt) >= 0);
}

function readShareStats(raw: unknown, nowMs: number): TemplateShareStat[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const state = raw as Record<string, unknown>;
  if (state.version !== 1 || !Array.isArray(state.entries)) return [];
  return state.entries.filter(value => validStat(value, nowMs)).slice(-SHARE_STATS_LIMIT).map(value => ({
    shareId: value.shareId, views: value.views, lastViewedAt: value.lastViewedAt, failedViews: value.failedViews,
  }));
}

export function recordTemplateShareAccess(raw: unknown, shareId: string, success: boolean, nowMs = Date.now()) {
  if (!validShareId(shareId) || !Number.isSafeInteger(nowMs) || nowMs < 0) return raw;
  const entries = readShareStats(raw, nowMs);
  const current = entries.find(entry => entry.shareId === shareId) ?? { shareId, views: 0, lastViewedAt: null, failedViews: 0 };
  if (success) { current.views++; current.lastViewedAt = nowMs; } else current.failedViews++;
  const next = [current, ...entries.filter(entry => entry.shareId !== shareId)].slice(0, SHARE_STATS_LIMIT);
  return { version: 1, entries: next };
}

export function templateShareStats(raw: unknown, sharesRaw: unknown, nowMs = Date.now(), params?: URLSearchParams) {
  const active = templateShares(sharesRaw, nowMs);
  const activeIds = new Set(active.map(share => share.shareId));
  const stats = readShareStats(raw, nowMs).filter(entry => activeIds.has(entry.shareId));
  if (!params) return stats;
  if (params.get('shareStats') !== '1' || params.getAll('shareStats').length !== 1 || params.size !== 1) {
    throw new PublicError('模板分享统计查询参数无效');
  }
  return stats.sort((left, right) => (right.lastViewedAt ?? 0) - (left.lastViewedAt ?? 0));
}
