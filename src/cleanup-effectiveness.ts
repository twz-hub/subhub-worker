import { BACKLOG_HISTORY_LIMIT, type capacityCleanupView } from './capacity-retries';
import { DAY_MS } from './free-policy';
import { PublicError } from './util';

type CleanupView = ReturnType<typeof capacityCleanupView>;
type BacklogEvent = CleanupView['backlogEvents'][number];
type Policy = CleanupView['escalationPolicy'];

interface Episode {
  opening: BacklogEvent;
  criticalAt: number | null;
  recoveredAt: number | null;
  timers: { at: number; lateMs: number; reminder: number }[];
  events: number;
  group: 'single' | 'mixed' | 'unknown';
}

const eventCounters = ['opened', 'active', 'recovered', 'directCritical', 'resolvedBeforeEscalation',
  'timedEscalations', 'thresholdEscalations'] as const;
const timerCounters = ['reminders', 'pending', 'coincidentRecoveries', 'followedByRecovery', 'followedByReminder'] as const;
const episodeDurations = ['recoveryMs', 'toCriticalMs', 'afterCriticalMs'] as const;
const timerDurations = ['latenessMs', 'afterNoticeMs'] as const;
const timingFields = ['samples', 'p50', 'p95', 'max'] as const;
const overviewMetrics = ['opened', 'active', 'recovered', 'timedEscalations', 'thresholdEscalations',
  'timers.reminders', 'timers.decided', 'timers.recoveryPercent'] as const;
const latencyMetrics = [...episodeDurations, ...timerDurations.map(name => `timers.${name}`)]
  .flatMap(name => timingFields.map(field => `${name}.${field}`));
const availableMetrics = new Set([...eventCounters, ...timerCounters.map(name => `timers.${name}`),
  'timers.decided', 'timers.recoveryPercent', ...latencyMetrics]);

function comparisonTemplate(template: string | null, raw: string | null): readonly string[] | undefined {
  if (template !== 'custom') {
    if (raw !== null) throw new PublicError('仅自定义对比模板可选择指标');
    if (template === null || template === 'full') return;
    if (template === 'overview') return overviewMetrics;
    if (template === 'latency') return latencyMetrics;
    throw new PublicError('积压升级对比模板无效');
  }
  if (!raw || raw.length > 512) throw new PublicError('需要指定自定义对比模板指标');
  const requested = raw.split(',');
  const selected = new Set(requested);
  if (requested.length > 12 || selected.size !== requested.length || requested.some(name => !availableMetrics.has(name))) {
    throw new PublicError('请选择 1–12 个不重复的对比指标');
  }
  for (const name of requested) {
    if (name === 'timers.recoveryPercent') selected.add('timers.decided');
    if (/\.(p50|p95|max)$/.test(name)) selected.add(name.slice(0, name.lastIndexOf('.')) + '.samples');
  }
  return [...selected];
}

export function cleanupEffectQuery(params: URLSearchParams) {
  if (!params.size) return null;
  const rawDays = params.get('effectDays'), compare = params.get('compare'), format = params.get('format');
  const template = params.get('template'), selection = params.get('metrics');
  if (!rawDays || !/^(?:[1-9]|[12]\d|30)$/.test(rawDays) || compare !== null && compare !== 'previous' ||
      format !== null && (format !== 'csv' || compare !== 'previous') ||
      (template !== null || selection !== null) && format !== 'csv' ||
      params.size !== 1 + [compare, format, template, selection].filter(value => value !== null).length) {
    throw new PublicError('积压升级效果查询窗口无效');
  }
  const metrics = comparisonTemplate(template, selection);
  return { days: Number(rawDays), compare: compare === 'previous', format: format === 'csv' ? 'csv' as const : null,
    ...(metrics && { metrics }) };
}

function policyKey(policy: Policy) {
  return [policy.revision, policy.escalateAfterMinutes, policy.reminderMinutes, policy.maxReminders].join(':');
}

