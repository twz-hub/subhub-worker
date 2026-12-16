import { readExportExecutionHistory, type ExportExecutionHistoryState } from './export-execution-history';
import { PublicError, sha256 } from './util';

export type ExportHistoryPruneCommand = { action: 'preview'; throughId: number } |
  { action: 'apply'; throughId: number; expectedSequence: number; fingerprint: string; confirmed: true };

export interface ExportHistoryPrunePlan {
  version: 1;
  scope: 'export_execution_history_prune';
  throughId: number;
  expectedSequence: number;
  removeCount: number;
  retainedCount: number;
  fingerprint: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isSequence = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

export function parseExportHistoryPruneCommand(input: unknown): ExportHistoryPruneCommand {
  if (!isRecord(input) || input.action !== 'preview' && input.action !== 'apply') {
    throw new PublicError('导出历史清理参数无效');
  }
  const allowed = input.action === 'preview' ? ['action', 'throughId'] :
    ['action', 'throughId', 'expectedSequence', 'fingerprint', 'confirmed'];
  if (Object.keys(input).some(key => !allowed.includes(key)) || !isSequence(input.throughId) || input.throughId < 1 ||
      input.action === 'apply' && (!isSequence(input.expectedSequence) || input.confirmed !== true ||
        typeof input.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(input.fingerprint))) {
    throw new PublicError('导出历史清理需要有效边界、最新预览和显式确认');
  }
  return input as ExportHistoryPruneCommand;
}

async function prunePlan(state: ExportExecutionHistoryState, throughId: number): Promise<ExportHistoryPrunePlan> {
  if (throughId > state.sequence) throw new PublicError('导出历史清理边界超出当前版本');
  const removeCount = state.entries.filter(entry => entry.id <= throughId).length;
  if (!removeCount) throw new PublicError('导出历史清理范围内没有保留记录');
  return { version: 1, scope: 'export_execution_history_prune', throughId, expectedSequence: state.sequence,
    removeCount, retainedCount: state.entries.length - removeCount,
    fingerprint: await sha256(JSON.stringify({ operation: 'export_execution_history_prune_v1', throughId, state })) };
}

export async function manageExportExecutionHistory(input: unknown, command: unknown, nowMs = Date.now()) {
  const request = parseExportHistoryPruneCommand(command);
  const read = readExportExecutionHistory(input, nowMs);
  if (read.degraded) throw new PublicError('导出历史存储损坏，拒绝清理');
  if (request.action === 'apply' && request.expectedSequence !== read.state.sequence) {
    throw new PublicError('导出历史版本冲突，请重新预览');
  }
  const plan = await prunePlan(read.state, request.throughId);
  if (request.action === 'preview') return { state: read.state, changed: false,
    result: { action: request.action, plan, removedCount: 0 } };
  if (request.fingerprint !== plan.fingerprint) throw new PublicError('导出历史预览已变更，请重新预览');
  const state: ExportExecutionHistoryState = { ...read.state,
    entries: read.state.entries.filter(entry => entry.id > request.throughId) };
  return { state, changed: true, result: { action: request.action, plan, removedCount: plan.removeCount } };
}
