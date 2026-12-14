import type { Context } from './types';
import { fail, ok } from './util';

function batchIds(value: unknown): string[] | null {
  // Reject the entire selection instead of silently dropping invalid IDs or
  // truncating it: the confirmation must describe the exact mutation.
  if (!Array.isArray(value) || !value.length || value.length > 5000 ||
      value.some(item => typeof item !== 'string' || !/^[\w-]{1,128}$/.test(item))) return null;
  return [...new Set(value as string[])];
}

export async function batchGroup(ctx: Context): Promise<Response> {
  if (ctx.session?.role !== 'admin') return fail('需要管理员权限', 403);
  const ids = batchIds(ctx.data.ids);
  if (!ids) return fail('请选择 1–5000 个有效节点');
  if (typeof ctx.data.group !== 'string' || ctx.data.group.trim().length > 40) {
    return fail('分组名称需为不超过 40 个字符的文本');
  }
  const group = ctx.data.group.trim();
  const result = await ctx.env.DB.prepare('UPDATE nodes SET node_group=? WHERE id IN(SELECT value FROM json_each(?))')
    .bind(group, JSON.stringify(ids)).run();
  return ok({ updated: result.meta.changes, requested: ids.length, group });
}

export async function batchDisable(ctx: Context): Promise<Response> {
  if (ctx.session?.role !== 'admin') return fail('需要管理员权限', 403);
  const ids = batchIds(ctx.data.ids);
  if (!ids) return fail('请选择 1–5000 个有效节点');
  if (typeof ctx.data.disabled !== 'boolean') return fail('禁用状态必须为布尔值');
  const disabled = ctx.data.disabled;
  if (!disabled) {
    const result = await ctx.env.DB.prepare('UPDATE nodes SET disabled=0,fail_streak=0 WHERE id IN(SELECT value FROM json_each(?))')
      .bind(JSON.stringify(ids)).run();
    return ok({ updated: result.meta.changes, requested: ids.length, disabled });
  }
  const result = await ctx.env.DB.prepare(`UPDATE nodes SET disabled=1,history=CASE WHEN json_valid(history) THEN CASE
    WHEN json_type(history)='array' AND json_array_length(history)>0 THEN json_set(history,'$[#-1].manual_disabled',1)
    WHEN json_type(history)='array' THEN json_insert('[]','$[#]',json_object('manual_disabled',1))
    ELSE json_insert('[]','$[#]',json_object('manual_disabled',1)) END
    ELSE json_insert('[]','$[#]',json_object('manual_disabled',1)) END
    WHERE id IN(SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).run();
  return ok({ updated: result.meta.changes, requested: ids.length, disabled });
}
