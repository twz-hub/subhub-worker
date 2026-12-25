'use strict';

(() => {
  const namespace = 'http://www.w3.org/2000/svg';
  let dependencies = {}, root = null, content = null, status = null, button = null, select = null;
  let generation = 0, pending = null, cache = null, ownerEpoch = null;
  let updateLabels = null, statusMessage = ['', ''], displayed = null;
  const allowedDays = [1, 7, 14, 30];
  const english = () => globalThis.SubHubI18n?.getLang() === 'en';
  const label = (chinese, translated) => english() ? translated : chinese;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const count = (value, maximum = 4000) => Number.isSafeInteger(value) && value >= 0 && value <= maximum;
  const date = value => typeof value === 'string' && value.length <= 32 &&
    (!globalThis.SubHubTime || globalThis.SubHubTime.validCalendarDate(value)) && Number.isFinite(Date.parse(value));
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
    if (!allowedDays.includes(days) || !input || input.version !== 1 || input.scope !== 'selected_nodes_retained_tcp_observations' ||
      input.window?.days !== days || input.window?.timezone !== 'UTC' || !date(input.generatedAt) ||
      !date(input.window.from) || !date(input.window.through) || Date.parse(input.generatedAt) > Date.now() + 300000 ||
      input.scoring?.method !== 'retained_tcp_success_percentage' || input.scoring.minimumSamples !== 3 ||
      !Array.isArray(input.buckets) || input.buckets.length !== days || !count(input.summary?.nodeCount, 100) ||
      !count(input.summary?.skippedSamples) || !count(input.summary?.invalidSamples) || !count(input.summary?.oversizedHistories, input.summary.nodeCount)) return null;
    const from = Date.parse(input.window.from), through = Date.parse(input.window.through);
    if (from > through || through !== Date.parse(input.generatedAt) || through - from < (days - 1) * 86400000 ||
      through - from >= days * 86400000 || from % 86400000 !== 0) return null;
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

  function comparison(data) {
    const width = Math.floor((data.buckets.length - 1) / 2);
    const aggregate = buckets => {
      const samples = buckets.reduce((total, bucket) => total + bucket.samples, 0);
      const successes = buckets.reduce((total, bucket) => total + bucket.successes, 0);
      return { samples, rate: samples >= 3 ? Math.round(successes * 1000 / samples) / 10 : null,
        from: buckets[0]?.day || null, through: buckets.at(-1)?.day || null };
    };
    const complete = data.buckets.slice(0, -1);
    const previous = aggregate(width ? complete.slice(-width * 2, -width) : []);
    const recent = aggregate(width ? complete.slice(-width) : []);
    return { width, previous, recent, delta: previous.rate === null || recent.rate === null ? null : Math.round((recent.rate - previous.rate) * 10) / 10 };
  }

  function dailySignal(data) {
    const currentUtcDay = typeof data.generatedAt === 'string' ? data.generatedAt.slice(0, 10) : null;
    const observed = data.buckets.filter(bucket => bucket.day !== currentUtcDay && bucket.samples >= 3 && bucket.rate !== null);
    if (observed.length < 2) return { from: observed[0]?.day || null, through: observed.at(-1)?.day || null, delta: null, days: observed.length };
    const first = observed[0], last = observed.at(-1);
    return { from: first.day, through: last.day, delta: Math.round((last.rate - first.rate) * 10) / 10, days: observed.length };
  }

  function dailyExtremes(data) {
    const currentUtcDay = typeof data.generatedAt === 'string' ? data.generatedAt.slice(0, 10) : null;
    const observed = data.buckets.filter(bucket => bucket.day !== currentUtcDay && bucket.samples >= 3 && bucket.rate !== null);
    if (observed.length < 2) return { days: observed.length, best: null, worst: null };
    return { days: observed.length,
      best: observed.reduce((winner, bucket) => bucket.rate > winner.rate ? bucket : winner),
      worst: observed.reduce((winner, bucket) => bucket.rate < winner.rate ? bucket : winner) };
  }

  function coverage(data) {
    const complete = data.buckets.slice(0, -1);
    let sparse = 0, missing = 0, streak = 0, gap = null;
    for (const [index, bucket] of complete.entries()) {
      if (bucket.samples) {
        if (bucket.samples < 3) sparse++;
        streak = 0;
      } else {
        missing++;
        streak++;
        if (!gap || streak > gap.length) gap = { length: streak, from: complete[index - streak + 1].day, through: bucket.day };
      }
    }
    return { total: complete.length, measured: complete.length - sparse - missing, sparse, missing, gap };
  }

  function renderCoverage(data) {
    const { total, measured, sparse, missing, gap } = coverage(data);
    const box = create('div', undefined, 'health-trends-coverage');
    const day = data.buckets.at(-1).day;
    box.appendChild(create('strong', label(`完整 UTC 日采样：${measured}/${total} 天达到 3 个样本`, `Complete UTC days with ≥3 samples: ${measured}/${total}`)));
    box.appendChild(create('p', label(`仅 1–2 个样本：${sparse} 天 · 无样本：${missing} 天`, `Days with 1–2 samples: ${sparse} · No samples: ${missing}`)));
    if (gap) box.appendChild(create('p', label(`最长采样空白：${gap.length} 天`, `Longest gap (days): ${gap.length}`) + ' · ' + gap.from + (gap.length > 1 ? ' — ' + gap.through : '')));
    box.appendChild(create('p', day + label(' 尚未结束，计入总量但不参与完整日对比。', ' is partial; included in totals but excluded from complete-day comparisons.')));
    return box;
  }

  function renderComparison(data) {
    const result = comparison(data);
    const box = create('section', undefined, 'health-trends-comparison');
    box.setAttribute('aria-label', label('完整 UTC 日对比', 'Complete UTC day comparison'));
    box.appendChild(create('h4', label('相邻等长窗口对比', 'Adjacent equal-length windows')));
    if (!result.width) {
      box.appendChild(create('p', label('1 天窗口不足以比较两个完整 UTC 日区间。请选择 7、14 或 30 天窗口后手动读取。', 'A one-day window cannot compare two complete UTC day periods. Choose 7, 14 or 30 days and load manually.')));
      return box;
    }
    const cards = create('div', undefined, 'health-trends-periods');
    for (const [title, period] of [[label('前段', 'Earlier'), result.previous], [label('近段', 'Recent'), result.recent]]) {
      const card = create('div', undefined, 'health-trends-period');
      card.append(create('strong', title + ' · ' + period.from + ' — ' + period.through),
        create('p', (period.rate === null ? label('证据不足', 'Insufficient evidence') : period.rate + '%') + label(' · 样本 ', ' · Samples ') + period.samples));
      cards.appendChild(card);
    }
    box.append(cards, create('p', result.delta === null
      ? label('每段至少需要 3 个有效 TCP 样本才显示变化。', 'At least 3 valid TCP samples per period are required to show a change.')
      : label('近段相对前段：', 'Recent minus earlier: ') + (result.delta > 0 ? '+' : '') + result.delta + label(' 个百分点', ' percentage points')),
    create('p', label('仅比较本次范围中最后两个等长完整 UTC 日区间，排除今天的部分日；成功率按样本加权。采样频率和节点覆盖可能不同，变化不代表故障归因或未来表现。',
      'Compares the latest two equal-length complete UTC day periods in this response, excluding today’s partial day. Rates are weighted by sample count. Sampling frequency and node coverage may differ; changes do not establish causes or future performance.')));
    return box;
  }

  function renderVolume(data) {
    const heading = create('h4', label('每日样本量与失败样本', 'Daily sample volume and failures'));
    const svg = document.createElementNS(namespace, 'svg');
    svg.setAttribute('viewBox', '0 0 600 160'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label('每日有效样本量，失败样本以虚线边框标记；数值见下方表格', 'Daily valid sample volume, with dashed outlines for failures; values follow in the table'));
    const maximum = Math.max(1, ...data.buckets.map(bucket => bucket.samples));
    const step = 560 / data.buckets.length;
    data.buckets.forEach((bucket, index) => {
      if (!bucket.samples) return;
      const horizontal = 20 + index * step + step * .15;
      for (const [kind, samples] of [['samples', bucket.samples], ['failures', bucket.failures]]) {
        if (!samples) continue;
        const height = samples * 120 / maximum;
        const bar = document.createElementNS(namespace, 'rect');
        bar.setAttribute('x', String(horizontal)); bar.setAttribute('y', String(140 - height));
        bar.setAttribute('width', String(step * .7)); bar.setAttribute('height', String(height));
        bar.setAttribute('class', 'health-trends-volume-' + kind);
        const title = document.createElementNS(namespace, 'title');
        title.textContent = bucket.day + label(' · 样本 ', ' · Samples ') + bucket.samples + label(' · 失败 ', ' · Failures ') + bucket.failures;
        bar.appendChild(title); svg.appendChild(bar);
      }
    });
    return [heading, create('p', label('实色柱为有效样本总数，虚线柱为其中失败数；零样本不画柱。每日成功率折线的权重可由样本量核对。',
      'Solid bars show all valid samples; dashed bars show failures within them. Days without samples have no bar. Volume provides context for the daily success-rate line.')), svg];
  }

  function latencySeries(data) {
    return data.buckets.map(bucket => ({ day: bucket.day, latency: bucket.latency,
      samples: bucket.samples, successes: bucket.successes }));
  }

  function latencyPointDescription(point) {
    return `${point.day} · ${point.latency} ms`;
  }

  function pointAnnouncement(point, metric) {
    if (metric === 'latency') return latencyPointDescription(point);
    return point.day + ' · ' + (point.rate === null ? label('暂无成功率', 'No success rate') : point.rate + '%') +
      label(' · 样本 ', ' · Samples ') + point.samples + label(' · 失败 ', ' · Failed ') + point.failures;
  }

  function attachPointInteraction(svg, points, metric) {
    if (!points.length) return null;
    const hint = create('p', label('提示：聚焦或悬停图表点可查看该日详情。', 'Tip: focus or hover a chart point to inspect that day.'), 'health-trends-point-hint');
    hint.setAttribute('role', 'status');
    const show = point => {
      const text = pointAnnouncement(point, metric);
      hint.textContent = text;
      points.forEach(item => item.circle.classList.toggle('is-selected', item.point === point));
    };
    points.forEach(({ circle, point }, index) => {
      circle.addEventListener('mouseenter', () => show(point));
      circle.addEventListener('focus', () => show(point));
      circle.addEventListener('click', () => show(point));
      circle.addEventListener('keydown', event => {
        const movement = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[event.key];
        if (movement !== undefined) {
          const next = Math.max(0, Math.min(points.length - 1, index + movement));
          if (next !== index) {
            event.preventDefault();
            points.forEach((item, itemIndex) => item.circle.setAttribute('tabindex', String(itemIndex === next ? 0 : -1)));
            points[next].circle.focus();
          }
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); show(point); }
      });
    });
    return hint;
  }

  function renderLatency(data) {
    const series = latencySeries(data).filter(point => point.latency !== null);
    const heading = create('h4', label('成功样本延迟中位数', 'Median latency of successful observations'));
    const note = create('p', label('与成功率分图展示，单位毫秒；仅包含成功且记录了有效延迟的样本，接口未提供这些延迟样本的单独数量。中位数不可跨日简单平均，也不代表代理端到端速度。',
      'Shown separately from success rate, in milliseconds. Includes only successful observations with valid latency; the endpoint does not provide a separate count for those latency samples. Daily medians are not averaged across days and do not represent end-to-end proxy speed.'));
    if (!series.length) return [heading, note, create('p', label('当前窗口没有可用的成功延迟观测。', 'No successful latency observations are available in this window.'))];
    const svg = document.createElementNS(namespace, 'svg');
    svg.setAttribute('viewBox', '0 0 600 160'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label('成功 TCP 样本延迟中位数趋势，详细值见每日统计表', 'Median latency trend for successful TCP observations; details are in the daily statistics table'));
    const maximum = Math.max(1, ...series.map(point => point.latency));
    for (const [value, y] of [[maximum, 16], [0, 156]]) {
      const tick = document.createElementNS(namespace, 'text');
      tick.setAttribute('x', '20'); tick.setAttribute('y', String(y));
      tick.setAttribute('class', 'health-trends-rate-tick'); tick.textContent = `${value} ms`; svg.appendChild(tick);
    }
    const pathSegments = [];
    const points = [];
    data.buckets.forEach((bucket, index) => {
      if (bucket.latency === null) return;
      const x = data.buckets.length === 1 ? 300 : 20 + index * 560 / (data.buckets.length - 1);
      const y = 140 - bucket.latency * 120 / maximum;
      pathSegments.push(`${pathSegments.length && data.buckets[index - 1]?.latency !== null ? 'L' : 'M'}${x} ${y}`);
      const circle = document.createElementNS(namespace, 'circle');
      circle.setAttribute('cx', String(x)); circle.setAttribute('cy', String(y)); circle.setAttribute('r', '4');
      circle.setAttribute('tabindex', String(points.length ? -1 : 0));
      circle.setAttribute('aria-label', latencyPointDescription(bucket));
      const title = document.createElementNS(namespace, 'title');
      title.textContent = latencyPointDescription(bucket);
      circle.appendChild(title); svg.appendChild(circle);
      points.push({ circle, point: bucket });
    });
    const path = document.createElementNS(namespace, 'path'); path.setAttribute('d', pathSegments.join(' ')); svg.appendChild(path);
    const hint = attachPointInteraction(svg, points, 'latency');
    return [heading, note, svg, hint];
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
    const signal = dailySignal(data);
    const signalText = signal.delta === null
      ? label('有效日不足 2 天，无法描述首末变化。', 'Fewer than two measured days; first-to-last change is unavailable.')
      : label(signal.from + ' 至 ' + signal.through + ' 首末有效日变化：', 'First-to-last measured-day change, ' + signal.from + ' to ' + signal.through + ': ') +
        (signal.delta > 0 ? '+' : '') + signal.delta + label(' 个百分点（至少 3 个样本/日）', ' percentage points (at least 3 samples/day)');
    const signalSummary = create('p', signalText, 'health-trends-daily-signal');
    signalSummary.setAttribute('role', 'note');
    const extremes = dailyExtremes(data);
    const extremesSummary = create('p', extremes.best && extremes.worst
      ? label(`完整日中表现范围：${extremes.worst.rate}%（${extremes.worst.day}，${extremes.worst.samples} 个样本）至 ${extremes.best.rate}%（${extremes.best.day}，${extremes.best.samples} 个样本）；按达到 3 个样本的完整 UTC 日比较。`,
        `Complete-day observed range: ${extremes.worst.rate}% (${extremes.worst.day}, ${extremes.worst.samples} samples) to ${extremes.best.rate}% (${extremes.best.day}, ${extremes.best.samples} samples); complete UTC days with at least 3 samples only.`)
      : label('达到 3 个样本的完整 UTC 日不足 2 天，暂不比较每日表现范围。', 'Fewer than two complete UTC days have at least 3 samples; daily range is unavailable.'), 'health-trends-daily-extremes');
    extremesSummary.setAttribute('role', 'note');
    content.append(heading, note, totals, time);
    if (!data.summary.samples) {
      content.appendChild(create('p', label('范围内暂无有效 TCP 样本。可在测活后手动重新读取；不会自动测活。', 'No valid TCP samples in this scope. Load again after probing; this panel never starts probes automatically.')));
      return;
    }
    if (data.days > 1) content.append(renderCoverage(data), signalSummary, extremesSummary);
    content.append(renderComparison(data), create('h4', label('每日 TCP 成功率', 'Daily TCP success rate')));
    const svg = document.createElementNS(namespace, 'svg');
    svg.setAttribute('viewBox', '0 0 600 160'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label('每日 TCP 成功率，纵轴百分比；完整数据见下方表格', 'Daily TCP success rate, vertical axis in percent; full data in the table'));
    for (const [rate, vertical] of [[100, 20], [50, 80], [0, 140]]) {
      const tick = document.createElementNS(namespace, 'text');
      tick.setAttribute('x', '0'); tick.setAttribute('y', String(vertical + 4));
      tick.setAttribute('class', 'health-trends-rate-tick'); tick.textContent = rate + '%'; svg.appendChild(tick);
    }
    let segment = '';
    const points = [];
    for (const [index, bucket] of data.buckets.entries()) {
      if (bucket.rate === null) { segment += ' '; continue; }
      const horizontal = data.buckets.length === 1 ? 300 : 20 + index * 560 / (data.buckets.length - 1);
      const vertical = 140 - bucket.rate * 1.2;
      const point = document.createElementNS(namespace, 'circle');
      point.setAttribute('cx', String(horizontal)); point.setAttribute('cy', String(vertical)); point.setAttribute('r', '4');
      point.setAttribute('tabindex', String(points.length ? -1 : 0));
      point.setAttribute('aria-label', bucket.day + ' · ' + bucket.rate + '% · ' + bucket.samples + label(' 个样本，失败 ', ' samples, failed ') + bucket.failures);
      const title = document.createElementNS(namespace, 'title');
      title.textContent = bucket.day + ' · ' + bucket.rate + '% · ' + bucket.samples + label(' 个样本，失败 ', ' samples, failed ') + bucket.failures;
      point.appendChild(title); svg.appendChild(point);
      points.push({ circle: point, point: bucket });
      segment += (index > 0 && data.buckets[index - 1].rate !== null ? 'L' : 'M') + horizontal + ' ' + vertical;
    }
    const path = document.createElementNS(namespace, 'path'); path.setAttribute('d', segment); svg.appendChild(path); content.appendChild(svg);
    const hint = attachPointInteraction(svg, points, 'rate');
    if (hint) content.appendChild(hint);
    content.append(...renderVolume(data));
    content.append(...renderLatency(data));
    const details = create('details'), summary = create('summary', label('查看每日样本与成功延迟中位数', 'View daily samples and median successful latency'));
    const table = create('table'), caption = create('caption', label('当前范围 UTC 日统计；延迟仅含成功且提供有效延迟的样本', 'UTC daily statistics for this scope; latency uses successful samples with valid latency only'));
    const head = create('tr');
    for (const title of [label('UTC 日期', 'UTC day'), label('样本', 'Samples'), label('失败', 'Failures'), label('成功率', 'Success rate'), label('延迟中位数', 'Median latency')]) {
      const cell = create('th', title); cell.setAttribute('scope', 'col'); head.appendChild(cell);
    }
    const tableHead = create('thead'); tableHead.appendChild(head); const body = create('tbody');
    for (const bucket of data.buckets) {
      const row = create('tr');
      const date = create('th', bucket.day + (bucket === data.buckets.at(-1) ? label('（未结束）', ' (partial)') : ''));
      date.setAttribute('scope', 'row'); row.appendChild(date);
      for (const value of [bucket.samples, bucket.failures, bucket.rate === null ? '—' : bucket.rate + '%', bucket.latency === null ? '—' : bucket.latency + ' ms']) row.appendChild(create('td', String(value)));
      body.appendChild(row);
    }
    table.append(caption, tableHead, body); details.append(summary, table); content.appendChild(details);
  }

  function announce(chinese, translated) {
    statusMessage = [chinese, translated];
    status.textContent = label(chinese, translated);
  }

  function clear() {
    generation++; pending = null; cache = null;
    displayed = null;
    ownerEpoch = epoch();
    if (content) content.replaceChildren();
    if (status) announce('', '');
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
      if (displayed !== cache.data) render(cache.data);
      displayed = cache.data;
      announce('复用最近 60 秒内的请求快照。', 'Reusing a request snapshot from the last 60 seconds.'); return true;
    }
    const request = {}; pending = request; button.disabled = true; button.setAttribute('aria-busy', 'true');
    displayed = null;
    content.replaceChildren(); announce('正在读取所选范围趋势…', 'Loading trends for the selected scope…');
    try {
      const suffix = ids.length ? '&ids=' + encodeURIComponent(ids.join(',')) : '&limit=50';
      const response = await dependencies.api('/api/health/trends?days=' + days + suffix);
      if (!current()) return false;
      const data = normalize(response, days);
      if (!data) throw new Error('invalid_contract');
      cache = { owner, key, data, at: Date.now() }; render(data);
      displayed = data;
      if (ids.length) announce('当前已加载节点中至多 100 个；不是全库统计。', 'Up to 100 currently loaded nodes; not an inventory total.');
      else announce('按节点 ID 顺序的首批至多 50 个；不是全库统计。', 'First page of up to 50 nodes ordered by ID; not an inventory total.');
      return true;
    } catch {
      if (current()) { content.replaceChildren(); announce('趋势暂不可用：当前服务可能尚未提供此接口，或返回数据不完整。请稍后手动重试；现有本地健康分析仍可使用。',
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
    const heading = create('h2');
    const controls = create('div', undefined, 'health-trends-controls');
    const field = create('label'), fieldText = create('span'); field.appendChild(fieldText);
    select = create('select'); select.className = 'input';
    field.appendChild(select);
    for (const days of allowedDays) { const option = create('option'); option.value = String(days); select.appendChild(option); }
    select.value = '7';
    select.addEventListener('change', () => { clear(); announce('窗口已改变，请手动读取趋势。', 'Window changed. Load trends manually.'); });
    button = create('button', undefined, 'btn btn-ghost'); button.type = 'button'; button.addEventListener('click', refresh);
    status = create('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    announce('按需读取，不自动轮询。', 'Loaded on demand, with no automatic polling.');
    updateLabels = () => {
      root.setAttribute('aria-label', label('服务端保留历史趋势', 'Server retained observation trends'));
      heading.textContent = label('服务端健康趋势', 'Server health trends');
      fieldText.textContent = label('UTC 观察窗口', 'UTC observation window');
      for (const option of select.children) option.textContent = option.value + label(' 天', option.value === '1' ? ' day' : ' days');
      button.textContent = label('读取趋势', 'Load trends');
      status.textContent = label(...statusMessage);
    };
    updateLabels();
    content = create('div', undefined, 'health-trends-content'); controls.append(field, button); root.append(heading, controls, status, content); parent.appendChild(root); root.hidden = !authorized(); return root;
  }

  window.SubHubHealthTrends = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, clear, refresh, normalize, comparison, dailySignal, dailyExtremes, coverage, latencySeries, latencyPointDescription,
    sync() {
      if (!authorized() || ownerEpoch !== epoch()) clear();
      updateLabels?.();
      if (displayed) {
        const expanded = content.querySelector('details')?.open;
        const active = document.activeElement;
        const charts = Array.from(content.querySelectorAll('svg'));
        const focusedChartIndex = charts.findIndex(chart => Array.from(chart.querySelectorAll('circle')).includes(active));
        const focusedPointIndex = focusedChartIndex < 0 ? -1 : Array.from(charts[focusedChartIndex].querySelectorAll('circle')).indexOf(active);
        const focusedSummaryIndex = Array.from(content.querySelectorAll('summary')).indexOf(active);
        render(displayed);
        if (expanded) content.querySelector('details').open = true;
        if (focusedChartIndex >= 0 && focusedPointIndex >= 0) {
          const circles = Array.from(content.querySelectorAll('svg')[focusedChartIndex]?.querySelectorAll('circle') || []);
          circles.forEach((circle, index) => circle.setAttribute('tabindex', String(index === focusedPointIndex ? 0 : -1)));
          circles[focusedPointIndex]?.focus({ preventScroll: true });
        } else if (focusedSummaryIndex >= 0) {
          content.querySelectorAll('summary')[focusedSummaryIndex]?.focus({ preventScroll: true });
        }
      }
      if (root) root.hidden = !authorized();
    },
  });
})();