function appendEvent(episode: Episode, event: BacklogEvent) {
  if (event.openedAt !== episode.opening.at || episode.recoveredAt !== null) return false;
  if (episode.opening.ordinal !== undefined && event.ordinal !== episode.events) return false;
  const policy = episode.opening.policy;
  const revision = event.timer?.policyRevision ?? event.policy?.revision;
  if (!policy || revision === undefined) episode.group = 'unknown';
  else if (episode.group === 'single' && (revision !== policy.revision || event.policy && policyKey(event.policy) !== policyKey(policy))) {
    episode.group = 'mixed';
  }
  if (event.transition === 'recovered') {
    if (!event.indexValid || event.overdue !== 0 || event.consecutiveFailures) return false;
    episode.recoveredAt = event.at;
  } else {
    const preceding = episode.timers.at(-1);
    const anchor = preceding?.at ?? episode.criticalAt ?? episode.opening.at;
    if (event.transition === 'escalated') {
      if (episode.criticalAt !== null) return false;
      episode.criticalAt = event.at;
    } else if (event.transition !== 'reminder' || episode.criticalAt === null ||
        event.timer?.reminder !== (preceding?.reminder ?? 0) + 1) return false;
    if (event.timer) {
      const lateMs = event.at - anchor - event.timer.afterMinutes * 60_000;
      if (lateMs < 0) return false;
      if (episode.group === 'single' && policy && (event.timer.reminder > policy.maxReminders ||
          event.timer.afterMinutes !== (event.timer.reminder ? policy.reminderMinutes : policy.escalateAfterMinutes))) return false;
      episode.timers.push({ at: event.at, lateMs, reminder: event.timer.reminder });
    }
  }
  episode.events++;
  return true;
}

function episodesSince(events: BacklogEvent[], from: number, through: number) {
  const episodes: Episode[] = [];
  let active: Episode | undefined;
  let excludedEvents = 0;
  for (const event of [...events].reverse()) {
    if (event.at > through) break;
    if (event.openedAt < from) continue;
    if (event.transition === 'opened') {
      if (active) excludedEvents += active.events;
      if (event.ordinal !== undefined && event.ordinal !== 0) {
        excludedEvents++;
        active = undefined;
        continue;
      }
      active = { opening: event, criticalAt: event.level === 'critical' ? event.at : null,
        recoveredAt: null, timers: [], events: 1, group: event.policy ? 'single' : 'unknown' };
    } else if (!active || !appendEvent(active, event)) {
      excludedEvents += (active?.events ?? 0) + 1;
      active = undefined;
    } else if (active.recoveredAt !== null) {
      episodes.push(active);
      active = undefined;
    }
  }
  if (active) episodes.push(active);
  return { episodes, excludedEvents };
}

function timing(samples: number[]) {
  samples.sort((left, right) => left - right);
  const percentile = (rank: number) => samples.length ? samples[Math.ceil(samples.length * rank) - 1] : null;
  return { samples: samples.length, p50: percentile(0.5), p95: percentile(0.95), max: samples.at(-1) ?? null };
}

function measure(episodes: Episode[]) {
  const recovery: number[] = [], toCritical: number[] = [], afterCritical: number[] = [];
  const lateness: number[] = [], afterNotice: number[] = [];
  let directCritical = 0, timedEscalations = 0, resolvedBeforeEscalation = 0;
  let reminders = 0, pending = 0, coincidentRecoveries = 0;
  for (const { opening, criticalAt, recoveredAt, timers } of episodes) {
    if (opening.level === 'critical') directCritical++;
    else if (criticalAt !== null) toCritical.push(criticalAt - opening.at);
    if (recoveredAt !== null) {
      recovery.push(recoveredAt - opening.at);
      if (criticalAt !== null) afterCritical.push(recoveredAt - criticalAt);
      else resolvedBeforeEscalation++;
    }
    for (const notice of timers) {
      lateness.push(notice.lateMs);
      if (notice.reminder) reminders++;
      else timedEscalations++;
    }
    const last = timers.at(-1);
    if (last && recoveredAt === null) pending++;
    else if (last && recoveredAt === last.at) coincidentRecoveries++;
    else if (last && recoveredAt !== null) afterNotice.push(recoveredAt - last.at);
  }
  const decided = lateness.length - pending - coincidentRecoveries;
  return { opened: episodes.length, active: episodes.length - recovery.length, recovered: recovery.length,
    directCritical, resolvedBeforeEscalation, timedEscalations, thresholdEscalations: toCritical.length - timedEscalations,
    recoveryMs: timing(recovery), toCriticalMs: timing(toCritical), afterCriticalMs: timing(afterCritical),
    timers: { reminders, pending, coincidentRecoveries, followedByRecovery: afterNotice.length, followedByReminder: decided - afterNotice.length,
      recoveryRate: decided ? afterNotice.length / decided : null, latenessMs: timing(lateness), afterNoticeMs: timing(afterNotice) } };
}

