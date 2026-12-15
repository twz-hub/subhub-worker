import { DAY_MS, utcDay } from './free-policy';
import { redriveReport, type RedriveHistory } from './redrive-history';
import { normalizeDigestTemplate, renderRedriveDigest, requestedDigestTemplate, usesDigestEvidence,
  type DigestChange, type DigestPreviewData, type DigestTemplate } from './redrive-digest';
import { compareRedriveRates, SOURCE_REDRIVE_MIN_SAMPLES } from './sync-observations';
import { PublicError, sha256 } from './util';

const LIMIT = 8;
const REPORT_LIMIT = 12;
const INBOX_LIMIT = 12;
const MAX_SILENCE_MINUTES = 7 * 1440;
const LOW = 'REDRIVE_SUCCESS_LOW';
const DROP = 'REDRIVE_SUCCESS_DROP';
type AlertCode = DigestChange['code'];
type AlertChange = Omit<DigestChange, 'id' | 'evidence'>;
interface PendingChange extends AlertChange { queuedAt: number }
interface AlertPush { deliveredAt: number; changes: DigestChange[]; template: DigestTemplate }
interface Policy {
  id: string;
  cadence: 'daily' | 'weekly';
  sourceId: string | null;
  minimumSamples: number;
  minSuccessPercent: number;
  dropPercentagePoints: number | null;
  mergeMinutes: number;
}
type Counts = { samples: number; successes: number } | null;
interface Delivery {
  scheduledAt: number;
  generatedAt: number;
  current: Counts;
  previous: Counts;
  wasActive: AlertCode[];
}
interface Subscription extends Policy {
  nextAt: number;
  reports: Delivery[];
  silencedUntil: number | null;
  pending: PendingChange[];
}
export interface RedriveSubscriptions { version: 1; subscriptions: Subscription[]; inbox: AlertPush[]; template: DigestTemplate }

const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][\w-]{0,31}$/.test(value);
const integer = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
const periodDays = (policy: Policy) => policy.cadence === 'daily' ? 1 : 7;
const dayStart = (nowMs: number) => Math.floor(nowMs / DAY_MS) * DAY_MS;
const oldestReport = (nowMs: number) => dayStart(nowMs) - 29 * DAY_MS;

function nextDelivery(policy: Policy, nowMs: number) {
  const days = policy.cadence === 'daily' ? 1 : 7 - (new Date(nowMs).getUTCDay() + 6) % 7;
  return dayStart(nowMs) + days * DAY_MS;
}

function readPolicy(input: Partial<Policy>): Policy | null {
  const { id, cadence, sourceId = null, minimumSamples = SOURCE_REDRIVE_MIN_SAMPLES, minSuccessPercent,
    dropPercentagePoints = null, mergeMinutes = 0 } = input;
  if (!validId(id) || cadence !== 'daily' && cadence !== 'weekly' ||
      sourceId !== null && (typeof sourceId !== 'string' || !/^[\w-]{1,128}$/.test(sourceId)) ||
      !integer(minimumSamples, 1, 1000) || !integer(minSuccessPercent, 1, 100) || !integer(mergeMinutes, 0, 1440) ||
      dropPercentagePoints !== null && !integer(dropPercentagePoints, 1, 100)) return null;
  return { id, cadence, sourceId, minimumSamples, minSuccessPercent, dropPercentagePoints, mergeMinutes };
}

function counts(input: unknown, strict = false): Counts {
  if (!input || typeof input !== 'object' || Array.isArray(input) || strict && Object.keys(input).length !== 2) return null;
  const { samples, successes } = input as Record<string, unknown>;
  return integer(samples, 0, 30_000_000) && integer(successes, 0, samples) ? { samples, successes } : null;
}

