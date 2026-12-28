'use strict';

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

const state = {
  page: 'dashboard',
  nodes: [],
  nodeQueryKey: null,
  nodeTotal: null,
  summary: null,
  runtime: null,
  filters: { q: '', status: '', country: '' },
  sortMode: 'default',
  qualityFilter: '',
  protocolFilter: '',
  sourceFilter: '',
  renderLimit: 200,
  nodeOffset: 0,
  selected: new Set(),
  countries: [],
  tokens: [],
  exportTarget: 'clash',
  authMode: 'login',
  subs: [],
  users: [],
  me: { id: '', authenticated: false, username: '', role: 'user' },
  settings: null,
  pollTimer: null,
};
let authEpoch = 0;
let healthAnalyticsStarted = false;
let healthAnalyticsRequest = null;
let cancelActiveModal = null;
let cancelImportPreview = null;


function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function timeAgo(s) {
  if (!s) return '—';
  const stamp = typeof s === 'string' ? globalThis.SubHubTime?.parse(s) : new Date(s).getTime();
  if (!Number.isFinite(stamp)) return '时间暂不可用';
  const diff = (Date.now() - stamp) / 1000;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
  if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
  return Math.floor(diff / 86400) + ' 天前';
}

async function api(path, opts) {
  const epoch = authEpoch;
  let resp;
  try {
    resp = await fetch(path, {
      ...(opts || {}),
      signal: (opts && opts.signal) || AbortSignal.timeout(30000),
    });
  } catch (e) {
    throw new Error(e.name === 'TimeoutError' || e.name === 'AbortError'
      ? '请求超时（30 秒）' : ('网络错误：' + e.message));
  }
  let data = null;
  try { data = await resp.json(); } catch (e) { }
  if (epoch !== authEpoch) throw new Error('登录状态已变更，请重试');
  if (data === null || typeof data !== 'object') {
    throw new Error(resp.ok ? '响应格式异常 (' + resp.status + ')'
      : '请求失败 (' + resp.status + ')');
  }
  if (resp.status === 401 && data.auth) {
    showAuthMask(!!data.setup_required);
    throw new Error(data.error || '需要登录');
  }
  if (!resp.ok || data.ok === false) {
    const error = new Error(data.error || ('请求失败 (' + resp.status + ')'));
    error.status = resp.status;
    error.code = data.code;
    throw error;
  }
  return data;
}


/* ---------------- 面板登录 ---------------- */
let setupRequired = false;
function showAuthMask(setup = false) {
  globalThis.SubHubAuth?.unauthenticated();
  globalThis.SubHubNodeBatch?.clearUndo();
  globalThis.SubHubPanelSubTemplates?.clear();
  globalThis.SubHubPanelPerformanceBudget?.clear();
  globalThis.SubHubPanelAccessibility?.clear();
  globalThis.SubHubMobileUX?.cancel();
  const authOrigin = typeof document === 'undefined' ? null : document.activeElement;
  authEpoch++;
  globalThis.SubHubImportTemplates?.clear();
  globalThis.SubHubSettingsBrowser?.clear();
  globalThis.SubHubSourceCards?.clear?.();
  healthAnalyticsStarted = false;
  healthAnalyticsRequest = null;
  window.SubHubRuntimeStatus?.clear();
  window.SubHubSubscriptionAccess?.clear();
  window.SubHubUserWorkspace?.clear();
  globalThis.SubHubHealthAnalytics?.clear();
  globalThis.SubHubPanelRegions?.clear();
  globalThis.SubHubPanelWeeklyReport?.clear();
  globalThis.SubHubPanelDataWizard?.clear();
  globalThis.SubHubPanelHealthCalendar?.clear();
  globalThis.SubHubPanelSubscriptionTraffic?.clear();
  globalThis.SubHubPanelSettingsBackup?.clear();
  globalThis.SubHubPanelAccountSwitch?.clear();
  globalThis.SubHubNodeFavorites?.clear();
  globalThis.SubHubPanelSyncTimeline?.clear();
  globalThis.SubHubPanelChartPng?.clear();
  globalThis.SubHubPanelLayout?.clear();
  globalThis.SubHubPanelKeyboardMacros?.clear();
  globalThis.SubHubPanelBatchSpeed?.clear();
  globalThis.SubHubPanelShareCard?.clear();
  globalThis.SubHubPanelSharePageV2?.clear();
  globalThis.SubHubPanelDashboardV2?.clear();
  globalThis.SubHubNodeCompareV2?.clear();
  globalThis.SubHubPanelShortcutsV2?.clear();
  globalThis.SubHubPanelNodeMap?.clear();
  globalThis.SubHubPanelSubHealth?.clear();
  globalThis.SubHubPanelNodeTags?.clear();
  globalThis.SubHubNodeBatchEdit?.clear();
  globalThis.SubHubPanelPwa?.clear();
  globalThis.SubHubPanelSubCalendar?.clear();
  globalThis.SubHubPanelBatchExport?.clear();
  globalThis.SubHubPanelThemeEditor?.clear();
  globalThis.SubHubAccountSecurity?.clear();
  globalThis.SubHubSelfSecurity?.clear();
  globalThis.SubHubSubscriptionTools?.clear();
  globalThis.SubHubNodeSavedViews?.clear();
  globalThis.SubHubKeyboardShortcuts?.clear();
  globalThis.SubHubPanelOnboarding?.clear();
  globalThis.SubHubNodeDetail?.clear($('#nodeDetailMount'));
  globalThis.SubHubSubLinksUX?.clear();
  globalThis.SubHubPanelOffline?.clear();
  globalThis.SubHubHealthTrends?.clear();
  globalThis.SubHubCommandPalette?.clear();
  globalThis.SubHubNodeCompare?.clear();
  globalThis.SubHubPanelObservations?.clear();
  globalThis.SubHubSignedLinks?.clear();
  globalThis.SubHubHealthAlertRules?.clear();
  setupRequired = setup;
  state.authMode = 'login';
  $('#authNotice').hidden = true;
  $('#authNotice').textContent = '';
  stopCheckPolling();
  if (cancelActiveModal) cancelActiveModal();
  if (cancelImportPreview) cancelImportPreview();
  closeDetail();
  closeDialogFocus($('#backupMask'));
  for (const id of ['previewMask', 'backupMask']) $('#' + id).hidden = true;
  state.me = { id: '', authenticated: false, username: '', role: 'user' };
  state.nodes = []; state.tokens = []; state.subs = []; state.users = [];
  subsLoaded = false;
  globalThis.SubHubSourceFeedback?.clear();
  globalThis.SubHubSourceSyncStatus?.clear();
  clearSortedNodeCache();
  globalThis.SubHubNodeWorkspace?.clearCache();
  globalThis.SubHubNodeWorkspace?.renderSummary($('#nodeWorkspaceSummary'), []);
  state.summary = null; state.runtime = null; state.settings = null;
  resetScheduleForm();
  state.countries = [];
  state.selected.clear();
  nodeLoadRequest++;
  subLoadRequest++;
  tokenLoadRequest++;
  for (const id of ['tokenList', 'subSourceList', 'userList', 'detailTitle', 'detailPre',
    'previewTitle', 'previewSummary', 'previewErrors', 'previewList', 'backupList', 'groupPreview', 'modalTitle', 'modalBody', 'toasts', 'topUserName',
    'clashStatusChip', 'clashLastSync', 'clashSyncResult', 'pkgNodes', 'pkgGroups', 'pkgSingboxSkipped', 'pkgLinksSkipped']) {
    $('#' + id).textContent = '';
  }
  for (const id of ['authPassword', 'authConfirmPassword', 'authSetupToken', 'detailGroup', 'modalInput',
    'pasteBox', 'importFile', 'subUrl', 'subName', 'previewGroup', 'tokenRemark', 'clashApiUrl',
    'clashApiSecret', 'newUsername', 'newUserPwd', 'restoreFile']) {
    $('#' + id).value = '';
  }
  for (const id of ['authGo', 'btnRefreshSummary', 'btnCopyLinks', 'btnSyncClash', 'btnImportPaste', 'btnImportSub', 'btnImportFile', 'previewConfirm', 'btnRefreshSubs', 'btnCreateToken', 'btnCreateUser']) btnBusy($('#' + id), false);
  $('#authModeLogin').disabled = false;
  $('#authModeRegister').disabled = false;
  $('#previewCancel').disabled = false;
  $('#previewGroup').disabled = false;
  $('#clashApiSecret').placeholder = 'secret（没有可留空）';
  $('#countryFilter').innerHTML = '<option value="">不限地区或分组</option>';
  $('#countryFilter').disabled = true;
  setNodeFilters({ q: '', status: '', country: '' });
  state.nodeQueryKey = null; state.nodeTotal = null;
  applyRole();
  setAuthPasswordVisible(false);
  globalThis.SubHubAuthUx?.activate();
  renderAuthMode();
  const mask = $('#authMask');
  mask.hidden = false;
  if (typeof openDialogFocus === 'function') {
    openDialogFocus(mask, setup ? $('#authSetupToken') : $('#authUsername'), authOrigin, () => {});
  }
}

function setAuthPasswordVisible(visible) {
  $('#authPassword').type = visible ? 'text' : 'password';
  const button = $('#authTogglePw');
  button.innerHTML = iconHTML(visible ? 'eye-off' : 'eye');
  button.title = visible ? '隐藏密码' : '显示密码';
  button.ariaLabel = button.title;
}

function renderAuthMode() {
  const registering = !setupRequired && state.authMode === 'register';
  $('#authSetupRow').hidden = !setupRequired;
  $('#authModes').hidden = setupRequired;
  $('#authConfirmRow').hidden = !registering;
  $('#authModeLogin').ariaPressed = String(!registering);
  $('#authModeRegister').ariaPressed = String(registering);
  $('.auth-form-title').textContent = setupRequired ? '创建管理员' : (registering ? '创建账号' : '欢迎回来');
  $('.auth-form-sub').textContent = setupRequired ? '输入初始化令牌，设置管理员账号与密码' :
    (registering ? '创建普通用户账号，订阅权限需管理员审核' : '登录账号，查看订阅或管理站点');
  $('#authGo').textContent = setupRequired ? '创建并登录' : (registering ? '注册' : '登录');
  $('#authPassword').autocomplete = setupRequired || registering ? 'new-password' : 'current-password';
  $('#authPassword').placeholder = setupRequired || registering ? '至少 12 位密码' : '请输入访问密码';
}

function switchAuthMode(mode) {
  if (setupRequired || $('#authGo').disabled) return;
  state.authMode = mode === 'register' ? 'register' : 'login';
  $('#authPassword').value = '';
  $('#authConfirmPassword').value = '';
  setAuthPasswordVisible(false);
  $('#authErr').hidden = true;
  $('#authErr').textContent = '';
  globalThis.SubHubAuthUx?.reset();
  $('#authNotice').hidden = true;
  renderAuthMode();
}

async function tryLogin() {
  const loginButton = $('#authGo');
  if (loginButton.disabled) return;
  const username = $('#authUsername').value.trim();
  const pwd = $('#authPassword').value;
  const err = $('#authErr');
  if (!username) { globalThis.SubHubAuthUx?.invalid('username'); return; }
  if (!pwd) { globalThis.SubHubAuthUx?.invalid('password'); return; }
  const registering = !setupRequired && state.authMode === 'register';
  if (registering && (pwd.length < 12 || pwd.length > 256)) {
    globalThis.SubHubAuthUx?.invalid('length'); return;
  }
  if (registering && pwd !== $('#authConfirmPassword').value) {
    globalThis.SubHubAuthUx?.invalid('confirm'); return;
  }
  const epoch = ++authEpoch;
  let restoreRegistrationFocus = false;
  $('#authModeLogin').disabled = true;
  $('#authModeRegister').disabled = true;
  btnBusy(loginButton, true, '正在验证…');
  try {
    if (!registering && !globalThis.SubHubSessionBoundary && await globalThis.SubHubPanelDeferredAssets?.loadAsset?.('panelSession') !== true) throw new Error();
    if (epoch !== authEpoch) return;
    const r = await fetch(setupRequired ? '/api/setup' : (registering ? '/api/register' : '/api/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username, password: pwd, ...(setupRequired ? { setup_token: $('#authSetupToken').value.trim() } : {}) }),
      signal: AbortSignal.timeout(30000),
    });
    const d = await r.json().catch(() => ({}));
    if (epoch !== authEpoch) return;
    if (r.ok && d.ok) {
      setAuthPasswordVisible(false);
      if (registering) {
        restoreRegistrationFocus = typeof document !== 'undefined' &&
          document.activeElement === $('#authConfirmPassword');
        state.authMode = 'login';
        $('#authPassword').value = '';
        $('#authConfirmPassword').value = '';
        $('#authNotice').textContent = d.message || '注册请求已处理，请使用所填账号登录；如无法登录，请更换用户名或联系管理员。';
        $('#authNotice').hidden = false;
        err.hidden = true;
        return;
      }
      authEpoch++;
      btnBusy(loginButton, false);
      err.hidden = true;
      $('#authNotice').hidden = true;
      const authMask = $('#authMask');
      if (typeof closeDialogFocus === 'function') closeDialogFocus(authMask);
      else authMask.hidden = true;
      $('#authPassword').value = '';
      $('#authConfirmPassword').value = '';
      $('#authSetupToken').value = '';
      setupRequired = false;
      toast('欢迎回来，' + (d.username || username) + '（' + (d.role === 'admin' ? '管理员' : '普通用户') + '）');
      await init();
    } else {
      if (d.setup_required) showAuthMask(true);
      globalThis.SubHubAuthUx?.failure?.(d.setup_required ? 'setup' : r.status, d, r, registering);
      const panel = $('.auth-panel');
      panel.classList.remove('shake');
      void panel.offsetWidth;
      panel.classList.add('shake');
    }
  } catch {
    if (epoch !== authEpoch) return;
    globalThis.SubHubAuthUx?.failure?.('network', null, null, registering);
  } finally {
    if (epoch !== authEpoch) return;
    btnBusy(loginButton, false);
    globalThis.SubHubAuthUx?.afterRequest?.();
    $('#authModeLogin').disabled = false;
    $('#authModeRegister').disabled = false;
    renderAuthMode();
    if (restoreRegistrationFocus) $('#authPassword').focus();
  }
}

$('#authGo').addEventListener('click', tryLogin);
$('#authModeLogin').addEventListener('click', () => switchAuthMode('login'));
$('#authModeRegister').addEventListener('click', () => switchAuthMode('register'));
$('#authSetupToken').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('#authUsername').focus();
  }
});
$('#authUsername').addEventListener('keydown', e => { if (e.key === 'Enter') $('#authPassword').focus(); });
$('#authPassword').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    if (!setupRequired && state.authMode === 'register') $('#authConfirmPassword').focus();
    else tryLogin();
  }
});
$('#authConfirmPassword').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    tryLogin();
  }
});

/* 密码可见切换 */
$('#authTogglePw').addEventListener('click', () => {
  const input = $('#authPassword');
  setAuthPasswordVisible(input.type === 'password');
  input.focus();
});

function post(path, body) {
  return api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
}

function toast(msg, type, ms) {
  const box = $('#toasts');
  while (box.children.length >= 4) box.firstChild.remove();
  const el = document.createElement('div');
  el.className = 'toast ' + (type || 'ok');
  const icons = { ok: 'check-circle', err: 'x', warn: 'alert', info: 'info' };
  el.innerHTML = iconHTML(icons[type] || 'info') + '<span>' + esc(msg) + '</span>';
  box.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  }, ms || 3200);
}

function confirmModal(title, body, okText) {
  return modalCore(title, body, okText || '确定', null, false);
}