export function cleanupEscalationEffect(view: CleanupView, days: number, through = view.generatedAt) {
  const from = (Math.floor(through / DAY_MS) - days + 1) * DAY_MS;
  const { episodes, excludedEvents } = episodesSince(view.backlogEvents, from, through);
  const groups = new Map<string, { group: Episode['group']; policy: Policy | null; rows: Episode[] }>();
  for (const episode of episodes) {
    const policy = episode.group === 'single' ? episode.opening.policy! : null;
    const key = policy ? policyKey(policy) : episode.group;
    const bucket = groups.get(key) ?? { group: episode.group, policy, rows: [] };
    bucket.rows.push(episode);
    groups.set(key, bucket);
  }
  const oldest = view.backlogEvents.at(-1);
  const truncated = view.backlogEvents.length === BACKLOG_HISTORY_LIMIT && oldest && oldest.at >= from;
  return { days, from, through, eventLimit: BACKLOG_HISTORY_LIMIT, excludedEvents,
    partial: Boolean(truncated || excludedEvents), overall: measure(episodes),
    byPolicy: Array.from(groups.values(), ({ group, policy, rows }) => ({ group, policy, ...measure(rows) })) };
}

function difference(current: number | null, previous: number | null) {
  return current === null || previous === null ? null : current - previous;
}

function timingDelta(current: ReturnType<typeof timing>, previous: ReturnType<typeof timing>) {
  return { samples: current.samples - previous.samples, p50: difference(current.p50, previous.p50),
    p95: difference(current.p95, previous.p95), max: difference(current.max, previous.max) };
}

function compareMeasure(current: ReturnType<typeof measure>, previous: ReturnType<typeof measure>) {
  const after = current.timers, before = previous.timers;
  const rateDelta = difference(after.recoveryRate, before.recoveryRate);
  return {
    opened: current.opened - previous.opened,
    active: current.active - previous.active,
    recovered: current.recovered - previous.recovered,
    directCritical: current.directCritical - previous.directCritical,
    resolvedBeforeEscalation: current.resolvedBeforeEscalation - previous.resolvedBeforeEscalation,
    timedEscalations: current.timedEscalations - previous.timedEscalations,
    thresholdEscalations: current.thresholdEscalations - previous.thresholdEscalations,
    recoveryMs: timingDelta(current.recoveryMs, previous.recoveryMs),
    toCriticalMs: timingDelta(current.toCriticalMs, previous.toCriticalMs),
    afterCriticalMs: timingDelta(current.afterCriticalMs, previous.afterCriticalMs),
    timers: {
      currentDecided: after.followedByRecovery + after.followedByReminder,
      previousDecided: before.followedByRecovery + before.followedByReminder,
      recoveryRateDeltaPercentagePoints: rateDelta === null ? null : Math.round(rateDelta * 10_000) / 100,
      followedByRecovery: after.followedByRecovery - before.followedByRecovery,
      followedByReminder: after.followedByReminder - before.followedByReminder,
      reminders: after.reminders - before.reminders,
      pending: after.pending - before.pending,
      coincidentRecoveries: after.coincidentRecoveries - before.coincidentRecoveries,
      latenessMs: timingDelta(after.latenessMs, before.latenessMs),
      afterNoticeMs: timingDelta(after.afterNoticeMs, before.afterNoticeMs),
    },
  };
}

type EffectReport = ReturnType<typeof cleanupEscalationEffect>;

function policyIdentity(row: { group: Episode['group']; policy: Policy | null }) {
  return row.policy ? policyKey(row.policy) : row.group;
}

function indexPolicies(report: EffectReport) {
  return new Map(report.byPolicy.map(row => [policyIdentity(row), row]));
}

