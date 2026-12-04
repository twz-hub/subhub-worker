import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectEgressBinding, parseJsonc } from './deploy-readiness.mjs';

export const EGRESS_RULE_NAME = 'SubHub public-only egress (F-03)';
export const EGRESS_DNS_RULE_NAME = 'SubHub public-only DNS answers (F-03)';
export const NONPUBLIC_IPV4_CIDRS = Object.freeze([
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8',
  '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15',
  '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
]);
export const NONPUBLIC_IPV6_CIDRS = Object.freeze([
  '::/3', '4000::/2', '8000::/1',
  // 2001::/23 minus the public 2001:3::/32, 2001:4:112::/48 and
  // 2001:30::/28 allocations, calculated with stdlib ipaddress.address_exclude.
  '2001::/31', '2001:2::/32', '2001:4::/40', '2001:4:100::/44',
  '2001:4:110::/47', '2001:4:113::/48', '2001:4:114::/46', '2001:4:118::/45',
  '2001:4:120::/43', '2001:4:140::/42', '2001:4:180::/41', '2001:4:200::/39',
  '2001:4:400::/38', '2001:4:800::/37', '2001:4:1000::/36', '2001:4:2000::/35',
  '2001:4:4000::/34', '2001:4:8000::/33', '2001:5::/32', '2001:6::/31',
  '2001:8::/29', '2001:10::/28', '2001:20::/28', '2001:40::/26',
  '2001:80::/25', '2001:100::/24', '2001:db8::/32', '2002::/16', '3fff::/20',
]);
export const NONPUBLIC_CIDRS = Object.freeze([...NONPUBLIC_IPV4_CIDRS, ...NONPUBLIC_IPV6_CIDRS]);
// Explicit ranges make ANY-address semantics correct for mixed DNS answers.
// DNS response blocking precedes connection; L4 is a second boundary because
// ordinary Gateway network rules may run after the TCP handshake.
export const EGRESS_BLOCK_EXPRESSION = `any(net.dst.ip[*] in {${NONPUBLIC_CIDRS.join(' ')}})`;
export const EGRESS_DNS_BLOCK_EXPRESSION = `any(dns.resolved_ips[*] in {${NONPUBLIC_CIDRS.join(' ')}})`;

const API_ROOT = 'https://api.cloudflare.com/client/v4';
const normalizeExpression = value => typeof value === 'string' ? value.replace(/\s+/g, '') : '';
const emptyRestriction = value => value === undefined || value === null || value === '';

function validPermanentBlock(rule, filter, expression) {
  return rule && typeof rule.id === 'string' && rule.id && rule.enabled === true &&
    rule.action === 'block' && rule.filters.length === 1 && rule.filters[0] === filter &&
    normalizeExpression(rule.traffic) === normalizeExpression(expression) &&
    Number.isSafeInteger(rule.precedence) && rule.precedence >= 0 &&
    emptyRestriction(rule.identity) && emptyRestriction(rule.device_posture) &&
    emptyRestriction(rule.expiration) && emptyRestriction(rule.schedule) &&
    rule.rule_settings?.bypass_parent_rule !== true && rule.rule_settings?.allow_child_bypass !== true;
}

function safeDnsBlockResponse(rule) {
  const settings = rule.rule_settings;
  return (settings?.block_page_enabled === undefined || settings.block_page_enabled === false) &&
    (settings?.block_page === undefined || settings.block_page === null ||
      typeof settings.block_page === 'object' && !Array.isArray(settings.block_page)) &&
    emptyRestriction(settings?.block_page?.target_uri) &&
    emptyRestriction(settings?.override_host) &&
    (settings?.override_ips === undefined || Array.isArray(settings.override_ips) && settings.override_ips.length === 0);
}

