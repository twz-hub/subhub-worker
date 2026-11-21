import { AppSignal } from './util';

export interface RemoteHttpPolicy {
  REMOTE_HTTP_ENABLED?: string;
}

export const REMOTE_HTTP_DISABLED_MESSAGE = '部署已暂停远程 HTTP 抓取，请先在本地获取订阅正文，再使用粘贴配置导入';

export function remoteHttpEnabled(env: RemoteHttpPolicy | undefined): boolean {
  // This capability belongs to Worker deployment bindings, never panel settings,
  // request data or backups. Unknown and missing values always fail closed.
  return env?.REMOTE_HTTP_ENABLED === 'true';
}

export function assertRemoteHttpEnabled(env: RemoteHttpPolicy | undefined): void {
  if (!remoteHttpEnabled(env)) throw new AppSignal('REMOTE_HTTP_DISABLED');
}
