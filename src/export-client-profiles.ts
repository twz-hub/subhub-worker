import { PublicError } from './util';

type Client = 'clash' | 'mihomo' | 'singbox';

export interface ExportClientProfile {
  client: Client;
  version: string;
  format: Client;
  scope: 'conservative_backend_policy';
  protocols: string[];
  reviewNetworks: string[];
}

const basic = ['ss', 'vmess', 'trojan', 'http', 'socks5'];
const extended = [...basic, 'vless', 'hysteria', 'hysteria2', 'tuic'];

export function exportClientProfiles(): ExportClientProfile[] {
  const profile = (client: Client, version: string, protocols: string[]): ExportClientProfile => ({
    client, version, format: client, scope: 'conservative_backend_policy', protocols: [...protocols],
    reviewNetworks: client === 'singbox' ? [] : ['xhttp'],
  });
  return [
    profile('clash', '1.18', basic),
    ...['1.18', '1.19'].map(version => profile('mihomo', version, [...extended, 'ssr', 'snell'])),
    profile('singbox', '1.11', extended),
    ...['1.12', '1.13'].map(version => profile('singbox', version, [...extended, 'anytls'])),
  ];
}

export function selectClientProfile(client: string | null, version: string | null) {
  if (client === null && version === null) return undefined;
  const match = version?.match(/^(\d{1,3}\.\d{1,3})(?:\.(?:0|[1-9]\d{0,4}))?$/);
  const profile = match && exportClientProfiles().find(item => item.client === client && item.version === match[1]);
  if (!profile) throw new PublicError('导出客户端或版本档案无效');
  return profile;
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
