import type { Env } from './types';
import { fetchSubscription, MAX_BODY } from './fetch';
import { syncSubscriptionContent } from './store';
import { isQuotaError } from './scheduler';
import { PublicError, sha256 } from './util';

async function sha256Bytes(value: Uint8Array): Promise<string> {
  const bytes = new Uint8Array(value.byteLength);
  bytes.set(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes.buffer);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export interface ResumableSyncStorage {
  get<Value>(key: string): Promise<Value | undefined>;
  put(values: Record<string, unknown>): Promise<void>;
  delete(keys: string[]): Promise<unknown>;
}

export const RESUMABLE_SYNC_LIMITS = Object.freeze({ chunkBytes: 96 * 1024, lifetimeMs: 48 * 3600_000 });
const JOB_KEY = 'remote-sync:job';
const PART_PREFIX = 'remote-sync:part:';
const CIRCUIT_PREFIX = 'remote-sync:circuit:';
const CIRCUIT_FAILURE_LIMIT = 3;
const CIRCUIT_COOLDOWN_MS = 5 * 60_000;
const CIRCUIT_PROBE_LEASE_MS = 30_000;
const MAX_CIRCUIT_STATE_BYTES = 128 * 1024;
const MAX_USERINFO_LENGTH = 4096;
interface CircuitState { version: 1; failures: number; openUntil: number; probeUntil: number; lastProbeAt?: number; lastProbeResult?: 'success' | 'failure' }
interface Job {
  version: 1;
  sourceId: string;
  createdAt: number;
  expiresAt: number;
  urlHash: string;
  baselineHash?: string;
  offset: number;
  parts: number;
  total?: number;
  etag?: string;
  lastModified?: string;
  userinfo: string | null;
  phase: 'fetching' | 'committing';
  fullFetch?: boolean;
  partHashes?: string[];
  bodyHash?: string;
}

const partKey = (index: number) => `${PART_PREFIX}${index}`;
const circuitKey = (sourceId: string) => `${CIRCUIT_PREFIX}${sourceId}`;
const closedCircuit = (): CircuitState => ({ version: 1, failures: 0, openUntil: 0, probeUntil: 0 });
const validCircuit = (value: unknown, nowMs = Date.now()): value is CircuitState => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) return false;
  const state = value as CircuitState;
  const keys = Object.keys(state);
  if (keys.some(key => !['version', 'failures', 'openUntil', 'probeUntil', 'lastProbeAt', 'lastProbeResult'].includes(key)) ||
      keys.includes('lastProbeAt') !== keys.includes('lastProbeResult')) return false;
  const timestampsValid = Number.isSafeInteger(state.openUntil) && state.openUntil >= 0 &&
    state.openUntil <= Math.min(8_640_000_000_000_000, nowMs + CIRCUIT_COOLDOWN_MS) &&
    Number.isSafeInteger(state.probeUntil) && state.probeUntil >= 0 &&
    state.probeUntil <= Math.min(8_640_000_000_000_000, nowMs + CIRCUIT_PROBE_LEASE_MS);
  const shapeValid = state.version === 1 && Number.isSafeInteger(state.failures) && state.failures >= 0 &&
    state.failures <= CIRCUIT_FAILURE_LIMIT && timestampsValid;
  if (!shapeValid) return false;
  if (state.failures < CIRCUIT_FAILURE_LIMIT && (state.openUntil !== 0 || state.probeUntil !== 0) ||
      state.failures === CIRCUIT_FAILURE_LIMIT && state.openUntil === 0 ||
      state.probeUntil > 0 && state.failures !== CIRCUIT_FAILURE_LIMIT) return false;
  if (keys.includes('lastProbeAt')) {
    const probeAt = (state as CircuitState).lastProbeAt;
    const result = (state as CircuitState).lastProbeResult;
    if (!Number.isSafeInteger(probeAt) || Number(probeAt) < 0 || Number(probeAt) > nowMs ||
        result !== 'success' && result !== 'failure' || result === 'success' && state.failures !== 0 ||
        result === 'failure' && state.failures === 0) return false;
  }
  return true;
};
const validSourceId = (value: string) => /^[\w-]{1,128}$/.test(value);

