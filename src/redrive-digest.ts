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
}

export interface DigestTemplate {
  title: string;
  line: string;
  maxLines: number;
}

const defaultTemplate: DigestTemplate = {
  title: '重投告警 · {subscriptions} 份订阅，触发 {opened} 项，恢复 {recovered} 项',
  line: '[{status}] {id} · {rule} · {through}',
  maxLines: 8,
};

const titleFields = ['subscriptions', 'changes', 'opened', 'recovered', 'deliveredAt'];
const lineFields = ['id', 'status', 'rule', 'code', 'through'];
const placeholder = /\{([a-zA-Z]+)\}/g;

function validPattern(value: unknown, fields: string[], maxLength: number): value is string {
  if (typeof value !== 'string' || value.length > maxLength || !value.trim()) return false;
  const names = new Set<string>();
  for (const [, name] of value.matchAll(placeholder)) {
    if (!fields.includes(name) || names.has(name)) return false;
    names.add(name);
  }
  const literal = value.replace(placeholder, '');
  return names.size > 0 && !/[{}<>\p{C}\p{Zl}\p{Zp}]/u.test(literal);
}

function readTemplate(input: unknown): DigestTemplate | null {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 3) return null;
  const { title, line, maxLines } = input as Partial<DigestTemplate>;
  if (!validPattern(title, titleFields, 80) || !validPattern(line, lineFields, 112) ||
      !line.includes('{id}') || !line.includes('{status}') || !line.includes('{rule}') && !line.includes('{code}') ||
      typeof maxLines !== 'number' || !Number.isSafeInteger(maxLines) || maxLines < 1 || maxLines > 16) return null;
  return { title, line, maxLines };
}

export function normalizeDigestTemplate(input: unknown) {
  return readTemplate(input) ?? { ...defaultTemplate };
}

export function requestedDigestTemplate(input: Record<string, unknown>) {
  const template = input.template === null ? { ...defaultTemplate } : readTemplate(input.template);
  if (Object.keys(input).length !== 2 || !template) throw new PublicError('合并推送模板、占位符或行数无效');
  return template;
}

function format(pattern: string, fields: Record<string, string | number>) {
  return pattern.replace(placeholder, (_match, field: string) => String(fields[field]));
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
  const lines = visible.map(change => format(template.line, {
    id: change.id,
    rule: rules[change.code],
    code: change.code,
    status: change.transition === 'opened' ? '触发' : '恢复',
    through: utcDay(change.scheduledAt - DAY_MS),
  }));
  const omitted = changes.length - visible.length;
  if (omitted) lines.push(`另有 ${omitted} 项变化，详见消息明细`);
  return { title, body: lines.join('\n'), omitted };
}

export function previewRedriveDigest(input: Record<string, unknown>, nowMs = Date.now()) {
  const template = requestedDigestTemplate(input);
  const scheduledAt = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const changes: DigestChange[] = [
    { id: 'daily', code: 'REDRIVE_SUCCESS_LOW', transition: 'opened', scheduledAt },
    { id: 'daily', code: 'REDRIVE_SUCCESS_DROP', transition: 'opened', scheduledAt },
    { id: 'weekly', code: 'REDRIVE_SUCCESS_LOW', transition: 'recovered', scheduledAt },
  ];
  return { template, changes, deliveredAt: nowMs, digest: renderRedriveDigest(template, changes, nowMs) };
}
