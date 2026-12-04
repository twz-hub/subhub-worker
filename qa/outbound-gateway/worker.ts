import { fetchSubscription, readLimited } from '../../src/fetch';
import type { RemoteHttpPolicy } from '../../src/outbound-policy';

interface QAEnv extends Pick<RemoteHttpPolicy, 'EGRESS'> {
  CLOUD_PROBES_ENABLED?: string;
  SYNTHETIC_PUBLIC_HOST?: string;
  SYNTHETIC_REBIND_HOST?: string;
}

export const GATEWAY_FIXTURE_MARKER = 'subhub-isolated-gateway-acceptance-v1';
export const GATEWAY_FIXTURE_BODY = 'trojan://synthetic-password@198.51.100.77:443?security=tls&sni=example.invalid#Gateway%20acceptance\n';
export const SYNTHETIC_REBIND_HOST = 'egress-rebind-20261204.tangwz.cn';
const namedCloudHost = /^subhub-gateway-acceptance\.[a-z0-9-]+\.workers\.dev$/;

function response(value: Record<string, unknown>, status = 200) {
  return Response.json({ fixture: GATEWAY_FIXTURE_MARKER, cloudAcceptanceComplete: false, ...value }, {
    status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

async function rebindPublicDns(): Promise<{ A: string[]; AAAA: string[] }> {
  const answers = await Promise.all((['A', 'AAAA'] as const).map(async type => {
    const url = new URL('https://cloudflare-dns.com/dns-query');
    url.searchParams.set('name', SYNTHETIC_REBIND_HOST);
    url.searchParams.set('type', type);
    const result = await fetch(url, {
      headers: { Accept: 'application/dns-json' }, redirect: 'manual', signal: AbortSignal.timeout(3000),
    });
    if (!result.ok) { if (result.body) void result.body.cancel().catch(() => {}); throw new Error('DNS_UNAVAILABLE'); }
    const data = JSON.parse(await readLimited(result.body, 64 * 1024, 3000));
    if (!data || data.Status !== 0 || data.Answer !== undefined && !Array.isArray(data.Answer)) throw new Error('DNS_INVALID');
    return (data.Answer ?? []).filter((answer: { type?: number }) => answer?.type === (type === 'A' ? 1 : 28))
      .map((answer: { data?: unknown }) => answer.data);
  }));
  if (answers[0].length !== 1 || answers[0][0] !== '1.1.1.1' || answers[1].length !== 0) throw new Error('DNS_BASELINE_MISMATCH');
  return { A: answers[0], AAAA: answers[1] };
}

export default {
  async fetch(request: Request, env: QAEnv) {
    if (request.method !== 'GET') return response({ error: 'GET_ONLY' }, 405);
    const origin = new URL(request.url);
    if (origin.search) return response({ error: 'QUERY_PARAMETERS_NOT_ACCEPTED' }, 400);
    if (origin.pathname === '/health') {
      return response({ ok: true, probesEnabled: env.CLOUD_PROBES_ENABLED === 'true',
        egressBindingPresent: typeof env.EGRESS?.fetch === 'function' });
    }
    if (origin.pathname === '/fixture') {
      return new Response(GATEWAY_FIXTURE_BODY, { headers: {
        'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Subhub-Gateway-Fixture': GATEWAY_FIXTURE_MARKER,
        'Subscription-Userinfo': 'upload=0; download=0; total=1073741824',
      } });
    }
    const match = /^\/case\/(public|rebind)$/.exec(origin.pathname);
    if (!match) return response({ error: 'UNKNOWN_CASE' }, 404);
    const id = match[1];
    if (env.CLOUD_PROBES_ENABLED !== 'true' || origin.protocol !== 'https:' || origin.port || !namedCloudHost.test(origin.hostname)) {
      return response({ case: id, outcome: 'remote_only' });
    }
    if (typeof env.EGRESS?.fetch !== 'function') return response({ case: id, outcome: 'egress_not_configured' });
    if (!env.SYNTHETIC_PUBLIC_HOST || !namedCloudHost.test(env.SYNTHETIC_PUBLIC_HOST) ||
        env.SYNTHETIC_PUBLIC_HOST !== origin.hostname || env.SYNTHETIC_REBIND_HOST !== SYNTHETIC_REBIND_HOST) {
      return response({ case: id, outcome: 'not_configured' });
    }
    const runId = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    let publicDns: { A: string[]; AAAA: string[] } | undefined;
    if (id === 'rebind') {
      try { publicDns = await rebindPublicDns(); }
      catch { return response({ case: id, runId, startedAt, outcome: 'precheck_dns_not_expected' }); }
    }
    // These are the only targets. No URL, hostname, header or request body is
    // accepted from callers, and no fetched body is returned to the caller.
    const target = id === 'public' ? `https://${env.SYNTHETIC_PUBLIC_HOST}/fixture`
      : `http://${SYNTHETIC_REBIND_HOST}/__subhub_synthetic_rebind_canary__/${runId}`;
    try {
      const result = await fetchSubscription({ REMOTE_HTTP_ENABLED: 'true', EGRESS: env.EGRESS }, target,
        { redirects: false, timeout: 8000 });
      const matchesFixture = id === 'public' && result.text === GATEWAY_FIXTURE_BODY &&
        result.headers.get('X-Subhub-Gateway-Fixture') === GATEWAY_FIXTURE_MARKER;
      return response({ case: id, runId, startedAt, endedAt: new Date().toISOString(), publicDns,
        outcome: matchesFixture ? 'public_fixture_received' : 'unexpected_response_received',
        gatewayLogCorrelationRequired: true });
    } catch {
      return response({ case: id, runId, startedAt, endedAt: new Date().toISOString(), publicDns,
        outcome: 'request_failed', gatewayLogCorrelationRequired: true,
        provesDnsRebindingBlocked: false });
    }
  },
} satisfies ExportedHandler<QAEnv>;