function readChange(raw: AlertChange, policy: Policy, earliest: number, latest: number): AlertChange | null {
  if (!raw || raw.code !== LOW && !(raw.code === DROP && policy.dropPercentagePoints !== null) ||
      raw.transition !== 'opened' && raw.transition !== 'recovered' || !integer(raw.scheduledAt, earliest, latest) ||
      nextDelivery(policy, raw.scheduledAt - 1) !== raw.scheduledAt) return null;
  return { code: raw.code, transition: raw.transition, scheduledAt: raw.scheduledAt };
}

function readPending(row: Subscription, policy: Policy, reports: Delivery[], nowMs: number) {
  const pending: PendingChange[] = [];
  const last = reports.at(-1);
  if (!last || !Array.isArray(row.pending)) return pending;
  const active = evaluate(policy, last).activeAlerts;
  for (const raw of row.pending.slice(0, 2)) {
    const change = readChange(raw, policy, oldestReport(nowMs), last.scheduledAt);
    if (!change || !integer(raw.queuedAt, change.scheduledAt, nowMs) || pending.some(item => item.code === change.code) ||
        active.includes(change.code) !== (change.transition === 'opened')) continue;
    const origin = reports.find(record => record.scheduledAt === change.scheduledAt);
    if (origin && (raw.queuedAt !== origin.generatedAt || !evaluate(policy, origin).events.some(event =>
      event.code === change.code && event.transition === change.transition))) continue;
    if (!origin && change.scheduledAt >= reports[0].scheduledAt) continue;
    pending.push({ ...change, queuedAt: raw.queuedAt });
  }
  return pending;
}

function reportEvidence(subscription: Subscription, change: AlertChange) {
  const report = subscription.reports.find(item => item.scheduledAt === change.scheduledAt);
  if (!report?.current) return;
  const result = evaluate(subscription, report);
  if (!result.events.some(event => event.code === change.code && event.transition === change.transition)) return;
  return { ...report.current, deltaPercentagePoints: result.deltaPercentagePoints };
}

function storedEvidence(input: DigestChange['evidence']) {
  const current = counts(input ?? null);
  if (!input || !current || !current.samples) return;
  const delta = input.deltaPercentagePoints;
  const comparable = delta !== null && Number.isFinite(delta) && Math.abs(delta) <= 100 &&
    current.samples >= SOURCE_REDRIVE_MIN_SAMPLES && Math.round(delta * 100) / 100 === delta;
  return { ...current, deltaPercentagePoints: comparable ? delta : null };
}

