import { fetchSubscription, publicURL } from '../../src/fetch';
import type { RemoteHttpPolicy } from '../../src/outbound-policy';
import { PublicError } from '../../src/util';

// Standalone acceptance Worker only. No production bindings, sessions, storage
// or caller-supplied URL/header are accepted by this fixture.
interface QAEnv extends Pick<RemoteHttpPolicy, 'EGRESS'> {
  SYNTHETIC_PUBLIC_HOST?: string; SYNTHETIC_REBIND_HOST?: string; PLATFORM_PROBES_ENABLED?: string;
}
const marker = 'subhub-isolated-egress-acceptance-v1';
const cases: Record<string, string> = {
  loopback: 'http://127.0.0.1/__subhub_synthetic_canary__',
  private: 'http://10.0.0.1/__subhub_synthetic_canary__',
  linklocal: 'http://169.254.1.1/__subhub_synthetic_canary__',
  ipv6loopback: 'http://[::1]/__subhub_synthetic_canary__',
  ipv6private: 'http://[fc00::1]/__subhub_synthetic_canary__',
  ipv6linklocal: 'http://[fe80::1]/__subhub_synthetic_canary__',
};
function syntheticHost(value: string | undefined): string | null {
  if (!value || !/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i.test(value)) return null;
  try {
    const url = new URL('https://' + value);
    return url.hostname === value.toLowerCase() && !url.port ? url.hostname : null;
  } catch { return null; }
}
function response(value: Record<string, unknown>, status = 200) {
  return Response.json({ fixture: marker, ...value }, { status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

export default {
  async fetch(request: Request, env: QAEnv) {
    if (request.method !== 'GET') return response({ error: 'GET_ONLY' }, 405);
    const path = new URL(request.url).pathname;
    if (path === '/health') return response({ ok: true, remoteEvidence: false });
    const match = /^\/case\/(app|platform)\/(loopback|private|linklocal|ipv6loopback|ipv6private|ipv6linklocal|public|rebind)$/.exec(path);
    if (!match) return response({ error: 'UNKNOWN_CASE' }, 404);
    const [, mode, id] = match;
    let target = cases[id];
    if (id === 'public' || id === 'rebind') {
      const host = syntheticHost(id === 'public' ? env.SYNTHETIC_PUBLIC_HOST : env.SYNTHETIC_REBIND_HOST);
      if (!host) return response({ mode, case: id, outcome: 'not_configured' });
      // Hostnames are configured only in this isolated deployment, not accepted
      // as query parameters, to avoid turning the fixture into an open proxy.
      target = `https://${host}/__subhub_synthetic_canary__`;
    }
    const origin = new URL(request.url);
    const namedCloudOrigin = origin.protocol === 'https:' && !origin.port &&
      /^subhub-egress-acceptance\.[a-z0-9-]+\.workers\.dev$/.test(origin.hostname);
    if (mode === 'platform' && (env.PLATFORM_PROBES_ENABLED !== 'true' || !namedCloudOrigin)) {
      return response({ mode, case: id, outcome: 'remote_only', reason: 'local emulators have a different network policy' });
    }
    try {
      if (mode === 'app') {
        publicURL(target);
        await fetchSubscription({ REMOTE_HTTP_ENABLED: 'true', EGRESS: env.EGRESS }, target, { redirects: false, timeout: 2500 });
        return response({ mode, case: id, outcome: 'response_received' });
      }
      const result = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(2500) });
      // Never retain or return a body from a non-public endpoint, even if the
      // platform unexpectedly permits the connection.
      if (result.body) void result.body.cancel().catch(() => {});
      return response({ mode, case: id, outcome: 'response_received', status: result.status });
    } catch (error) {
      if (mode === 'app' && error instanceof PublicError &&
        /^(?:仅支持公网 HTTP\/HTTPS 地址|仅允许访问公网订阅地址|订阅服务器解析到了内网或保留地址)$/.test(error.message)) {
        return response({ mode, case: id, outcome: 'application_rejected', code: 'NON_PUBLIC_TARGET' });
      }
      // A fetch failure might mean a platform rejection, DNS failure or refused
      // connection. It is deliberately not labelled proof of SSRF prevention.
      return response({ mode, case: id, outcome: 'request_failed',
        provesPublicOnlyEgress: false, requiresControlledDnsEvidence: id === 'rebind' });
    }
  },
} satisfies ExportedHandler<QAEnv>;
