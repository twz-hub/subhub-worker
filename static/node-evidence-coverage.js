'use strict';

(() => {
  const categories = ['limited', 'developing', 'broader', 'unrated', 'unknown', 'error'];
  const filters = new Set(['', ...categories]);
  const labels = {
    limited: ['样本有限（0–2 次）', 'Limited sample breadth (0–2)'],
    developing: ['样本初步（3–7 次）', 'Developing sample breadth (3–7)'],
    broader: ['样本较广（8–14 次）', 'Broader sample breadth (8–14)'],
    unrated: ['待评估', 'Unrated'],
    unknown: ['样本量未知', 'Sample count unknown'],
    error: ['评分暂不可用', 'Scoring unavailable'],
  };

  function isFilter(value) {
    return typeof value === 'string' && filters.has(value);
  }

  function classify(result) {
    if (!result || typeof result !== 'object') return 'unknown';
    if (result.error === true) return 'error';
    if (!(result.score === null || (typeof result.score === 'number' && Number.isFinite(result.score) && result.score >= 0 && result.score <= 100))) return 'unknown';
    if (!Number.isSafeInteger(result.samples) || result.samples < 0 || result.samples > 14) return 'unknown';
    if (result.score === null) return result.samples === 0 ? 'unrated' : 'unknown';
    return result.samples < 3 ? 'limited' : result.samples < 8 ? 'developing' : 'broader';
  }

  function matches(result, filter) {
    return isFilter(filter) && (!filter || classify(result) === filter);
  }

  function score(node, getScore) {
    try {
      return typeof getScore === 'function'
        ? getScore(node)
        : globalThis.SubHubNodeQuality?.safeScoreNodeQuality?.(node);
    } catch {
      return { error: true };
    }
  }

  function counts(nodes, getScore) {
    const result = Object.fromEntries(categories.map(category => [category, 0]));
    for (const node of Array.isArray(nodes) ? nodes : []) {
      if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
      result[classify(score(node, getScore))]++;
    }
    return result;
  }

  function text(category, language) {
    const pair = labels[category];
    return pair ? pair[language === 'en' || language === 'en-US' ? 1 : 0] : '';
  }

  function render(select, nodes, selected = '', getScore) {
    if (!select || typeof select.replaceChildren !== 'function') return counts(nodes, getScore);
    if (select.addEventListener && select.dataset && !select.dataset.coverageBound) {
      select.dataset.coverageBound = 'true';
      select.addEventListener('change', event => globalThis.applyLocalNodeFacet?.('qualityCoverageFilter', event.target.value));
    }
    const language = globalThis.SubHubI18n?.getLang?.();
    const all = language === 'en' || language === 'en-US' ? 'All sample breadth' : '全部样本覆盖';
    const label = (select.ownerDocument || globalThis.document)?.getElementById?.('qualityCoverageLabel');
    if (label) label.textContent = language === 'en' || language === 'en-US' ? 'Valid sample breadth' : '有效样本量';
    const tally = counts(nodes, getScore);
    const entries = [{ value: '', label: all }, ...categories.map(category => ({
      value: category,
      label: `${text(category, language)} · ${tally[category]}`,
    }))];
    const options = Array.from(select.options || select.children || []);
    const reusable = options.length === entries.length && options.every((option, index) => option.value === entries[index].value);
    if (reusable) {
      options.forEach((option, index) => { option.textContent = entries[index].label; });
    } else {
      const document = select.ownerDocument || globalThis.document;
      select.replaceChildren(...entries.map(entry => {
        const option = document.createElement('option');
        option.value = entry.value;
        option.textContent = entry.label;
        return option;
      }));
    }
    select.value = isFilter(selected) ? selected : '';
    return tally;
  }

  function appendSummary(parent, nodes, filter = '', hasFilters = false, getScore) {
    const list = Array.isArray(nodes) ? nodes : [];
    const language = globalThis.SubHubI18n?.getLang?.();
    const tally = counts(list, getScore);
    const summary = language === 'en' || language === 'en-US'
      ? list.length
        ? `Sample breadth · Limited ${tally.limited} · Developing ${tally.developing} · Broader ${tally.broader} · Unrated ${tally.unrated} · Unknown ${tally.unknown} · Errors ${tally.error}`
        : hasFilters ? 'No nodes match these filters · Sample breadth has no matching data' : 'Sample breadth unavailable · No node data'
      : list.length
        ? `有效样本量分布 · 有限 ${tally.limited} · 初步 ${tally.developing} · 较广 ${tally.broader} · 待评估 ${tally.unrated} · 未知 ${tally.unknown} · 评分异常 ${tally.error}`
        : hasFilters ? '当前筛选无匹配节点 · 没有可汇总的样本覆盖' : '暂无样本覆盖 · 暂无节点数据';
    const detail = filter && isFilter(filter)
      ? language === 'en' || language === 'en-US'
        ? `${text(filter, language)} · ${list.length} matching nodes`
        : `样本覆盖：${text(filter, language)} · 当前匹配 ${list.length} 个`
      : '';
    if (parent && typeof parent.replaceChildren === 'function') {
      const document = parent.ownerDocument || globalThis.document;
      const item = document.createElement('span');
      item.className = 'workspace-stat';
      item.textContent = detail ? `${summary} · ${detail}` : summary;
      parent.replaceChildren(...Array.from(parent.children || []), item);
    }
    return tally;
  }

  function renderPanel(state, getScore, resultNodes) {
    const document = globalThis.document;
    render(document?.getElementById?.('qualityCoverageFilter'), state.nodes, state.qualityCoverageFilter, getScore);
    const filters = state.filters || {};
    appendSummary(document?.getElementById?.('nodeWorkspaceSummary'), resultNodes, state.qualityCoverageFilter,
      !!(filters.q || filters.status || filters.country || state.qualityFilter || state.qualityReasonFilter || state.qualityCoverageFilter || state.protocolFilter || state.sourceFilter), getScore);
  }

  globalThis.SubHubNodeEvidenceCoverage = Object.freeze({ isFilter, classify, matches, counts, render, appendSummary, renderPanel });
  const picker = globalThis.document?.getElementById?.('qualityCoverageFilter');
  const status = globalThis.document?.getElementById?.('qualityCoverageStatus');
  if (picker) picker.disabled = false;
  if (status) status.hidden = true;
})();
