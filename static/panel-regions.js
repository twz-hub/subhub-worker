'use strict';

(() => {
  let dependencies = {}, root = null, body = null, heading = null, generation = 0, owner = null;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (chinese, translated) => english() ? translated : chinese;
  const create = (tag, value, className) => {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = String(value);
    if (className) node.className = className;
    return node;
  };
  const regionCode = value => typeof value === 'string' && /^(?:[A-Z]{2}|OTHER)$/.test(value) ? value : 'OTHER';

  function aggregate(nodes, now = Date.now()) {
    const rows = new Map();
    let count = 0;
    for (const node of Array.isArray(nodes) ? nodes.slice(0, 5000) : []) {
      if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
      const code = regionCode(node.country);
      if (!rows.has(code)) rows.set(code, { code, total: 0, alive: 0, dead: 0, unknown: 0, scored: 0, scoreTotal: 0 });
      const row = rows.get(code);
      row.total++; count++;
      row[node.status === 'alive' || node.status === 'dead' ? node.status : 'unknown']++;
      const quality = globalThis.SubHubNodeQuality?.scoreNodeQuality(node, now);
      if (typeof quality?.score === 'number' && Number.isFinite(quality.score) && quality.score >= 0 && quality.score <= 100) {
        row.scored++; row.scoreTotal += quality.score;
      }
    }
    const regions = [...rows.values()].map(row => ({ ...row,
      successRate: row.alive + row.dead ? Math.round(100 * row.alive / (row.alive + row.dead)) : null,
      coverage: Math.round(100 * row.scored / row.total),
      averageScore: row.scored ? Math.round(row.scoreTotal / row.scored) : null,
    })).sort((first, second) => second.total - first.total || first.code.localeCompare(second.code));
    return { count, regions, unknownRegion: rows.get('OTHER')?.total || 0 };
  }

  function label(code) {
    if (code === 'OTHER') return text('未知地区', 'Unknown region');
    const value = dependencies.countryLabel?.(code);
    return typeof value === 'string' && value.length <= 80 ? value : code;
  }

  function focusedKey() {
    const active = document.activeElement;
    return body?.contains(active) ? active.getAttribute?.('data-panel-focus-key') || null : null;
  }

  function restoreFocus(key) {
    if (!key) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement && active.isConnected !== false) return;
    const pending = [body];
    let target = null;
    while (pending.length && !target) {
      const candidate = pending.shift();
      if (candidate?.getAttribute?.('data-panel-focus-key') === key) target = candidate;
      else pending.push(...(candidate?.children || []));
    }
    (target || heading)?.focus?.({ preventScroll: true });
  }

  function clear() {
    generation++; owner = null;
    body?.replaceChildren();
    if (root) root.hidden = true;
  }

  function update() {
    if (!root || !body) return null;
    if (!authorized()) { clear(); return null; }
    const focusKey = focusedKey();
    owner = epoch();
    const capturedGeneration = ++generation, capturedOwner = owner;
    const data = aggregate(dependencies.getNodes?.());
    root.hidden = false; body.replaceChildren();
    body.appendChild(create('p', text('仅当前已加载节点（最多 5000）；地区来自节点标签，不代表实际位置、多地区测量或供应商归属。', 'Loaded nodes only (up to 5,000). Region labels do not establish physical location, regional measurements or provider ownership.'), 'panel-regions-note'));
    body.appendChild(create('p', text('范围：', 'Scope: ') + data.count + text(' 个节点 · 未知地区 ', ' nodes · Unknown region ') + data.unknownRegion));
    if (!data.count) {
      body.appendChild(create('p', text('暂无已加载节点。导入节点或刷新节点列表后可查看地区分布。', 'No loaded nodes. Import nodes or refresh the node list to see regional distribution.')));
      restoreFocus(focusKey);
      return data;
    }
    body.appendChild(create('p', text('条形长度表示节点数量，不是速度。存活率仅以已检测节点为分母；平均质量分和评分覆盖率分别显示，待评估不计作零分。评分证据为近期最多 14 条有效 TCP 历史。', 'Bar length represents node count, not speed. Alive rate uses tested nodes only. Average quality and score coverage are separate; unevaluated nodes are not zero scores. Quality uses up to 14 recent valid TCP observations.'), 'panel-regions-note'));
    const visibleRows = data.regions.slice(0, 12);
    const chart = create('div', undefined, 'panel-regions-chart');
    chart.setAttribute('aria-hidden', 'true');
    for (const row of visibleRows) {
      const line = create('div', undefined, 'panel-regions-chart-row');
      line.appendChild(create('span', label(row.code)));
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 200 14'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('focusable', 'false');
      let offset = 0;
      for (const status of ['alive', 'dead', 'unknown']) {
        const width = 200 * row[status] / visibleRows[0].total;
        const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        rect.setAttribute('x', String(offset)); rect.setAttribute('y', '0'); rect.setAttribute('width', String(width)); rect.setAttribute('height', '14'); rect.setAttribute('class', 'panel-regions-' + status);
        svg.appendChild(rect); offset += width;
      }
      line.append(svg, create('span', row.total)); chart.appendChild(line);
    }
    body.appendChild(chart);
    const table = create('table'), caption = create('caption', text('节点数量最多的 12 个地区；完整文字数据与图表范围一致', 'Top 12 region labels by node count; text data matches the chart scope'));
    const head = create('thead'), headings = create('tr');
    for (const title of [text('地区筛选', 'Region filter'), text('总数', 'Total'), text('存活 / 失效 / 待检测', 'Alive / dead / untested'), text('已测存活率', 'Tested alive rate'), text('平均质量', 'Average quality'), text('评分覆盖', 'Score coverage')]) {
      const cell = create('th', title); cell.setAttribute('scope', 'col'); headings.appendChild(cell);
    }
    head.appendChild(headings); const entries = create('tbody');
    for (const row of visibleRows) {
      const line = create('tr'), nameCell = create('td'), button = create('button', label(row.code), 'btn btn-ghost btn-sm');
      button.type = 'button'; button.setAttribute('aria-label', text('筛选地区：', 'Filter region: ') + label(row.code));
      button.setAttribute('data-panel-focus-key', 'region:' + row.code);
      button.addEventListener('click', () => {
        if (authorized() && capturedOwner === epoch() && capturedGeneration === generation) dependencies.onCountry?.(row.code);
      }); nameCell.appendChild(button); line.appendChild(nameCell);
      for (const value of [row.total, row.alive + ' / ' + row.dead + ' / ' + row.unknown, row.successRate === null ? '—' : row.successRate + '%', row.averageScore === null ? '—' : row.averageScore, row.coverage + '%']) line.appendChild(create('td', value));
      entries.appendChild(line);
    }
    table.append(caption, head, entries);
    const scroll = create('div', undefined, 'panel-regions-table'); scroll.setAttribute('tabindex', '0'); scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', text('地区分布文字表，可横向滚动', 'Regional distribution table; scroll horizontally')); scroll.setAttribute('data-panel-focus-key', 'table');
    scroll.appendChild(table); body.appendChild(scroll);
    if (data.regions.length > 12) body.appendChild(create('p', text('其余地区：', 'Other region labels: ') + (data.regions.length - 12) + text(' 个，合计 ', ', with ') + data.regions.slice(12).reduce((total, row) => total + row.total, 0) + text(' 个节点；请使用节点工作区地区筛选查看。', ' nodes. Use region filters in the node workspace to inspect them.')));
    restoreFocus(focusKey);
    return data;
  }

  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section', undefined, 'panel-regions');
    heading = create('h2', text('地区标签分布与健康', 'Region label distribution and health')); heading.tabIndex = -1;
    root.appendChild(heading);
    body = create('div'); root.appendChild(body); parent.appendChild(root); update(); return root;
  }

  window.SubHubPanelRegions = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, aggregate, mount, update, clear });
})();
