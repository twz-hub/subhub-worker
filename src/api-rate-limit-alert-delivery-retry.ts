import { PublicError } from './util';

const MAX_TIMESTAMP = 8_640_000_000_000_000;
const HISTORY_LIMIT = 32;

export interface ApiRateLimitAlertDeliveryRetryPolicy {
  initialDelayMs: number;
  maxDelayMs: number;
  multiplier: number;
  maxAttempts: number;
}

export interface ApiRateLimitAlertDeliveryRetryEvent {
  id: number;
  at: number;
  action: 'policy_updated' | 'failed' | 'recovered' | 'exhausted' | 'reset';
  attempt: number;
  nextAt: number | null;
  policyRevision: number;
  policy: ApiRateLimitAlertDeliveryRetryPolicy | null;
}

export interface ApiRateLimitAlertDeliveryRetryState {
  version: 1;
  revision: number;
  policy: ApiRateLimitAlertDeliveryRetryPolicy;
  attempts: number;
  nextAt: number | null;
  lastFailureAt: number | null;
  lastSuccessAt: number | null;
  exhausted: boolean;
  sequence: number;
  events: ApiRateLimitAlertDeliveryRetryEvent[];
}

const defaultPolicy: ApiRateLimitAlertDeliveryRetryPolicy = {
  initialDelayMs: 60_000, maxDelayMs: 3_600_000, multiplier: 2, maxAttempts: 8,
};
const empty = (): ApiRateLimitAlertDeliveryRetryState => ({ version: 1, revision: 0, policy: { ...defaultPolicy },
  attempts: 0, nextAt: null, lastFailureAt: null, lastSuccessAt: null, exhausted: false, sequence: 0, events: [] });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
const timestamp = (value: unknown): value is number => integer(value, 0, MAX_TIMESTAMP);
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');

function readPolicy(value: unknown): ApiRateLimitAlertDeliveryRetryPolicy | null {
  if (!isRecord(value) || !exactKeys(value, ['initialDelayMs', 'maxDelayMs', 'multiplier', 'maxAttempts']) ||
      !integer(value.initialDelayMs, 1_000, 3_600_000) || !integer(value.maxDelayMs, 1_000, 86_400_000) ||
      value.maxDelayMs < value.initialDelayMs || !Number.isFinite(value.multiplier) ||
      Number(value.multiplier) < 1 || Number(value.multiplier) > 10 ||
      !integer(value.maxAttempts, 1, 20)) return null;
  return { initialDelayMs: Number(value.initialDelayMs), maxDelayMs: Number(value.maxDelayMs),
    multiplier: Number(value.multiplier), maxAttempts: Number(value.maxAttempts) };
}

function readEvent(value: unknown, expectedId: number, previousAt: number, revision: number, nowMs: number):
  ApiRateLimitAlertDeliveryRetryEvent | null {
  if (!isRecord(value) || !exactKeys(value, ['id', 'at', 'action', 'attempt', 'nextAt', 'policyRevision', 'policy']) ||
      value.id !== expectedId || !timestamp(value.at) || value.at < previousAt || value.at > nowMs ||
      !['policy_updated', 'failed', 'recovered', 'exhausted', 'reset'].includes(String(value.action)) ||
      !integer(value.attempt, 0, 20) || value.nextAt !== null && !timestamp(value.nextAt) ||
      !integer(value.policyRevision, 0, revision)) return null;
  const policy = value.policy === null ? null : readPolicy(value.policy);
  if (value.action === 'policy_updated' ? policy === null : value.policy !== null) return null;
  return { id: expectedId, at: Number(value.at), action: value.action as ApiRateLimitAlertDeliveryRetryEvent['action'],
    attempt: Number(value.attempt), nextAt: value.nextAt as number | null, policyRevision: Number(value.policyRevision), policy };
}

export function readApiRateLimitAlertDeliveryRetryState(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: empty(), degraded: true });
  if (!timestamp(nowMs)) return fail();
  if (input === null || input === undefined) return { state: empty(), degraded: false };
  if (!isRecord(input) || !exactKeys(input, ['version', 'revision', 'policy', 'attempts', 'nextAt', 'lastFailureAt',
    'lastSuccessAt', 'exhausted', 'sequence', 'events']) || input.version !== 1 || !integer(input.revision) ||
      !integer(input.attempts, 0, 20) || input.nextAt !== null && !timestamp(input.nextAt) ||
      input.lastFailureAt !== null && !timestamp(input.lastFailureAt) || input.lastSuccessAt !== null && !timestamp(input.lastSuccessAt) ||
      typeof input.exhausted !== 'boolean' || !integer(input.sequence) || !Array.isArray(input.events) ||
      input.events.length > HISTORY_LIMIT || input.events.length > input.sequence) return fail();
  const policy = readPolicy(input.policy);
  if (!policy || input.attempts > policy.maxAttempts || input.exhausted !== (input.attempts >= policy.maxAttempts &&
      input.nextAt === null && Number(input.attempts) > 0) ||
      input.exhausted && input.nextAt !== null || !input.exhausted && input.attempts > 0 && input.nextAt === null ||
      input.lastFailureAt === null !== (input.attempts === 0 && !input.exhausted)) return fail();
  const firstId = Number(input.sequence) - input.events.length + 1;
  const events: ApiRateLimitAlertDeliveryRetryEvent[] = [];
  for (const [index, raw] of input.events.entries()) {
    const event = readEvent(raw, firstId + index, events.at(-1)?.at ?? 0, Number(input.revision), nowMs);
    if (!event) return fail();
    events.push(event);
  }
  return { state: { version: 1 as const, revision: Number(input.revision), policy, attempts: Number(input.attempts),
    nextAt: input.nextAt as number | null, lastFailureAt: input.lastFailureAt as number | null,
    lastSuccessAt: input.lastSuccessAt as number | null, exhausted: input.exhausted, sequence: Number(input.sequence), events },
    degraded: false };
}

