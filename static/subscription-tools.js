'use strict';

(() => {
  const sourceList = document.getElementById('subSourceList');
  const section = sourceList?.closest('.source-section');
  if (!section) return;

  const panel = document.createElement('section');
  panel.className = 'subscription-export-tools';
  panel.hidden = true;
  panel.setAttribute('aria-labelledby', 'sourceExportTitle');
  const heading = document.createElement('div');
  heading.className = 'card-head';
  const title = document.createElement('h3');
  title.className = 'card-title';
  title.id = 'sourceExportTitle';
  title.textContent = '按来源导出';
  heading.append(title);

  const form = document.createElement('div');
  form.className = 'source-export-row';
  const sourceLabel = document.createElement('label');
  sourceLabel.className = 'source-export-field';
  sourceLabel.textContent = '订阅来源';
  const source = document.createElement('select');
  source.className = 'input select';
  source.setAttribute('aria-label', '选择订阅来源');
  sourceLabel.append(source);

  const targetLabel = document.createElement('label');
  targetLabel.className = 'source-export-field';
  targetLabel.textContent = '导出格式';
  const target = document.createElement('select');
  target.className = 'input select';
  target.setAttribute('aria-label', '选择导出格式');
  for (const [value, label] of [['clash', 'Clash / Mihomo'], ['singbox', 'sing-box'], ['base64', 'Base64']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    target.append(option);
  }
  targetLabel.append(target);
  const formatHint = document.createElement('span');
  formatHint.className = 'source-export-format-hint';
  formatHint.id = 'sourceExportFormatHint';
  formatHint.textContent = 'Clash / Mihomo：YAML；sing-box：JSON 配置；Base64：节点链接文本。复制正文暂存上限 2 MiB；超限时仍可下载，需从文件复制。';
  target.setAttribute('aria-describedby', 'sourceExportFormatHint');
  targetLabel.append(formatHint);

  const download = document.createElement('button');
  download.className = 'btn btn-primary';
  download.type = 'button';
  download.textContent = '下载来源配置';
  const safety = document.createElement('div');
  safety.className = 'source-export-safety';
  safety.id = 'sourceExportSafety';
  safety.textContent = '配置可能包含服务器地址、端口和连接参数。“清除暂存正文”只清除页面内存，不会删除下载文件或清空系统剪贴板。';
  download.setAttribute('aria-describedby', safety.id + ' ' + formatHint.id);
  const copy = document.createElement('button');
  copy.className = 'btn btn-ghost source-export-copy';
  copy.type = 'button';
  copy.textContent = '复制刚生成配置';
  copy.hidden = true;
  copy.setAttribute('aria-describedby', safety.id);
  const refresh = document.createElement('button');
  refresh.className = 'icon-btn';
  refresh.type = 'button';
  refresh.title = '刷新订阅来源';
  refresh.setAttribute('aria-label', refresh.title);
  refresh.textContent = '刷新';
  const retry = document.createElement('button');
  retry.className = 'btn btn-ghost source-export-retry';
  retry.type = 'button';
  retry.textContent = '重试';
  retry.hidden = true;
  const forget = document.createElement('button');
  forget.className = 'btn btn-ghost source-export-forget';
  forget.type = 'button';
  forget.textContent = '清除暂存正文';
  forget.hidden = true;
  form.append(sourceLabel, targetLabel, download, copy, refresh, retry, forget);

  const status = document.createElement('p');
  status.className = 'hint source-export-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.setAttribute('aria-atomic', 'true');
  panel.append(heading, safety, form, status);
  section.before(panel);

  let deps;
  let session = null;
  let active = null;
  let sources = [];
  let sourcesTruncated = false;
  let sourcesStale = false;
  let sourceLoadFailure = '';
  let selectionUnavailable = false;
  let retryAction = null;
  let generated = null;
  let copying = null;
  const MAX_COPY_LENGTH = 2 * 1024 * 1024;
  const MAX_EXPORT_NODES = 5000;
  const selected = () => sources.find(item => item.id === source.value);
  const canExport = item => item?.node_count > 0 && item.node_count <= MAX_EXPORT_NODES;

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return bytes + ' B';
    const kibibytes = bytes / 1024;
    if (kibibytes < 1024) return kibibytes.toFixed(kibibytes < 10 ? 1 : 0) + ' KiB';
    return (kibibytes / 1024).toFixed(1) + ' MiB';
  }

  function currentSession() {
    const value = deps?.getSession();
    return value?.admin && typeof value.id === 'string' && value.id
      ? { epoch: value.epoch, id: value.id } : null;
  }

  function sameSession(left, right) {
    return !!left && !!right && left.epoch === right.epoch && left.id === right.id;
  }

  function ownsRequest(owner) {
    return active === owner && sameSession(owner.session, currentSession());
  }

  function controls() {
    const allowed = sameSession(session, currentSession());
    refresh.disabled = target.disabled = retry.disabled = !allowed || !!active;
    source.disabled = !allowed || !!active || !sources.length || (sources.length === 1 && !selectionUnavailable);
    download.disabled = !allowed || !!active || !canExport(selected());
    copy.disabled = !allowed || !!active || !generated || !!copying || !sameSession(generated?.session, currentSession());
    forget.hidden = !generated;
    forget.disabled = !allowed || !!active || !generated;
  }

  function restoreDisabledFocus(origin, owner, destination) {
    if (!origin || origin === document.body || origin === document.documentElement) return;
    const focused = document.activeElement;
    const lost = focused === document.body || focused === document.documentElement || focused?.isConnected === false ||
      focused === origin && (origin.disabled || origin.hidden);
    if (!lost || !sameSession(owner.session, currentSession()) || panel.isConnected === false || panel.hidden ||
        panel.closest?.('[hidden], [inert], [aria-hidden="true"]') || panel.getClientRects?.().length === 0 ||
        !destination || destination.isConnected === false || destination.disabled || destination.hidden ||
        destination.closest?.('[hidden], [inert], [aria-hidden="true"]') || destination.getClientRects?.().length === 0 ||
        document.hidden || document.visibilityState === 'hidden') return;
    destination.focus?.({ preventScroll: true });
  }

  function clearGenerated() {
    generated = null;
    copying = null;
    copy.setAttribute('aria-busy', 'false');
    copy.textContent = '复制刚生成配置';
    copy.hidden = true;
  }

  function suspend() {
    if (active) {
      clearTimeout(active.timeout);
      active.controller.abort();
    }
    active = null;
    status.textContent = '';
    retry.hidden = true;
    retryAction = null;
    clearGenerated();
    panel.hidden = true;
    controls();
  }

  function clear() {
    session = null;
    sources = [];
    sourcesTruncated = false;
    sourcesStale = false;
    sourceLoadFailure = '';
    selectionUnavailable = false;
    source.replaceChildren();
    source.value = '';
    target.value = 'clash';
    suspend();
  }

  function synchronize() {
    const next = currentSession();
    if (!sameSession(session, next)) {
      clear();
      session = next;
    }
    controls();
    return !!session;
  }

  function begin() {
    if (!synchronize() || active) return null;
    clearGenerated();
    const owner = { session, controller: new AbortController(), timeout: null, timedOut: false };
    owner.timeout = setTimeout(() => {
      owner.timedOut = true;
      owner.controller.abort();
    }, 30000);
    active = owner;
    panel.hidden = false;
    controls();
    return owner;
  }

  function finish(owner) {
    clearTimeout(owner.timeout);
    // A late response cannot release controls owned by a subsequent session.
    if (active !== owner) return;
    if (!ownsRequest(owner)) { clear(); return; }
    active = null;
    controls();
  }

  function denied(response, data) {
    if (response.status !== 401 && response.status !== 403) return false;
    clear();
    if (response.status === 401) deps?.signedOut(!!data?.setup_required);
    return true;
  }

  function failureMessage(error, fallback, owner) {
    if (owner.timedOut && error?.name === 'AbortError') return '请求超过 30 秒仍未完成，已停止等待。请检查网络后重试。';
    return safeMessage(error instanceof Error ? error.message : '', fallback);
  }

  function safeMessage(value, fallback) {
    const message = typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim() : '';
    const truncated = message.match(/^(.{239}).{2}/u);
    return truncated ? truncated[1] + '…' : message || fallback;
  }

  function updateSelection() {
    if (!synchronize()) return;
    const current = selected();
    const invalidated = !!generated && (generated.sourceId !== current?.id || generated.format !== target.value || !sameSession(generated.session, session));
    if (invalidated) clearGenerated();
    controls();
    retry.hidden = true;
    retryAction = null;
    if (canExport(current)) {
      const format = target.value === 'singbox' ? 'sing-box JSON' : target.value === 'base64' ? 'Base64 链接文本' : 'Clash / Mihomo YAML';
      status.textContent = current.node_count + ' 个已关联节点；当前格式：' + format + '。实际导出数量取决于节点状态和格式兼容性。';
    } else if (current) {
      status.textContent = current.node_count
        ? current.node_count + ' 个已关联节点超过单次导出上限 ' + MAX_EXPORT_NODES + ' 个。请减少关联节点后刷新来源列表。'
        : '此来源没有已关联节点。请关联节点后刷新来源列表。';
    } else {
      status.textContent = selectionUnavailable && sources.length
        ? '上次选择的订阅来源已不在刷新结果中。请重新选择来源后再导出。'
        : sources.length ? '请选择订阅来源。' : '没有可导出的订阅来源。请刷新来源列表，或先导入节点并关联订阅来源。';
    }
    if (sourcesTruncated) status.textContent += ' 来源列表超过 100 项，仅显示前 100 项。';
    if (invalidated) status.textContent += ' 已下载配置对应旧的来源或格式；如需复制，请重新下载当前配置。';
    if (sourcesStale) {
      status.textContent += ' ' + sourceLoadFailure + ' 来源列表是上次成功读取的结果，节点数量可能已变化；请刷新核实。';
      retryAction = loadSources;
      retry.hidden = false;
    }
  }

  async function loadSources() {
    const focusOrigin = typeof document === 'undefined' ? null : document.activeElement;
    const owner = begin();
    if (!owner) return;
    status.textContent = '正在读取订阅来源…';
    retry.hidden = true;
    try {
      const response = await fetch('/api/subs/tools', { signal: owner.controller.signal });
      if (!ownsRequest(owner)) return;
      const data = await response.json().catch(() => null);
      if (!ownsRequest(owner) || denied(response, data)) return;
      if (!response.ok || data?.ok !== true || !Array.isArray(data.sources)) {
        throw new Error(data?.error || '订阅来源加载失败');
      }
      sourcesStale = false;
      sourceLoadFailure = '';
      const previous = source.value;
      sourcesTruncated = data.sources.length > 100;
      sources = data.sources.slice(0, 100).filter(item => typeof item?.id === 'string' && item.id.trim() &&
        typeof item?.name === 'string' && Number.isSafeInteger(item?.node_count) && item.node_count >= 0);
      const options = sources.map(item => {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = item.name + ' · ' + item.node_count + ' 节点';
        return option;
      });
      const previousStillExists = sources.some(item => item.id === previous);
      if (previous && !previousStillExists) selectionUnavailable = true;
      if (selectionUnavailable && options.length) {
        const unavailable = document.createElement('option');
        unavailable.value = '';
        unavailable.hidden = true;
        unavailable.textContent = '原来源已不可用，请重新选择';
        options.unshift(unavailable);
      }
      if (!options.length) {
        const empty = document.createElement('option');
        empty.value = '';
        empty.textContent = '暂无订阅来源';
        options.push(empty);
      }
      source.replaceChildren(...options);
      if (previousStillExists) source.value = previous;
      panel.hidden = false;
      updateSelection();
    } catch (error) {
      if (!ownsRequest(owner)) return;
      sourcesStale = true;
      sourceLoadFailure = failureMessage(error, '订阅来源加载失败', owner) + ' 可检查管理员权限或网络后重试。';
      status.textContent = sourceLoadFailure + (sources.length ? ' 来源列表是上次成功读取的结果，节点数量可能已变化；请刷新核实。' : '');
      retryAction = loadSources;
      retry.hidden = false;
    } finally {
      const restoreFocus = !!focusOrigin && ownsRequest(owner);
      finish(owner);
      if (restoreFocus) {
        const destination = retry.hidden
          ? focusOrigin === retry ? [source, target, refresh].find(control => !control.disabled && !control.hidden) || focusOrigin : focusOrigin
          : retry;
        restoreDisabledFocus(focusOrigin, owner, destination);
      }
    }
  }

  refresh.addEventListener('click', loadSources);
  retry.addEventListener('click', () => retryAction?.());
  forget.addEventListener('click', () => {
    if (!synchronize() || active || !generated) return;
    clearGenerated();
    status.textContent = '暂存配置正文已从当前页面清除；下载文件和系统剪贴板不会被删除。需要再次复制时请重新下载。';
    controls();
    download.focus?.();
  });
  window.addEventListener?.('pagehide', clear);
  source.addEventListener('change', () => {
    if (selected()) selectionUnavailable = false;
    updateSelection();
  });
  target.addEventListener('change', updateSelection);
  copy.addEventListener('click', async () => {
    if (copying) return;
    if (!synchronize() || !generated || !sameSession(generated.session, session)) {
      clearGenerated();
      status.textContent = '复制内容已清除，请重新下载当前来源配置。';
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      status.textContent = '此浏览器不允许复制到剪贴板；配置仍已下载，请从下载文件中复制。';
      return;
    }
    const owner = generated;
    const transferFocus = document.activeElement === copy;
    copying = owner;
    copy.disabled = true;
    copy.setAttribute('aria-busy', 'true');
    copy.textContent = '正在复制…';
    status.textContent = '正在复制配置正文；内容含敏感连接信息。';
    try {
      await navigator.clipboard.writeText(owner.text);
      if (generated !== owner || !sameSession(owner.session, currentSession())) return;
      status.textContent = '配置正文已复制到剪贴板。剪贴板内容包含敏感连接信息，请勿粘贴到不可信位置。';
    } catch {
      if (generated !== owner || !sameSession(owner.session, currentSession())) return;
      generated = null;
      copy.hidden = true;
      status.textContent = '复制失败；为避免保留配置正文，请重新下载后从文件中复制。';
    } finally {
      if (copying === owner) {
        copying = null;
        copy.setAttribute('aria-busy', 'false');
        copy.textContent = '复制刚生成配置';
        controls();
        if (transferFocus) restoreDisabledFocus(copy, owner, generated === owner ? copy : download);
      }
    }
  });
  download.addEventListener('click', async () => {
    const focusOrigin = typeof document === 'undefined' ? null : document.activeElement;
    if (!synchronize()) return;
    const current = selected();
    if (!canExport(current) || !['clash', 'singbox', 'base64'].includes(target.value)) return;
    const owner = begin();
    if (!owner) return;
    const format = target.value;
    status.textContent = '正在生成来源配置…';
    retry.hidden = true;
    retryAction = null;
    try {
      const query = new URLSearchParams({ id: current.id, target: format });
      const response = await fetch('/api/subs/export?' + query, { signal: owner.controller.signal });
      if (!ownsRequest(owner)) return;
      if (!response.ok) {
        let message = '来源配置导出失败';
        let data;
        try { data = await response.json(); } catch { /* Keep the safe fallback. */ }
        if (!ownsRequest(owner) || denied(response, data)) return;
        message = data?.error || message;
        throw new Error(message);
      }
      const blob = await response.blob();
      if (!ownsRequest(owner)) return;
      const exported = response.headers?.get('X-Subhub-Proxy-Count');
      if (blob.size === 0 || exported === '0') throw new Error('当前格式没有可导出的节点，请检查节点状态或尝试其他格式。');
      const extension = format === 'clash' ? 'yaml' : format === 'singbox' ? 'json' : 'txt';
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'subhub-source.' + extension;
      anchor.hidden = true;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      let tooLarge = Number.isFinite(blob.size) && blob.size > MAX_COPY_LENGTH;
      try {
        const text = !tooLarge && typeof blob.text === 'function' ? await blob.text() : null;
        if (typeof text === 'string' && text.length > MAX_COPY_LENGTH) tooLarge = true;
        if (typeof text === 'string' && !tooLarge && ownsRequest(owner)) {
          generated = { text, sourceId: current.id, format, session: owner.session };
          copy.hidden = false;
        }
      } catch {
        if (!ownsRequest(owner)) return;
        clearGenerated();
      }
      if (!ownsRequest(owner)) return;
      const size = formatBytes(blob.size);
      status.textContent = current.name + ' · 已下载 ' +
        (format === 'clash' ? 'Clash / Mihomo YAML' : format === 'singbox' ? 'sing-box JSON' : 'Base64 链接文本') +
        (/^[1-9]\d*$/.test(exported) ? '，包含 ' + exported + ' 个节点' : '') +
        (size ? '，文件大小 ' + size : '') +
        (generated ? '。可复制刚生成的配置正文；内容含敏感连接信息，可随时清除页面暂存。' : tooLarge ? '；配置超过 2 MiB 暂存上限，不在页面保留正文，请从下载文件中复制。' : '；此浏览器暂不能读取已下载正文，仍可从下载文件中复制。');
    } catch (error) {
      if (ownsRequest(owner)) {
        status.textContent = failureMessage(error, '来源配置导出失败', owner) + ' 请检查来源仍可用、确认有已关联节点后重试，或刷新来源列表。';
        retryAction = () => download.click();
        retry.hidden = false;
      }
    } finally {
      const restoreFocus = !!focusOrigin && ownsRequest(owner);
      finish(owner);
      if (restoreFocus) restoreDisabledFocus(focusOrigin, owner,
        retry.hidden ? focusOrigin === retry ? download : focusOrigin : retry);
    }
  });

  const page = document.getElementById('page-import');
  if (page) new MutationObserver(() => {
    if (page.hidden) suspend(); else loadSources();
  }).observe(page, { attributes: true, attributeFilter: ['hidden'] });

  window.SubHubSubscriptionTools = Object.freeze({
    bind(options) { deps = options; clear(); this.sync(); },
    clear,
    refresh: loadSources,
    sync() {
      if (synchronize() && page && !page.hidden) void loadSources();
    },
  });
  clear();
})();
