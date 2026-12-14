'use strict';

(() => {
  let dependencies = {}, root = null, content = null, output = null, feedback = null, heading = null;
  let includeQuota = false, preview = null, revision = 0;
  const allowed = () => dependencies.authorized?.() === true;
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (chinese, translated) => english() ? translated : chinese;
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const create = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = String(value);
    if (className) element.className = className;
    return element;
  };

  function rows(subscriptions = dependencies.getSubs?.()) {
    const result = [];
    for (const subscription of Array.isArray(subscriptions) ? subscriptions.slice(0, 100) : []) {
      if (!subscription || typeof subscription !== 'object' || Array.isArray(subscription)) continue;
      const traffic = subscription.traffic;
      const valid = traffic && count(traffic.total) && traffic.total > 0 && count(traffic.upload) && count(traffic.download) && count(traffic.upload + traffic.download);
      result.push({ number: result.length + 1, nodes: count(subscription.node_count) ? subscription.node_count : null,
        total: valid ? traffic.total : null, used: valid ? traffic.upload + traffic.download : null });
    }
    return result;
  }

  function build(values) {
    const lines = [
      text('订阅分享摘要（匿名预览；不是订阅链接）', 'Subscription share summary (anonymous preview; not a subscription link)'),
      text('仅当前已加载的最多 100 个来源；不含来源名称、节点名称、地址、令牌或凭证。', 'Only up to 100 currently loaded sources; no source or node names, addresses, tokens, or credentials.'),
      text('已加载来源：', 'Loaded sources: ') + values.length,
      text('节点数为当前供应商提供的快照；未知不补零。', 'Node counts are current supplier snapshots; unknown values are not treated as zero.'),
    ];
    if (includeQuota) {
      lines.push(text('流量为供应商配额快照，不是历史使用趋势、剩余流量保证或平台额度。', 'Traffic is a provider quota snapshot, not usage history, guaranteed remaining data, or a platform quota.'));
      for (const row of values) lines.push(text('匿名来源 ', 'Anonymous source ') + row.number + text(' · 节点 ', ' · Nodes ') + (row.nodes === null ? text('未知', 'Unknown') : row.nodes) + text(' · 已用/配额字节 ', ' · Used/quota bytes ') + (row.total === null ? text('未知', 'Unknown') : row.used + '/' + row.total));
    } else {
      lines.push(text('流量快照已隐藏。', 'Traffic snapshots are hidden.'));
      for (const row of values) lines.push(text('匿名来源 ', 'Anonymous source ') + row.number + text(' · 节点 ', ' · Nodes ') + (row.nodes === null ? text('未知', 'Unknown') : row.nodes));
    }
    if (!values.length) lines.push(text('暂无已加载来源。', 'No loaded sources.'));
    return lines.join('\n');
  }

  function clear() {
    revision++; preview = null; includeQuota = false;
    content?.replaceChildren(); output = null;
    if (feedback) feedback.textContent = '';
    if (root) root.hidden = true;
  }

  function render() {
    if (!root || !content) return;
    if (!allowed()) { clear(); return; }
    if (heading) heading.textContent = text('订阅分享摘要页', 'Subscription share summary page');
    const owner = dependencies.epoch?.(), version = ++revision;
    const current = () => allowed() && owner === dependencies.epoch?.() && version === revision;
    preview = null; output = null; content.replaceChildren(); root.hidden = false;
    content.appendChild(create('p', text('这是可复制的匿名摘要卡，不是可导入的订阅分享页或链接。订阅客户端请使用现有订阅导出；不要把账号凭证放入摘要。', 'This is a copyable anonymous summary card, not an importable subscription page or link. Use the existing subscription export for clients. Never put account credentials in a summary.')));
    const label = create('label', text('包含供应商流量配额快照 ', 'Include provider traffic quota snapshots '), 'panel-share-page-toggle');
    const toggle = create('input'); toggle.type = 'checkbox'; toggle.checked = includeQuota;
    toggle.addEventListener('change', () => {
      if (!current()) return;
      includeQuota = toggle.checked; preview = null;
      render();
      content.querySelector?.('input[type="checkbox"]')?.focus?.({ preventScroll: true });
      feedback.textContent = text('选项已变更；请重新生成并检查预览。', 'Option changed. Generate and inspect a new preview.');
    });
    label.appendChild(toggle); content.appendChild(label);
    const actions = create('div', undefined, 'panel-share-page-actions');
    const generate = create('button', text('生成预览', 'Generate preview'), 'btn btn-ghost'); generate.type = 'button';
    const copy = create('button', text('复制已检查摘要', 'Copy reviewed summary'), 'btn btn-ghost'); copy.type = 'button'; copy.disabled = true;
    output = create('pre', undefined, 'panel-share-page-output'); output.tabIndex = 0; output.setAttribute('aria-label', text('匿名分享摘要预览', 'Anonymous share summary preview'));
    let copying = false;
    generate.addEventListener('click', () => {
      if (!current() || copying) return;
      preview = build(rows()); output.textContent = preview; copy.disabled = false;
      feedback.textContent = text('检查预览确认没有敏感信息，再手动复制。', 'Review the preview for sensitive information before copying.');
    });
    copy.addEventListener('click', async () => {
      if (!current() || copying || !preview || copy.disabled) return;
      const captured = preview; copying = true; copy.disabled = generate.disabled = toggle.disabled = true;
      try {
        if (typeof dependencies.copyText !== 'function' || await dependencies.copyText(captured) === false) throw new Error('copy');
        if (current() && preview === captured) feedback.textContent = text('已复制匿名摘要；其中不是订阅链接。', 'Anonymous summary copied; it is not a subscription link.');
      } catch {
        if (current() && preview === captured) feedback.textContent = text('复制未完成；可选中预览文字手动复制。', 'Copy failed. Select the preview text and copy manually.');
      } finally {
        if (current() && preview === captured) {
          copying = false; generate.disabled = toggle.disabled = false; copy.disabled = false;
        }
      }
    });
    actions.append(generate, copy); content.append(actions, output);
    feedback.textContent = text('尚未生成预览。', 'No preview generated.');
  }

  function update() { if (!allowed()) { clear(); return; } render(); }
  function mount(parent) {
    clear(); root?.remove();
    if (!parent) return null;
    root = create('section', undefined, 'panel-share-page');
    root.setAttribute('aria-labelledby', 'panelSharePageTitle');
    heading = create('h2', text('订阅分享摘要页', 'Subscription share summary page')); heading.id = 'panelSharePageTitle';
    content = create('div'); feedback = create('p'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    root.append(heading, content, feedback); parent.appendChild(root); update(); return root;
  }

  window.SubHubPanelSharePage = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, aggregate: rows, build });
})();
