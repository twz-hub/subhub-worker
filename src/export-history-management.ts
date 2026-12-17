import { EXPORT_EXECUTION_HISTORY_LIMITS, readExportExecutionHistory, type ExportExecutionHistoryState } from './export-execution-history';
import { EXPORT_COMPATIBILITY_FORMATS, type ExportCompatibilityFormat } from './export-compatibility-v2';
import { PublicError, sha256 } from './util';

type ExportHistoryPruneSelector = { throughId: number; before?: never; retention?: never } |
  { throughId?: never; before: string; retention?: never } |
  { throughId?: never; before?: never; retention: ExportHistoryRetentionPolicy };

export interface ExportHistoryRetentionPolicy {
  maxAgeDays?: number;
  maxEntries?: number;
}

interface ExportHistoryRetentionSimulation {
  policy: ExportHistoryRetentionPolicy;
  evaluatedAt: number;
  ageCutoffBefore: number | null;
  ageEligibleCount: number;
  countEligibleCount: number;
  requestedThroughId: number;
}

interface ExportHistoryFormatImpact {
  format: ExportCompatibilityFormat;
  currentCount: number;
  removeCount: number;
  retainedCount: number;
}

export type ExportHistoryPruneCommand = (({ action: 'preview' } & ExportHistoryPruneSelector) |
  ({ action: 'apply'; expectedSequence: number; fingerprint: string; confirmed: true } & ExportHistoryPruneSelector)) &
  { keepLatestRejected?: number; asOf?: number };

export interface ExportHistoryPrunePlan {
  version: 2 | 3;
  scope: 'export_execution_history_prune';
  throughId: number;
  selector: { type: 'throughId'; throughId: number } | { type: 'before'; before: string } |
    { type: 'retention'; policy: ExportHistoryRetentionPolicy };
  expectedSequence: number;
  removeCount: number;
  retainedCount: number;
  retention?: ExportHistoryRetentionSimulation;
  byFormat?: ExportHistoryFormatImpact[];
  protection?: { keepLatestRejected: number; protectedCount: number; firstProtectedId: number | null;
    requestedThroughId: number };
  fingerprint: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isSequence = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const validRetentionPolicy = (value: unknown): value is ExportHistoryRetentionPolicy => {
  if (!isRecord(value) || Object.keys(value).some(key => key !== 'maxAgeDays' && key !== 'maxEntries') ||
      !Object.keys(value).length) return false;
  const hasAge = Object.hasOwn(value, 'maxAgeDays');
  const hasCount = Object.hasOwn(value, 'maxEntries');
  return (!hasAge || isSequence(value.maxAgeDays) && value.maxAgeDays >= 1 &&
      value.maxAgeDays <= EXPORT_EXECUTION_HISTORY_LIMITS.days) &&
    (!hasCount || isSequence(value.maxEntries) && value.maxEntries <= EXPORT_EXECUTION_HISTORY_LIMITS.entries);
};

function normalizeRetentionPolicy(value: ExportHistoryRetentionPolicy): ExportHistoryRetentionPolicy {
  return { ...(value.maxAgeDays === undefined ? {} : { maxAgeDays: value.maxAgeDays }),
    ...(value.maxEntries === undefined ? {} : { maxEntries: value.maxEntries }) };
}

export function parseExportHistoryPruneCommand(input: unknown): ExportHistoryPruneCommand {
  if (!isRecord(input) || input.action !== 'preview' && input.action !== 'apply') {
    throw new PublicError('导出历史清理参数无效');
  }
  const allowed = input.action === 'preview' ? ['action', 'throughId', 'before', 'retention', 'keepLatestRejected'] :
    ['action', 'throughId', 'before', 'retention', 'keepLatestRejected', 'expectedSequence', 'fingerprint', 'confirmed', 'asOf'];
  const hasThroughId = Object.hasOwn(input, 'throughId');
  const hasBefore = Object.hasOwn(input, 'before');
  const hasRetention = Object.hasOwn(input, 'retention');
  const hasAsOf = Object.hasOwn(input, 'asOf');
  const selectorCount = Number(hasThroughId) + Number(hasBefore) + Number(hasRetention);
  const validBefore = typeof input.before === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input.before) &&
    Number.isSafeInteger(Date.parse(input.before)) && new Date(Date.parse(input.before)).toISOString() === input.before;
  if (Object.keys(input).some(key => !allowed.includes(key)) || selectorCount !== 1 ||
      hasThroughId && (!isSequence(input.throughId) || input.throughId < 1) || hasBefore && !validBefore ||
      hasRetention && !validRetentionPolicy(input.retention) ||
      Object.hasOwn(input, 'keepLatestRejected') && (!isSequence(input.keepLatestRejected) || input.keepLatestRejected < 1 ||
        input.keepLatestRejected > EXPORT_EXECUTION_HISTORY_LIMITS.entries) ||
      input.action === 'apply' && (!isSequence(input.expectedSequence) || input.confirmed !== true ||
        typeof input.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(input.fingerprint)) ||
      hasAsOf && (input.action !== 'apply' || !hasRetention || !isSequence(input.asOf) ||
        input.asOf > 8_640_000_000_000_000) ||
      input.action === 'apply' && hasRetention !== hasAsOf) {
    throw new PublicError('导出历史清理需要有效边界、最新预览和显式确认');
  }
  return input as ExportHistoryPruneCommand;
}

function resolveLegacyThroughId(state: ExportExecutionHistoryState, request: ExportHistoryPruneCommand): number {
  if (request.throughId !== undefined) return request.throughId;
  if (request.before === undefined) throw new PublicError('导出历史清理选择器无效');
  const cutoff = Date.parse(request.before);
  let throughId = 0;
  for (const entry of state.entries) {
    if (entry.at >= cutoff) break;
    throughId = entry.id;
  }
  return throughId;
}

