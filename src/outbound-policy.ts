import { AppSignal, PublicError } from './util';

export type RemoteHttpEgress = Pick<Fetcher, 'fetch'>;

export interface RemoteHttpPolicy {
  REMOTE_HTTP_ENABLED?: string;
  REMOTE_HTTP_TRANSPORT?: string;
  EGRESS?: RemoteHttpEgress;
}

export const REMOTE_HTTP_DISABLED_MESSAGE = '部署已暂停远程 HTTP 抓取，请先在本地获取订阅正文，再使用粘贴配置导入';

export function remoteHttpEnabled(env: RemoteHttpPolicy | undefined): boolean {
  // This capability belongs to Worker deployment bindings, never panel settings,
  // request data or backups. The public-fetch path stays closed until its
  // platform DNS-rebinding boundary has deployment evidence.
  const transport = env?.REMOTE_HTTP_TRANSPORT;
  return env?.REMOTE_HTTP_ENABLED === 'true' && (transport === undefined || transport === 'gateway');
}

export function assertRemoteHttpEnabled(env: RemoteHttpPolicy | undefined): void {
  if (!remoteHttpEnabled(env)) throw new AppSignal('REMOTE_HTTP_DISABLED');
}

export function requireRemoteHttpEgress(env: RemoteHttpPolicy): RemoteHttpEgress {
  if (env.REMOTE_HTTP_TRANSPORT === 'public-fetch') {
    throw new AppSignal('REMOTE_HTTP_DISABLED');
  }
  if (env.REMOTE_HTTP_TRANSPORT !== undefined && env.REMOTE_HTTP_TRANSPORT !== 'gateway') {
    throw new PublicError('远程 HTTP 出站模式无效，已拒绝远程请求');
  }
  const egress = env.EGRESS;
  if (!egress || typeof egress.fetch !== 'function') {
    throw new PublicError('安全出站服务未配置，已拒绝远程请求');
  }
  return egress;
}
