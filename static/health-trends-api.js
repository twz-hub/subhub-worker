'use strict';

(() => {
  const namespace = 'http://www.w3.org/2000/svg';
  let dependencies = {}, root = null, content = null, status = null, button = null, select = null;
  let generation = 0, pending = null, cache = null, ownerEpoch = null;
  const allowedDays = [1, 7, 14, 30];
  const english = () => globalThis.SubHubI18n?.getLang() === 'en';
  const label = (chinese, translated) => english() ? translated : chinese;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const count = (value, maximum = 4000) => Number.isSafeInteger(value) && value >= 0 && value <= maximum;
  const date = value => typeof value === 'string' && value.length <= 32 && Number.isFinite(Date.parse(value));
  const create = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  function statistics(input) {
    if (!input || !count(input.samples) || !count(input.successes) || !count(input.failures) || input.successes + input.failures !== input.samples) return null;
    const expected = input.samples ? Math.round(input.successes * 1000 / input.samples) / 10 : null;
    if (input.successRatePercent !== expected || input.medianLatencyMs !== null &&
      (typeof input.medianLatencyMs !== 'number' || !Number.isFinite(input.medianLatencyMs) || input.medianLatencyMs < 0 || input.medianLatencyMs > 120000 || !input.successes)) return null;
    return { samples: input.samples, successes: input.successes, failures: input.failures,
      rate: expected, latency: input.medianLatencyMs };
  }

  function normalize(input, days) {
    if (!input || input.version !== 1 || input.scope !== 'selected_nodes_retained_tcp_observations' ||
      input.window?.days !== days || input.window?.timezone !== 'UTC' || !date(input.generatedAt) ||
      !date(input.window.from) || !date(input.window.through) || Date.parse(input.generatedAt) > Date.now() + 300000 ||
      input.scoring?.method !== 'retained_tcp_success_percentage' || input.scoring.minimumSamples !== 3 ||
      !Array.isArray(input.buckets) || input.buckets.length !== days || !count(input.summary?.nodeCount, 100) ||
      !count(input.summary?.skippedSamples) || !count(input.summary?.invalidSamples) || !count(input.summary?.oversizedHistories, input.summary.nodeCount)) return null;
    const from = Date.parse(input.window.from), through = Date.parse(input.window.through);
    if (from > through || through !== Date.parse(input.generatedAt) || through - from >= days * 86400000 || from % 86400000 !== 0) return null;
    const summary = statistics(input.summary);
    if (!summary || summary.samples + input.summary.skippedSamples + input.summary.invalidSamples > input.summary.nodeCount * 40) return null;
    const buckets = input.buckets.map((bucket, index) => {
      const stats = statistics(bucket);
      const expected = new Date(from + index * 86400000).toISOString().slice(0, 10);
      return stats && bucket.day === expected ? { ...stats, day: expected } : null;
    });
    if (buckets.some(bucket => !bucket) || ['samples', 'successes', 'failures'].some(key => buckets.reduce((total, bucket) => total + bucket[key], 0) !== summary[key])) return null;
    return { summary, buckets, nodeCount: input.summary.nodeCount, skipped: input.summary.skippedSamples,
      invalid: input.summary.invalidSamples, oversized: input.summary.oversizedHistories,
      generatedAt: new Date(Date.parse(input.generatedAt)).toISOString(), days, more: typeof input.nextCursor === 'string' && input.nextCursor.length > 0 };
  }

  function render(data) {
    content.replaceChildren();
    const heading = create('h3', label('保留历史 TCP 成功率', 'Retained TCP observation success rate'));
    const note = create('p', label('仅当前请求范围，非全库总计。每节点最多保留 40 条记录，按 UTC 日汇总；无样本日不代表故障。该成功率与节点综合质量评分口径不同，不代表代理网速、协议连通或 SLA。',
      'Current request scope only, not an inventory total. Up to 40 retained observations per node, grouped by UTC day. Missing samples do not mean failure. This success rate differs from the node quality score and does not establish proxy speed, protocol connectivity or an SLA.'));
    const totals = create('p', label('节点 ', 'Nodes ') + data.nodeCount + label(' · 有效样本 ', ' · Valid samples ') + data.summary.samples +
      label(' · 成功率 ', ' · Success rate ') + (data.summary.rate === null ? '—' : data.summary.rate + '%') +
      label(' · 跳过/无效/超大历史 ', ' · Skipped/invalid/oversized histories ') + data.skipped + '/' + data.invalid + '/' + data.oversized);
    const time = create('p', label('服务端采样时间：', 'Server snapshot: ') + data.generatedAt + (data.more ? label(' · 仅当前页，未自动读取后续页', ' · Current page only; later pages are not fetched automatically') : ''));
    content.append(heading, note, totals, time);
    if (!data.summary.samples) content.appendChild(create('p', label('范围内暂无有效 TCP 样本。可在测活后手动重新读取；不会自动测活。', 'No valid TCP samples in this scope. Load again after probing; this panel never starts probes automatically.')));
    const svg = document.createElementNS(namespace, 'svg');
    svg.setAttribute('viewBox', '0 0 600 160'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label('每日 TCP 成功率，完整数据见下方表格', 'Daily TCP success rate; full data follows in the table'));
    let segment = '';
    for (const [index, bucket] of data.buckets.entries()) {
      if (bucket.rate === null) { segment += ' '; continue; }
      const horizontal = data.buckets.length === 1 ? 300 : 20 + index * 560 / (data.buckets.length - 1);
      const vertical = 140 - bucket.rate * 1.2;
      const point = document.createElementNS(namespace, 'circle');
      point.setAttribute('cx', String(horizontal)); point.setAttribute('cy', String(vertical)); point.setAttribute('r', '4');
      const title = document.createElementNS(namespace, 'title'); title.textContent = bucket.day + ': ' + bucket.rate + '%'; point.appendChild(title); svg.appendChild(point);
      segment += (index > 0 && data.buckets[index - 1].rate !== null ? 'L' : 'M') + horizontal + ' ' + vertical;
    }
    const path = document.createElementNS(namespace, 'path'); path.setAttribute('d', segment); svg.appendChild(path); content.appendChild(svg);
    const details = create('details'), summary = create('summary', label('查看每日样本与成功延迟中位数', 'View daily samples and median successful latency'));
    const table = create('table'), caption = create('caption', label('当前范围 UTC 日统计；延迟仅含成功且提供有效延迟的样本', 'UTC daily statistics for this scope; latency uses successful samples with valid latency only'));
    const head = create('tr');
    for (const title of [label('UTC 日期', 'UTC day'), label('样本', 'Samples'), label('失败', 'Failures'), label('成功率', 'Success rate'), label('延迟中位数', 'Median latency')]) {
      const cell = create('th', title); cell.setAttribute('scope', 'col'); head.appendChild(cell);
    }
    const tableHead = create('thead'); tableHead.appendChild(head); const body = create('tbody');
    for (const bucket of data.buckets) {
      const row = create('tr');
      for (const value of [bucket.day, bucket.samples, bucket.failures, bucket.rate === null ? '—' : bucket.rate + '%', bucket.latency === null ? '—' : bucket.latency + ' ms']) row.appendChild(create('td', String(value)));
      body.appendChild(row);
    }
    table.append(caption, tableHead, body); details.append(summary, table); content.appendChild(details);
  }

  function clear() {
    generation++; pending = null; cache = null;
    ownerEpoch = epoch();
    if (content) content.replaceChildren();
    if (status) status.textContent = '';
    if (button) { button.disabled = false; button.setAttribute('aria-busy', 'false'); }
    if (root) root.hidden = !authorized();
  }

  async function refresh() {
    if (!authorized() || !root) { clear(); return false; }
    const owner = epoch(), revision = generation;
    const days = allowedDays.includes(Number(select.value)) ? Number(select.value) : 7;
    const nodes = typeof dependencies.getNodes === 'function' ? dependencies.getNodes() : null;
    const ids = Array.isArray(nodes) ? [...new Set(nodes.map(node => node?.id).filter(value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value)))].slice(0, 100).sort() : [];
    const key = String(days) + ':' + ids.join(',');
    const current = () => authorized() && owner === epoch() && revision === generation;
    if (pending) return false;
    root.hidden = false;
    if (cache && cache.owner === owner && cache.key === key && Date.now() - cache.at >= 0 && Date.now() - cache.at < 60000) {
      render(cache.data); status.textContent = label('复用最近 60 秒内的请求快照。', 'Reusing a request snapshot from the last 60 seconds.'); return true;
    }
    const request = {}; pending = request; button.disabled = true; button.setAttribute('aria-busy', 'true');
    content.replaceChildren(); status.textContent = label('正在读取所选范围趋势…', 'Loading trends for the selected scope…');
    try {
      const suffix = ids.length ? '&ids=' + encodeURIComponent(ids.join(',')) : '&limit=50';
      const response = await dependencies.api('/api/health/trends?days=' + days + suffix);
      if (!current()) return false;
      const data = normalize(response, days);
      if (!data) throw new Error('invalid_contract');
      cache = { owner, key, data, at: Date.now() }; render(data);
      status.textContent = ids.length ? label('当前已加载节点中至多 100 个；不是全库统计。', 'Up to 100 currently loaded nodes; not an inventory total.')
        : label('按节点 ID 顺序的首批至多 50 个；不是全库统计。', 'First page of up to 50 nodes ordered by ID; not an inventory total.');
      return true;
    } catch {
      if (current()) { content.replaceChildren(); status.textContent = label('趋势暂不可用：当前服务可能尚未提供此接口，或返回数据不完整。请稍后手动重试；现有本地健康分析仍可使用。',
        'Trends are unavailable: this server may not provide the endpoint yet, or returned incomplete data. Retry manually later; local health analytics remain available.'); }
      return false;
    } finally {
      if (pending === request) pending = null;
      if (current()) { button.disabled = false; button.setAttribute('aria-busy', 'false'); }
    }
  }

  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section', undefined, 'health-trends-api');
    root.setAttribute('aria-label', label('服务端保留历史趋势', 'Server retained observation trends'));
    const heading = create('h2', label('服务端健康趋势', 'Server health trends'));
    const controls = create('div', undefined, 'health-trends-controls');
    const field = create('label'); field.appendChild(create('span', label('UTC 观察窗口', 'UTC observation window')));
    select = create('select'); select.className = 'input';
    field.appendChild(select);
    for (const days of allowedDays) { const option = create('option', days + label(' 天', ' days')); option.value = String(days); select.appendChild(option); }
    select.value = '7';
    select.addEventListener('change', () => { clear(); status.textContent = label('窗口已改变，请手动读取趋势。', 'Window changed. Load trends manually.'); });
    button = create('button', label('读取趋势', 'Load trends'), 'btn btn-ghost'); button.type = 'button'; button.addEventListener('click', refresh);
    status = create('p', label('按需读取，不自动轮询。', 'Loaded on demand, with no automatic polling.')); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    content = create('div', undefined, 'health-trends-content'); controls.append(field, button); root.append(heading, controls, status, content); parent.appendChild(root); root.hidden = !authorized(); return root;
  }

  window.SubHubHealthTrends = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, clear, refresh, normalize,
    sync() { if (!authorized() || ownerEpoch !== epoch()) clear(); if (root) root.hidden = !authorized(); },
  });
})();
