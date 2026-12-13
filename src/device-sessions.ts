export type DeviceCategory = 'desktop' | 'mobile' | 'tablet' | 'unknown';
export interface DeviceSession {
  sid: string;
  userId: string;
  version: string;
  device: DeviceCategory;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}
export interface DeviceSessionView {
  id: string;
  device: DeviceCategory;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  current: boolean;
}
export const DEVICE_SESSION_LIMIT = 2000;
export const DEVICE_SESSION_OWNER_LIMIT = 20;
export const DEVICE_SESSION_TOUCH_MS = 15 * 60 * 1000;

export function deviceCategory(userAgent: string | null): DeviceCategory {
  const value = (userAgent || '').slice(0, 512);
  if (/ipad|tablet/i.test(value)) return 'tablet';
  if (/mobile|iphone|android/i.test(value)) return 'mobile';
  return /windows|macintosh|x11|linux/i.test(value) ? 'desktop' : 'unknown';
}

export function normalizeDeviceSessions(value: unknown, nowMs = Date.now()): DeviceSession[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.filter((entry): entry is DeviceSession => {
    if (!entry || typeof entry !== 'object' || !/^[a-f0-9]{32}$/.test(entry.sid) || seen.has(entry.sid) ||
        typeof entry.userId !== 'string' || !entry.userId || entry.userId.length > 128 ||
        typeof entry.version !== 'string' || !entry.version || entry.version.length > 128 ||
        !['desktop', 'mobile', 'tablet', 'unknown'].includes(entry.device) ||
        !Number.isSafeInteger(entry.createdAt) || !Number.isSafeInteger(entry.lastSeenAt) ||
        !Number.isSafeInteger(entry.expiresAt) || entry.createdAt > nowMs || entry.createdAt < 0 ||
        entry.lastSeenAt < entry.createdAt || entry.lastSeenAt > nowMs || entry.expiresAt <= nowMs ||
        entry.expiresAt > entry.createdAt + 7 * 86400 * 1000) return false;
    seen.add(entry.sid);
    return true;
  }).slice(0, DEVICE_SESSION_LIMIT).map(entry => ({
    sid: entry.sid, userId: entry.userId, version: entry.version, device: entry.device,
    createdAt: entry.createdAt, lastSeenAt: entry.lastSeenAt, expiresAt: entry.expiresAt,
  }));
}

export function registerSession(state: DeviceSession[], entry: DeviceSession, nowMs = Date.now()): boolean {
  const valid = normalizeDeviceSessions([entry], nowMs)[0];
  if (!valid) return false;
  const live = normalizeDeviceSessions(state, nowMs).filter(item => item.userId !== entry.userId || item.version === entry.version);
  if (live.some(item => item.sid === entry.sid) || live.length >= DEVICE_SESSION_LIMIT ||
      live.filter(item => item.userId === entry.userId).length >= DEVICE_SESSION_OWNER_LIMIT) return false;
  state.splice(0, state.length, ...live, valid);
  return true;
}

export function checkSession(state: DeviceSession[], userId: string, version: string, sid: string, nowMs = Date.now()): boolean {
  const entry = state.find(item => item.sid === sid && item.userId === userId && item.version === version && item.expiresAt > nowMs);
  if (!entry) return false;
  if (nowMs - entry.lastSeenAt >= DEVICE_SESSION_TOUCH_MS) entry.lastSeenAt = nowMs;
  return true;
}

export function listSessions(state: DeviceSession[], userId: string, version: string, currentSid?: string, nowMs = Date.now()): DeviceSessionView[] {
  return normalizeDeviceSessions(state, nowMs).filter(entry => entry.userId === userId && entry.version === version)
    .sort((left, right) => right.createdAt - left.createdAt).map(entry => ({
      id: entry.sid, device: entry.device, createdAt: entry.createdAt, lastSeenAt: entry.lastSeenAt,
      expiresAt: entry.expiresAt, current: entry.sid === currentSid,
    }));
}

export function revokeSession(state: DeviceSession[], userId: string, version: string, sid: string): boolean {
  const index = state.findIndex(entry => entry.userId === userId && entry.version === version && entry.sid === sid);
  if (index < 0) return false;
  state.splice(index, 1);
  return true;
}
