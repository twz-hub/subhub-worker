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
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/sub/')) {
      try { return await coordinator(env).fetch(request); }
      catch {
        const headers = secureHeaders({ 'Cache-Control': 'no-store, private' });
        return Response.json({ ok: false, error: '云端执行器暂时不可用，请稍后重试' }, { status: 503, headers });
      }
    }
    if (url.pathname.startsWith('/static/')) url.pathname = url.pathname.slice(7);
    return env.ASSETS.fetch(new Request(url, request));
  },
  // Hourly watchdog restores missing alarms; business work only runs in the DO.
  async scheduled(_event: ScheduledController, env: GatewayEnv): Promise<void> {
    await coordinator(env).wake();
  },
} satisfies ExportedHandler<GatewayEnv>;
