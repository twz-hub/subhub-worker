import { normalizeAuditFilterPresetFilters, type AuditFilterPresetFilters } from './audit-filter-presets';
import { PublicError, sha256 } from './util';

export const AUDIT_EXPORT_TEMPLATE_LIMITS = Object.freeze({ templates: 24, idLength: 64, nameLength: 80 });

export type AuditExportTemplateFormat = 'json' | 'ndjson' | 'csv';
export type AuditExportTemplateScope = 'full' | 'summary' | 'entries' | 'statistics';
export type AuditExportTemplateGroup = 'action' | 'status' | 'outcome' | 'day' | 'hour';
export type AuditExportTemplateAccess = 'admin' | 'authenticated-summary';

export interface AuditExportTemplateOutput {
  format: AuditExportTemplateFormat;
  scope: AuditExportTemplateScope;
  groupBy: AuditExportTemplateGroup[] | null;
  includeOutcomeRates: boolean;
}

export interface AuditExportTemplate {
  id: string;
  name: string;
  filters: AuditFilterPresetFilters | null;
  output: AuditExportTemplateOutput;
  access: AuditExportTemplateAccess;
  revision: number;
  createdAt: number;
  updatedAt: number;
  history: AuditExportTemplateRevision[];
}

export interface AuditExportTemplateRevision {
  revision: number;
  name: string;
  filters: AuditFilterPresetFilters | null;
  output: AuditExportTemplateOutput;
  access: AuditExportTemplateAccess;
  updatedAt: number;
}

export type AuditExportTemplateRevisionDiffChange =
  | { field: 'name'; before: string; after: string }
  | { field: 'filters'; before: AuditFilterPresetFilters | null; after: AuditFilterPresetFilters | null }
  | { field: 'output'; before: AuditExportTemplateOutput; after: AuditExportTemplateOutput }
  | { field: 'access'; before: AuditExportTemplateAccess; after: AuditExportTemplateAccess };

export interface AuditExportTemplateRevisionDiff {
  version: 1;
  scope: 'audit_export_template_revision_diff';
  generatedAt: number;
  id: string;
  fromRevision: number;
  toRevision: number;
  changed: boolean;
  changes: AuditExportTemplateRevisionDiffChange[];
}

export interface AuditExportTemplatesState {
  version: 1;
  revision: number;
  templates: AuditExportTemplate[];
}

export interface AuditExportTemplatesRead {
  state: AuditExportTemplatesState;
  degraded: boolean;
}

export const AUDIT_EXPORT_TEMPLATE_HISTORY_LIMIT = 16;

type AuditExportTemplateCommand =
  | { action: 'create'; expectedStateRevision: number; id: string; name: string; output: AuditExportTemplateOutput;
      filters: AuditFilterPresetFilters | null; access: AuditExportTemplateAccess }
  | { action: 'update'; expectedStateRevision: number; expectedRevision: number; id: string; name?: string;
      output?: AuditExportTemplateOutput; filters?: AuditFilterPresetFilters | null; access?: AuditExportTemplateAccess }
  | { action: 'restore'; expectedStateRevision: number; expectedRevision: number; targetRevision: number; id: string }
  | { action: 'delete'; expectedStateRevision: number; expectedRevision: number; id: string };

