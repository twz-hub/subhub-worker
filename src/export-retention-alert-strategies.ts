import { EXPORT_RETENTION_ALERT_CODES, readExportRetentionAlertState,
  type ExportRetentionAlertIncident } from './export-retention-alerts';
import { PublicError, sha256, textEncoder } from './util';

const schema = 'subhub.export-retention-alert-strategies.v1' as const;
const strategyIdPattern = /^retention-alert-[1-9a-z][0-9a-z]{0,12}$/;
const maxTimestamp = 8_640_000_000_000_000;
const alertCodes = [EXPORT_RETENTION_ALERT_CODES.anomaly, EXPORT_RETENTION_ALERT_CODES.evaluationFailed] as const;
const anomalyIssues = ['remove_spike', 'empty_history'] as const;
const dispositions = ['resolve', 'rollback'] as const;

export type ExportRetentionAlertStrategyCode = typeof alertCodes[number];
export type ExportRetentionAlertStrategyIssue = typeof anomalyIssues[number];
export type ExportRetentionAlertStrategyDisposition = typeof dispositions[number];

export const EXPORT_RETENTION_ALERT_STRATEGY_LIMITS = Object.freeze({
  strategies: 16,
  nameLength: 64,
  selection: 32,
  stateBytes: 32 * 1024,
  minFailures: 1_000_000,
  maxRemoveCount: 1_000_000,
});

export interface ExportRetentionAlertStrategyMatch {
  codes: ExportRetentionAlertStrategyCode[];
  issues: ExportRetentionAlertStrategyIssue[];
  minConsecutiveFailures: number;
  maxRemoveCount: number | null;
}

export interface ExportRetentionAlertStrategy {
  id: string;
  name: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  enabled: boolean;
  disposition: ExportRetentionAlertStrategyDisposition;
  rollbackOperationId: number | null;
  match: ExportRetentionAlertStrategyMatch;
}

export interface ExportRetentionAlertStrategyState {
  schema: typeof schema;
  version: 1;
  revision: number;
  nextId: number;
  strategies: ExportRetentionAlertStrategy[];
}

export interface ExportRetentionAlertStrategyPlan {
  schema: 'subhub.export-retention-alert-strategy-plan.v1';
  version: 1;
  strategyId: string;
  strategyRevision: number;
  expectedStateRevision: number;
  disposition: ExportRetentionAlertStrategyDisposition;
  rollbackOperationId: number | null;
  selected: ExportRetentionAlertIncident[];
  skipped: Array<{ incident: ExportRetentionAlertIncident; reason: 'code' | 'issue' | 'failures' | 'remove_count' | 'selection_limit' }>;
  canApply: boolean;
  issues: string[];
  fingerprint: string;
}

export type ExportRetentionAlertStrategyCommand =
  | { action: 'create'; expectedStateRevision: number; name: string; enabled: boolean;
      disposition: ExportRetentionAlertStrategyDisposition; rollbackOperationId: number | null;
      match: ExportRetentionAlertStrategyMatch }
  | { action: 'update'; expectedStateRevision: number; expectedRevision: number; id: string;
      name?: string; enabled?: boolean; disposition?: ExportRetentionAlertStrategyDisposition;
      rollbackOperationId?: number | null; match?: ExportRetentionAlertStrategyMatch }
  | { action: 'delete'; expectedStateRevision: number; expectedRevision: number; id: string; confirmed: true };

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const timestamp = (value: unknown): value is number => integer(value, 0, maxTimestamp);
const nameKey = (name: string) => name.normalize('NFKC').toLocaleLowerCase('en-US');

function normalizeName(value: unknown) {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFKC').trim();
  if (!normalized || [...normalized].length > EXPORT_RETENTION_ALERT_STRATEGY_LIMITS.nameLength ||
      /[\u0000-\u001f\u007f]/u.test(normalized)) return null;
  return normalized;
}

