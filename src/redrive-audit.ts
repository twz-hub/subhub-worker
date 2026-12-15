import { AUDIT_RETENTION_MS, auditTimeRange } from './audit-log';
import { utcDay } from './free-policy';
import { previewRedactionRule, type DigestPreviewData, type previewRedriveDigest } from './redrive-digest';
import { mergeBlockers, mergeFields, type planRedriveMerge } from './redrive-subscriptions';
import { PublicError, sha256 } from './util';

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

function invalidQuery() {
  return new PublicError('重投订阅历史查询参数无效');
}

export function redriveAuditQuery(params: URLSearchParams, nowMs = Date.now()) {
  const history = params.get('history'), version = params.get('planVersion'), level = params.get('level');
  const format = params.get('format'), before = params.get('before'), count = params.get('limit');
  const snapshot = params.get('snapshot');
  const field = params.get('field'), blocker = params.get('blocker'), outcome = params.get('outcome'), view = params.get('view');
  if (history !== 'redaction' && history !== 'resolutions') throw invalidQuery();
  const allowed = new Set(['history', 'since', 'until', 'outcome', 'format', 'limit', 'before', 'snapshot',
    ...(history === 'redaction' ? ['level'] : ['planVersion', 'field', 'blocker', 'view'])]);
  params.forEach((_value, key) => { if (!allowed.delete(key)) throw invalidQuery(); });
  const outcomes = history === 'redaction' ? ['previewed', 'valid', 'fallback', 'rejected'] : ['applied', 'blocked', 'stale'];
  if (version !== null && !validVersion(version) ||
      version !== null && history !== 'resolutions' ||
      level !== null && !['custom', 'strict', 'identifiers', 'evidence', 'none'].includes(level) ||
      level !== null && history !== 'redaction' ||
      outcome !== null && !outcomes.includes(outcome) ||
      field !== null && !mergeFields.some(name => name === field) ||
      field !== null && history !== 'resolutions' ||
      blocker !== null && !mergeBlockers.some(name => name === blocker) ||
      blocker !== null && history !== 'resolutions' ||
      snapshot !== null && (!format || !validVersion(snapshot)) ||
      format !== null && format !== 'jsonl' && format !== 'json' && !(history === 'redaction' && format === 'csv') ||
      view !== null && (view !== 'stats' || format !== null || before !== null || count !== null) ||
      before !== null && (!/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before))) ||
      count !== null && (!/^[1-9]\d?$/.test(count) || Number(count) > limit)) {
    throw invalidQuery();
  }
  const range = auditTimeRange(params.get('since'), params.get('until'), nowMs, invalidQuery);
  return { history: history as History, version, level, format, snapshot, outcome, field, blocker, view, ...range,
    before: before ? Number(before) : Infinity,
    count: count ? Number(count) : limit };
}

type AuditQuery = ReturnType<typeof redriveAuditQuery>;

function matchingEntries(raw: unknown, query: AuditQuery, nowMs: number) {
  const { history, version, level, sinceMs, untilMs, outcome, field, blocker } = query;
  const journal = readJournal(raw, history, nowMs);
  return journal.entries.reverse().filter(entry => {
    if (sinceMs !== null && entry.at < sinceMs || untilMs !== null && entry.at > untilMs ||
        outcome && entry.outcome !== outcome) return false;
    if (entry.history === 'redaction') return !level || entry.rule?.level === level;
    return (!version || entry.planVersion === version) && (!field || entry.fields.some(name => name === field)) &&
      (!blocker || entry.blockedBy.some(name => name === blocker));
  });
}

function pageOf(matches: Entry[], { history, before, count }: AuditQuery) {
  const remaining = matches.filter(entry => entry.id < before);
  const entries = remaining.slice(0, count);
  return { history, retentionMs: AUDIT_RETENTION_MS, limit, entries,
    nextBefore: remaining.length > count ? entries.at(-1)!.id : null };
}

export function redriveAuditPage(raw: unknown, query: AuditQuery, nowMs = Date.now()) {
  return pageOf(matchingEntries(raw, query, nowMs), query);
}