function resolveRetention(state: ExportExecutionHistoryState, request: ExportHistoryPruneCommand, nowMs: number) {
  if (request.retention === undefined) throw new PublicError('导出历史保留策略无效');
  const policy = normalizeRetentionPolicy(request.retention);
  const evaluatedAt = request.action === 'apply' ? request.asOf : nowMs;
  if (evaluatedAt === undefined) throw new PublicError('导出历史清理评估时刻无效');
  const ageCutoffBefore = policy.maxAgeDays === undefined ? null :
    Math.max(0, evaluatedAt - policy.maxAgeDays * 86_400_000);
  let ageEligibleCount = 0;
  if (ageCutoffBefore !== null) {
    for (const entry of state.entries) {
      if (entry.at >= ageCutoffBefore) break;
      ageEligibleCount++;
    }
  }
  const countEligibleCount = policy.maxEntries === undefined ? 0 : Math.max(0, state.entries.length - policy.maxEntries);
  const requestedThroughId = Math.max(state.entries[ageEligibleCount - 1]?.id ?? 0,
    state.entries[countEligibleCount - 1]?.id ?? 0);
  return { policy, evaluatedAt, ageCutoffBefore, ageEligibleCount, countEligibleCount, requestedThroughId };
}

function impactByFormat(state: ExportExecutionHistoryState, throughId: number): ExportHistoryFormatImpact[] {
  return EXPORT_COMPATIBILITY_FORMATS.map(format => {
    const currentCount = state.entries.filter(entry => entry.format === format).length;
    const removeCount = state.entries.filter(entry => entry.format === format && entry.id <= throughId).length;
    return { format, currentCount, removeCount, retainedCount: currentCount - removeCount };
  });
}

async function prunePlan(state: ExportExecutionHistoryState, request: ExportHistoryPruneCommand, nowMs: number): Promise<ExportHistoryPrunePlan> {
  const retention = request.retention === undefined ? undefined : resolveRetention(state, request, nowMs);
  const requestedThroughId = retention?.requestedThroughId ?? resolveLegacyThroughId(state, request);
  if (request.retention === undefined && requestedThroughId > state.sequence) throw new PublicError('导出历史清理边界超出当前版本');
  if (request.retention === undefined && requestedThroughId < 1) throw new PublicError('导出历史清理范围内没有达到保留期限的连续记录');
  const protectedEntries = request.keepLatestRejected === undefined ? [] : state.entries
    .filter(entry => entry.status === 'rejected').slice(-request.keepLatestRejected)
    .filter(entry => entry.id <= requestedThroughId);
  const firstProtectedId = protectedEntries[0]?.id ?? null;
  const throughId = firstProtectedId === null ? requestedThroughId : Math.min(requestedThroughId, firstProtectedId - 1);
  const protection = request.keepLatestRejected === undefined ? undefined : {
    keepLatestRejected: request.keepLatestRejected, protectedCount: protectedEntries.length,
    firstProtectedId, requestedThroughId };
  if (request.retention === undefined && firstProtectedId !== null && throughId < (state.entries[0]?.id ?? 1)) {
    throw new PublicError('导出历史清理保护策略覆盖所选前缀，请调整保留策略');
  }
  const removeCount = state.entries.filter(entry => entry.id <= throughId).length;
  if (!removeCount && request.retention === undefined) throw new PublicError('导出历史清理范围内没有保留记录');
  const selector = retention !== undefined ? { type: 'retention' as const, policy: retention.policy } :
    request.before !== undefined ? { type: 'before' as const, before: request.before } :
      request.throughId !== undefined ? { type: 'throughId' as const, throughId: request.throughId } :
        null;
  if (selector === null) throw new PublicError('导出历史清理选择器无效');
  const byFormat = retention === undefined ? undefined : impactByFormat(state, throughId);
  const fingerprintInput = retention === undefined
    ? { operation: 'export_execution_history_prune_v2', selector, throughId,
      ...(protection === undefined ? {} : { protection }), state }
    : { operation: 'export_execution_history_prune_v3', selector, retention, throughId,
      ...(protection === undefined ? {} : { protection }), byFormat, state };
  return { version: retention === undefined ? 2 : 3, scope: 'export_execution_history_prune', throughId, expectedSequence: state.sequence,
    selector,
    removeCount, retainedCount: state.entries.length - removeCount,
    ...(retention === undefined ? {} : { retention, byFormat }),
    ...(protection === undefined ? {} : { protection }),
    fingerprint: await sha256(JSON.stringify(fingerprintInput)) };
}

export async function manageExportExecutionHistory(input: unknown, command: unknown, nowMs = Date.now()) {
  const request = parseExportHistoryPruneCommand(command);
  const read = readExportExecutionHistory(input, nowMs);
  if (read.degraded) throw new PublicError('导出历史存储损坏，拒绝清理');
  if (request.action === 'apply' && request.expectedSequence !== read.state.sequence) {
    throw new PublicError('导出历史版本冲突，请重新预览');
  }
  const plan = await prunePlan(read.state, request, nowMs);
  if (request.action === 'preview') return { state: read.state, changed: false,
    result: { action: request.action, plan, removedCount: 0 } };
  if (request.fingerprint !== plan.fingerprint) throw new PublicError('导出历史预览已变更，请重新预览');
  if (!plan.removeCount) return { state: read.state, changed: false,
    result: { action: request.action, plan, removedCount: 0 } };
  const state: ExportExecutionHistoryState = { ...read.state,
    entries: read.state.entries.filter(entry => entry.id > plan.throughId) };
  return { state, changed: true, result: { action: request.action, plan, removedCount: plan.removeCount } };
}