function validCode(value: unknown): value is ExportRetentionAlertStrategyCode {
  return alertCodes.includes(value as ExportRetentionAlertStrategyCode);
}

function validIssue(value: unknown): value is ExportRetentionAlertStrategyIssue {
  return anomalyIssues.includes(value as ExportRetentionAlertStrategyIssue);
}

function parseMatch(value: unknown): ExportRetentionAlertStrategyMatch {
  if (!isRecord(value) || !exactKeys(value, ['codes', 'issues', 'minConsecutiveFailures', 'maxRemoveCount']) ||
      !Array.isArray(value.codes) || value.codes.length < 1 || value.codes.length > alertCodes.length ||
      value.codes.some(code => !validCode(code)) || new Set(value.codes).size !== value.codes.length ||
      !Array.isArray(value.issues) || value.issues.length > anomalyIssues.length || value.issues.some(issue => !validIssue(issue)) ||
      new Set(value.issues).size !== value.issues.length || !integer(value.minConsecutiveFailures, 0,
        EXPORT_RETENTION_ALERT_STRATEGY_LIMITS.minFailures) ||
      (value.maxRemoveCount !== null && !integer(value.maxRemoveCount, 0, EXPORT_RETENTION_ALERT_STRATEGY_LIMITS.maxRemoveCount))) {
    throw new PublicError('导出历史评估告警策略匹配条件无效');
  }
  const codes = [...value.codes as ExportRetentionAlertStrategyCode[]].sort();
  const issues = [...value.issues as ExportRetentionAlertStrategyIssue[]].sort();
  if (issues.length > 0 && !codes.includes(EXPORT_RETENTION_ALERT_CODES.anomaly)) {
    throw new PublicError('导出历史评估告警策略问题筛选需要异常告警码');
  }
  return { codes, issues, minConsecutiveFailures: Number(value.minConsecutiveFailures),
    maxRemoveCount: value.maxRemoveCount as number | null };
}

function parseDisposition(value: unknown) {
  if (!dispositions.includes(value as ExportRetentionAlertStrategyDisposition)) {
    throw new PublicError('导出历史评估告警策略处置类型无效');
  }
  return value as ExportRetentionAlertStrategyDisposition;
}

function parseRollbackOperationId(value: unknown, disposition: ExportRetentionAlertStrategyDisposition) {
  if (value !== null && !integer(value, 1)) throw new PublicError('导出历史评估告警策略回滚记录无效');
  if (disposition === 'rollback' && value === null) throw new PublicError('回滚策略需要处置记录编号');
  return value as number | null;
}

function validStrategy(value: unknown, nowMs: number): value is ExportRetentionAlertStrategy {
  if (!isRecord(value) || !exactKeys(value, ['id', 'name', 'revision', 'createdAt', 'updatedAt', 'enabled', 'disposition',
    'rollbackOperationId', 'match']) || typeof value.id !== 'string' || !strategyIdPattern.test(value.id) ||
      normalizeName(value.name) !== value.name || !integer(value.revision, 1) || !timestamp(value.createdAt) ||
      value.createdAt > nowMs || !timestamp(value.updatedAt) || value.updatedAt < value.createdAt || value.updatedAt > nowMs ||
      typeof value.enabled !== 'boolean') return false;
  try {
    parseDisposition(value.disposition);
    parseRollbackOperationId(value.rollbackOperationId, value.disposition as ExportRetentionAlertStrategyDisposition);
    parseMatch(value.match);
    return true;
  } catch {
    return false;
  }
}

const emptyState = (): ExportRetentionAlertStrategyState => ({ schema, version: 1, revision: 0, nextId: 1, strategies: [] });