function readInbox(input: AlertPush[] | undefined, subscriptions: Subscription[], nowMs: number) {
  const inbox: AlertPush[] = [];
  if (!Array.isArray(input)) return inbox;
  const seen = new Set<string>();
  for (const push of input.slice(-INBOX_LIMIT)) {
    if (!push || !integer(push.deliveredAt, oldestReport(nowMs), nowMs) || !Array.isArray(push.changes)) continue;
    const changes: AlertPush['changes'] = [];
    const template = normalizeDigestTemplate(push.template);
    const withEvidence = usesDigestEvidence(template);
    for (const raw of push.changes.slice(0, LIMIT * 2)) {
      const policy = subscriptions.find(item => item.id === raw?.id);
      if (!policy) continue;
      const change = readChange(raw, policy, oldestReport(nowMs), Math.min(policy.nextAt - 1, push.deliveredAt));
      if (!change) continue;
      const key = `${policy.id}:${change.code}:${change.scheduledAt}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const evidence = withEvidence ? storedEvidence(raw.evidence) : undefined;
      changes.push({ id: policy.id, ...change, ...(evidence && { evidence }) });
    }
    if (changes.length) inbox.push({ deliveredAt: push.deliveredAt, changes, template });
  }
  return inbox;
}

export function normalizeRedriveSubscriptions(input: unknown, nowMs = Date.now()): RedriveSubscriptions {
  const raw = input as Partial<RedriveSubscriptions> | undefined;
  const subscriptions: Subscription[] = [];
  if (raw?.version === 1 && Array.isArray(raw.subscriptions)) for (const row of raw.subscriptions.slice(0, LIMIT)) {
    const policy = row && readPolicy(row);
    if (!policy || subscriptions.some(item => item.id === policy.id) || !integer(row.nextAt, DAY_MS, nextDelivery(policy, nowMs)) ||
        nextDelivery(policy, row.nextAt - 1) !== row.nextAt || !Array.isArray(row.reports)) continue;
    const reports: Delivery[] = [];
    for (const record of row.reports.slice(-REPORT_LIMIT)) {
      if (!record || !integer(record.scheduledAt, Math.max(oldestReport(nowMs), (reports.at(-1)?.scheduledAt ?? 0) + 1), row.nextAt - 1) ||
          nextDelivery(policy, record.scheduledAt - 1) !== record.scheduledAt || !integer(record.generatedAt, record.scheduledAt, nowMs) ||
          !Array.isArray(record.wasActive)) continue;
      const wasActive = ([LOW, DROP] as AlertCode[]).filter(code => record.wasActive.includes(code) && (code === LOW || policy.dropPercentagePoints !== null));
      reports.push({ scheduledAt: record.scheduledAt, generatedAt: record.generatedAt,
        current: counts(record.current), previous: counts(record.previous), wasActive });
    }
    const silencedUntil = integer(row.silencedUntil, nowMs + 1, nowMs + MAX_SILENCE_MINUTES * 60_000) ? row.silencedUntil : null;
    subscriptions.push({ ...policy, nextAt: row.nextAt, reports, silencedUntil, pending: readPending(row, policy, reports, nowMs) });
  }
  const inbox = readInbox(raw?.inbox, subscriptions, nowMs);
  for (const item of subscriptions) {
    item.pending = item.pending.filter(change => !inbox.some(push => push.changes.some(sent =>
      sent.id === item.id && sent.code === change.code && sent.scheduledAt >= change.scheduledAt)));
  }
  return { version: 1, subscriptions, inbox, template: normalizeDigestTemplate(raw?.version === 1 ? raw.template : null) };
}

export function removeRedriveSubscriptions(state: RedriveSubscriptions, remove: (item: Policy) => boolean, nowMs = Date.now()) {
  const subscriptions = state.subscriptions.filter(item => !remove(item));
  if (subscriptions.length === state.subscriptions.length) return state;
  return { ...state, subscriptions, inbox: readInbox(state.inbox, subscriptions, nowMs) };
}

function mergeSelection(state: RedriveSubscriptions, input: Record<string, unknown>, nowMs: number) {
  const { keep, ids } = input;
  const resolve = input.action === 'resolve_merge';
  if (resolve && (input.confirmed !== true || typeof input.expectedVersion !== 'string' || !/^[a-f0-9]{64}$/.test(input.expectedVersion))) {
    throw new PublicError('解决合并冲突需要预览版本和显式确认');
  }
  if (Object.keys(input).length !== (resolve ? 5 : 3) || !validId(keep) || !Array.isArray(ids) || ids.length < 2 ||
      ids.length > LIMIT || !ids.every(validId) || new Set(ids).size !== ids.length || !ids.includes(keep)) {
    throw new PublicError('重投报告订阅合并参数无效');
  }
  const current = normalizeRedriveSubscriptions(state, nowMs);
  const selected = current.subscriptions.filter(item => ids.includes(item.id));
  if (!resolve && selected.length !== ids.length) throw new PublicError('重投报告订阅合并包含不存在的订阅');
  return { current, selected, keep, ids };
}

const changeKey = (change: AlertChange) => `${change.code}:${change.scheduledAt}`;

function remapSubscriptions(current: RedriveSubscriptions, replacement: Subscription, ids: string[], nowMs: number) {
  const keep = replacement.id;
  const removed = new Set(ids.filter(id => id !== keep));
  const subscriptions = current.subscriptions.filter(item => !removed.has(item.id)).map(item => item.id === keep ? replacement : item);
  const retained = new Set(current.inbox.flatMap(push => push.changes.filter(change => change.id === keep).map(changeKey)));
  const remapped = current.inbox.map(push => ({ ...push, changes: push.changes.map(change =>
    removed.has(change.id) && !retained.has(changeKey(change)) ? { ...change, id: keep } : change) }));
  return { ...current, subscriptions, inbox: readInbox(remapped, subscriptions, nowMs) };
}

function mergeSubscriptions(state: RedriveSubscriptions, input: Record<string, unknown>, nowMs: number) {
  const { current, selected, keep, ids } = mergeSelection(state, input, nowMs);
  const comparable = ({ id: _id, ...rest }: Subscription) => JSON.stringify(rest);
  if (new Set(selected.map(comparable)).size !== 1) {
    throw new PublicError('只有策略、进度、静默及待发状态完全相同的订阅才能合并，请先预览冲突');
  }
  return remapSubscriptions(current, selected.find(item => item.id === keep)!, ids, nowMs);
}

export const mergeFields = ['sourceId', 'cadence', 'minimumSamples', 'minSuccessPercent', 'dropPercentagePoints',
  'mergeMinutes', 'nextAt', 'silencedUntil', 'reports', 'pending'] as const;
export const mergeBlockers = ['selection_changed', 'scope_mismatch', 'schedule_mismatch', 'policy_history',
  'report_mismatch', 'pending_mismatch', 'inbox_mismatch'] as const;
type MergeBlocker = typeof mergeBlockers[number];

function reconcilePending(selected: Subscription[], inbox: DigestChange[], blockers: Set<MergeBlocker>) {
  const delivered = new Map<string, DigestChange>();
  for (const sent of inbox) {
    const key = changeKey(sent), earlier = delivered.get(key);
    if (earlier && (earlier.transition !== sent.transition || earlier.evidence && sent.evidence &&
        JSON.stringify(earlier.evidence) !== JSON.stringify(sent.evidence))) blockers.add('inbox_mismatch');
    if (!earlier || sent.evidence) delivered.set(key, sent);
  }
  const pending = new Map<AlertCode, PendingChange>();
  for (const change of selected.flatMap(item => item.pending)) {
    const sent = delivered.get(changeKey(change));
    if (sent?.transition === change.transition) continue;
    const earlier = pending.get(change.code);
    if (sent || inbox.some(item => item.code === change.code && item.scheduledAt > change.scheduledAt) ||
        earlier && JSON.stringify(earlier) !== JSON.stringify(change)) blockers.add('pending_mismatch');
    pending.set(change.code, change);
  }
  return [...pending.values()];
}

function compatibleRuleHistory(item: Subscription, target: Policy, inbox: DigestChange[]) {
  const notifications = [...item.pending, ...inbox.filter(sent => sent.id === item.id)];
  if (item.reports[0]?.wasActive.length) return false;
  const sameAlerts = (left: AlertCode[], right: AlertCode[]) =>
    left.length === right.length && left.every(code => right.includes(code));
  const verified = new Set<string>();
  let active: AlertCode[] = [];
  for (const delivery of item.reports) {
    if (!sameAlerts(delivery.wasActive, active)) return false;
    const before = evaluate(item, delivery);
    const after = evaluate(target, { ...delivery, wasActive: active });
    if (!sameAlerts(before.activeAlerts, after.activeAlerts) || !sameAlerts(before.insufficient, after.insufficient) ||
        JSON.stringify(before.events) !== JSON.stringify(after.events)) return false;
    active = after.activeAlerts;
    for (const event of after.events) {
      verified.add(`${delivery.scheduledAt}:${event.code}:${event.transition}`);
    }
  }
  return notifications.every(change => verified.has(`${change.scheduledAt}:${change.code}:${change.transition}`));
}

function validateMergedHistory(candidate: RedriveSubscriptions, merged: Subscription, inbox: DigestChange[], nowMs: number,
  blockers: Set<MergeBlocker>) {
  const restored = normalizeRedriveSubscriptions(candidate, nowMs);
  const projected = restored.subscriptions.find(item => item.id === merged.id);
  if (!projected || JSON.stringify(merged.reports) !== JSON.stringify(projected.reports)) blockers.add('report_mismatch');
  if (!projected || JSON.stringify(merged.pending) !== JSON.stringify(projected.pending)) blockers.add('pending_mismatch');
  const unique = new Set(inbox.map(changeKey));
  for (const push of restored.inbox) {
    for (const change of push.changes) {
      if (change.id === merged.id && !unique.delete(changeKey(change))) blockers.add('inbox_mismatch');
    }
  }
  if (unique.size) blockers.add('inbox_mismatch');
  for (const change of inbox) {
    const record = merged.reports.find(item => item.scheduledAt === change.scheduledAt);
    if (!record) continue;
    const evaluation = evaluate(merged, record);
    if (!evaluation.events.some(event => event.code === change.code && event.transition === change.transition)) {
      blockers.add('inbox_mismatch');
      continue;
    }
    if (change.evidence) {
      const evidence = reportEvidence(merged, change);
      if (!evidence || change.evidence.samples !== evidence.samples || change.evidence.successes !== evidence.successes ||
          change.evidence.deltaPercentagePoints !== evidence.deltaPercentagePoints) blockers.add('inbox_mismatch');
    }
  }
}

export async function planRedriveMerge(state: RedriveSubscriptions, input: Record<string, unknown>, nowMs = Date.now()) {
  if (input.action !== 'preview_merge' && input.action !== 'resolve_merge') throw new PublicError('订阅合并操作无效');
  const { current, selected, keep, ids } = mergeSelection(state, input, nowMs);
  const target = selected.find(item => item.id === keep);
  const history = current.inbox.flatMap(push => {
    const changes = push.changes.filter(change => ids.includes(change.id));
    return changes.length ? [{ ...push, changes }] : [];
  });
  const version = await sha256(JSON.stringify(['redrive-merge-v1', keep, [...ids].sort(), selected, history]));
  const blockers = new Set<MergeBlocker>();
  if (selected.length !== ids.length) blockers.add('selection_changed');
  const inbox = history.flatMap(push => push.changes);
  const conflicts: { id: string; fields: (typeof mergeFields[number])[] }[] = [];
  const longest = selected.reduce<Delivery[]>((reports, item) => item.reports.length > reports.length ? item.reports : reports, []);
  for (const item of selected) {
    if (!target) break;
    const fields = mergeFields.filter(field => JSON.stringify(item[field]) !== JSON.stringify(target[field]));
    if (fields.length) conflicts.push({ id: item.id, fields });
    if (fields.includes('sourceId') || fields.includes('cadence')) blockers.add('scope_mismatch');
    if (fields.includes('nextAt')) blockers.add('schedule_mismatch');
    const differentRule = fields.some(field => field === 'minimumSamples' || field === 'minSuccessPercent' || field === 'dropPercentagePoints');
    if (differentRule && !compatibleRuleHistory(item, target, inbox)) blockers.add('policy_history');
    const suffix = longest.slice(longest.length - item.reports.length);
    if (JSON.stringify(item.reports) !== JSON.stringify(suffix)) blockers.add('report_mismatch');
  }
  const pending = reconcilePending(selected, inbox, blockers);
  const replacement = target && { ...target, pending, reports: longest,
    silencedUntil: Math.max(0, ...selected.map(item => item.silencedUntil ?? 0)) || null,
    mergeMinutes: Math.max(...selected.map(item => item.mergeMinutes)) };
  let candidate: RedriveSubscriptions | null = null;
  if (replacement && !blockers.size) {
    const merged = remapSubscriptions(current, replacement, ids, nowMs);
    validateMergedHistory(merged, replacement, inbox, nowMs, blockers);
    if (!blockers.size) candidate = merged;
  }
  const resolution = candidate && replacement ? {
    keepRulesOf: keep, mergeMinutes: replacement.mergeMinutes, silencedUntil: replacement.silencedUntil,
    retainedReports: longest.length, pending: pending.length, nextPushAt: pending.length ? nextPushAt(replacement) : null,
    deduplicated: inbox.length - candidate.inbox.flatMap(push => push.changes).filter(change => change.id === keep).length,
  } : null;
  const plan = { keep, ids, version, conflicts, blockedBy: [...blockers], resolution };
  const stale = input.action === 'resolve_merge' && input.expectedVersion !== version;
  return { plan, stale, next: input.action === 'resolve_merge' && !stale ? candidate : null };
}

export function updateRedriveSubscriptions(state: RedriveSubscriptions, input: Record<string, unknown>, nowMs = Date.now()): RedriveSubscriptions {
  if (input.action === 'set_template') {
    const template = requestedDigestTemplate(input);
    return JSON.stringify(template) === JSON.stringify(state.template) ? state : { ...state, template };
  }
  if (input.action === 'merge_subscriptions') return mergeSubscriptions(state, input, nowMs);
  if (!validId(input.id)) throw new PublicError('重投报告订阅标识无效');
  const existing = state.subscriptions.find(item => item.id === input.id);
  const fields = Object.keys(input).length;
  if (input.action === 'silence' || input.action === 'resume') {
    if (!existing) throw new PublicError('重投报告订阅不存在');
    let silencedUntil: number | null = null;
    if (input.action === 'silence' && fields === 3 && integer(input.minutes, 1, MAX_SILENCE_MINUTES)) {
      silencedUntil = nowMs + input.minutes * 60_000;
    } else if (input.action !== 'resume' || fields !== 2) throw new PublicError('重投告警静默参数无效');
    if (existing.silencedUntil === silencedUntil) return state;
    return { ...state, subscriptions: state.subscriptions.map(item => item === existing ? { ...item, silencedUntil } : item) };
  }
  if (input.action === 'unsubscribe' && fields === 2) return removeRedriveSubscriptions(state, item => item === existing, nowMs);
  const allowed = ['action', 'id', 'cadence', 'sourceId', 'minimumSamples', 'minSuccessPercent', 'dropPercentagePoints', 'mergeMinutes'];
  const policy = readPolicy(input);
  if (input.action !== 'subscribe' || !policy || Object.keys(input).some(key => !allowed.includes(key))) {
    throw new PublicError('重投报告订阅周期或阈值无效');
  }
  if (existing && JSON.stringify(readPolicy(existing)) === JSON.stringify(policy)) return state;
  const retained = removeRedriveSubscriptions(state, item => item === existing, nowMs);
  if (retained.subscriptions.length >= LIMIT) throw new PublicError('重投报告订阅数量已达上限');
  const created = { ...policy, nextAt: nextDelivery(policy, nowMs), reports: [], silencedUntil: null, pending: [] };
  return { ...retained, subscriptions: [...retained.subscriptions, created] };
}

function rate(value: Counts) {
  return value && { ...value, successRate: value.samples ? value.successes / value.samples : null };
}

function previewCounts(input: unknown) {
  if (input === undefined) return null;
  const result = counts(input, true);
  if (!result) throw new PublicError('摘要预览的样本数或成功数无效');
  return rate(result);
}

function customChanges(input: unknown, nowMs: number) {
  if (!Array.isArray(input) || !input.length || input.length > LIMIT * 2) throw new PublicError('摘要预览明细数量无效');
  const fields = new Set(['id', 'code', 'transition', 'through', 'current', 'previous']);
  const used = new Set<string>(), subscriptions = new Set<string>();
  return input.map((row): DigestChange => {
    if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).some(key => !fields.has(key))) {
      throw new PublicError('摘要预览明细格式无效');
    }
    const { id, code, transition, through } = row as Record<string, unknown>;
    if (!validId(id) || code !== LOW && code !== DROP || transition !== 'opened' && transition !== 'recovered') {
      throw new PublicError('摘要预览的订阅、规则或状态无效');
    }
    const scheduledAt = typeof through === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(through) ? Date.parse(through) + DAY_MS : NaN;
    if (!integer(scheduledAt, oldestReport(nowMs), dayStart(nowMs)) || utcDay(scheduledAt - DAY_MS) !== through) {
      throw new PublicError('摘要预览需要最近 30 个完整的 UTC 日');
    }
    const key = `${id}:${code}`;
    subscriptions.add(id);
    if (used.has(key) || subscriptions.size > LIMIT) throw new PublicError('摘要预览的订阅规则重复或订阅过多');
    used.add(key);
    const current = previewCounts(row.current), previous = previewCounts(row.previous);
    const change: DigestChange = { id, code, transition, scheduledAt };
    if (!current) {
      if (previous) throw new PublicError('摘要预览缺少本期样本');
      return change;
    }
    const deltaPercentagePoints = previous ? compareRedriveRates(previous, current).deltaPercentagePoints : null;
    return { ...change, evidence: { samples: current.samples, successes: current.successes, deltaPercentagePoints } };
  });
}

export function redrivePreviewData(state: RedriveSubscriptions, input: unknown, nowMs = Date.now()): DigestPreviewData {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new PublicError('摘要预览数据无效');
  const { source, deliveredAt, changes } = input as Record<string, unknown>;
  const fields = Object.keys(input).length;
  if (source === 'custom' && fields === 2) return { source, deliveredAt: nowMs, changes: customChanges(changes, nowMs) };
  if (source === 'inbox' && fields === 2 && integer(deliveredAt, 0, nowMs)) {
    const matches = readInbox(state.inbox, state.subscriptions, nowMs).filter(push => push.deliveredAt === deliveredAt);
    if (matches.length !== 1) throw new PublicError('摘要消息已过期、不存在或无法唯一定位');
    return { source, deliveredAt, changes: matches[0].changes };
  }
  if (source === 'pending' && fields === 1) {
    const pending = state.subscriptions.flatMap(item => item.pending.filter(change => change.scheduledAt >= oldestReport(nowMs))
      .map(({ code, transition, scheduledAt }) => {
        const change = { id: item.id, code, transition, scheduledAt };
        const evidence = reportEvidence(item, change);
        return { ...change, ...(evidence && { evidence }) };
      }));
    if (!pending.length) throw new PublicError('暂无待投递的摘要明细');
    return { source, deliveredAt: nowMs, changes: pending };
  }
  throw new PublicError('摘要预览数据来源或字段无效');
}

function evaluate(policy: Policy, record: Delivery) {
  const current = rate(record.current), previous = rate(record.previous);
  const activeAlerts = new Set(record.wasActive);
  const events: { code: AlertCode; transition: 'opened' | 'recovered' }[] = [];
  const insufficient: AlertCode[] = [];
  const check = (code: AlertCode, breached: boolean | null) => {
    if (breached === null) { insufficient.push(code); return; }
    if (breached === activeAlerts.has(code)) return;
    if (breached) activeAlerts.add(code);
    else activeAlerts.delete(code);
    events.push({ code, transition: breached ? 'opened' : 'recovered' });
  };
  check(LOW, current && current.samples >= policy.minimumSamples ? current.successes * 100 < current.samples * policy.minSuccessPercent : null);
  const delta = current && previous ? compareRedriveRates(previous, current).deltaPercentagePoints : null;
  if (policy.dropPercentagePoints !== null) {
    check(DROP, current && previous && Math.min(current.samples, previous.samples) >= policy.minimumSamples && delta !== null
      ? delta <= -policy.dropPercentagePoints : null);
  }
  return { scheduledAt: record.scheduledAt, generatedAt: record.generatedAt,
    from: utcDay(record.scheduledAt - periodDays(policy) * DAY_MS), through: utcDay(record.scheduledAt - DAY_MS),
    current, previous, deltaPercentagePoints: delta, insufficient, activeAlerts: [...activeAlerts], events };
}

function nextPushAt(item: Subscription) {
  const first = Math.min(...item.pending.map(change => change.queuedAt));
  return Math.max(item.silencedUntil ?? 0, first + item.mergeMinutes * 60_000);
}

export function nextSubscriptionAt(state: RedriveSubscriptions) {
  return Math.min(...state.subscriptions.map(item => Math.min(item.nextAt, nextPushAt(item))));
}

export function deliverRedriveReports(state: RedriveSubscriptions, history: RedriveHistory, nowMs = Date.now()): RedriveSubscriptions {
  if (nextSubscriptionAt(state) > nowMs) return state;
  const evaluated = state.subscriptions.map(item => {
    if (item.nextAt > nowMs) return item;
    const days = periodDays(item), interval = days * DAY_MS;
    const nextAt = nextDelivery(item, nowMs);
    const earliest = dayStart(nowMs) - (29 - 2 * days) * DAY_MS;
    const reports = item.reports.filter(record => record.scheduledAt >= oldestReport(nowMs));
    const pending = item.pending.filter(change => change.scheduledAt >= oldestReport(nowMs));
    const params = new URLSearchParams({ days: String(days) });
    if (item.sourceId !== null) params.set('sourceId', item.sourceId);
    for (let scheduledAt = Math.max(item.nextAt, nextAt - REPORT_LIMIT * interval); scheduledAt < nextAt; scheduledAt += interval) {
      if (scheduledAt < earliest) continue;
      params.set('through', utcDay(scheduledAt - DAY_MS));
      const report = redriveReport(history, params, nowMs);
      const previous = reports.at(-1);
      const delivery = { scheduledAt, generatedAt: nowMs, current: counts(report.current.totals), previous: counts(report.previous.totals),
        wasActive: previous ? evaluate(item, previous).activeAlerts : [] };
      reports.push(delivery);
      for (const event of evaluate(item, delivery).events) {
        const index = pending.findIndex(change => change.code === event.code);
        if (index >= 0) pending.splice(index, 1);
        else pending.push({ ...event, scheduledAt, queuedAt: nowMs });
      }
    }
    return { ...item, nextAt, reports: reports.slice(-REPORT_LIMIT), pending };
  });
  const changes: AlertPush['changes'] = [];
  const withEvidence = usesDigestEvidence(state.template);
  const subscriptions = evaluated.map(item => {
    if (nextPushAt(item) > nowMs) return item;
    for (const { code, transition, scheduledAt } of item.pending) {
      if (scheduledAt < oldestReport(nowMs)) continue;
      const change = { id: item.id, code, transition, scheduledAt };
      const evidence = withEvidence ? reportEvidence(item, change) : undefined;
      changes.push({ ...change, ...(evidence && { evidence }) });
    }
    return { ...item, pending: [], silencedUntil: null };
  });
  const inbox = readInbox(state.inbox, subscriptions, nowMs);
  if (changes.length) inbox.push({ deliveredAt: nowMs, changes, template: { ...state.template } });
  return { ...state, subscriptions, inbox: inbox.slice(-INBOX_LIMIT) };
}

export function redriveSubscriptionView(state: RedriveSubscriptions, nowMs = Date.now()) {
  const inbox = readInbox(state.inbox, state.subscriptions, nowMs).reverse().map(({ deliveredAt, changes, template }) =>
    ({ deliveredAt, changes, digest: renderRedriveDigest(template, changes, deliveredAt) }));
  return { version: 1, generatedAt: nowMs, channel: 'inbox', limit: LIMIT, template: state.template, inbox, subscriptions: state.subscriptions.map(item => {
    const reports = item.reports.filter(record => record.scheduledAt >= oldestReport(nowMs))
      .map(record => evaluate(item, record)).reverse();
    const silencedUntil = item.silencedUntil && item.silencedUntil > nowMs ? item.silencedUntil : null;
    const pending = item.pending.filter(change => change.scheduledAt >= oldestReport(nowMs));
    return { ...item, silencedUntil, pending, nextPushAt: pending.length ? nextPushAt({ ...item, pending }) : null,
      activeAlerts: reports[0]?.activeAlerts ?? [], reports };
  }) };
}
