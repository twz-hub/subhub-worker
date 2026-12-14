import { PublicError } from './util';

const lifetimeMs = 5 * 60_000;
type RepairUpdate = { id: string; before: string; after: string; removedMissingReferences: number; removedDuplicateReferences: number };
type RepairPlan = { version: 1; expiresAt: number; updates: RepairUpdate[] };

function encode(value: Uint8Array) {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(value: string) {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function encryptionKey(secret: string) {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encryptPlan(secret: string, plan: RepairPlan) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await encryptionKey(secret), new TextEncoder().encode(JSON.stringify(plan)));
  return `${encode(iv)}.${encode(new Uint8Array(encrypted))}`;
}

async function decryptPlan(secret: string, token: string) {
  const [encodedIv, encodedPayload] = token.split('.');
  if (!encodedIv || !encodedPayload) throw new PublicError('一致性修复计划无效');
  try {
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(encodedIv) }, await encryptionKey(secret), decode(encodedPayload));
    return JSON.parse(new TextDecoder().decode(clear)) as RepairPlan;
  } catch { throw new PublicError('一致性修复计划签名无效'); }
}

export async function createConsistencyRepairPlan(db: D1Database, secret: string, nowMs = Date.now()) {
  if (!secret || secret.length < 32) throw new PublicError('一致性修复需要有效会话密钥');
  const [subscriptions, nodes] = await Promise.all([
    db.prepare('SELECT id,node_ids FROM subscriptions ORDER BY id LIMIT 101').all<{ id: string; node_ids: string | null }>(),
    db.prepare('SELECT id FROM nodes ORDER BY id LIMIT 5001').all<{ id: string }>(),
  ]);
  if (subscriptions.results.length > 100 || nodes.results.length > 5000) throw new PublicError('一致性修复超出库存上限');
  const inventory = new Set(nodes.results.map(row => row.id));
  const updates: RepairUpdate[] = [];
  for (const row of subscriptions.results) {
    if (typeof row.node_ids !== 'string' || row.node_ids.length > 131072) throw new PublicError('订阅节点引用损坏或超限');
    let ids: unknown;
    try { ids = JSON.parse(row.node_ids); } catch { throw new PublicError('订阅节点引用损坏或超限'); }
    if (!Array.isArray(ids) || ids.length > 5000 || ids.some(id => typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id))) {
      throw new PublicError('订阅节点引用损坏或超限');
    }
    const next: string[] = [], seen = new Set<string>();
    let removedMissingReferences = 0, removedDuplicateReferences = 0;
    for (const id of ids as string[]) {
      if (!inventory.has(id)) { removedMissingReferences++; continue; }
      if (seen.has(id)) { removedDuplicateReferences++; continue; }
      seen.add(id);
      next.push(id);
    }
    if (removedMissingReferences || removedDuplicateReferences) updates.push({ id: row.id, before: row.node_ids,
      after: JSON.stringify(next), removedMissingReferences, removedDuplicateReferences });
  }
  const plan: RepairPlan = { version: 1, expiresAt: nowMs + lifetimeMs, updates };
  const token = await encryptPlan(secret, plan);
  if (token.length > 1_000_000) throw new PublicError('一致性修复计划过大，请缩小库存后重试');
  return { version: 1, dryRun: true, expiresAt: new Date(plan.expiresAt).toISOString(), affectedSubscriptions: updates.length,
    removedMissingReferences: updates.reduce((sum, update) => sum + update.removedMissingReferences, 0),
    removedDuplicateReferences: updates.reduce((sum, update) => sum + update.removedDuplicateReferences, 0),
    planToken: token };
}

export async function readConfirmedConsistencyRepair(token: unknown, secret: string, nowMs = Date.now()) {
  if (typeof token !== 'string' || token.length > 1_000_000 || !secret || secret.length < 32) throw new PublicError('一致性修复计划无效');
  const plan = await decryptPlan(secret, token);
  if (!plan || plan.version !== 1 || !Number.isSafeInteger(plan.expiresAt) || plan.expiresAt <= nowMs || !Array.isArray(plan.updates) || plan.updates.length > 100 ||
      plan.updates.some(update => !update || typeof update.id !== 'string' || !/^[\w-]{1,128}$/.test(update.id) ||
        typeof update.before !== 'string' || typeof update.after !== 'string' || update.before === update.after ||
        !Number.isSafeInteger(update.removedMissingReferences) || update.removedMissingReferences < 0 ||
        !Number.isSafeInteger(update.removedDuplicateReferences) || update.removedDuplicateReferences < 0) ||
      new Set(plan.updates.map(update => update.id)).size !== plan.updates.length) {
    throw new PublicError('一致性修复计划已过期或无效');
  }
  return plan;
}

export async function createConsistencyRollbackToken(plan: RepairPlan, secret: string, nowMs = Date.now()) {
  if (!secret || secret.length < 32 || plan.version !== 1 || plan.expiresAt <= nowMs) throw new PublicError('一致性回滚计划无效');
  const updates = plan.updates.map(update => ({ ...update, before: update.after, after: update.before }));
  const token = await encryptPlan(secret, { version: 1, expiresAt: Math.min(plan.expiresAt, nowMs + lifetimeMs), updates });
  if (token.length > 1_000_000) throw new PublicError('一致性回滚计划过大');
  return token;
}

export function applyConsistencyRepairPlan(db: D1Database, updates: RepairUpdate[]) {
  if (!updates.length) return db.batch([]);
  const writes = updates.flatMap(update => [
    db.prepare('UPDATE subscriptions SET node_ids=? WHERE id=? AND node_ids=?').bind(update.after, update.id, update.before),
    db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json('consistency repair transaction conflict') END AS valid"),
  ]);
  return db.batch(writes);
}