export function readExportRetentionAlertStrategies(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: emptyState(), degraded: true });
  if (!timestamp(nowMs)) return fail();
  if (input === undefined || input === null) return { state: emptyState(), degraded: false };
  if (!isRecord(input) || !exactKeys(input, ['schema', 'version', 'revision', 'nextId', 'strategies']) ||
      input.schema !== schema || input.version !== 1 || !integer(input.revision) || !integer(input.nextId, 1) ||
      !Array.isArray(input.strategies) || input.strategies.length > EXPORT_RETENTION_ALERT_STRATEGY_LIMITS.strategies ||
      textEncoder.encode(JSON.stringify(input)).byteLength > EXPORT_RETENTION_ALERT_STRATEGY_LIMITS.stateBytes) return fail();
  const ids = new Set<string>();
  const names = new Set<string>();
  let highest = 0;
  for (const value of input.strategies) {
    if (!validStrategy(value, nowMs)) return fail();
    const strategy = value as ExportRetentionAlertStrategy;
    if (ids.has(strategy.id) || names.has(nameKey(strategy.name)) || strategy.revision > input.revision) return fail();
    ids.add(strategy.id); names.add(nameKey(strategy.name));
    highest = Math.max(highest, Number.parseInt(strategy.id.slice('retention-alert-'.length), 36));
  }
  if (input.nextId <= highest || input.revision < input.strategies.length) return fail();
  return { state: structuredClone(input) as unknown as ExportRetentionAlertStrategyState, degraded: false };
}

function parseCommand(input: unknown): ExportRetentionAlertStrategyCommand {
  if (!isRecord(input) || !integer(input.expectedStateRevision)) throw new PublicError('导出历史评估告警策略命令无效');
  if (input.action === 'create' && exactKeys(input, ['action', 'expectedStateRevision', 'name', 'enabled', 'disposition',
    'rollbackOperationId', 'match'])) {
    const name = normalizeName(input.name);
    if (name === null || typeof input.enabled !== 'boolean') throw new PublicError('导出历史评估告警策略创建参数无效');
    const disposition = parseDisposition(input.disposition);
    return { action: 'create', expectedStateRevision: input.expectedStateRevision, name, enabled: input.enabled,
      disposition, rollbackOperationId: parseRollbackOperationId(input.rollbackOperationId, disposition), match: parseMatch(input.match) };
  }
  if (input.action === 'update' && typeof input.id === 'string' && strategyIdPattern.test(input.id) &&
      integer(input.expectedRevision, 1)) {
    const optional = ['name', 'enabled', 'disposition', 'rollbackOperationId', 'match'].filter(key => Object.hasOwn(input, key));
    if (!optional.length || !exactKeys(input, ['action', 'expectedStateRevision', 'expectedRevision', 'id', ...optional])) {
      throw new PublicError('导出历史评估告警策略更新参数无效');
    }
    const name = Object.hasOwn(input, 'name') ? normalizeName(input.name) : undefined;
    if (name === null || Object.hasOwn(input, 'enabled') && typeof input.enabled !== 'boolean') {
      throw new PublicError('导出历史评估告警策略更新参数无效');
    }
    const disposition = Object.hasOwn(input, 'disposition') ? parseDisposition(input.disposition) : undefined;
    const rollbackOperationId = Object.hasOwn(input, 'rollbackOperationId') ? input.rollbackOperationId : undefined;
    if (rollbackOperationId !== undefined) parseRollbackOperationId(rollbackOperationId,
      disposition ?? 'resolve');
    return { action: 'update', expectedStateRevision: input.expectedStateRevision, expectedRevision: input.expectedRevision,
      id: input.id, ...(name === undefined ? {} : { name }), ...(Object.hasOwn(input, 'enabled') ? { enabled: input.enabled as boolean } : {}),
      ...(disposition === undefined ? {} : { disposition }), ...(rollbackOperationId === undefined ? {} : { rollbackOperationId: rollbackOperationId as number | null }),
      ...(Object.hasOwn(input, 'match') ? { match: parseMatch(input.match) } : {}) };
  }
  if (input.action === 'delete' && exactKeys(input, ['action', 'expectedStateRevision', 'expectedRevision', 'id', 'confirmed']) &&
      typeof input.id === 'string' && strategyIdPattern.test(input.id) && integer(input.expectedRevision, 1) && input.confirmed === true) {
    return { action: 'delete', expectedStateRevision: input.expectedStateRevision, expectedRevision: input.expectedRevision,
      id: input.id, confirmed: true };
  }
  throw new PublicError('导出历史评估告警策略命令无效');
}

