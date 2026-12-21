'use strict';

(() => {
  const grades = ['excellent', 'good', 'fair', 'poor', 'unknown'];
  const qualityCacheMs = 60000;
  const reasonCodes = ['unavailable', 'status', 'latency_missing', 'latency', 'samples', 'stability',
    'fail_streak', 'freshness_missing', 'freshness', 'unrated', 'no-deductions', 'error'];
  const deductionReasonCodes = new Set(reasonCodes.slice(0, 9));
  const sourceLabels = { text: '粘贴导入', manual: '手动添加', subscription: '订阅来源',
    restore: '备份恢复', sample: '示例', demo: '演示', url: '链接导入' };
  const token = value => typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[^a-zA-Z0-9:_-]/.test(value) ? value : '';
  const records = value => Array.isArray(value) ? value : [];
  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  let qualityCache = new WeakMap();
  let reasonCountCache = new WeakMap();

  function filterNodes(nodes, filters = {}, getScore) {
    const list = records(nodes);
    const protocol = filters?.protocol ?? filters?.protocolFilter ?? '';
    const source = filters?.source ?? filters?.sourceFilter ?? '';
    const quality = filters?.qualityFilter ?? '';
    const reason = filters?.qualityReasonFilter ?? '';
    const coverage = filters?.qualityCoverageFilter ?? '';
    if ((protocol !== '' && !token(protocol)) || (source !== '' && !token(source))) return [];
    if (!protocol && !source && !quality && !reason && !coverage) return typeof getScore === 'function' ? list.slice() : list;
    return list.filter(item => {
      if (!isRecord(item) || (protocol && item.type !== protocol) || (source && item.source !== source)) return false;
      if (!quality && !reason && !coverage) return true;
      const score = typeof getScore === 'function' ? getScore(item) : globalThis.SubHubNodeQuality?.safeScoreNodeQuality?.(item);
      return (!quality || score?.grade === quality) &&
        (!reason || globalThis.SubHubNodeQuality?.matchesFilterReason?.(score, reason) === true) &&
        (!coverage || globalThis.SubHubNodeEvidenceCoverage?.matches(score, coverage) === true);
    });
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

  function qualityMetadata(item) {
    const cached = qualityCache.get(item);
    if (cached && cached.expiresAt > Date.now()) return cached;
    let metadata;
    try {
      const score = globalThis.SubHubNodeQuality?.scoreNodeQuality(item);
      if (!score || typeof score !== 'object' || !grades.includes(score.grade) ||
          !(score.score === null || (typeof score.score === 'number' && Number.isFinite(score.score) && score.score >= 0 && score.score <= 100)) ||
          !Array.isArray(score.deductions) || score.deductions.some(deduction => !deduction ||
            !deductionReasonCodes.has(deduction.code) || !Number.isSafeInteger(deduction.points) || deduction.points < 0 || deduction.points > 100)) {
        throw new Error('Invalid quality score');
      }
      const reasons = score.score === null ? ['unrated'] : score.deductions.map(deduction => deduction?.code)
        .filter(code => reasonCodes.includes(code));
      metadata = { grade: score.grade, reasons: reasons.length ? Array.from(new Set(reasons)) : score.score === null ? ['unrated'] : ['no-deductions'] };
    } catch {
      metadata = { grade: 'unknown', reasons: ['error'] };
    }
    const result = { ...metadata, expiresAt: Date.now() + qualityCacheMs };
    qualityCache.set(item, result);
    return result;
  }

  function qualityReasonCounts(nodes) {
    const list = records(nodes);
    const now = Date.now();
    const cached = reasonCountCache.get(list);
    if (cached && cached.expiresAt > now) return cached.counts;
    const counts = Object.fromEntries(reasonCodes.map(code => [code, 0]));
    let expiresAt = now + qualityCacheMs;
    for (const item of list) {
      if (!isRecord(item)) continue;
      const metadata = qualityMetadata(item);
      expiresAt = Math.min(expiresAt, metadata.expiresAt);
      for (const reason of metadata.reasons) counts[reason]++;
    }
    reasonCountCache.set(list, { counts, expiresAt });
    return counts;
  }

  function validFacet(field, value) {
    return field === 'qualityReasonFilter' ? globalThis.SubHubNodeQuality?.isFilterReason(value) === true
      : ['protocolFilter', 'sourceFilter'].includes(field) && typeof value === 'string' && value.length <= 128 && !/[^a-zA-Z0-9:_-]/.test(value);
  }

  function renderQualityReasons(select, nodes, selected = '') {
    if (!select || typeof select.replaceChildren !== 'function') return;
    const counts = qualityReasonCounts(nodes);
    const allLabel = globalThis.SubHubI18n?.t('nodes.allQualityReasons') || '全部评分依据';
    const entries = [{ value: '', label: allLabel }, ...reasonCodes.map(reason => {
      const label = globalThis.SubHubNodeQuality?.filterReasonLabel(reason, globalThis.SubHubI18n?.getLang?.()) || reason;
      return { value: reason, label: globalThis.SubHubI18n?.t('nodes.reasonCount', { label, count: counts[reason] }) || (label + ' · ' + counts[reason]) };
    })];
    const current = Array.from(select.options || select.children || []);
    const reusable = current.length === entries.length && current.every((item, index) => item.value === entries[index].value);
    if (reusable) {
      current.forEach((item, index) => {
        if (item.textContent !== entries[index].label) item.textContent = entries[index].label;
      });
    } else {
      const document = select.ownerDocument || globalThis.document;
      select.replaceChildren(...entries.map(entry => {
        const item = document.createElement('option');
        item.value = entry.value;
        item.textContent = entry.label;
        return item;
      }));
    }
    select.value = selected;
    return counts;
  }

  function summarize(nodes) {
    const result = { total: 0, alive: 0, dead: 0, unknown: 0, alivePct: null,
      quality: { excellent: 0, good: 0, fair: 0, poor: 0, unknown: 0 } };
    for (const item of records(nodes)) {
      if (!isRecord(item)) continue;
      result.total++;
      if (item.status === 'alive') result.alive++;
      else if (item.status === 'dead') result.dead++;
      else result.unknown++;
      result.quality[qualityMetadata(item).grade]++;
    }
    if (result.total) result.alivePct = Math.round(1000 * result.alive / result.total) / 10;
    return result;
  }

  function renderSummary(parent, nodes, reason = '') {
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
    if (reason && globalThis.SubHubNodeQuality?.isFilterReason(reason)) {
      const label = globalThis.SubHubNodeQuality.filterReasonLabel(reason, globalThis.SubHubI18n?.getLang?.());
      values.push(globalThis.SubHubI18n?.getLang?.() === 'en'
        ? `Scoring evidence: ${label} · ${summary.total} matching nodes`
        : `评分依据：${label} · 当前匹配 ${summary.total} 个`);
    }
    const children = values.map(text => {
      const element = document.createElement('span');
      element.className = 'workspace-stat';
      element.textContent = text;
      return element;
    });
    parent.replaceChildren(...children);
    return summary;
  }

  globalThis.SubHubNodeWorkspace = Object.freeze({ filterNodes, facets, summarize, qualityReasonCounts, renderQualityReasons, validFacet, renderSummary,
    clearCache() { qualityCache = new WeakMap(); reasonCountCache = new WeakMap(); } });
})();
