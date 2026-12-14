import type { SubscriptionTarget } from './subscription-distribution';

export const TOKEN_PERMISSION_TIERS = ['basic', 'standard', 'full'] as const;
export type TokenPermissionTier = typeof TOKEN_PERMISSION_TIERS[number];

const targets: Record<TokenPermissionTier, readonly SubscriptionTarget[]> = {
  basic: ['clash'],
  standard: ['clash', 'base64', 'links'],
  full: ['clash', 'base64', 'links', 'singbox'],
};

export function normalizeTokenTier(value: unknown): TokenPermissionTier {
  return value === 'basic' || value === 'standard' || value === 'full' ? value : 'full';
}

export function tokenAllowedTargets(value: unknown): readonly SubscriptionTarget[] {
  return targets[normalizeTokenTier(value)];
}

export function canTokenReadTarget(tier: unknown, target: unknown): target is SubscriptionTarget {
  return typeof target === 'string' && (targets[normalizeTokenTier(tier)] as readonly string[]).includes(target);
}
