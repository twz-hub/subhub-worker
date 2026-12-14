import { PublicError } from './util';

const lifetimeMs = 5 * 60_000;
type RepairUpdate = { id: string; before: string; after: string };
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
    const next = ids.filter((id): id is string => inventory.has(id));
    if (next.length !== ids.length) updates.push({ id: row.id, before: row.node_ids, after: JSON.stringify(next) });
  }
  const plan: RepairPlan = { version: 1, expiresAt: nowMs + lifetimeMs, updates };
  const token = await encryptPlan(secret, plan);
  if (token.length > 1_000_000) throw new PublicError('一致性修复计划过大，请缩小库存后重试');
  return { version: 1, dryRun: true, expiresAt: new Date(plan.expiresAt).toISOString(), affectedSubscriptions: updates.length,
    removedMissingReferences: updates.reduce((sum, update) => sum + JSON.parse(update.before).length - JSON.parse(update.after).length, 0),
    planToken: token };
}

export async function readConfirmedConsistencyRepair(token: unknown, secret: string, nowMs = Date.now()) {
  if (typeof token !== 'string' || token.length > 1_000_000 || !secret || secret.length < 32) throw new PublicError('一致性修复计划无效');
  const plan = await decryptPlan(secret, token);
  if (plan.version !== 1 || !Number.isSafeInteger(plan.expiresAt) || plan.expiresAt <= nowMs || !Array.isArray(plan.updates) || plan.updates.length > 100) {
    throw new PublicError('一致性修复计划已过期或无效');
  }
  return plan;
}
