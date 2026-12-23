'use strict';

(() => {
  let dependencies = {}, root = null, body = null, feedback = null, revision = 0, preview = null;
  const allowed = () => dependencies.authorized?.() === true;
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const create = (tag, value) => { const element = document.createElement(tag); if (value !== undefined) element.textContent = String(value); return element; };
  function aggregate(subscriptions) {
    const rows = [];
    for (const subscription of Array.isArray(subscriptions) ? subscriptions.slice(0, 100) : []) {
      if (!subscription || typeof subscription !== 'object' || Array.isArray(subscription)) continue;
      const traffic = subscription.traffic;
      const valid = traffic && count(traffic.total) && traffic.total > 0 && count(traffic.upload) && count(traffic.download) && count(traffic.upload + traffic.download);
      rows.push({ number: rows.length + 1, nodes: count(subscription.node_count) ? subscription.node_count : null,
        total: valid ? traffic.total : null, used: valid ? traffic.upload + traffic.download : null });
    }
    return rows;
  }
  function summary(rows, includeQuota = false) {
    const lines = [text('订阅匿名摘要（不是订阅链接）', 'Anonymous subscription summary (not a subscription link)'),
      includeQuota ? text('仅当前已加载的最多 100 个来源。所含字节为供应商配额快照，不是历史用量或平台额度。', 'Loaded sources only, up to 100. Included bytes are provider quota snapshots, not usage history or platform quotas.') : text('仅当前已加载的最多 100 个来源；流量配额默认隐藏。', 'Loaded sources only, up to 100; traffic quotas are hidden by default.')];
    for (const row of rows) lines.push(text('来源 ', 'Source ') + row.number + text(' · 节点 ', ' · Nodes ') + (row.nodes === null ? text('未知', 'Unknown') : row.nodes) + (includeQuota ? text(' · 已用/配额字节 ', ' · Used/quota bytes ') + (row.total === null ? text('未知', 'Unknown') : row.used + '/' + row.total) : ''));
    if (!rows.length) lines.push(text('暂无已加载来源。', 'No loaded sources.'));
    return lines.join('\n');
  }
  function clear() { revision++; preview = null; body?.replaceChildren(); if (feedback) feedback.textContent = ''; if (root) root.hidden = true; }
  function update() {
    revision++; preview = null;
    if (!root || !body) return;
    if (!allowed()) { clear(); return; }
    root.hidden = false; body.replaceChildren();
    body.appendChild(create('p', text('分享匿名摘要前先生成并检查预览。不会包含名称、地址、订阅链接或凭证；客户端导入请使用原有订阅链接工具。', 'Generate and inspect the anonymous preview before copying. No names, addresses, subscription links or credentials. Use the existing subscription-link tools for client import.')));
    const owner = dependencies.epoch?.(), render = revision;
    const current = () => allowed() && owner === dependencies.epoch?.() && render === revision;
    let includeQuota = false;
    const quotaLabel = create('label');
    const quota = create('input'); quota.type = 'checkbox'; quota.checked = false;
    quota.setAttribute('aria-describedby', 'panelShareCardQuotaNote');
    quotaLabel.append(quota, create('span', text('包含供应商配额快照（默认关闭）', 'Include provider quota snapshots (off by default)')));
    const quotaNote = create('p', text('配额快照可能透露使用情况；选择后仍需检查预览。', 'Quota snapshots may reveal usage; inspect the preview after opting in.'));
    quotaNote.id = 'panelShareCardQuotaNote';
    quota.addEventListener('change', () => {
      if (!current()) return;
      includeQuota = quota.checked;
      preview = null; output.textContent = ''; output.tabIndex = -1; copy.disabled = true;
      feedback.textContent = text('隐私范围已变化；请重新生成并检查预览。', 'Privacy scope changed; regenerate and inspect the preview.');
    });
    const actions = create('div'); actions.className = 'panel-share-card-actions';
    const generate = create('button', text('生成摘要预览', 'Generate summary preview')); generate.type = 'button'; generate.className = 'btn btn-ghost';
    const copy = create('button', text('复制已预览摘要', 'Copy previewed summary')); copy.type = 'button'; copy.className = 'btn btn-ghost'; copy.disabled = true;
    const output = create('pre'); output.tabIndex = -1; output.setAttribute('aria-label', text('匿名摘要预览', 'Anonymous summary preview'));
    generate.addEventListener('click', () => {
      if (!current()) return;
      preview = { text: summary(aggregate(dependencies.getSubs?.()), includeQuota) };
      output.textContent = preview.text; output.tabIndex = 0; copy.disabled = false;
      feedback.textContent = text('请检查预览；确认后可复制。', 'Inspect the preview, then copy when ready.');
    });
    copy.addEventListener('click', async () => {
      if (!current() || !preview || copy.disabled) return;
      const captured = preview, mounted = root, ownedFocus = document.activeElement === copy;
      let copied = false;
      copy.disabled = true;
      try {
        if (typeof dependencies.copyText !== 'function' || await dependencies.copyText(captured.text) === false) throw new Error('copy');
        copied = true;
        if (current() && preview === captured) feedback.textContent = text('匿名摘要已复制；不包含订阅链接。', 'Anonymous summary copied; it contains no subscription link.');
      } catch { if (current() && preview === captured) feedback.textContent = text('复制未完成，请选中预览文字手动复制。', 'Copy did not finish. Select the preview text and copy manually.'); }
      finally {
        if (current() && preview === captured) {
          copy.disabled = false;
          const active = document.activeElement, target = copied ? copy : output;
          const focusLost = !active || active === document.body || active === document.documentElement || active.isConnected === false;
          const dataCurrent = summary(aggregate(dependencies.getSubs?.()), includeQuota) === captured.text;
          const visible = mounted === root && mounted.isConnected !== false && !mounted.hidden &&
            !mounted.closest?.('[hidden], [inert], [aria-hidden="true"]') && mounted.getClientRects?.().length !== 0 &&
            !document.hidden && document.visibilityState !== 'hidden';
          if (ownedFocus && focusLost && dataCurrent && visible && target.isConnected !== false && !target.hidden && !target.disabled &&
              !target.closest?.('[hidden], [inert], [aria-hidden="true"]') && target.getClientRects?.().length !== 0) target.focus?.({ preventScroll: true });
        }
      }
    });
    actions.append(generate, copy); body.append(quotaLabel, quotaNote, actions, output);
    feedback.textContent = text('尚未生成摘要。', 'No summary generated.');
  }
  function mount(parent) {
    clear(); root?.remove();
    if (!parent) return null;
    root = create('section'); root.className = 'panel-share-card';
    const title = create('h2', text('订阅分享摘要卡片', 'Subscription summary card'));
    body = create('div'); feedback = create('p'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    root.append(title, body, feedback); parent.appendChild(root); update(); return root;
  }
  globalThis.SubHubPanelShareCard = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, aggregate });
})();