export function inspectGatewayPolicy(settings, rules) {
  const issues = [];
  if (!settings || typeof settings !== 'object' || settings.gateway_proxy_enabled !== true) {
    issues.push('Gateway proxy 未启用或无法确认，停止发布。');
  }
  if (!Array.isArray(rules) || rules.some(rule => !rule || typeof rule !== 'object' ||
      typeof rule.id !== 'string' || !rule.id || typeof rule.action !== 'string' ||
      !Array.isArray(rule.filters) || rule.filters.some(filter => typeof filter !== 'string') ||
      typeof rule.enabled !== 'boolean' ||
      (rule.read_only !== undefined && typeof rule.read_only !== 'boolean') ||
      (rule.rule_settings !== undefined && rule.rule_settings !== null &&
        (typeof rule.rule_settings !== 'object' || Array.isArray(rule.rule_settings))) ||
      ['bypass_parent_rule', 'allow_child_bypass', 'block_page_enabled'].some(key =>
        rule.rule_settings?.[key] !== undefined && typeof rule.rule_settings[key] !== 'boolean'))) {
    return { issues: [...issues, 'Gateway 规则证据无效，停止发布。'], ruleId: null, dnsRuleId: null };
  }
  const matches = rules.filter(rule => rule.name === EGRESS_RULE_NAME);
  const rule = matches.length === 1 ? matches[0] : undefined;
  if (!validPermanentBlock(rule, 'l4', EGRESS_BLOCK_EXPRESSION)) {
    issues.push('Gateway 缺少完整且永久启用的公网出口阻断规则，停止发布。');
    return { issues, ruleId: null, dnsRuleId: null };
  }
  // Gateway network rules stop at the first match. A preceding allow can
  // bypass this boundary; an IP override can change a target after screening.
  const otherNetworkRules = rules.filter(other => other !== rule && other.enabled && other.filters.includes('l4'));
  if (otherNetworkRules.some(other => !Number.isSafeInteger(other.precedence) || other.precedence < 0 ||
      !['block', 'allow'].includes(other.action) || other.rule_settings?.bypass_parent_rule === true ||
      other.precedence === rule.precedence ||
      ((other.precedence < rule.precedence || other.read_only === true) && other.action !== 'block'))) {
    issues.push('Gateway 存在可能绕过公网出口阻断的网络规则或优先级无法确认，停止发布。');
  }
  const dnsMatches = rules.filter(other => other.name === EGRESS_DNS_RULE_NAME);
  const dnsRule = dnsMatches.length === 1 ? dnsMatches[0] : undefined;
  if (!validPermanentBlock(dnsRule, 'dns', EGRESS_DNS_BLOCK_EXPRESSION) ||
      dnsRule.rule_settings?.block_page_enabled !== false || !safeDnsBlockResponse(dnsRule)) {
    issues.push('Gateway 缺少完整且永久启用的 DNS 响应地址阻断规则，停止发布。');
  }
  // Query-phase actions can bypass response-phase policies regardless of their
  // numeric order. Keep only DNS blocks while relying on resolved-IP denial.
  const otherDnsRules = rules.filter(other => other !== dnsRule && other.enabled && other.filters.includes('dns'));
  if (otherDnsRules.some(other => other.action !== 'block' || !safeDnsBlockResponse(other) ||
      other.rule_settings?.bypass_parent_rule === true || other.rule_settings?.allow_child_bypass === true ||
      !Number.isSafeInteger(other.precedence) || other.precedence < 0)) {
    issues.push('Gateway 存在可能绕过 DNS 响应地址阻断的规则，停止发布。');
  }
  return { issues, ruleId: issues.length === 0 ? rule.id : null, dnsRuleId: issues.length === 0 ? dnsRule.id : null };
}

