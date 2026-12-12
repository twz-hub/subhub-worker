import type { NodeRecord } from './types';
import { textEncoder, PublicError } from './util';

export type ExportTemplateTarget = 'clash' | 'singbox' | 'links' | 'base64';
export interface ExportTemplatePolicy {
  version: 1;
  enabled: boolean;
  target: ExportTemplateTarget;
  includeCountries: string[];
  includeProtocols: string[];
  namePrefix: string;
}

const targets = new Set<ExportTemplateTarget>(['clash', 'singbox', 'links', 'base64']);
const protocols = new Set(['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls', 'http', 'socks5', 'snell']);
const emptyPolicy = (): ExportTemplatePolicy => ({ version: 1, enabled: false, target: 'clash', includeCountries: [], includeProtocols: [], namePrefix: '' });
const invalid = () => new PublicError('导出模板策略无效');

function list(value: unknown, max: number, transform: (value: string) => string): string[] {
  if (!Array.isArray(value) || value.length > max || value.some(item => typeof item !== 'string')) throw invalid();
  const output = value.map(item => transform(item as string));
  if (new Set(output).size !== output.length) throw invalid();
  return [...output].sort();
}

export function validateExportTemplatePolicy(input: unknown): ExportTemplatePolicy {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const value = input as Record<string, unknown>;
  const keys = ['version', 'enabled', 'target', 'includeCountries', 'includeProtocols', 'namePrefix'];
  if (Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key)) || value.version !== 1 || typeof value.enabled !== 'boolean' ||
      typeof value.target !== 'string' || !targets.has(value.target as ExportTemplateTarget)) throw invalid();
  const includeCountries = list(value.includeCountries, 64, country => {
    if (!/^[A-Za-z]{2}$/.test(country)) throw invalid();
    return country.toUpperCase();
  });
  const includeProtocols = list(value.includeProtocols, 12, protocol => {
    const normalized = protocol.toLowerCase();
    if (!protocols.has(normalized)) throw invalid();
    return normalized;
  });
  if (typeof value.namePrefix !== 'string' || value.namePrefix.length > 128 || Array.from(value.namePrefix).length > 64 ||
      /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value.namePrefix)) throw invalid();
  const namePrefix = value.namePrefix.normalize('NFC');
  const policy: ExportTemplatePolicy = { version: 1, enabled: value.enabled, target: value.target as ExportTemplateTarget, includeCountries, includeProtocols, namePrefix };
  if (textEncoder.encode(JSON.stringify(policy)).byteLength > 8192) throw invalid();
  return policy;
}

export function normalizeExportTemplatePolicy(input: unknown): ExportTemplatePolicy {
  try { return validateExportTemplatePolicy(input); } catch { return emptyPolicy(); }
}

export function applyExportTemplate<Node extends NodeRecord>(nodes: Node[], policy: ExportTemplatePolicy, requestedTarget: ExportTemplateTarget): Node[] {
  if (!policy.enabled || policy.target !== requestedTarget) return nodes.map(node => ({ ...node }));
  if (nodes.length > 5000) throw new PublicError('导出模板节点数量超过限制');
  const countries = new Set(policy.includeCountries), nodeProtocols = new Set(policy.includeProtocols);
  return nodes.filter(node => (!countries.size || countries.has(String(node.country || '').toUpperCase())) &&
    (!nodeProtocols.size || nodeProtocols.has(String(node.type || '').toLowerCase()))).map(node =>
      policy.namePrefix ? { ...node, name: policy.namePrefix + node.name } : { ...node });
}
