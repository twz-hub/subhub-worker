import { cleanupEffectQuery } from './cleanup-effectiveness';
import { PublicError } from './util';

const SHARE_LIMIT = 16;
const MAX_TTL_MINUTES = 7 * 1440;
const definitionKeys = ['effectDays', 'template', 'metrics'];
const createKeys = new Set(['action', 'ttlMinutes', ...definitionKeys]);
const storedKeys = new Set(['version', 'shareId', 'createdAt', 'expiresAt', ...definitionKeys]);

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
      template !== 'full' && template !== 'overview' && template !== 'latency' && template !== 'custom' ||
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

export function templateShares(raw: unknown, nowMs = Date.now()) {
  return readShares(raw, nowMs);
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

export function sharedTemplateQuery(raw: unknown, shareId: string, nowMs = Date.now()) {
  if (!validShareId(shareId)) throw new PublicError('模板分享编号无效');
  const share = templateShares(raw, nowMs).find(item => item.shareId === shareId);
  return share ? comparisonQuery(share) : null;
}
