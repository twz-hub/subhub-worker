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
interface CircuitState { version: 1; failures: number; openUntil: number; probeUntil: number; lastProbeAt?: number; lastProbeResult?: 'success' | 'failure' }
interface Job {
  version: 1;
  sourceId: string;
  createdAt: number;
  expiresAt: number;
  urlHash: string;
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
const validCircuit = (value: unknown): value is CircuitState => {
  if (!value || typeof value !== 'object') return false;
  const state = value as CircuitState;
  return state.version === 1 && Number.isSafeInteger(state.failures) && state.failures >= 0 && state.failures <= CIRCUIT_FAILURE_LIMIT &&
    Number.isSafeInteger(state.openUntil) && state.openUntil >= 0 && Number.isSafeInteger(state.probeUntil) && state.probeUntil >= 0;
};
const validJob = (value: unknown): value is Job => {
  if (!value || typeof value !== 'object') return false;
  const job = value as Job;
  return job.version === 1 && /^[\w-]{1,128}$/.test(job.sourceId) && Number.isSafeInteger(job.createdAt) &&
    Number.isSafeInteger(job.expiresAt) && Number.isSafeInteger(job.offset) && job.offset >= 0 &&
    /^[a-f0-9]{64}$/.test(job.urlHash) &&
    Number.isSafeInteger(job.parts) && job.parts >= 0 && job.parts <= 100 &&
    (job.total === undefined || Number.isSafeInteger(job.total) && job.total >= 0 && job.total <= MAX_BODY) &&
    (job.phase === 'fetching' || job.phase === 'committing') &&
    (job.partHashes === undefined || Array.isArray(job.partHashes) && job.partHashes.length === job.parts &&
      job.partHashes.every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))) &&
    (job.bodyHash === undefined || /^[a-f0-9]{64}$/.test(job.bodyHash)) &&
    (job.userinfo === null || typeof job.userinfo === 'string' && job.userinfo.length <= 4096);
};

