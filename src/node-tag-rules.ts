import type { NodeRecord } from './types';
import { PublicError } from './util';

export interface NodeTagMatch {
  country?: string;
  protocol?: string;
  status?: 'alive' | 'dead' | 'unknown' | 'checking';
  pinned?: boolean;
  sourceKind?: 'manual' | 'subscription';
  minLatencyMs?: number;
  maxLatencyMs?: number;
}

export interface NodeTagRule { id: string; tag: string; match: NodeTagMatch }
export interface NodeTagPolicy { version: 1; enabled: boolean; rules: NodeTagRule[] }

export const NODE_TAG_RULE_LIMITS = Object.freeze({ rules: 32, tagsPerNode: 16, nodes: 5000, idLength: 32, tagLength: 32 });
const validStatuses = new Set(['alive', 'dead', 'unknown', 'checking']);
const validProtocols = new Set(['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls', 'http', 'socks5', 'snell']);
const empty = (): NodeTagPolicy => ({ version: 1, enabled: false, rules: [] });
const invalid = () => new PublicError('节点标签规则无效');
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function validateMatch(input: unknown): NodeTagMatch {
  if (!record(input)) throw invalid();
  const allowed = ['country', 'protocol', 'status', 'pinned', 'sourceKind', 'minLatencyMs', 'maxLatencyMs'];
  if (Object.keys(input).some(key => !allowed.includes(key)) || !Object.keys(input).length) throw invalid();
  const match: NodeTagMatch = {};
  if (Object.hasOwn(input, 'country')) {
    if (typeof input.country !== 'string' || !/^[A-Za-z]{2}$/.test(input.country)) throw invalid();
    match.country = input.country.toUpperCase();
  }
  if (Object.hasOwn(input, 'protocol')) {
    if (typeof input.protocol !== 'string' || !validProtocols.has(input.protocol.toLowerCase())) throw invalid();
    match.protocol = input.protocol.toLowerCase();
  }
  if (Object.hasOwn(input, 'status')) {
    if (typeof input.status !== 'string' || !validStatuses.has(input.status)) throw invalid();
    match.status = input.status as NodeTagMatch['status'];
  }
  if (Object.hasOwn(input, 'pinned')) {
    if (typeof input.pinned !== 'boolean') throw invalid();
    match.pinned = input.pinned;
  }
  if (Object.hasOwn(input, 'sourceKind')) {
    if (input.sourceKind !== 'manual' && input.sourceKind !== 'subscription') throw invalid();
    match.sourceKind = input.sourceKind;
  }
  for (const key of ['minLatencyMs', 'maxLatencyMs'] as const) {
    if (!Object.hasOwn(input, key)) continue;
    const value = input[key];
    if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > 120_000) throw invalid();
    match[key] = Number(value);
  }
  if (match.minLatencyMs !== undefined && match.maxLatencyMs !== undefined && match.minLatencyMs > match.maxLatencyMs) throw invalid();
  return match;
}

export function validateNodeTagPolicy(input: unknown): NodeTagPolicy {
  if (!record(input) || !exact(input, ['version', 'enabled', 'rules']) || input.version !== 1 || typeof input.enabled !== 'boolean' ||
      !Array.isArray(input.rules) || input.rules.length > NODE_TAG_RULE_LIMITS.rules) throw invalid();
  const ids = new Set<string>();
  const rules = input.rules.map(value => {
    if (!record(value) || !exact(value, ['id', 'tag', 'match']) || typeof value.id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,32}$/.test(value.id) || ids.has(value.id) || typeof value.tag !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,32}$/.test(value.tag)) throw invalid();
    ids.add(value.id);
    return { id: value.id, tag: value.tag, match: validateMatch(value.match) };
  });
  return { version: 1, enabled: input.enabled, rules };
}

export function normalizeNodeTagPolicy(input: unknown): NodeTagPolicy {
  try { return validateNodeTagPolicy(input); } catch { return empty(); }
}

function matches(node: NodeRecord, match: NodeTagMatch): boolean {
  const latency = typeof node.latency_ms === 'number' && Number.isFinite(node.latency_ms) && node.latency_ms >= 0
    ? node.latency_ms : null;
  if (match.country !== undefined && String(node.country || '').toUpperCase() !== match.country) return false;
  if (match.protocol !== undefined && String(node.type || '').toLowerCase() !== match.protocol) return false;
  if (match.status !== undefined && node.status !== match.status) return false;
  if (match.pinned !== undefined && Boolean(node.pinned) !== match.pinned) return false;
  if (match.sourceKind !== undefined && (String(node.source || '').startsWith('sub:') ? 'subscription' : 'manual') !== match.sourceKind) return false;
  if ((match.minLatencyMs !== undefined || match.maxLatencyMs !== undefined) && latency === null) return false;
  if (match.minLatencyMs !== undefined && latency! < match.minLatencyMs) return false;
  if (match.maxLatencyMs !== undefined && latency! > match.maxLatencyMs) return false;
  return true;
}

export function applyNodeTagRules<Node extends NodeRecord>(nodes: Node[], policy: NodeTagPolicy): Array<Node & { rule_tags?: string[] }> {
  if (nodes.length > NODE_TAG_RULE_LIMITS.nodes) throw new PublicError('节点标签规则库存超过限制');
  if (!policy.enabled) return nodes.map(node => ({ ...node }));
  return nodes.map(node => {
    const tags: string[] = [];
    for (const rule of policy.rules) {
      if (matches(node, rule.match) && !tags.includes(rule.tag)) {
        if (tags.length >= NODE_TAG_RULE_LIMITS.tagsPerNode) throw new PublicError('单节点标签数量超过限制');
        tags.push(rule.tag);
      }
    }
    return { ...node, rule_tags: tags };
  });
}
