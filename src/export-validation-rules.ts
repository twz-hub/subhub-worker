import { EXPORT_COMPATIBILITY_FORMATS, type ExportCompatibilityFormat } from './export-compatibility-v2';
import type { ExportValidationResult } from './export-validation';
import { PublicError } from './util';

export const EXPORT_VALIDATION_RULE_LIMITS = Object.freeze({
  rules: 32,
  idLength: 64,
  nameLength: 80,
  maxNodes: 5000,
});

export interface ExportValidationRule {
  id: string;
  name: string;
  enabled: boolean;
  formats: ExportCompatibilityFormat[];
  requireExpected: boolean;
  maxNodes: number;
  rejectLossy: boolean;
  revision: number;
  updatedAt: number;
}

export interface ExportValidationRulesState {
  version: 2;
  revision: number;
  rules: ExportValidationRule[];
}

export type ExportValidationRuleAction = 'create' | 'update' | 'delete' | 'enable' | 'disable';

export interface ExportValidationRuleRead {
  state: ExportValidationRulesState;
  degraded: boolean;
  migrated: boolean;
}

export interface ExportValidationRuleViolation {
  code: 'RULE_DISABLED' | 'RULE_FORMAT_NOT_ALLOWED' | 'RULE_EXPECTED_REQUIRED' | 'RULE_NODE_LIMIT' |
    'RULE_LOSSY_REJECTED';
  count: number;
}

export interface ExportValidationRuleEvaluation {
  version: 1;
  scope: 'export_validation_rule';
  ruleId: string;
  revision: number;
  valid: boolean;
  violations: ExportValidationRuleViolation[];
}

const formats = new Set<ExportCompatibilityFormat>(EXPORT_COMPATIBILITY_FORMATS);
const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const allowedRuleKeys = new Set(['id', 'name', 'enabled', 'formats', 'requireExpected', 'maxNodes', 'rejectLossy', 'revision', 'updatedAt']);
const allowedLegacyRuleKeys = new Set(['id', 'name', 'enabled', 'formats', 'requireExpected', 'maxNodes', 'rejectLossy']);
const allowedStateKeys = new Set(['version', 'revision', 'rules']);
const allowedLegacyStateKeys = new Set(['version', 'rules']);
const allowedActions: Record<ExportValidationRuleAction, Set<string>> = {
  create: new Set(['action', 'id', 'name', 'enabled', 'formats', 'requireExpected', 'maxNodes', 'rejectLossy']),
  update: new Set(['action', 'id', 'expectedRevision', 'name', 'formats', 'requireExpected', 'maxNodes', 'rejectLossy']),
  delete: new Set(['action', 'id', 'expectedRevision']),
  enable: new Set(['action', 'id', 'expectedRevision']),
  disable: new Set(['action', 'id', 'expectedRevision']),
};
const emptyState = (): ExportValidationRulesState => ({ version: 2, revision: 0, rules: [] });
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isInteger = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

function invalid() {
  return new PublicError('导出校验规则请求无效');
}

function onlyKeys(value: Record<string, unknown>, keys: Set<string>) {
  return Object.keys(value).every(key => keys.has(key));
}

function parseFormats(value: unknown): ExportCompatibilityFormat[] | null {
  if (!Array.isArray(value) || !value.length || value.length > EXPORT_COMPATIBILITY_FORMATS.length ||
      value.some(format => typeof format !== 'string' || !formats.has(format as ExportCompatibilityFormat))) return null;
  const selected = value as ExportCompatibilityFormat[];
  return new Set(selected).size === selected.length ? [...selected] : null;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= EXPORT_VALIDATION_RULE_LIMITS.idLength && idPattern.test(value);
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.trim() === value &&
    value.length <= EXPORT_VALIDATION_RULE_LIMITS.nameLength && !/[\u0000-\u001f\u007f]/.test(value);
}

