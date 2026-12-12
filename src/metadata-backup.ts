import { normalizeSourceLabels, normalizeSourceLabelsValue, SOURCE_LABEL_LIMITS, type SourceLabelsState } from './source-labels';
import { normalizeRegionalProbes, parseRegionalProbeBatch, REGIONAL_PROBE_LIMITS, type RegionalProbesState } from './regional-probes';
import { PublicError } from './util';

export interface MetadataBackup { version: 1; sourceLabels: SourceLabelsState; regionalProbes: RegionalProbesState }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).length === allowed.length && Object.keys(value).every(key => allowed.includes(key));

export function validateMetadataBackup(value: unknown, nowMs = Date.now()): MetadataBackup {
  const invalid = () => new PublicError('备份元数据格式或版本无效');
  if (!record(value) || !keys(value, ['version', 'sourceLabels', 'regionalProbes']) || value.version !== 1) throw invalid();
  const labels = value.sourceLabels, regional = value.regionalProbes;
  if (!record(labels) || !keys(labels, ['version', 'entries']) || labels.version !== 1 || !record(labels.entries) ||
      Object.keys(labels.entries).length > SOURCE_LABEL_LIMITS.sources || !record(regional) ||
      !keys(regional, ['version', 'observations']) || regional.version !== 1 || !Array.isArray(regional.observations) ||
      regional.observations.length > REGIONAL_PROBE_LIMITS.maxObservations) throw invalid();
  for (const [sourceId, entry] of Object.entries(labels.entries)) {
    if (!/^[\w-]{1,128}$/.test(sourceId) || !record(entry) || !keys(entry, ['group', 'tags', 'updatedAt']) ||
        !Number.isSafeInteger(entry.updatedAt) || Number(entry.updatedAt) < 0 || Number(entry.updatedAt) > nowMs) throw invalid();
    normalizeSourceLabelsValue({ group: entry.group, tags: entry.tags });
  }
  const seen = new Set<string>(), nodes = new Map<string, Map<string, number>>();
  for (const input of regional.observations) {
    if (!record(input) || !Number.isSafeInteger(input.observedAt) || Number(input.observedAt) < 0 ||
        Number(input.observedAt) > nowMs + REGIONAL_PROBE_LIMITS.futureSkewMs) throw invalid();
    let row: ReturnType<typeof parseRegionalProbeBatch>[number];
    try { row = parseRegionalProbeBatch([input], Number(input.observedAt))[0]; } catch { throw invalid(); }
    const key = JSON.stringify([row.nodeId, row.region, row.observedAt]);
    if (seen.has(key)) throw invalid();
    seen.add(key);
    const regions = nodes.get(row.nodeId) || new Map<string, number>();
    regions.set(row.region, (regions.get(row.region) || 0) + 1); nodes.set(row.nodeId, regions);
    if (nodes.size > REGIONAL_PROBE_LIMITS.maxNodes || regions.size > REGIONAL_PROBE_LIMITS.maxRegionsPerNode ||
        regions.get(row.region)! > REGIONAL_PROBE_LIMITS.maxSamplesPerRegion) throw invalid();
  }
  return { version: 1, sourceLabels: normalizeSourceLabels(labels, nowMs), regionalProbes: normalizeRegionalProbes(regional, nowMs) };
}