export function cleanupEscalationComparison(view: CleanupView, current: EffectReport) {
  const previous = cleanupEscalationEffect(view, current.days, current.from - 1);
  const partial = current.partial || previous.partial;
  const after = indexPolicies(current), before = indexPolicies(previous);
  const byPolicy = Array.from(new Set([...after.keys(), ...before.keys()]), key => {
    const recent = after.get(key), earlier = before.get(key);
    const { group, policy } = recent ?? earlier!;
    const status = partial ? 'partial' : !policy ? 'unattributed' : !recent ? 'previous_only' : !earlier ? 'current_only' : 'matched';
    return { group, policy, status, change: status === 'matched' && recent && earlier ? compareMeasure(recent, earlier) : null };
  });
  return { comparison: 'previous_utc_window', previous, partial, byPolicy,
    change: partial ? null : compareMeasure(current.overall, previous.overall) };
}

type Measurement = ReturnType<typeof measure>;
type Change = ReturnType<typeof compareMeasure>;
type Metric = [string, number | null | undefined, number | null | undefined, number | null | undefined];

function comparisonMetrics(current: Measurement | undefined, previous: Measurement | undefined, change: Change | null) {
  const metrics: Metric[] = [];
  for (const key of eventCounters) {
    metrics.push([key, current?.[key], previous?.[key], change?.[key]]);
  }
  const percent = (value?: number | null) => value == null ? null : Math.round(value * 10_000) / 100;
  const after = current?.timers, before = previous?.timers, delta = change?.timers;
  for (const key of timerCounters) {
    metrics.push([`timers.${key}`, after?.[key], before?.[key], delta?.[key]]);
  }
  const decided = (timers?: Measurement['timers']) => timers && timers.followedByRecovery + timers.followedByReminder;
  metrics.push(['timers.decided', decided(after), decided(before), delta && delta.currentDecided - delta.previousDecided]);
  metrics.push(['timers.recoveryPercent', percent(after?.recoveryRate), percent(before?.recoveryRate),
    delta?.recoveryRateDeltaPercentagePoints]);
  const addTiming = (name: string, recent?: ReturnType<typeof timing>, earlier?: ReturnType<typeof timing>,
    difference?: ReturnType<typeof timing>) => {
    for (const field of timingFields) {
      metrics.push([`${name}.${field}`, recent?.[field], earlier?.[field], difference?.[field]]);
    }
  };
  for (const key of episodeDurations) {
    addTiming(key, current?.[key], previous?.[key], change?.[key]);
  }
  for (const key of timerDurations) {
    addTiming(`timers.${key}`, after?.[key], before?.[key], delta?.[key]);
  }
  return metrics;
}

export function cleanupEscalationComparisonCsv(current: EffectReport, comparison: ReturnType<typeof cleanupEscalationComparison>,
  selected?: readonly string[]) {
  const csvRow = (cells: (string | number | boolean | undefined | null)[]) => cells
    .map(cell => `"${String(cell ?? '').replaceAll('"', '""')}"`).join(',');
  const output = [csvRow(['scope', 'policy_revision', 'escalate_after_minutes', 'reminder_minutes', 'max_reminders',
    'status', 'metric', 'current', 'previous', 'delta', 'current_from_utc', 'current_through_utc', 'current_partial',
    'current_excluded_events', 'previous_from_utc', 'previous_through_utc', 'previous_partial', 'previous_excluded_events'])];
  const { previous } = comparison;
  const windows = [current, previous].flatMap(report => [new Date(report.from).toISOString(),
    new Date(report.through).toISOString(), report.partial, report.excludedEvents]);
  const addGroup = (scope: string, policy: Policy | null, status: string, metrics: Metric[]) => {
    if (selected) {
      const byName = new Map(metrics.map(metric => [metric[0], metric]));
      metrics = selected.map(name => byName.get(name)!);
    }
    for (const metric of metrics) {
      output.push(csvRow([scope, policy?.revision, policy?.escalateAfterMinutes, policy?.reminderMinutes, policy?.maxReminders,
        status, ...metric, ...windows]));
    }
  };
  addGroup('overall', null, comparison.partial ? 'partial' : 'matched',
    comparisonMetrics(current.overall, previous.overall, comparison.change));
  const after = indexPolicies(current), before = indexPolicies(previous);
  for (const row of comparison.byPolicy) {
    const key = policyIdentity(row);
    addGroup(row.group, row.policy, row.status, comparisonMetrics(after.get(key), before.get(key), row.change));
  }
  return output.join('\r\n') + '\r\n';
}
