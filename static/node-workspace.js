'use strict';

(() => {
  const grades = ['excellent', 'good', 'fair', 'poor', 'unknown'];
  const qualityCacheMs = 60000;
  const sourceLabels = { text: '粘贴导入', manual: '手动添加', subscription: '订阅来源',
    restore: '备份恢复', sample: '示例', demo: '演示', url: '链接导入' };
  const token = value => typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[^a-zA-Z0-9:_-]/.test(value) ? value : '';
  const records = value => Array.isArray(value) ? value : [];
  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  let qualityCache = new WeakMap();

  function filterNodes(nodes, filters = {}) {
    const list = records(nodes);
    const protocol = filters?.protocol ?? '';
    const source = filters?.source ?? '';
    if ((protocol !== '' && !token(protocol)) || (source !== '' && !token(source))) return [];
    if (!protocol && !source) return list;
    return list.filter(item => isRecord(item) && (!protocol || item.type === protocol) && (!source || item.source === source));
  }

  function facets(nodes) {
    const protocols = new Map(), sources = new Map();
    for (const item of records(nodes)) {
      if (!isRecord(item)) continue;
      const protocol = token(item.type), source = token(item.source);
      if (protocol) protocols.set(protocol, (protocols.get(protocol) || 0) + 1);
      if (source) sources.set(source, (sources.get(source) || 0) + 1);
    }
    return {
      protocols: Array.from(protocols, ([value, count]) => ({ value, label: value, count })),
      sources: Array.from(sources, ([value, count]) => ({ value, label: Object.hasOwn(sourceLabels, value) ? sourceLabels[value] : value, count })),
    };
  }

  function summarize(nodes) {
    const result = { total: 0, alive: 0, dead: 0, unknown: 0, alivePct: null,
      quality: { excellent: 0, good: 0, fair: 0, poor: 0, unknown: 0 } };
    const engine = globalThis.SubHubNodeQuality;
    for (const item of records(nodes)) {
      if (!isRecord(item)) continue;
      result.total++;
      if (item.status === 'alive') result.alive++;
      else if (item.status === 'dead') result.dead++;
      else result.unknown++;
      const cached = qualityCache.get(item);
      let grade = cached && cached.expiresAt > Date.now() ? cached.grade : null;
      if (!grade) {
        const measured = engine?.scoreNodeQuality(item).grade;
        grade = grades.includes(measured) ? measured : 'unknown';
        if (engine) qualityCache.set(item, { grade, expiresAt: Date.now() + qualityCacheMs });
      }
      result.quality[grade]++;
    }
    if (result.total) result.alivePct = Math.round(1000 * result.alive / result.total) / 10;
    return result;
  }

  function renderSummary(parent, nodes) {
    const summary = summarize(nodes);
    if (!parent || typeof parent.replaceChildren !== 'function') return summary;
    const document = parent.ownerDocument || globalThis.document;
    const assessed = summary.total - summary.quality.unknown;
    const coverage = summary.total ? `${assessed} / ${summary.total} · ${Math.round(1000 * assessed / summary.total) / 10}%` : '';
    const values = globalThis.SubHubI18n?.getLang?.() === 'en' ? [
      `Current results ${summary.total}`,
      summary.total ? `Alive ${summary.alive} · ${summary.alivePct}% of current results` : 'No node data',
      coverage ? `Scored ${coverage} · Unrated ${summary.quality.unknown}` : 'Scoring coverage unavailable',
    ] : [
      `当前结果 ${summary.total} 个`,
      summary.total ? `存活 ${summary.alive} 个 · ${summary.alivePct}%（占当前结果）` : '暂无节点数据',
      coverage ? `已评分 ${coverage} · 待评估 ${summary.quality.unknown} 个` : '暂无评分覆盖率',
    ];
    const children = values.map(text => {
      const element = document.createElement('span');
      element.className = 'workspace-stat';
      element.textContent = text;
      return element;
    });
    parent.replaceChildren(...children);
    return summary;
  }

  globalThis.SubHubNodeWorkspace = Object.freeze({ filterNodes, facets, summarize, renderSummary,
    clearCache() { qualityCache = new WeakMap(); } });
})();
