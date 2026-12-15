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

export interface DigestPreviewData {
  source: 'sample' | 'custom' | 'inbox' | 'pending';
  deliveredAt: number;
  changes: DigestChange[];
}

const evidenceFields = ['samples', 'successRate', 'delta'] as const;
const redactable = ['id', 'deliveredAt', 'through', ...evidenceFields] as const;
type PreviewField = typeof redactable[number];
interface PreviewMask {
  level: 'none' | 'identifiers' | 'evidence' | 'strict' | 'custom';
  hide: Set<PreviewField>;
  aliasPrefix: string;
  minimumSamples: number;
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

function inspectRequest(input: Record<string, unknown>, preview = false) {
  const allowed = preview ? ['action', 'template', 'previewData', 'redaction', 'redactionRules'] : ['action', 'template'];
  if (!Object.hasOwn(input, 'template') || !Object.hasOwn(input, 'action') || Object.keys(input).some(key => !allowed.includes(key))) {
    throw new PublicError('合并推送模板请求无效');
  }
  return inspectTemplate(input.template);
}

export function requestedDigestTemplate(input: Record<string, unknown>, preview = false) {
  const { template, issues } = inspectRequest(input, preview);
  if (issues.length) throw new PublicError(`合并推送模板无效 (${issues[0].field} ${issues[0].code})`);
  return template;
}

export function usesDigestEvidence(template: DigestTemplate) {
  return /\{(?:samples|successRate|delta)\}/.test(template.line);
}

function requestedPreviewRedaction(input: Record<string, unknown>): PreviewMask {
  const level = Object.hasOwn(input, 'redaction') ? input.redaction : 'strict';
  if (level === 'custom') {
    const rules = input.redactionRules;
    if (!rules || typeof rules !== 'object' || Array.isArray(rules) ||
        Object.keys(rules).some(key => !['hide', 'minimumSamples', 'aliasPrefix'].includes(key))) {
      throw new PublicError('摘要预览需要有效的自定义脱敏规则');
    }
    const { hide, minimumSamples, aliasPrefix } = rules as Record<string, unknown>;
    if (!Array.isArray(hide) || hide.length > redactable.length || !hide.every(field => redactable.includes(field)) ||
        new Set(hide).size !== hide.length || !hide.length && minimumSamples === undefined) {
      throw new PublicError('摘要预览脱敏字段无效或重复');
    }
    if (minimumSamples !== undefined && (typeof minimumSamples !== 'number' || !Number.isInteger(minimumSamples) ||
        minimumSamples < 1 || minimumSamples > 1000)) throw new PublicError('脱敏样本门槛应为 1–1000 的整数');
    if (aliasPrefix !== undefined && (!hide.includes('id') || typeof aliasPrefix !== 'string' ||
        !/^[\p{L}\p{N}_-]{1,12}$/u.test(aliasPrefix))) throw new PublicError('脱敏订阅别名前缀无效');
    return { level, hide: new Set(hide), aliasPrefix: aliasPrefix ?? '订阅', minimumSamples: minimumSamples ?? 0 };
  }
  if (Object.hasOwn(input, 'redactionRules')) throw new PublicError('仅自定义脱敏等级可指定规则');
  if (level !== 'none' && level !== 'identifiers' && level !== 'evidence' && level !== 'strict') {
    throw new PublicError('摘要预览脱敏等级无效');
  }
  const hide = new Set<PreviewField>(level === 'evidence' || level === 'strict' ? evidenceFields : []);
  if (level === 'identifiers' || level === 'strict') hide.add('id');
  return { level, hide, aliasPrefix: '订阅', minimumSamples: 0 };
}

export function previewRedactionRule(input: Record<string, unknown>) {
  const mask = requestedPreviewRedaction(input);
  return { level: mask.level, hide: redactable.filter(field => mask.hide.has(field)),
    minimumSamples: mask.minimumSamples, customAlias: mask.aliasPrefix !== '订阅' };
}

function redactPreviewChanges(changes: DigestChange[], mask: PreviewMask): DigestChange[] {
  const aliases = new Map<string, string>();
  return changes.map(({ id, code, transition, scheduledAt, evidence }) => {
    let displayId = id;
    if (mask.hide.has('id')) {
      displayId = aliases.get(id) ?? `${mask.aliasPrefix}-${aliases.size + 1}`;
      aliases.set(id, displayId);
    }
    const change: DigestChange = { id: displayId, code, transition, scheduledAt };
    if (evidence && evidence.samples >= mask.minimumSamples) {
      const { samples, successes, deltaPercentagePoints } = evidence;
      change.evidence = { samples, successes, deltaPercentagePoints };
    }
    return change;
  });
}

function format(pattern: string, fields: Record<string, string | number | null>, missing = '暂无数据', skipped?: string[]) {
  return pattern.replace(placeholder, (_match, field: string) => {
    if (Object.hasOwn(fields, field) && fields[field] != null) return String(fields[field]);
    skipped?.push(field);
    return missing;
  });
}

function digestBindings(changes: DigestChange[], deliveredAt: number, maxLines: number, hidden?: Set<PreviewField>) {
  const order = changes.map((change, changeIndex) => ({ change, changeIndex }));
  const opened = order.filter(row => row.change.transition === 'opened');
  const recovered = order.filter(row => row.change.transition === 'recovered');
  const title = {
    subscriptions: new Set(changes.map(change => change.id)).size,
    changes: changes.length,
    opened: opened.length,
    recovered: recovered.length,
    deliveredAt: hidden?.has('deliveredAt') ? null : new Date(deliveredAt).toISOString(),
  };
  const lines = [...opened, ...recovered].map(({ change, changeIndex }, position) => {
    const evidence = change.evidence;
    const delta = evidence?.deltaPercentagePoints;
    const values = {
      id: change.id,
      rule: rules[change.code],
      code: change.code,
      status: change.transition === 'opened' ? '触发' : '恢复',
      through: hidden?.has('through') ? null : utcDay(change.scheduledAt - DAY_MS),
      samples: hidden?.has('samples') ? null : evidence?.samples ?? null,
      successRate: evidence?.samples && !hidden?.has('successRate') ? `${Math.round(evidence.successes * 10_000 / evidence.samples) / 100}%` : null,
      delta: delta == null || hidden?.has('delta') ? null : `${delta > 0 ? '+' : ''}${delta} 个百分点`,
    };
    return { changeIndex, line: position < maxLines ? position + 1 : null, values };
  });
  return { title, lines };
}

function renderBindings(template: DigestTemplate, bindings: ReturnType<typeof digestBindings>) {
  const title = format(template.title, bindings.title, template.missing);
  const fallbacks: { line: number; variables: string[] }[] = [];
  const lines: string[] = [];
  for (const { line, values } of bindings.lines) {
    if (line === null) break;
    const skipped: string[] = [];
    lines.push(format(template.line, values, template.missing, skipped));
    if (skipped.length) fallbacks.push({ line, variables: skipped });
  }
  const omitted = bindings.lines.length - lines.length;
  if (omitted) lines.push(`另有 ${omitted} 项变化，详见消息明细`);
  return { title, body: lines.join('\n'), omitted, ...(fallbacks.length ? { fallbacks } : {}) };
}

export function renderRedriveDigest(template: DigestTemplate, changes: DigestChange[], deliveredAt: number) {
  return renderBindings(template, digestBindings(changes, deliveredAt, template.maxLines));
}

function sampleDigestData(nowMs: number): DigestPreviewData {
  const scheduledAt = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const changes: DigestChange[] = [
    { id: 'daily', code: 'REDRIVE_SUCCESS_LOW', transition: 'opened', scheduledAt },
    { id: 'daily', code: 'REDRIVE_SUCCESS_DROP', transition: 'opened', scheduledAt },
    { id: 'weekly', code: 'REDRIVE_SUCCESS_LOW', transition: 'recovered', scheduledAt },
  ];
  changes[0].evidence = changes[1].evidence = { samples: 10, successes: 4, deltaPercentagePoints: -30 };
  changes[2].evidence = { samples: 3, successes: 3, deltaPercentagePoints: null };
  return { source: 'sample', deliveredAt: nowMs, changes };
}

export function previewRedriveDigest(input: Record<string, unknown>, nowMs = Date.now(),
  readData?: (data: unknown, nowMs: number) => DigestPreviewData) {
  const validation = input.action === 'validate_template' ? inspectRequest(input, true) : null;
  const template = validation?.template ?? requestedDigestTemplate(input, true);
  const mask = requestedPreviewRedaction(input);
  const frame = Object.hasOwn(input, 'previewData') ? readData?.(input.previewData, nowMs) : sampleDigestData(nowMs);
  if (!frame) throw new PublicError('摘要预览数据不可用');
  const { source } = frame;
  const changes = redactPreviewChanges(frame.changes, mask);
  const bindings = digestBindings(changes, frame.deliveredAt, template.maxLines, mask.hide);
  const deliveredAt = mask.hide.has('deliveredAt') ? null : frame.deliveredAt;
  const includeEvidence = !evidenceFields.some(field => mask.hide.has(field)) && (source !== 'sample' || usesDigestEvidence(template));
  const visibleChanges = changes.map(({ scheduledAt, evidence, ...change }) => ({ ...change,
    scheduledAt: mask.hide.has('through') ? null : scheduledAt, ...(includeEvidence && evidence && { evidence }) }));
  return { template, redaction: mask.level, changes: visibleChanges, deliveredAt, digest: renderBindings(template, bindings), variablePreview: { source, ...bindings },
    ...(validation && { valid: !validation.issues.length, issues: validation.issues, allowedVariables: variables }) };
}
