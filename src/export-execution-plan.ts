import { EXPORT_COMPATIBILITY_FORMATS, type ExportCompatibilityFormat } from './export-compatibility-v2';
import { checkExportPage, selectExportNodes, serializeExport } from './export-preflight';
import type { ExportTemplatePolicy } from './export-templates';
import type { NodeRecord, Settings } from './types';
import type { SmartGroupsPolicy } from './smart-groups';
import { PublicError, sha256, textEncoder } from './util';

export const EXPORT_EXECUTION_PLAN_LIMITS = Object.freeze({ inventory: 5000, page: 50, offset: 4999 });

export interface ExportExecutionIntent {
  format: ExportCompatibilityFormat;
  limit: number;
  offset: number;
  acceptLossy: boolean;
}

export interface ExportExecutionCheck {
  id: string;
  status: 'blocked' | 'lossy' | 'verified' | 'unverified';
  codes: string[];
  fields: string[];
}

export type ExportExecutionOutcome = 'ready' | 'review_required' | 'blocked' | 'empty';

export interface ExportExecutionPlan {
  version: 1;
  scope: 'revalidated_export_execution_plan';
  intent: ExportExecutionIntent;
  inventoryCount: number;
  selectedCount: number;
  offset: number;
  nextOffset: number | null;
  selectedNodeIds: string[];
  checks: ExportExecutionCheck[];
  outcome: ExportExecutionOutcome;
  executable: boolean;
  steps: Array<{ id: 'select' | 'validate' | 'review_loss' | 'serialize'; status: 'complete' | 'pending' | 'blocked' | 'not_required' }>;
  fingerprint: string;
}