const templateKeys = new Set(['id', 'name', 'filters', 'output', 'access', 'revision', 'createdAt', 'updatedAt', 'history']);
const revisionKeys = new Set(['revision', 'name', 'filters', 'output', 'access', 'updatedAt']);
const outputKeys = new Set(['format', 'scope', 'groupBy', 'includeOutcomeRates']);
const filterKeys = new Set(['action', 'actionPrefix', 'outcome', 'status', 'statusClass', 'lookbackDays']);
const outputDimensions: AuditExportTemplateGroup[] = ['action', 'status', 'outcome', 'day', 'hour'];
const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const accessModes: AuditExportTemplateAccess[] = ['admin', 'authenticated-summary'];
const rollbackFields: AuditExportTemplateRevisionDiffChange['field'][] = ['name', 'filters', 'output', 'access'];
const rollbackPreviewKeys = new Set(['action', 'id', 'targetRevision', 'fields']);
const rollbackApplyKeys = new Set([...rollbackPreviewKeys, 'fingerprint', 'confirmed', 'allowAccessExpansion']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const isItemRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 1;

function onlyKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(value).every(key => allowed.has(key));
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= AUDIT_EXPORT_TEMPLATE_LIMITS.idLength && idPattern.test(value);
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= AUDIT_EXPORT_TEMPLATE_LIMITS.nameLength &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function copyFilters(filters: AuditFilterPresetFilters | null): AuditFilterPresetFilters | null {
  return filters === null ? null : { ...filters };
}

function normalizeFilters(value: unknown): AuditFilterPresetFilters | null | undefined {
  if (value === undefined || value === null) return null;
  if (!isRecord(value) || !onlyKeys(value, filterKeys)) return undefined;
  const hasFilter = Object.values(value).some(item => item !== null && item !== undefined);
  if (!hasFilter) return null;
  return normalizeAuditFilterPresetFilters(value) ?? undefined;
}

function normalizeOutput(value: unknown): AuditExportTemplateOutput | null {
  if (!isRecord(value) || !onlyKeys(value, outputKeys) ||
      !['json', 'ndjson', 'csv'].includes(String(value.format)) ||
      !['full', 'summary', 'entries', 'statistics'].includes(String(value.scope)) ||
      typeof value.includeOutcomeRates !== 'boolean') return null;
  let groupBy: AuditExportTemplateGroup[] | null = null;
  const groupValues = value.groupBy;
  if (groupValues !== null) {
    if (!Array.isArray(groupValues) || groupValues.length < 1 || groupValues.length > 3 ||
        groupValues.some(dimension => !outputDimensions.includes(dimension as AuditExportTemplateGroup)) ||
        new Set(groupValues).size !== groupValues.length) return null;
    groupBy = outputDimensions.filter(dimension => groupValues.includes(dimension));
  }
  if (groupBy !== null && value.scope !== 'statistics' || value.includeOutcomeRates &&
      (value.scope !== 'statistics' || groupBy === null || groupBy.includes('outcome'))) return null;
  return { format: value.format as AuditExportTemplateFormat, scope: value.scope as AuditExportTemplateScope,
    groupBy, includeOutcomeRates: value.includeOutcomeRates };
}

function emptyState(): AuditExportTemplatesState {
  return { version: 1, revision: 0, templates: [] };
}

function parseStoredTemplate(value: unknown, nowMs: number): AuditExportTemplate | null {
  if (!isRecord(value) || !onlyKeys(value, templateKeys) || !validId(value.id) || !validName(value.name) ||
      !isItemRevision(value.revision) || !Number.isSafeInteger(value.createdAt) || Number(value.createdAt) < 0 ||
      Number(value.createdAt) > nowMs || !Number.isSafeInteger(value.updatedAt) ||
      Number(value.updatedAt) < Number(value.createdAt) || Number(value.updatedAt) > nowMs) return null;
  const filters = normalizeFilters(value.filters);
  const output = normalizeOutput(value.output);
  const access = value.access === undefined ? 'admin' : value.access;
  if (filters === undefined || !output || !accessModes.includes(access as AuditExportTemplateAccess) ||
      access === 'authenticated-summary' && !['summary', 'statistics'].includes(output.scope)) return null;
  const rawHistory = value.history === undefined ? [] : value.history;
  if (!Array.isArray(rawHistory) || rawHistory.length > AUDIT_EXPORT_TEMPLATE_HISTORY_LIMIT) return null;
  const history: AuditExportTemplateRevision[] = [];
  for (const candidate of rawHistory) {
    if (!isRecord(candidate) || !onlyKeys(candidate, revisionKeys) || !isItemRevision(candidate.revision) ||
        Number(candidate.revision) >= Number(value.revision) || !validName(candidate.name) ||
        !Number.isSafeInteger(candidate.updatedAt) || Number(candidate.updatedAt) < Number(value.createdAt) ||
        Number(candidate.updatedAt) > Number(value.updatedAt) || history.some(item => item.revision === candidate.revision)) return null;
    const historicalFilters = normalizeFilters(candidate.filters);
    const historicalOutput = normalizeOutput(candidate.output);
    const historicalAccess = candidate.access === undefined ? 'admin' : candidate.access;
    if (historicalFilters === undefined || !historicalOutput || !accessModes.includes(historicalAccess as AuditExportTemplateAccess) ||
        historicalAccess === 'authenticated-summary' && !['summary', 'statistics'].includes(historicalOutput.scope)) return null;
    history.push({ revision: Number(candidate.revision), name: candidate.name,
      filters: copyFilters(historicalFilters ?? null), output: copyOutput(historicalOutput),
      access: historicalAccess as AuditExportTemplateAccess, updatedAt: Number(candidate.updatedAt) });
  }
  history.sort((first, second) => first.revision - second.revision);
  return { id: value.id, name: value.name, filters, output, access: access as AuditExportTemplateAccess, revision: Number(value.revision),
    createdAt: Number(value.createdAt), updatedAt: Number(value.updatedAt), history };
}

export function readAuditExportTemplates(input: unknown, nowMs = Date.now()): AuditExportTemplatesRead {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) return { state: emptyState(), degraded: true };
  if (input === null || input === undefined) return { state: emptyState(), degraded: false };
  if (!isRecord(input) || !onlyKeys(input, new Set(['version', 'revision', 'templates'])) || input.version !== 1 ||
      !isRevision(input.revision) || !Array.isArray(input.templates) ||
      input.templates.length > AUDIT_EXPORT_TEMPLATE_LIMITS.templates) {
    return { state: emptyState(), degraded: true };
  }
  const templates: AuditExportTemplate[] = [];
  for (const candidate of input.templates) {
    const template = parseStoredTemplate(candidate, nowMs);
    if (!template || template.revision > Number(input.revision) || templates.some(item => item.id === template.id)) {
      return { state: emptyState(), degraded: true };
    }
    templates.push(template);
  }
  return { state: { version: 1, revision: Number(input.revision), templates }, degraded: false };
}

