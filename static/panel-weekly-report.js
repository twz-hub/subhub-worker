'use strict';

(() => {
  const DAY = 86400000;
  const grades = ['excellent', 'good', 'fair', 'poor', 'unknown'];
  const labels = ['优秀', '良好', '一般', '较差', '待评估'];
  const origins = { text: '粘贴导入', url: '链接导入', manual: '手动添加', sample: '示例', demo: '示例', restore: '恢复', subscription: '订阅来源' };
  const skipped = new Set(['udp_unsupported', 'platform_restricted', 'dns']);
  let deps = {}, root = null, output = null, feedback = null, visuals = null, owner = null, revision = 0, reportText = '', mountVersion = 0, controlsVersion = 0;
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (chinese, translated) => english() ? translated : chinese;
  const allowed = () => deps.authorized?.() === true;
  const epoch = () => deps.epoch?.();
  const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const timestamp = value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 64) return NaN;
    if (globalThis.SubHubTime && !globalThis.SubHubTime.validCalendarDate(value)) return NaN;
    const text = value.trim().replace(' ', 'T');
    return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : text + '+08:00');
  };
  const day = value => new Date(value + 8 * 3600000).toISOString().slice(0, 10);
  const bounded = value => Array.isArray(value) ? value.slice(0, 5000).filter(record) : [];

  function analyze(nodes, subs, now = Date.now()) {
    const clock = finite(now) && now <= 8640000000000000 - DAY ? now : Date.now();
    const cutoff = clock - 7 * DAY, list = bounded(nodes), sources = bounded(subs).slice(0, 100);
    const quality = Object.fromEntries(grades.map(grade => [grade, 0]));
    const types = new Map(), buckets = new Map();
    let alive = 0, dead = 0, samples = 0, failures = 0, nodesWithSamples = 0, syncKnown = 0, syncRecent = 0, trafficKnown = 0, trafficRemaining = 0;
    for (const node of list) {
      const result = globalThis.SubHubNodeQuality?.scoreNodeQuality(node, clock);
      quality[result && grades.includes(result.grade) ? result.grade : 'unknown']++;
      if (node.status === 'alive') alive++;
      if (node.status === 'dead') dead++;
      const origin = Object.hasOwn(origins, node.source) ? origins[node.source] : '其他来源';
      types.set(origin, (types.get(origin) || 0) + 1);
      let observed = false;
      for (const entry of (Array.isArray(node.history) ? node.history : []).slice(-14)) {
        if (!record(entry) || skipped.has(entry.reason) || ![0, 1].includes(entry.ok)) continue;
        const stamp = timestamp(entry.t);
        if (!Number.isFinite(stamp) || stamp < cutoff || stamp > clock) continue;
        const key = day(stamp), bucket = buckets.get(key) || { day: key, samples: 0, failures: 0 };
        bucket.samples++; samples++; observed = true;
        if (entry.ok === 0) { bucket.failures++; failures++; }
        buckets.set(key, bucket);
      }
      if (observed) nodesWithSamples++;
    }
    for (const source of sources) {
      const stamp = timestamp(source.last_sync);
      if (Number.isFinite(stamp) && stamp <= clock) { syncKnown++; if (stamp >= cutoff) syncRecent++; }
      const traffic = source.traffic;
      if (record(traffic) && Number.isSafeInteger(traffic.total) && traffic.total > 0 && Number.isSafeInteger(traffic.upload) && traffic.upload >= 0 && Number.isSafeInteger(traffic.download) && traffic.download >= 0) {
        const used = traffic.upload + traffic.download;
        if (Number.isFinite(used) && Number.isSafeInteger(traffic.total) && Number.isSafeInteger(used) && Number.isSafeInteger(trafficRemaining + Math.max(0, traffic.total - used))) {
          trafficKnown++; trafficRemaining += Math.max(0, traffic.total - used);
        }
      }
    }
    const trend = [];
    for (let stamp = Date.parse(day(cutoff) + 'T00:00:00+08:00'); stamp <= clock; stamp += DAY) {
      const key = day(stamp); trend.push(buckets.get(key) || { day: key, samples: 0, failures: 0 });
    }
    return { generatedAt: new Date(clock).toISOString(), from: new Date(cutoff).toISOString(), total: list.length,
      alive, dead, unknown: list.length - alive - dead, quality, scored: list.length - quality.unknown, samples, failures, nodesWithSamples,
      successRate: samples ? Math.round((samples - failures) / samples * 1000) / 10 : null,
      trend, origins: [...types].map(([label, count]) => ({ label, count })).sort((left, right) => right.count - left.count || left.label.localeCompare(right.label)),
      sources: sources.length, syncKnown, syncRecent, trafficKnown, trafficRemaining: trafficKnown ? trafficRemaining : null };
  }

  function format(value) {
    if (english()) return ['Node health weekly report (local aggregates)', 'Generated UTC: ' + value.generatedAt,
      'Evidence window: ' + value.from + ' to ' + value.generatedAt + ' (last 7×24 hours)',
      'Scope: up to 5000 loaded nodes and 100 sources, not the complete inventory or SLA. Each node contributes only its last 14 retained TCP observations; DNS, UDP and platform skips are excluded. Clash is not included.',
      'Current nodes: ' + value.total + '; alive ' + value.alive + '; unavailable ' + value.dead + '; unconfirmed ' + value.unknown,
      'Current quality coverage: ' + value.scored + ' / ' + value.total + '; ' + grades.map(grade => grade + ' ' + value.quality[grade]).join(', '),
      'Nodes with window evidence: ' + value.nodesWithSamples + ' / ' + value.total,
      'Window samples: ' + value.samples + '; failures: ' + value.failures + '; sample success: ' + (value.successRate === null ? 'Unknown (no samples)' : value.successRate + '%'),
      'Daily samples / failures (UTC+8; first and last days may be partial; no samples does not mean zero availability):',
      ...value.trend.map(point => point.day + ': ' + point.samples + ' / ' + point.failures),
      'Loaded sources: ' + value.sources + '; valid sync time ' + value.syncKnown + '; latest success within window ' + value.syncRecent + '; missing sync time ' + (value.sources - value.syncKnown),
      'Known remaining quota: ' + (value.trafficRemaining === null ? 'Unknown' : value.trafficRemaining + ' bytes') + ' (' + value.trafficKnown + ' / ' + value.sources + ' sources have complete quota fields; supplier snapshots, not weekly usage or platform quota; freshness is not established here).',
      'Current TCP evidence does not establish proxy protocol availability or throughput. No node names, addresses, internal IDs, source names or credentials are included.'].join('\n');
    return ['订阅健康周报（本地聚合）', '生成时间 UTC：' + value.generatedAt,
      '证据窗口：' + value.from + ' 至 ' + value.generatedAt + '（最近 7×24 小时）',
      '范围：当前已加载最多 5000 个节点、100 个来源；不是全库或 SLA。每节点仅使用最近最多 14 条保留 TCP 记录，排除 DNS/UDP/平台跳过；不混算 Clash。',
      '当前节点：' + value.total + '；存活 ' + value.alive + '；失败 ' + value.dead + '；未确认 ' + value.unknown,
      '当前评分覆盖：' + value.scored + ' / ' + value.total + '；' + grades.map((grade, index) => labels[index] + ' ' + value.quality[grade]).join('、'),
      '窗口内有样本节点：' + value.nodesWithSamples + ' / ' + value.total,
      '窗口有效样本：' + value.samples + '；失败：' + value.failures + '；样本成功率：' + (value.successRate === null ? '未知（无样本）' : value.successRate + '%'),
      '逐日样本 / 失败（北京时间；首尾可能为不完整日，无样本不是零可用率）：',
      ...value.trend.map(point => point.day + '：' + point.samples + ' / ' + point.failures),
      '节点公开来源类型：' + (value.origins.map(item => item.label + ' ' + item.count).join('、') || '无节点'),
      '已加载来源：' + value.sources + '；有可信同步时间 ' + value.syncKnown + '；窗口内最近成功 ' + value.syncRecent + '；缺同步时间 ' + (value.sources - value.syncKnown),
      '已知流量剩余：' + (value.trafficRemaining === null ? '未知' : value.trafficRemaining + ' 字节') + '（' + value.trafficKnown + ' / ' + value.sources + ' 个来源有完整配额字段；其余未知；供应商提供的剩余配额快照，并非本周流量或平台额度。）',
      '评分表示当前近期 TCP 证据，不代表代理协议可用性或实际吞吐；报告不含节点名称、地址、内部标识、来源名称或凭证。'].join('\n');
  }

  function generate() {
    if (!allowed()) { clear(); return false; }
    owner = epoch(); revision++;
    const report = analyze(deps.getNodes?.(), deps.getSubs?.());
    reportText = format(report);
    if (output) { output.textContent = reportText; output.hidden = false; }
    for (const button of Array.from(root?.children[2]?.children || []).slice(1)) button.disabled = false;
    renderVisuals(report);
    if (feedback) feedback.textContent = text('周报已在本页生成，无额外请求；可复制文本。', 'Report generated locally without requests. You can copy the text.');
    return true;
  }

  async function copy() {
    if (!allowed() || owner !== epoch() || !reportText) { clear(); return false; }
    const capturedOwner = owner, capturedRevision = revision, copiedText = reportText;
    const current = () => allowed() && epoch() === capturedOwner && revision === capturedRevision;
    try {
      if (typeof deps.copyText !== 'function' || await deps.copyText(copiedText) === false) throw new Error('copy_failed');
      if (current() && feedback) feedback.textContent = text('周报已复制。', 'Report copied.');
      return current();
    } catch {
      if (current() && feedback) feedback.textContent = text('复制失败，请在下方周报中选择文本手动复制。', 'Copy failed. Select the report text below and copy manually.');
      return false;
    }
  }

  function download() {
    if (!allowed() || owner !== epoch() || !reportText) { clear(); return false; }
    let url = null;
    try {
      url = URL.createObjectURL(new Blob([reportText], { type: 'text/plain;charset=utf-8' }));
      const link = document.createElement('a'); link.href = url; link.download = 'subhub-health-weekly.txt'; link.click();
      if (feedback) feedback.textContent = text('已生成周报文本下载；不包含连接凭证。', 'Report download generated without connection credentials.');
      return true;
    } catch {
      if (feedback) feedback.textContent = text('下载不可用，请复制下方周报文本。', 'Download unavailable. Copy the report text below.');
      return false;
    } finally { if (url) setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }

  function clear() {
    controlsVersion++;
    revision++; owner = null; reportText = '';
    if (output) { output.textContent = ''; output.hidden = true; }
    for (const button of Array.from(root?.children[2]?.children || []).slice(1)) button.disabled = true;
    if (feedback) feedback.textContent = '';
    visuals?.replaceChildren();
    if (root) root.hidden = !allowed();
  }

  function update() {
    clear();
    localize();
    if (feedback && allowed()) feedback.textContent = text('数据可能已更新，请主动生成本地周报；不会自动读取历史。', 'Data may have changed. Generate a report explicitly; history is not fetched automatically.');
  }

  function localize() {
    if (!root) return;
    root.children[0].textContent = text('本地节点健康周报', 'Local node health weekly report');
    root.children[1].textContent = text('汇总当前已加载数据，最近 7 天的保留 TCP 证据，不是全库 SLA；生成和复制均不请求服务器。', 'Uses loaded data and retained TCP evidence from the last 7 days, not inventory-wide SLA. Generation and copying do not request the server.');
    const actions = root.children[2], capturedEpoch = epoch(), mounted = mountVersion, controls = ++controlsVersion;
    actions.replaceChildren();
    for (const [label, action] of [[text('生成本地周报', 'Generate report'), generate], [text('复制周报', 'Copy report'), copy], [text('下载文本', 'Download text'), download]]) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'btn btn-ghost'; button.textContent = label;
      button.disabled = action !== generate && !reportText;
      button.addEventListener('click', () => { if (controls === controlsVersion && mounted === mountVersion && capturedEpoch === epoch() && allowed()) action(); }); actions.appendChild(button);
    }
    output?.setAttribute('aria-label', text('本地周报文本，可选择复制', 'Local report text; select to copy'));
  }

  function renderVisuals(value) {
    if (!visuals) return;
    visuals.replaceChildren();
    const create = (tag, value) => { const node = document.createElement(tag); if (value !== undefined) node.textContent = value; return node; };
    visuals.appendChild(create('h3', text('七日 TCP 证据趋势', 'Seven-day TCP evidence trend')));
    visuals.appendChild(create('p', text('窗口内有样本节点：', 'Nodes with window evidence: ') + value.nodesWithSamples + ' / ' + value.total + text('；首尾日期可能不完整，无样本不等于零可用率。', '; boundary dates may be partial. No samples does not mean zero availability.')));
    if (!value.samples) visuals.appendChild(create('p', text('所选窗口内暂无有效 TCP 历史；测活并刷新节点后再查看趋势。', 'No valid TCP history in this window. Run health checks and refresh nodes to see a trend.')));
    else {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 480 160'); svg.setAttribute('role', 'img'); svg.setAttribute('focusable', 'false');
      svg.setAttribute('aria-label', text('逐日有效样本与失败数，完整数据见下方表格', 'Daily valid samples and failures; complete data follows in the table'));
      const maximum = Math.max(1, ...value.trend.map(point => point.samples));
      value.trend.forEach((point, index) => {
        const left = 12 + index * 58;
        for (const [count, offset, className] of [[point.samples, 0, 'weekly-samples'], [point.failures, 19, 'weekly-failures']]) {
          if (!count) continue;
          const bar = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
          for (const [key, attribute] of Object.entries({ x: left + offset, y: 130 - count / maximum * 110, width: 16, height: count / maximum * 110, class: className })) bar.setAttribute(key, String(attribute));
          svg.appendChild(bar);
        }
        const label = document.createElementNS('http://www.w3.org/2000/svg', 'text'); label.setAttribute('x', String(left)); label.setAttribute('y', '150'); label.textContent = point.day.slice(5); svg.appendChild(label);
      });
      visuals.appendChild(svg);
      visuals.appendChild(create('p', text('每日期左条：有效样本；右条：其中失败样本。条形为计数，不是在线时长。', 'Left bar per date: valid samples. Right bar: failed samples within them. Bars show counts, not online duration.')));
      const table = create('table'), caption = create('caption', text('逐日 TCP 样本（北京时间）', 'Daily TCP samples (UTC+8)')), head = create('thead'), headings = create('tr');
      for (const label of [text('日期', 'Date'), text('有效样本', 'Valid samples'), text('失败', 'Failures'), text('样本成功率', 'Sample success')]) { const cell = create('th', label); cell.setAttribute('scope', 'col'); headings.appendChild(cell); }
      head.appendChild(headings); const body = create('tbody');
      for (const point of value.trend) {
        const row = create('tr');
        for (const field of [point.day, point.samples, point.failures, point.samples ? Math.round((point.samples - point.failures) / point.samples * 1000) / 10 + '%' : text('未知（无样本）', 'Unknown (no samples)')]) row.appendChild(create('td', String(field)));
        body.appendChild(row);
      }
      table.append(caption, head, body); const scroll = create('div'); scroll.className = 'weekly-table-scroll'; scroll.setAttribute('tabindex', '0'); scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', text('逐日样本文字表，可横向滚动', 'Daily sample text table; scroll horizontally')); scroll.appendChild(table); visuals.appendChild(scroll);
    }
    if (!value.total) {
      visuals.appendChild(create('p', text('尚无节点；导入后可生成本地周报。', 'No nodes yet. Import nodes to generate a local report.')));
      return;
    }
    visuals.appendChild(create('h3', text('当前节点质量分布', 'Current node quality distribution')));
    const list = create('ul');
    grades.forEach((grade, index) => { list.appendChild(create('li', (english() ? ['Excellent', 'Good', 'Fair', 'Poor', 'Unrated'][index] : labels[index]) + ': ' + value.quality[grade])); });
    visuals.appendChild(list);
  }

  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); mountVersion++;
    root = document.createElement('section'); root.className = 'panel-weekly-report';
    const title = document.createElement('h2'); title.textContent = '本地订阅健康周报';
    const note = document.createElement('p'); note.textContent = '汇总当前已加载数据，最近 7 天的保留 TCP 证据，不是全库 SLA；生成和复制均不请求服务器。';
    const actions = document.createElement('div'); actions.className = 'panel-weekly-actions';
    const mounted = mountVersion, mountedEpoch = epoch();
    for (const [label, action] of [['生成本地周报', generate], ['复制周报', copy], ['下载文本', download]]) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'btn btn-ghost'; button.textContent = label; button.addEventListener('click', () => { if (mounted === mountVersion && mountedEpoch === epoch() && allowed()) action(); }); actions.appendChild(button);
    }
    feedback = document.createElement('p'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    output = document.createElement('pre'); output.setAttribute('tabindex', '0'); output.setAttribute('aria-label', '本地周报文本，可选择复制');
    visuals = document.createElement('div'); visuals.className = 'weekly-visuals';
    root.append(title, note, actions, feedback, output, visuals); parent.appendChild(root); update(); return root;
  }

  window.SubHubPanelWeeklyReport = Object.freeze({ bind(value) { clear(); deps = value || {}; }, mount, update, clear, generate, copy, download, analyze, format });
})();