function redactionCsv(entries: Entry[]) {
  const rows = [['id', 'at_utc', 'action', 'outcome', 'source', 'level', 'hidden_fields', 'minimum_samples', 'custom_alias']];
  for (const entry of entries) {
    if (entry.history !== 'redaction') throw invalidQuery();
    const { id, at, action, outcome, source, rule } = entry;
    rows.push([String(id), new Date(at).toISOString(), action, outcome, source ?? '', rule?.level ?? '',
      rule?.hide.join('|') ?? '', rule ? String(rule.minimumSamples) : '', rule ? String(rule.customAlias) : '']);
  }
  return rows.map(row => row.map(cell => `"${cell.replaceAll('"', '""')}"`).join(',')).join('\r\n') + '\r\n';
}

function exportFilters(query: AuditQuery) {
  const { sinceMs, untilMs, outcome, level, version, field, blocker } = query;
  return {
    since: sinceMs === null ? null : new Date(sinceMs).toISOString(),
    until: untilMs === null ? null : new Date(untilMs).toISOString(),
    outcome,
    ...(query.history === 'redaction' ? { level } : { planVersion: version, field, blocker }),
  };
}

export async function redriveAuditDownload(raw: unknown, query: AuditQuery, nowMs = Date.now()) {
  const { history, format } = query;
  if (!format) throw invalidQuery();
  const matches = matchingEntries(raw, query, nowMs);
  const filters = exportFilters(query);
  const snapshot = await sha256(JSON.stringify(['redrive-audit-v1', history, filters, matches]));
  if (query.snapshot !== null && query.snapshot !== snapshot) return null;
  const page = pageOf(matches, query);
  const attachment = { filename: `redrive-${history}.${format}`, snapshot, nextBefore: page.nextBefore };
  if (format === 'jsonl') {
    const text = page.entries.map(entry => JSON.stringify(entry) + '\n').join('');
    return { ...attachment, contentType: 'application/x-ndjson', text };
  }
  if (format === 'csv') {
    return { ...attachment, contentType: 'text/csv', text: redactionCsv(page.entries) };
  }
  const text = JSON.stringify({ version: 1, generatedAt: nowMs, filters, snapshot, matched: matches.length, ...page });
  return { ...attachment, contentType: 'application/json', text };
}

type ResolutionEntry = Extract<Entry, { history: 'resolutions' }>;

function countResolutions(entries: ResolutionEntry[]) {
  const counts = { attempts: entries.length, applied: 0, blocked: 0, stale: 0 };
  for (const entry of entries) counts[entry.outcome]++;
  return counts;
}

export function redriveConflictStats(page: ReturnType<typeof redriveAuditPage>) {
  if (page.history !== 'resolutions' || page.nextBefore !== null) throw invalidQuery();
  const entries = page.entries.filter((entry): entry is ResolutionEntry => entry.history === 'resolutions');
  const days = new Map<string, ResolutionEntry[]>(), plans = new Map<string, ResolutionEntry[]>();
  for (const entry of entries) {
    const day = utcDay(entry.at);
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push(entry);
    if (!plans.has(entry.planVersion)) plans.set(entry.planVersion, []);
    plans.get(entry.planVersion)!.push(entry);
  }
  const byField = mergeFields.flatMap(field => {
    const matching = entries.filter(entry => entry.fields.includes(field));
    return matching.length ? [{ field, ...countResolutions(matching) }] : [];
  });
  const byBlocker = mergeBlockers.flatMap(blocker => {
    const matching = entries.filter(entry => entry.blockedBy.includes(blocker));
    return matching.length ? [{ blocker, ...countResolutions(matching) }] : [];
  });
  return {
    history: page.history, retentionMs: page.retentionMs, limit: page.limit,
    ...countResolutions(entries), distinctPlans: plans.size, repeatAttempts: entries.length - plans.size,
    withFieldConflicts: entries.filter(entry => entry.fields.length > 0).length, byField, byBlocker,
    byUtcDay: [...days.keys()].sort().map(day => ({ day, ...countResolutions(days.get(day)!) })),
    byPlan: [...plans].map(([planVersion, matches]) => ({ planVersion, ...countResolutions(matches),
      latestId: matches[0].id, latestOutcome: matches[0].outcome })),
  };
}
