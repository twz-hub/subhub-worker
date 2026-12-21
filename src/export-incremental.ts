import type { NodeRecord } from './types';
import { PublicError, textEncoder } from './util';

export type IncrementalExportTarget = 'clash' | 'singbox' | 'base64' | 'links';
export const EXPORT_MANIFEST_LIMITS = Object.freeze({ nodes: 5000, pageSize: 100, nodeBytes: 65_536, policyVersion: 128 });
export interface NodeExportManifest {
  version: 1;
  target: IncrementalExportTarget;
  policyVersion: string;
  etag: string;
  nodeCount: number;
  entries: Array<{ id: string; etag: string }>;
}

const targets = new Set<IncrementalExportTarget>(['clash', 'singbox', 'base64', 'links']);
const invalid = () => new PublicError('导出增量清单无效');

function canonical(value: unknown, depth = 0): string {
  if (depth > 16) throw invalid();
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw invalid();
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(item => canonical(item, depth + 1)).join(',') + ']';
  if (typeof value !== 'object') throw invalid();
  const record = value as Record<string, unknown>;
  return '{' + Object.keys(record).sort().map(key => JSON.stringify(key) + ':' + canonical(record[key], depth + 1)).join(',') + '}';
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function projection(value: unknown): { id: string; value: Record<string, unknown> } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const node = value as Record<string, unknown>;
  if (typeof node.id !== 'string' || !/^[\w-]{1,128}$/.test(node.id)) throw invalid();
  const fields = ['name', 'detail', 'type', 'server', 'port', 'fingerprint', 'country', 'status', 'latency_ms',
    'fail_reason', 'disabled', 'pinned', 'node_group', 'export_groups'] as const;
  const output: Record<string, unknown> = {};
  for (const field of fields) if (Object.hasOwn(node, field)) output[field] = node[field];
  const serialized = canonical(output);
  if (textEncoder.encode(serialized).byteLength > EXPORT_MANIFEST_LIMITS.nodeBytes) throw invalid();
  return { id: node.id, value: output };
}

export async function buildNodeExportManifest(input: unknown, target: IncrementalExportTarget, policyVersion = ''): Promise<NodeExportManifest> {
  if (!Array.isArray(input) || input.length > EXPORT_MANIFEST_LIMITS.nodes || !targets.has(target) ||
      typeof policyVersion !== 'string' || policyVersion.length > EXPORT_MANIFEST_LIMITS.policyVersion || /[\u0000-\u001f\u007f]/.test(policyVersion)) throw invalid();
  const rows = input.map(projection).sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw invalid();
  const entries = await Promise.all(rows.map(async row => ({ id: row.id,
    etag: await sha256(target + '\n' + policyVersion + '\n' + canonical(row.value)) })));
  const etag = '"' + await sha256(target + '\n' + policyVersion + '\n' + entries.map(row => row.id + ':' + row.etag).join('\n')) + '"';
  return { version: 1, target, policyVersion, etag, nodeCount: entries.length, entries };
}

export function diffNodeExportManifests(previous: unknown, current: unknown) {
  const before = validateManifest(previous), after = validateManifest(current);
  const compatible = before.target === after.target && before.policyVersion === after.policyVersion;
  const oldEntries = new Map(before.entries.map(entry => [entry.id, entry.etag]));
  const newEntries = new Map(after.entries.map(entry => [entry.id, entry.etag]));
  const added = [...newEntries.keys()].filter(id => !oldEntries.has(id)).sort();
  const removed = [...oldEntries.keys()].filter(id => !newEntries.has(id)).sort();
  const updated = compatible ? [...newEntries.keys()].filter(id => oldEntries.has(id) && oldEntries.get(id) !== newEntries.get(id)).sort() : [];
  return { version: 1 as const, compatible, etag: after.etag, nodeCount: after.nodeCount,
    added, updated, removed, unchanged: compatible ? after.nodeCount - added.length - updated.length : 0,
    counts: { added: added.length, updated: updated.length, removed: removed.length,
      unchanged: compatible ? after.nodeCount - added.length - updated.length : 0 } };
}

function validateManifest(input: unknown): NodeExportManifest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const value = input as Record<string, unknown>;
  if (value.version !== 1 || !targets.has(value.target as IncrementalExportTarget) || typeof value.policyVersion !== 'string' ||
      value.policyVersion.length > EXPORT_MANIFEST_LIMITS.policyVersion || !/^"[a-f0-9]{64}"$/.test(String(value.etag)) ||
      !Number.isSafeInteger(value.nodeCount) || Number(value.nodeCount) < 0 || Number(value.nodeCount) > EXPORT_MANIFEST_LIMITS.nodes ||
      !Array.isArray(value.entries) || value.entries.length !== value.nodeCount) throw invalid();
  const entries = value.entries as Array<Record<string, unknown>>;
  const ids = new Set<string>();
  let previousId = '';
  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string' || !/^[\w-]{1,128}$/.test(entry.id) || ids.has(entry.id) ||
        entry.id <= previousId || typeof entry.etag !== 'string' || !/^[a-f0-9]{64}$/.test(entry.etag)) throw invalid();
    ids.add(entry.id);
    previousId = entry.id;
  }
  return value as unknown as NodeExportManifest;
}

export function pageExportManifest(input: unknown, after = '', limit = 100) {
  const manifest = validateManifest(input);
  if (typeof after !== 'string' || after.length > 128 || after && !/^[\w-]{1,128}$/.test(after) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > EXPORT_MANIFEST_LIMITS.pageSize) throw invalid();
  const entries = manifest.entries.filter(entry => entry.id > after).slice(0, limit);
  const hasMore = manifest.entries.some(entry => entry.id > (entries[entries.length - 1]?.id || after));
  return { version: 1 as const, etag: manifest.etag, nodeCount: manifest.nodeCount, entries,
    nextCursor: hasMore ? entries[entries.length - 1]?.id ?? null : null };
}

export type ExportNodeForManifest = NodeRecord;
