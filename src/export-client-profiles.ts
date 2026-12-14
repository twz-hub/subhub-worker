import { PublicError, textEncoder } from './util';

type Client = 'clash' | 'mihomo' | 'singbox';

export interface ExportClientProfile {
  schemaVersion: 2;
  profileId: string;
  revision: number;
  client: Client;
  version: string;
  format: Client;
  scope: 'conservative_backend_policy';
  protocols: string[];
  reviewNetworks: string[];
}

interface LegacyExportClientProfile extends Omit<ExportClientProfile, 'schemaVersion' | 'profileId' | 'revision'> {
  schemaVersion?: 1;
}

const basic = ['ss', 'vmess', 'trojan', 'http', 'socks5'];
const extended = [...basic, 'vless', 'hysteria', 'hysteria2', 'tuic'];
const clients: Client[] = ['clash', 'mihomo', 'singbox'];

function buildClientProfiles(): LegacyExportClientProfile[] {
  const profile = (client: Client, version: string, protocols: string[]): LegacyExportClientProfile => ({
    schemaVersion: 1, client, version, format: client, scope: 'conservative_backend_policy', protocols: [...protocols],
    reviewNetworks: client === 'singbox' ? [] : ['xhttp'],
  });
  return [
    profile('clash', '1.18', basic),
    ...['1.18', '1.19'].map(version => profile('mihomo', version, [...extended, 'ssr', 'snell'])),
    profile('singbox', '1.11', extended),
    ...['1.12', '1.13'].map(version => profile('singbox', version, [...extended, 'anytls'])),
  ];
}

const registeredProfiles = buildClientProfiles();

function canonicalProfileId(client: Client, version: string) {
  return `${client}-${version.replace('.', '-')}`;
}

function sameStringArray(value: unknown, expected: string[]) {
  return Array.isArray(value) && value.length === expected.length &&
    value.every((item, index) => item === expected[index]);
}

function hasOnlyKeys(raw: Record<string, unknown>, allowed: string[]) {
  return Object.keys(raw).every(key => allowed.includes(key));
}

export function migrateExportClientProfile(input: unknown): ExportClientProfile {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new PublicError('导出档案结构无效');
  const raw = input as Record<string, unknown>;
  const legacy = raw.schemaVersion === undefined || raw.schemaVersion === 1;
  const versioned = raw.schemaVersion === 2;
  const expectedKeys = legacy
    ? ['schemaVersion', 'client', 'version', 'format', 'scope', 'protocols', 'reviewNetworks']
    : ['schemaVersion', 'profileId', 'revision', 'client', 'version', 'format', 'scope', 'protocols', 'reviewNetworks'];
  if ((!legacy && !versioned) || !hasOnlyKeys(raw, expectedKeys) || !clients.includes(raw.client as Client) ||
      typeof raw.version !== 'string' || !/^1\.\d{1,3}$/.test(raw.version)) {
    throw new PublicError('导出档案结构无效');
  }
  const canonical = registeredProfiles.find(profile => profile.client === raw.client && profile.version === raw.version);
  if (!canonical || raw.format !== canonical.format || raw.scope !== canonical.scope ||
      !sameStringArray(raw.protocols, canonical.protocols) || !sameStringArray(raw.reviewNetworks, canonical.reviewNetworks)) {
    throw new PublicError('导出档案结构无效');
  }
  const profileId = canonicalProfileId(canonical.client, canonical.version);
  if (versioned && (raw.profileId !== profileId || raw.revision !== 1)) throw new PublicError('导出档案结构无效');
  return { schemaVersion: 2, profileId, revision: 1, client: canonical.client, version: canonical.version,
    format: canonical.format, scope: canonical.scope, protocols: [...canonical.protocols],
    reviewNetworks: [...canonical.reviewNetworks] };
}

export function exportClientProfiles(): ExportClientProfile[] {
  return registeredProfiles.map(migrateExportClientProfile);
}

