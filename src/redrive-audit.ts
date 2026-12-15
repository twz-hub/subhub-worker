import { AUDIT_RETENTION_MS } from './audit-log';
import { previewRedactionRule, type DigestPreviewData, type previewRedriveDigest } from './redrive-digest';
import { mergeBlockers, mergeFields, type planRedriveMerge } from './redrive-subscriptions';
import { PublicError } from './util';

export const redriveAuditKeys = { redaction: 'redrive-redaction-audit', resolutions: 'redrive-merge-resolutions' } as const;
const limit = 64;
type History = keyof typeof redriveAuditKeys;
type Rule = ReturnType<typeof previewRedactionRule>;
type Merge = Awaited<ReturnType<typeof planRedriveMerge>>;
interface Redaction {
  history: 'redaction';
  action: 'preview_template' | 'validate_template';
  outcome: 'previewed' | 'valid' | 'fallback' | 'rejected';
  source: DigestPreviewData['source'] | null;
  rule: Rule | null;
}
interface Resolution {
  history: 'resolutions';
  outcome: 'applied' | 'blocked' | 'stale';
  planVersion: string;
  selected: number;
  fields: typeof mergeFields[number][];
  blockedBy: typeof mergeBlockers[number][];
  applied: Omit<NonNullable<Merge['plan']['resolution']>, 'keepRulesOf'> | null;
}
type Event = Redaction | Resolution;
type Entry = Event & { id: number; at: number };
interface Journal { version: 1; sequence: number; entries: Entry[] }

export function redactionEvent(input: Record<string, unknown>, preview?: ReturnType<typeof previewRedriveDigest>): Redaction {
  const action = input.action === 'validate_template' ? 'validate_template' : 'preview_template';
  let rule: Rule | null = null;
  try { rule = previewRedactionRule(input); }
  catch (error) { if (!(error instanceof PublicError) || preview) throw error; }
  const outcome = !preview ? 'rejected' : action === 'preview_template' ? 'previewed' : preview.valid ? 'valid' : 'fallback';
  return { history: 'redaction', action, outcome, source: preview?.variablePreview.source ?? null, rule };
}

export function resolutionEvent({ plan, next, stale }: Merge): Resolution {
  const fields = mergeFields.filter(field => plan.conflicts.some(conflict => conflict.fields.includes(field)));
  const result = next && plan.resolution;
  return { history: 'resolutions', outcome: stale ? 'stale' : next ? 'applied' : 'blocked',
    planVersion: plan.version, selected: plan.ids.length, fields, blockedBy: plan.blockedBy,
    applied: result && { mergeMinutes: result.mergeMinutes, silencedUntil: result.silencedUntil,
      retainedReports: result.retainedReports, pending: result.pending, nextPushAt: result.nextPushAt,
      deduplicated: result.deduplicated } };
}

function readRedaction(event: Redaction): Redaction | null {
  const { action, source, outcome, rule } = event;
  if (action !== 'preview_template' && action !== 'validate_template') return null;
  if (outcome === 'rejected') {
    if (source !== null) return null;
  } else if (!rule || !source || !['custom', 'inbox', 'pending', 'sample'].includes(source) ||
      (action === 'preview_template' ? outcome !== 'previewed' : outcome !== 'valid' && outcome !== 'fallback')) return null;
  if (rule === null) return { history: 'redaction', action, outcome, source, rule };
  if (!rule || typeof rule.customAlias !== 'boolean' || !Array.isArray(rule.hide)) return null;
  const { level, hide, minimumSamples, customAlias } = rule;
  try {
    const normalized = previewRedactionRule({ redaction: level, ...(level === 'custom' && { redactionRules: {
      hide, ...(minimumSamples && { minimumSamples }), ...(customAlias && { aliasPrefix: 'custom' }) } }) });
    if (normalized.minimumSamples !== minimumSamples || normalized.customAlias !== customAlias ||
        normalized.hide.length !== hide.length || normalized.hide.some((field, index) => field !== hide[index])) return null;
    return { history: 'redaction', action, outcome, source, rule: normalized };
  } catch (error) {
    if (error instanceof PublicError) return null;
    throw error;
  }
}

const bounded = (value: number, max: number) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const validVersion = (value: string) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function allowedList(values: string[], allowed: readonly string[]) {
  return Array.isArray(values) && values.length <= allowed.length && new Set(values).size === values.length &&
    values.every(value => allowed.includes(value));
}