function allocateId(nextId: number, occupied: Set<string>) {
  let candidate = nextId;
  while (candidate < Number.MAX_SAFE_INTEGER) {
    const id = `retention-alert-${candidate.toString(36)}`;
    candidate++;
    if (!occupied.has(id)) return { id, nextId: candidate };
  }
  return null;
}

export function updateExportRetentionAlertStrategies(input: unknown, commandInput: unknown, nowMs = Date.now()) {
  const command = parseCommand(commandInput);
  const read = readExportRetentionAlertStrategies(input, nowMs);
  if (read.degraded) throw new PublicError('导出历史评估告警策略存储损坏，拒绝写入');
  const current = read.state;
  if (command.expectedStateRevision !== current.revision) throw new PublicError('导出历史评估告警策略版本冲突，请重新读取');
  if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('导出历史评估告警策略版本已达上限');
  const index = command.action === 'create' ? -1 : current.strategies.findIndex(item => item.id === command.id);
  if (command.action !== 'create' && index < 0) throw new PublicError('导出历史评估告警策略不存在');
  if (command.action !== 'create' && current.strategies[index]!.revision !== command.expectedRevision) {
    throw new PublicError('导出历史评估告警策略条目版本冲突，请重新读取');
  }
  if (command.action === 'update' && current.strategies[index]!.revision >= Number.MAX_SAFE_INTEGER) {
    throw new PublicError('导出历史评估告警策略条目版本已达上限');
  }
  const names = new Set(current.strategies.map(item => nameKey(item.name)));
  if (command.action === 'create') {
    if (current.strategies.length >= EXPORT_RETENTION_ALERT_STRATEGY_LIMITS.strategies) throw new PublicError('导出历史评估告警策略数量超限');
    if (names.has(nameKey(command.name))) throw new PublicError('导出历史评估告警策略名称重复');
    const allocated = allocateId(current.nextId, new Set(current.strategies.map(item => item.id)));
    if (!allocated) throw new PublicError('导出历史评估告警策略编号已达上限');
    const strategy: ExportRetentionAlertStrategy = { id: allocated.id, name: command.name, revision: 1, createdAt: nowMs,
      updatedAt: nowMs, enabled: command.enabled, disposition: command.disposition,
      rollbackOperationId: command.rollbackOperationId, match: command.match };
    const state: ExportRetentionAlertStrategyState = { schema, version: 1, revision: current.revision + 1,
      nextId: allocated.nextId, strategies: [...current.strategies, strategy] };
    if (textEncoder.encode(JSON.stringify(state)).byteLength > EXPORT_RETENTION_ALERT_STRATEGY_LIMITS.stateBytes) throw new PublicError('导出历史评估告警策略容量超限');
    return { state, changed: true, result: { action: 'create' as const, strategy } };
  }
  if (command.action === 'delete') {
    const state: ExportRetentionAlertStrategyState = { ...current, revision: current.revision + 1,
      strategies: current.strategies.filter(item => item.id !== command.id) };
    return { state, changed: true, result: { action: 'delete' as const, id: command.id } };
  }
  const previous = current.strategies[index]!;
  const nextDisposition = command.disposition ?? previous.disposition;
  const nextRollback = command.rollbackOperationId === undefined ? previous.rollbackOperationId : command.rollbackOperationId;
  const rollbackOperationId = parseRollbackOperationId(nextRollback, nextDisposition);
  const nextName = command.name ?? previous.name;
  const nameCollision = current.strategies.some(item => item.id !== previous.id && nameKey(item.name) === nameKey(nextName));
  if (nameCollision) throw new PublicError('导出历史评估告警策略名称重复');
  const strategy: ExportRetentionAlertStrategy = { ...previous, name: nextName, enabled: command.enabled ?? previous.enabled,
    disposition: nextDisposition, rollbackOperationId, match: command.match ?? previous.match,
    revision: previous.revision + 1, updatedAt: nowMs };
  const strategies = current.strategies.map(item => item.id === strategy.id ? strategy : item);
  const state = { ...current, revision: current.revision + 1, strategies };
  return { state, changed: true, result: { action: 'update' as const, strategy } };
}