export function detectExportClientProfile(userAgent: string | null): ExportClientProfile | undefined {
  if (!userAgent || userAgent.length > 512 || textEncoder.encode(userAgent).byteLength > 512) return undefined;
  const signature = /(?:^|[\s(;,])(mihomo|clash[.-]meta|clash|sing[.-]?box)\/v?([^\s();,]*)/gi;
  const matches = [...userAgent.matchAll(signature)];
  if (matches.length !== 1) return undefined;
  const product = matches[0][1].toLowerCase();
  const client = product.startsWith('sing') ? 'singbox' : product === 'clash' ? 'clash' : 'mihomo';
  return selectClientProfile(client, matches[0][2]);
}

export function selectClientProfile(client: string | null, version: string | null, userAgent: string | null = null) {
  if (client === null && version === null) return undefined;
  if (client === 'auto' && version === null) {
    const detected = detectExportClientProfile(userAgent);
    if (!detected) throw new PublicError('无法从客户端版本签名识别支持的导出档案');
    return detected;
  }
  const match = version?.match(/^(\d{1,3}\.\d{1,3})(?:\.(?:0|[1-9]\d{0,4}))?$/);
  const profile = match && exportClientProfiles().find(item => item.client === client && item.version === match[1]);
  if (!profile) throw new PublicError('导出客户端或版本档案无效');
  return profile;
}

const declaredProtocols = [...new Set(registeredProfiles.flatMap(profile => profile.protocols))];
const declaredNetworks = ['native', 'tcp', 'ws', 'grpc', 'http', 'h2', 'xhttp'];
const invalidDeclaration = () => new PublicError('导出能力声明或降级策略无效');

function capabilityList(value: unknown, known: string[]): string[] {
  if (!Array.isArray(value) || !value.length || value.length > known.length ||
      value.some(item => !known.includes(item)) || new Set(value).size !== value.length) throw invalidDeclaration();
  return known.filter(item => value.includes(item));
}

export function parseExportNegotiation(input: Record<string, unknown>, userAgent: string | null = null) {
  const { client, version, capabilities, strategy = 'strict', download = false } = input;
  if (!hasOnlyKeys(input, ['client', 'version', 'capabilities', 'strategy', 'download']) ||
      typeof client !== 'string' || (client === 'auto' ? version !== undefined : typeof version !== 'string') ||
      !capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities) ||
      !hasOnlyKeys(capabilities as Record<string, unknown>, ['protocols', 'networks']) ||
      (strategy !== 'strict' && strategy !== 'omit_unsupported') || typeof download !== 'boolean') throw invalidDeclaration();
  const profile = selectClientProfile(client, typeof version === 'string' ? version : null, userAgent);
  if (!profile) throw invalidDeclaration();
  const declared = capabilities as Record<string, unknown>;
  const protocols = capabilityList(declared.protocols, declaredProtocols);
  const networks = capabilityList(declared.networks, declaredNetworks);
  const accepted = { protocols: protocols.filter(item => profile.protocols.includes(item)),
    networks: networks.filter(item => item !== 'xhttp' && !profile.reviewNetworks.includes(item)) };
  const rejected = [
    ...protocols.filter(item => !accepted.protocols.includes(item)).map(protocol => ({ protocol, reason: 'OUTSIDE_CLIENT_PROFILE' })),
    ...networks.filter(item => !accepted.networks.includes(item)).map(network => ({ network,
      reason: profile.reviewNetworks.includes(network) ? 'CLIENT_TRANSPORT_REVIEW' : 'TRANSPORT_UNSUPPORTED' })),
  ];
  return { profile, strategy, download, accepted, rejected, source: client === 'auto' ? 'user_agent_signature' : 'explicit' };
}

export function declaredCapabilityIssues(detail: Record<string, unknown>, accepted: ReturnType<typeof parseExportNegotiation>['accepted']) {
  const type = detail.type;
  const codes: string[] = [];
  if (typeof type !== 'string' || !accepted.protocols.includes(type)) codes.push('PROTOCOL_NOT_NEGOTIATED');
  const network = detail.network ?? (type === 'hysteria' || type === 'hysteria2' || type === 'tuic' ? 'native' : 'tcp');
  if (typeof network !== 'string' || !accepted.networks.includes(network)) codes.push('NETWORK_NOT_NEGOTIATED');
  return codes;
}

export function clientProfileIssue(profile: ExportClientProfile, detail: Record<string, unknown>) {
  if (profile.client === 'singbox' && profile.version === '1.11' && detail.type === 'anytls') {
    return { code: 'CLIENT_ANYTLS_REQUIRES_1_12', fields: ['type'], severity: 'error' as const,
      remediation: '请升级到支持 AnyTLS 的 sing-box 1.12 或更高版本，用相应档案重新预检。' };
  }
  if (typeof detail.type !== 'string' || !profile.protocols.includes(detail.type)) {
    return { code: 'CLIENT_PROTOCOL_REVIEW', fields: ['type'], severity: 'warning' as const,
      remediation: '协议不在此档案的保守范围内，请核对目标内核的协议支持后再导入。' };
  }
  if (typeof detail.network === 'string' && profile.reviewNetworks.includes(detail.network)) {
    return { code: 'CLIENT_TRANSPORT_REVIEW', fields: ['network'], severity: 'warning' as const,
      remediation: '请核对目标内核对该传输方式及其参数的支持，勿仅凭 YAML 回读结果分发。' };
  }
}
