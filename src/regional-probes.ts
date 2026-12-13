import { PublicError } from './util';

export interface RegionalProbe {
  nodeId: string;
  region: string;
  observedAt: number;
  status: 'alive' | 'dead' | 'unknown';
  latencyMs: number | null;
}
export interface RegionalProbesState { version: 1; observations: RegionalProbe[] }
export const REGIONAL_PROBE_LIMITS = Object.freeze({ maxBatch: 50, maxNodes: 100, maxRegionsPerNode: 8,
  maxObservations: 500, maxSamplesPerRegion: 20, retentionMs: 7 * 86_400_000, staleAfterMs: 3_600_000, futureSkewMs: 60_000 });
const nodePattern = /^[\w-]{1,128}$/;
const regionPattern = /^[a-z][a-z0-9-]{0,23}$/;
const fields = ['nodeId', 'region', 'observedAt', 'status', 'latencyMs'];

function parseObservation(value: unknown, nowMs: number): RegionalProbe | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== fields.length || Object.keys(row).some(key => !fields.includes(key)) ||
      typeof row.nodeId !== 'string' || !nodePattern.test(row.nodeId) || typeof row.region !== 'string' || !regionPattern.test(row.region) ||
      !Number.isSafeInteger(row.observedAt) || Number(row.observedAt) < nowMs - REGIONAL_PROBE_LIMITS.retentionMs ||
      Number(row.observedAt) > nowMs + REGIONAL_PROBE_LIMITS.futureSkewMs || typeof row.status !== 'string' || !['alive', 'dead', 'unknown'].includes(row.status)) return null;
  if (row.status === 'alive') {
    if (typeof row.latencyMs !== 'number' || !Number.isFinite(row.latencyMs) || row.latencyMs < 0 || row.latencyMs > 120_000) return null;
  } else if (row.latencyMs !== null) return null;
  return { nodeId: row.nodeId, region: row.region, observedAt: Number(row.observedAt), status: row.status as RegionalProbe['status'], latencyMs: row.latencyMs as number | null };
}

function key(row: RegionalProbe): string { return JSON.stringify([row.nodeId, row.region, row.observedAt]); }

export function parseRegionalProbeBatch(value: unknown, nowMs = Date.now()): RegionalProbe[] {
  if (!Array.isArray(value) || !value.length || value.length > REGIONAL_PROBE_LIMITS.maxBatch) throw new PublicError('地区探针批次需为 1–50 条结果');
  const result: RegionalProbe[] = [], seen = new Set<string>();
  for (const input of value) {
    const row = parseObservation(input, nowMs);
    if (!row || seen.has(key(row))) throw new PublicError('地区探针结果字段无效或重复');
    seen.add(key(row)); result.push(row);
  }
  return result;
}

export function normalizeRegionalProbes(input: unknown, nowMs = Date.now()): RegionalProbesState {
  const state: RegionalProbesState = { version: 1, observations: [] };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return state;
  const raw = input as Record<string, unknown>;
  if (raw.version !== 1 || !Array.isArray(raw.observations) || raw.observations.length > REGIONAL_PROBE_LIMITS.maxObservations) return state;
  const rows = raw.observations.map(row => parseObservation(row, nowMs)).filter((row): row is RegionalProbe => row !== null)
    .sort((first, second) => second.observedAt - first.observedAt || key(first).localeCompare(key(second)));
  const nodes = new Map<string, Map<string, number>>(), seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(key(row))) continue;
    const regions = nodes.get(row.nodeId) || new Map<string, number>();
    if (!nodes.has(row.nodeId) && nodes.size >= REGIONAL_PROBE_LIMITS.maxNodes ||
        !regions.has(row.region) && regions.size >= REGIONAL_PROBE_LIMITS.maxRegionsPerNode ||
        (regions.get(row.region) || 0) >= REGIONAL_PROBE_LIMITS.maxSamplesPerRegion) continue;
    regions.set(row.region, (regions.get(row.region) || 0) + 1); nodes.set(row.nodeId, regions);
    seen.add(key(row)); state.observations.push(row);
  }
  return state;
}

export function applyRegionalProbes(input: RegionalProbesState, batch: unknown, nowMs = Date.now()): RegionalProbesState {
  const incoming = parseRegionalProbeBatch(batch, nowMs), state = normalizeRegionalProbes(input, nowMs);
  const observations = new Map(state.observations.map(row => [key(row), row]));
  const nodes = new Map<string, Set<string>>();
  for (const row of [...state.observations, ...incoming]) {
    const regions = nodes.get(row.nodeId) || new Set<string>();
    regions.add(row.region); nodes.set(row.nodeId, regions);
    if (nodes.size > REGIONAL_PROBE_LIMITS.maxNodes || regions.size > REGIONAL_PROBE_LIMITS.maxRegionsPerNode) throw new PublicError('地区探针节点或地区容量已满');
  }
  for (const row of incoming) {
    const existing = observations.get(key(row));
    if (existing && (existing.status !== row.status || existing.latencyMs !== row.latencyMs)) throw new PublicError('地区探针同一时刻结果冲突');
    observations.set(key(row), row);
  }
  const latest = [...observations.values()].sort((first, second) => second.observedAt - first.observedAt || key(first).localeCompare(key(second)))
    .slice(0, REGIONAL_PROBE_LIMITS.maxObservations);
  return normalizeRegionalProbes({ version: 1, observations: latest }, nowMs);
}

export function regionalProbeReport(input: RegionalProbesState, nodeIds: string[], nowMs = Date.now()) {
  if (!Array.isArray(nodeIds) || nodeIds.length > REGIONAL_PROBE_LIMITS.maxNodes ||
      nodeIds.some(nodeId => typeof nodeId !== 'string' || !nodePattern.test(nodeId)) || new Set(nodeIds).size !== nodeIds.length) throw new PublicError('地区探针节点选择无效');
  const state = normalizeRegionalProbes(input, nowMs);
  const nodes = nodeIds.map(nodeId => {
    const selected = state.observations.filter(row => row.nodeId === nodeId);
    const regions = [...new Set(selected.map(row => row.region))].sort().map(region => {
      const samples = selected.filter(row => row.region === region), latest = samples[0];
      const measured = samples.filter(row => row.status !== 'unknown'), alive = measured.filter(row => row.status === 'alive');
      const stale = nowMs - latest.observedAt > REGIONAL_PROBE_LIMITS.staleAfterMs;
      return { region, samples: samples.length, measuredSamples: measured.length, unknownSamples: samples.length - measured.length,
        successRatePercent: measured.length ? Math.round(alive.length * 1000 / measured.length) / 10 : null,
        latestAt: new Date(latest.observedAt).toISOString(), latestStatus: stale ? 'unknown' : latest.status,
        latestLatencyMs: stale ? null : latest.latencyMs, stale };
    });
    return { nodeId, regions, coverage: regions.length ? regions.every(region => region.stale) ? 'stale' : 'reported' : 'unknown' };
  });
  return { version: 1, scope: 'admin_reported_unverified_regional_observations', generatedAt: new Date(nowMs).toISOString(),
    limits: REGIONAL_PROBE_LIMITS, nodes, summary: { nodeCount: nodes.length, reportedNodes: nodes.filter(node => node.coverage === 'reported').length,
      staleNodes: nodes.filter(node => node.coverage === 'stale').length, unknownNodes: nodes.filter(node => node.coverage === 'unknown').length } };
}