function parseStoredRule(value: unknown, nowMs: number, legacy: boolean): ExportValidationRule | null {
  if (!isRecord(value) || !onlyKeys(value, legacy ? allowedLegacyRuleKeys : allowedRuleKeys) || !validId(value.id) ||
      !validName(value.name) || typeof value.requireExpected !== 'boolean' || typeof value.rejectLossy !== 'boolean' ||
      typeof value.enabled !== 'boolean' && !legacy || !Number.isSafeInteger(value.maxNodes) || Number(value.maxNodes) < 1 ||
      Number(value.maxNodes) > EXPORT_VALIDATION_RULE_LIMITS.maxNodes) return null;
  const selectedFormats = parseFormats(value.formats);
  if (!selectedFormats) return null;
  const revision = value.revision === undefined && legacy ? 1 : value.revision;
  const updatedAt = value.updatedAt === undefined && legacy ? 0 : value.updatedAt;
  if (!isInteger(revision) || revision < 1 || !isInteger(updatedAt) || updatedAt > nowMs) return null;
  return { id: value.id, name: value.name, enabled: value.enabled === undefined ? true : value.enabled as boolean,
    formats: selectedFormats, requireExpected: value.requireExpected, maxNodes: Number(value.maxNodes),
    rejectLossy: value.rejectLossy, revision, updatedAt };
}

function parseRulesState(input: unknown, nowMs: number): ExportValidationRuleRead {
  if (input === null || input === undefined) return { state: emptyState(), degraded: false, migrated: false };
  if (!isRecord(input)) return { state: emptyState(), degraded: true, migrated: false };
  const legacy = input.version === 1;
  if ((!legacy && input.version !== 2) || !onlyKeys(input, legacy ? allowedLegacyStateKeys : allowedStateKeys) ||
      !Array.isArray(input.rules) || input.rules.length > EXPORT_VALIDATION_RULE_LIMITS.rules ||
      !isInteger(legacy ? 0 : input.revision)) return { state: emptyState(), degraded: true, migrated: false };
  const rules: ExportValidationRule[] = [];
  for (const rawRule of input.rules) {
    const rule = parseStoredRule(rawRule, nowMs, legacy);
    if (!rule || rules.some(item => item.id === rule.id)) return { state: emptyState(), degraded: true, migrated: false };
    rules.push(rule);
  }
  const revision = legacy ? Math.max(0, ...rules.map(rule => rule.revision)) : Number(input.revision);
  if (!legacy && rules.some(rule => rule.revision > revision)) return { state: emptyState(), degraded: true, migrated: false };
  return { state: { version: 2, revision, rules }, degraded: false, migrated: legacy };
}

export function readExportValidationRules(input: unknown, nowMs = Date.now()): ExportValidationRuleRead {
  if (!isInteger(nowMs)) return { state: emptyState(), degraded: true, migrated: false };
  return parseRulesState(input, nowMs);
}

export function normalizeExportValidationRules(input: unknown, nowMs = Date.now()): ExportValidationRulesState {
  return readExportValidationRules(input, nowMs).state;
}

function commandRevision(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new PublicError('校验规则版本无效');
  return value;
}

function creationRule(input: Record<string, unknown>, nowMs: number): ExportValidationRule {
  const { id, name, formats: inputFormats, enabled = true, requireExpected, maxNodes, rejectLossy } = input;
  const selectedFormats = parseFormats(inputFormats);
  if (!validId(id) || !validName(name) || !selectedFormats || typeof enabled !== 'boolean' ||
      typeof requireExpected !== 'boolean' || typeof maxNodes !== 'number' || !Number.isSafeInteger(maxNodes) ||
      maxNodes < 1 || maxNodes > EXPORT_VALIDATION_RULE_LIMITS.maxNodes || typeof rejectLossy !== 'boolean') throw invalid();
  return { id, name, enabled, formats: selectedFormats, requireExpected, maxNodes, rejectLossy, revision: 1, updatedAt: nowMs };
}

function updateRule(current: ExportValidationRule, input: Record<string, unknown>, nowMs: number): ExportValidationRule {
  const next = { ...current };
  if (Object.hasOwn(input, 'name')) {
    if (!validName(input.name)) throw invalid();
    next.name = input.name;
  }
  if (Object.hasOwn(input, 'formats')) {
    const selected = parseFormats(input.formats);
    if (!selected) throw invalid();
    next.formats = selected;
  }
  for (const key of ['requireExpected', 'rejectLossy'] as const) {
    if (Object.hasOwn(input, key)) {
      if (typeof input[key] !== 'boolean') throw invalid();
      next[key] = input[key] as boolean;
    }
  }
  if (Object.hasOwn(input, 'maxNodes')) {
    if (typeof input.maxNodes !== 'number' || !Number.isSafeInteger(input.maxNodes) || input.maxNodes < 1 ||
        input.maxNodes > EXPORT_VALIDATION_RULE_LIMITS.maxNodes) throw invalid();
    next.maxNodes = input.maxNodes;
  }
  if (next.name === current.name && next.formats.join(',') === current.formats.join(',') &&
      next.requireExpected === current.requireExpected && next.maxNodes === current.maxNodes && next.rejectLossy === current.rejectLossy) {
    throw new PublicError('校验规则没有任何变更');
  }
  if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('校验规则版本已达上限');
  next.revision++;
  next.updatedAt = nowMs;
  return next;
}

