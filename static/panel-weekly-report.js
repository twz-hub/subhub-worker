'use strict';

(() => {
  const DAY = 86400000;
  const grades = ['excellent', 'good', 'fair', 'poor', 'unknown'];
  const labels = ['优秀', '良好', '一般', '较差', '待评估'];
  const origins = { text: '粘贴导入', url: '链接导入', manual: '手动添加', sample: '示例', demo: '示例', restore: '恢复', subscription: '订阅来源' };
  const skipped = new Set(['udp_unsupported', 'platform_restricted', 'dns']);
  let deps = {}, root = null, output = null, feedback = null, owner = null, revision = 0, reportText = '';
  const allowed = () => deps.authorized?.() === true;
  const epoch = () => deps.epoch?.();
  const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const timestamp = value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 64) return NaN;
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
    let alive = 0, dead = 0, samples = 0, failures = 0, syncKnown = 0, syncRecent = 0, trafficKnown = 0, trafficRemaining = 0;
    for (const node of list) {
      const result = globalThis.SubHubNodeQuality?.scoreNodeQuality(node, clock);
      quality[result && grades.includes(result.grade) ? result.grade : 'unknown']++;
      if (node.status === 'alive') alive++;
      if (node.status === 'dead') dead++;
      const origin = Object.hasOwn(origins, node.source) ? origins[node.source] : '其他来源';
      types.set(origin, (types.get(origin) || 0) + 1);
      for (const entry of (Array.isArray(node.history) ? node.history : []).slice(-14)) {
        if (!record(entry) || skipped.has(entry.reason) || ![0, 1].includes(entry.ok)) continue;
        const stamp = timestamp(entry.t);
        if (!Number.isFinite(stamp) || stamp < cutoff || stamp > clock) continue;
        const key = day(stamp), bucket = buckets.get(key) || { day: key, samples: 0, failures: 0 };
        bucket.samples++; samples++;
        if (entry.ok === 0) { bucket.failures++; failures++; }
        buckets.set(key, bucket);
      }
    }
    for (const source of sources) {
      const stamp = timestamp(source.last_sync);
      if (Number.isFinite(stamp) && stamp <= clock) { syncKnown++; if (stamp >= cutoff) syncRecent++; }
      const traffic = source.traffic;
      if (record(traffic) && finite(traffic.total) && traffic.total > 0 && finite(traffic.upload) && finite(traffic.download)) {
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
      alive, dead, unknown: list.length - alive - dead, quality, scored: list.length - quality.unknown, samples, failures,
      successRate: samples ? Math.round((samples - failures) / samples * 1000) / 10 : null,
      trend, origins: [...types].map(([label, count]) => ({ label, count })).sort((left, right) => right.count - left.count || left.label.localeCompare(right.label)),
      sources: sources.length, syncKnown, syncRecent, trafficKnown, trafficRemaining: trafficKnown ? trafficRemaining : null };
  }

  function format(value) {
    return ['订阅健康周报（本地聚合）', '生成时间 UTC：' + value.generatedAt,
      '证据窗口：' + value.from + ' 至 ' + value.generatedAt + '（最近 7×24 小时）',
      '范围：当前已加载最多 5000 个节点、100 个来源；不是全库或 SLA。每节点仅使用最近最多 14 条保留 TCP 记录，排除 DNS/UDP/平台跳过；不混算 Clash。',
      '当前节点：' + value.total + '；存活 ' + value.alive + '；失败 ' + value.dead + '；未确认 ' + value.unknown,
      '当前评分覆盖：' + value.scored + ' / ' + value.total + '；' + grades.map((grade, index) => labels[index] + ' ' + value.quality[grade]).join('、'),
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
    reportText = format(analyze(deps.getNodes?.(), deps.getSubs?.()));
    if (output) output.textContent = reportText;
    if (feedback) feedback.textContent = '周报已在本页生成，无额外请求；可复制文本。';
    return true;
  }

  async function copy() {
    if (!allowed() || owner !== epoch() || !reportText) { clear(); return false; }
    const capturedOwner = owner, capturedRevision = revision, text = reportText;
    const current = () => allowed() && epoch() === capturedOwner && revision === capturedRevision;
    try {
      if (typeof deps.copyText !== 'function' || await deps.copyText(text) === false) throw new Error('copy_failed');
      if (current() && feedback) feedback.textContent = '周报已复制。';
      return current();
    } catch {
      if (current() && feedback) feedback.textContent = '复制失败，请在下方周报中选择文本手动复制。';
      return false;
    }
  }

  function download() {
    if (!allowed() || owner !== epoch() || !reportText) { clear(); return false; }
    let url = null;
    try {
      url = URL.createObjectURL(new Blob([reportText], { type: 'text/plain;charset=utf-8' }));
      const link = document.createElement('a'); link.href = url; link.download = 'subhub-health-weekly.txt'; link.click();
      if (feedback) feedback.textContent = '已生成周报文本下载；不包含连接凭证。';
      return true;
    } catch {
      if (feedback) feedback.textContent = '下载不可用，请复制下方周报文本。';
      return false;
    } finally { if (url) setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }

  function clear() {
    revision++; owner = null; reportText = '';
    if (output) output.textContent = '';
    if (feedback) feedback.textContent = '';
    if (root) root.hidden = !allowed();
  }

  function update() {
    clear();
    if (feedback && allowed()) feedback.textContent = '数据可能已更新，请主动生成本地周报；不会自动读取历史。';
  }

  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove();
    root = document.createElement('section'); root.className = 'panel-weekly-report';
    const title = document.createElement('h2'); title.textContent = '本地订阅健康周报';
    const note = document.createElement('p'); note.textContent = '汇总当前已加载数据，最近 7 天的保留 TCP 证据，不是全库 SLA；生成和复制均不请求服务器。';
    const actions = document.createElement('div'); actions.className = 'panel-weekly-actions';
    for (const [label, action] of [['生成本地周报', generate], ['复制周报', copy], ['下载文本', download]]) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'btn btn-ghost'; button.textContent = label; button.addEventListener('click', action); actions.appendChild(button);
    }
    feedback = document.createElement('p'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    output = document.createElement('pre'); output.setAttribute('tabindex', '0'); output.setAttribute('aria-label', '本地周报文本，可选择复制');
    root.append(title, note, actions, feedback, output); parent.appendChild(root); update(); return root;
  }

  window.SubHubPanelWeeklyReport = Object.freeze({ bind(value) { clear(); deps = value || {}; }, mount, update, clear, generate, copy, download, analyze, format });
})();
