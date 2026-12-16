import { PublicError } from './util';

export const AUDIT_TREND_COMPARISON_LIMITS = Object.freeze({ comparisons: 32, idLength: 64, nameLength: 80 });

export interface AuditTrendComparisonDefinition {
  id: string;
  name: string;
  leftId: string;
  rightId: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface AuditTrendComparisonState {
  version: 1;
  revision: number;
  comparisons: AuditTrendComparisonDefinition[];
}

export interface AuditTrendComparisonListQuery {
  q: string | null;
  profileId: string | null;
  offset: number;
  limit: number;
}

const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const stateKeys = new Set(['version', 'revision', 'comparisons']);
const definitionKeys = new Set(['id', 'name', 'leftId', 'rightId', 'revision', 'createdAt', 'updatedAt']);
const baseCommandKeys = ['action', 'expectedStateRevision'] as const;
const emptyState = (): AuditTrendComparisonState => ({ version: 1, revision: 0, comparisons: [] });

function invalid(message = '审计趋势比较管理参数无效'): never {
  throw new PublicError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isInteger(value: unknown, minimum = 0): value is number {
  return Number.isSafeInteger(value) && Number(value) >= minimum;
}

function validNow(nowMs: number): boolean {
  return Number.isSafeInteger(nowMs) && nowMs >= 0 && nowMs <= 8_640_000_000_000_000;
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= AUDIT_TREND_COMPARISON_LIMITS.nameLength &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function validDefinition(value: unknown, nowMs: number): value is AuditTrendComparisonDefinition {
  return isRecord(value) && Object.keys(value).every(key => definitionKeys.has(key)) &&
    typeof value.id === 'string' && idPattern.test(value.id) && validName(value.name) &&
    typeof value.leftId === 'string' && idPattern.test(value.leftId) &&
    typeof value.rightId === 'string' && idPattern.test(value.rightId) && value.leftId !== value.rightId &&
    isInteger(value.revision, 1) && isInteger(value.createdAt) && value.createdAt <= nowMs &&
    isInteger(value.updatedAt) && value.updatedAt >= Number(value.createdAt) && value.updatedAt <= nowMs;
}

function emptyRead(degraded: boolean) {
  return { state: emptyState(), degraded };
}

export function readAuditTrendComparisons(input: unknown, nowMs = Date.now()) {
  if (!validNow(nowMs)) return emptyRead(true);
  if (input === undefined || input === null) return emptyRead(false);
  if (!isRecord(input) || Object.keys(input).some(key => !stateKeys.has(key)) || input.version !== 1 ||
      !isInteger(input.revision) || !Array.isArray(input.comparisons) ||
      input.comparisons.length > AUDIT_TREND_COMPARISON_LIMITS.comparisons) return emptyRead(true);
  const comparisons: AuditTrendComparisonDefinition[] = [];
  const ids = new Set<string>();
  for (const value of input.comparisons) {
    if (!validDefinition(value, nowMs) || ids.has(value.id) || value.revision > Number(input.revision)) return emptyRead(true);
    ids.add(value.id);
    comparisons.push({ ...value });
  }
  comparisons.sort((left, right) => left.id.localeCompare(right.id));
  return { state: { version: 1 as const, revision: Number(input.revision), comparisons }, degraded: false };
}

export function parseAuditTrendComparisonListQuery(params: URLSearchParams): AuditTrendComparisonListQuery {
  let invalidParam = false;
  params.forEach((_value, key) => {
    if (!['q', 'profileId', 'offset', 'limit'].includes(key) || params.getAll(key).length !== 1) invalidParam = true;
  });
  const q = params.get('q');
  const profileId = params.get('profileId');
  const offsetText = params.get('offset') ?? '0';
  const limitText = params.get('limit') ?? '32';
  if (invalidParam || q !== null && (q.length < 1 || q.length > 128 || q.trim() !== q || /[\u0000-\u001f\u007f]/.test(q)) ||
      profileId !== null && !idPattern.test(profileId) || !/^(?:0|[1-9]\d?)$/.test(offsetText) ||
      Number(offsetText) > AUDIT_TREND_COMPARISON_LIMITS.comparisons ||
      !/^(?:[1-9]|[12]\d|3[0-2])$/.test(limitText)) invalid('审计趋势比较列表筛选参数无效');
  return { q, profileId, offset: Number(offsetText), limit: Number(limitText) };
}

export function listAuditTrendComparisons(input: unknown, query: AuditTrendComparisonListQuery, nowMs = Date.now()) {
  const read = readAuditTrendComparisons(input, nowMs);
  if (read.degraded) return { ...read, comparisons: [], total: 0, offset: query.offset, limit: query.limit, nextOffset: null };
  const needle = query.q?.toLowerCase() ?? null;
  const matches = read.state.comparisons.filter(definition =>
    (needle === null || definition.id.toLowerCase().includes(needle) || definition.name.toLowerCase().includes(needle)) &&
    (query.profileId === null || definition.leftId === query.profileId || definition.rightId === query.profileId))
    .sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));
  const comparisons = matches.slice(query.offset, query.offset + query.limit);
  return { stateRevision: read.state.revision, degraded: false, comparisons, total: matches.length,
    offset: query.offset, limit: query.limit,
    nextOffset: query.offset + comparisons.length < matches.length ? query.offset + comparisons.length : null };
}

export function findAuditTrendComparison(input: unknown, id: string, nowMs = Date.now()): AuditTrendComparisonDefinition {
  if (!idPattern.test(id)) invalid('审计趋势比较编号无效');
  const read = readAuditTrendComparisons(input, nowMs);
  if (read.degraded) invalid('审计趋势比较存储损坏');
  const found = read.state.comparisons.find(definition => definition.id === id);
  if (!found) invalid('审计趋势比较编号不存在');
  return found;
}

function expectedRevision(value: unknown): number {
  if (!isInteger(value)) invalid('审计趋势比较状态版本无效');
  return value;
}

function commandRecord(input: unknown, allowedKeys: string[]): Record<string, unknown> {
  if (!isRecord(input) || Object.keys(input).some(key => !allowedKeys.includes(key))) invalid();
  return input;
}

function validatePair(leftId: unknown, rightId: unknown): asserts leftId is string {
  if (typeof leftId !== 'string' || !idPattern.test(leftId) || typeof rightId !== 'string' ||
      !idPattern.test(rightId) || leftId === rightId) invalid('审计趋势比较档案编号无效');
}

export function manageAuditTrendComparisons(input: unknown, commandInput: unknown, nowMs = Date.now()) {
  if (!validNow(nowMs)) invalid('审计趋势比较时间无效');
  const read = readAuditTrendComparisons(input, nowMs);
  if (read.degraded) invalid('审计趋势比较存储损坏，拒绝覆盖');
  const command = isRecord(commandInput) ? commandInput : invalid();
  const action = command.action;
  const expectedStateRevision = expectedRevision(command.expectedStateRevision);
  if (expectedStateRevision !== read.state.revision) invalid('审计趋势比较版本冲突，请刷新后重试');
  const comparisons = read.state.comparisons.map(definition => ({ ...definition }));
  const definitionFor = (id: unknown) => {
    if (typeof id !== 'string' || !idPattern.test(id)) invalid('审计趋势比较编号无效');
    const index = comparisons.findIndex(definition => definition.id === id);
    if (index < 0) invalid('审计趋势比较编号不存在');
    return index;
  };
  let result: AuditTrendComparisonDefinition | null = null;
  if (action === 'create') {
    commandRecord(command, [...baseCommandKeys, 'id', 'name', 'leftId', 'rightId']);
    const { id, name, leftId, rightId } = command;
    if (typeof id !== 'string' || !idPattern.test(id) || !validName(name)) invalid('审计趋势比较编号或名称无效');
    validatePair(leftId, rightId);
    if (comparisons.some(definition => definition.id === id)) invalid('审计趋势比较编号已存在');
    if (comparisons.length >= AUDIT_TREND_COMPARISON_LIMITS.comparisons) invalid('审计趋势比较数量已达上限');
    result = { id, name, leftId, rightId: rightId as string, revision: 1, createdAt: nowMs, updatedAt: nowMs };
    comparisons.push(result);
  } else if (action === 'create-many') {
    commandRecord(command, [...baseCommandKeys, 'confirmed', 'comparisons']);
    if (command.confirmed !== true || !Array.isArray(command.comparisons) || command.comparisons.length < 1 ||
        command.comparisons.length > AUDIT_TREND_COMPARISON_LIMITS.comparisons) {
      invalid('批量创建必须明确确认并包含有效比较');
    }
    if (read.state.revision >= Number.MAX_SAFE_INTEGER) invalid('审计趋势比较状态版本已达上限');
    if (comparisons.length + command.comparisons.length > AUDIT_TREND_COMPARISON_LIMITS.comparisons) {
      invalid('审计趋势比较数量已达上限');
    }
    const targets: AuditTrendComparisonDefinition[] = [];
    const targetIds = new Set<string>();
    for (const value of command.comparisons) {
      if (!isRecord(value) || Object.keys(value).some(key => !['id', 'name', 'leftId', 'rightId'].includes(key)) ||
          typeof value.id !== 'string' || !idPattern.test(value.id) || !validName(value.name)) {
        invalid('审计趋势比较批量创建项目无效');
      }
      const id = value.id as string;
      const name = value.name as string;
      const leftId = value.leftId;
      const rightId = value.rightId;
      if (targetIds.has(id)) invalid('审计趋势比较批量创建编号重复');
      targetIds.add(id);
      if (comparisons.some(definition => definition.id === id)) invalid('审计趋势比较编号已存在');
      validatePair(leftId, rightId);
      targets.push({ id, name, leftId, rightId: rightId as string,
        revision: 1, createdAt: nowMs, updatedAt: nowMs });
    }
    const state: AuditTrendComparisonState = { version: 1, revision: read.state.revision + 1,
      comparisons: [...read.state.comparisons, ...targets].sort((left, right) => left.id.localeCompare(right.id)) };
    return { state, changed: true, result: { action, created: targets, stateRevision: state.revision } };
  } else if (action === 'update') {
    commandRecord(command, [...baseCommandKeys, 'id', 'expectedRevision', 'name', 'leftId', 'rightId']);
    const index = definitionFor(command.id);
    const current = comparisons[index];
    if (!isInteger(command.expectedRevision, 1) || command.expectedRevision !== current.revision) {
      invalid('审计趋势比较版本冲突，请刷新后重试');
    }
    const name = command.name === undefined ? current.name : command.name;
    const leftId = command.leftId === undefined ? current.leftId : command.leftId;
    const rightId = command.rightId === undefined ? current.rightId : command.rightId;
    if (!validName(name)) invalid('审计趋势比较名称无效');
    validatePair(leftId, rightId);
    if (name === current.name && leftId === current.leftId && rightId === current.rightId) {
      return { state: read.state, changed: false, result: current };
    }
    result = { ...current, name, leftId, rightId: rightId as string, revision: current.revision + 1,
      updatedAt: Math.max(nowMs, current.updatedAt) };
    comparisons[index] = result;
  } else if (action === 'delete') {
    commandRecord(command, [...baseCommandKeys, 'id', 'expectedRevision']);
    const index = definitionFor(command.id);
    const current = comparisons[index];
    if (!isInteger(command.expectedRevision, 1) || command.expectedRevision !== current.revision) {
      invalid('审计趋势比较版本冲突，请刷新后重试');
    }
    comparisons.splice(index, 1);
    result = current;
  } else if (action === 'update-many') {
    commandRecord(command, [...baseCommandKeys, 'confirmed', 'comparisons']);
    if (command.confirmed !== true || !Array.isArray(command.comparisons) || command.comparisons.length < 1 ||
        command.comparisons.length > AUDIT_TREND_COMPARISON_LIMITS.comparisons) invalid('批量更新必须明确确认并包含有效档案');
    if (read.state.revision >= Number.MAX_SAFE_INTEGER) invalid('审计趋势比较状态版本已达上限');
    const targets: Array<{ id: string; current: AuditTrendComparisonDefinition; updated: AuditTrendComparisonDefinition }> = [];
    const targetIds = new Set<string>();
    for (const value of command.comparisons) {
      if (!isRecord(value) || Object.keys(value).some(key => !['id', 'expectedRevision', 'name', 'leftId', 'rightId'].includes(key)) ||
          typeof value.id !== 'string' || !idPattern.test(value.id) || !isInteger(value.expectedRevision, 1) ||
          !['name', 'leftId', 'rightId'].some(key => Object.hasOwn(value, key))) invalid('审计趋势比较批量更新项目无效');
      if (targetIds.has(value.id)) invalid('审计趋势比较批量更新编号重复');
      targetIds.add(value.id);
      const current = read.state.comparisons.find(definition => definition.id === value.id);
      if (!current) invalid('审计趋势比较编号不存在');
      if (current.revision !== value.expectedRevision) invalid('审计趋势比较版本冲突，请刷新后重试');
      if (current.revision >= Number.MAX_SAFE_INTEGER) invalid('审计趋势比较版本已达上限');
      const name = Object.hasOwn(value, 'name') ? value.name : current.name;
      const leftId = Object.hasOwn(value, 'leftId') ? value.leftId : current.leftId;
      const rightId = Object.hasOwn(value, 'rightId') ? value.rightId : current.rightId;
      if (!validName(name)) invalid('审计趋势比较名称无效');
      validatePair(leftId, rightId);
      if (name === current.name && leftId === current.leftId && rightId === current.rightId) {
        invalid('审计趋势比较批量更新不能包含无变化项目');
      }
      targets.push({ id: current.id, current, updated: { ...current, name, leftId, rightId: rightId as string,
        revision: current.revision + 1, updatedAt: Math.max(nowMs, current.updatedAt) } });
    }
    const updates = new Map(targets.map(target => [target.id, target.updated]));
    const state: AuditTrendComparisonState = { version: 1, revision: read.state.revision + 1,
      comparisons: read.state.comparisons.map(definition => updates.get(definition.id) ?? definition) };
    return { state, changed: true, result: { action, updated: targets.map(target => target.updated), stateRevision: state.revision } };
  } else if (action === 'delete-many') {
    commandRecord(command, [...baseCommandKeys, 'confirmed', 'comparisons']);
    if (command.confirmed !== true || !Array.isArray(command.comparisons) || command.comparisons.length < 1 ||
        command.comparisons.length > AUDIT_TREND_COMPARISON_LIMITS.comparisons) {
      invalid('批量删除必须明确确认并包含有效比较');
    }
    if (read.state.revision >= Number.MAX_SAFE_INTEGER) invalid('审计趋势比较状态版本已达上限');
    const targets: AuditTrendComparisonDefinition[] = [];
    const targetIds = new Set<string>();
    for (const value of command.comparisons) {
      if (!isRecord(value) || Object.keys(value).some(key => !['id', 'expectedRevision'].includes(key)) ||
          typeof value.id !== 'string' || !idPattern.test(value.id) || !isInteger(value.expectedRevision, 1)) {
        invalid('审计趋势比较批量删除项目无效');
      }
      if (targetIds.has(value.id)) invalid('审计趋势比较批量删除编号重复');
      targetIds.add(value.id);
      const current = read.state.comparisons.find(definition => definition.id === value.id);
      if (!current) invalid('审计趋势比较编号不存在');
      if (current.revision !== value.expectedRevision) invalid('审计趋势比较版本冲突，请刷新后重试');
      targets.push(current);
    }
    const deletedIds = new Set(targets.map(target => target.id));
    const state: AuditTrendComparisonState = { version: 1, revision: read.state.revision + 1,
      comparisons: read.state.comparisons.filter(definition => !deletedIds.has(definition.id)) };
    return { state, changed: true, result: { action, deleted: targets, stateRevision: state.revision } };
  } else invalid('审计趋势比较操作无效');
  if (read.state.revision >= Number.MAX_SAFE_INTEGER) invalid('审计趋势比较状态版本已达上限');
  const state: AuditTrendComparisonState = { version: 1, revision: read.state.revision + 1, comparisons };
  return { state, changed: true, result };
}