async function readApi(request, path, token, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const expired = new Promise((_resolve, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')); }, timeoutMs);
  });
  try {
    return await Promise.race([(async () => {
      const response = await request(`${API_ROOT}${path}`, {
        method: 'GET', redirect: 'error', signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      if (!response?.ok || Number(response.headers.get('Content-Length')) > 2 * 1024 * 1024) {
        if (response?.body) void response.body.cancel().catch(() => {});
        throw new Error('unavailable');
      }
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      let bytes = 0, text = '';
      if (reader) {
        try {
          for (;;) {
            const chunk = await Promise.race([reader.read(), expired]);
            if (chunk.done) break;
            bytes += chunk.value.byteLength;
            if (bytes > 2 * 1024 * 1024) throw new Error('oversize');
            text += decoder.decode(chunk.value, { stream: true });
          }
          text += decoder.decode();
        } finally {
          void reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      }
      const data = JSON.parse(text);
      if (!data || data.success !== true || !Object.hasOwn(data, 'result')) throw new Error('malformed');
      // The documented list endpoint returns all rules. Reject partial responses
      // rather than accepting a policy while an unseen earlier rule may allow it.
      if (data.result_info !== undefined && data.result_info !== null &&
          (typeof data.result_info !== 'object' || Array.isArray(data.result_info) ||
          data.result_info.total_pages !== undefined &&
            (!Number.isInteger(data.result_info.total_pages) || data.result_info.total_pages !== 1) ||
          data.result_info.total_count !== undefined && !Number.isInteger(data.result_info.total_count) ||
          data.result_info.cursors?.after || data.result_info.cursor ||
          (Array.isArray(data.result) && Number.isInteger(data.result_info.total_count) &&
           data.result_info.total_count !== data.result.length))) throw new Error('incomplete');
      return data.result;
    })(), expired]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export async function inspectRemoteEgress(projectRoot = process.cwd(), options = {}) {
  const environment = options.environment ?? process.env;
  let config;
  try { config = parseJsonc(readFileSync(resolve(projectRoot, 'wrangler.jsonc'), 'utf8')); }
  catch { return { issues: ['无法读取公网出口部署配置，停止发布。'], ruleId: null, skipped: false }; }
  if (environment.CLOUDFLARE_ENV || (config.env && Object.keys(config.env).length > 0)) {
    return { issues: ['公网出口检查只支持 wrangler.jsonc 的默认环境，停止发布。'], ruleId: null, skipped: false };
  }
  const localIssues = inspectEgressBinding(config, environment);
  if (localIssues.length > 0) return { issues: localIssues, ruleId: null, skipped: false };
  if (config.vars?.REMOTE_HTTP_ENABLED !== 'true') return { issues: [], ruleId: null, skipped: true };
  if (config.vars.REMOTE_HTTP_TRANSPORT === 'public-fetch') {
    return { issues: ['public-fetch 尚未通过云端 DNS 重绑定连接级验收，不能启用远程 HTTP。'],
      ruleId: null, dnsRuleId: null, skipped: false, transport: 'public-fetch' };
  }
  const token = environment.CLOUDFLARE_GATEWAY_API_TOKEN ?? environment.CLOUDFLARE_API_TOKEN ?? environment.CF_API_TOKEN;
  if (typeof token !== 'string' || !token.trim() || /[\r\n]/.test(token)) {
    return {
      issues: ['缺少 Gateway 只读 API 凭据，停止发布；请在当前进程设置 CLOUDFLARE_GATEWAY_API_TOKEN。'],
      ruleId: null, skipped: false,
    };
  }
  try {
    const request = options.request ?? fetch;
    const timeoutMs = Math.min(15000, Math.max(1, Number.isFinite(options.timeoutMs) ? options.timeoutMs : 15000));
    const account = config.account_id;
    const settings = await readApi(request, `/accounts/${account}/devices/settings`, token, timeoutMs);
    const rules = await readApi(request, `/accounts/${account}/gateway/rules`, token, timeoutMs);
    return { ...inspectGatewayPolicy(settings, rules), skipped: false };
  } catch {
    return {
      issues: ['无法只读确认 Gateway proxy 和公网出口规则，停止发布；请检查网络及 API 读取权限。'],
      ruleId: null, skipped: false,
    };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = process.argv.length > 2
    ? { issues: ['公网出口检查不接受额外参数；请在冻结发布包目录运行默认环境检查。'] }
    : await inspectRemoteEgress();
  if (result.issues.length > 0) {
    for (const issue of result.issues) console.error(issue);
    process.exitCode = 1;
  } else {
    console.log(result.skipped ? '远程 HTTP 已关闭，无需出口检查。' : result.transport === 'public-fetch'
      ? 'Cloudflare 严格公网 fetch 部署配置检查通过，无需 Gateway API；运行时仍会核对兼容标志。'
      : 'Gateway proxy 与公网出口规则只读检查通过。');
  }
}