function readResolution(event: Resolution): Resolution | null {
  const { planVersion, selected, fields, blockedBy, outcome, applied } = event;
  if (!validVersion(planVersion) || !bounded(selected, 8) || selected < 2 || !allowedList(fields, mergeFields) ||
      !allowedList(blockedBy, mergeBlockers)) return null;
  const base = { history: 'resolutions' as const, planVersion, selected, fields, blockedBy, outcome };
  if (outcome === 'stale' || outcome === 'blocked' && blockedBy.length) return applied === null ? { ...base, applied } : null;
  if (outcome !== 'applied' || blockedBy.length || !applied) return null;
  const { mergeMinutes, silencedUntil, retainedReports, pending, nextPushAt, deduplicated } = applied;
  if (!bounded(mergeMinutes, 1440) || !bounded(retainedReports, 12) || !bounded(pending, 2) || !bounded(deduplicated, 192) ||
      silencedUntil !== null && !bounded(silencedUntil, Number.MAX_SAFE_INTEGER) ||
      (pending ? nextPushAt === null || !bounded(nextPushAt, Number.MAX_SAFE_INTEGER) : nextPushAt !== null)) return null;
  return { ...base, applied: { mergeMinutes, silencedUntil, retainedReports, pending, nextPushAt, deduplicated } };
}

function readJournal(raw: unknown, history: History, nowMs: number): Journal {
  const stored = raw as Partial<Journal> | undefined;
  const entries: Entry[] = [];
  if (stored?.version !== 1 || !Array.isArray(stored.entries)) return { version: 1, sequence: 0, entries };
  for (const row of stored.entries.slice(-limit)) {
    if (row?.history !== history || !bounded(row.id, Number.MAX_SAFE_INTEGER) || row.id <= (entries.at(-1)?.id ?? 0) ||
        !bounded(row.at, nowMs) || row.at <= nowMs - AUDIT_RETENTION_MS) continue;
    const event = row.history === 'redaction' ? readRedaction(row) : readResolution(row);
    if (event) entries.push({ id: row.id, at: row.at, ...event });
  }
  const sequence = stored.sequence && bounded(stored.sequence, Number.MAX_SAFE_INTEGER) ? stored.sequence : 0;
  return { version: 1, sequence: Math.max(sequence, entries.at(-1)?.id ?? 0), entries };
}

export function appendRedriveAudit(raw: unknown, event: Event, nowMs = Date.now()): Journal {
  const journal = readJournal(raw, event.history, nowMs);
  if (journal.sequence === Number.MAX_SAFE_INTEGER) throw new Error('redrive audit sequence exhausted');
  journal.entries.push({ id: ++journal.sequence, at: nowMs, ...event });
  if (journal.entries.length > limit) journal.entries.shift();
  return journal;
}

export function redriveAuditQuery(params: URLSearchParams) {
  const history = params.get('history'), version = params.get('planVersion'), level = params.get('level');
  const format = params.get('format'), before = params.get('before'), count = params.get('limit');
  if (history !== 'redaction' && history !== 'resolutions' ||
      params.size !== 1 + [version, level, format, before, count].filter(value => value !== null).length ||
      version !== null && (history !== 'resolutions' || !validVersion(version)) ||
      level !== null && (history !== 'redaction' || !['custom', 'strict', 'identifiers', 'evidence', 'none'].includes(level)) ||
      before !== null && (!/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before))) ||
      count !== null && (!/^[1-9]\d?$/.test(count) || Number(count) > limit) || format !== null && format !== 'jsonl') {
    throw new PublicError('重投订阅历史查询参数无效');
  }
  return { history: history as History, version, level, format, before: before ? Number(before) : Infinity,
    count: count ? Number(count) : limit };
}

export function redriveAuditPage(raw: unknown, query: ReturnType<typeof redriveAuditQuery>, nowMs = Date.now()) {
  const { history, version, level, before, count } = query;
  const journal = readJournal(raw, history, nowMs);
  const matches = journal.entries.reverse().filter(entry => entry.id < before &&
    (!version || entry.history === 'resolutions' && entry.planVersion === version) &&
    (!level || entry.history === 'redaction' && entry.rule?.level === level));
  const entries = matches.slice(0, count);
  return { history, retentionMs: AUDIT_RETENTION_MS, limit, entries,
    nextBefore: matches.length > count ? entries.at(-1)!.id : null };
}
