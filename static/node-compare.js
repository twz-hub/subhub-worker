'use strict';

(() => {
  let dependencies = {};
  let mask = null;
  let trigger = null;
  let content = null;
  let status = null;
  let closeButton = null;
  let copyButton = null;
  let heading = null;
  let owner = null;
  let origin = null;
  let copyOperation = 0;
  let copySignature = null;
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
  const displayName = value => typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 256)
    : '';
  const timestamp = value => {
    if (typeof value !== 'string' || value.length > 64) return NaN;
    const normalized = value.trim().replace(' ', 'T');
    return Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(normalized) ? normalized : normalized + '+08:00');
  };
  const history = node => (Array.isArray(node.history) ? node.history : []).slice(-14).filter(sample => sample &&
    (sample.ok === 0 || sample.ok === 1) && !['udp_unsupported', 'platform_restricted', 'dns'].includes(sample.reason) &&
    Number.isFinite(timestamp(sample.t)) && timestamp(sample.t) <= Date.now() + 300000);

  function radarData(input) {
    const node = input && typeof input === 'object' ? input : {};
    const samples = history(node);
    const latency = typeof node.latency_ms === 'number' && Number.isFinite(node.latency_ms) && node.latency_ms >= 0 ? node.latency_ms : null;
    return [
      { key: 'latency', value: latency === null ? null : Math.max(0, 100 - Math.min(1000, latency) / 10), raw: latency },
      { key: 'success', value: samples.length ? samples.filter(sample => sample.ok === 1).length / samples.length * 100 : null, raw: samples.length },
      { key: 'coverage', value: samples.length ? samples.length / 14 * 100 : null, raw: samples.length },
    ];
  }

  function renderRadar(node) {
    const axes = radarData(node);
    const labels = [copy('低延迟指数', 'Low-latency index'), copy('样本成功率', 'Sample success'), copy('历史覆盖', 'History coverage')];
    const figure = create('figure', 'node-compare-radar');
    if (axes.some(axis => axis.value !== null)) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 240 210');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', copy('三维 TCP 证据雷达图，等价数据见下方说明；缺失维度不绘制多边形', 'Three-axis TCP evidence radar; equivalent values follow. Missing axes prevent a polygon.'));
      const vectors = [[0, -68], [59, 34], [-59, 34]];
      const point = (index, value) => [120 + vectors[index][0] * value / 100, 92 + vectors[index][1] * value / 100];
      const element = (tag, attributes) => {
        const item = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [key, value] of Object.entries(attributes)) item.setAttribute(key, String(value));
        return item;
      };
      for (const level of [25, 50, 75, 100]) svg.appendChild(element('polygon', { points: vectors.map((vector, index) => point(index, level).join(',')).join(' '), class: 'node-radar-grid' }));
      axes.forEach((axis, index) => {
        const endpoint = point(index, 100);
        svg.appendChild(element('line', { x1: 120, y1: 92, x2: endpoint[0], y2: endpoint[1], class: 'node-radar-grid' }));
        const label = element('text', { x: index === 0 ? 120 : index === 1 ? 190 : 50, y: index === 0 ? 12 : 150, 'text-anchor': 'middle', class: 'node-radar-label' });
        label.textContent = labels[index]; svg.appendChild(label);
      });
      if (axes.every(axis => axis.value !== null)) svg.appendChild(element('polygon', { points: axes.map((axis, index) => point(index, axis.value).join(',')).join(' '), class: 'node-radar-area' }));
      axes.forEach((axis, index) => {
        if (axis.value === null) return;
        const position = point(index, axis.value);
        svg.appendChild(element('circle', { cx: position[0], cy: position[1], r: 4, class: 'node-radar-point' }));
      });
      figure.appendChild(svg);
    }
    const values = create('ul', 'node-radar-values');
    axes.forEach((axis, index) => values.appendChild(create('li', '', labels[index] + ': ' + (axis.value === null ? copy('未知', 'Unknown') : Math.round(axis.value) + '%'))));
    figure.appendChild(values);
    figure.appendChild(create('figcaption', '', copy('延迟指数 = max(0, 100 − TCP毫秒/10)，1000ms及以上为0；成功率仅有效样本；覆盖率为有效样本/14。缺失不作0，不绘制完整面。均为保留证据，不代表带宽或长期可用率。', 'Latency index = max(0, 100 − TCP ms/10), reaching 0 at 1000 ms. Success uses valid samples; coverage is valid samples/14. Missing data is unknown and prevents a filled shape. Retained evidence does not measure bandwidth or long-term availability.')));
    return figure;
  }

  function selection() {
    const selected = dependencies.getSelected?.();
    const ids = selected instanceof Set || Array.isArray(selected) ? new Set(selected) : new Set();
    const nodes = dependencies.getNodes?.();
    const found = Array.isArray(nodes) ? nodes.slice(0, 5000).filter(node => node && ids.has(node.id)) : [];
    return { count: ids.size, nodes: found, valid: ids.size >= 2 && ids.size <= 4 && found.length === ids.size };
  }

  function medianLatency(nodes) {
    const values = nodes.map(node => node?.latency_ms).filter(value => typeof value === 'number' && Number.isFinite(value) && value >= 0).sort((left, right) => left - right);
    if (!values.length) return null;
    const middle = Math.floor(values.length / 2);
    return values.length % 2 ? values[middle] : values[middle - 1] / 2 + values[middle] / 2;
  }

  const latencyText = value => Number.isInteger(value) ? String(value) : value.toFixed(1);

  function close(restore = true) {
    if (!mask) return;
    const canRestore = restore && authorized() && owner === epoch();
    copyOperation++;
    copyButton.disabled = false;
    copyButton.removeAttribute?.('aria-busy');
    copySignature = null;
    owner = null;
    mask.hidden = true;
    content.replaceChildren();
    status.textContent = '';
    if (typeof dependencies.closeDialogFocus === 'function') dependencies.closeDialogFocus(mask);
    if (canRestore && origin?.isConnected && !origin.closest?.('[hidden], [inert]')) origin.focus();
    origin = null;
  }

  function render(nodes) {
    const nextCopySignature = JSON.stringify([english() ? 'en' : 'zh-CN', nodes.map(node => [node?.id, displayName(node?.name), Number.isFinite(node?.latency_ms) ? node.latency_ms : null])]);
    if (copySignature !== null && copySignature !== nextCopySignature) {
      copyOperation++;
      copyButton.disabled = false;
      copyButton.removeAttribute?.('aria-busy');
    }
    copySignature = nextCopySignature;
    content.replaceChildren();
    heading.textContent = copy('节点对比', 'Node comparison');
    closeButton.textContent = copy('关闭对比', 'Close comparison');
    const baselineLatency = medianLatency(nodes);
    const scores = nodes.map(node => {
      const result = globalThis.SubHubNodeQuality?.scoreNodeQuality(node);
      return result && Number.isFinite(result.score) ? result.score : null;
    });
    for (const node of nodes) {
      const card = create('article', 'node-compare-card');
      card.tabIndex = 0;
      card.setAttribute('aria-label', copy('节点对比卡片，可用左右方向键切换', 'Node comparison card; use arrow keys to move between cards'));
      card.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const cards = Array.from(content.querySelectorAll?.('.node-compare-card') || []);
        const index = cards.indexOf(card);
        if (index < 0 || !cards.length) return;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? cards.length - 1
          : Math.max(0, Math.min(cards.length - 1, index + (event.key === 'ArrowRight' ? 1 : -1)));
        event.preventDefault();
        cards[next].focus();
      });
      card.appendChild(create('h3', '', displayName(node.name) || copy('未命名节点', 'Unnamed node')));
      const rawQuality = globalThis.SubHubNodeQuality?.scoreNodeQuality(node);
      const quality = rawQuality && (globalThis.SubHubBusinessCopy?.translateQuality(rawQuality, english() ? 'en' : 'zh-CN') || rawQuality);
      const scorePosition = Number.isFinite(quality?.score) ? 1 + scores.filter(score => score !== null && score > quality.score).length : null;
      const rank = scorePosition ? copy(`第 ${scorePosition} / ${scores.length}`, `Rank ${scorePosition} / ${scores.length}`) : copy('评分未知', 'Score unknown');
      const samples = history(node);
      const successes = samples.filter(sample => sample.ok === 1).length;
      const latency = typeof node.latency_ms === 'number' && Number.isFinite(node.latency_ms) && node.latency_ms >= 0 ? node.latency_ms + ' ms' : '—';
      const latencyDelta = baselineLatency === null || !Number.isFinite(node.latency_ms) || node.latency_ms < 0
        ? copy('未知', 'Unknown')
        : node.latency_ms === baselineLatency ? copy('与中位数相同', 'At selected median')
          : copy(`较所选中位数${node.latency_ms < baselineLatency ? '快' : '慢'} ${latencyText(Math.abs(node.latency_ms - baselineLatency))} ms`,
            `${node.latency_ms < baselineLatency ? 'Faster' : 'Slower'} than selected median by ${latencyText(Math.abs(node.latency_ms - baselineLatency))} ms`);
      const labels = { alive: copy('存活', 'Alive'), dead: copy('失效', 'Unavailable'), unknown: copy('未检测', 'Untested'), checking: copy('检测中', 'Probing') };
      const values = [
        [copy('质量评分', 'Quality score'), quality?.score == null ? copy('待评估', 'Unrated') : quality.score + ' / 100 · ' + quality.label],
        [copy('所选中评分位置', 'Selected-set score position'), rank],
        [copy('检测状态', 'Probe status'), Object.hasOwn(labels, node.status) ? labels[node.status] : labels.unknown],
        [copy('TCP 延迟', 'TCP latency'), latency],
        [copy('相对所选节点中位数', 'Vs. selected-node median'), latencyDelta],
        [copy('协议', 'Protocol'), typeof node.type === 'string' ? node.type : '—'],
        [copy('地区', 'Region'), dependencies.countryLabel?.(node.country || 'OTHER') || node.country || '—'],
        [copy('有效历史', 'Retained evidence'), samples.length ? copy(`${successes} 存活 / ${samples.length} 次`, `${successes} successful / ${samples.length} samples`) : copy('暂无有效样本', 'No valid samples')],
      ];
      const metadata = create('dl', 'node-compare-values');
      for (const [label, value] of values) metadata.append(create('dt', '', label), create('dd', '', value));
      card.appendChild(metadata);
      card.appendChild(renderRadar(node));
      const reasons = create('ul', 'node-compare-reasons');
      for (const reason of quality?.reasons || [copy('评分不可用', 'Scoring unavailable')]) reasons.appendChild(create('li', '', reason));
      card.appendChild(reasons);
      content.appendChild(card);
    }
    status.textContent = copy('延迟基准仅取当前所选且有有效延迟值的节点中位数；仅比较已加载节点，历史为最近最多 14 条有效 TCP 记录，不代表代理网速或长期可用率。', 'The latency baseline is the median among selected nodes with valid latency values. Only loaded nodes are compared; history covers at most 14 retained valid TCP observations, not proxy throughput or long-term availability.');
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

  async function copySummary() {
    if (!authorized() || owner !== epoch() || !copyButton) return;
    const selected = selection();
    if (!selected.valid) return;
    const operation = ++copyOperation;
    const current = () => operation === copyOperation && authorized() && owner === epoch() && !mask.hidden;
    const restoreFocus = document.activeElement === copyButton;
    copyButton.disabled = true; copyButton.setAttribute('aria-busy', 'true');
    const value = selected.nodes.map(node => `${displayName(node.name) || copy('未命名节点', 'Unnamed node')}: ${Number.isFinite(node.latency_ms) ? node.latency_ms + ' ms' : copy('未知', 'Unknown')}`).join('\n');
    try {
      const write = dependencies.copyText || globalThis.navigator?.clipboard?.writeText?.bind(globalThis.navigator.clipboard);
      if (!write || await write(value) === false) throw new Error('clipboard_unavailable');
      if (current()) status.textContent = copy('对比摘要已复制。', 'Comparison summary copied.');
    } catch { if (current()) status.textContent = copy('复制未完成，请检查剪贴板权限。', 'Copy failed; check clipboard permission.'); }
    finally {
      if (current()) {
        copyButton.disabled = false;
        copyButton.removeAttribute?.('aria-busy');
        const active = document.activeElement;
        const focusLost = restoreFocus && (!active || active === document.body || active === document.documentElement || active.isConnected === false);
        const visible = !document.hidden && document.visibilityState !== 'hidden' && copyButton.isConnected !== false &&
          !copyButton.hidden && !copyButton.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
          (typeof copyButton.getClientRects !== 'function' || copyButton.getClientRects().length > 0);
        if (focusLost && visible) copyButton.focus?.({ preventScroll: true });
      }
    }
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
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'nodeCompareTitle'); dialog.setAttribute('aria-describedby', 'nodeCompareStatus');
    heading = create('h2', '', copy('节点对比', 'Node comparison')); heading.id = 'nodeCompareTitle';
    content = create('div', 'node-compare-grid');
    status = create('p', 'node-compare-note'); status.id = 'nodeCompareStatus'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
    closeButton = create('button', 'btn btn-primary', copy('关闭对比', 'Close comparison')); closeButton.type = 'button'; closeButton.addEventListener('click', () => close());
    copyButton = create('button', 'btn btn-ghost', copy('复制对比摘要', 'Copy comparison summary')); copyButton.type = 'button'; copyButton.addEventListener('click', copySummary);
    dialog.append(heading, content, status, copyButton, closeButton); mask.appendChild(dialog); document.body.appendChild(mask);
    mask.addEventListener('click', event => { if (event.target === mask) close(); });
    mask.addEventListener('keydown', event => {
      if (!authorized() || owner !== epoch()) { close(false); return; }
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      else if (event.key === 'Tab' && !dependencies.openDialogFocus) {
        const focusable = Array.from(dialog.querySelectorAll?.('button, input, select, textarea, summary, a[href], [tabindex]') || [])
          .filter(item => !item.disabled && !item.hidden && item.tabIndex >= 0);
        if (!focusable.length) { event.preventDefault(); return; }
        const current = document.activeElement;
        const index = focusable.indexOf(current);
        if (event.shiftKey && (index <= 0 || index === -1)) { event.preventDefault(); focusable[focusable.length - 1].focus(); }
        else if (!event.shiftKey && (index === focusable.length - 1 || index === -1)) { event.preventDefault(); focusable[0].focus(); }
      }
    });
    update();
    return trigger;
  }

  window.SubHubNodeCompare = Object.freeze({ bind(value) { close(false); dependencies = value || {}; }, mount, update, open, radarData, medianLatency, clear() { close(false); update(); } });
})();