const dialogFocusStack = [];
const dialogInertState = new Map();
function syncDialogFocus() {
  const top = dialogFocusStack[dialogFocusStack.length - 1];
  if (!top) {
    for (const [element, inert] of dialogInertState) element.inert = inert;
    dialogInertState.clear();
    return;
  }
  for (let node = top.mask; node.parentElement; node = node.parentElement) {
    for (const sibling of node.parentElement.children) {
      if (sibling === node) continue;
      if (!dialogInertState.has(sibling)) dialogInertState.set(sibling, sibling.inert);
      sibling.inert = true;
    }
  }
  let layer = 90;
  for (const entry of dialogFocusStack) {
    if (!dialogInertState.has(entry.mask)) dialogInertState.set(entry.mask, entry.mask.inert);
    entry.mask.inert = entry !== top;
    layer = Math.max(layer, entry.mask.id === 'authMask' ? 200 : entry.mask.id === 'modalMask' ? 110 : 90);
    if (entry.mask.style) entry.mask.style.zIndex = String(layer);
    layer += 20;
  }
  top.mask.inert = false;
}
function openDialogFocus(mask, initial, origin = document.activeElement, close = () => closeDialogFocus(mask), fallbackOrigin) {
  if (mask.dialogCleanup) {
    const entry = dialogFocusStack.find(item => item.mask === mask);
    if (entry) {
      entry.initial = initial;
      entry.focus();
    }
    return;
  }
  const epoch = authEpoch;
  const entry = { mask, initial, origin, epoch, close, zIndex: mask.style?.zIndex, focus: null };
  dialogFocusStack.push(entry);
  const focusable = () => $$('button, input, select, textarea, summary, a[href], [tabindex]', mask)
    .filter(el => (el.tabIndex == null || el.tabIndex >= 0) && !el.disabled && !el.hidden && !el.inert &&
      !el.matches?.(':disabled') && !el.closest?.('[hidden], [inert]') && el.getClientRects().length);
  entry.focus = () => {
    if (dialogFocusStack[dialogFocusStack.length - 1] !== entry) return;
    const items = focusable();
    (entry.initial && items.includes(entry.initial) ? entry.initial : items[0])?.focus();
  };
  syncDialogFocus();
  const top = () => dialogFocusStack[dialogFocusStack.length - 1] === entry && !mask.hidden && !mask.inert;
  const onFocus = e => { if (top() && !mask.contains(e.target)) entry.focus(); };
  const onKey = e => {
    if (e.key !== 'Tab' || !top()) return;
    const items = focusable(), first = items[0], last = items[items.length - 1];
    if (!first) { e.preventDefault(); return; }
    if (!mask.contains(document.activeElement) || (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  };
  document.addEventListener('keydown', onKey);
  document.addEventListener('focusin', onFocus);
  mask.dialogCleanup = () => {
    mask.dialogCleanup = null;
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('focusin', onFocus);
    const index = dialogFocusStack.indexOf(entry);
    if (index !== -1) dialogFocusStack.splice(index, 1);
    if (mask.style) mask.style.zIndex = entry.zIndex;
    syncDialogFocus();
    const next = dialogFocusStack[dialogFocusStack.length - 1];
    if (next) next.focus();
    else if (epoch === authEpoch) {
      const target = origin?.isConnected ? origin : fallbackOrigin?.();
      if (target?.isConnected && !target.closest('[hidden], [inert]')) target.focus();
    }
  };
  entry.focus();
}
function closeDialogFocus(mask) {
  mask.hidden = true;
  mask.dialogCleanup?.();
}

/* 带输入框的弹窗：返回输入值或 null */
function promptModal(title, body, placeholder, defaultValue, options) {
  return modalCore(title, body, '确定', {
    placeholder: placeholder || '',
    value: defaultValue || '',
    type: options && options.type === 'password' ? 'password' : 'text',
  }, true);
}

function modalCore(title, body, okText, input, isInput) {
  if (cancelActiveModal) cancelActiveModal();
  return new Promise(resolve => {
    const prevFocus = document.activeElement;
    $('#modalTitle').textContent = globalThis.SubHubI18n?.business(title) ?? title;
    $('#modalBody').textContent = globalThis.SubHubI18n?.business(body) ?? body;
    $('#modalOk').textContent = globalThis.SubHubI18n?.business(okText) ?? okText;
    $('#modalOk').className = 'btn ' + (isInput ? 'btn-primary' : 'btn-danger');
    const row = $('#modalInputRow');
    const inputEl = $('#modalInput');
    const passwordInput = input && input.type === 'password';
    inputEl.type = passwordInput ? 'password' : 'text';
    inputEl.autocomplete = passwordInput ? 'new-password' : 'off';
    const inputValue = () => passwordInput ? inputEl.value : inputEl.value.trim();
    if (input) {
      row.hidden = false;
      inputEl.placeholder = input.placeholder;
      inputEl.value = input.value;
    } else {
      row.hidden = true;
      inputEl.value = '';
    }
    const mask = $('#modalMask');
    mask.hidden = false;
    openDialogFocus(mask, input ? inputEl : $('#modalOk'), prevFocus, () => done(null));
    const focusTimer = setTimeout(() => {
      if (input) { inputEl.focus(); inputEl.select(); }
      else $('#modalOk').focus();
    }, 60);
    let settled = false;
    const done = v => {
      if (settled) return;
      settled = true;
      clearTimeout(focusTimer);
      if (cancelActiveModal === cancel) cancelActiveModal = null;
      closeDialogFocus(mask);
      $('#modalOk').onclick = null;
      $('#modalCancel').onclick = null;
      mask.onclick = null;
      inputEl.onkeydown = null;
      inputEl.value = '';
      inputEl.type = 'text';
      inputEl.autocomplete = 'off';
      resolve(v);
    };
    const cancel = () => done(null);
    cancelActiveModal = cancel;
    $('#modalOk').onclick = () => done(input ? inputValue() : true);
    $('#modalCancel').onclick = () => done(null);
    mask.onclick = e => { if (e.target === mask) done(null); };
    inputEl.onkeydown = e => {
      if (e.key !== 'Enter' || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat) return;
      done(inputValue());
    };
  });
}

async function copyText(text, btn) {
  const feedback = btn ? buttonFeedback(btn) : null;
  if (feedback && !feedback.busy) resetButtonFeedback(btn, feedback);
  const request = feedback ? ++feedback.request : 0;
  const epoch = typeof authEpoch === 'number' ? authEpoch : null;
  const boundary = globalThis.SubHubSessionBoundary;
  const boundaryOwner = boundary?.token?.();
  const current = () => (!feedback || feedback.request === request && !feedback.busy && btn.isConnected !== false) &&
    (epoch === null || epoch === authEpoch) && (!boundary || boundary.check(boundaryOwner));
  let copied = false;
  try {
    if (!current()) return false;
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch (e) {
    if (!current()) return false;
    let ta;
    try {
      ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      if (current()) copied = document.execCommand('copy') === true;
    } catch {
      copied = false;
    } finally {
      if (ta) ta.remove();
    }
  }
  if (!current()) return copied;
  if (!copied) {
    toast('复制失败，请检查浏览器剪贴板权限后重试', 'err');
    return false;
  }
  if (btn && !btn.disabled) {
    saveButtonFeedback(btn, feedback);
    btn.innerHTML = iconHTML('check') + buttonFeedbackLabel(btn, '已复制');
    btn.setAttribute?.('aria-label', '已复制');
    btn.classList.add('copied-flash');
    feedback.timer = setTimeout(() => {
      if (feedback.request === request && !feedback.busy) resetButtonFeedback(btn, feedback);
    }, 1400);
  }
  toast('已复制到剪贴板');
  return true;
}

function downloadPanelText(value, filename, mime) {
  try {
    if (typeof value !== 'string' || !['subscription-snapshot.txt', 'subscription-snapshot.json'].includes(filename) || !['text/plain', 'application/json'].includes(mime)) return false;
    const url = URL.createObjectURL(new Blob([value], { type: mime + ';charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = filename; link.hidden = true;
    document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 0); return true;
  } catch { return false; }
}

function btnBusy(btn, busy, busyText) {
  const feedback = buttonFeedback(btn);
  if (btn.hasAttribute('data-remote-http')) btn.dataset.remoteBusy = busy ? '1' : '';
  if (busy) {
    if (!feedback.busy) {
      resetButtonFeedback(btn, feedback);
      saveButtonFeedback(btn, feedback);
    }
    feedback.busy = true;
    btn.disabled = true;
    btn.setAttribute?.('aria-busy', 'true');
    const caption = globalThis.SubHubI18n?.business(busyText || '处理中…') ?? (busyText || '处理中…');
    btn.setAttribute?.('aria-label', caption);
    btn.innerHTML = '<span class="spin" aria-hidden="true"></span>' + buttonFeedbackLabel(btn, caption);
  } else {
    resetButtonFeedback(btn, feedback);
    feedback.busy = false;
    btn.disabled = false;
    btn.removeAttribute?.('aria-busy');
  }
  if (btn.hasAttribute('data-remote-http')) applyRemoteHttpPolicy();
}

function buttonFeedback(btn) {
  return btn._subhubFeedback || (btn._subhubFeedback = { request: 0, busy: false, timer: null, original: null });
}

function buttonFeedbackLabel(btn, text) {
  if (btn.classList?.contains?.('icon-btn')) return '';
  const label = String(text).replace(/[&<>"']/g,
    char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  return '<span class="button-feedback-label">' + label + '</span>';
}

function saveButtonFeedback(btn, feedback) {
  if (feedback.original) return;
  feedback.original = { html: btn.innerHTML, label: btn.getAttribute?.('aria-label') ?? null,
    inlineSize: btn.style?.inlineSize || '', blockSize: btn.style?.blockSize || '' };
  if (btn.style && btn.offsetWidth > 0 && btn.offsetHeight > 0) {
    btn.style.inlineSize = btn.offsetWidth + 'px';
    btn.style.blockSize = btn.offsetHeight + 'px';
  }
}

function resetButtonFeedback(btn, feedback) {
  feedback.request++;
  if (feedback.timer !== null) clearTimeout(feedback.timer);
  feedback.timer = null;
  if (!feedback.original) return;
  const original = feedback.original;
  btn.innerHTML = original.html;
  if (btn.style) {
    btn.style.inlineSize = original.inlineSize;
    btn.style.blockSize = original.blockSize;
  }
  if (original.label === null) btn.removeAttribute?.('aria-label');
  else btn.setAttribute?.('aria-label', original.label);
  btn.classList?.remove('copied-flash');
  feedback.original = null;
}

function remoteHttpAvailable() {
  return isAdmin() && state.runtime?.remote_http_enabled === true;
}

function requireRemoteHttp() {
  if (remoteHttpAvailable()) return true;
  toast('当前部署已暂停远程抓取，请选择本地文件或粘贴订阅正文。', 'warn');
  return false;
}

function applyRemoteHttpPolicy() {
  const available = remoteHttpAvailable();
  $$('[data-remote-http]').forEach(control => {
    control.disabled = !available || control.dataset.remoteBusy === '1' ||
      control.hasAttribute('data-sync') && subActionBusy?.epoch === authEpoch;
  });
  for (const id of ['importPolicyNotice', 'settingsPolicyNotice']) {
    const notice = $('#' + id);
    if (notice) notice.hidden = available;
  }
  $$('[data-source-policy]').forEach(label => { label.hidden = available; });
  if (!available && $('#importTabUrl')?.getAttribute('aria-selected') === 'true') {
    activateImportMode($('#importTabPaste'));
  }
  updateClashChip();
}
/* ---------------- 页面切换 ---------------- */
const VALID_PAGES = new Set(['dashboard', 'nodes', 'import', 'sub', 'settings',
  'my-home', 'my-subscription', 'my-nodes', 'my-tools', 'my-account']);
const ADMIN_PAGES = new Set(['dashboard', 'nodes', 'import', 'sub', 'settings']);
const USER_PAGES = new Set([...VALID_PAGES].filter(page => !ADMIN_PAGES.has(page)));
let subscriptionToolsStarted = false;

async function ensureSubscriptionTools() {
  if (subscriptionToolsStarted) return;
  subscriptionToolsStarted = true;
  if (!await globalThis.SubHubPanelDeferredAssets?.loadAsset('subscriptionTools')) {
    subscriptionToolsStarted = false;
    if (isAdmin() && state.page === 'import') toast('来源工具加载失败，请重新进入导入页重试', 'err');
    return;
  }
  globalThis.SubHubSubscriptionTools?.bind({
    getSession: () => ({ epoch: authEpoch, id: state.me.id, admin: isAdmin() }),
    signedOut: showAuthMask,
  });
}

function ensureHealthAnalytics() {
  if (typeof healthAnalyticsStarted === 'undefined' || typeof healthAnalyticsRequest === 'undefined' ||
      healthAnalyticsStarted || healthAnalyticsRequest || !isAdmin()) return healthAnalyticsRequest || Promise.resolve(false);
  const epoch = authEpoch;
  const pending = (async () => {
    const loaded = await globalThis.SubHubPanelDeferredAssets?.loadAsset('healthAnalytics');
    if (!loaded || epoch !== authEpoch || !isAdmin()) return false;
    const analytics = globalThis.SubHubHealthAnalytics;
    if (!analytics) return false;
    analytics.bind({
      getNodes: () => state.nodes, authorized: isAdmin, epoch: () => authEpoch, countryLabel,
      onCountry: country => showNodeResults('', country),
      onNode: name => { setNodeFilters({ q: name, status: '', country: '' }); goto('nodes'); },
    });
    analytics.mount($('#healthAnalyticsMount'));
    analytics.updateNodes(state.nodes);
    healthAnalyticsStarted = true;
    return true;
  })();
  const request = pending.finally(() => { if (healthAnalyticsRequest === request) healthAnalyticsRequest = null; });
  healthAnalyticsRequest = request;
  return healthAnalyticsRequest;
}

function pageFromLocation() {
  const page = (location.hash || '').replace(/^#\/?/, '').trim();
  return VALID_PAGES.has(page) ? page : (isAdmin() ? 'dashboard' : 'my-home');
}

function goto(page, options) {
  globalThis.SubHubMobileUX?.cancel();
  const push = !options || options.push !== false;
  if (!VALID_PAGES.has(page)) page = isAdmin() ? 'dashboard' : 'my-home';
  if (ADMIN_PAGES.has(page) && !isAdmin()) {
    page = 'my-home';
  }
  if (USER_PAGES.has(page) && isAdmin()) page = 'dashboard';
  if (!push && location.hash !== '#' + page) history.replaceState({ page: page }, '', '#' + page);
  if (push && location.hash !== '#' + page) {
    history.pushState({ page: page }, '', '#' + page);
  }
  if (state.page === 'import' && page !== 'import') resetFileImport();
  state.page = page;
  $$('.nav-item').forEach(b => {
    const active = b.dataset.page === page;
    b.classList.toggle('active', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  $$('.page').forEach(p => { p.hidden = p.id !== 'page-' + page; });
  globalThis.SubHubPanelAccessibility?.update();
  if (state.runtime) window.SubHubRuntimeStatus?.render(state.runtime, { authorized: isAdmin });
  window.scrollTo({ top: 0 });
  if (!state.me.authenticated) return;
  if (page === 'my-subscription') { window.SubHubSubscriptionAccess?.loadMine(); return; }
  if (USER_PAGES.has(page)) {
    ensureUserWorkspace();
    return;
  }
  if (page === 'nodes') { loadPageStyles('/node-batch.css', '/node-compare.css'); loadNodes(true); }
  if (page === 'dashboard') {
    globalThis.SubHubPanelDashboardV2?.update();
    if (typeof healthAnalyticsStarted !== 'undefined' && typeof ensureHealthAnalytics === 'function') void ensureHealthAnalytics();
    refreshSummary();
  }
  if (page === 'sub') { refreshPreview(); loadTokens(); }
  if (page === 'import') { ensureSubscriptionTools(); loadSubs(); }
  if (page === 'import' && typeof loadImportPreviewEnhancements === 'function') void loadImportPreviewEnhancements();
  if (page === 'settings') loadSettings();
  globalThis.SubHubPanelDeferredAssets?.loadPage?.(page, name => {
    if (page !== state.page || !isAdmin()) return;
    if (name === 'nodeSavedViews') globalThis.SubHubNodeSavedViews?.bind({ getUser: () => state.me.id });
    if (name === 'settingsBrowser') globalThis.SubHubSettingsBrowser?.mount({ api, post, confirm: confirmModal, refresh: loadSettings,
      remote: remoteHttpAvailable, apply: applySettings, pending: () => scheduleSave ||
        [...settingWrites.values()].some(write => write.epoch === authEpoch && write.pending) });
    if (name === 'importTemplates') globalThis.SubHubImportTemplates?.mount(state.me.id);
    if (name === 'sourceCards') globalThis.SubHubSourceCards?.update($('#subSourceList'), state.subs, { user: state.me.id });
  });
}

function loadPageStyles(...styles) {
  for (const href of styles) {
    if (document.querySelector(`link[href="${href}"]`)) continue;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.onerror = () => link.remove();
    document.head.appendChild(link);
  }
}

function loadAccountSecurityStyles() {
  if (document.querySelector('link[data-account-security-style]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/account-security.css';
  link.dataset.accountSecurityStyle = 'true';
  document.head.appendChild(link);
}

function navigateFromLocation() {
  goto(pageFromLocation(), { push: false });
}

if (typeof window !== 'undefined') window.addEventListener('popstate', navigateFromLocation);

$('#nav').addEventListener('click', e => {
  const btn = e.target?.closest?.('.nav-item');
  if (btn) goto(btn.dataset.page);
});
document.addEventListener('click', e => {
  const g = e.target?.closest?.('[data-goto]');
  if (!g) return;
  goto(g.dataset.goto);
  if (state.page === 'settings' && g.hasAttribute('data-schedule-shortcut')) {
    setSettingsCategory('runtime');
    $('#scheduleTitle').focus();
  }
});

function setSettingsCategory(category, reveal = true) {
  $$('#settingsFilter [data-category]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.category === category));
  });
  $$('[data-settings-section]').forEach(section => {
    section.hidden = category !== 'all' && section.dataset.settingsSection !== category;
  });
  globalThis.SubHubSettingsBrowser?.filter(category, reveal);
}
$('#settingsFilter').addEventListener('click', e => {
  const btn = e.target?.closest?.('[data-category]');
  if (btn) setSettingsCategory(btn.dataset.category, false);
});
$('#btnRegionBreakdown').addEventListener('click', () => {
  const title = $('#distTitle');
  title.focus({ preventScroll: true });
  title.scrollIntoView({ block: 'start' });
});


let summaryRequest = null;
let summaryFetchedAt = 0;
async function refreshSummary(showError, refreshSources = true) {
  if (!isAdmin()) return false;
  if (summaryRequest && summaryRequest.epoch === authEpoch) return summaryRequest.promise;
  const request = { epoch: authEpoch, sources: subLoadRequest, refreshSources: refreshSources && subPendingRequest !== subLoadRequest, promise: null };
  const current = () => request.epoch === authEpoch && isAdmin();
  request.promise = (async () => {
    try {
      const d = await api('/api/summary');
      if (!current()) return false;
      state.summary = d;
      state.runtime = d.runtime;
      summaryFetchedAt = Date.now();
      if (request.refreshSources && request.sources === subLoadRequest) loadSubs(false, subsLoaded);
      renderSummary(d);
      if (state.page === 'dashboard' && isAdmin()) globalThis.SubHubHealthAnalytics?.refresh();
      if (d.runtime.checking) ensureCheckPolling();
      return true;
    } catch (e) {
      if (!current()) return false;
      if (globalThis.SubHubPanelOffline) globalThis.SubHubPanelOffline.markUnavailable?.();
      else void globalThis.SubHubPanelDeferredAssets?.ensure('offlinePanel')?.then(loaded => {
        if (loaded && current()) globalThis.SubHubPanelOffline?.markUnavailable?.();
      });
      $('#overviewStatus').textContent = state.summary
        ? '连接中断，当前显示上次获取的数据' : '暂时无法读取运行状态，请刷新重试';
      if (showError) toast('刷新失败：' + e.message, 'err');
      return false;
    }
  })();
  summaryRequest = request;
  try { return await request.promise; }
  finally { if (summaryRequest === request) summaryRequest = null; }
}

$('#btnRefreshSummary').addEventListener('click', async e => {
  const btn = e.currentTarget;
  if (btn.disabled || !isAdmin()) return;
  const epoch = authEpoch;
  btnBusy(btn, true);
  try { await refreshSummary(true); }
  finally { if (epoch === authEpoch && isAdmin()) btnBusy(btn, false); }
});

function renderSummary(d) {
  $('#stTotal').textContent = d.total;
  $('#stAlive').textContent = d.alive;
  const checkedCount = d.alive + d.dead;
  $('#stAlivePct').textContent = checkedCount
    ? '存活 · ' + Math.round(d.alive / checkedCount * 100) + '%'
    : '存活';
  $('#stDead').textContent = d.dead;
  $('#stUnknown').textContent = d.unknown;
  $('#stCountry').textContent = d.countries;
  $('#stTokens').textContent = d.tokens;
  const badge = $('#navNodeCount');
  badge.hidden = d.total === 0;
  badge.textContent = d.total;
  $('#overviewStatus').textContent = d.total
    ? d.total + ' 个节点 · ' + d.alive + ' 存活 · ' + d.dead + ' 失效 · ' + d.unknown + ' 未检测' +
      (d.checking ? ' · ' + d.checking + ' 检测中' : '') +
      (d.disabled ? ' · ' + d.disabled + ' 已禁用' : '')
    : '节点库为空';
  if (globalThis.SubHubI18n?.getLang() === 'en') {
    $('#stAlivePct').textContent = checkedCount ? 'Alive · ' + Math.round(d.alive / checkedCount * 100) + '%' : 'Alive';
    $('#overviewStatus').textContent = d.total
      ? `${d.total} nodes · ${d.alive} alive · ${d.dead} unavailable · ${d.unknown} untested` +
        (d.checking ? ` · ${d.checking} probing` : '') + (d.disabled ? ` · ${d.disabled} disabled` : '')
      : 'Node inventory is empty';
  }
  $('#dbNodes').textContent = d.total;
  $('#dbSubs').textContent = d.subs;
  $('#dbTokens').textContent = d.tokens;
  renderRuntime(d.runtime);
  renderChips(d);
  renderTraffic();
  renderDist();
  if (globalThis.SubHubPanelOffline) globalThis.SubHubPanelOffline.update(d);
  else void globalThis.SubHubPanelDeferredAssets?.ensure('offlinePanel');
  globalThis.SubHubPanelOnboarding?.update();
}

function renderTraffic() {
  window.SubHubSubscriptionAccess?.renderTraffic(state.subs, subsLoaded, subsLoadFailed, trafficBar);
}

function renderChips(d) {
  const counts = { '': d.total, alive: d.alive, dead: d.dead, unknown: d.unknown };
  const labels = { '': '全部', alive: '存活', dead: '失效', unknown: '未检测' };
  const tips = {
    '': '所有节点',
    alive: 'TCP 端口可达',
    dead: 'TCP 端口不可达',
    unknown: '尚未进行过测活',
  };
  $$('#statusChips .chip').forEach(chip => {
    const k = chip.dataset.status;
    const n = counts[k];
    chip.textContent = n != null ? (labels[k] + ' ' + n) : labels[k];
    chip.title = tips[k] || '';
  });
}

function formatD1Usage(usage) {
  const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
  const numericValue = value => typeof value === 'number' || typeof value === 'string' && value.trim() !== ''
    ? Number(value) : NaN;
  const counter = (value, limit) => {
    const count = numericValue(value), budget = numericValue(limit);
    if (!Number.isFinite(count) || count < 0 || !Number.isFinite(budget) || budget <= 0) return '暂不可用';
    return number.format(count) + ' / ' + number.format(budget) + ' 行（' + (count / budget * 100).toFixed(1) + '%）';
  };
  const resetAt = numericValue(usage && usage.resets_at);
  const resetDate = new Date(resetAt);
  const reset = Number.isFinite(resetDate.getTime()) && resetAt > 0
    ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .format(resetDate) + '（北京时间）'
    : '暂不可用';
  return {
    read: counter(usage && usage.rows_read, usage && usage.read_soft_limit),
    write: counter(usage && usage.rows_written, usage && usage.write_soft_limit),
    reset,
  };
}

function renderD1Usage(rt) {
  const usage = rt && rt.cloud && rt.cloud.usage;
  const view = formatD1Usage(usage);
  $('#d1UsageRead').textContent = view.read;
  $('#d1UsageWrite').textContent = view.write;
  $('#d1UsageReset').textContent = view.reset;
}

function renderRuntime(rt) {
  if (!rt) return;
  state.runtime = rt;
  applyRemoteHttpPolicy();
  renderD1Usage(rt);
  window.SubHubRuntimeStatus?.render(rt, { authorized: isAdmin });
  const cloud = rt.cloud || {};
  const interval = Number(cloud.effective_check_interval_min ?? rt.check_interval_min) || 0;
  const requestedInterval = Number(cloud.requested_check_interval_min ?? rt.check_interval_min) || 0;
  const adjusted = requestedInterval > 0 && interval > requestedInterval;
  const pausedUntil = Number(cloud.health_paused_until) || 0;
  const paused = pausedUntil > Date.now();
  const pausedLabel = paused ? new Date(pausedUntil).toLocaleString('zh-CN') : '';
  document.title = rt.checking ? '测活中… · WZ PROXY' : 'WZ PROXY · 订阅管家';
  const dot = $('#topStatusDot');
  const txt = $('#topStatusText');
  if (rt.checking) {
    dot.className = 'dot dot-run';
    txt.textContent = paused ? '测活暂停 · Free 额度保护' : '测活进行中…';
  } else if (interval > 0) {
    dot.className = 'dot dot-on';
    txt.textContent = '定时测活 · 每 ' + interval + ' 分钟';
  } else {
    dot.className = 'dot dot-idle';
    txt.textContent = '定时测活未开启';
  }
  $('#hcIntervalChip').textContent = interval > 0
    ? ('每 ' + interval + ' 分钟' + (adjusted ? ' · Free 调整' : '')) : '未开启定时';
  $('#hcIntervalChip').title = adjusted
    ? '设置间隔为 ' + requestedInterval + ' 分钟；根据当前节点数量延长，减少免费额度消耗' : '';
  const scheduleHint = $('#cloudScheduleHint');
  if (scheduleHint) {
    scheduleHint.textContent = (remoteHttpAvailable()
      ? '解析、同步、备份和测活均在 Cloudflare 云端执行，关闭页面也会继续。'
      : '当前部署使用手动导入，订阅抓取、远程同步和 Clash 远程调用已暂停。备份与测活继续按各自设置在云端执行。') +
      (interval > 0 ? ('当前自动测活间隔为 ' + interval + ' 分钟' +
        (adjusted ? '（已按节点数量延长以节省 Free 额度）' : '') + '。') : '自动测活已关闭。') +
      '免费额度有限，导入和测活也会消耗额度。' +
      '统计和节点列表最多缓存 ' + (Number(cloud.cache_ttl_s) || 300) / 60 + ' 分钟，测活进度单独刷新。' +
      (paused ? (' 测活已暂停，预计 ' + pausedLabel + ' 后恢复。') : '') +
      (cloud.limited_reason ? (' ' + cloud.limited_reason) : '');
  }
  $('#hcNext').textContent = paused ? (pausedLabel + ' 后恢复') : rt.checking ? '本轮结束后' :
    (rt.next_check || (rt.next_check_ts ? new Date(Math.max(Date.now(), rt.next_check_ts * 1000)).toLocaleTimeString('zh-CN') : '—'));
  const s = rt.last_summary;
  $('#hcLast').textContent = s ? (s.at + '（' + (s.reason === 'auto' ? '自动' : '手动') + '）') : '尚未检查';
  $('#hcSummary').innerHTML = s
    ? (iconHTML('check') + ' ' + s.alive + ' 存活 · ' + iconHTML('alert') + ' ' + s.dead + ' 失效' + (s.skipped ? ' · ' + s.skipped + ' 跳过' : ''))
    : '—';
  const prog = $('#hcProgress');
  if (rt.checking) {
    prog.hidden = false;
    const p = rt.progress || { done: 0, total: state.summary ? state.summary.total : 0 };
    $('#hcProgressText').textContent = '检测进度 ' + p.done + ' / ' + p.total +
      (paused ? ' · Free 额度保护，等待恢复' : '');
  } else {
    prog.hidden = true;
  }
  const empty = !state.summary || !state.summary.total;
  $('#btnQuickTest').disabled = rt.checking || empty;
  $('#btnTestAll').disabled = rt.checking || empty;
  $('#btnTestVisible').disabled = rt.checking || !(state.qualityFilter || state.protocolFilter || state.sourceFilter ? sortedNodes() : state.nodes).length;
  updateBatchBar();
}

function renderDist() {
  const box = $('#distList');
  const entries = Object.entries((state.summary && state.summary.country_stats) || {});
  if (!entries.length) {
    box.innerHTML = '<div class="empty-mini">暂无地区数据</div>';
    return;
  }
    box.innerHTML = entries.map(([c, v]) => {
      const pct = (k) => v.total ? (v[k] / v.total * 100) : 0;
      return '<button class="dist-row" type="button" data-country="' + esc(c) + '" aria-label="' + esc(countryLabel(c)) + '：' + v.total + ' 个节点，' + v.alive + ' 个存活">' +
        '<span class="dist-label">' + flagSVG(c) + '<span>' + esc(countryLabel(c)) + '</span></span>' +
        '<span class="dist-bar">' +
        '<i class="f-alive" style="width:' + pct('alive') + '%"></i>' +
        '<i class="f-dead" style="width:' + pct('dead') + '%"></i>' +
        '<i class="f-unknown" style="width:' + pct('unknown') + '%"></i>' +
        '</span>' +
        '<span class="dist-count">' + v.alive + '/' + v.total + ' 存活</span>' +
        '</button>';
    }).join('');
}

$('#distList').addEventListener('click', e => {
  const row = e.target.closest('.dist-row[data-country]');
  if (!row) return;
  showNodeResults('', row.dataset.country);
});

function setNodeFilters(next) {
  state.filters = next;
  state.qualityFilter = '';
  $('#qualityFilter').value = '';
  state.protocolFilter = state.sourceFilter = '';
  if ($('#protocolFilter')) $('#protocolFilter').value = '';
  if ($('#sourceFilter')) $('#sourceFilter').value = '';
  state.renderLimit = 200;
  state.nodeOffset = 0;
  state.selected.clear();
  if ($('#nodeSearch').value.trim() !== next.q || !next.q) $('#nodeSearch').value = next.q;
  $('#countryFilter').value = next.country;
  $('#nodeReset').hidden = !(next.q || next.status || next.country);
  $$('#statusChips .chip').forEach(chip => {
    const active = chip.dataset.status === next.status;
    chip.classList.toggle('chip-active', active);
    chip.setAttribute('aria-pressed', String(active));
  });
}

function applyNodeFilters(patch) {
  if (Object.entries(patch).every(([key, value]) => state.filters[key] === value)) return;
  const quality = state.qualityFilter;
  const protocol = state.protocolFilter, source = state.sourceFilter;
  setNodeFilters({ ...state.filters, ...patch });
  state.qualityFilter = quality;
  state.protocolFilter = protocol; state.sourceFilter = source;
  $('#qualityFilter').value = quality || '';
  if ($('#protocolFilter')) $('#protocolFilter').value = protocol || '';
  if ($('#sourceFilter')) $('#sourceFilter').value = source || '';
  $('#nodeReset').hidden = !(quality || protocol || source || state.filters.q || state.filters.status || state.filters.country);
  loadNodes(true);
}

function showNodeResults(status, country) {
  setNodeFilters({ q: '', status: status || '', country: country || '' });
  goto('nodes');
}

$$('[data-node-status]').forEach(btn => btn.addEventListener('click', () => showNodeResults(btn.dataset.nodeStatus)));

const COUNTRY_FALLBACK = { OTHER: '其他' };
function countryLabel(key) {
  const hit = state.countries.find(c => c[0] === key);
  if (hit) return hit[2];
  return COUNTRY_FALLBACK[key] || key;
}

let countryLoadRequest = 0;
function setDisabled(select, disabled) {
  if (disabled && document.activeElement === select && !document.hidden && state.page === 'nodes') $('#nodeSearch').focus({ preventScroll: true });
  select.disabled = disabled;
}
async function loadCountries() {
  const requestId = ++countryLoadRequest;
  const epoch = authEpoch;
  const sel = $('#countryFilter');
  try {
    const d = await api('/api/countries');
    if (requestId !== countryLoadRequest || epoch !== authEpoch) return;
    state.countries = d.countries;
    const cur = state.filters.country;
    const options = (label, rows) => rows.length ? '<optgroup label="' + label + '">' + rows.map(c =>
      '<option value="' + esc(c[0]) + '">' + esc(c[2]) + ' (' + c[3] + ')</option>').join('') + '</optgroup>' : '';
    sel.innerHTML = '<option value="">不限地区或分组</option>' +
      options('地区', state.countries.filter(c => !c[0].startsWith('group:'))) +
      options('自定义分组', state.countries.filter(c => c[0].startsWith('group:')));
    if (cur && !state.countries.some(c => c[0] === cur)) {
      sel.innerHTML += '<option value="' + esc(cur) + '">' + esc(cur.replace(/^group:/, '')) + ' (0)</option>';
    }
    sel.value = cur;
    setDisabled(sel, !cur && !state.countries.length);
    globalThis.SubHubI18n?.apply(sel);
  } catch (e) {
    if (requestId === countryLoadRequest && epoch === authEpoch) setDisabled(sel, !state.filters.country && !state.countries.length);
  }
}


let nodeLoadFailNotified = false;
let nodeLoadRequest = 0;
let nodesFetchedAt = 0;
let nodeVirtualStart = -1;
let nodeVirtualFrame = 0;
let nodeVirtualScrollOnly = false;
let nodeVirtualRowSize = 160;
const nodeVirtualRowHeights = new Map();
let nodeVirtualHeightOrder = null;
let nodeVirtualHeightPrefix = null;
function resetNodeVirtualMetrics() {
  nodeVirtualRowHeights.clear();
  nodeVirtualHeightOrder = null;
  nodeVirtualHeightPrefix = null;
  nodeVirtualStart = -1;
}
function buildNodeVirtualHeightPrefix(nodes) {
  if (nodeVirtualHeightOrder === nodes && nodeVirtualHeightPrefix) return nodeVirtualHeightPrefix;
  nodeVirtualHeightOrder = nodes;
  nodeVirtualHeightPrefix = [0];
  for (const node of nodes) nodeVirtualHeightPrefix.push(nodeVirtualHeightPrefix.at(-1) + (nodeVirtualRowHeights.get(String(node.id)) || nodeVirtualRowSize));
  return nodeVirtualHeightPrefix;
}
function renderNodeVirtualWindow() {
  if (nodeVirtualFrame) return;
  const schedule = window.requestAnimationFrame?.bind(window) || (callback => setTimeout(callback, 16));
  nodeVirtualFrame = schedule(() => {
    nodeVirtualFrame = 0;
    if (state.nodeQueryKey !== null) {
      nodeVirtualScrollOnly = true;
      renderNodes();
    }
  });
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('scroll', renderNodeVirtualWindow, { passive: true });
  window.addEventListener('resize', () => {
    resetNodeVirtualMetrics();
    renderNodeVirtualWindow();
  }, { passive: true });
}
$('#nodeList')?.addEventListener?.('focusout', renderNodeVirtualWindow);
async function loadNodes(showLoading) {
  const requestId = ++nodeLoadRequest;
  const list = $('#nodeList');
  try {
    const params = new URLSearchParams();
    if (state.filters.q) params.set('q', state.filters.q);
    if (state.filters.status) params.set('status', state.filters.status);
    if (state.filters.country) params.set('country', state.filters.country);
    const key = params.toString();
    if (state.nodeQueryKey !== key) {
      state.nodeQueryKey = null;
      state.nodes = []; state.selected.clear();
      clearSortedNodeCache();
      resetNodeVirtualMetrics();
      globalThis.SubHubCommandPalette?.sync();
      globalThis.SubHubHealthAnalytics?.updateNodes([]);
      if (state.page === 'dashboard') globalThis.SubHubPanelDashboardV2?.update();
      globalThis.SubHubNodeFavorites?.update();
      globalThis.SubHubPanelRegions?.update();
      globalThis.SubHubPanelNodeMap?.update();
      globalThis.SubHubPanelHealthCalendar?.update();
      globalThis.SubHubPanelWeeklyReport?.update();
      updateBatchBar();
      $('#btnTestVisible').disabled = true;
      list.innerHTML = '<div class="empty" role="status">正在读取节点…</div>';
    }
    const d = await api('/api/nodes?' + key);
    if (requestId !== nodeLoadRequest) return;
    nodeLoadFailNotified = false;
    nodesFetchedAt = Date.now();
    state.nodeQueryKey = key;
    state.nodeTotal = d.total;
    state.nodes = d.nodes;
    resetNodeVirtualMetrics();
    clearSortedNodeCache();
    globalThis.SubHubCommandPalette?.sync();
    globalThis.SubHubNodeWorkspace?.clearCache();
    refreshNodeFacets();
    globalThis.SubHubI18n?.apply(document);
    globalThis.SubHubHealthAnalytics?.updateNodes(state.nodes);
    if (state.page === 'dashboard') globalThis.SubHubPanelDashboardV2?.update();
    globalThis.SubHubNodeFavorites?.update();
    globalThis.SubHubPanelRegions?.update();
    globalThis.SubHubPanelNodeMap?.update();
    globalThis.SubHubPanelHealthCalendar?.update();
    globalThis.SubHubPanelWeeklyReport?.update();
    globalThis.SubHubPanelOnboarding?.update();
    const visibleIds = new Set((state.qualityFilter || state.protocolFilter || state.sourceFilter ? sortedNodes() : state.nodes).map(n => n.id));
    state.selected = new Set(Array.from(state.selected).filter(id => visibleIds.has(id)));
    state.runtime = d.runtime;
    renderNodes();
    if (state.runtime) renderRuntime(state.runtime);
  } catch (e) {
    if (requestId !== nodeLoadRequest) return;
    if (state.nodeQueryKey == null) {
      list.innerHTML = '<div class="empty"><div class="empty-title">无法读取节点</div><div class="empty-sub">筛选条件已保留，请重试。</div><button type="button" class="btn btn-ghost" id="retryNodes">重新加载</button></div>';
      $('#retryNodes').onclick = () => loadNodes(true);
    }
    if (showLoading && !nodeLoadFailNotified) {
      nodeLoadFailNotified = true;
      toast('加载节点失败：' + e.message, 'err');
    }
  }
}


const FAIL_REASON_LABELS = {
  timeout: '超时', dns: '解析失败', refused: '端口拒绝',
  reset: '连接重置', unreachable: '网络不可达', error: '错误',
  udp_unsupported: 'Worker 不支持 UDP 测活', platform_restricted: 'Cloudflare 限制此地址或端口',
};

function statusBadge(n) {
  const map = {
    alive: ['s-alive', '●', '存活'],
    dead: ['s-dead', '●', '失效'],
    unknown: ['s-unknown', '○', '未检测'],
    checking: ['s-checking', '◌', '检测中'],
  };
  const skipped = n.status === 'unknown' && ['udp_unsupported', 'platform_restricted', 'dns'].includes(n.fail_reason);
  const [cls, , label] = skipped ? ['s-unknown', '○', '已跳过'] : map[n.status] || map.unknown;
  let lat = '';
  if (n.status === 'alive' && n.latency_ms != null) {
    const tier = n.latency_ms < 200 ? 'tier-fast' : n.latency_ms < 500 ? 'tier-mid' : 'tier-slow';
    lat = '<span class="latency ' + tier + '">' + n.latency_ms + 'ms</span>';
  }
  if ((n.status === 'dead' || skipped) && n.fail_reason && FAIL_REASON_LABELS[n.fail_reason]) {
    lat = '<span class="latency" title="' + FAIL_REASON_LABELS[n.fail_reason] + '">'
      + FAIL_REASON_LABELS[n.fail_reason] + '</span>';
  }
  let clash = '';
  if (n.clash_delay_ms != null) {
    clash = '<span class="latency clash-lat" title="Clash 客户端真实延迟">真 ' + n.clash_delay_ms + 'ms</span>';
  }
  return '<span class="status-badge ' + cls + '"><span class="status-dot"></span>' + (globalThis.SubHubI18n?.business(label) ?? label) + '</span>' + lat + clash;
}

let sortedNodeCache = { source: null, mode: null, quality: null, nodes: [] };
let nodeQualityCache = new WeakMap();
function clearSortedNodeCache() {
  state.nodeOffset = 0;
  sortedNodeCache = { source: null, mode: null, quality: null, nodes: [] };
  nodeQualityCache = new WeakMap();
}

function nodeQuality(node) {
  const cached = nodeQualityCache.get(node);
  if (!cached || cached.expiresAt <= Date.now()) {
    nodeQualityCache.set(node, { score: globalThis.SubHubNodeQuality.scoreNodeQuality(node), expiresAt: Date.now() + 60000 });
  }
  return nodeQualityCache.get(node).score;
}

function sortedNodes() {
  if (sortedNodeCache.source === state.nodes && sortedNodeCache.mode === state.sortMode && sortedNodeCache.quality === state.qualityFilter && sortedNodeCache.protocol === state.protocolFilter && sortedNodeCache.origin === state.sourceFilter && sortedNodeCache.expiresAt > Date.now()) {
    return sortedNodeCache.nodes;
  }
  const latency = n => n.status === 'alive' && n.latency_ms != null ? n.latency_ms : Infinity;
  const nodes = state.nodes.filter(n => (!state.qualityFilter || nodeQuality(n).grade === state.qualityFilter) &&
    (!state.protocolFilter || n.type === state.protocolFilter) && (!state.sourceFilter || n.source === state.sourceFilter)).sort((a, b) => {
    const pinOrder = Number(!!b.pinned) - Number(!!a.pinned);
    if (pinOrder) return pinOrder;
    if (state.sortMode === 'name') return a.name.localeCompare(b.name, 'zh-Hans-CN');
    if (state.sortMode === 'latency') return (latency(a) - latency(b)) || 0;
    if (state.sortMode === 'quality') return (nodeQuality(b).score ?? -1) - (nodeQuality(a).score ?? -1);
    return 0;
  });
  sortedNodeCache = { source: state.nodes, mode: state.sortMode, quality: state.qualityFilter, protocol: state.protocolFilter, origin: state.sourceFilter, nodes, expiresAt: Date.now() + 60000 };
  return nodes;
}


let detailNodeId = null;
let detailRequest = 0;
let detailActionBusy = false;

function closeDetail() {
  detailRequest++;
  detailActionBusy = false;
  $('#detailSaveGroup').disabled = $('#detailTogglePin').disabled = false;
  detailNodeId = null;
  globalThis.SubHubNodeDetail?.clear($('#nodeDetailMount'));
  closeDialogFocus($('#detailMask'));
  $('#detailCopyJson').onclick = null;
  $('#detailCopy').onclick = null;
  $('#detailPre').textContent = '';
  $('#detailGroup').value = '';
}

async function openDetail(nodeId) {
  closeDetail();
  const origin = document.activeElement;
  const requestId = detailRequest;
  const epoch = authEpoch;
  const admin = isAdmin();
  const current = () => requestId === detailRequest && epoch === authEpoch && state.me.authenticated;
  let node = state.nodes.find(n => n.id === nodeId);
  if (admin) {
    try {
      const d = await api('/api/nodes/full?id=' + encodeURIComponent(nodeId));
      node = d.node;
    } catch (e) { if (current()) toast(e.message, 'err'); return; }
  }
  if (!node || !current()) return;
  let link = null, failed = false;
  if (admin) {
    try {
      const d = await api('/api/nodes/link?id=' + encodeURIComponent(node.id));
      link = d.link;
    } catch (e) {
      failed = e.status !== 404;
      if (failed && current()) toast(e.message, 'err');
    }
  }
  if (!current()) return;
  detailNodeId = node.id;
  globalThis.SubHubNodeDetail?.render($('#nodeDetailMount'), node, {
    authorized: () => isAdmin() && epoch === authEpoch,
    current: id => detailNodeId === id && requestId === detailRequest && epoch === authEpoch && state.me.authenticated,
    linkResult: link,
    copyText: text => copyText(text),
  });
  $('#detailTitle').textContent = (node.pinned ? '[置顶] ' : '') + node.name;
  const failText = node.fail_reason && FAIL_REASON_LABELS[node.fail_reason]
    ? '（' + FAIL_REASON_LABELS[node.fail_reason] + '）' : '';
  const info = {
    名称: node.name,
    类型: node.type,
    服务器: node.server + ':' + node.port,
    地区: countryLabel(node.country || 'OTHER'),
    自定义分组: node.group || '（按订阅来源或导入批次分组）',
    置顶: node.pinned ? '是' : '否',
    状态: node.status + (node.status === 'alive' && node.latency_ms != null ? ' (' + node.latency_ms + 'ms)' : '')
      + failText,
    TCP延迟: node.latency_ms != null ? node.latency_ms + 'ms' : '—',
    Clash真实延迟: node.clash_delay_ms != null ? node.clash_delay_ms + 'ms' : '（未同步）',
    连续失效: node.fail_streak || 0,
    导入时间: node.created,
  };
  $('#detailPre').textContent = JSON.stringify(info, null, 2);
  $('#detailCopyJson').onclick = admin ? () => copyText(JSON.stringify(node.detail, null, 2)) : null;
  $('#detailGroup').value = node.group || '';
  $('#detailTogglePin').innerHTML = iconHTML('bookmark') + (node.pinned ? '取消置顶' : '置顶');
  $('#detailCopy').onclick = admin ? () => {
    if (link) copyText(link);
    else if (!failed) toast('该节点类型不支持分享链接', 'warn');
  } : null;
  $('#detailMask').hidden = false;
  openDialogFocus($('#detailMask'), $('#detailClose'), origin, closeDetail,
    () => $$('#nodeList .node-row').find(row => row.dataset.id === nodeId)?.querySelector('.node-name'));
}

for (const [selector, action] of [['#detailSaveGroup', 'set-group'], ['#detailTogglePin', 'toggle-pin']]) {
  $(selector).addEventListener('click', async () => {
    if (!detailNodeId || !isAdmin() || detailActionBusy) return;
    const nodeId = detailNodeId, requestId = detailRequest, epoch = authEpoch;
    const group = action === 'set-group';
    const sessionCurrent = () => epoch === authEpoch && isAdmin();
    const current = () => detailRequest === requestId && sessionCurrent();
    detailActionBusy = true;
    $('#detailSaveGroup').disabled = $('#detailTogglePin').disabled = true;
    try {
      const d = await post('/api/nodes/' + action, group ? { id: nodeId, group: $('#detailGroup').value.trim() } : { id: nodeId });
      if (!sessionCurrent()) return;
      const detailCurrent = current();
      if (!group && !detailCurrent) return;
      if (detailCurrent) closeDetail();
      toast(group ? '分组已保存' : d.pinned ? '已置顶，该节点在分组内排最前' : '已取消置顶');
      if (group) { loadCountries(); refreshSummary(); }
      loadNodes(); refreshPreview();
    } catch (e) { if (current()) toast(e.message, 'err'); }
    finally { if (current()) { detailActionBusy = false; $('#detailSaveGroup').disabled = $('#detailTogglePin').disabled = false; } }
  });
}

$('#detailClose').addEventListener('click', closeDetail);
$('#detailMask').addEventListener('click', e => { if (e.target === $('#detailMask')) closeDetail(); });

function trendBars(node) {
  const skipped = new Set(['dns', 'udp_unsupported', 'platform_restricted']);
  const recent = (Array.isArray(node.history) ? node.history : []).slice(-14).filter(entry =>
    entry && (entry.ok === 0 || entry.ok === 1) && !skipped.has(entry.reason));
  if (!recent.length) return '<span class="node-trend-empty">暂无有效测活记录</span>';
  const maxMs = Math.max(...recent.filter(entry => entry.ok === 1 && Number.isFinite(entry.ms) && entry.ms >= 0).map(entry => entry.ms), 1);
  const last = recent[recent.length - 1];
  const latency = Number.isFinite(last.ms) && last.ms >= 0 ? last.ms + 'ms' : '延迟未知';
  const tip = '有效 TCP 测活（绿=存活，红=失败，条高=已知延迟）\n最近一次：' + (last.t || '时间未知') + ' · ' +
    (last.ok === 1 ? '存活 ' + latency : '失效');
  return '<div class="node-trend" title="' + esc(tip) + '">' +
    recent.map(entry => {
      if (entry.ok === 0) return '<i class="fail" style="height:9px"></i>';
      if (!Number.isFinite(entry.ms) || entry.ms < 0) return '<i class="ok" title="存活，延迟未知" style="height:4px"></i>';
      const pct = Math.max(0.3, entry.ms / maxMs);
      return '<i class="ok" style="height:' + Math.round(4 + pct * 20) + 'px"></i>';
    }).join('') + '</div>';
}

function renderNodeRow(n) {
  const id = esc(n.id);
  const rawQuality = nodeQuality(n);
  const quality = globalThis.SubHubI18n?.translateQuality(rawQuality) || rawQuality;
  const qualityLabel = globalThis.SubHubI18n?.t('quality.' + quality.grade) || quality.label;
  const qualitySummary = quality.score == null ? qualityLabel : quality.score + ' ' + qualityLabel;
  const qualityEnglish = globalThis.SubHubI18n?.getLang?.() === 'en';
  const qualityExplanation = globalThis.SubHubNodeQuality?.explainQuality?.(rawQuality, globalThis.SubHubI18n?.getLang?.()) || null;
  const qualityDetails = qualityExplanation
    ? qualityExplanation.reasons.map(reason => reason.title + (!reason.points ? '' : (qualityEnglish ? ' (−' + reason.points + ')' : '（−' + reason.points + '）')) +
      (qualityEnglish ? ': ' : '：') + reason.detail).join(qualityEnglish ? '; ' : '；') + ' · ' +
      (qualityExplanation.calculation?.note || '') + ' ' +
      (qualityExplanation.evidence.samples === null ? (qualityEnglish ? 'Samples unknown' : '样本未知') : qualityExplanation.evidence.samples + ' / ' + qualityExplanation.evidence.maximumSamples +
      (qualityEnglish ? ' valid TCP samples' : ' 个有效TCP样本')) + ' · ' + qualityExplanation.evidence.skipped
    : (quality.reasons.join('；') || '当前未扣分');
  return '<div class="node-row' + (n.status === 'dead' ? ' is-dead' : '') + (n.disabled ? ' is-disabled' : '') + (state.selected.has(n.id) ? ' is-selected' : '') + '" data-id="' + id + '">' +
    '<div class="node-check"><input type="checkbox" aria-label="选择 ' + esc(n.name) + '" data-check="' + id + '"' + (state.selected.has(n.id) ? ' checked' : '') + '></div>' +
    '<button class="node-name" type="button" aria-label="' + esc(globalThis.SubHubI18n?.t('nodes.details', { name: n.name }) || '查看节点详情：' + n.name) + '">' + flagSVG(n.country || 'OTHER') + '<span title="' + esc(n.name) + '">' + esc(n.name) + '</span>' +
    (n.pinned ? '<span class="pin-tag" title="已置顶">' + iconHTML('bookmark') + '</span>' : '') +
    (n.disabled ? '<span class="disabled-tag">已禁用</span>' : '') + '</button>' +
    '<div class="node-type-cell"><span class="type-badge type-' + esc(n.type) + '">' + esc(n.type) + '</span></div>' +
    '<div class="node-addr" title="' + esc(n.server + ':' + n.port) + '">' + esc(n.server + ':' + n.port) + '</div>' +
    '<div class="node-country-cell"><button class="country-chip" type="button" data-country="' + esc(n.group ? 'group:' + n.group : (n.country || 'OTHER')) + '" aria-label="' + esc(n.group ? '筛选分组：' + n.group : '筛选地区：' + countryLabel(n.country || 'OTHER')) + '">' +
    (n.group ? iconHTML('tag') + ' ' + esc(n.group) : flagSVG(n.country || 'OTHER') + ' ' + esc(countryLabel(n.country || 'OTHER'))) + '</button></div>' +
    '<div class="node-status-cell">' + statusBadge(n) + '</div>' +
    '<div class="node-quality-cell"><details class="quality-badge quality-' + quality.grade + '"><summary aria-label="' + esc(qualityEnglish ? 'Quality: ' + qualitySummary + ', scoring evidence' : '质量评分：' + qualitySummary + '，评分依据') + '">' + (quality.score == null ? '— ' : '') + esc(qualitySummary) + '</summary><div class="quality-tooltip">' + esc(qualityDetails) + '<br>' + (qualityEnglish ? 'Recent TCP evidence only, not proxy connectivity or throughput.' : '基于近期 TCP 测活，不代表代理连通或实际网速。') + '</div></details></div>' +
    '<div class="node-trend-cell">' + trendBars(n) + '</div>' +
    '<div class="node-actions">' +
    '<button class="icon-btn" data-test="' + id + '" title="测活此节点" aria-label="测活 ' + esc(n.name) + '" ' + (state.runtime && state.runtime.checking ? 'disabled' : '') + '>' + iconHTML('zap') + '</button>' +
    (isAdmin() ? '<button class="icon-btn" data-rename="' + id + '" title="重命名" aria-label="重命名 ' + esc(n.name) + '">' + iconHTML('edit') + '</button>' +
    '<button class="icon-btn" data-toggle="' + id + '" title="' + (n.disabled ? '重新启用' : '禁用（移出订阅）') + '" aria-label="' + (n.disabled ? '重新启用 ' : '禁用 ') + esc(n.name) + '">' + iconHTML(n.disabled ? 'player-play' : 'ban') + '</button>' +
    '<button class="icon-btn danger" data-del="' + id + '" title="删除" aria-label="删除 ' + esc(n.name) + '">' + iconHTML('trash') + '</button>' : '') +
    '</div></div>';
}

function renderNodeRows(nodes) {
  return nodes.map(renderNodeRow).join('');
}

function bindRenderMoreButton(button, list, nodes) {
  if (!button) return;
  let rendering = false;
  button.onclick = () => {
    if (rendering) return;
    const start = Math.min(state.renderLimit, nodes.length);
    if (start >= nodes.length) return;
    const footer = $('#nodeRenderFooter');
    if (!footer) return;
    const target = Math.min(start + 300, nodes.length);
    const keepFocus = document.activeElement === button;
    const visible = node => node?.isConnected && !node.closest('[hidden], [inert], [aria-hidden="true"]') && node.getClientRects().length > 0;
    const canRestoreFocus = () => keepFocus && visible(list) && !document.hidden && document.visibilityState !== 'hidden' &&
      (!document.activeElement?.isConnected || document.activeElement === button || document.activeElement === document.body || document.activeElement === document.documentElement);
    rendering = true;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    footer.setAttribute('aria-live', 'polite');
    const appendFrame = () => {
      if ($('#nodeRenderFooter') !== footer) return;
      const end = Math.min(state.renderLimit + 50, target);
      footer.insertAdjacentHTML('beforebegin', renderNodeRows(nodes.slice(state.renderLimit, end)));
      state.renderLimit = end;
      if (end < target) {
        button.textContent = '显示更多（已显示 ' + end + ' / ' + nodes.length + '）';
        const schedule = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
          ? window.requestAnimationFrame.bind(window)
          : callback => setTimeout(callback, 0);
        schedule(appendFrame);
        return;
      }
      rendering = false;
      button.disabled = false;
      button.removeAttribute('aria-busy');
      updateBatchBar();
      if (end >= nodes.length) {
        const restoreFocus = canRestoreFocus();
        footer.remove();
        const lastName = list.querySelector('.node-row:last-of-type .node-name');
        if (restoreFocus && visible(lastName)) lastName.focus({ preventScroll: true });
      } else {
        button.textContent = '显示更多（已显示 ' + end + ' / ' + nodes.length + '）';
        if (canRestoreFocus() && visible(button)) button.focus({ preventScroll: true });
      }
    };
    const schedule = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame.bind(window)
      : callback => setTimeout(callback, 0);
    schedule(appendFrame);
  };
}

function captureNodeListFocus(list) {
  const active = document.activeElement;
  if (!active || !list.contains(active)) return null;
  const row = active.closest('.node-row');
  if (!row || row.dataset.id == null) return null;
  const selector = ['.node-name', '[data-check]', '[data-country]', '[data-test]',
    '[data-rename]', '[data-toggle]', '[data-del]', '.quality-badge > summary'].find(item => active.matches(item));
  return selector ? { id: row.dataset.id, selector, expanded: selector === '.quality-badge > summary' && active.parentElement?.open } : null;
}

function restoreNodeListFocus(list, focus) {
  if (!focus) return;
  const row = Array.from(list.querySelectorAll('.node-row')).find(item => item.dataset.id === focus.id);
  if (!row) {
    $('#nodeSearch')?.focus({ preventScroll: true });
    return;
  }
  const target = row.querySelector(focus.selector);
  if (target && focus.expanded) target.parentElement.open = true;
  const fallback = row.querySelector('.node-name');
  (target && !target.disabled ? target : fallback && !fallback.disabled ? fallback : null)
    ?.focus({ preventScroll: true });
}

function renderNodes() {
  const scrollOnly = nodeVirtualScrollOnly;
  nodeVirtualScrollOnly = false;
  const list = $('#nodeList');
  const focus = captureNodeListFocus(list);
  globalThis.SubHubNodeWindow?.clear?.($('#nodeWindowControls'));
  const nodes = sortedNodes();
  if (!nodes.length) {
    const filtered = !!(state.filters.q || state.filters.status || state.filters.country || state.qualityFilter || state.protocolFilter || state.sourceFilter);
    list.innerHTML = '<div class="empty">' +
      '<div class="empty-emoji">' + iconHTML('layers', 'ic-xl') + '</div>' +
      '<div class="empty-title">' + (filtered ? '没有符合筛选条件的节点' : '还没有节点') + '</div>' +
      '<div class="empty-sub">' + (filtered ? '清除筛选可返回完整列表。' : (isAdmin() ? '可以导入节点或载入示例' : '暂无节点')) + '</div>' +
      '<div class="empty-actions">' + (!filtered && isAdmin() ? '<button class="btn btn-primary" data-goto="import">' + iconHTML('download') + '去导入</button><button class="btn btn-ghost" id="btnSample2">' + iconHTML('star') + '载入示例节点</button>' : '') +
      '</div></div>';
    const s = $('#btnSample2');
    if (s) s.onclick = loadSample;
    state.selected.clear();
    updateBatchBar();
    restoreNodeListFocus(list, focus);
    globalThis.SubHubPanelOnboarding?.update();
    return;
  }
  if (globalThis.SubHubNodeWindow) {
    const rect = list.getBoundingClientRect();
    const localScroll = Math.max(0, window.scrollY - (rect.top + window.scrollY));
    const viewport = Math.max(window.innerHeight || 700, 500);
    const prefix = buildNodeVirtualHeightPrefix(nodes);
    const virtual = globalThis.SubHubNodeWindow.range(nodes.length, localScroll, viewport, nodeVirtualRowSize, 8, prefix);
    if (virtual.start === nodeVirtualStart && scrollOnly && !focus) return;
    const focusedRow = document.activeElement?.closest?.('.node-row');
    if (scrollOnly && focusedRow && list.contains(focusedRow)) return;
    nodeVirtualStart = virtual.start;
    const rows = renderNodeRows(nodes.slice(virtual.start, virtual.end));
    list.innerHTML = '<div class="node-window-spacer" aria-hidden="true" style="height:' + virtual.top + 'px"></div>' + rows +
      '<div class="node-window-spacer" aria-hidden="true" style="height:' + virtual.bottom + 'px"></div>';
    const measuredHeights = $$('#nodeList .node-row').map(row => ({ id: row.dataset.id, height: row.getBoundingClientRect().height }));
    let heightsChanged = false;
    for (const item of measuredHeights) if (item.height > 0 && nodeVirtualRowHeights.get(item.id) !== item.height) {
      nodeVirtualRowHeights.set(item.id, item.height);
      heightsChanged = true;
    }
    if (measuredHeights.length) nodeVirtualRowSize = measuredHeights.reduce((sum, item) => sum + item.height, 0) / measuredHeights.length;
    if (heightsChanged || measuredHeights.length) {
      nodeVirtualHeightOrder = null;
      nodeVirtualHeightPrefix = null;
    }
    updateBatchBar();
    restoreNodeListFocus(list, focus);
    globalThis.SubHubPanelOnboarding?.update();
    return;
  }
  const visible = Math.min(state.renderLimit, nodes.length);
  const footer = visible < nodes.length
    ? '<div id="nodeRenderFooter" style="text-align:center;padding:12px"><button class="btn btn-ghost btn-sm" id="btnRenderMore">显示更多（已显示 ' +
      visible + ' / ' + nodes.length + '）</button></div>' : '';
  list.innerHTML = renderNodeRows(nodes.slice(0, visible)) + footer;
  bindRenderMoreButton($('#btnRenderMore'), list, nodes);
  updateBatchBar();
  restoreNodeListFocus(list, focus);
  globalThis.SubHubPanelOnboarding?.update();
}

function hasAnyNode() {
  return Math.max(state.nodeTotal ?? 0, state.summary?.total ?? 0, state.nodes.length) > 0;
}

function renderNodeSummary(resultNodes) {
  globalThis.SubHubNodeWorkspace?.renderSummary($('#nodeWorkspaceSummary'), resultNodes);
  $('#nodeResultCount').textContent = globalThis.SubHubI18n?.t('overview.count', { count: resultNodes.length }) ?? ('当前结果 ' + resultNodes.length + ' 个');
}

function updateBatchBar() {
  const sel = state.selected;
  $('#nodeBatch').dataset.selected = String(sel.size > 0);
  const selectedNodes = state.nodes.filter(n => sel.has(n.id));
  const pinAction = !selectedNodes.length || selectedNodes.some(n => !n.pinned);
  $('#btnTestSelected').disabled = !sel.size || (state.runtime && state.runtime.checking);
  $('#btnPinSelected').disabled = !sel.size;
  $('#btnPinSelected').innerHTML = iconHTML('bookmark') + (pinAction ? '置顶所选' : '取消置顶');
  $('#btnPinSelected').setAttribute('aria-label',pinAction ? '将所选节点设为置顶' : '取消所选节点置顶');
  $('#btnDelSelected').disabled = !sel.size;
  $('#btnClearSelection').disabled = !sel.size;
  $('#selInfo').textContent = sel.size ? (globalThis.SubHubI18n?.t('nodes.selectedCount', { count: sel.size }) ?? ('已选 ' + sel.size + ' 个节点')) : '';
  $('#nodeSelectionCount').textContent = $('#selInfo').textContent;
  const resultNodes = sortedNodes();
  renderNodeSummary(resultNodes);
  $('#btnTestVisible').disabled = !resultNodes.length || !!state.runtime?.checking;
  const cbAll = $('#cbAll');
  if (cbAll) {
    cbAll.disabled = !resultNodes.length;
    cbAll.checked = resultNodes.length > 0 && resultNodes.every(n => sel.has(n.id));
    cbAll.indeterminate = state.selected.size > 0 && !cbAll.checked;
  }
  window.SubHubNodeBatch?.update();
  globalThis.SubHubNodeCompare?.update();
  globalThis.SubHubNodeCompareV2?.update();
  globalThis.SubHubNodeFavorites?.update();
  globalThis.SubHubPanelBatchSpeed?.update();
  globalThis.SubHubPanelNodeTags?.update();
  globalThis.SubHubNodeBatchEdit?.update();
  globalThis.SubHubPanelBatchExport?.update();
}

$('#nodeList').addEventListener('click', async e => {
  const epoch = authEpoch;
  const current = () => epoch === authEpoch && isAdmin();
  const chip = e.target.closest('.country-chip[data-country]');
  if (chip) {
    applyNodeFilters({ country: chip.dataset.country, q: $('#nodeSearch').value.trim() });
    toast('已筛选：' + countryLabel(chip.dataset.country));
    return;
  }
  const nameEl = e.target.closest('.node-name');
  if (nameEl && !e.target.closest('[data-test],[data-del],[data-rename],[data-toggle],[data-check]')) {
    const row = nameEl.closest('.node-row');
    if (row) openDetail(row.dataset.id);
    return;
  }
  const testBtn = e.target.closest('[data-test]');
  if (testBtn) {
    if (!current() || testBtn.disabled) return;
    await requestNodeTest([testBtn.dataset.test], testBtn);
    return;
  }
  const renameBtn = e.target.closest('[data-rename]');
  if (renameBtn) {
    if (!current() || renameBtn.disabled) return;
    const node = state.nodes.find(n => n.id === renameBtn.dataset.rename);
    if (!node) return;
    const name = await promptModal('重命名节点', '修改「' + node.name + '」的显示名称，保存后会重新识别所属国家：', '节点名称', node.name);
    if (!name || name === node.name || !current()) return;
    try {
      await post('/api/nodes/rename', { id: node.id, name: name });
      if (!current()) return;
      toast('已重命名并重新识别国家');
      loadNodes(); loadCountries(); refreshSummary(); refreshPreview();
    } catch (err) { if (current()) toast(err.message, 'err'); }
    return;
  }
  const toggleBtn = e.target.closest('[data-toggle]');
  if (toggleBtn) {
    if (!current() || toggleBtn.disabled) return;
    const node = state.nodes.find(n => n.id === toggleBtn.dataset.toggle);
    if (!node) return;
    try {
      await post('/api/nodes/toggle-disable', { id: node.id, disabled: !node.disabled });
      if (!current()) return;
      toast(node.disabled ? '已重新启用，节点回到订阅中' : '已禁用，节点不再进入订阅');
      loadNodes(); refreshSummary(); refreshPreview();
    } catch (err) { if (current()) toast(err.message, 'err'); }
    return;
  }
  const delBtn = e.target.closest('[data-del]');
  if (delBtn) {
    if (!current() || delBtn.disabled) return;
    const id = delBtn.dataset.del;
    const node = state.nodes.find(n => n.id === id);
    const yes = await confirmModal('删除节点', '确定删除「' + (node ? node.name : '') + '」吗？该操作不可恢复。', '删除');
    if (!yes || !current()) return;
    try {
      await post('/api/nodes/delete', { ids: [id] });
      if (!current()) return;
      state.selected.delete(id);
      toast('节点已删除');
      loadNodes(true); loadCountries(); refreshSummary();
    } catch (err) { if (current()) toast(err.message, 'err'); }
  }
});

$('#nodeList').addEventListener('change', e => {
  const cb = e.target.closest('[data-check]');
  if (!cb) return;
  if (cb.checked) state.selected.add(cb.dataset.check);
  else state.selected.delete(cb.dataset.check);
  const row = cb.closest('.node-row');
  if (row) row.classList.toggle('is-selected', cb.checked);
  updateBatchBar();
});

$('#cbAll').addEventListener('change', e => {
  if (e.target.checked) sortedNodes().forEach(n => state.selected.add(n.id));
  else state.selected.clear();
  $$('#nodeList [data-check]').forEach(cb => {
    cb.checked = state.selected.has(cb.dataset.check);
    cb.closest('.node-row')?.classList.toggle('is-selected', cb.checked);
  });
  updateBatchBar();
});

$('#btnClearSelection').addEventListener('click', () => {
  state.selected.clear();
  $$('#nodeList [data-check]').forEach(cb => {
    cb.checked = false;
    cb.closest('.node-row')?.classList.remove('is-selected');
  });
  updateBatchBar();
});

$('#nodeSearch').addEventListener('input', debounce(() => {
  const q = $('#nodeSearch').value.trim();
  if (q !== state.filters.q) applyNodeFilters({ q });
}, 350));

$('#statusChips').addEventListener('click', e => {
  const chip = e.target.closest('.chip');
  if (chip) applyNodeFilters({ status: chip.dataset.status, q: $('#nodeSearch').value.trim() });
});
$('#countryFilter').addEventListener('change', e => applyNodeFilters({ country: e.target.value, q: $('#nodeSearch').value.trim() }));
document.addEventListener('subhub:apply-node-view', e => {
  if (!isAdmin()) return;
  const view = e.detail;
  const statuses = new Set(['', 'alive', 'dead', 'unknown']);
  const sorts = new Set(['default', 'latency', 'name', 'quality']);
  const quality = view?.quality ?? '';
  const protocol = view?.protocol ?? '', source = view?.source ?? '';
  if (!view || !statuses.has(view.status) || !sorts.has(view.sort) || typeof view.country !== 'string' || view.country.length > 128 || !['', 'excellent', 'good', 'fair', 'poor', 'unknown'].includes(quality) ||
    typeof protocol !== 'string' || protocol.length > 128 || /[^a-zA-Z0-9:_-]/.test(protocol) || typeof source !== 'string' || source.length > 128 || /[^a-zA-Z0-9:_-]/.test(source)) return;
  const country = state.countries.some(item => item[0] === view.country) ? view.country : '';
  state.sortMode = view.sort;
  $('#sortMode').value = view.sort;
  setNodeFilters({ q: '', status: view.status, country });
  state.qualityFilter = quality;
  state.protocolFilter = protocol; state.sourceFilter = source;
  if ($('#protocolFilter')) $('#protocolFilter').value = protocol;
  if ($('#sourceFilter')) $('#sourceFilter').value = source;
  $('#qualityFilter').value = quality;
  $('#nodeReset').hidden = !(quality || protocol || source || country || view.status);
  loadNodes(true);
});
$('#nodeReset').addEventListener('click', () => {
  state.qualityFilter = '';
  $('#qualityFilter').value = '';
  state.protocolFilter = state.sourceFilter = '';
  $('#protocolFilter').value = $('#sourceFilter').value = '';
  state.selected.clear();
  state.renderLimit = 200;
  state.nodeOffset = 0;
  $('#nodeReset').hidden = true;
  applyNodeFilters({ q: '', status: '', country: '' });
  if (state.nodeQueryKey !== null) renderNodes();
  $('#nodeSearch').focus();
});
$('#btnRefreshNodes').addEventListener('click', () => { loadNodes(true); loadCountries(); });
function refreshNodeFacets() {
  const facets = globalThis.SubHubNodeWorkspace?.facets(state.nodes);
  if (!facets) return;
  for (const [id, field, rows, label] of [
    ['protocolFilter', 'protocolFilter', facets.protocols, '全部协议'],
    ['sourceFilter', 'sourceFilter', facets.sources, '全部来源'],
  ]) {
    const select = $('#' + id);
    const option = document.createElement('option');
    option.value = ''; option.textContent = label;
    const options = rows.filter(row => row.value).map(row => {
      const item = document.createElement('option');
      item.value = row.value; item.textContent = row.label + ' · ' + row.count;
      return item;
    });
    if (state[field] && !rows.some(row => row.value === state[field])) {
      const stale = document.createElement('option');
      stale.value = state[field]; stale.textContent = state[field] + ' · 0'; options.push(stale);
    }
    select.replaceChildren(option, ...options);
    select.value = state[field] || '';
    setDisabled(select, !state[field] && !rows.some(row => row.value));
  }
}
function applyLocalNodeFacet(field, value) {
  if (!['protocolFilter', 'sourceFilter'].includes(field) || typeof value !== 'string' || value.length > 128 || /[^a-zA-Z0-9:_-]/.test(value)) return;
  state[field] = value;
  state.renderLimit = 200;
  state.nodeOffset = 0;
  state.selected.clear();
  $('#nodeReset').hidden = !(state.qualityFilter || state.protocolFilter || state.sourceFilter || state.filters.q || state.filters.status || state.filters.country);
  if (state.nodeQueryKey !== null) renderNodes();
}
$('#protocolFilter').addEventListener('change', e => applyLocalNodeFacet('protocolFilter', e.target.value));
$('#sourceFilter').addEventListener('change', e => applyLocalNodeFacet('sourceFilter', e.target.value));
$('#qualityFilter').addEventListener('change', e => {
  state.qualityFilter = e.target.value;
  state.renderLimit = 200;
  state.nodeOffset = 0;
  state.selected.clear();
  $('#nodeReset').hidden = !(state.qualityFilter || state.protocolFilter || state.sourceFilter || state.filters.q || state.filters.status || state.filters.country);
  if (state.nodeQueryKey !== null) renderNodes();
});

$('#btnTestSelected').addEventListener('click', async () => {
  if (!isAdmin()) return;
  const ids = globalThis.SubHubNodeBatch?.selectedIds?.() || Array.from(state.selected);
  if (!ids.length) return;
  const confirm = () => globalThis.SubHubNodeBatch?.confirmAction
    ? globalThis.SubHubNodeBatch.confirmAction('test', ids)
    : confirmModal('批量测活预览', '将为选中的 ' + ids.length + ' 个节点创建测活任务并消耗测活额度；任务可能分批执行。', '加入测活队列');
  await requestNodeTest(ids, null, confirm);
});

$('#btnPinSelected').addEventListener('click', async () => {
  if (!isAdmin() || !state.selected.size) return;
  const epoch = authEpoch;
  const current = () => epoch === authEpoch && isAdmin();
  const nodes = state.nodes.filter(n => state.selected.has(n.id));
  if (!nodes.length) return;
  const pin = nodes.some(n => !n.pinned);
  try {
    const result = await post('/api/nodes/pin', { ids: nodes.map(n => n.id),pinned: pin });
    if (!current()) return;
    toast((pin ? '已置顶 ' : '已取消置顶 ') + result.updated + ' 个节点');
    loadNodes(); refreshPreview();
  } catch (err) { if (current()) toast(err.message, 'err'); }
});

$('#btnDelSelected').addEventListener('click', async () => {
  if (!isAdmin()) return;
  const epoch = authEpoch;
  const current = () => epoch === authEpoch && isAdmin();
  const ids = globalThis.SubHubNodeBatch?.selectedIds?.() || Array.from(state.selected);
  if (!ids.length) return;
  const yes = globalThis.SubHubNodeBatch?.confirmAction
    ? await globalThis.SubHubNodeBatch.confirmAction('delete', ids)
    : await confirmModal('删除所选节点', '确定删除已选的 ' + ids.length + ' 个节点吗？该操作不可恢复。', '删除');
  if (!yes || !current()) return;
  try {
    const d = await post('/api/nodes/delete', { ids });
    if (!current()) return;
    toast('已删除 ' + d.deleted + ' 个节点');
    for (const id of ids) state.selected.delete(id);
    loadNodes(true); loadCountries(); refreshSummary();
  } catch (err) { if (current()) toast(err.message, 'err'); }
});

async function clearAllNodes() {
  if (!isAdmin()) return;
  const epoch = authEpoch;
  const current = () => epoch === authEpoch && isAdmin();
  if (!hasAnyNode()) { toast('当前没有节点', 'warn'); return; }
  const yes = await confirmModal('清空全部节点', '将删除节点库中的全部节点（订阅源与密钥保留）。确定继续吗？', '全部删除');
  if (!yes || !current()) return;
  try {
    const d = await post('/api/nodes/clear', {});
    if (!current()) return;
    toast('已清空 ' + d.deleted + ' 个节点');
    state.selected.clear();
    loadNodes(true); loadCountries(); refreshSummary();
  } catch (err) { if (current()) toast(err.message, 'err'); }
}

$('#btnClearAll').addEventListener('click', clearAllNodes);

$('#btnTestVisible').addEventListener('click', async () => {
  if (!isAdmin()) return;
  const nodes = sortedNodes();
  if (!nodes.length) { toast('当前列表没有节点', 'warn'); return; }
  await requestNodeTest(nodes.map(n => n.id));
});

$('#sortMode').addEventListener('change', e => {
  state.sortMode = e.target.value;
  state.nodeOffset = 0;
  if (state.nodeQueryKey !== null) renderNodes();
});

function activateImportMode(tab, focusInput = false) {
    if (tab.dataset.importMode === 'url' && !remoteHttpAvailable()) tab = $('#importTabPaste');
    const mode = tab.dataset.importMode;
    if (mode !== 'file' && !$('#importPanelFile').hidden) resetFileImport();
    $$('[data-import-mode]').forEach(item => {
      const active = item === tab;
      item.classList.toggle('active', active);
      item.setAttribute('aria-selected', String(active));
      item.tabIndex = active ? 0 : -1;
    });
    $('#importPanelUrl').hidden = mode !== 'url';
    $('#importPanelPaste').hidden = mode !== 'paste';
    $('#importPanelFile').hidden = mode !== 'file';
    if (focusInput) $({ paste: '#pasteBox', file: '#btnImportFile', url: '#subUrl' }[mode]).focus();
}

$$('[data-import-mode]').forEach(tab => {
  tab.addEventListener('click', () => activateImportMode(tab, true));
});

$('#importModeTabs').addEventListener('keydown', e => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  const tabs = $$('[data-import-mode]');
  const enabledTabs = tabs.filter(tab => !tab.disabled);
  if (!enabledTabs.length) return;
  const current = enabledTabs.indexOf(document.activeElement);
  const step = e.key === 'ArrowRight' ? 1 : -1;
  const next = enabledTabs[(current + step + enabledTabs.length) % enabledTabs.length];
  activateImportMode(next);
  next.focus();
});

$('#importUrlForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (!requireRemoteHttp()) return;
  const btn = $('#btnImportSub');
  if (btn.disabled) return;
  const epoch = authEpoch;
  const current = () => epoch === authEpoch && isAdmin();
  const url = $('#subUrl').value.trim();
  if (!url) { toast('请输入订阅链接', 'warn'); $('#subUrl').focus(); return; }
  if (!$('#subName').value.trim()) {
    try {
      const host = new URL(url).hostname.replace(/^www\./, '');
      if (host) $('#subName').value = host;
    } catch (e) { }
  }
  btnBusy(btn, true, '抓取中…');
  try {
    await loadImportPreviewEnhancements();
    if (!current()) return;
    const r = await previewImport({ mode: 'sub', value: url, name: $('#subName').value.trim() }, btn);
    if (!current()) return;
    if (r) {
      $('#subUrl').value = '';
      $('#subName').value = '';
    }
  } catch (err) { if (current()) toast('' + err.message, 'err', 5200); }
  finally { if (current()) btnBusy(btn, false); }
});
$('#tokenRemark').addEventListener('keydown', e => {
  if (e.key === 'Enter') $('#btnCreateToken').click();
});
$('#pasteBox').addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') $('#btnImportPaste').click();
});

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}


async function requestNodeTest(ids, button, confirm) {
  if (!isAdmin() || state.runtime?.checking || state.nodeTestEpoch === authEpoch) return;
  const epoch = state.nodeTestEpoch = authEpoch, current = () => epoch === authEpoch && isAdmin();
  if (button) btnBusy(button, true, '测活中…');
  try {
    if (confirm && !await confirm() || !current()) return;
    await post('/api/nodes/test', ids && { ids });
    if (current()) startCheckPolling();
  } catch (err) { if (current()) toast(err.message, 'err'); }
  finally {
    if (state.nodeTestEpoch !== epoch) return;
    state.nodeTestEpoch = null;
    if (button && current()) { btnBusy(button, false); button.disabled = !!state.runtime?.checking; }
  }
}

async function runTestAll() {
  return requestNodeTest();
}

$('#btnQuickTest').addEventListener('click', runTestAll);
$('#btnTestAll').addEventListener('click', runTestAll);

let checkPollTimer = null;
let checkPollBusy = false;
let checkPolling = false;
function stopCheckPolling() {
  checkPolling = false;
  checkPollBusy = false;
  clearTimeout(checkPollTimer);
  checkPollTimer = null;
}
function ensureCheckPolling() {
  if (checkPolling || !$('#authMask').hidden || !isAdmin()) return;
  checkPolling = true;
  checkPollBusy = false;
  checkPollTimer = setTimeout(pollChecks, 50);
}
async function pollChecks() {
  if (!checkPolling || checkPollBusy || !isAdmin()) return;
  checkPollTimer = null;
  if (document.hidden) return;
  const owner = { epoch: authEpoch };
  const current = () => checkPollBusy === owner && owner.epoch === authEpoch && isAdmin();
  checkPollBusy = owner;
  try {
    const d = await api('/api/runtime');
    if (!current() || !checkPolling || checkPollBusy !== owner) return;
    renderRuntime(d.runtime);
    if (!d.runtime.checking) {
      checkPolling = false;
      clearTimeout(checkPollTimer);
      checkPollTimer = null;
      await refreshSummary();
      if (!current()) return;
      if (state.page === 'nodes') await loadNodes(false);
      if (!current()) return;
      const s = d.runtime.last_summary;
      if (s) toast('测活完成：' + s.alive + ' 存活 / ' + s.dead + ' 失效 / ' + s.skipped + ' 跳过', 'ok', 5000);
      refreshPreview(); loadCountries();
    } else {
      if (Date.now() - summaryFetchedAt >= 30000) await refreshSummary();
      if (!current() || !checkPolling || checkPollBusy !== owner) return;
      if (state.page === 'nodes' && Date.now() - nodesFetchedAt >= 30000) await loadNodes(false);
    }
  } catch (error) {
    if (current() && checkPolling && checkPollBusy === owner && $('#authMask').hidden) $('#hcProgressText').textContent = '暂时无法读取进度，云端任务继续执行';
  } finally {
    if (checkPollBusy === owner) {
      const schedule = current() && checkPolling && !document.hidden;
      checkPollBusy = false;
      if (schedule) checkPollTimer = setTimeout(pollChecks, 5000);
    }
  }
}
function startCheckPolling() {
  toast('测活任务已开始，正在检测节点…');
  renderRuntime({ ...(state.runtime || {}), checking: true });
  ensureCheckPolling();
}

let importPreviewOpen = false;
let importPreviewOwner = null;
function importCount(value) { return Number.isSafeInteger(value) && value >= 0 ? value : null; }

let importPreviewEnhancementsRequest = null;
function loadImportPreviewEnhancements() {
  if (globalThis.SubHubImportPreviewV2) return Promise.resolve(true);
  if (importPreviewEnhancementsRequest) return importPreviewEnhancementsRequest;
  const load = (tag, url, ready) => new Promise(resolve => {
    let element = document.querySelector?.('[data-import-preview-asset="' + tag + '"]');
    if (ready()) return resolve(true);
    if (element?.dataset.loaded === 'true') return resolve(true);
    if (element) { element.remove(); element = null; }
    element = document.createElement(tag);
    let settled = false;
    const finish = ok => { if (settled) return; settled = true; clearTimeout(timer); element.onload = element.onerror = null; if (ok) element.dataset.loaded = 'true'; else element.remove(); resolve(ok); };
    const timer = setTimeout(() => finish(false), 5000);
    if (tag === 'link') { element.rel = 'stylesheet'; element.href = url; } else { element.src = url; element.async = true; }
    element.dataset.importPreviewAsset = tag;
    element.onload = () => finish(tag === 'link' ? true : ready()); element.onerror = () => finish(false);
    document.head.appendChild(element);
  });
  const request = (async () => { try { return await load('link', '/import-preview-v2.css', () => false) && await load('script', '/import-preview-v2.js', () => Boolean(globalThis.SubHubImportPreviewV2)); } catch { return false; } })();
  importPreviewEnhancementsRequest = request.finally(() => { importPreviewEnhancementsRequest = null; });
  return importPreviewEnhancementsRequest;
}

function classifyPasteContent(value) {
  const text = typeof value === 'string' ? value.trim().slice(0, 65536) : '';
  let kind = 'unknown', label = '暂未识别格式';
  if (!text) { kind = 'empty'; label = '等待粘贴配置正文或节点链接'; }
  else if (/^https?:\/\/\S+$/i.test(text)) { kind = 'url'; label = '这是订阅 URL，请先在本地获取正文再粘贴；不会自动远程抓取'; }
  else if (/^(?:ss|ssr|vmess|vless|trojan|hysteria2?|hy2|tuic|socks5?):\/\//im.test(text)) { kind = 'links'; label = '可能是节点分享链接列表'; }
  else if (/^(?:proxies|proxy-groups|mixed-port|port|socks-port):/m.test(text)) { kind = 'clash'; label = '可能是 Clash YAML 配置'; }
  else if (/^[{[]/.test(text)) { kind = 'json'; label = '可能是 JSON 配置，支持情况以预览结果为准'; }
  else if (text.length >= 16 && /^[A-Za-z0-9+/_=\s-]+$/.test(text)) { kind = 'base64'; label = '可能是 Base64 编码订阅'; }
  return { kind, message: label + (kind === 'empty' || kind === 'url' ? '' : '；本地识别仅作提示，最终以服务端预览为准。') };
}

function renderImportDiff(data, skippedErrors) {
  const summary = $('#previewSummary');
  const documentRef = summary.ownerDocument;
  const count = importCount(data.count);
  const added = importCount(data.new_count);
  const duplicates = importCount(data.dup_count);
  const skipped = skippedErrors.length;
  const metrics = documentRef.createElement('div'); metrics.className = 'import-diff-metrics'; metrics.setAttribute('aria-label', '导入预览计数');
  for (const [label, value, kind] of [['解析成功', count, 'parsed'], ['新增', added, 'added'], ['重复', duplicates, 'duplicate'], ['跳过', skipped, 'skipped']]) {
    const item = documentRef.createElement('div'); item.className = 'import-diff-metric';
    const number = documentRef.createElement('strong'); number.textContent = skipped >= 50 && kind === 'skipped' ? '≥50' : value === null ? '未提供' : String(value);
    const caption = documentRef.createElement('span'); caption.textContent = label;
    item.append(number, caption);
    const track = documentRef.createElement('span'); track.className = 'import-diff-track'; track.setAttribute('aria-hidden', 'true');
    const fill = documentRef.createElement('span'); fill.className = 'import-diff-fill is-' + kind;
    fill.style.width = count ? Math.min(100, Math.max(0, value / count * 100)) + '%' : '0%';
    track.appendChild(fill); item.appendChild(track); metrics.appendChild(item);
  }
  const note = documentRef.createElement('p'); note.className = 'import-diff-note';
  note.textContent = '仅展示新增、重复及解析跳过；当前 API 不提供更名或删除差异。确认后会保留现有节点。';
  summary.replaceChildren(metrics, note);
  summary.setAttribute('role', 'status'); summary.setAttribute('aria-live', 'polite');
  return { count, added, duplicates, skipped };
}

function renderImportErrors(box, errors, parsedCount) {
  const documentRef = box.ownerDocument;
  box.replaceChildren();
  if (errors.length) {
    const title = documentRef.createElement('strong'); title.textContent = '跳过项详情'; box.appendChild(title);
    const list = documentRef.createElement('ul'); list.className = 'import-error-list';
    for (const error of errors) {
      const item = documentRef.createElement('li');
      item.textContent = typeof error === 'string' && error.trim() ? error : '内容格式无法识别';
      list.appendChild(item);
    }
    box.appendChild(list);
    if (errors.length >= 50) {
      const more = documentRef.createElement('p'); more.className = 'muted';
      more.textContent = '错误详情最多返回 50 项，实际跳过数量可能更多。请修正上方格式问题后重新预览。';
      box.appendChild(more);
    }
  } else if (!parsedCount) {
    const title = documentRef.createElement('strong'); title.textContent = '未能解析出节点';
    const hint = documentRef.createElement('p'); hint.textContent = '请确认粘贴的是配置正文或节点链接列表，而不是订阅 URL；修正内容后可重新预览。';
    box.append(title, hint);
  }
  box.hidden = box.childElementCount === 0;
  box.setAttribute('role', 'alert'); box.setAttribute('aria-live', 'assertive');
}

$('#pasteBox').addEventListener('input', debounce(() => {
  $('#pasteResult').textContent = classifyPasteContent($('#pasteBox').value).message;
}, 250));

async function previewImport(payload, origin) {
  if (payload.mode === 'sub' && !requireRemoteHttp()) return null;
  if (importPreviewOpen || !isAdmin()) return null;
  const owner = { epoch: authEpoch, origin };
  const template = payload.mode === 'text' && globalThis.SubHubImportTemplates?.snapshot();
  importPreviewOwner = owner;
  importPreviewOpen = true;
  let dismissed = false;
  let dismissDialog = null;
  const ownsPreview = () => importPreviewOwner === owner;
  const current = () => ownsPreview() && owner.epoch === authEpoch && isAdmin() && !dismissed;
  const cancelPreview = () => {
    dismissed = true;
    if (dismissDialog) dismissDialog();
    if (ownsPreview()) { importPreviewOwner = null; importPreviewOpen = false; }
    if (cancelImportPreview === cancelPreview) cancelImportPreview = null;
  };
  cancelImportPreview = cancelPreview;
  try {
    const d = await post('/api/nodes/preview-import', payload);
      if (!current()) return null;
      const errors = Array.isArray(d.errors) ? d.errors : [];
      const count = Number.isSafeInteger(d.count) && d.count >= 0 ? d.count : 0;
      $('#previewTitle').textContent = '导入预览（' + kindName(d.kind) + '）';
      renderImportDiff(d, errors);
      const traffic = d.traffic && typeof d.traffic === 'object' && !Array.isArray(d.traffic) ? d.traffic : null;
      if (traffic && ['total', 'upload', 'download'].some(key => importCount(traffic[key]) !== null)) {
        const trafficNote = document.createElement('p'); trafficNote.className = 'import-traffic-note';
        const total = importCount(traffic.total);
        const used = ['upload', 'download'].every(key => importCount(traffic[key]) !== null) && importCount(traffic.upload + traffic.download) !== null
          ? traffic.upload + traffic.download : null;
        const expiry = Number.isSafeInteger(traffic.expire) && traffic.expire > 0 && traffic.expire <= 8640000000000
          ? ' · 到期 ' + new Date(traffic.expire * 1000).toLocaleDateString('zh-CN') : '';
        trafficNote.textContent = total ? '订阅流量信息（供应商响应头）：' +
          (used === null ? '流量用量未知 / ' + fmtBytes(total) : '已用 ' + fmtBytes(used) + ' / ' + fmtBytes(total)) + expiry :
          '已读取供应商流量字段；供应商未提供总额度，无法计算剩余流量。';
        $('#previewSummary').appendChild(trafficNote);
      }
      const errorBox = $('#previewErrors');
      renderImportErrors(errorBox, errors, count);
      const list = $('#previewList');
      const confirm = $('#previewConfirm');
      let preview;
      if (typeof globalThis.SubHubImportPreviewV2?.render === 'function') {
        list.hidden = false;
        preview = globalThis.SubHubImportPreviewV2.render(list, d, { confirm }, payload);
      } else {
        const items = Array.isArray(d.items) ? d.items.filter(item => item && typeof item === 'object' && !Array.isArray(item)) : [];
        list.hidden = items.length === 0;
        const rows = items.slice(0, 60).map(item => {
          const row = document.createElement('div'); row.className = 'pv-row' + (item.dup ? ' pv-dup' : '');
          const type = document.createElement('span'); type.className = 'type-badge'; type.textContent = typeof item.type === 'string' ? item.type : '未知';
          const name = document.createElement('span'); name.className = 'pv-name'; name.textContent = typeof item.name === 'string' ? item.name : '未命名节点';
          const address = document.createElement('span'); address.className = 'pv-addr'; address.textContent = '地址已隐藏';
          const tag = document.createElement('span'); tag.className = 'pv-tag'; tag.textContent = item.dup ? '重复' : '新增';
          row.append(type, name, address, tag); return row;
        });
        if (count > rows.length) {
          const more = document.createElement('div'); more.className = 'muted import-preview-more';
          more.textContent = '其余 ' + (count - rows.length) + ' 项未展开'; rows.push(more);
        }
        list.replaceChildren(...rows); list.setAttribute('aria-label', '预览节点列表');
      }
      list.setAttribute('aria-busy', 'false');
      const mask = $('#previewMask');
      const previousFocus = origin || document.activeElement;
      const cancel = $('#previewCancel');
      const group = $('#previewGroup');
      group.value = template ? globalThis.SubHubImportTemplates.preview(template, d, $('#previewSummary')) : '';
      group.placeholder = payload.mode === 'sub'
        ? '自定义分组（可选，留空按订阅来源分组）'
        : '批次名称（可选，留空自动生成）';
      confirm.disabled = count === 0;
      mask.hidden = false;
      return await new Promise(resolve => {
        let importing = false;
        let settled = false;
        const finish = value => {
          if (settled) return;
          settled = true;
          if (cancelImportPreview === cancelPreview) cancelImportPreview = null;
          if (ownsPreview()) {
            closeDialogFocus(mask);
            preview?.destroy?.();
            list.inert = false;
            confirm.onclick = null;
            cancel.onclick = null;
            mask.onclick = null;
            if (current()) setTimeout(() => {
              if (owner.epoch !== authEpoch || !isAdmin() || importPreviewOpen || cancelActiveModal || mask.inert || !mask.hidden) return;
              if (previousFocus && !previousFocus.disabled && previousFocus.getClientRects().length &&
                (mask.contains(document.activeElement) || document.activeElement === document.body)) previousFocus.focus();
            }, 0);
          }
          resolve(value);
        };
        dismissDialog = () => finish(null);
        confirm.onclick = async () => {
          if (importing || settled || !count || !current()) return;
          if (payload.mode === 'sub' && !requireRemoteHttp()) return;
          const value = preview?.resolve?.(payload.value) ?? payload.value;
          if (!value) return;
          preview?.setBusy?.(true);
          list.inert = importing = true;
          btnBusy(confirm, true, '导入中...');
          cancel.disabled = true;
          group.disabled = true;
          try {
            const grp = group.value.trim();
            const r = await post('/api/nodes/import', { ...payload, value, group: grp });
            if (!current() || settled) return;
            const added = importCount(r.added), skipped = importCount(r.skipped);
            let msg = '导入完成：新增 ' + (added === null ? '计数未提供' : added + ' 个节点');
            if (skipped !== 0) msg += '，跳过重复 ' + (skipped === null ? '计数未提供' : skipped + ' 个');
            if ((r.group || grp) && r.added) msg += '，已归入分组「' + (r.group || grp) + '」';
            toast(msg, 'ok', 5000);
            loadSubs(); loadCountries(); refreshSummary(false, false);
            finish(r);
            if (r.added > 0) showNodeResults('');
          } catch (err) {
            if (current() && !settled) {
              const error = $('#previewErrors');
              error.replaceChildren();
              const title = document.createElement('strong'); title.textContent = '未能确认导入结果';
              const detail = document.createElement('p'); detail.textContent = err?.message || '请求失败，请检查网络后重试。';
              const hint = document.createElement('p'); hint.textContent = '预览内容仍保留。请先刷新节点核对，再重试；已有指纹重复会跳过。';
              error.append(title, detail, hint); error.hidden = false;
            }
          } finally {
            importing = false;
            if (ownsPreview() && owner.epoch === authEpoch && isAdmin()) {
              btnBusy(confirm, false);
              list.inert = cancel.disabled = group.disabled = false;
              preview?.setBusy?.(false);
              if (!settled) confirm.focus();
            }
          }
        };
        cancel.onclick = () => { if (!importing) finish(null); };
        mask.onclick = e => { if (e.target === mask && !importing) finish(null); };
        openDialogFocus(mask, count ? confirm : cancel, previousFocus, () => { if (!importing) finish(null); });
      });
  } catch (error) {
    if (!current()) return null;
    throw error;
  } finally {
    if (ownsPreview()) { importPreviewOwner = null; importPreviewOpen = false; }
    if (cancelImportPreview === cancelPreview) cancelImportPreview = null;
  }
}

$('#btnImportPaste').addEventListener('click', async () => {
  const btn = $('#btnImportPaste');
  if (btn.disabled || !isAdmin()) return;
  const epoch = authEpoch;
  const current = () => epoch === authEpoch && isAdmin();
  const text = $('#pasteBox').value.trim();
  if (!text) { toast('请先粘贴节点内容', 'warn'); return; }
  btnBusy(btn, true, '解析中…');
  try {
    await loadImportPreviewEnhancements();
    if (!current()) return;
    const r = await previewImport({ mode: 'text', value: text }, btn);
    if (!current()) return;
    if (r) $('#pasteBox').value = '';
  } catch (e) {
    if (current()) toast('' + e.message, 'err', 5200);
  } finally {
    if (current()) btnBusy(btn, false);
  }
});

const IMPORT_FILE_MAX_BYTES = 8 * 1024 * 1024;
let importFileRequest = 0;

function resetFileImport() {
  importFileRequest++;
  const btn = $('#btnImportFile');
  if (importPreviewOwner?.origin === btn && cancelImportPreview) cancelImportPreview();
  $('#importFile').value = '';
  if (btn.disabled) btnBusy(btn, false);
}

$('#btnImportFile').addEventListener('click', e => {
  if (!e.currentTarget.disabled && isAdmin() && state.page === 'import' && !$('#importPanelFile').hidden) {
    $('#importFile').click();
  }
});
$('#importFile').addEventListener('change', async e => {
  const file = e.currentTarget.files?.[0];
  e.currentTarget.value = '';
  if (!file || !isAdmin() || state.page !== 'import' || $('#importPanelFile').hidden || importPreviewOpen) return;
  const request = ++importFileRequest, epoch = authEpoch;
  const current = () => request === importFileRequest && epoch === authEpoch && isAdmin() &&
    state.page === 'import' && !$('#importPanelFile').hidden;
  const btn = $('#btnImportFile');
  btnBusy(btn, true, '读取中…');
  try {
    if (file.size > IMPORT_FILE_MAX_BYTES) throw new Error('文件超过 8 MiB，请拆分后导入');
    let bytes;
    try { bytes = await file.arrayBuffer(); }
    catch { throw new Error('无法读取文件，请重新选择'); }
    if (!current()) return;
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { throw new Error('无法读取为 UTF-8 文本，请检查文件编码'); }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) throw new Error('不支持二进制文件，请选择文本配置');
    text = text.trim();
    if (!text) throw new Error('文件内容为空');
    const payload = { mode: 'text', value: text };
    if (new Blob([JSON.stringify({ ...payload, group: '\0'.repeat(40) })]).size > IMPORT_FILE_MAX_BYTES) {
      throw new Error('文件编码后的导入请求超过 8 MiB，请拆分后导入');
    }
    btnBusy(btn, true, '解析中…');
    await loadImportPreviewEnhancements();
    if (!current()) return;
    await previewImport(payload, btn);
  } catch (error) { if (current()) toast(error.message, 'err', 5200); }
  finally { if (current()) btnBusy(btn, false); }
});

function kindName(k) {
  const names = { clash: 'Clash YAML', 'clash-base64': 'Clash YAML', base64: 'Base64 订阅', links: '分享链接' };
  return names[k] || k;
}

$('#btnClearPaste').addEventListener('click', () => { $('#pasteBox').value = ''; $('#pasteResult').textContent = ''; });

async function loadSample() {
  if (!isAdmin()) return;
  const epoch = authEpoch;
  const current = () => epoch === authEpoch && isAdmin();
  try {
    const d = await post('/api/sample/load', {});
    if (!current()) return;
    if (d.added) toast('已载入 ' + d.added + ' 个示例节点（仅演示，不可连接）', 'ok', 4500);
    else toast('示例节点已存在', 'warn');
    loadCountries(); refreshSummary();
    if (state.page === 'nodes') loadNodes(true);
  } catch (e) { if (current()) toast(e.message, 'err'); }
}
$('#btnSample').addEventListener('click', loadSample);

/* 订阅源列表 */
let subLoadRequest = 0;
let subPendingRequest = null;
let subActionBusy = null;
let deferredSubRefreshEpoch = null;
let subsLoaded = false;
let subsLoadFailed = false;
function refreshSubsAfterAction() {
  if (deferredSubRefreshEpoch !== authEpoch) return;
  deferredSubRefreshEpoch = null;
  loadSubs();
}
async function loadSubs(showError, overviewOnly = false) {
  if (!isAdmin()) return false;
  if (subActionBusy?.epoch === authEpoch) { deferredSubRefreshEpoch = authEpoch; return false; }
  deferredSubRefreshEpoch = null;
  subsLoaded = false;
  subsLoadFailed = false;
  renderTraffic();
  const requestId = ++subLoadRequest;
  subPendingRequest = requestId;
  const epoch = authEpoch;
  const current = () => requestId === subLoadRequest && epoch === authEpoch && isAdmin() &&
    subActionBusy?.epoch !== epoch;
  try {
    const d = await api('/api/subs');
    if (!current()) return false;
    state.subs = d.subs;
    subsLoaded = true;
    renderTraffic();
    if (overviewOnly) return true;
    if (state.page === 'dashboard') globalThis.SubHubPanelDashboardV2?.update();
    renderSubs();
    return true;
  } catch (e) {
    if (!current()) return false;
    subsLoadFailed = true;
    renderTraffic();
    if (!state.subs.length) $('#subSourceList').innerHTML = '<div class="empty-mini">订阅源加载失败</div>';
    if (showError) toast('加载订阅源失败：' + e.message, 'err');
    return false;
  } finally { if (subPendingRequest === requestId) subPendingRequest = null; }
}

$('#btnRefreshSubs').addEventListener('click', async e => {
  const btn = e.currentTarget;
  const epoch = authEpoch;
  if (btn.disabled || !isAdmin() || subActionBusy?.epoch === epoch) return;
  btnBusy(btn, true);
  try { await loadSubs(true); }
  finally {
    if (epoch === authEpoch && isAdmin()) {
      btnBusy(btn, false);
      if (subActionBusy?.epoch === epoch) btn.disabled = true;
    }
  }
});

function fmtBytes(b) {
  if (!b || b <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, v = b;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (i >= 3 ? v.toFixed(2) : Math.round(v)) + ' ' + units[i];
}

function trafficBar(t) {
  if (!t || !Number.isSafeInteger(t.total) || t.total <= 0) return '';
  const usageKnown = Number.isSafeInteger(t.upload) && t.upload >= 0 && Number.isSafeInteger(t.download) &&
    t.download >= 0 && Number.isSafeInteger(t.upload + t.download);
  const used = usageKnown ? t.upload + t.download : null;
  const pct = usageKnown ? Math.min(100, Math.round(used / t.total * 100)) : null;
  const expiry = Number.isFinite(t.expire) && t.expire > 0 && t.expire <= 253402271999 ? t.expire : 0;
  let expire = '';
  if (expiry) {
    const remaining = expiry * 1000 - Date.now();
    const days = Math.floor(remaining / 86400000);
    expire = remaining <= 0 ? ' · 已到期' : days > 0 ? (' · 剩 ' + days + ' 天') : ' · 剩余不足一天';
  }
  const warn = (usageKnown && pct >= 90) || (expiry && expiry * 1000 - Date.now() < 3 * 86400000);
  return '<div class="traffic-wrap' + (warn ? ' traffic-warn' : '') + '">' +
    (usageKnown ? '<div class="traffic-bar"><i style="width:' + pct + '%"></i></div>' : '') +
    '<div class="traffic-text">' + (usageKnown ? fmtBytes(used) + ' / ' + fmtBytes(t.total) + ' · ' + pct + '%' : '流量用量未知 / ' + fmtBytes(t.total)) +
    esc(expire) + '</div></div>';
}

function renderSubs() {
  globalThis.SubHubPanelSubCalendar?.update();
  globalThis.SubHubPanelSubHealth?.update();
  globalThis.SubHubPanelShareCard?.update();
  globalThis.SubHubPanelSharePageV2?.update();
  const box = $('#subSourceList');
  $('#subSourceCount').textContent = state.subs.length;
  globalThis.SubHubPanelWeeklyReport?.update();
  globalThis.SubHubPanelSubscriptionTraffic?.update();
  if (!state.subs.length) {
    box.innerHTML = '<div class="empty-mini">暂无已保存的订阅源</div>';
    globalThis.SubHubSourceCards?.update(box, state.subs, { user: state.me.id });
    globalThis.SubHubSourceSyncStatus?.update(state.subs);
    globalThis.SubHubPanelOnboarding?.update();
    return;
  }
  box.innerHTML = state.subs.map(s =>
    '<div class="sub-source" data-id="' + esc(s.id) + '">' +
    '<div class="sub-source-info"><div class="sub-source-name">' + esc(s.name) + '</div>' +
    '<div class="sub-source-url" title="' + esc(s.url) + '">' + esc(s.url) + '</div>' +
    '<div class="sub-source-meta">' + s.node_count + ' 节点 · ' + (s.last_sync ? '上次同步 ' + esc(s.last_sync) : '上次同步：未提供') +
      '<span data-source-policy' + (remoteHttpAvailable() ? ' hidden' : '') + '> · 远程同步已暂停</span></div>' +
    '<div class="sub-source-meta">最近尝试：' + (s.last_attempt ? esc(s.last_attempt) : '未提供') + ' · 流量更新：' + (s.traffic_updated ? esc(s.traffic_updated) : '未提供') + '</div>' +
    '<div class="source-sync-feedback" data-source-feedback role="status" aria-live="polite" hidden></div>' +
    trafficBar(s.traffic) + '</div>' +
    '<div class="sub-source-actions">' +
    '<button class="icon-btn" data-editsub="' + esc(s.id) + '" title="编辑订阅源" aria-label="编辑订阅源 ' + esc(s.name) + '">' + iconHTML('edit') + '</button>' +
    '<button class="btn btn-ghost btn-sm" data-remote-http data-sync="' + esc(s.id) + '"' +
      (remoteHttpAvailable() ? '' : ' disabled') + '>' + iconHTML('refresh') + '同步</button>' +
    '<button class="icon-btn danger" data-delsub="' + esc(s.id) + '" title="删除订阅源" aria-label="删除订阅源 ' + esc(s.name) + '">' + iconHTML('trash') + '</button>' +
    '</div></div>'
  ).join('');
  globalThis.SubHubSourceCards?.update(box, state.subs, { user: state.me.id });
  for (const sub of state.subs) {
    const feedback = sourceSyncFeedback.get(sub.id);
    if (feedback?.epoch === authEpoch) showSourceFeedback(sub.id, feedback.kind, feedback.message);
  }
  globalThis.SubHubSourceSyncStatus?.update(state.subs);
  globalThis.SubHubPanelOnboarding?.update();
}

const sourceSyncFeedback = new Map();
globalThis.SubHubSourceFeedback = Object.freeze({ clear: () => sourceSyncFeedback.clear() });
function formatSyncResult(data) {
  return [['新增', data?.added], ['移除', data?.removed], ['跳过', data?.skipped], ['更名', data?.renamed]]
    .map(([label, value]) => label + ' ' + (importCount(value) === null ? '未提供' : String(value))).join(' · ');
}

function showSourceFeedback(id, kind, message) {
  sourceSyncFeedback.set(id, { epoch: authEpoch, kind, message });
  if (sourceSyncFeedback.size > 100) sourceSyncFeedback.delete(sourceSyncFeedback.keys().next().value);
  const card = Array.from($$('#subSourceList .sub-source')).find(row => row.dataset.id === id);
  const feedback = card?.querySelector('[data-source-feedback]');
  if (!feedback) return;
  feedback.hidden = false; feedback.dataset.kind = kind; feedback.textContent = message;
  card.setAttribute('aria-busy', kind === 'pending' ? 'true' : 'false');
}

$('#subSourceList').addEventListener('click', async e => {
  const btn = e.target.closest('[data-editsub],[data-sync],[data-delsub]');
  if (!btn || btn.disabled || subActionBusy?.epoch === authEpoch || !isAdmin()) return;
  if (btn.hasAttribute('data-sync') && !requireRemoteHttp()) return;
  const sub = state.subs.find(x => x.id === (btn.dataset.editsub || btn.dataset.sync || btn.dataset.delsub));
  if (!sub) return;
  const owner = { epoch: authEpoch };
  subActionBusy = owner;
  const current = () => subActionBusy === owner && owner.epoch === authEpoch && isAdmin();
  if (subPendingRequest === subLoadRequest) deferredSubRefreshEpoch = authEpoch;
  subLoadRequest++;
  const buttons = $$('#subSourceList button, #btnRefreshSubs').filter(button => !button.disabled);
  buttons.forEach(button => { button.disabled = true; });
  let changed = false;
  let busy = false;
  try {
    if (btn.hasAttribute('data-editsub')) {
      const name = await promptModal('编辑订阅源（1/2）', '订阅源名称：', '名称', sub.name);
      if (!current() || name === null) return;
      const url = await promptModal('编辑订阅源（2/2）', '订阅链接：', 'https://...', sub.url);
      if (!current() || url === null) return;
      await post('/api/subs/update', { id: sub.id, name: name, url: url });
      if (!current()) return;
      toast('订阅源已更新');
      changed = true;
    } else if (btn.hasAttribute('data-sync')) {
      btnBusy(btn, true, '同步中...');
      busy = true;
      showSourceFeedback(sub.id, 'pending', '正在同步此来源；仅表示本次请求进行中，请勿重复提交。');
      const d = await post('/api/subs/sync', { id: sub.id });
      if (!current()) return;
      const result = formatSyncResult(d);
      const reasons = Array.isArray(d.errors) ? d.errors.filter(reason => typeof reason === 'string' && reason.trim()).slice(0, 50) : [];
      showSourceFeedback(sub.id, 'success', '同步结果：' + result + (reasons.length ? '。跳过原因：' + reasons.join('；') + '。可修正来源内容后重试。' : ''));
      toast('同步完成：' + result, 'ok', 5000);
      changed = true;
      loadNodes(true); loadCountries(); refreshPreview();
    } else {
      const yes = await confirmModal('删除订阅源', '删除「' + sub.name + '」的订阅源记录？已导入的节点会保留。', '删除');
      if (!current() || !yes) return;
      btnBusy(btn, true);
      busy = true;
      await post('/api/subs/delete', { id: sub.id });
      if (!current()) return;
      toast('订阅源已删除');
      changed = true;
    }
  } catch (err) {
    if (current()) {
      if (btn.hasAttribute('data-sync')) showSourceFeedback(sub.id, 'error', '未能确认本次同步结果：' + (err?.message || '请求失败') + '。来源记录已保留；先刷新来源与节点核对，再重试。');
      toast(err.message, 'err', 5200);
    }
  }
  finally {
    if (current()) {
      if (busy) btnBusy(btn, false);
      buttons.forEach(button => { button.disabled = false; });
      subActionBusy = null;
      const refreshButton = $('#btnRefreshSubs');
      if (!buttonFeedback(refreshButton).busy) btnBusy(refreshButton, false);
      applyRemoteHttpPolicy();
      if (changed) { loadSubs(true); refreshSummary(false, false); }
      else refreshSubsAfterAction();
    }
  }
});


/* ---------------- 订阅生成 ---------------- */
const EXPORT_FORMATS = {
  clash: {
    label: 'Clash / Mihomo',
    download: '/api/export/yaml?download=1',
    downloadLabel: '下载 Clash 配置',
    note: 'Clash / Mihomo 完整配置，按订阅来源或导入批次分组，保留自定义分组和自动测速组。',
  },
  singbox: {
    label: 'sing-box',
    download: '/api/export/singbox?download=1',
    downloadLabel: '下载 sing-box 配置',
    note: 'sing-box 完整配置，按订阅来源或导入批次分组；保留自定义分组和可转换的节点。',
  },
  base64: {
    label: 'Base64',
    download: '/api/export/links?format=base64&download=1',
    downloadLabel: '下载 Base64 节点列表',
    note: '适用于 v2rayN、Shadowrocket 等客户端的节点订阅；Base64 不包含客户端分组。',
  },
};

function subscriptionUrl(token, origin = location.origin, download = false) {
  const target = state.exportTarget || 'clash';
  return origin + '/sub/' + encodeURIComponent(token) + '?target=' + encodeURIComponent(target) + (download ? '&download=1' : '');
}

function updateExportControls() {
  const target = state.exportTarget || 'clash';
  const format = EXPORT_FORMATS[target];
  $('#exportTarget').value = target;
  $('#exportFormatNote').textContent = format.note;
  $('#btnDownloadYaml').href = format.download;
  $('#btnDownloadYaml').innerHTML = iconHTML('download') + esc(format.downloadLabel);
  $('#groupPreviewFormat').textContent = target === 'base64' ? '不含分组' : format.label;
  $('#clashDnsRow').hidden = target !== 'clash';
  $('#exportGroupDetails').hidden = target === 'base64';
}

let previewRequest = 0;
async function refreshPreview() {
  const requestId = ++previewRequest;
  const epoch = authEpoch;
  const target = state.exportTarget || 'clash';
  const current = () => requestId === previewRequest && epoch === authEpoch &&
    state.me.authenticated && target === (state.exportTarget || 'clash');
  for (const id of ['pkgNodes', 'pkgGroups', 'pkgSingboxSkipped', 'pkgLinksSkipped']) $('#' + id).textContent = '—';
  $('#groupPreview').innerHTML = '<div class="empty-mini">加载中…</div>';
  try {
    const d = await api('/api/preview' + (target === 'clash' ? '' : '?target=' + target));
    if (!current()) return;
    let label = d.info.proxy_count + ' 个' +
      (target === 'base64' ? '' : '（' + d.info.countries.length + ' 个节点组）');
    const total = state.summary ? state.summary.total : d.info.proxy_count;
    const excluded = d.info.excluded_count ?? Math.max(0, total - d.info.proxy_count);
    if (excluded > 0) label += ' · 已排除 ' + excluded + ' 个';
    $('#pkgNodes').textContent = label;
    $('#pkgGroups').textContent = d.info.group_count + ' 个';
    $('#pkgSingboxSkipped').textContent = d.info.singbox_skipped === null ? '暂不可用' : (d.info.singbox_skipped || 0) + ' 个';
    $('#pkgLinksSkipped').textContent = (d.info.links_skipped || 0) + ' 个';
    const box = $('#groupPreview');
    box.innerHTML = d.groups.map(g =>
      '<div class="gp-row"><span class="gp-type t-' + esc(g.type) + '">' + esc(g.type) + '</span>' +
      '<span>' + esc(g.name) + '</span>' +
      '<span class="gp-count">' + g.count + ' 项</span></div>'
    ).join('') || '<div class="empty-mini">' +
      (target === 'base64' ? 'Base64 节点列表不包含客户端分组' : '暂无节点，导入后即可生成') + '</div>';
  } catch (e) {
    if (!current()) return;
    for (const id of ['pkgNodes', 'pkgGroups', 'pkgSingboxSkipped', 'pkgLinksSkipped']) $('#' + id).textContent = '—';
    $('#groupPreview').innerHTML = '<div class="empty-mini" role="alert">预览加载失败：' +
      esc(e.message || '请求失败') + '。请点击「刷新预览」重试。</div>';
  }
}

$('#btnRefreshPreview').addEventListener('click', refreshPreview);
$('#exportTarget').addEventListener('change', e => {
  state.exportTarget = Object.hasOwn(EXPORT_FORMATS, e.target.value) ? e.target.value : 'clash';
  updateExportControls();
  renderTokens();
  return refreshPreview();
});
updateExportControls();

$('#btnCopyLinks').addEventListener('click', async e => {
  const btn = e.currentTarget;
  if (btn.disabled || !isAdmin()) return;
  const epoch = authEpoch;
  const current = () => epoch === authEpoch && isAdmin();
  btnBusy(btn, true, '生成中…');
  try {
    const r = await fetch('/api/export/links?format=links',
      { signal: AbortSignal.timeout(30000) });
    if (!current()) return;
    if (r.status === 401) { showAuthMask(); throw new Error('需要登录'); }
    if (!r.ok) throw new Error('请求失败 (' + r.status + ')');
    const text = await r.text();
    if (!current()) return;
    if (!text.trim()) { toast('没有可导出的节点', 'warn'); return; }
    await copyText(text);
  } catch (err) { if (current()) toast(err.message, 'err'); }
  finally { if (current()) btnBusy(btn, false); }
});

$('#optExcludeDead').addEventListener('change', event => {
  const input = event.target;
  return saveInlineSetting('exclude_dead_in_sub', input.checked, input, checked => {
    toast(checked ? '打包时将排除失效节点' : '打包时包含全部节点');
    refreshPreview();
  }, refreshPreview);
});

$('#optClashDns').addEventListener('change', event => {
  const input = event.target;
  return saveInlineSetting('clash_dns', input.checked, input, checked => {
    toast(checked ? '生成的配置将附带 DNS（fake-ip）设置' : '生成的配置不再附带 DNS 设置');
    refreshPreview();
  }, refreshPreview);
});

$('#btnSaveClash').addEventListener('click', async () => {
  if (!requireRemoteHttp() || globalThis.SubHubSettingsBrowser?.restoring() || settingWriteState('clash_sync_min').pending) return;
  const epoch = authEpoch;
  const owner = beginSettingWrite('clash_sync_min');
  try {
    const payload = { clash_api_url: $('#clashApiUrl').value.trim() };
    const secret = $('#clashApiSecret').value.trim();
    if (secret) payload.clash_api_secret = secret;
    payload.clash_sync_min = parseInt($('#clashSyncMin').value, 10);
    const previous = state.settings;
    const saved = await post('/api/settings', payload);
    if (epoch !== authEpoch || !isAdmin()) return;
    const keys = ['clash_api_url', 'clash_sync_min'];
    if (secret) keys.push('clash_secret_set');
    applySettings(keys, saved.settings, previous, 'Clash 配置已保存');
    globalThis.SubHubSettingsBrowser?.savedClash(payload);
    toast('✅ Clash API 配置已保存');
    loadSettings();
  } catch (e) { if (epoch === authEpoch && isAdmin()) toast(e.message, 'err'); }
  finally { finishSettingWrite(owner); }
});

$('#btnSyncClash').addEventListener('click', async () => {
  const btn = $('#btnSyncClash');
  if (btn.disabled || !requireRemoteHttp()) return;
  const epoch = authEpoch;
  const current = () => epoch === authEpoch && isAdmin();
  btnBusy(btn, true, '同步中…');
  try {
    const d = await post('/api/clash/sync', {});
    if (!current() || !remoteHttpAvailable()) return;
    $('#clashSyncResult').textContent = '匹配 ' + d.matched + ' · 失效 ' + d.failed + ' · 未匹配 ' + d.unmatched;
    toast('已同步 Clash 真实延迟：匹配 ' + d.matched + ' 个节点');
    if (state.page === 'nodes') loadNodes(false);
  } catch (e) {
    if (!current()) return;
    $('#clashSyncResult').textContent = '';
    toast('' + e.message, 'err', 5200);
  } finally {
    if (current()) btnBusy(btn, false);
  }
});

$('#optAutoBackup').addEventListener('change', async e => {
  const input = e.target;
  await saveInlineSetting('auto_backup', input.checked, input, value => {
    toast(value ? '已开启每日自动备份' : '已关闭每日自动备份');
  });
});


/* ---------------- 自动备份管理 ---------------- */
let backupRequest = 0;
async function openBackupManager() {
  const mask = $('#backupMask');
  const request = ++backupRequest, epoch = authEpoch;
  const current = () => request === backupRequest && epoch === authEpoch && isAdmin();
  const origin = document.activeElement;
  try {
    const d = await api('/api/backups');
    if (!current()) return;
    const box = $('#backupList');
    if (!d.backups.length) {
      box.innerHTML = '<div class="empty-mini">还没有自动备份文件，等每日任务生成或先手动导出一份</div>';
    } else {
      box.innerHTML = d.backups.map(b =>
        '<div class="pv-row"><span class="pv-name mono">' + esc(b.name) + '</span>' +
        '<span class="pv-addr">' + fmtBytes(b.size) + ' · ' + esc(b.mtime) + '</span>' +
        '<span class="pv-tag"><a class="link-btn" href="/api/backups/download?name=' + encodeURIComponent(b.name) + '">下载</a>' +
        ' · <button class="link-btn link-btn-danger" data-delbackup="' + esc(b.name) + '">删除</button></span></div>'
      ).join('') + (d.nextBefore ? '<div class=empty-mini>仅显示最近 ' + d.backups.length + ' 个，共 ' + d.retained + ' 个备份</div>' : '');
    }
    mask.hidden = false;
    openDialogFocus(mask, $('#backupClose'), origin, closeBackupManager);
  } catch (e) { if (current()) toast(e.message, 'err'); }
}

function closeBackupManager() {
  backupRequest++;
  closeDialogFocus($('#backupMask'));
}

$('#btnManageBackups').addEventListener('click', openBackupManager);
$('#backupClose').addEventListener('click', closeBackupManager);
$('#backupMask').addEventListener('click', e => { if (e.target === $('#backupMask')) closeBackupManager(); });
$('#backupList').addEventListener('click', async e => {
  const del = e.target.closest('[data-delbackup]');
  if (!del || del.disabled || !isAdmin()) return;
  const request = backupRequest, epoch = authEpoch;
  const current = () => request === backupRequest && epoch === authEpoch && isAdmin();
  const name = del.dataset.delbackup;
  const yes = await confirmModal('删除备份', '确定删除备份文件「' + name + '」吗？', '删除');
  if (!yes || !current()) return;
  btnBusy(del, true, '删除中...');
  try {
    await post('/api/backups/delete', { name: name });
    if (!current()) return;
    toast('备份已删除');
    openBackupManager();
  } catch (err) { if (current()) toast(err.message, 'err'); }
  finally { btnBusy(del, false); }
});

$('#setAutoSync').addEventListener('change', async e => {
  const input = e.target;
  const previous = Number((state.settings || {}).auto_sync_min) || 0;
  if (!requireRemoteHttp()) { input.value = String(previous); return; }
  const value = parseInt(input.value, 10);
  await saveInlineSetting('auto_sync_min', value, input, saved => {
    toast(saved > 0 ? ('订阅每 ' + saved + ' 分钟到期后排队增量同步') : '已关闭订阅自动同步');
    loadSubs();
  });
});

let tokenLoadRequest = 0;
async function loadTokens() {
  if (!isAdmin()) return;
  const requestId = ++tokenLoadRequest;
  const epoch = authEpoch;
  const current = () => requestId === tokenLoadRequest && epoch === authEpoch && isAdmin();
  try {
    const d = await api('/api/tokens');
    if (!current()) return;
    state.tokens = d.tokens;
    renderTokens();
  } catch (error) { if (current()) toast('密钥列表加载失败：' + error.message, 'err'); }
}

function renderTokens() {
  const box = $('#tokenList');
  globalThis.SubHubSignedLinks?.update();
  if (!state.tokens.length) {
    box.innerHTML = '<div class="empty-mini">还没有密钥，点击上方「生成新密钥」创建第一条订阅链接</div>';
    globalThis.SubHubSubLinksUX?.update(state.tokens);
    return;
  }
  const lanIp = state.summary && state.summary.lan_ip;
  const isLocal = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
  box.innerHTML = state.tokens.map(t => {
    const url = subscriptionUrl(t.token);
    const lanUrl = (lanIp && isLocal) ? subscriptionUrl(t.token, 'http://' + lanIp + (location.port ? ':' + location.port : '')) : null;
    return '<div class="token-card" data-id="' + esc(t.id) + '">' +
      '<div class="token-head">' +
      '<span class="token-remark">' + iconHTML('key') + ' ' + esc(t.remark) + '</span>' +
      '<span class="token-key">' + esc(t.token.slice(0, 11)) + '…</span>' +
      '<span class="token-meta">' + esc(t.created) + ' 创建 · 被访问 ' + (t.hits || 0) + ' 次' + (t.last_hit ? ' · 最近 ' + esc(t.last_hit) : '') + '</span>' +
      '<div class="token-actions">' +
      '<button class="btn btn-ghost btn-sm" data-copyurl="' + esc(t.id) + '">' + iconHTML('copy') + '复制订阅</button>' +
      '<button class="btn btn-danger-ghost btn-sm" data-deltoken="' + esc(t.id) + '">删除</button>' +
      '</div></div>' +
      '<div class="token-url-row"><span class="token-url" title="' + esc(url) + '">' + esc(url) + '</span>' +
      '<a class="btn btn-ghost btn-sm" href="' + esc(subscriptionUrl(t.token, location.origin, true)) + '" target="_blank">' + iconHTML('download') + '试下载</a></div>' +
      (lanUrl ? '<div class="token-url-row"><span class="token-url" title="' + esc(lanUrl) + '">' + iconHTML('phone') + ' 局域网导入：' + esc(lanUrl) + '</span>' +
      '<button class="btn btn-ghost btn-sm" data-copylan="' + esc(t.id) + '">复制</button></div>' : '') +
      '</div>';
  }).join('');
  globalThis.SubHubSubLinksUX?.update(state.tokens);
}

$('#btnCreateToken').addEventListener('click', async () => {
  const btn = $('#btnCreateToken');
  if (btn.disabled || !isAdmin()) return;
  const epoch = authEpoch;
  const current = () => epoch === authEpoch && isAdmin();
  const remark = $('#tokenRemark').value;
  btnBusy(btn, true, '生成中…');
  try {
    await post('/api/tokens/create', { remark: remark.trim() });
    if (!current()) return;
    if ($('#tokenRemark').value === remark) $('#tokenRemark').value = '';
    toast('新密钥已生成，订阅链接立即可用', 'ok');
    loadTokens(); refreshSummary();
  } catch (e) { if (current()) toast(e.message, 'err'); }
  finally { if (current()) btnBusy(btn, false); }
});

$('#tokenList').addEventListener('click', async e => {
  if (!isAdmin()) return;
  const cp = e.target.closest('[data-copyurl]');
  if (cp) {
    const t = state.tokens.find(x => x.id === cp.dataset.copyurl);
    if (t) copyText(subscriptionUrl(t.token), cp);
    return;
  }
  const lan = e.target.closest('[data-copylan]');
  if (lan) {
    const t = state.tokens.find(x => x.id === lan.dataset.copylan);
    const lanIp = state.summary && state.summary.lan_ip;
    if (t && lanIp) copyText(subscriptionUrl(t.token, 'http://' + lanIp + (location.port ? ':' + location.port : '')), lan);
    return;
  }
  const del = e.target.closest('[data-deltoken]');
  if (del && !del.disabled) {
    const epoch = authEpoch;
    const current = () => epoch === authEpoch && isAdmin();
    const id = del.dataset.deltoken;
    const t = state.tokens.find(x => x.id === id);
    const yes = await confirmModal('删除密钥', '删除后使用该密钥的订阅链接将立即失效（客户端更新会失败）。确定删除「' + (t ? t.remark : '') + '」吗？', '删除');
    if (!yes || !current()) return;
    btnBusy(del, true, '删除中...');
    try {
      await post('/api/tokens/delete', { id });
      if (!current()) return;
      toast('密钥已删除');
      loadTokens(); refreshSummary();
    } catch (err) { if (current()) toast(err.message, 'err'); }
    finally { if (current()) btnBusy(del, false); }
  }
});

/* ---------------- 设置 ---------------- */
let settingsLoadRequest = 0;
const settingWrites = new Map();
function settingWriteState(key) {
  let value = settingWrites.get(key);
  if (!value || value.epoch !== authEpoch) {
    value = { epoch: authEpoch, successVersion: 0, pending: 0 };
    settingWrites.set(key, value);
  }
  return value;
}
function beginSettingWrite(key) {
  const owner = settingWriteState(key);
  owner.pending++;
  return owner;
}
function finishSettingWrite(owner) {
  owner.pending--;
}
const inlineSettings = { exclude_dead_in_sub: ['#optExcludeDead', 'checked'],
  clash_dns: ['#optClashDns', 'checked'], auto_backup: ['#optAutoBackup', 'checked'],
  auto_sync_min: ['#setAutoSync', 'value'] };
function applySettings(keys, saved, previous = state.settings, label) {
  const owner = authEpoch;
  state.settings = { ...state.settings, ...Object.fromEntries(keys.map(key => [key, saved[key]])) };
  const record = () => globalThis.SubHubSettingsBrowser?.recordChange(keys, previous, saved, label, owner);
  if (globalThis.SubHubSettingsBrowser) record();
  else globalThis.SubHubPanelDeferredAssets?.loadAsset?.('settingsBrowser').then(record);
}
const inlineSettingQueues = new Map();
async function saveInlineSetting(key, value, input, onSuccess, onFailure) {
  if (!isAdmin()) return;
  const property = inlineSettings[key][1];
  const reset = () => { input[property] = property === 'checked' ? !!state.settings?.[key] : String(state.settings?.[key] || 0); };
  if (globalThis.SubHubSettingsBrowser?.restoring()) return reset();
  const epoch = authEpoch;
  const owner = beginSettingWrite(key);
  const request = owner.request = (owner.request || 0) + 1;
  const current = () => epoch === authEpoch && isAdmin();
  const latest = () => current() && request === owner.request;
  const previous = inlineSettingQueues.get(key);
  const operation = (previous?.epoch === epoch ? previous.done : Promise.resolve()).then(async () => {
    try {
      if (!current() || (key === 'auto_sync_min' && !remoteHttpAvailable())) return;
      const d = await post('/api/settings', { [key]: value });
      if (!current()) return;
      applySettings([key], d.settings);
      owner.successVersion++;
      if (latest()) {
        reset();
        onSuccess(d.settings[key]);
      }
    } catch (err) {
      if (!latest()) return;
      reset();
      onFailure?.();
      toast(err.message, 'err');
    } finally {
      finishSettingWrite(owner);
    }
  });
  inlineSettingQueues.set(key, { epoch, done: operation.catch(() => undefined) });
  await operation;
}
let scheduleBaseline = null;
let scheduleSave = null;
let scheduleDraft = null;
const scheduleFields = { check_interval_min: '#setInterval', check_timeout_s: '#setTimeout', auto_disable_n: '#setAutoDisable' };

function requireSchedule(settings) {
  if (!Object.keys(scheduleFields).every(key => Number.isSafeInteger(settings?.[key]) && settings[key] >= 0)
      || settings.check_timeout_s < 1) throw new Error('定时设置响应不完整，请重新读取。');
  return settings;
}
function scheduleChanges(previous) {
  const changes = {};
  for (const [key, selector] of Object.entries(scheduleFields)) {
    const value = $(selector).value;
    if (value !== '' && Number(value) !== previous[key]) changes[key] = Number(value);
  }
  return changes;
}
function setScheduleControls(disabled, message = '', retry = false) {
  for (const id of ['setInterval', 'setTimeout', 'setAutoDisable', 'btnSaveSettings']) $('#' + id).disabled = disabled;
  $('#scheduleLoadStatus').textContent = message;
  $('#btnRetrySchedule').hidden = !retry;
  globalThis.SubHubSettingsBrowser?.changes();
}
function resetScheduleForm() {
  scheduleBaseline = null;
  scheduleSave = null;
  scheduleDraft = null;
  btnBusy($('#btnSaveSettings'), false);
  setScheduleControls(true);
  for (const id of ['setInterval', 'setTimeout', 'setAutoDisable']) $('#' + id).value = '';
}
function finishScheduleFocus(selector) {
  if (state.page === 'settings' && document.activeElement === $('#scheduleTitle') && $(selector).getClientRects().length) {
    $(selector).focus();
  }
}
function fillSchedule(settings) {
  for (const [key, selector] of Object.entries(scheduleFields)) $(selector).value = String(settings[key]);
}
async function loadSettings(response) {
  if (!isAdmin()) return;
  const requestId = ++settingsLoadRequest;
  const epoch = authEpoch;
  const current = () => requestId === settingsLoadRequest && epoch === authEpoch && isAdmin();
  const successVersions = Object.fromEntries(Object.keys(inlineSettings).map(key => [key, settingWriteState(key).successVersion]));
  if (scheduleSave) {
    await scheduleSave.done;
    if (!current()) return;
  }
  if (scheduleBaseline?.epoch === epoch) scheduleDraft = scheduleChanges(scheduleBaseline.settings);
  scheduleBaseline = null;
  setScheduleControls(true, '正在读取定时设置…');
  try {
    const d = response || await api('/api/settings');
    if (!current()) return;
    requireSchedule(d.settings);
    const settings = { ...d.settings };
    for (const [key, [selector, property]] of Object.entries(inlineSettings)) {
      const owner = settingWriteState(key);
      const newerWriteSucceeded = owner.successVersion !== successVersions[key];
      if (newerWriteSucceeded) settings[key] = state.settings?.[key];
      if (!owner.pending && !newerWriteSucceeded) {
        $(selector)[property] = property === 'checked' ? !!settings[key] : String(settings[key] || 0);
      }
    }
    state.settings = settings;
    if (d.runtime) renderRuntime(d.runtime);
    fillSchedule({ ...d.settings, ...scheduleDraft });
    scheduleDraft = null;
    scheduleBaseline = { epoch, settings: d.settings };
    setScheduleControls(false);
    finishScheduleFocus('#setInterval');
    $('#panelStatusChip').textContent = d.settings.panel_protected ? '已开启保护' : '无保护模式';
    loadUsers();
    globalThis.SubHubAccountSecurity?.refresh();
    globalThis.SubHubSubscriptionAccess?.loadRequests();
    if (!globalThis.SubHubSettingsBrowser?.keepClash()) {
      $('#clashApiUrl').value = d.settings.clash_api_url || '';
      $('#clashApiSecret').value = '';
      $('#clashSyncMin').value = String(d.settings.clash_sync_min || 0);
    }
    const hasSecret = !!d.settings.clash_secret_set;
    $('#clashApiSecret').placeholder = hasSecret ? '已设置（留空保持不变）' : 'secret（没有可留空）';
    $('#clashLastSync').textContent = d.settings.last_clash_sync
      ? ('上次同步 ' + d.settings.last_clash_sync) : '尚未同步';
    updateClashChip();
    const subs = await api('/api/subs');
    if (!current()) return;
    $('#dbNodes').textContent = state.summary ? state.summary.total : '–';
    $('#dbSubs').textContent = subs.subs.length;
    $('#dbTokens').textContent = state.summary ? state.summary.tokens : '–';
  } catch (e) {
    if (!current()) return;
    if (scheduleBaseline?.epoch !== epoch) {
      setScheduleControls(true, '定时设置读取失败。', true);
      finishScheduleFocus('#btnRetrySchedule');
    }
    toast(e.message, 'err');
  }
}

function updateClashChip() {
  const st = state.settings || {};
  $('#clashStatusChip').textContent = remoteHttpAvailable()
    ? (st.clash_api_url ? ('已配置 ' + st.clash_api_url) : '未配置') : '远程调用已暂停';
}

$('#btnRetrySchedule').addEventListener('click', () => {
  if (!isAdmin() || state.page !== 'settings') return;
  $('#scheduleTitle').focus();
  loadSettings();
});
$('#btnSaveSettings').addEventListener('click', async () => {
  const btn = $('#btnSaveSettings');
  const epoch = authEpoch;
  if (!isAdmin() || state.page !== 'settings' || btn.disabled || scheduleBaseline?.epoch !== epoch || scheduleSave || globalThis.SubHubSettingsBrowser?.restoring()) return;
  const previous = scheduleBaseline.settings;
  const changes = scheduleChanges(previous);
  if (!Object.keys(changes).length) { toast('设置没有变化'); return; }
  const owner = {};
  let finish;
  owner.done = new Promise(resolve => { finish = resolve; });
  scheduleSave = owner;
  const current = () => scheduleSave === owner && authEpoch === epoch && isAdmin();
  setScheduleControls(true);
  try {
    if (changes.check_interval_min === 0) {
      const yes = await confirmModal('关闭定时测活',
        '关闭后节点存活状态将不再自动更新，需要手动点「立即测活」。确定关闭吗？', '关闭');
      if (!current()) return;
      if (!yes) { fillSchedule(previous); return; }
    }
    btnBusy(btn, true, '保存中…');
    const d = await post('/api/settings', changes);
    if (!current()) return;
    const saved = requireSchedule(d.settings);
    scheduleBaseline = { epoch, settings: saved };
    applySettings(Object.keys(changes), saved, previous);
    fillSchedule(saved);
    renderRuntime(d.runtime);
    toast('设置已保存，定时任务已按新配置运行');
    refreshSummary();
  } catch (e) {
    if (!current()) return;
    scheduleDraft = changes;
    scheduleBaseline = null;
    toast(e.message, 'err');
  } finally {
    if (current()) {
      scheduleSave = null;
      btnBusy(btn, false);
      const failed = scheduleBaseline?.epoch !== epoch;
      setScheduleControls(failed, failed ? '请重新读取以确认当前设置。' : '', failed);
    }
    finish();
  }
});

$('#btnWipe').addEventListener('click', clearAllNodes);

/* 备份恢复 */
let restoreRequest = null;
$('#restoreFile').addEventListener('change', async e => {
  const input = e.target;
  const file = input.files && input.files[0];
  if (!file || !isAdmin() || restoreRequest?.epoch === authEpoch) return;
  const maxSize = 32 * 1024 * 1024;
  if (file.size > maxSize) {
    toast('备份超过 32 MiB 限制，请选择较小的文件', 'err', 5200);
    input.value = '';
    return;
  }
  const owner = { epoch: authEpoch };
  restoreRequest = owner;
  const current = () => restoreRequest === owner && owner.epoch === authEpoch && isAdmin();
  let restored = false;
  try {
    const yes = await confirmModal('恢复备份',
      '将用「' + file.name + '」中的数据覆盖当前节点/密钥/订阅源/设置。确定继续吗？', '恢复');
    if (!current() || !yes) return;
    const d = await api('/api/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: file,
    });
    if (!current()) return;
    toast('已恢复 ' + d.restored_nodes + ' 个节点' + (d.skipped_bad ? '，跳过 ' + d.skipped_bad + ' 个重复或无效节点' : '') + '，页面即将刷新');
    if (d.warnings && d.warnings.length) toast(d.warnings.join('；'), 'warn', 8000);
    restored = true;
    setTimeout(() => { if (current()) location.reload(); }, 1200);
  } catch (err) { if (current()) toast('' + err.message, 'err', 5200); }
  finally {
    if (current()) {
      input.value = '';
      if (!restored) restoreRequest = null;
    }
  }
});


/* ---------------- 全局轮询 ---------------- */
function applyTheme() {
  if (globalThis.SubHubPanelPreferences) {
    globalThis.SubHubPanelPreferences.applyTheme();
    return;
  }
  const t = localStorage.getItem('subhub_theme') || 'dark';
  document.body.classList.toggle('light', t === 'light');
  for (const button of $$('#btnTheme, #btnAuthTheme')) {
    button.innerHTML = iconHTML(t === 'light' ? 'sun' : 'moon');
  }
}

for (const button of $$('#btnTheme, #btnAuthTheme')) {
  button.addEventListener('click', () => {
    if (globalThis.SubHubPanelPreferences) {
      globalThis.SubHubPanelPreferences.toggleTheme();
      return;
    }
    const cur = localStorage.getItem('subhub_theme') || 'dark';
    localStorage.setItem('subhub_theme', cur === 'light' ? 'dark' : 'light');
    applyTheme();
  });
}

/* 数字键 1-5 快速切换页面（登录框或任一弹窗打开时不响应） */
document.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
  if (e.target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
  if (e.key.toLowerCase() === 'l' && (e.ctrlKey || e.metaKey)) {
    if (!e.repeat && !e.altKey && !e.shiftKey && isAdmin() && !dialogFocusStack.length) {
      e.preventDefault();
      globalThis.SubHubPanelPreferences?.cycleLayout();
    }
    return;
  }
  if (e.ctrlKey || e.altKey || e.metaKey || globalThis.SubHubKeyboardShortcuts?.isOpen() || globalThis.SubHubCommandPalette?.isOpen()) return;
  const admin = typeof isAdmin === 'function' ? isAdmin() : true;
  const map = admin
    ? { '1': 'dashboard', '2': 'nodes', '3': 'import', '4': 'sub', '5': 'settings' }
    : { '1': 'my-subscription', '2': 'my-home', '3': 'my-nodes', '4': 'my-tools', '5': 'my-account' };
  if (!map[e.key] || !$('#authMask').hidden) return;
  if (typeof isAdmin === 'function' && !isAdmin() && ADMIN_PAGES.has(map[e.key])) return;
  for (const id of ['modalMask', 'detailMask', 'previewMask', 'backupMask', 'selfSecurityMask']) {
    const m = $('#' + id);
    if (m && !m.hidden) return;
  }
  goto(map[e.key]);
});

/* Escape only closes the top dialog, including dialogs opened by late requests. */
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat) return;
  const top = dialogFocusStack[dialogFocusStack.length - 1];
  if (top && !top.mask.hidden) { e.preventDefault(); top.close(); }
});

setInterval(() => {
  if (document.hidden || !$('#authMask').hidden || checkPolling) return;
  if (!isAdmin()) {
    if (state.page === 'my-subscription') window.SubHubSubscriptionAccess?.loadMine();
    else window.SubHubUserWorkspace?.refresh?.(state.page);
    return;
  }
  refreshSummary();
}, 60000);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(checkPollTimer);
    checkPollTimer = null;
    return;
  }
  if (!$('#authMask').hidden) return;
  if (!isAdmin()) {
    if (state.page === 'my-subscription') window.SubHubSubscriptionAccess?.loadMine();
    else window.SubHubUserWorkspace?.refresh?.(state.page);
    return;
  }
  if (checkPolling) {
    if (!checkPollBusy) {
      clearTimeout(checkPollTimer);
      checkPollTimer = setTimeout(pollChecks, 0);
    }
  } else if (Date.now() - summaryFetchedAt >= 60000) refreshSummary();
});


function isAdmin() { return state.me.authenticated && globalThis.SubHubSessionBoundary?.check() !== false && state.me.role === 'admin'; }

async function loadMe() {
  const epoch = authEpoch;
  if (!globalThis.SubHubSessionBoundary && await globalThis.SubHubPanelDeferredAssets?.loadAsset?.('panelSession') !== true) {
    globalThis.SubHubAuth?.failed(new Error('会话检查未完成'));
    return false;
  }
  if (epoch !== authEpoch) return false;
  const data = await api('/api/me').catch(error => epoch === authEpoch && globalThis.SubHubAuth?.failed(error));
  if (epoch !== authEpoch || !data) return false;
  if (!data.authenticated) {
    showAuthMask(!!data.setup_required);
    return false;
  }
  if (await globalThis.SubHubAuth?.ready?.() !== true || epoch !== authEpoch) return false;
  state.me = { id: typeof data.id === 'string' ? data.id : '', authenticated: true, username: data.username || '',
    role: data.role || 'user', protected: !!data.protected };
  applyRole();
  return true;
}

function applyRole() {
  const admin = isAdmin();
  globalThis.SubHubPanelAccessibility?.update();
  globalThis.SubHubPanelThemeEditor?.update();
  globalThis.SubHubPanelPwa?.update();
  globalThis.SubHubPanelDataWizard?.update();
  globalThis.SubHubHealthTrends?.sync();
  globalThis.SubHubCommandPalette?.sync();
  globalThis.SubHubPanelObservations?.sync();
  globalThis.SubHubSignedLinks?.sync();
  globalThis.SubHubHealthAlertRules?.sync();
  globalThis.SubHubSubscriptionTools?.sync();
  globalThis.SubHubNodeSavedViews?.sync();
  window.SubHubUserWorkspace?.sync?.();
  if (!admin) {
    globalThis.SubHubNodeBatch?.clearUndo();
    globalThis.SubHubImportTemplates?.clear();
    globalThis.SubHubSettingsBrowser?.clear();
    globalThis.SubHubSourceCards?.clear?.();
    globalThis.SubHubPanelSubTemplates?.clear();
    globalThis.SubHubPanelPerformanceBudget?.clear();
    globalThis.SubHubHealthAnalytics?.clear();
    globalThis.SubHubPanelRegions?.clear();
    globalThis.SubHubPanelWeeklyReport?.clear();
    globalThis.SubHubPanelDataWizard?.clear();
    globalThis.SubHubPanelHealthCalendar?.clear();
    globalThis.SubHubPanelSubscriptionTraffic?.clear();
    globalThis.SubHubPanelSettingsBackup?.clear();
    globalThis.SubHubNodeFavorites?.clear();
    globalThis.SubHubPanelSyncTimeline?.clear();
    globalThis.SubHubPanelChartPng?.clear();
    globalThis.SubHubPanelLayout?.clear();
    globalThis.SubHubPanelKeyboardMacros?.clear();
    globalThis.SubHubPanelBatchSpeed?.clear();
    globalThis.SubHubPanelShareCard?.clear();
    globalThis.SubHubPanelSharePageV2?.clear();
    globalThis.SubHubPanelDashboardV2?.clear();
    globalThis.SubHubNodeCompareV2?.clear();
    globalThis.SubHubPanelShortcutsV2?.clear();
    globalThis.SubHubPanelNodeMap?.clear();
    globalThis.SubHubPanelSubHealth?.clear();
    globalThis.SubHubPanelNodeTags?.clear();
    globalThis.SubHubNodeBatchEdit?.clear();
    globalThis.SubHubPanelPwa?.clear();
    globalThis.SubHubPanelSubCalendar?.clear();
    globalThis.SubHubPanelBatchExport?.clear();
    globalThis.SubHubPanelThemeEditor?.clear();
    globalThis.SubHubAccountSecurity?.clear();
    globalThis.SubHubNodeDetail?.clear($('#nodeDetailMount'));
    globalThis.SubHubSubLinksUX?.clear();
    globalThis.SubHubPanelOffline?.clear();
    globalThis.SubHubHealthTrends?.clear();
    globalThis.SubHubCommandPalette?.clear();
    globalThis.SubHubNodeCompare?.clear();
    globalThis.SubHubPanelObservations?.clear();
    globalThis.SubHubSignedLinks?.clear();
    globalThis.SubHubHealthAlertRules?.clear();
  }
  document.body.classList.toggle('role-user', !admin);
  const chip = $('#topUserChip');
  if (state.me.authenticated && state.me.username) {
    chip.hidden = false;
    $('#topUserName').textContent = state.me.username +
      (admin ? ' · 管理员' : ' · 普通用户');
    $('#topUserName').title = $('#topUserName').textContent;
  } else {
    chip.hidden = true;
    $('#topUserName').title = '';
  }
  if (state.me.authenticated) globalThis.SubHubPanelAccountSwitch?.mount(chip);
  if (admin) {
    globalThis.SubHubPanelLayout?.mount($('#panelLayoutMount'));
    globalThis.SubHubPanelKeyboardMacros?.mount($('#panelKeyboardMacrosMount'));
    globalThis.SubHubPanelSubTemplates?.update();
    globalThis.SubHubPanelPerformanceBudget?.update();
    globalThis.SubHubPanelChartPng?.update();
    globalThis.SubHubPanelSyncTimeline?.update();
    if (!$('#panelSettingsBackupLoad')) globalThis.SubHubPanelSettingsBackup?.mount($('#panelSettingsBackupMount'));
    globalThis.SubHubPanelDashboardV2?.update();
    globalThis.SubHubPanelSharePageV2?.update();
    globalThis.SubHubNodeCompareV2?.update();
    globalThis.SubHubPanelShortcutsV2?.update();
  }
  $$('.role-admin-only').forEach(el => { el.hidden = !admin; });
  $$('.role-user-only').forEach(el => { el.hidden = admin || !state.me.authenticated; });
  $('#topStatus').hidden = !admin;
  if (!admin && ADMIN_PAGES.has(state.page)) goto(pageFromLocation(), { push: false });
  renderNodes();
  applyRemoteHttpPolicy();
}

$('#topLogout').addEventListener('click', async () => {
  if ($('#authGo').disabled) return;
  stopCheckPolling();
  showAuthMask();
  const logoutEpoch = authEpoch;
  btnBusy($('#authGo'), true, '正在退出…');
  try {
    await post('/api/logout', {});
    if (logoutEpoch === authEpoch && !state.me.authenticated) location.reload();
  } catch {
    if (logoutEpoch !== authEpoch || state.me.authenticated) return;
    btnBusy($('#authGo'), false);
    $('#authNotice').hidden = false;
    $('#authNotice').textContent = '退出请求未完成；确认网络后可重新登录。';
  }
});

let userLoadRequest = 0;
async function loadUsers() {
  if (!isAdmin()) return;
  const requestId = ++userLoadRequest;
  const epoch = authEpoch;
  const current = () => requestId === userLoadRequest && epoch === authEpoch && isAdmin();
  try {
    const d = await api('/api/users');
    if (!current()) return;
    state.users = d.users;
    const box = $('#userList');
    if (!state.users.length) {
      box.innerHTML = '<div class="empty-mini">尚未创建用户</div>';
      return;
    }
    box.innerHTML = state.users.map(u =>
      '<div class="kv"><span class="kv-k">' +
      iconHTML(u.role === 'admin' ? 'shield' : 'user') + ' ' + esc(u.username) + '</span>' +
      '<span class="kv-v">' + (u.role === 'admin' ? '管理员' : '普通用户') +
      ' · <button class="link-btn" data-resetpwd="' + esc(u.id) + '">重置密码</button>' +
      ' · <button class="link-btn link-btn-danger" data-deluser="' + esc(u.id) + '">删除</button>' +
      '</span></div>'
    ).join('');
  } catch (error) { if (current()) toast('用户列表加载失败：' + error.message, 'err'); }
}

$('#btnCreateUser').addEventListener('click', async () => {
  const btn = $('#btnCreateUser');
  if (btn.disabled || !isAdmin()) return;
  const epoch = authEpoch;
  const current = () => epoch === authEpoch && isAdmin();
  const inputUsername = $('#newUsername').value;
  const username = inputUsername.trim();
  const password = $('#newUserPwd').value;
  const role = $('#newUserRole').value;
  if (!username || !password) { toast('请填写用户名与密码', 'warn'); return; }
  btnBusy(btn, true, '创建中…');
  try {
    await post('/api/users/create', { username: username, password: password, role: role });
    if (!current()) return;
    toast('用户 ' + username + ' 已创建（' + (role === 'admin' ? '管理员' : '普通用户') + '）');
    if ($('#newUsername').value === inputUsername && $('#newUserPwd').value === password && $('#newUserRole').value === role) {
      $('#newUsername').value = ''; $('#newUserPwd').value = '';
    }
    loadUsers(); loadSettings();
  } catch (e) { if (current()) toast(e.message, 'err'); }
  finally { if (current()) btnBusy(btn, false); }
});

$('#userList').addEventListener('click', async e => {
  if (!isAdmin()) return;
  const epoch = authEpoch;
  const current = () => epoch === authEpoch && isAdmin();
  const reset = e.target.closest('[data-resetpwd]');
  if (reset && !reset.disabled) {
    const id = reset.dataset.resetpwd;
    const pw = await promptModal('重置密码', '为该用户设置新密码（至少 12 位）：', '新密码', '', { type: 'password' });
    if (!pw || !current()) return;
    btnBusy(reset, true, '重置中...');
    try {
      await post('/api/users/password', { id, password: pw });
      if (!current()) return;
      toast('密码已重置');
      loadUsers();
    } catch (err) { if (current()) toast(err.message, 'err'); }
    finally { if (current()) btnBusy(reset, false); }
    return;
  }
  const del = e.target.closest('[data-deluser]');
  if (del && !del.disabled) {
    const id = del.dataset.deluser;
    const u = state.users.find(x => x.id === id);
    const yes = await confirmModal('删除用户',
      '确定删除用户「' + (u ? u.username : id) + '」吗？', '删除');
    if (!yes || !current()) return;
    btnBusy(del, true, '删除中...');
    try {
      await post('/api/users/delete', { id });
      if (!current()) return;
      toast('用户已删除');
      loadUsers(); loadSettings();
    } catch (err) { if (current()) toast(err.message, 'err'); }
    finally { if (current()) btnBusy(del, false); }
  }
});


/* ---------------- 启动 ---------------- */
async function init() {
  const epoch = authEpoch;
  applyTheme();
  $$('[data-flag]').forEach(el => {
    if (!el.querySelector('.flag')) el.insertAdjacentHTML('afterbegin', flagSVG(el.dataset.flag));
  });
  if (!await loadMe() || epoch !== authEpoch) return;
  goto(pageFromLocation(), { push: false });
  if (!isAdmin()) return;
  await loadCountries();
  if (epoch !== authEpoch) return;
  const summarized = await refreshSummary();
  if (epoch !== authEpoch) return;
  if (!summarized && !subsLoaded && subPendingRequest !== subLoadRequest) loadSubs();
  loadNodes(true);
  if (state.me.role === 'admin') loadTokens();
  refreshPreview();
  if (state.me.role === 'admin') loadSettings();
}

window.SubHubSubscriptionAccess?.bind({
  $, api, post, esc, iconHTML, toast, copyText, promptModal, confirmModal, downloadFile: async (...args) => {
    const loaded = await globalThis.SubHubPanelDeferredAssets?.loadAsset('personalDownload');
    return loaded ? globalThis.SubHubPersonalDownload?.download(args[0], args[1], { ...args[2], onAuth: showAuthMask }) : false;
  },
  getSession: () => ({ epoch: authEpoch, authenticated: state.me.authenticated, admin: isAdmin() }),
});
globalThis.SubHubAccountSecurity?.bind({
  api, post, isAdmin, epoch: () => authEpoch, confirmModal,
  shouldShow: () => ['all', 'access'].includes($('#settingsFilter [aria-pressed="true"]')?.dataset.category),
});
globalThis.SubHubSelfSecurity?.bind({
  post, epoch: () => authEpoch, authenticated: () => state.me.authenticated,
  openDialogFocus, closeDialogFocus, confirmModal,
  signedOut: () => showAuthMask(),
});
globalThis.SubHubPanelPreferences?.bind({ iconHTML, copyText });
globalThis.SubHubPanelPreferences?.mount($('#panelPreferencesMount'));
globalThis.SubHubKeyboardShortcuts?.bind({ getSession: () => ({ admin: isAdmin(), epoch: authEpoch }), isNodePage: () => state.page === 'nodes',
  onChange: () => globalThis.SubHubPanelShortcutsV2?.syncPreferences(), openDialogFocus, closeDialogFocus });
globalThis.SubHubKeyboardShortcuts?.mount($('#page-nodes .page-head-actions'));
globalThis.SubHubKeyboardShortcuts?.mountSettings?.($('#panelShortcutSettingsMount'));
globalThis.SubHubPanelAccountSwitch?.bind({
  authorized: () => state.me.authenticated === true,
  epoch: () => authEpoch,
  getAccount: () => state.me,
  onSwitch: () => { $('#authUsername').value = ''; $('#topLogout').click(); return true; },
});
globalThis.SubHubPanelLayout?.bind({ authorized: isAdmin, epoch: () => authEpoch, getUser: () => state.me.id });
globalThis.SubHubPanelKeyboardMacros?.bind({ authorized: isAdmin, epoch: () => authEpoch, runAction: action => {
  const pages = { overview: 'dashboard', nodes: 'nodes', search: 'nodes', subscriptions: 'sub', settings: 'settings' };
  if (!isAdmin() || !Object.hasOwn(pages, action)) return;
  goto(pages[action]);
  if (action === 'search') $('#nodeSearch').focus();
}});
globalThis.SubHubPanelOnboarding?.bind({
  authorized: isAdmin,
  epoch: () => authEpoch,
  goto: page => goto(page),
  onAction: action => {
    if (!isAdmin()) return;
    if (action === 'refresh') { refreshSummary(); loadNodes(true); }
    else if (action === 'resetFilters') { setNodeFilters({ q: '', status: '', country: '' }); goto('nodes'); }
    else if (action === 'wizard') {
      goto('settings'); setSettingsCategory('data');
      globalThis.SubHubPanelDeferredAssets?.ensure('dataWizard');
    }
  },
  getState: () => ({
    summaryLoaded: state.summary !== null,
    nodesLoaded: state.nodeQueryKey !== null,
    subsLoaded,
    totalNodes: state.summary?.total ?? state.nodeTotal,
    loadedNodes: state.nodes.length,
    visibleNodes: sortedNodes().length,
    hasFilters: !!(state.filters.q || state.filters.status || state.filters.country || state.qualityFilter || state.protocolFilter || state.sourceFilter),
    subsCount: state.subs.length,
  }),
});
globalThis.SubHubPanelOnboarding?.mount($('#panelOnboardingMount'));
globalThis.SubHubNodeDetail?.clear($('#nodeDetailMount'));
globalThis.SubHubSubLinksUX?.bind({
  authorized: isAdmin,
  epoch: () => authEpoch,
  getOrigin: () => location.origin,
  copyText: text => copyText(text),
});
globalThis.SubHubSubLinksUX?.mount($('#subLinksUxMount'));
globalThis.SubHubPanelDeferredAssets?.register('nodeBatchEdit', parent => {
  globalThis.SubHubNodeBatchEdit?.bind({ authorized: isAdmin, epoch: () => authEpoch, getUser: () => state.me.id,
    getNodes: () => state.nodes, getSelected: () => state.selected, post, api, confirm: confirmModal, refresh: () => loadNodes(true) });
  globalThis.SubHubNodeBatchEdit?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('offlinePanel', parent => {
  globalThis.SubHubPanelOffline?.bind({ authorized: isAdmin, epoch: () => authEpoch,
    refresh: () => refreshSummary(), sources: () => loadSubs(), getLanguage: () => globalThis.SubHubI18n?.getLang?.(),
  });
  globalThis.SubHubPanelOffline?.mount(parent);
  if (state.summary) globalThis.SubHubPanelOffline?.update(state.summary);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubCommandPalette?.bind({
  authorized: isAdmin, epoch: () => authEpoch, getNodes: () => state.nodes, goto,
  onNode: id => openDetail(id), openDialogFocus, closeDialogFocus,
});
globalThis.SubHubCommandPalette?.mount($('.topbar-inner'));
globalThis.SubHubNodeCompare?.bind({
  authorized: isAdmin, epoch: () => authEpoch, getNodes: () => state.nodes,
  getSelected: () => state.selected, countryLabel, openDialogFocus, closeDialogFocus,
});
globalThis.SubHubNodeCompare?.mount($('#nodeBatch'));
globalThis.SubHubPanelDeferredAssets?.register('observations', parent => {
  globalThis.SubHubPanelObservations?.bind({ api, authorized: isAdmin, epoch: () => authEpoch, getNodes: () => state.nodes });
  globalThis.SubHubPanelObservations?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('signedLinks', parent => {
  globalThis.SubHubSignedLinks?.bind({ post, authorized: isAdmin, epoch: () => authEpoch, getTokens: () => state.tokens, copyText });
  globalThis.SubHubSignedLinks?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('nodeMap', parent => {
  globalThis.SubHubPanelNodeMap?.bind({ authorized: isAdmin, epoch: () => authEpoch,
    getNodes: () => state.nodes, onCountry: country => showNodeResults('', country) });
  globalThis.SubHubPanelNodeMap?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('subCalendar', parent => {
  globalThis.SubHubPanelSubCalendar?.bind({ authorized: isAdmin, epoch: () => authEpoch, getSubs: () => state.subs });
  globalThis.SubHubPanelSubCalendar?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('subTemplates', parent => {
  globalThis.SubHubPanelSubTemplates?.bind({ authorized: isAdmin, epoch: () => authEpoch, onChoose: choice => {
    if (!isAdmin() || !Object.hasOwn(EXPORT_FORMATS, choice?.format)) return false;
    state.exportTarget = choice.format;
    updateExportControls();
    goto('sub');
    $('#exportTarget').focus();
    return true;
  } });
  globalThis.SubHubPanelSubTemplates?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('batchExport', parent => {
  globalThis.SubHubPanelBatchExport?.bind({ authorized: isAdmin, epoch: () => authEpoch,
    getNodes: () => state.nodes, getSelected: () => state.selected, onExport: request => {
      if (!isAdmin() || request?.format !== 'csv' || !Array.isArray(request.ids) || !request.ids.length) return false;
      const current = globalThis.SubHubNodeBatch?.selectedIds();
      if (!current || current.length !== request.ids.length || new Set(request.ids).size !== current.length || !current.every(id => request.ids.includes(id))) return false;
      return globalThis.SubHubNodeBatch?.downloadCsv(globalThis.SubHubNodeBatch.toCsv(request.ids), request.ids.length) === true;
    } });
  globalThis.SubHubPanelBatchExport?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('themeEditor', parent => {
  globalThis.SubHubPanelThemeEditor?.bind({ authorized: isAdmin, epoch: () => authEpoch });
  globalThis.SubHubPanelThemeEditor?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('performanceBudget', parent => {
  globalThis.SubHubPanelPerformanceBudget?.bind({ authorized: isAdmin, epoch: () => authEpoch, getNodes: () => state.nodes });
  globalThis.SubHubPanelPerformanceBudget?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('subHealth', parent => {
  globalThis.SubHubPanelSubHealth?.bind({ authorized: isAdmin, epoch: () => authEpoch, getSubs: () => state.subs,
    updateSource: (id, patch) => post('/api/subs/update', { id, ...patch }),
    onBatchUpdated: async () => { await loadSubs(true); await refreshSummary(false, false); } });
  globalThis.SubHubPanelSubHealth?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('nodeTags', parent => {
  globalThis.SubHubPanelNodeTags?.bind({ authorized: isAdmin, epoch: () => authEpoch,
    getUser: () => state.me.id, getNodes: () => state.nodes, getSelected: () => state.selected });
  globalThis.SubHubPanelNodeTags?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('pwa', parent => {
  globalThis.SubHubPanelPwa?.bind({ authorized: isAdmin, epoch: () => authEpoch });
  globalThis.SubHubPanelPwa?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('healthAlertRules', parent => {
  globalThis.SubHubHealthAlertRules?.bind({ api, authorized: isAdmin, epoch: () => authEpoch, copyText });
  globalThis.SubHubHealthAlertRules?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('sourceSyncStatus', parent => {
  globalThis.SubHubSourceSyncStatus?.bind({ api, getUser: () => state.me.id, authorized: isAdmin, epoch: () => authEpoch });
  globalThis.SubHubSourceSyncStatus?.mount(parent);
  globalThis.SubHubSourceSyncStatus?.update(state.subs);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('healthTrends', parent => {
  globalThis.SubHubHealthTrends?.bind({ api, authorized: isAdmin, epoch: () => authEpoch, getNodes: () => state.nodes });
  globalThis.SubHubHealthTrends?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('regions', parent => {
  globalThis.SubHubPanelRegions?.bind({ getNodes: () => state.nodes, authorized: isAdmin, epoch: () => authEpoch,
    countryLabel, onCountry: country => showNodeResults('', country) });
  globalThis.SubHubPanelRegions?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('weeklyReport', parent => {
  globalThis.SubHubPanelWeeklyReport?.bind({ getNodes: () => state.nodes, getSubs: () => state.subs,
    authorized: isAdmin, epoch: () => authEpoch, copyText });
  globalThis.SubHubPanelWeeklyReport?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
function openDataWizardTarget(target) {
  if (!isAdmin()) return false;
  const targets = {
    paste: ['import', '#pasteBox'], file: ['import', '#btnImportFile'], export: ['sub', '#exportTarget'],
    preferences: ['settings', '#panelPreferencesMount select'], backup: ['settings', '#btnManageBackups'],
  };
  if (!Object.hasOwn(targets, target)) return false;
  const [page, selector] = targets[target];
  goto(page);
  if (page === 'settings') setSettingsCategory(target === 'preferences' ? 'all' : 'data');
  if (target === 'paste' || target === 'file') activateImportMode($('#' + (target === 'paste' ? 'importTabPaste' : 'importTabFile')));
  $(selector)?.focus();
  return true;
}
globalThis.SubHubPanelDeferredAssets?.register('dataWizard', parent => {
  globalThis.SubHubPanelDataWizard?.bind({ authorized: isAdmin, epoch: () => authEpoch, goto, onTarget: openDataWizardTarget });
  globalThis.SubHubPanelDataWizard?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('healthCalendar', parent => {
  globalThis.SubHubPanelHealthCalendar?.bind({ getNodes: () => state.nodes, authorized: isAdmin, epoch: () => authEpoch });
  globalThis.SubHubPanelHealthCalendar?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('subscriptionTraffic', parent => {
  globalThis.SubHubPanelSubscriptionTraffic?.bind({ authorized: isAdmin, epoch: () => authEpoch, getUser: () => state.me.id, getSubs: () => state.subs });
  globalThis.SubHubPanelSubscriptionTraffic?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('settingsBackup', parent => {
  globalThis.SubHubPanelSettingsBackup?.bind({ authorized: isAdmin, epoch: () => authEpoch, copyText });
  globalThis.SubHubPanelSettingsBackup?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('nodeFavorites', parent => {
  globalThis.SubHubNodeFavorites?.bind({ authorized: isAdmin, epoch: () => authEpoch, getUser: () => state.me.id,
    getNodes: () => state.nodes, getSelected: () => state.selected, onNode: id => openDetail(id) });
  globalThis.SubHubNodeFavorites?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('syncTimeline', parent => {
  globalThis.SubHubPanelSyncTimeline?.bind({ api, authorized: isAdmin, epoch: () => authEpoch });
  globalThis.SubHubPanelSyncTimeline?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('batchSpeed', parent => {
  globalThis.SubHubPanelBatchSpeed?.bind({ authorized: isAdmin, epoch: () => authEpoch,
    getSelected: () => state.selected, getNodes: () => state.nodes, start: () => $('#btnTestSelected').click() });
  globalThis.SubHubPanelBatchSpeed?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('shareCard', parent => {
  globalThis.SubHubPanelShareCard?.bind({ authorized: isAdmin, epoch: () => authEpoch, getSubs: () => state.subs, copyText });
  globalThis.SubHubPanelShareCard?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('sharePage', parent => {
  globalThis.SubHubPanelSharePageV2?.bind({ authorized: isAdmin, epoch: () => authEpoch,
    getSubs: () => state.subs, copyText: value => copyText(value), downloadText: downloadPanelText });
  globalThis.SubHubPanelSharePageV2?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('dashboardV2', parent => {
  globalThis.SubHubPanelDashboardV2?.bind({ authorized: isAdmin, epoch: () => authEpoch, getUser: () => state.me.id,
    getNodes: () => state.nodeQueryKey === null ? null : state.nodes, getSubs: () => subsLoaded ? state.subs : null,
    filtered: () => !!state.nodeQueryKey });
  globalThis.SubHubPanelDashboardV2?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('nodeCompareV2', parent => {
  globalThis.SubHubNodeCompareV2?.bind({ authorized: isAdmin, epoch: () => authEpoch,
    getNodes: () => state.nodes, getSelected: () => state.selected, countryLabel, openDialogFocus, closeDialogFocus });
  globalThis.SubHubNodeCompareV2?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('shortcutsV2', parent => {
  globalThis.SubHubPanelShortcutsV2?.bind({ authorized: isAdmin, epoch: () => authEpoch,
    getPreferences: () => globalThis.SubHubKeyboardShortcuts?.snapshot?.() });
  globalThis.SubHubPanelShortcutsV2?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('panelKeyboardMacros', parent => {
  globalThis.SubHubPanelKeyboardMacros?.bind({ authorized: isAdmin, epoch: () => authEpoch, runAction: action => {
    const pages = { overview: 'dashboard', nodes: 'nodes', search: 'nodes', subscriptions: 'sub', settings: 'settings' };
    if (!isAdmin() || !Object.hasOwn(pages, action)) return false;
    goto(pages[action]);
    if (action === 'search') $('#nodeSearch').focus();
    return true;
  } });
  globalThis.SubHubPanelKeyboardMacros?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('panelLayout', parent => {
  globalThis.SubHubPanelLayout?.bind({ authorized: isAdmin, epoch: () => authEpoch, getUser: () => state.me.id });
  globalThis.SubHubPanelLayout?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubPanelDeferredAssets?.register('chartPng', parent => {
  globalThis.SubHubPanelChartPng?.bind({ authorized: isAdmin, epoch: () => authEpoch });
  globalThis.SubHubPanelChartPng?.mount(parent);
}, { authorized: isAdmin, epoch: () => authEpoch });
globalThis.SubHubI18n?.bind({ onChange: () => {
  globalThis.SubHubPanelSharePageV2?.update();
  globalThis.SubHubPanelDashboardV2?.update();
  globalThis.SubHubPanelShortcutsV2?.update();
  globalThis.SubHubPanelOffline?.sync?.();
  globalThis.SubHubNodeBatch?.update();
  globalThis.SubHubPanelWeeklyReport?.update();
  globalThis.SubHubPanelSubTemplates?.update();
  globalThis.SubHubPanelPerformanceBudget?.update();
  globalThis.SubHubPanelAccessibility?.update();
  globalThis.SubHubMobileUX?.sync();
  globalThis.SubHubPanelSubCalendar?.update();
  globalThis.SubHubPanelBatchExport?.update();
  globalThis.SubHubPanelThemeEditor?.update();
  if (state.me.authenticated) globalThis.SubHubPanelAccountSwitch?.mount($('#topUserChip'));
  if (isAdmin()) {
    globalThis.SubHubPanelLayout?.mount($('#panelLayoutMount'));
    globalThis.SubHubPanelKeyboardMacros?.mount($('#panelKeyboardMacrosMount'));
    if ($('#panelBatchSpeedMount')?.querySelector('.panel-batch-speed')) globalThis.SubHubPanelBatchSpeed?.mount($('#panelBatchSpeedMount'));
    globalThis.SubHubPanelNodeMap?.update();
    globalThis.SubHubPanelSubHealth?.update();
    globalThis.SubHubPanelNodeTags?.update();
    globalThis.SubHubPanelPwa?.update();
    globalThis.SubHubPanelDataWizard?.update();
  }
  globalThis.SubHubPanelPreferences?.applyTheme();
  if (state.nodeQueryKey !== null) renderNodes();
  else if (state.page === 'nodes') renderNodeSummary([]);
  if (state.summary) {
    const summary = state.summary;
    $('#stAlivePct').textContent = globalThis.SubHubI18n?.getLang() === 'en'
      ? 'Alive' + (summary.alive + summary.dead ? ' · ' + Math.round(summary.alive / (summary.alive + summary.dead) * 100) + '%' : '')
      : '存活' + (summary.alive + summary.dead ? ' · ' + Math.round(summary.alive / (summary.alive + summary.dead) * 100) + '%' : '');
  }
  globalThis.SubHubNodeCompare?.update();
  globalThis.SubHubNodeCompareV2?.update();
  globalThis.SubHubCommandPalette?.sync();
  globalThis.SubHubHealthTrends?.sync();
} });
globalThis.SubHubI18n?.mount($('#panelLanguageMount'));
globalThis.SubHubPanelAccessibility?.bind({ getPage: () => state.page,
  authorized: () => state.me.authenticated === true, epoch: () => authEpoch });
globalThis.SubHubPanelAccessibility?.mount(document.body);
function bindUserWorkspace() {
  window.SubHubUserWorkspace?.bind({
  $, $$, api, post, esc, iconHTML, toast, copyText, goto, countryLabel, timeAgo, confirmModal,
  getSession: () => ({ epoch: authEpoch, id: state.me.id, username: state.me.username,
    authenticated: state.me.authenticated, admin: isAdmin() }),
  getPage: () => state.page,
  openSecurity: () => { loadAccountSecurityStyles(); globalThis.SubHubSelfSecurity?.open(); },
  subscription: {
    load: () => window.SubHubSubscriptionAccess?.loadMine(),
    getUrl: (target, download) => window.SubHubSubscriptionAccess?.getUrl(target, download) || '',
    copy: target => window.SubHubSubscriptionAccess?.copy(target),
    download: target => window.SubHubSubscriptionAccess?.download(target),
  },
  });
}
let userWorkspaceLoading, boundUserWorkspace;
function loadUserWorkspacePage() {
  const workspace = window.SubHubUserWorkspace;
  if (!workspace || !state.me.authenticated || isAdmin() || !USER_PAGES.has(state.page)) return;
  if (boundUserWorkspace !== workspace) {
    bindUserWorkspace();
    boundUserWorkspace = workspace;
  }
  workspace.load(state.page);
}
function reportUserWorkspaceLoadFailure() {
  if (state.me.authenticated && !isAdmin() && USER_PAGES.has(state.page) && state.page !== 'my-subscription') {
    toast('个人工作区加载失败，请重试。', 'err');
  }
}
function ensureUserWorkspace() {
  if (userWorkspaceLoading) return;
  if (window.SubHubUserWorkspace) return loadUserWorkspacePage();
  userWorkspaceLoading = (async () => {
    try {
      const loaded = await globalThis.SubHubPanelDeferredAssets?.loadAsset('userWorkspace');
      if (loaded) loadUserWorkspacePage();
      else reportUserWorkspaceLoadFailure();
    } catch {
      reportUserWorkspaceLoadFailure();
    } finally { userWorkspaceLoading = null; }
  })();
}
init();

