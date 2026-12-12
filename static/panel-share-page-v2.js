'use strict';

(() => {
  let dependencies = {}, root = null, content = null, status = null, revision = 0;
  let format = 'text', includeQuota = false;
  const allowed = () => dependencies.authorized?.() === true;
  const text = (zh, en) => globalThis.SubHubI18n?.getLang?.() === 'en' ? en : zh;
  const count = value => Number.isSafeInteger(value) && value >= 0;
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
    if (!sources.length) lines.push(text('暂无已加载来源。请先回到订阅页加载来源，再生成预览。', 'No loaded sources. Load sources on the subscriptions page, then generate a preview.'));
    return lines.join('\n');
  }

  function clear() {
    revision++; includeQuota = false; format = 'text'; content?.replaceChildren();
    if (status) status.textContent = '';
    if (root) root.hidden = true;
  }

  function update() {
    if (!root || !content) return;
    if (!allowed()) { clear(); return; }
    const owner = dependencies.epoch?.(), version = ++revision;
    const current = () => allowed() && owner === dependencies.epoch?.() && version === revision;
    root.hidden = false; content.replaceChildren();
    let preview = null;
    const heading = create('h3', text('分享快照导出', 'Share snapshot export'));
    const note = create('p', text('先选择格式和隐私范围，再生成、检查和复制。不会创建公开分享地址，也不会保存快照。', 'Choose format and privacy scope, then generate, review and copy. No public share address is created and no snapshot is saved.'));
    const controls = create('div', undefined, 'panel-share-v2-controls');
    const formatLabel = create('label', text('导出格式 ', 'Export format ')), select = create('select');
    for (const [value, label] of [['text', text('可读文本', 'Readable text')], ['json', text('匿名 JSON', 'Anonymous JSON')]]) {
      const option = create('option', label); option.value = value; select.appendChild(option);
    }
    select.value = format; formatLabel.appendChild(select);
    const quotaLabel = create('label', text('包含供应商配额快照 ', 'Include provider quota snapshots ')), checkbox = create('input');
    checkbox.type = 'checkbox'; checkbox.checked = includeQuota; quotaLabel.appendChild(checkbox);
    const actions = create('div', undefined, 'panel-share-v2-actions');
    const generate = create('button', text('生成预览', 'Generate preview'), 'btn btn-ghost');
    const copy = create('button', text('复制已检查快照', 'Copy reviewed snapshot'), 'btn btn-ghost');
    const download = create('button', text('下载已检查快照', 'Download reviewed snapshot'), 'btn btn-ghost');
    for (const button of [generate, copy, download]) button.type = 'button';
    copy.disabled = download.disabled = true;
    const output = create('pre', undefined, 'panel-share-v2-output'); output.tabIndex = 0;
    output.setAttribute('aria-label', text('匿名快照导出预览', 'Anonymous snapshot export preview'));
    const invalidate = () => {
      preview = null; output.textContent = ''; copy.disabled = download.disabled = true;
      status.textContent = text('选项已变化；请重新生成预览。', 'Options changed; generate a new preview.');
    };
    select.addEventListener('change', () => { if (current()) { format = select.value === 'json' ? 'json' : 'text'; invalidate(); } });
    checkbox.addEventListener('change', () => { if (current()) { includeQuota = checkbox.checked; invalidate(); } });
    generate.addEventListener('click', () => {
      if (!current()) return;
      preview = serialize(aggregate(dependencies.getSubs?.()), format, includeQuota); output.textContent = preview;
      copy.disabled = false; download.disabled = typeof dependencies.downloadText !== 'function';
      status.textContent = text('请检查预览后再复制或下载。未知值保持未知，节点数不按来源求和。', 'Review before copying or downloading. Unknown values stay unknown; source node counts are not summed.');
    });
    const run = async (kind, button) => {
      if (!current() || !preview || button.disabled) return;
      const captured = preview, selectedFormat = format; button.disabled = true;
      try {
        const callback = kind === 'copy' ? dependencies.copyText : dependencies.downloadText;
        if (typeof callback !== 'function' || await callback(captured, selectedFormat === 'json' ? 'subscription-snapshot.json' : 'subscription-snapshot.txt', selectedFormat === 'json' ? 'application/json' : 'text/plain') === false) throw new Error('unavailable');
        if (current() && captured === preview) status.textContent = kind === 'copy' ? text('匿名快照已复制。', 'Anonymous snapshot copied.') : text('匿名快照已交给浏览器下载。', 'Anonymous snapshot sent to the browser for download.');
      } catch {
        if (current()) status.textContent = text('操作未完成；可选中预览手动复制，或检查浏览器下载/剪贴板权限后重试。', 'Action failed. Select the preview to copy manually, or check browser download/clipboard permissions and retry.');
      } finally { if (current() && captured === preview) button.disabled = false; }
    };
    copy.addEventListener('click', () => run('copy', copy)); download.addEventListener('click', () => run('download', download));
    controls.append(formatLabel, quotaLabel); actions.append(generate, copy, download);
    content.append(heading, note, controls, actions, output);
    status.textContent = text('尚未生成快照；导出只读取当前已加载来源。', 'No snapshot generated; exports read only currently loaded sources.');
  }

  function mount(parent) {
    clear(); root?.remove();
    if (!parent) return null;
    root = create('section', undefined, 'panel-share-v2'); root.setAttribute('aria-label', text('匿名分享快照工具', 'Anonymous share snapshot tool'));
    content = create('div'); status = create('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    root.append(content, status); parent.appendChild(root); update(); return root;
  }

  window.SubHubPanelSharePageV2 = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, aggregate, serialize });
})();
