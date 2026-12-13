'use strict';

async function download(url, format, owner) {
  if (!owner.current()) return false;
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.any([owner.controller.signal, AbortSignal.timeout(30000)]) });
  } catch (error) {
    throw new Error(['AbortError', 'TimeoutError'].includes(error.name) ? '下载已取消或超时，请重试' : '网络连接失败，请重试');
  }
  if (!owner.current()) return false;
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (!owner.current()) return false;
    if (response.status === 401 && data.auth) owner.onAuth?.(!!data.setup_required);
    const failure = new Error(data.error || '订阅下载失败 (' + response.status + ')');
    failure.status = response.status;
    throw failure;
  }
  const expectedType = { clash: 'text/yaml', singbox: 'application/json', base64: 'text/plain' }[format];
  if (!expectedType || response.headers.get('Content-Type')?.split(';')[0].trim() !== expectedType) throw new Error('下载响应格式异常，请刷新订阅状态后重试');
  const blob = await response.blob();
  if (!owner.current()) return false;
  if (!blob.size) throw new Error('订阅中暂无可导出的节点');
  const objectUrl = URL.createObjectURL(blob), anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = { clash: 'wz-proxy-clash.yaml', singbox: 'wz-proxy-singbox.json', base64: 'wz-proxy-base64.txt' }[format];
  anchor.hidden = true;
  try { document.body.appendChild(anchor); anchor.click(); }
  finally { anchor.remove(); setTimeout(() => URL.revokeObjectURL(objectUrl), 1000); }
  return true;
}

window.SubHubPersonalDownload = Object.freeze({ download });
