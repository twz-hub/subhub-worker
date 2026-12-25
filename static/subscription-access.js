'use strict';

window.SubHubSubscriptionAccess = (() => {
  const statuses = {
    none: ['未申请', '提交订阅申请后，等待管理员审核。'],
    pending: ['待审核', '申请已提交，正在等待管理员审核。'],
    approved: ['已开通', '订阅已开通。'],
    rejected: ['未通过', '申请未通过，可补充说明后重新申请。'],
    disabled: ['已停用', '订阅已停用，可重新提交申请。'],
  };
  let deps;
  let subscription = null;
  let requests = [];
  let target = 'clash';
  let mineRequest = 0;
  let listRequest = 0;
  let applying = false;
  let reviewing = false;
  let rotating = false;
  let subscriptionOwner = null;
  let activeDownload = null;
  const formats = new Set(['clash', 'singbox', 'base64']);

  function subscriptionUrl(token, format, origin, download = false) {
    return origin + '/sub/' + encodeURIComponent(token) + '?target=' + encodeURIComponent(format) + (download ? '&download=1' : '');
  }

  function renderTraffic(subs, loaded, failed, trafficBar) {
    const session = deps.getSession();
    if (!session.authenticated || !session.admin) return;
    const box = deps.$('#trafficList'), hint = deps.$('#trafficHint');
    if (!loaded) {
      hint.textContent = '';
      box.innerHTML = '<div class="empty-mini">' + (failed ? '订阅来源读取失败，请刷新重试' : '加载中') + '</div>';
      return;
    }
    const tracked = subs.filter(item => Number.isSafeInteger(item.traffic?.total) && item.traffic.total > 0);
    hint.textContent = tracked.length + '/' + subs.length;
    if (!tracked.length) {
      box.innerHTML = '<div class="empty-mini">' + (subs.length ? '订阅源暂未上报流量信息' : '暂无订阅流量<button class="link-btn" data-goto="import">添加订阅源 ' + deps.iconHTML('arrow-right', 'ic-xs') + '</button>') + '</div>';
      return;
    }
    let total = 0, totalKnown = true, used = 0, expire = 0, known = true;
    for (const { traffic } of tracked) {
      if (Number.isSafeInteger(total + traffic.total)) total += traffic.total;
      else totalKnown = false;
      if (Number.isSafeInteger(traffic.upload) && traffic.upload >= 0 && Number.isSafeInteger(traffic.download) && traffic.download >= 0 && Number.isSafeInteger(used + traffic.upload + traffic.download)) used += traffic.upload + traffic.download;
      else known = false;
      if (Number.isFinite(traffic.expire) && traffic.expire > 0 && traffic.expire <= 253402271999 && (!expire || traffic.expire < expire)) expire = traffic.expire;
    }
    box.innerHTML = (totalKnown ? '<div class="tr-agg">' + trafficBar({ upload: known ? used : null, download: 0, total, expire }) + '</div>' : '') + tracked.map(item => '<div class="tr-row"><span class="tr-name" title="' + deps.esc(item.name) + '">' + deps.esc(item.name) + '</span>' + trafficBar(item.traffic) + '</div>').join('');
  }

  function current(session) {
    const now = deps.getSession();
    return !!session && now.authenticated && now.epoch === session.epoch && now.admin === session.admin;
  }

  function getUrl(format = target, download = false) {
    if (!formats.has(format) || !current(subscriptionOwner) || subscriptionOwner.admin || rotating ||
      !subscription || subscription.status !== 'approved' || !subscription.token) return '';
    return subscriptionUrl(subscription.token, format, location.origin, download);
  }

  function clearLink() {
    deps.$('#mySubscriptionUrl').value = '';
    deps.$('#btnDownloadMySubscription').removeAttribute('href');
    deps.$('#btnCopyMySubscription').disabled = true;
    deps.$('#btnRotateMySubscription').disabled = true;
    deps.$('#mySubscriptionApproved').hidden = true;
  }

  function clear() {
    mineRequest++;
    listRequest++;
    subscription = null;
    subscriptionOwner = null;
    requests = [];
    applying = false;
    reviewing = false;
    rotating = false;
    if (activeDownload) activeDownload.controller.abort();
    activeDownload = null;
    target = 'clash';
    if (!deps) return;
    clearLink();
    for (const id of ['mySubscriptionBody', 'mySubscriptionForm', 'mySubscriptionDetails',
      'mySubscriptionError', 'subscriptionRequestsError']) deps.$('#' + id).hidden = true;
    for (const id of ['mySubscriptionRequestNote', 'mySubscriptionReviewNote', 'mySubscriptionUpdated',
      'mySubscriptionError', 'subscriptionRequestsError', 'subscriptionRequestList']) deps.$('#' + id).textContent = '';
    deps.$('#mySubscriptionNote').value = '';
    deps.$('#mySubscriptionTarget').value = target;
    deps.$('#mySubscriptionStatus').textContent = '加载中';
    deps.$('#mySubscriptionMessage').textContent = '正在读取订阅状态...';
    deps.$('#subscriptionRequestCount').textContent = '';
    deps.$('#btnDownloadMySubscription').removeAttribute('aria-busy');
    for (const id of ['btnRequestSubscription', 'btnRefreshMySubscription', 'btnRefreshSubscriptionRequests']) deps.$('#' + id).disabled = false;
  }

  function renderLink() {
    clearLink();
    const url = getUrl();
    if (!url) return;
    deps.$('#mySubscriptionApproved').hidden = false;
    deps.$('#mySubscriptionUrl').value = url;
    deps.$('#btnDownloadMySubscription').href = getUrl(target, true);
    deps.$('#btnCopyMySubscription').disabled = false;
    deps.$('#btnRotateMySubscription').disabled = false;
    deps.$('#mySubscriptionFormatNote').textContent = target === 'base64'
      ? 'Base64 仅包含节点链接，不保留分组；需要分组请选择 Clash / Mihomo 或 sing-box。'
      : '订阅按来源或导入批次分组，自定义分组优先。';
  }

  function renderMine(next, session) {
    const status = next?.status;
    if (!Object.hasOwn(statuses, status)) throw new Error('订阅状态异常，请刷新后重试');
    if (status === 'approved' && !next.token) throw new Error('订阅链接暂不可用，请刷新后重试');
    subscription = next;
    subscriptionOwner = session;
    const description = statuses[status];
    deps.$('#mySubscriptionBody').hidden = false;
    deps.$('#mySubscriptionError').hidden = true;
    deps.$('#mySubscriptionStatus').textContent = description[0];
    deps.$('#mySubscriptionStatus').dataset.status = status;
    deps.$('#mySubscriptionMessage').textContent = description[1];
    deps.$('#mySubscriptionDetails').hidden = status === 'none';
    deps.$('#mySubscriptionRequestNote').textContent = subscription.request_note || '未填写';
    deps.$('#mySubscriptionReviewRow').hidden = !subscription.review_note;
    deps.$('#mySubscriptionReviewNote').textContent = subscription.review_note || '';
    deps.$('#mySubscriptionUpdated').textContent = subscription.updated || subscription.created || '-';
    deps.$('#mySubscriptionForm').hidden = !['none', 'rejected', 'disabled'].includes(status);
    deps.$('#btnRequestSubscription').innerHTML = deps.iconHTML('plus') + (status === 'none' ? '申请订阅' : '重新申请');
    renderLink();
  }

  async function loadMine() {
    const session = deps.getSession();
    if (!session.authenticated || session.admin || applying || rotating) return null;
    const request = ++mineRequest;
    deps.$('#btnRefreshMySubscription').disabled = true;
    try {
      const result = await deps.api('/api/my/subscription');
      if (!current(session) || request !== mineRequest) return;
      renderMine(result.subscription, session);
      return subscription;
    } catch (error) {
      if (!current(session) || request !== mineRequest) return;
      subscription = null;
      subscriptionOwner = null;
      clearLink();
      deps.$('#mySubscriptionBody').hidden = true;
      deps.$('#mySubscriptionStatus').textContent = '加载失败';
      deps.$('#mySubscriptionMessage').textContent = '暂时无法读取订阅状态。';
      deps.$('#mySubscriptionError').textContent = error.message;
      deps.$('#mySubscriptionError').hidden = false;
      return null;
    } finally {
      if (current(session) && request === mineRequest) deps.$('#btnRefreshMySubscription').disabled = false;
    }
  }

  async function apply(event) {
    event.preventDefault();
    const session = deps.getSession();
    if (!session.authenticated || session.admin || applying || !subscription ||
      !['none', 'rejected', 'disabled'].includes(subscription.status)) return;
    const inputNote = deps.$('#mySubscriptionNote').value;
    const note = inputNote.trim();
    if (note.length > 500) { deps.toast('申请说明不能超过 500 字', 'warn'); return; }
    applying = true;
    const request = ++mineRequest;
    deps.$('#btnRequestSubscription').disabled = true;
    deps.$('#btnRefreshMySubscription').disabled = true;
    try {
      const result = await deps.post('/api/my/subscription/request', { note });
      if (!current(session) || request !== mineRequest) return;
      if (result.subscription?.status === 'none') throw new Error('申请状态暂不可用，请刷新确认');
      renderMine(result.subscription, session);
      if (deps.$('#mySubscriptionNote').value === inputNote) deps.$('#mySubscriptionNote').value = '';
      deps.toast('订阅申请已提交');
    } catch (error) {
      if (!current(session) || request !== mineRequest) return;
      deps.toast(error.message, 'err');
    } finally {
      if (current(session) && request === mineRequest) {
        applying = false;
        deps.$('#btnRequestSubscription').disabled = false;
        deps.$('#btnRefreshMySubscription').disabled = false;
      }
    }
  }

  async function rotate() {
    const session = deps.getSession();
    if (!getUrl() || applying || rotating) return;
    const retry = () => deps.toast('订阅状态刷新后请重试', 'warn');
    if (deps.$('#btnRefreshMySubscription').disabled) return retry();
    const expectedToken = subscription.token;
    const beforeConfirmation = mineRequest;
    const confirmed = await deps.confirmModal('重置订阅链接',
      '原订阅链接将立即失效。重置后需要在所有客户端更新订阅地址，确定继续？', '重置链接');
    if (!confirmed || !current(session) || rotating || applying) return;
    if (beforeConfirmation !== mineRequest || subscription?.token !== expectedToken || !getUrl()) return retry();
    rotating = true;
    const request = ++mineRequest;
    if (activeDownload) activeDownload.controller.abort();
    clearLink();
    deps.$('#btnRefreshMySubscription').disabled = true;
    try {
      const result = await deps.post('/api/my/subscription/rotate', { expected_token: expectedToken });
      if (!current(session) || request !== mineRequest) return;
      if (typeof result.token !== 'string' || !/^uk-[a-f0-9]{48}$/.test(result.token)) {
        throw new Error('新链接未能确认，请刷新订阅状态');
      }
      rotating = false;
      renderMine({ ...subscription, token: result.token, updated: result.updated }, session);
      deps.toast('订阅链接已重置，请更新客户端中的订阅地址');
    } catch (error) {
      if (!current(session) || request !== mineRequest) return;
      subscription = null;
      subscriptionOwner = null;
      clearLink();
      deps.$('#mySubscriptionBody').hidden = true;
      deps.$('#mySubscriptionStatus').textContent = '请刷新确认';
      deps.$('#mySubscriptionMessage').textContent = '链接重置结果尚未确认。';
      deps.$('#mySubscriptionError').textContent = error.message + '；请刷新后使用服务器确认的链接。';
      deps.$('#mySubscriptionError').hidden = false;
    } finally {
      if (current(session) && request === mineRequest) {
        rotating = false;
        deps.$('#btnRefreshMySubscription').disabled = false;
      }
    }
  }

  async function copy(format = target, button) {
    const url = getUrl(format);
    if (!url) return false;
    return deps.copyText(url, button || deps.$('#btnCopyMySubscription'));
  }

  async function download(format = target) {
    const url = getUrl(format, true);
    if (!url || activeDownload || !deps.downloadFile) return false;
    const session = deps.getSession(), token = subscription.token;
    const owner = { controller: new AbortController(), current: () => !owner.controller.signal.aborted && current(session) &&
      !rotating && subscription?.token === token && subscription?.status === 'approved' };
    activeDownload = owner;
    deps.$('#btnDownloadMySubscription').setAttribute?.('aria-busy', 'true');
    try {
      const saved = await deps.downloadFile(url, format, owner);
      if (!owner.current()) return false;
      if (saved !== true) throw new Error('配置下载失败，请重试');
      deps.toast('已开始下载订阅配置');
      return true;
    } catch (error) {
      if (owner.current()) {
        if (error.status === 403) {
          subscription = null;
          subscriptionOwner = null;
          clearLink();
          deps.$('#mySubscriptionBody').hidden = true;
          deps.$('#mySubscriptionStatus').textContent = '请刷新确认';
          deps.$('#mySubscriptionMessage').textContent = '订阅权限或链接已变化。';
          deps.$('#mySubscriptionError').textContent = '请刷新订阅状态，确认当前权限与有效链接。';
          deps.$('#mySubscriptionError').hidden = false;
        }
        deps.toast(error.message || '配置下载失败，请重试', 'err');
      }
      return false;
    } finally {
      if (activeDownload === owner) {
        activeDownload = null;
        deps.$('#btnDownloadMySubscription').removeAttribute('aria-busy');
      }
    }
  }

  function renderRequests() {
    const pending = requests.filter(item => item.status === 'pending').length;
    deps.$('#subscriptionRequestCount').textContent = pending + ' 条待审核 / ' + requests.length + ' 条申请';
    deps.$('#subscriptionRequestList').innerHTML = requests.length ? requests.map(item => {
      const status = statuses[item.status]?.[0] || item.status;
      const actions = item.status === 'pending' ? [['approve', 'check', '开通'], ['reject', 'x', '拒绝']] :
        (item.status === 'approved' ? [['disable', 'x', '停用']] : []);
      return '<article class="subscription-request-row"><div class="request-heading"><strong>' + deps.esc(item.username) +
        '</strong><span class="chip" data-status="' + deps.esc(item.status) + '">' + deps.esc(status) + '</span></div>' +
        '<dl class="access-meta"><div><dt>申请说明</dt><dd>' + deps.esc(item.request_note || '未填写') + '</dd></div>' +
        (item.review_note ? '<div><dt>审核说明</dt><dd>' + deps.esc(item.review_note) + '</dd></div>' : '') +
        '<div><dt>更新时间</dt><dd>' + deps.esc(item.updated || item.created || '-') + '</dd></div></dl>' +
        '<div class="request-actions">' + actions.map(([action, icon, label]) => '<button class="btn btn-sm ' +
          (action === 'approve' ? 'btn-primary' : 'btn-ghost') + '" data-review-user="' + deps.esc(item.user_id) +
          '" data-review-action="' + action + '"' + (reviewing ? ' disabled' : '') + '>' + deps.iconHTML(icon) + label + '</button>').join('') + '</div></article>';
    }).join('') : '<div class="empty-mini">暂无订阅申请</div>';
  }

  async function loadRequests() {
    const session = deps.getSession();
    if (!session.authenticated || !session.admin || reviewing) return;
    const request = ++listRequest;
    deps.$('#btnRefreshSubscriptionRequests').disabled = true;
    try {
      const result = await deps.api('/api/subscription-requests');
      if (!current(session) || request !== listRequest) return;
      if (!Array.isArray(result.requests)) throw new Error('申请列表读取失败，请刷新重试');
      requests = result.requests;
      deps.$('#subscriptionRequestsError').hidden = true;
      renderRequests();
    } catch (error) {
      if (!current(session) || request !== listRequest) return;
      requests = [];
      deps.$('#subscriptionRequestCount').textContent = '';
      deps.$('#subscriptionRequestList').innerHTML = '';
      deps.$('#subscriptionRequestsError').textContent = error.message;
      deps.$('#subscriptionRequestsError').hidden = false;
    } finally {
      if (current(session) && request === listRequest) deps.$('#btnRefreshSubscriptionRequests').disabled = false;
    }
  }

  async function review(event) {
    const button = event.target.closest('[data-review-user]');
    const session = deps.getSession();
    if (!button || reviewing || !session.authenticated || !session.admin) return;
    const userId = button.dataset.reviewUser;
    const action = button.dataset.reviewAction;
    const item = requests.find(entry => entry.user_id === userId);
    if (!item || !(item.status === 'pending' && ['approve', 'reject'].includes(action) ||
      item.status === 'approved' && action === 'disable')) return;
    const retry = () => deps.toast('申请列表刷新后请重试', 'warn');
    if (deps.$('#btnRefreshSubscriptionRequests').disabled) return retry();
    const beforeConfirmation = listRequest;
    const labels = { approve: '开通订阅', reject: '拒绝申请', disable: '停用订阅' };
    const note = await deps.promptModal(labels[action], '用户：' + item.username, '审核说明（选填，最多 500 字）', '');
    if (note === null || !current(session) || reviewing) return;
    if (beforeConfirmation !== listRequest) return retry();
    if (note.length > 500) { deps.toast('审核说明不能超过 500 字', 'warn'); return; }
    reviewing = true;
    const request = ++listRequest;
    renderRequests();
    deps.$('#btnRefreshSubscriptionRequests').disabled = true;
    try {
      const result = await deps.post('/api/subscription-requests/review', { user_id: userId, action, note: note.trim() });
      if (!current(session) || request !== listRequest) return;
      const expected = { approve: 'approved', reject: 'rejected', disable: 'disabled' }[action];
      if (result.subscription?.user_id !== userId || result.subscription.status !== expected) {
        throw new Error('未能确认审核结果，请核对刷新后的申请列表');
      }
      deps.toast(labels[action] + '成功');
    } catch (error) {
      if (!current(session) || request !== listRequest) return;
      deps.toast(error.message, 'err');
    } finally {
      if (current(session) && request === listRequest) {
        reviewing = false;
        await loadRequests();
      }
    }
  }

  function bind(helpers) {
    deps = helpers;
    deps.$('#mySubscriptionForm').addEventListener('submit', apply);
    deps.$('#btnRefreshMySubscription').addEventListener('click', loadMine);
    deps.$('#btnRotateMySubscription').addEventListener('click', rotate);
    deps.$('#btnDownloadMySubscription').addEventListener('click', event => {
      event.preventDefault();
      return download();
    });
    deps.$('#btnRefreshSubscriptionRequests').addEventListener('click', loadRequests);
    deps.$('#subscriptionRequestList').addEventListener('click', review);
    deps.$('#mySubscriptionTarget').addEventListener('change', event => {
      target = formats.has(event.target.value) ? event.target.value : 'clash';
      deps.$('#mySubscriptionTarget').value = target;
      renderLink();
    });
    deps.$('#btnCopyMySubscription').addEventListener('click', () => copy());
    clear();
  }

  return { bind, clear, loadMine, loadRequests, subscriptionUrl, getUrl, copy, download, renderTraffic };
})();
