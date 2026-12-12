'use strict';

(() => {
  const grades = ['excellent', 'good', 'fair', 'poor', 'unknown'];
  const gradeLabels = { excellent: ['优秀', 'Excellent'], good: ['良好', 'Good'], fair: ['一般', 'Fair'], poor: ['较差', 'Poor'], unknown: ['待评估', 'Unrated'] };
  const origins = { text: ['粘贴导入', 'Paste'], url: ['链接导入', 'URL'], manual: ['手动添加', 'Manual'], subscription: ['订阅来源', 'Subscription'], restore: ['恢复', 'Restore'], sample: ['示例', 'Sample'], demo: ['示例', 'Sample'] };
  const DAY = 86400000;
  let dependencies = {}, root = null, content = null, owner = null, revision = 0;
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (zh, en) => english() ? en : zh;
  const label = pair => pair[english() ? 1 : 0];
  const create = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = String(value);
    if (className) element.className = className;
    return element;
  };
  const date = value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 64) return NaN;
    const normalized = value.trim().replace(' ', 'T');
    const parsed = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : normalized + '+08:00');
    return Number.isFinite(parsed) ? parsed : NaN;
  };
  const quality = (node, clock) => {
    const result = globalThis.SubHubNodeQuality?.scoreNodeQuality?.(node, clock);
    return result && grades.includes(result.grade) ? result : { grade: 'unknown', score: null };
  };
  const bounded = (value, max) => Array.isArray(value) ? value.slice(0, max).filter(record) : [];

  function analyze(nodes, sources, now = Date.now()) {
    const clock = finite(now) && now > 0 ? now : Date.now();
    const list = bounded(nodes, 5000), subscriptions = bounded(sources, 100);
    const distribution = Object.fromEntries(grades.map(grade => [grade, 0]));
    const originCounts = new Map();
    let alive = 0, dead = 0, stale = 0, scoreTotal = 0, scored = 0, sourceFresh = 0, sourceStale = 0, quotaKnown = 0, remaining = 0;
    for (const node of list) {
      if (node.status === 'alive') alive++;
      if (node.status === 'dead') dead++;
      const result = quality(node, clock);
      distribution[result.grade]++;
      if (finite(result.score) && result.score >= 0 && result.score <= 100) { scored++; scoreTotal += result.score; }
      const freshnessMissing = result.grade === 'unknown' || (Array.isArray(result.deductions) && result.deductions.some(item => item && (item.code === 'freshness' || item.code === 'freshness_missing')));
      if (freshnessMissing) stale++;
      const source = Object.hasOwn(origins, node.source) ? node.source : 'other';
      originCounts.set(source, (originCounts.get(source) || 0) + 1);
    }
    for (const source of subscriptions) {
      const synced = date(source.last_sync);
      if (Number.isFinite(synced) && synced <= clock) {
        if (clock - synced <= 7 * DAY) sourceFresh++; else sourceStale++;
      } else sourceStale++;
      const traffic = record(source.traffic) ? source.traffic : null;
      if (traffic && integer(traffic.total) && traffic.total > 0 && integer(traffic.upload) && integer(traffic.download) && Number.isSafeInteger(traffic.upload + traffic.download)) {
        const next = remaining + Math.max(0, traffic.total - traffic.upload - traffic.download);
        if (Number.isSafeInteger(next)) { quotaKnown++; remaining = next; }
      }
    }
    const availability = alive + dead ? Math.round(alive / (alive + dead) * 1000) / 10 : null;
    return { total: list.length, alive, dead, unknown: list.length - alive - dead, availability, stale, distribution,
      scored, averageScore: scored ? Math.round(scoreTotal / scored) : null,
      origins: [...originCounts].map(([key, count]) => ({ key, label: Object.hasOwn(origins, key) ? origins[key] : ['其他来源', 'Other'], count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)),
      sources: subscriptions.length, sourceFresh, sourceStale, quotaKnown, remaining: quotaKnown ? remaining : null, generatedAt: new Date(clock).toISOString() };
  }

  function metric(title, value, note, tone = '') {
    const card = create('article', undefined, 'panel-dashboard-v2-metric ' + (tone ? 'is-' + tone : ''));
    card.append(create('h3', title), create('strong', value), create('p', note));
    return card;
  }

  function renderChart(data) {
    const section = create('section', undefined, 'panel-dashboard-v2-chart');
    section.appendChild(create('h3', text('节点质量分布', 'Node quality distribution')));
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 560 180'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', text('节点质量分布柱图；完整数量见文字列表', 'Node quality distribution chart; complete counts follow in text'));
    const maximum = Math.max(1, ...grades.map(grade => data.distribution[grade]));
    grades.forEach((grade, index) => {
      const count = data.distribution[grade], x = 20 + index * 108, height = count / maximum * 105;
      const bar = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      bar.setAttribute('x', String(x)); bar.setAttribute('y', String(130 - height)); bar.setAttribute('width', '64'); bar.setAttribute('height', String(height)); bar.setAttribute('class', 'dashboard-v2-bar dashboard-v2-' + grade);
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title'); title.textContent = label(gradeLabels[grade]) + ': ' + count; bar.appendChild(title); svg.appendChild(bar);
      const caption = document.createElementNS('http://www.w3.org/2000/svg', 'text'); caption.setAttribute('x', String(x + 32)); caption.setAttribute('y', '151'); caption.setAttribute('text-anchor', 'middle'); caption.textContent = label(gradeLabels[grade]); svg.appendChild(caption);
      const number = document.createElementNS('http://www.w3.org/2000/svg', 'text'); number.setAttribute('x', String(x + 32)); number.setAttribute('y', String(Math.max(14, 123 - height))); number.setAttribute('text-anchor', 'middle'); number.textContent = String(count); svg.appendChild(number);
    });
    section.appendChild(svg);
    const list = create('ul', undefined, 'panel-dashboard-v2-legend');
    for (const grade of grades) list.appendChild(create('li', label(gradeLabels[grade]) + ': ' + data.distribution[grade]));
    section.appendChild(list);
    return section;
  }

  function render(data) {
    if (!content) return;
    content.replaceChildren();
    content.setAttribute('aria-busy', 'false');
    if (!data.total && !data.sources) {
      const empty = create('div', undefined, 'panel-dashboard-v2-empty'); empty.setAttribute('role', 'status');
      empty.append(create('h3', text('暂无面板数据', 'No dashboard data yet')), create('p', text('导入节点或加载来源后，点击刷新查看本地汇总。', 'Import nodes or load sources, then refresh to see the local summary.')));
      content.appendChild(empty); return;
    }
    const metrics = create('div', undefined, 'panel-dashboard-v2-metrics');
    metrics.append(metric(text('节点总数', 'Nodes'), data.total, text('当前已加载节点', 'Currently loaded nodes')),
      metric(text('可用率', 'Availability'), data.availability === null ? text('未知', 'Unknown') : data.availability + '%', data.alive + text(' 存活 · ', ' alive · ') + data.dead + text(' 失效', ' unavailable'), data.availability === null ? 'unknown' : data.availability >= 90 ? 'good' : 'warn'),
      metric(text('平均评分', 'Average score'), data.averageScore === null ? text('待评估', 'Unrated') : data.averageScore + ' / 100', data.scored + text(' 个节点有评分', ' nodes rated')),
      metric(text('测活陈旧/未知', 'Stale/unknown checks'), data.stale, text('超过 7 天或缺少可信时间', 'older than 7 days or missing a trusted timestamp'), data.stale ? 'warn' : 'good'),
      metric(text('来源状态', 'Source status'), data.sources ? data.sourceFresh + ' / ' + data.sources : text('无来源', 'No sources'), text('7 天内有同步证据', 'with sync evidence in 7 days')),
      metric(text('供应商配额快照名义合计', 'Nominal supplier quota snapshot total'), data.remaining === null ? text('未知', 'Unknown') : data.remaining + ' B', text(data.quotaKnown + ' 个来源字段完整；来源可能共用账户并重复计数，不代表可用总量或平台流量。', data.quotaKnown + ' complete source snapshots; shared accounts may be double-counted. Not total available or platform traffic.')));
    content.appendChild(metrics);
    content.appendChild(renderChart(data));
    const details = create('section', undefined, 'panel-dashboard-v2-details'); details.appendChild(create('h3', text('来源构成', 'Source composition')));
    const sourceList = create('ul');
    for (const item of data.origins) sourceList.appendChild(create('li', label(item.label) + ': ' + item.count));
    if (!data.origins.length) sourceList.appendChild(create('li', text('暂无节点来源信息', 'No node source information')));
    details.appendChild(sourceList);
    details.appendChild(create('p', text('数据为本地已加载快照；不代表全库、SLA 或平台额度。生成时间：', 'Data is a local loaded snapshot; it is not full inventory, SLA, or platform quota. Generated: ') + data.generatedAt));
    content.appendChild(details);
  }

  function clear() { revision++; owner = null; if (content) { content.replaceChildren(); content.setAttribute('aria-busy', 'false'); } if (root) root.hidden = true; }
  function refresh() {
    if (dependencies.authorized?.() !== true) { clear(); return null; }
    owner = dependencies.epoch?.(); const data = analyze(dependencies.getNodes?.(), dependencies.getSubs?.()); render(data); if (root) root.hidden = false; return data;
  }
  function update() { if (dependencies.authorized?.() !== true) clear(); else refresh(); }
  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section', undefined, 'panel-dashboard-v2'); root.setAttribute('aria-label', text('仪表盘二期', 'Dashboard overview'));
    const heading = create('h2', text('面板仪表盘', 'Panel dashboard')); const note = create('p', text('本地聚合已加载节点和来源，不会产生额外请求；点击刷新读取当前页面数据。', 'Local aggregation of loaded nodes and sources; no extra request. Refresh reads data already in this page.'));
    const button = create('button', text('刷新仪表盘', 'Refresh dashboard'), 'btn btn-ghost'); button.type = 'button'; button.addEventListener('click', () => refresh());
    content = create('div'); content.setAttribute('aria-live', 'polite'); content.setAttribute('aria-busy', 'true'); root.append(heading, note, button, content); parent.appendChild(root); root.hidden = dependencies.authorized?.() !== true; return root;
  }
  function bind(value) { clear(); dependencies = value || {}; }
  globalThis.SubHubPanelDashboardV2 = Object.freeze({ bind, analyze, mount, refresh, update, clear, render });
})();