function strategyMatches(strategy: ExportRetentionAlertStrategy, incident: ExportRetentionAlertIncident) {
  if (!strategy.match.codes.includes(incident.code)) return 'code' as const;
  if (incident.code === EXPORT_RETENTION_ALERT_CODES.anomaly) {
    if (strategy.match.issues.length > 0 && !strategy.match.issues.includes(incident.issue)) return 'issue' as const;
    if (strategy.match.maxRemoveCount !== null && incident.removeCount > strategy.match.maxRemoveCount) return 'remove_count' as const;
  } else if (incident.consecutiveFailures < strategy.match.minConsecutiveFailures) return 'failures' as const;
  return null;
}

export async function previewExportRetentionAlertStrategy(alertInput: unknown, strategyInput: unknown, id: string, nowMs = Date.now()) {
  if (!strategyIdPattern.test(id)) throw new PublicError('导出历史评估告警策略编号无效');
  const alert = readExportRetentionAlertState(alertInput);
  if (alert.degraded) throw new PublicError('导出历史评估告警状态损坏，拒绝读取');
  const strategies = readExportRetentionAlertStrategies(strategyInput, nowMs);
  if (strategies.degraded) throw new PublicError('导出历史评估告警策略存储损坏，拒绝读取');
  const strategy = strategies.state.strategies.find(item => item.id === id);
  if (!strategy) throw new PublicError('导出历史评估告警策略不存在');
  const skipped: ExportRetentionAlertStrategyPlan['skipped'] = [];
  const selected: ExportRetentionAlertIncident[] = [];
  if (strategy.enabled && strategy.disposition === 'resolve') {
    for (const incident of alert.state.incidents) {
      const reason = strategyMatches(strategy, incident);
      if (reason) skipped.push({ incident: { ...incident }, reason });
      else selected.push({ ...incident });
    }
  }
  const issues: string[] = [];
  if (!strategy.enabled) issues.push('strategy_disabled');
  if (strategy.disposition === 'resolve' && !selected.length) issues.push('no_matches');
  if (selected.length > EXPORT_RETENTION_ALERT_STRATEGY_LIMITS.selection) {
    const overflow = selected.splice(EXPORT_RETENTION_ALERT_STRATEGY_LIMITS.selection);
    skipped.push(...overflow.map(incident => ({ incident, reason: 'selection_limit' as const })));
    issues.push('selection_limit');
  }
  if (strategy.disposition === 'rollback' && strategy.rollbackOperationId === null) issues.push('rollback_operation_missing');
  const planBase = { schema: 'subhub.export-retention-alert-strategy-plan.v1' as const, version: 1 as const,
    strategyId: strategy.id, strategyRevision: strategy.revision, expectedStateRevision: strategies.state.revision,
    disposition: strategy.disposition, rollbackOperationId: strategy.rollbackOperationId, selected, skipped,
    canApply: issues.length === 0, issues };
  const fingerprint = await sha256(JSON.stringify({ alert: alert.state, strategy, plan: planBase }));
  return { ...planBase, fingerprint };
}

export function strategySelections(plan: ExportRetentionAlertStrategyPlan) {
  return plan.selected.map(incident => ({ code: incident.code, profileId: incident.profileId,
    issue: incident.code === EXPORT_RETENTION_ALERT_CODES.anomaly ? incident.issue : null }));
}