export interface ExportExecutionResult {
  plan: ExportExecutionPlan;
  text: string;
  contentType: 'application/json' | 'text/yaml' | 'text/plain';
  filename: string;
  bytes: number;
  sha256: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function invalid() {
  return new PublicError('导出执行计划参数无效');
}

export function parseExportExecutionIntent(input: unknown): ExportExecutionIntent {
  if (!isRecord(input) || Object.keys(input).some(key => !['format', 'limit', 'offset', 'acceptLossy'].includes(key)) ||
      !EXPORT_COMPATIBILITY_FORMATS.includes(input.format as ExportCompatibilityFormat) ||
      !Number.isSafeInteger(input.limit) || Number(input.limit) < 1 || Number(input.limit) > EXPORT_EXECUTION_PLAN_LIMITS.page ||
      !Number.isSafeInteger(input.offset) || Number(input.offset) < 0 || Number(input.offset) > EXPORT_EXECUTION_PLAN_LIMITS.offset ||
      input.acceptLossy !== undefined && typeof input.acceptLossy !== 'boolean') throw invalid();
  return { format: input.format as ExportCompatibilityFormat, limit: Number(input.limit), offset: Number(input.offset),
    acceptLossy: input.acceptLossy === true };
}

function outputMetadata(format: ExportCompatibilityFormat) {
  if (format === 'singbox') return { contentType: 'application/json' as const, filename: 'subhub-singbox.json' };
  if (format === 'clash' || format === 'mihomo') return { contentType: 'text/yaml' as const, filename: 'subhub-clash.yaml' };
  return { contentType: 'text/plain' as const, filename: format === 'base64' ? 'subhub-base64.txt' : 'subhub-links.txt' };
}

function planPayload(plan: Omit<ExportExecutionPlan, 'fingerprint'>, page: NodeRecord[],
  settings: Pick<Settings, 'exclude_dead_in_sub' | 'clash_dns'>) {
  const exportInputs = page.map(node => ({ id: node.id, name: node.name, type: node.type, server: node.server, port: node.port,
    detail: node.detail, disabled: node.disabled, pinned: node.pinned, status: node.status, country: node.country,
    node_group: node.node_group, export_groups: node.export_groups }));
  return JSON.stringify({ plan, settings: { exclude_dead_in_sub: settings.exclude_dead_in_sub, clash_dns: settings.clash_dns }, exportInputs });
}

export async function buildExportExecutionPlan(inventory: NodeRecord[], request: unknown,
  settings: Pick<Settings, 'exclude_dead_in_sub' | 'clash_dns'>, template?: ExportTemplatePolicy,
  groups?: SmartGroupsPolicy): Promise<ExportExecutionPlan> {
  const intent = parseExportExecutionIntent(request);
  if (!Array.isArray(inventory) || inventory.length > EXPORT_EXECUTION_PLAN_LIMITS.inventory ||
      typeof settings.exclude_dead_in_sub !== 'boolean' || typeof settings.clash_dns !== 'boolean') {
    throw new PublicError('导出执行计划范围无效');
  }
  const selected = selectExportNodes(inventory, intent.format, template, groups)
    .filter(node => !node.disabled && !(settings.exclude_dead_in_sub && node.status === 'dead'));
  const page = selected.slice(intent.offset, intent.offset + intent.limit);
  const checks = checkExportPage(page, intent.format, settings);
  const blocked = checks.filter(check => check.status === 'blocked' || check.status === 'unverified');
  const lossy = checks.filter(check => check.status === 'lossy');
  const outcome: ExportExecutionOutcome = page.length === 0 ? 'empty' : blocked.length ? 'blocked' :
    lossy.length && !intent.acceptLossy ? 'review_required' : 'ready';
  const executable = outcome === 'ready';
  const nextOffset = intent.offset + page.length < selected.length ? intent.offset + page.length : null;
  const partial = {
    version: 1 as const,
    scope: 'revalidated_export_execution_plan' as const,
    intent,
    inventoryCount: inventory.length,
    selectedCount: selected.length,
    offset: intent.offset,
    nextOffset,
    selectedNodeIds: page.map(node => node.id),
    checks,
    outcome,
    executable,
    steps: [
      { id: 'select' as const, status: 'complete' as const },
      { id: 'validate' as const, status: 'complete' as const },
      { id: 'review_loss' as const, status: lossy.length ? intent.acceptLossy ? 'complete' as const : 'pending' as const : 'not_required' as const },
      { id: 'serialize' as const, status: executable ? 'pending' as const : outcome === 'review_required' ? 'pending' as const : 'blocked' as const },
    ],
  };
  return { ...partial, fingerprint: await sha256(planPayload(partial, page, settings)) };
}

export async function executeExportExecutionPlan(inventory: NodeRecord[], input: unknown,
  settings: Pick<Settings, 'exclude_dead_in_sub' | 'clash_dns'>, template?: ExportTemplatePolicy,
  groups?: SmartGroupsPolicy): Promise<ExportExecutionResult> {
  if (!isRecord(input) || Object.keys(input).some(key => ![
    'version', 'scope', 'intent', 'inventoryCount', 'selectedCount', 'offset', 'nextOffset', 'selectedNodeIds',
    'checks', 'outcome', 'executable', 'steps', 'fingerprint',
  ].includes(key)) || input.version !== 1 || input.scope !== 'revalidated_export_execution_plan' ||
      typeof input.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(input.fingerprint)) throw invalid();
  const plan = await buildExportExecutionPlan(inventory, input.intent, settings, template, groups);
  if (plan.fingerprint !== input.fingerprint) throw new PublicError('导出执行计划已过期，请重新预检');
  if (plan.outcome === 'empty') throw new PublicError('导出执行计划没有可导出的节点');
  if (plan.outcome === 'blocked') throw new PublicError('导出执行计划包含不能安全序列化的节点');
  if (plan.outcome === 'review_required') throw new PublicError('导出执行计划需要确认有损字段');

  const selected = selectExportNodes(inventory, plan.intent.format, template, groups)
    .filter(node => !node.disabled && !(settings.exclude_dead_in_sub && node.status === 'dead'));
  const page = selected.slice(plan.offset, plan.offset + plan.intent.limit);
  const text = serializeExport(page, plan.intent.format, settings, { clashDownload: plan.intent.format === 'clash' });
  const bytes = textEncoder.encode(text).byteLength;
  return { plan: { ...plan, steps: plan.steps.map(step => step.id === 'serialize' ? { ...step, status: 'complete' } : step) },
    text, ...outputMetadata(plan.intent.format), bytes, sha256: await sha256(text) };
}
