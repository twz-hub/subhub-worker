import { exportClientProfiles } from './export-client-profiles';

export const PROTOCOL_MATRIX_VERSION = 1;
export const EXPORT_COMPATIBILITY_FORMATS = ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const;

export function protocolCompatibilityMatrix() {
  return {
    version: PROTOCOL_MATRIX_VERSION,
    scope: 'implemented_backend_conversion',
    clientRuntimeVerified: false,
    clientProfiles: exportClientProfiles(),
    formats: [...EXPORT_COMPATIBILITY_FORMATS],
    capabilities: EXPORT_COMPATIBILITY_FORMATS.map(format => ({ format,
      importer: format === 'mihomo' ? 'clash' : format,
      grouped: format !== 'links' && format !== 'base64',
      explicitUdp: format === 'clash' || format === 'mihomo',
      envelope: format === 'base64' ? 'base64' : 'plain',
    })),
    limitations: {
      clash: 'Preserves supported imported fields; client kernel capabilities are not validated.',
      mihomo: 'Uses the Clash YAML representation and importer.',
      singbox: 'Imports supported JSON outbounds. Routing and selectors are not imported as nodes.',
      links: 'URI subscription, not a native Surge or Quantumult X configuration.',
      base64: 'UTF-8 link subscription envelope; same conversion rules as links.',
    },
    protocols: [
      { type: 'ss', singbox: true, links: true, notes: ['SIP003 plugin options must be representable.'] },
      { type: 'ssr', singbox: false, links: true, notes: [] },
      { type: 'vmess', singbox: true, links: true, notes: ['TCP, WS, gRPC, HTTP and H2; TLS fields may restrict URI export.'] },
      { type: 'vless', singbox: true, links: true, notes: ['Reality supported; XHTTP is preserved by Clash and links, skipped by sing-box.'] },
      { type: 'trojan', singbox: true, links: true, notes: ['TCP, WS, gRPC, HTTP and H2.'] },
      { type: 'hysteria', singbox: true, links: true, notes: ['URI bandwidth must be exactly representable in integer Mbps.'] },
      { type: 'hysteria2', singbox: true, links: true, notes: ['pinSHA256 retained by links; pinned nodes skipped by sing-box.'] },
      { type: 'tuic', singbox: true, links: true, notes: [] },
      { type: 'anytls', singbox: true, links: true, notes: ['URI export skips ECH, uTLS and ALPN; sing-box supports these fields.'] },
      { type: 'http', singbox: true, links: false, notes: ['HTTP TLS and independent username/password supported.'] },
      { type: 'socks5', singbox: true, links: false, notes: ['TLS is not converted.'] },
      { type: 'snell', singbox: false, links: false, notes: [] },
    ].map(row => ({ ...row, clash: true, mihomo: true, base64: row.links, structuredImport: true,
      supportMeaning: 'Basic representable node; options are checked individually.' })),
  };
}
