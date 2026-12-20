(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg', DAY = 86400000;
  const grades = { excellent: '优秀', good: '良好', fair: '一般', poor: '较差', unknown: '待评估' };
  const sources = { text: '粘贴导入', url: '链接导入', manual: '手动添加', sample: '示例', restore: '恢复', demo: '示例', subscription: '订阅来源' };
  const skipped = new Set(['udp_unsupported', 'platform_restricted', 'dns']);
  const safeText = (value, fallback = '未知') => typeof value === 'string' && value.trim() ? value.slice(0, 120) : fallback;
  const time = value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 64) return NaN;
    const valueText = value.trim().replace(' ', 'T');
    return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(valueText) ? valueText : valueText + '+08:00');
  };
  const dayLabel = stamp => new Date(stamp + 8 * 3600000).toISOString().slice(0, 10);
  let root = null, controls = null, nodes = [], deps = {}, owner = null, days = 14, generation = 0, exportSnapshot = null;
  const allowed = () => typeof deps.authorized === 'function' && deps.authorized();
  const epoch = () => typeof deps.epoch === 'function' ? deps.epoch() : 0;

  function element(tag, className, value) {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (value !== undefined) result.textContent = value;
    return result;
  }

  function analyze(input, now = Date.now(), period = 14) {
    const list = Array.isArray(input) ? input.filter(item => item && typeof item === 'object' && !Array.isArray(item)) : [];
    const quality = Object.fromEntries(Object.keys(grades).map(key => [key, 0]));
    const protocols = new Map(), origins = new Map(), countries = new Map(), trend = new Map(), sourceHealth = new Map(), failureNodesByDay = new Map();
    let alive = 0, checked = 0, latencyTotal = 0, latencyCount = 0;
    const windowDays = [7, 14, 30].includes(period) ? period : 14;
    const lastTrendStamp = Date.parse(dayLabel(now) + 'T00:00:00+08:00'), firstTrendStamp = lastTrendStamp - (windowDays - 1) * DAY;
    const slow = [], cutoff = firstTrendStamp;
    for (const [nodeIndex, node] of list.entries()) {
      const rating = globalThis.SubHubNodeQuality.scoreNodeQuality(node, now);
      quality[rating.grade]++;
      const protocol = safeText(node.type), origin = Object.hasOwn(sources, node.source) ? sources[node.source] : '其他来源';
      protocols.set(protocol, (protocols.get(protocol) || 0) + 1); origins.set(origin, (origins.get(origin) || 0) + 1);
      const comparison = sourceHealth.get(origin) || { key: origin, count: 0, alive: 0, checked: 0, scored: 0, quality: Object.fromEntries(Object.keys(grades).map(key => [key, 0])) };
      comparison.count++; comparison.quality[rating.grade]++;
      if (rating.score !== null) comparison.scored++;
      if (node.status === 'alive' || node.status === 'dead') comparison.checked++;
      if (node.status === 'alive') comparison.alive++;
      sourceHealth.set(origin, comparison);
      const country = safeText(node.country, 'OTHER'), place = countries.get(country) || { key: country, count: 0, alive: 0, checked: 0 };
      place.count++;
      if (node.status === 'alive' || node.status === 'dead') { checked++; place.checked++; }
      if (node.status === 'alive') {
        alive++; place.alive++;
        if (typeof node.latency_ms === 'number' && Number.isFinite(node.latency_ms) && node.latency_ms >= 0) {
          latencyTotal += node.latency_ms; latencyCount++;
          const id = typeof node.id === 'string' && node.id.length <= 128 && node.id.trim() ? node.id : null;
          slow.push({ id, name: safeText(node.name), ms: node.latency_ms });
        }
      }
      countries.set(country, place);
      for (const entry of (Array.isArray(node.history) ? node.history : []).slice(-14)) {
        if (!entry || typeof entry !== 'object' || skipped.has(entry.reason) || (entry.ok !== 0 && entry.ok !== 1)) continue;
        const stamp = time(entry.t);
        if (!Number.isFinite(stamp) || stamp < cutoff || stamp > now + 300000) continue;
        const day = dayLabel(stamp), point = trend.get(day) || { day, checks: 0, failures: 0 };
        point.checks++; point.failures += entry.ok === 0 ? 1 : 0; trend.set(day, point);
        if (entry.ok === 0) {
          let failedNodes = failureNodesByDay.get(day);
          if (!failedNodes) { failedNodes = new Map(); failureNodesByDay.set(day, failedNodes); }
          let failedNode = failedNodes.get(nodeIndex);
          if (!failedNode) {
            const id = typeof node.id === 'string' && node.id.length <= 128 && node.id.trim() ? node.id : null;
            failedNode = { id, name: safeText(node.name), failures: 0 };
            failedNodes.set(nodeIndex, failedNode);
          }
          failedNode.failures++;
        }
      }
    }
    const breakdown = map => Array.from(map, ([key, count]) => ({ key, count })).sort((left, right) => right.count - left.count || left.key.localeCompare(right.key));
    const points = [];
    if (trend.size) {
      for (let stamp = firstTrendStamp; stamp <= lastTrendStamp; stamp += DAY) {
        const day = dayLabel(stamp); points.push(trend.get(day) || { day, checks: 0, failures: 0 });
      }
    }
    const trendDetails = points.filter(point => point.checks).map(point => ({
      day: point.day, checks: point.checks, failures: point.failures,
      failedNodes: Array.from(failureNodesByDay.get(point.day)?.values() || [])
        .sort((left, right) => right.failures - left.failures || left.name.localeCompare(right.name)),
    }));
    return { total: list.length, alive, checked, quality, protocols: breakdown(protocols), sources: breakdown(origins),
      sourceHealth: Array.from(sourceHealth.values()).sort((left, right) => right.count - left.count || left.key.localeCompare(right.key)),
      countries: Array.from(countries.values()).sort((left, right) => right.count - left.count),
      average: latencyCount ? Math.round(latencyTotal / latencyCount) : null, trendDetails,
      slow: slow.sort((left, right) => right.ms - left.ms).slice(0, 5), trend: points };
  }

  function failureRate(failures, samples) {
    return samples ? Math.round(failures * 1000 / samples) / 10 : null;
  }

  function createExportPayload(report, period, generatedAt, format) {
    if (!report || report.total < 1 || ![7, 14, 30].includes(period) || !Number.isFinite(generatedAt) ||
        !['json', 'csv'].includes(format)) return null;
    const trend = Array.isArray(report.trend) ? report.trend : [];
    const samples = trend.reduce((sum, point) => sum + point.checks, 0);
    const failures = trend.reduce((sum, point) => sum + point.failures, 0);
    const quality = Object.fromEntries(Object.keys(grades).map(grade => [grade, report.quality[grade]]));
    const data = {
      schema: 'subhub.health-analysis.aggregate.v1',
      generated_at_utc: new Date(generatedAt).toISOString(),
      scope: { kind: 'current_loaded_node_list', node_count: report.total },
      window: { days: period, day_timezone: 'UTC+08:00', per_node_history_limit: 14 },
      summary: {
        checked_nodes: report.checked,
        alive_nodes: report.alive,
        alive_rate_percent: report.checked ? Math.round(report.alive * 1000 / report.checked) / 10 : null,
        average_tcp_latency_ms: report.average,
        quality_counts: quality,
        history_samples: samples,
        history_failures: failures,
        history_failure_rate_percent: failureRate(failures, samples),
      },
      daily: trend.map(point => ({ day: point.day, samples: point.checks, failures: point.failures,
        failure_rate_percent: failureRate(point.failures, point.checks) })),
    };
    const day = data.generated_at_utc.slice(0, 10);
    const extension = format === 'json' ? 'json' : 'csv';
    const filename = 'health-analysis-' + day + '.' + extension;
    if (format === 'json') return { filename, mime: 'application/json;charset=utf-8', content: JSON.stringify(data, null, 2) };
    const fields = ['record_type', 'generated_at_utc', 'window_days', 'loaded_nodes', 'checked_nodes', 'alive_nodes',
      'alive_rate_percent', 'average_tcp_latency_ms', 'quality_excellent', 'quality_good', 'quality_fair', 'quality_poor',
      'quality_unknown', 'history_samples', 'history_failures', 'history_failure_rate_percent', 'daily_date',
      'daily_samples', 'daily_failures', 'daily_failure_rate_percent'];
    const summary = data.summary;
    const rows = [['summary', data.generated_at_utc, period, report.total, summary.checked_nodes, summary.alive_nodes,
      summary.alive_rate_percent, summary.average_tcp_latency_ms, ...Object.keys(grades).map(grade => quality[grade]),
      samples, failures, summary.history_failure_rate_percent, null, null, null, null]];
    for (const point of data.daily) rows.push(['daily', data.generated_at_utc, period, report.total, null, null, null, null,
      null, null, null, null, null, null, null, null, point.day, point.samples, point.failures, point.failure_rate_percent]);
    const csvCell = value => {
      if (value === null || value === undefined) return 'null';
      if (typeof value === 'number') return String(value);
      const text = String(value);
      const protectedText = /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
      return /[",\r\n]/.test(protectedText) ? '"' + protectedText.replace(/"/g, '""') + '"' : protectedText;
    };
    return { filename, mime: 'text/csv;charset=utf-8', content: [fields, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') };
  }

  function clearExport(message) {
    exportSnapshot = null;
    if (!controls) return;
    controls.exportJson.disabled = true;
    controls.exportCsv.disabled = true;
    controls.exportStatus.textContent = message;
  }

  function downloadPayload(payload) {
    if (typeof deps.downloadFile === 'function') return deps.downloadFile(payload);
    if (typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function' || typeof document.body?.appendChild !== 'function') throw new Error('download_unavailable');
    const url = URL.createObjectURL(new Blob([payload.content], { type: payload.mime }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = payload.filename;
    anchor.hidden = true;
    document.body.appendChild(anchor);
    try { anchor.click(); }
    finally {
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }
  }

  function exportReport(format) {
    const snapshot = exportSnapshot;
    if (!allowed()) { clear(); return false; }
    if (!snapshot || snapshot.owner !== epoch() || snapshot.generation !== generation) {
      clear();
      if (allowed()) {
        controls.status.textContent = '会话或分析快照已变化；已清除旧分析，请重算当前列表。';
        controls.button.disabled = false;
      }
      return false;
    }
    const payload = createExportPayload(snapshot.report, snapshot.days, snapshot.generatedAt, format);
    if (!payload) { clearExport('当前分析没有可导出的汇总数据。'); return false; }
    try {
      downloadPayload(payload);
      if (exportSnapshot === snapshot && allowed() && snapshot.owner === epoch() && snapshot.generation === generation) {
        controls.exportStatus.textContent = format === 'json' ? '匿名 JSON 汇总已交给浏览器下载。' : '匿名 CSV 汇总已交给浏览器下载。';
      }
      return true;
    } catch {
      if (exportSnapshot === snapshot && allowed() && snapshot.owner === epoch() && snapshot.generation === generation) {
        controls.exportStatus.textContent = '本地下载未完成；分析数据仍在当前面板，可重试。';
      }
      return false;
    }
  }

  function mount(parent) {
    if (!parent || typeof parent.appendChild !== 'function') return null;
    if (root?.parentNode) root.parentNode.removeChild(root);
    root = element('section', 'health-analytics'); root.setAttribute('aria-labelledby', 'healthAnalyticsTitle');
    const header = element('div', 'health-analytics-head'), heading = element('h2', 'card-title', '节点健康分析'); heading.id = 'healthAnalyticsTitle';
    const actions = element('div', 'health-analytics-actions'), label = element('label', 'health-analytics-period-label', '历史窗口');
    const select = element('select', 'input select'); select.setAttribute('aria-label', '近期失败趋势窗口');
    for (const count of [7, 14, 30]) { const option = element('option', '', count + ' 天'); option.value = String(count); option.selected = count === days; select.appendChild(option); }
    select.addEventListener('change', () => { if ([7, 14, 30].includes(Number(select.value))) { days = Number(select.value); refresh(); } });
    label.appendChild(select);
    const button = element('button', 'btn btn-ghost btn-sm', '重算当前列表'); button.type = 'button'; button.addEventListener('click', refresh);
    actions.append(label, button); header.append(heading, actions);
    const status = element('p', 'health-analytics-status', '等待节点列表'); status.setAttribute('role', 'status');
    const exportDetails = element('details', 'health-analytics-export');
    exportDetails.appendChild(element('summary', '', '匿名导出当前分析'));
    const exportNote = element('p', 'health-analytics-note', '仅导出当前已加载列表的聚合计数与逐日 TCP 样本；不含节点、来源、账号或连接信息。它不是全库报告、实时状态或 SLA。');
    const exportActions = element('div', 'health-analytics-export-actions');
    const exportJson = element('button', 'btn btn-ghost btn-sm', '下载 JSON'); exportJson.type = 'button'; exportJson.disabled = true;
    const exportCsv = element('button', 'btn btn-ghost btn-sm', '下载 CSV'); exportCsv.type = 'button'; exportCsv.disabled = true;
    exportJson.setAttribute('aria-label', '下载匿名健康分析 JSON 汇总');
    exportCsv.setAttribute('aria-label', '下载匿名健康分析 CSV 汇总');
    exportJson.addEventListener('click', () => exportReport('json'));
    exportCsv.addEventListener('click', () => exportReport('csv'));
    exportActions.append(exportJson, exportCsv);
    const exportStatus = element('p', 'health-analytics-export-status');
    exportStatus.setAttribute('role', 'status'); exportStatus.setAttribute('aria-live', 'polite'); exportStatus.setAttribute('aria-atomic', 'true');
    exportDetails.append(exportNote, exportActions, exportStatus);
    const content = element('div', 'health-analytics-content'); root.append(header, status, exportDetails, content); parent.appendChild(root);
    controls = { status, content, select, button, exportJson, exportCsv, exportStatus }; refresh(); return root;
  }

  function clear() {
    generation++; nodes = []; owner = null;
    if (!controls) return;
    clearExport('当前会话没有可导出的分析数据。');
    controls.content.replaceChildren(); controls.status.textContent = '分析暂不可用'; controls.button.disabled = controls.select.disabled = true;
  }

  function showReadError() {
    generation++; nodes = []; owner = null;
    if (!controls) return;
    controls.content.replaceChildren(element('p', 'health-analytics-error', '无法读取当前节点列表。修复或刷新列表后可重算。'));
    controls.status.textContent = '健康分析读取失败；未保留旧账号分析结果。';
    controls.button.disabled = controls.select.disabled = !allowed();
    clearExport('读取失败；修复或刷新节点列表后才能导出。');
  }

  function section(title) { const result = element('section', 'health-analytics-section'); result.appendChild(element('h3', '', title)); return result; }

  function bars(parent, entries, total) {
    const list = element('ul', 'health-analytics-bars');
    for (const entry of entries) {
      const row = element('li', 'health-analytics-bar-row'), track = element('span', 'health-analytics-bar-track'); track.setAttribute('aria-hidden', 'true');
      const fill = element('span', 'health-analytics-bar-fill' + (entry.grade ? ' quality-' + entry.grade : ''));
      fill.setAttribute('style', 'width:' + Math.round(entry.count / total * 100) + '%'); track.appendChild(fill);
      row.append(element('span', '', entry.label || entry.key), element('span', 'health-analytics-row-meta', `${entry.count} 个 · ${Math.round(entry.count / total * 100)}%`), track); list.appendChild(row);
    }
    parent.appendChild(list);
  }

  function dailyFailureLabel(point) {
    if (!point.checks) return `${point.day} · 无样本`;
    const rounded = Math.round(point.failures / point.checks * 1000) / 10;
    const share = rounded === 0 && point.failures > 0 ? '<0.1%' : rounded === 100 && point.failures < point.checks ? '>99.9%' : rounded + '%';
    return `${point.day} · ${point.failures}/${point.checks} 次失败（${share}）`;
  }

  function renderFailureDrilldown(select, status, list, details, renderOwner, renderGeneration) {
    const detail = details.find(item => item.day === select.value) || details.at(-1);
    if (!detail) {
      status.textContent = '当前窗口没有可展开的测活日期。';
      list.replaceChildren(element('li', 'health-analytics-empty', '暂无失败节点详情。'));
      return;
    }
    const failureShare = dailyFailureLabel(detail);
    status.textContent = failureShare + '；涉及 ' + detail.failedNodes.length + ' 个失败节点。';
    const rows = [];
    const shown = detail.failedNodes.slice(0, 50);
    if (!shown.length) rows.push(element('li', 'health-analytics-empty', '该日有效样本没有失败节点。'));
    for (const item of shown) {
      const actionable = typeof item.id === 'string' && typeof deps.onNode === 'function';
      const row = element(actionable ? 'button' : 'span', 'health-analytics-drilldown-node' + (actionable ? ' health-analytics-drilldown-action' : ''));
      if (actionable) {
        row.type = 'button';
        row.setAttribute('aria-label', item.name + '，' + item.failures + ' 次失败；打开节点详情');
        row.addEventListener('click', () => {
          if (allowed() && renderOwner === owner && renderOwner === epoch() && renderGeneration === generation) deps.onNode(item.id);
        });
      }
      row.append(element('span', 'health-analytics-row-name', item.name), element('span', 'health-analytics-row-meta', item.failures + ' 次失败'));
      const container = element('li', 'health-analytics-drilldown-item'); container.appendChild(row); rows.push(container);
    }
    if (detail.failedNodes.length > shown.length) {
      rows.push(element('li', 'health-analytics-note', '仅显示前 50 个节点；' + (detail.failedNodes.length - shown.length) + ' 个节点未展开。'));
    }
    list.replaceChildren(...rows);
  }

  function drawFailureDrilldown(parent, details, renderOwner, renderGeneration) {
    const group = element('div', 'health-analytics-drilldown');
    group.appendChild(element('h4', '', '按日期查看失败节点'));
    const label = element('label', 'health-analytics-drilldown-label', '有样本的日期');
    const select = element('select', 'input select'); select.setAttribute('aria-label', '选择日期查看失败节点');
    for (const detail of details) {
      const option = element('option', '', detail.day + ' · ' + detail.failures + '/' + detail.checks + ' 次失败');
      option.value = detail.day; select.appendChild(option);
    }
    select.value = details.at(-1)?.day || '';
    label.appendChild(select);
    const status = element('p', 'health-analytics-drilldown-status');
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
    const list = element('ul', 'health-analytics-drilldown-list'); list.setAttribute('aria-label', '所选日期的失败节点');
    select.addEventListener('change', () => {
      if (allowed() && renderOwner === owner && renderOwner === epoch() && renderGeneration === generation) {
        renderFailureDrilldown(select, status, list, details, renderOwner, renderGeneration);
      }
    });
    group.append(label, status, list); parent.appendChild(group);
    renderFailureDrilldown(select, status, list, details, renderOwner, renderGeneration);
  }

  function drawTrend(parent, points, trendDetails, renderOwner, renderGeneration) {
    if (!points.length) { parent.appendChild(element('p', 'health-analytics-empty', '所选窗口内暂无有效测活历史；测活后将显示失败趋势。')); return; }
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 640 190'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', '每日测活失败比例，缺少样本的日期断开');
    const title = document.createElementNS(NS, 'title'); title.textContent = '近期失败比例（0%–100%）'; svg.appendChild(title);
    for (const [level, y] of [[100, 20], [50, 85], [0, 150]]) {
      const line = document.createElementNS(NS, 'line');
      for (const [key, value] of Object.entries({ x1: 48, x2: 620, y1: y, y2: y, class: 'health-analytics-grid-line' })) line.setAttribute(key, String(value));
      const label = document.createElementNS(NS, 'text'); label.setAttribute('x', '0'); label.setAttribute('y', String(y + 4)); label.setAttribute('class', 'health-analytics-svg-label'); label.textContent = level + '%'; svg.append(line, label);
    }
    const path = document.createElementNS(NS, 'path'); let continuing = false; const pathData = [];
    for (const [index, point] of points.entries()) {
      if (!point.checks) { continuing = false; continue; }
      const x = points.length === 1 ? 334 : 48 + index * 572 / (points.length - 1), rate = point.failures / point.checks * 100, y = 150 - rate * 1.3;
      pathData.push(`${continuing ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`); continuing = true;
      const circle = document.createElementNS(NS, 'circle');
      circle.setAttribute('cx', x.toFixed(1)); circle.setAttribute('cy', y.toFixed(1)); circle.setAttribute('r', '4'); circle.setAttribute('class', 'health-analytics-failure-point');
      const pointTitle = document.createElementNS(NS, 'title'); pointTitle.textContent = dailyFailureLabel(point); circle.appendChild(pointTitle); svg.appendChild(circle);
    }
    path.setAttribute('d', pathData.join(' ')); path.setAttribute('class', 'health-analytics-failure-line'); svg.appendChild(path); parent.appendChild(svg);
    const dates = element('div', 'health-analytics-trend-dates'); dates.append(element('span', '', points[0].day), element('span', '', points.at(-1).day)); parent.appendChild(dates);
    const details = element('details', 'health-analytics-history-details'); details.appendChild(element('summary', '', '查看每日样本（' + points.filter(point => point.checks).length + ' 天有记录）'));
    const list = element('ul', 'health-analytics-trend-list');
    for (const point of points) list.appendChild(element('li', '', dailyFailureLabel(point)));
    details.appendChild(list); parent.appendChild(details);
    drawFailureDrilldown(parent, trendDetails, renderOwner, renderGeneration);
    const checks = points.reduce((sum, point) => sum + point.checks, 0), failures = points.reduce((sum, point) => sum + point.failures, 0);
    const observed = points.filter(point => point.checks > 0);
    if (!failures) parent.appendChild(element('p', 'health-analytics-trend-summary', '所选窗口的有效历史未记录失败。'));
    else {
      const peak = observed.reduce((highest, point) => point.failures / point.checks > highest.failures / highest.checks ? point : highest);
      parent.appendChild(element('p', 'health-analytics-trend-summary', `样本内失败比例最高：${dailyFailureLabel(peak)}。样本数量有限，不代表长期可用率。`));
    }
    parent.appendChild(element('p', 'health-analytics-note', `窗口内 ${checks} 次有效记录，${failures} 次失败；${points.filter(point => point.checks).length} 天有样本。点的比例以当天记录数为分母，不代表完整每日可用率。`));
    const volumes = element('div', 'health-analytics-volumes'); volumes.setAttribute('aria-hidden', 'true');
    const maximum = Math.max(...points.map(point => point.checks), 1);
    for (const point of points) {
      const bar = element('span', 'health-analytics-volume' + (point.checks ? '' : ' is-empty'));
      bar.setAttribute('style', 'height:' + Math.round(point.checks / maximum * 36) + 'px'); volumes.appendChild(bar);
    }
    parent.append(element('p', 'health-analytics-note', '每日样本量（与上方日期对齐；详细数量见“查看每日样本”）'), volumes);
  }

  function drawSourceComparison(parent, entries) {
    parent.appendChild(element('p', 'health-analytics-note', '按公开导入类型比较当前快照，非供应商排名。质量条含待评估节点；存活率仅以已检测节点为分母。'));
    for (const entry of entries) {
      const row = element('div', 'health-analytics-source-comparison');
      const heading = element('h4', '', entry.key + ' · ' + entry.count + ' 个节点');
      const track = element('div', 'health-analytics-quality-stack'); track.setAttribute('aria-hidden', 'true');
      const descriptions = [];
      for (const [grade, label] of Object.entries(grades)) {
        const count = entry.quality[grade];
        descriptions.push(label + ' ' + count);
        if (!count) continue;
        const segment = element('span', 'health-analytics-quality-segment quality-' + grade);
        segment.setAttribute('style', 'width:' + (count / entry.count * 100).toFixed(2) + '%'); track.appendChild(segment);
      }
      row.append(heading, track, element('p', 'health-analytics-source-grades', descriptions.join(' · ')),
        element('p', 'health-analytics-note', '有效评分覆盖 ' + Math.round(entry.scored / entry.count * 100) + '%；' + (entry.checked ? '当前已检测存活率 ' + Math.round(entry.alive / entry.checked * 100) + '%（' + entry.alive + '/' + entry.checked + '）' : '尚无已检测节点')));
      parent.appendChild(row);
    }
  }

  function render(input) {
    if (!allowed() || owner !== epoch()) { clear(); return; }
    if (!controls) return;
    const renderOwner = owner, renderGeneration = ++generation;
    clearExport('正在计算当前列表摘要…');
    let report;
    const now = Date.now();
    try { report = analyze(Array.isArray(input) ? input : input?.nodes || nodes, now, days); }
    catch { showReadError(); return; }
    controls.content.replaceChildren(); controls.button.disabled = controls.select.disabled = false;
    controls.status.textContent = `当前已加载列表 ${report.total} 个节点；历史窗口 ${days} 天、每节点最多 14 条有效 TCP 测活记录。评分与列表一致，不代表长期可用率或实际网速。`;
    if (!report.total) {
      clearExport('当前列表没有节点；没有可导出的分析摘要。');
      controls.content.appendChild(element('p', 'health-analytics-empty', '当前列表没有节点。导入节点或调整节点筛选后，分析会随列表更新。'));
      return;
    }
    exportSnapshot = { report, days, generatedAt: now, owner: renderOwner, generation: renderGeneration };
    controls.exportJson.disabled = controls.exportCsv.disabled = false;
    controls.exportStatus.textContent = report.trend.length
      ? '当前范围可导出；逐日日期按 UTC+08:00 统计，缺样本日的比例保留为未知。'
      : '当前范围无有效测活历史；仍可导出节点质量摘要，历史指标保留为未知。';
    const metrics = element('div', 'health-analytics-metrics');
    for (const [name, value, detail] of [['当前列表', String(report.total), '沿用当前搜索、状态及地区结果'], ['已检测存活率', report.checked ? Math.round(report.alive / report.checked * 100) + '%' : '—', report.checked + ' 个已检测'], ['平均 TCP 延迟', report.average === null ? '—' : report.average + ' ms', '仅当前存活节点有效延迟'], ['待评估', String(report.quality.unknown), '缺少有效测活证据']]) {
      const metric = element('div', 'health-analytics-metric'); metric.append(element('span', 'health-analytics-metric-label', name), element('strong', 'health-analytics-metric-value', value), element('span', 'health-analytics-metric-detail', detail)); metrics.appendChild(metric);
    }
    controls.content.appendChild(metrics);
    const grid = element('div', 'health-analytics-grid'), quality = section('质量分布');
    bars(quality, Object.entries(report.quality).map(([grade, count]) => ({ grade, label: grades[grade], count })), report.total);
    if (report.quality.unknown === report.total) quality.appendChild(element('p', 'health-analytics-empty', '全部节点待评估；运行测活后可查看质量分布。'));
    const protocol = section('协议构成'); bars(protocol, report.protocols, report.total);
    const origin = section('来源构成'); bars(origin, report.sources, report.total); origin.appendChild(element('p', 'health-analytics-note', '来源按公开类型归类，不区分供应商，也不评价来源质量。'));
    grid.append(quality, protocol, origin); controls.content.appendChild(grid);
    const comparison = section('来源类型健康对比'); drawSourceComparison(comparison, report.sourceHealth); controls.content.appendChild(comparison);
    const trend = section('近期失败趋势'); drawTrend(trend, report.trend, report.trendDetails, renderOwner, renderGeneration); controls.content.appendChild(trend);
    const lower = element('div', 'health-analytics-grid'), countries = section('地区健康'), slow = section('高延迟节点');
    for (const place of report.countries.slice(0, 10)) {
      const row = element(deps.onCountry ? 'button' : 'div', 'health-analytics-row' + (deps.onCountry ? ' health-analytics-action' : ''));
      if (deps.onCountry) {
        row.type = 'button';
        row.addEventListener('click', () => {
          if (allowed() && renderOwner === owner && renderOwner === epoch() && renderGeneration === generation) deps.onCountry(place.key);
        });
      }
      row.append(element('span', 'health-analytics-row-name', deps.countryLabel ? safeText(deps.countryLabel(place.key)) : place.key), element('span', 'health-analytics-row-meta', `${place.count} 个 · ${place.checked ? Math.round(place.alive / place.checked * 100) + '% 存活' : '未检测'}`)); countries.appendChild(row);
    }
    if (!report.slow.length) slow.appendChild(element('p', 'health-analytics-empty', '暂无有效延迟样本'));
    for (const item of report.slow) {
      const actionable = typeof item.id === 'string' && typeof deps.onNode === 'function';
      const row = element(actionable ? 'button' : 'div', 'health-analytics-row' + (actionable ? ' health-analytics-action' : ''));
      if (actionable) {
        row.type = 'button';
        row.addEventListener('click', () => {
          if (allowed() && renderOwner === owner && renderOwner === epoch() && renderGeneration === generation) deps.onNode(item.id);
        });
      }
      row.append(element('span', 'health-analytics-row-name', item.name), element('span', 'health-analytics-row-meta', item.ms + ' ms')); slow.appendChild(row);
    }
    lower.append(countries, slow); controls.content.appendChild(lower);
  }

  function updateNodes(input) { if (!allowed()) { clear(); return; } nodes = Array.isArray(input) ? input : []; owner = epoch(); render(nodes); }
  function refresh() {
    if (!allowed()) { clear(); return; }
    try {
      if (typeof deps.getNodes === 'function') updateNodes(deps.getNodes());
      else if (owner === epoch()) render(nodes);
      else clear();
    } catch { showReadError(); }
  }
  function bind(options) { clear(); deps = options || {}; }
  window.SubHubHealthAnalytics = Object.freeze({ bind, mount, refresh, render, clear, updateNodes, analyze, createExportPayload });
})();
