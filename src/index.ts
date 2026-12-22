import type { Env } from './types';
import type { SubHubCoordinator } from './coordinator';
export { SubHubCoordinator } from './coordinator';
import { secureHeaders } from './util';

interface GatewayEnv extends Env {
  COORDINATOR: DurableObjectNamespace<SubHubCoordinator>;
}

// Stable name: user paths/tokens must never create isolated inventories/objects.
const coordinator = (env: GatewayEnv) => env.COORDINATOR.getByName('subhub-v1');

export default {
  async fetch(request: Request, env: GatewayEnv): Promise<Response> {
    const url = new URL(request.url);
    let response: Response;
    try {
      if (url.pathname === '/healthz') {
        response = request.method === 'GET' || request.method === 'HEAD'
          ? Response.json({ ok: true, service: 'subhub-worker', scope: 'worker' }, {
            headers: { 'Cache-Control': 'no-store, private' },
          })
          : Response.json({ ok: false, error: '方法不允许' }, {
            status: 405, headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store, private' },
          });
      } else if (url.pathname === '/api' || url.pathname === '/sub' ||
          url.pathname.startsWith('/api/') || url.pathname.startsWith('/sub/')) {
        response = await coordinator(env).fetch(request);
      } else {
        if (url.pathname.startsWith('/static/')) url.pathname = url.pathname.slice(7);
        response = await env.ASSETS.fetch(new Request(url, request));
      }
    } catch {
      response = Response.json({ ok: false, error: '云端服务暂时不可用，请稍后重试' }, {
        status: 503, headers: { 'Cache-Control': 'no-store, private' },
      });
    }
    if (request.method === 'HEAD') void response.body?.cancel().catch(() => {});
    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status, statusText: response.statusText,
      headers: secureHeaders(response.headers, request.url),
    });
  },
  // Hourly watchdog restores missing alarms; business work only runs in the DO.
  async scheduled(_event: ScheduledController, env: GatewayEnv): Promise<void> {
    await coordinator(env).wake();
  },
} satisfies ExportedHandler<GatewayEnv>;