function parseCommand(command: unknown): AuditExportTemplateCommand {
  if (!isRecord(command) || typeof command.action !== 'string') throw new PublicError('审计导出模板命令无效');
  const action = command.action;
  const expectedStateRevision = command.expectedStateRevision;
  if (!isRevision(expectedStateRevision)) throw new PublicError('审计导出模板状态版本无效');
  if (action === 'create') {
    if (!onlyKeys(command, new Set(['action', 'expectedStateRevision', 'id', 'name', 'output', 'filters', 'access'])) ||
        !validId(command.id) || !validName(command.name)) throw new PublicError('审计导出模板命令无效');
    const output = normalizeOutput(command.output);
    const filters = normalizeFilters(command.filters);
    const access = command.access === undefined ? 'admin' : command.access;
    if (!output || filters === undefined || !accessModes.includes(access as AuditExportTemplateAccess) ||
        access === 'authenticated-summary' && !['summary', 'statistics'].includes(output.scope)) {
      throw new PublicError('审计导出模板内容无效或权限无效');
    }
    return { action, expectedStateRevision, id: command.id, name: command.name, output, filters: filters ?? null,
      access: access as AuditExportTemplateAccess };
  }
  if (action === 'update') {
    if (!onlyKeys(command, new Set(['action', 'expectedStateRevision', 'expectedRevision', 'id', 'name', 'output', 'filters', 'access'])) ||
        !validId(command.id) || !isItemRevision(command.expectedRevision) ||
        command.name !== undefined && !validName(command.name) || command.access !== undefined &&
        !accessModes.includes(command.access as AuditExportTemplateAccess)) throw new PublicError('审计导出模板命令无效');
    const output = command.output === undefined ? undefined : normalizeOutput(command.output);
    const filters = command.filters === undefined ? undefined : normalizeFilters(command.filters);
    if (output === null || filters === undefined && command.filters !== undefined) {
      throw new PublicError('审计导出模板内容无效');
    }
    if (command.access === 'authenticated-summary' && output?.scope !== undefined &&
        !['summary', 'statistics'].includes(output.scope)) throw new PublicError('认证用户模板只能导出汇总范围');
    return { action, expectedStateRevision, expectedRevision: command.expectedRevision, id: command.id,
      ...(command.name === undefined ? {} : { name: command.name as string }),
      ...(output === undefined ? {} : { output }), ...(command.filters === undefined ? {} : { filters: filters ?? null }),
      ...(command.access === undefined ? {} : { access: command.access as AuditExportTemplateAccess }) };
  }
  if (action === 'restore') {
    if (!onlyKeys(command, new Set(['action', 'expectedStateRevision', 'expectedRevision', 'targetRevision', 'id'])) ||
        !validId(command.id) || !isItemRevision(command.expectedRevision) || !isItemRevision(command.targetRevision) ||
        command.targetRevision === command.expectedRevision) throw new PublicError('审计导出模板命令无效');
    return { action, expectedStateRevision, expectedRevision: command.expectedRevision,
      targetRevision: command.targetRevision, id: command.id };
  }
  if (action === 'delete') {
    if (!onlyKeys(command, new Set(['action', 'expectedStateRevision', 'expectedRevision', 'id'])) ||
        !validId(command.id) || !isItemRevision(command.expectedRevision)) throw new PublicError('审计导出模板命令无效');
    return { action, expectedStateRevision, expectedRevision: command.expectedRevision, id: command.id };
  }
  throw new PublicError('审计导出模板命令无效');
}

