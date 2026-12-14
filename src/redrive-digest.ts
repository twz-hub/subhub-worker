import { DAY_MS, utcDay } from './free-policy';
import { PublicError } from './util';

const rules = {
  REDRIVE_SUCCESS_LOW: '成功率过低',
  REDRIVE_SUCCESS_DROP: '成功率环比下降',
};

export interface DigestChange {
  id: string;
  code: keyof typeof rules;
  transition: 'opened' | 'recovered';
  scheduledAt: number;
  evidence?: { samples: number; successes: number; deltaPercentagePoints: number | null };
}

export interface DigestTemplate {
  title: string;
  line: string;
  maxLines: number;
  missing?: string;
}

const defaultTemplate: DigestTemplate = {
  title: '重投告警 · {subscriptions} 份订阅，触发 {opened} 项，恢复 {recovered} 项',
  line: '[{status}] {id} · {rule} · {through}',
  maxLines: 8,
};

const variables = {
  title: ['subscriptions', 'changes', 'opened', 'recovered', 'deliveredAt'],
  line: ['id', 'status', 'rule', 'code', 'through', 'samples', 'successRate', 'delta'],
};
const limits = { title: 80, line: 112, missing: 16 };
const placeholder = /\{([a-zA-Z]+)\}/g;
const forbidden = /[<>\p{C}\p{Zl}\p{Zp}]/u;

interface TemplateIssue {
  field: 'template' | keyof DigestTemplate;
  code: 'invalid_shape' | 'invalid_length' | 'unsafe_literal' | 'invalid_integer' | 'malformed_variable' |
    'wrong_scope' | 'unknown_variable' | 'duplicate_variable' | 'required_variable';
  offset?: number;
  expected?: string[];
}

function inspectPattern(field: keyof typeof limits, value: unknown, issues: TemplateIssue[]): value is string {
  if (typeof value !== 'string' || value.length > limits[field] || !value.trim()) {
    issues.push({ field, code: 'invalid_length' });
    return false;
  }
  const unsafe = value.search(forbidden);
  if (unsafe !== -1) {
    issues.push({ field, code: 'unsafe_literal', offset: unsafe });
    return false;
  }
  const before = issues.length;
  const names = new Set<string>();
  for (const match of value.matchAll(/\{([a-zA-Z]+)\}|[{}]/g)) {
    const name = match[1], offset = match.index;
    if (!name || field === 'missing') {
      issues.push({ field, code: 'malformed_variable', offset });
      break;
    }
    if (!variables[field].includes(name)) {
      const other = field === 'title' ? 'line' : 'title';
      issues.push({ field, code: variables[other].includes(name) ? 'wrong_scope' : 'unknown_variable', offset });
    } else if (names.has(name)) {
      issues.push({ field, code: 'duplicate_variable', offset });
    } else names.add(name);
  }
  const requireOne = (expected: string[]) => {
    if (!expected.some(name => names.has(name))) issues.push({ field, code: 'required_variable', expected });
  };
  if (field === 'title') requireOne(variables.title);
  if (field === 'line') {
    requireOne(['id']);
    requireOne(['status']);
    requireOne(['rule', 'code']);
  }
  return issues.length === before;
}

function inspectTemplate(input: unknown) {
  const issues: TemplateIssue[] = [];
  const template = { ...defaultTemplate };
  if (input === null) return { template, issues };
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => key !== 'maxLines' && !Object.hasOwn(limits, key))) {
    issues.push({ field: 'template', code: 'invalid_shape' });
    return { template, issues };
  }
  const fields = input as Partial<DigestTemplate>;
  for (const key of ['title', 'line', 'missing'] as const) {
    if (key === 'missing' && !Object.hasOwn(fields, key)) continue;
    const value = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (inspectPattern(key, value, issues)) template[key] = value;
  }
  const { maxLines } = fields;
  if (Object.hasOwn(fields, 'maxLines') && typeof maxLines === 'number' && Number.isSafeInteger(maxLines) && maxLines >= 1 && maxLines <= 16) {
    template.maxLines = maxLines;
  } else issues.push({ field: 'maxLines', code: 'invalid_integer' });
  return { template, issues };
}

