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

export function cleanupEffectDays(params: URLSearchParams) {
  if (!params.size) return null;
  const days = params.get('effectDays');
  if (params.size !== 1 || !days || !/^(?:[1-9]|[12]\d|30)$/.test(days)) throw new PublicError('积压升级效果查询天数无效');
  return Number(days);
}

function appendEvent(episode: Episode, event: BacklogEvent) {
  if (event.openedAt !== episode.opening.at || episode.recoveredAt !== null) return false;
  if (episode.opening.ordinal !== undefined && event.ordinal !== episode.events) return false;
  const policy = episode.opening.policy;
  const revision = event.timer?.policyRevision ?? event.policy?.revision;
  if (!policy || revision === undefined) episode.group = 'unknown';
  else if (episode.group === 'single' && revision !== policy.revision) episode.group = 'mixed';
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

function episodesSince(events: BacklogEvent[], from: number) {
  const episodes: Episode[] = [];
  let active: Episode | undefined;
  let excludedEvents = 0;
  for (const event of [...events].reverse()) {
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
  const percentile = (rank: number) => samples[Math.ceil(samples.length * rank) - 1] ?? null;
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

export function cleanupEscalationEffect(view: CleanupView, days: number) {
  const from = (Math.floor(view.generatedAt / DAY_MS) - days + 1) * DAY_MS;
  const { episodes, excludedEvents } = episodesSince(view.backlogEvents, from);
  const groups = new Map<number | string, { group: Episode['group']; policy: Policy | null; rows: Episode[] }>();
  for (const episode of episodes) {
    const policy = episode.group === 'single' ? episode.opening.policy! : null;
    const key = policy?.revision ?? episode.group;
    const bucket = groups.get(key) ?? { group: episode.group, policy, rows: [] };
    bucket.rows.push(episode);
    groups.set(key, bucket);
  }
  const oldest = view.backlogEvents.at(-1);
  const truncated = view.backlogEvents.length === BACKLOG_HISTORY_LIMIT && oldest && oldest.at >= from;
  return { days, from, through: view.generatedAt, eventLimit: BACKLOG_HISTORY_LIMIT, excludedEvents,
    partial: Boolean(truncated || excludedEvents), overall: measure(episodes),
    byPolicy: Array.from(groups.values(), ({ group, policy, rows }) => ({ group, policy, ...measure(rows) })) };
}
