'use strict';

(() => {
  let dependencies = {}, root = null, content = null, status = null, revision = 0;
  let reviewTimer = null;
  let format = 'text', includeQuota = false;
  const allowed = () => dependencies.authorized?.() === true;
  const text = (zh, en) => globalThis.SubHubI18n?.getLang?.() === 'en' ? en : zh;
  const noSources = () => text('暂无已加载来源。请先打开「导入」加载订阅来源，再生成预览。', 'No loaded sources. Open Import to load subscription sources, then generate a preview.');
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const reviewWindow = 10 * 60 * 1000;
  const now = () => typeof dependencies.now === 'function' ? dependencies.now() : Date.now();
  function cancelReviewTimer() {
    if (reviewTimer === null) return;
    const handle = reviewTimer;
    reviewTimer = null;
    if (typeof dependencies.cancelSchedule === 'function') dependencies.cancelSchedule(handle);
    else if (typeof dependencies.schedule !== 'function') clearTimeout(handle);
  }
  function scheduleReviewTimer(callback, delay) {
    if (typeof dependencies.schedule === 'function') return dependencies.schedule(callback, delay);
    return setTimeout(callback, delay);
  }
  function scheduleReviewExpiry(expire, delay) {
    let handle;
    handle = scheduleReviewTimer(() => {
      if (reviewTimer === handle) reviewTimer = null;
      expire();
    }, delay);
    reviewTimer = handle;
  }
  const create = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = String(value);
    if (className) element.className = className;
    return element;
  };

  function aggregate(input) {
    const subscriptions = Array.isArray(input) ? input : [];
    const rows = [];
    for (const subscription of subscriptions.slice(0, 100)) {
      if (!subscription || typeof subscription !== 'object' || Array.isArray(subscription)) continue;
      const traffic = subscription.traffic;
      const valid = traffic && count(traffic.total) && traffic.total > 0 && count(traffic.upload) && count(traffic.download) && count(traffic.upload + traffic.download);
      rows.push({ source: rows.length + 1, nodes: count(subscription.node_count) ? subscription.node_count : null,
        quota: valid ? { totalBytes: traffic.total, usedBytes: traffic.upload + traffic.download } : null });
    }
    return { rows, truncated: subscriptions.length > 100, knownNodeSources: rows.filter(row => row.nodes !== null).length };
  }

  function serialize(data, selectedFormat = 'text', quota = false) {
    const sources = data.rows.map(row => quota ? row : { source: row.source, nodes: row.nodes });
    if (selectedFormat === 'json') return JSON.stringify({ version: 1, kind: 'anonymous_subscription_snapshot',
      scope: 'up_to_100_loaded_sources', truncated: data.truncated, quotaIncluded: quota,
      notice: 'Not a subscription link. Source node counts may overlap. Provider quota snapshots are not usage history.', sources }, null, 2);
    const lines = [text('匿名订阅快照 · 不是订阅链接', 'Anonymous subscription snapshot · Not a subscription link'),
      text('仅最多 100 个已加载来源；不含名称、地址、令牌或凭证。', 'Up to 100 loaded sources only; no names, addresses, tokens or credentials.'),
      text('来源数量：', 'Source count: ') + data.rows.length,
      text('节点数有据来源：', 'Sources with node counts: ') + data.knownNodeSources + '/' + data.rows.length,
      text('不同来源节点可能重叠，不相加推断唯一节点总数。', 'Nodes may overlap across sources; counts are not summed into unique inventory.'),
      quota ? text('流量是供应商快照，不是消费历史、剩余额度保证或平台额度。', 'Traffic is a provider snapshot, not usage history, guaranteed remaining data or platform quota.') : text('流量快照已隐藏。', 'Quota snapshots are hidden.')];
    for (const row of sources) lines.push(text('匿名来源 ', 'Anonymous source ') + row.source + text(' · 节点 ', ' · Nodes ') +
      (row.nodes === null ? text('未知', 'Unknown') : row.nodes) + (quota ? text(' · 已用/配额字节 ', ' · Used/quota bytes ') +
      (row.quota ? row.quota.usedBytes + '/' + row.quota.totalBytes : text('未知', 'Unknown')) : ''));
    if (data.truncated) lines.push(text('已截断：仅展示输入的前 100 个来源。', 'Truncated: only the first 100 input sources are included.'));
    if (!sources.length) lines.push(noSources());
    return lines.join('\n');
  }

  function utf8Bytes(value) {
    let bytes = 0;
    for (const character of value) {
      const point = character.codePointAt(0);
      bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    }
    return bytes;
  }

  function clear() {
    cancelReviewTimer();
    revision++; includeQuota = false; format = 'text'; content?.replaceChildren();
    if (status) status.textContent = '';
    if (root) root.hidden = true;
  }

  function update() {
    cancelReviewTimer();
    if (!root || !content) return;
    if (!allowed()) { clear(); return; }
    const focusTarget = (node, key) => {
      if (node?.getAttribute?.('data-share-v2-focus') === key) return node;
      for (const child of node?.children || []) {
        const match = focusTarget(child, key);
        if (match) return match;
      }
      return null;
    };
    let focusKey = null;
    const active = document.activeElement;
    if (active && content.contains?.(active)) focusKey = active.getAttribute?.('data-share-v2-focus') || null;
    const owner = dependencies.epoch?.(), version = ++revision;
    const current = () => allowed() && owner === dependencies.epoch?.() && version === revision;
    const focusVisible = target => target?.isConnected !== false && !target?.hidden &&
      !target?.closest?.('[hidden], [inert], [aria-hidden="true"]') && target?.getClientRects?.().length !== 0;
    root.hidden = false; content.replaceChildren();
    let preview = null, generatedAt = 0, previewInfo = null, generation = 0;
    const heading = create('h3', text('分享快照导出', 'Share snapshot export'));
    const note = create('p', text('先选择格式和隐私范围，再生成、检查和复制。不会创建公开分享地址，也不会保存快照。', 'Choose format and privacy scope, then generate, review and copy. No public share address is created and no snapshot is saved.'));
    const controls = create('div', undefined, 'panel-share-v2-controls');
    const formatLabel = create('label', text('导出格式 ', 'Export format ')), select = create('select');
    select.setAttribute('data-share-v2-focus', 'format');
    for (const [value, label] of [['text', text('可读文本', 'Readable text')], ['json', text('匿名 JSON', 'Anonymous JSON')]]) {
      const option = create('option', label); option.value = value; select.appendChild(option);
    }
    select.value = format; formatLabel.appendChild(select);
    const quotaLabel = create('label', text('包含供应商配额快照 ', 'Include provider quota snapshots ')), checkbox = create('input');
    checkbox.type = 'checkbox'; checkbox.checked = includeQuota; quotaLabel.appendChild(checkbox);
    checkbox.setAttribute('data-share-v2-focus', 'quota');
    const actions = create('div', undefined, 'panel-share-v2-actions');
    const generate = create('button', text('生成预览', 'Generate preview'), 'btn btn-ghost');
    const copy = create('button', text('复制已检查快照', 'Copy reviewed snapshot'), 'btn btn-ghost');
    const download = create('button', text('下载已检查快照', 'Download reviewed snapshot'), 'btn btn-ghost');
    generate.setAttribute('data-share-v2-focus', 'generate');
    copy.setAttribute('data-share-v2-focus', 'copy');
    download.setAttribute('data-share-v2-focus', 'download');
    for (const button of [generate, copy, download]) button.type = 'button';
    copy.disabled = download.disabled = true;
    const output = create('pre', undefined, 'panel-share-v2-output'); output.tabIndex = -1;
    output.setAttribute('data-share-v2-focus', 'preview');
    output.setAttribute('aria-label', text('匿名快照导出预览', 'Anonymous snapshot export preview'));
    previewInfo = create('p', undefined, 'panel-share-v2-preview-info');
    const privacy = create('p', text('隐私边界：始终移除来源名称、地址和凭证；来源节点数量仍可能透露库存规模。导出的文件或剪贴板内容无法撤回，也不会自动过期。', 'Privacy boundary: source names, addresses and credentials are always removed; source node counts can still reveal inventory size. Exported files and clipboard contents cannot be revoked and do not expire automatically.'), 'panel-share-v2-privacy');
    privacy.id = 'panelShareV2Privacy';
    checkbox.setAttribute('aria-describedby', privacy.id);
    const reviewLabel = create('label', undefined, 'panel-share-v2-review');
    const reviewed = create('input'); reviewed.type = 'checkbox'; reviewed.disabled = true;
    reviewed.setAttribute('data-share-v2-focus', 'review');
    reviewLabel.append(reviewed, create('span', text('我已检查当前预览，确认可以分享。', 'I reviewed the current preview and confirm it is safe to share.')));
    const clearPreview = create('button', text('清除预览', 'Clear preview'), 'btn btn-ghost'); clearPreview.type = 'button'; clearPreview.disabled = true;
    clearPreview.setAttribute('data-share-v2-focus', 'clear');
    let busy = false, operation = 0, reviewWasDisabled = null, busyFocus = null;
    const enableActions = () => {
      copy.disabled = busy || !preview || !reviewed.checked;
      download.disabled = busy || copy.disabled || typeof dependencies.downloadText !== 'function';
    };
    const setBusy = value => {
      busy = value;
      generate.disabled = value;
      select.disabled = checkbox.disabled = value;
      if (value) { reviewWasDisabled = reviewed.disabled; reviewed.disabled = true; }
      else if (reviewWasDisabled !== null) { reviewed.disabled = reviewWasDisabled; reviewWasDisabled = null; }
      clearPreview.disabled = value || !preview;
      actions.setAttribute('aria-busy', String(value));
      if (value) copy.disabled = download.disabled = true;
      else enableActions();
    };
    const revokeReview = () => {
      const restoreFocus = [reviewed, copy, download].includes(document.activeElement);
      const activeOperation = operation, pendingFocus = busyFocus;
      operation++;
      busyFocus = null;
      reviewed.checked = false; reviewed.disabled = true;
      setBusy(false);
      reviewed.disabled = true;
      if (restoreFocus) generate.focus();
      else if (pendingFocus?.token === activeOperation && pendingFocus.owned &&
          (document.activeElement === document.body || document.activeElement === document.documentElement || !document.activeElement?.isConnected) &&
          focusVisible(root) && focusVisible(generate) && !document.hidden && document.visibilityState !== 'hidden') generate.focus({ preventScroll: true });
    };
    const invalidate = () => {
      cancelReviewTimer();
      revokeReview();
      preview = null; output.textContent = ''; output.tabIndex = -1; previewInfo.textContent = '';
      clearPreview.disabled = true;
      status.textContent = text('选项已变化；请重新生成预览。', 'Options changed; generate a new preview.');
    };
    const expireReview = captured => {
      const age = now() - generatedAt;
      if (!current() || !preview || generation !== captured || !Number.isFinite(age) || age < 0) return;
      if (age < reviewWindow) {
        scheduleReviewExpiry(() => expireReview(captured), reviewWindow - age);
        return;
      }
      revokeReview();
      status.textContent = text('审核窗口已过期；快照仅供查看，请重新生成、检查并确认后再导出。',
        'The review window expired. This snapshot is view-only; regenerate, review and confirm before exporting.');
    };
    reviewed.addEventListener('change', () => {
      if (!current() || busy) { reviewed.checked = true; return; }
      if (reviewed.checked && (!preview || !Number.isFinite(now() - generatedAt) || now() - generatedAt < 0 ||
        now() - generatedAt >= reviewWindow || preview !== serialize(aggregate(dependencies.getSubs?.()), format, includeQuota))) {
        invalidate();
        status.textContent = text('预览已过期或来源数据已变化，尚未确认。请重新生成并检查当前快照。',
          'The preview expired or source data changed before confirmation. Nothing was confirmed; regenerate and review the current snapshot.');
        return;
      }
      enableActions();
    });
    clearPreview.addEventListener('click', () => {
      if (!current() || busy) return;
      invalidate(); status.textContent = text('面板预览已清除；已复制或下载的内容不会被撤回。', 'Panel preview cleared; previously copied or downloaded content is not revoked.');
      generate.focus();
    });
    select.addEventListener('change', () => { if (current() && !busy) { format = select.value === 'json' ? 'json' : 'text'; invalidate(); } });
    checkbox.addEventListener('change', () => { if (current() && !busy) { includeQuota = checkbox.checked; invalidate(); } });
    generate.addEventListener('click', () => {
      if (!current() || busy) return;
      const data = aggregate(dependencies.getSubs?.());
      if (!data.rows.length) {
        invalidate(); status.textContent = noSources();
        return;
      }
      cancelReviewTimer();
      operation++;
      preview = serialize(data, format, includeQuota); output.textContent = preview; output.tabIndex = 0;
      previewInfo.textContent = text('预览范围：' + data.rows.length + ' 个已加载来源' + (data.truncated ? '（已截断）' : '') + '；' + preview.length + ' 个字符，UTF-8 ' + utf8Bytes(preview) + ' 字节。计数只代表当前预览。',
        'Preview scope: ' + data.rows.length + ' loaded sources' + (data.truncated ? ' (truncated)' : '') + '; ' + preview.length + ' characters, ' + utf8Bytes(preview) + ' UTF-8 bytes. Counts describe this preview only.');
      generatedAt = now(); reviewed.checked = false; reviewed.disabled = clearPreview.disabled = false; enableActions();
      status.textContent = text('请检查预览并勾选确认。面板审核窗口为 10 分钟；来源数据变化后需重新生成。未知值保持未知，节点数不按来源求和。', 'Review the preview and confirm. The panel review window lasts 10 minutes; regenerate if source data changes. Unknown values stay unknown; source node counts are not summed.');
      const captured = ++generation;
      scheduleReviewExpiry(() => expireReview(captured), reviewWindow);
    });
    const run = async (kind, button) => {
      if (!current() || busy || !preview || !reviewed.checked || button.disabled) return;
      const age = now() - generatedAt;
      if (!Number.isFinite(age) || age < 0 || age >= reviewWindow || preview !== serialize(aggregate(dependencies.getSubs?.()), format, includeQuota)) {
        invalidate(); status.textContent = text('审核窗口已过期或来源数据已变化。请重新生成、检查并确认预览；尚未执行复制或下载。', 'The review window expired or source data changed. Regenerate, review and confirm the preview; nothing was copied or downloaded.');
        return;
      }
      const captured = preview, selectedFormat = format, token = ++operation, ownedFocus = document.activeElement === button;
      if (ownedFocus) busyFocus = { token, owned: true };
      setBusy(true);
      status.textContent = kind === 'copy' ? text('正在复制匿名快照…', 'Copying anonymous snapshot…') : text('正在准备匿名快照下载…', 'Preparing anonymous snapshot download…');
      try {
        const callback = kind === 'copy' ? dependencies.copyText : dependencies.downloadText;
        if (typeof callback !== 'function' || await callback(captured, selectedFormat === 'json' ? 'subscription-snapshot.json' : 'subscription-snapshot.txt', selectedFormat === 'json' ? 'application/json' : 'text/plain') === false) throw new Error('unavailable');
        if (current() && token === operation && captured === preview) status.textContent = kind === 'copy' ? text('匿名快照已复制。', 'Anonymous snapshot copied.') : text('匿名快照已交给浏览器下载。', 'Anonymous snapshot sent to the browser for download.');
      } catch {
        if (current() && token === operation && captured === preview) status.textContent = text('操作未完成；可选中预览手动复制，或检查浏览器下载/剪贴板权限后重试。', 'Action failed. Select the preview to copy manually, or check browser download/clipboard permissions and retry.');
      } finally {
        if (current() && token === operation && captured === preview) {
          setBusy(false);
          if (busyFocus?.token === token) {
            busyFocus = null;
            const active = document.activeElement;
            if (ownedFocus && (active === document.body || active === document.documentElement || !active?.isConnected) &&
                focusVisible(root) && focusVisible(button) && !document.hidden && document.visibilityState !== 'hidden') button.focus({ preventScroll: true });
          }
        }
      }
    };
    copy.addEventListener('click', () => run('copy', copy)); download.addEventListener('click', () => run('download', download));
    controls.append(formatLabel, quotaLabel); actions.append(generate, copy, download);
    actions.append(clearPreview);
    content.append(heading, note, controls, actions, output, previewInfo, privacy, reviewLabel);
    status.textContent = text('尚未生成快照；导出只读取当前已加载来源。', 'No snapshot generated; exports read only currently loaded sources.');
    if (focusKey) {
      const target = focusTarget(content, focusKey);
      (target && !target.disabled && (focusKey !== 'preview' || target.textContent) ? target : focusTarget(content, 'generate'))?.focus?.();
    }
  }

  function mount(parent) {
    clear(); root?.remove();
    if (!parent) return null;
    root = create('section', undefined, 'panel-share-v2'); root.setAttribute('aria-label', text('匿名分享快照工具', 'Anonymous share snapshot tool'));
    content = create('div'); status = create('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    root.append(content, status); parent.appendChild(root); update(); return root;
  }

  window.SubHubPanelSharePageV2 = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, aggregate, serialize, utf8Bytes });
})();
