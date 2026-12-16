import { EXPORT_EXECUTION_HISTORY_LIMITS, readExportExecutionHistory, type ExportExecutionHistoryState } from './export-execution-history';
import { PublicError, sha256 } from './util';

type ExportHistoryPruneSelector = { throughId: number; before?: never } | { throughId?: never; before: string };

export type ExportHistoryPruneCommand = (({ action: 'preview' } & ExportHistoryPruneSelector) |
  ({ action: 'apply'; expectedSequence: number; fingerprint: string; confirmed: true } & ExportHistoryPruneSelector)) &
  { keepLatestRejected?: number };

export interface ExportHistoryPrunePlan {
  version: 2;
  scope: 'export_execution_history_prune';
  throughId: number;
  selector: { type: 'throughId'; throughId: number } | { type: 'before'; before: string };
  expectedSequence: number;
  removeCount: number;
  retainedCount: number;
  protection?: { keepLatestRejected: number; protectedCount: number; firstProtectedId: number | null;
    requestedThroughId: number };
  fingerprint: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isSequence = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

export function parseExportHistoryPruneCommand(input: unknown): ExportHistoryPruneCommand {
  if (!isRecord(input) || input.action !== 'preview' && input.action !== 'apply') {
    throw new PublicError('导出历史清理参数无效');
  }
  const allowed = input.action === 'preview' ? ['action', 'throughId', 'before', 'keepLatestRejected'] :
    ['action', 'throughId', 'before', 'keepLatestRejected', 'expectedSequence', 'fingerprint', 'confirmed'];
  const hasThroughId = Object.hasOwn(input, 'throughId');
  const hasBefore = Object.hasOwn(input, 'before');
  const validBefore = typeof input.before === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input.before) &&
    Number.isSafeInteger(Date.parse(input.before)) && new Date(Date.parse(input.before)).toISOString() === input.before;
  if (Object.keys(input).some(key => !allowed.includes(key)) || hasThroughId === hasBefore ||
      hasThroughId && (!isSequence(input.throughId) || input.throughId < 1) || hasBefore && !validBefore ||
      Object.hasOwn(input, 'keepLatestRejected') && (!isSequence(input.keepLatestRejected) || input.keepLatestRejected < 1 ||
        input.keepLatestRejected > EXPORT_EXECUTION_HISTORY_LIMITS.entries) ||
      input.action === 'apply' && (!isSequence(input.expectedSequence) || input.confirmed !== true ||
        typeof input.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(input.fingerprint))) {
    throw new PublicError('导出历史清理需要有效边界、最新预览和显式确认');
  }
  return input as ExportHistoryPruneCommand;
}

function resolveThroughId(state: ExportExecutionHistoryState, request: ExportHistoryPruneCommand): number {
  if (request.throughId !== undefined) return request.throughId;
  const cutoff = Date.parse(request.before);
  let throughId = 0;
  for (const entry of state.entries) {
    if (entry.at >= cutoff) break;
    throughId = entry.id;
  }
  return throughId;
}

async function prunePlan(state: ExportExecutionHistoryState, request: ExportHistoryPruneCommand): Promise<ExportHistoryPrunePlan> {
  const requestedThroughId = resolveThroughId(state, request);
  if (requestedThroughId > state.sequence) throw new PublicError('导出历史清理边界超出当前版本');
  if (requestedThroughId < 1) throw new PublicError('导出历史清理范围内没有达到保留期限的连续记录');
  const protectedEntries = request.keepLatestRejected === undefined ? [] : state.entries
    .filter(entry => entry.status === 'rejected').slice(-request.keepLatestRejected)
    .filter(entry => entry.id <= requestedThroughId);
  const firstProtectedId = protectedEntries[0]?.id ?? null;
  const throughId = firstProtectedId === null ? requestedThroughId : Math.min(requestedThroughId, firstProtectedId - 1);
  const protection = request.keepLatestRejected === undefined ? undefined : {
    keepLatestRejected: request.keepLatestRejected, protectedCount: protectedEntries.length,
    firstProtectedId, requestedThroughId };
  if (firstProtectedId !== null && throughId < (state.entries[0]?.id ?? 1)) {
    throw new PublicError('导出历史清理保护策略覆盖所选前缀，请调整保留策略');
  }
  const removeCount = state.entries.filter(entry => entry.id <= throughId).length;
  if (!removeCount) throw new PublicError('导出历史清理范围内没有保留记录');
  const selector = request.before !== undefined ? { type: 'before' as const, before: request.before } :
    { type: 'throughId' as const, throughId: request.throughId };
  return { version: 2, scope: 'export_execution_history_prune', throughId, expectedSequence: state.sequence,
    selector,
    removeCount, retainedCount: state.entries.length - removeCount,
    ...(protection === undefined ? {} : { protection }),
    fingerprint: await sha256(JSON.stringify({ operation: 'export_execution_history_prune_v2', selector, throughId,
      ...(protection === undefined ? {} : { protection }), state })) };
}

export async function manageExportExecutionHistory(input: unknown, command: unknown, nowMs = Date.now()) {
  const request = parseExportHistoryPruneCommand(command);
  const read = readExportExecutionHistory(input, nowMs);
  if (read.degraded) throw new PublicError('导出历史存储损坏，拒绝清理');
  if (request.action === 'apply' && request.expectedSequence !== read.state.sequence) {
    throw new PublicError('导出历史版本冲突，请重新预览');
  }
  const plan = await prunePlan(read.state, request);
  if (request.action === 'preview') return { state: read.state, changed: false,
    result: { action: request.action, plan, removedCount: 0 } };
  if (request.fingerprint !== plan.fingerprint) throw new PublicError('导出历史预览已变更，请重新预览');
  const state: ExportExecutionHistoryState = { ...read.state,
    entries: read.state.entries.filter(entry => entry.id > plan.throughId) };
  return { state, changed: true, result: { action: request.action, plan, removedCount: plan.removeCount } };
}
