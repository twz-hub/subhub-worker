import { PublicError } from './util';

const LIMIT = 256;
const MAX_TIMESTAMP = 8_640_000_000_000_000;
const KEY_ID = /^[a-f0-9]{16}$/;

export type SigningKeyDisposition = 'current' | 'grace' | 'unknown';
export type SigningEventKind = 'signed' | 'verified';
export type SigningContentIntegrity = 'verified' | 'mismatch' | 'not_provided';

export interface SigningRotationEvent {
  id: number;
  at: number;
  kind: SigningEventKind;
  keyId: string;
  disposition: SigningKeyDisposition;
  valid: boolean;
  contentIntegrity: SigningContentIntegrity | null;
}

export interface SigningRotationState {
  version: 1;
  sequence: number;
  entries: SigningRotationEvent[];
}

export interface SigningRotationReportQuery {
  keyId: string | null;
  fromAt: number | null;
  throughAt: number | null;
  granularity: 'day' | 'week';
}

const empty = (): SigningRotationState => ({ version: 1, sequence: 0, entries: [] });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const timestamp = (value: unknown): value is number => integer(value, 0, MAX_TIMESTAMP);
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');

function parseEvent(value: unknown, expectedId: number, previousAt: number, nowMs: number): SigningRotationEvent | null {
  if (!isRecord(value) || !exactKeys(value, ['id', 'at', 'kind', 'keyId', 'disposition', 'valid', 'contentIntegrity']) ||
      value.id !== expectedId || !timestamp(value.at) || value.at < previousAt || value.at > nowMs ||
      value.kind !== 'signed' && value.kind !== 'verified' || typeof value.keyId !== 'string' || !KEY_ID.test(value.keyId) ||
      !['current', 'grace', 'unknown'].includes(String(value.disposition)) || typeof value.valid !== 'boolean' ||
      value.contentIntegrity !== null && !['verified', 'mismatch', 'not_provided'].includes(String(value.contentIntegrity))) return null;
  if (value.kind === 'signed' && (value.disposition !== 'current' || value.valid !== true || value.contentIntegrity !== null)) return null;
  if (value.kind === 'verified' && value.contentIntegrity === null) return null;
  return { id: expectedId, at: Number(value.at), kind: value.kind, keyId: value.keyId,
    disposition: value.disposition as SigningKeyDisposition, valid: value.valid,
    contentIntegrity: value.contentIntegrity as SigningContentIntegrity | null };
}

export function readSigningRotationAudit(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: empty(), degraded: true, partial: false });
  if (!timestamp(nowMs)) return fail();
  if (input === undefined || input === null) return { state: empty(), degraded: false, partial: false };
  if (!isRecord(input) || !exactKeys(input, ['version', 'sequence', 'entries']) || input.version !== 1 ||
      !integer(input.sequence) || !Array.isArray(input.entries) || input.entries.length > LIMIT || input.entries.length > input.sequence) {
    return fail();
  }
  const firstId = Number(input.sequence) - input.entries.length + 1;
  const entries: SigningRotationEvent[] = [];
  for (const [index, entry] of input.entries.entries()) {
    const parsed = parseEvent(entry, firstId + index, entries.at(-1)?.at ?? 0, nowMs);
    if (!parsed) return fail();
    entries.push(parsed);
  }
  return { state: { version: 1 as const, sequence: Number(input.sequence), entries }, degraded: false,
    partial: Number(input.sequence) > entries.length };
}

export function appendSigningRotationAudit(input: unknown, event: Omit<SigningRotationEvent, 'id' | 'at'>, nowMs = Date.now()) {
  if (!timestamp(nowMs)) throw new PublicError('签名轮换审计时间无效');
  const read = readSigningRotationAudit(input, nowMs);
  if (read.degraded) throw new PublicError('签名轮换审计账本损坏');
  if (read.state.sequence >= Number.MAX_SAFE_INTEGER) throw new PublicError('签名轮换审计序号已达上限');
  const id = read.state.sequence + 1;
  const normalized = parseEvent({ ...event, id, at: nowMs }, id, read.state.entries.at(-1)?.at ?? 0, nowMs);
  if (!normalized) throw new PublicError('签名轮换审计事件无效');
  return { ...read.state, sequence: id, entries: [...read.state.entries, normalized].slice(-LIMIT) };
}