export interface ResumableCircuitRepairPreview {
  version: 1;
  scope: 'resumable_subscription_sync_circuit_repair';
  sourceId: string;
  state: 'missing' | 'closed' | 'open' | 'half_open' | 'half_open_ready' | 'corrupt';
  failures: number | null;
  openUntil: number | null;
  probeUntil: number | null;
  canRepair: boolean;
  expectedStateSha256: string | null;
}
const validJob = (value: unknown, nowMs = Date.now()): value is Job => {
  if (!value || typeof value !== 'object') return false;
  const job = value as Job;
  const timestampValid = Number.isSafeInteger(nowMs) && nowMs >= 0 && nowMs <= 8_640_000_000_000_000 &&
    Number.isSafeInteger(job.createdAt) && job.createdAt >= 0 && job.createdAt <= nowMs &&
    Number.isSafeInteger(job.expiresAt) && job.expiresAt === job.createdAt + RESUMABLE_SYNC_LIMITS.lifetimeMs &&
    job.expiresAt <= 8_640_000_000_000_000;
  const offsetValid = Number.isSafeInteger(job.offset) && job.offset >= 0 && job.offset <= MAX_BODY;
  const partsValid = Number.isSafeInteger(job.parts) && job.parts >= 0 && job.parts <= 100;
  const totalValid = job.total === undefined || Number.isSafeInteger(job.total) && job.total >= job.offset && job.total <= MAX_BODY;
  const hashesValid = Array.isArray(job.partHashes) && job.partHashes.length === job.parts &&
    job.partHashes.every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash));
  const bodyHashValid = typeof job.bodyHash === 'string' && /^[a-f0-9]{64}$/.test(job.bodyHash);
  const fetchingShape = job.phase === 'fetching' && (
    job.offset === 0 && job.parts === 0 && (job.total === undefined || job.total === 0) &&
      (job.partHashes === undefined || job.partHashes.length === 0) && !job.bodyHash ||
    job.parts > 0 && job.total !== undefined && job.offset < job.total &&
      job.offset === job.parts * RESUMABLE_SYNC_LIMITS.chunkBytes && hashesValid && !job.fullFetch
  );
  const committingShape = job.phase === 'committing' && job.total !== undefined && job.offset === job.total &&
    hashesValid && bodyHashValid;
  const commonValid = job.version === 1 && /^[\w-]{1,128}$/.test(job.sourceId) && timestampValid && offsetValid && partsValid &&
    /^[a-f0-9]{64}$/.test(job.urlHash) &&
    totalValid && (job.fullFetch === undefined || typeof job.fullFetch === 'boolean') &&
    (job.phase === 'fetching' || job.phase === 'committing') &&
    (job.userinfo === null || typeof job.userinfo === 'string' && job.userinfo.length <= MAX_USERINFO_LENGTH);
  return commonValid && (fetchingShape || committingShape);
};

