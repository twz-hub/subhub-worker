import type { Context, Handler, NodeRecord } from './types';
import { renderExport } from './export-preflight';
import { groupNodesBySource } from './source-groups';
import { parseNode, getSettings } from './store';
import { fail, ok, parseJSON, PublicError } from './util';

function requireAdmin(ctx: Context): Response | null {
  return ctx.session?.role === 'admin' ? null : fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
}

const sourceIdPattern = /^[\w-]{1,128}$/;

export const subscriptionToolRoutes: Record<string, Handler> = {
  'GET /api/subs/tools': async ctx => {
    const denied = requireAdmin(ctx);
    if (denied) return denied;
    const rows = await ctx.env.DB.prepare('SELECT id,name,node_ids FROM subscriptions ORDER BY created,id').all<any>();
    const nodeIds = new Set((await ctx.env.DB.prepare('SELECT id FROM nodes').all<any>()).results.map(row => row.id));
    const sources = rows.results.map(row => {
      const linked = parseJSON<unknown>(row.node_ids, []);
      const ids = new Set(Array.isArray(linked) ? linked.filter((id): id is string =>
        typeof id === 'string' && nodeIds.has(id)) : []);
      return { id: String(row.id), name: String(row.name || '未命名订阅'), node_count: ids.size };
    });
    return ok({ sources });
  },
  'GET /api/subs/export': async ctx => {
    const denied = requireAdmin(ctx);
    if (denied) return denied;
    const sourceIds = ctx.url.searchParams.getAll('id');
    const targets = ctx.url.searchParams.getAll('target');
    if (sourceIds.length > 1 || targets.length > 1) throw new PublicError('订阅导出参数无效');
    const sourceId = sourceIds[0] || '';
    if (!sourceIdPattern.test(sourceId)) return fail('订阅源编号无效');
    const target = targets[0] || 'clash';
    if (target !== 'clash' && target !== 'singbox' && target !== 'base64') return fail('导出格式无效');

    const source = await ctx.env.DB.prepare('SELECT id,name,node_ids FROM subscriptions WHERE id=?').bind(sourceId).first<any>();
    if (!source) return fail('订阅源不存在', 404);
    const linked = parseJSON<unknown>(source.node_ids, []);
    if (!Array.isArray(linked)) throw new PublicError('订阅源节点列表无效');
    const ids = [...new Set(linked.filter((id): id is string =>
      typeof id === 'string' && id.length > 0 && id.length <= 128))];
    if (!ids.length) throw new PublicError('此订阅源没有可导出的节点');
    if (ids.length > 5000) throw new PublicError('订阅源节点数超过 5000 个');

    const rows = await ctx.env.DB.prepare('SELECT * FROM nodes WHERE id IN (SELECT value FROM json_each(?)) ORDER BY pinned DESC,created,id')
      .bind(JSON.stringify(ids)).all<any>();
    const nodes = groupNodesBySource(rows.results.map(parseNode) as NodeRecord[], [{
      id: String(source.id), name: String(source.name || '未命名订阅'), node_ids: ids,
    }]);
    if (!nodes.length) throw new PublicError('此订阅源没有可导出的节点');

    const settings = await getSettings(ctx.env);
    const { text, info } = renderExport(nodes, target, settings, { clashDownload: true });
    let contentType: string, filename: string;
    if (target === 'singbox') {
      contentType = 'application/json; charset=utf-8'; filename = 'subhub-source-singbox.json';
    } else if (target === 'base64') {
      contentType = 'text/plain; charset=utf-8'; filename = 'subhub-source-base64.txt';
    } else {
      contentType = 'text/yaml; charset=utf-8'; filename = 'subhub-source-clash.yaml';
    }
    return new Response(text, { headers: {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'X-Subhub-Proxy-Count': String(info.proxy_count),
      'Cache-Control': 'no-store, private',
    } });
  },
};
