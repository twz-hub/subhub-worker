'use strict';

(() => {
  const anchors = { US: [85, 94], CA: [85, 60], MX: [77, 126], BR: [140, 175], AR: [130, 218], CL: [115, 207], GB: [238, 67], FR: [243, 83], DE: [257, 76], NL: [250, 70], ES: [232, 95], IT: [259, 94], CH: [251, 88], SE: [268, 45], NO: [253, 43], FI: [282, 42], PL: [273, 75], UA: [292, 83], RU: [365, 51], TR: [294, 101], IL: [294, 118], AE: [324, 129], IN: [357, 133], SG: [390, 158], MY: [389, 150], TH: [386, 132], VN: [399, 133], ID: [411, 176], PH: [424, 142], CN: [402, 97], HK: [408, 121], TW: [424, 116], JP: [450, 98], KR: [431, 99], AU: [443, 207], NZ: [485, 235], ZA: [280, 211], EG: [289, 125], NG: [249, 153], KE: [303, 167], PT: [223, 96], IE: [229, 66], RO: [283, 88], CZ: [265, 82], AT: [263, 88], BE: [246, 77], DK: [256, 60] };
  let dependencies = {}, root = null, body = null, heading = null, generation = 0;
  let regionQuery = '', order = 'nodes', selectedCompareRegions = new Set(), compareMessage = '';
  const compareLimit = 3;
  const authorized = () => dependencies.authorized?.() === true;
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const regionLabel = code => {
    if (code === 'OTHER') return text('未知地区', 'Unknown region');
    try { return new Intl.DisplayNames([globalThis.SubHubI18n?.getLang?.() === 'en' ? 'en' : 'zh-CN'], { type: 'region' }).of(code) || code; }
    catch { return code; }
  };
  const create = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = String(value);
    if (className) element.className = className;
    return element;
  };
  const svgElement = (tag, attributes) => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
    return element;
  };

  function aggregate(nodes, now = Date.now()) {
    const groups = new Map();
    const bands = { excellent: 0, good: 0, watch: 0, unknown: 0 };
    let count = 0;
    for (const node of Array.isArray(nodes) ? nodes.slice(0, 5000) : []) {
      if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
      const code = typeof node.country === 'string' && /^[A-Z]{2}$/.test(node.country) ? node.country : 'OTHER';
      if (!groups.has(code)) groups.set(code, { code, total: 0, alive: 0, dead: 0, unknown: 0, scored: 0, scoreTotal: 0 });
      const row = groups.get(code);
      row.total++; count++;
      row[node.status === 'alive' || node.status === 'dead' ? node.status : 'unknown']++;
      const score = globalThis.SubHubNodeQuality?.scoreNodeQuality(node, now)?.score;
      if (typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 100) {
        row.scored++; row.scoreTotal += score;
        if (score >= 80) bands.excellent++; else if (score >= 60) bands.good++; else bands.watch++;
      } else bands.unknown++;
    }
    const regions = [...groups.values()].map(row => ({ ...row, averageScore: row.scored ? Math.round(row.scoreTotal / row.scored) : null, coverage: Math.round(100 * row.scored / row.total) })).sort((first, second) => second.total - first.total || first.code.localeCompare(second.code));
    const mapped = regions.filter(row => Object.hasOwn(anchors, row.code));
    return { count, regions, bands, truncated: Array.isArray(nodes) && nodes.length > 5000, visible: mapped.slice(0, 20), omitted: mapped.slice(20).reduce((sum, row) => sum + row.total, 0), unmapped: regions.filter(row => row.code !== 'OTHER' && !Object.hasOwn(anchors, row.code)).reduce((sum, row) => sum + row.total, 0), unknown: groups.get('OTHER')?.total || 0 };
  }

  function clear() { generation++; regionQuery = ''; order = 'nodes'; selectedCompareRegions = new Set(); compareMessage = ''; body?.replaceChildren(); if (root) root.hidden = true; }

  function compareRegionRows(regions, selected = selectedCompareRegions) {
    if (!Array.isArray(regions)) return [];
    const byCode = new Map(regions.filter(row => row && typeof row.code === 'string').map(row => [row.code, row]));
    return [...selected].map(code => byCode.get(code)).filter(Boolean).slice(0, compareLimit);
  }

  function compareText(rows) {
    const heading = text('地区对比（本地聚合）', 'Region comparison (local aggregate)');
    const columns = [text('地区', 'Region'), text('节点数', 'Nodes'), text('存活率', 'Alive rate'), text('平均质量', 'Average quality'), text('评分覆盖', 'Score coverage')];
    const lines = [columns.join(',')];
    for (const row of rows) {
      const checked = row.alive + row.dead;
      const availability = checked ? Math.round(row.alive * 100 / checked) + '%' : text('未知', 'Unknown');
      lines.push([regionLabel(row.code), row.total, availability, row.averageScore === null ? text('未知', 'Unknown') : row.averageScore, row.coverage + '%']
        .map(value => `"${String(value).replaceAll('"', '""')}"`).join(','));
    }
    return heading + '\n' + lines.join('\n');
  }

  function compareMetricRows(rows) {
    const best = values => {
      const known = values.filter(value => typeof value === 'number' && Number.isFinite(value));
      return known.length ? Math.max(...known) : null;
    };
    const spread = values => {
      const known = values.filter(value => typeof value === 'number' && Number.isFinite(value));
      return known.length > 1 ? Math.max(...known) - Math.min(...known) : null;
    };
    const aliveRates = rows.map(row => {
      const denominator = row.alive + row.dead;
      return denominator ? Math.round(row.alive * 1000 / denominator) / 10 : null;
    });
    const quality = rows.map(row => row.averageScore);
    const metrics = [
      { key: 'nodes', label: text('节点数', 'Nodes'), values: rows.map(row => row.total), unit: '' },
      { key: 'alive-rate', label: text('存活率', 'Alive rate'), values: aliveRates, unit: '%' },
      { key: 'quality', label: text('平均质量', 'Average quality'), values: quality, unit: '' },
      { key: 'coverage', label: text('评分覆盖', 'Score coverage'), values: rows.map(row => row.coverage), unit: '%' },
    ];
    return metrics.map(metric => ({ ...metric, best: best(metric.values), spread: spread(metric.values) }));
  }

  function compareValue(value, unit) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return text('未知', 'Unknown');
    return (unit === '%' ? value.toFixed(1) : String(value)) + unit;
  }

  function compareSummary(rows) {
    if (!rows.length) return text('选择地区后显示指标摘要。', 'Select regions to see a metric summary.');
    const metrics = compareMetricRows(rows);
    const parts = metrics.map(metric => {
      if (metric.best === null) return metric.label + '：' + text('未知', 'unknown');
      const winner = metric.values.findIndex(value => value === metric.best);
      const name = winner < 0 ? text('未知', 'unknown') : regionLabel(rows[winner].code);
      return metric.label + '：' + name + ' · ' + compareValue(metric.best, metric.unit) +
        (metric.spread === null ? '' : text('（范围 ', ' (spread ') + compareValue(metric.spread, metric.unit) + ')');
    });
    return parts.join(' · ');
  }

  function renderComparePanel(data, current, focus, availableRegions = data.regions) {
    const panel = create('section', undefined, 'panel-node-map-compare');
    const copyText = dependencies.copyText || globalThis.copyText;
    panel.setAttribute('aria-labelledby', 'panel-node-map-compare-title');
    const title = create('h3', text('地区对比', 'Region comparison')); title.id = 'panel-node-map-compare-title'; panel.appendChild(title);
    panel.appendChild(create('p', text('从下方地区选择器勾选最多 3 个地区。对比只使用当前已加载节点的匿名聚合，不会发起请求或改变节点筛选。', 'Check up to 3 regions in the picker below. Comparison uses anonymous aggregates from loaded nodes only; it makes no requests and does not change node filters.'), 'panel-node-map-compare-note'));
    const rows = compareRegionRows(data.regions);
    const controls = create('div', undefined, 'panel-node-map-compare-controls');
    const count = create('span', text(`已选择 ${rows.length} / ${compareLimit} 个地区`, `${rows.length} / ${compareLimit} regions selected`));
    count.setAttribute('aria-live', 'polite'); count.setAttribute('data-map-compare-action', 'count');
    const clearButton = create('button', text('清空对比', 'Clear comparison'), 'btn btn-ghost panel-node-map-compare-reset');
    clearButton.type = 'button'; clearButton.disabled = !rows.length; clearButton.setAttribute('data-map-compare-action', 'clear');
    clearButton.setAttribute('aria-label', text('清空已选择的地区对比', 'Clear selected region comparison'));
    clearButton.addEventListener('click', () => {
      if (!current() || !selectedCompareRegions.size) return;
      selectedCompareRegions = new Set(); compareMessage = text('已清空地区对比。', 'Region comparison cleared.'); render(data, { kind: 'compare-action', action: 'clear' });
    });
    const copyButton = create('button', text('复制对比 CSV', 'Copy comparison CSV'), 'btn btn-ghost panel-node-map-compare-copy');
    copyButton.type = 'button'; copyButton.disabled = !rows.length || typeof copyText !== 'function'; copyButton.setAttribute('data-map-compare-action', 'copy');
    copyButton.setAttribute('aria-label', text('复制已选择地区的匿名对比 CSV', 'Copy anonymous CSV for selected regions'));
    copyButton.title = typeof copyText === 'function' ? '' : text('浏览器剪贴板不可用', 'Clipboard unavailable');
    copyButton.addEventListener('click', async () => {
      if (!current() || !rows.length || typeof copyText !== 'function') return;
      const captured = rows.slice(); copyButton.disabled = true;
      try {
        if (await copyText(compareText(captured)) === false) throw new Error('copy');
        if (current()) compareMessage = text('对比 CSV 已复制；内容不含节点名称、地址或凭证。', 'Comparison CSV copied; it contains no node names, addresses or credentials.');
      } catch {
        if (current()) compareMessage = text('复制未完成，请重试或手动选择对比表。', 'Copy did not finish. Retry or select the comparison table manually.');
      }
      if (current()) render(data, { kind: 'compare-action', action: 'copy' });
    });
    controls.append(count, clearButton, copyButton); panel.appendChild(controls);
    const picker = create('fieldset', undefined, 'panel-node-map-compare-picker');
    const pickerLegend = create('legend', text('选择对比地区', 'Choose regions to compare')); picker.appendChild(pickerLegend);
    const pickerList = create('div', undefined, 'panel-node-map-compare-picker-list');
    for (const row of (Array.isArray(availableRegions) ? availableRegions : []).slice(0, 100)) {
      const label = create('label', undefined, 'panel-node-map-compare-choice');
      const check = create('input'); check.type = 'checkbox'; check.checked = selectedCompareRegions.has(row.code);
      check.setAttribute('data-map-compare', row.code); check.setAttribute('data-map-compare-action', 'toggle');
      check.setAttribute('aria-label', text('加入对比：', 'Add to comparison: ') + regionLabel(row.code));
      check.addEventListener('change', () => {
        if (!current()) return;
        if (check.checked && !selectedCompareRegions.has(row.code) && selectedCompareRegions.size >= compareLimit) {
          check.checked = false; compareMessage = text(`最多比较 ${compareLimit} 个地区。`, `Compare up to ${compareLimit} regions.`); render(data, { kind: 'compare', region: row.code, action: 'toggle' }); return;
        }
        if (check.checked) selectedCompareRegions.add(row.code); else selectedCompareRegions.delete(row.code);
        compareMessage = check.checked
          ? text('已加入 ' + regionLabel(row.code) + '；可继续选择其他地区。', regionLabel(row.code) + ' added; you can select another region.')
          : text('已从对比中移除 ' + regionLabel(row.code) + '。', regionLabel(row.code) + ' removed from comparison.');
        render(data, { kind: 'compare', region: row.code, action: 'toggle' });
      });
      label.append(check, create('span', regionLabel(row.code) + (row.code === 'OTHER' ? '' : ' (' + row.code + ')'))); pickerList.appendChild(label);
    }
    picker.appendChild(pickerList); panel.appendChild(picker);
    picker.addEventListener('keydown', event => {
      if (!current() || !['Home', 'End'].includes(event.key) || event.defaultPrevented) return;
      const choices = Array.from(pickerList.children || [], item => item.children?.[0]).filter(Boolean);
      if (!choices.length) return;
      event.preventDefault(); choices[event.key === 'Home' ? 0 : choices.length - 1].focus?.({ preventScroll: true });
    });
    const status = create('p', compareMessage || (rows.length ? text('对比值按地区分别计算；未知值不会伪装成 0。', 'Values are calculated per region; unknown values are never shown as zero.') : text('尚未选择地区。勾选地区选择器中的复选框即可开始。', 'No regions selected. Check a region in the picker to begin.')), 'panel-node-map-compare-status');
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
    status.id = 'panel-node-map-compare-status'; picker.setAttribute('aria-describedby', status.id); panel.appendChild(status);
    const summary = create('p', compareSummary(rows), 'panel-node-map-compare-summary');
    summary.setAttribute('role', 'status'); summary.setAttribute('aria-live', 'polite'); panel.appendChild(summary);
    if (!rows.length) return panel;
    const table = create('table'); table.className = 'panel-node-map-compare-table';
    const caption = create('caption', text('所选地区的健康指标对比', 'Health metric comparison for selected regions'));
    const head = create('thead'), headingRow = create('tr');
    headingRow.appendChild(create('th', text('指标', 'Metric'))); headingRow.children[0].setAttribute('scope', 'col');
    rows.forEach(row => { const cell = create('th', regionLabel(row.code) + (row.code === 'OTHER' ? '' : ' (' + row.code + ')')); cell.setAttribute('scope', 'col'); headingRow.appendChild(cell); });
    const spreadHeading = create('th', text('差异范围', 'Spread')); spreadHeading.setAttribute('scope', 'col'); headingRow.appendChild(spreadHeading);
    head.appendChild(headingRow); table.appendChild(caption); table.appendChild(head);
    const bodyRows = create('tbody');
    for (const metric of compareMetricRows(rows)) {
      const line = create('tr'), labelCell = create('th', metric.label); labelCell.setAttribute('scope', 'row'); line.appendChild(labelCell);
      for (const value of metric.values) {
        const cell = create('td', compareValue(value, metric.unit));
        if (metric.best !== null && typeof value === 'number' && value === metric.best) cell.className = 'is-best';
        line.appendChild(cell);
      }
      line.appendChild(create('td', compareValue(metric.spread, metric.unit)));
      bodyRows.appendChild(line);
    }
    const removeRow = create('tr'), removeLabel = create('th', text('移除地区', 'Remove region')); removeLabel.setAttribute('scope', 'row'); removeRow.appendChild(removeLabel);
    for (const row of rows) {
      const cell = create('td'), remove = create('button', text('移除', 'Remove'), 'btn btn-ghost btn-sm'); remove.type = 'button';
      remove.setAttribute('data-map-compare', row.code); remove.setAttribute('data-map-compare-action', 'remove');
      remove.setAttribute('aria-label', text('从对比中移除 ' + regionLabel(row.code), 'Remove ' + regionLabel(row.code) + ' from comparison'));
      remove.addEventListener('click', () => {
        if (!current() || !selectedCompareRegions.has(row.code)) return;
        selectedCompareRegions.delete(row.code); compareMessage = text('已从对比中移除 ' + regionLabel(row.code) + '。', regionLabel(row.code) + ' was removed from comparison.');
        render(data, { kind: 'compare', region: row.code, action: 'remove' });
      });
      cell.appendChild(remove); removeRow.appendChild(cell);
    }
    bodyRows.appendChild(removeRow); removeRow.appendChild(create('td', '—')); table.appendChild(bodyRows);
    const scroll = create('div', undefined, 'panel-node-map-compare-table-host'); scroll.setAttribute('role', 'region'); scroll.setAttribute('tabindex', '0');
    scroll.setAttribute('aria-label', text('地区对比表，可横向滚动', 'Region comparison table; scroll horizontally')); scroll.appendChild(table); panel.appendChild(scroll);
    return panel;
  }

  function update() {
    if (!body || !root) return null;
    if (!authorized()) { clear(); return null; }
    const active = document.activeElement;
    const inside = active && (active === body || body.contains?.(active));
    const region = inside ? active.getAttribute?.('data-map-region') : null;
    const kind = inside ? active.getAttribute?.('data-map-kind') : null;
    const compareRegion = inside ? active.getAttribute?.('data-map-compare') : null;
    const compareAction = inside ? active.getAttribute?.('data-map-compare-action') : null;
    const focus = inside && active.type === 'search' ? { kind: 'search', selectionStart: active.selectionStart, selectionEnd: active.selectionEnd, selectionDirection: active.selectionDirection }
      : inside && (active.tag === 'select' || active.tagName === 'SELECT') ? 'sort'
        : inside && String(active.className || '').includes('panel-node-map-reset') ? 'reset-control'
          : inside && String(active.className || '').includes('panel-node-map-table') ? { kind: 'table', scrollLeft: active.scrollLeft }
            : compareRegion ? { kind: 'compare', region: compareRegion, action: compareAction || 'toggle' }
              : compareAction ? { kind: 'compare-action', action: compareAction }
          : region ? { region, kind } : undefined;
    return render(aggregate(dependencies.getNodes?.()), focus);
  }

  function findDescendant(node, predicate) {
    if (!node) return null;
    const queue = [...(node.children || [])];
    while (queue.length) {
      const candidate = queue.shift();
      if (predicate(candidate)) return candidate;
      queue.push(...(candidate.children || []));
    }
    return null;
  }

  function restoreCompareFocus(focus) {
    if (!focus || !['compare', 'compare-action'].includes(focus.kind)) return false;
    let target = focus.kind === 'compare'
      ? findDescendant(body, item => item.getAttribute?.('data-map-compare') === focus.region && item.getAttribute?.('data-map-compare-action') === focus.action)
      : findDescendant(body, item => item.getAttribute?.('data-map-compare-action') === focus.action);
    if (target?.disabled) target = null;
    if (!target && focus.kind === 'compare') target = findDescendant(body, item => item.getAttribute?.('data-map-compare') === focus.region && item.getAttribute?.('data-map-compare-action') === 'toggle');
    if (!target && focus.kind === 'compare-action') {
      target = findDescendant(body, item => item.getAttribute?.('data-map-compare-action') === 'toggle' && !item.disabled);
    }
    target?.focus?.({ preventScroll: true });
    return Boolean(target);
  }

  function render(data, focus) {
    const owner = dependencies.epoch?.(), revision = ++generation;
    const current = () => authorized() && owner === dependencies.epoch?.() && revision === generation;
    const regions = data.regions.filter(row => (row.code + ' ' + regionLabel(row.code) + (row.code === 'OTHER' ? ' 未知 unknown' : '')).toLowerCase().includes(regionQuery));
    regions.sort((first, second) => order === 'quality' ? (first.averageScore ?? Infinity) - (second.averageScore ?? Infinity) || second.total - first.total || first.code.localeCompare(second.code) : order === 'coverage' ? first.coverage - second.coverage || second.total - first.total || first.code.localeCompare(second.code) : order === 'code' ? first.code.localeCompare(second.code) : second.total - first.total || first.code.localeCompare(second.code));
    const visible = regions.filter(row => Object.hasOwn(anchors, row.code)).slice(0, 20);
    const availableCodes = new Set(data.regions.map(row => row.code));
    selectedCompareRegions = new Set([...selectedCompareRegions].filter(code => availableCodes.has(code)).slice(0, compareLimit));
    heading.textContent = text('节点地区示意地图', 'Schematic node region map');
    body.replaceChildren(); root.hidden = false;
    body.appendChild(create('p', text('示意地图仅表示节点地区标签的固定锚点，不是实际定位或地区探测结果；最多处理当前已加载的 5000 个节点。', 'Schematic map uses fixed anchors for node region labels, not physical locations or regional measurements. Up to 5,000 loaded nodes.'), 'panel-node-map-note'));
    body.appendChild(create('p', text('节点总数 ', 'Total nodes ') + data.count + text(' · 未知标签 ', ' · Unknown labels ') + data.unknown + text(' · 无地图锚点 ', ' · Unmapped labels ') + data.unmapped + text(' · 其余已知地区节点 ', ' · Other mapped nodes ') + data.omitted));
    if (data.truncated) body.appendChild(create('p', text('已截断：仅汇总前 5,000 个已加载节点。', 'Truncated: only the first 5,000 loaded nodes are summarized.'), 'panel-node-map-note'));
    const legend = create('div', undefined, 'panel-node-map-legend');
    legend.setAttribute('role', 'list');
    for (const [band, label, value] of [['excellent', text('优质 ≥80', 'Strong ≥80'), data.bands.excellent], ['good', text('可用 60–79', 'Usable 60–79'), data.bands.good], ['watch', text('关注 <60', 'Watch <60'), data.bands.watch], ['unknown', text('待评估', 'Unevaluated'), data.bands.unknown]]) {
      const item = create('span', label + ' · ' + value, 'panel-node-map-legend-item quality-' + band);
      item.setAttribute('role', 'listitem'); legend.appendChild(item);
    }
    body.appendChild(legend);
    if (!data.count) {
      body.appendChild(create('p', text('暂无节点。导入或刷新后查看地区标签示意图。', 'No nodes. Import or refresh to view region labels.')));
      if (focus) heading.focus();
      return data;
    }
    const controls = create('div', undefined, 'panel-node-map-controls');
    const searchLabel = create('label', text('查找地区标签 ', 'Find region label ')), search = create('input');
    search.type = 'search'; search.maxLength = 40; search.value = regionQuery; search.placeholder = text('例如 JP / 日本 / 未知', 'e.g. JP / Japan / unknown'); search.setAttribute('aria-label', text('查找地区标签', 'Find region label')); searchLabel.appendChild(search);
    const sortLabel = create('label', text('排序 ', 'Sort ')), sort = create('select');
    for (const [value, label] of [['nodes', text('节点数最多', 'Most nodes')], ['quality', text('已知质量从低到高', 'Known quality: low to high')], ['coverage', text('评分覆盖从低到高', 'Score coverage: low to high')], ['code', text('地区代码', 'Region code')]]) {
      const option = create('option', label); option.value = value; sort.appendChild(option);
    }
    sort.setAttribute('aria-label', text('地区排序', 'Sort regions'));
    sort.value = order; sortLabel.appendChild(sort);
    const reset = create('button', text('重置地区视图', 'Reset region view'), 'btn btn-ghost panel-node-map-reset'); reset.type = 'button';
    reset.setAttribute('aria-label', text('清除地区搜索并恢复默认排序', 'Clear region search and restore default sorting'));
    controls.append(searchLabel, sortLabel, reset); body.appendChild(controls);
    const filterRegions = event => {
      if (!current() || event?.isComposing) return;
      regionQuery = search.value.trim().slice(0, 40).toLowerCase();
      render(data, { kind: 'search', selectionStart: search.selectionStart, selectionEnd: search.selectionEnd, selectionDirection: search.selectionDirection });
    };
    search.addEventListener('input', filterRegions);
    search.addEventListener('compositionend', filterRegions);
    search.addEventListener('keydown', event => {
      if (!current() || event.defaultPrevented || event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || !search.value) return;
      event.preventDefault(); event.stopPropagation();
      regionQuery = ''; render(data, 'search');
    });
    sort.addEventListener('change', () => { if (current()) { order = ['quality', 'coverage', 'code'].includes(sort.value) ? sort.value : 'nodes'; render(data, 'sort'); } });
    reset.addEventListener('click', () => {
      if (!current()) return;
      regionQuery = ''; order = 'nodes'; render(data, 'reset');
    });
    if (focus === 'search' || focus?.kind === 'search' || focus === 'reset') {
      search.focus?.();
      if (focus?.kind === 'search' && Number.isInteger(focus.selectionStart) && Number.isInteger(focus.selectionEnd)) {
        try { search.setSelectionRange?.(focus.selectionStart, focus.selectionEnd, focus.selectionDirection || 'none'); } catch {}
      }
    } else if (focus === 'sort') sort.focus?.(); else if (focus === 'reset-control') reset.focus?.();
    const result = create('p', text('显示地区 ', 'Regions shown: ') + regions.length + ' / ' + data.regions.length + text('；图例与上方计数保留完整快照口径，筛选和排序不发起请求。', '; the legend and totals above describe the full snapshot. Filtering and sorting make no requests.'));
    result.setAttribute('role', 'status'); body.appendChild(result);
    if (!regions.length) {
      body.appendChild(create('p', text('没有匹配地区。清空地区搜索以恢复全部标签。', 'No matching region. Clear the region search to restore all labels.')));
      const comparePanel = renderComparePanel(data, current, focus, regions); body.appendChild(comparePanel);
      if (!restoreCompareFocus(focus) && (focus?.region || focus?.kind === 'table' || ['compare', 'compare-action'].includes(focus?.kind))) search.focus();
      return data;
    }
    let regionTarget = null;
    if (visible.length) {
      const map = svgElement('svg', { viewBox: '0 0 520 260', class: 'panel-node-map-svg', role: 'group', 'aria-label': text('节点地区标签示意图；匹配数据见后方表格', 'Schematic node region labels; matching data follows in the table'), focusable: 'false' });
      for (const latitude of [65, 130, 195]) map.appendChild(svgElement('path', { d: 'M 10 ' + latitude + ' H 510', class: 'panel-node-map-grid' }));
      for (const longitude of [130, 260, 390]) map.appendChild(svgElement('path', { d: 'M ' + longitude + ' 10 V 250', class: 'panel-node-map-grid' }));
      const hitLayer = svgElement('g', { 'aria-hidden': 'true' }); map.appendChild(hitLayer);
      const largestVisible = Math.max(1, ...visible.map(row => row.total));
      const selectRegion = code => { if (current()) dependencies.onCountry?.(code); };
      const selectNearestHit = (event, fallback) => {
        const rect = map.getBoundingClientRect?.(), matrix = map.getScreenCTM?.(), position = matrix?.inverse && map.createSVGPoint ? Object.assign(map.createSVGPoint(), { x: event?.clientX, y: event?.clientY }).matrixTransform(matrix.inverse()) : rect?.width ? { x: (event?.clientX - rect.left) * 520 / rect.width, y: (event?.clientY - rect.top) * 260 / rect.height } : null;
        let code = fallback, distance = Infinity;
        for (const row of visible) { const [x, y] = anchors[row.code], next = position && (x - position.x) ** 2 + (y - position.y) ** 2; if (next < distance) { distance = next; code = row.code; } }
        selectRegion(code);
      };
      for (const row of visible) {
        const [horizontal, vertical] = anchors[row.code];
        const band = row.averageScore === null ? 'unknown' : row.averageScore >= 80 ? 'excellent' : row.averageScore >= 60 ? 'good' : 'watch';
        const regionName = regionLabel(row.code);
        const radius = 3 + 7 * Math.sqrt(row.total / largestVisible);
        const point = svgElement('circle', { cx: horizontal, cy: vertical, r: radius, class: 'panel-node-map-point quality-' + band,
          role: 'button', tabindex: '0', 'data-map-region': row.code, 'data-map-kind': 'point',
          'aria-label': text('筛选地区：', 'Filter region: ') + regionName + ' (' + row.code + ') · ' + row.total + text(' 个节点', ' nodes') });
        if (focus?.kind === 'point' && focus.region === row.code) regionTarget = point;
        let spacePressed = false;
        point.addEventListener('click', () => selectRegion(row.code));
        point.addEventListener('keydown', event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            if (!event.repeat) selectRegion(row.code);
          } else if (event.key === ' ') {
            event.preventDefault();
            if (!event.repeat) spacePressed = true;
          }
        });
        point.addEventListener('keyup', event => {
          if (event.key !== ' ') return;
          event.preventDefault();
          if (!spacePressed) return;
          spacePressed = false;
          selectRegion(row.code);
        });
        point.addEventListener('blur', () => { spacePressed = false; });
        const title = svgElement('title', {}); title.textContent = regionName + ' (' + row.code + '): ' + row.total + (row.averageScore === null ? '' : ' · ' + row.averageScore); point.appendChild(title); map.appendChild(point);
        const hit = svgElement('circle', { cx: horizontal, cy: vertical, r: radius, class: 'panel-node-map-hit', 'aria-hidden': 'true', focusable: 'false' });
        hit.addEventListener('click', event => selectNearestHit(event, row.code)); hitLayer.appendChild(hit);
        const label = svgElement('text', { x: horizontal + 8, y: vertical - 7, class: 'panel-node-map-label', 'aria-hidden': 'true' }); label.textContent = row.code; map.appendChild(label);
      }
      body.appendChild(map);
      body.appendChild(create('p', text('圆点大小表示筛选后地区的相对节点数量。图中最多展示 20 个有锚点的匹配地区，表格展示匹配标签；质量分使用近期最多 14 条有效 TCP 历史，待评估不算零分。', 'Dot size compares matching regions by node count. The map shows up to 20 anchored matches and the table shows matching labels. Quality uses up to 14 recent valid TCP observations; unevaluated nodes are not zero scores.'), 'panel-node-map-note'));
    } else body.appendChild(create('p', text('匹配标签没有地图锚点；表格仍提供完整的筛选结果。', 'Matching labels have no map anchors; the table still provides the filtered results.'), 'panel-node-map-note'));
    const table = create('table'), caption = create('caption', text('匹配地区标签与质量（地区按钮可筛选节点）', 'Matching region labels and quality (region buttons filter nodes)')), head = create('thead'), headings = create('tr');
    for (const title of [text('地区标签', 'Region label'), text('节点数', 'Nodes'), text('存活 / 失效 / 待检测', 'Alive / dead / untested'), text('测活可用率', 'Probe availability'), text('平均质量', 'Average quality'), text('评分覆盖', 'Score coverage')]) { const cell = create('th', title); cell.setAttribute('scope', 'col'); headings.appendChild(cell); }
    head.appendChild(headings);
    const entries = create('tbody');
    for (const row of regions) {
      const line = create('tr'), cell = create('td'), button = create('button', regionLabel(row.code) + (row.code === 'OTHER' ? '' : ' (' + row.code + ')'), 'btn btn-ghost btn-sm');
      button.type = 'button'; button.setAttribute('data-map-region', row.code); button.setAttribute('data-map-kind', 'filter');
      if (!regionTarget && focus?.region === row.code) regionTarget = button;
      button.setAttribute('aria-label', text('筛选地区：', 'Filter region: ') + regionLabel(row.code) + (row.code === 'OTHER' ? '' : ' (' + row.code + ')'));
      button.addEventListener('click', () => { if (authorized() && owner === dependencies.epoch?.() && revision === generation) dependencies.onCountry?.(row.code); });
      cell.appendChild(button); line.appendChild(cell);
      const checked = row.alive + row.dead;
      const availability = checked ? Math.round(row.alive * 100 / checked) + '% (' + row.alive + '/' + checked + ')' : '— (' + text('0 次测活', '0 checks') + ')';
      for (const value of [row.total, row.alive + ' / ' + row.dead + ' / ' + row.unknown, availability, row.averageScore === null ? '—' : row.averageScore, row.coverage + '%']) line.appendChild(create('td', value));
      entries.appendChild(line);
    }
    table.append(caption, head, entries);
    const scroll = create('div', undefined, 'panel-node-map-table'); scroll.setAttribute('tabindex', '0'); scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', text('地图文字数据，可横向滚动', 'Map text data; scroll horizontally')); scroll.appendChild(table); body.appendChild(scroll);
    const comparePanel = renderComparePanel(data, current, focus, regions); body.appendChild(comparePanel);
    if (restoreCompareFocus(focus)) return data;
    if (focus?.kind === 'table') { scroll.focus(); scroll.scrollLeft = focus.scrollLeft; }
    if (focus?.region) (regionTarget || search).focus();
    return data;
  }

  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section', undefined, 'panel-node-map'); heading = create('h2'); heading.tabIndex = -1; root.appendChild(heading); body = create('div'); root.appendChild(body); parent.appendChild(root); update(); return root;
  }
  window.SubHubPanelNodeMap = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, aggregate, compareRegionRows, compareMetricRows, compareText, compareSummary });
})();