export function updateExportValidationRules(input: unknown, command: unknown, nowMs = Date.now()) {
  const read = readExportValidationRules(input, nowMs);
  if (read.degraded) throw new PublicError('校验规则存储损坏，拒绝写入');
  if (!isRecord(command) || typeof command.action !== 'string' || !Object.hasOwn(allowedActions, command.action)) throw invalid();
  const action = command.action as ExportValidationRuleAction;
  if (!onlyKeys(command, allowedActions[action])) throw invalid();
  const state = read.state;
  if (!isInteger(nowMs) || nowMs > 8_640_000_000_000_000) throw invalid();
  if (action === 'create') {
    const rule = creationRule(command, nowMs);
    if (state.rules.some(item => item.id === rule.id)) throw new PublicError('校验规则编号已存在');
    if (state.rules.length >= EXPORT_VALIDATION_RULE_LIMITS.rules) throw new PublicError('校验规则数量已达上限');
    if (state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('校验规则状态版本已达上限');
    return { state: { version: 2 as const, revision: state.revision + 1, rules: [...state.rules, rule] },
      result: { action, rule } };
  }
  if (!validId(command.id)) throw invalid();
  const current = state.rules.find(rule => rule.id === command.id);
  if (!current) return null;
  if (current.revision !== commandRevision(command.expectedRevision)) throw new PublicError('校验规则版本冲突');
  if (state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('校验规则状态版本已达上限');
  if (action === 'delete') {
    return { state: { version: 2 as const, revision: state.revision + 1,
      rules: state.rules.filter(rule => rule.id !== current.id) }, result: { action, rule: current } };
  }
  let rule: ExportValidationRule;
  if (action === 'enable' || action === 'disable') {
    const enabled = action === 'enable';
    if (current.enabled === enabled) throw new PublicError(`校验规则已经${enabled ? '启用' : '停用'}`);
    if (current.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('校验规则版本已达上限');
    rule = { ...current, enabled, revision: current.revision + 1, updatedAt: nowMs };
  } else {
    if (!Object.keys(command).some(key => ['name', 'formats', 'requireExpected', 'maxNodes', 'rejectLossy'].includes(key))) throw invalid();
    rule = updateRule(current, command, nowMs);
  }
  return { state: { version: 2 as const, revision: state.revision + 1,
    rules: state.rules.map(item => item.id === rule.id ? rule : item) }, result: { action, rule } };
}

export function findExportValidationRule(input: unknown, id: string, nowMs = Date.now()): ExportValidationRule | null {
  if (!validId(id)) return null;
  return readExportValidationRules(input, nowMs).state.rules.find(rule => rule.id === id) ?? null;
}

export function evaluateExportValidationRule(rule: ExportValidationRule, format: ExportCompatibilityFormat,
  result: ExportValidationResult): ExportValidationRuleEvaluation {
  const violations: ExportValidationRuleViolation[] = [];
  const add = (code: ExportValidationRuleViolation['code'], count = 1) => { if (count > 0) violations.push({ code, count }); };
  if (!rule.enabled) add('RULE_DISABLED');
  if (!rule.formats.includes(format)) add('RULE_FORMAT_NOT_ALLOWED');
  if (rule.requireExpected && result.expectedCount === null) add('RULE_EXPECTED_REQUIRED');
  if (result.nodeCount > rule.maxNodes) add('RULE_NODE_LIMIT', result.nodeCount - rule.maxNodes);
  if (rule.rejectLossy && result.compatibility.partial) add('RULE_LOSSY_REJECTED', result.compatibility.partial);
  return { version: 1, scope: 'export_validation_rule', ruleId: rule.id, revision: rule.revision,
    valid: result.valid && violations.length === 0, violations };
}
