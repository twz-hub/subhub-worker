'use strict';

(() => {
  const MAX_NODES = 4;
  const MAX_HISTORY = 14;
  let dependencies = {};
  let root = null;
  let panel = null;
  let content = null;
  let trigger = null;
  let closeButton = null;
  let copyButton = null;
  let heading = null;
  let status = null;
  let owner = null;
  let origin = null;
  let viewOptions = {};
  let copyRequest = 0;
  let selectionStatus = null;

  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (zh, en) => english() ? en : zh;
  const create = (tag, className, value) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = String(value);
    return node;
  };
  const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const timestamp = value => {
    if (typeof value !== 'string' || value.length > 64) return NaN;
    const normalized = value.trim().replace(' ', 'T');
    return Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(normalized) ? normalized : normalized + '+08:00');
  };
  const samples = node => (Array.isArray(node?.history) ? node.history : []).slice(-MAX_HISTORY)
    .filter(entry => entry && (entry.ok === 0 || entry.ok === 1) &&
      !['dns', 'udp_unsupported', 'platform_restricted'].includes(entry.reason) &&
      Number.isFinite(timestamp(entry.t)) && timestamp(entry.t) <= Date.now() + 300000);

  function summarize(nodes) {
    const list = Array.isArray(nodes) && nodes.length >= 2 && nodes.length <= MAX_NODES ? nodes : [];
    return list.map((node, index) => {
      const item = node && typeof node === 'object' ? node : {};
      const history = samples(item);
      const successes = history.filter(entry => entry.ok === 1).length;
      const quality = globalThis.SubHubNodeQuality?.scoreNodeQuality?.(item);
      const score = Number.isFinite(quality?.score) && quality.score >= 0 && quality.score <= 100 ? quality.score : null;
      const latency = finite(item.latency_ms) ? item.latency_ms : null;
      const name = typeof item.name === 'string'
        ? item.name.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 256)
        : '';
      return Object.freeze({
        id: typeof item.id === 'string' ? item.id.slice(0, 128) : String(index),
        name: name || text('未命名节点', 'Unnamed node'),
        protocol: typeof item.type === 'string' && item.type.length <= 32 ? item.type : null,
        region: typeof item.country === 'string' && item.country.length <= 32 ? (dependencies.countryLabel?.(item.country) || item.country) : null,
        status: ['alive', 'dead', 'checking', 'unknown'].includes(item.status) ? item.status : 'unknown',
        latency,
        quality: score,
        samples: history.length,
        successRate: history.length >= 3 ? successes / history.length * 100 : null,
      });
    });
  }

  function uniqueNames(names) {
    const counts = new Map();
    names.forEach(name => counts.set(name, (counts.get(name) || 0) + 1));
    const reserved = new Set(names), used = new Set();
    return names.map((name, index) => {
      let label = name;
      if (counts.get(name) > 1) {
        label = `${name} (${index + 1})`;
        while (reserved.has(label) || used.has(label)) label += ` (${index + 1})`;
      }
      used.add(label);
      return label;
    });
  }

  function displayValue(key, value) {
    if (!finite(value)) return value;
    if (key === 'quality') return Math.round(value);
    if (key === 'latency' || key === 'successRate') return Math.round(value * 10) / 10;
    return value;
  }

  const valueText = (key, value) => {
    if (value === null || value === undefined) return text('未知', 'Unknown');
    if (key === 'latency') return `${displayValue(key, value)} ms`;
    if (key === 'quality') return `${displayValue(key, value)} / 100`;
    if (key === 'successRate') return `${displayValue(key, value)}%`;
    if (key === 'samples') return `${value}`;
    const labels = {
      alive: text('存活', 'Alive'), dead: text('失效', 'Unavailable'), checking: text('检测中', 'Probing'), unknown: text('未检测', 'Untested'),
    };
    return labels[value] || String(value);
  };

  function metricRows() {
    return [
      ['quality', text('质量评分', 'Quality score'), value => value === null ? null : value],
      ['successRate', text('历史成功率', 'History success'), value => value === null ? null : value],
      ['latency', text('TCP 延迟', 'TCP latency'), value => value === null ? null : value],
      ['samples', text('有效样本', 'Valid samples'), value => value === null ? null : value],
      ['status', text('测活状态', 'Probe status'), value => value],
      ['protocol', text('协议', 'Protocol'), value => value],
      ['region', text('地区', 'Region'), value => value],
    ];
  }

  function bestIndices(values, key) {
    if (!['quality', 'successRate', 'latency'].includes(key)) return new Set();
    const known = values.map((value, index) => [value, index]).filter(([value]) => finite(value));
    if (known.length < 2) return new Set();
    const target = key === 'latency' ? Math.min(...known.map(item => item[0])) : Math.max(...known.map(item => item[0]));
    return new Set(known.filter(item => item[0] === target).map(item => item[1]));
  }

  function delta(key, value, baseline) {
    if (!['quality', 'successRate', 'latency'].includes(key) || !finite(value) || !finite(baseline)) return null;
    const difference = Math.round((displayValue(key, value) - displayValue(key, baseline)) * 10) / 10;
    if (difference === 0) return text('与基准相同', 'Same as reference');
    const amount = `${difference > 0 ? '+' : ''}${difference}`;
    if (key === 'latency') {
      const magnitude = `${Math.abs(difference)} ms`;
      return difference < 0
        ? text(`较基准低 ${magnitude}`, `${magnitude} lower than reference`)
        : text(`较基准高 ${magnitude}`, `${magnitude} higher than reference`);
    }
    if (key === 'successRate') return text(`较基准 ${amount} 个百分点`, `${amount} percentage points vs reference`);
    return text(`较基准 ${amount} 分`, `${amount} points vs reference`);
  }

  function render(container, nodes, options = {}) {
    if (!container?.appendChild) return null;
    const values = summarize(nodes);
    container.replaceChildren?.();
    if (values.length < 2) {
      const empty = create('p', 'node-compare-v2-empty', text('请选择至少两个已加载节点进行对比。', 'Select at least two loaded nodes to compare.'));
      empty.setAttribute('role', 'status'); container.appendChild(empty); return empty;
    }
    const wrapper = create('div', 'node-compare-v2-view');
    const displayNames = uniqueNames(values.map(item => item.name));
    const baselineIndex = Number.isInteger(options.baselineIndex) && options.baselineIndex >= 0 && options.baselineIndex < values.length ? options.baselineIndex : 0;
    const controls = create('div', 'node-compare-v2-controls');
    const filterLabel = create('label', 'node-compare-v2-filter');
    const filter = create('input'); filter.type = 'checkbox'; filter.checked = options.onlyChanges === true;
    filter.setAttribute('aria-label', text('只显示不同项', 'Show differences only'));
    const rerender = (next, focusClass) => {
      if (container === content) viewOptions = next;
      if (container === content) invalidateCopy();
      const rendered = render(container, nodes, next);
      const control = focusClass === 'filter' ? rendered?.querySelector?.('input') : rendered?.querySelector?.('select');
      control?.focus();
    };
    filter.addEventListener('change', () => rerender({ ...options, baselineIndex, onlyChanges: filter.checked }, 'filter'));
    filterLabel.append(filter, create('span', '', text('只显示不同项', 'Show differences only')));
    const referenceLabel = create('label', 'node-compare-v2-reference');
    referenceLabel.appendChild(create('span', '', text('比较基准', 'Reference node')));
    const reference = create('select');
    reference.setAttribute('aria-label', text('比较基准节点', 'Reference node'));
    values.forEach((item, index) => {
      const option = create('option', '', displayNames[index]); option.value = String(index); option.selected = index === baselineIndex; reference.appendChild(option);
    });
    reference.value = String(baselineIndex);
    reference.addEventListener('change', () => rerender({ ...options, baselineIndex: Number(reference.value) }, 'reference'));
    referenceLabel.appendChild(reference); controls.append(filterLabel, referenceLabel); wrapper.appendChild(controls);
    const comparisonNote = create('p', 'node-compare-v2-summary', text(`以「${displayNames[baselineIndex]}」为基准；差值仅计算双方均已知的指标。`, `Reference: ${displayNames[baselineIndex]}. Deltas require known values for both nodes.`));
    comparisonNote.setAttribute('role', 'status'); wrapper.appendChild(comparisonNote);
    const legend = create('p', 'node-compare-v2-legend');
    legend.setAttribute('role', 'note');
    legend.append(create('span', 'node-compare-v2-legend-best', text('最佳', 'Best available')), create('span', '', text('仅在已知值中标记', 'among known values only')), create('span', 'node-compare-v2-legend-unknown', text('未知', 'Unknown')), create('span', '', text('不会按 0 参与比较', 'is never treated as zero')));
    wrapper.appendChild(legend);
    const coverage = create('section', 'node-compare-v2-coverage');
    coverage.setAttribute('aria-label', text('比较证据覆盖', 'Comparison evidence coverage'));
    coverage.appendChild(create('h3', '', text('比较证据覆盖', 'Comparison evidence coverage')));
    coverage.appendChild(create('p', '', text('仅统计质量、历史成功率和 TCP 延迟的可用字段，不是新评分；历史成功率至少需要 3 个有效样本。', 'Counts available quality, history success and TCP latency fields only, not a new score. History success requires at least 3 valid samples.')));
    const coverageList = create('ul');
    const comparableMetrics = metricRows().slice(0, 3);
    for (const [index, item] of values.entries()) {
      const missing = comparableMetrics.filter(([key]) => item[key] === null || values[baselineIndex][key] === null).map(([, label]) => label);
      const summary = index === baselineIndex
        ? text(`已知指标 ${3 - missing.length}/3`, `Known metrics ${3 - missing.length}/3`)
        : text(`与基准可比 ${3 - missing.length}/3`, `Comparable with reference ${3 - missing.length}/3`);
      const entry = create('li');
      entry.append(create('strong', '', displayNames[index]), create('span', '', summary));
      if (missing.length) entry.appendChild(create('span', '', text('证据不足：', 'Insufficient evidence: ') + missing.join('、')));
      coverageList.appendChild(entry);
    }
    coverage.appendChild(coverageList); wrapper.appendChild(coverage);
    const table = create('table', 'node-compare-v2-table');
    table.setAttribute('aria-label', text('节点并排比较', 'Side-by-side node comparison'));
    const caption = create('caption', '', text('仅展示现有节点字段；未知值不会被当作零。', 'Existing node fields only; unknown values are not treated as zero.'));
    table.appendChild(caption);
    const head = create('thead'); const headRow = create('tr'); headRow.appendChild(create('th', '', text('指标', 'Metric')));
    for (const [index, item] of values.entries()) {
      const th = create('th', 'node-compare-v2-node', displayNames[index]); th.scope = 'col';
      if (index === baselineIndex) th.appendChild(create('span', 'node-compare-v2-reference-badge', text('基准', 'Reference')));
      headRow.appendChild(th);
    }
    head.appendChild(headRow); table.appendChild(head);
    const body = create('tbody'); const onlyChanges = options.onlyChanges === true;
    for (const [key, label] of metricRows()) {
      const raw = values.map(item => item[key]);
      const displayed = raw.map(value => displayValue(key, value));
      if (onlyChanges && displayed.every(value => value !== null && value === displayed[0])) continue;
      const row = create('tr'); const rowHeader = create('th', '', label); rowHeader.scope = 'row'; row.appendChild(rowHeader);
      const best = bestIndices(displayed, key);
      raw.forEach((value, index) => {
        const cell = create('td', best.has(index) ? 'is-best' : '', valueText(key, value));
        if (best.has(index)) {
          cell.setAttribute('aria-label', valueText(key, value) + ' · ' + text('当前最佳', 'best available'));
          cell.appendChild(create('span', 'node-compare-v2-best-badge', text('最佳', 'Best')));
        }
        const difference = index === baselineIndex ? null : delta(key, value, raw[baselineIndex]);
        if (difference !== null) {
          cell.appendChild(create('span', 'node-compare-v2-delta', difference));
          if (best.has(index)) cell.setAttribute('aria-label', `${valueText(key, value)} · ${text('当前最佳', 'best available')} · ${difference}`);
        }
        row.appendChild(cell);
      });
      body.appendChild(row);
    }
    if (!body.children.length) {
      const emptyRow = create('tr'); const emptyCell = create('td', 'node-compare-v2-empty', text('所选节点的已展示指标相同；取消“只显示不同项”可查看全部证据。', 'All displayed metrics match. Turn off differences only to inspect all evidence.'));
      emptyCell.colSpan = values.length + 1; emptyCell.setAttribute('role', 'status'); emptyRow.appendChild(emptyCell); body.appendChild(emptyRow);
    }
    table.appendChild(body); wrapper.appendChild(table);
    const note = create('p', 'node-compare-v2-note', text('最佳仅在本次所选节点的已知值中标记；历史指标只检查节点保留的最近最多 14 条记录，DNS、UDP 与平台跳过记录不参与。该证据不代表带宽或长期可用率。', 'Best marks only known values among this selection. History checks only the latest up to 14 records retained by each node; DNS, UDP and platform-skipped records are excluded. This is not throughput or long-term availability.'));
    note.setAttribute('role', 'note'); wrapper.appendChild(note); container.appendChild(wrapper); return wrapper;
  }

  function textSummary(nodes, options = {}) {
    const values = summarize(nodes);
    if (values.length < 2) return '';
    const cleanedNames = values.map(item => item.name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 256));
    const names = uniqueNames(cleanedNames);
    const baselineIndex = Number.isInteger(options.baselineIndex) && options.baselineIndex >= 0 && options.baselineIndex < values.length ? options.baselineIndex : 0;
    const labels = Object.fromEntries(metricRows().map(([key, label]) => [key, label]));
    const lines = [text('节点对比摘要', 'Node comparison summary'), `${text('比较基准', 'Reference')}: ${names[baselineIndex]}`];
    for (const [key] of metricRows()) {
      lines.push(`${labels[key]}:`);
      values.forEach((item, index) => {
        const difference = index === baselineIndex ? null : delta(key, item[key], values[baselineIndex][key]);
        const parts = [names[index], valueText(key, item[key])];
        if (difference) parts.push(difference);
        lines.push(`- ${parts.join(' · ')}`);
      });
    }
    lines.push(text('仅包含当前已加载节点字段；未知值不会被当作零。', 'Loaded node fields only; unknown values are not treated as zero.'));
    return lines.join('\n');
  }

  function selected() {
    const ids = dependencies.getSelected?.();
    const selectedIds = ids instanceof Set || Array.isArray(ids) ? new Set(ids) : new Set();
    if (selectedIds.size < 2 || selectedIds.size > MAX_NODES) return [];
    const nodes = dependencies.getNodes?.();
    const list = Array.isArray(nodes) ? nodes.slice(0, 5000).filter(node => node && selectedIds.has(node.id)) : [];
    return list.length === selectedIds.size && new Set(list.map(node => node.id)).size === selectedIds.size ? list : [];
  }

  function close(restore = true) {
    if (!panel) return;
    invalidateCopy();
    const canRestore = restore && authorized() && owner === epoch();
    panel.hidden = true; owner = null; viewOptions = {}; content?.replaceChildren(); status && (status.textContent = '');
    dependencies.closeDialogFocus?.(panel);
    if (canRestore && origin?.isConnected && !origin.closest?.('[hidden], [inert]')) origin.focus();
    origin = null;
  }

  function orderedColumns(list) {
    if (list.length !== viewOptions.columnIds.length) return null;
    const columns = viewOptions.columnIds.map(id => list.find(node => node.id === id));
    return columns.includes(undefined) ? null : columns;
  }

  function invalidateCopy() {
    copyRequest++;
    if (copyButton) copyButton.disabled = false;
  }

  function update() {
    if (!trigger) return;
    trigger.hidden = !authorized();
    const selectedIds = dependencies.getSelected?.();
    const selectionCount = selectedIds instanceof Set || Array.isArray(selectedIds) ? new Set(selectedIds).size : 0;
    const list = trigger.hidden ? [] : selected();
    trigger.disabled = !list.length;
    trigger.textContent = text('节点对比（2–4 个）', 'Compare (2–4)');
    if (selectionStatus) {
      selectionStatus.textContent = trigger.hidden ? '' : selectionCount === 1
        ? text('再选择 1 个已加载节点即可开始对比。', 'Select 1 more loaded node to compare.')
        : selectionCount > MAX_NODES
          ? text(`对比最多支持 ${MAX_NODES} 个节点；当前选择 ${selectionCount} 个，请取消多选后重试。`, `Compare supports up to ${MAX_NODES} nodes; ${selectionCount} are selected. Deselect some nodes and try again.`)
          : '';
      selectionStatus.hidden = !selectionStatus.textContent;
    }
    if (panel.hidden) return;
    if (trigger.hidden || owner !== epoch()) return close(false);
    const columns = orderedColumns(list);
    if (!columns) return close();
    invalidateCopy();
    const focused = ['input', 'select'].find(tag => content.querySelector(tag) === document.activeElement);
    render(content, columns, viewOptions);
    if (focused) content.querySelector(focused)?.focus();
    status.textContent = text('仅使用当前已加载节点字段，不发起请求。', 'Uses loaded node fields only; no request is made.');
  }

  function open() {
    if (!panel || !authorized()) return false;
    const list = selected();
    if (!list.length) return false;
    viewOptions = { columnIds: list.map(node => node.id) };
    owner = epoch(); origin = document.activeElement; panel.hidden = false; render(content, list, viewOptions);
    dependencies.openDialogFocus?.(panel, closeButton, null, () => close());
    if (!dependencies.openDialogFocus) closeButton.focus();
    return true;
  }

  function mount(parent) {
    if (!parent || trigger) return trigger;
    trigger = create('button', 'btn btn-ghost btn-sm', text('节点对比（2–4 个）', 'Compare (2–4)')); trigger.type = 'button'; trigger.setAttribute('aria-haspopup', 'dialog'); trigger.addEventListener('click', open); parent.appendChild(trigger);
    selectionStatus = create('p', 'node-compare-v2-selection-status'); selectionStatus.setAttribute('role', 'status'); selectionStatus.setAttribute('aria-live', 'polite'); selectionStatus.setAttribute('aria-atomic', 'true'); selectionStatus.hidden = true; parent.appendChild(selectionStatus);
    panel = create('div', 'modal-mask node-compare-v2-mask'); panel.hidden = true;
    const dialog = create('section', 'modal node-compare-v2-dialog'); dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
    heading = create('h2', '', text('节点对比', 'Node comparison')); heading.id = 'nodeCompareV2Title'; dialog.setAttribute('aria-labelledby', heading.id);
    content = create('div', 'node-compare-v2-content'); content.tabIndex = 0; content.setAttribute('aria-label', text('节点对比内容，可横向滚动', 'Node comparison content; horizontally scrollable'));
    status = create('p', 'node-compare-v2-status'); status.setAttribute('role', 'status'); closeButton = create('button', 'btn btn-primary', text('关闭', 'Close')); closeButton.type = 'button'; closeButton.addEventListener('click', () => close());
    copyButton = create('button', 'btn btn-ghost', text('复制对比摘要', 'Copy comparison summary')); copyButton.type = 'button';
    copyButton.addEventListener('click', async () => {
      if (!panel || panel.hidden || copyButton.disabled) return;
      if (!authorized() || owner !== epoch()) return close(false);
      const columns = orderedColumns(selected());
      if (!columns) return close();
      const summary = textSummary(columns, viewOptions);
      if (!summary) return;
      if (!globalThis.navigator?.clipboard?.writeText) {
        status.textContent = text('此浏览器不支持剪贴板；可手动选择对比内容复制。', 'Clipboard is unavailable; select and copy the comparison manually.');
        return;
      }
      const request = ++copyRequest;
      const copyOwner = owner, transferFocus = document.activeElement === copyButton;
      const current = () => {
        if (request !== copyRequest || panel.hidden || !authorized() || owner !== copyOwner || copyOwner !== epoch()) return false;
        const columns = orderedColumns(selected());
        return columns && textSummary(columns, viewOptions) === summary;
      };
      copyButton.disabled = true;
      try {
        await globalThis.navigator.clipboard.writeText(summary);
        if (current()) status.textContent = text('对比摘要已复制。', 'Comparison summary copied.');
      } catch {
        if (current()) status.textContent = text('复制失败；请手动选择对比内容复制。', 'Copy failed; select and copy the comparison manually.');
      } finally {
        if (request === copyRequest) {
          const stillCurrent = current();
          copyButton.disabled = !stillCurrent;
          if (stillCurrent) {
            const active = document.activeElement;
            const focusable = target => target && !target.hidden && !target.disabled && target.isConnected !== false &&
              !target.closest?.('[hidden], [inert], [aria-hidden="true"]') && target.getClientRects?.().length !== 0;
            if (transferFocus && !document.hidden && document.visibilityState !== 'hidden' && focusable(panel) &&
                (!active || active === document.body || active === document.documentElement || active.isConnected === false)) {
              [copyButton, closeButton, content].find(focusable)?.focus?.({ preventScroll: true });
            }
          }
        }
      }
    });
    dialog.append(heading, content, status, copyButton, closeButton); panel.appendChild(dialog); document.body.appendChild(panel); panel.addEventListener('click', event => { if (event.target === panel) close(); }); update(); return trigger;
  }

  function bind(value) { close(false); dependencies = value || {}; update(); }
  function clear() { close(false); update(); }
  globalThis.SubHubNodeCompareV2 = Object.freeze({ bind, mount, update, open, close, clear, summarize, render, delta, textSummary });
})();
