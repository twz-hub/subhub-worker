import type { CloudRuntime } from './cloud-runtime';
import type { RemoteHttpEgress } from './outbound-policy';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  SESSION_SECRET?: string;
  AUDIT_EXPORT_SIGNING_KEYS?: string;
  AUDIT_EXPORT_SIGNING_ROTATION_SCHEDULE?: string;
  BACKUP_COMPARISON_EVIDENCE_SIGNING_KEYS?: string;
  ALERT_CHANNEL_POLICY_JSON?: string;
  SETUP_TOKEN?: string;
  APP_VERSION?: string;
  REMOTE_HTTP_ENABLED?: string;
  REMOTE_HTTP_TRANSPORT?: string;
  EGRESS?: RemoteHttpEgress;
  // Only the coordinator constructs this capability; never derived from HTTP.
  CLOUD?: CloudRuntime;
}

export interface Session {
  id: string;
  username: string;
  role: 'admin' | 'user';
  version: string;
  sid?: string;
}

export interface Context {
  env: Env;
  url: URL;
  request: Request;
  session?: Session;
  data: Record<string, any>;
  dataWriteLeaseToken?: string;
}

export type Handler = (ctx: Context) => Promise<Response>;

export interface NodeRecord {
  id: string;
  name: string;
  detail: Record<string, any>;
  type: string;
  server: string;
  port: number;
  fingerprint: string;
  country: string;
  status: 'unknown' | 'checking' | 'alive' | 'dead';
  latency_ms: number | null;
  fail_reason: string | null;
  last_check: string | null;
  history: Array<{ t: string; ok: number; ms: number | null; reason?: string }>;
  fail_streak: number;
  disabled: number | boolean;
  pinned: number | boolean;
  node_group: string;
  export_groups?: Array<{ key: string; label: string }>;
  clash_delay_ms: number | null;
  clash_delay_at: string | null;
  source: string;
  created: string;
  [key: string]: any;
}

export interface ParsedNode { detail: Record<string, any>; name: string }

export interface Settings {
  check_interval_min: number;
  check_timeout_s: number;
  exclude_dead_in_sub: boolean;
  auto_disable_n: number;
  clash_dns: boolean;
  auto_backup: boolean;
  auto_sync_min: number;
  clash_api_url: string;
  clash_api_secret: string;
  clash_sync_min: number;
  check_concurrency: number;
  [key: string]: unknown;
}
