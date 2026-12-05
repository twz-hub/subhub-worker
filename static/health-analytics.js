/* Administrator-only node health analytics. The host supplies its authenticated API wrapper. */
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const STATUS = Object.freeze({ alive: '存活', dead: '失效', unknown: '未检测', checking: '检测中', disabled: '已禁用' });
  const REASONS = Object.freeze({ timeout: '超时', dns: '解析失败', refused: '端口拒绝', reset: '连接重置',
    unreachable: '网络不可达', error: '连接错误', udp_unsupported: 'UDP 测活不支持',
    platform_restricted: '平台限制', other: '其他', unknown: '未知' });
  const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const safeCount = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
  const safeText = (value, max = 120) => typeof value === 'string' ? value.slice(0, max) : '';

  let root = null;
  let api = null;
  let authorized = () => false;
  let epoch = () => 0;
  let onCountry = null;
  let onNode = null;
  let countryLabel = value => value;
  let requestId = 0;
  let days = 14;
  let controls = null;

  function node(tag, className, text) {
    const value = document.createElement(tag);
    if (className) value.className = className;
    if (text !== undefined) value.textContent = text;
    return value;
  }

  function mount(parent) {
    if (!parent || typeof parent.appendChild !== 'function') return null;
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = node('section', 'health-analytics');
    root.setAttribute('aria-labelledby', 'healthAnalyticsTitle');
    const head = node('div', 'health-analytics-head');
    const title = node('h2', 'card-title', '节点健康分析');
    title.id = 'healthAnalyticsTitle';
    const actions = node('div', 'health-analytics-actions');
    const label = node('label', 'health-analytics-period-label', '趋势周期');
    const select = node('select', 'input select');
    select.setAttribute('aria-label', '健康趋势周期');
    for (const [value, text] of [[7, '7 天'], [14, '14 天'], [30, '30 天']]) {
      const option = node('option', '', text);
      option.value = String(value);
      option.selected = Number(value) === days;
      select.appendChild(option);
    }
    label.appendChild(select);
    const refresh = node('button', 'btn btn-ghost btn-sm', '刷新分析');
    refresh.type = 'button';
    refresh.addEventListener('click', () => { refresh.disabled = true; refreshData().finally(() => { refresh.disabled = false; }); });
    select.addEventListener('change', () => {
      const next = Number(select.value);
      if (![7, 14, 30].includes(next)) { select.value = String(days); return; }
      days = next;
      refreshData();
    });
    actions.append(label, refresh);
    head.append(title, actions);
    const status = node('p', 'health-analytics-status', '等待加载分析');
    status.setAttribute('role', 'status');
    const metrics = node('div', 'health-analytics-metrics');
    const trend = node('div', 'health-analytics-section');
    const trendTitle = node('h3', '', '测活趋势');
    const trendChart = node('div', 'health-analytics-trend');
    const breakdown = node('div', 'health-analytics-grid');
    const countrySection = node('section', 'health-analytics-section');
    const reasonSection = node('section', 'health-analytics-section');
    const slowSection = node('section', 'health-analytics-section');
    countrySection.appendChild(node('h3', '', '地区健康'));
    reasonSection.appendChild(node('h3', '', '失效原因'));
    slowSection.appendChild(node('h3', '', '高延迟节点'));
    trend.append(trendTitle, trendChart);
    breakdown.append(countrySection, reasonSection);
    root.append(head, status, metrics, trend, breakdown, slowSection);
    parent.appendChild(root);
    controls = { select, refresh, status, metrics, trendChart, countrySection, reasonSection, slowSection };
    return root;
  }

  function clear() {
    requestId++;
    if (!root || !controls) return;
    controls.status.textContent = '分析暂不可用';
    for (const section of [controls.metrics, controls.trendChart, controls.countrySection, controls.reasonSection, controls.slowSection]) {
      section.replaceChildren();
    }
    controls.refresh.disabled = true;
  }

  function addMetric(container, title, value, detail) {
    const item = node('div', 'health-analytics-metric');
    item.append(node('span', 'health-analytics-metric-label', title), node('strong', 'health-analytics-metric-value', value));
    if (detail) item.appendChild(node('span', 'health-analytics-metric-detail', detail));
    container.appendChild(item);
  }

  function drawTrend(container, points) {
    container.replaceChildren();
    const rows = Array.isArray(points) ? points.slice(-30).map(record) : [];
    const usable = rows.map(item => {
      const pct = item.alive_pct;
      return typeof pct !== 'number' || !Number.isFinite(pct) ? null : Math.max(0, Math.min(100, pct));
    });
    if (!usable.some(pct => pct !== null)) {
      container.appendChild(node('p', 'health-analytics-empty', '所选周期内暂无有效测活历史'));
      return;
    }
    const chart = node('div', 'health-analytics-chart');
    const yAxis = node('div', 'health-analytics-axis-y');
    for (const pct of [100, 50, 0]) yAxis.appendChild(node('span', 'health-analytics-axis-label', `${pct}%`));
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 640 200');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', '每日存活率趋势图');
    const title = document.createElementNS(NS, 'title');
    title.textContent = '每日存活率与测活次数';
    svg.appendChild(title);
    for (const y of [24, 90, 156]) {
      const line = document.createElementNS(NS, 'line');
      line.setAttribute('x1', '80'); line.setAttribute('x2', '624');
      line.setAttribute('y1', String(y)); line.setAttribute('y2', String(y));
      line.setAttribute('class', 'health-analytics-grid-line');
      svg.appendChild(line);
    }
    const coords = usable.map((pct, index) => pct === null ? null : {
      x: 80 + (rows.length < 2 ? 272 : index * 544 / (rows.length - 1)), y: 156 - pct * 1.32,
      description: `${safeText(rows[index].day, 10)} · ${number.format(pct)}% 存活 · ${number.format(safeCount(rows[index].checks))} 次`,
    });
    let continuing = false;
    const pathData = [];
    for (const point of coords) {
      if (!point) { continuing = false; continue; }
      pathData.push(`${continuing ? 'L' : 'M'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`);
      continuing = true;
    }
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', pathData.join(' '));
    path.setAttribute('class', 'health-analytics-trend-line');
    svg.appendChild(path);
    for (const point of coords) {
      if (!point) continue;
      const circle = document.createElementNS(NS, 'circle');
      circle.setAttribute('cx', point.x.toFixed(1)); circle.setAttribute('cy', point.y.toFixed(1)); circle.setAttribute('r', '3.5');
      circle.setAttribute('class', 'health-analytics-trend-point');
      const pointTitle = document.createElementNS(NS, 'title');
      pointTitle.textContent = point.description;
      circle.appendChild(pointTitle);
      svg.appendChild(circle);
    }
    const xAxis = node('div', 'health-analytics-axis-x' + (rows.length < 2 ? ' is-single' : ''));
    for (const index of rows.length < 2 ? [0] : [0, rows.length - 1]) {
      xAxis.appendChild(node('span', 'health-analytics-axis-label', safeText(rows[index].day, 10)));
    }
    chart.append(svg, yAxis, xAxis);
    container.appendChild(chart);
    const latest = rows.slice(-7);
    const list = node('div', 'health-analytics-trend-list');
    for (const item of latest) {
      const rate = item.alive_pct === null || !Number.isFinite(item.alive_pct) ? '暂无检测' : `${number.format(item.alive_pct)}% 存活`;
      list.appendChild(node('span', '', `${safeText(item.day, 10)} · ${rate} · ${number.format(safeCount(item.checks))} 次`));
    }
    container.appendChild(list);
  }

  function render(data) {
    if (!controls || !authorized()) return;
    const report = record(data);
    const status = record(report.status), latency = record(report.latency);
    controls.metrics.replaceChildren();
    addMetric(controls.metrics, '节点存活率', report.alive_pct === null ? '—' : `${number.format(safeCount(report.alive_pct))}%`, `${number.format(safeCount(report.checked))} 个已检测`);
    addMetric(controls.metrics, '平均延迟', latency.avg_ms === null ? '—' : `${number.format(safeCount(latency.avg_ms))} ms`, `${number.format(safeCount(latency.count))} 个有效样本`);
    addMetric(controls.metrics, 'P95 延迟', latency.p95_ms === null ? '—' : `${number.format(safeCount(latency.p95_ms))} ms`,
      latency.min_ms === null ? '暂无有效延迟' : `范围 ${number.format(safeCount(latency.min_ms))}–${number.format(safeCount(latency.max_ms))} ms`);
    addMetric(controls.metrics, '当前库存', number.format(safeCount(report.total)),
      `${number.format(safeCount(status.disabled))} 个已禁用`);
    const generatedAt = safeText(report.generated_at, 64);
    const generatedTime = generatedAt ? new Date(generatedAt) : null;
    const updated = generatedTime && Number.isFinite(generatedTime.getTime())
      ? ` · 更新于 ${generatedTime.toLocaleString('zh-CN', { hour12: false })}` : '';
    controls.status.textContent = `按最近 ${number.format(safeCount(report.days))} 天测活历史汇总${updated}`;
    drawTrend(controls.trendChart, report.trend);

    controls.countrySection.replaceChildren(node('h3', '', '地区健康'));
    const countries = Array.isArray(report.countries) ? report.countries.slice(0, 50) : [];
    if (!countries.length) controls.countrySection.appendChild(node('p', 'empty-mini', '暂无地区数据'));
    for (const item of countries.slice(0, 10)) {
      const country = safeText(item.country, 16);
      const alivePct = typeof item.alive_pct === 'number' && Number.isFinite(item.alive_pct)
        ? Math.max(0, Math.min(100, item.alive_pct)) : null;
      const count = safeCount(item.total), rate = alivePct === null ? '—' : `${number.format(alivePct)}%`;
      const row = onCountry ? node('button', 'health-analytics-row health-analytics-action', '') : node('div', 'health-analytics-row', '');
      if (onCountry) {
        row.type = 'button';
        row.addEventListener('click', () => { if (authorized()) onCountry(country); });
      }
      row.append(node('span', 'health-analytics-row-name', safeText(countryLabel(country)) || country),
        node('span', 'health-analytics-row-meta', `${number.format(count)} 个 · ${alivePct === null ? '未检测' : `${rate} 存活`}`));
      if (onCountry) row.title = '筛选此地区节点';
      controls.countrySection.appendChild(row);
    }

    controls.reasonSection.replaceChildren(node('h3', '', '失效原因'));
    const failures = Array.isArray(report.failure_reasons) ? report.failure_reasons.slice(0, 20) : [];
    if (!failures.length) controls.reasonSection.appendChild(node('p', 'empty-mini', '当前没有记录失效原因'));
    for (const item of failures.slice(0, 8)) {
      const reason = safeText(item.reason, 32);
      const label = Object.hasOwn(REASONS, reason) ? REASONS[reason] : REASONS.other;
      controls.reasonSection.appendChild(node('div', 'health-analytics-row', `${label} · ${number.format(safeCount(item.count))}`));
    }

    controls.slowSection.replaceChildren(node('h3', '', '高延迟节点'));
    const slow = Array.isArray(report.slow_nodes) ? report.slow_nodes.slice(0, 10) : [];
    if (!slow.length) controls.slowSection.appendChild(node('p', 'empty-mini', '暂无有效延迟样本'));
    for (const item of slow) {
      const name = safeText(item.name, 120), country = safeText(item.country, 16);
      const row = onNode ? node('button', 'health-analytics-row health-analytics-action', '') : node('div', 'health-analytics-row', '');
      if (onNode) {
        row.type = 'button';
        row.addEventListener('click', () => { if (authorized()) onNode(name); });
      }
      row.append(node('span', 'health-analytics-row-name', name || country),
        node('span', 'health-analytics-row-meta', `${number.format(safeCount(item.latency_ms))} ms · ${safeText(countryLabel(country)) || country}`));
      controls.slowSection.appendChild(row);
    }
    controls.refresh.disabled = false;
  }

  async function refreshData() {
    if (!api || !controls || !authorized()) { clear(); return; }
    const request = ++requestId, owner = epoch();
    controls.status.textContent = '正在读取节点健康分析';
    controls.refresh.disabled = true;
    try {
      const response = await api(`/api/analytics/health?days=${days}`);
      if (request !== requestId || owner !== epoch() || !authorized()) return;
      render(response.analytics);
    } catch (_) {
      if (request === requestId && owner === epoch() && authorized()) {
        controls.status.textContent = '分析暂时不可用，请稍后重试';
        controls.refresh.disabled = false;
      }
    }
  }

  function bind(options) {
    api = typeof options?.api === 'function' ? options.api : null;
    authorized = typeof options?.authorized === 'function' ? options.authorized : () => false;
    epoch = typeof options?.epoch === 'function' ? options.epoch : () => 0;
    onCountry = typeof options?.onCountry === 'function' ? options.onCountry : null;
    onNode = typeof options?.onNode === 'function' ? options.onNode : null;
    countryLabel = typeof options?.countryLabel === 'function' ? options.countryLabel : value => value;
  }

  window.SubHubHealthAnalytics = Object.freeze({ bind, mount, refresh: refreshData, render, clear });
})();