function copyTemplate(template: AuditExportTemplate): AuditExportTemplate {
  return { ...template, filters: copyFilters(template.filters), output: copyOutput(template.output),
    history: template.history.map(copyRevision) };
}

function copyOutput(output: AuditExportTemplateOutput): AuditExportTemplateOutput {
  return { ...output, groupBy: output.groupBy ? [...output.groupBy] : null };
}

function copyRevision(revision: AuditExportTemplateRevision): AuditExportTemplateRevision {
  return { ...revision, filters: copyFilters(revision.filters), output: copyOutput(revision.output) };
}

function revisionOf(template: AuditExportTemplate): AuditExportTemplateRevision {
  return { revision: template.revision, name: template.name, filters: copyFilters(template.filters),
    output: copyOutput(template.output), access: template.access, updatedAt: template.updatedAt };
}

function retainHistory(history: AuditExportTemplateRevision[], revision: AuditExportTemplateRevision) {
  return [...history.filter(item => item.revision !== revision.revision), copyRevision(revision)]
    .sort((first, second) => first.revision - second.revision).slice(-AUDIT_EXPORT_TEMPLATE_HISTORY_LIMIT);
}

export function updateAuditExportTemplates(input: unknown, inputCommand: unknown, nowMs = Date.now()) {
  const command = parseCommand(inputCommand);
  const read = readAuditExportTemplates(input, nowMs);
  if (read.degraded) throw new PublicError('审计导出模板存储损坏');
  const state = read.state;
  if (state.revision !== command.expectedStateRevision) throw new PublicError('审计导出模板状态版本冲突');
  if (state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计导出模板状态版本已达上限');
  const current = state.templates.find(template => template.id === command.id);
  if (command.action === 'create') {
    if (current) throw new PublicError('审计导出模板编号冲突');
    if (state.templates.length >= AUDIT_EXPORT_TEMPLATE_LIMITS.templates) throw new PublicError('审计导出模板数量已达上限');
    const template: AuditExportTemplate = { id: command.id, name: command.name, filters: copyFilters(command.filters ?? null),
      output: { ...command.output, groupBy: command.output.groupBy ? [...command.output.groupBy] : null },
      access: command.access, revision: 1, createdAt: nowMs, updatedAt: nowMs, history: [] };
    return { state: { version: 1 as const, revision: state.revision + 1,
      templates: [...state.templates.map(copyTemplate), template] },
    result: { action: 'created' as const, template: copyTemplate(template) } };
  }
  if (!current) return null;
  if (current.revision !== command.expectedRevision) throw new PublicError('审计导出模板版本冲突');
  if (command.action === 'delete') return { state: { version: 1 as const, revision: state.revision + 1,
    templates: state.templates.filter(template => template.id !== command.id).map(copyTemplate) },
  result: { action: 'deleted' as const, id: command.id, revision: state.revision + 1 } };
  if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('审计导出模板版本已达上限');
  if (command.action === 'restore') {
    const target = current.history.find(item => item.revision === command.targetRevision);
    if (!target) throw new PublicError('审计导出模板历史版本不存在');
    if (target.name === current.name && JSON.stringify(target.filters) === JSON.stringify(current.filters) &&
        JSON.stringify(target.output) === JSON.stringify(current.output) && target.access === current.access) {
      throw new PublicError('审计导出模板没有任何变更');
    }
    const restored: AuditExportTemplate = { ...current, name: target.name, filters: copyFilters(target.filters),
      output: copyOutput(target.output), access: target.access, revision: current.revision + 1, updatedAt: nowMs,
      history: retainHistory(current.history, revisionOf(current)) };
    return { state: { version: 1 as const, revision: state.revision + 1,
      templates: state.templates.map(item => item.id === command.id ? restored : copyTemplate(item)) },
    result: { action: 'restored' as const, template: copyTemplate(restored), restoredFromRevision: target.revision } };
  }
  const template: AuditExportTemplate = { ...current,
    name: command.name ?? current.name,
    filters: command.filters === undefined ? copyFilters(current.filters) : copyFilters(command.filters),
    output: command.output === undefined ? { ...current.output,
      groupBy: current.output.groupBy ? [...current.output.groupBy] : null } :
      { ...command.output, groupBy: command.output.groupBy ? [...command.output.groupBy] : null },
    access: command.access ?? current.access,
    revision: current.revision + 1, updatedAt: nowMs, history: retainHistory(current.history, revisionOf(current)) };
  if (template.access === 'authenticated-summary' && !['summary', 'statistics'].includes(template.output.scope)) {
    throw new PublicError('认证用户模板只能导出汇总范围');
  }
  if (template.name === current.name && JSON.stringify(template.filters) === JSON.stringify(current.filters) &&
      JSON.stringify(template.output) === JSON.stringify(current.output) && template.access === current.access) {
    throw new PublicError('审计导出模板没有任何变更');
  }
  return { state: { version: 1 as const, revision: state.revision + 1,
    templates: state.templates.map(item => item.id === command.id ? template : copyTemplate(item)) },
  result: { action: 'updated' as const, template: copyTemplate(template) } };
}

export function resolveAuditExportTemplate(input: unknown, id: string, nowMs = Date.now(), revision?: number): AuditExportTemplate | null {
  if (!validId(id)) return null;
  if (revision !== undefined && !isItemRevision(revision)) throw new PublicError('审计导出模板版本无效');
  const read = readAuditExportTemplates(input, nowMs);
  if (read.degraded) throw new PublicError('审计导出模板存储损坏');
  const template = read.state.templates.find(item => item.id === id);
  if (!template) return null;
  if (revision === undefined || revision === template.revision) return copyTemplate(template);
  const historical = template.history.find(item => item.revision === revision);
  return historical ? { ...copyTemplate(template), name: historical.name, filters: copyFilters(historical.filters),
    output: copyOutput(historical.output), access: historical.access, revision: historical.revision, updatedAt: historical.updatedAt } : null;
}

function resolveRevision(current: AuditExportTemplate, revision: number): AuditExportTemplateRevision {
  if (revision === current.revision) return revisionOf(current);
  const historical = current.history.find(item => item.revision === revision);
  if (!historical) throw new PublicError('审计导出模板历史版本不存在');
  return historical;
}

function revisionChanges(from: AuditExportTemplateRevision, to: AuditExportTemplateRevision) {
  const changes: AuditExportTemplateRevisionDiffChange[] = [];
  if (from.name !== to.name) changes.push({ field: 'name', before: from.name, after: to.name });
  if (JSON.stringify(from.filters) !== JSON.stringify(to.filters)) {
    changes.push({ field: 'filters', before: copyFilters(from.filters), after: copyFilters(to.filters) });
  }
  if (JSON.stringify(from.output) !== JSON.stringify(to.output)) {
    changes.push({ field: 'output', before: copyOutput(from.output), after: copyOutput(to.output) });
  }
  if (from.access !== to.access) changes.push({ field: 'access', before: from.access, after: to.access });
  return changes;
}

export function diffAuditExportTemplateRevisions(input: unknown, id: string, fromRevision: number, toRevision: number,
  nowMs = Date.now()): AuditExportTemplateRevisionDiff {
  if (!validId(id) || !isItemRevision(fromRevision) || !isItemRevision(toRevision) ||
      !Number.isSafeInteger(nowMs) || nowMs < 0) throw new PublicError('审计导出模板差异参数无效');
  const read = readAuditExportTemplates(input, nowMs);
  if (read.degraded) throw new PublicError('审计导出模板存储损坏');
  const current = read.state.templates.find(template => template.id === id);
  if (!current) throw new PublicError('审计导出模板不存在');
  const changes = revisionChanges(resolveRevision(current, fromRevision), resolveRevision(current, toRevision));
  return { version: 1, scope: 'audit_export_template_revision_diff', generatedAt: nowMs, id,
    fromRevision, toRevision, changed: changes.length > 0, changes };
}

function parseRollbackCommand(request: unknown) {
  if (!isRecord(request) || request.action !== 'preview' && request.action !== 'apply' ||
      !onlyKeys(request, request.action === 'preview' ? rollbackPreviewKeys : rollbackApplyKeys) ||
      !validId(request.id) || !isItemRevision(request.targetRevision)) throw new PublicError('审计导出模板回滚参数无效');
  const selected = Object.hasOwn(request, 'fields') ? request.fields : rollbackFields;
  if (!Array.isArray(selected) || !selected.length || selected.length > rollbackFields.length) {
    throw new PublicError('审计导出模板回滚字段无效');
  }
  const fields = rollbackFields.filter(field => selected.includes(field));
  if (fields.length !== selected.length) throw new PublicError('审计导出模板回滚字段无效');
  const selector = { id: request.id, targetRevision: request.targetRevision, fields };
  if (request.action === 'preview') return { action: request.action, ...selector } as const;
  if (request.confirmed !== true || typeof request.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(request.fingerprint) ||
      Object.hasOwn(request, 'allowAccessExpansion') && typeof request.allowAccessExpansion !== 'boolean') {
    throw new PublicError('审计导出模板回滚需要有效预览和显式确认');
  }
  return { action: request.action, ...selector, fingerprint: request.fingerprint,
    allowAccessExpansion: request.allowAccessExpansion === true } as const;
}

export async function planAuditExportTemplateRollback(input: unknown, request: unknown, nowMs = Date.now()) {
  const command = parseRollbackCommand(request);
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new PublicError('审计导出模板回滚参数无效');
  const { id, targetRevision, fields } = command;
  const read = readAuditExportTemplates(input, nowMs);
  if (read.degraded) throw new PublicError('审计导出模板存储损坏');
  const current = read.state.templates.find(template => template.id === id);
  if (!current) throw new PublicError('审计导出模板不存在');
  const target = resolveRevision(current, targetRevision);
  const expectedStateRevision = read.state.revision;
  const expectedRevision = current.revision;
  const fingerprint = await sha256(JSON.stringify({ operation: 'audit_export_template_rollback_v1', id, fields,
    expectedStateRevision, current: revisionOf(current), target }));
  if (command.action === 'apply' && command.fingerprint !== fingerprint) {
    throw new PublicError('审计导出模板回滚预览已变更，请重新预览');
  }
  const patch = Object.fromEntries(fields.map(field => [field, target[field]]));
  const update = updateAuditExportTemplates(read.state, { action: 'update', id, expectedStateRevision, expectedRevision,
    ...patch }, nowMs);
  if (update?.result.action !== 'updated') throw new PublicError('审计导出模板不存在');
  const changes = revisionChanges(current, update.result.template);
  const expandsAccess = current.access === 'admin' && update.result.template.access === 'authenticated-summary';
  const plan = { id, targetRevision, fields, changes, expectedStateRevision, expectedRevision, expandsAccess, fingerprint };
  if (command.action === 'preview') return { state: null, result: { dryRun: true as const, ...plan } };
  if (expandsAccess && !command.allowAccessExpansion) throw new PublicError('审计导出模板回滚扩大访问权限需显式确认');
  return { state: update.state, result: { dryRun: false as const, ...plan, newStateRevision: update.state.revision,
    newRevision: update.result.template.revision, template: update.result.template } };
}

function mergeFilters(base: AuditFilterPresetFilters | null, added: AuditFilterPresetFilters | null): AuditFilterPresetFilters | null {
  if (!base) return copyFilters(added);
  if (!added) return copyFilters(base);
  const conflict = () => { throw new PublicError('审计导出模板过滤条件只能进一步收窄'); };
  if (base.action !== null && added.action !== null && base.action !== added.action) conflict();
  if (base.outcome !== null && added.outcome !== null && base.outcome !== added.outcome) conflict();
  if (base.status !== null && added.status !== null && base.status !== added.status) conflict();
  if (base.statusClass !== null && added.statusClass !== null && base.statusClass !== added.statusClass) conflict();
  let actionPrefix: string | null = base.actionPrefix;
  if (added.actionPrefix !== null) {
    if (actionPrefix === null || added.actionPrefix.startsWith(actionPrefix)) actionPrefix = added.actionPrefix;
    else if (actionPrefix.startsWith(added.actionPrefix)) actionPrefix = actionPrefix;
    else conflict();
  }
  const action = base.action ?? added.action;
  const status = base.status ?? added.status;
  const statusClass = base.statusClass ?? added.statusClass;
  if (action !== null && actionPrefix !== null && !action.startsWith(actionPrefix) ||
      status !== null && statusClass !== null && `${Math.floor(status / 100)}xx` !== statusClass) conflict();
  return { action, actionPrefix, outcome: base.outcome ?? added.outcome, status, statusClass,
    lookbackDays: base.lookbackDays === null ? added.lookbackDays : added.lookbackDays === null
      ? base.lookbackDays : Math.min(base.lookbackDays, added.lookbackDays) };
}

export function auditExportTemplateExecutionUrl(requestUrl: URL, input: unknown, nowMs = Date.now(), requesterRole: 'admin' | 'user' = 'admin'): URL {
  const allowedKeys = new Set(['id', 'revision', ...filterKeys]);
  let invalid = false;
  requestUrl.searchParams.forEach((_value, key) => {
    if (!allowedKeys.has(key) || requestUrl.searchParams.getAll(key).length !== 1) invalid = true;
  });
  const id = requestUrl.searchParams.get('id');
  if (invalid || !id || !validId(id)) throw new PublicError('审计导出模板执行参数无效');
  const revisionText = requestUrl.searchParams.get('revision');
  const revision = revisionText === null ? undefined : /^[1-9]\d{0,15}$/.test(revisionText) &&
    Number.isSafeInteger(Number(revisionText)) ? Number(revisionText) : NaN;
  if (revisionText !== null && !Number.isSafeInteger(revision)) throw new PublicError('审计导出模板执行版本无效');
  const current = resolveAuditExportTemplate(input, id, nowMs);
  if (!current) throw new PublicError('审计导出模板不存在');
  if (requesterRole !== 'admin' && (current.access !== 'authenticated-summary' ||
      !['summary', 'statistics'].includes(current.output.scope))) throw new PublicError('审计导出模板权限不足');
  const template = revision === undefined ? current : resolveAuditExportTemplate(input, id, nowMs, revision);
  if (!template) throw new PublicError('审计导出模板历史版本不存在');
  if (requesterRole !== 'admin' && (template.access !== 'authenticated-summary' ||
      !['summary', 'statistics'].includes(template.output.scope))) throw new PublicError('审计导出模板权限不足');
  const addedValues: Record<string, string> = {};
  for (const key of filterKeys) {
    const value = requestUrl.searchParams.get(key);
    if (value !== null) addedValues[key] = value;
  }
  const typedAdded: Record<string, unknown> = { ...addedValues };
  if (Object.hasOwn(typedAdded, 'status')) {
    if (!/^[1-5]\d\d$/.test(String(typedAdded.status))) throw new PublicError('审计导出模板执行过滤条件无效');
    typedAdded.status = Number(typedAdded.status);
  }
  if (Object.hasOwn(typedAdded, 'lookbackDays')) {
    if (!/^[1-7]$/.test(String(typedAdded.lookbackDays))) throw new PublicError('审计导出模板执行过滤条件无效');
    typedAdded.lookbackDays = Number(typedAdded.lookbackDays);
  }
  const added = Object.keys(typedAdded).length ? normalizeAuditFilterPresetFilters(typedAdded) : null;
  if (Object.keys(addedValues).length && !added) throw new PublicError('审计导出模板执行过滤条件无效');
  const filters = mergeFilters(template.filters, added);
  const outputUrl = new URL('/api/audit/export', requestUrl.origin);
  outputUrl.searchParams.set('format', template.output.format);
  outputUrl.searchParams.set('scope', template.output.scope);
  if (template.output.groupBy) outputUrl.searchParams.set('groupBy', template.output.groupBy.join(','));
  if (template.output.includeOutcomeRates) outputUrl.searchParams.set('includeOutcomeRates', 'true');
  if (filters) {
    if (filters.action !== null) outputUrl.searchParams.set('action', filters.action);
    if (filters.actionPrefix !== null) outputUrl.searchParams.set('actionPrefix', filters.actionPrefix);
    if (filters.outcome !== null) outputUrl.searchParams.set('outcome', filters.outcome);
    if (filters.status !== null) outputUrl.searchParams.set('status', String(filters.status));
    if (filters.statusClass !== null) outputUrl.searchParams.set('statusClass', filters.statusClass);
    if (filters.lookbackDays !== null) {
      outputUrl.searchParams.set('since', new Date(nowMs - filters.lookbackDays * 86_400_000).toISOString());
    }
  }
  return outputUrl;
}