export function normalizeDigestTemplate(input: unknown) {
  const { template, issues } = inspectTemplate(input);
  return issues.length ? { ...defaultTemplate } : template;
}

function inspectRequest(input: Record<string, unknown>) {
  if (Object.keys(input).length !== 2 || !Object.hasOwn(input, 'template') || !Object.hasOwn(input, 'action')) {
    throw new PublicError('合并推送模板请求无效');
  }
  return inspectTemplate(input.template);
}

export function requestedDigestTemplate(input: Record<string, unknown>) {
  const { template, issues } = inspectRequest(input);
  if (issues.length) throw new PublicError(`合并推送模板无效 (${issues[0].field} ${issues[0].code})`);
  return template;
}

export function usesDigestEvidence(template: DigestTemplate) {
  return /\{(?:samples|successRate|delta)\}/.test(template.line);
}

function format(pattern: string, fields: Record<string, string | number | null>, missing = '暂无数据', skipped?: string[]) {
  return pattern.replace(placeholder, (_match, field: string) => {
    if (Object.hasOwn(fields, field) && fields[field] != null) return String(fields[field]);
    skipped?.push(field);
    return missing;
  });
}

export function renderRedriveDigest(template: DigestTemplate, changes: DigestChange[], deliveredAt: number) {
  const opened = changes.filter(change => change.transition === 'opened');
  const recovered = changes.filter(change => change.transition === 'recovered');
  const title = format(template.title, {
    subscriptions: new Set(changes.map(change => change.id)).size,
    changes: changes.length,
    opened: opened.length,
    recovered: recovered.length,
    deliveredAt: new Date(deliveredAt).toISOString(),
  });
  const visible = [...opened, ...recovered].slice(0, template.maxLines);
  const fallbacks: { line: number; variables: string[] }[] = [];
  const lines = visible.map((change, index) => {
    const skipped: string[] = [];
    const evidence = change.evidence;
    const delta = evidence?.deltaPercentagePoints;
    const text = format(template.line, {
      id: change.id,
      rule: rules[change.code],
      code: change.code,
      status: change.transition === 'opened' ? '触发' : '恢复',
      through: utcDay(change.scheduledAt - DAY_MS),
      samples: evidence?.samples ?? null,
      successRate: evidence?.samples ? `${Math.round(evidence.successes * 10_000 / evidence.samples) / 100}%` : null,
      delta: delta == null ? null : `${delta > 0 ? '+' : ''}${delta} 个百分点`,
    }, template.missing, skipped);
    if (skipped.length) fallbacks.push({ line: index + 1, variables: skipped });
    return text;
  });
  const omitted = changes.length - visible.length;
  if (omitted) lines.push(`另有 ${omitted} 项变化，详见消息明细`);
  return { title, body: lines.join('\n'), omitted, ...(fallbacks.length ? { fallbacks } : {}) };
}

export function previewRedriveDigest(input: Record<string, unknown>, nowMs = Date.now()) {
  const validation = input.action === 'validate_template' ? inspectRequest(input) : null;
  const template = validation?.template ?? requestedDigestTemplate(input);
  const scheduledAt = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const changes: DigestChange[] = [
    { id: 'daily', code: 'REDRIVE_SUCCESS_LOW', transition: 'opened', scheduledAt },
    { id: 'daily', code: 'REDRIVE_SUCCESS_DROP', transition: 'opened', scheduledAt },
    { id: 'weekly', code: 'REDRIVE_SUCCESS_LOW', transition: 'recovered', scheduledAt },
  ];
  if (usesDigestEvidence(template)) {
    changes[0].evidence = changes[1].evidence = { samples: 10, successes: 4, deltaPercentagePoints: -30 };
    changes[2].evidence = { samples: 3, successes: 3, deltaPercentagePoints: null };
  }
  return { template, changes, deliveredAt: nowMs, digest: renderRedriveDigest(template, changes, nowMs),
    ...(validation && { valid: !validation.issues.length, issues: validation.issues, allowedVariables: variables }) };
}