export class ResumableSubscriptionSync {
  private advanceTail: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: ResumableSyncStorage, private readonly clock: () => number = Date.now) {}

  private async clear(job?: Job) {
    const count = Math.max(job?.parts || 0, 100);
    await this.storage.delete([JOB_KEY]);
    await this.storage.delete(Array.from({ length: count }, (_, index) => partKey(index)));
  }

  private async enterCircuit(sourceId: string): Promise<boolean> {
    const key = circuitKey(sourceId), value = await this.storage.get<unknown>(key);
    const state = validCircuit(value) ? value : closedCircuit();
    if (state.failures < CIRCUIT_FAILURE_LIMIT) return false;
    const now = this.clock();
    if (state.openUntil > now) throw new PublicError('订阅来源暂时熔断，请稍后重试');
    if (state.probeUntil > now) throw new PublicError('订阅来源正在进行恢复探测，请稍后重试');
    state.probeUntil = now + CIRCUIT_PROBE_LEASE_MS;
    await this.storage.put({ [key]: state });
    return true;
  }

  private async recordCircuitFailure(sourceId: string, halfOpen: boolean): Promise<void> {
    const key = circuitKey(sourceId), value = await this.storage.get<unknown>(key);
    const state = validCircuit(value) ? value : closedCircuit();
    state.failures = halfOpen ? CIRCUIT_FAILURE_LIMIT : Math.min(CIRCUIT_FAILURE_LIMIT, state.failures + 1);
    state.probeUntil = 0;
    state.openUntil = state.failures >= CIRCUIT_FAILURE_LIMIT ? this.clock() + CIRCUIT_COOLDOWN_MS : 0;
    state.lastProbeAt = this.clock();
    state.lastProbeResult = 'failure';
    await this.storage.put({ [key]: state });
  }

  private async closeCircuit(sourceId: string): Promise<void> {
    const key = circuitKey(sourceId), value = await this.storage.get<unknown>(key);
    if (!validCircuit(value)) return;
    await this.storage.put({ [key]: { ...value, failures: 0, openUntil: 0, probeUntil: 0,
      lastProbeAt: this.clock(), lastProbeResult: 'success' } satisfies CircuitState });
  }

  async discardExpired(): Promise<void> {
    const value = await this.storage.get<unknown>(JOB_KEY);
    if (validJob(value) && value.expiresAt <= this.clock()) await this.clear(value);
  }

  async discardSource(sourceId: string): Promise<boolean> {
    const pending = this.advanceTail.then(async () => {
      const value = await this.storage.get<unknown>(JOB_KEY);
      if (!validJob(value) || value.sourceId !== sourceId) return false;
      await this.clear(value);
      return true;
    });
    this.advanceTail = pending.then(() => undefined, () => undefined);
    return pending;
  }

  async advance(env: Env, sub: Record<string, any>): Promise<{ added: number; removed: number; skipped: number; unchanged?: boolean; retained?: boolean }> {
    const pending = this.advanceTail.then(() => this.advanceOnce(env, sub));
    this.advanceTail = pending.then(() => undefined, () => undefined);
    return pending;
  }

  private async advanceOnce(env: Env, sub: Record<string, any>): Promise<{ added: number; removed: number; skipped: number; unchanged?: boolean; retained?: boolean }> {
    const nowMs = this.clock();
    const sourceId = String(sub.id);
    if (!/^[\w-]{1,128}$/.test(sourceId)) throw new PublicError('订阅来源编号无效');
    const storedJob = await this.storage.get<unknown>(JOB_KEY);
    const urlHash = await sha256(String(sub.url));
    let job = storedJob as Job | undefined;
    if (!validJob(job) || job.expiresAt <= nowMs || job.sourceId !== String(sub.id) || job.urlHash !== urlHash ||
        job.parts > 0 && !job.partHashes) {
      if (storedJob !== undefined) await this.clear(validJob(storedJob) ? storedJob : undefined);
      job = { version: 1, sourceId, createdAt: nowMs, expiresAt: nowMs + RESUMABLE_SYNC_LIMITS.lifetimeMs,
        urlHash,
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
      try { response = await fetchSubscription(env, String(sub.url), { headers }); }
      catch (error) {
        await this.recordCircuitFailure(sourceId, halfOpen);
        throw error;
      }
      const body = response.bytes;
      if (body.byteLength > MAX_BODY) {
        await this.recordCircuitFailure(sourceId, halfOpen);
        await this.clear(job);
        throw new PublicError('远程响应超过 8 MiB 限制，已清除断点并保留现有节点');
      }
      const contentLength = response.headers.get('Content-Length');
      const declaredLength = contentLength === null ? null : /^(?:0|[1-9]\d*)$/.test(contentLength) ? Number(contentLength) : NaN;
      if (declaredLength !== null && (!Number.isSafeInteger(declaredLength) || declaredLength > MAX_BODY || declaredLength !== body.byteLength)) {
        await this.recordCircuitFailure(sourceId, halfOpen);
        await this.clear(job);
        throw new PublicError('订阅服务器响应长度不一致，已丢弃断点并保留现有节点');
      }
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
          userinfo: response.headers.get('subscription-userinfo'), phase: 'committing' };
        await this.storage.put({ ...pieces, [JOB_KEY]: job });
      } else if (response.status === 206) {
        const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') || '');
        const etag = response.headers.get('ETag') || undefined, lastModified = response.headers.get('Last-Modified') || undefined;
        const total = match ? Number(match[3]) : NaN;
        const rangeEnd = match ? Number(match[2]) : NaN;
        const expectedEnd = Math.min(end, total - 1);
        if (job.fullFetch || !match || Number(match[1]) !== job.offset || rangeEnd !== expectedEnd ||
            rangeEnd + 1 !== job.offset + body.byteLength || total > MAX_BODY || total <= rangeEnd ||
            job.etag && job.etag !== etag || !job.etag && job.lastModified && job.lastModified !== lastModified) {
          await this.recordCircuitFailure(sourceId, halfOpen);
          await this.clear(job);
          throw new PublicError('订阅分片响应不一致，已丢弃断点并保留现有节点');
        }
        if (job.offset > 0 && !job.etag && !job.lastModified && !etag && !lastModified) {
          job.fullFetch = true;
          job.phase = 'fetching';
          await this.clear(job);
          await this.storage.put({ [JOB_KEY]: { ...job, offset: 0, parts: 0, total: undefined, partHashes: [], bodyHash: undefined, userinfo: null } });
          return { added: 0, removed: 0, skipped: 0 };
        }
        job.offset += body.byteLength; job.parts++; job.total = Number(match[3]);
        job.partHashes = [...(job.partHashes || []), await sha256Bytes(body)];
        job.etag = etag || job.etag; job.lastModified = lastModified || job.lastModified;
        job.userinfo = response.headers.get('subscription-userinfo') || job.userinfo;
        if (job.parts > 100 || job.offset > MAX_BODY) { await this.clear(job); throw new PublicError('远程响应超过 8 MiB 限制'); }
        const state = job.offset === job.total ? 'committing' : 'fetching';
        job.phase = state;
        if (state === 'committing') job.bodyHash = await sha256Bytes(await this.assemble(job, true, body));
        await this.storage.put({ [partKey(job.parts - 1)]: body, [JOB_KEY]: job });
      } else {
        await this.recordCircuitFailure(sourceId, halfOpen);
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
