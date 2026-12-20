'use strict';

(() => {
  const DAY = 86400000;
  const MAX_DATE = 8640000000000000;
  const TREND_STORAGE_PREFIX = 'subhub_panel_sub_health_trend_v1:';
  const TREND_SAMPLE_LIMIT = 12;
  const TREND_RETENTION_OPTIONS = [3, 6, 12];
  const TREND_ARCHIVE_LIMIT = 2048;
  let dependencies = {}, root = null, body = null, selectedSources = new Set(), batchBusy = false, batchMessage = '';
  let trendOwner = null, trendEpoch = null, trendRaw = null, trendSamples = [], trendRetentionLimit = TREND_SAMPLE_LIMIT, trendLoaded = false, trendIssue = '';
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (chinese, translated) => english() ? translated : chinese;
  const create = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = String(value);
    if (className) element.className = className;
    return element;
  };
  function currentTrendOwner() {
    const value = dependencies.getUser?.();
    if (typeof value === 'string' && value.length > 0 && value.length <= 128 && value.trim() === value && !/[\u0000-\u001f\u007f-\u009f]/.test(value)) {
      try { encodeURIComponent(value); return value; } catch { return null; }
    }
    if (Number.isSafeInteger(value) && value > 0) return String(value);
    return null;
  }
  function trendStorage() {
    try {
      const storage = globalThis.localStorage;
      return storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function' ? storage : null;
    } catch { return null; }
  }
  function normalizeTrendArchive(value) {
    if (!record(value) || !Object.hasOwn(value, 'version') || !Object.hasOwn(value, 'samples') || value.version !== 1 ||
      !Array.isArray(value.samples)) return null;
    const hasRetentionLimit = Object.hasOwn(value, 'retentionLimit');
    if (Object.keys(value).length !== (hasRetentionLimit ? 3 : 2) || (hasRetentionLimit && !TREND_RETENTION_OPTIONS.includes(value.retentionLimit))) return null;
    const retentionLimit = hasRetentionLimit ? value.retentionLimit : TREND_SAMPLE_LIMIT;
    if (value.samples.length > retentionLimit) return null;
    let previousAt = -1;
    const samples = [];
    for (const sample of value.samples) {
      if (!record(sample) || Object.keys(sample).length !== 4 || !Object.hasOwn(sample, 'at') || !Object.hasOwn(sample, 'score') ||
        !Object.hasOwn(sample, 'rated') || !Object.hasOwn(sample, 'total') || !integer(sample.at) || sample.at > Date.now() + 60000 || sample.at > MAX_DATE ||
        sample.at <= previousAt || !integer(sample.rated) || sample.rated > 100 || !integer(sample.total) || sample.total > 100 || sample.rated > sample.total ||
        !(sample.score === null || integer(sample.score) && sample.score <= 100) || (sample.score === null) !== (sample.rated === 0)) return null;
      previousAt = sample.at;
      samples.push({ at: sample.at, score: sample.score, rated: sample.rated, total: sample.total });
    }
    return { version: 1, retentionLimit, samples };
  }
  function serializeTrendArchive(samples, retentionLimit) {
    return JSON.stringify({ version: 1, retentionLimit, samples });
  }
  function resetTrendArchive() {
    trendOwner = trendEpoch = trendRaw = null;
    trendSamples = [];
    trendRetentionLimit = TREND_SAMPLE_LIMIT;
    trendLoaded = false;
    trendIssue = '';
  }
  function loadTrendArchive() {
    if (dependencies.authorized?.() !== true) { resetTrendArchive(); return false; }
    const nextOwner = currentTrendOwner();
    if (!nextOwner) { resetTrendArchive(); trendIssue = 'owner'; return false; }
    const nextEpoch = dependencies.epoch?.();
    if (trendOwner !== nextOwner || trendEpoch !== nextEpoch) {
      resetTrendArchive();
      trendOwner = nextOwner;
      trendEpoch = nextEpoch;
    }
    const storage = trendStorage();
    if (!storage) { trendIssue = 'unavailable'; return false; }
    let raw;
    try { raw = storage.getItem(TREND_STORAGE_PREFIX + encodeURIComponent(trendOwner)); }
    catch { trendIssue = 'unavailable'; return false; }
    if (trendLoaded && raw === trendRaw) return trendIssue === '';
    trendRaw = raw;
    trendLoaded = true;
    trendSamples = [];
    trendRetentionLimit = TREND_SAMPLE_LIMIT;
    trendIssue = '';
    if (raw === null) return true;
    if (typeof raw !== 'string' || raw.length > TREND_ARCHIVE_LIMIT) { trendIssue = 'damaged'; return false; }
    try {
      const normalized = normalizeTrendArchive(JSON.parse(raw));
      if (!normalized) { trendIssue = 'damaged'; return false; }
      trendSamples = normalized.samples;
      trendRetentionLimit = normalized.retentionLimit;
      return true;
    } catch { trendIssue = 'damaged'; return false; }
  }
  function saveTrendSample(subscriptions, now = Date.now()) {
    if (dependencies.authorized?.() !== true || !currentTrendOwner()) return { ok: false, reason: 'owner' };
    const nextOwner = currentTrendOwner(), nextEpoch = dependencies.epoch?.();
    if (trendLoaded && trendOwner === nextOwner && trendEpoch === nextEpoch) {
      const existingStorage = trendStorage();
      try {
        if (existingStorage?.getItem(TREND_STORAGE_PREFIX + encodeURIComponent(nextOwner)) !== trendRaw) {
          loadTrendArchive();
          return { ok: false, reason: 'conflict' };
        }
      } catch { trendIssue = 'unavailable'; return { ok: false, reason: 'unavailable' }; }
    }
    if (!loadTrendArchive()) return { ok: false, reason: trendIssue || 'unavailable' };
    const storage = trendStorage();
    if (!storage) { trendIssue = 'unavailable'; return { ok: false, reason: 'unavailable' }; }
    const key = TREND_STORAGE_PREFIX + encodeURIComponent(trendOwner);
    let currentRaw;
    try { currentRaw = storage.getItem(key); }
    catch { trendIssue = 'unavailable'; return { ok: false, reason: 'unavailable' }; }
    if (currentRaw !== trendRaw) {
      loadTrendArchive();
      return { ok: false, reason: 'conflict' };
    }
    if (!integer(now) || now > Date.now() + 60000 || now > MAX_DATE) return { ok: false, reason: 'clock' };
    const previous = trendSamples.at(-1);
    if (previous && now <= previous.at) return { ok: false, reason: 'clock' };
    const data = aggregate(Array.isArray(subscriptions) ? subscriptions : [], now);
    const sample = { at: now, score: data.average, rated: data.rated, total: data.total };
    const samples = [...trendSamples, sample].slice(-trendRetentionLimit);
    const removed = Math.max(0, trendSamples.length + 1 - samples.length);
    const serialized = serializeTrendArchive(samples, trendRetentionLimit);
    if (serialized.length > TREND_ARCHIVE_LIMIT) return { ok: false, reason: 'size' };
    try {
      storage.setItem(key, serialized);
      if (storage.getItem(key) !== serialized) {
        loadTrendArchive();
        return { ok: false, reason: 'conflict' };
      }
    } catch { trendIssue = 'unavailable'; return { ok: false, reason: 'unavailable' }; }
    trendRaw = serialized;
    trendSamples = samples;
    trendLoaded = true;
    trendIssue = '';
    return { ok: true, sample, removed };
  }
  function applyTrendRetention(retentionLimit, expectedOwner = trendOwner, expectedEpoch = trendEpoch) {
    if (!TREND_RETENTION_OPTIONS.includes(retentionLimit)) return { ok: false, reason: 'limit' };
    const owner = currentTrendOwner();
    const epoch = dependencies.epoch?.();
    if (dependencies.authorized?.() !== true || !owner || owner !== expectedOwner || epoch !== expectedEpoch ||
      trendOwner !== expectedOwner || trendEpoch !== expectedEpoch || !trendLoaded) {
      loadTrendArchive();
      return { ok: false, reason: 'owner' };
    }
    if (trendIssue) return { ok: false, reason: trendIssue };
    const storage = trendStorage();
    if (!storage) return { ok: false, reason: 'unavailable' };
    const key = TREND_STORAGE_PREFIX + encodeURIComponent(owner);
    let currentRaw;
    try { currentRaw = storage.getItem(key); }
    catch { return { ok: false, reason: 'unavailable' }; }
    if (currentRaw !== trendRaw) {
      loadTrendArchive();
      return { ok: false, reason: 'conflict' };
    }
    const removed = Math.max(0, trendSamples.length - retentionLimit);
    const samples = trendSamples.slice(-retentionLimit);
    const serialized = serializeTrendArchive(samples, retentionLimit);
    if (serialized.length > TREND_ARCHIVE_LIMIT) return { ok: false, reason: 'size' };
    try {
      storage.setItem(key, serialized);
      if (storage.getItem(key) !== serialized) {
        loadTrendArchive();
        return { ok: false, reason: 'conflict' };
      }
    } catch { return { ok: false, reason: 'unavailable' }; }
    trendRaw = serialized;
    trendSamples = samples;
    trendRetentionLimit = retentionLimit;
    trendLoaded = true;
    trendIssue = '';
    return { ok: true, retentionLimit, removed, sampleCount: samples.length, size: serialized.length };
  }
  function compareTrendSamples(samples, baselineIndex, laterIndex) {
    if (!Array.isArray(samples) || samples.length > TREND_SAMPLE_LIMIT || !Number.isSafeInteger(baselineIndex) ||
      !Number.isSafeInteger(laterIndex) || baselineIndex < 0 || laterIndex < 0 || baselineIndex >= samples.length ||
      laterIndex >= samples.length || baselineIndex >= laterIndex) return { ok: false, reason: 'selection' };
    const baseline = samples[baselineIndex], later = samples[laterIndex];
    if (!record(baseline) || !record(later) || !integer(baseline.at) || !integer(later.at) || later.at <= baseline.at ||
      !(baseline.score === null || integer(baseline.score) && baseline.score <= 100) ||
      !(later.score === null || integer(later.score) && later.score <= 100) ||
      !integer(baseline.rated) || !integer(later.rated) || !integer(baseline.total) || !integer(later.total) ||
      baseline.rated > baseline.total || later.rated > later.total || (baseline.score === null) !== (baseline.rated === 0) ||
      (later.score === null) !== (later.rated === 0)) return { ok: false, reason: 'sample' };
    const baselineCoverage = baseline.total ? baseline.rated / baseline.total * 100 : null;
    const laterCoverage = later.total ? later.rated / later.total * 100 : null;
    return { ok: true, baselineIndex, laterIndex, scoreDelta: baseline.score === null || later.score === null ? null : later.score - baseline.score,
      ratedDelta: later.rated - baseline.rated, totalDelta: later.total - baseline.total,
      baselineCoverage, laterCoverage, coverageDelta: baselineCoverage === null || laterCoverage === null ? null : laterCoverage - baselineCoverage,
      elapsedMs: later.at - baseline.at };
  }
  function prepareTrendExport(format) {
    if (format !== 'json' && format !== 'csv') return { ok: false, reason: 'format' };
    if (dependencies.authorized?.() !== true) return { ok: false, reason: 'owner' };
    const owner = currentTrendOwner();
    if (!owner) return { ok: false, reason: 'owner' };
    if (!trendLoaded || trendOwner !== owner || trendEpoch !== dependencies.epoch?.()) {
      if (!loadTrendArchive()) return { ok: false, reason: trendIssue || 'unavailable' };
    }
    if (trendIssue) return { ok: false, reason: trendIssue };
    const storage = trendStorage();
    if (!storage) return { ok: false, reason: 'unavailable' };
    let raw;
    try { raw = storage.getItem(TREND_STORAGE_PREFIX + encodeURIComponent(owner)); }
    catch { return { ok: false, reason: 'unavailable' }; }
    if (raw !== trendRaw) {
      loadTrendArchive();
      return { ok: false, reason: 'conflict' };
    }
    const samples = trendSamples.map(sample => ({ at: sample.at, score: sample.score, rated: sample.rated, total: sample.total }));
    if (!samples.length) return { ok: false, reason: 'empty' };
    const rows = samples.map(sample => ({ timestamp_utc: new Date(sample.at).toISOString(), score: sample.score,
      rated: sample.rated, total: sample.total }));
    if (format === 'json') return { ok: true, filename: 'subscription-health-samples.json', mime: 'application/json;charset=utf-8',
      content: JSON.stringify({ version: 1, kind: 'manual-local-subscription-health-samples', samples: rows }, null, 2) };
    const fields = ['timestamp_utc', 'score', 'rated', 'total'];
    const csv = [fields.join(','), ...rows.map(row => fields.map(field => row[field] === null ? 'unrated' : String(row[field])).join(','))].join('\r\n');
    return { ok: true, filename: 'subscription-health-samples.csv', mime: 'text/csv;charset=utf-8', content: csv };
  }
  function downloadTrendExport(format) {
    const payload = prepareTrendExport(format);
    if (!payload.ok) return payload;
    const urlApi = globalThis.URL;
    if (typeof globalThis.Blob !== 'function' || typeof urlApi?.createObjectURL !== 'function' || typeof document?.createElement !== 'function' ||
      typeof document.body?.appendChild !== 'function') {
      return { ok: false, reason: 'download' };
    }
    let objectUrl;
    try {
      objectUrl = urlApi.createObjectURL(new globalThis.Blob([payload.content], { type: payload.mime }));
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = payload.filename;
      link.hidden = true;
      document.body?.appendChild(link);
      link.click();
      link.remove();
      if (typeof globalThis.setTimeout === 'function') globalThis.setTimeout(() => urlApi.revokeObjectURL?.(objectUrl), 1000);
      else urlApi.revokeObjectURL?.(objectUrl);
      return { ok: true };
    } catch {
      if (objectUrl) urlApi.revokeObjectURL?.(objectUrl);
      return { ok: false, reason: 'download' };
    }
  }
  function timestamp(value, clock) {
    if (typeof value !== 'string' || !value.trim() || value.length > 64) return null;
    const normalized = value.trim().replace(' ', 'T');
    const parsed = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : normalized + '+08:00');
    return integer(parsed) && parsed <= clock ? parsed : null;
  }
  function aggregate(subs, now = Date.now()) {
    const clock = integer(now) && now <= MAX_DATE ? now : Date.now();
    const sources = [];
    for (const subscription of Array.isArray(subs) ? subs.slice(0, 100) : []) {
      if (!record(subscription)) continue;
      const sync = timestamp(subscription.last_sync, clock);
      const trafficTime = timestamp(subscription.traffic_updated, clock);
      const attempt = timestamp(subscription.last_attempt, clock);
      const traffic = record(subscription.traffic) ? subscription.traffic : {};
      const quotaKnown = integer(traffic.total) && traffic.total > 0 && integer(traffic.upload) && integer(traffic.download) && Number.isSafeInteger(traffic.upload + traffic.download);
      const nodeCount = integer(subscription.node_count) ? subscription.node_count : null;
      const deductions = [];
      if (sync === null) deductions.push({ code: 'sync-missing', points: 60 });
      else if (clock - sync > 7 * DAY) deductions.push({ code: 'sync-week', points: 35 });
      else if (clock - sync > 2 * DAY) deductions.push({ code: 'sync-stale', points: 15 });
      if (!quotaKnown || trafficTime === null) deductions.push({ code: 'traffic-missing', points: 25 });
      else if (clock - trafficTime > 2 * DAY) deductions.push({ code: 'traffic-stale', points: 10 });
      if (nodeCount === null) deductions.push({ code: 'nodes-missing', points: 15 });
      const score = sync === null && trafficTime === null ? null : Math.max(0, 100 - deductions.reduce((sum, reason) => sum + reason.points, 0));
      const expiry = Number.isSafeInteger(traffic.expire) && traffic.expire > 0 && traffic.expire <= Math.floor(MAX_DATE / 1000)
        ? traffic.expire * 1000 : null;
      const expiryDays = expiry === null ? null : Math.ceil((expiry - clock) / DAY);
      sources.push({ labelIndex: sources.length + 1, score, nodeCount, deductions, expiryDays,
        newerAttempt: attempt !== null && (sync === null || attempt > sync) });
    }
    const rated = sources.filter(source => source.score !== null);
    return { sources, total: sources.length, rated: rated.length, unrated: sources.length - rated.length, average: rated.length ? Math.round(rated.reduce((sum, source) => sum + source.score, 0) / rated.length) : null };
  }
  const reasons = {
    'sync-missing': ['同步时间缺失或无效', 'Sync time missing or invalid'],
    'sync-week': ['同步证据超过 7 天', 'Sync evidence older than 7 days'],
    'sync-stale': ['同步证据超过 48 小时', 'Sync evidence older than 48 hours'],
    'traffic-missing': ['完整配额或其更新时间缺失', 'Complete quota or its update time missing'],
    'traffic-stale': ['配额快照超过 48 小时', 'Quota snapshot older than 48 hours'],
    'nodes-missing': ['节点数量缺失或无效', 'Node count missing or invalid'],
  };
  function clear() {
    selectedSources.clear(); batchBusy = false; batchMessage = '';
    resetTrendArchive();
    body?.replaceChildren();
    if (root) root.hidden = true;
  }
  function renderExpiryCalendar(sources, parent) {
    const calendar = create('section', undefined, 'panel-sub-health-calendar');
    const title = create('h3', text('到期日历', 'Expiry calendar')); title.id = 'subExpiryCalendarTitle'; calendar.setAttribute('aria-labelledby', title.id); calendar.appendChild(title);
    const days = new Map();
    sources.forEach(source => { if (source.expiryDays !== null) { const day = source.expiryDays; days.set(day, (days.get(day) || 0) + 1); } });
    const list = create('div', undefined, 'panel-sub-health-calendar-grid');
    for (let day = 0; day <= 14; day++) {
      const cell = create('button', undefined, 'panel-sub-health-calendar-day'); cell.type = 'button'; if (cell.dataset) cell.dataset.days = String(day);
      cell.setAttribute('aria-label', text(day === 0 ? '今天到期' : day + ' 天后到期', day === 0 ? 'Expires today' : 'Expires in ' + day + ' days'));
      cell.textContent = day === 0 ? text('今天', 'Today') : '+' + day;
      const count = days.get(day) || 0; if (count && cell.dataset) { cell.dataset.count = String(count); cell.title = text(count + ' 个来源', count + ' sources'); }
      cell.addEventListener('click', () => { list.querySelectorAll('[aria-pressed="true"]').forEach(item => item.setAttribute('aria-pressed', 'false')); cell.setAttribute('aria-pressed', 'true'); parent.querySelectorAll('.panel-sub-health-card').forEach(card => { card.hidden = count > 0 && card.dataset.expiryDays !== String(day); }); });
      list.appendChild(cell);
    }
    calendar.appendChild(list); parent.appendChild(calendar);
  }
  function renderTrend(subscriptions, parent) {
    const section = create('section', undefined, 'panel-sub-health-trend');
    const heading = create('h3', text('健康趋势与异常', 'Health trend and anomalies')); heading.id = 'subHealthTrendTitle'; section.setAttribute('aria-labelledby', heading.id); section.appendChild(heading);
    section.appendChild(create('p', text('趋势只来自你手动保存的本机评分快照，不是连续监控；不会回填过去。每个账号最多保留 12 个时间点。', 'Trend points come only from health-score snapshots you manually save on this device. This is not continuous monitoring and never backfills the past. Up to 12 samples per account.')));
    const chart = create('div', undefined, 'panel-sub-health-trend-chart'); chart.setAttribute('role', 'group'); chart.setAttribute('aria-label', text('本机手动健康证据采样', 'Manual local evidence samples'));
    const detail = create('p', '', 'panel-sub-health-trend-detail'); detail.id = 'subHealthTrendDetail'; detail.setAttribute('role', 'status'); detail.setAttribute('aria-live', 'polite'); detail.setAttribute('aria-atomic', 'true');
    const feedback = create('p', '', 'panel-sub-health-trend-feedback'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite'); feedback.setAttribute('aria-atomic', 'true');
    const capture = create('button', text('记录当前证据点', 'Record current evidence sample'), 'btn btn-ghost panel-sub-health-trend-capture'); capture.type = 'button'; capture.setAttribute('aria-describedby', detail.id);
    const formatTime = value => new Date(value).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
    const canCapture = () => dependencies.authorized?.() === true && !!currentTrendOwner() && trendIssue === '';
    const compareSection = create('section', undefined, 'panel-sub-health-trend-compare');
    const compareHeading = create('h4', text('任意时间点对比', 'Compare any two samples')); compareHeading.id = 'subHealthTrendCompareTitle';
    compareSection.setAttribute('aria-labelledby', compareHeading.id); compareSection.appendChild(compareHeading);
    compareSection.appendChild(create('p', text('选择较早基线与较晚采样；没有评分或总来源数为零时保持不可比较。', 'Choose an earlier baseline and a later sample. Missing scores and zero-source coverage remain unavailable.')));
    const compareControls = create('div', undefined, 'panel-sub-health-trend-compare-controls');
    const baselineLabel = create('label', text('基线采样', 'Baseline sample'), 'panel-sub-health-trend-compare-field');
    const baselineSelect = create('select'); baselineSelect.setAttribute('aria-label', text('选择较早的基线采样', 'Choose the earlier baseline sample')); baselineLabel.appendChild(baselineSelect);
    const laterLabel = create('label', text('后续采样', 'Later sample'), 'panel-sub-health-trend-compare-field');
    const laterSelect = create('select'); laterSelect.setAttribute('aria-label', text('选择较晚的后续采样', 'Choose the later sample')); laterLabel.appendChild(laterSelect);
    compareControls.appendChild(baselineLabel); compareControls.appendChild(laterLabel); compareSection.appendChild(compareControls);
    const comparison = create('p', '', 'panel-sub-health-trend-comparison'); comparison.setAttribute('role', 'status'); comparison.setAttribute('aria-live', 'polite'); comparison.setAttribute('aria-atomic', 'true');
    compareSection.appendChild(comparison);
    const exportSection = create('div', undefined, 'panel-sub-health-trend-export');
    const exportTitle = create('span', text('导出本机汇总', 'Export local summary')); exportTitle.id = 'subHealthTrendExportTitle';
    exportSection.setAttribute('role', 'group'); exportSection.setAttribute('aria-labelledby', exportTitle.id); exportSection.appendChild(exportTitle);
    const exportCsv = create('button', text('下载 CSV', 'Download CSV'), 'btn btn-ghost'); exportCsv.type = 'button';
    const exportJson = create('button', text('下载 JSON', 'Download JSON'), 'btn btn-ghost'); exportJson.type = 'button';
    exportCsv.setAttribute('aria-describedby', feedback.id); exportJson.setAttribute('aria-describedby', feedback.id);
    const retention = create('details', undefined, 'panel-sub-health-retention');
    const retentionSummary = create('summary', text('采样保留与容量策略', 'Sample retention and storage policy'));
    retention.appendChild(retentionSummary);
    retention.appendChild(create('p', text('策略只作用于当前账号的本机存档。调整前会预览将保留与删除的点；确认后即时清理旧点，后续采样也遵循该上限。导出仍只包含采样汇总。', 'The policy applies only to this account’s local archive. Preview retained and removed points before confirming; old points are pruned on confirmation and future samples follow the same limit. Exports still contain samples only.')));
    const retentionLabel = create('label', text('最多保留采样点', 'Keep at most'), 'panel-sub-health-retention-field');
    const retentionSelect = create('select'); retentionSelect.setAttribute('aria-label', text('选择每账号最多保留的采样点', 'Choose the maximum samples retained per account'));
    TREND_RETENTION_OPTIONS.forEach(limit => {
      const option = create('option', text(`${limit} 个时间点`, `${limit} samples`)); option.value = String(limit); retentionSelect.appendChild(option);
    });
    retentionLabel.appendChild(retentionSelect); retention.appendChild(retentionLabel);
    const retentionControls = create('div', undefined, 'panel-sub-health-retention-controls');
    const retentionPreview = create('button', text('预览清理', 'Preview cleanup'), 'btn btn-ghost'); retentionPreview.type = 'button';
    const retentionApply = create('button', text('确认应用策略', 'Confirm policy'), 'btn btn-ghost'); retentionApply.type = 'button'; retentionApply.disabled = true;
    const retentionStatus = create('p', '', 'panel-sub-health-retention-status'); retentionStatus.id = 'subHealthTrendRetentionStatus'; retentionStatus.setAttribute('role', 'status'); retentionStatus.setAttribute('aria-live', 'polite'); retentionStatus.setAttribute('aria-atomic', 'true');
    retentionPreview.setAttribute('aria-describedby', retentionStatus.id); retentionApply.setAttribute('aria-describedby', retentionStatus.id);
    retentionControls.appendChild(retentionPreview); retentionControls.appendChild(retentionApply);
    retention.appendChild(retentionControls); retention.appendChild(retentionStatus);
    const renderOwner = trendOwner, renderEpoch = trendEpoch;
    let previewRetentionLimit = null, previewRetentionRaw = null;
    function updateRetentionStatus(message) {
      const currentSize = trendRaw === null ? 0 : trendRaw.length;
      retentionStatus.textContent = message || text(
        `当前 ${trendSamples.length} / ${trendRetentionLimit} 个点，存档 ${currentSize} / ${TREND_ARCHIVE_LIMIT} 字符。`,
        `${trendSamples.length} / ${trendRetentionLimit} samples; archive ${currentSize} / ${TREND_ARCHIVE_LIMIT} characters.`);
      const available = dependencies.authorized?.() === true && currentTrendOwner() === renderOwner &&
        dependencies.epoch?.() === renderEpoch && trendIssue === '';
      retentionSelect.disabled = !available;
      retentionPreview.disabled = !available;
      if (!available) retentionApply.disabled = true;
    }
    function clearRetentionPreview(message) {
      previewRetentionLimit = previewRetentionRaw = null;
      retentionApply.disabled = true;
      updateRetentionStatus(message);
    }
    function previewRetentionChange() {
      const retentionLimit = Number(retentionSelect.value);
      if (!TREND_RETENTION_OPTIONS.includes(retentionLimit) || dependencies.authorized?.() !== true ||
        currentTrendOwner() !== renderOwner || dependencies.epoch?.() !== renderEpoch || trendIssue) {
        clearRetentionPreview(text('当前账号或存档不可用；没有生成清理预览。', 'The account or archive is unavailable; no cleanup preview was created.'));
        return;
      }
      const storage = trendStorage();
      if (!storage) {
        clearRetentionPreview(text('本机存储不可用；没有生成清理预览。', 'Local storage is unavailable; no cleanup preview was created.'));
        return;
      }
      let currentRaw;
      try { currentRaw = storage?.getItem(TREND_STORAGE_PREFIX + encodeURIComponent(renderOwner)); }
      catch {
        clearRetentionPreview(text('本机存储不可用；没有生成清理预览。', 'Local storage is unavailable; no cleanup preview was created.'));
        return;
      }
      if (currentRaw !== trendRaw) {
        loadTrendArchive();
        drawSamples();
        updateRetentionStatus(text('存档已在其他标签页变化；已载入最新内容，请重新预览。', 'Another tab changed the archive. Latest data is loaded; preview again.'));
        return;
      }
      const projectedSamples = trendSamples.slice(-retentionLimit);
      const removed = trendSamples.length - projectedSamples.length;
      const projectedSize = serializeTrendArchive(projectedSamples, retentionLimit).length;
      if (projectedSize > TREND_ARCHIVE_LIMIT) {
        clearRetentionPreview(text('预览仍超过本机安全容量；未允许写入。', 'The preview still exceeds the local safety limit; writing is disabled.'));
        return;
      }
      previewRetentionLimit = retentionLimit;
      previewRetentionRaw = trendRaw;
      retentionApply.textContent = removed > 0
        ? text(`确认保留最近 ${retentionLimit} 点并删除 ${removed} 个旧点`, `Keep the latest ${retentionLimit} and delete ${removed} older samples`)
        : text(`确认保留上限 ${retentionLimit} 点`, `Confirm limit of ${retentionLimit} samples`);
      retentionApply.disabled = false;
      updateRetentionStatus(text(`预览：保留最近 ${projectedSamples.length} 点，删除 ${removed} 点；预计 ${projectedSize} / ${TREND_ARCHIVE_LIMIT} 字符。再次确认后才会写入。`,
        `Preview: keep ${projectedSamples.length}, remove ${removed}; estimated ${projectedSize} / ${TREND_ARCHIVE_LIMIT} characters. Nothing is written until confirmed.`));
    }
    function confirmRetentionChange() {
      const requestedLimit = Number(retentionSelect.value);
      if (previewRetentionLimit !== requestedLimit || previewRetentionRaw !== trendRaw) {
        clearRetentionPreview(text('请先为当前选择重新生成预览。', 'Create a fresh preview for the current selection first.'));
        return;
      }
      const result = applyTrendRetention(previewRetentionLimit, renderOwner, renderEpoch);
      if (!result.ok) {
        const messages = {
          owner: text('账号或授权状态已变化；没有修改存档。', 'Account or authorization changed; the archive was not modified.'),
          unavailable: text('本机存储不可用；没有修改存档。', 'Local storage is unavailable; the archive was not modified.'),
          damaged: text('存档无法验证；原内容保持不变。', 'The archive could not be validated; original content is unchanged.'),
          conflict: text('其他标签页更新了存档；已载入最新内容，请重新预览。', 'Another tab updated the archive. Latest data is loaded; preview again.'),
          size: text('本机安全容量不足；没有修改存档。', 'The local safety limit would be exceeded; the archive was not modified.'),
        };
        if (result.reason === 'conflict') drawSamples();
        clearRetentionPreview(messages[result.reason] || text('保留策略没有应用。', 'The retention policy was not applied.'));
        retentionSelect.focus?.({ preventScroll: true });
        return;
      }
      feedback.textContent = text(`已应用当前账号的 ${result.retentionLimit} 点上限；清理 ${result.removed} 个旧点。`,
        `Applied a ${result.retentionLimit}-sample limit for this account; removed ${result.removed} older samples.`);
      drawSamples();
      retentionSelect.focus?.({ preventScroll: true });
    }
    retentionSelect.addEventListener('change', () => clearRetentionPreview());
    retentionPreview.addEventListener('click', previewRetentionChange);
    retentionApply.addEventListener('click', confirmRetentionChange);
    function renderComparison() {
      const selectedComparison = !trendIssue && trendSamples.length > 1
        ? compareTrendSamples(trendSamples, Number(baselineSelect.value), Number(laterSelect.value)) : null;
      if (trendIssue) comparison.textContent = text('存档只读；无法比较或导出。', 'The archive is read-only; comparison and export are unavailable.');
      else if (trendSamples.length < 2) comparison.textContent = text('至少需要两个真实采样点才能比较。', 'At least two real samples are needed for comparison.');
      else if (!selectedComparison?.ok) comparison.textContent = text('请选择较早的基线和较晚的采样。', 'Choose an earlier baseline and a later sample.');
      else {
        const signed = value => (value > 0 ? '+' : '') + value;
        const scoreChange = selectedComparison.scoreDelta === null ? text('不可比较（至少一点无评分）', 'unavailable (at least one point is unrated)')
          : signed(selectedComparison.scoreDelta) + text(' 分', ' points');
        const baselineCoverage = selectedComparison.baselineCoverage === null ? text('未知', 'unknown') : selectedComparison.baselineCoverage.toFixed(1) + '%';
        const laterCoverage = selectedComparison.laterCoverage === null ? text('未知', 'unknown') : selectedComparison.laterCoverage.toFixed(1) + '%';
        const coverageChange = selectedComparison.coverageDelta === null ? text('不可比较（总来源数为零）', 'unavailable (zero sources in a sample)')
          : signed(Math.round(selectedComparison.coverageDelta * 10) / 10) + text(' 个百分点', ' pp');
        const elapsedText = selectedComparison.elapsedMs < DAY
          ? Math.max(1, Math.round(selectedComparison.elapsedMs / 60000)) + text(' 分钟', ' minutes')
          : Math.round(selectedComparison.elapsedMs / DAY * 10) / 10 + text(' 天', ' days');
        comparison.textContent = text(
          `平均评分变化 ${scoreChange}；覆盖率 ${baselineCoverage} → ${laterCoverage}（${coverageChange}）；已评分来源变化 ${signed(selectedComparison.ratedDelta)}，来源总数变化 ${signed(selectedComparison.totalDelta)}；间隔 ${elapsedText}。`,
          `Average score change ${scoreChange}; coverage ${baselineCoverage} → ${laterCoverage} (${coverageChange}); rated sources ${signed(selectedComparison.ratedDelta)}, total sources ${signed(selectedComparison.totalDelta)}; ${elapsedText} apart.`);
      }
    }
    function drawSamples() {
      chart.replaceChildren();
      if (trendIssue) {
        const message = trendIssue === 'damaged'
          ? text('存档无法验证；为保护原内容，趋势只读且不接受新采样。', 'The archive could not be validated. The trend is read-only and no samples can be added to protect the original data.')
          : trendIssue === 'unavailable' ? text('本机存储当前不可用，无法读取或保存采样。', 'Local storage is unavailable; samples cannot be read or saved.')
            : text('当前账号不可用，未读取其他账号趋势。', 'The current account is unavailable; no other account trend was read.');
        chart.appendChild(create('p', message));
      } else if (!trendSamples.length) {
        chart.appendChild(create('p', text('尚无本机手动采样记录。记录第一个点作为基线；系统不会倒推或补造过去数据。', 'No manual local samples yet. Record the first point as a baseline; past data is never backfilled or invented.')));
      } else if (trendSamples.length === 1) {
        chart.appendChild(create('p', text('当前只有一个真实采样点，作为基线；之后再次记录才可比较变化。', 'There is one real sample, shown as a baseline. Record again later to compare change.')));
      }
      trendSamples.forEach((sample, index) => {
        const previous = trendSamples[index - 1];
        const delta = previous && sample.score !== null && previous.score !== null ? sample.score - previous.score : null;
        const value = sample.score === null ? text('无评分', 'unrated') : sample.score + text(' 分', ' points');
        const button = create('button', formatTime(sample.at) + ' · ' + value, 'panel-sub-health-trend-sample'); button.type = 'button';
        button.setAttribute('data-sample-index', String(index)); button.setAttribute('aria-pressed', 'false');
        const change = delta === null ? '' : text(`，较前次 ${delta > 0 ? '+' : ''}${delta} 分`, `, ${delta > 0 ? '+' : ''}${delta} points from previous`);
        button.setAttribute('aria-label', formatTime(sample.at) + ' · ' + value + change);
        button.addEventListener('click', () => {
          chart.querySelectorAll?.('[aria-pressed="true"]')?.forEach(item => item.setAttribute('aria-pressed', 'false'));
          button.setAttribute('aria-pressed', 'true');
          const comparison = previous && delta !== null
            ? text(`较前次 ${delta > 0 ? '+' : ''}${delta} 分。`, `${delta > 0 ? '+' : ''}${delta} points from the previous sample.`)
            : previous ? text('与前次不可比较：至少一个采样点缺少有效评分。', 'Not comparable with the previous sample: at least one point has no valid score.')
              : text('这是基线采样，没有更早记录可比较。', 'This is the baseline sample; there is no earlier point to compare.');
          detail.textContent = text(`${formatTime(sample.at)} · 平均 ${value} · 已评分 ${sample.rated}/${sample.total} 个来源。${comparison}`, `${formatTime(sample.at)} · Average ${value} · ${sample.rated}/${sample.total} sources rated. ${comparison}`);
        });
        chart.appendChild(button);
      });
      if (!trendSamples.length) detail.textContent = trendIssue
        ? text('没有可展示的有效本机趋势点。', 'No valid local trend points are available.')
        : text('选择“记录当前证据点”保存一个本机基线。', 'Choose “Record current evidence sample” to save a local baseline.');
      capture.disabled = !canCapture();
      baselineSelect.replaceChildren(); laterSelect.replaceChildren();
      trendSamples.forEach((sample, index) => {
        const optionText = formatTime(sample.at) + ' · ' + (sample.score === null ? text('无评分', 'unrated') : sample.score + text(' 分', ' points'));
        const baselineOption = create('option', optionText); baselineOption.value = String(index); baselineSelect.appendChild(baselineOption);
        const laterOption = create('option', optionText); laterOption.value = String(index); laterSelect.appendChild(laterOption);
      });
      const canCompare = !trendIssue && trendSamples.length > 1;
      baselineSelect.disabled = !canCompare; laterSelect.disabled = !canCompare;
      if (trendSamples.length) {
        baselineSelect.value = '0';
        laterSelect.value = String(trendSamples.length - 1);
      }
      renderComparison();
      const canExport = !trendIssue && trendSamples.length > 0;
      exportCsv.disabled = !canExport; exportJson.disabled = !canExport;
      retentionSelect.value = String(trendRetentionLimit);
      clearRetentionPreview();
    }
    capture.addEventListener('click', () => {
      const result = saveTrendSample(dependencies.getSubs?.(), Date.now());
      const messages = {
        owner: text('当前账号不可用；未保存采样。', 'Current account is unavailable; no sample was saved.'),
        unavailable: text('本机存储不可用；未保存采样。', 'Local storage is unavailable; no sample was saved.'),
        damaged: text('本机趋势存档损坏或超限，已保留原内容并禁用写入。', 'The local trend archive is damaged or over its limit. It was preserved and writes are disabled.'),
        conflict: text('本机趋势存档已在其他标签页更改；已载入新版本，本次未覆盖。请再次确认后记录。', 'The local trend archive changed in another tab. The latest version is loaded and was not overwritten; review it before recording again.'),
        clock: text('采样时钟没有晚于上一个记录；请稍后重试。', 'The sample clock is not later than the previous record; try again later.'),
        size: text('本机存档已达到安全容量；未覆盖旧记录。', 'The local archive reached its safety limit; older records were not overwritten.'),
      };
      feedback.textContent = result.ok
        ? result.removed
          ? text(`已保存本机采样点（${formatTime(result.sample.at)}），按策略移除 ${result.removed} 个最早点。`, `Saved local sample (${formatTime(result.sample.at)}); the policy removed ${result.removed} oldest samples.`)
          : text('已保存本机采样点（', 'Saved local sample (') + formatTime(result.sample.at) + text('）。不代表连续监控。', '). This is not continuous monitoring.')
        : messages[result.reason] || text('未能保存采样。', 'The sample could not be saved.');
      drawSamples();
      capture.focus?.({ preventScroll: true });
    });
    const refreshComparison = () => {
      if (baselineSelect.disabled || laterSelect.disabled) return;
      renderComparison();
    };
    baselineSelect.addEventListener('change', refreshComparison);
    laterSelect.addEventListener('change', refreshComparison);
    function exportSamples(format) {
      const result = downloadTrendExport(format);
      const messages = {
        owner: text('账号或授权状态已变化；未导出。', 'Account or authorization changed; nothing was exported.'),
        unavailable: text('本机存储不可用；未导出。', 'Local storage is unavailable; nothing was exported.'),
        damaged: text('存档无法验证，已保留原内容；未导出。', 'The archive could not be validated and was preserved; nothing was exported.'),
        conflict: text('其他标签页更新了本机存档；已载入新内容，请检查后重新导出。', 'Another tab changed the local archive. The latest data is loaded; review it before exporting again.'),
        empty: text('没有可导出的采样。', 'There are no samples to export.'),
        download: text('浏览器未能创建下载；本机记录未改变。', 'The browser could not create the download; local records were unchanged.'),
      };
      feedback.textContent = result.ok ? text('已开始下载匿名本机汇总；未包含账号或来源明细。', 'Download started with an anonymous local summary; no account or source details are included.')
        : messages[result.reason] || text('未能导出本机汇总。', 'The local summary could not be exported.');
      if (result.reason === 'conflict') drawSamples();
    }
    exportCsv.addEventListener('click', () => exportSamples('csv'));
    exportJson.addEventListener('click', () => exportSamples('json'));
    drawSamples();
    section.appendChild(chart); section.appendChild(detail); section.appendChild(capture); section.appendChild(feedback);
    section.appendChild(compareSection); exportSection.appendChild(exportCsv); exportSection.appendChild(exportJson); section.appendChild(exportSection); section.appendChild(retention);
    const anomalies = subscriptions.filter(item => item?.last_attempt && item?.last_sync && timestamp(item.last_attempt, Date.now()) > timestamp(item.last_sync, Date.now()));
    if (anomalies.length) {
      const drill = create('details', undefined, 'panel-sub-health-anomalies'); const summary = create('summary', text('异常下钻（' + anomalies.length + '）', 'Drill into anomalies (' + anomalies.length + ')')); drill.appendChild(summary);
      const list = create('ul'); anomalies.slice(0, 20).forEach((item, index) => list.appendChild(create('li', text('来源 ' + (index + 1) + '：有较新尝试但同步结果未知。', 'Source ' + (index + 1) + ': newer attempt has no known sync result.')))); drill.appendChild(list); section.appendChild(drill);
    }
    parent.appendChild(section);
  }
  function renderScoreDrilldown(sources, cards) {
    const section = create('section', undefined, 'panel-sub-health-drilldown');
    const heading = create('h3', text('健康下钻筛选', 'Health drill-down filters'));
    heading.id = 'subHealthDrilldownTitle'; section.setAttribute('aria-labelledby', heading.id); section.appendChild(heading);
    section.appendChild(create('p', text('按证据评分快速聚焦来源；筛选只影响当前视图，不会触发网络请求。', 'Focus sources by evidence score; filtering is local and does not make network requests.')));
    const controls = create('div', undefined, 'panel-sub-health-drilldown-controls');
    const groups = [
      ['all', text('全部', 'All'), () => true],
      ['attention', text('需关注（<80）', 'Attention (<80)'), source => source.score !== null && source.score < 80],
      ['unrated', text('待评估', 'Unrated'), source => source.score === null],
      ['expiring', text('14 天内到期', 'Expiring in 14 days'), source => source.expiryDays !== null && source.expiryDays <= 14],
    ];
    const status = create('p', text('当前显示全部来源。', 'Showing all sources.'), 'panel-sub-health-drilldown-status');
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    groups.forEach(([key, label, predicate], index) => {
      const button = create('button', label, 'btn btn-ghost btn-sm'); button.type = 'button';
      button.setAttribute('aria-pressed', String(index === 0)); if (button.dataset) button.dataset.filter = key;
      button.addEventListener('click', () => {
        controls.querySelectorAll?.('[aria-pressed="true"]')?.forEach(item => item.setAttribute('aria-pressed', 'false'));
        button.setAttribute('aria-pressed', 'true');
        let visible = 0;
        cards.querySelectorAll?.('.panel-sub-health-card')?.forEach((card, cardIndex) => {
          const show = predicate(sources[cardIndex]); card.hidden = !show; if (show) visible++;
        });
        status.textContent = text(`当前显示 ${visible} / ${sources.length} 个来源。`, `Showing ${visible} of ${sources.length} sources.`);
      });
      controls.appendChild(button);
    });
    section.appendChild(controls); section.appendChild(status); return section;
  }
  function update() {
    if (!root || !body) return null;
    if (dependencies.authorized?.() !== true) { clear(); return null; }
    const data = aggregate(dependencies.getSubs?.());
    root.setAttribute('aria-label', text('订阅证据评分', 'Subscription evidence scores'));
    root.hidden = false;
    body.replaceChildren();
    body.appendChild(create('h2', text('订阅证据评分卡', 'Subscription evidence scorecards')));
    body.appendChild(create('p', text('仅评估已加载元数据的完整性与新鲜度，不代表节点技术健康或连通率。同步占 60 分，配额证据占 25 分，节点数量占 15 分；48 小时与 7 天为证据窗口。无有效时间证据时不评分。', 'Scores describe completeness and freshness of loaded metadata, not node technical health or availability. Sync contributes 60 points, quota evidence 25, and node count 15; evidence windows are 48 hours and 7 days. No valid time evidence means unrated.'), 'panel-sub-health-note'));
    body.appendChild(create('p', text('已评分 ', 'Rated ') + data.rated + ' / ' + data.total + text(' · 平均 ', ' · Average ') + (data.average ?? '—')));
    const loadedSubs = dependencies.getSubs?.();
    const subscriptions = Array.isArray(loadedSubs) ? loadedSubs.slice(0, 100) : [];
    const expiring = data.sources.filter(source => source.expiryDays !== null && source.expiryDays <= 14);
    if (expiring.length) {
      const reminders = create('section', undefined, 'panel-sub-health-reminders');
      const reminderTitle = create('h3', text('到期提醒（14 天内）', 'Expiry reminders (within 14 days)')); reminderTitle.id = 'subExpiryReminderTitle';
      reminders.setAttribute('aria-labelledby', reminderTitle.id); reminders.appendChild(reminderTitle);
      const reminderList = create('ul');
      for (const source of expiring) {
        const label = source.expiryDays < 0 ? text('已过期', 'Expired') : source.expiryDays === 0 ? text('今天到期', 'Expires today') : text('剩余 ', 'In ') + source.expiryDays + text(' 天到期', ' days');
        reminderList.appendChild(create('li', text('来源 ', 'Source ') + source.labelIndex + ' · ' + label));
      }
      reminders.appendChild(reminderList); body.appendChild(reminders);
    }
    const batch = create('section', undefined, 'panel-sub-health-batch');
    const batchTitle = create('h3', text('批量编辑来源名称', 'Batch edit source names')); batchTitle.id = 'subBatchEditTitle';
    batch.setAttribute('aria-labelledby', batchTitle.id); batch.appendChild(batchTitle);
    batch.appendChild(create('p', text('选择来源并为名称添加统一前缀；逐项保存，部分失败会明确列出。', 'Select sources and add a shared name prefix; updates save individually and partial failures are reported.')));
    const choices = create('div', undefined, 'panel-sub-health-batch-list');
    subscriptions.forEach((subscription, index) => {
      if (!record(subscription) || typeof subscription.id !== 'string' || !subscription.id) return;
      const label = create('label', undefined, 'panel-sub-health-batch-choice');
      const checkbox = create('input'); checkbox.type = 'checkbox'; checkbox.checked = selectedSources.has(subscription.id);
      checkbox.disabled = batchBusy || typeof dependencies.updateSource !== 'function';
      checkbox.setAttribute('aria-label', text('选择来源：', 'Select source: ') + String(subscription.name || text('未命名来源', 'Unnamed source')));
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedSources.add(subscription.id); else selectedSources.delete(subscription.id);
        apply.disabled = batchBusy || !selectedSources.size || typeof dependencies.updateSource !== 'function';
      });
      label.appendChild(checkbox);
      label.appendChild(create('span', String(subscription.name || text('未命名来源 ', 'Unnamed source '))));
      choices.appendChild(label);
    });
    batch.appendChild(choices);
    const prefixLabel = create('label', text('统一前缀', 'Shared prefix'), 'panel-sub-health-batch-prefix');
    const prefix = create('input'); prefix.type = 'text'; prefix.maxLength = 40; prefix.autocomplete = 'off'; prefix.placeholder = text('例如：工作-', 'e.g. Work - ');
    prefix.setAttribute('aria-label', text('批量名称前缀', 'Batch name prefix'));
    prefix.disabled = batchBusy || typeof dependencies.updateSource !== 'function'; prefixLabel.appendChild(prefix); batch.appendChild(prefixLabel);
    const apply = create('button', text('应用批量名称编辑', 'Apply batch name edit'), 'btn btn-primary'); apply.type = 'button';
    apply.disabled = batchBusy || !selectedSources.size || typeof dependencies.updateSource !== 'function';
    const batchStatus = create('p', batchMessage, 'panel-sub-health-batch-status'); batchStatus.setAttribute('role', 'status'); batchStatus.setAttribute('aria-live', 'polite'); batchStatus.tabIndex = -1;
    apply.addEventListener('click', async () => {
      const owner = dependencies.epoch?.();
      const prefixValue = String(prefix.value || '').slice(0, 40);
      const targets = subscriptions.filter(item => selectedSources.has(item?.id));
      if (!prefixValue.trim() || !targets.length || batchBusy || typeof dependencies.updateSource !== 'function') {
        batchMessage = batchStatus.textContent = text('请输入名称前缀并选择至少一个来源。', 'Enter a prefix and select at least one source.'); return;
      }
      batchBusy = true; apply.disabled = true; batchMessage = batchStatus.textContent = text('正在逐项保存…', 'Saving each source…');
      const results = [];
      for (const item of targets) {
        if (dependencies.authorized?.() !== true || owner !== dependencies.epoch?.()) break;
        try { await dependencies.updateSource(item.id, { name: (prefixValue + String(item.name || '')).slice(0, 120) }); results.push(true); }
        catch { results.push(false); }
      }
      batchBusy = false;
      const saved = results.filter(Boolean).length, failed = results.length - saved;
      batchMessage = batchStatus.textContent = failed
        ? text('已保存 ', 'Saved ') + saved + text(' 项；', ' items; ') + failed + text(' 项失败。失败项保留原值，可重新选择重试。', ' failed. Failed items keep their previous values and can be retried.')
        : text('已逐项保存 ', 'Saved ') + saved + text(' 个来源。', ' sources individually.');
      if (saved) { selectedSources.clear(); dependencies.onBatchUpdated?.(); }
      update();
      body.querySelector?.('.panel-sub-health-batch-status')?.focus?.();
    });
    batch.appendChild(apply); batch.appendChild(batchStatus);
    body.appendChild(batch);
    if (!data.total) body.appendChild(create('p', text('添加订阅并同步后，可查看证据评分。', 'Add and sync subscriptions to view evidence scores.')));
    const cards = create('div', undefined, 'panel-sub-health-cards');
    for (const source of data.sources) {
      const card = create('article', undefined, 'panel-sub-health-card');
      if (card.dataset) card.dataset.expiryDays = source.expiryDays === null ? '' : String(source.expiryDays);
      card.appendChild(create('h3', text('来源 ', 'Source ') + source.labelIndex));
      card.appendChild(create('strong', source.score === null ? text('待评估', 'Unrated') : source.score + ' / 100', 'panel-sub-health-score'));
      if (source.expiryDays !== null) {
        const expiryText = source.expiryDays < 0 ? text('已过期', 'Expired') : source.expiryDays === 0 ? text('今天到期', 'Expires today') : text('剩余 ', 'Expires in ') + source.expiryDays + text(' 天', ' days');
        card.appendChild(create('p', text('流量快照到期：', 'Traffic snapshot expiry: ') + expiryText));
      }
      card.appendChild(create('p', text('已记录节点数：', 'Recorded node count: ') + (source.nodeCount ?? text('未知', 'Unknown'))));
      const details = create('details');
      details.appendChild(create('summary', text('评分依据与扣分', 'Evidence and deductions')));
      const list = create('ul');
      for (const reason of source.deductions) list.appendChild(create('li', text(...reasons[reason.code]) + ' −' + reason.points));
      if (!source.deductions.length) list.appendChild(create('li', text('当前证据完整且在 48 小时内。', 'Current evidence is complete and within 48 hours.')));
      details.appendChild(list);
      if (source.newerAttempt) details.appendChild(create('p', text('有较新的尝试记录，现有字段未提供其结果；不按失败扣分。', 'A newer attempt is recorded; its outcome is unavailable and no failure deduction is applied.')));
      card.appendChild(details); cards.appendChild(card);
    }
    body.appendChild(cards);
    body.appendChild(renderScoreDrilldown(data.sources, cards));
    renderExpiryCalendar(data.sources, body);
    loadTrendArchive();
    renderTrend(subscriptions, body);
    const trend = create('a', text('查看健康趋势', 'View health trends'), 'btn btn-ghost panel-sub-health-trend-link');
    trend.href = '#healthTrendsMount';
    body.appendChild(trend);
    body.appendChild(create('p', text('健康趋势来自节点历史，与来源到期提醒分开展示；本面板不增加趋势请求。', 'Health trends use node history and remain separate from source expiry reminders; this panel adds no trend requests.'), 'panel-sub-health-note'));
    body.appendChild(create('p', text('最多展示 100 个来源，按加载顺序匿名编号；无效或未来时间不作为证据。', 'Up to 100 sources, anonymized in loaded order; invalid or future times are excluded.'), 'panel-sub-health-note'));
    return data;
  }
  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove();
    root = create('section', undefined, 'panel-sub-health');
    root.setAttribute('aria-label', text('订阅证据评分', 'Subscription evidence scores'));
    body = create('div'); root.appendChild(body); parent.appendChild(root); update(); return root;
  }
  window.SubHubPanelSubHealth = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, aggregate, normalizeTrendArchive,
    compareTrendSamples, prepareTrendExport, saveTrendSample, mount, update, clear });
})();
