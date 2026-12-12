'use strict';

(() => {
  let dependencies = {};
  let mask = null;
  let trigger = null;
  let content = null;
  let status = null;
  let closeButton = null;
  let heading = null;
  let owner = null;
  let origin = null;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const english = () => globalThis.SubHubI18n?.getLang() === 'en';
  const copy = (chinese, translated) => english() ? translated : chinese;
  const create = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  };
  const timestamp = value => {
    if (typeof value !== 'string' || value.length > 64) return NaN;
    const normalized = value.trim().replace(' ', 'T');
    return Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(normalized) ? normalized : normalized + '+08:00');
  };
  const history = node => (Array.isArray(node.history) ? node.history : []).slice(-14).filter(sample => sample &&
    (sample.ok === 0 || sample.ok === 1) && !['udp_unsupported', 'platform_restricted', 'dns'].includes(sample.reason) &&
    Number.isFinite(timestamp(sample.t)) && timestamp(sample.t) <= Date.now() + 300000);

  function selection() {
    const selected = dependencies.getSelected?.();
    const ids = selected instanceof Set || Array.isArray(selected) ? new Set(selected) : new Set();
    const nodes = dependencies.getNodes?.();
    const found = Array.isArray(nodes) ? nodes.slice(0, 5000).filter(node => node && ids.has(node.id)) : [];
    return { count: ids.size, nodes: found, valid: ids.size >= 2 && ids.size <= 4 && found.length === ids.size };
  }

  function close(restore = true) {
    if (!mask) return;
    const canRestore = restore && authorized() && owner === epoch();
    owner = null;
    mask.hidden = true;
    content.replaceChildren();
    status.textContent = '';
    if (typeof dependencies.closeDialogFocus === 'function') dependencies.closeDialogFocus(mask);
    if (canRestore && origin?.isConnected && !origin.closest?.('[hidden], [inert]')) origin.focus();
    origin = null;
  }

  function render(nodes) {
    content.replaceChildren();
    heading.textContent = copy('节点对比', 'Node comparison');
    closeButton.textContent = copy('关闭对比', 'Close comparison');
    for (const node of nodes) {
      const card = create('article', 'node-compare-card');
      card.appendChild(create('h3', '', typeof node.name === 'string' ? node.name.slice(0, 256) : copy('未命名节点', 'Unnamed node')));
      const rawQuality = globalThis.SubHubNodeQuality?.scoreNodeQuality(node);
      const quality = rawQuality && (globalThis.SubHubBusinessCopy?.translateQuality(rawQuality, english() ? 'en' : 'zh-CN') || rawQuality);
      const samples = history(node);
      const successes = samples.filter(sample => sample.ok === 1).length;
      const latency = typeof node.latency_ms === 'number' && Number.isFinite(node.latency_ms) && node.latency_ms >= 0 ? node.latency_ms + ' ms' : '—';
      const labels = { alive: copy('存活', 'Alive'), dead: copy('失效', 'Unavailable'), unknown: copy('未检测', 'Untested'), checking: copy('检测中', 'Probing') };
      const values = [
        [copy('质量评分', 'Quality score'), quality?.score == null ? copy('待评估', 'Unrated') : quality.score + ' / 100 · ' + quality.label],
        [copy('检测状态', 'Probe status'), Object.hasOwn(labels, node.status) ? labels[node.status] : labels.unknown],
        [copy('TCP 延迟', 'TCP latency'), latency],
        [copy('协议', 'Protocol'), typeof node.type === 'string' ? node.type : '—'],
        [copy('地区', 'Region'), dependencies.countryLabel?.(node.country || 'OTHER') || node.country || '—'],
        [copy('有效历史', 'Retained evidence'), samples.length ? copy(`${successes} 存活 / ${samples.length} 次`, `${successes} successful / ${samples.length} samples`) : copy('暂无有效样本', 'No valid samples')],
      ];
      const metadata = create('dl', 'node-compare-values');
      for (const [label, value] of values) metadata.append(create('dt', '', label), create('dd', '', value));
      card.appendChild(metadata);
      const reasons = create('ul', 'node-compare-reasons');
      for (const reason of quality?.reasons || [copy('评分不可用', 'Scoring unavailable')]) reasons.appendChild(create('li', '', reason));
      card.appendChild(reasons);
      content.appendChild(card);
    }
    status.textContent = copy('仅比较已加载节点；历史为最近最多 14 条有效 TCP 记录，不代表代理网速或长期可用率。', 'Only loaded nodes are compared. History covers at most 14 retained valid TCP observations, not proxy throughput or long-term availability.');
  }

  function update() {
    if (trigger) {
      trigger.hidden = !authorized();
      const selected = selection();
      trigger.disabled = !authorized() || !selected.valid;
      trigger.textContent = copy('对比所选（2–4 个）', 'Compare selected (2–4)');
      trigger.title = copy('选择 2 至 4 个已加载节点后对比，不会发起请求。', 'Select 2 to 4 loaded nodes to compare without requests.');
    }
    if (!mask || mask.hidden) return;
    if (!authorized() || owner !== epoch()) { close(false); return; }
    const selected = selection();
    if (!selected.valid) { close(); return; }
    render(selected.nodes);
  }

  function open() {
    if (!mask || !authorized()) return false;
    const selected = selection();
    if (!selected.valid) return false;
    const otherDialog = Array.from(document.querySelectorAll('[role="dialog"]')).some(node => !mask.contains(node) && !node.closest('[hidden]'));
    if (otherDialog) return false;
    owner = epoch();
    origin = document.activeElement;
    render(selected.nodes);
    mask.hidden = false;
    if (typeof dependencies.openDialogFocus === 'function') dependencies.openDialogFocus(mask, closeButton, null, () => close());
    else closeButton.focus();
    return true;
  }

  function mount(parent) {
    if (!parent || mask) return;
    trigger = create('button', 'btn btn-ghost btn-sm');
    trigger.type = 'button'; trigger.setAttribute('aria-haspopup', 'dialog'); trigger.addEventListener('click', open); parent.appendChild(trigger);
    mask = create('div', 'modal-mask node-compare-mask'); mask.hidden = true;
    const dialog = create('section', 'modal node-compare-dialog');
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'nodeCompareTitle');
    heading = create('h2', '', copy('节点对比', 'Node comparison')); heading.id = 'nodeCompareTitle';
    content = create('div', 'node-compare-grid');
    status = create('p', 'node-compare-note'); status.setAttribute('role', 'status');
    closeButton = create('button', 'btn btn-primary', copy('关闭对比', 'Close comparison')); closeButton.type = 'button'; closeButton.addEventListener('click', () => close());
    dialog.append(heading, content, status, closeButton); mask.appendChild(dialog); document.body.appendChild(mask);
    mask.addEventListener('click', event => { if (event.target === mask) close(); });
    mask.addEventListener('keydown', event => {
      if (!authorized() || owner !== epoch()) { close(false); return; }
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      else if (event.key === 'Tab' && !dependencies.openDialogFocus) { event.preventDefault(); closeButton.focus(); }
    });
    update();
    return trigger;
  }

  window.SubHubNodeCompare = Object.freeze({ bind(value) { close(false); dependencies = value || {}; }, mount, update, open, clear() { close(false); update(); } });
})();