export class ResumableSubscriptionSync {
  private advanceTail: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: ResumableSyncStorage, private readonly clock: () => number = Date.now) {}

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.advanceTail.then(operation);
    this.advanceTail = pending.then(() => undefined, () => undefined);
    return pending;
  }

  private async stateFingerprint(sourceId: string, value: unknown): Promise<string> {
    let serialized: string;
    try { serialized = JSON.stringify(value) ?? ''; }
    catch { throw new PublicError('订阅来源熔断状态损坏，拒绝读取'); }
    if (new TextEncoder().encode(serialized).byteLength > MAX_CIRCUIT_STATE_BYTES) {
      throw new PublicError('订阅来源熔断状态损坏，拒绝读取');
    }
    return sha256('subhub.resumable-sync-circuit.v1\n' + sourceId + '\n' + serialized);
  }

  private async readCircuit(sourceId: string): Promise<{ value: unknown; state: CircuitState }> {
    const value = await this.storage.get<unknown>(circuitKey(sourceId));
    if (value === undefined) return { value, state: closedCircuit() };
    if (!validCircuit(value, this.clock())) throw new PublicError('订阅来源熔断状态损坏，已阻止远程请求');
    return { value, state: value };
  }

  async circuitRepairPreview(sourceId: string): Promise<ResumableCircuitRepairPreview> {
    if (!validSourceId(sourceId)) throw new PublicError('订阅来源编号无效');
    return this.serialize(async () => {
      const value = await this.storage.get<unknown>(circuitKey(sourceId));
      if (value === undefined) return { version: 1, scope: 'resumable_subscription_sync_circuit_repair', sourceId,
        state: 'missing', failures: 0, openUntil: 0, probeUntil: 0, canRepair: false, expectedStateSha256: null };
      if (validCircuit(value, this.clock())) {
        const state = value.failures < CIRCUIT_FAILURE_LIMIT ? 'closed' as const : value.probeUntil > this.clock()
          ? 'half_open' as const : value.openUntil > this.clock() ? 'open' as const : 'half_open_ready' as const;
        return { version: 1, scope: 'resumable_subscription_sync_circuit_repair', sourceId, state,
          failures: value.failures, openUntil: value.openUntil, probeUntil: value.probeUntil,
          canRepair: false, expectedStateSha256: null };
      }
      return { version: 1, scope: 'resumable_subscription_sync_circuit_repair', sourceId, state: 'corrupt',
        failures: null, openUntil: null, probeUntil: null, canRepair: true,
        expectedStateSha256: await this.stateFingerprint(sourceId, value) };
    });
  }

  async repairCircuit(sourceId: string, expectedStateSha256: string): Promise<{ repaired: true; sourceId: string; state: 'closed' }> {
    if (!validSourceId(sourceId) || !/^[a-f0-9]{64}$/.test(expectedStateSha256)) throw new PublicError('订阅来源熔断修复确认无效');
    return this.serialize(async () => {
      const value = await this.storage.get<unknown>(circuitKey(sourceId));
      if (value === undefined || validCircuit(value, this.clock())) throw new PublicError('熔断状态已恢复或变化，请重新预览');
      if (await this.stateFingerprint(sourceId, value) !== expectedStateSha256) throw new PublicError('熔断状态预览已过期，请重新预览');
      await this.storage.put({ [circuitKey(sourceId)]: closedCircuit() });
      return { repaired: true, sourceId, state: 'closed' };
    });
  }

  private async clear(job?: Job) {
    const count = Math.max(job?.parts || 0, 100);
    await this.storage.delete([JOB_KEY, ...Array.from({ length: count }, (_, index) => partKey(index))]);
  }

  private async enterCircuit(sourceId: string): Promise<boolean> {
    const key = circuitKey(sourceId), { state } = await this.readCircuit(sourceId);
    if (state.failures < CIRCUIT_FAILURE_LIMIT) return false;
    const now = this.clock();
    if (state.openUntil > now) throw new PublicError('订阅来源暂时熔断，请稍后重试');
    if (state.probeUntil > now) throw new PublicError('订阅来源正在进行恢复探测，请稍后重试');
    state.probeUntil = now + CIRCUIT_PROBE_LEASE_MS;
    await this.storage.put({ [key]: state });
    return true;
  }

  private async recordCircuitFailure(sourceId: string, halfOpen: boolean): Promise<void> {
    const key = circuitKey(sourceId), { state } = await this.readCircuit(sourceId);
    state.failures = halfOpen ? CIRCUIT_FAILURE_LIMIT : Math.min(CIRCUIT_FAILURE_LIMIT, state.failures + 1);
    state.probeUntil = 0;
    state.openUntil = state.failures >= CIRCUIT_FAILURE_LIMIT ? this.clock() + CIRCUIT_COOLDOWN_MS : 0;
    state.lastProbeAt = this.clock();
    state.lastProbeResult = 'failure';
    await this.storage.put({ [key]: state });
  }

  private async closeCircuit(sourceId: string): Promise<void> {
    const key = circuitKey(sourceId), { value, state } = await this.readCircuit(sourceId);
    if (value === undefined) return;
    await this.storage.put({ [key]: { ...state, failures: 0, openUntil: 0, probeUntil: 0,
      lastProbeAt: this.clock(), lastProbeResult: 'success' } satisfies CircuitState });
  }

  async discardExpired(): Promise<void> {
    return this.serialize(async () => {
      const value = await this.storage.get<unknown>(JOB_KEY);
      if (validJob(value, this.clock()) && value.expiresAt <= this.clock()) await this.clear(value);
    });
  }

  async discardSource(sourceId: string): Promise<boolean> {
    return this.serialize(async () => {
      const value = await this.storage.get<unknown>(JOB_KEY);
      if (!value || typeof value !== 'object' || (value as { sourceId?: unknown }).sourceId !== sourceId) return false;
      await this.clear(validJob(value, this.clock()) ? value : undefined);
      return true;
    });
  }

  async advance(env: Env, sub: Record<string, any>): Promise<{ added: number; removed: number; skipped: number; unchanged?: boolean; retained?: boolean }> {
    return this.serialize(() => this.advanceOnce(env, sub));
  }

  private async advanceOnce(env: Env, sub: Record<string, any>): Promise<{ added: number; removed: number; skipped: number; unchanged?: boolean; retained?: boolean }> {
    const nowMs = this.clock();
    const sourceId = String(sub.id);
    if (!validSourceId(sourceId)) throw new PublicError('订阅来源编号无效');
    const storedJob = await this.storage.get<unknown>(JOB_KEY);
    const urlHash = await sha256(String(sub.url));
    const baselineHash = await sha256(JSON.stringify([sub.content_hash, sub.node_ids]));
    let job = storedJob as Job | undefined;
    if (!validJob(job, nowMs) || job.expiresAt <= nowMs || job.sourceId !== sourceId || job.urlHash !== urlHash ||
        job.baselineHash !== baselineHash || job.parts > 0 && !job.partHashes) {
      await this.assertCircuitHealthy(sourceId);
      if (storedJob !== undefined) await this.clear(validJob(storedJob, nowMs) ? storedJob : undefined);
      job = { version: 1, sourceId, createdAt: nowMs, expiresAt: nowMs + RESUMABLE_SYNC_LIMITS.lifetimeMs,
        urlHash, baselineHash,
        offset: 0, parts: 0, userinfo: null, phase: 'fetching' } satisfies Job;
      await this.storage.put({ [JOB_KEY]: job });
    }
    if (job.phase === 'fetching') {
      const halfOpen = await this.enterCircuit(sourceId);
      const end = Math.min(MAX_BODY - 1, job.offset + RESUMABLE_SYNC_LIMITS.chunkBytes - 1);
      const headers = new Headers();
      if (!job.fullFetch) headers.set('Range', `bytes=${job.offset}-${end}`);
      const validator = job.etag || job.lastModified;
      if (job.offset && validator && !job.fullFetch) headers.set('If-Range', validator);
      let response;
      try { response = await fetchSubscription(env, String(sub.url), { headers, allowPartialUtf8: true }); }
      catch (error) {
        await this.recordCircuitFailure(sourceId, halfOpen);
        env.CLOUD?.recordSourceSync?.(sourceId, isQuotaError(error) ? 'quota_limited' : 'fetch_failed');
        throw error;
      }
      const body = response.bytes;
      if (body.byteLength > MAX_BODY) {
        await this.recordCircuitFailure(sourceId, halfOpen);
        env.CLOUD?.recordSourceSync?.(sourceId, 'fetch_failed');
        await this.clear(job);
        throw new PublicError('远程响应超过 8 MiB 限制，已清除断点并保留现有节点');
      }
      const contentLength = response.headers.get('Content-Length');
      const declaredLength = contentLength === null ? null : /^(?:0|[1-9]\d*)$/.test(contentLength) ? Number(contentLength) : NaN;
      if (declaredLength !== null && (!Number.isSafeInteger(declaredLength) || declaredLength > MAX_BODY || declaredLength !== body.byteLength)) {
        await this.recordCircuitFailure(sourceId, halfOpen);
        env.CLOUD?.recordSourceSync?.(sourceId, 'fetch_failed');
        await this.clear(job);
        throw new PublicError('订阅服务器响应长度不一致，已丢弃断点并保留现有节点');
      }
      const trafficHeader = response.headers.get('subscription-userinfo');
      const userinfo = trafficHeader && trafficHeader.length <= MAX_USERINFO_LENGTH ? trafficHeader : null;
      if (response.status === 200) {
        await this.clear(job);
        const pieces: Record<string, unknown> = {};
        const partHashes: string[] = [];
        for (let start = 0, index = 0; start < body.byteLength; start += RESUMABLE_SYNC_LIMITS.chunkBytes, index++) {
          const part = body.slice(start, start + RESUMABLE_SYNC_LIMITS.chunkBytes);
          pieces[partKey(index)] = part;
          partHashes.push(await sha256Bytes(part));
        }
        job = { ...job, offset: body.byteLength, parts: Math.ceil(body.byteLength / RESUMABLE_SYNC_LIMITS.chunkBytes),
          total: body.byteLength, partHashes, bodyHash: await sha256Bytes(body),
          userinfo, phase: 'committing' };
        await this.storage.put({ ...pieces, [JOB_KEY]: job });
      } else if (response.status === 206) {
        const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') || '');
        const tag = response.headers.get('ETag'), modified = response.headers.get('Last-Modified');
        const etag = tag && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(tag) ? tag : undefined;
        const lastModified = !etag && modified && Number.isFinite(Date.parse(modified)) ? modified : undefined;
        const total = match ? Number(match[3]) : NaN;
        const rangeEnd = match ? Number(match[2]) : NaN;
        const expectedEnd = Math.min(end, total - 1);
        if (job.fullFetch || !match || Number(match[1]) !== job.offset || rangeEnd !== expectedEnd ||
            rangeEnd + 1 !== job.offset + body.byteLength || total > MAX_BODY || total <= rangeEnd ||
            job.total !== undefined && job.total !== total ||
            job.etag && job.etag !== etag || !job.etag && job.lastModified && job.lastModified !== lastModified) {
          await this.recordCircuitFailure(sourceId, halfOpen);
          env.CLOUD?.recordSourceSync?.(sourceId, 'fetch_failed');
          await this.clear(job);
          throw new PublicError('订阅分片响应不一致，已丢弃断点并保留现有节点');
        }
        if (job.offset > 0 && !validator) {
          job.fullFetch = true;
          job.phase = 'fetching';
          await this.clear(job);
          await this.storage.put({ [JOB_KEY]: { ...job, offset: 0, parts: 0, total: undefined, partHashes: [], bodyHash: undefined, userinfo: null } });
          return { added: 0, removed: 0, skipped: 0 };
        }
        job.offset += body.byteLength; job.parts++; job.total = Number(match[3]);
        job.partHashes = [...(job.partHashes || []), await sha256Bytes(body)];
        job.etag = etag || job.etag; job.lastModified = lastModified || job.lastModified;
        job.userinfo = userinfo || job.userinfo;
        if (job.parts > 100 || job.offset > MAX_BODY) { await this.clear(job); throw new PublicError('远程响应超过 8 MiB 限制'); }
        const state = job.offset === job.total ? 'committing' : 'fetching';
        job.phase = state;
        if (state === 'committing') job.bodyHash = await sha256Bytes(await this.assemble(job, true, body));
        await this.storage.put({ [partKey(job.parts - 1)]: body, [JOB_KEY]: job });
      } else {
        await this.recordCircuitFailure(sourceId, halfOpen);
        env.CLOUD?.recordSourceSync?.(sourceId, 'fetch_failed');
        await this.clear(job);
        throw new PublicError('订阅服务器不支持有效的分片响应');
      }
      await this.closeCircuit(sourceId);
      return { added: 0, removed: 0, skipped: 0 };
    }
    const bytes = await this.assemble(job);
    if (job.bodyHash && await sha256Bytes(bytes) !== job.bodyHash) {
      await this.clear(job);
      throw new PublicError('订阅正文校验失败，已保留现有节点');
    }
    let body: string;
    try { body = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch {
      await this.clear(job);
      await this.recordCircuitFailure(sourceId, false);
      throw new PublicError('订阅正文编码无效，已保留现有节点');
    }
    let result;
    try { result = await syncSubscriptionContent(env, sub, body, job.userinfo); }
    catch (error) {
      if (!isQuotaError(error)) await this.clear(job);
      throw error;
    }
    await this.clear(job);
    return result;
  }

  private async assertCircuitHealthy(sourceId: string): Promise<void> {
    await this.readCircuit(sourceId);
  }

  private async assemble(job: Job, validateHashes = true, pendingPart?: Uint8Array): Promise<Uint8Array> {
    const pieces: Uint8Array[] = [];
    let offset = 0;
    for (let index = 0; index < job.parts; index++) {
      const part = index === job.parts - 1 && pendingPart ? pendingPart : await this.storage.get<unknown>(partKey(index));
      if (!(part instanceof Uint8Array) || part.byteLength === 0 || part.byteLength > RESUMABLE_SYNC_LIMITS.chunkBytes ||
          validateHashes && job.partHashes && await sha256Bytes(part) !== job.partHashes[index]) {
        await this.clear(job);
        throw new PublicError('订阅分片状态损坏，已保留现有节点');
      }
      if (offset + part.byteLength > (job.total ?? MAX_BODY)) {
        await this.clear(job);
        throw new PublicError('订阅分片长度校验失败，已保留现有节点');
      }
      pieces.push(part);
      offset += part.byteLength;
    }
    if (offset !== job.total || offset !== job.offset) {
      await this.clear(job);
      throw new PublicError('订阅分片长度校验失败，已保留现有节点');
    }
    const bytes = new Uint8Array(offset);
    let position = 0;
    for (const part of pieces) { bytes.set(part, position); position += part.byteLength; }
    return bytes;
  }
}