function dayStart(at: number): number {
  const date = new Date(at);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function parseSigningRotationReportQuery(params: URLSearchParams): SigningRotationReportQuery {
  const allowed = new Set(['keyId', 'from', 'through', 'granularity']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const keyIdText = params.get('keyId');
  const keyId = keyIdText === null ? null : KEY_ID.test(keyIdText) ? keyIdText : undefined;
  const parseTime = (text: string | null): number | null | undefined => {
    if (text === null) return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(text)) return undefined;
    const at = Date.parse(text);
    return timestamp(at) && new Date(at).toISOString() === text ? at : undefined;
  };
  const fromAt = parseTime(params.get('from'));
  const throughAt = parseTime(params.get('through'));
  const granularity = params.get('granularity') ?? 'day';
  if (invalid || keyId === undefined || fromAt === undefined || throughAt === undefined ||
      fromAt !== null && throughAt !== null && fromAt > throughAt || granularity !== 'day' && granularity !== 'week') {
    throw new PublicError('签名轮换报表查询参数无效');
  }
  return { keyId, fromAt, throughAt, granularity };
}

export function signingRotationReport(input: unknown, query: SigningRotationReportQuery, nowMs = Date.now()) {
  const read = readSigningRotationAudit(input, nowMs);
  if (!query || typeof query !== 'object' || query.keyId !== null && (typeof query.keyId !== 'string' || !KEY_ID.test(query.keyId)) ||
      query.fromAt !== null && !timestamp(query.fromAt) || query.throughAt !== null && !timestamp(query.throughAt) ||
      query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt ||
      query.granularity !== 'day' && query.granularity !== 'week') throw new PublicError('签名轮换报表查询参数无效');
  const selected = read.state.entries.filter(entry => (query.keyId === null || entry.keyId === query.keyId) &&
    (query.fromAt === null || entry.at >= query.fromAt) && (query.throughAt === null || entry.at <= query.throughAt));
  const groupMap = new Map<string, { period: string; keyId: string; signed: number; verified: number; valid: number;
    invalid: number; current: number; grace: number; unknown: number; contentVerified: number;
    contentMismatch: number; contentNotProvided: number; lastAt: number }>();
  for (const entry of selected) {
    const day = dayStart(entry.at);
    const start = query.granularity === 'day' ? day : day - ((new Date(day).getUTCDay() + 6) % 7) * 86_400_000;
    const period = new Date(start).toISOString().slice(0, 10);
    const key = `${period}\0${entry.keyId}`;
    const group = groupMap.get(key) ?? { period, keyId: entry.keyId, signed: 0, verified: 0, valid: 0,
      invalid: 0, current: 0, grace: 0, unknown: 0, contentVerified: 0, contentMismatch: 0,
      contentNotProvided: 0, lastAt: entry.at };
    if (entry.kind === 'signed') group.signed++;
    else {
      group.verified++;
      if (entry.valid) group.valid++;
      else group.invalid++;
      if (entry.contentIntegrity === 'verified') group.contentVerified++;
      else if (entry.contentIntegrity === 'mismatch') group.contentMismatch++;
      else group.contentNotProvided++;
    }
    group[entry.disposition]++;
    group.lastAt = Math.max(group.lastAt, entry.at);
    groupMap.set(key, group);
  }
  const groups = [...groupMap.values()].sort((left, right) => right.period.localeCompare(left.period) ||
    left.keyId.localeCompare(right.keyId, 'en'));
  return { version: 1 as const, scope: 'audit_export_signing_rotation_report' as const, generatedAt: nowMs,
    degraded: read.degraded, partial: read.partial, granularity: query.granularity,
    filters: { keyId: query.keyId, from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString() },
    coverage: { sequence: read.state.sequence, retainedEvents: read.state.entries.length,
      retainedFromId: read.state.entries[0]?.id ?? null, retainedThroughId: read.state.entries.at(-1)?.id ?? null },
    totals: { events: selected.length, signed: selected.filter(entry => entry.kind === 'signed').length,
      verified: selected.filter(entry => entry.kind === 'verified').length,
      valid: selected.filter(entry => entry.kind === 'verified' && entry.valid).length,
      invalid: selected.filter(entry => entry.kind === 'verified' && !entry.valid).length,
      current: selected.filter(entry => entry.disposition === 'current').length,
      grace: selected.filter(entry => entry.disposition === 'grace').length,
      unknown: selected.filter(entry => entry.disposition === 'unknown').length,
      contentVerified: selected.filter(entry => entry.contentIntegrity === 'verified').length,
      contentMismatch: selected.filter(entry => entry.contentIntegrity === 'mismatch').length,
      contentNotProvided: selected.filter(entry => entry.contentIntegrity === 'not_provided').length },
    groups: read.degraded ? [] : groups };
}