function appendEvent(state: ApiRateLimitAlertDeliveryRetryState, action: ApiRateLimitAlertDeliveryRetryEvent['action'],
  nowMs: number, nextAt: number | null, policy: ApiRateLimitAlertDeliveryRetryPolicy | null = null): ApiRateLimitAlertDeliveryRetryState {
  if (state.sequence >= Number.MAX_SAFE_INTEGER) throw new PublicError('限流报表投递重试审计序号已达上限');
  const event: ApiRateLimitAlertDeliveryRetryEvent = { id: state.sequence + 1, at: nowMs, action,
    attempt: state.attempts, nextAt, policyRevision: state.revision, policy };
  return { ...state, sequence: event.id, events: [...state.events, event].slice(-HISTORY_LIMIT) };
}

export function updateApiRateLimitAlertDeliveryRetryPolicy(input: unknown, command: unknown, nowMs = Date.now()) {
  const current = readApiRateLimitAlertDeliveryRetryState(input, nowMs);
  if (current.degraded) throw new PublicError('限流报表投递重试状态损坏');
  if (!timestamp(nowMs) || !isRecord(command) || !integer(command.expectedRevision) ||
      command.expectedRevision !== current.state.revision || current.state.revision >= Number.MAX_SAFE_INTEGER) {
    throw new PublicError('限流报表投递重试版本冲突');
  }
  if (command.action === 'retry-now') {
    if (!exactKeys(command, ['action', 'expectedRevision'])) throw new PublicError('限流报表投递重试策略参数无效');
    if (current.state.attempts === 0 && !current.state.exhausted) throw new PublicError('没有待重试的限流报表投递');
    const reset = { ...current.state, revision: current.state.revision + 1, attempts: 0, nextAt: null,
      lastFailureAt: null, exhausted: false };
    return { changed: true, state: appendEvent(reset, 'reset', nowMs, null) };
  }
  if (!exactKeys(command, ['expectedRevision', 'initialDelayMs', 'maxDelayMs', 'multiplier', 'maxAttempts'])) {
    throw new PublicError('限流报表投递重试策略参数无效');
  }
  const policy = readPolicy({ initialDelayMs: command.initialDelayMs, maxDelayMs: command.maxDelayMs,
    multiplier: command.multiplier, maxAttempts: command.maxAttempts });
  if (!policy) throw new PublicError('限流报表投递重试策略参数无效');
  if (JSON.stringify(policy) === JSON.stringify(current.state.policy)) return { changed: false, state: current.state };
  const revision = current.state.revision + 1;
  const reset = { ...current.state, revision, policy, attempts: 0, nextAt: null,
    lastFailureAt: null, exhausted: false };
  const state = appendEvent(reset, 'policy_updated', nowMs, null, policy);
  return { changed: true, state };
}

export function recordApiRateLimitAlertDeliveryFailure(input: unknown, nowMs = Date.now()) {
  const read = readApiRateLimitAlertDeliveryRetryState(input, nowMs);
  if (read.degraded) throw new PublicError('限流报表投递重试状态损坏');
  const current = read.state;
  if (!timestamp(nowMs) || current.attempts >= current.policy.maxAttempts) return current;
  const attempts = current.attempts + 1;
  const exhausted = attempts >= current.policy.maxAttempts;
  const rawDelay = current.policy.initialDelayMs * current.policy.multiplier ** (attempts - 1);
  const delay = Math.min(current.policy.maxDelayMs, Math.floor(rawDelay));
  if (nowMs > MAX_TIMESTAMP - delay) throw new PublicError('限流报表投递重试时间超出范围');
  const nextAt = exhausted ? null : nowMs + delay;
  const updated = { ...current, attempts, nextAt, lastFailureAt: nowMs, exhausted };
  return appendEvent(updated, exhausted ? 'exhausted' : 'failed', nowMs, nextAt);
}

export function recordApiRateLimitAlertDeliverySuccess(input: unknown, nowMs = Date.now()) {
  const read = readApiRateLimitAlertDeliveryRetryState(input, nowMs);
  if (read.degraded) throw new PublicError('限流报表投递重试状态损坏');
  if (!timestamp(nowMs)) throw new PublicError('限流报表投递成功时间无效');
  const current = read.state;
  if (current.attempts === 0 && current.nextAt === null && !current.exhausted) return current;
  const recovered = current.attempts > 0;
  const updated = { ...current, attempts: 0, nextAt: null, lastFailureAt: null, lastSuccessAt: nowMs, exhausted: false };
  return appendEvent(updated, recovered ? 'recovered' : 'reset', nowMs, null);
}

export function apiRateLimitAlertDeliveryRetryView(input: unknown, nowMs = Date.now()) {
  const read = readApiRateLimitAlertDeliveryRetryState(input, nowMs);
  return { version: 1 as const, scope: 'api_rate_limit_alert_delivery_retry' as const, generatedAt: nowMs,
    degraded: read.degraded, revision: read.state.revision, policy: read.state.policy,
    attempts: read.state.attempts, retryAt: read.state.nextAt, lastFailureAt: read.state.lastFailureAt,
    lastSuccessAt: read.state.lastSuccessAt, exhausted: read.state.exhausted, historySequence: read.state.sequence,
    history: read.state.events };
}
