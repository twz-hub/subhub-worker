'use strict';

(() => {
  const anchors = { US: [85, 94], CA: [85, 60], MX: [77, 126], BR: [140, 175], AR: [130, 218], CL: [115, 207], GB: [238, 67], FR: [243, 83], DE: [257, 76], NL: [250, 70], ES: [232, 95], IT: [259, 94], CH: [251, 88], SE: [268, 45], NO: [253, 43], FI: [282, 42], PL: [273, 75], UA: [292, 83], RU: [365, 51], TR: [294, 101], IL: [294, 118], AE: [324, 129], IN: [357, 133], SG: [390, 158], MY: [389, 150], TH: [386, 132], VN: [399, 133], ID: [411, 176], PH: [424, 142], CN: [402, 97], HK: [408, 121], TW: [424, 116], JP: [450, 98], KR: [431, 99], AU: [443, 207], NZ: [485, 235], ZA: [280, 211], EG: [289, 125], NG: [249, 153], KE: [303, 167], PT: [223, 96], IE: [229, 66], RO: [283, 88], CZ: [265, 82], AT: [263, 88], BE: [246, 77], DK: [256, 60] };
  let dependencies = {}, root = null, body = null, heading = null, generation = 0;
  let regionQuery = '', order = 'nodes';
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

  function clear() { generation++; regionQuery = ''; order = 'nodes'; body?.replaceChildren(); if (root) root.hidden = true; }

  function update() {
    if (!body || !root) return null;
    if (!authorized()) { clear(); return null; }
    const active = document.activeElement;
    const inside = active && (active === body || body.contains?.(active));
    const region = inside ? active.getAttribute?.('data-map-region') : null;
    const kind = inside ? active.getAttribute?.('data-map-kind') : null;
    const focus = inside && active.type === 'search' ? { kind: 'search', selectionStart: active.selectionStart, selectionEnd: active.selectionEnd, selectionDirection: active.selectionDirection }
      : inside && (active.tag === 'select' || active.tagName === 'SELECT') ? 'sort'
        : inside && String(active.className || '').includes('panel-node-map-reset') ? 'reset-control'
          : inside && String(active.className || '').includes('panel-node-map-table') ? { kind: 'table', scrollLeft: active.scrollLeft }
          : region ? { region, kind } : undefined;
    return render(aggregate(dependencies.getNodes?.()), focus);
  }

  function render(data, focus) {
    const owner = dependencies.epoch?.(), revision = ++generation;
    const current = () => authorized() && owner === dependencies.epoch?.() && revision === generation;
    const regions = data.regions.filter(row => (row.code + ' ' + regionLabel(row.code) + (row.code === 'OTHER' ? ' 未知 unknown' : '')).toLowerCase().includes(regionQuery));
    regions.sort((first, second) => order === 'quality' ? (first.averageScore ?? Infinity) - (second.averageScore ?? Infinity) || second.total - first.total || first.code.localeCompare(second.code) : order === 'coverage' ? first.coverage - second.coverage || second.total - first.total || first.code.localeCompare(second.code) : order === 'code' ? first.code.localeCompare(second.code) : second.total - first.total || first.code.localeCompare(second.code));
    const visible = regions.filter(row => Object.hasOwn(anchors, row.code)).slice(0, 20);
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
      if (focus?.region || focus?.kind === 'table') search.focus();
      return data;
    }
    let regionTarget = null;
    const map = svgElement('svg', { viewBox: '0 0 520 260', class: 'panel-node-map-svg', role: visible.length ? 'group' : 'img', 'aria-label': text('节点地区标签示意图；匹配数据见后方表格', 'Schematic node region labels; matching data follows in the table'), focusable: 'false' });
    for (const latitude of [65, 130, 195]) map.appendChild(svgElement('path', { d: 'M 10 ' + latitude + ' H 510', class: 'panel-node-map-grid' }));
    for (const longitude of [130, 260, 390]) map.appendChild(svgElement('path', { d: 'M ' + longitude + ' 10 V 250', class: 'panel-node-map-grid' }));
    const largestVisible = Math.max(1, ...visible.map(row => row.total));
    for (const row of visible) {
      const [horizontal, vertical] = anchors[row.code];
      const band = row.averageScore === null ? 'unknown' : row.averageScore >= 80 ? 'excellent' : row.averageScore >= 60 ? 'good' : 'watch';
      const regionName = regionLabel(row.code);
      const point = svgElement('circle', { cx: horizontal, cy: vertical, r: 3 + 7 * Math.sqrt(row.total / largestVisible), class: 'panel-node-map-point quality-' + band,
        role: 'button', tabindex: '0', 'data-map-region': row.code, 'data-map-kind': 'point',
        'aria-label': text('筛选地区：', 'Filter region: ') + regionName + ' (' + row.code + ') · ' + row.total + text(' 个节点', ' nodes') });
      if (focus?.kind === 'point' && focus.region === row.code) regionTarget = point;
      let spacePressed = false;
      const selectRegion = () => {
        if (authorized() && owner === dependencies.epoch?.() && revision === generation) dependencies.onCountry?.(row.code);
      };
      point.addEventListener('click', selectRegion);
      point.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          if (!event.repeat) selectRegion();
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
        selectRegion();
      });
      point.addEventListener('blur', () => { spacePressed = false; });
      const title = svgElement('title', {}); title.textContent = regionName + ' (' + row.code + '): ' + row.total + (row.averageScore === null ? '' : ' · ' + row.averageScore); point.appendChild(title); map.appendChild(point);
      const label = svgElement('text', { x: horizontal + 8, y: vertical - 7, class: 'panel-node-map-label', 'aria-hidden': 'true' }); label.textContent = row.code; map.appendChild(label);
    }
    body.appendChild(map);
    body.appendChild(create('p', text('圆点大小表示筛选后地区的相对节点数量。图中最多展示 20 个有锚点的匹配地区，表格展示匹配标签；质量分使用近期最多 14 条有效 TCP 历史，待评估不算零分。', 'Dot size compares matching regions by node count. The map shows up to 20 anchored matches and the table shows matching labels. Quality uses up to 14 recent valid TCP observations; unevaluated nodes are not zero scores.'), 'panel-node-map-note'));
    if (!visible.length) body.appendChild(create('p', text('匹配标签没有地图锚点；表格仍提供完整的筛选结果。', 'Matching labels have no map anchors; the table still provides the filtered results.'), 'panel-node-map-note'));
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
    if (focus?.kind === 'table') { scroll.focus(); scroll.scrollLeft = focus.scrollLeft; }
    if (focus?.region) (regionTarget || search).focus();
    return data;
  }

  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section', undefined, 'panel-node-map'); heading = create('h2'); heading.tabIndex = -1; root.appendChild(heading); body = create('div'); root.appendChild(body); parent.appendChild(root); update(); return root;
  }
  window.SubHubPanelNodeMap = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, aggregate });
})();
