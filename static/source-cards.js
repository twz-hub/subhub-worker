'use strict';

(() => {
  const DAY = 86400000;
  const MAX_DATE = 8640000000000000;
  const boxes = new Set();
  const cardStates = new WeakMap();
  const layoutStates = new WeakMap();
  const STORAGE_KEY = 'subhub.source-card-layout.v2';
  const TREND_LIMIT = 7;
  const COMPARE_WINDOWS = new Map([[0, '本页全部快照'], [15, '近 15 分钟'], [60, '近 1 小时'], [1440, '近 24 小时']]);
  const COMPARE_LINES = [['实线', 'none'], ['长虚线', '8 4'], ['点线', '2 3'], ['点划线', '7 3 2 3']];
  const TREND_EXPORT_SCHEMA = 'subhub.group-health-trend.v1';
  const TREND_REPORT_SCHEMA = 'subhub.group-health-comparison.v1';
  const TREND_SAMPLING = `从最新快照回看，限本页最近 ${TREND_LIMIT} 次刷新。按刷新顺序对齐，组内去重，成员变化重置。`;
  const TREND_METRIC = '健康率为健康来源数除以已评估来源数，按百分比四舍五入至整数（0–100%）。待评估不计入分母。';
  const SNAPSHOT_FIELDS = ['status', 'healthy_sources', 'assessed_sources', 'unknown_sources', 'health_percent'];
  const TREND_FIELDS = ['group', 'group_type', 'sample_index', 'observed_at_utc', ...SNAPSHOT_FIELDS];
  const TREND_COLUMNS = [...TREND_FIELDS, 'window', 'sampling', 'metric'];
  const TREND_FILE_LIMIT = 64 * 1024;
  const REPORT_TEMPLATE_SCHEMA = 'subhub.group-health-comparison-template.v1';
  const REPORT_TEMPLATE_SHARE_SCHEMA = 'subhub.report-template-share.v1';
  const REPORT_TEMPLATE_SHARE_PREFIX = 'subhub-report-template.v1:';
  const REPORT_TEMPLATE_SHARE_LIMIT = 2048;
  const REPORT_TEMPLATE_LIBRARY_SCHEMA = 'subhub.report-template-library.v1';
  const REPORT_TEMPLATE_LIBRARY_LIMIT = 12;
  const REPORT_TEMPLATE_LIBRARY_SIZE = 4096;
  const REPORT_TEMPLATE_BACKUP_SCHEMA = 'subhub.report-template-library-backup.v1';
  const REPORT_TEMPLATE_BACKUP_SIZE = 8192;
  const REPORT_TEMPLATE_BACKUP_CONFLICT_PRESETS_SCHEMA = 'subhub.report-template-backup-conflict-presets.v1';
  const REPORT_TEMPLATE_BACKUP_CONFLICT_PRESETS_LIMIT = 8;
  const REPORT_TEMPLATE_BACKUP_CONFLICT_PRESETS_SIZE = 16 * 1024;
  const REPORT_TEMPLATE_BACKUP_EXPORT_HISTORY_SCHEMA = 'subhub.report-template-library-export-history.v1';
  const REPORT_TEMPLATE_BACKUP_EXPORT_HISTORY_LIMIT = 12;
  const REPORT_TEMPLATE_BACKUP_EXPORT_HISTORY_SIZE = 4096;
  const REPORT_SHARE_REGISTRY_SCHEMA = 'subhub.report-share-registry.v1';
  const REPORT_SHARE_REGISTRY_LIMIT = 12;
  const REPORT_SHARE_REGISTRY_SIZE = 32 * 1024;
  const REPORT_SHARE_AGE_NOTICE_DAYS = 30;
  const REPORT_COMPARISON_HISTORY_SCHEMA = 'subhub.group-health-comparison-history.v1';
  const REPORT_COMPARISON_HISTORY_LIMIT = 8;
  const REPORT_COMPARISON_HISTORY_SIZE = 24 * 1024;
  const REPORT_COMPARISON_HISTORY_ARCHIVE_SCHEMA = 'subhub.group-health-comparison-history-archive.v1';
  const REPORT_COMPARISON_HISTORY_ARCHIVE_SIZE = 64 * 1024;
  const REPORT_HISTORY_REVIEW_FAVORITES_SCHEMA = 'subhub.group-health-history-review-favorites.v1';
  const REPORT_HISTORY_REVIEW_FAVORITES_LIMIT = 12;
  const REPORT_HISTORY_REVIEW_FAVORITES_SIZE = 12 * 1024;
  const REPORT_HISTORY_REVIEW_FAVORITES_SHARE_SCHEMA = 'subhub.group-health-history-review-favorites-share.v1';
  const REPORT_HISTORY_REVIEW_FAVORITES_SHARE_SIZE = 16 * 1024;
  const REPORT_COMPARISON_HISTORY_DIFF_SCHEMA = 'subhub.group-health-comparison-history-diff.v1';
  const HEALTH_TREND_ANOMALY_TEMPLATES_SCHEMA = 'subhub.group-health-history-anomaly-templates.v1';
  const HEALTH_TREND_ANOMALY_TEMPLATES_LIMIT = 8;
  const HEALTH_TREND_ANOMALY_TEMPLATES_SIZE = 4096;
  const HEALTH_TREND_ANOMALY_TEMPLATE_TRANSFER_SCHEMA = 'subhub.group-health-history-anomaly-template-transfer.v1';
  const HEALTH_TREND_ANOMALY_TEMPLATE_TRANSFER_SIZE = 16 * 1024;
  const HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_SCHEMA = 'subhub.group-health-history-anomaly-template-versions.v1';
  const HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_LIMIT = 32;
  const HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_SIZE = 16 * 1024;
  const HEALTH_TREND_ANOMALY_SETTINGS_SCHEMA = 'subhub.group-health-history-anomaly-settings.v1';
  const HEALTH_TREND_ANOMALY_DEFAULTS = Object.freeze({ minimumSamples: 5, minimumDeviation: 5,
    modifiedMadScore: 3.5, iqrMultiplier: 1.5 });
  const HEALTH_TREND_ANOMALY_BUILTINS = Object.freeze([
    Object.freeze({ id: 'builtin:balanced', name: '平衡', settings: HEALTH_TREND_ANOMALY_DEFAULTS }),
    Object.freeze({ id: 'builtin:sensitive', name: '敏感', settings: Object.freeze({ minimumSamples: 3,
      minimumDeviation: 3, modifiedMadScore: 3, iqrMultiplier: 1.2 }) }),
    Object.freeze({ id: 'builtin:conservative', name: '保守', settings: Object.freeze({ minimumSamples: 8,
      minimumDeviation: 8, modifiedMadScore: 4, iqrMultiplier: 2 }) }),
  ]);
  const REPORT_HISTORY_TREND_PRESET_SCHEMA = 'subhub.group-health-history-trend-presets.v1';
  const REPORT_HISTORY_TREND_PRESET_LIMIT = 8;
  const REPORT_HISTORY_TREND_PRESET_SIZE = 8192;
  const REPORT_HISTORY_TREND_SHARE_SCHEMA = 'subhub.group-health-history-trend-share.v1';
  const REPORT_HISTORY_TREND_SHARE_PREFIX = 'subhub-health-trend-presets.v1:';
  const REPORT_HISTORY_TREND_SHARE_LIMIT = 12288;
  const HEALTH_SNAPSHOT_SCHEMA = 'subhub.group-health-snapshot.v1';
  const HEALTH_SNAPSHOT_PREFIX = 'subhub-health-snapshot.v1:';
  const HEALTH_SNAPSHOT_LIMIT = 48 * 1024;
  const REPORT_FILTER_PRESET_SCHEMA = 'subhub.report-filter-presets.v1';
  const REPORT_FILTER_PRESET_LIMIT = 8;
  const REPORT_FILTER_PRESET_SIZE = 4096;
  const REPORT_FILTER_USAGE_SCHEMA = 'subhub.report-filter-preset-usage.v1';
  const REPORT_FILTER_USAGE_LIMIT = REPORT_FILTER_PRESET_LIMIT;
  const REPORT_FILTER_FAVORITES_SCHEMA = 'subhub.report-filter-preset-favorites.v1';
  const REPORT_FILTER_FAVORITES_LIMIT = REPORT_FILTER_PRESET_LIMIT;
  const REPORT_FILTER_ANALYTICS_SCHEMA = 'subhub.report-filter-preset-analytics.v1';
  const UNDO_REMINDER_ACTIVITY_SCHEMA = 'subhub.report-template-undo-reminder-activity.v1';
  const UNDO_REMINDER_ACTIVITY_LIMIT = 30;
  const REPORT_FILTER_PRESET_TRANSFER_SCHEMA = 'subhub.report-filter-presets-transfer.v1';
  const REPORT_FILTER_PRESET_TRANSFER_SIZE = 8192;
  const FILTER_SHARE_PREFIX = 'subhub-filter-preset.v1:';
  const FILTER_SHARE_LIMIT = 2048;
  const FILTER_BUNDLE_SHARE_PREFIX = 'subhub-filter-preset-bundle.v1:';
  const FILTER_BUNDLE_SHARE_LIMIT = 32768;
  const FILTER_COMPARISON_SCHEMA = 'subhub.filter-preset-comparison.v1';
  const TREND_STATISTICS_SCHEMA = 'subhub.group-health-trend-statistics.v4';
  const BULK_HISTORY_SCHEMA = 'subhub.report-template-bulk-history.v1';
  const BULK_HISTORY_LIMIT = 10;
  const BULK_HISTORY_SIZE = 24 * 1024;
  const UNDO_STATS_SCHEMA = 'subhub.report-template-undo-stats.v1';
  const UNDO_EXPORT_HISTORY_SCHEMA = 'subhub.report-template-undo-export-history.v3';
  const UNDO_EXPORT_TREND_SCHEMA = 'subhub.report-template-undo-export-trend.v3';
  const UNDO_EXPORT_COMPARISON_SCHEMA = 'subhub.report-template-undo-export-comparison.v1';
  const UNDO_EXPORT_SAVED_COMPARISONS_SCHEMA = 'subhub.report-template-undo-export-saved-comparisons.v1';
  const UNDO_EXPORT_SAVED_COMPARISONS_LIMIT = 8;
  const UNDO_EXPORT_SAVED_COMPARISONS_SIZE = 24 * 1024;
  const UNDO_REMINDER_SCHEMA = 'subhub.report-template-undo-reminders.v1';
  const UNDO_REMINDER_SEGMENTS_SCHEMA = 'subhub.undo-reminder-threshold-segments.v1';
  const UNDO_REMINDER_SHARE_PREFIX = 'subhub-undo-reminder.v1:';
  const UNDO_EXPORT_HISTORY_LIMIT = 10;
  const REPORT_DELTAS = ['healthy_sources', 'assessed_sources', 'unknown_sources', 'health_percentage_points'];
  const REPORT_RATES = ['status', 'health_percent'];
  const REPORT_TEMPLATES = new Map([
    ['full', { label: '完整报告', scope: '全部文件分组', fields: SNAPSHOT_FIELDS, differences: REPORT_DELTAS }],
    ['summary', { label: '精简摘要', scope: '全部文件分组，省略来源数量和数量差', fields: REPORT_RATES, differences: ['health_percentage_points'] }],
    ['risk', { label: '仅风险', scope: '已匹配且勾选的组中，本页有非健康或待评估来源，或任一侧缺测、无已评估数据', fields: SNAPSHOT_FIELDS, differences: REPORT_DELTAS }],
    ['changes', { label: '仅差异', scope: '至少一项来源数量或健康率差值非零', fields: REPORT_RATES, differences: REPORT_DELTAS }],
  ]);
  let groupSequence = 0;
  let active = null;
  let menu = null;
  let longPress = null;
  let listenersReady = false;

  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const create = tag => document.createElement(tag);

  function utf8ByteLength(value) {
    let bytes = 0;
    for (const character of String(value)) {
      const codePoint = character.codePointAt(0);
      bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    }
    return bytes;
  }

  function normalizeHealthAnomalySettings(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).sort().join(',') !== 'iqrMultiplier,minimumDeviation,minimumSamples,modifiedMadScore') return null;
    const { minimumSamples, minimumDeviation, modifiedMadScore, iqrMultiplier } = value;
    const oneDecimal = number => Number.isFinite(number) && Number.isInteger(number * 10);
    if (!Number.isInteger(minimumSamples) || minimumSamples < 3 || minimumSamples > 32 ||
        !oneDecimal(minimumDeviation) || minimumDeviation < 0.1 || minimumDeviation > 100 ||
        !oneDecimal(modifiedMadScore) || modifiedMadScore < 1 || modifiedMadScore > 10 ||
        !oneDecimal(iqrMultiplier) || iqrMultiplier < 0.5 || iqrMultiplier > 3) return null;
    return Object.freeze({ minimumSamples, minimumDeviation, modifiedMadScore, iqrMultiplier });
  }

  function safeId(value) {
    if (value === null || value === undefined) return '';
    const text = String(value).trim();
    return text.length > 160 ? text.slice(0, 160) : text;
  }

  function safeGroupName(value) {
    if (typeof value !== 'string') return '';
    return value.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 40);
  }

  function autoGroupKey(name) { return 'auto:' + name; }
  function customGroupKey(name) { return 'custom:' + name; }

  function sourceGroup(source, now = Date.now()) {
    const candidate = source?.group ?? source?.folder ?? source?.category ?? (Array.isArray(source?.tags) ? source.tags[0] : '');
    const text = safeId(candidate).replace(/[\u0000-\u001f\u007f]/g, '').trim();
    return text || healthInfo(source, now).label;
  }

  function userKey(user) {
    const value = safeId(user);
    if (!value) return 'default';
    let hash = 2166136261;
    for (let index = 0; index < value.length; index++) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function storageKey(user) {
    return `${STORAGE_KEY}.${userKey(user)}`;
  }

  function readLayout(user) {
    const fallback = { order: [], grouped: false, groups: [], assignments: Object.create(null), collapsed: [], references: new Map() };
    try {
      const storage = globalThis.localStorage;
      const parsed = storage?.getItem?.(storageKey(user));
      if (!parsed) return fallback;
      const value = JSON.parse(parsed);
      if (!value || typeof value !== 'object') return fallback;
      const order = Array.isArray(value.order) ? [...new Set(value.order.map(safeId).filter(Boolean))].slice(0, 500) : [];
      const groups = Array.isArray(value.groups)
        ? [...new Map(value.groups.slice(0, 20).map(safeGroupName).filter(Boolean).map(name => [name.toLocaleLowerCase(), name])).values()]
        : [];
      const validGroups = new Set(groups);
      const assignments = Object.create(null);
      if (value.assignments && typeof value.assignments === 'object' && !Array.isArray(value.assignments)) {
        for (const [id, group] of Object.entries(value.assignments).slice(0, 500)) {
          const sourceId = safeId(id), groupName = safeGroupName(group);
          if (sourceId && validGroups.has(groupName)) assignments[sourceId] = groupName;
        }
      }
      const collapsed = Array.isArray(value.collapsed)
        ? [...new Set(value.collapsed.filter(key => typeof key === 'string' && /^(?:auto|custom):.{1,160}$/.test(key)))].slice(0, 60)
        : [];
      const references = new Map();
      for (const name of groups) {
        const members = value.references?.[name];
        if (!Array.isArray(members)) continue;
        const ids = new Set(members.slice(0, 500).filter(id => typeof id === 'string').map(safeId));
        references.set(name, [...ids].filter(id => id && assignments[id] !== name));
      }
      return { order, grouped: value.grouped === true, groups, assignments, collapsed, references };
    } catch { return fallback; }
  }

  function normalizeLayout(layout) {
    if (!layout || typeof layout !== 'object') layout = {};
    if (!Array.isArray(layout.order)) layout.order = [];
    if (!Array.isArray(layout.groups)) layout.groups = [];
    if (!layout.assignments || typeof layout.assignments !== 'object' || Array.isArray(layout.assignments)) layout.assignments = Object.create(null);
    if (!Array.isArray(layout.collapsed)) layout.collapsed = [];
    if (!layout.references) layout.references = new Map();
    if (!layout.selected) layout.selected = new Set();
    return layout;
  }

  function writeLayout(layout) {
    try {
      normalizeLayout(layout);
      const groups = [...new Set(layout.groups.map(safeGroupName).filter(Boolean))].slice(0, 20);
      if (!globalThis.localStorage?.setItem) return false;
      globalThis.localStorage.setItem(storageKey(layout.user), JSON.stringify({
        order: [...new Set((layout.order || []).map(safeId).filter(Boolean))].slice(0, 500),
        grouped: layout.grouped === true,
        groups,
        references: Object.fromEntries(layout.references),
        assignments: Object.fromEntries(Object.entries(layout.assignments || {}).slice(0, 500)
          .filter(([id, group]) => safeId(id) && groups.includes(safeGroupName(group))).map(([id, group]) => [safeId(id), safeGroupName(group)])),
        collapsed: [...new Set((layout.collapsed || []).filter(key => /^(?:auto|custom):.{1,160}$/.test(key)))].slice(0, 60),
      }));
      return true;
    } catch { return false; }
  }

  function layoutFor(box, user) {
    let layout = layoutStates.get(box);
    if (!layout || arguments.length > 1 && layout.userKey !== userKey(user)) {
      layout = readLayout(user);
      layout.user = user;
      layout.userKey = userKey(user);
      layoutStates.set(box, layout);
    }
    return normalizeLayout(layout);
  }

  function ensureOrder(layout, list) {
    const ids = list.map(source => safeId(source?.id)).filter(Boolean);
    const known = new Set(ids);
    for (const id of layout.selected) if (!known.has(id)) layout.selected.delete(id);
    for (const id of Object.keys(layout.assignments)) if (!known.has(id)) delete layout.assignments[id];
    for (const [name, members] of layout.references) layout.references.set(name, members.filter(id => known.has(id)));
    layout.order = layout.order.filter(id => known.has(id));
    for (const id of ids) if (!layout.order.includes(id)) layout.order.push(id);
  }

  function orderedCards(box, layout) {
    const cards = [...box.querySelectorAll('.sub-source')];
    const rank = new Map(layout.order.map((id, index) => [id, index]));
    return cards.map((card, index) => ({ card, index })).sort((a, b) => {
      const delta = (rank.get(safeId(a.card.dataset?.id)) ?? Number.MAX_SAFE_INTEGER) - (rank.get(safeId(b.card.dataset?.id)) ?? Number.MAX_SAFE_INTEGER);
      return delta || a.index - b.index;
    }).map(item => item.card);
  }

  function assignedGroup(layout, source, now) {
    const custom = layout.assignments[safeId(source?.id)];
    if (custom && layout.groups.includes(custom)) return { key: customGroupKey(custom), name: custom, custom: true };
    const name = sourceGroup(source, now);
    return { key: autoGroupKey(name), name, custom: false };
  }

  function groupStatistics(layout, byId) {
    const groups = new Map();
    function groupFor({ key, name, custom }) {
      if (!groups.has(key)) groups.set(key, {
        key, name, custom, members: new Set(), references: 0,
        healthy: 0, attention: 0, expired: 0, stale: 0, unknown: 0,
        nodes: 0, nodeSources: 0, quotas: 0, used: 0, total: 0, remaining: 0, over: 0,
      });
      return groups.get(key);
    }
    const evidence = new Map();
    function include(group, id, reference) {
      const source = byId.get(id);
      if (!source || group.members.has(id)) return;
      group.members.add(id);
      if (reference) group.references++;
      if (!evidence.has(id)) evidence.set(id, healthInfo(source, layout.snapshotAt));
      const { state, traffic } = evidence.get(id);
      group[state]++;
      if (integer(source.node_count)) {
        group.nodes += source.node_count;
        group.nodeSources++;
      }
      if (traffic.known) {
        group.quotas++;
        group.used += traffic.used;
        group.total += traffic.total;
        group.remaining += traffic.remaining;
        if (traffic.over) group.over++;
      }
    }
    for (const [id, source] of byId) {
      if (id && source) include(groupFor(assignedGroup(layout, source, layout.snapshotAt)), id, false);
    }
    for (const name of layout.groups) {
      const group = groupFor({ key: customGroupKey(name), name, custom: true });
      for (const id of layout.references.get(name) || []) include(group, id, true);
    }
    return groups;
  }

  function quotaSummary(group) {
    if (!group.quotas) return '配额未知';
    const coverage = `配额已知 ${group.quotas}/${group.members.size}`;
    if (![group.used, group.total, group.remaining].every(integer)) return `${coverage} · 汇总超出安全范围`;
    const over = group.over ? ` · 超额 ${group.over} 个` : '';
    return `${coverage} · 已用 ${formatBytes(group.used)} / ${formatBytes(group.total)} · 剩余 ${formatBytes(group.remaining)}${over}`;
  }

  function sampleGroupTrends(layout, groups) {
    if (!layout.trends) layout.trends = new Map();
    for (const key of layout.trends.keys()) if (!groups.has(key)) layout.trends.delete(key);
    for (const group of groups.values()) {
      const membership = JSON.stringify([...group.members].sort());
      let trend = layout.trends.get(group.key);
      if (!trend || trend.membership !== membership) {
        trend = { membership, points: [], changed: Boolean(trend) };
        layout.trends.set(group.key, trend);
      }
      if (trend.version === layout.snapshotVersion) continue;
      const assessed = group.members.size - group.unknown;
      trend.points.push({
        at: layout.snapshotAt, version: layout.snapshotVersion, healthy: group.healthy, assessed, unknown: group.unknown,
        percent: assessed ? Math.round(group.healthy / assessed * 100) : null,
      });
      trend.points = trend.points.slice(-TREND_LIMIT);
      trend.version = layout.snapshotVersion;
    }
  }

  function renderGroupTrend(group, trend) {
    const figure = create('figure');
    figure.className = 'source-card-group-trend';
    figure.dataset.sourceCardTrend = group.key;
    figure.dataset.sourceCardTrendSamples = String(trend.points.length);
    const caption = create('figcaption');
    const current = trend.points.at(-1);
    caption.textContent = current.percent === null
      ? '健康趋势 · 暂无已评估来源'
      : `健康趋势 · 当前 ${current.percent}%（${current.healthy}/${current.assessed} 已评估，待评估 ${current.unknown}）`;
    figure.appendChild(caption);
    const note = create('span');
    note.className = 'source-card-trend-note';
    if (!group.members.size) {
      note.textContent = '分组为空，添加来源后开始记录。';
      figure.appendChild(note);
      return figure;
    }
    const first = trend.points[0];
    const difference = first.percent === null || current.percent === null ? null : current.percent - first.percent;
    const change = difference === null ? '未知点不连线'
      : difference === 0 ? '较首点持平' : `较首点${difference > 0 ? '上升' : '下降'} ${Math.abs(difference)} 个百分点`;
    note.textContent = trend.points.length === 1
      ? `${trend.changed ? '分组成员改变，已重置趋势。' : ''}本页 1 次快照，刷新来源后可比较。`
      : `本页最近 ${trend.points.length} 次快照 · ${change}`;
    const description = trend.points.map((point, index) => {
      return `第 ${index + 1} 点 ${trendTime(point.at)}：${point.percent === null ? '待评估' : `健康 ${point.percent}%（${point.healthy}/${point.assessed}）`}，待评估 ${point.unknown}`;
    }).join('；');
    const svg = trendPlot(`${group.name}组健康趋势，纵轴 0 至 100%，横轴为刷新顺序，时间间隔不等。${description}`);
    plotSeries(svg, trend.points);
    figure.append(svg, note);
    return figure;
  }

  function trendTime(timestamp) {
    return integer(timestamp) && timestamp <= MAX_DATE
      ? `${new Date(timestamp).toISOString().slice(5, 16).replace('T', ' ')} UTC` : '时间未知';
  }

  function trendPlot(description) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 224 64');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', description);
    const axis = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    axis.setAttribute('d', 'M 8 8 H 216 M 8 56 H 216');
    axis.setAttribute('class', 'source-card-trend-axis');
    svg.appendChild(axis);
    return svg;
  }

  function plotSeries(svg, points, dash) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('class', 'source-card-trend-line');
    if (dash) path.setAttribute('stroke-dasharray', dash);
    const commands = [];
    let connected = false;
    for (const [index, point] of points.entries()) {
      if (!point || point.percent === null) { connected = false; continue; }
      const horizontal = points.length === 1 ? 112 : 8 + index * 208 / (points.length - 1);
      const vertical = 56 - point.percent * 0.48;
      commands.push(`${connected ? 'L' : 'M'} ${horizontal.toFixed(1)} ${vertical.toFixed(1)}`);
      connected = true;
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('cx', horizontal.toFixed(1));
      dot.setAttribute('cy', vertical.toFixed(1));
      dot.setAttribute('r', '3');
      dot.setAttribute('class', 'source-card-trend-point');
      svg.appendChild(dot);
    }
    path.setAttribute('d', commands.join(' '));
    svg.appendChild(path);
  }

  function classifyHealthTrendAnomalies(rows, configuredSettings = HEALTH_TREND_ANOMALY_DEFAULTS) {
    const settings = normalizeHealthAnomalySettings(configuredSettings) || HEALTH_TREND_ANOMALY_DEFAULTS;
    const measured = [];
    const observedTimes = new Set();
    for (const row of rows) {
      row.anomaly = false;
      row.anomaly_delta_percentage_points = null;
      row.anomaly_explanation = null;
      const time = Date.parse(row.observed_at_utc || '');
      if (!Number.isFinite(row.metric_value) || !Number.isFinite(time) || observedTimes.has(time)) continue;
      observedTimes.add(time);
      measured.push(row);
    }
    const values = measured.map(row => row.metric_value).sort((left, right) => left - right);
    const median = list => {
      if (!list.length) return null;
      const middle = Math.floor(list.length / 2);
      return list.length % 2 ? list[middle] : (list[middle - 1] + list[middle]) / 2;
    };
    const quantile = fraction => {
      if (!values.length) return null;
      const position = (values.length - 1) * fraction;
      const lower = Math.floor(position);
      const upper = Math.ceil(position);
      return values[lower] + (values[upper] - values[lower]) * (position - lower);
    };
    const middle = median(values);
    const mad = middle === null ? null : median(values.map(value => Math.abs(value - middle)).sort((left, right) => left - right));
    const firstQuartile = quantile(0.25);
    const thirdQuartile = quantile(0.75);
    const iqr = firstQuartile === null ? null : thirdQuartile - firstQuartile;
    const lowerFence = iqr === null ? null : firstQuartile - settings.iqrMultiplier * iqr;
    const upperFence = iqr === null ? null : thirdQuartile + settings.iqrMultiplier * iqr;
    const enoughSamples = measured.length >= settings.minimumSamples;
    const method = !enoughSamples ? 'insufficient' : mad > 0 ? 'modified_mad' : iqr > 0 ? 'iqr_fence' : 'flat_baseline';
    const anomalies = [];
    const formatValue = value => Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
    if (enoughSamples) {
      for (const row of measured) {
        const delta = row.metric_value - middle;
        const distance = Math.abs(delta);
        const modifiedMadScore = mad > 0 ? 0.6745 * distance / mad : null;
        const outlier = method === 'modified_mad'
          ? distance >= settings.minimumDeviation && modifiedMadScore >= settings.modifiedMadScore
          : method === 'iqr_fence'
            ? row.metric_value < lowerFence || row.metric_value > upperFence
            : method === 'flat_baseline' && distance >= settings.minimumDeviation;
        if (!outlier) continue;
        row.anomaly = true;
        row.anomaly_delta_percentage_points = delta;
        row.anomaly_explanation = method === 'modified_mad'
          ? `判定：距中位数 ${formatValue(distance)} 个百分点（需至少 ${formatValue(settings.minimumDeviation)}），修正 MAD 分数 ${formatValue(modifiedMadScore)}（需至少 ${formatValue(settings.modifiedMadScore)}）；中位数 ${formatValue(middle)}%，MAD ${formatValue(mad)}。`
          : method === 'iqr_fence'
            ? `判定：${formatValue(row.metric_value)}% 超出 IQR 栅栏 ${formatValue(lowerFence)}%–${formatValue(upperFence)}%（Q1 ${formatValue(firstQuartile)}%、Q3 ${formatValue(thirdQuartile)}%、IQR ${formatValue(iqr)}，乘数 ${formatValue(settings.iqrMultiplier)}）。`
            : `判定：${formatValue(distance)} 个百分点超出平坦中位数基线 ${formatValue(middle)}% 至少 ${formatValue(settings.minimumDeviation)} 个百分点的规则。`;
        anomalies.push(row);
      }
    }
    const definition = method === 'modified_mad' ? `修正 MAD 分数至少 ${formatValue(settings.modifiedMadScore)} 且偏离中位数至少 ${formatValue(settings.minimumDeviation)} 个百分点`
      : method === 'iqr_fence' ? `低于 ${formatValue(lowerFence)}% 或高于 ${formatValue(upperFence)}%（Q1/Q3 的 ${formatValue(settings.iqrMultiplier)} 倍 IQR 栅栏）`
        : method === 'flat_baseline' ? `平坦基线偏离至少 ${formatValue(settings.minimumDeviation)} 个百分点`
          : `至少需要 ${settings.minimumSamples} 个不同 UTC 时刻的有效指标样本`;
    return { count: anomalies.length, sample_count: measured.length, median: middle, mad, iqr,
      lower_fence: lowerFence, upper_fence: upperFence, minimum_deviation_percentage_points: settings.minimumDeviation,
      modified_mad_score_threshold: settings.modifiedMadScore, minimum_sample_threshold: settings.minimumSamples,
      iqr_multiplier: settings.iqrMultiplier, method, definition, rows: anomalies };
  }

  function healthTrendPlot(rows, metricLabel, anomalySummary = null) {
    const timed = rows.map(row => ({ time: Date.parse(row.observed_at_utc), value: row.metric_value,
      anomaly: row.anomaly, anomaly_delta_percentage_points: row.anomaly_delta_percentage_points,
      anomaly_explanation: row.anomaly_explanation }));
    const validTimes = timed.map(point => point.time).filter(Number.isFinite);
    if (!validTimes.length) return null;
    const first = Math.min(...validTimes);
    const last = Math.max(...validTimes);
    const left = 30;
    const right = 248;
    const top = 10;
    const bottom = 54;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 260 76');
    svg.setAttribute('role', 'img');
    const anomalyDescription = anomalySummary?.count
      ? ` 检出 ${anomalySummary.count} 个统计异常偏离点，采用${anomalySummary.definition}，不是事故告警。`
      : ` ${anomalySummary?.definition || '异常识别样本不足'}，未标记异常点。`;
    svg.setAttribute('aria-label', `${metricLabel}按 UTC 观察时间线性缩放，纵轴 0 至 100%；横轴 ${new Date(first).toISOString()} 至 ${new Date(last).toISOString()}。缺测或无指标的样本处断线。${anomalyDescription}`);
    const grid = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    grid.setAttribute('class', 'source-card-trend-axis');
    grid.setAttribute('d', `M ${left} ${top} H ${right} M ${left} ${(top + bottom) / 2} H ${right} M ${left} ${bottom} H ${right}`);
    svg.appendChild(grid);
    for (const [label, vertical] of [['100', top + 3], ['50', (top + bottom) / 2 + 3], ['0', bottom + 3]]) {
      const tick = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      tick.setAttribute('class', 'source-card-trend-label');
      tick.setAttribute('x', '0');
      tick.setAttribute('y', String(vertical));
      tick.textContent = `${label}%`;
      svg.appendChild(tick);
    }
    const labels = first === last ? [[first, left + (right - left) / 2, 'middle']]
      : [[first, left, 'start'], [last, right, 'end']];
    for (const [timestamp, horizontal, anchor] of labels) {
      const tick = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      tick.setAttribute('class', 'source-card-trend-label');
      tick.setAttribute('x', String(horizontal));
      tick.setAttribute('y', '72');
      tick.setAttribute('text-anchor', anchor);
      tick.textContent = new Date(timestamp).toISOString().slice(0, 10);
      svg.appendChild(tick);
    }
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('class', 'source-card-trend-line');
    const commands = [];
    let connected = false;
    for (const point of timed) {
      if (!Number.isFinite(point.time) || !Number.isFinite(point.value)) {
        connected = false;
        continue;
      }
      const horizontal = first === last ? (left + right) / 2 : left + (point.time - first) * (right - left) / (last - first);
      const vertical = bottom - point.value * (bottom - top) / 100;
      commands.push(`${connected ? 'L' : 'M'} ${horizontal.toFixed(1)} ${vertical.toFixed(1)}`);
      connected = true;
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('cx', horizontal.toFixed(1));
      dot.setAttribute('cy', vertical.toFixed(1));
      dot.setAttribute('r', point.anomaly ? '5' : '3');
      dot.setAttribute('class', point.anomaly ? 'source-card-trend-point source-card-trend-anomaly-point' : 'source-card-trend-point');
      dot.setAttribute('aria-label', point.anomaly
        ? `${point.value}%，偏离中位数 ${point.anomaly_delta_percentage_points > 0 ? '+' : ''}${point.anomaly_delta_percentage_points} 个百分点。${point.anomaly_explanation}`
        : `${point.value}%`);
      const pointTitle = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      pointTitle.textContent = point.anomaly
        ? `${point.value}% · 偏离中位数 ${point.anomaly_delta_percentage_points > 0 ? '+' : ''}${point.anomaly_delta_percentage_points} 个百分点 · ${point.anomaly_explanation}`
        : `${point.value}%`;
      dot.appendChild(pointTitle);
      svg.appendChild(dot);
    }
    path.setAttribute('d', commands.join(' '));
    svg.appendChild(path);
    return svg;
  }

  function groupLabel(group) {
    return `${group.name} · ${group.custom ? '自定义' : '自动'}`;
  }

  function compareSeries(layout, selected, minutes) {
    const times = new Map();
    const series = [...selected].map(key => {
      const points = new Map();
      for (const point of layout.trends.get(key).points) {
        const age = layout.snapshotAt - point.at;
        if (minutes && (age < 0 || age > minutes * 60000)) continue;
        times.set(point.version, point.at);
        points.set(point.version, point);
      }
      return { key, points };
    });
    const versions = [...times.keys()].sort((left, right) => left - right);
    return {
      times: versions.map(version => times.get(version)),
      lines: series.map(({ key, points }) => ({ key, samples: versions.map(version => points.get(version)) })),
      minutes,
    };
  }

  function trendExportData({ times, lines, minutes }, groups) {
    const samples = lines.flatMap(({ key, samples }) => {
      const group = groups.get(key);
      return samples.map((point, index) => ({
        group: group.name,
        group_type: group.custom ? '自定义' : '自动',
        sample_index: index + 1,
        observed_at_utc: times[index] <= MAX_DATE ? new Date(times[index]).toISOString() : null,
        status: !point ? '缺测' : point.percent === null ? '待评估' : '已评估',
        healthy_sources: point?.healthy ?? null,
        assessed_sources: point?.assessed ?? null,
        unknown_sources: point?.unknown ?? null,
        health_percent: point?.percent ?? null,
      }));
    });
    return {
      schema: TREND_EXPORT_SCHEMA,
      window: COMPARE_WINDOWS.get(minutes),
      sampling: TREND_SAMPLING,
      metric: TREND_METRIC,
      samples,
    };
  }

  function trendStatisticsData({ times, lines, minutes }, groups) {
    const rows = lines.map(({ key, samples }) => {
      const group = groups.get(key);
      const evaluated = samples.flatMap((point, index) => point && Number.isFinite(point.percent)
        ? [{ index, value: point.percent }] : []);
      const values = evaluated.map(sample => sample.value);
      const ordered = [...values].sort((left, right) => left - right);
      const round = value => Math.round(value * 10) / 10;
      const averageValue = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
      const quantile = fraction => {
        if (!ordered.length) return null;
        const position = (ordered.length - 1) * fraction;
        const lower = Math.floor(position);
        const upper = Math.ceil(position);
        return ordered[lower] + (ordered[upper] - ordered[lower]) * (position - lower);
      };
      const lowerQuartileValue = quantile(0.25);
      const medianValue = quantile(0.5);
      const upperQuartileValue = quantile(0.75);
      const variance = averageValue === null ? null
        : values.reduce((sum, value) => sum + (value - averageValue) ** 2, 0) / values.length;
      const timed = evaluated.flatMap(sample => Number.isFinite(times[sample.index]) && times[sample.index] >= 0 && times[sample.index] <= MAX_DATE
        ? [{ ...sample, day: times[sample.index] / DAY }] : []).sort((left, right) => left.day - right.day || left.index - right.index);
      const meanDay = timed.length ? timed.reduce((sum, sample) => sum + sample.day, 0) / timed.length : null;
      const timedMean = timed.length ? timed.reduce((sum, sample) => sum + sample.value, 0) / timed.length : null;
      const slopeDenominator = meanDay === null ? 0
        : timed.reduce((sum, sample) => sum + (sample.day - meanDay) ** 2, 0);
      const slope = timed.length < 2 || !slopeDenominator ? null
        : timed.reduce((sum, sample) => sum + (sample.day - meanDay) * (sample.value - timedMean), 0) / slopeDenominator;
      const first = samples.find(point => point && point.percent !== null)?.percent ?? null;
      const last = [...samples].reverse().find(point => point && point.percent !== null)?.percent ?? null;
      const deviations = medianValue === null ? [] : ordered.map(value => Math.abs(value - medianValue)).sort((left, right) => left - right);
      const medianDeviation = deviations.length ? deviations.length % 2
        ? deviations[(deviations.length - 1) / 2]
        : (deviations[deviations.length / 2 - 1] + deviations[deviations.length / 2]) / 2 : null;
      let evaluatedRun = 0;
      let longestEvaluatedRun = 0;
      for (const point of samples) {
        evaluatedRun = point && Number.isFinite(point.percent) ? evaluatedRun + 1 : 0;
        longestEvaluatedRun = Math.max(longestEvaluatedRun, evaluatedRun);
      }
      const elapsedDays = timed.length > 1 ? timed.at(-1).day - timed[0].day : null;
      const maximumGapDays = timed.length > 1 ? Math.max(...timed.slice(1).map((sample, index) => sample.day - timed[index].day)) : null;
      const direction = slope === null ? 'insufficient' : Math.abs(slope) <= 0.25 ? 'stable' : slope > 0 ? 'improving' : 'declining';
      const intervalRates = [];
      for (let index = 1; index < timed.length; index++) {
        const previous = timed[index - 1];
        const current = timed[index];
        const days = current.day - previous.day;
        if (days > 0) intervalRates.push((current.value - previous.value) / days);
      }
      const orderedIntervalRates = [...intervalRates].sort((left, right) => left - right);
      const median = sorted => sorted.length ? sorted.length % 2
        ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2 : null;
      const medianIntervalRate = median(orderedIntervalRates);
      const orderedIntervalDeviations = medianIntervalRate === null ? []
        : orderedIntervalRates.map(value => Math.abs(value - medianIntervalRate)).sort((left, right) => left - right);
      const intervalCategories = intervalRates.map(rate => Math.abs(rate) <= 0.25 ? 'stable' : rate > 0 ? 'improving' : 'declining');
      const intervalDirectionCounts = { improving: 0, declining: 0, stable: 0 };
      for (const category of intervalCategories) intervalDirectionCounts[category]++;
      const directionConsistency = direction === 'insufficient' || !intervalCategories.length ? null
        : round(intervalDirectionCounts[direction] * 100 / intervalCategories.length);
      return {
        group: group?.name || '',
        group_type: group?.custom ? '自定义' : '自动',
        samples: samples.length,
        evaluated_samples: values.length,
        evaluated_coverage_percent: samples.length ? round(values.length / samples.length * 100) : null,
        pending_samples: samples.filter(point => point && point.percent === null).length,
        missing_samples: samples.filter(point => !point).length,
        minimum_percent: values.length ? Math.min(...values) : null,
        maximum_percent: values.length ? Math.max(...values) : null,
        average_percent: averageValue === null ? null : round(averageValue),
        median_percent: medianValue === null ? null : round(medianValue),
        lower_quartile_percent: lowerQuartileValue === null ? null : round(lowerQuartileValue),
        upper_quartile_percent: upperQuartileValue === null ? null : round(upperQuartileValue),
        interquartile_range_percent: lowerQuartileValue === null ? null : round(upperQuartileValue - lowerQuartileValue),
        median_absolute_deviation_percent: medianDeviation === null ? null : round(medianDeviation),
        population_standard_deviation_percent: variance === null ? null : round(Math.sqrt(variance)),
        longest_evaluated_streak: longestEvaluatedRun,
        observation_span_days: elapsedDays === null ? null : round(elapsedDays),
        maximum_evaluated_gap_days: maximumGapDays === null ? null : round(maximumGapDays),
        evaluated_interval_count: intervalRates.length,
        improving_intervals: intervalDirectionCounts.improving,
        declining_intervals: intervalDirectionCounts.declining,
        stable_intervals: intervalDirectionCounts.stable,
        median_interval_slope_percentage_points_per_utc_day: medianIntervalRate === null ? null : round(medianIntervalRate),
        median_absolute_interval_slope_deviation_percentage_points_per_utc_day: medianIntervalRate === null
          ? null : round(median(orderedIntervalDeviations)),
        direction_consistency_percent: directionConsistency,
        first_percent: first,
        last_percent: last,
        change_percent: first === null || last === null ? null : last - first,
        slope_percentage_points_per_utc_day: slope === null ? null : round(slope),
        direction,
      };
    });
    return {
      schema: TREND_STATISTICS_SCHEMA,
      window: COMPARE_WINDOWS.get(minutes),
      sampling: TREND_SAMPLING,
      metric: TREND_METRIC,
      quantile_method: '线性插值（R-7）',
      standard_deviation_method: '总体标准差',
      slope_method: '仅已评估且有有效 UTC 时间的点按观测日进行最小二乘；待评估、缺测和无效时间不拟合；跨度不足或同一时刻时不可计算',
      direction_threshold_percentage_points_per_utc_day: 0.25,
      direction_method: 'UTC 日斜率绝对值小于等于 0.25 时为稳定，否则按正负标记改善或下降；不足两种有效时间点时为 insufficient',
      sample_count: times.length,
      groups: rows,
    };
  }

  function trendStatisticsCsv({ groups, window, sampling, metric, sample_count }) {
    const columns = ['group', 'group_type', 'samples', 'evaluated_samples', 'evaluated_coverage_percent', 'pending_samples', 'missing_samples',
      'minimum_percent', 'maximum_percent', 'average_percent', 'median_percent', 'lower_quartile_percent',
      'upper_quartile_percent', 'interquartile_range_percent', 'median_absolute_deviation_percent',
      'population_standard_deviation_percent', 'longest_evaluated_streak', 'observation_span_days',
      'maximum_evaluated_gap_days', 'evaluated_interval_count', 'improving_intervals', 'declining_intervals',
      'stable_intervals', 'median_interval_slope_percentage_points_per_utc_day',
      'median_absolute_interval_slope_deviation_percentage_points_per_utc_day', 'direction_consistency_percent',
      'first_percent', 'last_percent', 'change_percent',
      'slope_percentage_points_per_utc_day', 'direction'];
    const header = ['window', 'sample_count', ...columns, 'sampling', 'metric'];
    const rows = groups.map(group => [window, sample_count, ...columns.map(column => group[column]), sampling, metric]
      .map(csvCell).join(','));
    return `\ufeff${header.join(',')}\r\n${rows.join('\r\n')}\r\n`;
  }

  function csvText(value) {
    const text = value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '').trim();
    const prefix = /^[=+@\-＝＋＠－]/.test(text) ? "'" : '';
    return prefix + text;
  }

  function csvCell(value) {
    if (typeof value !== 'string') return value ?? '';
    return `"${csvText(value).replace(/"/g, '""')}"`;
  }

  function trendExportCsv({ samples, window, sampling, metric }) {
    const header = TREND_COLUMNS.join(',');
    const rows = samples.map(sample => [...TREND_FIELDS.map(field => sample[field]), window, sampling, metric].map(csvCell).join(','));
    return `\ufeff${header}\r\n${rows.join('\r\n')}\r\n`;
  }

  function parseTrendCsv(text) {
    const [header, ...rows] = text.split(/\r?\n/);
    if (header !== TREND_COLUMNS.join(',') || rows.length > TREND_LIMIT * COMPARE_LINES.length) return null;
    const data = { schema: TREND_EXPORT_SCHEMA, sampling: TREND_SAMPLING, metric: TREND_METRIC, samples: [] };
    for (const row of rows) {
      const cell = /(?:"((?:[^"\r\n]|"")*)"|(\d*))(,|$)/y;
      const entry = {};
      for (const [index, field] of TREND_COLUMNS.entries()) {
        const match = cell.exec(row);
        if (!match || match[3] !== (index === TREND_COLUMNS.length - 1 ? '' : ',')) return null;
        entry[field] = match[1] !== undefined ? match[1].replace(/""/g, '"') : match[2] ? Number(match[2]) : null;
        if (String(csvCell(entry[field])) + match[3] !== match[0]) return null;
      }
      const { window, sampling, metric, ...sample } = entry;
      if (sampling !== data.sampling || metric !== data.metric || data.samples.length && window !== data.window) return null;
      data.window = window;
      data.samples.push(sample);
    }
    return data;
  }

  function validTrendSample(sample, csv) {
    if (!sample || Object.keys(sample).length !== TREND_FIELDS.length || !TREND_FIELDS.every(field => Object.hasOwn(sample, field))) return false;
    const { group, group_type: type, sample_index: index, observed_at_utc: time, status,
      healthy_sources: healthy, assessed_sources: assessed, unknown_sources: unknown, health_percent: percent } = sample;
    if (!['自动', '自定义'].includes(type) || typeof group !== 'string' || !group.trim() || /[\u0000-\u001f\u007f]/.test(group)) return false;
    if (group.length > (type === '自动' ? 160 : 40) + Number(csv) || !integer(index) || index < 1 || index > TREND_LIMIT) return false;
    if (time !== null && (typeof time !== 'string' || !integer(Date.parse(time)) || new Date(time).toISOString() !== time)) return false;
    if (status === '缺测') return [healthy, assessed, unknown, percent].every(value => value === null);
    if (![healthy, assessed, unknown, assessed + unknown].every(integer) || healthy > assessed) return false;
    return assessed ? status === '已评估' && percent === Math.round(healthy / assessed * 100) : status === '待评估' && percent === null;
  }

  function parseTrendFile(text) {
    const csv = !text.startsWith('{');
    const data = csv ? parseTrendCsv(text) : JSON.parse(text);
    if (data?.schema !== TREND_EXPORT_SCHEMA || data.metric !== TREND_METRIC || data.sampling !== TREND_SAMPLING ||
        ![...COMPARE_WINDOWS.values()].includes(data.window) || !Array.isArray(data.samples) || !data.samples.length ||
        data.samples.length > TREND_LIMIT * COMPARE_LINES.length) return null;
    const times = new Map();
    const series = new Map();
    for (const sample of data.samples) {
      if (!validTrendSample(sample, csv)) return null;
      const { sample_index: index, observed_at_utc: time, group: name } = sample;
      if (times.has(index) && times.get(index) !== time) return null;
      times.set(index, time);
      const custom = sample.group_type === '自定义';
      const key = custom ? customGroupKey(name) : autoGroupKey(name);
      if (!series.has(key)) series.set(key, { name, custom, samples: new Map() });
      const { samples } = series.get(key);
      if (samples.has(index)) return null;
      samples.set(index, sample);
    }
    if (series.size > COMPARE_LINES.length || Math.max(...times.keys()) !== times.size) return null;
    for (const { samples } of series.values()) {
      if (samples.size !== times.size || samples.get(times.size).status === '缺测') return null;
    }
    return { csv, series, window: data.window, times: Array.from({ length: times.size }, (_, index) => times.get(index + 1)), index: times.size };
  }

  function downloadTrend(format, data) {
    const report = data.schema === TREND_REPORT_SCHEMA || data.schema === REPORT_TEMPLATE_SCHEMA;
    const suffix = data.template ? `-${data.template}` : '';
    return downloadExport(format, data, `subhub-group-health-${report ? 'comparison' : 'trend'}${suffix}`, report ? comparisonReportCsv : trendExportCsv);
  }

  function downloadTrendStatistics(format, data) {
    return downloadExport(format, data, 'subhub-group-health-statistics', trendStatisticsCsv);
  }

  function downloadExport(format, data, filename, toCsv) {
    const anchor = create('a');
    if (!('download' in anchor) || typeof Blob !== 'function' || typeof globalThis.URL?.createObjectURL !== 'function' || typeof URL.revokeObjectURL !== 'function') return false;
    const text = format === 'json' ? JSON.stringify(data, null, 2) : toCsv(data);
    const type = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
    const url = URL.createObjectURL(new Blob([text], { type }));
    if (!url) return false;
    try {
      anchor.href = url;
      anchor.download = `${filename}.${format}`;
      anchor.hidden = true;
      document.body.appendChild(anchor);
      anchor.click();
      return true;
    } finally {
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  function comparisonColumns(template = 'full') {
    const { fields, differences } = REPORT_TEMPLATES.get(template);
    const sideValue = (row, side, field) => row[side]?.[field] ?? row[`${side}_${field}`];
    const columns = [
      ['group', row => row.group], ['group_type', row => row.group_type], ['comparison_status', row => row.status ?? row.comparison_status],
      ['file_format', (row, report) => report.file.format],
    ];
    for (const side of ['file', 'current']) {
      for (const field of ['window', 'sample_index', 'observed_at_utc']) {
        columns.push([`${side}_${field}`, (row, report) => report[side][field]]);
      }
      for (const field of fields) columns.push([`${side}_${field}`, row => sideValue(row, side, field)]);
    }
    for (const field of differences) columns.push([`delta_${field}`, row => sideValue(row, 'delta', field)]);
    if (template === 'risk') columns.push(['risk_reason', row => row.risk_reason]);
    if (template !== 'full') columns.push(['template', () => template]);
    columns.push(['direction', (row, report) => report.direction]);
    return columns;
  }

  function reportTemplateShareCode(template) {
    const definition = REPORT_TEMPLATES.get(template);
    if (!definition) return '';
    const payload = {
      schema: REPORT_TEMPLATE_SHARE_SCHEMA,
      template,
      scope: definition.scope,
      fields: [...definition.fields],
      differences: [...definition.differences],
      columns: comparisonColumns(template).map(([name]) => name),
    };
    const code = REPORT_TEMPLATE_SHARE_PREFIX + encodeURIComponent(JSON.stringify(payload));
    return code.length <= REPORT_TEMPLATE_SHARE_LIMIT ? code : '';
  }

  function parseReportTemplateShareCode(value) {
    if (typeof value !== 'string' || value.length > REPORT_TEMPLATE_SHARE_LIMIT) return null;
    const code = value.trim();
    if (!code.startsWith(REPORT_TEMPLATE_SHARE_PREFIX)) return null;
    try {
      const payload = JSON.parse(decodeURIComponent(code.slice(REPORT_TEMPLATE_SHARE_PREFIX.length)));
      const keys = Object.keys(payload || {}).sort();
      const expectedKeys = ['columns', 'differences', 'fields', 'schema', 'scope', 'template'];
      if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) return null;
      const definition = REPORT_TEMPLATES.get(payload.template);
      if (payload.schema !== REPORT_TEMPLATE_SHARE_SCHEMA || !definition || payload.scope !== definition.scope) return null;
      const sameItems = (actual, expected) => Array.isArray(actual) && actual.length === expected.length && actual.every((item, index) => item === expected[index]);
      if (!sameItems(payload.fields, definition.fields) || !sameItems(payload.differences, definition.differences) ||
          !sameItems(payload.columns, comparisonColumns(payload.template).map(([name]) => name))) return null;
      return { template: payload.template, label: definition.label, scope: definition.scope, columns: [...payload.columns] };
    } catch { return null; }
  }

  function safeReportTemplateName(value) {
    if (typeof value !== 'string') return '';
    const name = value.normalize('NFC').trim();
    return name.length > 40 || /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(name) ? '' : name;
  }

  function validMoveId(value) {
    return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
  }

  function newMoveId() {
    try {
      const crypto = globalThis.crypto;
      if (crypto.randomUUID) return crypto.randomUUID();
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    } catch { return undefined; }
  }

  function parseReportTemplateLibrary(stored) {
    try {
      if (typeof stored !== 'string' || stored.length > REPORT_TEMPLATE_LIBRARY_SIZE) return null;
      const data = JSON.parse(stored);
      if (data?.schema !== REPORT_TEMPLATE_LIBRARY_SCHEMA || Object.keys(data).length !== (data.moves === undefined ? 2 : 3) ||
          !Array.isArray(data.entries) || data.entries.length > REPORT_TEMPLATE_LIBRARY_LIMIT) return null;
      const moves = data.moves === undefined ? data.entries.map(() => null) : data.moves;
      if (!Array.isArray(moves) || moves.length !== data.entries.length ||
          moves.some((move, index) => move !== null && (!validMoveId(move) || !data.entries[index]?.favorite))) return null;
      const names = new Set();
      const groups = new Map();
      for (const entry of data.entries) {
        const name = safeReportTemplateName(entry?.name);
        if (!name || name !== entry.name || Object.keys(entry).some(field => !['name', 'template', 'favorite', 'group'].includes(field)) ||
            (entry.favorite !== undefined && typeof entry.favorite !== 'boolean') ||
            !REPORT_TEMPLATES.has(entry.template) || names.has(name.toLowerCase())) return null;
        if (entry.group !== undefined) {
          const group = safeReportTemplateName(entry.group);
          if (!entry.favorite || !group || group !== entry.group) return null;
          const id = group.toLowerCase();
          if (groups.has(id) && groups.get(id) !== group) return null;
          groups.set(id, group);
        }
        names.add(name.toLowerCase());
      }
      return { entries: data.entries, moves };
    } catch { return null; }
  }

  function readReportTemplateLibrary(key) {
    try {
      if (!key) return null;
      const stored = globalThis.localStorage.getItem(key);
      if (stored == null) return { entries: [], moves: [] };
      return parseReportTemplateLibrary(stored);
    } catch { return null; }
  }

  function readBulkHistory(key) {
    try {
      if (!key) return null;
      const raw = globalThis.localStorage.getItem(key);
      if (raw == null) return [];
      if (typeof raw !== 'string' || raw.length > BULK_HISTORY_SIZE) return null;
      const data = JSON.parse(raw);
      if (data?.schema !== BULK_HISTORY_SCHEMA || Object.keys(data).length !== 2 ||
          !Array.isArray(data.records) || data.records.length > BULK_HISTORY_LIMIT) return null;
      const ids = new Set();
      for (const record of data.records) {
        const tracked = record?.id !== undefined;
        if (tracked && (!validMoveId(record.id) || ids.has(record.id))) return null;
        if (tracked) ids.add(record.id);
        if (!integer(record?.at) || record.at > MAX_DATE || Object.keys(record).length !== (tracked ? 5 : 4) ||
            record.to !== safeReportTemplateName(record.to) || !integer(record.skipped) ||
            !Array.isArray(record.items) || !record.items.length || record.items.length + record.skipped > REPORT_TEMPLATE_LIBRARY_LIMIT) return null;
        const names = new Set();
        const groups = new Map();
        for (const item of record.items) {
          const name = safeReportTemplateName(item?.name);
          if (!name || name !== item.name || names.has(name.toLowerCase()) || Object.keys(item).length !== (tracked ? 3 : 2) ||
              (tracked && !REPORT_TEMPLATES.has(item.template)) ||
              item.from !== safeReportTemplateName(item.from) || item.from.toLowerCase() === record.to.toLowerCase()) return null;
          const group = item.from.toLowerCase();
          if (tracked && groups.has(group) && groups.get(group) !== item.from) return null;
          groups.set(group, item.from);
          names.add(name.toLowerCase());
        }
      }
      return data.records;
    } catch { return null; }
  }

  const historyGroup = group => group ? `“${group}”` : '未分组';

  function historyTime(timestamp) {
    const time = create('time');
    time.dateTime = new Date(timestamp).toISOString();
    time.textContent = time.dateTime.replace('T', ' ').replace('Z', ' UTC');
    return time;
  }

  function undoStatsCsv({ totals, batches }) {
    const rows = batches.map(batch => ({ ...batch, ...totals }));
    const columns = Object.keys(rows[0]);
    const lines = rows.map(row => columns.map(column => csvCell(row[column])).join(','));
    return `\ufeff${columns.join(',')}\r\n${lines.join('\r\n')}\r\n`;
  }

  function undoStatsSummary(counts) {
    return `共 ${counts.total_batches} 批，完整撤销 ${counts.full_batches} 批，部分撤销 ${counts.partial_batches} 批，实际恢复 ${counts.total_restored_items} 项，撤销时跳过 ${counts.total_skipped_items} 项。`;
  }

  function undoExportHistoryCsv({ filters, filtered_totals, generated_at_utc, records }) {
    const columns = ['schema', 'version', 'filter_format', 'filter_result', 'filter_from_utc', 'filter_to_utc', 'filter_time_window', 'filter_window_start_utc', 'filter_window_end_utc', 'filter_min_restored', 'filter_max_restored', 'filter_min_skipped', 'filter_max_skipped', 'filter_min_batches', 'filter_max_batches', 'filter_search_applied', 'filtered_records', 'filtered_total_batches', 'filtered_full_batches', 'filtered_partial_batches', 'filtered_restored_items', 'filtered_skipped_items', 'filtered_partial_rate_percent', 'filtered_average_batches_per_record', 'filtered_average_restored_items_per_record', 'filtered_average_skipped_items_per_record', 'generated_at_utc', 'format', 'result', 'total_batches', 'full_batches', 'partial_batches', 'total_restored_items', 'total_skipped_items'];
    const metadata = [UNDO_EXPORT_HISTORY_SCHEMA, 3, filters.format, filters.result, filters.from_utc, filters.to_utc,
      filters.time_window || '', filters.window_start_utc || '', filters.window_end_utc || '',
      filters.min_restored, filters.max_restored, filters.min_skipped, filters.max_skipped,
      filters.min_batches, filters.max_batches, filters.search_applied, filtered_totals.records, filtered_totals.total_batches,
      filtered_totals.full_batches, filtered_totals.partial_batches, filtered_totals.restored_items,
      filtered_totals.skipped_items, filtered_totals.partial_rate_percent, filtered_totals.average_batches_per_record,
      filtered_totals.average_restored_items_per_record, filtered_totals.average_skipped_items_per_record, generated_at_utc];
    const rows = records.map(record => [...metadata, ...columns.slice(metadata.length).map(column => record[column])]
      .map(csvCell).join(','));
    return `\ufeff${columns.join(',')}\r\n${rows.join('\r\n')}\r\n`;
  }

  function undoExportTrendCsv({ filters, window_days, anchor_date_utc, metric, rows }) {
    const columns = ['schema', 'version', 'window_days', 'anchor_date_utc', 'filter_format', 'filter_result', 'filter_from_utc', 'filter_to_utc', 'filter_time_window', 'filter_window_start_utc', 'filter_window_end_utc', 'filter_min_restored', 'filter_max_restored', 'filter_min_skipped', 'filter_max_skipped', 'filter_min_batches', 'filter_max_batches',
      'filter_search_applied', 'metric', 'date_utc', 'json', 'csv', 'full', 'partial', 'total', 'restored_items', 'skipped_items'];
    const metadata = [UNDO_EXPORT_TREND_SCHEMA, 3, window_days, anchor_date_utc, filters.format, filters.result, filters.from_utc, filters.to_utc,
      filters.time_window || '', filters.window_start_utc || '', filters.window_end_utc || '',
      filters.min_restored, filters.max_restored, filters.min_skipped, filters.max_skipped, filters.min_batches, filters.max_batches,
      filters.search_applied, metric];
    return `\ufeff${columns.join(',')}\r\n${rows.map(row => [...metadata, ...columns.slice(metadata.length).map(column => row[column])].map(csvCell).join(',')).join('\r\n')}\r\n`;
  }

  function undoExportHistory({ action, current, beforeClear, presetKey }) {
    const records = [];
    let selectedExportRecords = new Set();
    let pendingExportRemoval = null;
    const panel = create('details');
    panel.className = 'source-card-undo-exports';
    panel.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports';
    const summary = create('summary');
    const help = create('p');
    help.textContent = `仅在当前账号的本页面板保留最近 ${UNDO_EXPORT_HISTORY_LIMIT} 次发起的下载，最新的在前。可按格式、撤销结果、UTC 日期、自定义最近时长及批次/恢复/跳过项目数量范围组合筛选；快速查找支持空格分隔的多词同时匹配，可单独移除任一查找词。最近时长以当前 UTC 时间滚动计算；自定义日期首尾含日。无法确认文件是否已保存。刷新、切换账号或清空批量操作历史后重置。`;
    const status = create('span');
    status.id = `source-card-undo-exports-status-${++groupSequence}`;
    status.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-status';
    status.setAttribute('role', 'status');
    const filters = create('div');
    filters.className = 'source-card-undo-export-filters';
    function field(kind, title, options, type = options ? 'select' : 'date') {
      const label = create('label');
      label.textContent = title;
      const input = create(options ? 'select' : 'input');
      input.className = 'input';
      input.dataset.sourceCardRead = `share-template-bulk-history-undo-exports-${kind}`;
      input.setAttribute('aria-describedby', status.id);
      input.type = type;
      if (type === 'number') {
        input.min = '0';
        input.step = '1';
        input.inputMode = 'numeric';
      }
      for (const [value, text] of options || []) {
        const option = create('option');
        option.value = value;
        option.textContent = text;
        input.appendChild(option);
      }
      label.appendChild(input);
      filters.appendChild(label);
      return input;
    }
    const filter = field('filter', '筛选导出格式', [['', '全部格式'], ['json', 'JSON'], ['csv', 'CSV']]);
    const result = field('result', '导出时的撤销结果', [['', '全部结果'], ['full', '全部完整撤销'], ['partial', '含跳过项']]);
    const timeWindow = field('time-window', '时间范围', [
      ['custom', '自定义 UTC 日期'], ['24h', '最近 24 小时'], ['7d', '最近 7 天'], ['30d', '最近 30 天'],
    ]);
    timeWindow.value = 'custom';
    const from = field('from', '开始日期（UTC）');
    const to = field('to', '结束日期（UTC）');
    const minRestored = field('restored-min', '恢复项目最少', null, 'number');
    const maxRestored = field('restored-max', '恢复项目最多', null, 'number');
    const minSkipped = field('skipped-min', '跳过项目最少', null, 'number');
    const maxSkipped = field('skipped-max', '跳过项目最多', null, 'number');
    const minBatches = field('batches-min', '撤销批次最少', null, 'number');
    const maxBatches = field('batches-max', '撤销批次最多', null, 'number');
    const search = field('search', '摘要或日期查找', null, 'search');
    search.maxLength = 64;
    search.placeholder = '例如 CSV、完整、2026-12-16';
    const searchClear = action('undo-exports-search-clear', '清除查找词', status);
    searchClear.setAttribute('aria-label', '清除撤销导出历史快速查找');
    const searchTerms = create('div');
    searchTerms.className = 'source-card-undo-export-search-terms';
    searchTerms.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-search-terms';
    searchTerms.setAttribute('role', 'group');
    searchTerms.setAttribute('aria-label', '当前快速查找词，可单独移除');
    filters.append(searchClear, searchTerms);
    const historySortLabel = create('label');
    historySortLabel.textContent = '记录排序';
    const historySort = create('select');
    historySort.className = 'input';
    historySort.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-sort';
    for (const [value, text] of [['newest', '最新在前'], ['oldest', '最早在前'], ['restored', '恢复项多优先'], ['skipped', '跳过项多优先']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      historySort.appendChild(option);
    }
    historySortLabel.appendChild(historySort);
    filters.appendChild(historySortLabel);
    const inputs = [filter, result, timeWindow, from, to, minRestored, maxRestored, minSkipped, maxSkipped, minBatches, maxBatches, search];
    const resetFilters = action('undo-exports-reset', '重置导出筛选', status);
    const list = create('ol');
    list.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-list';
    list.setAttribute('aria-label', '撤销统计导出记录，最新的在前');
    const selectedRecordsPanel = create('fieldset');
    selectedRecordsPanel.className = 'source-card-undo-export-selection';
    const selectedRecordsLegend = create('legend');
    selectedRecordsLegend.textContent = '导出历史批量管理';
    const selectedRecordsHelp = create('p');
    selectedRecordsHelp.textContent = '勾选记录可跨当前筛选保留选择，再批量导出汇总或从本页内存历史移除；不会删除已下载文件。';
    const selectedRecordsControls = create('div');
    selectedRecordsControls.className = 'source-card-undo-export-selection-controls';
    const selectVisible = action('undo-exports-select-visible', '选择当前筛选记录', status);
    const clearSelection = action('undo-exports-clear-selection', '清除批量选择', status);
    const exportSelectedJson = action('undo-exports-export-selected-json', '导出所选 JSON', status);
    const exportSelectedCsv = action('undo-exports-export-selected-csv', '导出所选 CSV', status);
    const removeSelected = action('undo-exports-remove-selected', '移除所选历史', status);
    const confirmRemoveSelected = action('undo-exports-confirm-remove-selected', '确认移除所选历史', status);
    const cancelRemoveSelected = action('undo-exports-cancel-remove-selected', '取消移除', status);
    confirmRemoveSelected.hidden = cancelRemoveSelected.hidden = true;
    const selectedRecordsStatus = create('span');
    selectedRecordsStatus.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-selection-status';
    selectedRecordsStatus.setAttribute('role', 'status');
    selectedRecordsStatus.setAttribute('aria-live', 'polite');
    selectedRecordsControls.append(selectVisible, clearSelection, exportSelectedJson, exportSelectedCsv,
      removeSelected, confirmRemoveSelected, cancelRemoveSelected);
    selectedRecordsPanel.append(selectedRecordsLegend, selectedRecordsHelp, selectedRecordsControls, selectedRecordsStatus);
    const clear = action('undo-exports-clear', '清空全部导出历史', status);
    const cancel = action('undo-exports-cancel', '取消清空导出历史', status);
    const controls = create('div');
    controls.append(resetFilters, clear, cancel);
    const historyExports = create('div');
    historyExports.className = 'source-card-undo-export-actions';
    const historyExportStatus = create('span');
    historyExportStatus.setAttribute('role', 'status');
    historyExportStatus.id = `source-card-undo-export-download-status-${++groupSequence}`;
    const historyExportButtons = new Map();
    for (const format of ['json', 'csv']) {
      const button = action(`undo-exports-${format}`, `导出筛选内留存 ${format.toUpperCase()}`, historyExportStatus);
      button.addEventListener('click', () => exportHistory(format, button));
      historyExportButtons.set(format, button);
      historyExports.appendChild(button);
    }
    historyExports.appendChild(historyExportStatus);
    const breakdown = create('fieldset');
    breakdown.className = 'source-card-undo-export-breakdown';
    const breakdownTitle = create('legend');
    breakdownTitle.textContent = '筛选结果二维统计';
    const breakdownHelp = create('p');
    breakdownHelp.textContent = '按格式、撤销结果和 UTC 日期统计当前筛选内的留存下载；日统计仅列出有匹配记录的日期，不把未留存日期解释为真实零活动。';
    const breakdownStatus = create('span');
    breakdownStatus.setAttribute('role', 'status');
    breakdownStatus.setAttribute('aria-live', 'polite');
    breakdownStatus.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-breakdown-status';
    const breakdownRows = create('dl');
    breakdownRows.className = 'source-card-undo-export-comparison-results';
    breakdownRows.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-breakdown-results';
    const breakdownControls = create('div');
    breakdownControls.className = 'source-card-undo-export-comparison-controls';
    const breakdownJson = action('undo-exports-breakdown-json', '导出二维统计 JSON', breakdownStatus);
    const breakdownCsv = action('undo-exports-breakdown-csv', '导出二维统计 CSV', breakdownStatus);
    breakdownControls.append(breakdownJson, breakdownCsv);
    breakdown.append(breakdownTitle, breakdownHelp, breakdownStatus, breakdownRows, breakdownControls);
    const comparison = create('fieldset');
    comparison.className = 'source-card-undo-export-comparison';
    const comparisonTitle = create('legend');
    comparisonTitle.textContent = '对比两次留存导出';
    const comparisonHelp = create('p');
    comparisonHelp.textContent = '只比较本页仍保留且符合当前筛选的汇总元数据；不代表文件已保存，也不能恢复原始文件。';
    const comparisonControls = create('div');
    comparisonControls.className = 'source-card-undo-export-comparison-controls';
    function comparisonPicker(kind, labelText) {
      const label = create('label');
      label.textContent = labelText;
      const select = create('select');
      select.className = 'input';
      select.dataset.sourceCardRead = `share-template-bulk-history-undo-exports-compare-${kind}`;
      label.appendChild(select);
      comparisonControls.appendChild(label);
      return select;
    }
    const comparisonBase = comparisonPicker('base', '基准导出');
    const comparisonTarget = comparisonPicker('target', '对比导出');
    const comparisonStatus = create('span');
    comparisonStatus.id = `source-card-undo-export-comparison-${++groupSequence}`;
    comparisonStatus.setAttribute('role', 'status');
    comparisonStatus.setAttribute('aria-live', 'polite');
    comparisonStatus.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-compare-status';
    const comparisonJson = action('undo-exports-compare-json', '导出对比 JSON', comparisonStatus);
    const comparisonCsv = action('undo-exports-compare-csv', '导出对比 CSV', comparisonStatus);
    comparisonControls.append(comparisonJson, comparisonCsv);
    const comparisonRows = create('dl');
    comparisonRows.className = 'source-card-undo-export-comparison-results';
    comparisonRows.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-compare-results';
    comparison.append(comparisonTitle, comparisonHelp, comparisonControls, comparisonStatus, comparisonRows);
    const savedComparison = create('fieldset');
    savedComparison.className = 'source-card-undo-export-saved-comparison';
    const savedComparisonTitle = create('legend');
    savedComparisonTitle.textContent = '已保存对比管理';
    const savedComparisonHelp = create('p');
    savedComparisonHelp.textContent = `可将当前两条记录的汇总对比按账号保存在本机，最多 ${UNDO_EXPORT_SAVED_COMPARISONS_LIMIT} 份；不会保存记录 ID、名称或明细。筛选、历史清空或刷新不会删除已保存的对比。`;
    const savedComparisonControls = create('div');
    savedComparisonControls.className = 'source-card-undo-export-comparison-controls';
    const savedComparisonNameLabel = create('label');
    savedComparisonNameLabel.textContent = '对比名称';
    const savedComparisonName = create('input');
    savedComparisonName.type = 'text';
    savedComparisonName.className = 'input';
    savedComparisonName.maxLength = 32;
    savedComparisonName.autocomplete = 'off';
    savedComparisonName.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-saved-compare-name';
    savedComparisonNameLabel.appendChild(savedComparisonName);
    const savedComparisonPickerLabel = create('label');
    savedComparisonPickerLabel.textContent = '本机已保存对比';
    const savedComparisonPicker = create('select');
    savedComparisonPicker.className = 'input';
    savedComparisonPicker.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-saved-compare-picker';
    savedComparisonPickerLabel.appendChild(savedComparisonPicker);
    const savedComparisonSave = action('undo-exports-saved-compare-save', '保存当前对比', status);
    const savedComparisonRename = action('undo-exports-saved-compare-rename', '重命名对比', status);
    const savedComparisonDelete = action('undo-exports-saved-compare-delete', '删除对比', status);
    const savedComparisonRefresh = action('undo-exports-saved-compare-refresh', '重新读取对比', status);
    savedComparisonControls.append(savedComparisonNameLabel, savedComparisonPickerLabel, savedComparisonSave,
      savedComparisonRename, savedComparisonDelete, savedComparisonRefresh);
    const savedComparisonStatus = create('span');
    savedComparisonStatus.setAttribute('role', 'status');
    savedComparisonStatus.setAttribute('aria-live', 'polite');
    savedComparisonStatus.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-saved-compare-status';
    savedComparisonName.setAttribute('aria-describedby', savedComparisonStatus.id);
    savedComparisonPicker.setAttribute('aria-describedby', savedComparisonStatus.id);
    const savedComparisonRows = create('dl');
    savedComparisonRows.className = 'source-card-undo-export-comparison-results';
    savedComparisonRows.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-saved-compare-results';
    const savedComparisonClear = action('undo-exports-saved-compare-clear', '清空已保存对比', savedComparisonStatus);
    const savedComparisonCancel = action('undo-exports-saved-compare-cancel', '取消清空对比', savedComparisonStatus);
    savedComparison.append(savedComparisonTitle, savedComparisonHelp, savedComparisonControls, savedComparisonStatus,
      savedComparisonRows, savedComparisonClear, savedComparisonCancel);
    const trend = create('fieldset');
    trend.className = 'source-card-undo-export-trend';
    const trendTitle = create('legend');
    trendTitle.textContent = '留存导出统计趋势';
    const trendControls = create('div');
    trendControls.className = 'source-card-undo-export-trend-controls';
    const trendWindowLabel = create('label');
    trendWindowLabel.textContent = '窗口';
    const trendWindow = create('select');
    trendWindow.className = 'input';
    trendWindow.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-trend-window';
    trendWindow.setAttribute('aria-describedby', status.id);
    for (const [value, text] of [['7', '最近 7 个留存日'], ['30', '最近 30 个留存日']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      trendWindow.appendChild(option);
    }
    trendWindow.value = '7';
    trendWindowLabel.appendChild(trendWindow);
    trendControls.appendChild(trendWindowLabel);
    const trendMetricLabel = create('label');
    trendMetricLabel.textContent = '图表指标';
    const trendMetric = create('select');
    trendMetric.className = 'input';
    trendMetric.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-trend-metric';
    trendMetric.setAttribute('aria-describedby', status.id);
    for (const [value, text] of [['total', '下载次数'], ['partial', '含跳过下载'], ['restored_items', '恢复项'], ['skipped_items', '跳过项']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      trendMetric.appendChild(option);
    }
    trendMetric.value = 'total';
    trendMetricLabel.appendChild(trendMetric);
    trendControls.appendChild(trendMetricLabel);
    const trendExports = new Map();
    for (const format of ['json', 'csv']) {
      const button = action(`undo-exports-trend-${format}`, `导出统计趋势 ${format.toUpperCase()}`, status);
      button.addEventListener('click', () => exportTrend(format, button));
      trendExports.set(format, button);
      trendControls.appendChild(button);
    }
    const trendStatus = create('span');
    trendStatus.setAttribute('role', 'status');
    trendStatus.setAttribute('aria-live', 'polite');
    trendStatus.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-trend-status';
    const trendRows = create('ol');
    trendRows.className = 'source-card-undo-export-trend-rows';
    trendRows.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-trend-rows';
    trendRows.setAttribute('role', 'list');
    trendRows.setAttribute('aria-label', '按 UTC 日期统计本页留存导出次数');
    trend.append(trendTitle, trendControls, trendStatus, trendRows);
    const periodComparison = create('fieldset');
    periodComparison.className = 'source-card-undo-export-period-comparison';
    const periodComparisonTitle = create('legend');
    periodComparisonTitle.textContent = '相邻等长 UTC 周期对照';
    const periodComparisonHelp = create('p');
    periodComparisonHelp.textContent = '以趋势最新匹配日为当前周期终点，对照前一段等长周期。零值只表示最近 10 条本页留存记录中无匹配项，不代表未保留记录的真实业务结果。';
    const periodComparisonStatus = create('span');
    periodComparisonStatus.setAttribute('role', 'status');
    periodComparisonStatus.setAttribute('aria-live', 'polite');
    periodComparisonStatus.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-period-compare-status';
    const periodComparisonRows = create('dl');
    periodComparisonRows.className = 'source-card-undo-export-comparison-results';
    periodComparisonRows.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-period-compare-results';
    const periodComparisonControls = create('div');
    periodComparisonControls.className = 'source-card-undo-export-comparison-controls';
    const periodComparisonJson = action('undo-exports-period-compare-json', '导出周期对照 JSON', periodComparisonStatus);
    const periodComparisonCsv = action('undo-exports-period-compare-csv', '导出周期对照 CSV', periodComparisonStatus);
    periodComparisonControls.append(periodComparisonJson, periodComparisonCsv);
    periodComparison.append(periodComparisonTitle, periodComparisonHelp, periodComparisonStatus, periodComparisonRows,
      periodComparisonControls);
    const presetComparison = create('fieldset');
    presetComparison.className = 'source-card-undo-export-preset-comparison';
    const presetComparisonTitle = create('legend');
    presetComparisonTitle.textContent = '统计预设结果对照';
    const presetComparisonHelp = create('p');
    presetComparisonHelp.textContent = '将当前未保存条件与一套已保存筛选对照，或比较两套已保存筛选；结果只基于当前本页最多 10 条留存记录，名称不写入下载文件。';
    const presetComparisonControls = create('div');
    presetComparisonControls.className = 'source-card-undo-export-comparison-controls';
    const presetComparisonPicker = (kind, text) => {
      const label = create('label');
      label.textContent = text;
      const select = create('select');
      select.className = 'input';
      select.dataset.sourceCardRead = `share-template-bulk-history-undo-exports-preset-compare-${kind}`;
      label.appendChild(select);
      presetComparisonControls.appendChild(label);
      return select;
    };
    const presetComparisonBase = presetComparisonPicker('base', '基准统计条件');
    const presetComparisonTarget = presetComparisonPicker('target', '对照统计条件');
    const presetComparisonStatus = create('span');
    presetComparisonStatus.setAttribute('role', 'status');
    presetComparisonStatus.setAttribute('aria-live', 'polite');
    presetComparisonStatus.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-preset-compare-status';
    presetComparisonBase.setAttribute('aria-describedby', presetComparisonStatus.id);
    presetComparisonTarget.setAttribute('aria-describedby', presetComparisonStatus.id);
    const presetComparisonJson = action('undo-exports-preset-compare-json', '导出预设对照 JSON', presetComparisonStatus);
    const presetComparisonCsv = action('undo-exports-preset-compare-csv', '导出预设对照 CSV', presetComparisonStatus);
    presetComparisonControls.append(presetComparisonJson, presetComparisonCsv);
    const presetComparisonRows = create('dl');
    presetComparisonRows.className = 'source-card-undo-export-comparison-results';
    presetComparisonRows.dataset.sourceCardRead = 'share-template-bulk-history-undo-exports-preset-compare-results';
    presetComparison.append(presetComparisonTitle, presetComparisonHelp, presetComparisonControls, presetComparisonStatus, presetComparisonRows);
    let refreshPresetComparison = () => {};
    const presets = savedFilters({
      key: presetKey, scope: 'bulk-history-undo-exports-', label: '导出历史',
      help: '保存格式、撤销结果、UTC 日期范围、恢复/跳过/批次数量范围及趋势窗口/指标；不含下载记录。',
      current: () => current() && records.length > 0,
      capture: () => ({ format: filter.value, result: result.value, window: timeWindow.value,
        from: from.validity?.badInput ? null : from.value, to: to.validity?.badInput ? null : to.value,
        minRestored: minRestored.validity?.badInput ? null : minRestored.value,
        maxRestored: maxRestored.validity?.badInput ? null : maxRestored.value,
        minSkipped: minSkipped.validity?.badInput ? null : minSkipped.value,
        maxSkipped: maxSkipped.validity?.badInput ? null : maxSkipped.value,
        minBatches: minBatches.validity?.badInput ? null : minBatches.value,
        maxBatches: maxBatches.validity?.badInput ? null : maxBatches.value,
        trendWindow: trendWindow.value, trendMetric: trendMetric.value, search: search.value }),
      valid(values) {
        const { format, result, from, to } = values;
        const keys = Object.keys(values).sort();
        const legacy = keys.join(',') === ['format', 'from', 'result', 'to'].sort().join(',');
        const old = keys.join(',') === ['format', 'from', 'result', 'to', 'minRestored', 'maxRestored', 'minSkipped', 'maxSkipped'].sort().join(',');
        const currentKeys = ['format', 'from', 'result', 'to', 'minRestored', 'maxRestored', 'minSkipped', 'maxSkipped', 'minBatches', 'maxBatches', 'trendWindow', 'trendMetric'];
        const keysWithoutSearch = keys.filter(key => key !== 'search');
        const currentPreset = keysWithoutSearch.join(',') === currentKeys.sort().join(',');
        const rollingPreset = keysWithoutSearch.join(',') === [...currentKeys, 'window'].sort().join(',');
        const validSearch = !Object.hasOwn(values, 'search') || typeof values.search === 'string' &&
          values.search.length <= 64 && !/[\u0000-\u001f\u007f]/.test(values.search);
        const countKeys = ['minRestored', 'maxRestored', 'minSkipped', 'maxSkipped'];
        const validCounts = legacy || old && countKeys.every(key =>
          typeof values[key] === 'string' && (values[key] === '' || /^\d{1,15}$/.test(values[key]) && Number.isSafeInteger(Number(values[key])))) ||
          (currentPreset || rollingPreset) && [...countKeys, 'minBatches', 'maxBatches'].every(key =>
          typeof values[key] === 'string' && (values[key] === '' || /^\d{1,15}$/.test(values[key]) && Number.isSafeInteger(Number(values[key]))));
        const minRestoredValue = legacy || values.minRestored === '' ? null : Number(values.minRestored);
        const maxRestoredValue = legacy || values.maxRestored === '' ? null : Number(values.maxRestored);
        const minSkippedValue = legacy || values.minSkipped === '' ? null : Number(values.minSkipped);
        const maxSkippedValue = legacy || values.maxSkipped === '' ? null : Number(values.maxSkipped);
        const minBatchValue = !currentPreset || values.minBatches === '' ? null : Number(values.minBatches);
        const maxBatchValue = !currentPreset || values.maxBatches === '' ? null : Number(values.maxBatches);
        return validCounts && ['', 'json', 'csv'].includes(format) && ['', 'full', 'partial'].includes(result)
          && [from, to].every(value => typeof value === 'string' && !value.startsWith('0000-') && !Number.isNaN(utcDay({ value })))
          && (!from || !to || from <= to)
          && (minRestoredValue === null || maxRestoredValue === null || minRestoredValue <= maxRestoredValue)
          && (minSkippedValue === null || maxSkippedValue === null || minSkippedValue <= maxSkippedValue)
          && (minBatchValue === null || maxBatchValue === null || minBatchValue <= maxBatchValue)
          && validSearch
          && (!rollingPreset || ['custom', '24h', '7d', '30d'].includes(values.window))
          && (!(currentPreset || rollingPreset) || ['7', '30'].includes(values.trendWindow) && ['total', 'partial', 'restored_items', 'skipped_items'].includes(values.trendMetric));
      },
      describe({ format, result, from, to, window = 'custom', minRestored = '', maxRestored = '', minSkipped = '', maxSkipped = '', minBatches = '', maxBatches = '', trendWindow = '7', trendMetric = 'total', search = '' }) {
        const outcome = result === 'partial' ? '含跳过项' : result === 'full' ? '全部完整撤销' : '不限';
        const windowLabel = new Map([['custom', '自定义 UTC 日期'], ['24h', '最近 24 小时'], ['7d', '最近 7 天'], ['30d', '最近 30 天']]).get(window) || '自定义 UTC 日期';
        return [['格式', format ? format.toUpperCase() : '不限'], ['撤销结果', outcome], ['时间范围', windowLabel], ['UTC 开始', from || '不限'], ['UTC 结束', to || '不限'],
          ['恢复项目', `${minRestored || '不限'}–${maxRestored || '不限'}`], ['跳过项目', `${minSkipped || '不限'}–${maxSkipped || '不限'}`],
          ['撤销批次', `${minBatches || '不限'}–${maxBatches || '不限'}`], ['趋势窗口', `${trendWindow} 个留存日`],
          ['趋势指标', new Map([['total', '下载次数'], ['partial', '含跳过下载'], ['restored_items', '恢复项'], ['skipped_items', '跳过项']]).get(trendMetric) || '下载次数'],
          ['快速查找', search ? '已设置（内容不写入导出）' : '不限']];
      },
      apply(values) {
        filter.value = values.format;
        result.value = values.result;
        timeWindow.value = values.window ?? 'custom';
        from.value = values.from;
        to.value = values.to;
        if (timeWindow.value !== 'custom') from.value = to.value = '';
        minRestored.value = values.minRestored ?? '';
        maxRestored.value = values.maxRestored ?? '';
        minSkipped.value = values.minSkipped ?? '';
        maxSkipped.value = values.maxSkipped ?? '';
        minBatches.value = values.minBatches ?? '';
        maxBatches.value = values.maxBatches ?? '';
        trendWindow.value = values.trendWindow ?? '7';
        trendMetric.value = values.trendMetric ?? 'total';
        search.value = values.search ?? '';
        historySort.value = 'newest';
        render();
      },
      onRecordsChange: () => refreshPresetComparison(),
    });
    panel.append(summary, help, filters, controls, status, presets.panel, presetComparison, list, selectedRecordsPanel,
      historyExports, breakdown, comparison,
      savedComparison, trend, periodComparison);

    function utcDay(input) {
      if (input.validity?.badInput) return NaN;
      if (!input.value) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.value)) return NaN;
      const value = Date.parse(`${input.value}T00:00:00.000Z`);
      return Number.isFinite(value) && new Date(value).toISOString().slice(0, 10) === input.value ? value : NaN;
    }

    function selected() {
      const count = input => {
        if (input.validity?.badInput) return NaN;
        if (!input.value) return null;
        if (!/^\d{1,15}$/.test(input.value)) return NaN;
        const value = Number(input.value);
        return Number.isSafeInteger(value) ? value : NaN;
      };
      const window = timeWindow.value;
      const durations = new Map([['24h', DAY], ['7d', 7 * DAY], ['30d', 30 * DAY]]);
      const now = Date.now();
      const duration = durations.get(window);
      return { format: filter.value, result: result.value, window, now, rollingStart: duration ? now - duration : null,
        from: utcDay(from), to: utcDay(to),
        minRestored: count(minRestored), maxRestored: count(maxRestored),
        minSkipped: count(minSkipped), maxSkipped: count(maxSkipped),
        minBatches: count(minBatches), maxBatches: count(maxBatches), search: search.validity?.badInput ? null : search.value };
    }

    function matching(record, criteria) {
      const counts = record.counts;
      const terms = (criteria.search || '').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
      const searchable = `${record.format} ${record.result} ${record.summary} ${new Date(record.at).toISOString()}`.toLocaleLowerCase();
      const textMatches = terms.every(term => searchable.includes(term));
      const timeMatches = criteria.window === 'custom'
        ? (criteria.from === null || record.at >= criteria.from) && (criteria.to === null || record.at < criteria.to + DAY)
        : record.at >= criteria.rollingStart && record.at <= criteria.now;
      return (!criteria.format || record.format === criteria.format) && (!criteria.result || record.result === criteria.result)
        && timeMatches && textMatches
        && (criteria.minRestored === null || counts.total_restored_items >= criteria.minRestored)
        && (criteria.maxRestored === null || counts.total_restored_items <= criteria.maxRestored)
        && (criteria.minSkipped === null || counts.total_skipped_items >= criteria.minSkipped)
        && (criteria.maxSkipped === null || counts.total_skipped_items <= criteria.maxSkipped)
        && (criteria.minBatches === null || counts.total_batches >= criteria.minBatches)
        && (criteria.maxBatches === null || counts.total_batches <= criteria.maxBatches);
    }

    function invalidCriteria(criteria) {
      return !['custom', '24h', '7d', '30d'].includes(criteria.window) || Number.isNaN(criteria.from) || Number.isNaN(criteria.to) ||
      typeof criteria.search !== 'string' || criteria.search.length > 64 || /[\u0000-\u001f\u007f]/.test(criteria.search) ||
      [criteria.minRestored, criteria.maxRestored, criteria.minSkipped, criteria.maxSkipped, criteria.minBatches, criteria.maxBatches].some(Number.isNaN) ||
        (criteria.from !== null && criteria.to !== null && criteria.from > criteria.to) ||
        (criteria.minRestored !== null && criteria.maxRestored !== null && criteria.minRestored > criteria.maxRestored) ||
        (criteria.minSkipped !== null && criteria.maxSkipped !== null && criteria.minSkipped > criteria.maxSkipped) ||
        (criteria.minBatches !== null && criteria.maxBatches !== null && criteria.minBatches > criteria.maxBatches);
    }

    function criteriaFromPreset(values) {
      const date = value => value ? Date.parse(`${value}T00:00:00.000Z`) : null;
      const count = value => value === undefined || value === '' ? null : Number(value);
      const window = values.window ?? 'custom';
      const now = Date.now();
      const duration = new Map([['24h', DAY], ['7d', 7 * DAY], ['30d', 30 * DAY]]).get(window);
      return {
        format: values.format || '', result: values.result || '', window, now, rollingStart: duration ? now - duration : null,
        from: date(values.from), to: date(values.to),
        minRestored: count(values.minRestored), maxRestored: count(values.maxRestored),
        minSkipped: count(values.minSkipped), maxSkipped: count(values.maxSkipped),
        minBatches: count(values.minBatches), maxBatches: count(values.maxBatches), search: values.search ?? '',
      };
    }

    function historyFilterExport(criteria) {
      const filters = { format: criteria.format || 'all', result: criteria.result || 'all',
        from_utc: criteria.window === 'custom' ? from.value || null : null,
        to_utc: criteria.window === 'custom' ? to.value || null : null,
        min_restored_items: criteria.minRestored, max_restored_items: criteria.maxRestored,
        min_skipped_items: criteria.minSkipped, max_skipped_items: criteria.maxSkipped,
        min_total_batches: criteria.minBatches, max_total_batches: criteria.maxBatches,
        search_applied: Boolean(criteria.search.trim()) };
      if (criteria.window !== 'custom') {
        filters.time_window = criteria.window;
        filters.window_start_utc = new Date(criteria.rollingStart).toISOString();
        filters.window_end_utc = new Date(criteria.now).toISOString();
      }
      return filters;
    }

    function summarizePreset(criteria) {
      const matches = records.filter(record => matching(record, criteria));
      const keys = ['total_batches', 'full_batches', 'partial_batches', 'total_restored_items', 'total_skipped_items'];
      return { records: matches.length, ...Object.fromEntries(keys.map(key => [key, matches.reduce((sum, record) => sum + record.counts[key], 0)])) };
    }

    const CURRENT_FILTER_VALUE = 'current-filter';

    function comparisonSide(selection) {
      if (selection === CURRENT_FILTER_VALUE) {
        const criteria = selected();
        if (invalidCriteria(criteria)) return null;
        return {
          kind: 'current',
          values: { format: filter.value, result: result.value, window: timeWindow.value, from: from.value, to: to.value,
            minRestored: minRestored.value, maxRestored: maxRestored.value,
            minSkipped: minSkipped.value, maxSkipped: maxSkipped.value,
            minBatches: minBatches.value, maxBatches: maxBatches.value,
            trendWindow: trendWindow.value, trendMetric: trendMetric.value, search: search.value },
        };
      }
      const entry = presets.getEntries().find(item => `preset:${encodeURIComponent(item.name)}` === selection);
      return entry ? { kind: 'preset', values: { ...entry.values } } : null;
    }

    function presetComparisonData() {
      if (presetComparisonBase.value === presetComparisonTarget.value) return null;
      const base = comparisonSide(presetComparisonBase.value);
      const target = comparisonSide(presetComparisonTarget.value);
      if (!base || !target) return null;
      const baseCriteria = criteriaFromPreset(base.values);
      const targetCriteria = criteriaFromPreset(target.values);
      if (invalidCriteria(baseCriteria) || invalidCriteria(targetCriteria)) return null;
      const baseline = summarizePreset(baseCriteria);
      const comparison = summarizePreset(targetCriteria);
      const metrics = ['records', 'total_batches', 'full_batches', 'partial_batches', 'total_restored_items', 'total_skipped_items'];
      return {
        schema: 'subhub.report-template-undo-export-preset-comparison.v2', version: 2,
        generated_at_utc: new Date().toISOString(), retention_limit: UNDO_EXPORT_HISTORY_LIMIT,
        baseline_source: base.kind, comparison_source: target.kind,
        baseline_filter: { ...base.values }, comparison_filter: { ...target.values }, baseline, comparison,
        delta: Object.fromEntries(metrics.map(key => [key, comparison[key] - baseline[key]])),
      };
    }

    function renderPresetComparison() {
      const entries = presets.getEntries();
      const selectedBase = presetComparisonBase.value;
      const selectedTarget = presetComparisonTarget.value;
      const options = [['', entries.length ? '选择条件' : '暂无已保存预设'], [CURRENT_FILTER_VALUE, '当前未保存条件'],
        ...entries.map(entry => [`preset:${encodeURIComponent(entry.name)}`, entry.name])];
      for (const picker of [presetComparisonBase, presetComparisonTarget]) {
        picker.replaceChildren(...options.map(([value, text]) => {
          const option = create('option');
          option.value = value;
          option.textContent = text;
          return option;
        }));
      }
      const validSelection = value => value === CURRENT_FILTER_VALUE || entries.some(entry => `preset:${encodeURIComponent(entry.name)}` === value);
      presetComparisonBase.value = validSelection(selectedBase) ? selectedBase : CURRENT_FILTER_VALUE;
      presetComparisonTarget.value = validSelection(selectedTarget) && selectedTarget !== presetComparisonBase.value
        ? selectedTarget : [CURRENT_FILTER_VALUE, ...entries.map(entry => `preset:${encodeURIComponent(entry.name)}`)]
          .find(value => value !== presetComparisonBase.value) || '';
      const report = presetComparisonData();
      presetComparisonRows.replaceChildren();
      presetComparisonJson.disabled = presetComparisonCsv.disabled = !current() || !report;
      if (!report) {
        presetComparisonBase.disabled = presetComparisonTarget.disabled = !records.length;
        presetComparisonStatus.textContent = entries.length
          ? '请选择当前条件和一套不同的统计预设，或选择两套不同的已保存预设。'
          : '先保存至少一套统计预设，再与当前未保存条件进行对照。';
        return;
      }
      presetComparisonBase.disabled = presetComparisonTarget.disabled = false;
      const labels = [
        ['符合条件的记录', 'records'], ['撤销批次', 'total_batches'], ['完整撤销批次', 'full_batches'],
        ['部分撤销批次', 'partial_batches'], ['恢复项目', 'total_restored_items'], ['跳过项目', 'total_skipped_items'],
      ];
      for (const [label, key] of labels) {
        const term = create('dt');
        term.textContent = label;
        const value = create('dd');
        const difference = report.delta[key];
        value.textContent = `${report.baseline[key]} → ${report.comparison[key]}（${difference > 0 ? '+' : ''}${difference}）`;
        presetComparisonRows.append(term, value);
      }
      const label = value => value === CURRENT_FILTER_VALUE ? '当前未保存条件'
        : entries.find(entry => `preset:${encodeURIComponent(entry.name)}` === value)?.name || '已保存预设';
      presetComparisonStatus.textContent = `${label(presetComparisonBase.value)} 对比 ${label(presetComparisonTarget.value)} · 仅基于本页最多 ${UNDO_EXPORT_HISTORY_LIMIT} 条留存汇总，名称不进入导出。`;
    }

    function exportPresetComparison(format) {
      const button = format === 'json' ? presetComparisonJson : presetComparisonCsv;
      const report = presetComparisonData();
      if (!ready(button) || !report) return;
      const toCsv = data => {
        const metrics = [['records', '符合条件的记录'], ['total_batches', '撤销批次'], ['full_batches', '完整撤销批次'],
          ['partial_batches', '部分撤销批次'], ['total_restored_items', '恢复项目'], ['total_skipped_items', '跳过项目']];
        const columns = ['schema', 'version', 'baseline_source', 'comparison_source', 'metric', 'baseline', 'comparison', 'delta', 'baseline_filter_json', 'comparison_filter_json', 'retention_limit'];
        return `\ufeff${columns.join(',')}\r\n${metrics.map(([key, label]) => [data.schema, data.version, data.baseline_source, data.comparison_source,
          label, data.baseline[key], data.comparison[key], data.delta[key], JSON.stringify(data.baseline_filter), JSON.stringify(data.comparison_filter), data.retention_limit]
          .map(csvCell).join(',')).join('\r\n')}\r\n`;
      };
      try {
        const started = downloadExport(format, report, 'subhub-report-template-undo-export-preset-comparison', toCsv);
        presetComparisonStatus.textContent = started ? `已发起统计条件对照 ${format.toUpperCase()} 下载；不包含预设名称。` : '当前浏览器不支持预设对照下载。';
      } catch {
        presetComparisonStatus.textContent = '统计预设对照导出失败，请检查浏览器下载权限后重试。';
      }
    }

    refreshPresetComparison = renderPresetComparison;
    renderPresetComparison();

    function retainedRows(visible) {
      return visible.map(record => ({
        exported_at_utc: new Date(record.at).toISOString(),
        format: record.format,
        result: record.result,
        ...record.counts,
      }));
    }

    let comparisonRecords = [];
    let comparisonBaseRecord = null;
    let comparisonTargetRecord = null;
    const comparisonMetrics = [
      ['total_batches', '撤销批次'], ['full_batches', '完整撤销批次'], ['partial_batches', '部分撤销批次'],
      ['total_restored_items', '恢复项目'], ['total_skipped_items', '跳过项目'],
    ];

    function comparisonLabel(record) {
      return `${new Date(record.at).toISOString().replace('T', ' ').replace('.000Z', ' UTC')} · ${record.format.toUpperCase()} · ${record.result === 'partial' ? '含跳过项' : '完整'}`;
    }

    function comparisonReport(visible = comparisonRecords) {
      if (!comparisonBaseRecord || !comparisonTargetRecord || comparisonBaseRecord === comparisonTargetRecord ||
          !visible.includes(comparisonBaseRecord) || !visible.includes(comparisonTargetRecord)) return null;
      const values = record => Object.fromEntries(comparisonMetrics.map(([key]) => [key, record.counts[key]]));
      const base = values(comparisonBaseRecord);
      const target = values(comparisonTargetRecord);
      return { schema: UNDO_EXPORT_COMPARISON_SCHEMA, version: 1,
        baseline: { exported_at_utc: new Date(comparisonBaseRecord.at).toISOString(), format: comparisonBaseRecord.format,
          result: comparisonBaseRecord.result, counts: base },
        comparison: { exported_at_utc: new Date(comparisonTargetRecord.at).toISOString(), format: comparisonTargetRecord.format,
          result: comparisonTargetRecord.result, counts: target },
        delta: Object.fromEntries(comparisonMetrics.map(([key]) => [key, target[key] - base[key]])) };
    }

    function renderExportComparison(visible) {
      comparisonRecords = visible;
      if (!visible.includes(comparisonBaseRecord)) comparisonBaseRecord = visible[1] || null;
      if (!visible.includes(comparisonTargetRecord) || comparisonTargetRecord === comparisonBaseRecord) {
        comparisonTargetRecord = visible.find(record => record !== comparisonBaseRecord) || null;
      }
      for (const [select, selected] of [[comparisonBase, comparisonBaseRecord], [comparisonTarget, comparisonTargetRecord]]) {
        select.replaceChildren(...visible.map((record, index) => {
          const option = create('option');
          option.value = String(index);
          option.textContent = comparisonLabel(record);
          return option;
        }));
        select.disabled = visible.length < 2;
        select.value = selected ? String(visible.indexOf(selected)) : '';
      }
      const report = comparisonReport(visible);
      comparisonJson.disabled = comparisonCsv.disabled = !current() || !report;
      if (!report) {
        comparisonRows.replaceChildren();
        comparisonStatus.textContent = visible.length < 2
          ? '至少需要两条符合当前筛选的留存记录才能比较。'
          : '请选择两条不同的留存记录。';
        return;
      }
      comparisonRows.replaceChildren(...comparisonMetrics.map(([key, label]) => {
        const term = create('dt');
        term.textContent = label;
        const value = create('dd');
        const difference = report.delta[key];
        value.textContent = `${report.baseline.counts[key]} → ${report.comparison.counts[key]}（${difference > 0 ? '+' : ''}${difference}）`;
        return [term, value];
      }).flat());
      comparisonStatus.textContent = `基准 ${comparisonLabel(comparisonBaseRecord)}；对比 ${comparisonLabel(comparisonTargetRecord)}。差值为“对比 − 基准”，只使用留存汇总。`;
    }

    function exportComparison(format) {
      const button = format === 'json' ? comparisonJson : comparisonCsv;
      const criteria = selected();
      const visible = invalidCriteria(criteria) ? [] : records.filter(record => matching(record, criteria));
      const report = comparisonReport(visible);
      if (!current() || button.disabled || !button.isConnected || !report) return;
      const toCsv = data => {
        const columns = ['metric', 'baseline', 'comparison', 'delta'];
        const cell = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
        const rows = comparisonMetrics.map(([key, label]) => [label, data.baseline.counts[key], data.comparison.counts[key], data.delta[key]]);
        return `\ufeff${columns.join(',')}\r\n${rows.map(row => row.map(cell).join(',')).join('\r\n')}\r\n`;
      };
      try {
        const started = downloadExport(format, report, 'subhub-report-template-undo-export-comparison', toCsv);
        comparisonStatus.textContent = started ? `已发起两条留存导出汇总对比 ${format.toUpperCase()} 下载。` : '当前浏览器不支持对比下载。';
      } catch {
        comparisonStatus.textContent = '导出历史对比失败，请检查浏览器下载权限后重试。';
      }
    }

    const savedComparisonKey = presetKey ? `${presetKey}.saved-comparisons.v1` : '';
    const savedComparisonMetrics = ['total_batches', 'full_batches', 'partial_batches', 'total_restored_items', 'total_skipped_items'];
    let savedComparisonRecords = [];
    let savedComparisonSnapshot;
    let savedComparisonPending = null;

    function validSavedComparisonSide(side) {
      return side && Object.keys(side).sort().join(',') === ['exported_at_utc', 'format', 'result', 'counts'].sort().join(',') &&
        typeof side.exported_at_utc === 'string' && Number.isFinite(Date.parse(side.exported_at_utc)) &&
        new Date(side.exported_at_utc).toISOString() === side.exported_at_utc &&
        ['json', 'csv'].includes(side.format) && ['full', 'partial'].includes(side.result) &&
        side.counts && Object.keys(side.counts).sort().join(',') === [...savedComparisonMetrics].sort().join(',') &&
        savedComparisonMetrics.every(key => integer(side.counts[key])) &&
        side.counts.full_batches + side.counts.partial_batches === side.counts.total_batches &&
        (side.result === 'partial') === (side.counts.total_skipped_items > 0);
    }

    function validSavedComparisons(entries) {
      if (!Array.isArray(entries) || entries.length > UNDO_EXPORT_SAVED_COMPARISONS_LIMIT) return false;
      const names = new Set();
      return entries.every(entry => {
        if (!entry || Object.keys(entry).sort().join(',') !== ['name', 'created_at_utc', 'baseline', 'comparison', 'delta'].sort().join(',') ||
            !entry.name || entry.name !== safeReportTemplateName(entry.name) || entry.name.length > 32 || names.has(entry.name.toLocaleLowerCase()) ||
            typeof entry.created_at_utc !== 'string' || !Number.isFinite(Date.parse(entry.created_at_utc)) ||
            new Date(entry.created_at_utc).toISOString() !== entry.created_at_utc || !validSavedComparisonSide(entry.baseline) ||
            !validSavedComparisonSide(entry.comparison) || !entry.delta ||
            Object.keys(entry.delta).sort().join(',') !== [...savedComparisonMetrics].sort().join(',') ||
            savedComparisonMetrics.some(key => entry.delta[key] !== entry.comparison.counts[key] - entry.baseline.counts[key])) return false;
        names.add(entry.name.toLocaleLowerCase());
        return true;
      });
    }

    function readSavedComparisons(message = '') {
      try {
        if (!savedComparisonKey) throw new Error();
        const raw = globalThis.localStorage.getItem(savedComparisonKey);
        if (raw === null) {
          savedComparisonSnapshot = null;
          savedComparisonRecords = [];
        } else {
          if (typeof raw !== 'string' || raw.length > UNDO_EXPORT_SAVED_COMPARISONS_SIZE) throw new Error();
          const data = JSON.parse(raw);
          if (!data || Object.keys(data).length !== 2 || data.schema !== UNDO_EXPORT_SAVED_COMPARISONS_SCHEMA ||
              !validSavedComparisons(data.entries)) throw new Error();
          savedComparisonSnapshot = raw;
          savedComparisonRecords = data.entries;
        }
      } catch {
        savedComparisonSnapshot = undefined;
        savedComparisonRecords = [];
      }
      renderSavedComparisons(message);
    }

    function selectedSavedComparison() {
      return savedComparisonRecords.find(entry => entry.name === savedComparisonPicker.value);
    }

    function renderSavedComparisons(message = '') {
      if (!current()) {
        savedComparisonPicker.replaceChildren();
        savedComparisonRows.replaceChildren();
        savedComparisonSave.disabled = savedComparisonRename.disabled = savedComparisonDelete.disabled = savedComparisonClear.disabled = true;
        savedComparisonRefresh.disabled = !savedComparisonKey;
        savedComparisonStatus.textContent = '当前账号不可用；本机已保存对比已隐藏。';
        return;
      }
      const selection = savedComparisonPicker.value;
      savedComparisonPicker.replaceChildren(...[['', savedComparisonRecords.length ? '选择已保存对比' : '暂无已保存对比'],
        ...savedComparisonRecords.map(entry => [entry.name, `${entry.name} · ${entry.created_at_utc.slice(0, 16).replace('T', ' ')} UTC`])]
        .map(([value, text]) => {
          const option = create('option');
          option.value = value;
          option.textContent = text;
          return option;
        }));
      savedComparisonPicker.value = savedComparisonRecords.some(entry => entry.name === selection) ? selection : '';
      const entry = selectedSavedComparison();
      const locked = savedComparisonSnapshot === undefined || !savedComparisonKey;
      const currentReport = comparisonReport();
      const draft = safeReportTemplateName(savedComparisonName.value);
      const duplicate = savedComparisonRecords.some(record => record.name.toLocaleLowerCase() === draft.toLocaleLowerCase() && record !== entry);
      savedComparisonSave.disabled = locked || !current() || !currentReport || !draft || duplicate ||
        savedComparisonRecords.length >= UNDO_EXPORT_SAVED_COMPARISONS_LIMIT;
      savedComparisonRename.disabled = locked || !entry || !draft || duplicate || draft === entry?.name;
      savedComparisonDelete.disabled = locked || !entry;
      savedComparisonRefresh.disabled = !savedComparisonKey;
      savedComparisonClear.disabled = locked || !savedComparisonRecords.length;
      savedComparisonCancel.hidden = savedComparisonCancel.disabled = !savedComparisonPending;
      savedComparisonDelete.textContent = savedComparisonPending?.kind === 'delete' ? '确认删除对比' : '删除对比';
      savedComparisonClear.textContent = savedComparisonPending?.kind === 'clear' ? '确认清空对比' : '清空已保存对比';
      savedComparisonRows.replaceChildren();
      if (entry) {
        for (const [key, label] of comparisonMetrics) {
          const term = create('dt');
          term.textContent = label;
          const value = create('dd');
          const difference = entry.delta[key];
          value.textContent = `${entry.baseline.counts[key]} → ${entry.comparison.counts[key]}（${difference > 0 ? '+' : ''}${difference}）`;
          savedComparisonRows.append(term, value);
        }
      }
      savedComparisonStatus.textContent = locked ? '本机对比存档无法读取或格式无效，原存档保留且不能覆盖。'
        : message || (savedComparisonPending ? '请确认本机对比管理操作，按 Esc 可取消。'
          : entry ? `已载入“${entry.name}”的汇总差值。保存时间 ${entry.created_at_utc}。`
            : savedComparisonRecords.length ? `本机保存 ${savedComparisonRecords.length}/${UNDO_EXPORT_SAVED_COMPARISONS_LIMIT} 份对比；请选择记录查看或管理。`
              : '保存当前的基准/对比选择后，可在筛选或清空历史后继续查看。');
    }

    function writeSavedComparisons(next, message) {
      if (!current() || savedComparisonSnapshot === undefined || !savedComparisonKey || !validSavedComparisons(next)) {
        renderSavedComparisons('对比存档无效、容量不足或账号不可用；本机原存档保持不变。');
        return false;
      }
      const serialized = JSON.stringify({ schema: UNDO_EXPORT_SAVED_COMPARISONS_SCHEMA, entries: next });
      if (serialized.length > UNDO_EXPORT_SAVED_COMPARISONS_SIZE) {
        renderSavedComparisons('本机对比存档超过容量上限；原存档保持不变。');
        return false;
      }
      try {
        if (globalThis.localStorage.getItem(savedComparisonKey) !== savedComparisonSnapshot) {
          savedComparisonPending = null;
          renderSavedComparisons('检测到其他标签页更改本机对比；未覆盖存档，请重新读取。');
          return false;
        }
        globalThis.localStorage.setItem(savedComparisonKey, serialized);
        savedComparisonSnapshot = serialized;
        savedComparisonRecords = next;
        savedComparisonPending = null;
        renderSavedComparisons(message);
        return true;
      } catch {
        renderSavedComparisons('本机保存失败，原对比存档保持不变。请检查浏览器存储权限。');
        return false;
      }
    }

    function comparisonSnapshot(report, name) {
      const copySide = side => ({ exported_at_utc: side.exported_at_utc, format: side.format, result: side.result,
        counts: Object.fromEntries(savedComparisonMetrics.map(key => [key, side.counts[key]])) });
      return { name, created_at_utc: new Date().toISOString(), baseline: copySide(report.baseline),
        comparison: copySide(report.comparison), delta: Object.fromEntries(savedComparisonMetrics.map(key => [key, report.delta[key]])) };
    }

    savedComparisonPicker.addEventListener('change', () => {
      if (!current()) return;
      savedComparisonPending = null;
      savedComparisonName.value = selectedSavedComparison()?.name || '';
      renderSavedComparisons();
    });
    savedComparisonName.addEventListener('input', () => {
      if (!savedComparisonPending) renderSavedComparisons();
    });
    savedComparisonSave.addEventListener('click', () => {
      const report = comparisonReport();
      const name = safeReportTemplateName(savedComparisonName.value);
      if (!ready(savedComparisonSave) || !report || !name || name.length > 32 || savedComparisonRecords.length >= UNDO_EXPORT_SAVED_COMPARISONS_LIMIT) return;
      if (savedComparisonRecords.some(entry => entry.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
        renderSavedComparisons('已有同名对比，请使用不同名称或选择后重命名。');
        return;
      }
      writeSavedComparisons([comparisonSnapshot(report, name), ...savedComparisonRecords], `已保存“${name}”的汇总对比；不含记录 ID 或名称。`);
      savedComparisonPicker.value = name;
      renderSavedComparisons(savedComparisonStatus.textContent);
    });
    savedComparisonRename.addEventListener('click', () => {
      const entry = selectedSavedComparison();
      const name = safeReportTemplateName(savedComparisonName.value);
      if (!ready(savedComparisonRename) || !entry || !name || name.length > 32) return;
      writeSavedComparisons(savedComparisonRecords.map(item => item === entry ? { ...item, name } : item), `已将对比重命名为“${name}”。`);
      savedComparisonPicker.value = name;
      renderSavedComparisons(savedComparisonStatus.textContent);
    });
    savedComparisonDelete.addEventListener('click', () => {
      const entry = selectedSavedComparison();
      if (!ready(savedComparisonDelete) || !entry) return;
      if (savedComparisonPending?.kind !== 'delete' || savedComparisonPending.name !== entry.name) {
        savedComparisonPending = { kind: 'delete', name: entry.name };
        renderSavedComparisons(`再按一次确认删除“${entry.name}”；按 Esc 取消。`);
        savedComparisonDelete.focus();
        return;
      }
      writeSavedComparisons(savedComparisonRecords.filter(item => item !== entry), `已删除“${entry.name}”；仅删除本机保存的对比。`);
      savedComparisonPicker.value = '';
      renderSavedComparisons(savedComparisonStatus.textContent);
    });
    savedComparisonClear.addEventListener('click', () => {
      if (!ready(savedComparisonClear)) return;
      if (savedComparisonPending?.kind !== 'clear') {
        savedComparisonPending = { kind: 'clear' };
        renderSavedComparisons(`确认清空全部 ${savedComparisonRecords.length} 份已保存对比？当前导出历史不变。`);
        savedComparisonCancel.focus();
        return;
      }
      writeSavedComparisons([], '已清空本机保存的对比；导出历史不变。');
      savedComparisonPicker.value = '';
      renderSavedComparisons(savedComparisonStatus.textContent);
    });
    savedComparisonCancel.addEventListener('click', () => {
      if (!ready(savedComparisonCancel)) return;
      savedComparisonPending = null;
      renderSavedComparisons('已取消本机对比管理操作。');
      savedComparisonClear.focus();
    });
    savedComparisonRefresh.addEventListener('click', () => {
      if (current() && savedComparisonRefresh.isConnected) readSavedComparisons('已重新读取本机对比；当前筛选和留存历史不变。');
    });
    savedComparison.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || !savedComparisonPending) return;
      event.preventDefault();
      event.stopPropagation();
      savedComparisonPending = null;
      renderSavedComparisons('已取消本机对比管理操作。');
      savedComparisonClear.focus();
    });

    function trendRowsFor(visible) {
      const days = Number(trendWindow.value);
      if (!visible.length || ![7, 30].includes(days)) return [];
      const anchor = Math.max(...visible.map(record => Date.parse(new Date(record.at).toISOString().slice(0, 10) + 'T00:00:00.000Z')));
      const byDate = new Map();
      for (const record of visible) {
        const date = new Date(record.at).toISOString().slice(0, 10);
        const row = byDate.get(date) || { json: 0, csv: 0, full: 0, partial: 0, total: 0, restored_items: 0, skipped_items: 0 };
        row[record.format] += 1;
        row[record.result] += 1;
        row.total += 1;
        row.restored_items += record.counts.total_restored_items;
        row.skipped_items += record.counts.total_skipped_items;
        byDate.set(date, row);
      }
      return Array.from({ length: days }, (_, index) => {
        const date = new Date(anchor - (days - index - 1) * DAY).toISOString().slice(0, 10);
        return { date_utc: date, ...(byDate.get(date) || { json: 0, csv: 0, full: 0, partial: 0, total: 0, restored_items: 0, skipped_items: 0 }) };
      });
    }

    function periodTotals(visible, start, end) {
      const selectedRecords = visible.filter(record => record.at >= start && record.at < end);
      return selectedRecords.reduce((totals, record) => {
        totals[record.format] += 1;
        totals[record.result] += 1;
        totals.total += 1;
        for (const key of ['total_batches', 'full_batches', 'partial_batches', 'total_restored_items', 'total_skipped_items']) {
          totals[key] += record.counts[key];
        }
        return totals;
      }, { records: selectedRecords.length, json: 0, csv: 0, full: 0, partial: 0, total: 0,
        total_batches: 0, full_batches: 0, partial_batches: 0, total_restored_items: 0, total_skipped_items: 0 });
    }

    function periodComparisonData(visible) {
      if (!visible.length || ![7, 30].includes(Number(trendWindow.value))) return null;
      const days = Number(trendWindow.value);
      const anchor = Math.max(...visible.map(record => Date.parse(new Date(record.at).toISOString().slice(0, 10) + 'T00:00:00.000Z')));
      const currentStart = anchor - (days - 1) * DAY;
      const previousStart = currentStart - days * DAY;
      const previous = periodTotals(visible, previousStart, currentStart);
      const current = periodTotals(visible, currentStart, anchor + DAY);
      const metric = ['total', 'partial', 'restored_items', 'skipped_items'].includes(trendMetric.value) ? trendMetric.value : 'total';
      const metricField = new Map([['total', 'total'], ['partial', 'partial'], ['restored_items', 'total_restored_items'], ['skipped_items', 'total_skipped_items']]).get(metric);
      const differenceKeys = ['total_batches', 'full_batches', 'partial_batches', 'total_restored_items', 'total_skipped_items'];
      return {
        schema: 'subhub.report-template-undo-export-period-comparison.v1', version: 1,
        window_days: days, metric, generated_at_utc: new Date().toISOString(), retention_limit: UNDO_EXPORT_HISTORY_LIMIT,
        sampling: '仅比较本页面板仍保留且符合筛选的导出记录；无匹配记录的时段计为 0，不表示未保留历史的真实业务结果。',
        current_period: { from_utc: new Date(currentStart).toISOString().slice(0, 10), to_utc: new Date(anchor).toISOString().slice(0, 10), ...current },
        previous_period: { from_utc: new Date(previousStart).toISOString().slice(0, 10), to_utc: new Date(currentStart - DAY).toISOString().slice(0, 10), ...previous },
        filters: historyFilterExport(selected()),
        comparison: {
          metric_value: { previous: previous[metricField], current: current[metricField], delta: current[metricField] - previous[metricField] },
          deltas: Object.fromEntries(differenceKeys.map(key => [key, current[key] - previous[key]])),
        },
      };
    }

    function renderPeriodComparison(visible) {
      const report = periodComparisonData(visible);
      periodComparisonRows.replaceChildren();
      periodComparisonJson.disabled = periodComparisonCsv.disabled = !current() || !report;
      if (!report) {
        periodComparisonStatus.textContent = '当前筛选没有留存记录，无法对照相邻周期。';
        return;
      }
      const metricLabel = new Map([['total', '下载次数'], ['partial', '含跳过下载'], ['restored_items', '恢复项'], ['skipped_items', '跳过项']]).get(report.metric);
      for (const [label, values] of [
        ['前一周期', report.previous_period], ['当前周期', report.current_period],
        [`${metricLabel}差值`, report.comparison.metric_value],
      ]) {
        const term = create('dt');
        term.textContent = label;
        const value = create('dd');
        value.textContent = label === `${metricLabel}差值`
          ? `${values.previous} → ${values.current}（${values.delta > 0 ? '+' : ''}${values.delta}）`
          : `${values.from_utc} 至 ${values.to_utc} UTC · ${values.records} 条留存记录 · ${values[report.metric === 'restored_items' ? 'total_restored_items' : report.metric === 'skipped_items' ? 'total_skipped_items' : report.metric]}`;
        periodComparisonRows.append(term, value);
      }
      periodComparisonStatus.textContent = `${report.window_days} 日窗口 · ${report.sampling}`;
    }

    function exportPeriodComparison(format) {
      const button = format === 'json' ? periodComparisonJson : periodComparisonCsv;
      const criteria = selected();
      const visible = invalidCriteria(criteria) ? [] : records.filter(record => matching(record, criteria));
      const report = periodComparisonData(visible);
      if (!ready(button) || !report) return;
      const toCsv = data => {
        const metrics = [
          ['records', '留存记录'], ['json', 'JSON 下载'], ['csv', 'CSV 下载'], ['total_batches', '撤销批次'],
          ['full_batches', '完整撤销批次'], ['partial_batches', '部分撤销批次'],
          ['total_restored_items', '恢复项目'], ['total_skipped_items', '跳过项目'],
        ];
        const columns = ['schema', 'version', 'window_days', 'metric', 'period', 'from_utc', 'to_utc', 'measure', 'previous', 'current', 'delta',
          'filter_format', 'filter_result', 'filter_from_utc', 'filter_to_utc', 'filter_time_window', 'filter_window_start_utc', 'filter_window_end_utc', 'filter_min_restored', 'filter_max_restored',
          'filter_min_skipped', 'filter_max_skipped', 'filter_min_batches', 'filter_max_batches', 'filter_search_applied', 'retention_note'];
        const filterFields = [data.filters.format, data.filters.result, data.filters.from_utc, data.filters.to_utc,
          data.filters.time_window || '', data.filters.window_start_utc || '', data.filters.window_end_utc || '',
          data.filters.min_restored_items, data.filters.max_restored_items, data.filters.min_skipped_items, data.filters.max_skipped_items,
          data.filters.min_total_batches, data.filters.max_total_batches, data.filters.search_applied];
        const rows = metrics.map(([key, label]) => [data.schema, data.version, data.window_days, data.metric, label,
          data.previous_period.from_utc, data.current_period.to_utc, label,
          data.previous_period[key] ?? 0, data.current_period[key] ?? 0,
          (data.current_period[key] ?? 0) - (data.previous_period[key] ?? 0), ...filterFields, data.sampling]);
        return `\ufeff${columns.join(',')}\r\n${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
      };
      try {
        const started = downloadExport(format, report, 'subhub-report-template-undo-export-period-comparison', toCsv);
        periodComparisonStatus.textContent = started ? `已发起相邻 ${report.window_days} 日周期对照 ${format.toUpperCase()} 下载；仅含本页留存汇总。` : '当前浏览器不支持周期对照下载。';
      } catch {
        periodComparisonStatus.textContent = '周期对照导出失败，请检查浏览器下载权限后重试。';
      }
    }

    function historyAggregates(visible) {
      const recordsCount = visible.length;
      const fullRecords = visible.filter(record => record.result === 'full').length;
      const totals = {
        records: recordsCount,
        total_batches: visible.reduce((sum, record) => sum + record.counts.total_batches, 0),
        full_batches: visible.reduce((sum, record) => sum + record.counts.full_batches, 0),
        partial_batches: visible.reduce((sum, record) => sum + record.counts.partial_batches, 0),
        restored_items: visible.reduce((sum, record) => sum + record.counts.total_restored_items, 0),
        skipped_items: visible.reduce((sum, record) => sum + record.counts.total_skipped_items, 0),
      };
      const average = value => recordsCount ? Math.round(value / recordsCount * 100) / 100 : 0;
      return { ...totals,
        partial_rate_percent: recordsCount ? Math.round((recordsCount - fullRecords) / recordsCount * 10000) / 100 : 0,
        average_batches_per_record: average(totals.total_batches),
        average_restored_items_per_record: average(totals.restored_items),
        average_skipped_items_per_record: average(totals.skipped_items) };
    }

    function exportHistory(format, button) {
      if (!ready(button)) return;
      const criteria = selected();
      const invalidRange = invalidCriteria(criteria);
      const visible = invalidRange ? [] : records.filter(record => matching(record, criteria));
      if (!visible.length) return;
      const data = {
        schema: UNDO_EXPORT_HISTORY_SCHEMA,
        version: 3,
        generated_at_utc: new Date().toISOString(),
        retention_limit: UNDO_EXPORT_HISTORY_LIMIT,
        filters: historyFilterExport(criteria),
        filtered_totals: historyAggregates(visible),
        records: retainedRows(visible),
      };
      try {
        const started = downloadExport(format, data, 'subhub-report-template-undo-export-history', undoExportHistoryCsv);
        historyExportStatus.textContent = started ? `已导出筛选内 ${visible.length} 条本页留存记录；不包含账号或批次标识。` : '当前浏览器不支持文件下载。';
      } catch {
        historyExportStatus.textContent = '留存记录导出失败，请检查浏览器下载权限后重试。';
      }
    }

    function exportSelectedHistory(format, button) {
      const selected = records.filter(record => selectedExportRecords.has(record));
      if (!ready(button) || !selected.length) return;
      const data = {
        schema: UNDO_EXPORT_HISTORY_SCHEMA,
        version: 3,
        generated_at_utc: new Date().toISOString(),
        retention_limit: UNDO_EXPORT_HISTORY_LIMIT,
        filters: { format: 'selected', result: 'selected', from_utc: null, to_utc: null,
          min_restored_items: null, max_restored_items: null, min_skipped_items: null, max_skipped_items: null,
          min_total_batches: null, max_total_batches: null, search_applied: false, selection_scope: 'manual' },
        filtered_totals: historyAggregates(selected),
        records: retainedRows(selected),
      };
      try {
        const started = downloadExport(format, data, 'subhub-report-template-undo-export-selected', undoExportHistoryCsv);
        historyExportStatus.textContent = started
          ? `已发起所选 ${selected.length} 条留存记录 ${format.toUpperCase()} 下载；记录不含账号或批次标识。`
          : '当前浏览器不支持文件下载。';
      } catch {
        historyExportStatus.textContent = '所选留存记录导出失败，请检查浏览器下载权限后重试。';
      }
    }

    function renderSelectedHistory(visible) {
      const retained = new Set(records);
      selectedExportRecords = new Set([...selectedExportRecords].filter(record => retained.has(record)));
      const selected = records.filter(record => selectedExportRecords.has(record));
      const visibleSelected = visible.filter(record => selectedExportRecords.has(record)).length;
      selectedRecordsStatus.textContent = selected.length
        ? `已选 ${selected.length}/${records.length} 条留存记录（当前筛选内 ${visibleSelected} 条）；选择跨筛选保留。`
        : `未选择留存记录 · 当前筛选 ${visible.length}/${records.length} 条。`;
      selectVisible.disabled = !current() || !visible.length || visible.every(record => selectedExportRecords.has(record));
      clearSelection.disabled = !current() || !selected.length;
      exportSelectedJson.disabled = exportSelectedCsv.disabled = !current() || !selected.length;
      removeSelected.disabled = !current() || !selected.length || Boolean(pendingExportRemoval);
      confirmRemoveSelected.hidden = cancelRemoveSelected.hidden = !pendingExportRemoval;
      confirmRemoveSelected.disabled = !current() || !pendingExportRemoval ||
        pendingExportRemoval.size !== selected.length || [...pendingExportRemoval].some(record => !selectedExportRecords.has(record) || !retained.has(record));
      cancelRemoveSelected.disabled = !current() || !pendingExportRemoval;
      for (const [index, record] of records.entries()) {
        const choice = list.querySelector(`[data-source-card-read="share-template-bulk-history-undo-exports-item-${index}"]`);
        if (choice) choice.checked = selectedExportRecords.has(record);
      }
    }

    function exportBreakdownData(visible) {
      const summary = historyAggregates(visible);
      const percent = (part, total) => total ? Math.round(part / total * 10000) / 100 : 0;
      const combinations = [
        ['json', 'full'], ['json', 'partial'], ['csv', 'full'], ['csv', 'partial'],
      ];
      const rows = combinations.map(([format, outcome]) => {
        const matches = visible.filter(record => record.format === format && record.result === outcome);
        const formatCount = visible.filter(record => record.format === format).length;
        const totals = historyAggregates(matches);
        return {
          format,
          result: outcome,
          records: matches.length,
          total_batches: totals.total_batches,
          total_restored_items: totals.restored_items,
          total_skipped_items: totals.skipped_items,
          filtered_share_percent: percent(matches.length, visible.length),
          format_share_percent: percent(matches.length, formatCount),
          average_batches_per_record: totals.average_batches_per_record,
          average_restored_items_per_record: totals.average_restored_items_per_record,
          average_skipped_items_per_record: totals.average_skipped_items_per_record,
        };
      });
      const byDate = new Map();
      for (const record of visible) {
        const date = new Date(record.at).toISOString().slice(0, 10);
        const day = byDate.get(date) || { date_utc: date, records: 0, json: 0, csv: 0, full: 0, partial: 0,
          total_batches: 0, restored_items: 0, skipped_items: 0 };
        day.records++;
        day[record.format]++;
        day[record.result]++;
        day.total_batches += record.counts.total_batches;
        day.restored_items += record.counts.total_restored_items;
        day.skipped_items += record.counts.total_skipped_items;
        byDate.set(date, day);
      }
      const dailyBreakdown = [...byDate.values()].sort((left, right) => left.date_utc.localeCompare(right.date_utc));
      const dailyCounts = dailyBreakdown.map(day => day.records).sort((left, right) => left - right);
      const medianDailyRecords = dailyCounts.length ? dailyCounts.length % 2
        ? dailyCounts[(dailyCounts.length - 1) / 2]
        : Math.round((dailyCounts[dailyCounts.length / 2 - 1] + dailyCounts[dailyCounts.length / 2]) / 2 * 100) / 100 : 0;
      const peakDailyRecords = Math.max(0, ...dailyCounts);
      const dailySummary = {
        date_basis: 'exported_at_utc',
        observed_days: dailyBreakdown.length,
        first_date_utc: dailyBreakdown[0]?.date_utc || null,
        last_date_utc: dailyBreakdown.at(-1)?.date_utc || null,
        span_days: dailyBreakdown.length
          ? Math.floor((Date.parse(`${dailyBreakdown.at(-1).date_utc}T00:00:00.000Z`) -
            Date.parse(`${dailyBreakdown[0].date_utc}T00:00:00.000Z`)) / DAY) + 1 : 0,
        average_records_per_observed_day: dailyBreakdown.length
          ? Math.round(visible.length / dailyBreakdown.length * 100) / 100 : 0,
        median_records_per_observed_day: medianDailyRecords,
        peak_records_per_observed_day: peakDailyRecords,
        peak_dates_utc: dailyBreakdown.filter(day => day.records === peakDailyRecords).map(day => day.date_utc),
        sampling: '仅统计筛选内仍留存的下载；未列日期可能因留存上限或筛选而缺少记录，不代表真实零活动。',
      };
      const criteria = selected();
      return {
        schema: 'subhub.report-template-undo-export-breakdown.v2',
        version: 2,
        generated_at_utc: new Date().toISOString(),
        retention_limit: UNDO_EXPORT_HISTORY_LIMIT,
        retained_records_total: records.length,
        filtered_records: visible.length,
        summary,
        daily_summary: dailySummary,
        daily_breakdown: dailyBreakdown,
        filters: historyFilterExport(criteria),
        rows,
      };
    }

    function renderBreakdown(visible) {
      const data = exportBreakdownData(visible);
      breakdownRows.replaceChildren();
      breakdownJson.disabled = breakdownCsv.disabled = !current() || !visible.length;
      if (!visible.length) {
        breakdownStatus.textContent = records.length ? '当前筛选没有留存记录；调整条件后可查看交叉统计。' : '暂无可统计的留存导出记录。';
        return;
      }
      for (const row of data.rows) {
        const term = create('dt');
        term.textContent = `${row.format.toUpperCase()} · ${row.result === 'full' ? '完整撤销' : '含跳过项'}`;
        const value = create('dd');
        value.textContent = `${row.records} 条（筛选 ${row.filtered_share_percent}% · 格式内 ${row.format_share_percent}%） · ${row.total_batches} 批 · 恢复 ${row.total_restored_items} 项 · 跳过 ${row.total_skipped_items} 项`;
        breakdownRows.append(term, value);
      }
      const daily = data.daily_summary;
      for (const [label, valueText] of [
        ['UTC 日期分布', `${daily.observed_days} 个有记录日 / ${daily.span_days} 日跨度 · ${daily.first_date_utc} 至 ${daily.last_date_utc}`],
        ['日记录量', `活跃日均 ${daily.average_records_per_observed_day} 条 · 中位 ${daily.median_records_per_observed_day} 条 · 峰值 ${daily.peak_records_per_observed_day} 条（${daily.peak_dates_utc.join('、')}）`],
      ]) {
        const term = create('dt');
        term.textContent = label;
        const value = create('dd');
        value.textContent = valueText;
        breakdownRows.append(term, value);
      }
      breakdownStatus.textContent = `当前筛选 ${visible.length}/${records.length} 条留存记录 · 含跳过率 ${data.summary.partial_rate_percent}% · 平均每条恢复 ${data.summary.average_restored_items_per_record} 项、跳过 ${data.summary.average_skipped_items_per_record} 项 · 日统计只比较有留存记录日期，不代表缺失日期为零 · 最多保留 ${UNDO_EXPORT_HISTORY_LIMIT} 次。`;
    }

    function exportBreakdown(format) {
      const button = format === 'json' ? breakdownJson : breakdownCsv;
      const criteria = selected();
      const visible = invalidCriteria(criteria) ? [] : records.filter(record => matching(record, criteria));
      if (!ready(button) || !visible.length) return;
      const data = exportBreakdownData(visible);
      const toCsv = report => {
        const columns = ['schema', 'version', 'format', 'result', 'records', 'filtered_share_percent', 'format_share_percent',
          'total_batches', 'total_restored_items', 'total_skipped_items', 'average_batches_per_record',
          'average_restored_items_per_record', 'average_skipped_items_per_record', 'summary_json', 'filters_json',
          'daily_summary_json', 'daily_breakdown_json', 'filtered_records', 'retained_records_total', 'retention_limit'];
        return `\ufeff${columns.join(',')}\r\n${report.rows.map(row => [report.schema, report.version, row.format, row.result,
          row.records, row.filtered_share_percent, row.format_share_percent, row.total_batches, row.total_restored_items,
          row.total_skipped_items, row.average_batches_per_record, row.average_restored_items_per_record,
          row.average_skipped_items_per_record, JSON.stringify(report.summary), JSON.stringify(report.filters),
          JSON.stringify(report.daily_summary), JSON.stringify(report.daily_breakdown),
          report.filtered_records, report.retained_records_total, report.retention_limit].map(csvCell).join(',')).join('\r\n')}\r\n`;
      };
      try {
        const started = downloadExport(format, data, 'subhub-report-template-undo-export-breakdown', toCsv);
        breakdownStatus.textContent = started ? `已发起筛选内 ${visible.length} 条留存记录的二维汇总下载；不含账号或批次标识。` : '当前浏览器不支持统计下载。';
      } catch {
        breakdownStatus.textContent = '筛选结果统计导出失败，请检查浏览器下载权限后重试。';
      }
    }

    function exportTrend(format, button) {
      if (!ready(button)) return;
      const criteria = selected();
      const invalidRange = invalidCriteria(criteria);
      const visible = invalidRange ? [] : records.filter(record => matching(record, criteria));
      const rows = trendRowsFor(visible);
      if (!rows.length) return;
      const data = {
        schema: UNDO_EXPORT_TREND_SCHEMA,
        version: 3,
        window_days: Number(trendWindow.value),
        anchor_date_utc: rows.at(-1).date_utc,
        metric: trendMetric.value,
        filters: historyFilterExport(criteria),
        retained_records: visible.length,
        rows,
      };
      try {
        const started = downloadExport(format, data, 'subhub-report-template-undo-export-trend', undoExportTrendCsv);
        trendStatus.textContent = started ? `已导出 ${data.window_days} 日 UTC 统计趋势，窗口以筛选结果最新留存日为止。` : '当前浏览器不支持文件下载。';
      } catch {
        trendStatus.textContent = '留存统计趋势导出失败，请检查浏览器下载权限后重试。';
      }
    }

    function render(message = '') {
      summary.textContent = `撤销统计导出历史 · ${records.length} 条`;
      const criteria = selected();
      const invalidRange = invalidCriteria(criteria);
      const timeWindowLabel = new Map([['custom', '自定义 UTC 日期'], ['24h', '最近 24 小时'], ['7d', '最近 7 天'], ['30d', '最近 30 天']]).get(criteria.window) || '时间范围无效';
      const searchQuery = typeof criteria.search === 'string' ? criteria.search.trim() : '';
      for (const input of inputs) input.disabled = !records.length;
      from.disabled = to.disabled = !records.length || criteria.window !== 'custom';
      searchClear.disabled = !records.length || !searchQuery;
      const terms = searchQuery.split(/\s+/).filter(Boolean);
      searchTerms.replaceChildren(...terms.map((term, index) => {
        const removeTerm = create('button');
        removeTerm.type = 'button';
        removeTerm.className = 'btn btn-ghost btn-sm source-card-undo-export-search-term';
        removeTerm.textContent = `${term} ×`;
        removeTerm.setAttribute('aria-label', `移除快速查找词 ${term}`);
        removeTerm.addEventListener('click', () => {
          if (!ready(removeTerm)) return;
          const nextTerms = search.value.trim().split(/\s+/).filter(Boolean);
          nextTerms.splice(index, 1);
          search.value = nextTerms.join(' ');
          presets.reset();
          render(nextTerms.length ? `已移除查找词“${term}”；其他筛选条件保持不变。` : '已清除快速查找；其他筛选条件保持不变。');
          search.focus();
        });
        return removeTerm;
      }));
      presets.panel.hidden = !records.length;
      resetFilters.disabled = clear.disabled = !records.length;
      trendWindow.disabled = historySort.disabled = historyExportStatus.hidden = !records.length;
      trendMetric.disabled = !records.length;
      clear.textContent = '清空全部导出历史';
      cancel.hidden = cancel.disabled = true;
      const visible = invalidRange ? [] : records.filter(record => matching(record, criteria));
      for (const button of historyExportButtons.values()) button.disabled = !visible.length;
      const trendData = trendRowsFor(visible);
      for (const button of trendExports.values()) button.disabled = !trendData.length;
      status.textContent = message || (!records.length ? '暂无撤销统计导出记录。'
        : invalidRange ? '日期范围无效或数量范围无效：检查 UTC 日期、非负整数，并确保最小值不大于最大值。'
          : visible.length ? `显示 ${visible.length}/${records.length} 条导出记录 · ${timeWindowLabel}${searchQuery ? ' · 已应用本地快速查找（下载不包含查找词）' : ''} · 当前按${new Map([['newest', '最新'], ['oldest', '最早'], ['restored', '恢复项数'], ['skipped', '跳过项数']]).get(historySort.value) || '最新'}排序 · 恢复 ${visible.reduce((sum, record) => sum + record.counts.total_restored_items, 0)} 项 · 跳过 ${visible.reduce((sum, record) => sum + record.counts.total_skipped_items, 0)} 项。`
            : criteria.format && !criteria.result && criteria.from === null && criteria.to === null &&
              criteria.minRestored === null && criteria.maxRestored === null && criteria.minSkipped === null && criteria.maxSkipped === null &&
              criteria.minBatches === null && criteria.maxBatches === null
              ? '此格式暂无导出记录，请调整筛选。' : '当前筛选暂无导出记录，请调整筛选。');
      list.replaceChildren();
      const listed = [...visible];
      if (historySort.value === 'oldest') listed.reverse();
      else if (historySort.value === 'restored') listed.sort((left, right) => right.counts.total_restored_items - left.counts.total_restored_items || right.at - left.at);
      else if (historySort.value === 'skipped') listed.sort((left, right) => right.counts.total_skipped_items - left.counts.total_skipped_items || right.at - left.at);
      for (const record of listed) {
        const row = create('li');
        const format = create('strong');
        format.textContent = record.format.toUpperCase();
        const counts = create('span');
        counts.textContent = record.summary;
        const choice = create('input');
        const recordIndex = records.indexOf(record);
        choice.type = 'checkbox';
        choice.checked = selectedExportRecords.has(record);
        choice.dataset.sourceCardRead = `share-template-bulk-history-undo-exports-item-${recordIndex}`;
        choice.setAttribute('aria-label', `选择 ${record.format.toUpperCase()} ${new Date(record.at).toISOString()} 导出历史`);
        choice.addEventListener('change', () => {
          if (!ready(choice)) return;
          pendingExportRemoval = null;
          if (choice.checked) selectedExportRecords.add(record);
          else selectedExportRecords.delete(record);
          render();
          list.querySelector(`[data-source-card-read="share-template-bulk-history-undo-exports-item-${recordIndex}"]`)?.focus();
        });
        row.append(format, historyTime(record.at), counts, choice);
        list.appendChild(row);
      }
      renderSelectedHistory(visible);
      renderExportComparison(visible);
      renderBreakdown(visible);
      renderPeriodComparison(visible);
      trendRows.replaceChildren();
      if (!trendData.length) trendStatus.textContent = records.length && !visible.length
        ? '当前筛选没有可绘制的留存数据。' : '导出撤销统计后，可查看本页最近 7 或 30 个留存日。';
      else {
        const metric = ['total', 'partial', 'restored_items', 'skipped_items'].includes(trendMetric.value) ? trendMetric.value : 'total';
        const maximum = Math.max(1, ...trendData.map(row => row[metric]));
        for (const item of trendData) {
          const row = create('li');
          row.setAttribute('role', 'listitem');
          const date = create('time');
          date.dateTime = item.date_utc;
          date.textContent = `${item.date_utc} UTC`;
          const counts = create('span');
          counts.textContent = `${item.total} 次 · JSON ${item.json} · CSV ${item.csv} · 完整 ${item.full} · 含跳过 ${item.partial} · 恢复 ${item.restored_items} 项 · 跳过 ${item.skipped_items} 项`;
          const bar = create('span');
          bar.className = 'source-card-undo-export-trend-bar';
          bar.setAttribute('aria-hidden', 'true');
          bar.style.width = `${Math.round(item[metric] / maximum * 100)}%`;
          row.append(date, counts, bar);
          trendRows.appendChild(row);
        }
        const metricLabel = new Map([['total', '下载次数'], ['partial', '含跳过下载'], ['restored_items', '恢复项'], ['skipped_items', '跳过项']]).get(metric);
        trendStatus.textContent = `${trendData[0].date_utc} 至 ${trendData.at(-1).date_utc} UTC · ${visible.length} 条筛选内留存导出 · 当前按${metricLabel}绘图 · 最多保留 ${UNDO_EXPORT_HISTORY_LIMIT} 次 · 窗口以最新匹配记录日为锚点。`;
      }
      presets.refresh();
      renderPresetComparison();
      renderSavedComparisons();
    }

    function empty(message) {
      records.length = 0;
      selectedExportRecords.clear();
      pendingExportRemoval = null;
      for (const input of inputs) input.value = '';
      historySort.value = 'newest';
      timeWindow.value = 'custom';
      presets.reset();
      render(message);
    }

    function reset() {
      if (!cancel.hidden) render();
    }

    const ready = control => current() && control.isConnected && panel.contains(control) && !control.disabled;
    selectVisible.addEventListener('click', () => {
      if (!ready(selectVisible)) return;
      const criteria = selected();
      if (invalidCriteria(criteria)) return;
      const visible = records.filter(record => matching(record, criteria));
      for (const record of visible) selectedExportRecords.add(record);
      pendingExportRemoval = null;
      render();
      selectedRecordsStatus.textContent = `已将当前筛选的 ${visible.length} 条记录加入批量选择；筛选外选择保持不变。`;
      selectVisible.focus();
    });
    clearSelection.addEventListener('click', () => {
      if (!ready(clearSelection)) return;
      selectedExportRecords.clear();
      pendingExportRemoval = null;
      render();
      selectedRecordsStatus.textContent = '已清除批量选择；本页导出历史未更改。';
      clearSelection.focus();
    });
    exportSelectedJson.addEventListener('click', () => exportSelectedHistory('json', exportSelectedJson));
    exportSelectedCsv.addEventListener('click', () => exportSelectedHistory('csv', exportSelectedCsv));
    removeSelected.addEventListener('click', () => {
      if (!ready(removeSelected)) return;
      const selection = new Set(records.filter(record => selectedExportRecords.has(record)));
      if (!selection.size) return;
      pendingExportRemoval = selection;
      selectedRecordsStatus.textContent = `将从当前会话内存移除 ${selection.size} 条历史，其中可能包括筛选外记录；不会删除已下载文件。请确认或取消。`;
      renderSelectedHistory(records.filter(record => matching(record, selected())));
      confirmRemoveSelected.focus();
    });
    confirmRemoveSelected.addEventListener('click', () => {
      if (!ready(confirmRemoveSelected) || !pendingExportRemoval) return;
      const selection = new Set(records.filter(record => selectedExportRecords.has(record)));
      const sameSelection = selection.size === pendingExportRemoval.size &&
        [...pendingExportRemoval].every(record => selection.has(record) && records.includes(record));
      if (!sameSelection) {
        pendingExportRemoval = null;
        render('批量移除选择已变化，操作已取消。');
        removeSelected.focus();
        return;
      }
      const count = selection.size;
      records.splice(0, records.length, ...records.filter(record => !selection.has(record)));
      selectedExportRecords.clear();
      pendingExportRemoval = null;
      render(`已从本页内存历史移除 ${count} 条；下载文件未更改。`);
      selectedRecordsStatus.textContent = `已移除 ${count} 条本页历史；下载文件未更改。`;
      removeSelected.focus();
    });
    cancelRemoveSelected.addEventListener('click', () => {
      if (!ready(cancelRemoveSelected) || !pendingExportRemoval) return;
      pendingExportRemoval = null;
      render('已取消批量移除；所选记录和历史保持不变。');
      selectedRecordsStatus.textContent = '已取消批量移除；历史保持不变。';
      removeSelected.focus();
    });
    for (const input of inputs.filter(control => control !== timeWindow)) input.addEventListener('change', () => {
      if (!ready(input)) return;
      presets.reset();
      render();
    });
    search.addEventListener('input', () => {
      if (!ready(search)) return;
      presets.reset();
      render();
    });
    searchClear.addEventListener('click', () => {
      if (!ready(searchClear)) return;
      search.value = '';
      presets.reset();
      render('已清除快速查找；其他筛选条件保持不变。');
      search.focus();
    });
    historySort.addEventListener('change', () => {
      if (!ready(historySort)) return;
      render('已更新留存导出记录排序；统计与下载仍使用相同筛选结果。');
    });
    timeWindow.addEventListener('change', () => {
      if (!ready(timeWindow)) return;
      if (timeWindow.value !== 'custom') from.value = to.value = '';
      presets.reset();
      render();
    });
    trendWindow.addEventListener('change', () => {
      if (!ready(trendWindow)) return;
      render('已更新留存统计趋势窗口。');
    });
    trendMetric.addEventListener('change', () => {
      if (!ready(trendMetric)) return;
      render('已更新留存统计趋势指标。');
    });
    periodComparisonJson.addEventListener('click', () => exportPeriodComparison('json'));
    periodComparisonCsv.addEventListener('click', () => exportPeriodComparison('csv'));
    breakdownJson.addEventListener('click', () => exportBreakdown('json'));
    breakdownCsv.addEventListener('click', () => exportBreakdown('csv'));
    comparisonBase.addEventListener('change', () => {
      if (!ready(comparisonBase)) return;
      const visible = comparisonRecords;
      comparisonBaseRecord = visible[Number(comparisonBase.value)] || null;
      renderExportComparison(visible);
    });
    comparisonTarget.addEventListener('change', () => {
      if (!ready(comparisonTarget)) return;
      const visible = comparisonRecords;
      comparisonTargetRecord = visible[Number(comparisonTarget.value)] || null;
      renderExportComparison(visible);
    });
    comparisonJson.addEventListener('click', () => exportComparison('json'));
    comparisonCsv.addEventListener('click', () => exportComparison('csv'));
    presetComparisonBase.addEventListener('change', renderPresetComparison);
    presetComparisonTarget.addEventListener('change', renderPresetComparison);
    presetComparisonJson.addEventListener('click', () => exportPresetComparison('json'));
    presetComparisonCsv.addEventListener('click', () => exportPresetComparison('csv'));
    resetFilters.addEventListener('click', () => {
      if (!ready(resetFilters)) return;
      for (const input of inputs) input.value = '';
      timeWindow.value = 'custom';
      historySort.value = 'newest';
      presets.reset();
      render('已重置导出筛选。');
      resetFilters.focus();
    });
    clear.addEventListener('click', () => {
      if (!ready(clear)) return;
      if (cancel.hidden) {
        beforeClear();
        presets.cancelDeletion();
        pendingExportRemoval = null;
        const criteria = selected();
        renderSelectedHistory(invalidCriteria(criteria) ? [] : records.filter(record => matching(record, criteria)));
        clear.textContent = '确认清空导出历史';
        cancel.hidden = cancel.disabled = false;
        status.textContent = `确定清空全部 ${records.length} 条导出历史？包含被筛选隐藏的记录。批量操作历史和撤销统计保持不变。`;
        cancel.focus();
        return;
      }
      empty('已清空导出历史。');
      summary.focus();
    });
    cancel.addEventListener('click', () => {
      if (!ready(cancel)) return;
      render('已取消清空导出历史。');
      clear.focus();
    });
    panel.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || cancel.hidden && !pendingExportRemoval) return;
      event.preventDefault();
      event.stopPropagation();
      if (pendingExportRemoval) cancelRemoveSelected.click();
      else cancel.click();
    });
    panel.addEventListener('toggle', () => { if (!panel.open) reset(); });
    readSavedComparisons();
    empty();
    return {
      panel, reset, empty, refresh: () => presets.refresh(),
      record(format, counts) {
        const safeCounts = Object.fromEntries(['total_batches', 'full_batches', 'partial_batches', 'total_restored_items', 'total_skipped_items']
          .map(key => [key, integer(counts?.[key]) ? counts[key] : 0]));
        records.unshift({ format, at: Date.now(), result: safeCounts.total_skipped_items ? 'partial' : 'full', counts: safeCounts, summary: undoStatsSummary(safeCounts) });
        records.splice(UNDO_EXPORT_HISTORY_LIMIT);
        render();
      },
    };
  }

  function bulkHistoryPanel(key, { current, beforeChange, prepareUndo, restore, presetKey, preferenceKey }) {
    const panel = create('details');
    panel.className = 'source-card-template-history';
    panel.dataset.sourceCardRead = 'share-template-bulk-history';
    const summary = create('summary');
    const help = create('p');
    help.textContent = `仅在本机为当前账号保留最近 ${BULK_HISTORY_LIMIT} 次成功的批量移动，最新的在前。撤销会核对整条记录，不受当前筛选限制，只恢复移动后未改动的收藏。删除模板后仍保留当时的名称和分组。历史不会写入分享码或报告。`;
    const undos = new Map();
    const stats = create('div');
    stats.className = 'source-card-template-undo-stats';
    stats.dataset.sourceCardRead = 'share-template-bulk-history-undo-stats';
    const totals = create('strong');
    totals.setAttribute('aria-live', 'polite');
    const scope = create('span');
    scope.id = `source-card-undo-stats-scope-${++groupSequence}`;
    scope.textContent = '仅统计当前账号在本页面板内成功撤销且仍在历史中的批次。跳过项仅计撤销时未恢复的收藏。刷新、切换账号或清空历史后统计重置。导出仅含汇总、每批撤销结果与 UTC 时间，不含账号、分组、模板或移动标识。';
    stats.append(totals, scope);
    const list = create('div');
    list.dataset.sourceCardRead = 'share-template-bulk-history-list';
    const status = create('span');
    status.id = `source-card-bulk-history-status-${++groupSequence}`;
    status.setAttribute('role', 'status');
    function action(kind, label, description = status) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.dataset.sourceCardRead = `share-template-bulk-history-${kind}`;
      button.setAttribute('aria-describedby', description.id);
      button.textContent = label;
      return button;
    }
    const clear = action('clear', '清空批量操作历史');
    const cancel = action('cancel', '取消清空');
    const exports = undoExportHistory({
      action, current, presetKey,
      beforeClear() {
        reset();
        beforeChange();
      },
    });
    const exportActions = create('div');
    const exportStatus = create('span');
    exportStatus.setAttribute('role', 'status');
    const exportButtons = [];
    let exportData;
    for (const format of ['json', 'csv']) {
      const button = action(`undo-stats-${format}`, `导出 ${format.toUpperCase()} 撤销统计`, scope);
      button.addEventListener('click', () => {
        if (!current() || button.disabled || !button.isConnected || !stats.contains(button) || !exportData?.batches.length || !unchanged('导出')) return;
        try {
          const started = downloadExport(format, exportData, 'subhub-report-template-undo-stats', undoStatsCsv);
          exportStatus.textContent = started ? `已发起 ${format.toUpperCase()} 撤销统计下载。` : '当前浏览器不支持文件下载。';
          if (started) exports.record(format, exportData.totals);
        } catch {
          exportStatus.textContent = '撤销统计导出失败，请检查浏览器下载权限后重试。';
        }
      });
      exportActions.appendChild(button);
      exportButtons.push(button);
    }
    stats.append(exportActions, exportStatus);
    const trend = create('fieldset');
    trend.className = 'source-card-undo-trend';
    const trendTitle = create('legend');
    trendTitle.textContent = '撤销统计趋势';
    const trendControls = create('div');
    trendControls.className = 'source-card-undo-trend-controls';
    function choice(labelText, name, options) {
      const label = create('label');
      label.textContent = labelText;
      const select = create('select');
      select.className = 'input';
      select.dataset.sourceCardRead = `share-template-bulk-history-trend-${name}`;
      select.setAttribute('aria-label', labelText);
      for (const [value, text] of options) {
        const option = create('option');
        option.value = value;
        option.textContent = text;
        select.appendChild(option);
      }
      label.appendChild(select);
      trendControls.appendChild(label);
      return select;
    }
    const trendDays = choice('趋势范围', 'days', [['7', '近 7 天'], ['30', '近 30 天']]);
    const metrics = new Map([['batches', '撤销批次'], ['restored', '恢复项目'], ['skipped', '跳过项目']]);
    const trendMetric = choice('趋势指标', 'metric', metrics);
    const thresholdOptions = new Map([['0', '关闭提醒'], ...[1, 2, 3, 5, 10].map(count => [String(count), `单日 ≥ ${count}`])]);
    const threshold = choice('单日提醒阈值', 'threshold', thresholdOptions);
    threshold.value = '0';
    const streak = choice('连续达标天数', 'streak', [['1', '单日'], ['2', '连续 2 日'], ['3', '连续 3 日'], ['5', '连续 5 日']]);
    streak.value = '1';
    const period = choice('检查哪些日期', 'period', [['window', '当前趋势范围'], ['today', '仅今日 UTC']]);
    period.value = 'window';
    const trendFormat = choice('趋势导出格式', 'format', [['json', 'JSON'], ['csv', 'CSV']]);
    trendDays.value = '7';
    trendMetric.value = 'batches';
    trendFormat.value = 'json';
    const reminderActionLabels = new Map([['presented', '新提醒'], ['acknowledged', '已读'], ['snoozed', '暂缓'], ['resumed', '手动恢复']]);
    const trendExport = create('button');
    trendExport.type = 'button';
    trendExport.className = 'btn btn-ghost btn-sm';
    trendExport.dataset.sourceCardRead = 'share-template-bulk-history-trend-export';
    trendExport.textContent = '导出趋势';
    trendControls.appendChild(trendExport);
    const trendStatus = create('span');
    trendStatus.setAttribute('role', 'status');
    trendStatus.dataset.sourceCardRead = 'share-template-bulk-history-trend-status';
    const trendChart = create('div');
    trendChart.className = 'source-card-undo-trend-bars';
    trendChart.setAttribute('aria-hidden', 'true');
    const trendRows = create('div');
    trendRows.className = 'source-card-undo-trend-rows';
    trendRows.setAttribute('role', 'list');
    trendRows.tabIndex = 0;
    trendRows.setAttribute('aria-label', '撤销趋势每日统计，UTC');
    const reminder = create('div');
    reminder.className = 'source-card-undo-reminder';
    const reminderStatus = create('span');
    reminderStatus.id = `source-card-undo-reminder-${++groupSequence}`;
    reminderStatus.dataset.sourceCardRead = 'share-template-bulk-history-trend-reminder';
    reminderStatus.setAttribute('role', 'status');
    reminderStatus.setAttribute('aria-atomic', 'true');
    threshold.setAttribute('aria-describedby', reminderStatus.id);
    const locate = action('trend-locate', '定位最近达标日', reminderStatus);
    const acknowledge = action('trend-acknowledge', '已读此次提醒', reminderStatus);
    const snooze = action('trend-snooze', '暂缓 1 天', reminderStatus);
    const restoreSnooze = action('trend-snooze-restore', '恢复提醒', reminderStatus);
    reminder.append(reminderStatus, locate, acknowledge, snooze, restoreSnooze);
    const reminderSegments = create('details');
    reminderSegments.className = 'source-card-reminder-segments';
    const reminderSegmentsTitle = create('summary');
    reminderSegmentsTitle.textContent = '阈值达标段历史';
    const reminderSegmentsHelp = create('p');
    reminderSegmentsHelp.textContent = '按当前趋势范围逐项显示超过阈值的连续 UTC 日期段、首次/最近达标日和最长连续天数。阈值关闭时保留空状态，避免把未配置提醒误判为无数据。';
    const reminderSegmentsStatus = create('span');
    reminderSegmentsStatus.dataset.sourceCardRead = 'share-template-bulk-history-trend-reminder-segments-status';
    reminderSegmentsStatus.setAttribute('role', 'status');
    const reminderSegmentsRows = create('ol');
    reminderSegmentsRows.dataset.sourceCardRead = 'share-template-bulk-history-trend-reminder-segments';
    reminderSegmentsRows.setAttribute('aria-label', '各提醒指标的阈值达标连续日期段');
    reminderSegmentsRows.tabIndex = 0;
    const reminderSegmentsActions = create('div');
    reminderSegmentsActions.className = 'source-card-reminder-segments-actions';
    const reminderSegmentsJson = action('trend-reminder-segments-json', '导出达标段 JSON', reminderSegmentsStatus);
    const reminderSegmentsCsv = action('trend-reminder-segments-csv', '导出达标段 CSV', reminderSegmentsStatus);
    reminderSegmentsActions.append(reminderSegmentsJson, reminderSegmentsCsv);
    reminderSegments.append(reminderSegmentsTitle, reminderSegmentsHelp, reminderSegmentsStatus, reminderSegmentsRows, reminderSegmentsActions);
    const reminderStatistics = create('details');
    reminderStatistics.className = 'source-card-reminder-statistics';
    const reminderStatisticsTitle = create('summary');
    reminderStatisticsTitle.textContent = '本机提醒历史与统计';
    const reminderStatisticsHelp = create('p');
    reminderStatisticsHelp.textContent = `按当前范围核对三项阈值和达标日数。新提醒按连续的范围、指标、阈值和达标数据去重，重复重绘不计数；切换后再次达标可重新计数。最近 ${UNDO_REMINDER_ACTIVITY_LIMIT} 条按账号保存在本机浏览器，并记录生成时的周期、窗口和阈值；存储不可用时仅本页保留。它们不代表系统通知或实际送达。`;
    const reminderFilters = create('fieldset');
    reminderFilters.className = 'source-card-reminder-statistics-filters';
    const reminderFiltersLegend = create('legend');
    reminderFiltersLegend.textContent = '筛选提醒流水';
    function reminderFilter(labelText, kind, options) {
      const label = create('label');
      label.textContent = labelText;
      const input = create(options ? 'select' : 'input');
      input.className = 'input';
      input.dataset.sourceCardRead = `share-template-bulk-history-trend-reminder-statistics-filter-${kind}`;
      if (options) {
        for (const [value, text] of options) {
          const option = create('option');
          option.value = value;
          option.textContent = text;
          input.appendChild(option);
        }
      } else input.type = 'date';
      label.appendChild(input);
      reminderFilters.appendChild(label);
      return input;
    }
    const reminderOperationFilter = reminderFilter('操作类型', 'operation', [
      ['all', '全部操作'], ['presented', '新提醒'], ['acknowledged', '已读'], ['snoozed', '暂缓'], ['resumed', '手动恢复'],
    ]);
    const reminderMetricFilter = reminderFilter('指标', 'metric', [['all', '全部指标'], ...metrics]);
    const reminderPeriodFilter = reminderFilter('提醒周期', 'period', [['all', '全部周期'], ['window', '趋势窗口'], ['today', '仅今日 UTC']]);
    const reminderFromFilter = reminderFilter('开始 UTC 日期（含）', 'from');
    const reminderToFilter = reminderFilter('结束 UTC 日期（含）', 'to');
    reminderOperationFilter.value = 'all';
    reminderMetricFilter.value = 'all';
    reminderPeriodFilter.value = 'all';
    const reminderFilterStatus = create('span');
    reminderFilterStatus.setAttribute('role', 'status');
    reminderFilterStatus.dataset.sourceCardRead = 'share-template-bulk-history-trend-reminder-statistics-filter-status';
    const reminderFilterReset = action('trend-reminder-statistics-filter-reset', '重置提醒筛选', reminderFilterStatus);
    reminderFilters.prepend(reminderFiltersLegend);
    reminderFilters.append(reminderFilterStatus, reminderFilterReset);
    const reminderStatisticsTotals = create('strong');
    reminderStatisticsTotals.dataset.sourceCardRead = 'share-template-bulk-history-trend-reminder-statistics-totals';
    const reminderStatisticsRows = create('div');
    reminderStatisticsRows.className = 'source-card-reminder-statistics-metrics';
    reminderStatisticsRows.dataset.sourceCardRead = 'share-template-bulk-history-trend-reminder-statistics-metrics';
    reminderStatisticsRows.setAttribute('role', 'list');
    reminderStatisticsRows.setAttribute('aria-label', '当前范围内各指标的提醒统计');
    const reminderDailyTrend = create('fieldset');
    reminderDailyTrend.className = 'source-card-reminder-daily-trend';
    const reminderDailyLegend = create('legend');
    reminderDailyLegend.textContent = '筛选内 UTC 日趋势';
    const reminderDailyControls = create('div');
    reminderDailyControls.className = 'source-card-reminder-daily-controls';
    function reminderDailySelect(kind, labelText, choices) {
      const label = create('label');
      label.textContent = labelText;
      const select = create('select');
      select.className = 'input';
      select.dataset.sourceCardRead = `share-template-bulk-history-trend-reminder-statistics-daily-${kind}`;
      for (const [value, text] of choices) {
        const option = create('option');
        option.value = value;
        option.textContent = text;
        select.appendChild(option);
      }
      label.appendChild(select);
      reminderDailyControls.appendChild(label);
      return select;
    }
    const reminderDailyWindow = reminderDailySelect('window', '窗口', [['7', '最近 7 日'], ['30', '最近 30 日']]);
    const reminderDailyMetric = reminderDailySelect('metric', '趋势指标', [
      ['all', '全部提醒操作'], ...reminderActionLabels,
    ]);
    reminderDailyWindow.value = '7';
    reminderDailyMetric.value = 'all';
    const reminderDailyStatus = create('span');
    reminderDailyStatus.id = `source-card-reminder-daily-${++groupSequence}`;
    reminderDailyStatus.setAttribute('role', 'status');
    reminderDailyStatus.setAttribute('aria-live', 'polite');
    reminderDailyStatus.dataset.sourceCardRead = 'share-template-bulk-history-trend-reminder-statistics-daily-status';
    const reminderDailyRows = create('ol');
    reminderDailyRows.className = 'source-card-reminder-daily-rows';
    reminderDailyRows.dataset.sourceCardRead = 'share-template-bulk-history-trend-reminder-statistics-daily-rows';
    reminderDailyRows.setAttribute('aria-label', '按 UTC 日期统计筛选内提醒操作');
    const reminderDailyJson = action('trend-reminder-statistics-daily-json', '导出日趋势 JSON', reminderDailyStatus);
    const reminderDailyCsv = action('trend-reminder-statistics-daily-csv', '导出日趋势 CSV', reminderDailyStatus);
    reminderDailyControls.append(reminderDailyJson, reminderDailyCsv);
    reminderDailyTrend.append(reminderDailyLegend, reminderDailyControls, reminderDailyStatus, reminderDailyRows);
    const reminderStatisticsLog = create('ol');
    reminderStatisticsLog.dataset.sourceCardRead = 'share-template-bulk-history-trend-reminder-statistics-log';
    reminderStatisticsLog.setAttribute('aria-label', '本机最近提醒状态及手动操作，按时间倒序');
    reminderStatisticsLog.tabIndex = 0;
    const reminderStatisticsStatus = create('span');
    reminderStatisticsStatus.id = `source-card-reminder-statistics-${++groupSequence}`;
    reminderStatisticsStatus.setAttribute('aria-live', 'polite');
    reminderStatisticsStatus.dataset.sourceCardRead = 'share-template-bulk-history-trend-reminder-statistics-status';
    const reminderStatisticsExport = action('trend-reminder-statistics-export', '导出提醒统计 JSON', reminderStatisticsStatus);
    const reminderStatisticsCsv = action('trend-reminder-statistics-export-csv', '导出提醒统计 CSV', reminderStatisticsStatus);
    const reminderStatisticsReload = action('trend-reminder-statistics-reload', '重新读取本机提醒历史', reminderStatisticsStatus);
    const reminderStatisticsClear = action('trend-reminder-statistics-clear', '清空本机提醒历史', reminderStatisticsStatus);
    const reminderStatisticsActions = create('div');
    reminderStatisticsActions.append(reminderStatisticsExport, reminderStatisticsCsv, reminderStatisticsReload, reminderStatisticsClear);
    reminderStatistics.append(reminderStatisticsTitle, reminderStatisticsHelp, reminderStatisticsTotals,
      reminderFilters, reminderStatisticsRows, reminderDailyTrend, reminderStatisticsLog, reminderStatisticsActions, reminderStatisticsStatus);
    const preferences = create('details');
    preferences.className = 'source-card-reminder-preferences';
    const preferenceTitle = create('summary');
    const preferenceHelp = create('p');
    preferenceHelp.textContent = '点击指标查看趋势，分别调整单日阈值与连续达标天数。仅今日 UTC 按单日检查；趋势范围可要求连续 2、3 或 5 日。修改立即在本页生效，保存后当前账号下次打开时沿用。活动提醒可暂缓 1 天；暂缓仅在本页生效，不创建后台通知。';
    const preferenceStatus = create('span');
    preferenceStatus.setAttribute('role', 'status');
    preferenceStatus.id = `source-card-reminder-preferences-${++groupSequence}`;
    preferenceStatus.dataset.sourceCardRead = 'share-template-bulk-history-trend-preferences-status';
    const metricButtons = new Map();
    const indicators = create('div');
    for (const [metric, label] of metrics) {
      const button = action(`trend-view-${metric}`, label, reminderStatus);
      button.addEventListener('click', () => {
        if (!canEdit(button)) return;
        trendMetric.value = metric;
        renderUndoTrend();
        threshold.focus();
      });
      indicators.appendChild(button);
      metricButtons.set(metric, button);
    }
    const preferenceActions = create('div');
    const save = action('trend-preferences-save', '保存提醒偏好', preferenceStatus);
    const reload = action('trend-preferences-reload', '重新读取已保存偏好', preferenceStatus);
    const defaults = action('trend-preferences-defaults', '恢复默认（全部关闭）', preferenceStatus);
    preferenceActions.append(save, reload, defaults);
    const preferenceSync = create('details');
    preferenceSync.className = 'source-card-preference-sync';
    const preferenceSyncTitle = create('summary');
    preferenceSyncTitle.textContent = '跨设备同步提醒偏好';
    const preferenceSyncHelp = create('p');
    preferenceSyncHelp.textContent = '同步码只包含周期、连续达标天数和三项提醒阈值，不含账号、趋势或撤销记录。接收后先预览并确认；应用只更改本页草稿，仍需单独保存。';
    const preferenceSyncActions = create('div');
    preferenceSyncActions.className = 'source-card-preference-sync-actions';
    const preferenceSyncExport = create('button');
    preferenceSyncExport.type = 'button';
    preferenceSyncExport.className = 'btn btn-ghost btn-sm';
    preferenceSyncExport.dataset.sourceCardRead = 'share-template-bulk-history-trend-preference-export';
    preferenceSyncExport.textContent = '生成本页同步码';
    const preferenceSyncCopy = create('button');
    preferenceSyncCopy.type = 'button';
    preferenceSyncCopy.className = 'btn btn-ghost btn-sm';
    preferenceSyncCopy.dataset.sourceCardRead = 'share-template-bulk-history-trend-preference-copy';
    preferenceSyncCopy.textContent = '复制同步码';
    const preferenceSyncOutputLabel = create('label');
    preferenceSyncOutputLabel.textContent = '本页提醒偏好同步码';
    const preferenceSyncOutput = create('textarea');
    preferenceSyncOutput.className = 'input';
    preferenceSyncOutput.dataset.sourceCardRead = 'share-template-bulk-history-trend-preference-output';
    preferenceSyncOutput.setAttribute('aria-label', '只读的提醒偏好同步码');
    preferenceSyncOutput.readOnly = true;
    preferenceSyncOutput.rows = 2;
    preferenceSyncOutput.spellcheck = false;
    preferenceSyncOutput.maxLength = 1024;
    preferenceSyncOutputLabel.appendChild(preferenceSyncOutput);
    const preferenceSyncInputLabel = create('label');
    preferenceSyncInputLabel.textContent = '粘贴其他设备的提醒偏好同步码';
    const preferenceSyncInput = create('textarea');
    preferenceSyncInput.className = 'input';
    preferenceSyncInput.dataset.sourceCardRead = 'share-template-bulk-history-trend-preference-input';
    preferenceSyncInput.setAttribute('aria-label', '粘贴其他设备的提醒偏好同步码');
    preferenceSyncInput.rows = 2;
    preferenceSyncInput.maxLength = 1024;
    preferenceSyncInput.spellcheck = false;
    preferenceSyncInput.autocomplete = 'off';
    preferenceSyncInputLabel.appendChild(preferenceSyncInput);
    const preferenceSyncPreviewButton = create('button');
    preferenceSyncPreviewButton.type = 'button';
    preferenceSyncPreviewButton.className = 'btn btn-ghost btn-sm';
    preferenceSyncPreviewButton.dataset.sourceCardRead = 'share-template-bulk-history-trend-preference-preview';
    preferenceSyncPreviewButton.textContent = '预览同步差异';
    const preferenceSyncApply = create('button');
    preferenceSyncApply.type = 'button';
    preferenceSyncApply.className = 'btn btn-ghost btn-sm';
    preferenceSyncApply.dataset.sourceCardRead = 'share-template-bulk-history-trend-preference-apply';
    preferenceSyncApply.textContent = '应用到本页草稿';
    preferenceSyncApply.disabled = true;
    const preferenceSyncPreview = create('div');
    preferenceSyncPreview.className = 'source-card-preference-sync-preview';
    preferenceSyncPreview.dataset.sourceCardRead = 'share-template-bulk-history-trend-preference-preview-result';
    preferenceSyncPreview.setAttribute('aria-live', 'polite');
    const preferenceSyncStatus = create('span');
    preferenceSyncStatus.setAttribute('role', 'status');
    preferenceSyncStatus.dataset.sourceCardRead = 'share-template-bulk-history-trend-preference-status';
    preferenceSyncActions.append(preferenceSyncExport, preferenceSyncCopy, preferenceSyncPreviewButton, preferenceSyncApply);
    preferenceSync.append(preferenceSyncTitle, preferenceSyncHelp, preferenceSyncActions,
      preferenceSyncOutputLabel, preferenceSyncInputLabel, preferenceSyncPreview, preferenceSyncStatus);
    preferences.append(preferenceTitle, preferenceHelp, indicators, preferenceActions, preferenceSync, preferenceStatus);
    trend.append(trendTitle, trendControls, preferences, trendChart, trendStatus, reminder, reminderSegments, trendRows);
    panel.append(summary, help, stats, exports.panel, trend, reminderStatistics, list, status, clear, cancel);
    let displayed;
    let pending;
    let acknowledged = '';
    let reminderKey = '';
    let snoozedReminder = null;
    let lastMatch;
    const defaultSettings = () => ({ period: 'window', streak: '1', limits: { batches: '0', restored: '0', skipped: '0' } });
    let savedSettings = defaultSettings();
    let draft = defaultSettings();
    let storedSettings;
    let preferencePreview;
    let lastPresentedReminder = '';
    let clearingReminderStatistics = false;
    let checkedReminderMetrics = [];
    const reminderEvents = [];
    const reminderCounts = { presented: 0, acknowledged: 0, snoozed: 0, resumed: 0 };
    const reminderActivityKey = preferenceKey
      ? `${UNDO_REMINDER_ACTIVITY_SCHEMA}.${preferenceKey.slice(UNDO_REMINDER_SCHEMA.length + 1)}` : '';
    let reminderActivitySnapshot;
    let reminderActivityConflict = false;
    let reminderActivityUnavailable = false;

    function clearReminderCounts() {
      for (const operation of reminderActionLabels.keys()) reminderCounts[operation] = 0;
    }

    function validReminderActivity(data) {
      return data && Object.keys(data).length === 2 && data.schema === UNDO_REMINDER_ACTIVITY_SCHEMA &&
        Array.isArray(data.entries) && data.entries.length <= UNDO_REMINDER_ACTIVITY_LIMIT &&
        data.entries.every(event => event && Object.keys(event).length === 11 &&
          typeof event.at_utc === 'string' && Number.isFinite(Date.parse(event.at_utc)) &&
          new Date(event.at_utc).toISOString() === event.at_utc && reminderActionLabels.has(event.operation) &&
          metrics.has(event.metric) && thresholdOptions.has(String(event.threshold)) &&
          ['window', 'today'].includes(event.period) && [7, 30].includes(event.window_days) &&
          [1, 2, 3, 5].includes(event.required_streak) && integer(event.consecutive_days) &&
          integer(event.matched_days) && Array.isArray(event.streak_dates) && event.streak_dates.length <= 30 &&
          event.streak_dates.every(date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
            Number.isFinite(Date.parse(`${date}T00:00:00.000Z`)) && new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) === date) &&
          event.limits && Object.keys(event.limits).length === metrics.size && [...metrics.keys()].every(metric => thresholdOptions.has(event.limits[metric]))) &&
        data.entries.every((event, index, entries) => index === 0 || Date.parse(entries[index - 1].at_utc) >= Date.parse(event.at_utc));
    }

    function readReminderActivity(message = '') {
      reminderEvents.length = 0;
      clearReminderCounts();
      reminderActivitySnapshot = undefined;
      reminderActivityConflict = false;
      reminderActivityUnavailable = false;
      try {
        if (!reminderActivityKey) throw new Error();
        const raw = globalThis.localStorage.getItem(reminderActivityKey);
        reminderActivitySnapshot = raw;
        if (raw !== null) {
          if (typeof raw !== 'string' || raw.length > 16 * 1024) throw new Error();
          const data = JSON.parse(raw);
          if (!validReminderActivity(data)) throw new Error();
          reminderEvents.push(...data.entries);
          for (const event of reminderEvents) reminderCounts[event.operation]++;
        }
        reminderStatisticsStatus.textContent = message || (reminderEvents.length
          ? `已读取本机最近 ${reminderEvents.length} 条提醒历史。` : '暂无本机提醒历史。');
        return true;
      } catch {
        reminderActivityUnavailable = true;
        reminderActivitySnapshot = undefined;
        reminderStatisticsStatus.textContent = reminderActivityKey
          ? '本机提醒历史不可读或格式无效；原数据保留，本页新事件不会覆盖它。'
          : '未设置账号隔离的历史存储位置；提醒流水只保留在本页。';
        return false;
      }
    }

    function persistReminderActivity() {
      if (!reminderActivityKey || reminderActivitySnapshot === undefined || reminderActivityConflict || reminderActivityUnavailable) {
        reminderStatisticsStatus.textContent = reminderActivityConflict
          ? '其他标签页已更改本机提醒历史；本页没有覆盖它，请重新读取后继续。'
          : '本机提醒历史不可用；新事件仅保留在本页。';
        return false;
      }
      const data = { schema: UNDO_REMINDER_ACTIVITY_SCHEMA, entries: reminderEvents };
      const raw = JSON.stringify(data);
      if (raw.length > 16 * 1024 || !validReminderActivity(data)) {
        reminderStatisticsStatus.textContent = '提醒历史超出本机保存限制；现有本机历史未更改。';
        return false;
      }
      try {
        if (globalThis.localStorage.getItem(reminderActivityKey) !== reminderActivitySnapshot) {
          reminderActivityConflict = true;
          reminderStatisticsStatus.textContent = '其他标签页已更改本机提醒历史；本页没有覆盖它，请重新读取后继续。';
          return false;
        }
        globalThis.localStorage.setItem(reminderActivityKey, raw);
        reminderActivitySnapshot = raw;
        reminderActivityUnavailable = false;
        reminderStatisticsStatus.textContent = `已保存最近 ${reminderEvents.length} 条提醒历史到本机浏览器。`;
        return true;
      } catch {
        reminderActivityUnavailable = true;
        reminderStatisticsStatus.textContent = '无法保存本机提醒历史；新事件仅保留在本页。';
        return false;
      }
    }

    function recordReminderActivity(operation) {
      const metric = trendMetric.value;
      const checked = checkedReminderMetrics.find(row => row.metric === metric);
      if (!checked || !reminderActionLabels.has(operation)) return;
      reminderCounts[operation]++;
      reminderEvents.unshift({ at_utc: new Date(Date.now()).toISOString(), operation, metric,
        threshold: checked.threshold, required_streak: checked.required_streak,
        consecutive_days: checked.consecutive_days, matched_days: checked.matched_days,
        streak_dates: [...checked.streak_dates], period: draft.period, window_days: Number(trendDays.value),
        limits: { ...draft.limits } });
      reminderEvents.splice(UNDO_REMINDER_ACTIVITY_LIMIT);
      clearingReminderStatistics = false;
      persistReminderActivity();
    }

    readReminderActivity();

    function reminderDateValue(input) {
      if (input.validity?.badInput) return NaN;
      if (!input.value) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.value)) return NaN;
      const timestamp = Date.parse(`${input.value}T00:00:00.000Z`);
      return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === input.value ? timestamp : NaN;
    }

    function reminderEventFilter() {
      const from = reminderDateValue(reminderFromFilter);
      const to = reminderDateValue(reminderToFilter);
      const reversed = from !== null && to !== null && from > to;
      const valid = !Number.isNaN(from) && !Number.isNaN(to) && !reversed &&
        (reminderOperationFilter.value === 'all' || reminderActionLabels.has(reminderOperationFilter.value)) &&
        (reminderMetricFilter.value === 'all' || metrics.has(reminderMetricFilter.value)) &&
        ['all', 'window', 'today'].includes(reminderPeriodFilter.value);
      reminderFromFilter.setAttribute('aria-invalid', String(Number.isNaN(from) || reversed));
      reminderToFilter.setAttribute('aria-invalid', String(Number.isNaN(to) || reversed));
      return valid ? { operation: reminderOperationFilter.value, metric: reminderMetricFilter.value,
        period: reminderPeriodFilter.value,
        from, to: to === null ? null : to + DAY, start: reminderFromFilter.value || null, end: reminderToFilter.value || null } : null;
    }

    function filteredReminderEvents(criteria = reminderEventFilter()) {
      if (!criteria) return [];
      return reminderEvents.filter(event => {
        const timestamp = Date.parse(event.at_utc);
        return (criteria.operation === 'all' || event.operation === criteria.operation) &&
          (criteria.metric === 'all' || event.metric === criteria.metric) &&
          (criteria.period === 'all' || event.period === criteria.period) && Number.isFinite(timestamp) &&
          (criteria.from === null || timestamp >= criteria.from) && (criteria.to === null || timestamp < criteria.to);
      });
    }

    function reminderDailyRowsFor(events) {
      const days = Number(reminderDailyWindow.value);
      if (!events.length || ![7, 30].includes(days)) return [];
      const timestamps = events.map(event => Date.parse(event.at_utc)).filter(Number.isFinite);
      if (!timestamps.length) return [];
      const latest = Math.max(...timestamps);
      const anchor = Date.parse(`${new Date(latest).toISOString().slice(0, 10)}T00:00:00.000Z`);
      const byDate = new Map();
      for (const event of events) {
        const date = event.at_utc.slice(0, 10);
        const row = byDate.get(date) || { events: 0, presented: 0, acknowledged: 0, snoozed: 0, resumed: 0 };
        row.events++;
        row[event.operation]++;
        byDate.set(date, row);
      }
      return Array.from({ length: days }, (_, index) => {
        const date = new Date(anchor - (days - index - 1) * DAY).toISOString().slice(0, 10);
        return { date_utc: date, ...(byDate.get(date) || { events: 0, presented: 0, acknowledged: 0, snoozed: 0, resumed: 0 }) };
      });
    }

    function renderReminderDailyTrend(events, criteria) {
      const rows = reminderDailyRowsFor(events);
      const metric = reminderActionLabels.has(reminderDailyMetric.value) ? reminderDailyMetric.value : 'all';
      const valueFor = row => metric === 'all' ? row.events : row[metric];
      const maximum = Math.max(1, ...rows.map(valueFor));
      reminderDailyRows.replaceChildren(...rows.map(row => {
        const item = create('li');
        const date = create('time');
        date.dateTime = row.date_utc;
        date.textContent = `${row.date_utc} UTC`;
        const summary = create('span');
        summary.textContent = `${row.events} 次 · 新提醒 ${row.presented} · 已读 ${row.acknowledged} · 暂缓 ${row.snoozed} · 恢复 ${row.resumed}`;
        const bar = create('span');
        bar.className = 'source-card-reminder-daily-bar';
        bar.setAttribute('aria-hidden', 'true');
        bar.style.width = `${Math.round(valueFor(row) / maximum * 100)}%`;
        item.append(date, summary, bar);
        return item;
      }));
      const label = metric === 'all' ? '全部操作' : reminderActionLabels.get(metric);
      reminderDailyStatus.textContent = rows.length
        ? `${rows[0].date_utc} 至 ${rows.at(-1).date_utc} UTC · ${events.length} 条筛选内流水 · 按${label}绘图 · 窗口锚定最新匹配事件。`
        : criteria ? '当前筛选没有提醒流水，无法绘制或导出日趋势。' : '日期筛选无效，无法绘制或导出日趋势。';
      reminderDailyJson.disabled = reminderDailyCsv.disabled = !current() || !rows.length;
      return rows;
    }

    function renderReminderStatistics() {
      reminderStatistics.hidden = trend.hidden && !reminderEvents.length;
      const criteria = reminderEventFilter();
      const events = filteredReminderEvents(criteria);
      const counts = Object.fromEntries([...reminderActionLabels.keys()].map(operation =>
        [operation, events.filter(event => event.operation === operation).length]));
      reminderStatisticsTotals.textContent = [...reminderActionLabels].map(([operation, label]) => `${label} ${counts[operation]}`).join(' · ');
      reminderFilterStatus.textContent = criteria
        ? `显示 ${events.length}/${reminderEvents.length} 条最近流水（最多保留 ${UNDO_REMINDER_ACTIVITY_LIMIT} 条），按操作、指标、周期和 UTC 首尾含日筛选。`
        : '日期无效或范围倒置；修正日期后才能查看和导出。';
      reminderStatisticsRows.replaceChildren(...checkedReminderMetrics.filter(row =>
        reminderMetricFilter.value === 'all' || row.metric === reminderMetricFilter.value).map(row => {
        const item = create('div');
        item.setAttribute('role', 'listitem');
        item.textContent = `${metrics.get(row.metric)} · ${row.threshold ? `单日 ≥ ${row.threshold} · 连续条件 ${row.required_streak} 日 · 范围内最长连续 ${row.consecutive_days} 日 · ${row.matched_days} 日达标` : '提醒关闭'} · 今日 UTC ${row.today_count}`;
        return item;
      }));
      reminderStatisticsLog.replaceChildren(...events.map(event => {
        const item = create('li');
        const period = event.period === 'today' ? '仅今日 UTC' : `近 ${event.window_days} 日窗口`;
        item.textContent = `${event.at_utc.replace('T', ' ').replace('Z', ' UTC')} · ${reminderActionLabels.get(event.operation)} · ${period} · ${metrics.get(event.metric)} ≥ ${event.threshold} · 连续 ${event.required_streak} 日条件 · 范围内最长 ${event.consecutive_days} 日连续达标 · ${event.streak_dates.join('、')} · 共 ${event.matched_days} 日达标`;
        return item;
      }));
      renderReminderDailyTrend(events, criteria);
      reminderStatisticsExport.disabled = reminderStatisticsCsv.disabled = !current() || !criteria || !events.length;
      reminderFilterReset.disabled = !current();
      reminderStatisticsClear.disabled = !current() || !reminderEvents.length;
      reminderStatisticsClear.textContent = clearingReminderStatistics ? '再次确认清空提醒历史' : '清空本机提醒历史';
    }

    function exportReminderDailyTrend(format) {
      const button = format === 'json' ? reminderDailyJson : reminderDailyCsv;
      const criteria = reminderEventFilter();
      const events = filteredReminderEvents(criteria);
      const rows = reminderDailyRowsFor(events);
      if (!current() || button.disabled || !button.isConnected || !criteria || !rows.length || !unchanged('导出提醒日趋势')) return;
      const data = { schema: 'subhub.undo-reminder-daily-trend.v1', version: 1,
        window_days: Number(reminderDailyWindow.value), anchor_date_utc: rows.at(-1).date_utc,
        metric: reminderDailyMetric.value,
        filters: { operation: criteria.operation, metric: criteria.metric,
          period: criteria.period, start_date_utc: criteria.start, end_date_utc: criteria.end }, rows };
      const toCsv = report => {
        const columns = ['date_utc', 'events', 'presented', 'acknowledged', 'snoozed', 'resumed'];
        const cell = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
        return `\ufeff${columns.join(',')}\r\n${report.rows.map(row => columns.map(column => cell(row[column])).join(',')).join('\r\n')}\r\n`;
      };
      try {
        const started = downloadExport(format, data, 'subhub-undo-reminder-daily-trend', toCsv);
        reminderDailyStatus.textContent = started
          ? `已发起 ${rows.length} 日 UTC 趋势 ${format.toUpperCase()} 下载，窗口仅包含筛选内提醒操作。`
          : '当前浏览器不支持日趋势下载。';
      } catch {
        reminderDailyStatus.textContent = '提醒日趋势导出失败，请检查下载权限后重试。';
      }
    }

    function resetReminderStatistics() {
      if (reminderActivityKey && !reminderActivityUnavailable) {
        if (reminderActivitySnapshot === undefined) return false;
        try {
          if (globalThis.localStorage.getItem(reminderActivityKey) !== reminderActivitySnapshot) {
            reminderActivityConflict = true;
            reminderStatisticsStatus.textContent = '本机提醒历史已由其他标签页更改；没有清空，请重新读取后再试。';
            return false;
          }
          globalThis.localStorage.removeItem(reminderActivityKey);
          reminderActivitySnapshot = null;
        } catch {
          reminderStatisticsStatus.textContent = '无法清空本机提醒历史；当前统计保持不变。';
          return false;
        }
      }
      reminderEvents.length = 0;
      clearReminderCounts();
      clearingReminderStatistics = false;
      reminderActivityConflict = false;
      reminderStatisticsStatus.textContent = reminderActivityUnavailable
        ? '已清空本页提醒流水；浏览器存储不可用，外部历史未更改。'
        : '已清空本机提醒历史；阈值偏好、已读与暂缓状态保持不变。';
      return true;
    }

    function exportReminderStatistics(format) {
      const button = format === 'json' ? reminderStatisticsExport : reminderStatisticsCsv;
      const criteria = reminderEventFilter();
      const events = filteredReminderEvents(criteria);
      if (!current() || button.disabled || !button.isConnected || !criteria || !events.length || !unchanged('导出提醒统计')) return;
      const counts = Object.fromEntries([...reminderActionLabels.keys()].map(operation =>
        [operation, events.filter(event => event.operation === operation).length]));
      const data = { schema: 'subhub.undo-reminder-statistics.v1', version: 2,
        period: draft.period, window_days: Number(trendDays.value),
        activity_retention: { scope: '当前账号本机浏览器', limit: UNDO_REMINDER_ACTIVITY_LIMIT,
          persisted: Boolean(reminderActivityKey && !reminderActivityUnavailable && !reminderActivityConflict) },
        filters: { operation: criteria.operation, metric: criteria.metric, period: criteria.period,
          start_date_utc: criteria.start, end_date_utc: criteria.end },
        counts, current_metrics: checkedReminderMetrics.filter(row => criteria.metric === 'all' || row.metric === criteria.metric).map(row => ({ ...row })),
        recent_events: events.map(event => ({ ...event })) };
      try {
        const toCsv = report => {
          const columns = ['at_utc', 'operation', 'metric', 'threshold', 'required_streak', 'consecutive_days', 'matched_days',
            'period', 'window_days', 'limits', 'streak_dates'];
          const cell = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
          return `\ufeff${columns.join(',')}\r\n${report.recent_events.map(event => columns.map(column =>
            cell(Array.isArray(event[column]) ? event[column].join('|') : typeof event[column] === 'object' ? JSON.stringify(event[column]) : event[column])).join(',')).join('\r\n')}\r\n`;
        };
        const started = downloadExport(format, data, 'subhub-undo-reminder-statistics', toCsv);
        reminderStatisticsStatus.textContent = started
          ? `已发起筛选内 ${events.length} 条提醒流水 ${format.toUpperCase()} 下载，含每条事件的条件快照，不含账号、模板名、分组或撤销标识。`
          : '当前浏览器不支持下载。';
      } catch {
        reminderStatisticsStatus.textContent = '提醒统计导出失败，请检查下载权限后重试。';
      }
    }
    reminderStatisticsExport.addEventListener('click', () => exportReminderStatistics('json'));
    reminderStatisticsCsv.addEventListener('click', () => exportReminderStatistics('csv'));
    reminderStatisticsReload.addEventListener('click', () => {
      if (!current() || reminderStatisticsReload.disabled) return;
      readReminderActivity('已重新读取本机提醒历史。');
      renderReminderStatistics();
      reminderStatisticsTitle.focus();
    });
    reminderDailyJson.addEventListener('click', () => exportReminderDailyTrend('json'));
    reminderDailyCsv.addEventListener('click', () => exportReminderDailyTrend('csv'));
    reminderSegmentsJson.addEventListener('click', () => exportReminderSegments('json'));
    reminderSegmentsCsv.addEventListener('click', () => exportReminderSegments('csv'));
    reminderDailyWindow.addEventListener('change', renderReminderStatistics);
    reminderDailyMetric.addEventListener('change', renderReminderStatistics);
    for (const input of [reminderOperationFilter, reminderMetricFilter, reminderPeriodFilter, reminderFromFilter, reminderToFilter]) {
      input.addEventListener('change', () => {
        clearingReminderStatistics = false;
        renderReminderStatistics();
      });
      if (input.type === 'date') input.addEventListener('input', renderReminderStatistics);
    }
    reminderFilterReset.addEventListener('click', () => {
      reminderOperationFilter.value = 'all';
      reminderMetricFilter.value = 'all';
      reminderPeriodFilter.value = 'all';
      reminderFromFilter.value = reminderToFilter.value = '';
      renderReminderStatistics();
      reminderOperationFilter.focus();
    });
    reminderStatisticsClear.addEventListener('click', () => {
      if (!current() || reminderStatisticsClear.disabled || !reminderStatisticsClear.isConnected || !unchanged('清空提醒统计')) return;
      if (!clearingReminderStatistics) {
        clearingReminderStatistics = true;
        reminderStatisticsStatus.textContent = '再次点击清空本机提醒历史；阈值偏好、已读与暂缓状态保持不变。';
        renderReminderStatistics();
        return;
      }
      if (!resetReminderStatistics()) {
        clearingReminderStatistics = false;
        renderReminderStatistics();
        return;
      }
      renderReminderStatistics();
      reminderStatisticsStatus.textContent = reminderActivityUnavailable
        ? '已清空本页提醒流水；当前提醒状态和偏好未改变。'
        : '已清空本机提醒历史；当前提醒状态和偏好未改变。';
      reminderStatisticsTitle.focus();
    });
    reminderStatistics.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || !clearingReminderStatistics) return;
      event.preventDefault();
      event.stopPropagation();
      clearingReminderStatistics = false;
      renderReminderStatistics();
      reminderStatisticsStatus.textContent = '已取消清空提醒历史。';
      reminderStatisticsClear.focus();
    });
    reminderStatistics.addEventListener('toggle', () => {
      if (!reminderStatistics.open) {
        clearingReminderStatistics = false;
        renderReminderStatistics();
      }
    });

    function reminderSettingsCode(settings) {
      return UNDO_REMINDER_SHARE_PREFIX + encodeURIComponent(JSON.stringify({ schema: UNDO_REMINDER_SCHEMA, ...settings }));
    }

    function parseReminderSettingsCode(code) {
      if (typeof code !== 'string' || code.length > 1024 || !code.startsWith(UNDO_REMINDER_SHARE_PREFIX)) return null;
      try {
        const data = JSON.parse(decodeURIComponent(code.slice(UNDO_REMINDER_SHARE_PREFIX.length)));
        if (!validSettings(data) || Object.keys(data).some(key => !['schema', 'period', 'streak', 'limits'].includes(key))) return null;
        return { period: data.period, streak: data.period === 'today' ? '1' : data.streak || '1', limits: { ...data.limits } };
      } catch { return null; }
    }

    function reminderSettingsSummary(settings) {
      const window = settings.period === 'today' ? '仅今日 UTC' : '当前趋势范围';
      return [`检查范围 · ${window}`, `连续达标 · ${settings.period === 'today' ? 1 : settings.streak || '1'} 日`,
        ...[...metrics].map(([metric, label]) => `${label} · ${Number(settings.limits[metric]) ? `单日 ≥ ${settings.limits[metric]}` : '关闭'}`)];
    }

    function resetPreferencePreview() {
      preferencePreview = null;
      preferenceSyncPreview.replaceChildren();
      preferenceSyncApply.disabled = true;
    }

    preferenceSyncExport.addEventListener('click', () => {
      if (!canEdit(preferenceSyncExport)) return;
      const settings = { period: draft.period, streak: draft.streak, limits: { ...draft.limits } };
      preferenceSyncOutput.value = reminderSettingsCode(settings);
      preferenceSyncStatus.textContent = '已生成同步码。码中仅含当前草稿，可复制到另一设备；本页偏好没有写入存储。';
      preferenceSyncOutput.focus();
      preferenceSyncOutput.select?.();
    });
    preferenceSyncCopy.addEventListener('click', async () => {
      const code = preferenceSyncOutput.value;
      if (!canEdit(preferenceSyncCopy) || !code || code !== reminderSettingsCode(draft)) return;
      try {
        await globalThis.navigator.clipboard.writeText(code);
        if (canEdit(preferenceSyncCopy) && preferenceSyncOutput.value === code) preferenceSyncStatus.textContent = '已复制同步码。复制不会保存或发送偏好。';
      } catch {
        if (!canEdit(preferenceSyncCopy) || preferenceSyncOutput.value !== code) return;
        preferenceSyncOutput.focus();
        preferenceSyncOutput.select?.();
        preferenceSyncStatus.textContent = '剪贴板不可用，请手动复制已选中的同步码。';
      }
    });
    preferenceSyncInput.addEventListener('input', () => {
      resetPreferencePreview();
      preferenceSyncStatus.textContent = preferenceSyncInput.value ? '同步码已更改，请重新预览。' : '';
    });
    preferenceSyncPreviewButton.addEventListener('click', () => {
      if (!canEdit(preferenceSyncPreviewButton)) return;
      const settings = parseReminderSettingsCode(preferenceSyncInput.value.trim());
      resetPreferencePreview();
      if (!settings) {
        preferenceSyncStatus.textContent = '同步码版本、长度或阈值无效；当前草稿保持不变。';
        return;
      }
      const currentDraft = { period: draft.period, streak: draft.streak, limits: { ...draft.limits } };
      const before = reminderSettingsSummary(currentDraft);
      const after = reminderSettingsSummary(settings);
      preferenceSyncPreview.replaceChildren(...after.map((value, index) => {
        const line = create('span');
        line.textContent = `${before[index] === value ? '相同' : `${before[index]} → `}${value}`;
        if (before[index] !== value) line.className = 'is-changed';
        return line;
      }));
      preferencePreview = { code: preferenceSyncInput.value.trim(), settings, baseline: JSON.stringify(currentDraft) };
      preferenceSyncApply.disabled = false;
      preferenceSyncStatus.textContent = '已预览同步差异。确认后只更新本页草稿，不会覆盖已保存偏好。';
    });
    preferenceSyncApply.addEventListener('click', () => {
      if (!canEdit(preferenceSyncApply) || preferenceSyncApply.disabled || !preferencePreview) return;
      const settings = parseReminderSettingsCode(preferenceSyncInput.value.trim());
      if (!settings || preferencePreview.code !== preferenceSyncInput.value.trim() ||
          preferencePreview.baseline !== JSON.stringify(draft)) {
        resetPreferencePreview();
        preferenceSyncStatus.textContent = '同步码或本页草稿已变化，请重新预览。';
        return;
      }
      draft = { period: settings.period, streak: settings.streak, limits: { ...settings.limits } };
      resetPreferencePreview();
      preferenceSyncStatus.textContent = '已应用同步偏好到本页草稿。需要持久化时，请另行保存提醒偏好。';
      renderUndoTrend();
      preferenceSyncTitle.focus();
    });

    function canEdit(control) {
      return current() && !trend.hidden && control.isConnected && !control.disabled && trend.contains(control);
    }

    function validSettings(data) {
      const keys = Object.keys(data || {});
      return data?.schema === UNDO_REMINDER_SCHEMA && (keys.length === 3 || keys.length === 4) &&
        keys.every(key => ['schema', 'period', 'streak', 'limits'].includes(key)) &&
        ['window', 'today'].includes(data.period) && (data.streak === undefined || ['1', '2', '3', '5'].includes(data.streak)) &&
        (data.period !== 'today' || data.streak === undefined || data.streak === '1') &&
        data.limits && Object.keys(data.limits).length === metrics.size &&
        [...metrics.keys()].every(metric => thresholdOptions.has(data.limits[metric]));
    }

    function loadSettings() {
      try {
        if (!preferenceKey) throw new Error();
        const raw = globalThis.localStorage.getItem(preferenceKey);
        if (raw === null) savedSettings = defaultSettings();
        else {
          if (typeof raw !== 'string' || raw.length > 512) throw new Error();
          const data = JSON.parse(raw);
          if (!validSettings(data)) throw new Error();
          savedSettings = { period: data.period, streak: data.streak || '1', limits: data.limits };
        }
        storedSettings = raw;
        draft = { period: savedSettings.period, streak: savedSettings.streak, limits: { ...savedSettings.limits } };
        preferenceStatus.textContent = raw === null ? '尚未保存偏好，默认关闭提醒。' : '已读取本机提醒偏好。';
      } catch {
        storedSettings = undefined;
        preferenceStatus.textContent = '无法读取偏好或格式无效。可在本页调整，原数据保留。';
      }
    }

    function updateSettings(rows) {
      const modified = draft.period !== savedSettings.period || draft.streak !== savedSettings.streak || [...metrics.keys()].some(metric => draft.limits[metric] !== savedSettings.limits[metric]);
      period.value = draft.period;
      threshold.value = draft.limits[trendMetric.value] || '0';
      if (draft.period === 'today' && draft.streak !== '1') draft.streak = '1';
      streak.value = draft.streak;
      streak.disabled = draft.period === 'today';
      const checked = draft.period === 'today' ? rows.slice(-1) : rows;
      let enabled = 0, reached = 0;
      for (const [metric, button] of metricButtons) {
        const limit = Number(draft.limits[metric]);
        const count = limit ? checked.filter(row => row[metric] >= limit).length : 0;
        if (limit) enabled++;
        if (count) reached++;
        button.setAttribute('aria-pressed', String(trendMetric.value === metric));
        button.textContent = `${metrics.get(metric)} · ${limit ? `≥ ${limit} · ${count} 天达标` : '关闭'}`;
      }
      preferenceTitle.textContent = `提醒偏好 · ${enabled} 项开启 · ${reached} 项达标${modified ? ' · 未保存' : ''}`;
      save.disabled = !modified || storedSettings === undefined;
      reload.disabled = !preferenceKey;
      defaults.disabled = !enabled && draft.period === 'window';
      return checked;
    }

    function editSettings() {
      preferenceStatus.textContent = storedSettings === undefined ? '本机偏好不可写，修改仅在本页生效。' : '已在本页应用。保存后可跨刷新使用。';
      renderUndoTrend();
    }

    defaults.addEventListener('click', () => {
      if (!canEdit(defaults)) return;
      draft = defaultSettings();
      editSettings();
      threshold.focus();
    });
    reload.addEventListener('click', () => {
      if (!canEdit(reload)) return;
      loadSettings();
      renderUndoTrend();
    });
    save.addEventListener('click', () => {
      if (!canEdit(save) || storedSettings === undefined) return;
      const data = { schema: UNDO_REMINDER_SCHEMA, ...draft };
      if (!validSettings(data)) return;
      try {
        if (globalThis.localStorage.getItem(preferenceKey) !== storedSettings) {
          preferenceStatus.textContent = '其他标签页已修改偏好，未覆盖。请重新读取后再调整。';
          return;
        }
        const raw = JSON.stringify(data);
        globalThis.localStorage.setItem(preferenceKey, raw);
        storedSettings = raw;
        savedSettings = { period: draft.period, streak: draft.streak, limits: { ...draft.limits } };
        preferenceStatus.textContent = '已保存当前账号的提醒偏好。';
        renderUndoTrend();
        preferenceTitle.focus();
      } catch {
        preferenceStatus.textContent = '保存失败，请检查本机存储权限或容量。修改仍在本页生效。';
      }
    });
    loadSettings();

    function reminderSegmentData(rows) {
      const requiredStreak = draft.period === 'today' ? 1 : Number(draft.streak);
      return [...metrics].map(([metric, label]) => {
        const thresholdValue = Number(draft.limits[metric] || 0);
        const segments = [];
        let currentSegment = null;
        const finish = () => {
          if (currentSegment) {
            currentSegment.days = currentSegment.values.length;
            currentSegment.peak = Math.max(...currentSegment.values);
            currentSegment.qualifies = currentSegment.days >= requiredStreak;
            delete currentSegment.values;
            segments.push(currentSegment);
            currentSegment = null;
          }
        };
        for (const row of rows) {
          if (thresholdValue > 0 && row[metric] >= thresholdValue) {
            if (!currentSegment) currentSegment = { start_date_utc: row.date, end_date_utc: row.date, values: [] };
            currentSegment.end_date_utc = row.date;
            currentSegment.values.push(row[metric]);
          } else finish();
        }
        finish();
        const longest = segments.reduce((best, segment) => segment.days > (best?.days || 0) ? segment : best, null);
        return { metric, label, threshold: thresholdValue, required_streak: requiredStreak,
          qualifying_segments: segments.filter(segment => segment.qualifies).length,
          matched_days: segments.reduce((sum, segment) => sum + segment.days, 0),
          first_match_date_utc: segments[0]?.start_date_utc || null, last_match_date_utc: segments.at(-1)?.end_date_utc || null,
          longest_streak: longest?.days || 0, segments };
      });
    }

    function renderReminderSegments(rows) {
      const data = reminderSegmentData(rows);
      const hasRows = rows.length > 0;
      reminderSegments.hidden = !hasRows;
      reminderSegmentsRows.replaceChildren(...(hasRows ? data : []).map(item => {
        const row = create('li');
        row.setAttribute('role', 'listitem');
        const title = create('strong');
        title.textContent = item.threshold ? `${item.label} · 阈值 ≥ ${item.threshold}` : `${item.label} · 提醒关闭`;
        const summary = create('span');
        summary.textContent = item.threshold
          ? `达标 ${item.matched_days} 天 · 最长连续 ${item.longest_streak} 天 · 首次 ${item.first_match_date_utc || '无'} · 最近 ${item.last_match_date_utc || '无'}`
          : '未配置单日阈值，不计算达标段。';
        row.append(title, summary);
        for (const segment of item.segments) {
          const detail = create('span');
          detail.textContent = `连续段 ${segment.start_date_utc} 至 ${segment.end_date_utc} UTC · ${segment.days} 天 · 峰值 ${segment.peak} · ${segment.qualifies ? '满足提醒连续条件' : `短于 ${item.required_streak} 日提醒条件`}`;
          row.appendChild(detail);
        }
        return row;
      }));
      const active = data.filter(item => item.segments.length);
      const qualifying = data.reduce((sum, item) => sum + item.qualifying_segments, 0);
      reminderSegmentsStatus.textContent = !hasRows ? '' : active.length
        ? `${active.length} 项指标存在阈值段，其中 ${qualifying} 段满足提醒连续条件（${draft.period === 'today' ? 1 : draft.streak} 日）；缺失日期会断开连续段。`
        : '当前趋势范围没有超过已配置阈值的连续日期段。';
      reminderSegmentsJson.disabled = reminderSegmentsCsv.disabled = !current() || !hasRows || !active.length;
      return data;
    }

    function exportReminderSegments(format) {
      const trendRowsForExport = undoTrendRows();
      const rows = draft.period === 'today' ? trendRowsForExport.slice(-1) : trendRowsForExport;
      const segmentMetrics = reminderSegmentData(rows);
      const dataRows = segmentMetrics.flatMap(item => item.segments.map((segment, index) => ({
        metric: item.metric, threshold: item.threshold, required_streak: item.required_streak,
        qualifies: segment.qualifies, segment_index: index + 1,
        start_date_utc: segment.start_date_utc, end_date_utc: segment.end_date_utc,
        days: segment.days, peak: segment.peak,
      })));
      const button = format === 'json' ? reminderSegmentsJson : reminderSegmentsCsv;
      if (!current() || button.disabled || !dataRows.length || !unchanged('导出达标段')) return;
      const data = { schema: UNDO_REMINDER_SEGMENTS_SCHEMA, version: 2,
        period: draft.period, streak: draft.period === 'today' ? 1 : Number(draft.streak),
        window_days: Number(trendDays.value), anchor_date_utc: rows.at(-1)?.date || null,
        thresholds: { ...draft.limits }, sampling: '按 UTC 零填充趋势的连续日期统计；缺失日为零并中断连续段。', rows: dataRows };
      try {
        const started = downloadExport(format, data, 'subhub-undo-reminder-threshold-segments', report => {
          const columns = ['metric', 'threshold', 'required_streak', 'qualifies', 'segment_index', 'start_date_utc', 'end_date_utc', 'days', 'peak'];
          return `\ufeff${columns.join(',')}\r\n${report.rows.map(row => columns.map(column => csvCell(row[column])).join(',')).join('\r\n')}\r\n`;
        });
        reminderSegmentsStatus.textContent = started ? `已发起 ${format.toUpperCase()} 达标段下载；文件不含模板、分组或账号。` : '当前浏览器不支持下载。';
      } catch {
        reminderSegmentsStatus.textContent = '达标段导出失败，请检查下载权限后重试。';
      }
    }

    function updateReminder(rows) {
      const checked = updateSettings(rows);
      const metric = trendMetric.value;
      const limit = Number(threshold.value);
      const requiredStreak = draft.period === 'today' ? 1 : Number(draft.streak);
      let run = [];
      let matches = [];
      for (const row of checked) {
        if (limit && row[metric] >= limit) run.push(row);
        else run = [];
        if (run.length >= requiredStreak) matches = run.slice(-requiredStreak);
      }
      const signature = matches.map(row => `${row.date}:${row[metric]}`).join(',');
      reminderKey = matches.length ? `${draft.period}:${rows.length}:${metric}:${limit}:${requiredStreak}:${signature}` : '';
      if (acknowledged !== reminderKey) acknowledged = '';
      if (snoozedReminder && (snoozedReminder.key !== reminderKey || snoozedReminder.until <= Date.now())) snoozedReminder = null;
      const snoozed = matches.length > 0 && snoozedReminder?.key === reminderKey && snoozedReminder.until > Date.now();
      const active = matches.length > 0 && !acknowledged && !snoozed;
      checkedReminderMetrics = [...metrics.keys()].map(metric => {
        const threshold = Number(draft.limits[metric]);
        let run = [];
        let latestRun = [];
        for (const row of checked) {
          if (threshold && row[metric] >= threshold) run.push(row);
          else run = [];
          if (run.length >= latestRun.length) latestRun = [...run];
        }
        return { metric, threshold, matched_days: threshold ? checked.filter(row => row[metric] >= threshold).length : 0,
          required_streak: draft.period === 'today' ? 1 : Number(draft.streak), consecutive_days: latestRun.length,
          streak_dates: latestRun.map(row => row.date), today_count: rows.at(-1)?.[metric] || 0 };
      });
      renderReminderSegments(checked);
      if (reminderKey !== lastPresentedReminder) {
        if (active) recordReminderActivity('presented');
        lastPresentedReminder = reminderKey;
      }
      renderReminderStatistics();
      lastMatch = null;
      locate.disabled = locate.hidden = !matches.length;
      acknowledge.disabled = acknowledge.hidden = !active;
      snooze.disabled = snooze.hidden = !active;
      restoreSnooze.disabled = restoreSnooze.hidden = !snoozed;
      reminder.classList.toggle('is-active', active);
      if (!rows.length) {
        reminderStatus.textContent = '';
        return;
      }
      if (!limit) {
        reminderStatus.textContent = '可按当前指标设置单日阈值与连续达标天数。仅在本页统计更新时检查，不发送系统通知。';
        return;
      }
      const prefix = `${metrics.get(metric)}单日 ≥ ${limit} · 连续条件 ${requiredStreak} 日 · 今日 UTC ${rows.at(-1)[metric]}`;
      if (!matches.length) {
        const currentRun = checkedReminderMetrics.find(row => row.metric === metric)?.consecutive_days || 0;
        reminderStatus.textContent = `${prefix} · 范围内最长连续 ${currentRun} 日，尚未满足提醒条件。`;
        return;
      }
      const latest = matches.at(-1);
      const state = snoozed ? `已暂缓至 ${new Date(snoozedReminder.until).toISOString().slice(0, 16).replace('T', ' ')} UTC` : active ? '趋势提醒' : '已读';
      reminderStatus.textContent = `${state} · ${prefix} · 连续达标日期 ${matches.map(row => row.date).join('、')}，最近 ${latest.date}（${latest[metric]}）。${snoozed ? '暂缓到期后将在下次趋势刷新时恢复提醒。' : ''}`;
      for (const row of matches) {
        const index = rows.indexOf(row);
        const item = trendRows.children[index];
        item.classList.add('is-threshold');
        item.tabIndex = -1;
        const mark = create('strong');
        mark.textContent = `${metrics.get(metric)}达到阈值`;
        item.appendChild(mark);
        trendChart.children[index].classList.add('is-threshold');
        lastMatch = item;
      }
    }

    function updateUndoStats() {
      exportStatus.textContent = '';
      exportData = null;
      for (const button of exportButtons) button.disabled = !displayed || !undos.size;
      if (!displayed) {
        totals.textContent = '撤销统计暂不可用。';
        renderUndoTrend();
        return;
      }
      const batches = [];
      let restored = 0;
      let skipped = 0;
      let partial = 0;
      for (const record of displayed) {
        const result = undos.get(record.id);
        if (!result) continue;
        batches.push({
          undone_at_utc: new Date(result.at).toISOString(),
          status: result.skipped ? '部分撤销' : '完整撤销',
          restored_items: result.restored,
          skipped_items: result.skipped,
        });
        restored += result.restored;
        skipped += result.skipped;
        if (result.skipped) partial++;
      }
      const full = batches.length - partial;
      exportData = {
        schema: UNDO_STATS_SCHEMA,
        totals: { total_batches: batches.length, full_batches: full, partial_batches: partial, total_restored_items: restored, total_skipped_items: skipped },
        batches,
      };
      totals.textContent = `撤销统计 · ${undoStatsSummary(exportData.totals)}`;
      renderUndoTrend();
    }

    function undoTrendRows() {
      const days = Number(trendDays.value);
      if (!displayed || !undos.size || ![7, 30].includes(days) || !metrics.has(trendMetric.value)) return [];
      const end = Math.floor(Date.now() / DAY) * DAY;
      const start = end - (days - 1) * DAY;
      const totals = Array.from({ length: days }, (_, index) => ({
        date: new Date(start + index * DAY).toISOString().slice(0, 10),
        batches: 0, restored: 0, skipped: 0,
      }));
      const byDate = new Map(totals.map(row => [row.date, row]));
      for (const result of undos.values()) {
        const row = byDate.get(new Date(result.at).toISOString().slice(0, 10));
        if (!row) continue;
        row.batches++;
        row.restored += result.restored;
        row.skipped += result.skipped;
      }
      return totals;
    }

    function renderUndoTrend() {
      const rows = undoTrendRows();
      trend.hidden = !rows.length;
      trendExport.disabled = trend.hidden || !['json', 'csv'].includes(trendFormat.value);
      if (trend.hidden) {
        trendChart.replaceChildren();
        trendRows.replaceChildren();
        trendStatus.textContent = '';
        updateReminder(rows);
        return;
      }
      const metric = trendMetric.value;
      const metricLabel = metrics.get(metric);
      const maximum = Math.max(1, ...rows.map(row => row[metric]));
      trendChart.replaceChildren(...rows.map(row => {
        const bar = create('span');
        bar.style.height = `${row[metric] ? Math.max(2, Math.round(48 * row[metric] / maximum)) : 0}px`;
        bar.title = `${row.date} UTC · ${metricLabel} ${row[metric]}`;
        return bar;
      }));
      trendRows.replaceChildren(...rows.map(row => {
        const item = create('div');
        item.setAttribute('role', 'listitem');
        const time = create('time');
        time.dateTime = `${row.date}T00:00:00.000Z`;
        time.textContent = `${row.date} UTC`;
        const details = create('span');
        details.textContent = `${row.batches} 批 · 恢复 ${row.restored} · 跳过 ${row.skipped}`;
        item.append(time, details);
        return item;
      }));
      const total = rows.reduce((sum, row) => sum + row[metric], 0);
      const message = `${rows[0].date} 至 ${rows.at(-1).date} · ${rows.length} 天 UTC · ${metricLabel} · 共 ${total} · 有记录 ${rows.filter(row => row.batches).length}/${rows.length} 天。`;
      if (trendStatus.textContent !== message) trendStatus.textContent = message;
      updateReminder(rows);
    }

    function exportUndoTrend() {
      if (!current() || !trendExport.isConnected || trendExport.disabled || !unchanged('导出')) return;
      const rows = undoTrendRows();
      if (!rows.length || !['json', 'csv'].includes(trendFormat.value)) return;
      const metric = trendMetric.value;
      const data = { schema: 'subhub.report-template-undo-trend.v1', version: 1, windowDays: Number(trendDays.value), metric, rows };
      try {
        const started = downloadExport(trendFormat.value, data, 'subhub-report-template-undo-trend', ({ rows: values }) => {
          const header = 'date_utc,batches,restored_items,skipped_items';
          return `\ufeff${header}\r\n${values.map(row => `${row.date},${row.batches},${row.restored},${row.skipped}`).join('\r\n')}\r\n`;
        });
        trendStatus.textContent = started ? `已导出 ${data.windowDays} 天 UTC 撤销趋势。文件不含模板、分组或账号。` : '当前浏览器不支持下载。';
      } catch {
        trendStatus.textContent = '撤销趋势导出失败，请检查浏览器下载权限后重试。';
      }
    }
    trendDays.addEventListener('change', renderUndoTrend);
    trendMetric.addEventListener('change', renderUndoTrend);
    threshold.addEventListener('change', () => {
      if (!canEdit(threshold) || !metrics.has(trendMetric.value) || !thresholdOptions.has(threshold.value)) return;
      draft.limits[trendMetric.value] = threshold.value;
      editSettings();
    });
    streak.addEventListener('change', () => {
      if (!canEdit(streak) || !['1', '2', '3', '5'].includes(streak.value)) return;
      draft.streak = streak.value;
      editSettings();
    });
    period.addEventListener('change', () => {
      if (!canEdit(period) || !['window', 'today'].includes(period.value)) return;
      draft.period = period.value;
      if (draft.period === 'today') draft.streak = '1';
      editSettings();
    });
    locate.addEventListener('click', () => {
      if (!current() || locate.disabled || !locate.isConnected || !unchanged('定位')) return;
      renderUndoTrend();
      lastMatch?.focus();
      lastMatch?.scrollIntoView?.({ block: 'nearest' });
    });
    acknowledge.addEventListener('click', () => {
      if (!current() || acknowledge.disabled || !acknowledge.isConnected || !unchanged('确认提醒')) return;
      acknowledged = reminderKey;
      snoozedReminder = null;
      recordReminderActivity('acknowledged');
      renderUndoTrend();
      (locate.disabled ? threshold : locate).focus();
    });
    snooze.addEventListener('click', () => {
      if (!current() || snooze.disabled || !snooze.isConnected || !unchanged('暂缓提醒')) return;
      snoozedReminder = { key: reminderKey, until: Date.now() + DAY };
      recordReminderActivity('snoozed');
      renderUndoTrend();
      restoreSnooze.focus();
    });
    restoreSnooze.addEventListener('click', () => {
      if (!current() || restoreSnooze.disabled || !restoreSnooze.isConnected || !unchanged('恢复提醒')) return;
      snoozedReminder = null;
      recordReminderActivity('resumed');
      renderUndoTrend();
      snooze.focus();
    });
    trendFormat.addEventListener('change', renderUndoTrend);
    trendExport.addEventListener('click', exportUndoTrend);

    function reset() {
      exports.reset();
      if (pending) {
        pending.confirm.remove();
        pending.cancel.remove();
        pending.trigger.hidden = pending.trigger.disabled = false;
        pending.feedback.textContent = '';
        pending = undefined;
      }
      if (cancel.hidden) return;
      clear.textContent = '清空批量操作历史';
      cancel.hidden = cancel.disabled = true;
      status.textContent = '';
    }

    function unchanged(operation) {
      const records = readBulkHistory(key);
      if (records && JSON.stringify(records) === JSON.stringify(displayed)) return true;
      render(records, `历史已更改，已取消${operation}。请核对最新记录。`);
      summary.focus();
      return false;
    }

    function addUndo(row, record, title) {
      const feedback = create('span');
      feedback.className = 'source-card-template-undo';
      feedback.id = `source-card-bulk-undo-${++groupSequence}`;
      feedback.setAttribute('role', 'status');
      row.appendChild(feedback);
      if (!record.id) {
        feedback.textContent = '此记录没有移动标识，仅供查看，无法安全撤销。';
        return;
      }
      const trigger = action('undo', '撤销本次移动', feedback);
      trigger.setAttribute('aria-label', `撤销本次移动 · ${title.textContent}`);
      row.appendChild(trigger);
      const outcome = create('span');
      outcome.className = 'source-card-template-undo-result';
      title.appendChild(outcome);

      function showOutcome({ at, restored, skipped }) {
        const label = create('span');
        label.textContent = `${skipped ? '部分' : '完整'}撤销，恢复 ${restored} 项，跳过 ${skipped} 项`;
        outcome.replaceChildren(historyTime(at), label);
      }
      if (undos.has(record.id)) showOutcome(undos.get(record.id));

      function undo(confirming) {
        if (!current() || !trigger.isConnected || !unchanged('撤销')) return;
        reset();
        beforeChange();
        status.textContent = '';
        const plan = prepareUndo(record);
        if (!plan || !plan.count) {
          feedback.textContent = plan ? `没有可恢复的收藏。${plan.details}` : '本机模板库已更改或不可用，已取消撤销。请核对最新列表。';
          trigger.focus();
          return;
        }
        const skipped = record.items.length - plan.count;
        const counts = `${plan.count} 项收藏，跳过 ${skipped} 项。`;
        if (confirming) {
          const message = `已恢复 ${counts}`;
          if (restore(plan.next, message)) {
            const result = { at: Date.now(), restored: plan.count, skipped };
            undos.set(record.id, result);
            showOutcome(result);
            updateUndoStats();
            feedback.textContent = message + plan.details;
          } else feedback.textContent = '无法写入本机模板库，撤销未执行。';
          trigger.focus();
          return;
        }
        feedback.textContent = `确定撤销本次移动？将恢复 ${counts}${plan.details}`;
        const confirm = action('undo-confirm', '确认撤销', feedback);
        const cancelUndo = action('undo-cancel', '取消撤销', feedback);
        confirm.addEventListener('click', () => {
          if (pending?.confirm === confirm && confirm.isConnected) undo(true);
        });
        cancelUndo.addEventListener('click', () => {
          if (!current() || pending?.cancel !== cancelUndo || !cancelUndo.isConnected) return;
          reset();
          feedback.textContent = '已取消撤销。';
          trigger.focus();
        });
        trigger.hidden = trigger.disabled = true;
        pending = { trigger, feedback, confirm, cancel: cancelUndo };
        row.append(confirm, cancelUndo);
        cancelUndo.focus();
      }
      trigger.addEventListener('click', () => { if (!trigger.disabled) undo(false); });
      row.addEventListener('toggle', () => {
        if (!row.open && pending?.trigger === trigger) reset();
      });
    }

    function render(records, message = '') {
      reset();
      if (records?.length === 0) {
        exports.empty();
      }
      if (!records?.length) {
        resetReminderStatistics();
        lastPresentedReminder = acknowledged = '';
        snoozedReminder = null;
      }
      for (const record of displayed || []) {
        if (!undos.has(record.id)) continue;
        const retained = records?.find(item => item.id === record.id);
        if (!retained || JSON.stringify(retained) !== JSON.stringify(record)) undos.delete(record.id);
      }
      displayed = records;
      updateUndoStats();
      clear.disabled = !records?.length;
      summary.textContent = `批量操作历史 · ${records ? `${records.length} 条` : '不可用'}`;
      status.textContent = !records ? '无法读取批量操作历史或格式无效，已停止写入以保护原数据。'
        : message || (records.length ? '' : '暂无批量移动记录。');
      list.replaceChildren();
      for (const record of records || []) {
        const row = create('details');
        row.open = record === records[0];
        const title = create('summary');
        const counts = create('span');
        counts.textContent = `移动 ${record.items.length} 项至${historyGroup(record.to)}，跳过 ${record.skipped} 项`;
        title.append(historyTime(record.at), counts);
        const items = create('dl');
        for (const item of record.items) {
          const name = create('dt');
          name.textContent = item.name;
          const change = create('dd');
          change.textContent = `从${historyGroup(item.from)}移至${historyGroup(record.to)}`;
          items.append(name, change);
        }
        row.append(title, items);
        addUndo(row, record, title);
        list.appendChild(row);
      }
    }

    function record(id, to, changed, skipped) {
      const records = readBulkHistory(key);
      if (!records) {
        render(null);
        return false;
      }
      if (!records.length) exports.empty();
      const items = changed.map(entry => ({ name: entry.name, from: entry.group || '', template: id ? entry.template : undefined }));
      const next = [{ id, at: Date.now(), to, skipped, items }, ...records].slice(0, BULK_HISTORY_LIMIT);
      const serialized = JSON.stringify({ schema: BULK_HISTORY_SCHEMA, records: next });
      if (serialized.length > BULK_HISTORY_SIZE || (id && records.some(record => record.id === id))) {
        render(records, '本次历史超出存储限制或标识重复，原历史未更改。');
        return false;
      }
      try {
        globalThis.localStorage.setItem(key, serialized);
      } catch {
        render(records, '无法保存本次历史，请检查浏览器存储权限与容量。');
        return false;
      }
      render(next);
      return true;
    }

    clear.addEventListener('click', () => {
      if (!current() || clear.disabled || !clear.isConnected || !unchanged('清空')) return;
      if (cancel.hidden) {
        reset();
        beforeChange();
        clear.textContent = '确认清空历史';
        cancel.hidden = cancel.disabled = false;
        status.textContent = `确定清空当前账号的 ${displayed.length} 条历史？本页撤销统计和导出历史也会清空。此操作无法撤销，不会更改模板或分组。`;
        cancel.focus();
        return;
      }
      try {
        globalThis.localStorage.removeItem(key);
      } catch {
        render(displayed, '无法清空历史，请检查浏览器存储权限。');
        clear.focus();
        return;
      }
      render([], '已清空批量操作历史，模板和分组保持不变。');
      summary.focus();
    });
    cancel.addEventListener('click', () => {
      if (!current() || cancel.disabled || !cancel.isConnected) return;
      reset();
      status.textContent = '已取消清空历史。';
      clear.focus();
    });
    panel.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || (!pending && cancel.hidden)) return;
      event.preventDefault();
      event.stopPropagation();
      (pending?.cancel || cancel).click();
    });
    panel.addEventListener('toggle', () => {
      if (!panel.open) reset();
      else if (current()) render(readBulkHistory(key));
    });
    render(readBulkHistory(key));
    return { panel, record, reset, refresh: () => exports.refresh() };
  }

  function filterPresetSharing({ kind, label, field, ready, selected, unchanged, cancelDeletion, capture, valid, describe, apply }) {
    const panel = create('details');
    panel.className = 'source-card-filter-sharing';
    const title = create('summary');
    title.textContent = `分享与接收${label}筛选预设`;
    const hint = create('p');
    hint.textContent = `${kind === 'library' ? '分享码会公开搜索词、收藏开关和组名。' : '分享码会公开格式、结果和 UTC 日期范围。'}请先核对内容。码中省略本机预设名、账号、模板和下载记录。`;
    const status = create('span');
    status.id = `source-card-filter-share-${++groupSequence}`;
    status.dataset.sourceCardRead = `share-template-${kind === 'exports' ? 'bulk-history-undo-exports-' : ''}filter-preset-share-status`;
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('aria-atomic', 'true');
    const controls = create('div');
    controls.className = 'source-card-filter-preset-controls';
    const add = (tag, text, suffix) => field(tag, text, `-share-${suffix}`, controls, status);
    const generate = add('button', '生成所选预设分享码', 'generate');
    const copy = add('button', '复制分享码', 'copy');
    const output = add('textarea', '本机生成的筛选分享码', 'output');
    output.readOnly = true;
    output.parentNode.hidden = true;
    const input = add('textarea', `粘贴${label}筛选分享码`, 'input');
    for (const area of [input, output]) {
      area.rows = 2;
      area.spellcheck = false;
      area.maxLength = FILTER_SHARE_LIMIT + 1;
    }
    const inspect = add('button', '预览筛选差异', 'preview');
    const clear = add('button', '清除分享码', 'clear');
    const details = create('div');
    details.className = 'source-card-filter-differences';
    details.id = `${status.id}-diff`;
    inspect.setAttribute('aria-controls', details.id);
    const exportControls = create('div');
    exportControls.className = 'source-card-filter-preset-controls';
    exportControls.hidden = true;
    const exportJson = field('button', '下载筛选差异 JSON', '-share-export-json', exportControls, status);
    const exportCsv = field('button', '下载筛选差异 CSV', '-share-export-csv', exportControls, status);
    const confirm = field('button', '套用到本页筛选', '-share-apply', panel, status);
    confirm.setAttribute('aria-describedby', `${details.id} ${status.id}`);
    panel.replaceChildren(title, hint, controls, details, exportControls, confirm, status);
    let outgoing = '';
    let preview;
    let sequence = 0;

    function parse(code) {
      if (code.length > FILTER_SHARE_LIMIT || !code.startsWith(FILTER_SHARE_PREFIX)) return null;
      try {
        const data = JSON.parse(decodeURIComponent(code.slice(FILTER_SHARE_PREFIX.length)));
        if (data?.kind !== kind || Object.keys(data).length !== 2 || !data.values || !valid(data.values)) return null;
        return data.values;
      } catch { return null; }
    }

    function reset(message = '', keepInput = false) {
      sequence++;
      preview = null;
      outgoing = output.value = '';
      if (!keepInput) input.value = '';
      output.parentNode.hidden = true;
      inspect.disabled = clear.disabled = copy.disabled = confirm.disabled = true;
      exportJson.disabled = exportCsv.disabled = true;
      exportControls.hidden = true;
      details.replaceChildren();
      status.textContent = message;
    }

    function show(values, baseline) {
      const previous = baseline && describe(baseline);
      details.replaceChildren(...describe(values).map(([title, value], index) => {
        const row = create('span');
        const before = previous?.[index][1];
        const changed = previous && before !== value;
        row.textContent = `${title} · ${changed ? `${before} → ` : ''}${value}${previous && !changed ? '（相同）' : ''}`;
        if (changed) row.className = 'is-changed';
        return row;
      }));
    }

    generate.addEventListener('click', () => {
      const record = selected();
      if (!ready(generate) || !record || !unchanged()) return;
      cancelDeletion();
      reset();
      outgoing = FILTER_SHARE_PREFIX + encodeURIComponent(JSON.stringify({ kind, values: record.values }));
      output.value = outgoing;
      output.parentNode.hidden = copy.disabled = clear.disabled = false;
      show(record.values);
      status.textContent = '已生成所选预设的分享码，请核对筛选条件后复制。';
    });
    copy.addEventListener('click', async () => {
      if (!ready(copy) || !outgoing || output.value !== outgoing || !unchanged()) return;
      const request = ++sequence;
      try {
        await globalThis.navigator.clipboard.writeText(outgoing);
        if (request === sequence && ready(copy)) status.textContent = '已复制筛选预设分享码。';
      } catch {
        if (request !== sequence || !ready(copy)) return;
        output.focus();
        output.select?.();
        status.textContent = '剪贴板不可用，请手动复制已选中的分享码。';
      }
    });
    input.addEventListener('input', () => {
      cancelDeletion();
      reset('', true);
      clear.disabled = !input.value;
      inspect.disabled = !input.value.trim();
    });
    inspect.addEventListener('click', () => {
      if (!ready(inspect) || !unchanged()) return;
      const values = input.value.length <= FILTER_SHARE_LIMIT && parse(input.value.trim());
      preview = null;
      confirm.disabled = true;
      details.replaceChildren();
      if (!values) {
        status.textContent = `请检查分享码版本、长度和筛选条件，只能接收${label}预设。`;
        return;
      }
      const before = capture();
      show(values, before);
      preview = { code: input.value, before, values, baseline: JSON.stringify(before) };
      exportControls.hidden = false;
      exportJson.disabled = exportCsv.disabled = false;
      confirm.disabled = false;
      status.textContent = '已预览当前值 → 分享值。套用将重置勾选和待确认操作，原预设保持不变。';
    });
    function exportComparison(format) {
      const button = format === 'json' ? exportJson : exportCsv;
      if (!ready(button) || !preview || !unchanged()) return;
      if (input.value !== preview.code || JSON.stringify(capture()) !== preview.baseline || !parse(input.value.trim())) {
        reset('筛选或分享码已变化，请重新预览后导出。', true);
        return;
      }
      const current = describe(preview.before);
      const keys = Object.keys(preview.before);
      const fields = current.map(([name], index) => ({
        field: name,
        current: preview.before[keys[index]],
        shared: preview.values[keys[index]],
        changed: preview.before[keys[index]] !== preview.values[keys[index]],
      }));
      const data = { schema: FILTER_COMPARISON_SCHEMA, version: 1, kind, fields };
      try {
        const started = downloadExport(format, data, `subhub-${kind}-filter-comparison`, ({ fields: rows }) => {
          const header = ['field', 'current', 'shared', 'changed'];
          return `\ufeff${header.join(',')}\r\n${rows.map(row => header.map(fieldName => csvCell(row[fieldName])).join(',')).join('\r\n')}\r\n`;
        });
        status.textContent = started
          ? `已发起筛选差异 ${format.toUpperCase()} 下载。文件包含本页与分享值，可能含搜索词或分组名称。`
          : '当前浏览器不支持文件下载。';
      } catch {
        status.textContent = '筛选差异下载失败，请检查浏览器下载权限后重试。';
      }
    }
    exportJson.addEventListener('click', () => exportComparison('json'));
    exportCsv.addEventListener('click', () => exportComparison('csv'));
    confirm.addEventListener('click', () => {
      if (!ready(confirm) || !preview || !unchanged()) return;
      const values = parse(input.value.trim());
      if (!values || input.value !== preview.code || JSON.stringify(capture()) !== preview.baseline) {
        preview = null;
        confirm.disabled = true;
        details.replaceChildren();
        status.textContent = '分享码或本页条件已变化，请重新预览。';
        return;
      }
      const warning = apply(values);
      if (warning) status.textContent = warning;
      else reset('已套用分享筛选。输入名称即可在本机另存。');
    });
    function discard() {
      reset('已清除分享码，筛选保持不变。');
      input.focus();
    }
    clear.addEventListener('click', () => { if (ready(clear)) discard(); });
    panel.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || !ready(clear)) return;
      event.preventDefault();
      event.stopPropagation();
      discard();
    });
    reset();
    return {
      panel, reset,
      sync(locked) {
        if (locked) reset();
        generate.disabled = locked || !selected();
        input.disabled = locked;
      },
    };
  }

  function savedFilters({ key, scope = '', label, help, current, capture, valid, describe, apply, onRecordsChange = () => {} }) {
    const panel = create('details');
    panel.className = 'source-card-filter-presets';
    const usageKey = key ? `${key}.usage.v1` : '';
    const title = create('summary');
    const description = create('p');
    description.textContent = `按账号在本机最多保存 ${REPORT_FILTER_PRESET_LIMIT} 套。先选择并预览筛选差异，再确认应用。${help}`;
    const controls = create('div');
    controls.className = 'source-card-filter-preset-controls';
    const status = create('span');
    status.id = `source-card-filter-preset-status-${++groupSequence}`;
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('aria-atomic', 'true');
    const prefix = `share-template-${scope}filter-preset`;
    status.dataset.sourceCardRead = `${prefix}-status`;
    function field(tag, text, suffix, parent = controls, feedback = status) {
      const control = create(tag);
      control.dataset.sourceCardRead = prefix + suffix;
      control.setAttribute('aria-describedby', feedback.id);
      if (tag === 'button') {
        control.className = 'btn btn-ghost btn-sm';
        control.type = 'button';
        control.textContent = text;
        parent.appendChild(control);
      } else {
        const caption = create('label');
        caption.textContent = text;
        control.className = 'input';
        control.autocomplete = 'off';
        control.value = '';
        caption.appendChild(control);
        parent.appendChild(caption);
      }
      return control;
    }
    const picker = field('select', `应用${label}筛选预设`, '');
    const presetSearch = field('input', '搜索预设名称', '-search');
    presetSearch.type = 'search';
    presetSearch.maxLength = 32;
    const presetSort = field('select', '预设排序', '-sort');
    for (const [value, text] of [['saved', '保存顺序'], ['name', '名称排序'], ['recent', '最近使用'], ['uses', '使用次数']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      presetSort.appendChild(option);
    }
    presetSort.value = 'saved';
    const favoriteOnly = field('button', '仅显示置顶预设', '-favorites-only');
    favoriteOnly.setAttribute('aria-pressed', 'false');
    const favoriteToggle = field('button', '置顶所选预设', '-favorite-toggle');
    const selectVisiblePresets = field('button', '将当前筛选结果加入批量整理', '-select-visible');
    const favoriteSummary = create('span');
    favoriteSummary.className = 'source-card-filter-preset-favorites-summary';
    favoriteSummary.dataset.sourceCardRead = `${prefix}-favorites-summary`;
    favoriteSummary.setAttribute('role', 'status');
    favoriteSummary.setAttribute('aria-live', 'polite');
    const presetSearchResults = create('span');
    presetSearchResults.className = 'source-card-filter-preset-search-results';
    presetSearchResults.dataset.sourceCardRead = `${prefix}-search-results`;
    presetSearchResults.setAttribute('aria-live', 'polite');
    controls.append(favoriteOnly, favoriteToggle, selectVisiblePresets, favoriteSummary, presetSearchResults);
    const name = field('input', '预设名称（最多 32 字）', '-name');
    name.maxLength = 32;
    const save = field('button', '保存当前筛选', '-save');
    const rename = field('button', '重命名预设', '-rename');
    const remove = field('button', '删除预设', '-delete');
    const refresh = field('button', '重新读取预设', '-refresh');
    const previewButton = field('button', '预览所选筛选', '-preview');
    const applyButton = field('button', '确认应用筛选', '-apply');
    const undoApplyButton = field('button', '撤销最近一次筛选应用', '-undo-apply');
    const previewArea = create('div');
    previewArea.className = 'source-card-filter-preset-preview';
    previewArea.dataset.sourceCardRead = `${prefix}-preview-result`;
    previewArea.setAttribute('role', 'region');
    previewArea.setAttribute('aria-label', `${label}筛选预设差异`);
    previewArea.setAttribute('aria-live', 'polite');
    const analytics = create('details');
    analytics.className = 'source-card-filter-preset-analytics';
    const analyticsTitle = create('summary');
    analyticsTitle.textContent = '预设命中统计与导出';
    const analyticsHelp = create('p');
    analyticsHelp.textContent = '按当前筛选计算每套预设的字段差异和是否完全相同；可组合命中状态、变化字段、使用次数、最近应用与排序，下载顺序与当前排序一致。统计只读本机预设，不会套用筛选。导出文件可能包含预设名称，请先核对。';
    const analyticsControls = create('div');
    analyticsControls.className = 'source-card-filter-preset-controls';
    const analyticsSelectVisible = create('button');
    analyticsSelectVisible.type = 'button';
    analyticsSelectVisible.className = 'btn btn-ghost btn-sm';
    analyticsSelectVisible.dataset.sourceCardRead = `${prefix}-analytics-select-visible`;
    analyticsSelectVisible.textContent = '选择统计结果';
    const analyticsClearSelection = create('button');
    analyticsClearSelection.type = 'button';
    analyticsClearSelection.className = 'btn btn-ghost btn-sm';
    analyticsClearSelection.dataset.sourceCardRead = `${prefix}-analytics-clear-selection`;
    analyticsClearSelection.textContent = '清空批量选择';
    const analyticsSelectionStatus = create('span');
    analyticsSelectionStatus.dataset.sourceCardRead = `${prefix}-analytics-selection-status`;
    analyticsSelectionStatus.setAttribute('role', 'status');
    analyticsSelectionStatus.setAttribute('aria-live', 'polite');
    const analyticsSortLabel = create('label');
    analyticsSortLabel.textContent = '统计排序';
    const analyticsSort = create('select');
    analyticsSort.className = 'input';
    analyticsSort.dataset.sourceCardRead = `${prefix}-analytics-sort`;
    for (const [value, text] of [['saved', '保存顺序'], ['match', '命中优先'], ['changes', '变化多优先'],
      ['uses', '使用次数多优先'], ['recent', '最近应用优先']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      analyticsSort.appendChild(option);
    }
    analyticsSort.value = 'saved';
    analyticsSortLabel.appendChild(analyticsSort);
    const analyticsMatchLabel = create('label');
    analyticsMatchLabel.textContent = '命中状态';
    const analyticsMatch = create('select');
    analyticsMatch.className = 'input';
    analyticsMatch.dataset.sourceCardRead = `${prefix}-analytics-match`;
    for (const [value, text] of [['all', '全部预设'], ['match', '完全命中'], ['changed', '存在差异']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      analyticsMatch.appendChild(option);
    }
    analyticsMatch.value = 'all';
    analyticsMatchLabel.appendChild(analyticsMatch);
    const analyticsUsageLabel = create('label');
    analyticsUsageLabel.textContent = '应用记录';
    const analyticsUsage = create('select');
    analyticsUsage.className = 'input';
    analyticsUsage.dataset.sourceCardRead = `${prefix}-analytics-usage`;
    for (const [value, text] of [['all', '全部使用情况'], ['used', '已应用过'], ['unused', '从未应用']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      analyticsUsage.appendChild(option);
    }
    analyticsUsage.value = 'all';
    analyticsUsageLabel.appendChild(analyticsUsage);
    const analyticsRecencyLabel = create('label');
    analyticsRecencyLabel.textContent = '最近应用时间';
    const analyticsRecency = create('select');
    analyticsRecency.className = 'input';
    analyticsRecency.dataset.sourceCardRead = `${prefix}-analytics-recency`;
    for (const [value, text] of [['all', '不限最近应用'], ['7d', '最近 7 日有应用'], ['30d', '最近 8–30 日有应用'],
      ['older', '超过 30 日未应用'], ['never', '从未应用'], ['future', '应用时间在未来']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      analyticsRecency.appendChild(option);
    }
    analyticsRecency.value = 'all';
    analyticsRecencyLabel.appendChild(analyticsRecency);
    function analyticsCountInput(kind, labelText) {
      const label = create('label');
      label.textContent = labelText;
      const input = create('input');
      input.type = 'number';
      input.className = 'input';
      input.min = '0';
      input.max = '1000000';
      input.step = '1';
      input.value = '';
      input.dataset.sourceCardRead = `${prefix}-analytics-${kind}-uses`;
      input.setAttribute('aria-label', labelText);
      label.appendChild(input);
      return [label, input];
    }
    const [analyticsMinimumUsesLabel, analyticsMinimumUses] = analyticsCountInput('minimum', '应用次数最小值');
    const [analyticsMaximumUsesLabel, analyticsMaximumUses] = analyticsCountInput('maximum', '应用次数最大值');
    const analyticsFieldLabel = create('label');
    analyticsFieldLabel.textContent = '变化字段';
    const analyticsField = create('select');
    analyticsField.className = 'input';
    analyticsField.dataset.sourceCardRead = `${prefix}-analytics-field`;
    analyticsField.value = 'all';
    analyticsFieldLabel.appendChild(analyticsField);
    const analyticsJson = create('button');
    analyticsJson.type = 'button';
    analyticsJson.className = 'btn btn-ghost btn-sm';
    analyticsJson.dataset.sourceCardRead = `${prefix}-analytics-export-json`;
    analyticsJson.textContent = '导出统计 JSON';
    const analyticsCsv = create('button');
    analyticsCsv.type = 'button';
    analyticsCsv.className = 'btn btn-ghost btn-sm';
    analyticsCsv.dataset.sourceCardRead = `${prefix}-analytics-export-csv`;
    analyticsCsv.textContent = '导出统计 CSV';
    analyticsControls.append(analyticsSortLabel, analyticsMatchLabel, analyticsUsageLabel, analyticsRecencyLabel,
      analyticsMinimumUsesLabel, analyticsMaximumUsesLabel, analyticsFieldLabel,
      analyticsSelectVisible, analyticsClearSelection, analyticsJson, analyticsCsv, analyticsSelectionStatus);
    const analyticsStatus = create('span');
    analyticsStatus.dataset.sourceCardRead = `${prefix}-analytics-status`;
    analyticsStatus.setAttribute('role', 'status');
    analyticsStatus.setAttribute('aria-live', 'polite');
    const usageSummary = create('span');
    usageSummary.className = 'source-card-filter-preset-usage-summary';
    usageSummary.dataset.sourceCardRead = `${prefix}-usage-summary`;
    usageSummary.setAttribute('role', 'status');
    usageSummary.setAttribute('aria-live', 'polite');
    const analyticsDistribution = create('dl');
    analyticsDistribution.className = 'source-card-filter-preset-analytics-distribution';
    analyticsDistribution.dataset.sourceCardRead = `${prefix}-analytics-distribution`;
    analyticsDistribution.setAttribute('aria-label', `${label}筛选预设差异字段分布`);
    const analyticsPatterns = create('details');
    analyticsPatterns.className = 'source-card-filter-preset-analytics-patterns';
    const analyticsPatternsTitle = create('summary');
    analyticsPatternsTitle.textContent = '组合差异模式';
    const analyticsPatternsHelp = create('p');
    analyticsPatternsHelp.textContent = '按当前命中、使用情况和字段条件统计各预设的完整差异组合；应用次数仅来自本机留存记录。';
    const analyticsPatternRows = create('ol');
    analyticsPatternRows.dataset.sourceCardRead = `${prefix}-analytics-pattern-rows`;
    analyticsPatternRows.setAttribute('aria-label', `${label}筛选预设组合差异统计`);
    analyticsPatterns.append(analyticsPatternsTitle, analyticsPatternsHelp, analyticsPatternRows);
    const analyticsRows = create('ol');
    analyticsRows.className = 'source-card-filter-preset-analytics-rows';
    analyticsRows.dataset.sourceCardRead = `${prefix}-analytics-rows`;
    analyticsRows.setAttribute('aria-label', `${label}筛选预设命中统计`);
    const analyticsEmpty = create('p');
    analyticsEmpty.className = 'source-card-filter-preset-analytics-empty';
    analyticsEmpty.dataset.sourceCardRead = `${prefix}-analytics-empty`;
    analyticsEmpty.setAttribute('role', 'status');
    analyticsEmpty.hidden = true;
    analytics.append(analyticsTitle, analyticsHelp, analyticsControls, analyticsStatus, usageSummary, analyticsDistribution,
      analyticsPatterns, analyticsRows, analyticsEmpty);
    const transferPanel = create('details');
    transferPanel.className = 'source-card-filter-preset-transfer';
    const transferTitle = create('summary');
    transferTitle.textContent = '筛选预设导入与导出';
    const transferHelp = create('p');
    transferHelp.textContent = '可备份或迁移当前类型的命名预设。文件只包含预设名和筛选值，不含账号或数据记录；搜索词与分组名可能敏感，请先核对。导入只改本机预设库，不会套用或改变当前筛选。';
    const transferControls = create('div');
    transferControls.className = 'source-card-filter-preset-controls';
    const transferStatus = create('span');
    transferStatus.dataset.sourceCardRead = `${prefix}-bundle-status`;
    transferStatus.setAttribute('aria-live', 'polite');
    transferStatus.setAttribute('aria-atomic', 'true');
    const transferExport = field('button', '下载筛选预设 JSON', '-bundle-export', transferControls, transferStatus);
    const transferInput = field('textarea', '粘贴筛选预设 JSON', '-bundle-input', transferControls, transferStatus);
    transferInput.rows = 3;
    transferInput.maxLength = REPORT_FILTER_PRESET_TRANSFER_SIZE;
    transferInput.spellcheck = false;
    const transferMode = field('select', '同名预设处理方式', '-bundle-mode', transferControls, transferStatus);
    for (const [value, text] of [['merge-keep', '合并并保留本机同名项'], ['merge-replace', '合并并替换本机同名项'], ['replace', '替换整套本机预设']]) {
      const item = create('option');
      item.value = value;
      item.textContent = text;
      transferMode.appendChild(item);
    }
    transferMode.value = 'merge-keep';
    const transferPreviewButton = field('button', '预览导入差异', '-bundle-preview', transferControls, transferStatus);
    const transferApplyButton = field('button', '确认导入预设', '-bundle-apply', transferControls, transferStatus);
    transferApplyButton.disabled = true;
    const transferPreview = create('div');
    transferPreview.className = 'source-card-filter-preset-transfer-preview';
    transferPreview.dataset.sourceCardRead = `${prefix}-bundle-preview-result`;
    transferPreview.setAttribute('role', 'region');
    transferPreview.setAttribute('aria-label', `${label}筛选预设导入差异`);
    transferPreview.setAttribute('aria-live', 'polite');
    const shareBundle = create('details');
    shareBundle.className = 'source-card-filter-preset-share-bundle';
    const shareBundleTitle = create('summary');
    shareBundleTitle.textContent = '分享选中的多套预设';
    const shareBundleHelp = create('p');
    shareBundleHelp.textContent = '分享码仅包含你勾选的预设名称和筛选值，不含账号、记录或模板；搜索词和分组名可能敏感。接收者须预览差异并确认写入本机预设库。';
    const shareBundleSelection = create('fieldset');
    const shareBundleLegend = create('legend');
    shareBundleLegend.textContent = '选择要分享的预设';
    const shareBundleSearchLabel = create('label');
    shareBundleSearchLabel.textContent = '按名称筛选分享预设';
    const shareBundleSearch = create('input');
    shareBundleSearch.className = 'input';
    shareBundleSearch.type = 'search';
    shareBundleSearch.value = '';
    shareBundleSearch.maxLength = 32;
    shareBundleSearch.autocomplete = 'off';
    shareBundleSearch.dataset.sourceCardRead = `${prefix}-share-bundle-search`;
    shareBundleSearch.setAttribute('aria-label', '按名称筛选分享预设');
    shareBundleSearchLabel.appendChild(shareBundleSearch);
    const shareBundleSelectionControls = create('div');
    shareBundleSelectionControls.className = 'source-card-filter-preset-controls';
    const shareBundleSelectVisible = field('button', '选择搜索结果', '-share-bundle-select-visible', shareBundleSelectionControls, transferStatus);
    const shareBundleClearSelection = field('button', '清空分享选择', '-share-bundle-clear-selection', shareBundleSelectionControls, transferStatus);
    const shareBundleDeleteSelected = field('button', '删除所选预设', '-share-bundle-delete-selected', shareBundleSelectionControls, transferStatus);
    const shareBundleConfirmDelete = field('button', '确认删除所选预设', '-share-bundle-delete-confirm', shareBundleSelectionControls, transferStatus);
    shareBundleConfirmDelete.hidden = true;
    const shareBundleSelectionStatus = create('span');
    shareBundleSelectionStatus.dataset.sourceCardRead = `${prefix}-share-bundle-selection-status`;
    shareBundleSelectionStatus.setAttribute('aria-live', 'polite');
    const shareBundleChoices = create('div');
    shareBundleChoices.className = 'source-card-filter-preset-share-choices';
    shareBundleSelection.append(shareBundleLegend, shareBundleSearchLabel, shareBundleSelectionControls,
      shareBundleSelectionStatus, shareBundleChoices);
    const shareBundleControls = create('div');
    shareBundleControls.className = 'source-card-filter-preset-controls';
    const shareBundleGenerate = field('button', '生成所选预设分享码', '-share-bundle-generate', shareBundleControls, transferStatus);
    const shareBundleCopy = field('button', '复制多预设分享码', '-share-bundle-copy', shareBundleControls, transferStatus);
    const shareBundleOutput = field('textarea', '本机生成的多预设分享码', '-share-bundle-output', shareBundleControls, transferStatus);
    shareBundleOutput.readOnly = true;
    shareBundleOutput.rows = 2;
    shareBundleOutput.maxLength = FILTER_BUNDLE_SHARE_LIMIT;
    shareBundleOutput.spellcheck = false;
    const shareBundleInput = field('textarea', `粘贴${label}多预设分享码`, '-share-bundle-input', shareBundleControls, transferStatus);
    shareBundleInput.rows = 2;
    shareBundleInput.maxLength = FILTER_BUNDLE_SHARE_LIMIT;
    shareBundleInput.spellcheck = false;
    shareBundleInput.autocomplete = 'off';
    const shareBundleMode = field('select', '分享预设同名处理方式', '-share-bundle-mode', shareBundleControls, transferStatus);
    for (const [value, text] of [['merge-keep', '合并并保留本机同名项'], ['merge-replace', '合并并替换本机同名项'], ['replace', '替换整套本机预设']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      shareBundleMode.appendChild(option);
    }
    shareBundleMode.value = 'merge-keep';
    const shareBundlePreviewButton = field('button', '预览分享预设差异', '-share-bundle-preview', shareBundleControls, transferStatus);
    const shareBundleApplyButton = field('button', '确认导入分享预设', '-share-bundle-apply', shareBundleControls, transferStatus);
    shareBundleApplyButton.disabled = true;
    const shareBundlePreview = create('div');
    shareBundlePreview.className = 'source-card-filter-preset-transfer-preview';
    shareBundlePreview.dataset.sourceCardRead = `${prefix}-share-bundle-preview-result`;
    shareBundlePreview.setAttribute('role', 'region');
    shareBundlePreview.setAttribute('aria-label', `${label}多预设分享导入差异`);
    shareBundlePreview.setAttribute('aria-live', 'polite');
    shareBundle.append(shareBundleTitle, shareBundleHelp, shareBundleSelection, shareBundleControls, shareBundlePreview);
    transferPanel.append(transferTitle, transferHelp, transferControls, transferPreview, transferStatus, shareBundle);
    panel.append(title, description, controls, previewArea, analytics, status, transferPanel);
    let records = [];
    let snapshot;
    let pending;
    let preview;
    let transferPreviewData;
    let shareBundleCode = '';
    let shareBundlePreviewData;
    let shareBundleSelectionState = new Set();
    let pendingShareBundleDeletion;
    let lastAppliedFilters;
    let usage = new Map();
    let usageSnapshot;
    let usageConflict = false;
    const favoritesKey = key ? `${key}.favorites.v1` : '';
    let favorites = new Set();
    let favoritesSnapshot;
    let favoritesOnly = false;
    let favoritesWarning = '';
    const selected = () => records.find(record => record.name === picker.value);
    const ready = control => current() && !control.disabled && control.isConnected && panel.contains(control);
    const cleanName = value => {
      const normalized = safeReportTemplateName(value);
      return normalized.length <= 32 ? normalized : '';
    };
    function validFavorites(entries) {
      return Array.isArray(entries) && entries.length <= REPORT_FILTER_FAVORITES_LIMIT &&
        entries.every(name => typeof name === 'string' && cleanName(name) === name) &&
        new Set(entries.map(name => name.toLocaleLowerCase())).size === entries.length;
    }
    function readFavorites() {
      favorites = new Set();
      favoritesSnapshot = undefined;
      favoritesWarning = '';
      try {
        if (!favoritesKey) throw new Error();
        favoritesSnapshot = globalThis.localStorage.getItem(favoritesKey);
        if (favoritesSnapshot === null) return;
        if (typeof favoritesSnapshot !== 'string' || favoritesSnapshot.length > REPORT_FILTER_PRESET_SIZE) throw new Error();
        const data = JSON.parse(favoritesSnapshot);
        if (!data || Object.keys(data).length !== 2 || data.schema !== REPORT_FILTER_FAVORITES_SCHEMA || !validFavorites(data.entries)) throw new Error();
        favorites = new Set(data.entries);
      } catch {
        favorites = new Set();
        favoritesSnapshot = undefined;
        favoritesWarning = '本机置顶状态无法读取；原存档保留且不会覆盖。';
      }
    }
    function writeFavorites(next) {
      if (!favoritesKey || favoritesSnapshot === undefined || !validFavorites(next)) return false;
      const serialized = JSON.stringify({ schema: REPORT_FILTER_FAVORITES_SCHEMA, entries: next });
      if (serialized.length > REPORT_FILTER_PRESET_SIZE) return false;
      try {
        if (globalThis.localStorage.getItem(favoritesKey) !== favoritesSnapshot) {
          favoritesWarning = '检测到其他标签页更改置顶状态；未覆盖，请重新读取。';
          favoritesSnapshot = undefined;
          return false;
        }
        globalThis.localStorage.setItem(favoritesKey, serialized);
        favoritesSnapshot = serialized;
        favorites = new Set(next);
        favoritesWarning = '';
        return true;
      } catch {
        favoritesWarning = '置顶状态保存失败；筛选预设本身未更改。';
        return false;
      }
    }
    function reconcileFavorites(nextRecords, renames = []) {
      const next = [];
      const pinnedByName = new Map([...favorites].map(name => [name.toLocaleLowerCase(), name]));
      const renamedFrom = new Map(renames.map(({ from, to }) => [to.toLocaleLowerCase(), from.toLocaleLowerCase()]));
      for (const record of nextRecords) {
        const name = record.name.toLocaleLowerCase();
        if (pinnedByName.has(name) || pinnedByName.has(renamedFrom.get(name))) next.push(record.name);
      }
      if (next.length === favorites.size && next.every(name => favorites.has(name))) return '';
      return writeFavorites(next) ? '' : favoritesWarning;
    }
    function matchingPresets() {
      const query = presetSearch.value.trim().toLocaleLowerCase();
      const matches = records.filter(record => record.name.toLocaleLowerCase().includes(query) &&
        (!favoritesOnly || favorites.has(record.name)));
      const comparePinned = (left, right) => Number(favorites.has(right.name)) - Number(favorites.has(left.name));
      if (presetSort.value === 'name') matches.sort((left, right) => comparePinned(left, right) || left.name.localeCompare(right.name, 'zh-CN'));
      else if (presetSort.value === 'recent') matches.sort((left, right) =>
        comparePinned(left, right) || Date.parse(usage.get(right.name)?.last_applied_utc || '') - Date.parse(usage.get(left.name)?.last_applied_utc || '') ||
        left.name.localeCompare(right.name, 'zh-CN'));
      else if (presetSort.value === 'uses') matches.sort((left, right) =>
        comparePinned(left, right) || (usage.get(right.name)?.count || 0) - (usage.get(left.name)?.count || 0) || left.name.localeCompare(right.name, 'zh-CN'));
      else matches.sort(comparePinned);
      return matches;
    }

    function validUsageData(data) {
      return data && data.schema === REPORT_FILTER_USAGE_SCHEMA && Object.keys(data).length === 2 &&
        Array.isArray(data.entries) && data.entries.length <= REPORT_FILTER_USAGE_LIMIT &&
        data.entries.every(entry => entry && Object.keys(entry).length === 3 && typeof entry.name === 'string' &&
          cleanName(entry.name) === entry.name && integer(entry.count) && entry.count <= 1000000 &&
          (entry.last_applied_utc === null || typeof entry.last_applied_utc === 'string' &&
            Number.isFinite(Date.parse(entry.last_applied_utc)) && new Date(entry.last_applied_utc).toISOString() === entry.last_applied_utc)) &&
        new Set(data.entries.map(entry => entry.name.toLocaleLowerCase())).size === data.entries.length;
    }

    function readUsage() {
      usage = new Map();
      usageSnapshot = null;
      usageConflict = false;
      try {
        if (!usageKey) return;
        const raw = globalThis.localStorage.getItem(usageKey);
        usageSnapshot = raw;
        if (raw === null) return;
        if (typeof raw !== 'string' || raw.length > REPORT_FILTER_PRESET_SIZE) throw new Error();
        const data = JSON.parse(raw);
        if (!validUsageData(data)) throw new Error();
        usage = new Map(data.entries.map(entry => [entry.name, { count: entry.count, last_applied_utc: entry.last_applied_utc }]));
      } catch {
        usage = new Map();
        usageSnapshot = undefined;
      }
    }

    function writeUsage(next) {
      if (!usageKey || usageSnapshot === undefined && usageSnapshot !== null) return false;
      const entries = records.map(record => {
        const match = [...next.entries()].find(([name]) => name.toLocaleLowerCase() === record.name.toLocaleLowerCase());
        return match ? { name: record.name, count: match[1].count, last_applied_utc: match[1].last_applied_utc } : null;
      }).filter(Boolean).slice(0, REPORT_FILTER_USAGE_LIMIT);
      const data = { schema: REPORT_FILTER_USAGE_SCHEMA, entries };
      if (!validUsageData(data)) return false;
      const raw = JSON.stringify(data);
      try {
        const latest = globalThis.localStorage.getItem(usageKey);
        if (latest !== usageSnapshot) {
          usageConflict = true;
          return false;
        }
        globalThis.localStorage.setItem(usageKey, raw);
        usageSnapshot = raw;
        usage = new Map(entries.map(entry => [entry.name, { count: entry.count, last_applied_utc: entry.last_applied_utc }]));
        usageConflict = false;
        return true;
      } catch { return false; }
    }

    function reconcileUsage(nextRecords) {
      const next = new Map();
      for (const record of nextRecords) {
        const prior = [...usage.entries()].find(([name]) => name.toLocaleLowerCase() === record.name.toLocaleLowerCase());
        if (prior) next.set(record.name, prior[1]);
      }
      writeUsage(next);
    }

    function markApplied(nameValue) {
      if (!nameValue || !usageKey) return;
      const next = new Map(usage);
      const existing = [...next.entries()].find(([name]) => name.toLocaleLowerCase() === nameValue.toLocaleLowerCase());
      const previous = existing?.[1] || { count: 0, last_applied_utc: null };
      if (existing && existing[0] !== nameValue) next.delete(existing[0]);
      next.set(nameValue, { count: Math.min(1000000, previous.count + 1), last_applied_utc: new Date().toISOString() });
      writeUsage(next);
    }

    function presetAnalyticsData() {
      let currentValues;
      try { currentValues = capture(); } catch { return []; }
      if (!currentValues) return [];
      const currentDescription = describe(currentValues);
      return records.map((record, index) => {
        const description = describe(record.values);
        const changedFields = description.filter(([, value], fieldIndex) => value !== currentDescription[fieldIndex]?.[1])
          .map(([field]) => field);
        const changed = changedFields.length;
        const history = usage.get(record.name) || { count: 0, last_applied_utc: null };
        return { name: record.name, order: index + 1, changed_fields: changed,
          field_count: description.length, matches_current: changed === 0, changed_field_labels: changedFields,
          use_count: history.count, last_applied_utc: history.last_applied_utc };
      });
    }

    function sortedAnalytics() {
      const rows = presetAnalyticsData();
      if (analyticsSort.value === 'match') rows.sort((left, right) => Number(right.matches_current) - Number(left.matches_current) || left.name.localeCompare(right.name, 'zh-CN'));
      else if (analyticsSort.value === 'changes') rows.sort((left, right) => right.changed_fields - left.changed_fields || left.order - right.order);
      else if (analyticsSort.value === 'uses') rows.sort((left, right) => right.use_count - left.use_count || left.order - right.order);
      else if (analyticsSort.value === 'recent') rows.sort((left, right) => {
        const leftTime = left.last_applied_utc ? Date.parse(left.last_applied_utc) : Number.NEGATIVE_INFINITY;
        const rightTime = right.last_applied_utc ? Date.parse(right.last_applied_utc) : Number.NEGATIVE_INFINITY;
        return rightTime - leftTime || left.order - right.order;
      });
      return rows;
    }

    function analyticsRecencyBucket(row, now = Date.now()) {
      if (!row.last_applied_utc) return 'never';
      const timestamp = Date.parse(row.last_applied_utc);
      if (timestamp > now) return 'future';
      if (timestamp >= now - 7 * DAY) return '7d';
      if (timestamp >= now - 30 * DAY) return '30d';
      return 'older';
    }

    function analyticsUsageBounds() {
      const parse = input => {
        if (input.validity?.badInput) return NaN;
        if (!input.value) return null;
        if (!/^\d{1,7}$/.test(input.value)) return NaN;
        const value = Number(input.value);
        return value <= 1000000 ? value : NaN;
      };
      const minimum = parse(analyticsMinimumUses);
      const maximum = parse(analyticsMaximumUses);
      const valid = !Number.isNaN(minimum) && !Number.isNaN(maximum) &&
        !(minimum !== null && maximum !== null && minimum > maximum);
      analyticsMinimumUses.setAttribute('aria-invalid', String(!valid));
      analyticsMaximumUses.setAttribute('aria-invalid', String(!valid));
      return valid ? { minimum, maximum } : null;
    }

    function filteredAnalyticsRows(rows = sortedAnalytics(), now = Date.now()) {
      const bounds = analyticsUsageBounds();
      if (!bounds) return [];
      let visible = rows;
      if (analyticsMatch.value === 'match') visible = visible.filter(row => row.matches_current);
      else if (analyticsMatch.value === 'changed') visible = visible.filter(row => !row.matches_current);
      if (analyticsUsage.value === 'used') visible = visible.filter(row => row.use_count > 0);
      else if (analyticsUsage.value === 'unused') visible = visible.filter(row => row.use_count === 0);
      if (analyticsField.value !== 'all') visible = visible.filter(row => row.changed_field_labels.includes(analyticsField.value));
      if (analyticsRecency.value !== 'all') visible = visible.filter(row => analyticsRecencyBucket(row, now) === analyticsRecency.value);
      if (bounds.minimum !== null) visible = visible.filter(row => row.use_count >= bounds.minimum);
      if (bounds.maximum !== null) visible = visible.filter(row => row.use_count <= bounds.maximum);
      return visible;
    }

    function analyticsSummaryData(rows, allRows, fields, now = Date.now()) {
      const fieldDistribution = fields.map(field => {
        const changed = rows.filter(row => row.changed_field_labels.includes(field));
        return { field, changed_presets: changed.length,
          changed_preset_share_percent: rows.length ? Math.round(changed.length / rows.length * 10000) / 100 : 0,
          applications_on_changed_presets: changed.reduce((sum, row) => sum + row.use_count, 0) };
      });
      const patterns = new Map();
      for (const row of rows) {
        const fields = row.changed_field_labels.length ? row.changed_field_labels : ['完全命中'];
        const key = JSON.stringify(fields);
        const pattern = patterns.get(key) || { changed_field_labels: fields, preset_count: 0, applications: 0 };
        pattern.preset_count++;
        pattern.applications += row.use_count;
        patterns.set(key, pattern);
      }
      const difference_patterns = [...patterns.values()].map(pattern => ({ ...pattern,
        preset_share_percent: rows.length ? Math.round(pattern.preset_count / rows.length * 10000) / 100 : 0,
      })).sort((left, right) => right.preset_count - left.preset_count ||
        Number(right.changed_field_labels[0] === '完全命中') - Number(left.changed_field_labels[0] === '完全命中') ||
        right.applications - left.applications || left.changed_field_labels.join('|').localeCompare(right.changed_field_labels.join('|'), 'zh-CN')).slice(0, 12);
      const recency_distribution = ['7d', '30d', 'older', 'never', 'future'].map(bucket => ({
        bucket,
        label: ({ '7d': '最近 7 日', '30d': '最近 8–30 日', older: '超过 30 日', never: '从未应用', future: '未来时间' })[bucket],
        presets: rows.filter(row => analyticsRecencyBucket(row, now) === bucket).length,
        applications: rows.filter(row => analyticsRecencyBucket(row, now) === bucket)
          .reduce((sum, row) => sum + row.use_count, 0),
      }));
      const applicationCounts = rows.map(row => row.use_count).sort((left, right) => left - right);
      const applicationQuantile = fraction => {
        if (!applicationCounts.length) return null;
        const position = (applicationCounts.length - 1) * fraction;
        const lower = Math.floor(position);
        return Math.round((applicationCounts[lower] + (applicationCounts[Math.ceil(position)] - applicationCounts[lower]) *
          (position - lower)) * 100) / 100;
      };
      const usage_distribution = [
        { bucket: '0', label: '0 次', minimum: 0, maximum: 0 },
        { bucket: '1-2', label: '1–2 次', minimum: 1, maximum: 2 },
        { bucket: '3-5', label: '3–5 次', minimum: 3, maximum: 5 },
        { bucket: '6-10', label: '6–10 次', minimum: 6, maximum: 10 },
        { bucket: '11+', label: '11 次以上', minimum: 11, maximum: Infinity },
      ].map(({ bucket, label, minimum, maximum }) => ({ bucket, label,
        presets: rows.filter(row => row.use_count >= minimum && row.use_count <= maximum).length }));
      return { available_presets: allRows.length, filtered_presets: rows.length,
        exact_matches: rows.filter(row => row.matches_current).length,
        used_presets: rows.filter(row => row.use_count > 0).length,
        total_applications: rows.reduce((sum, row) => sum + row.use_count, 0),
        average_applications: rows.length ? Math.round(rows.reduce((sum, row) => sum + row.use_count, 0) / rows.length * 100) / 100 : null,
        median_applications: applicationQuantile(0.5), p90_applications: applicationQuantile(0.9),
        maximum_applications: applicationCounts.length ? applicationCounts.at(-1) : null,
        field_distribution: fieldDistribution, difference_patterns, recency_distribution, usage_distribution };
    }

    function renderAnalytics() {
      let currentValues;
      try { currentValues = capture(); } catch { currentValues = null; }
      const fields = currentValues ? describe(currentValues).map(([field]) => field) : [];
      const previousField = analyticsField.value;
      analyticsField.replaceChildren(...[['all', '全部变化字段'], ...fields.map(field => [field, `仅含差异：${field}`])].map(([value, text]) => {
        const option = create('option');
        option.value = value;
        option.textContent = text;
        return option;
      }));
      analyticsField.value = fields.includes(previousField) ? previousField : 'all';
      const allRows = sortedAnalytics();
      const now = Date.now();
      const rows = filteredAnalyticsRows(allRows, now);
      const analyticsBounds = analyticsUsageBounds();
      const analyticsSummary = analyticsSummaryData(rows, allRows, fields, now);
      analyticsDistribution.replaceChildren(...analyticsSummary.field_distribution.map(statistic => {
        const term = create('dt');
        term.textContent = statistic.field;
        const value = create('dd');
        value.textContent = `${statistic.changed_presets}/${rows.length} 套不同（${statistic.changed_preset_share_percent}%） · 差异预设累计应用 ${statistic.applications_on_changed_presets} 次`;
        return [term, value];
      }).flat());
      analyticsDistribution.hidden = !rows.length || !analyticsSummary.field_distribution.length;
      analyticsPatternRows.replaceChildren(...analyticsSummary.difference_patterns.map(pattern => {
        const item = create('li');
        item.dataset.sourceCardRead = `${prefix}-analytics-pattern-row`;
        const label = pattern.changed_field_labels[0] === '完全命中' ? '完全命中' : pattern.changed_field_labels.join(' + ');
        item.textContent = `${label} · ${pattern.preset_count}/${rows.length} 套（${pattern.preset_share_percent}%） · 本机应用 ${pattern.applications} 次`;
        return item;
      }));
      analyticsPatterns.hidden = !analyticsSummary.difference_patterns.length;
      usageSummary.textContent = allRows.length
        ? `${usageConflict ? '检测到其他标签页删除或更新了使用记录；本页不会覆盖它，请重新读取预设。 · ' : ''}${allRows.filter(row => row.last_applied_utc).length}/${allRows.length} 套有应用时间；当前子集应用次数：平均 ${analyticsSummary.average_applications ?? '不可计算'} · 中位 ${analyticsSummary.median_applications ?? '不可计算'} · P90 ${analyticsSummary.p90_applications ?? '不可计算'} · 最大 ${analyticsSummary.maximum_applications ?? '不可计算'}；分布 ${analyticsSummary.usage_distribution.map(item => `${item.label} ${item.presets} 套`).join(' · ')}。最近时间仅取每套最后应用 UTC 时间：${analyticsSummary.recency_distribution.map(item => `${item.label} ${item.presets} 套/${item.applications} 次`).join(' · ')}。`
        : '暂无本机使用记录。';
      analyticsRows.replaceChildren(...rows.map(row => {
        const item = create('li');
        item.dataset.sourceCardRead = `${prefix}-analytics-row`;
        const heading = create('strong');
        heading.textContent = row.name;
        const detail = create('span');
        const last = row.last_applied_utc ? row.last_applied_utc.replace('T', ' ').replace('.000Z', ' UTC') : '从未应用';
        detail.textContent = `${row.matches_current ? '完全命中当前筛选' : `有 ${row.changed_fields}/${row.field_count} 项不同`} · 保存序号 ${row.order} · 使用 ${row.use_count} 次 · 最近 ${last}${row.changed_field_labels.length ? ` · 差异字段：${row.changed_field_labels.join('、')}` : ''}`;
        item.append(heading, detail);
        return item;
      }));
      const matches = allRows.filter(row => row.matches_current).length;
      const used = allRows.filter(row => row.use_count > 0).length;
      const totalUses = allRows.reduce((sum, row) => sum + row.use_count, 0);
      const recencyLabel = ({ all: '不限最近应用', '7d': '最近 7 日有应用', '30d': '最近 8–30 日有应用',
        older: '超过 30 日未应用', never: '从未应用', future: '应用时间在未来' })[analyticsRecency.value] || '无效时间筛选';
      analyticsStatus.textContent = allRows.length
        ? !analyticsBounds ? '应用次数范围无效；请输入 0–1,000,000 的整数，并确保最小值不大于最大值。'
          : `显示 ${rows.length}/${allRows.length} 套 · 完全命中 ${matches} 套 · 已应用 ${used} 套 · 累计应用 ${totalUses} 次 · 最近应用条件：${recencyLabel}。统计筛选不修改当前筛选或预设。${rows.length ? '' : '当前条件无匹配项。'}`
        : '暂无可统计的筛选预设。';
      analyticsEmpty.hidden = rows.length > 0;
      analyticsEmpty.textContent = allRows.length ? '没有预设符合当前命中、使用情况和变化字段条件。' : '';
      let locked = snapshot === undefined;
      try { locked ||= !current(); } catch { locked = true; }
      analyticsSort.disabled = analyticsMatch.disabled = analyticsUsage.disabled = analyticsRecency.disabled = analyticsField.disabled =
        analyticsMinimumUses.disabled = analyticsMaximumUses.disabled = locked || !allRows.length;
      analyticsJson.disabled = analyticsCsv.disabled = locked || !rows.length || !analyticsBounds;
      analyticsSelectVisible.disabled = locked || !rows.length;
      analyticsClearSelection.disabled = locked || !shareBundleSelectionState.size;
      analyticsSelectionStatus.textContent = shareBundleSelectionState.size
        ? `批量管理选择 ${shareBundleSelectionState.size} 套；选择统计结果会替换当前选择。`
        : '可直接将当前统计筛选结果送入批量选择。';
    }

    function analyticsCsvText(data) {
      const columns = ['schema', 'version', 'kind', 'filter_sort', 'filter_match', 'filter_usage', 'filter_recency', 'filter_changed_field',
        'filter_minimum_applications', 'filter_maximum_applications',
        'generated_at_utc', 'summary_available_presets', 'summary_filtered_presets', 'summary_exact_matches',
        'summary_used_presets', 'summary_total_applications', 'summary_average_applications', 'summary_median_applications',
        'summary_p90_applications', 'summary_maximum_applications', 'summary_field_distribution_json', 'summary_difference_patterns_json',
        'summary_recency_distribution_json', 'summary_usage_distribution_json',
        'name', 'order', 'changed_fields', 'field_count', 'matches_current', 'changed_field_labels', 'use_count', 'last_applied_utc'];
      const metadata = [data.schema, data.version, data.kind, data.filters.sort, data.filters.match, data.filters.usage, data.filters.recency,
        data.filters.changed_field, data.filters.minimum_applications, data.filters.maximum_applications,
        data.generated_at_utc, data.summary.available_presets, data.summary.filtered_presets, data.summary.exact_matches,
        data.summary.used_presets, data.summary.total_applications, data.summary.average_applications, data.summary.median_applications,
        data.summary.p90_applications, data.summary.maximum_applications, JSON.stringify(data.summary.field_distribution),
        JSON.stringify(data.summary.difference_patterns), JSON.stringify(data.summary.recency_distribution),
        JSON.stringify(data.summary.usage_distribution)];
      return `\ufeff${columns.join(',')}\r\n${data.rows.map(row => [
        ...metadata, row.name, row.order, row.changed_fields, row.field_count, row.matches_current,
        row.changed_field_labels.join('|'), row.use_count, row.last_applied_utc,
      ].map(csvCell).join(',')).join('\r\n')}\r\n`;
    }

    function exportAnalytics(format, button) {
      if (!ready(button) || !unchanged()) return;
      const allRows = sortedAnalytics();
      const now = Date.now();
      const rows = filteredAnalyticsRows(allRows, now);
      const bounds = analyticsUsageBounds();
      if (!rows.length || !bounds) return;
      let fields;
      try { fields = describe(capture()).map(([field]) => field); } catch { return; }
      const data = { schema: REPORT_FILTER_ANALYTICS_SCHEMA, version: 6,
        kind: scope ? 'exports' : 'library',
        generated_at_utc: new Date().toISOString(),
        filters: { sort: analyticsSort.value, match: analyticsMatch.value, usage: analyticsUsage.value, recency: analyticsRecency.value,
          minimum_applications: bounds.minimum, maximum_applications: bounds.maximum, changed_field: analyticsField.value },
        summary: analyticsSummaryData(rows, allRows, fields, now), rows };
      try {
        const started = downloadExport(format, data, `subhub-${data.kind}-filter-preset-analytics`, report =>
          analyticsCsvText(report));
        analyticsStatus.textContent = started
          ? `已发起预设统计 ${format.toUpperCase()} 下载；文件可能包含预设名称。`
          : '当前浏览器不支持文件下载。';
      } catch {
        analyticsStatus.textContent = '预设统计导出失败，请检查浏览器下载权限后重试。';
      }
    }
    function selectAnalyticsRows() {
      if (!ready(analyticsSelectVisible) || !unchanged()) return;
      const rows = filteredAnalyticsRows();
      shareBundleSelectionState = new Set(rows.map(row => row.name));
      shareBundleCode = '';
      shareBundleOutput.value = '';
      pendingShareBundleDeletion = null;
      clearShareBundlePreview('统计选择已变化，请重新预览或生成分享码。');
      renderShareBundleChoices();
      shareBundle.open = true;
      sync(rows.length ? `已将当前统计筛选的 ${rows.length} 套预设替换到批量选择；可在展开的管理区分享或确认删除。` : '当前统计筛选没有预设，已清空批量选择。');
      analyticsSelectionStatus.textContent = rows.length
        ? `已选择 ${rows.length} 套统计结果；下方批量管理区已展开。`
        : '当前统计结果为空，批量选择已清空。';
    }
    function clearAnalyticsSelection() {
      if (!ready(analyticsClearSelection) || !unchanged()) return;
      shareBundleSelectionState.clear();
      shareBundleCode = '';
      shareBundleOutput.value = '';
      pendingShareBundleDeletion = null;
      clearShareBundlePreview('批量选择已清空。');
      renderShareBundleChoices();
      sync('已清空批量选择；预设本身未删除。');
      analyticsSelectionStatus.textContent = '已清空批量选择；预设本身未删除。';
      analyticsClearSelection.focus();
    }
    function renderPicker(selection = picker.value) {
      const matches = matchingPresets();
      const selectedRecord = records.find(record => record.name === selection);
      const keepSelection = selectedRecord && (!favoritesOnly || favorites.has(selectedRecord.name));
      const visible = keepSelection && !matches.includes(selectedRecord) ? [selectedRecord, ...matches] : matches;
      picker.replaceChildren(...[['', records.length ? matches.length ? '选择预设' : '无匹配预设' : '暂无预设'],
        ...visible.map(record => [record.name, record === selectedRecord && !matches.includes(record)
          ? `${record.name}（已选，不匹配搜索）` : record.name])].map(([value, text]) => {
        const option = create('option');
        option.value = value;
        const history = value ? usage.get(value) : null;
        const decorated = favorites.has(value) ? `★ ${text}` : text;
        option.textContent = history?.count ? `${decorated} · 使用 ${history.count} 次` : decorated;
        return option;
      }));
      picker.value = keepSelection ? selection : '';
      presetSearchResults.textContent = presetSearch.value.trim()
        ? `搜索结果 ${matches.length}/${records.length} 套${favoritesOnly ? '（仅置顶）' : ''}；已选项即使不匹配仍保留。`
        : favoritesOnly ? `仅显示置顶预设 ${matches.length}/${records.length} 套。`
          : `显示全部 ${records.length} 套预设。`;
    }

    function clearTransferPreview(message = '') {
      transferPreviewData = null;
      transferPreview.replaceChildren();
      transferApplyButton.disabled = true;
      if (message) transferStatus.textContent = message;
    }

    function clearShareBundlePreview(message = '') {
      shareBundlePreviewData = null;
      shareBundlePreview.replaceChildren();
      shareBundleApplyButton.disabled = true;
      if (message) transferStatus.textContent = message;
    }

    function selectedShareBundleEntries() {
      return records.filter(record => shareBundleSelectionState.has(record.name))
        .map(record => ({ name: record.name, values: { ...record.values } }));
    }

    function createShareBundleCode(selectedEntries) {
      const bundle = { schema: REPORT_FILTER_PRESET_TRANSFER_SCHEMA, version: 1,
        kind: scope ? 'exports' : 'library', entries: selectedEntries };
      return FILTER_BUNDLE_SHARE_PREFIX + encodeURIComponent(JSON.stringify(bundle));
    }

    function shareBundleSelectionFits() {
      const selectedEntries = selectedShareBundleEntries();
      return selectedEntries.length > 0 && createShareBundleCode(selectedEntries).length <= FILTER_BUNDLE_SHARE_LIMIT;
    }

    function updateShareBundleSelectionStatus(visible = records.filter(record =>
      record.name.toLocaleLowerCase().includes(shareBundleSearch.value.trim().toLocaleLowerCase()))) {
      const query = shareBundleSearch.value.trim();
      const selectedCount = shareBundleSelectionState.size;
      const codeLength = selectedCount ? createShareBundleCode(selectedShareBundleEntries()).length : 0;
      const locked = snapshot === undefined || !current();
      shareBundleSelectionStatus.textContent = records.length
        ? `${query ? `搜索命中 ${visible.length}/${records.length} 套 · ` : `共 ${records.length} 套 · `}已选 ${selectedCount} 套${selectedCount ? ` · 分享码约 ${codeLength.toLocaleString()} / ${FILTER_BUNDLE_SHARE_LIMIT.toLocaleString()} 字符${codeLength > FILTER_BUNDLE_SHARE_LIMIT ? '，请减少选择或筛选值' : ''}` : ''}。搜索隐藏项不会取消已选状态。`
        : '暂无可分享的筛选预设。';
      shareBundleSelectVisible.disabled = locked || !visible.length || visible.every(record => shareBundleSelectionState.has(record.name));
      shareBundleClearSelection.disabled = locked || !selectedCount;
      shareBundleDeleteSelected.disabled = locked || !selectedCount || Boolean(pendingShareBundleDeletion);
      shareBundleConfirmDelete.hidden = !pendingShareBundleDeletion;
      shareBundleConfirmDelete.disabled = locked || !pendingShareBundleDeletion ||
        pendingShareBundleDeletion.snapshot !== snapshot || pendingShareBundleDeletion.names.length !== selectedCount ||
        pendingShareBundleDeletion.names.some(name => !shareBundleSelectionState.has(name));
      shareBundleGenerate.disabled = locked || !shareBundleSelectionFits();
    }

    function renderShareBundleChoices() {
      const names = new Set(records.map(record => record.name));
      shareBundleSelectionState = new Set([...shareBundleSelectionState].filter(name => names.has(name)));
      const query = shareBundleSearch.value.trim().toLocaleLowerCase();
      const visible = records.filter(record => record.name.toLocaleLowerCase().includes(query));
      shareBundleChoices.replaceChildren(...visible.map(record => {
        const row = create('label');
        const checkbox = create('input');
        checkbox.type = 'checkbox';
        checkbox.value = record.name;
        checkbox.checked = shareBundleSelectionState.has(record.name);
        checkbox.dataset.sourceCardRead = `${prefix}-share-bundle-choice`;
        const name = create('span');
        name.textContent = record.name;
        row.append(checkbox, name);
        checkbox.addEventListener('change', () => {
          if (!current() || snapshot === undefined || !checkbox.isConnected) return;
          pendingShareBundleDeletion = null;
          if (checkbox.checked) shareBundleSelectionState.add(record.name);
          else shareBundleSelectionState.delete(record.name);
          shareBundleCode = '';
          shareBundleOutput.value = '';
          clearShareBundlePreview('分享选择已变化，请重新生成或预览。');
          updateShareBundleSelectionStatus(visible);
          sync();
        });
        return row;
      }));
      shareBundleSelection.hidden = !records.length;
      updateShareBundleSelectionStatus(visible);
    }

    function parseShareBundle(code) {
      if (typeof code !== 'string' || code.length > FILTER_BUNDLE_SHARE_LIMIT || !code.startsWith(FILTER_BUNDLE_SHARE_PREFIX)) return null;
      try {
        const raw = decodeURIComponent(code.slice(FILTER_BUNDLE_SHARE_PREFIX.length));
        return raw.length <= REPORT_FILTER_PRESET_TRANSFER_SIZE ? parseTransfer(raw) : null;
      } catch { return null; }
    }

    function shareBundlePreviewCurrent() {
      return Boolean(shareBundlePreviewData && shareBundlePreviewData.code === shareBundleInput.value.trim() &&
        shareBundlePreviewData.mode === shareBundleMode.value && shareBundlePreviewData.snapshot === snapshot);
    }

    function parseTransfer(raw) {
      if (typeof raw !== 'string' || raw.length > REPORT_FILTER_PRESET_TRANSFER_SIZE) return null;
      try {
        const data = JSON.parse(raw);
        if (!data || Object.keys(data).length !== 4 || data.schema !== REPORT_FILTER_PRESET_TRANSFER_SCHEMA ||
            data.version !== 1 || data.kind !== (scope ? 'exports' : 'library') || !validate(data.entries)) return null;
        return data.entries;
      } catch { return null; }
    }

    function importedResult(incoming, mode) {
      if (mode === 'replace') return incoming.map(record => ({ name: record.name, values: { ...record.values } }));
      if (!['merge-keep', 'merge-replace'].includes(mode)) return null;
      const next = records.map(record => ({ name: record.name, values: { ...record.values } }));
      for (const record of incoming) {
        const index = next.findIndex(item => item.name.toLowerCase() === record.name.toLowerCase());
        if (index < 0) next.push({ name: record.name, values: { ...record.values } });
        else if (mode === 'merge-replace') next[index] = { name: record.name, values: { ...record.values } };
      }
      return next;
    }

    function showTransferPreview(incoming, next, mode, target = transferPreview) {
      const before = new Map(records.map(record => [record.name.toLowerCase(), record]));
      const incomingNames = new Set(incoming.map(record => record.name.toLowerCase()));
      const lines = incoming.map(record => {
        const existing = before.get(record.name.toLowerCase());
        const outcome = !existing ? '新增' : mode === 'merge-keep' ? '保留本机同名项' : '替换本机同名项';
        return `${record.name} · ${outcome}`;
      });
      if (mode === 'replace') {
        for (const record of records) if (!incomingNames.has(record.name.toLowerCase())) lines.push(`${record.name} · 将从本机移除`);
      }
      const heading = create('strong');
      heading.textContent = `文件 ${incoming.length} 项 · 本机 ${records.length} 项 · 导入后 ${next.length} 项 · ${mode === 'replace' ? '替换整库' : mode === 'merge-replace' ? '合并并替换同名项' : '合并并保留同名项'}`;
      target.replaceChildren(heading, ...lines.map(text => {
        const line = create('span');
        line.textContent = text;
        return line;
      }));
    }

    function transferPreviewCurrent() {
      return Boolean(transferPreviewData && transferPreviewData.raw === transferInput.value &&
        transferPreviewData.mode === transferMode.value && transferPreviewData.snapshot === snapshot);
    }

    function clearPreview(message = '') {
      preview = null;
      previewArea.replaceChildren();
      applyButton.disabled = true;
      if (message) status.textContent = message;
    }

    function previewCurrent() {
      const record = selected();
      if (!preview || !record || preview.name !== record.name || preview.snapshot !== snapshot ||
          preview.values !== JSON.stringify(record.values) || preview.baseline !== JSON.stringify(capture())) return false;
      return true;
    }

    function applyWithUndo(values, usedName = '') {
      const before = JSON.stringify(capture());
      const warning = apply(values);
      if (warning) return warning;
      const after = JSON.stringify(capture());
      lastAppliedFilters = before === after ? null : { before: JSON.parse(before), after };
      if (usedName) markApplied(usedName);
      return '';
    }

    function undoLastApply() {
      if (!ready(undoApplyButton) || !lastAppliedFilters) return;
      if (JSON.stringify(capture()) !== lastAppliedFilters.after) {
        lastAppliedFilters = null;
        sync('当前筛选已变化，撤销已失效；为避免覆盖新选择，没有恢复旧筛选。');
        return;
      }
      const warning = apply(lastAppliedFilters.before);
      if (warning) {
        sync(warning);
        return;
      }
      lastAppliedFilters = null;
      sync('已恢复最近一次筛选应用前的条件。');
      undoApplyButton.focus();
    }

    const sharing = filterPresetSharing({
      kind: scope ? 'exports' : 'library', label, field, ready, selected, unchanged, cancelDeletion, capture, valid, describe,
      apply(values) {
        const warning = applyWithUndo(values);
        if (warning) return warning;
        pending = null;
        name.value = picker.value = '';
        sync(`已套用分享筛选${lastAppliedFilters ? '；可撤销一次' : '；本次没有筛选变化'}。输入新名称可另存为预设。`);
        name.focus();
      },
    });
    panel.appendChild(sharing.panel);

    function validate(entries) {
      return Array.isArray(entries) && entries.length <= REPORT_FILTER_PRESET_LIMIT && entries.every(record =>
        record && Object.keys(record).length === 2 && record.name && cleanName(record.name) === record.name &&
        record.values && valid(record.values)) && new Set(entries.map(record => record.name.toLowerCase())).size === entries.length;
    }

    function sync(message = '') {
      if (preview && !previewCurrent()) {
        clearPreview();
        message = '筛选或预设已变化，旧预览已失效，请重新预览。';
      }
      if (transferPreviewData && !transferPreviewCurrent()) {
        clearTransferPreview('预设库、导入内容或取舍方式已变化，旧预览已失效。');
      }
      if (shareBundlePreviewData && !shareBundlePreviewCurrent()) {
        clearShareBundlePreview('分享码、预设库或取舍方式已变化，旧预览已失效。');
      }
      const draft = cleanName(name.value);
      const duplicate = records.find(record => record.name.toLowerCase() === draft.toLowerCase());
      const locked = snapshot === undefined || !current();
      const full = records.length >= REPORT_FILTER_PRESET_LIMIT;
      const record = selected();
      const selectedFavorite = Boolean(record && favorites.has(record.name));
      save.disabled = locked || !draft || full || Boolean(duplicate);
      rename.disabled = locked || !draft || !record || draft === record.name || Boolean(duplicate && duplicate !== record);
      remove.disabled = locked || !record;
      remove.textContent = pending ? '确认删除预设' : '删除预设';
      picker.disabled = locked || !records.length;
      name.disabled = locked;
      previewButton.disabled = locked || !record;
      applyButton.disabled = locked || !previewCurrent();
      undoApplyButton.disabled = locked || !lastAppliedFilters;
      refresh.disabled = !key;
      favoriteToggle.textContent = selectedFavorite ? '取消置顶所选预设' : '置顶所选预设';
      favoriteToggle.setAttribute('aria-pressed', String(selectedFavorite));
      favoriteToggle.disabled = locked || !record || favoritesSnapshot === undefined ||
        !selectedFavorite && favorites.size >= REPORT_FILTER_FAVORITES_LIMIT;
      favoriteOnly.disabled = locked || !favorites.size && !favoritesOnly;
      favoriteOnly.textContent = favoritesOnly ? '显示全部预设' : '仅显示置顶预设';
      favoriteOnly.setAttribute('aria-pressed', String(favoritesOnly));
      favoriteSummary.textContent = `${favorites.size}/${REPORT_FILTER_FAVORITES_LIMIT} 套已置顶，置顶项优先显示。${favoritesWarning ? ` ${favoritesWarning}` : ''}`;
      const visiblePresets = matchingPresets();
      selectVisiblePresets.disabled = locked || !visiblePresets.length ||
        visiblePresets.every(item => shareBundleSelectionState.has(item.name));
      transferExport.disabled = locked || !records.length;
      transferInput.disabled = transferMode.disabled = locked;
      transferPreviewButton.disabled = locked || !transferInput.value.trim();
      transferApplyButton.disabled = locked || !transferPreviewCurrent();
      shareBundleSearch.disabled = locked;
      updateShareBundleSelectionStatus();
      shareBundleChoices.querySelectorAll('input').forEach(checkbox => { checkbox.disabled = locked; });
      shareBundleCopy.disabled = locked || !shareBundleCode || shareBundleOutput.value !== shareBundleCode;
      shareBundleInput.disabled = shareBundleMode.disabled = locked;
      shareBundlePreviewButton.disabled = locked || !shareBundleInput.value.trim();
      shareBundleApplyButton.disabled = locked || !shareBundlePreviewCurrent();
      sharing.sync(locked);
      renderAnalytics();
      status.textContent = locked ? '本机预设无法读取或格式无效，保留原数据，不能覆盖。'
        : message || favoritesWarning || (name.value && !draft ? '请输入 1–32 字的名称，不能包含控制字符。'
          : duplicate && duplicate !== record ? '已存在同名预设，请换一个名称。'
            : full ? '预设已满，可重命名或删除已有预设。' : '选择预设并预览差异；确认后才会应用到当前筛选。');
    }

    function render(selection, message) {
      clearPreview();
      clearTransferPreview();
      shareBundleCode = '';
      shareBundleOutput.value = '';
      shareBundleInput.value = '';
      clearShareBundlePreview();
      sharing.reset();
      title.textContent = `${label}筛选预设 · ${records.length}/${REPORT_FILTER_PRESET_LIMIT}`;
      name.value = selection;
      renderPicker(selection);
      renderShareBundleChoices();
      pending = null;
      sync(message);
    }

    function read(message) {
      try {
        if (!key) throw new Error();
        snapshot = globalThis.localStorage.getItem(key);
        if (snapshot === null) records = [];
        else {
          if (typeof snapshot !== 'string' || snapshot.length > REPORT_FILTER_PRESET_SIZE) throw new Error();
          const data = JSON.parse(snapshot);
          if (data?.schema !== REPORT_FILTER_PRESET_SCHEMA || Object.keys(data).length !== 2 || !validate(data.entries)) throw new Error();
          records = data.entries;
        }
      } catch {
        records = [];
        snapshot = undefined;
      }
      readUsage();
      readFavorites();
      reconcileFavorites(records);
      render('', message);
      onRecordsChange(records);
    }

    function unchanged() {
      try {
        if (snapshot !== undefined && globalThis.localStorage.getItem(key) === snapshot) return true;
      } catch {}
      pending = null;
      sharing.reset();
      sync('无法核对本机预设或其他标签页已修改，请重新读取后再操作。');
      return false;
    }

    function write(next, selection, message, favoriteRenames = []) {
      pending = null;
      const serialized = JSON.stringify({ schema: REPORT_FILTER_PRESET_SCHEMA, entries: next });
      if (!validate(next) || serialized.length > REPORT_FILTER_PRESET_SIZE) {
        sync('请检查筛选条件、日期范围和预设名称，原预设保持不变。');
        return false;
      }
      if (!unchanged()) return false;
      try {
        globalThis.localStorage.setItem(key, serialized);
      } catch {
        sync('保存失败，原预设保持不变。请检查浏览器存储权限与容量。');
        return false;
      }
      snapshot = serialized;
      records = next;
      reconcileUsage(next);
      const favoriteMessage = reconcileFavorites(next, favoriteRenames);
      render(selection, [message, favoriteMessage].filter(Boolean).join(' '));
      onRecordsChange(records);
      if (!selection) (picker.disabled ? name : picker).focus();
      return true;
    }

    transferExport.addEventListener('click', () => {
      if (!ready(transferExport) || !unchanged()) return;
      const data = {
        schema: REPORT_FILTER_PRESET_TRANSFER_SCHEMA,
        version: 1,
        kind: scope ? 'exports' : 'library',
        entries: records.map(record => ({ name: record.name, values: { ...record.values } })),
      };
      try {
        const started = downloadExport('json', data, `subhub-${data.kind}-filter-presets`);
        transferStatus.textContent = started
          ? `已导出 ${records.length} 套${label}筛选预设；文件只含名称和筛选值。`
          : '当前浏览器不支持文件下载。';
      } catch {
        transferStatus.textContent = '筛选预设导出失败，请检查浏览器下载权限后重试。';
      }
    });
    shareBundleGenerate.addEventListener('click', () => {
      if (!ready(shareBundleGenerate) || !unchanged()) return;
      const selectedEntries = selectedShareBundleEntries();
      if (!selectedEntries.length || selectedEntries.length > REPORT_FILTER_PRESET_LIMIT) return;
      const payload = JSON.stringify({ schema: REPORT_FILTER_PRESET_TRANSFER_SCHEMA, version: 1,
        kind: scope ? 'exports' : 'library', entries: selectedEntries });
      shareBundleCode = createShareBundleCode(selectedEntries);
      if (payload.length > REPORT_FILTER_PRESET_TRANSFER_SIZE || shareBundleCode.length > FILTER_BUNDLE_SHARE_LIMIT) {
        shareBundleCode = '';
        shareBundleOutput.value = '';
        transferStatus.textContent = '分享包超过安全长度；请减少预设数量或筛选文本后重试。';
        sync();
        return;
      }
      shareBundleOutput.value = shareBundleCode;
      transferStatus.textContent = `已生成 ${selectedEntries.length} 套${label}预设分享码。码中包含名称和筛选值，复制前请确认不会泄露敏感条件。`;
      sync();
      shareBundleOutput.focus();
      shareBundleOutput.select?.();
    });
    shareBundleSearch.addEventListener('input', () => {
      renderShareBundleChoices();
      sync();
    });
    analyticsSelectVisible.addEventListener('click', selectAnalyticsRows);
    analyticsClearSelection.addEventListener('click', clearAnalyticsSelection);
    selectVisiblePresets.addEventListener('click', () => {
      if (!ready(selectVisiblePresets) || !unchanged()) return;
      const visible = matchingPresets();
      if (!visible.length) return;
      pendingShareBundleDeletion = null;
      let added = 0;
      for (const record of visible) {
        if (!shareBundleSelectionState.has(record.name)) {
          shareBundleSelectionState.add(record.name);
          added++;
        }
      }
      if (!added) return;
      shareBundleCode = '';
      shareBundleOutput.value = '';
      clearShareBundlePreview('批量选择已变化，请重新生成或预览。');
      renderShareBundleChoices();
      shareBundle.open = true;
      const message = `已将当前筛选的 ${visible.length} 套预设加入批量整理；新增 ${added} 套，筛选隐藏的既有选择保留。`;
      sync(message);
      transferStatus.textContent = message;
      selectVisiblePresets.focus();
    });
    shareBundleSelectVisible.addEventListener('click', () => {
      if (!ready(shareBundleSelectVisible) || !unchanged()) return;
      pendingShareBundleDeletion = null;
      const query = shareBundleSearch.value.trim().toLocaleLowerCase();
      let changed = false;
      for (const record of records) {
        if (record.name.toLocaleLowerCase().includes(query) && !shareBundleSelectionState.has(record.name)) {
          shareBundleSelectionState.add(record.name);
          changed = true;
        }
      }
      if (!changed) return;
      shareBundleCode = '';
      shareBundleOutput.value = '';
      clearShareBundlePreview('分享选择已变化，请重新生成或预览。');
      renderShareBundleChoices();
      sync();
    });
    shareBundleClearSelection.addEventListener('click', () => {
      if (!ready(shareBundleClearSelection) || !unchanged()) return;
      pendingShareBundleDeletion = null;
      shareBundleSelectionState.clear();
      shareBundleCode = '';
      shareBundleOutput.value = '';
      clearShareBundlePreview('已清空分享选择。');
      renderShareBundleChoices();
      sync();
    });
    shareBundleDeleteSelected.addEventListener('click', () => {
      if (!ready(shareBundleDeleteSelected) || !unchanged()) return;
      const names = selectedShareBundleEntries().map(entry => entry.name);
      if (!names.length) return;
      pendingShareBundleDeletion = { names, snapshot };
      transferStatus.textContent = `将从本机删除 ${names.length} 套预设（${names.join('、')}）。此操作不影响已导出的分享副本；按 Esc 可取消。`;
      updateShareBundleSelectionStatus();
      shareBundleConfirmDelete.focus();
    });
    shareBundleConfirmDelete.addEventListener('click', () => {
      const deletion = pendingShareBundleDeletion;
      if (!ready(shareBundleConfirmDelete) || !deletion) return;
      if (deletion.snapshot !== snapshot || deletion.names.length !== shareBundleSelectionState.size ||
          deletion.names.some(name => !shareBundleSelectionState.has(name)) || !unchanged()) {
        pendingShareBundleDeletion = null;
        updateShareBundleSelectionStatus();
        transferStatus.textContent = '预设库或删除选择已变化，批量删除已取消。';
        return;
      }
      const removeNames = new Set(deletion.names);
      const next = records.filter(record => !removeNames.has(record.name));
      const selection = next.some(record => record.name === picker.value) ? picker.value : '';
      pendingShareBundleDeletion = null;
      if (write(next, selection, `已删除 ${removeNames.size} 套所选预设；当前筛选保持不变。`)) {
        transferStatus.textContent = `已从本机删除 ${removeNames.size} 套预设；分享副本和当前筛选未更改。`;
        shareBundleSearch.focus();
      } else updateShareBundleSelectionStatus();
    });
    shareBundleCopy.addEventListener('click', async () => {
      if (!ready(shareBundleCopy) || !shareBundleCode || shareBundleOutput.value !== shareBundleCode || !unchanged()) return;
      try {
        await globalThis.navigator.clipboard.writeText(shareBundleCode);
        if (ready(shareBundleCopy) && shareBundleOutput.value === shareBundleCode) transferStatus.textContent = '已复制多预设分享码；接收方仍需预览并确认导入。';
      } catch {
        shareBundleOutput.focus();
        shareBundleOutput.select?.();
        transferStatus.textContent = '剪贴板不可用，请手动复制已选中的多预设分享码。';
      }
    });
    shareBundleInput.addEventListener('input', () => {
      clearShareBundlePreview();
      transferStatus.textContent = shareBundleInput.value ? '分享码已变化，请重新预览。' : '';
      sync();
    });
    shareBundleMode.addEventListener('change', () => {
      clearShareBundlePreview();
      transferStatus.textContent = '同名取舍方式已变化，请重新预览。';
      sync();
    });
    shareBundlePreviewButton.addEventListener('click', () => {
      if (!ready(shareBundlePreviewButton) || !unchanged()) {
        clearShareBundlePreview('无法核对本机预设，请重新读取后再预览。');
        return;
      }
      const code = shareBundleInput.value.trim();
      const incoming = parseShareBundle(code);
      clearShareBundlePreview();
      if (!incoming) {
        transferStatus.textContent = code.length > FILTER_BUNDLE_SHARE_LIMIT
          ? '多预设分享码超过长度限制；本机预设未更改。'
          : `分享码版本、类型、名称或筛选值无效；只能接收${label}预设。`;
        sync();
        return;
      }
      const mode = shareBundleMode.value;
      const next = importedResult(incoming, mode);
      const serialized = JSON.stringify({ schema: REPORT_FILTER_PRESET_SCHEMA, entries: next });
      if (!next || !validate(next) || serialized.length > REPORT_FILTER_PRESET_SIZE) {
        transferStatus.textContent = `导入后超过 ${REPORT_FILTER_PRESET_LIMIT} 套或本机存储容量；请调整同名取舍方式。`;
        sync();
        return;
      }
      shareBundlePreviewData = { code, mode, snapshot, incoming, next };
      showTransferPreview(incoming, next, mode, shareBundlePreview);
      transferStatus.textContent = '请核对分享预设名称和同名取舍结果；确认前不会修改本机预设或当前筛选。';
      sync();
      shareBundleApplyButton.focus();
    });
    shareBundleApplyButton.addEventListener('click', () => {
      const pendingImport = shareBundlePreviewData;
      if (!ready(shareBundleApplyButton) || !pendingImport) return;
      if (!shareBundlePreviewCurrent() || pendingImport.snapshot !== snapshot || !unchanged()) {
        clearShareBundlePreview('预设库或分享预览已变化；导入已取消，请重新读取并预览。');
        return;
      }
      const selection = pendingImport.next.some(record => record.name === picker.value) ? picker.value : '';
      if (write(pendingImport.next, selection, '已导入分享预设；当前筛选保持不变。')) {
        shareBundleInput.value = '';
        transferStatus.textContent = `已导入 ${pendingImport.incoming.length} 套${label}分享预设；当前筛选保持不变。`;
        shareBundleInput.focus();
      }
    });
    transferInput.addEventListener('input', () => {
      clearTransferPreview();
      transferStatus.textContent = transferInput.value ? '导入内容已变化，请重新预览。' : '';
      sync();
    });
    transferMode.addEventListener('change', () => {
      clearTransferPreview();
      transferStatus.textContent = '取舍方式已变化，请重新预览。';
      sync();
    });
    transferPreviewButton.addEventListener('click', () => {
      if (!ready(transferPreviewButton) || !unchanged()) {
        clearTransferPreview('无法核对本机预设，请重新读取后再预览。');
        return;
      }
      const raw = transferInput.value;
      const incoming = parseTransfer(raw.trim());
      clearTransferPreview();
      if (!incoming) {
        transferStatus.textContent = raw.length > REPORT_FILTER_PRESET_TRANSFER_SIZE
          ? '导入文件超过 8 KiB 或包含无效数据；本机预设未更改。'
          : `版本、预设类型、名称或筛选值无效；只能导入${label}预设。`;
        sync();
        return;
      }
      const mode = transferMode.value;
      const next = importedResult(incoming, mode);
      const serialized = JSON.stringify({ schema: REPORT_FILTER_PRESET_SCHEMA, entries: next });
      if (!next || !validate(next) || serialized.length > REPORT_FILTER_PRESET_SIZE) {
        transferStatus.textContent = `导入后超过 ${REPORT_FILTER_PRESET_LIMIT} 套或本机存储容量，请调整取舍方式；本机预设未更改。`;
        sync();
        return;
      }
      transferPreviewData = { raw, mode, snapshot, incoming, next };
      showTransferPreview(incoming, next, mode);
      transferStatus.textContent = '请核对导入差异；确认前不会修改本机预设，也不会套用筛选。';
      sync();
      transferApplyButton.focus();
    });
    transferApplyButton.addEventListener('click', () => {
      const pendingImport = transferPreviewData;
      if (!ready(transferApplyButton) || !pendingImport) return;
      if (!transferPreviewCurrent() || pendingImport.snapshot !== snapshot || !unchanged()) {
        clearTransferPreview('本机预设或导入预览已变化；导入已取消，请重新读取并预览。');
        return;
      }
      const selection = pendingImport.next.some(record => record.name === picker.value) ? picker.value : '';
      if (write(pendingImport.next, selection, '筛选预设已导入；当前筛选保持不变。')) {
        transferInput.value = '';
        transferStatus.textContent = `已导入 ${pendingImport.incoming.length} 套${label}筛选预设；当前筛选保持不变。`;
        transferInput.focus();
      }
    });

    function cancelDeletion() {
      if (!pending) return;
      pending = null;
      sync('已取消删除预设。');
    }

    picker.addEventListener('change', () => {
      if (!ready(picker) || !unchanged()) return;
      sharing.reset();
      pending = null;
      clearPreview();
      const record = selected();
      name.value = record?.name || '';
      sync(record ? `已选择“${record.name}”；当前筛选未改变，请先预览。` : '已取消选择，当前筛选保持不变。');
    });
    presetSearch.addEventListener('input', () => {
      pending = null;
      clearPreview();
      renderPicker();
      sync(presetSearch.value.trim() ? '已筛选预设名称；当前筛选保持不变。' : '已清除预设搜索。');
    });
    presetSort.addEventListener('change', () => {
      pending = null;
      clearPreview();
      renderPicker();
      sync(presetSort.value === 'name' ? '已按名称排序预设。' : presetSort.value === 'recent' ? '已按最近应用时间排序预设。'
        : presetSort.value === 'uses' ? '已按使用次数排序预设。' : '已恢复保存顺序。');
    });
    favoriteOnly.addEventListener('click', () => {
      if (!ready(favoriteOnly) || !unchanged()) return;
      favoritesOnly = !favoritesOnly;
      if (favoritesOnly && !favorites.has(picker.value)) {
        picker.value = '';
        name.value = '';
      }
      clearPreview();
      renderPicker(picker.value);
      sync(favoritesOnly ? '仅显示本机置顶预设；当前筛选保持不变。' : '已显示全部预设；当前筛选保持不变。');
      favoriteOnly.focus();
    });
    favoriteToggle.addEventListener('click', () => {
      const record = selected();
      if (!ready(favoriteToggle) || !record || !unchanged()) return;
      const next = favorites.has(record.name)
        ? [...favorites].filter(nameValue => nameValue !== record.name)
        : [...favorites, record.name];
      if (!writeFavorites(next)) {
        sync(favoritesWarning || '置顶状态无法保存；预设库未更改。');
        return;
      }
      renderPicker(picker.value);
      sync(next.includes(record.name) ? `已置顶“${record.name}”；只影响本机预设排序。` : `已取消“${record.name}”置顶；预设仍保留。`);
      favoriteToggle.focus();
    });
    analyticsSort.addEventListener('change', () => { if (!analyticsSort.disabled) renderAnalytics(); });
    analyticsMatch.addEventListener('change', () => { if (!analyticsMatch.disabled) renderAnalytics(); });
    analyticsUsage.addEventListener('change', () => { if (!analyticsUsage.disabled) renderAnalytics(); });
    analyticsRecency.addEventListener('change', () => { if (!analyticsRecency.disabled) renderAnalytics(); });
    analyticsField.addEventListener('change', () => { if (!analyticsField.disabled) renderAnalytics(); });
    for (const input of [analyticsMinimumUses, analyticsMaximumUses]) {
      input.addEventListener('input', () => { if (!input.disabled) renderAnalytics(); });
    }
    analyticsJson.addEventListener('click', () => exportAnalytics('json', analyticsJson));
    analyticsCsv.addEventListener('click', () => exportAnalytics('csv', analyticsCsv));
    name.addEventListener('input', () => {
      pending = null;
      clearPreview();
      sync();
    });
    previewButton.addEventListener('click', () => {
      if (!ready(previewButton) || !unchanged()) return;
      const record = selected();
      if (!record || !valid(record.values)) return;
      const before = capture();
      const oldValues = describe(before);
      const nextValues = describe(record.values);
      previewArea.replaceChildren(...nextValues.map(([title, next], index) => {
        const row = create('span');
        const old = oldValues[index]?.[1] ?? '未知';
        row.textContent = old === next ? `${title} · ${next}（不变）` : `${title} · ${old} → ${next}`;
        if (old !== next) row.className = 'is-changed';
        return row;
      }));
      preview = { name: record.name, snapshot, values: JSON.stringify(record.values), baseline: JSON.stringify(before) };
      sync(`已预览“${record.name}”的差异；确认前不会更改当前筛选。`);
      applyButton.focus();
    });
    applyButton.addEventListener('click', () => {
      if (!ready(applyButton) || !preview || !unchanged() || !previewCurrent()) {
        clearPreview('预设、本机存档或当前筛选已变化；没有应用，请重新预览。');
        sync(status.textContent);
        return;
      }
      const record = selected();
      const warning = applyWithUndo(record.values, record.name);
      clearPreview();
      if (warning) {
        sync(warning);
        return;
      }
      pending = null;
      name.value = picker.value = '';
      sync(`已应用“${record.name}”（已确认）${lastAppliedFilters ? '；可撤销一次。' : '；当前筛选未变化。'}`);
      undoApplyButton.focus();
    });
    undoApplyButton.addEventListener('click', undoLastApply);
    save.addEventListener('click', () => {
      if (!ready(save)) return;
      const draft = cleanName(name.value);
      write([...records, { name: draft, values: capture() }], draft, `已保存“${draft}”。`);
    });
    rename.addEventListener('click', () => {
      const record = selected();
      if (!ready(rename) || !record) return;
      const draft = cleanName(name.value);
      write(records.map(item => item === record ? { ...item, name: draft } : item), draft, `已重命名为“${draft}”。`,
        [{ from: record.name, to: draft }]);
    });
    remove.addEventListener('click', () => {
      const record = selected();
      if (!ready(remove) || !record || !unchanged()) return;
      if (pending !== record) {
        pending = record;
        sync(`再按一次删除“${record.name}”，按 Esc 取消。`);
        return;
      }
      write(records.filter(item => item !== record), '', '已删除预设，当前筛选保持不变。');
    });
    panel.addEventListener('keydown', event => {
      if ((!pending && !preview && !pendingShareBundleDeletion) || event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (pendingShareBundleDeletion) {
        pendingShareBundleDeletion = null;
        updateShareBundleSelectionStatus();
        transferStatus.textContent = '已取消批量删除；所选预设保持不变。';
        shareBundleDeleteSelected.focus();
      } else if (pending) {
        cancelDeletion();
        remove.focus();
      } else {
        clearPreview('已取消预览，当前筛选保持不变。');
        previewButton.focus();
      }
    });
    panel.addEventListener('toggle', () => {
      if (!panel.open) {
        cancelDeletion();
        if (pendingShareBundleDeletion) {
          pendingShareBundleDeletion = null;
          updateShareBundleSelectionStatus();
        }
        if (preview) clearPreview('已取消预览，当前筛选保持不变。');
      }
    });
    refresh.addEventListener('click', () => {
      if (ready(refresh)) read('已重新读取预设，当前筛选保持不变。');
    });
    read();
    return {
      panel, cancelDeletion, getEntries: () => records.map(record => ({ name: record.name, values: { ...record.values } })),
      refresh: sync,
      reset() {
        clearPreview();
        sharing.reset();
        if (name.value === picker.value) name.value = '';
        picker.value = '';
        pending = null;
        sync();
      },
    };
  }

  function reportTemplateLibrary(layout, current, apply, copy, imported) {
    const key = safeId(layout.user) ? `${REPORT_TEMPLATE_LIBRARY_SCHEMA}.${layout.userKey}` : '';
    const library = create('fieldset');
    library.className = 'source-card-template-library';
    const legend = create('legend');
    const filters = create('div');
    filters.className = 'source-card-template-filters';
    const searchLabel = create('label');
    searchLabel.textContent = '搜索模板';
    const search = create('input');
    search.dataset.sourceCardRead = 'share-template-search';
    search.className = 'input';
    search.type = 'search';
    search.value = '';
    search.maxLength = 80;
    search.autocomplete = 'off';
    search.placeholder = '输入名称或类型，如精简摘要、risk';
    searchLabel.appendChild(search);
    const results = create('span');
    results.id = `source-card-library-results-${++groupSequence}`;
    results.dataset.sourceCardRead = 'share-template-results';
    results.setAttribute('aria-live', 'polite');
    search.setAttribute('aria-describedby', results.id);
    const clearSearch = create('button');
    clearSearch.type = 'button';
    clearSearch.className = 'btn btn-ghost btn-sm';
    clearSearch.dataset.sourceCardRead = 'share-template-search-clear';
    clearSearch.textContent = '清空搜索';
    const favorites = create('button');
    favorites.type = 'button';
    favorites.className = 'btn btn-ghost btn-sm';
    favorites.dataset.sourceCardRead = 'share-template-favorites-only';
    favorites.setAttribute('aria-label', '仅看收藏');
    favorites.setAttribute('aria-describedby', results.id);
    const groupFilterLabel = create('label');
    groupFilterLabel.textContent = '筛选收藏分组';
    const groupFilter = create('select');
    groupFilter.className = 'input';
    groupFilter.dataset.sourceCardRead = 'share-template-group-filter';
    groupFilter.setAttribute('aria-describedby', results.id);
    groupFilterLabel.appendChild(groupFilter);
    const templateFilterLabel = create('label');
    templateFilterLabel.textContent = '筛选模板类型';
    const templateFilter = create('select');
    templateFilter.className = 'input';
    templateFilter.dataset.sourceCardRead = 'share-template-type-filter';
    templateFilter.setAttribute('aria-describedby', results.id);
    templateFilter.appendChild(option('all', '全部类型'));
    for (const [value, definition] of REPORT_TEMPLATES) templateFilter.appendChild(option(value, definition.label));
    templateFilter.value = 'all';
    templateFilterLabel.appendChild(templateFilter);
    const clearFilters = create('button');
    clearFilters.type = 'button';
    clearFilters.className = 'btn btn-ghost btn-sm';
    clearFilters.dataset.sourceCardRead = 'share-template-filters-clear';
    clearFilters.textContent = '清除全部筛选';
    clearFilters.setAttribute('aria-describedby', results.id);
    filters.append(searchLabel, clearSearch, favorites, groupFilterLabel, templateFilterLabel, clearFilters);
    let entries;
    const presetKey = key ? `${REPORT_FILTER_PRESET_SCHEMA}.${layout.userKey}` : '';
    const presets = savedFilters({
      key: presetKey, label: '模板库',
      help: '只保存搜索文本、收藏开关、分组和模板类型，不含模板内容或报告数据。请勿在筛选中填写敏感内容。',
      current: () => current() && !library.disabled && layout.trendFile && entries,
      capture: () => ({ search: search.value, favorites: favoritesOnly, group: groupFilter.value, template: templateFilter.value }),
      valid(values) {
        const { search, favorites, group } = values;
        const template = values.template ?? 'all';
        const fields = Object.keys(values).sort().join(',');
        return [ 'favorites,group,search', 'favorites,group,search,template' ].includes(fields) &&
          typeof search === 'string' && search.length <= 80 &&
          !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(search) && typeof favorites === 'boolean' && typeof group === 'string' &&
          (template === 'all' || REPORT_TEMPLATES.has(template)) &&
          (!group || favorites && (group === 'ungrouped' || /^group:.{1,40}$/u.test(group) && safeReportTemplateName(group.slice(6)) === group.slice(6)));
      },
      describe({ search, favorites, group, template = 'all' }) {
        const groupName = group === 'ungrouped' ? '未分组收藏' : group ? `分组 · ${group.slice(6)}` : '不限';
        const templateName = template === 'all' ? '全部类型' : REPORT_TEMPLATES.get(template)?.label || '类型无效';
        return [['搜索词', search ? `“${search}”` : '不限'], ['仅看收藏', favorites ? '是' : '否'], ['分组', groupName], ['类型', templateName]];
      },
      apply(values) {
        if (!unchangedLibrary()) return '模板库已变化，请核对最新列表后重试。';
        if (values.group.startsWith('group:') && !entries.some(entry => groupKey(entry.group) === values.group)) {
          return '此预设的收藏分组已不存在，当前筛选保持不变。';
        }
        search.value = values.search;
        favoritesOnly = values.favorites;
        groupFilter.value = values.group;
        templateFilter.value = values.template || 'all';
        render(selected()?.name || '', '', name.value, groupName.value);
      },
    });
    const selectLabel = create('label');
    selectLabel.textContent = '选择本机模板';
    const list = create('select');
    list.dataset.sourceCardRead = 'share-template-library';
    list.className = 'input';
    list.setAttribute('aria-describedby', results.id);
    selectLabel.appendChild(list);
    const nameLabel = create('label');
    nameLabel.textContent = '模板名称（最多 40 字）';
    const name = create('input');
    name.dataset.sourceCardRead = 'share-template-name';
    name.className = 'input';
    name.type = 'text';
    name.maxLength = 40;
    name.autocomplete = 'off';
    nameLabel.appendChild(name);
    const status = create('span');
    status.id = `source-card-library-status-${++groupSequence}`;
    status.setAttribute('role', 'status');
    status.dataset.sourceCardRead = 'share-template-library-status';
    const grouping = create('div');
    grouping.className = 'source-card-template-grouping';
    const suggestions = create('datalist');
    suggestions.id = `source-card-library-groups-${++groupSequence}`;
    function groupField(kind, title) {
      const label = create('label');
      label.textContent = `${title}（最多 40 字）`;
      const input = create('input');
      input.type = 'text';
      input.className = 'input';
      input.maxLength = 40;
      input.autocomplete = 'off';
      input.placeholder = '输入新组名或选择已有组';
      input.dataset.sourceCardRead = `share-template-${kind}`;
      input.setAttribute('list', suggestions.id);
      input.setAttribute('aria-describedby', status.id);
      label.appendChild(input);
      return [label, input];
    }
    const [groupLabel, groupName] = groupField('group-name', '星标模板分组');
    const actions = create('div');
    const action = (kind, label, callback) => {
      const button = create('button');
      button.type = 'button';
      button.dataset.sourceCardRead = `share-template-${kind}`;
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = label;
      button.setAttribute('aria-describedby', status.id);
      button.addEventListener('click', () => {
        if (!current() || library.disabled || button.disabled || !button.isConnected || !layout.trendFile) return;
        history.reset();
        if (removing && button !== remove) resetDeletion();
        if (pendingMove && button !== bulkConfirm && button !== bulkCancel) resetBulkPreview();
        if (!unchangedLibrary()) {
          if (button === bulkConfirm || button === bulkCancel) bulkSummary.focus();
          return;
        }
        const entry = selected();
        if (kind.startsWith('library-') && !entry) return;
        callback(entry);
      });
      return button;
    };
    const use = action('library-apply', '应用所选模板', entry => {
      apply(entry.template);
      status.textContent = `已应用“${entry.name}”，报告已按当前快照重新计算。`;
    });
    const share = action('library-copy', '复制所选模板码', entry => copy(entry.template));
    const favorite = action('library-favorite', '', entry => {
      const updated = { name: entry.name, template: entry.template };
      if (!entry.favorite) updated.favorite = true;
      const next = entries.map(item => item === entry ? updated : item);
      const message = `已${entry.favorite ? '取消星标收藏' : '星标收藏'}“${entry.name}”。`;
      if (write(next, entry.name, message, name.value) && favorite.disabled) {
        (list.disabled ? favorites : list).focus();
      }
    });
    favorite.setAttribute('aria-label', '星标收藏所选模板');
    const assign = action('library-group', '移入分组', entry => {
      const group = targetGroup();
      if (group) move(entry, group);
    });
    const ungroup = action('library-ungroup', '移回未分组', entry => move(entry, ''));
    grouping.append(groupLabel, suggestions, assign, ungroup);
    const backup = create('details');
    backup.className = 'source-card-template-backup';
    const backupTitle = create('summary');
    backupTitle.textContent = '模板库备份与恢复';
    const backupHelp = create('p');
    backupHelp.textContent = '备份仅含模板名称、类型、星标和分组，不含账号、报告或移动历史。文件可跨账号使用；名称和分组可能敏感，请在分享前核对。恢复前先预览，默认保留本机同名项。';
    const backupControls = create('div');
    backupControls.className = 'source-card-template-backup-controls';
    const backupExport = create('button');
    backupExport.type = 'button';
    backupExport.className = 'btn btn-ghost btn-sm';
    backupExport.dataset.sourceCardRead = 'share-template-backup-export';
    backupExport.textContent = '下载模板库 JSON';
    const backupName = create('label');
    backupName.textContent = '粘贴模板库备份 JSON';
    const backupInput = create('textarea');
    backupInput.className = 'input';
    backupInput.dataset.sourceCardRead = 'share-template-backup-input';
    backupInput.rows = 3;
    backupInput.value = '';
    backupInput.maxLength = REPORT_TEMPLATE_BACKUP_SIZE;
    backupInput.spellcheck = false;
    backupInput.autocomplete = 'off';
    backupInput.setAttribute('aria-describedby', status.id);
    backupName.appendChild(backupInput);
    const backupModeLabel = create('label');
    backupModeLabel.textContent = '同名模板的恢复方式';
    const backupMode = create('select');
    backupMode.className = 'input';
    backupMode.dataset.sourceCardRead = 'share-template-backup-mode';
    for (const [value, label] of [
      ['merge-keep', '合并：保留本机同名项'],
      ['merge-replace', '合并：用备份替换同名项'],
      ['merge-select', '合并：逐项解决同名冲突'],
      ['replace', '替换整个本机模板库'],
    ]) backupMode.appendChild(option(value, label));
    backupMode.value = 'merge-keep';
    backupModeLabel.appendChild(backupMode);
    const backupConflictPresets = create('details');
    backupConflictPresets.className = 'source-card-template-backup-presets';
    const backupConflictPresetsTitle = create('summary');
    backupConflictPresetsTitle.textContent = '可复用的冲突取舍模板';
    const backupConflictPresetsHelp = create('p');
    backupConflictPresetsHelp.textContent = '只在当前账号的本机浏览器保存模板名与同名冲突取舍；不会写入备份文件或分享码。应用后仍需核对差异并确认恢复。';
    const backupConflictPresetsControls = create('div');
    backupConflictPresetsControls.className = 'source-card-template-backup-preset-controls';
    const backupConflictPresetLabel = create('label');
    backupConflictPresetLabel.textContent = '已保存的取舍模板';
    const backupConflictPresetPicker = create('select');
    backupConflictPresetPicker.className = 'input';
    backupConflictPresetPicker.dataset.sourceCardRead = 'share-template-backup-conflict-preset';
    backupConflictPresetPicker.setAttribute('aria-label', '选择本机模板备份冲突取舍模板');
    backupConflictPresetLabel.appendChild(backupConflictPresetPicker);
    const backupConflictPresetNameLabel = create('label');
    backupConflictPresetNameLabel.textContent = '新模板名称（最多 40 字）';
    const backupConflictPresetName = create('input');
    backupConflictPresetName.className = 'input';
    backupConflictPresetName.type = 'text';
    backupConflictPresetName.maxLength = 40;
    backupConflictPresetName.autocomplete = 'off';
    backupConflictPresetName.dataset.sourceCardRead = 'share-template-backup-conflict-preset-name';
    backupConflictPresetNameLabel.appendChild(backupConflictPresetName);
    const backupConflictPresetSave = create('button');
    backupConflictPresetSave.type = 'button';
    backupConflictPresetSave.className = 'btn btn-ghost btn-sm';
    backupConflictPresetSave.dataset.sourceCardRead = 'share-template-backup-conflict-preset-save';
    backupConflictPresetSave.textContent = '保存当前取舍模板';
    const backupConflictPresetApply = create('button');
    backupConflictPresetApply.type = 'button';
    backupConflictPresetApply.className = 'btn btn-ghost btn-sm';
    backupConflictPresetApply.dataset.sourceCardRead = 'share-template-backup-conflict-preset-apply';
    backupConflictPresetApply.textContent = '应用所选模板';
    backupConflictPresetApply.disabled = true;
    const backupConflictPresetDelete = create('button');
    backupConflictPresetDelete.type = 'button';
    backupConflictPresetDelete.className = 'btn btn-ghost btn-sm';
    backupConflictPresetDelete.dataset.sourceCardRead = 'share-template-backup-conflict-preset-delete';
    backupConflictPresetDelete.textContent = '删除所选模板';
    backupConflictPresetDelete.disabled = true;
    const backupConflictPresetStatus = create('p');
    backupConflictPresetStatus.id = `source-card-backup-conflict-preset-status-${++groupSequence}`;
    backupConflictPresetStatus.dataset.sourceCardRead = 'share-template-backup-conflict-preset-status';
    backupConflictPresetStatus.setAttribute('role', 'status');
    backupConflictPresetStatus.setAttribute('aria-live', 'polite');
    for (const input of [backupConflictPresetPicker, backupConflictPresetName, backupConflictPresetSave,
      backupConflictPresetApply, backupConflictPresetDelete]) input.setAttribute('aria-describedby', backupConflictPresetStatus.id);
    backupConflictPresetsControls.append(backupConflictPresetLabel, backupConflictPresetNameLabel,
      backupConflictPresetSave, backupConflictPresetApply, backupConflictPresetDelete);
    backupConflictPresets.append(backupConflictPresetsTitle, backupConflictPresetsHelp,
      backupConflictPresetsControls, backupConflictPresetStatus);
    const backupPreview = create('button');
    backupPreview.type = 'button';
    backupPreview.className = 'btn btn-ghost btn-sm';
    backupPreview.dataset.sourceCardRead = 'share-template-backup-preview';
    backupPreview.textContent = '验证并预览恢复差异';
    const backupApply = create('button');
    backupApply.type = 'button';
    backupApply.className = 'btn btn-ghost btn-sm';
    backupApply.dataset.sourceCardRead = 'share-template-backup-apply';
    backupApply.textContent = '确认恢复模板库';
    backupApply.disabled = true;
    backupControls.append(backupExport, backupModeLabel, backupPreview, backupApply);
    const backupDiff = create('div');
    backupDiff.className = 'source-card-template-backup-diff';
    backupDiff.dataset.sourceCardRead = 'share-template-backup-diff';
    backupDiff.setAttribute('role', 'region');
    backupDiff.setAttribute('aria-label', '模板库备份差异');
    backupDiff.setAttribute('aria-live', 'polite');
    const backupStatus = create('span');
    backupStatus.dataset.sourceCardRead = 'share-template-backup-status';
    backupStatus.setAttribute('aria-live', 'polite');
    const backupExportHistory = create('details');
    backupExportHistory.className = 'source-card-template-export-history';
    const backupExportHistoryTitle = create('summary');
    backupExportHistoryTitle.textContent = '本机模板导出记录';
    const backupExportHistoryHelp = create('p');
    backupExportHistoryHelp.textContent = '仅记浏览器触发下载时的时间和模板数量，不保存模板内容，也不能证明文件已写入磁盘。';
    const backupExportHistoryFilters = create('div');
    backupExportHistoryFilters.className = 'source-card-template-export-history-filters';
    const backupExportHistoryCountLabel = create('label');
    backupExportHistoryCountLabel.textContent = '模板数量';
    const backupExportHistoryCount = create('select');
    backupExportHistoryCount.className = 'input';
    backupExportHistoryCount.dataset.sourceCardRead = 'share-template-backup-export-history-count';
    for (const [value, text] of [['all', '全部'], ['1-3', '1–3 个'], ['4-8', '4–8 个'], ['9+', '9 个及以上']]) {
      backupExportHistoryCount.appendChild(option(value, text));
    }
    backupExportHistoryCountLabel.appendChild(backupExportHistoryCount);
    const backupExportHistoryWindowLabel = create('label');
    backupExportHistoryWindowLabel.textContent = 'UTC 时间范围';
    const backupExportHistoryWindow = create('select');
    backupExportHistoryWindow.className = 'input';
    backupExportHistoryWindow.dataset.sourceCardRead = 'share-template-backup-export-history-window';
    for (const [value, text] of [['all', '全部日期'], ['7', '最近 7 日'], ['30', '最近 30 日'], ['90', '最近 90 日']]) {
      backupExportHistoryWindow.appendChild(option(value, text));
    }
    backupExportHistoryWindowLabel.appendChild(backupExportHistoryWindow);
    const backupExportHistoryReset = create('button');
    backupExportHistoryReset.type = 'button';
    backupExportHistoryReset.className = 'btn btn-ghost btn-sm';
    backupExportHistoryReset.dataset.sourceCardRead = 'share-template-backup-export-history-reset';
    backupExportHistoryReset.textContent = '清除筛选';
    backupExportHistoryFilters.append(backupExportHistoryCountLabel, backupExportHistoryWindowLabel, backupExportHistoryReset);
    const backupExportHistoryRows = create('ol');
    backupExportHistoryRows.dataset.sourceCardRead = 'share-template-backup-export-history-list';
    backupExportHistoryRows.setAttribute('aria-label', '本机模板库导出记录');
    const backupExportHistoryControls = create('div');
    backupExportHistoryControls.className = 'source-card-template-export-history-controls';
    const backupExportHistoryRefresh = create('button');
    backupExportHistoryRefresh.type = 'button';
    backupExportHistoryRefresh.className = 'btn btn-ghost btn-sm';
    backupExportHistoryRefresh.dataset.sourceCardRead = 'share-template-backup-export-history-refresh';
    backupExportHistoryRefresh.textContent = '重新读取记录';
    const backupExportHistoryClear = create('button');
    backupExportHistoryClear.type = 'button';
    backupExportHistoryClear.className = 'btn btn-ghost btn-sm';
    backupExportHistoryClear.dataset.sourceCardRead = 'share-template-backup-export-history-clear';
    backupExportHistoryClear.textContent = '清除记录';
    backupExportHistoryControls.append(backupExportHistoryRefresh, backupExportHistoryClear);
    const backupExportHistoryStatus = create('p');
    backupExportHistoryStatus.id = `source-card-template-export-history-status-${++groupSequence}`;
    backupExportHistoryStatus.dataset.sourceCardRead = 'share-template-backup-export-history-status';
    backupExportHistoryStatus.setAttribute('role', 'status');
    backupExportHistoryStatus.setAttribute('aria-live', 'polite');
    for (const input of [backupExportHistoryCount, backupExportHistoryWindow, backupExportHistoryReset]) {
      input.setAttribute('aria-describedby', backupExportHistoryStatus.id);
    }
    backupExportHistory.append(backupExportHistoryTitle, backupExportHistoryHelp, backupExportHistoryFilters, backupExportHistoryRows,
      backupExportHistoryControls, backupExportHistoryStatus);
    backup.append(backupTitle, backupHelp, backupName, backupControls, backupConflictPresets, backupDiff, backupStatus, backupExportHistory);
    const bulk = create('details');
    bulk.className = 'source-card-template-bulk';
    const bulkSummary = create('summary');
    bulkSummary.textContent = '批量整理收藏分组';
    const bulkHelp = create('span');
    bulkHelp.textContent = '仅列出当前筛选可见的星标模板。更改筛选会清空勾选。批量移动成功后，本机会保留操作历史，可在下方逐条查看、撤销或清空历史。';
    const bulkCount = create('span');
    bulkCount.dataset.sourceCardRead = 'share-template-bulk-count';
    bulkCount.setAttribute('aria-live', 'polite');
    const bulkAll = action('bulk-all', '全选可见收藏', () => setBulkChecked(true));
    const bulkClear = action('bulk-clear', '取消全选', () => setBulkChecked(false));
    const bulkChoices = create('div');
    bulkChoices.className = 'source-card-template-bulk-picks';
    bulkChoices.setAttribute('role', 'group');
    bulkChoices.setAttribute('aria-label', '可见的星标模板');
    const [bulkLabel, bulkGroup] = groupField('bulk-group-name', '批量移入的分组');
    const bulkAssign = action('bulk-group', '预览批量移入', () => {
      const group = targetGroup(bulkGroup);
      if (group) previewBulk(group);
    });
    const bulkUngroup = action('bulk-ungroup', '预览移回未分组', () => previewBulk(''));
    const bulkPreview = create('span');
    bulkPreview.id = `source-card-library-bulk-preview-${++groupSequence}`;
    bulkPreview.dataset.sourceCardRead = 'share-template-bulk-preview';
    bulkPreview.setAttribute('aria-live', 'polite');
    const bulkConfirm = action('bulk-confirm', '确认批量移动', confirmBulk);
    bulkConfirm.setAttribute('aria-describedby', bulkPreview.id);
    const bulkCancel = action('bulk-cancel', '取消批量移动', () => {
      const trigger = pendingMove.group ? bulkAssign : bulkUngroup;
      resetBulkPreview();
      status.textContent = '已取消批量移动。';
      trigger.focus();
    });
    const bulkPanel = create('div');
    bulkPanel.append(bulkHelp, bulkCount, bulkAll, bulkClear, bulkChoices, bulkLabel, bulkAssign, bulkUngroup,
      bulkPreview, bulkConfirm, bulkCancel);
    bulk.append(bulkSummary, bulkPanel);
    const history = bulkHistoryPanel(key ? `${BULK_HISTORY_SCHEMA}.${layout.userKey}` : '', {
      presetKey: presetKey ? `${presetKey}.exports` : '',
      preferenceKey: key ? `${UNDO_REMINDER_SCHEMA}.${layout.userKey}` : '',
      current: () => current() && !library.disabled && layout.trendFile,
      beforeChange() {
        resetDeletion();
        resetBulkPreview();
      },
      prepareUndo,
      restore: (next, message) => write(next, list.value, message, name.value),
    });
    const remove = action('library-delete', '删除所选模板', entry => {
      if (removing === entry) {
        if (write(entries.filter(item => item !== entry), '', `已删除本机模板“${entry.name}”。`)) {
          (list.disabled ? name : list).focus();
        }
        return;
      }
      removing = entry;
      remove.textContent = '确认删除';
      cancel.hidden = false;
      status.textContent = `确定删除“${entry.name}”？已生成的分享码仍可用。`;
    });
    const cancel = create('button');
    cancel.className = 'btn btn-ghost btn-sm';
    cancel.type = 'button';
    cancel.textContent = '取消删除';
    cancel.dataset.sourceCardRead = 'share-template-library-cancel';
    cancel.addEventListener('click', () => {
      resetDeletion();
      status.textContent = '已取消删除。';
      remove.focus();
    });
    const saveCurrent = action('save', '', () => save(layout.trendFile.template || 'full'));
    const saveImport = action('import-save', '', () => {
      const preview = imported();
      if (preview) save(preview.template);
    });
    actions.append(favorite, use, share, remove, cancel);
    library.append(legend, filters, presets.panel, results, selectLabel, actions, grouping, backup, nameLabel, saveCurrent, saveImport, bulk, status, history.panel);
    let moves;
    let visible = [];
    let favoritesOnly = false;
    let removing;
    let pendingMove;
    let backupPreviewData;
    let backupConflictChoices = new Map();
    const backupConflictPresetKey = key ? `${REPORT_TEMPLATE_BACKUP_CONFLICT_PRESETS_SCHEMA}.${layout.userKey}` : '';
    let backupConflictPresetEntries = [];
    let backupConflictPresetSnapshot;
    let backupConflictPresetWriteBlocked = false;
    let pendingBackupConflictPresetDelete = '';
    const backupExportHistoryKey = key ? `${REPORT_TEMPLATE_BACKUP_EXPORT_HISTORY_SCHEMA}.${layout.userKey}` : '';
    let backupExportHistoryEntries = [];
    let backupExportHistorySnapshot;
    let backupExportHistoryWriteBlocked = false;
    let backupExportHistoryClearPending = false;
    let backupExportHistoryFeedback = '';
    let backupExportHistoryCountFilter = 'all';
    let backupExportHistoryWindowFilter = 'all';
    const bulkPicks = new Map();
    let canApply = false;
    let hasPreview = false;
    const selected = () => visible.find(entry => entry.name === list.value);
    const existing = value => entries?.find(entry => entry.name.toLowerCase() === value.toLowerCase());
    const groupKey = group => group ? `group:${group}` : 'ungrouped';

    function validBackupConflictPresets(value) {
      if (!Array.isArray(value) || value.length > REPORT_TEMPLATE_BACKUP_CONFLICT_PRESETS_LIMIT) return false;
      const names = new Set();
      return value.every(entry => {
        if (!entry || Object.keys(entry).sort().join(',') !== 'choices,name' ||
            typeof entry.name !== 'string' || safeReportTemplateName(entry.name) !== entry.name || !entry.name ||
            names.has(entry.name.toLocaleLowerCase()) || !Array.isArray(entry.choices) ||
            !entry.choices.length || entry.choices.length > REPORT_TEMPLATE_LIBRARY_LIMIT) return false;
        names.add(entry.name.toLocaleLowerCase());
        const choiceNames = new Set();
        return entry.choices.every(choice => choice && Object.keys(choice).sort().join(',') === 'choice,template_name' &&
          typeof choice.template_name === 'string' && safeReportTemplateName(choice.template_name) === choice.template_name &&
          Boolean(choice.template_name) && !choiceNames.has(choice.template_name.toLocaleLowerCase()) &&
          ['keep', 'replace', 'copy'].includes(choice.choice) && choiceNames.add(choice.template_name.toLocaleLowerCase()));
      });
    }

    function renderBackupConflictPresets(message = '') {
      const selectedName = backupConflictPresetPicker.value;
      backupConflictPresetPicker.replaceChildren(option('', '请选择本机取舍模板'));
      for (const preset of backupConflictPresetEntries) backupConflictPresetPicker.appendChild(option(preset.name, preset.name));
      backupConflictPresetPicker.value = backupConflictPresetEntries.some(entry => entry.name === selectedName) ? selectedName : '';
      const locked = !current() || !backupConflictPresetKey || backupConflictPresetSnapshot === undefined || backupConflictPresetWriteBlocked;
      const selectedPreset = backupConflictPresetEntries.find(entry => entry.name === backupConflictPresetPicker.value);
      backupConflictPresetPicker.disabled = locked || !backupConflictPresetEntries.length;
      backupConflictPresetName.disabled = locked;
      backupConflictPresetSave.disabled = locked || backupMode.value !== 'merge-select' || !backupConflictChoices.size ||
        !safeReportTemplateName(backupConflictPresetName.value) || backupConflictPresetEntries.length >= REPORT_TEMPLATE_BACKUP_CONFLICT_PRESETS_LIMIT;
      backupConflictPresetApply.disabled = locked || !selectedPreset || backupMode.value !== 'merge-select' || !backupInput.value.trim();
      backupConflictPresetDelete.disabled = locked || !selectedPreset;
      backupConflictPresetDelete.textContent = pendingBackupConflictPresetDelete === selectedPreset?.name ? '再次确认删除模板' : '删除所选模板';
      backupConflictPresetStatus.textContent = message || (locked
        ? '本机取舍模板不可读或账号不可用；原存档保持不变。'
        : `当前账号本机保存 ${backupConflictPresetEntries.length}/${REPORT_TEMPLATE_BACKUP_CONFLICT_PRESETS_LIMIT} 个取舍模板；缺少匹配冲突的项目会沿用“保留本机”。`);
    }

    function readBackupConflictPresets(message = '') {
      backupConflictPresetEntries = [];
      backupConflictPresetSnapshot = undefined;
      backupConflictPresetWriteBlocked = false;
      pendingBackupConflictPresetDelete = '';
      try {
        if (!backupConflictPresetKey) throw new Error();
        const stored = globalThis.localStorage.getItem(backupConflictPresetKey);
        if (stored !== null) {
          if (typeof stored !== 'string' || utf8ByteLength(stored) > REPORT_TEMPLATE_BACKUP_CONFLICT_PRESETS_SIZE) throw new Error();
          const data = JSON.parse(stored);
          if (!data || Object.keys(data).sort().join(',') !== 'entries,schema' ||
              data.schema !== REPORT_TEMPLATE_BACKUP_CONFLICT_PRESETS_SCHEMA || !validBackupConflictPresets(data.entries)) throw new Error();
          backupConflictPresetEntries = data.entries;
        }
        backupConflictPresetSnapshot = stored;
      } catch {
        backupConflictPresetSnapshot = undefined;
        backupConflictPresetWriteBlocked = true;
      }
      renderBackupConflictPresets(message);
    }

    function writeBackupConflictPresets(next, selectedName, message) {
      if (!current() || backupConflictPresetSnapshot === undefined || backupConflictPresetWriteBlocked) {
        renderBackupConflictPresets('本机取舍模板不可写；原模板未更改。');
        return false;
      }
      try {
        if (globalThis.localStorage.getItem(backupConflictPresetKey) !== backupConflictPresetSnapshot) {
          readBackupConflictPresets('其他标签页已更改取舍模板；已重新读取，未覆盖本机数据。');
          return false;
        }
        const serialized = JSON.stringify({ schema: REPORT_TEMPLATE_BACKUP_CONFLICT_PRESETS_SCHEMA, entries: next });
        if (!validBackupConflictPresets(next) || utf8ByteLength(serialized) > REPORT_TEMPLATE_BACKUP_CONFLICT_PRESETS_SIZE) throw new Error();
        globalThis.localStorage.setItem(backupConflictPresetKey, serialized);
        backupConflictPresetEntries = next;
        backupConflictPresetSnapshot = serialized;
        pendingBackupConflictPresetDelete = '';
        renderBackupConflictPresets(message);
        backupConflictPresetPicker.value = selectedName;
        return true;
      } catch {
        renderBackupConflictPresets('本机取舍模板写入失败；原存档保持不变。');
        return false;
      }
    }

    function filteredBackupExportHistory() {
      const now = Date.now();
      const days = Number(backupExportHistoryWindowFilter);
      const cutoff = backupExportHistoryWindowFilter === 'all' ? -Infinity : now - days * 86400000;
      return backupExportHistoryEntries.filter(entry => {
        const count = entry.template_count;
        const countMatches = backupExportHistoryCountFilter === 'all' ||
          backupExportHistoryCountFilter === '1-3' && count >= 1 && count <= 3 ||
          backupExportHistoryCountFilter === '4-8' && count >= 4 && count <= 8 ||
          backupExportHistoryCountFilter === '9+' && count >= 9;
        return countMatches && Date.parse(entry.exported_at_utc) >= cutoff;
      });
    }

    function validBackupExportHistory(value) {
      return Array.isArray(value) && value.length <= REPORT_TEMPLATE_BACKUP_EXPORT_HISTORY_LIMIT && value.every(entry =>
        entry && Object.keys(entry).sort().join(',') === 'exported_at_utc,template_count' &&
        typeof entry.exported_at_utc === 'string' && Number.isFinite(Date.parse(entry.exported_at_utc)) &&
        new Date(entry.exported_at_utc).toISOString() === entry.exported_at_utc &&
        Number.isSafeInteger(entry.template_count) && entry.template_count >= 0 &&
        entry.template_count <= REPORT_TEMPLATE_LIBRARY_LIMIT);
    }

    function renderBackupExportHistory(message = '') {
      const filtered = filteredBackupExportHistory();
      backupExportHistoryRows.replaceChildren(...filtered.map(entry => {
        const row = create('li');
        row.textContent = `${entry.exported_at_utc.replace('T', ' ').replace('.000Z', ' UTC')} · 发起下载 ${entry.template_count} 个模板设置（不代表文件已保存）`;
        return row;
      }));
      const locked = !current() || !backupExportHistoryKey || backupExportHistorySnapshot === undefined || backupExportHistoryWriteBlocked;
      backupExportHistoryCount.value = backupExportHistoryCountFilter;
      backupExportHistoryWindow.value = backupExportHistoryWindowFilter;
      backupExportHistoryCount.disabled = backupExportHistoryWindow.disabled = !current() || !backupExportHistoryKey;
      backupExportHistoryReset.disabled = !current() || !backupExportHistoryKey ||
        backupExportHistoryCountFilter === 'all' && backupExportHistoryWindowFilter === 'all';
      backupExportHistoryRefresh.disabled = !current() || !backupExportHistoryKey;
      backupExportHistoryClear.disabled = locked || !backupExportHistoryEntries.length;
      backupExportHistoryClear.textContent = backupExportHistoryClearPending ? '再次确认清除记录' : '清除记录';
      backupExportHistoryStatus.textContent = message || backupExportHistoryFeedback || (locked
        ? '导出记录不可读取或账号不可用；不会覆盖未知内容。'
        : backupExportHistoryEntries.length
          ? `筛选命中 ${filtered.length}/${backupExportHistoryEntries.length} 条本机下载发起记录；只含时间和数量。${filtered.length ? '' : '请调整筛选或清除筛选查看记录。'}清除记录会移除全部条目，包括筛选隐藏项。`
          : `本机尚无下载发起记录；最多留存 ${REPORT_TEMPLATE_BACKUP_EXPORT_HISTORY_LIMIT} 条，只含时间和数量。`);
    }

    function readBackupExportHistory(message = '') {
      backupExportHistoryEntries = [];
      backupExportHistorySnapshot = undefined;
      backupExportHistoryWriteBlocked = false;
      backupExportHistoryClearPending = false;
      backupExportHistoryFeedback = '';
      try {
        if (!backupExportHistoryKey) throw new Error();
        const stored = globalThis.localStorage.getItem(backupExportHistoryKey);
        if (stored !== null) {
          if (typeof stored !== 'string' || utf8ByteLength(stored) > REPORT_TEMPLATE_BACKUP_EXPORT_HISTORY_SIZE) throw new Error();
          const data = JSON.parse(stored);
          if (!data || Object.keys(data).sort().join(',') !== 'entries,schema' ||
              data.schema !== REPORT_TEMPLATE_BACKUP_EXPORT_HISTORY_SCHEMA || !validBackupExportHistory(data.entries)) throw new Error();
          backupExportHistoryEntries = data.entries;
        }
        backupExportHistorySnapshot = stored;
      } catch {
        backupExportHistorySnapshot = undefined;
        backupExportHistoryWriteBlocked = true;
        backupExportHistoryFeedback = '导出记录损坏或不可读取；为保护原数据，已禁用覆盖。';
      }
      renderBackupExportHistory(message);
    }

    function recordBackupExport(templateCount) {
      if (!current() || !backupExportHistoryKey || backupExportHistorySnapshot === undefined || backupExportHistoryWriteBlocked) {
        renderBackupExportHistory('下载已发起，但本机记录不可写；不会重复触发下载。');
        return false;
      }
      try {
        if (globalThis.localStorage.getItem(backupExportHistoryKey) !== backupExportHistorySnapshot) {
          readBackupExportHistory('其他标签页已更新导出记录；已重新读取且本次下载不会重复发起。');
          return false;
        }
        const next = [{ exported_at_utc: new Date().toISOString(), template_count: templateCount },
          ...backupExportHistoryEntries].slice(0, REPORT_TEMPLATE_BACKUP_EXPORT_HISTORY_LIMIT);
        const serialized = JSON.stringify({ schema: REPORT_TEMPLATE_BACKUP_EXPORT_HISTORY_SCHEMA, entries: next });
        if (!validBackupExportHistory(next) || utf8ByteLength(serialized) > REPORT_TEMPLATE_BACKUP_EXPORT_HISTORY_SIZE) throw new Error();
        globalThis.localStorage.setItem(backupExportHistoryKey, serialized);
        backupExportHistoryEntries = next;
        backupExportHistorySnapshot = serialized;
        backupExportHistoryFeedback = '已记录“下载已发起”；是否保存到磁盘由浏览器决定。';
        renderBackupExportHistory();
        return true;
      } catch {
        backupExportHistoryFeedback = '下载已发起，但本机记录写入失败；不会重复触发下载。';
        renderBackupExportHistory();
        return false;
      }
    }

    function uniqueBackupCopyName(name, existingNames) {
      const taken = new Set(existingNames.map(value => value.toLocaleLowerCase()));
      for (let index = 1; index <= REPORT_TEMPLATE_LIBRARY_LIMIT; index++) {
        const suffix = index === 1 ? '（导入副本）' : `（导入副本 ${index}）`;
        const candidate = safeReportTemplateName(`${name.slice(0, Math.max(1, 40 - suffix.length))}${suffix}`);
        if (candidate && !taken.has(candidate.toLocaleLowerCase())) return candidate;
      }
      return '';
    }

    function backupConflictChoiceSignature() {
      return JSON.stringify([...backupConflictChoices.entries()].sort(([left], [right]) => left.localeCompare(right)));
    }

    function unchangedLibrary() {
      const fresh = readReportTemplateLibrary(key);
      if (fresh && JSON.stringify(fresh) === JSON.stringify({ entries, moves })) return true;
      load(fresh, '', '本机模板库已更改，操作已取消。请核对最新列表后重试。');
      return false;
    }

    function resetBackupPreview() {
      backupPreviewData = null;
      backupDiff.replaceChildren();
      backupApply.disabled = true;
    }

    function parseTemplateBackup(raw) {
      if (typeof raw !== 'string' || raw.length > REPORT_TEMPLATE_BACKUP_SIZE) return null;
      try {
        const data = JSON.parse(raw);
        if (!data || Object.keys(data).length !== 3 || data.schema !== REPORT_TEMPLATE_BACKUP_SCHEMA || data.version !== 1 || !Array.isArray(data.entries)) return null;
        const internal = parseReportTemplateLibrary(JSON.stringify({ schema: REPORT_TEMPLATE_LIBRARY_SCHEMA, entries: data.entries }));
        return internal?.entries || null;
      } catch { return null; }
    }

    function backupResult(incoming, mode) {
      if (mode === 'replace') return { next: incoming.map(entry => ({ ...entry })), decisions: incoming.map(entry => ({
        incoming: entry, action: '整库替换', resolvedName: entry.name,
      })) };
      if (!['merge-keep', 'merge-replace', 'merge-select'].includes(mode)) return null;
      const next = [...entries];
      const decisions = [];
      for (const entry of incoming) {
        const index = next.findIndex(item => item.name.toLocaleLowerCase() === entry.name.toLocaleLowerCase());
        if (index < 0) {
          next.push({ ...entry });
          decisions.push({ incoming: entry, action: '新增', resolvedName: entry.name });
          continue;
        }
        const choice = mode === 'merge-select' ? backupConflictChoices.get(entry.name.toLocaleLowerCase()) || 'keep'
          : mode === 'merge-replace' ? 'replace' : 'keep';
        const before = next[index];
        if (choice === 'replace') {
          next[index] = { ...entry };
          decisions.push({ incoming: entry, before, choice, action: '以备份替换同名项', resolvedName: entry.name });
        } else if (choice === 'copy') {
          const resolvedName = uniqueBackupCopyName(entry.name, next.map(item => item.name));
          if (!resolvedName) return null;
          next.push({ ...entry, name: resolvedName });
          decisions.push({ incoming: entry, before, choice, action: '另存为导入副本', resolvedName });
        } else if (choice === 'keep') {
          decisions.push({ incoming: entry, before, choice, action: '保留本机同名项', resolvedName: entry.name });
        } else return null;
      }
      return { next, decisions };
    }

    function showBackupPreview(incoming, next, mode, decisions) {
      const lines = [];
      for (const decision of decisions) {
        const entry = decision.incoming;
        const label = REPORT_TEMPLATES.get(entry.template).label;
        lines.push(`${entry.name} · ${label}${entry.favorite ? ' · 已星标' : ''}${entry.group ? ` · ${entry.group}` : ''} · ${decision.action}` +
          (decision.resolvedName !== entry.name ? ` → ${decision.resolvedName}` : ''));
      }
      if (mode === 'replace') {
        for (const entry of entries) {
          if (!incoming.some(item => item.name.toLocaleLowerCase() === entry.name.toLocaleLowerCase())) {
            lines.push(`${entry.name} · ${REPORT_TEMPLATES.get(entry.template).label} · 将从本机库移除`);
          }
        }
      }
      const heading = create('strong');
      heading.textContent = `备份 ${incoming.length} 项 · 本机 ${entries.length} 项 · 恢复后 ${next.length} 项 · 方式 ${mode === 'replace' ? '整库替换' : mode === 'merge-replace' ? '合并并替换同名项' : mode === 'merge-select' ? '逐项解决冲突' : '合并并保留同名项'}`;
      backupDiff.replaceChildren(heading, ...lines.map(text => {
        const line = create('span');
        line.textContent = text;
        return line;
      }));
      if (mode === 'merge-select') {
        for (const decision of decisions.filter(item => item.before)) {
          const label = create('label');
          label.textContent = `“${decision.incoming.name}”冲突取舍`;
          const choice = create('select');
          choice.className = 'input';
          choice.dataset.sourceCardRead = 'share-template-backup-conflict-choice';
          choice.setAttribute('aria-label', `模板“${decision.incoming.name}”的逐项冲突取舍`);
          for (const [value, text] of [['keep', '保留本机版本'], ['replace', '采用备份版本'], ['copy', '另存为导入副本']]) {
            choice.appendChild(option(value, text));
          }
          choice.value = backupConflictChoices.get(decision.incoming.name.toLocaleLowerCase()) || 'keep';
          choice.addEventListener('change', () => {
            if (!current() || !choice.isConnected || !['keep', 'replace', 'copy'].includes(choice.value)) return;
            backupConflictChoices.set(decision.incoming.name.toLocaleLowerCase(), choice.value);
            backupPreview.click();
            backupDiff.querySelectorAll('[data-source-card-read="share-template-backup-conflict-choice"]')
              .find(input => input.getAttribute('aria-label') === `模板“${decision.incoming.name}”的逐项冲突取舍`)?.focus();
          });
          label.appendChild(choice);
          backupDiff.appendChild(label);
        }
      }
    }

    function existingGroup(group) {
      return entries?.find(entry => entry.group?.toLowerCase() === group.toLowerCase())?.group || group;
    }

    function targetGroup(input = groupName) {
      return existingGroup(safeReportTemplateName(input.value));
    }

    function withGroup(entry, group) {
      const updated = { name: entry.name, template: entry.template, favorite: true };
      if (group) updated.group = group;
      return updated;
    }

    function moveEntries(changed, group) {
      return entries.map(entry => changed.includes(entry) ? withGroup(entry, group) : entry);
    }

    function prepareUndo(record) {
      if (!unchangedLibrary()) return null;
      const next = [...entries];
      let count = 0;
      const details = record.items.map(item => {
        const index = entries.findIndex(entry => entry.name === item.name);
        const entry = entries[index];
        const title = `“${item.name}”`;
        if (!entry) return `${title}已删除或改名，跳过。`;
        if (!entry.favorite) return `${title}已取消星标，跳过。`;
        if (entry.template !== item.template) return `${title}模板类型已变，跳过。`;
        if ((entry.group || '') !== record.to) return `${title}分组已变，跳过。`;
        if (moves[index] !== record.id) return `${title}已更新、被替换或再次移动，跳过。`;
        const group = existingGroup(item.from);
        next[index] = withGroup(entry, group);
        count++;
        return `${title}从${historyGroup(record.to)}恢复到${historyGroup(group)}。`;
      });
      return { next, count, details: details.join('\n') };
    }

    const destination = group => group ? `移入“${group}”` : '移回未分组';

    function move(entry, group) {
      if (!entry.favorite || group === (entry.group || '')) return;
      const next = moveEntries([entry], group);
      const message = `已将“${entry.name}”${destination(group)}。`;
      if (write(next, entry.name, message, name.value)) {
        (selected() ? groupName : list.disabled ? groupFilter : list).focus();
      }
    }

    function resetBulkPreview() {
      pendingMove = undefined;
      bulkPreview.textContent = '';
      bulkConfirm.hidden = bulkConfirm.disabled = bulkCancel.hidden = bulkCancel.disabled = true;
    }

    function setBulkChecked(checked) {
      for (const pick of bulkPicks.values()) pick.checked = checked;
      status.textContent = sync();
      (checked ? bulkClear : bulkAll).focus();
    }

    function bulkSelection() {
      return visible.filter(entry => entry.favorite && bulkPicks.get(entry)?.checked);
    }

    function syncBulk(locked) {
      resetBulkPreview();
      for (const pick of bulkPicks.values()) {
        pick.disabled = locked;
        if (locked) pick.checked = false;
      }
      const picked = bulkSelection();
      bulkCount.textContent = bulkPicks.size ? `已勾选 ${picked.length}/${bulkPicks.size} 项收藏` : '当前没有可勾选的收藏。';
      bulkAll.disabled = locked || picked.length === bulkPicks.size;
      bulkClear.disabled = locked || !picked.length;
      bulkGroup.disabled = locked || !bulkPicks.size;
      if (bulkGroup.disabled) bulkGroup.value = '';
      const group = targetGroup(bulkGroup);
      bulkAssign.disabled = locked || !group || !picked.some(entry => entry.group !== group);
      bulkUngroup.disabled = locked || !picked.some(entry => entry.group);
      return bulkGroup.value && !group;
    }

    function previewBulk(group) {
      const picked = bulkSelection();
      const changed = picked.filter(entry => (entry.group || '') !== group);
      if (!changed.length) return;
      const oldGroups = new Set(changed.map(entry => entry.group).filter(Boolean));
      const empty = [...oldGroups].filter(name => !entries.some(entry => entry.group === name && !changed.includes(entry)));
      const details = changed.map(entry => `“${entry.name}”（${entry.group || '未分组'}）`).join('、');
      const skipped = picked.length - changed.length;
      bulkPreview.textContent = `将 ${changed.length} 项收藏${destination(group)}，保留星标。${details}。` +
        (skipped ? `跳过 ${skipped} 项已在目标分组的收藏。` : '') +
        (empty.length ? `“${empty.join('”、“')}”将成为空组并消失。` : '');
      pendingMove = { group, picked, changed };
      status.textContent = '';
      bulkConfirm.hidden = bulkConfirm.disabled = bulkCancel.hidden = bulkCancel.disabled = false;
      bulkConfirm.focus();
    }

    function confirmBulk() {
      if (!pendingMove) return;
      const { group, picked, changed } = pendingMove;
      const checked = bulkSelection();
      const matches = matchingEntries();
      if ((group && group !== targetGroup(bulkGroup)) || checked.length !== picked.length ||
          picked.some((entry, index) => checked[index] !== entry || !matches.includes(entry))) {
        render(list.value, '勾选项、筛选或分组已变化，请重新预览。', name.value, groupName.value);
        bulkSummary.focus();
        return;
      }
      resetBulkPreview();
      const message = `已将 ${changed.length} 项收藏${destination(group)}。`;
      const moveId = newMoveId();
      if (write(moveEntries(changed, group), list.value, message, name.value, moveId)) {
        if (!history.record(moveId, group, changed, picked.length - changed.length)) status.textContent += '本次移动成功，但历史未保存，请检查本机存储。';
        else if (!moveId) status.textContent += '浏览器无法生成移动标识，本次移动不可撤销。';
        (bulkAll.disabled ? groupFilter : bulkAll).focus();
      } else (group ? bulkAssign : bulkUngroup).focus();
    }

    function resetDeletion() {
      if (removing) status.textContent = '';
      removing = undefined;
      remove.textContent = '删除所选模板';
      cancel.hidden = true;
    }

    function sync() {
      resetDeletion();
      history.reset();
      if (backupPreviewData && (backupPreviewData.raw !== backupInput.value || backupPreviewData.mode !== backupMode.value ||
          backupPreviewData.snapshot !== JSON.stringify({ entries, moves }) ||
          backupPreviewData.choiceSignature !== backupConflictChoiceSignature())) {
        resetBackupPreview();
        backupStatus.textContent = '备份内容、逐项取舍方式或本机模板已变化，旧预览已失效。';
      }
      const title = safeReportTemplateName(name.value);
      const duplicate = existing(title);
      const hiddenDuplicate = Boolean(duplicate && !visible.includes(duplicate));
      const locked = library.disabled || !entries;
      const invalidBulkGroup = syncBulk(locked);
      const entry = selected();
      name.disabled = search.disabled = favorites.disabled = groupFilter.disabled = templateFilter.disabled = locked;
      clearSearch.disabled = locked || !search.value;
      clearFilters.disabled = locked || !search.value && !favoritesOnly && !groupFilter.value && templateFilter.value === 'all';
      favorites.setAttribute('aria-pressed', String(favoritesOnly));
      favorites.textContent = favoritesOnly ? '★ 仅看收藏' : '☆ 仅看收藏';
      list.disabled = locked || !visible.length;
      share.disabled = remove.disabled = favorite.disabled = locked || !entry;
      backupExport.disabled = locked;
      backupInput.disabled = backupMode.disabled = locked;
      backupPreview.disabled = locked || !backupInput.value.trim();
      backupApply.disabled = locked || !backupPreviewData || !backupPreviewData.fits || !backupPreviewData.changed;
      const presetStorageLocked = locked || !backupConflictPresetKey || backupConflictPresetSnapshot === undefined || backupConflictPresetWriteBlocked;
      const selectedConflictPreset = backupConflictPresetEntries.find(item => item.name === backupConflictPresetPicker.value);
      backupConflictPresetPicker.disabled = presetStorageLocked || !backupConflictPresetEntries.length;
      backupConflictPresetName.disabled = presetStorageLocked;
      backupConflictPresetSave.disabled = presetStorageLocked || backupMode.value !== 'merge-select' || !backupConflictChoices.size ||
        !safeReportTemplateName(backupConflictPresetName.value) || backupConflictPresetEntries.length >= REPORT_TEMPLATE_BACKUP_CONFLICT_PRESETS_LIMIT;
      backupConflictPresetApply.disabled = presetStorageLocked || !selectedConflictPreset || backupMode.value !== 'merge-select' || !backupInput.value.trim();
      backupConflictPresetDelete.disabled = presetStorageLocked || !selectedConflictPreset;
      backupConflictPresetDelete.textContent = pendingBackupConflictPresetDelete === selectedConflictPreset?.name ? '再次确认删除模板' : '删除所选模板';
      favorite.setAttribute('aria-pressed', String(Boolean(entry?.favorite)));
      favorite.textContent = entry?.favorite ? '★ 取消星标收藏' : '☆ 星标收藏';
      const group = targetGroup();
      groupName.disabled = locked || !entry?.favorite;
      assign.disabled = groupName.disabled || !group || entry.group === group;
      ungroup.disabled = groupName.disabled || !entry.group;
      use.disabled = share.disabled || !canApply;
      saveCurrent.disabled = locked || !title || hiddenDuplicate;
      saveCurrent.textContent = duplicate ? '用当前模板更新同名模板' : '保存当前模板';
      saveImport.disabled = saveCurrent.disabled || !hasPreview;
      saveImport.textContent = duplicate ? '用预览模板更新同名模板' : '按上方名称保存预览模板';
      if ((groupName.value && !group) || invalidBulkGroup) return '请输入 1–40 字的组名，不能包含控制字符。';
      if (name.value && !title) return '请输入 1–40 字的名称，不能包含控制字符。';
      if (hiddenDuplicate) return '同名模板已被隐藏，请调整筛选条件再更新。';
      return '';
    }

    function option(value, label) {
      const item = create('option');
      item.value = value;
      item.textContent = label;
      return item;
    }

    function load(next, selection, message, draft = selection) {
      resetBackupPreview();
      entries = next?.entries;
      moves = next?.moves;
      const activeGroup = groupFilter.value || '';
      const groups = new Map((entries || []).filter(entry => entry.group).map(entry => [groupKey(entry.group), entry.group]));
      groupFilter.replaceChildren(option('', '不限分组'), option('ungrouped', '未分组收藏'));
      suggestions.replaceChildren();
      for (const [value, group] of groups) {
        groupFilter.appendChild(option(value, `分组 · ${group}`));
        suggestions.appendChild(option(group, group));
      }
      if (activeGroup && activeGroup !== 'ungrouped' && !groups.has(activeGroup)) {
        groupFilter.value = '';
        presets.reset();
        render('', `${message}原分组已为空，已解除分组筛选。`, draft === selection ? '' : draft);
      } else {
        groupFilter.value = activeGroup;
        render(selection, message, draft);
      }
      presets.refresh();
    }

    function matchingEntries() {
      const query = search.value.normalize('NFC').trim().toLowerCase();
      return (entries || []).filter(entry => (!favoritesOnly || entry.favorite) &&
        (!groupFilter.value || groupKey(entry.group) === groupFilter.value) &&
        (templateFilter.value === 'all' || entry.template === templateFilter.value) &&
        (entry.name.toLowerCase().includes(query) || entry.template.includes(query) || REPORT_TEMPLATES.get(entry.template).label.includes(query)));
    }

    function render(selection, message, draft, groupDraft) {
      visible = matchingEntries();
      legend.textContent = `本机模板库 · ${entries?.length || 0}/${REPORT_TEMPLATE_LIBRARY_LIMIT}`;
      if (!entries?.length) results.textContent = entries ? '模板库为空，请先保存模板。' : '';
      else if (visible.length) results.textContent = `显示 ${visible.length}/${entries.length} 项`;
      else results.textContent = favoritesOnly && !search.value.trim() && !groupFilter.value ? '暂无星标收藏，请关闭“仅看收藏”后选择模板加星。' : '没有匹配的模板，请调整筛选条件。';
      list.replaceChildren(option('', visible.length ? '请选择' : entries?.length ? '无匹配模板' : '暂无模板'));
      bulkChoices.replaceChildren();
      bulkPicks.clear();
      bulkGroup.value = '';
      for (const entry of visible) {
        const label = `${entry.favorite ? '★ ' : ''}${entry.name} · ${REPORT_TEMPLATES.get(entry.template).label}`;
        list.appendChild(option(entry.name, entry.group ? `${label} · ${entry.group}` : label));
        if (!entry.favorite) continue;
        const row = create('label');
        row.textContent = `${label} · ${entry.group || '未分组'}`;
        const pick = create('input');
        pick.type = 'checkbox';
        pick.autocomplete = 'off';
        pick.dataset.sourceCardRead = 'share-template-bulk-pick';
        pick.value = entry.name;
        pick.checked = false;
        pick.addEventListener('change', () => {
          if (current() && pick.isConnected && !pick.disabled) status.textContent = sync();
        });
        row.prepend(pick);
        bulkChoices.appendChild(row);
        bulkPicks.set(entry, pick);
      }
      list.value = visible.some(entry => entry.name === selection) ? selection : '';
      name.value = draft === selection ? list.value : draft;
      const entry = selected();
      groupName.value = entry?.favorite ? groupDraft ?? entry.group ?? '' : '';
      const warning = sync();
      status.textContent = entries ? message || warning : '本机模板库不可用或格式无效，已锁定以保护原数据。仍可直接分享和应用模板。';
    }

    function write(next, selection, message, draft, moveId = null) {
      const nextMoves = next.map(entry => {
        const index = entries.indexOf(entry);
        return index < 0 ? moveId : moves[index];
      });
      const data = { schema: REPORT_TEMPLATE_LIBRARY_SCHEMA, entries: next };
      if (nextMoves.some(Boolean)) data.moves = nextMoves;
      const serialized = JSON.stringify(data);
      if (serialized.length > REPORT_TEMPLATE_LIBRARY_SIZE) {
        resetDeletion();
        status.textContent = '本机模板库超出容量限制，原模板未更改。';
        return false;
      }
      try {
        globalThis.localStorage.setItem(key, serialized);
      } catch {
        resetDeletion();
        status.textContent = '无法写入本机模板库。请检查浏览器存储权限与容量，原模板未更改。';
        return false;
      }
      load({ entries: next, moves: nextMoves }, selection, message, draft);
      return true;
    }

    backupExport.addEventListener('click', () => {
      if (!current() || library.disabled || backupExport.disabled || !unchangedLibrary()) return;
      const data = {
        schema: REPORT_TEMPLATE_BACKUP_SCHEMA,
        version: 1,
        entries: entries.map(entry => ({
          name: entry.name, template: entry.template,
          ...(entry.favorite === undefined ? {} : { favorite: entry.favorite }),
          ...(entry.group ? { group: entry.group } : {}),
        })),
      };
      try {
        const started = downloadExport('json', data, 'subhub-template-library-backup');
        if (!started) {
          backupStatus.textContent = '当前浏览器不支持下载；没有发起模板库导出。';
          return;
        }
        const recorded = recordBackupExport(entries.length);
        backupStatus.textContent = `已发起 ${entries.length} 个模板设置的下载；文件不含账号、报告或移动历史。` +
          (recorded ? '本机留存了下载发起记录。' : '本机记录未更新；不会重复触发下载。');
      } catch {
        backupStatus.textContent = '模板库备份下载失败，请检查浏览器下载权限后重试。';
      }
    });
    backupInput.addEventListener('input', () => {
      resetBackupPreview();
      backupConflictChoices.clear();
      backupStatus.textContent = backupInput.value ? '备份内容已变化，请重新验证并预览。' : '';
      sync();
    });
    backupMode.addEventListener('change', () => {
      resetBackupPreview();
      backupConflictChoices.clear();
      backupStatus.textContent = '取舍方式已变化，请重新预览。';
      sync();
    });
    backupPreview.addEventListener('click', () => {
      if (!current() || library.disabled || backupPreview.disabled || !unchangedLibrary()) return;
      const incoming = parseTemplateBackup(backupInput.value.trim());
      resetBackupPreview();
      if (!incoming) {
        backupStatus.textContent = backupInput.value.length > REPORT_TEMPLATE_BACKUP_SIZE
          ? '备份超过 8 KiB，或包含过多/无效数据；本机模板库未更改。'
          : '备份版本、结构或模板字段无效；本机模板库未更改。';
        return;
      }
      const mode = backupMode.value;
      const result = backupResult(incoming, mode);
      if (!result || result.next.length > REPORT_TEMPLATE_LIBRARY_LIMIT) {
        backupStatus.textContent = `恢复后会超过 ${REPORT_TEMPLATE_LIBRARY_LIMIT} 项上限，请调整取舍或先整理本机模板。`;
        return;
      }
      const { next, decisions } = result;
      const fits = JSON.stringify({ schema: REPORT_TEMPLATE_LIBRARY_SCHEMA, entries: next }).length <= REPORT_TEMPLATE_LIBRARY_SIZE;
      const changed = JSON.stringify(next) !== JSON.stringify(entries);
      backupPreviewData = {
        raw: backupInput.value, mode, snapshot: JSON.stringify({ entries, moves }), choiceSignature: backupConflictChoiceSignature(),
        incoming, next, decisions, fits, changed,
      };
      showBackupPreview(incoming, next, mode, decisions);
      backupApply.disabled = !fits || !changed;
      backupStatus.textContent = !fits
        ? '合并后超过本机模板库容量；调整逐项取舍后重新预览。'
        : !changed ? '所选取舍不会更改模板库；请调整逐项取舍或选择其它备份。'
          : '请逐项核对恢复差异；确认前不会写入本机模板库。';
      sync();
      backupApply.focus();
    });
    backupApply.addEventListener('click', () => {
      const preview = backupPreviewData;
      if (!current() || library.disabled || backupApply.disabled || !preview) return;
      if (preview.raw !== backupInput.value || preview.mode !== backupMode.value ||
          preview.snapshot !== JSON.stringify({ entries, moves }) || preview.choiceSignature !== backupConflictChoiceSignature() || !unchangedLibrary()) {
        resetBackupPreview();
        backupStatus.textContent = '备份、逐项取舍方式或本机模板库已变化；恢复已取消，请重新预览。';
        return;
      }
      history.reset();
      resetDeletion();
      resetBulkPreview();
      if (write(preview.next, list.value, `已恢复 ${preview.incoming.length} 项模板设置。`, name.value)) {
        backupInput.value = '';
        backupConflictChoices.clear();
        backupStatus.textContent = `已恢复 ${preview.incoming.length} 项模板设置；报告、账号和移动历史未导入。`;
        backupInput.focus();
      }
    });
    backupConflictPresetName.addEventListener('input', () => {
      pendingBackupConflictPresetDelete = '';
      sync();
    });
    backupConflictPresetPicker.addEventListener('change', () => {
      pendingBackupConflictPresetDelete = '';
      const selectedPreset = backupConflictPresetEntries.find(item => item.name === backupConflictPresetPicker.value);
      backupConflictPresetName.value = selectedPreset?.name || '';
      backupConflictPresetStatus.textContent = selectedPreset
        ? `${selectedPreset.choices.length} 项已保存取舍；应用前会只匹配当前备份中的同名冲突。`
        : '请选择本机取舍模板，或保存当前预览中的逐项选择。';
      sync();
    });
    backupConflictPresetSave.addEventListener('click', () => {
      const presetName = safeReportTemplateName(backupConflictPresetName.value);
      if (!current() || backupConflictPresetSave.disabled || !presetName || !unchangedLibrary()) return;
      if (backupMode.value !== 'merge-select') {
        backupConflictPresetStatus.textContent = '请先选择“逐项解决同名冲突”，再保存取舍模板。';
        backupMode.focus();
        return;
      }
      if (backupConflictPresetEntries.some(item => item.name.toLocaleLowerCase() === presetName.toLocaleLowerCase())) {
        backupConflictPresetStatus.textContent = '该模板名已存在；请使用新名称，原取舍模板未覆盖。';
        backupConflictPresetName.focus();
        return;
      }
      const incoming = parseTemplateBackup(backupInput.value.trim());
      const choices = incoming?.filter(item => entries.some(existingItem =>
        existingItem.name.toLocaleLowerCase() === item.name.toLocaleLowerCase()))
        .filter(item => backupConflictChoices.has(item.name.toLocaleLowerCase()))
        .map(item => ({ template_name: item.name, choice: backupConflictChoices.get(item.name.toLocaleLowerCase()) })) || [];
      if (!choices.length) {
        backupConflictPresetStatus.textContent = '当前备份没有已选择的同名冲突；先预览并设置至少一项取舍。';
        return;
      }
      const next = [...backupConflictPresetEntries, { name: presetName, choices }];
      if (writeBackupConflictPresets(next, presetName, `已在当前账号本机保存“${presetName}”取舍模板；备份文件未更改。`)) {
        backupConflictPresetName.value = presetName;
        sync();
      }
    });
    backupConflictPresetApply.addEventListener('click', () => {
      if (!current() || backupConflictPresetApply.disabled || !unchangedLibrary()) return;
      if (globalThis.localStorage.getItem(backupConflictPresetKey) !== backupConflictPresetSnapshot) {
        readBackupConflictPresets('其他标签页已更改取舍模板；已重新读取，请再次选择应用。');
        return;
      }
      if (backupMode.value !== 'merge-select') {
        backupConflictPresetStatus.textContent = '请先选择“逐项解决同名冲突”，再应用取舍模板。';
        backupMode.focus();
        return;
      }
      const preset = backupConflictPresetEntries.find(item => item.name === backupConflictPresetPicker.value);
      const incoming = parseTemplateBackup(backupInput.value.trim());
      if (!preset || !incoming) {
        backupConflictPresetStatus.textContent = !preset
          ? '请选择有效的本机取舍模板；当前取舍未改变。'
          : '备份版本、结构或模板字段无效；当前取舍未改变。';
        return;
      }
      const availableConflicts = new Set(incoming.filter(item => entries.some(existingItem =>
        existingItem.name.toLocaleLowerCase() === item.name.toLocaleLowerCase())).map(item => item.name.toLocaleLowerCase()));
      backupConflictChoices = new Map(preset.choices.filter(item => availableConflicts.has(item.template_name.toLocaleLowerCase()))
        .map(item => [item.template_name.toLocaleLowerCase(), item.choice]));
      resetBackupPreview();
      backupPreview.click();
      backupConflictPresetStatus.textContent = `已应用“${preset.name}”：匹配 ${backupConflictChoices.size}/${preset.choices.length} 项当前冲突；其余冲突默认保留本机。请核对预览后确认恢复。`;
    });
    backupConflictPresetDelete.addEventListener('click', () => {
      if (!current() || backupConflictPresetDelete.disabled) return;
      const preset = backupConflictPresetEntries.find(item => item.name === backupConflictPresetPicker.value);
      if (!preset || backupConflictPresetSnapshot === undefined) return;
      if (pendingBackupConflictPresetDelete !== preset.name) {
        pendingBackupConflictPresetDelete = preset.name;
        renderBackupConflictPresets(`再次确认删除本机取舍模板“${preset.name}”；不会更改模板库或备份文件。`);
        backupConflictPresetDelete.focus();
        return;
      }
      if (writeBackupConflictPresets(backupConflictPresetEntries.filter(item => item !== preset), '',
        `已删除本机取舍模板“${preset.name}”；备份和模板库未更改。`)) {
        backupConflictPresetName.value = '';
        sync();
      }
    });
    backupConflictPresets.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || !pendingBackupConflictPresetDelete) return;
      event.preventDefault();
      event.stopPropagation();
      pendingBackupConflictPresetDelete = '';
      renderBackupConflictPresets('已取消删除本机取舍模板。');
      backupConflictPresetDelete.focus();
    });
    backupExportHistoryCount.addEventListener('change', () => {
      if (!['all', '1-3', '4-8', '9+'].includes(backupExportHistoryCount.value)) return;
      backupExportHistoryCountFilter = backupExportHistoryCount.value;
      renderBackupExportHistory();
    });
    backupExportHistoryWindow.addEventListener('change', () => {
      if (!['all', '7', '30', '90'].includes(backupExportHistoryWindow.value)) return;
      backupExportHistoryWindowFilter = backupExportHistoryWindow.value;
      renderBackupExportHistory();
    });
    backupExportHistoryReset.addEventListener('click', () => {
      if (!current() || backupExportHistoryReset.disabled) return;
      backupExportHistoryCountFilter = backupExportHistoryWindowFilter = 'all';
      renderBackupExportHistory('已清除本机模板导出记录筛选；留存记录未更改。');
      backupExportHistoryCount.focus();
    });
    backupExportHistoryRefresh.addEventListener('click', () => {
      if (!current() || backupExportHistoryRefresh.disabled) return;
      readBackupExportHistory('已重新读取本机模板下载发起记录。');
    });
    backupExportHistoryClear.addEventListener('click', () => {
      if (!current() || backupExportHistoryClear.disabled || backupExportHistorySnapshot === undefined ||
          backupExportHistoryWriteBlocked) return;
      if (!backupExportHistoryClearPending) {
        backupExportHistoryClearPending = true;
        backupExportHistoryFeedback = '将清除全部本机下载发起记录，包括筛选隐藏项；再次确认清除前不会写入。';
        renderBackupExportHistory();
        backupExportHistoryClear.focus();
        return;
      }
      try {
        if (globalThis.localStorage.getItem(backupExportHistoryKey) !== backupExportHistorySnapshot) {
          readBackupExportHistory('其他标签页已更新下载记录；已重新读取，清除已取消。');
          return;
        }
        const serialized = JSON.stringify({ schema: REPORT_TEMPLATE_BACKUP_EXPORT_HISTORY_SCHEMA, entries: [] });
        globalThis.localStorage.setItem(backupExportHistoryKey, serialized);
        backupExportHistoryEntries = [];
        backupExportHistorySnapshot = serialized;
        backupExportHistoryClearPending = false;
        backupExportHistoryFeedback = '已清除本机下载发起记录；已下载的文件不会删除。';
        renderBackupExportHistory();
      } catch {
        backupExportHistoryFeedback = '下载记录清除失败；原本机记录保留。';
        renderBackupExportHistory();
      }
    });

    function save(template) {
      const title = safeReportTemplateName(name.value);
      if (!entries || library.disabled || !title || !REPORT_TEMPLATES.has(template)) return;
      const duplicate = existing(title);
      if (duplicate && !visible.includes(duplicate)) return;
      if (!duplicate && entries.length >= REPORT_TEMPLATE_LIBRARY_LIMIT) {
        status.textContent = `最多保存 ${REPORT_TEMPLATE_LIBRARY_LIMIT} 项，请先删除一项。`;
        return;
      }
      const updated = { ...duplicate, name: title, template };
      const next = duplicate ? entries.map(entry => entry === duplicate ? updated : entry) : [...entries, updated];
      const message = `已${duplicate ? '更新' : '收藏'}“${title}” · ${REPORT_TEMPLATES.get(template).label}。`;
      write(next, title, duplicate ? message : `${message}新模板未加星，可选择后点“星标收藏”。`);
    }

    const filter = () => {
      presets.reset();
      render(selected()?.name || '', '', name.value, groupName.value);
    };
    clearFilters.addEventListener('click', () => {
      if (!current() || library.disabled || clearFilters.disabled) return;
      search.value = '';
      favoritesOnly = false;
      groupFilter.value = '';
      templateFilter.value = 'all';
      filter();
      search.focus();
    });
    search.addEventListener('input', filter);
    clearSearch.addEventListener('click', () => {
      search.value = '';
      filter();
      search.focus();
    });
    favorites.addEventListener('click', () => {
      favoritesOnly = !favoritesOnly;
      if (!favoritesOnly) groupFilter.value = '';
      filter();
    });
    groupFilter.addEventListener('change', () => {
      if (groupFilter.value) favoritesOnly = true;
      filter();
    });
    templateFilter.addEventListener('change', filter);
    list.addEventListener('change', () => {
      list.value = name.value = selected()?.name || '';
      groupName.value = selected()?.group || '';
      status.textContent = '';
      sync();
    });
    name.addEventListener('input', () => { status.textContent = sync(); });
    groupName.addEventListener('input', () => { status.textContent = sync(); });
    bulkGroup.addEventListener('input', () => { status.textContent = sync(); });
    bulk.addEventListener('toggle', () => {
      if (!bulk.open) resetBulkPreview();
    });
    library.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.target === search && event.key === 'Enter') {
        event.preventDefault();
        if (!list.disabled) list.focus();
        return;
      }
      if (event.key !== 'Escape') return;
      const revertGroup = event.target === groupName && groupName.value !== (selected()?.group || '');
      const clearBulkGroup = event.target === bulkGroup && bulkGroup.value;
      if (!pendingMove && !removing && !revertGroup && !clearBulkGroup && (event.target !== search || !search.value)) return;
      event.preventDefault();
      event.stopPropagation();
      if (pendingMove) bulkCancel.click();
      else if (removing) cancel.click();
      else if (clearBulkGroup) {
        bulkGroup.value = '';
        status.textContent = sync();
      } else if (revertGroup) {
        groupName.value = selected()?.group || '';
        status.textContent = sync();
      } else clearSearch.click();
    });
    readBackupConflictPresets();
    readBackupExportHistory();
    load(readReportTemplateLibrary(key), '', '名称仅保留在当前账号的浏览器中，不随分享码发送。');
    return {
      library,
      refresh(locked, matched, preview) {
        library.disabled = locked;
        canApply = matched;
        hasPreview = Boolean(preview);
        presets.refresh();
        history.refresh();
        sync();
      },
    };
  }

  function comparisonReportCsv(report) {
    const columns = comparisonColumns(report.template);
    const header = columns.map(([name]) => name).join(',');
    const rows = report.groups.map(row => columns.map(([, value]) => csvCell(value(row, report))).join(','));
    return `\ufeff${header}\r\n${rows.join('\r\n')}\r\n`;
  }

  function reportShareRegistry(layout, current, candidate, loadCode) {
    const key = safeId(layout.user) ? `${REPORT_SHARE_REGISTRY_SCHEMA}.${layout.userKey}` : '';
    const filterViewKey = key ? `${key}.filter-views.v1` : '';
    const filterViewSchema = 'subhub.report-share-registry-filter-views.v1';
    const filterViewShareSchema = 'subhub.report-share-filter-view.v1';
    const filterViewShareLimit = 4096;
    const filterViewBundleSchema = 'subhub.report-share-filter-view-bundle.v1';
    const filterViewBundleLimit = 16384;
    const filterViewLimit = 8;
    const filterViewSize = 8192;
    const activityKey = key ? `${REPORT_SHARE_REGISTRY_SCHEMA}.events.${layout.userKey}` : '';
    const activitySchema = 'subhub.report-share-event-history.v1';
    const activityLimit = 30;
    const activitySize = 8192;
    const activityActions = new Map([
      ['collect', '收录'], ['rename', '重命名'], ['copy', '复制'], ['preview', '重新预览'],
      ['deactivate', '本机停用'], ['activate', '本机恢复'], ['group', '分组整理'], ['delete', '本机删除'],
    ]);
    const panel = create('details');
    panel.className = 'source-card-share-registry';
    const summary = create('summary');
    summary.textContent = '本机分享码管理';
    const help = create('p');
    help.textContent = '仅在本机管理最多 12 个报告模板码，可重命名、复制、重新预览或本机停用。停用/删除只影响本机列表，不会撤回接收方已经取得的副本；副本仍可使用。模板码没有服务端撤回操作或服务端过期能力。';
    const nameLabel = create('label');
    nameLabel.textContent = '分享码备注（最多 40 字）';
    const name = create('input');
    name.className = 'input';
    name.maxLength = 40;
    name.autocomplete = 'off';
    name.dataset.sourceCardRead = 'share-registry-name';
    nameLabel.appendChild(name);
    const controls = create('div');
    controls.className = 'source-card-share-registry-controls';
    const listLabel = create('label');
    listLabel.textContent = '本机分享码';
    const list = create('select');
    list.className = 'input';
    list.dataset.sourceCardRead = 'share-registry-list';
    listLabel.appendChild(list);
    const filters = create('div');
    filters.className = 'source-card-share-registry-filters';
    const searchLabel = create('label');
    searchLabel.textContent = '搜索备注（空格分词）';
    const search = create('input');
    search.className = 'input';
    search.type = 'search';
    search.value = '';
    search.maxLength = 40;
    search.autocomplete = 'off';
    search.dataset.sourceCardRead = 'share-registry-search';
    searchLabel.appendChild(search);
    function registryFilter(kind, title, options) {
      const label = create('label');
      label.textContent = title;
      const select = create('select');
      select.className = 'input';
      select.dataset.sourceCardRead = `share-registry-${kind}`;
      for (const [value, text] of options) {
        const option = create('option');
        option.value = value;
        option.textContent = text;
        select.appendChild(option);
      }
      label.appendChild(select);
      return [label, select];
    }
    const [sourceFilterLabel, sourceFilter] = registryFilter('source-filter', '来源', [
      ['all', '全部来源'], ['sent', '本机生成'], ['received', '收到的'],
    ]);
    const [stateFilterLabel, stateFilter] = registryFilter('state-filter', '状态', [
      ['all', '全部状态'], ['active', '本机有效'], ['inactive', '本机已停用'],
    ]);
    const [sortFilterLabel, sortFilter] = registryFilter('sort', '排序', [
      ['saved', '收录顺序'], ['newest', '最近收录'], ['name', '备注名称'],
    ]);
    const [templateFilterLabel, templateFilter] = registryFilter('template-filter', '模板类型', [
      ['all', '全部模板'], ...[...REPORT_TEMPLATES].map(([value, definition]) => [value, definition.label]),
    ]);
    const [selectionFilterLabel, selectionFilter] = registryFilter('selection-filter', '批量选择范围', [
      ['all', '全部副本'], ['selected', '仅已选副本'], ['unselected', '仅未选副本'],
    ]);
    const [groupFilterLabel, groupFilter] = registryFilter('group-filter', '本机分组', [
      ['all', '全部分组'], ['', '未分组'],
    ]);
    const [searchModeLabel, searchMode] = registryFilter('search-mode', '搜索词匹配', [
      ['all', '包含所有词'], ['any', '包含任一词'],
    ]);
    searchMode.value = 'all';
    const filterChips = create('div');
    filterChips.className = 'source-card-share-filter-chips';
    filterChips.dataset.sourceCardRead = 'share-registry-filter-chips';
    filterChips.setAttribute('role', 'group');
    filterChips.setAttribute('aria-label', '当前分享码筛选，可逐项移除');
    const filterSummary = create('p');
    filterSummary.dataset.sourceCardRead = 'share-registry-filter-summary';
    filterSummary.setAttribute('role', 'status');
    const filterBreakdown = create('details');
    filterBreakdown.className = 'source-card-share-filter-breakdown';
    const filterBreakdownSummary = create('summary');
    filterBreakdownSummary.textContent = '筛选命中交叉统计';
    const filterBreakdownHelp = create('p');
    filterBreakdownHelp.textContent = '按当前全部筛选条件交叉统计模板、来源和本机状态；未出现的类别显示 0，均为本机仍保留的分享码副本。';
    const filterBreakdownRows = create('ol');
    filterBreakdownRows.dataset.sourceCardRead = 'share-registry-filter-breakdown-rows';
    filterBreakdownRows.setAttribute('aria-label', '筛选结果按模板来源和状态交叉统计');
    filterBreakdown.append(filterBreakdownSummary, filterBreakdownHelp, filterBreakdownRows);
    function dateFilter(kind, title) {
      const label = create('label');
      label.textContent = title;
      const input = create('input');
      input.className = 'input';
      input.type = 'date';
      input.dataset.sourceCardRead = `share-registry-${kind}`;
      input.setAttribute('aria-label', title);
      label.appendChild(input);
      return [label, input];
    }
    const [fromDateLabel, fromDate] = dateFilter('from-date', '收录开始 UTC 日期（含）');
    const [toDateLabel, toDate] = dateFilter('to-date', '收录结束 UTC 日期（含）');
    fromDate.value = toDate.value = '';
    const [dateWindowLabel, dateWindow] = registryFilter('date-window', '收录日期快捷范围', [
      ['all', '全部日期'], ['7d', '最新收录日起 7 个 UTC 日'], ['30d', '最新收录日起 30 个 UTC 日'], ['custom', '自定义日期范围'],
    ]);
    dateWindow.value = 'all';
    sourceFilter.value = 'all';
    stateFilter.value = 'all';
    sortFilter.value = 'saved';
    templateFilter.value = 'all';
    selectionFilter.value = 'all';
    const filterViews = create('fieldset');
    filterViews.className = 'source-card-share-filter-views';
    const filterViewsLegend = create('legend');
    filterViewsLegend.textContent = '本机命名筛选视图';
    const filterViewsHelp = create('p');
    filterViewsHelp.textContent = `最多保存 ${filterViewLimit} 个当前账号本机视图，仅包含来源、状态、模板、本机分组、选择范围、日期、排序和匹配方式；不会保存备注搜索词或分享码。应用视图会清空当前备注搜索。`;
    const filterViewNameLabel = create('label');
    filterViewNameLabel.textContent = '筛选视图名称';
    const filterViewName = create('input');
    filterViewName.className = 'input';
    filterViewName.maxLength = 40;
    filterViewName.autocomplete = 'off';
    filterViewName.dataset.sourceCardRead = 'share-registry-filter-view-name';
    filterViewNameLabel.appendChild(filterViewName);
    const filterViewPickerLabel = create('label');
    filterViewPickerLabel.textContent = '已保存筛选视图';
    const filterViewPicker = create('select');
    filterViewPicker.className = 'input';
    filterViewPicker.dataset.sourceCardRead = 'share-registry-filter-view-picker';
    filterViewPickerLabel.appendChild(filterViewPicker);
    const filterViewPreview = create('p');
    filterViewPreview.dataset.sourceCardRead = 'share-registry-filter-view-preview';
    filterViewPreview.setAttribute('role', 'status');
    filterViewPreview.setAttribute('aria-live', 'polite');
    const filterViewActions = create('div');
    filterViewActions.className = 'source-card-share-registry-controls';
    function filterViewButton(kind, text) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = text;
      button.dataset.sourceCardRead = `share-registry-filter-view-${kind}`;
      filterViewActions.appendChild(button);
      return button;
    }
    const filterViewSave = filterViewButton('save', '保存当前结构化筛选');
    const filterViewApply = filterViewButton('apply', '应用筛选视图');
    const filterViewUpdate = filterViewButton('update', '更新所选视图');
    const filterViewDelete = filterViewButton('delete', '删除筛选视图');
    const filterViewRefresh = filterViewButton('refresh', '重新读取视图');
    const filterViewStatus = create('span');
    filterViewStatus.id = `source-card-filter-view-status-${++groupSequence}`;
    filterViewStatus.dataset.sourceCardRead = 'share-registry-filter-view-status';
    filterViewStatus.setAttribute('role', 'status');
    filterViewStatus.setAttribute('aria-live', 'polite');
    const filterViewTransferHelp = create('p');
    filterViewTransferHelp.textContent = '可导出或预览导入单个结构化视图。JSON 不含分享码或备注搜索词，但会包含视图名、组名、日期和选择范围；这些条件可能敏感，请仅发给可信接收者。导入先预览，再显式确认写入本机。';
    const filterViewTransferLabel = create('label');
    filterViewTransferLabel.textContent = '单个筛选视图 JSON';
    const filterViewTransfer = create('textarea');
    filterViewTransfer.className = 'input';
    filterViewTransfer.maxLength = filterViewShareLimit;
    filterViewTransfer.autocomplete = 'off';
    filterViewTransfer.spellcheck = false;
    filterViewTransfer.value = '';
    filterViewTransfer.dataset.sourceCardRead = 'share-registry-filter-view-transfer';
    filterViewTransferLabel.appendChild(filterViewTransfer);
    function filterViewTransferButton(kind, title) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = title;
      button.dataset.sourceCardRead = `share-registry-filter-view-transfer-${kind}`;
      filterViewTransferActions.appendChild(button);
      return button;
    }
    const filterViewTransferModeLabel = create('label');
    filterViewTransferModeLabel.textContent = '同名视图处理';
    const filterViewTransferMode = create('select');
    filterViewTransferMode.className = 'input';
    filterViewTransferMode.dataset.sourceCardRead = 'share-registry-filter-view-transfer-mode';
    for (const [value, text] of [['keep', '保留本机原视图'], ['replace', '预览后替换本机原视图']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      filterViewTransferMode.appendChild(option);
    }
    filterViewTransferMode.value = 'keep';
    filterViewTransferModeLabel.appendChild(filterViewTransferMode);
    const filterViewTransferActions = create('div');
    filterViewTransferActions.className = 'source-card-share-registry-controls';
    const filterViewTransferExport = filterViewTransferButton('export', '导出所选视图 JSON');
    const filterViewTransferPreview = filterViewTransferButton('preview', '预览导入');
    const filterViewTransferApply = filterViewTransferButton('apply', '确认导入视图');
    const filterViewTransferStatus = create('span');
    filterViewTransferStatus.id = `source-card-filter-view-transfer-status-${++groupSequence}`;
    filterViewTransferStatus.dataset.sourceCardRead = 'share-registry-filter-view-transfer-status';
    filterViewTransferStatus.setAttribute('role', 'status');
    filterViewTransferStatus.setAttribute('aria-live', 'polite');
    filterViewTransfer.setAttribute('aria-describedby', filterViewTransferStatus.id);
    const filterViewBundle = create('details');
    filterViewBundle.className = 'source-card-share-filter-bundle';
    const filterViewBundleSummary = create('summary');
    filterViewBundleSummary.textContent = '多视图迁移包';
    const filterViewBundleHelp = create('p');
    filterViewBundleHelp.textContent = `可一次导出或导入最多 ${filterViewLimit} 个结构化视图。接收方可逐项取舍，并对同名项选择保留或替换；导入前检查大小写无关重名与本机 ${filterViewLimit} 项容量。文件含视图名、分组和日期条件，可能敏感；不包含备注搜索词、分享码或账号。`;
    const filterViewBundleExportChoices = create('div');
    filterViewBundleExportChoices.dataset.sourceCardRead = 'share-registry-filter-bundle-export-choices';
    const filterViewBundleActions = create('div');
    filterViewBundleActions.className = 'source-card-share-registry-controls';
    function filterViewBundleButton(kind, text) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = text;
      button.dataset.sourceCardRead = `share-registry-filter-bundle-${kind}`;
      filterViewBundleActions.appendChild(button);
      return button;
    }
    const filterViewBundleSelectAll = filterViewBundleButton('select-all', '选择全部视图');
    const filterViewBundleSelectNone = filterViewBundleButton('select-none', '清除导出选择');
    const filterViewBundleExport = filterViewBundleButton('export', '导出所选视图包 JSON');
    const filterViewBundleInputLabel = create('label');
    filterViewBundleInputLabel.textContent = '导入多视图 JSON 包';
    const filterViewBundleInput = create('textarea');
    filterViewBundleInput.className = 'input';
    filterViewBundleInput.maxLength = filterViewBundleLimit;
    filterViewBundleInput.spellcheck = false;
    filterViewBundleInput.autocomplete = 'off';
    filterViewBundleInput.value = '';
    filterViewBundleInput.dataset.sourceCardRead = 'share-registry-filter-bundle-input';
    filterViewBundleInputLabel.appendChild(filterViewBundleInput);
    const filterViewBundleModeLabel = create('label');
    filterViewBundleModeLabel.textContent = '迁移包中的同名视图';
    const filterViewBundleMode = create('select');
    filterViewBundleMode.className = 'input';
    filterViewBundleMode.dataset.sourceCardRead = 'share-registry-filter-bundle-mode';
    for (const [value, text] of [['keep', '保留本机同名项'], ['replace', '替换本机同名项']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      filterViewBundleMode.appendChild(option);
    }
    filterViewBundleMode.value = 'keep';
    filterViewBundleModeLabel.appendChild(filterViewBundleMode);
    const filterViewBundlePreviewButton = filterViewBundleButton('preview', '预览导入包');
    const filterViewBundleApply = filterViewBundleButton('apply', '确认导入所选视图');
    const filterViewBundlePreview = create('div');
    filterViewBundlePreview.dataset.sourceCardRead = 'share-registry-filter-bundle-preview';
    filterViewBundlePreview.setAttribute('role', 'region');
    filterViewBundlePreview.setAttribute('aria-label', '筛选视图迁移包逐项导入预览');
    filterViewBundlePreview.setAttribute('aria-live', 'polite');
    filterViewBundlePreview.tabIndex = -1;
    const filterViewBundleStatus = create('p');
    filterViewBundleStatus.id = `source-card-filter-bundle-status-${++groupSequence}`;
    filterViewBundleStatus.dataset.sourceCardRead = 'share-registry-filter-bundle-status';
    filterViewBundleStatus.setAttribute('role', 'status');
    filterViewBundleStatus.setAttribute('aria-live', 'polite');
    filterViewBundleInput.setAttribute('aria-describedby', filterViewBundleStatus.id);
    filterViewBundle.append(filterViewBundleSummary, filterViewBundleHelp, filterViewBundleExportChoices,
      filterViewBundleActions, filterViewBundleInputLabel, filterViewBundleModeLabel,
      filterViewBundlePreview, filterViewBundleStatus);
    filterViews.append(filterViewsLegend, filterViewsHelp, filterViewNameLabel, filterViewPickerLabel,
      filterViewPreview, filterViewActions, filterViewStatus, filterViewTransferHelp,
      filterViewTransferModeLabel, filterViewTransferLabel, filterViewTransferActions, filterViewTransferStatus,
      filterViewBundle);
    filters.append(searchLabel, searchModeLabel, sourceFilterLabel, stateFilterLabel, sortFilterLabel,
      templateFilterLabel, selectionFilterLabel, groupFilterLabel, dateWindowLabel, fromDateLabel, toDateLabel,
      filterChips, filterSummary, filterBreakdown, filterViews);
    const distribution = create('details');
    distribution.className = 'source-card-share-distribution';
    const distributionSummary = create('summary');
    distributionSummary.textContent = '当前筛选的分享码分布';
    const distributionHelp = create('p');
    distributionHelp.textContent = '按模板、来源和本机有效状态汇总当前可见副本；只导出计数，不包含备注、分享码、账号或日期。筛选词只决定范围，不写入报告。';
    const distributionRows = create('ol');
    distributionRows.dataset.sourceCardRead = 'share-registry-distribution-rows';
    distributionRows.setAttribute('aria-label', '本机报告分享码按模板来源和状态的分布');
    const distributionTrend = create('section');
    distributionTrend.className = 'source-card-share-distribution-trend';
    const distributionTrendTitle = create('h4');
    distributionTrendTitle.textContent = 'UTC 收录日留存趋势';
    const distributionTrendHelp = create('p');
    distributionTrendHelp.textContent = '按当前筛选统计本机仍保留分享码的收录日期；只列有留存码的日期，未列日期不代表零次分享或无人使用。';
    const distributionTrendSummary = create('p');
    distributionTrendSummary.dataset.sourceCardRead = 'share-registry-distribution-trend-summary';
    distributionTrendSummary.setAttribute('role', 'status');
    distributionTrendSummary.setAttribute('aria-live', 'polite');
    const distributionTrendRows = create('ol');
    distributionTrendRows.dataset.sourceCardRead = 'share-registry-distribution-trend-rows';
    distributionTrendRows.setAttribute('aria-label', '按 UTC 收录日期统计的本机分享码留存数量');
    distributionTrend.append(distributionTrendTitle, distributionTrendHelp, distributionTrendSummary, distributionTrendRows);
    const distributionActions = create('div');
    distributionActions.className = 'source-card-share-registry-controls';
    const distributionExports = new Map();
    for (const format of ['json', 'csv']) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = `导出分布 ${format.toUpperCase()}`;
      button.dataset.sourceCardRead = `share-registry-distribution-${format}`;
      button.addEventListener('click', () => exportDistribution(format, button));
      distributionExports.set(format, button);
      distributionActions.appendChild(button);
    }
    const distributionStatus = create('span');
    distributionStatus.setAttribute('role', 'status');
    distributionStatus.setAttribute('aria-live', 'polite');
    distributionStatus.dataset.sourceCardRead = 'share-registry-distribution-status';
    distribution.append(distributionSummary, distributionHelp, distributionRows, distributionTrend,
      distributionActions, distributionStatus);
    const bulkSelection = create('fieldset');
    bulkSelection.className = 'source-card-share-registry-selection';
    const bulkLegend = create('legend');
    bulkLegend.textContent = '批量整理分享码';
    const bulkChoices = create('div');
    bulkChoices.dataset.sourceCardRead = 'share-registry-choices';
    const bulkSelectionStatus = create('span');
    bulkSelectionStatus.setAttribute('role', 'status');
    bulkSelectionStatus.dataset.sourceCardRead = 'share-registry-selection-status';
    const groupControls = create('div');
    groupControls.className = 'source-card-share-registry-controls';
    const groupNameLabel = create('label');
    groupNameLabel.textContent = '所选副本分组（最多 40 字）';
    const groupName = create('input');
    groupName.className = 'input';
    groupName.value = '';
    groupName.maxLength = 40;
    groupName.autocomplete = 'off';
    groupName.dataset.sourceCardRead = 'share-registry-group-name';
    groupNameLabel.appendChild(groupName);
    const groupAssign = create('button');
    groupAssign.type = 'button';
    groupAssign.className = 'btn btn-ghost btn-sm';
    groupAssign.dataset.sourceCardRead = 'share-registry-group-assign';
    groupAssign.textContent = '预览分组整理';
    const groupClear = create('button');
    groupClear.type = 'button';
    groupClear.className = 'btn btn-ghost btn-sm';
    groupClear.dataset.sourceCardRead = 'share-registry-group-clear';
    groupClear.textContent = '预览移出分组';
    groupControls.append(groupNameLabel, groupAssign, groupClear);
    bulkSelection.append(bulkLegend, bulkChoices, groupControls, bulkSelectionStatus);
    const renameRules = create('fieldset');
    renameRules.className = 'source-card-share-rename-rules';
    const renameRulesTitle = create('legend');
    renameRulesTitle.textContent = '批量命名规则';
    const renameRulesHelp = create('p');
    renameRulesHelp.textContent = '使用跨筛选已选副本，按收录顺序生成新备注；先预览再确认。只改本机备注，不改分享码。名称需唯一且不超过 40 字。';
    function renameRuleField(kind, title, type = 'text') {
      const label = create('label');
      label.textContent = title;
      const input = create('input');
      input.className = 'input';
      input.type = type;
      input.value = '';
      input.autocomplete = 'off';
      input.maxLength = 40;
      input.dataset.sourceCardRead = `share-registry-rename-${kind}`;
      label.appendChild(input);
      return [label, input];
    }
    const [renamePrefixLabel, renamePrefix] = renameRuleField('prefix', '备注前缀');
    const [renameSuffixLabel, renameSuffix] = renameRuleField('suffix', '备注后缀');
    const [renameStartLabel, renameStart] = renameRuleField('start', '起始序号（留空保留原备注）', 'number');
    renameStart.min = '1';
    renameStart.max = '9999';
    renameStart.step = '1';
    const renameRuleControls = create('div');
    renameRuleControls.className = 'source-card-share-registry-controls';
    function renameRuleButton(kind, title, callback) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = title;
      button.dataset.sourceCardRead = `share-registry-rename-${kind}`;
      button.addEventListener('click', callback);
      renameRuleControls.appendChild(button);
      return button;
    }
    const renameRulePreview = renameRuleButton('preview', '预览已选备注变更', () => previewBatchRename());
    const renameRuleConfirm = renameRuleButton('confirm', '确认批量改名', () => confirmBatchRename());
    const renameRuleCancel = renameRuleButton('cancel', '取消改名预览', () => cancelBatchRename());
    const renamePreviewRows = create('ol');
    renamePreviewRows.dataset.sourceCardRead = 'share-registry-rename-rows';
    renamePreviewRows.setAttribute('aria-label', '已选分享码的新旧备注与冲突预览');
    const renameRuleStatus = create('p');
    renameRuleStatus.id = `source-card-share-rename-status-${++groupSequence}`;
    renameRuleStatus.dataset.sourceCardRead = 'share-registry-rename-status';
    renameRuleStatus.setAttribute('role', 'status');
    for (const input of [renamePrefix, renameSuffix, renameStart]) input.setAttribute('aria-describedby', renameRuleStatus.id);
    renameRules.append(renameRulesTitle, renameRulesHelp, renamePrefixLabel, renameSuffixLabel, renameStartLabel,
      renameRuleControls, renamePreviewRows, renameRuleStatus);
    const status = create('span');
    status.setAttribute('role', 'status');
    status.dataset.sourceCardRead = 'share-registry-status';
    const shareExpiryNotice = create('p');
    shareExpiryNotice.className = 'source-card-share-expiry-notice';
    shareExpiryNotice.dataset.sourceCardRead = 'share-registry-expiry-notice';
    shareExpiryNotice.setAttribute('role', 'status');
    shareExpiryNotice.setAttribute('aria-live', 'polite');
    const codeLabel = create('label');
    codeLabel.textContent = '所选分享码';
    const codeView = create('textarea');
    codeView.className = 'input';
    codeView.dataset.sourceCardRead = 'share-registry-code';
    codeView.setAttribute('aria-label', '所选报告模板分享码');
    codeView.readOnly = true;
    codeView.rows = 2;
    codeView.spellcheck = false;
    codeView.maxLength = REPORT_TEMPLATE_SHARE_LIMIT;
    codeLabel.appendChild(codeView);
    const activity = create('details');
    activity.className = 'source-card-share-registry-history';
    const activitySummary = create('summary');
    activitySummary.textContent = '分享活动历史';
    const activityHelp = create('p');
    activityHelp.textContent = `仅本机按当前账号隔离保留最近 ${activityLimit} 项操作时间线；只记录动作类型、来源类别、模板类别和 UTC 时间，不记录分享码、备注、账号标识或模板内容。它不能证明分享码已送达，也不能撤销已发出的副本。`;
    const activityControls = create('div');
    activityControls.className = 'source-card-share-registry-history-controls';
    const activityActionLabel = create('label');
    activityActionLabel.textContent = '历史动作';
    const activityAction = create('select');
    activityAction.className = 'input';
    activityAction.dataset.sourceCardRead = 'share-registry-history-action';
    for (const [value, text] of [['all', '全部动作'], ...activityActions]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      activityAction.appendChild(option);
    }
    activityAction.value = 'all';
    activityActionLabel.appendChild(activityAction);
    const activitySourceLabel = create('label');
    activitySourceLabel.textContent = '来源类别';
    const activitySource = create('select');
    activitySource.className = 'input';
    activitySource.dataset.sourceCardRead = 'share-registry-history-source';
    for (const [value, text] of [['all', '全部来源'], ['sent', '本机生成'], ['received', '收到的']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      activitySource.appendChild(option);
    }
    activitySource.value = 'all';
    activitySourceLabel.appendChild(activitySource);
    const activityTemplateLabel = create('label');
    activityTemplateLabel.textContent = '模板类别';
    const activityTemplate = create('select');
    activityTemplate.className = 'input';
    activityTemplate.dataset.sourceCardRead = 'share-registry-history-template';
    for (const [value, definition] of [['all', '全部模板'], ...[...REPORT_TEMPLATES].map(([key, item]) => [key, item.label])]) {
      const item = create('option');
      item.value = value;
      item.textContent = definition;
      activityTemplate.appendChild(item);
    }
    activityTemplate.value = 'all';
    activityTemplateLabel.appendChild(activityTemplate);
    const activityFromLabel = create('label');
    activityFromLabel.textContent = '开始日期 UTC（含）';
    const activityFrom = create('input');
    activityFrom.type = 'date';
    activityFrom.value = '';
    activityFrom.className = 'input';
    activityFrom.dataset.sourceCardRead = 'share-registry-history-from';
    activityFromLabel.appendChild(activityFrom);
    const activityToLabel = create('label');
    activityToLabel.textContent = '结束日期 UTC（含）';
    const activityTo = create('input');
    activityTo.type = 'date';
    activityTo.value = '';
    activityTo.className = 'input';
    activityTo.dataset.sourceCardRead = 'share-registry-history-to';
    activityToLabel.appendChild(activityTo);
    const activitySearchLabel = create('label');
    activitySearchLabel.textContent = '历史动作/类别/日期查找';
    const activitySearch = create('input');
    activitySearch.type = 'search';
    activitySearch.value = '';
    activitySearch.className = 'input';
    activitySearch.maxLength = 64;
    activitySearch.autocomplete = 'off';
    activitySearch.placeholder = '例如：复制 CSV 2026-12-16';
    activitySearch.dataset.sourceCardRead = 'share-registry-history-search';
    activitySearchLabel.appendChild(activitySearch);
    const activityMatchLabel = create('label');
    activityMatchLabel.textContent = '多词搜索匹配';
    const activityMatch = create('select');
    activityMatch.className = 'input';
    activityMatch.dataset.sourceCardRead = 'share-registry-history-match';
    for (const [value, text] of [['all', '匹配所有词'], ['any', '匹配任一词']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      activityMatch.appendChild(option);
    }
    activityMatch.value = 'all';
    activityMatchLabel.appendChild(activityMatch);
    const activityWindowLabel = create('label');
    activityWindowLabel.textContent = '快速 UTC 日期范围';
    const activityWindow = create('select');
    activityWindow.className = 'input';
    activityWindow.dataset.sourceCardRead = 'share-registry-history-window';
    for (const [value, text] of [['all', '全部日期'], ['7', '最新记录日起 7 日'], ['30', '最新记录日起 30 日'], ['custom', '自定义 UTC 日期']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      activityWindow.appendChild(option);
    }
    activityWindow.value = 'all';
    activityWindowLabel.appendChild(activityWindow);
    const activitySortLabel = create('label');
    activitySortLabel.textContent = '匹配活动顺序';
    const activitySort = create('select');
    activitySort.className = 'input';
    activitySort.dataset.sourceCardRead = 'share-registry-history-sort';
    for (const [value, text] of [['newest', '最新在前'], ['oldest', '最早在前']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      activitySort.appendChild(option);
    }
    activitySort.value = 'newest';
    activitySortLabel.appendChild(activitySort);
    const activityExportGranularityLabel = create('label');
    activityExportGranularityLabel.textContent = '导出粒度';
    const activityExportGranularity = create('select');
    activityExportGranularity.className = 'input';
    activityExportGranularity.dataset.sourceCardRead = 'share-registry-history-export-granularity';
    for (const [value, text] of [['events', '事件明细（默认）'], ['daily', 'UTC 日汇总'],
      ['categories', '动作 / 来源 / 模板汇总']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      activityExportGranularity.appendChild(option);
    }
    activityExportGranularity.value = 'events';
    activityExportGranularityLabel.appendChild(activityExportGranularity);
    const activityApply = create('button');
    activityApply.type = 'button';
    activityApply.className = 'btn btn-ghost btn-sm';
    activityApply.dataset.sourceCardRead = 'share-registry-history-apply';
    activityApply.textContent = '应用历史筛选';
    const activityReset = create('button');
    activityReset.type = 'button';
    activityReset.className = 'btn btn-ghost btn-sm';
    activityReset.dataset.sourceCardRead = 'share-registry-history-reset';
    activityReset.textContent = '显示全部历史';
    const activityRefresh = create('button');
    activityRefresh.type = 'button';
    activityRefresh.className = 'btn btn-ghost btn-sm';
    activityRefresh.dataset.sourceCardRead = 'share-registry-history-refresh';
    activityRefresh.textContent = '重新读取历史';
    const activityClear = create('button');
    activityClear.type = 'button';
    activityClear.className = 'btn btn-ghost btn-sm';
    activityClear.dataset.sourceCardRead = 'share-registry-history-clear';
    activityClear.textContent = '清空历史';
    const activityCancel = create('button');
    activityCancel.type = 'button';
    activityCancel.className = 'btn btn-ghost btn-sm';
    activityCancel.dataset.sourceCardRead = 'share-registry-history-cancel';
    activityCancel.textContent = '取消清空';
    activityCancel.hidden = true;
    const activityExports = new Map();
    for (const format of ['json', 'csv']) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.dataset.sourceCardRead = `share-registry-history-export-${format}`;
      button.textContent = `导出筛选历史 ${format.toUpperCase()}`;
      button.addEventListener('click', () => exportActivityHistory(format, button));
      activityExports.set(format, button);
    }
    activityControls.append(activityActionLabel, activitySourceLabel, activityTemplateLabel, activityWindowLabel,
      activityFromLabel, activityToLabel, activitySearchLabel, activityMatchLabel, activitySortLabel,
      activityExportGranularityLabel,
      activityApply, activityReset, ...activityExports.values(),
      activityRefresh, activityClear, activityCancel);
    const activityRows = create('ol');
    activityRows.className = 'source-card-share-registry-history-list';
    activityRows.dataset.sourceCardRead = 'share-registry-history-list';
    activityRows.setAttribute('aria-label', '本机分享活动历史');
    const activityDaily = create('section');
    activityDaily.className = 'source-card-share-activity-daily';
    const activityDailyTitle = create('h4');
    activityDailyTitle.textContent = '筛选命中的 UTC 日摘要';
    const activityDailySummary = create('p');
    activityDailySummary.dataset.sourceCardRead = 'share-registry-history-daily-summary';
    activityDailySummary.setAttribute('role', 'status');
    activityDailySummary.setAttribute('aria-live', 'polite');
    const activityDailyRows = create('ol');
    activityDailyRows.dataset.sourceCardRead = 'share-registry-history-daily-rows';
    activityDailyRows.setAttribute('aria-label', '筛选命中的 UTC 日活动数量');
    activityDaily.append(activityDailyTitle, activityDailySummary, activityDailyRows);
    const activityPeriodComparison = create('details');
    activityPeriodComparison.className = 'source-card-share-activity-comparison';
    const activityPeriodSummaryTitle = create('summary');
    activityPeriodSummaryTitle.textContent = '相邻 UTC 活动窗口对照';
    const activityPeriodHelp = create('p');
    activityPeriodHelp.textContent = '按最新留存事件日比较最近窗口和紧邻的前一等长窗口；仅沿用已应用动作、来源和模板条件，不套用日期、排序或自由文本条件。';
    const activityPeriodWindowLabel = create('label');
    activityPeriodWindowLabel.textContent = '对照窗口长度';
    const activityPeriodWindow = create('select');
    activityPeriodWindow.className = 'input';
    activityPeriodWindow.dataset.sourceCardRead = 'share-registry-history-period-window';
    for (const [value, text] of [['7', '各 7 个 UTC 日'], ['30', '各 30 个 UTC 日']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      activityPeriodWindow.appendChild(option);
    }
    activityPeriodWindow.value = '7';
    activityPeriodWindowLabel.appendChild(activityPeriodWindow);
    const activityPeriodSummary = create('p');
    activityPeriodSummary.dataset.sourceCardRead = 'share-registry-history-period-summary';
    activityPeriodSummary.setAttribute('role', 'status');
    activityPeriodSummary.setAttribute('aria-live', 'polite');
    const activityPeriodRows = create('ol');
    activityPeriodRows.dataset.sourceCardRead = 'share-registry-history-period-rows';
    activityPeriodRows.setAttribute('aria-label', '本机分享活动相邻 UTC 窗口分类对照');
    activityPeriodComparison.append(activityPeriodSummaryTitle, activityPeriodHelp, activityPeriodWindowLabel,
      activityPeriodSummary, activityPeriodRows);
    const activityStatus = create('span');
    activityStatus.id = `source-card-share-activity-status-${++groupSequence}`;
    activityStatus.setAttribute('role', 'status');
    activityStatus.setAttribute('aria-live', 'polite');
    activityStatus.dataset.sourceCardRead = 'share-registry-history-status';
    for (const input of [activityAction, activitySource, activityTemplate, activityFrom, activityTo, activitySearch]) {
      input.setAttribute('aria-describedby', activityStatus.id);
    }
    activity.append(activitySummary, activityHelp, activityControls, activityDaily, activityPeriodComparison,
      activityRows, activityStatus);
    const makeButton = (kind, text, callback) => {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.dataset.sourceCardRead = `share-registry-${kind}`;
      button.textContent = text;
      button.addEventListener('click', callback);
      controls.appendChild(button);
      return button;
    };
    let entries = [];
    let snapshot;
    let pending = '';
    let pendingOldShareAction = '';
    let filterViewEntries = [];
    let filterViewSnapshot;
    let filterViewMessage = '';
    let pendingFilterViewDelete = '';
    let pendingFilterViewUpdate = null;
    let pendingFilterViewTransfer = null;
    const filterViewBundleSelection = new Set();
    let pendingFilterViewBundle;
    let filterViewBundleMessage = '';
    let activityEntries = [];
    let activitySnapshot;
    let activityPendingClear = false;
    let appliedActivityFilter = { action: 'all', source: 'all', template: 'all', from: '', to: '', search: '',
      matchMode: 'all', sort: 'newest' };
    const selected = () => entries.find(entry => entry.name === list.value);
    const add = makeButton('add', '收录当前有效分享码', () => {
      const share = candidate();
      const clean = safeReportTemplateName(name.value);
      if (!ready(add) || !share || !clean || clean !== name.value.trim() || entries.length >= REPORT_SHARE_REGISTRY_LIMIT) return;
      if (entries.some(entry => entry.name.toLocaleLowerCase() === clean.toLocaleLowerCase())) {
        status.textContent = '备注重名，请换一个名称；原分享码保持不变。';
        return;
      }
      const entry = { name: clean, source: share.source, code: share.code, saved_at_utc: new Date().toISOString(), inactive: false };
      save([...entries, entry], clean,
        `已收录“${clean}”的${share.source === 'sent' ? '本机生成' : '收到的'}分享码。`, [activityEvent('collect', entry)]);
    });
    const rename = makeButton('rename', '重命名所选', () => {
      const entry = selected();
      const clean = safeReportTemplateName(name.value);
      if (!ready(rename) || !entry || !clean || clean !== name.value.trim()) return;
      if (entries.some(item => item !== entry && item.name.toLocaleLowerCase() === clean.toLocaleLowerCase())) {
        status.textContent = '备注重名，请换一个名称。';
        return;
      }
      save(entries.map(item => item === entry ? { ...item, name: clean } : item), clean, `已重命名为“${clean}”。`, [activityEvent('rename', entry)]);
    });
    const copy = makeButton('copy', '复制所选分享码', async () => {
      const entry = selected();
      if (!ready(copy) || !entry || entry.inactive || !unchangedSnapshot()) return;
      const age = shareRegistryAgeDays(entry);
      if (age !== null && age >= REPORT_SHARE_AGE_NOTICE_DAYS && pendingOldShareAction !== `copy:${entry.name}`) {
        pendingOldShareAction = `copy:${entry.name}`;
        sync(`本机收录 ${age} 天；这不是到期判定。模板码没有服务端撤回或过期能力，请核实仍适用后再次确认复制。`);
        return;
      }
      pendingOldShareAction = '';
      try {
        await globalThis.navigator.clipboard.writeText(entry.code);
        if (ready(copy) && selected() === entry) {
          writeActivityEvents([activityEvent('copy', entry)]);
          status.textContent = `已复制本机保存的分享码。复制成功不代表对方已收到。${shareRegistryAgePrompt(entry)}`;
        }
      } catch {
        if (!ready(copy) || selected() !== entry) return;
        codeView.focus();
        codeView.select?.();
        status.textContent = '剪贴板不可用，请手动复制已选中的分享码。';
      }
    });
    const preview = makeButton('preview', '重新载入并预览', () => {
      const entry = selected();
      if (!ready(preview) || !entry || entry.inactive || !unchangedSnapshot()) return;
      const age = shareRegistryAgeDays(entry);
      if (age !== null && age >= REPORT_SHARE_AGE_NOTICE_DAYS && pendingOldShareAction !== `preview:${entry.name}`) {
        pendingOldShareAction = `preview:${entry.name}`;
        sync(`本机收录 ${age} 天；这不是到期判定。请确认代码仍适用后再次确认预览。`);
        return;
      }
      pendingOldShareAction = '';
      if (!parseReportTemplateShareCode(entry.code)) {
        status.textContent = '分享码无效，未载入导入框。';
        return;
      }
      loadCode(entry.code);
      writeActivityEvents([activityEvent('preview', entry)]);
      status.textContent = `已载入“${entry.name}”，请在上方重新核对模板预览。${shareRegistryAgePrompt(entry)}`;
    });
    const deactivate = makeButton('deactivate', '本机停用', () => {
      const entry = selected();
      if (!ready(deactivate) || !entry) return;
      if (pending !== `toggle:${entry.name}`) {
        pending = `toggle:${entry.name}`;
        render(entry.inactive
          ? `再次确认仅在本机恢复“${entry.name}”。接收方已取得的副本仍独立可用。`
          : `再次确认仅在本机停用“${entry.name}”。这不会撤回接收方已取得的副本；接收方副本仍可使用，没有服务端撤回操作。`);
        return;
      }
      const action = entry.inactive ? 'activate' : 'deactivate';
      save(entries.map(item => item === entry ? { ...item, inactive: !item.inactive } : item), entry.name,
        entry.inactive
          ? `已仅在本机恢复“${entry.name}”；接收方副本仍独立可用。`
          : `已仅在本机停用“${entry.name}”；接收方已取得的副本仍可使用，没有服务端撤回操作。`, [activityEvent(action, entry)]);
    });
    const remove = makeButton('delete', '删除所选', () => {
      const entry = selected();
      if (!ready(remove) || !entry) return;
      if (pending !== `delete:${entry.name}`) {
        pending = `delete:${entry.name}`;
        render(`再次确认仅从本机删除“${entry.name}”。接收方已取得的副本仍可使用，没有服务端撤回操作。`);
        return;
      }
      save(entries.filter(item => item !== entry), '',
        `已仅从本机删除“${entry.name}”；接收方已取得的副本仍可使用，没有服务端撤回操作。`, [activityEvent('delete', entry)]);
    });
    const refresh = makeButton('refresh', '重新读取本机列表', () => {
      if (!ready(refresh)) return;
      read('已重新读取本机分享码，原始分享仍有效。');
    });
    const clearFilters = makeButton('clear-filters', '清除全部筛选', () => {
      if (!ready(clearFilters)) return;
      search.value = fromDate.value = toDate.value = '';
      dateWindow.value = 'all';
      sourceFilter.value = stateFilter.value = templateFilter.value = selectionFilter.value = searchMode.value = 'all';
      groupFilter.value = 'all';
      sortFilter.value = 'saved';
      render('已清除分享码筛选；批量选择未更改。', list.value, name.value);
      search.focus();
    });
    const selectAll = makeButton('select-all', '全选当前筛选', () => {
      if (!ready(selectAll) || !unchangedSnapshot()) return;
      bulkSelectionState = new Set([...bulkSelectionState, ...filteredEntries().map(entry => entry.name)]);
      pendingBulk = null;
      renderBulkChoices();
      sync(`已选中当前筛选中的 ${filteredEntries().length} 个分享码；筛选外已有选择仍保留。`);
    });
    const clearSelection = makeButton('clear-selection', '清除批量选择', () => {
      if (!ready(clearSelection)) return;
      bulkSelectionState.clear();
      pendingBulk = null;
      renderBulkChoices();
      sync('已清除批量选择。');
    });
    const bulkDelete = makeButton('bulk-delete', '批量删除所选', () => removeSelected());
    const bulkDeactivate = makeButton('bulk-deactivate', '批量本机停用', () => changeSelectedStatus(true));
    const bulkActivate = makeButton('bulk-activate', '批量本机恢复', () => changeSelectedStatus(false));
    const bulkCancel = makeButton('bulk-cancel', '取消批量操作', () => {
      if (!ready(bulkCancel) || !pendingBulk) return;
      const action = pendingBulk.action;
      pendingBulk = null;
      sync('已取消批量操作。');
      (action === 'deactivate' ? bulkDeactivate : action === 'activate' ? bulkActivate
        : action === 'group' ? groupAssign : action === 'ungroup' ? groupClear : bulkDelete).focus();
    });
    panel.append(summary, help, nameLabel, listLabel, filters, distribution, bulkSelection, renameRules, controls,
      codeLabel, shareExpiryNotice, status, activity);
    name.addEventListener('input', () => sync());

    function validate(value) {
      return Array.isArray(value) && value.length <= REPORT_SHARE_REGISTRY_LIMIT &&
        value.every(entry => entry && ['code,inactive,name,saved_at_utc,source', 'code,group,inactive,name,saved_at_utc,source']
          .includes(Object.keys(entry).sort().join(',')) &&
          typeof entry.name === 'string' && entry.name === safeReportTemplateName(entry.name) && entry.name.length <= 40 &&
          ['sent', 'received'].includes(entry.source) && typeof entry.code === 'string' &&
          entry.code.length <= REPORT_TEMPLATE_SHARE_LIMIT && Boolean(parseReportTemplateShareCode(entry.code)) &&
          (entry.group === undefined || typeof entry.group === 'string' && safeReportTemplateName(entry.group) === entry.group && entry.group.length <= 40) &&
          typeof entry.saved_at_utc === 'string' && Number.isFinite(Date.parse(entry.saved_at_utc)) &&
          new Date(entry.saved_at_utc).toISOString() === entry.saved_at_utc && typeof entry.inactive === 'boolean') &&
        new Set(value.map(entry => entry.name.toLocaleLowerCase())).size === value.length;
    }

    function ready(button) {
      return current() && panel.isConnected && !button.disabled && button.isConnected && panel.contains(button);
    }

    function validActivity(value) {
      return Array.isArray(value) && value.length <= activityLimit && value.every(entry => entry &&
        Object.keys(entry).length === 4 && ['action', 'source', 'template', 'at_utc'].every(key => Object.hasOwn(entry, key)) &&
        activityActions.has(entry.action) && ['sent', 'received'].includes(entry.source) && REPORT_TEMPLATES.has(entry.template) &&
        typeof entry.at_utc === 'string' && Number.isFinite(Date.parse(entry.at_utc)) &&
        new Date(entry.at_utc).toISOString() === entry.at_utc);
    }

    function activityEvent(action, entry) {
      const template = registryTemplate(entry);
      if (!activityActions.has(action) || !['sent', 'received'].includes(entry?.source) || !REPORT_TEMPLATES.has(template)) return null;
      return { action, source: entry.source, template, at_utc: new Date().toISOString() };
    }

    function activityTextMatches(entry, terms, matchMode) {
      if (!terms.length) return true;
      const searchable = `${activityActions.get(entry.action)} ${entry.source === 'sent' ? '本机生成' : '收到的'} ` +
        `${REPORT_TEMPLATES.get(entry.template)?.label || ''} ${entry.at_utc}`.toLocaleLowerCase();
      return matchMode === 'any' ? terms.some(term => searchable.includes(term))
        : terms.every(term => searchable.includes(term));
    }

    function renderActivityPeriodComparison(locked, validCategories) {
      const days = ['7', '30'].includes(activityPeriodWindow.value) ? Number(activityPeriodWindow.value) : null;
      activityPeriodWindow.disabled = locked;
      activityPeriodRows.replaceChildren();
      if (locked || !validCategories || days === null) {
        activityPeriodSummary.textContent = locked ? '本机活动历史或账号不可用；无法生成窗口对照。'
          : '活动类别筛选无效；修正筛选后再查看窗口对照。';
        return;
      }
      const timestamps = activityEntries.map(entry => Date.parse(entry.at_utc)).filter(Number.isFinite);
      if (!timestamps.length) {
        activityPeriodSummary.textContent = '暂无带有效 UTC 时间的本机活动，无法建立窗口锚点。';
        return;
      }
      const latestDay = Math.floor(Math.max(...timestamps) / DAY) * DAY;
      const currentFrom = latestDay - (days - 1) * DAY;
      const currentTo = latestDay + DAY;
      const previousFrom = currentFrom - days * DAY;
      const previousTo = currentFrom;
      const selectedEntries = activityEntries.filter(entry =>
        (appliedActivityFilter.action === 'all' || entry.action === appliedActivityFilter.action) &&
        (appliedActivityFilter.source === 'all' || entry.source === appliedActivityFilter.source) &&
        (appliedActivityFilter.template === 'all' || entry.template === appliedActivityFilter.template));
      const inRange = (entry, from, to) => {
        const time = Date.parse(entry.at_utc);
        return time >= from && time < to;
      };
      const current = selectedEntries.filter(entry => inRange(entry, currentFrom, currentTo));
      const previous = selectedEntries.filter(entry => inRange(entry, previousFrom, previousTo));
      const oldest = Math.min(...timestamps);
      const clipped = activityEntries.length >= activityLimit;
      const currentPartial = clipped && oldest > currentFrom;
      const previousPartial = clipped && oldest > previousFrom;
      const date = timestamp => new Date(timestamp).toISOString().slice(0, 10);
      const currentRange = `${date(currentFrom)} 至 ${date(currentTo - DAY)}`;
      const previousRange = `${date(previousFrom)} 至 ${date(previousTo - DAY)}`;
      const signed = value => `${value > 0 ? '+' : ''}${value}`;
      const dimensions = [
        ['动作', [...activityActions].map(([value, label]) => [label, entry => entry.action === value])],
        ['来源', [['本机生成', entry => entry.source === 'sent'], ['收到的', entry => entry.source === 'received']]],
        ['模板', [...REPORT_TEMPLATES].map(([value, item]) => [item.label, entry => entry.template === value])],
      ];
      for (const [dimension, categories] of dimensions) {
        for (const [label, matches] of categories) {
          const currentCount = current.filter(matches).length;
          const previousCount = previous.filter(matches).length;
          const delta = currentPartial || previousPartial ? '不可完整对照' : signed(currentCount - previousCount);
          const row = create('li');
          row.textContent = `${dimension} · ${label}：最近 ${currentCount} / 前期 ${previousCount} 条本机留存（差 ${delta}）`;
          activityPeriodRows.appendChild(row);
        }
      }
      activityPeriodSummary.textContent = `锚点 ${date(latestDay)} UTC · 最近 ${days} 日 ${currentRange}（${current.length} 条） · 前一 ${days} 日 ${previousRange}（${previous.length} 条）。` +
        (currentPartial || previousPartial ? `最多保留 ${activityLimit} 条，本机历史容量已触及${currentPartial && previousPartial ? '两个' : currentPartial ? '当前' : '前一'}窗口；对应差值不推断。`
          : '两个窗口的留存条数差仅描述本机日志，不代表远端送达、打开或使用次数。') +
        ' 对照沿用已应用动作、来源和模板条件；忽略日期范围、排序和自由文本查找。';
    }

    function activityFilterDescription(criteria) {
      const labels = [];
      if (criteria.action !== 'all') labels.push(`动作：${activityActions.get(criteria.action) || '无效'}`);
      if (criteria.source !== 'all') labels.push(`来源：${criteria.source === 'sent' ? '本机生成' : '收到的'}`);
      if (criteria.template !== 'all') labels.push(`模板：${REPORT_TEMPLATES.get(criteria.template)?.label || '无效'}`);
      if (criteria.from || criteria.to) labels.push(`UTC 日期：${criteria.from || '不限'} 至 ${criteria.to || '不限'}`);
      if (criteria.search.trim()) labels.push(`查找词匹配${criteria.matchMode === 'any' ? '任一项' : '全部'}`);
      if (criteria.sort) labels.push(criteria.sort === 'oldest' ? '最早在前' : '最新在前');
      return labels.length ? labels.join(' · ') : '全部条件';
    }

    function renderActivityHistory(message = '') {
      const locked = !activityKey || activitySnapshot === undefined || !current();
      const validAction = appliedActivityFilter.action === 'all' || activityActions.has(appliedActivityFilter.action);
      const validSource = ['all', 'sent', 'received'].includes(appliedActivityFilter.source);
      const validTemplate = appliedActivityFilter.template === 'all' || REPORT_TEMPLATES.has(appliedActivityFilter.template);
      const from = registryDateValue(appliedActivityFilter.from);
      const to = registryDateValue(appliedActivityFilter.to);
      const validDates = !Number.isNaN(from) && !Number.isNaN(to) && !(from !== null && to !== null && from > to);
      const validSearch = typeof appliedActivityFilter.search === 'string' && appliedActivityFilter.search.length <= 64 &&
        !/[\u0000-\u001f\u007f]/.test(appliedActivityFilter.search);
      const validMatchMode = ['all', 'any'].includes(appliedActivityFilter.matchMode);
      const validSort = ['newest', 'oldest'].includes(appliedActivityFilter.sort);
      const valid = validAction && validSource && validTemplate && validDates && validSearch && validMatchMode && validSort;
      const draftFrom = registryDateValue(activityFrom.value);
      const draftTo = registryDateValue(activityTo.value);
      const invalidDraftDates = Number.isNaN(draftFrom) || Number.isNaN(draftTo) ||
        draftFrom !== null && draftTo !== null && draftFrom > draftTo;
      activityFrom.setAttribute('aria-invalid', String(invalidDraftDates && Boolean(activityFrom.value || activityTo.value)));
      activityTo.setAttribute('aria-invalid', String(invalidDraftDates && Boolean(activityFrom.value || activityTo.value)));
      activitySearch.setAttribute('aria-invalid', String(activitySearch.value.length > 64 || /[\u0000-\u001f\u007f]/.test(activitySearch.value)));
      const visible = !locked && valid ? activityEntries.filter(entry =>
        (appliedActivityFilter.action === 'all' || entry.action === appliedActivityFilter.action) &&
        (appliedActivityFilter.source === 'all' || entry.source === appliedActivityFilter.source) &&
        (appliedActivityFilter.template === 'all' || entry.template === appliedActivityFilter.template) &&
        (from === null || Date.parse(entry.at_utc) >= from) && (to === null || Date.parse(entry.at_utc) < to + DAY) &&
        activityTextMatches(entry, appliedActivityFilter.search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean),
          appliedActivityFilter.matchMode)) : [];
      visible.sort((left, right) => {
        const difference = Date.parse(left.at_utc) - Date.parse(right.at_utc);
        return (appliedActivityFilter.sort === 'newest' ? -difference : difference) ||
          activityEntries.indexOf(left) - activityEntries.indexOf(right);
      });
      const actionCounts = visible.reduce((counts, entry) => {
        counts.set(entry.action, (counts.get(entry.action) || 0) + 1);
        return counts;
      }, new Map());
      const activityDistribution = [...actionCounts].map(([kind, count]) => `${activityActions.get(kind)} ${count}`).join(' · ') || '无命中操作';
      const dailyCounts = new Map();
      for (const entry of visible) {
        const date = entry.at_utc.slice(0, 10);
        const row = dailyCounts.get(date) || { date_utc: date, total: 0, actions: new Map() };
        row.total++;
        row.actions.set(entry.action, (row.actions.get(entry.action) || 0) + 1);
        dailyCounts.set(date, row);
      }
      const dailyRows = [...dailyCounts.values()].sort((left, right) => left.date_utc.localeCompare(right.date_utc));
      const dailyPeak = dailyRows.length ? Math.max(...dailyRows.map(row => row.total)) : null;
      const dailyAverage = dailyRows.length
        ? Math.round(dailyRows.reduce((sum, row) => sum + row.total, 0) / dailyRows.length * 100) / 100 : null;
      activityDailySummary.textContent = dailyRows.length
        ? `${dailyRows.length} 个有命中活动的 UTC 日期 · ${visible.length} 条 · 峰值 ${dailyPeak} 条 · 有命中日期均值 ${dailyAverage}。缺失日期不补零。`
        : '当前已应用筛选没有可汇总活动。';
      activityDailyRows.replaceChildren(...dailyRows.map(row => {
        const item = create('li');
        const heading = create('strong');
        heading.textContent = `${row.date_utc} UTC · ${row.total} 条`;
        const details = create('span');
        details.textContent = [...row.actions].map(([action, count]) => `${activityActions.get(action)} ${count}`).join(' · ');
        const selectDate = create('button');
        selectDate.type = 'button';
        selectDate.className = 'btn btn-ghost btn-sm';
        selectDate.dataset.sourceCardRead = 'share-registry-history-daily-filter';
        selectDate.dataset.utcDate = row.date_utc;
        selectDate.textContent = '设置为单日筛选';
        selectDate.setAttribute('aria-label', `将本机活动日期草稿设置为 ${row.date_utc} UTC`);
        selectDate.disabled = locked;
        selectDate.addEventListener('click', () => {
          if (!ready(selectDate)) return;
          activityFrom.value = activityTo.value = row.date_utc;
          activityWindow.value = 'custom';
          renderActivityHistory(`已填入 ${row.date_utc} UTC 单日范围；点击“应用历史筛选”后才会改变结果。`);
          activityApply.focus();
        });
        item.append(heading, details, selectDate);
        return item;
      }));
      activityAction.disabled = activitySource.disabled = activityTemplate.disabled = activityFrom.disabled =
        activityTo.disabled = activitySearch.disabled = activityMatch.disabled = activityWindow.disabled = activitySort.disabled =
        activityApply.disabled = activityReset.disabled = locked;
      activityExportGranularity.disabled = locked;
      activityExportGranularity.setAttribute('aria-invalid', String(!['events', 'daily', 'categories'].includes(activityExportGranularity.value)));
      activityRefresh.disabled = !activityKey || !current();
      activityClear.disabled = locked || !activityEntries.length;
      for (const button of activityExports.values()) button.disabled = locked || !valid || !visible.length ||
        !['events', 'daily', 'categories'].includes(activityExportGranularity.value);
      renderActivityPeriodComparison(locked, validAction && validSource && validTemplate);
      activityCancel.hidden = !activityPendingClear;
      activityCancel.disabled = !activityPendingClear || !current();
      activityClear.textContent = activityPendingClear ? '确认清空历史' : '清空历史';
      activityRows.replaceChildren(...visible.map(entry => {
        const item = create('li');
        item.dataset.sourceCardRead = 'share-registry-history-entry';
        const detail = create('span');
        detail.textContent = `${activityActions.get(entry.action)} · ${entry.source === 'sent' ? '本机生成' : '收到的'} · ${REPORT_TEMPLATES.get(entry.template)?.label || '未知模板'}`;
        const time = create('time');
        time.dateTime = entry.at_utc;
        time.textContent = `${entry.at_utc.slice(0, 16).replace('T', ' ')} UTC`;
        item.append(detail, time);
        return item;
      }));
      activityStatus.textContent = locked ? '本机活动历史不可用、格式无效或当前账号不可用；原存档保留且不会被覆盖。'
        : !valid ? '历史筛选值无效；请重置筛选后再查看。'
            : message || (activityPendingClear ? `即将清空 ${activityEntries.length} 条本机历史；请再次确认或取消。`
            : !activityEntries.length ? `暂无本机活动；最多留存 ${activityLimit} 项，超出的旧记录会自动移除。`
              : `显示 ${visible.length}/${activityEntries.length} 条留存活动 · ${activityFilterDescription(appliedActivityFilter)} · 操作分布 ${activityDistribution}。筛选包含动作、来源、模板类别、UTC 日期和脱敏文本，必须显式应用；仅搜索本机记录的动作/类别/时间，不扫描分享码或备注，也不代表远端状态。`);
    }

    function readActivityHistory(message = '') {
      try {
        if (!activityKey) throw new Error();
        activitySnapshot = globalThis.localStorage.getItem(activityKey);
        if (activitySnapshot === null) activityEntries = [];
        else {
          if (typeof activitySnapshot !== 'string' || activitySnapshot.length > activitySize) throw new Error();
          const data = JSON.parse(activitySnapshot);
          if (!data || Object.keys(data).length !== 2 || data.schema !== activitySchema || !validActivity(data.entries)) throw new Error();
          activityEntries = data.entries;
        }
      } catch {
        activitySnapshot = undefined;
        activityEntries = [];
      }
      activityPendingClear = false;
      renderActivityHistory(message);
    }

    function exportActivityHistory(format, button) {
      if (!ready(button) || !['json', 'csv'].includes(format) || activitySnapshot === undefined) return;
      try {
        if (globalThis.localStorage.getItem(activityKey) !== activitySnapshot) {
          readActivityHistory('检测到其他标签页更新本机活动历史；已载入最新记录，请重新应用筛选。');
          return;
        }
      } catch {
        renderActivityHistory('无法核对本机活动历史版本；未生成导出文件。');
        return;
      }
      const { action, source, template, from: fromValue, to: toValue, search, matchMode, sort } = appliedActivityFilter;
      const from = registryDateValue(fromValue);
      const to = registryDateValue(toValue);
      if (!(action === 'all' || activityActions.has(action)) || !['all', 'sent', 'received'].includes(source) ||
          !(template === 'all' || REPORT_TEMPLATES.has(template)) || Number.isNaN(from) || Number.isNaN(to) ||
          from !== null && to !== null && from > to || typeof search !== 'string' || search.length > 64 ||
          !['all', 'any'].includes(matchMode) || !['newest', 'oldest'].includes(sort)) {
        renderActivityHistory('本机活动历史筛选无效；请重置或重新应用后导出。');
        return;
      }
      const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
      const granularity = activityExportGranularity.value;
      if (!['events', 'daily', 'categories'].includes(granularity)) {
        renderActivityHistory('分享活动导出粒度无效；请重新选择事件明细、UTC 日汇总或类别汇总。');
        return;
      }
      const rows = activityEntries.filter(entry =>
        (action === 'all' || entry.action === action) &&
        (source === 'all' || entry.source === source) &&
        (template === 'all' || entry.template === template) &&
        (from === null || Date.parse(entry.at_utc) >= from) &&
        (to === null || Date.parse(entry.at_utc) < to + DAY) &&
        activityTextMatches(entry, terms, matchMode))
        .sort((left, right) => {
          const difference = Date.parse(left.at_utc) - Date.parse(right.at_utc);
          return (sort === 'newest' ? -difference : difference) || activityEntries.indexOf(left) - activityEntries.indexOf(right);
        }).map(({ action: eventAction, source: eventSource, template: eventTemplate, at_utc }) =>
          ({ action: eventAction, source: eventSource, template: eventTemplate, at_utc }));
      if (!rows.length) {
        renderActivityHistory('当前已应用筛选没有留存活动；未生成空导出。');
        return;
      }
      const countBy = (field, labels) => Object.fromEntries(labels.map(value => [value, rows.filter(row => row[field] === value).length]));
      const byDay = new Map();
      for (const row of rows) {
        const date = row.at_utc.slice(0, 10);
        byDay.set(date, (byDay.get(date) || 0) + 1);
      }
      const summary = { action_counts: countBy('action', [...activityActions.keys()]),
        source_counts: countBy('source', ['sent', 'received']),
        template_counts: countBy('template', [...REPORT_TEMPLATES.keys()]),
        daily_counts: [...byDay].sort(([left], [right]) => left.localeCompare(right))
          .map(([date_utc, events]) => ({ date_utc, events })) };
      const aggregateCounts = selectedRows => ({ action_counts: countByRows(selectedRows, 'action', [...activityActions.keys()]),
        source_counts: countByRows(selectedRows, 'source', ['sent', 'received']),
        template_counts: countByRows(selectedRows, 'template', [...REPORT_TEMPLATES.keys()]) });
      const countByRows = (selectedRows, field, labels) => Object.fromEntries(labels.map(value =>
        [value, selectedRows.filter(row => row[field] === value).length]));
      let exportRows = rows;
      if (granularity === 'daily') {
        exportRows = summary.daily_counts.map(day => {
          const dayRows = rows.filter(row => row.at_utc.slice(0, 10) === day.date_utc);
          return { date_utc: day.date_utc, events: day.events, ...aggregateCounts(dayRows) };
        });
      } else if (granularity === 'categories') {
        exportRows = [
          ...[...activityActions].map(([value, label]) => ({ dimension: 'action', category: value, label,
            events: summary.action_counts[value] })),
          ...[['sent', '本机生成'], ['received', '收到的']].map(([value, label]) => ({ dimension: 'source', category: value, label,
            events: summary.source_counts[value] })),
          ...[...REPORT_TEMPLATES].map(([value, item]) => ({ dimension: 'template', category: value, label: item.label,
            events: summary.template_counts[value] })),
        ];
      }
      const detailed = granularity === 'events';
      const data = { schema: detailed ? 'subhub.report-share-activity-history-export.v3'
        : 'subhub.report-share-activity-history-export.v4', version: detailed ? 3 : 4,
        ...(detailed ? {} : { granularity }),
        filter: { action, source, template, from_date_utc: fromValue || null, to_date_utc: toValue || null,
          search_applied: Boolean(terms.length), search_terms_exported: false, match_mode: matchMode, sort },
        retained_events: activityEntries.length, matched_events: rows.length, summary, rows: exportRows };
      try {
        const started = downloadExport(format, data, 'subhub-report-share-activity-history', report => {
          const common = ['schema', 'version', ...(report.granularity ? ['granularity'] : []),
            'filter_json', 'summary_json', 'retained_events', 'matched_events'];
          const columns = detailed ? ['action', 'source', 'template', 'at_utc']
            : report.granularity === 'daily' ? ['date_utc', 'events', 'action_counts_json', 'source_counts_json', 'template_counts_json']
              : ['dimension', 'category', 'label', 'events'];
          const header = [...common, ...columns];
          return `\ufeff${header.join(',')}\r\n${report.rows.map(row => [report.schema, report.version,
            ...(report.granularity ? [report.granularity] : []), JSON.stringify(report.filter), JSON.stringify(report.summary),
            report.retained_events, report.matched_events,
            ...columns.map(column => column.endsWith('_json') ? JSON.stringify(row[column.slice(0, -5)]) : row[column])]
            .map(csvCell).join(',')).join('\r\n')}\r\n`;
        });
        renderActivityHistory(started
          ? `已发起 ${format.toUpperCase()} ${granularity === 'events' ? '事件明细' : granularity === 'daily' ? 'UTC 日汇总' : '类别汇总'}下载；` +
            `基于当前已应用筛选，${granularity === 'events' ? '含脱敏事件时间' : '不含精确事件时间'}，不含搜索词、分享码、备注或账号。`
          : '当前浏览器不支持文件下载。');
      } catch {
        renderActivityHistory('分享活动历史导出失败；本机存档未改变，请检查下载权限。');
      }
    }

    function persistActivity(events, clear = false, message = '') {
      if (!current() || !activityKey || activitySnapshot === undefined) {
        renderActivityHistory('本机活动历史不可用；本次操作仍已完成，但历史没有覆盖损坏或不可用的存档。');
        return false;
      }
      const validEvents = events.filter(Boolean);
      if (!clear && (!validEvents.length || !validActivity([...validEvents, ...activityEntries].slice(0, activityLimit)))) return false;
      try {
        if (globalThis.localStorage.getItem(activityKey) !== activitySnapshot) {
          readActivityHistory('检测到其他标签页更新本机活动历史；未覆盖现有存档，请重新核对。');
          return false;
        }
        const next = clear ? [] : [...validEvents, ...activityEntries].slice(0, activityLimit);
        const serialized = JSON.stringify({ schema: activitySchema, entries: next });
        if (serialized.length > activitySize || !validActivity(next)) {
          renderActivityHistory('活动历史超出安全容量或数据无效；原存档保持不变。');
          return false;
        }
        globalThis.localStorage.setItem(activityKey, serialized);
        activitySnapshot = serialized;
        activityEntries = next;
        activityPendingClear = false;
        renderActivityHistory(message || (clear ? '已清空本机活动历史。' : '已更新本机活动历史。'));
        return true;
      } catch {
        renderActivityHistory('本机活动历史写入失败；原存档保持不变，请检查浏览器存储权限。');
        return false;
      }
    }

    function writeActivityEvents(events) {
      return persistActivity(events, false, '已记录本机操作；分享码或送达状态不在历史中保存。');
    }

    let bulkSelectionState = new Set();
    let pendingBulk = null;
    let pendingRename = null;

    function batchRenamePlan() {
      const picked = entries.filter(entry => bulkSelectionState.has(entry.name));
      const draft = { prefix: renamePrefix.value, suffix: renameSuffix.value, start: renameStart.value };
      const numbered = draft.start !== '';
      const validStart = !renameStart.validity?.badInput && (!numbered || /^\d{1,4}$/.test(draft.start) &&
        Number(draft.start) > 0 && Number(draft.start) + picked.length - 1 <= 9999);
      renameStart.setAttribute('aria-invalid', String(!validStart));
      const ruleValid = validStart && [draft.prefix, draft.suffix].every(value =>
        value.length <= 40 && !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value));
      const rows = picked.map((entry, index) => {
        const nextName = `${draft.prefix}${numbered ? Number(draft.start) + index : entry.name}${draft.suffix}`;
        return { before: entry.name, after: nextName, changed: nextName !== entry.name,
          invalid: !nextName || safeReportTemplateName(nextName) !== nextName || nextName.length > 40 };
      });
      const renamed = new Map(rows.map(row => [row.before, row.after]));
      const counts = new Map();
      for (const entry of entries) {
        const next = (renamed.get(entry.name) ?? entry.name).toLocaleLowerCase();
        counts.set(next, (counts.get(next) || 0) + 1);
      }
      for (const row of rows) row.conflict = counts.get(row.after.toLocaleLowerCase()) > 1;
      return { snapshot, draft, rows, valid: ruleValid && rows.length > 0 && rows.some(row => row.changed) &&
        rows.every(row => !row.invalid && !row.conflict) };
    }

    function syncBatchRename(locked) {
      const plan = batchRenamePlan();
      if (pendingRename && JSON.stringify(plan) !== JSON.stringify(pendingRename)) {
        pendingRename = null;
        renameRuleStatus.textContent = '规则、选择或存档已变化；旧预览已取消，请重新预览。';
      }
      const canPreview = plan.rows.length && (renamePrefix.value || renameSuffix.value || renameStart.value);
      renamePrefix.disabled = renameSuffix.disabled = renameStart.disabled = locked;
      renameRulePreview.disabled = locked || !canPreview;
      renameRuleConfirm.hidden = renameRuleCancel.hidden = !pendingRename;
      renameRuleConfirm.disabled = locked || !pendingRename?.valid;
      renameRuleCancel.disabled = locked || !pendingRename;
      if (!pendingRename) renamePreviewRows.replaceChildren();
      if (locked) renameRuleStatus.textContent = '本机分享码不可用；不能预览或修改备注。';
      else if (!pendingRename && !renameRuleStatus.textContent) renameRuleStatus.textContent = '选择副本并设置前后缀或起始序号后，先核对新旧备注与冲突。';
    }

    function previewBatchRename() {
      if (!ready(renameRulePreview) || !unchangedSnapshot()) return;
      pendingBulk = null;
      pending = '';
      const plan = batchRenamePlan();
      pendingRename = plan;
      renamePreviewRows.replaceChildren(...plan.rows.map(row => {
        const item = create('li');
        item.textContent = `${row.before} → ${row.after} · ${row.invalid ? '名称无效/过长' : row.conflict ? '与已选或筛选外备注重名' : row.changed ? '将更改' : '保持不变'}`;
        return item;
      }));
      sync();
      renameRuleStatus.textContent = plan.valid
        ? `已预览 ${plan.rows.length} 项（含筛选外选择），将更改 ${plan.rows.filter(row => row.changed).length} 项；确认前不写入。`
        : '规则无效、序号越界、备注冲突或没有实际变化；请修改规则后重新预览，不能确认。';
      (plan.valid ? renameRuleConfirm : renameRuleCancel).focus();
    }

    function cancelBatchRename() {
      if (!ready(renameRuleCancel)) return;
      pendingRename = null;
      sync();
      renameRuleStatus.textContent = '已取消改名预览；本机备注未更改。';
      renameRulePreview.focus();
    }

    function confirmBatchRename() {
      if (!ready(renameRuleConfirm) || !pendingRename || !unchangedSnapshot()) return;
      const plan = batchRenamePlan();
      if (!plan.valid || JSON.stringify(plan) !== JSON.stringify(pendingRename)) {
        pendingRename = null;
        syncBatchRename(false);
        renameRuleStatus.textContent = '规则或选择已变化；未执行旧预览，请重新核对。';
        return;
      }
      const names = new Map(plan.rows.map(row => [row.before, row.after]));
      const changed = entries.filter(entry => names.has(entry.name) && names.get(entry.name) !== entry.name);
      const selection = names.get(list.value) || list.value;
      const next = entries.map(entry => names.has(entry.name) ? { ...entry, name: names.get(entry.name) } : entry);
      pendingRename = null;
      if (save(next, selection, `已批量更新 ${changed.length} 项本机备注；分享码与收录时间未改变。`,
        changed.map(entry => activityEvent('rename', entry)))) {
        bulkSelectionState = new Set(plan.rows.map(row => row.after));
        render('批量改名完成；已选项按新备注保留。', selection);
        renameRuleStatus.textContent = `已更新 ${changed.length} 项备注；没有更改分享码、收录时间或远端副本。`;
        renameRulePreview.focus();
      }
    }

    for (const input of [renamePrefix, renameSuffix, renameStart]) {
      for (const eventName of ['input', 'change']) input.addEventListener(eventName, () => {
        if (ready(input)) sync();
      });
    }
    renameRules.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || !pendingRename) return;
      event.preventDefault();
      event.stopPropagation();
      cancelBatchRename();
    });

    function registryDateValue(value) {
      if (!value) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
      const timestamp = Date.parse(`${value}T00:00:00.000Z`);
      return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : NaN;
    }

    function shareRegistryAgeDays(entry, now = Date.now()) {
      const storedAt = Date.parse(entry?.saved_at_utc || '');
      return Number.isFinite(storedAt) ? Math.max(0, Math.floor((now - storedAt) / DAY)) : null;
    }

    function shareRegistryAgePrompt(entry) {
      const days = shareRegistryAgeDays(entry);
      if (days === null) return ' 本机收录时间未知；无法评估留存时长。';
      return days >= REPORT_SHARE_AGE_NOTICE_DAYS
        ? ` 本机已收录 ${days} 天；这不是到期判定，代码没有服务端过期或撤回能力，请向发送方核实。`
        : ` 本机已收录 ${days} 天；收录时间不代表代码有效期。`;
    }

    function applyRegistryDateWindow(value) {
      if (value === 'custom') {
        dateWindow.value = value;
        sync('自定义日期范围已选中；请设置 UTC 起止日期。');
        return;
      }
      if (value === 'all') {
        dateWindow.value = value;
        fromDate.value = toDate.value = '';
        render('已显示全部收录日期；其它筛选和批量选择保持不变。', list.value, name.value);
        return;
      }
      const days = value === '7d' ? 7 : value === '30d' ? 30 : 0;
      const timestamps = entries.map(entry => Date.parse(entry.saved_at_utc)).filter(Number.isFinite);
      if (!days || !timestamps.length) {
        dateWindow.value = 'all';
        fromDate.value = toDate.value = '';
        render('本机没有可用的收录日期；未应用快捷范围。', list.value, name.value);
        return;
      }
      const latestDay = Math.floor(Math.max(...timestamps) / DAY) * DAY;
      fromDate.value = new Date(latestDay - (days - 1) * DAY).toISOString().slice(0, 10);
      toDate.value = new Date(latestDay).toISOString().slice(0, 10);
      dateWindow.value = value;
      render(`已筛选截至最新收录日的 ${days} 个 UTC 日；日期边界固定到当前最新记录，缺失日期不补零。`, list.value, name.value);
    }

    function registryFilterState() {
      const from = registryDateValue(fromDate.value);
      const to = registryDateValue(toDate.value);
      const reversed = from !== null && to !== null && from > to;
      const template = templateFilter.value;
      const validTemplate = template === 'all' || REPORT_TEMPLATES.has(template);
      const valid = !Number.isNaN(from) && !Number.isNaN(to) && !reversed && validTemplate &&
        ['all', '7d', '30d', 'custom'].includes(dateWindow.value) &&
        ['all', 'sent', 'received'].includes(sourceFilter.value) &&
        ['all', 'active', 'inactive'].includes(stateFilter.value) &&
        ['all', 'selected', 'unselected'].includes(selectionFilter.value) &&
        (groupFilter.value === 'all' || groupFilter.value === '' ||
          safeReportTemplateName(groupFilter.value) === groupFilter.value && groupFilter.value.length <= 40) &&
        ['all', 'any'].includes(searchMode.value) && ['saved', 'newest', 'name'].includes(sortFilter.value);
      fromDate.setAttribute('aria-invalid', String(Number.isNaN(from) || reversed));
      toDate.setAttribute('aria-invalid', String(Number.isNaN(to) || reversed));
      templateFilter.setAttribute('aria-invalid', String(!validTemplate));
      return valid ? { from, to: to === null ? null : to + DAY, template,
        selection: selectionFilter.value, start: fromDate.value || null, end: toDate.value || null } : null;
    }

    function registryTemplate(entry) {
      return parseReportTemplateShareCode(entry.code)?.template || '';
    }

    function filteredEntries() {
      const words = [...new Set(search.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean))];
      const criteria = registryFilterState();
      if (!criteria) return [];
      const matches = entry => !words.length || (searchMode.value === 'all'
        ? words.every(word => entry.name.toLocaleLowerCase().includes(word))
        : words.some(word => entry.name.toLocaleLowerCase().includes(word)));
      let visible = entries.filter(entry => matches(entry) &&
        (sourceFilter.value === 'all' || entry.source === sourceFilter.value) &&
        (stateFilter.value === 'all' || (stateFilter.value === 'inactive') === entry.inactive) &&
        (criteria.selection === 'all' || (criteria.selection === 'selected') === bulkSelectionState.has(entry.name)) &&
        (groupFilter.value === 'all' || (entry.group || '') === groupFilter.value) &&
        (criteria.template === 'all' || registryTemplate(entry) === criteria.template) &&
        (criteria.from === null || Date.parse(entry.saved_at_utc) >= criteria.from) &&
        (criteria.to === null || Date.parse(entry.saved_at_utc) < criteria.to));
      if (sortFilter.value === 'name') visible = [...visible].sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
      else if (sortFilter.value === 'newest') visible = [...visible].sort((left, right) =>
        Date.parse(right.saved_at_utc) - Date.parse(left.saved_at_utc) || entries.indexOf(left) - entries.indexOf(right));
      return visible;
    }

    function distributionData() {
      const visible = filteredEntries();
      const rows = [];
      for (const [template] of REPORT_TEMPLATES) {
        for (const source of ['sent', 'received']) {
          for (const inactive of [false, true]) {
            const count = visible.filter(entry => registryTemplate(entry) === template && entry.source === source && entry.inactive === inactive).length;
            if (count) rows.push({ template, source, state: inactive ? 'inactive' : 'active', count });
          }
        }
      }
      const daily = new Map();
      for (const entry of visible) {
        const date = entry.saved_at_utc.slice(0, 10);
        const row = daily.get(date) || { date_utc: date, full: 0, summary: 0, risk: 0, changes: 0,
          sent: 0, received: 0, active: 0, inactive: 0, total: 0 };
        row[registryTemplate(entry)]++;
        row[entry.source]++;
        row[entry.inactive ? 'inactive' : 'active']++;
        row.total++;
        daily.set(date, row);
      }
      const dailyRows = [...daily.values()].sort((left, right) => left.date_utc.localeCompare(right.date_utc));
      let previousRetainedDate = null;
      let previousRetainedCount = null;
      for (const row of dailyRows) {
        row.previous_retained_date_utc = previousRetainedDate;
        row.change_from_previous_retained_date = previousRetainedCount === null ? null : row.total - previousRetainedCount;
        previousRetainedDate = row.date_utc;
        previousRetainedCount = row.total;
      }
      const peak = dailyRows.length ? Math.max(...dailyRows.map(row => row.total)) : null;
      const dailySummary = { retained_dates: dailyRows.length,
        from_date_utc: dailyRows[0]?.date_utc || null, to_date_utc: dailyRows.at(-1)?.date_utc || null,
        included_entries: dailyRows.reduce((sum, row) => sum + row.total, 0), peak_per_retained_date: peak,
        peak_dates_utc: peak === null ? [] : dailyRows.filter(row => row.total === peak).map(row => row.date_utc),
        average_per_retained_date: dailyRows.length
          ? Math.round(dailyRows.reduce((sum, row) => sum + row.total, 0) / dailyRows.length * 100) / 100 : null,
        missing_dates_omitted: true };
      return { schema: 'subhub.report-share-registry-distribution.v4', version: 4,
        scope: 'current_visible_local_entries', filtered_entries: visible.length, retained_entries: entries.length,
        filters_applied: Boolean(search.value.trim() || sourceFilter.value !== 'all' || stateFilter.value !== 'all' ||
          templateFilter.value !== 'all' || selectionFilter.value !== 'all' || groupFilter.value !== 'all' || searchMode.value !== 'all' ||
          sortFilter.value !== 'saved' || fromDate.value || toDate.value),
        selected_scope: selectionFilter.value, counts_only: true, rows,
        daily_summary: dailySummary, daily_rows: dailyRows };
    }

    function renderDistribution() {
      const report = distributionData();
      const visible = filteredEntries();
      const locked = !key || snapshot === undefined || !current() || !registryFilterState();
      const maximumDailyTotal = Math.max(1, ...report.daily_rows.map(row => row.total));
      distributionRows.replaceChildren(...report.rows.map(row => {
        const item = create('li');
        const template = REPORT_TEMPLATES.get(row.template)?.label || '未知模板';
        const description = create('span');
        description.textContent = `${template} · ${row.source === 'sent' ? '本机生成' : '收到'} · ${row.state === 'active' ? '有效' : '停用'}：${row.count}`;
        const selectBucket = create('button');
        selectBucket.type = 'button';
        selectBucket.className = 'btn btn-ghost btn-sm';
        selectBucket.dataset.sourceCardRead = 'share-registry-distribution-select';
        selectBucket.textContent = '加入批量选择';
        selectBucket.disabled = locked;
        selectBucket.setAttribute('aria-label', `将${description.textContent}的项目加入批量选择`);
        selectBucket.addEventListener('click', () => {
          if (!ready(selectBucket) || !unchangedSnapshot()) return;
          const matched = filteredEntries().filter(entry => registryTemplate(entry) === row.template &&
            entry.source === row.source && entry.inactive === (row.state === 'inactive'));
          for (const entry of matched) bulkSelectionState.add(entry.name);
          pendingBulk = null;
          renderBulkChoices();
          sync(`已将 ${matched.length} 项${template}分享码加入批量选择；筛选外已有选择保持不变。`);
        });
        item.append(description, selectBucket);
        return item;
      }));
      distributionTrendRows.replaceChildren(...report.daily_rows.map(row => {
        const item = create('li');
        const heading = create('strong');
        const dayDelta = row.change_from_previous_retained_date === null ? '首个有留存日期'
          : `较前一有留存日 ${row.change_from_previous_retained_date > 0 ? '+' : ''}${row.change_from_previous_retained_date} 份`;
        heading.textContent = `${row.date_utc} UTC · 留存 ${row.total} 份 · ${dayDelta}`;
        const detail = create('span');
        detail.textContent = `本机生成 ${row.sent} · 收到 ${row.received} · 有效 ${row.active} · 停用 ${row.inactive} · ` +
          [...REPORT_TEMPLATES].map(([kind, definition]) => `${definition.label} ${row[kind]}`).join(' · ');
        const bar = create('div');
        bar.className = 'source-card-share-distribution-bar';
        bar.setAttribute('aria-hidden', 'true');
        const fill = create('span');
        fill.style.width = `${row.total * 100 / maximumDailyTotal}%`;
        bar.appendChild(fill);
        const drillDown = create('button');
        drillDown.type = 'button';
        drillDown.className = 'btn btn-ghost btn-sm';
        drillDown.dataset.sourceCardRead = 'share-registry-distribution-day';
        drillDown.dataset.utcDate = row.date_utc;
        drillDown.textContent = '筛选此 UTC 日期';
        drillDown.setAttribute('aria-label', `将分享码列表筛选到 ${row.date_utc} UTC`);
        drillDown.disabled = locked;
        drillDown.addEventListener('click', () => {
          if (!ready(drillDown) || !unchangedSnapshot()) return;
          fromDate.value = toDate.value = row.date_utc;
          dateWindow.value = 'custom';
          render(`已将分享码列表下钻到 ${row.date_utc} UTC；其它筛选与批量选择保持不变。`, list.value, name.value);
          fromDate.focus();
        });
        item.append(heading, detail, bar, drillDown);
        return item;
      }));
      distributionTrendSummary.textContent = report.daily_summary.retained_dates
        ? `${report.daily_summary.from_date_utc} 至 ${report.daily_summary.to_date_utc} UTC · ` +
          `${report.daily_summary.retained_dates} 个有留存日期 · ${report.daily_summary.included_entries} 份本机留存码 · ` +
          `峰值 ${report.daily_summary.peak_per_retained_date} 份（${report.daily_summary.peak_dates_utc.join('、')}）· ` +
          `有留存日期均值 ${report.daily_summary.average_per_retained_date}。`
        : '当前筛选没有可统计的留存日期。';
      for (const button of distributionExports.values()) button.disabled = locked || !report.rows.length;
      distributionStatus.textContent = locked ? '本机分布不可用或筛选无效；原存档保持不变。'
        : `当前筛选 ${report.filtered_entries}/${report.retained_entries} 项 · ${report.rows.length} 个非零分布单元；该报告仅汇总本机留存副本。`;
    }

    function exportDistribution(format, button) {
      if (!ready(button) || !unchangedSnapshot()) return;
      const report = distributionData();
      if (!report.rows.length || !registryFilterState()) return;
      try {
        const started = downloadExport(format, report, 'subhub-report-share-registry-distribution', data => {
          const columns = ['row_type', 'template', 'source', 'state', 'count', 'date_utc',
            'previous_retained_date_utc', 'change_from_previous_retained_date',
            'full', 'summary', 'risk', 'changes', 'sent', 'received', 'active', 'inactive', 'total'];
          const rows = [
            ...data.rows.map(row => ({ row_type: 'distribution', ...row })),
            ...data.daily_rows.map(row => ({ row_type: 'daily_retention', ...row })),
          ];
          const metadata = ['schema', 'version', 'scope', 'filtered_entries', 'retained_entries',
            'filters_applied', 'selected_scope', 'counts_only', 'daily_summary_json'];
          return `\ufeff${[...metadata, ...columns].join(',')}\r\n` + rows.map(row => [
            data.schema, data.version, data.scope, data.filtered_entries, data.retained_entries,
            data.filters_applied, data.selected_scope, data.counts_only, JSON.stringify(data.daily_summary),
            ...columns.map(column => row[column] ?? ''),
          ].map(csvCell).join(',')).join('\r\n') + '\r\n';
        });
        distributionStatus.textContent = started
          ? `已发起 ${format.toUpperCase()} 分布及 UTC 留存日趋势下载；仅含当前筛选的分类、计数及相邻有留存日变化，不含备注、分享码或账号。`
          : '当前浏览器不支持文件下载。';
      } catch {
        distributionStatus.textContent = '分布统计导出失败，请检查浏览器下载权限后重试。';
      }
    }

    function captureFilterView() {
      const criteria = registryFilterState();
      if (!criteria) return null;
      return { source: sourceFilter.value, state: stateFilter.value, template: criteria.template, group: groupFilter.value,
        selection: criteria.selection, sort: sortFilter.value, search_mode: searchMode.value,
        from_date_utc: fromDate.value, to_date_utc: toDate.value };
    }

    function validFilterViewFilters(filters) {
      if (!filters) return false;
      const keys = Object.keys(filters).sort().join(',');
      const legacy = keys === 'from_date_utc,search_mode,selection,sort,source,state,template,to_date_utc';
      const grouped = keys === 'from_date_utc,group,search_mode,selection,sort,source,state,template,to_date_utc';
      if (!legacy && !grouped) return false;
      const from = filters.from_date_utc === '' ? null : registryDateValue(filters.from_date_utc);
      const to = filters.to_date_utc === '' ? null : registryDateValue(filters.to_date_utc);
      const group = legacy ? 'all' : filters.group;
      return ['all', 'sent', 'received'].includes(filters.source) &&
        ['all', 'active', 'inactive'].includes(filters.state) &&
        (filters.template === 'all' || REPORT_TEMPLATES.has(filters.template)) &&
        typeof group === 'string' && group.length <= 40 &&
        (group === 'all' || group === '' || safeReportTemplateName(group) === group) &&
        ['all', 'selected', 'unselected'].includes(filters.selection) &&
        ['saved', 'newest', 'name'].includes(filters.sort) && ['all', 'any'].includes(filters.search_mode) &&
        (filters.from_date_utc === '' || Number.isFinite(from)) &&
        (filters.to_date_utc === '' || Number.isFinite(to)) &&
        !(from !== null && to !== null && from > to);
    }

    function validFilterViewEntries(value) {
      return Array.isArray(value) && value.length <= filterViewLimit && value.every(entry =>
        entry && Object.keys(entry).sort().join(',') === 'filters,name' && typeof entry.name === 'string' &&
        safeReportTemplateName(entry.name) === entry.name && entry.name.length > 0 &&
        validFilterViewFilters(entry.filters)) &&
        new Set(value.map(entry => entry.name.toLocaleLowerCase())).size === value.length;
    }

    function parseFilterViewBundle(value) {
      if (typeof value !== 'string' || value.length > filterViewBundleLimit) return null;
      try {
        const data = JSON.parse(value.trim());
        if (!data || Object.keys(data).sort().join(',') !== 'entries,schema,version' ||
            data.schema !== filterViewBundleSchema || data.version !== 1 ||
            !validFilterViewEntries(data.entries) || !data.entries.length) return null;
        return data.entries.map(entry => ({ name: entry.name,
          filters: { ...entry.filters, group: entry.filters.group ?? 'all' } }));
      } catch {
        return null;
      }
    }

    function parseFilterViewTransfer(value) {
      if (typeof value !== 'string' || value.length > filterViewShareLimit) return null;
      try {
        const data = JSON.parse(value.trim());
        if (!data || Object.keys(data).sort().join(',') !== 'filters,name,schema' ||
            data.schema !== filterViewShareSchema || typeof data.name !== 'string' ||
            safeReportTemplateName(data.name) !== data.name || !data.name || !validFilterViewFilters(data.filters)) return null;
        return { name: data.name, filters: { ...data.filters, group: data.filters.group ?? 'all' } };
      } catch {
        return null;
      }
    }

    function describeFilterView(filters) {
      const source = { all: '全部来源', sent: '本机生成', received: '收到的' }[filters.source];
      const state = { all: '全部状态', active: '本机有效', inactive: '本机停用' }[filters.state];
      const template = filters.template === 'all' ? '全部模板' : REPORT_TEMPLATES.get(filters.template)?.label || '无效模板';
      const group = filters.group === undefined || filters.group === 'all' ? '全部分组'
        : filters.group === '' ? '未分组' : filters.group;
      const selection = { all: '全部选择范围', selected: '仅已选', unselected: '仅未选' }[filters.selection];
      const sort = { saved: '收录顺序', newest: '最近收录', name: '备注名称' }[filters.sort];
      const searchModeLabel = filters.search_mode === 'any' ? '任一备注词' : '全部备注词';
      const dates = filters.from_date_utc || filters.to_date_utc
        ? `${filters.from_date_utc || '不限'} 至 ${filters.to_date_utc || '不限'} UTC` : '不限日期';
      return `来源 ${source} · 状态 ${state} · 模板 ${template} · 分组 ${group} · 选择 ${selection} · 日期 ${dates} · 排序 ${sort} · 匹配 ${searchModeLabel}`;
    }

    function describeFilterViewChanges(before, after) {
      const labels = { source: '来源', state: '状态', template: '模板', group: '分组', selection: '批量选择',
        sort: '排序', search_mode: '备注匹配', from_date_utc: '开始日期', to_date_utc: '结束日期' };
      const oldValues = { ...before, group: before.group ?? 'all' };
      const newValues = { ...after, group: after.group ?? 'all' };
      const pretty = (key, value) => {
        const options = {
          source: { all: '全部来源', sent: '本机生成', received: '收到的' },
          state: { all: '全部状态', active: '本机有效', inactive: '本机停用' },
          template: { all: '全部模板', ...Object.fromEntries([...REPORT_TEMPLATES].map(([id, item]) => [id, item.label])) },
          group: { all: '全部分组', '': '未分组' },
          selection: { all: '全部选择范围', selected: '仅已选', unselected: '仅未选' },
          sort: { saved: '收录顺序', newest: '最近收录', name: '备注名称' },
          search_mode: { all: '包含所有词', any: '包含任一词' },
        };
        return options[key]?.[value] ?? value ?? '不限';
      };
      return Object.keys(labels).filter(key => oldValues[key] !== newValues[key])
        .map(key => `${labels[key]}：${pretty(key, oldValues[key]) || '不限'} → ${pretty(key, newValues[key]) || '不限'}`);
    }

    function renderFilterViews(locked = false) {
      locked = locked || !filterViewKey || filterViewSnapshot === undefined || !current();
      const selectedName = filterViewPicker.value;
      filterViewPicker.replaceChildren(...[['', filterViewEntries.length ? '选择已保存视图' : '暂无筛选视图'],
        ...filterViewEntries.map(entry => [entry.name, entry.name])].map(([value, label]) => {
        const option = create('option');
        option.value = value;
        option.textContent = label;
        return option;
      }));
      filterViewPicker.value = filterViewEntries.some(entry => entry.name === selectedName) ? selectedName : '';
      const selectedView = filterViewEntries.find(entry => entry.name === filterViewPicker.value);
      const currentFilters = captureFilterView();
      if (pendingFilterViewUpdate && (pendingFilterViewUpdate.name !== filterViewPicker.value ||
          JSON.stringify(currentFilters) !== pendingFilterViewUpdate.after)) {
        pendingFilterViewUpdate = null;
        filterViewMessage = '当前筛选或所选视图已变化；更新预览已取消，请重新预览。';
      }
      const changes = selectedView && currentFilters ? describeFilterViewChanges(selectedView.filters, currentFilters) : [];
      filterViewPreview.textContent = pendingFilterViewUpdate && selectedView
        ? `更新预览“${selectedView.name}”：${changes.length ? changes.join('；') : '无字段变化'}。再次按“确认更新所选视图”后保存；此预览不包含备注搜索词。`
        : selectedView
          ? `应用前预览“${selectedView.name}”：${describeFilterView(selectedView.filters)}。${changes.length ? ` 当前筛选与视图有 ${changes.length} 项差异；可预览后更新。` : ' 当前筛选与视图相同。'}备注搜索词不包含在视图内，应用时会清空。`
          : '选择已保存视图后可先核对其来源、状态、模板、日期、批量选择和排序范围；确认应用前不会改变当前筛选。';
      const name = safeReportTemplateName(filterViewName.value);
      const duplicate = filterViewEntries.some(entry => entry.name.toLocaleLowerCase() === name.toLocaleLowerCase());
      const criteria = captureFilterView();
      filterViewName.disabled = locked;
      filterViewPicker.disabled = locked || !filterViewEntries.length;
      filterViewSave.disabled = locked || !criteria || !name || name !== filterViewName.value.trim() || duplicate ||
        filterViewEntries.length >= filterViewLimit;
      filterViewApply.disabled = locked || !filterViewEntries.some(entry => entry.name === filterViewPicker.value);
      filterViewUpdate.disabled = locked || !selectedView || !currentFilters || !changes.length && !pendingFilterViewUpdate;
      filterViewUpdate.textContent = pendingFilterViewUpdate ? '确认更新所选视图' : '预览更新所选视图';
      filterViewDelete.disabled = locked || !filterViewEntries.some(entry => entry.name === filterViewPicker.value);
      filterViewDelete.textContent = pendingFilterViewDelete ? '再次确认删除视图' : '删除筛选视图';
      filterViewRefresh.disabled = !filterViewKey || !current();
      filterViewTransfer.disabled = locked;
      filterViewTransferMode.disabled = locked;
      filterViewTransferExport.disabled = locked || !selectedView;
      filterViewTransferPreview.disabled = locked || !filterViewTransfer.value.trim() || filterViewTransfer.value.length > filterViewShareLimit;
      filterViewTransferApply.disabled = locked || !pendingFilterViewTransfer?.hasChanges;
      filterViewTransferStatus.textContent = pendingFilterViewTransfer?.message || filterViewTransferStatus.textContent ||
        '导出仅包含选中视图；导入内容须严格匹配字段并通过本机容量校验。';
      renderFilterViewBundle(locked);
      filterViewStatus.textContent = filterViewMessage || (locked
        ? '本机筛选视图不可用或当前账号不可用；现有存档不会被覆盖。'
        : `本机保存 ${filterViewEntries.length}/${filterViewLimit} 个结构化视图；备注搜索词和分享码不会保存。`);
    }

    function readFilterViews(message = '') {
      try {
        if (!filterViewKey) throw new Error();
        filterViewSnapshot = globalThis.localStorage.getItem(filterViewKey);
        if (filterViewSnapshot === null) filterViewEntries = [];
        else {
          if (typeof filterViewSnapshot !== 'string' || filterViewSnapshot.length > filterViewSize) throw new Error();
          const data = JSON.parse(filterViewSnapshot);
          if (!data || Object.keys(data).sort().join(',') !== 'entries,schema' ||
              data.schema !== filterViewSchema || !validFilterViewEntries(data.entries)) throw new Error();
          filterViewEntries = data.entries;
        }
        filterViewMessage = message;
      } catch {
        filterViewEntries = [];
        filterViewSnapshot = undefined;
        filterViewMessage = '筛选视图存档无效或不可读取；已锁定写入以保护原数据。';
      }
      pendingFilterViewDelete = '';
      pendingFilterViewUpdate = null;
      pendingFilterViewTransfer = null;
      pendingFilterViewBundle = null;
      filterViewBundleSelection.clear();
      filterViewBundleMessage = message;
      if (message) filterViewTransferStatus.textContent = message;
      renderFilterViews(!filterViewKey || filterViewSnapshot === undefined || !current());
    }

    function writeFilterViews(next, selection, message) {
      const serialized = JSON.stringify({ schema: filterViewSchema, entries: next });
      if (!validFilterViewEntries(next) || serialized.length > filterViewSize) {
        filterViewMessage = '筛选视图数据无效或超出安全容量；原存档保持不变。';
        renderFilterViews(false);
        return false;
      }
      try {
        if (!filterViewKey || filterViewSnapshot === undefined ||
            globalThis.localStorage.getItem(filterViewKey) !== filterViewSnapshot) {
          readFilterViews('检测到其他标签页更新筛选视图；已载入最新版本，本次未覆盖。');
          return false;
        }
        globalThis.localStorage.setItem(filterViewKey, serialized);
      } catch {
        filterViewMessage = '筛选视图写入失败；原存档保持不变，请检查浏览器存储权限。';
        renderFilterViews(false);
        return false;
      }
      filterViewSnapshot = serialized;
      filterViewEntries = next;
      filterViewMessage = message;
      filterViewBundleMessage = message;
      pendingFilterViewDelete = '';
      pendingFilterViewUpdate = null;
      pendingFilterViewTransfer = null;
      pendingFilterViewBundle = null;
      for (const name of filterViewBundleSelection) {
        if (!next.some(entry => entry.name === name)) filterViewBundleSelection.delete(name);
      }
      if (selection) filterViewPicker.value = selection;
      renderFilterViews(false);
      return true;
    }

    function renderFilterViewBundle(locked = false) {
      locked = locked || !filterViewKey || filterViewSnapshot === undefined || !current();
      for (const name of filterViewBundleSelection) {
        if (!filterViewEntries.some(entry => entry.name === name)) filterViewBundleSelection.delete(name);
      }
      filterViewBundleExportChoices.replaceChildren(...filterViewEntries.map(entry => {
        const label = create('label');
        const checkbox = create('input');
        checkbox.type = 'checkbox';
        checkbox.value = entry.name;
        checkbox.checked = filterViewBundleSelection.has(entry.name);
        checkbox.disabled = locked;
        checkbox.dataset.sourceCardRead = 'share-registry-filter-bundle-export-pick';
        checkbox.setAttribute('aria-label', `加入迁移包 ${entry.name}`);
        const text = create('span');
        text.textContent = `${entry.name} · ${describeFilterView(entry.filters)}`;
        label.append(checkbox, text);
        checkbox.addEventListener('change', () => {
          if (!ready(checkbox)) return;
          if (checkbox.checked) filterViewBundleSelection.add(entry.name);
          else filterViewBundleSelection.delete(entry.name);
          renderFilterViews(false);
          filterViewBundleExportChoices.querySelectorAll('[data-source-card-read="share-registry-filter-bundle-export-pick"]')
            .find(item => item.value === entry.name)?.focus();
        });
        return label;
      }));
      const selectedNames = [...pendingFilterViewBundle?.selectedNames || []];
      const selectedInputs = [...filterViewBundlePreview.querySelectorAll('[data-source-card-read="share-registry-filter-bundle-import-pick"]')]
        .filter(input => input.checked).map(input => input.value);
      if (pendingFilterViewBundle && (pendingFilterViewBundle.code !== filterViewBundleInput.value.trim() ||
          pendingFilterViewBundle.mode !== filterViewBundleMode.value || pendingFilterViewBundle.snapshot !== filterViewSnapshot ||
          JSON.stringify(selectedNames) !== JSON.stringify(selectedInputs))) pendingFilterViewBundle = null;
      const selectedCount = filterViewBundleSelection.size;
      filterViewBundleSelectAll.disabled = locked || !filterViewEntries.length || selectedCount === filterViewEntries.length;
      filterViewBundleSelectNone.disabled = locked || !selectedCount;
      filterViewBundleExport.disabled = locked || !selectedCount;
      filterViewBundleInput.disabled = locked;
      filterViewBundleMode.disabled = locked;
      filterViewBundlePreviewButton.disabled = locked || !filterViewBundleInput.value.trim() ||
        filterViewBundleInput.value.length > filterViewBundleLimit;
      filterViewBundleApply.disabled = locked || !pendingFilterViewBundle?.valid || !pendingFilterViewBundle?.hasChanges;
      if (pendingFilterViewBundle) renderFilterViewBundlePreview(pendingFilterViewBundle.incoming,
        pendingFilterViewBundle.code, pendingFilterViewBundle.selectedNames);
      else filterViewBundlePreview.replaceChildren();
      filterViewBundleStatus.textContent = pendingFilterViewBundle?.message || filterViewBundleMessage ||
        (locked ? '本机筛选视图不可用；迁移包未读取或写入。'
          : `已保存 ${filterViewEntries.length}/${filterViewLimit} 个视图；已选 ${selectedCount} 个供导出。导入须先预览并再次确认。`);
    }

    function renderFilterViewBundlePreview(incoming, code, selectedNames) {
      const selected = new Set(selectedNames);
      const next = filterViewEntries.map(entry => ({ ...entry }));
      let added = 0;
      let replaced = 0;
      let kept = 0;
      let skipped = 0;
      const lines = incoming.map(entry => {
        const included = selected.has(entry.name);
        const index = next.findIndex(item => item.name.toLocaleLowerCase() === entry.name.toLocaleLowerCase());
        let outcome = '未选择';
        if (included && index < 0) {
          next.push(entry);
          added++;
          outcome = '新增';
        } else if (included && filterViewBundleMode.value === 'replace') {
          next[index] = entry;
          replaced++;
          outcome = '替换本机同名项';
        } else if (included && index >= 0) {
          kept++;
          outcome = '保留本机同名项';
        } else skipped++;
        const label = create('label');
        const checkbox = create('input');
        checkbox.type = 'checkbox';
        checkbox.value = entry.name;
        checkbox.checked = included;
        checkbox.dataset.sourceCardRead = 'share-registry-filter-bundle-import-pick';
        checkbox.setAttribute('aria-label', `从迁移包导入视图 ${entry.name}`);
        const detail = create('span');
        const existing = filterViewEntries.find(item => item.name.toLocaleLowerCase() === entry.name.toLocaleLowerCase());
        detail.textContent = `${entry.name} · ${outcome} · 包含：${describeFilterView(entry.filters)}${existing ? ` · 本机：${describeFilterView(existing.filters)}` : ''}`;
        label.append(checkbox, detail);
        checkbox.addEventListener('change', () => {
          if (!ready(checkbox)) return;
          const names = [...filterViewBundlePreview.querySelectorAll('[data-source-card-read="share-registry-filter-bundle-import-pick"]')]
            .filter(item => item.checked).map(item => item.value);
          renderFilterViewBundlePreview(incoming, code, names);
          renderFilterViews(false);
          filterViewBundlePreview.querySelectorAll('[data-source-card-read="share-registry-filter-bundle-import-pick"]')
            .find(item => item.value === entry.name)?.focus();
        });
        return label;
      });
      const serialized = JSON.stringify({ schema: filterViewSchema, entries: next });
      const valid = selected.size > 0 && validFilterViewEntries(next) && serialized.length <= filterViewSize;
      const hasChanges = added + replaced > 0;
      const heading = create('strong');
      heading.textContent = `选择 ${selected.size}/${incoming.length} 个 · 预计新增 ${added}、替换 ${replaced}、保留同名 ${kept}、跳过 ${skipped} · 导入后 ${next.length}/${filterViewLimit} 个`;
      const choices = create('fieldset');
      const legend = create('legend');
      legend.textContent = '逐项选择迁移内容';
      choices.append(legend, ...lines);
      filterViewBundlePreview.replaceChildren(heading, choices);
      let message = '';
      if (!selected.size) message = '至少选择一个导入视图；本机未更改。';
      else if (!valid) message = `合并结果无效、超过 ${filterViewLimit} 项或超出本机存储容量；减少选择后重试。`;
      else if (!hasChanges) message = '所选项目按当前同名取舍不会改变本机视图；本机未更改。';
      else message = `请核对 ${selected.size} 项筛选范围及隐私敏感的分组名；确认前不写入本机。`;
      pendingFilterViewBundle = { incoming, code, mode: filterViewBundleMode.value, snapshot: filterViewSnapshot,
        selectedNames: incoming.filter(entry => selected.has(entry.name)).map(entry => entry.name), next,
        valid, hasChanges, message };
    }

    function renderRegistryFilters(locked) {
      const selectedGroup = groupFilter.value;
      const groups = [...new Set(entries.map(entry => entry.group).filter(Boolean))].sort((left, right) => left.localeCompare(right, 'zh-CN'));
      if (selectedGroup !== 'all' && selectedGroup !== '' && safeReportTemplateName(selectedGroup) === selectedGroup && !groups.includes(selectedGroup)) {
        groups.push(selectedGroup);
        groups.sort((left, right) => left.localeCompare(right, 'zh-CN'));
      }
      groupFilter.replaceChildren(...[['all', '全部分组'], ['', '未分组'], ...groups.map(group => [group, group])]
        .map(([value, text]) => {
          const option = create('option');
          option.value = value;
          option.textContent = text;
          return option;
        }));
      groupFilter.value = selectedGroup === 'all' || selectedGroup === '' || groups.includes(selectedGroup) ? selectedGroup : 'all';
      renderFilterViews(locked || !filterViewKey || filterViewSnapshot === undefined);
      const chips = [];
      const appendChip = (text, clear, target) => {
        const button = create('button');
        button.type = 'button';
        button.className = 'btn btn-ghost btn-sm';
        button.textContent = `移除：${text}`;
        button.disabled = locked;
        button.dataset.sourceCardRead = 'share-registry-filter-chip';
        button.addEventListener('click', () => {
          if (!ready(button)) return;
          clear();
          render('已移除一项筛选；隐藏项的批量选择仍保留。', list.value, name.value);
          target.focus();
        });
        chips.push(button);
      };
      for (const word of [...new Set(search.value.trim().split(/\s+/).filter(Boolean))]) {
        appendChip(`备注 ${word}`, () => {
          search.value = search.value.trim().split(/\s+/).filter(value => value !== word).join(' ');
        }, search);
      }
      for (const [control, defaultValue, label] of [[sourceFilter, 'all', '来源'], [stateFilter, 'all', '状态'],
        [templateFilter, 'all', '模板'], [selectionFilter, 'all', '批量选择'], [groupFilter, 'all', '分组'],
        [dateWindow, 'all', '日期快捷范围'], [fromDate, '', '开始日期'], [toDate, '', '结束日期']]) {
        if (control.value !== defaultValue) appendChip(`${label} ${control.value}`, () => { control.value = defaultValue; }, control);
      }
      if (searchMode.value !== 'all') appendChip('任一词匹配', () => { searchMode.value = 'all'; }, searchMode);
      if (sortFilter.value !== 'saved') appendChip(`排序 ${sortFilter.value}`, () => { sortFilter.value = 'saved'; }, sortFilter);
      filterChips.replaceChildren(...chips);
      clearFilters.disabled = locked || !chips.length && searchMode.value === 'all' && sortFilter.value === 'saved';
      const visible = filteredEntries();
      const sent = visible.filter(entry => entry.source === 'sent').length;
      const active = visible.filter(entry => !entry.inactive).length;
      filterBreakdownRows.replaceChildren(...[...REPORT_TEMPLATES].flatMap(([template, definition]) =>
        ['sent', 'received'].flatMap(source => [false, true].map(inactive => {
          const count = visible.filter(entry => registryTemplate(entry) === template && entry.source === source && entry.inactive === inactive).length;
          const item = create('li');
          item.dataset.template = template;
          item.dataset.source = source;
          item.dataset.state = inactive ? 'inactive' : 'active';
          item.textContent = `${definition.label} · ${source === 'sent' ? '本机生成' : '收到'} · ${inactive ? '已停用' : '有效'}：${count}`;
          return item;
        }))));
      filterBreakdown.hidden = !visible.length;
      const selectionLabel = selectionFilter.value === 'selected' ? '仅看已选' : selectionFilter.value === 'unselected' ? '仅看未选' : '全部选择状态';
      const groupLabel = groupFilter.value === 'all' ? '全部分组' : groupFilter.value || '未分组';
      const dateWindowText = { '7d': '最新收录日起 7 个 UTC 日', '30d': '最新收录日起 30 个 UTC 日', custom: '自定义收录日期' }[dateWindow.value] || '全部收录日期';
      filterSummary.textContent = registryFilterState()
        ? `筛选命中 ${visible.length}/${entries.length} 项 · 本机生成 ${sent} · 收到 ${visible.length - sent} · 有效 ${active} · 停用 ${visible.length - active} · ${selectionLabel} · ${groupLabel} · ${dateWindowText}（总选择 ${bulkSelectionState.size}）。多词${searchMode.value === 'all' ? '全部' : '任一'}匹配，仅检索备注，不检索分享码内容。`
        : '筛选无效，不显示匹配统计；请修正或清除条件。';
    }

    function unchangedSnapshot() {
      let unchanged = false;
      try { unchanged = snapshot !== undefined && globalThis.localStorage.getItem(key) === snapshot; } catch {}
      if (unchanged) return true;
      read('检测到其他标签页更新；请核对最新列表后重新选择。');
      return false;
    }

    function unchangedFilterViews() {
      let unchanged = false;
      try { unchanged = filterViewSnapshot !== undefined && globalThis.localStorage.getItem(filterViewKey) === filterViewSnapshot; } catch {}
      if (unchanged) return true;
      readFilterViews('检测到其他标签页更新筛选视图；已载入最新版本，请重新选择。');
      return false;
    }

    function renderBulkChoices() {
      const available = new Set(entries.map(entry => entry.name));
      bulkSelectionState = new Set([...bulkSelectionState].filter(entryName => available.has(entryName)));
      const visible = filteredEntries();
      bulkChoices.replaceChildren(...visible.map(entry => {
        const label = create('label');
        const checkbox = create('input');
        checkbox.type = 'checkbox';
        checkbox.value = entry.name;
        checkbox.checked = bulkSelectionState.has(entry.name);
        checkbox.dataset.sourceCardRead = 'share-registry-pick';
        const text = create('span');
        text.textContent = `${entry.name} · ${entry.source === 'sent' ? '本机生成' : '收到'} · ${entry.inactive ? '已停用' : '有效'}`;
        label.append(checkbox, text);
        checkbox.addEventListener('change', () => {
          if (!current() || !checkbox.isConnected || !unchangedSnapshot()) return;
          const changedName = checkbox.value;
          if (checkbox.checked) bulkSelectionState.add(entry.name);
          else bulkSelectionState.delete(entry.name);
          pendingBulk = null;
          if (selectionFilter.value === 'all') sync('批量选择已更新；尚未修改本机分享码库。');
          else {
            renderBulkChoices();
            sync('批量选择已更新并按当前范围重新筛选。');
            const focused = [...bulkChoices.querySelectorAll('[data-source-card-read="share-registry-pick"]')]
              .find(input => input.value === changedName);
            (focused || selectionFilter).focus();
          }
        });
        return label;
      }));
      bulkSelection.hidden = entries.length === 0;
      bulkSelectionStatus.textContent = `当前筛选显示 ${visible.length}/${entries.length} 项；已选 ${bulkSelectionState.size} 项（含可能隐藏的已选项）。停用或删除只修改本机列表，不会撤回接收方已取得的副本，副本仍可使用；没有服务端撤回操作。`;
    }

    function removeSelected() {
      const selectedNames = entries.filter(entry => bulkSelectionState.has(entry.name)).map(entry => entry.name);
      if (!ready(bulkDelete) || !selectedNames.length || !unchangedSnapshot()) return;
      if (pendingBulk?.action !== 'delete') {
        pendingBulk = { snapshot, names: selectedNames, action: 'delete' };
        sync(`再次确认仅从本机删除 ${selectedNames.length} 个分享码：${selectedNames.join('、')}。接收方已取得的副本仍可使用，没有服务端撤回操作。`);
        return;
      }
      if (pendingBulk.snapshot !== snapshot || JSON.stringify(pendingBulk.names) !== JSON.stringify(selectedNames) || !unchangedSnapshot()) {
        pendingBulk = null;
        sync('本机列表或批量选择已变化；删除已取消，请重新预览。');
        return;
      }
      const removed = pendingBulk.names.length;
      pendingBulk = null;
      bulkSelectionState.clear();
      save(entries.filter(entry => !selectedNames.includes(entry.name)), '',
        `已仅从本机删除 ${removed} 个分享码；接收方已取得的副本仍可使用，没有服务端撤回操作。`,
        entries.filter(entry => selectedNames.includes(entry.name)).map(entry => activityEvent('delete', entry)));
    }

    function changeSelectedStatus(deactivate) {
      const selectedEntries = entries.filter(entry => bulkSelectionState.has(entry.name) && entry.inactive !== deactivate);
      const action = deactivate ? 'deactivate' : 'activate';
      const button = deactivate ? bulkDeactivate : bulkActivate;
      if (!ready(button) || !selectedEntries.length || !unchangedSnapshot()) return;
      const selectedNames = selectedEntries.map(entry => entry.name);
      if (pendingBulk?.action !== action) {
        pendingBulk = { snapshot, names: selectedNames, action };
        sync(deactivate
          ? `再次确认仅在本机停用 ${selectedNames.length} 个分享码：${selectedNames.join('、')}。接收方已取得的副本仍可使用，没有服务端撤回操作。`
          : `再次确认仅在本机恢复 ${selectedNames.length} 个分享码：${selectedNames.join('、')}。接收方副本仍独立可用。`);
        return;
      }
      if (pendingBulk.snapshot !== snapshot || JSON.stringify(pendingBulk.names) !== JSON.stringify(selectedNames) || !unchangedSnapshot()) {
        pendingBulk = null;
        sync('本机列表、选择或状态已变化；批量状态操作已取消，请重新预览。');
        return;
      }
      const changed = selectedNames.length;
      pendingBulk = null;
      bulkSelectionState.clear();
      save(entries.map(entry => selectedNames.includes(entry.name) ? { ...entry, inactive: deactivate } : entry), '',
        deactivate
          ? `已仅在本机停用 ${changed} 个分享码；接收方已取得的副本仍可使用，没有服务端撤回操作。`
          : `已仅在本机恢复 ${changed} 个分享码；接收方副本仍独立可用。`,
        selectedEntries.map(entry => activityEvent(action, entry)));
    }

    function changeSelectedGroup(clearGroup) {
      const cleanGroup = clearGroup ? '' : safeReportTemplateName(groupName.value);
      if (!clearGroup && (!cleanGroup || cleanGroup !== groupName.value.trim())) {
        bulkSelectionStatus.textContent = '请填写有效分组名（1–40 字）；未更改本机分享码。';
        groupName.setAttribute('aria-invalid', 'true');
        return;
      }
      groupName.setAttribute('aria-invalid', 'false');
      const selectedEntries = entries.filter(entry => bulkSelectionState.has(entry.name) && (entry.group || '') !== cleanGroup);
      const action = clearGroup ? 'ungroup' : 'group';
      const button = clearGroup ? groupClear : groupAssign;
      if (!ready(button) || !selectedEntries.length || !unchangedSnapshot()) return;
      const selectedNames = selectedEntries.map(entry => entry.name);
      if (pendingBulk?.action !== action || pendingBulk.group !== cleanGroup) {
        pendingBulk = { snapshot, names: selectedNames, action, group: cleanGroup };
        sync(`将${clearGroup ? '移出分组' : `移入“${cleanGroup}”`} ${selectedNames.length} 个本机分享码；再次确认后只改本机标签。`);
        return;
      }
      if (pendingBulk.snapshot !== snapshot || pendingBulk.group !== cleanGroup ||
          JSON.stringify(pendingBulk.names) !== JSON.stringify(selectedNames) || !unchangedSnapshot()) {
        pendingBulk = null;
        sync('分组、选择或本机存档已变化；旧预览已取消，请重新核对。');
        return;
      }
      const selected = new Set(selectedNames);
      pendingBulk = null;
      const next = entries.map(entry => {
        if (!selected.has(entry.name)) return entry;
        if (!cleanGroup) {
          const { group, ...rest } = entry;
          return rest;
        }
        return { ...entry, group: cleanGroup };
      });
      save(next, list.value, `已${clearGroup ? '从分组移出' : `整理到“${cleanGroup}”`} ${selectedNames.length} 个分享码；分享码内容未更改。`,
        selectedEntries.map(entry => activityEvent('group', entry)));
    }

    function sync(message = '') {
      const locked = !key || snapshot === undefined || !current();
      const entry = selected();
      if (pendingOldShareAction && !pendingOldShareAction.endsWith(`:${entry?.name || ''}`)) pendingOldShareAction = '';
      const clean = safeReportTemplateName(name.value);
      const share = candidate();
      const filterState = registryFilterState();
      summary.textContent = `分享码管理 · ${entries.length}/${REPORT_SHARE_REGISTRY_LIMIT}`;
      list.disabled = locked || !entries.length;
      search.disabled = sourceFilter.disabled = stateFilter.disabled = sortFilter.disabled = templateFilter.disabled = selectionFilter.disabled = groupFilter.disabled = dateWindow.disabled = locked;
      searchMode.disabled = locked;
      fromDate.disabled = toDate.disabled = locked;
      name.disabled = locked;
      const cleanGroup = safeReportTemplateName(groupName.value);
      const selectedEntries = entries.filter(item => bulkSelectionState.has(item.name));
      groupName.disabled = locked;
      groupAssign.disabled = locked || cleanGroup !== groupName.value.trim() || !cleanGroup ||
        !selectedEntries.some(item => (item.group || '') !== cleanGroup);
      groupAssign.textContent = pendingBulk?.action === 'group' ? '确认分组整理' : '预览分组整理';
      groupClear.disabled = locked || !selectedEntries.some(item => Boolean(item.group));
      groupClear.textContent = pendingBulk?.action === 'ungroup' ? '确认移出分组' : '预览移出分组';
      add.disabled = locked || !share || !clean || clean !== name.value.trim() || entries.length >= REPORT_SHARE_REGISTRY_LIMIT ||
        entries.some(item => item.name.toLocaleLowerCase() === clean.toLocaleLowerCase());
      rename.disabled = locked || !entry || !clean || clean !== name.value.trim() || clean === entry.name ||
        entries.some(item => item !== entry && item.name.toLocaleLowerCase() === clean.toLocaleLowerCase());
      copy.disabled = preview.disabled = !entry || entry.inactive || !current();
      copy.textContent = pendingOldShareAction === `copy:${entry?.name || ''}` ? '再次确认复制旧分享码' : '复制所选分享码';
      preview.textContent = pendingOldShareAction === `preview:${entry?.name || ''}` ? '再次确认预览旧分享码' : '重新载入并预览';
      deactivate.disabled = remove.disabled = !entry || !current();
      deactivate.textContent = entry?.inactive ? '本机重新启用' : '本机停用';
      codeView.value = entry?.code || '';
      bulkDelete.disabled = locked || !filterState || !selectedEntries.length;
      bulkDelete.textContent = pendingBulk?.action === 'delete' ? '确认批量删除所选' : '批量删除所选';
      bulkDeactivate.disabled = locked || !filterState || !selectedEntries.some(item => !item.inactive);
      bulkDeactivate.textContent = pendingBulk?.action === 'deactivate' ? '确认批量停用' : '批量本机停用';
      bulkActivate.disabled = locked || !filterState || !selectedEntries.some(item => item.inactive);
      bulkActivate.textContent = pendingBulk?.action === 'activate' ? '确认批量恢复' : '批量本机恢复';
      bulkCancel.hidden = bulkCancel.disabled = !pendingBulk;
      selectAll.textContent = `全选当前筛选 (${filteredEntries().length})`;
      selectAll.disabled = locked || !filteredEntries().some(item => !bulkSelectionState.has(item.name));
      clearSelection.disabled = locked || bulkSelectionState.size === 0;
      syncBatchRename(locked);
      renderRegistryFilters(locked);
      renderDistribution();
      bulkSelectionStatus.textContent = `当前筛选显示 ${filteredEntries().length}/${entries.length} 项；已选 ${bulkSelectionState.size} 项（含可能隐藏的已选项）。停用仅限本机，不会撤回已分享代码。`;
      shareExpiryNotice.textContent = entry
        ? `本机收录：${shareRegistryAgePrompt(entry).trim()}模板码是可复制的配置文本，不含服务器端有效期或撤回能力。`
        : '模板码是可复制的配置文本；本机收录时间只说明本机保存了多久，不能证明对方是否已过期。';
      status.textContent = locked ? '本机分享码库不可用；原数据保留且不会被覆盖。' : !filterState
        ? '筛选条件无效（日期范围无效、模板类型或过滤值无效）；修正或清除条件后才能查看和批量操作。' : message ||
        (entry ? `${entry.source === 'sent' ? '本机生成' : '收到'} · ${new Date(entry.saved_at_utc).toISOString().replace('T', ' ').replace('.000Z', ' UTC')} · ${entry.inactive ? '本机已停用' : '本机有效'}${pendingOldShareAction ? ' · 已要求再次确认旧码操作' : ''}`
          : '选择分享码可查看本机记录、再次复制或预览。');
    }

    function render(message = '', selection = list.value, draftName = null) {
      const visible = filteredEntries();
      const selectedEntry = entries.find(entry => entry.name === selection);
      const options = selectedEntry && !visible.includes(selectedEntry) ? [selectedEntry, ...visible] : visible;
      list.replaceChildren(...[['', visible.length ? '选择分享码' : entries.length ? '筛选无匹配项' : '暂无分享码'], ...options.map(entry => [entry.name,
        `${entry.inactive ? '已停用' : '有效'} · ${entry.source === 'sent' ? '本机生成' : '收到'} · ${entry.name}` +
          (shareRegistryAgeDays(entry) >= REPORT_SHARE_AGE_NOTICE_DAYS ? ` · 留存 ${shareRegistryAgeDays(entry)} 天（需核实，非到期判断）` : '') +
          `${!visible.includes(entry) ? '（已选，筛选外）' : ''}`])].map(([value, label]) => {
        const option = create('option');
        option.value = value;
        option.textContent = label;
        return option;
      }));
      list.value = entries.some(entry => entry.name === selection) ? selection : '';
      name.value = draftName === null ? list.value : draftName;
      pendingBulk = null;
      renderBulkChoices();
      sync(message);
    }

    search.addEventListener('input', () => { pendingBulk = null; render('已按备注筛选；隐藏项的批量选择仍保留。', list.value, name.value); });
    searchMode.addEventListener('change', () => render('已更改搜索词匹配方式；批量选择未更改。', list.value, name.value));
    sourceFilter.addEventListener('change', () => { pendingBulk = null; render('已按来源筛选；隐藏项的批量选择仍保留。', list.value, name.value); });
    stateFilter.addEventListener('change', () => { pendingBulk = null; render('已按本机状态筛选；隐藏项的批量选择仍保留。', list.value, name.value); });
    sortFilter.addEventListener('change', () => { pendingBulk = null; render('已更新分享码排序；批量选择保持不变。', list.value, name.value); });
    templateFilter.addEventListener('change', () => { pendingBulk = null; render('已按报告模板类型筛选；隐藏项的批量选择仍保留。', list.value, name.value); });
    selectionFilter.addEventListener('change', () => {
      pendingBulk = null;
      renderBulkChoices();
      sync('已按批量选择范围筛选；隐藏项的选择状态保持不变。');
    });
    groupFilter.addEventListener('change', () => {
      pendingBulk = null;
      render('已按本机分组过滤；隐藏项的批量选择仍保留。', list.value, name.value);
    });
    groupName.addEventListener('input', () => {
      pendingBulk = null;
      sync();
    });
    dateWindow.addEventListener('change', () => {
      if (ready(dateWindow)) applyRegistryDateWindow(dateWindow.value);
    });
    groupAssign.addEventListener('click', () => changeSelectedGroup(false));
    groupClear.addEventListener('click', () => changeSelectedGroup(true));
    for (const input of [fromDate, toDate]) {
      input.addEventListener('change', () => {
        pendingBulk = null;
        dateWindow.value = 'custom';
        render(registryFilterState() ? '已更新收录 UTC 日期范围；隐藏项的批量选择仍保留。' : '收录日期范围无效，请修正后继续。', list.value, name.value);
      });
      input.addEventListener('input', () => {
        if (!input.disabled) {
          dateWindow.value = 'custom';
          sync();
        }
      });
    }

    filterViewName.addEventListener('input', () => {
      pendingFilterViewDelete = '';
      filterViewMessage = '名称仅写入当前账号的本机筛选视图库。';
      renderFilterViews(false);
    });
    filterViewPicker.addEventListener('change', () => {
      pendingFilterViewDelete = '';
      pendingFilterViewUpdate = null;
      filterViewMessage = filterViewPicker.value ? `已选择“${filterViewPicker.value}”；应用前不会改变当前筛选。` : '';
      renderFilterViews(false);
    });
    filterViewSave.addEventListener('click', () => {
      const clean = safeReportTemplateName(filterViewName.value);
      const filters = captureFilterView();
      if (!ready(filterViewSave) || !filters || !clean || clean !== filterViewName.value.trim() ||
          filterViewEntries.length >= filterViewLimit || filterViewEntries.some(entry =>
            entry.name.toLocaleLowerCase() === clean.toLocaleLowerCase())) return;
      writeFilterViews([...filterViewEntries, { name: clean, filters }], clean,
        `已保存“${clean}”结构化筛选；备注搜索词未保存。`);
      filterViewSave.focus();
    });
    filterViewTransferExport.addEventListener('click', () => {
      const entry = filterViewEntries.find(item => item.name === filterViewPicker.value);
      if (!ready(filterViewTransferExport) || !entry || filterViewSnapshot === undefined || !unchangedFilterViews()) return;
      const exported = JSON.stringify({ schema: filterViewShareSchema, name: entry.name,
        filters: { ...entry.filters, group: entry.filters.group ?? 'all' } }, null, 2);
      if (exported.length > filterViewShareLimit) {
        filterViewTransferStatus.textContent = '视图 JSON 超出安全长度；未导出，请缩短组名或过滤条件。';
        return;
      }
      pendingFilterViewTransfer = null;
      filterViewTransfer.value = exported;
      filterViewTransferStatus.textContent = `已导出“${entry.name}”的筛选条件；文件不含备注搜索词、分享码、账号或分享码列表。`;
      renderFilterViews(false);
      filterViewTransfer.focus();
      filterViewTransfer.select?.();
    });
    filterViewTransfer.addEventListener('input', () => {
      pendingFilterViewTransfer = null;
      filterViewTransfer.setAttribute('aria-invalid', String(filterViewTransfer.value.length > filterViewShareLimit));
      filterViewTransferStatus.textContent = 'JSON 内容已变化；需重新预览导入。';
      renderFilterViews(false);
    });
    filterViewTransferMode.addEventListener('change', () => {
      pendingFilterViewTransfer = null;
      filterViewTransferStatus.textContent = '同名处理方式已变化；请重新预览导入。';
      renderFilterViews(false);
    });
    filterViewTransferPreview.addEventListener('click', () => {
      if (!ready(filterViewTransferPreview) || !unchangedFilterViews()) return;
      const imported = parseFilterViewTransfer(filterViewTransfer.value);
      if (!imported) {
        pendingFilterViewTransfer = null;
        filterViewTransfer.setAttribute('aria-invalid', 'true');
        filterViewTransferStatus.textContent = '筛选视图 JSON 无效、字段不符或超过安全长度；本机存档未更改。';
        renderFilterViews(false);
        return;
      }
      filterViewTransfer.setAttribute('aria-invalid', 'false');
      const existing = filterViewEntries.find(entry => entry.name.toLocaleLowerCase() === imported.name.toLocaleLowerCase());
      const mode = filterViewTransferMode.value;
      if (!['keep', 'replace'].includes(mode)) {
        filterViewTransferStatus.textContent = '同名处理方式无效；请重新选择。';
        return;
      }
      if (existing && mode === 'keep') {
        pendingFilterViewTransfer = { hasChanges: false, message: `预览“${imported.name}”：发现本机同名视图，按当前设置保留本机版本；未作任何更改。` };
        renderFilterViews(false);
        return;
      }
      if (!existing && filterViewEntries.length >= filterViewLimit) {
        pendingFilterViewTransfer = null;
        filterViewTransferStatus.textContent = `本机筛选视图已达 ${filterViewLimit} 项上限；请先删除一项再导入。`;
        renderFilterViews(false);
        return;
      }
      const next = existing
        ? filterViewEntries.map(entry => entry === existing ? imported : entry)
        : [...filterViewEntries, imported];
      if (!validFilterViewEntries(next)) {
        pendingFilterViewTransfer = null;
        filterViewTransferStatus.textContent = '合并结果无效；本机视图保持不变。';
        renderFilterViews(false);
        return;
      }
      const modeLabel = existing ? '替换本机同名视图' : '添加为新的本机视图';
      pendingFilterViewTransfer = { name: imported.name, next, mode, code: filterViewTransfer.value.trim(),
        snapshot: filterViewSnapshot, hasChanges: true,
        message: `导入预览“${imported.name}”：${modeLabel}。${describeFilterView(imported.filters)}。再次确认后仅写入本机筛选视图库。` };
      renderFilterViews(false);
      filterViewTransferApply.focus();
    });
    filterViewTransferApply.addEventListener('click', () => {
      const pendingImport = pendingFilterViewTransfer;
      if (!ready(filterViewTransferApply) || !pendingImport?.hasChanges) return;
      if (pendingImport.code !== filterViewTransfer.value.trim() || pendingImport.mode !== filterViewTransferMode.value ||
          pendingImport.snapshot !== filterViewSnapshot || !unchangedFilterViews()) {
        pendingFilterViewTransfer = null;
        filterViewTransferStatus.textContent = '导入内容、本机视图或同名处理方式已变化；旧预览取消，请重新读取并预览。';
        renderFilterViews(false);
        return;
      }
      if (writeFilterViews(pendingImport.next, pendingImport.name, `已导入“${pendingImport.name}”结构化筛选；当前筛选和分享码库未改变。`)) {
        filterViewTransfer.value = '';
        filterViewTransferStatus.textContent = `已导入“${pendingImport.name}”；本机分享码和当前筛选未改变。`;
        filterViewTransfer.focus();
      }
    });
    filterViewBundleSelectAll.addEventListener('click', () => {
      if (!ready(filterViewBundleSelectAll)) return;
      filterViewBundleSelection.clear();
      for (const entry of filterViewEntries) filterViewBundleSelection.add(entry.name);
      filterViewBundleMessage = `已选择 ${filterViewBundleSelection.size} 个本机视图供迁移包导出。`;
      renderFilterViews(false);
      filterViewBundleExport.focus();
    });
    filterViewBundleSelectNone.addEventListener('click', () => {
      if (!ready(filterViewBundleSelectNone)) return;
      filterViewBundleSelection.clear();
      filterViewBundleMessage = '已清除迁移包导出选择；本机视图未更改。';
      renderFilterViews(false);
      filterViewBundleSelectNone.focus();
    });
    filterViewBundleExport.addEventListener('click', () => {
      if (!ready(filterViewBundleExport) || !unchangedFilterViews()) return;
      const selected = filterViewEntries.filter(entry => filterViewBundleSelection.has(entry.name));
      if (!selected.length) return;
      const data = { schema: filterViewBundleSchema, version: 1,
        entries: selected.map(entry => ({ name: entry.name, filters: { ...entry.filters, group: entry.filters.group ?? 'all' } })) };
      if (!validFilterViewEntries(data.entries) || JSON.stringify(data).length > filterViewBundleLimit) {
        filterViewBundleMessage = `迁移包超过 ${filterViewBundleLimit} 字符或结构无效；本机视图未更改。`;
        filterViewBundleStatus.textContent = filterViewBundleMessage;
        return;
      }
      try {
        const started = downloadExport('json', data, 'subhub-share-filter-views');
        filterViewBundleMessage = started
          ? `已发起 ${selected.length} 个结构化筛选视图 JSON 包下载；不含备注搜索词、分享码或账号。`
          : '当前浏览器不支持迁移包下载。';
        filterViewBundleStatus.textContent = filterViewBundleMessage;
      } catch {
        filterViewBundleMessage = '迁移包下载失败；本机视图未更改，请检查浏览器下载权限。';
        filterViewBundleStatus.textContent = filterViewBundleMessage;
      }
    });
    filterViewBundleInput.addEventListener('input', () => {
      pendingFilterViewBundle = null;
      filterViewBundleInput.setAttribute('aria-invalid', String(filterViewBundleInput.value.length > filterViewBundleLimit));
      filterViewBundleMessage = '迁移包已修改；必须重新预览，旧预览不会应用。';
      renderFilterViews(false);
    });
    filterViewBundleMode.addEventListener('change', () => {
      pendingFilterViewBundle = null;
      filterViewBundleMessage = '同名取舍方式已变化；请重新预览迁移包。';
      renderFilterViews(false);
    });
    filterViewBundlePreviewButton.addEventListener('click', () => {
      if (!ready(filterViewBundlePreviewButton) || !unchangedFilterViews()) return;
      const code = filterViewBundleInput.value.trim();
      const incoming = parseFilterViewBundle(code);
      if (!incoming) {
        pendingFilterViewBundle = null;
        filterViewBundleInput.setAttribute('aria-invalid', 'true');
        filterViewBundleMessage = '迁移包 JSON 版本、字段、名称或筛选条件无效或超过长度；本机未更改。';
        filterViewBundleStatus.textContent = filterViewBundleMessage;
        renderFilterViews(false);
        return;
      }
      if (!['keep', 'replace'].includes(filterViewBundleMode.value)) {
        filterViewBundleMessage = '同名取舍方式无效；本机未更改。';
        filterViewBundleStatus.textContent = filterViewBundleMessage;
        return;
      }
      filterViewBundleInput.setAttribute('aria-invalid', 'false');
      renderFilterViewBundlePreview(incoming, code, incoming.map(entry => entry.name));
      renderFilterViews(false);
      filterViewBundlePreview.focus();
    });
    filterViewBundleApply.addEventListener('click', () => {
      const pendingImport = pendingFilterViewBundle;
      const checkedNames = [...filterViewBundlePreview.querySelectorAll('[data-source-card-read="share-registry-filter-bundle-import-pick"]')]
        .filter(input => input.checked).map(input => input.value);
      if (!ready(filterViewBundleApply) || !pendingImport?.valid || !pendingImport.hasChanges) return;
      if (pendingImport.code !== filterViewBundleInput.value.trim() || pendingImport.mode !== filterViewBundleMode.value ||
          JSON.stringify(pendingImport.selectedNames) !== JSON.stringify(checkedNames) ||
          pendingImport.snapshot !== filterViewSnapshot || !unchangedFilterViews()) {
        pendingFilterViewBundle = null;
        filterViewBundleMessage = '迁移包、逐项取舍或本机视图已变化；旧预览取消，请重新读取并预览。';
        filterViewBundleStatus.textContent = filterViewBundleMessage;
        renderFilterViews(false);
        return;
      }
      const selectedNames = pendingImport.selectedNames;
      if (writeFilterViews(pendingImport.next, '', `已导入迁移包中的 ${selectedNames.length} 项筛选视图；当前分享码筛选未改变。`)) {
        filterViewBundleInput.value = '';
        filterViewBundleMessage = `已导入 ${selectedNames.length} 个视图；当前筛选、批量选择及分享码未改变。`;
        filterViewBundleStatus.textContent = filterViewBundleMessage;
        filterViewBundleInput.focus();
      }
    });
    filterViewApply.addEventListener('click', () => {
      if (!ready(filterViewApply) || !unchangedFilterViews()) return;
      const entry = filterViewEntries.find(item => item.name === filterViewPicker.value);
      if (!entry || !validFilterViewFilters(entry.filters)) return;
      sourceFilter.value = entry.filters.source;
      stateFilter.value = entry.filters.state;
      templateFilter.value = entry.filters.template;
      selectionFilter.value = entry.filters.selection;
      groupFilter.value = entry.filters.group ?? 'all';
      sortFilter.value = entry.filters.sort;
      searchMode.value = entry.filters.search_mode;
      fromDate.value = entry.filters.from_date_utc;
      toDate.value = entry.filters.to_date_utc;
      dateWindow.value = fromDate.value || toDate.value ? 'custom' : 'all';
      search.value = '';
      pendingBulk = null;
      render(`已应用“${entry.name}”筛选视图；当前备注搜索已清除，搜索词从未保存。`, list.value, name.value);
      filterViewMessage = `已应用“${entry.name}”；隐藏的批量选择仍保留。`;
      renderFilterViews(false);
      filterViewApply.focus();
    });
    filterViewUpdate.addEventListener('click', () => {
      const selectedName = filterViewPicker.value;
      const entry = filterViewEntries.find(item => item.name === selectedName);
      const filters = captureFilterView();
      if (!ready(filterViewUpdate) || !entry || !filters || !unchangedFilterViews()) return;
      const current = JSON.stringify(filters);
      if (!pendingFilterViewUpdate) {
        if (!describeFilterViewChanges(entry.filters, filters).length) return;
        pendingFilterViewUpdate = { name: selectedName, before: JSON.stringify(entry.filters), after: current };
        filterViewMessage = `正在预览“${selectedName}”的更新；检查逐项差异后再次确认。`;
        renderFilterViews(false);
        filterViewUpdate.focus();
        return;
      }
      if (pendingFilterViewUpdate.name !== selectedName || pendingFilterViewUpdate.before !== JSON.stringify(entry.filters) ||
          pendingFilterViewUpdate.after !== current) {
        pendingFilterViewUpdate = null;
        filterViewMessage = '视图或当前筛选已变化；没有更新，请重新预览。';
        renderFilterViews(false);
        return;
      }
      const next = filterViewEntries.map(item => item.name === selectedName ? { ...item, filters } : item);
      if (writeFilterViews(next, selectedName, `已更新“${selectedName}”结构化筛选；备注搜索词未保存。`)) {
        filterViewUpdate.focus();
      }
    });
    filterViewDelete.addEventListener('click', () => {
      const selectedName = filterViewPicker.value;
      if (!ready(filterViewDelete) || !selectedName || !unchangedFilterViews()) return;
      pendingFilterViewUpdate = null;
      if (pendingFilterViewDelete !== selectedName) {
        pendingFilterViewDelete = selectedName;
        filterViewMessage = `将删除“${selectedName}”本机筛选视图；再次确认，按 Esc 可取消。`;
        renderFilterViews(false);
        filterViewDelete.focus();
        return;
      }
      const next = filterViewEntries.filter(entry => entry.name !== selectedName);
      writeFilterViews(next, '', `已删除“${selectedName}”本机筛选视图；分享码和当前筛选未改变。`);
      filterViewDelete.focus();
    });
    filterViewRefresh.addEventListener('click', () => {
      if (!ready(filterViewRefresh)) return;
      readFilterViews('已重新读取本机筛选视图；当前分享码筛选未改变。');
      filterViewRefresh.focus();
    });

    activityPeriodWindow.addEventListener('change', () => {
      if (ready(activityPeriodWindow)) renderActivityHistory('已更新本机活动相邻 UTC 窗口长度。');
    });
    activityExportGranularity.addEventListener('change', () => {
      if (ready(activityExportGranularity)) renderActivityHistory('已更新活动导出粒度；下载仍使用当前已应用筛选且不包含查找词。');
    });
    activityApply.addEventListener('click', () => {
      if (!ready(activityApply)) return;
      const action = activityAction.value;
      const source = activitySource.value;
      const template = activityTemplate.value;
      const matchMode = activityMatch.value;
      const from = registryDateValue(activityFrom.value);
      const to = registryDateValue(activityTo.value);
      const search = activitySearch.value.trim();
      const datesValid = !Number.isNaN(from) && !Number.isNaN(to) && !(from !== null && to !== null && from > to);
      if (!(action === 'all' || activityActions.has(action)) || !['all', 'sent', 'received'].includes(source) ||
          !(template === 'all' || REPORT_TEMPLATES.has(template)) || !['all', 'any'].includes(matchMode) || !datesValid || search.length > 64 ||
          /[\u0000-\u001f\u007f]/.test(search)) {
        renderActivityHistory('历史筛选无效；未应用筛选。');
        return;
      }
      try {
        if (globalThis.localStorage.getItem(activityKey) !== activitySnapshot) {
          readActivityHistory('检测到其他标签页更新本机活动历史；已载入最新记录，筛选未应用。');
          return;
        }
      } catch {
        renderActivityHistory('无法确认本机活动历史版本；筛选未应用。');
        return;
      }
      const sort = activitySort.value;
      if (!['newest', 'oldest'].includes(sort)) {
        renderActivityHistory('活动排序无效；未应用筛选。');
        return;
      }
      appliedActivityFilter = { action, source, template, from: activityFrom.value, to: activityTo.value,
        search, matchMode, sort };
      activityPendingClear = false;
      renderActivityHistory(`已明确应用历史筛选（${activityFilterDescription(appliedActivityFilter)}）；筛选条件仅作用于本机显示。`);
    });
    activityWindow.addEventListener('change', () => {
      if (!ready(activityWindow)) return;
      if (activityWindow.value === 'all') {
        activityFrom.value = activityTo.value = '';
        renderActivityHistory('已清除 UTC 日期范围草稿；其它筛选需显式应用后生效。');
        return;
      }
      if (activityWindow.value === 'custom') {
        renderActivityHistory('已选择自定义 UTC 日期；设置起止日后显式应用筛选。');
        activityFrom.focus();
        return;
      }
      const days = Number(activityWindow.value);
      const validDays = [7, 30].includes(days);
      const timestamps = activityEntries.map(entry => Date.parse(entry.at_utc)).filter(Number.isFinite);
      if (!validDays || !timestamps.length) {
        activityWindow.value = 'all';
        renderActivityHistory('没有可用活动时间，未应用快速 UTC 日期范围。');
        return;
      }
      const latest = Math.floor(Math.max(...timestamps) / DAY) * DAY;
      activityFrom.value = new Date(latest - (days - 1) * DAY).toISOString().slice(0, 10);
      activityTo.value = new Date(latest).toISOString().slice(0, 10);
      renderActivityHistory(`已填入覆盖最新留存活动日的 ${days} 个 UTC 日期（含起止）；点击“应用历史筛选”后生效。`);
      activityApply.focus();
    });
    activityReset.addEventListener('click', () => {
      if (!ready(activityReset)) return;
      activityAction.value = activitySource.value = activityTemplate.value = 'all';
      activityMatch.value = 'all';
      activityFrom.value = activityTo.value = activitySearch.value = '';
      activityWindow.value = 'all';
      activitySort.value = 'newest';
      appliedActivityFilter = { action: 'all', source: 'all', template: 'all', from: '', to: '', search: '',
        matchMode: 'all', sort: 'newest' };
      activityPendingClear = false;
      renderActivityHistory('已恢复显示全部留存历史。');
    });
    for (const input of [activityAction, activitySource, activityTemplate, activityFrom, activityTo, activitySearch, activityMatch]) {
      input.addEventListener('change', () => {
        if (input === activityFrom || input === activityTo) activityWindow.value = 'custom';
        renderActivityHistory();
      });
      input.addEventListener('input', () => {
        if (input === activityFrom || input === activityTo) activityWindow.value = 'custom';
        renderActivityHistory();
      });
    }
    activitySort.addEventListener('change', () => {
      if (ready(activitySort)) renderActivityHistory('排序草稿已更改；点击“应用历史筛选”后显示顺序才会改变。');
    });
    activityRefresh.addEventListener('click', () => {
      if (!ready(activityRefresh)) return;
      readActivityHistory('已重新读取本机分享活动历史；未更改或合并其他标签页数据。');
    });
    activityClear.addEventListener('click', () => {
      if (!ready(activityClear) || !activityEntries.length) return;
      if (!activityPendingClear) {
        activityPendingClear = true;
        renderActivityHistory(`再次按“确认清空历史”以删除 ${activityEntries.length} 条本机活动；分享码库不会改变。`);
        activityCancel.focus();
        return;
      }
      persistActivity([], true, '已清空本机分享活动历史；分享码库和已发副本未更改。');
      activityClear.focus();
    });
    activityCancel.addEventListener('click', () => {
      if (!ready(activityCancel) || !activityPendingClear) return;
      activityPendingClear = false;
      renderActivityHistory('已取消清空本机活动历史。');
      activityClear.focus();
    });
    activity.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || !activityPendingClear) return;
      event.preventDefault();
      event.stopPropagation();
      activityPendingClear = false;
      renderActivityHistory('已取消清空本机活动历史。');
      activityClear.focus();
    });

    function read(message = '') {
      try {
        if (!key) throw new Error();
        snapshot = globalThis.localStorage.getItem(key);
        if (snapshot === null) entries = [];
        else {
          if (typeof snapshot !== 'string' || snapshot.length > REPORT_SHARE_REGISTRY_SIZE) throw new Error();
          const data = JSON.parse(snapshot);
          if (data?.schema !== REPORT_SHARE_REGISTRY_SCHEMA || Object.keys(data).length !== 2 || !validate(data.entries)) throw new Error();
          entries = data.entries;
        }
      } catch {
        entries = [];
        snapshot = undefined;
      }
      pending = '';
      pendingOldShareAction = '';
      pendingRename = null;
      readFilterViews();
      render(message, '');
      readActivityHistory();
    }

    function save(next, selection, message, activityEvents = []) {
      pending = '';
      const serialized = JSON.stringify({ schema: REPORT_SHARE_REGISTRY_SCHEMA, entries: next });
      if (!validate(next) || serialized.length > REPORT_SHARE_REGISTRY_SIZE) {
        sync('分享码库超出容量或数据无效，原存档保持不变。');
        return false;
      }
      try {
        if (!key || snapshot === undefined || globalThis.localStorage.getItem(key) !== snapshot) {
          read('检测到其他标签页更新，操作已取消。请核对最新列表后重试。');
          return false;
        }
        globalThis.localStorage.setItem(key, serialized);
      } catch {
        sync('写入失败，原分享码库保持不变。请检查本机存储权限或容量。');
        return false;
      }
      snapshot = serialized;
      entries = next;
      render(message, selection);
      if (activityEvents.length) writeActivityEvents(activityEvents);
      return true;
    }

    list.addEventListener('change', () => {
      if (!ready(list)) return;
      let unchanged = false;
      try { unchanged = globalThis.localStorage.getItem(key) === snapshot; } catch {}
      if (!unchanged) {
        read('检测到其他标签页更新，已载入最新列表。');
        return;
      }
      pending = '';
      name.value = selected()?.name || '';
      sync();
    });
    name.addEventListener('input', () => { pending = ''; sync(); });
    panel.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || (!pending && !pendingBulk && !pendingFilterViewDelete &&
          !pendingFilterViewUpdate && !pendingFilterViewTransfer && !pendingFilterViewBundle)) return;
      event.preventDefault();
      event.stopPropagation();
      if (pendingFilterViewBundle) {
        pendingFilterViewBundle = null;
        filterViewBundleMessage = '已取消多视图迁移包预览；本机存档未改变。';
        renderFilterViews(false);
        filterViewBundlePreviewButton.focus();
        return;
      }
      if (pendingFilterViewUpdate) {
        pendingFilterViewUpdate = null;
        filterViewMessage = '已取消更新筛选视图；原视图保持不变。';
        renderFilterViews(false);
        filterViewUpdate.focus();
        return;
      }
      if (pendingFilterViewTransfer) {
        pendingFilterViewTransfer = null;
        filterViewTransferStatus.textContent = '已取消筛选视图导入预览；本机存档未改变。';
        renderFilterViews(false);
        filterViewTransferPreview.focus();
        return;
      }
      if (pendingFilterViewDelete) {
        pendingFilterViewDelete = '';
        filterViewMessage = '已取消删除筛选视图；本机存档未改变。';
        renderFilterViews(false);
        filterViewDelete.focus();
        return;
      }
      pending = '';
      const action = pendingBulk?.action;
      pendingBulk = null;
      sync('已取消本机确认操作。');
      (action === 'deactivate' ? bulkDeactivate : action === 'activate' ? bulkActivate
        : action === 'group' ? groupAssign : action === 'ungroup' ? groupClear : selected() ? remove : bulkDelete).focus();
    });
    read();
    return { panel, refresh: () => sync() };
  }

  function comparisonHistoryPanel(layout, current, getReport) {
    const key = safeId(layout.user) ? `${REPORT_COMPARISON_HISTORY_SCHEMA}.${layout.userKey}` : '';
    const anomalySettingsKey = key ? `${key}.anomaly-settings.v1` : '';
    const anomalyTemplatesKey = anomalySettingsKey ? `${anomalySettingsKey}.templates.v1` : '';
    const anomalyTemplateVersionsKey = anomalyTemplatesKey ? `${anomalyTemplatesKey}.versions.v1` : '';
    const reviewFavoritesKey = key ? `${key}.review-favorites.v1` : '';
    const panel = create('details');
    panel.className = 'source-card-comparison-history';
    const summary = create('summary');
    summary.textContent = '本机对比历史';
    const help = create('p');
    help.textContent = '保存前需主动命名。每份只保留最近 32 组的健康汇总与 UTC 快照时间，按账号存于本机；不保存来源明细、节点数据或上传的原文件。历史下载含组名和汇总健康数字，分享或保存前请核对。';
    const coverageStatus = create('p');
    coverageStatus.className = 'source-card-history-coverage';
    coverageStatus.dataset.sourceCardRead = 'comparison-history-coverage';
    coverageStatus.setAttribute('role', 'status');
    coverageStatus.setAttribute('aria-live', 'polite');
    const coverageComparison = create('details');
    coverageComparison.className = 'source-card-coverage-comparison';
    const coverageComparisonTitle = create('summary');
    coverageComparisonTitle.textContent = '覆盖周期对照与导出';
    const coverageComparisonHelp = create('p');
    coverageComparisonHelp.textContent = '按保存日期选择包含两端的 UTC 日范围，与此前等长日期窗对照。仅统计仍保留的快照；无快照不代表零覆盖，无观测日不插值，不推断全天或全部来源的覆盖。';
    const coverageControls = create('div');
    coverageControls.className = 'source-card-coverage-controls';
    const coverageWindowLabel = create('label');
    coverageWindowLabel.textContent = '覆盖统计范围';
    const coverageWindow = create('select');
    coverageWindow.className = 'input';
    coverageWindow.dataset.sourceCardRead = 'comparison-history-coverage-window';
    for (const [value, text] of [['7', '最新保存日起 7 日'], ['30', '最新保存日起 30 日'], ['custom', '自定义 UTC 日期']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      coverageWindow.appendChild(option);
    }
    coverageWindow.value = '7';
    coverageWindowLabel.appendChild(coverageWindow);
    coverageControls.appendChild(coverageWindowLabel);
    function coverageDate(kind, title) {
      const label = create('label');
      label.textContent = title;
      const input = create('input');
      input.type = 'date';
      input.className = 'input';
      input.value = '';
      input.dataset.sourceCardRead = `comparison-history-coverage-${kind}`;
      label.appendChild(input);
      coverageControls.appendChild(label);
      return input;
    }
    const coverageFrom = coverageDate('from', '开始 UTC 日期（含）');
    const coverageTo = coverageDate('to', '结束 UTC 日期（含）');
    const coverageComparisonStatus = create('p');
    coverageComparisonStatus.dataset.sourceCardRead = 'comparison-history-coverage-comparison-status';
    coverageComparisonStatus.setAttribute('role', 'status');
    const coverageComparisonRows = create('dl');
    coverageComparisonRows.className = 'source-card-history-period-results';
    coverageComparisonRows.dataset.sourceCardRead = 'comparison-history-coverage-comparison-rows';
    coverageComparisonRows.setAttribute('aria-label', '前后等长 UTC 保存日期窗覆盖统计');
    const coverageExportButtons = new Map();
    for (const format of ['json', 'csv']) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = `导出覆盖对照 ${format.toUpperCase()}`;
      button.dataset.sourceCardRead = `comparison-history-coverage-${format}`;
      button.addEventListener('click', () => exportCoverageComparison(format, button));
      coverageExportButtons.set(format, button);
      coverageControls.appendChild(button);
    }
    coverageComparison.append(coverageComparisonTitle, coverageComparisonHelp, coverageControls,
      coverageComparisonStatus, coverageComparisonRows);
    const controls = create('div');
    controls.className = 'source-card-comparison-history-controls';
    const nameLabel = create('label');
    nameLabel.textContent = '本次对比名称（最多 40 字）';
    const name = create('input');
    name.className = 'input';
    name.maxLength = 40;
    name.autocomplete = 'off';
    name.dataset.sourceCardRead = 'comparison-history-name';
    nameLabel.appendChild(name);
    const listLabel = create('label');
    listLabel.textContent = '已保存的对比';
    const list = create('select');
    list.className = 'input';
    list.dataset.sourceCardRead = 'comparison-history-list';
    listLabel.appendChild(list);
    const baselineLabel = create('label');
    baselineLabel.textContent = '基准历史';
    const baseline = create('select');
    baseline.className = 'input';
    baseline.dataset.sourceCardRead = 'comparison-history-baseline';
    baselineLabel.appendChild(baseline);
    const targetLabel = create('label');
    targetLabel.textContent = '目标历史';
    const target = create('select');
    target.className = 'input';
    target.dataset.sourceCardRead = 'comparison-history-target';
    targetLabel.appendChild(target);
    const save = create('button');
    save.type = 'button';
    save.className = 'btn btn-ghost btn-sm';
    save.dataset.sourceCardRead = 'comparison-history-save';
    save.textContent = '保存本次对比';
    const compare = create('button');
    compare.type = 'button';
    compare.className = 'btn btn-ghost btn-sm';
    compare.dataset.sourceCardRead = 'comparison-history-compare';
    compare.textContent = '比较两份历史';
    const reviewActions = create('div');
    reviewActions.className = 'source-card-history-review-actions';
    const reviewHelp = create('p');
    reviewHelp.textContent = '复盘包按基准与目标历史导出 UTC 时间、留存范围、逐组状态和可计算差值；包含历史名称、组名及当前筛选词，可能敏感。模板不一致、缺组、待评估或缺测时会说明不可比原因，不会补零。复盘收藏每账号最多 12 项，只保存历史名称和筛选，不复制快照；载入前检查引用历史仍存在。';
    const reviewFilterPanel = create('fieldset');
    reviewFilterPanel.className = 'source-card-history-review-filters';
    const reviewFilterTitle = create('legend');
    reviewFilterTitle.textContent = '筛选复盘组';
    const reviewFilterControls = create('div');
    reviewFilterControls.className = 'source-card-history-review-filter-controls';
    const reviewSearchLabel = create('label');
    reviewSearchLabel.textContent = '按组名查找';
    const reviewSearch = create('input');
    reviewSearch.type = 'search';
    reviewSearch.className = 'input';
    reviewSearch.maxLength = 80;
    reviewSearch.autocomplete = 'off';
    reviewSearch.dataset.sourceCardRead = 'comparison-history-review-search';
    reviewSearchLabel.appendChild(reviewSearch);
    function reviewFilterSelect(kind, text, options) {
      const label = create('label');
      label.textContent = text;
      const select = create('select');
      select.className = 'input';
      select.dataset.sourceCardRead = `comparison-history-review-${kind}`;
      for (const [value, description] of options) {
        const option = create('option');
        option.value = value;
        option.textContent = description;
        select.appendChild(option);
      }
      select.value = options[0]?.[0] || '';
      label.appendChild(select);
      reviewFilterControls.appendChild(label);
      return select;
    }
    const reviewGroupType = reviewFilterSelect('group-type', '组类型', [
      ['all', '全部类型'], ['自动', '自动分组'], ['自定义', '自定义分组'],
    ]);
    const reviewAvailability = reviewFilterSelect('availability', '健康率变化', [
      ['all', '全部变化'], ['available', '可计算'], ['unavailable', '不可计算'],
    ]);
    const reviewState = reviewFilterSelect('state', '两侧状态', [
      ['all', '全部状态'], ['evaluated', '两侧均已评估'], ['pending', '至少一侧非已评估'], ['missing', '单侧未存档'],
    ]);
    const reviewFilterReset = create('button');
    reviewFilterReset.type = 'button';
    reviewFilterReset.className = 'btn btn-ghost btn-sm';
    reviewFilterReset.dataset.sourceCardRead = 'comparison-history-review-reset';
    reviewFilterReset.textContent = '清除复盘筛选';
    const reviewFilterStatus = create('span');
    reviewFilterStatus.dataset.sourceCardRead = 'comparison-history-review-filter-status';
    reviewFilterStatus.setAttribute('role', 'status');
    reviewFilterStatus.setAttribute('aria-live', 'polite');
    reviewFilterControls.append(reviewSearchLabel, reviewFilterReset, reviewFilterStatus);
    reviewFilterPanel.append(reviewFilterTitle, reviewFilterControls);
    const reviewFavorites = create('fieldset');
    reviewFavorites.className = 'source-card-history-review-favorites';
    const reviewFavoritesTitle = create('legend');
    reviewFavoritesTitle.textContent = '复盘收藏';
    const reviewFavoriteControls = create('div');
    reviewFavoriteControls.className = 'source-card-history-review-favorite-controls';
    const reviewFavoriteNameLabel = create('label');
    reviewFavoriteNameLabel.textContent = '收藏名称';
    const reviewFavoriteName = create('input');
    reviewFavoriteName.type = 'text';
    reviewFavoriteName.className = 'input';
    reviewFavoriteName.maxLength = 40;
    reviewFavoriteName.autocomplete = 'off';
    reviewFavoriteName.dataset.sourceCardRead = 'comparison-history-review-favorite-name';
    reviewFavoriteNameLabel.appendChild(reviewFavoriteName);
    const reviewFavoriteLabel = create('label');
    reviewFavoriteLabel.textContent = '已保存的复盘收藏';
    const reviewFavoriteList = create('select');
    reviewFavoriteList.className = 'input';
    reviewFavoriteList.dataset.sourceCardRead = 'comparison-history-review-favorite-list';
    reviewFavoriteLabel.appendChild(reviewFavoriteList);
    const reviewFavoriteSave = create('button');
    reviewFavoriteSave.type = 'button';
    reviewFavoriteSave.className = 'btn btn-ghost btn-sm';
    reviewFavoriteSave.dataset.sourceCardRead = 'comparison-history-review-favorite-save';
    reviewFavoriteSave.textContent = '收藏当前复盘';
    const reviewFavoriteApply = create('button');
    reviewFavoriteApply.type = 'button';
    reviewFavoriteApply.className = 'btn btn-ghost btn-sm';
    reviewFavoriteApply.dataset.sourceCardRead = 'comparison-history-review-favorite-apply';
    reviewFavoriteApply.textContent = '载入收藏';
    const reviewFavoriteDelete = create('button');
    reviewFavoriteDelete.type = 'button';
    reviewFavoriteDelete.className = 'btn btn-ghost btn-sm';
    reviewFavoriteDelete.dataset.sourceCardRead = 'comparison-history-review-favorite-delete';
    reviewFavoriteDelete.textContent = '删除收藏';
    const reviewFavoriteStatus = create('p');
    reviewFavoriteStatus.dataset.sourceCardRead = 'comparison-history-review-favorite-status';
    reviewFavoriteStatus.setAttribute('role', 'status');
    reviewFavoriteStatus.setAttribute('aria-live', 'polite');
    const reviewFavoriteTransfer = create('details');
    reviewFavoriteTransfer.className = 'source-card-history-review-transfer';
    const reviewFavoriteTransferTitle = create('summary');
    reviewFavoriteTransferTitle.textContent = '分享与导入复盘收藏';
    const reviewFavoriteTransferHelp = create('p');
    reviewFavoriteTransferHelp.textContent = '分享包只包含收藏名称、历史名称和筛选；搜索词可能包含敏感组名。接收方必须先导入匹配的两份历史，包中不含任何快照或组数据。';
    const reviewFavoriteSharePermissions = create('details');
    const reviewFavoriteSharePermissionsTitle = create('summary');
    reviewFavoriteSharePermissionsTitle.textContent = '分享权限与接收方可见范围';
    const reviewFavoriteSharePermissionsText = create('p');
    reviewFavoriteSharePermissionsText.textContent = '任何拿到分享 JSON 的人都能读取收藏名称、历史名称和筛选文本。分享包不是访问授权：不会开放你的账号、服务器、历史快照或组数据。接收方确认导入后只会保存自己的本机收藏；只有其本机已有引用历史时，才可手动应用筛选。不会登录、跨设备同步或自动授予权限。';
    reviewFavoriteSharePermissions.append(reviewFavoriteSharePermissionsTitle, reviewFavoriteSharePermissionsText);
    const reviewFavoriteShareReviewLabel = create('label');
    const reviewFavoriteShareReview = create('input');
    reviewFavoriteShareReview.type = 'checkbox';
    reviewFavoriteShareReview.dataset.sourceCardRead = 'comparison-history-review-favorite-share-review';
    reviewFavoriteShareReviewLabel.textContent = '我已检查收藏分享包中的名称与搜索词';
    reviewFavoriteShareReviewLabel.prepend(reviewFavoriteShareReview);
    const reviewFavoriteShare = create('button');
    reviewFavoriteShare.type = 'button';
    reviewFavoriteShare.className = 'btn btn-ghost btn-sm';
    reviewFavoriteShare.dataset.sourceCardRead = 'comparison-history-review-favorite-share';
    reviewFavoriteShare.textContent = '生成收藏分享包';
    const reviewFavoriteShareCodeLabel = create('label');
    reviewFavoriteShareCodeLabel.textContent = '可复制的收藏分享 JSON';
    const reviewFavoriteShareCode = create('textarea');
    reviewFavoriteShareCode.className = 'input';
    reviewFavoriteShareCode.rows = 4;
    reviewFavoriteShareCode.readOnly = true;
    reviewFavoriteShareCode.maxLength = REPORT_HISTORY_REVIEW_FAVORITES_SHARE_SIZE;
    reviewFavoriteShareCode.spellcheck = false;
    reviewFavoriteShareCode.dataset.sourceCardRead = 'comparison-history-review-favorite-share-code';
    reviewFavoriteShareCodeLabel.appendChild(reviewFavoriteShareCode);
    const reviewFavoriteImportLabel = create('label');
    reviewFavoriteImportLabel.textContent = '粘贴收到的收藏分享 JSON';
    const reviewFavoriteImport = create('textarea');
    reviewFavoriteImport.className = 'input';
    reviewFavoriteImport.rows = 4;
    reviewFavoriteImport.maxLength = REPORT_HISTORY_REVIEW_FAVORITES_SHARE_SIZE;
    reviewFavoriteImport.spellcheck = false;
    reviewFavoriteImport.autocomplete = 'off';
    reviewFavoriteImport.dataset.sourceCardRead = 'comparison-history-review-favorite-import';
    reviewFavoriteImportLabel.appendChild(reviewFavoriteImport);
    const reviewFavoriteImportConflictLabel = create('label');
    reviewFavoriteImportConflictLabel.textContent = '同名收藏处理';
    const reviewFavoriteImportConflict = create('select');
    reviewFavoriteImportConflict.className = 'input';
    reviewFavoriteImportConflict.dataset.sourceCardRead = 'comparison-history-review-favorite-import-conflict';
    for (const [value, text] of [['keep', '保留本机同名收藏'], ['replace', '用分享包替换本机同名收藏']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      reviewFavoriteImportConflict.appendChild(option);
    }
    reviewFavoriteImportConflict.value = 'keep';
    reviewFavoriteImportConflictLabel.appendChild(reviewFavoriteImportConflict);
    const reviewFavoriteImportPreviewButton = create('button');
    reviewFavoriteImportPreviewButton.type = 'button';
    reviewFavoriteImportPreviewButton.className = 'btn btn-ghost btn-sm';
    reviewFavoriteImportPreviewButton.dataset.sourceCardRead = 'comparison-history-review-favorite-import-preview';
    reviewFavoriteImportPreviewButton.textContent = '验证并预览收藏导入';
    const reviewFavoriteImportApplyButton = create('button');
    reviewFavoriteImportApplyButton.type = 'button';
    reviewFavoriteImportApplyButton.className = 'btn btn-ghost btn-sm';
    reviewFavoriteImportApplyButton.dataset.sourceCardRead = 'comparison-history-review-favorite-import-apply';
    reviewFavoriteImportApplyButton.textContent = '确认导入复盘收藏';
    reviewFavoriteImportApplyButton.disabled = true;
    const reviewFavoriteImportPreview = create('div');
    reviewFavoriteImportPreview.className = 'source-card-history-review-import-preview';
    reviewFavoriteImportPreview.dataset.sourceCardRead = 'comparison-history-review-favorite-import-preview-result';
    reviewFavoriteImportPreview.setAttribute('role', 'region');
    reviewFavoriteImportPreview.setAttribute('aria-label', '复盘收藏分享包导入预览');
    reviewFavoriteImportPreview.tabIndex = 0;
    const reviewFavoriteTransferPreview = reviewFavoriteImportPreview;
    const reviewFavoriteTransferStatus = create('p');
    reviewFavoriteTransferStatus.dataset.sourceCardRead = 'comparison-history-review-transfer-status';
    reviewFavoriteTransferStatus.setAttribute('role', 'status');
    reviewFavoriteTransferStatus.setAttribute('aria-live', 'polite');
    reviewFavoriteTransfer.append(reviewFavoriteTransferTitle, reviewFavoriteTransferHelp, reviewFavoriteSharePermissions,
      reviewFavoriteShareReviewLabel,
      reviewFavoriteShare, reviewFavoriteShareCodeLabel, reviewFavoriteImportLabel, reviewFavoriteImportConflictLabel,
      reviewFavoriteImportPreviewButton, reviewFavoriteImportApplyButton, reviewFavoriteImportPreview,
      reviewFavoriteTransferStatus);
    reviewFavorites.append(reviewFavoritesTitle, reviewFavoriteControls, reviewFavoriteTransfer);
    reviewFavoriteControls.append(reviewFavoriteNameLabel, reviewFavoriteLabel, reviewFavoriteSave,
      reviewFavoriteApply, reviewFavoriteDelete, reviewFavoriteStatus);
    const reviewExports = new Map();
    for (const format of ['json', 'csv']) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = `导出复盘 ${format.toUpperCase()}`;
      button.dataset.sourceCardRead = `comparison-history-review-${format}`;
      reviewExports.set(format, button);
      reviewActions.appendChild(button);
    }
    const reviewStatus = create('span');
    reviewStatus.dataset.sourceCardRead = 'comparison-history-review-status';
    reviewStatus.setAttribute('role', 'status');
    reviewStatus.setAttribute('aria-live', 'polite');
    reviewActions.append(reviewHelp, reviewFilterPanel, reviewFavorites, reviewStatus);
    const series = create('section');
    series.className = 'source-card-history-series';
    const seriesTitle = create('h4');
    seriesTitle.textContent = '多历史矩阵对比与统计导出';
    const seriesHelp = create('p');
    seriesHelp.textContent = '可选择 2–4 份本机历史，按“组类型 + 组名”对齐并按观察时间排序。缺组、缺测和待评估保持不同状态；导出含组名和汇总健康数，分享前请核对。';
    const seriesSelection = create('fieldset');
    const seriesLegend = create('legend');
    seriesLegend.textContent = '选择 2–4 份历史';
    const seriesChoices = create('div');
    seriesChoices.className = 'source-card-history-series-choices';
    seriesChoices.dataset.sourceCardRead = 'comparison-history-series-choices';
    seriesSelection.append(seriesLegend, seriesChoices);
    const seriesActions = create('div');
    seriesActions.className = 'source-card-history-series-actions';
    const compareSeries = create('button');
    compareSeries.type = 'button';
    compareSeries.className = 'btn btn-ghost btn-sm';
    compareSeries.dataset.sourceCardRead = 'comparison-history-series-compare';
    compareSeries.textContent = '比较所选历史';
    const seriesJson = create('button');
    seriesJson.type = 'button';
    seriesJson.className = 'btn btn-ghost btn-sm';
    seriesJson.dataset.sourceCardRead = 'comparison-history-series-json';
    seriesJson.textContent = '导出矩阵 JSON';
    const seriesCsv = create('button');
    seriesCsv.type = 'button';
    seriesCsv.className = 'btn btn-ghost btn-sm';
    seriesCsv.dataset.sourceCardRead = 'comparison-history-series-csv';
    seriesCsv.textContent = '导出矩阵 CSV';
    seriesActions.append(compareSeries, seriesJson, seriesCsv);
    const seriesStatus = create('span');
    seriesStatus.setAttribute('role', 'status');
    seriesStatus.setAttribute('aria-live', 'polite');
    seriesStatus.dataset.sourceCardRead = 'comparison-history-series-status';
    const seriesOutput = create('div');
    seriesOutput.className = 'source-card-history-series-output';
    seriesOutput.dataset.sourceCardRead = 'comparison-history-series-result';
    seriesOutput.setAttribute('role', 'region');
    seriesOutput.setAttribute('aria-label', '多份历史的组级对比矩阵');
    seriesOutput.setAttribute('aria-live', 'polite');
    series.append(seriesTitle, seriesHelp, seriesSelection, seriesActions, seriesStatus, seriesOutput);
    const management = create('fieldset');
    management.className = 'source-card-history-management';
    const managementTitle = create('legend');
    managementTitle.textContent = '历史批量管理';
    const managementHelp = create('p');
    managementHelp.textContent = '勾选当前保留的快照后可一次性删除或导出选择摘要；删除前需二次确认。摘要包含备注名称、模板、日期和覆盖汇总，不含组名或原始节点明细。该操作只影响本机历史，不修改趋势预设或已下载文件。';
    const managementPresetsSlot = create('div');
    managementPresetsSlot.className = 'source-card-history-management-presets';
    const managementFilters = create('div');
    managementFilters.className = 'source-card-history-management-filters';
    function managementFilterSelect(kind, title, options) {
      const label = create('label');
      label.textContent = title;
      const select = create('select');
      select.className = 'input';
      select.dataset.sourceCardRead = `comparison-history-manage-${kind}`;
      for (const [value, text] of options) {
        const option = create('option');
        option.value = value;
        option.textContent = text;
        select.appendChild(option);
      }
      label.appendChild(select);
      managementFilters.appendChild(label);
      return select;
    }
    const managementSearchLabel = create('label');
    managementSearchLabel.textContent = '本机历史名称、组名或模板查找';
    const managementSearch = create('input');
    managementSearch.type = 'search';
    managementSearch.className = 'input';
    managementSearch.value = '';
    managementSearch.maxLength = 64;
    managementSearch.autocomplete = 'off';
    managementSearch.dataset.sourceCardRead = 'comparison-history-manage-search';
    managementSearchLabel.appendChild(managementSearch);
    managementFilters.appendChild(managementSearchLabel);
    const managementTemplate = managementFilterSelect('template', '历史模板', [
      ['all', '全部模板'], ...[...REPORT_TEMPLATES].map(([value, definition]) => [value, definition.label]),
    ]);
    managementTemplate.value = 'all';
    const managementCoverage = managementFilterSelect('coverage', '快照覆盖', [
      ['all', '全部覆盖状态'], ['complete', '完整评估'], ['partial', '部分评估'],
      ['pending', '仅待评估'], ['unobserved', '无已评估组'],
    ]);
    managementCoverage.value = 'all';
    const managementGroupStatus = managementFilterSelect('group-status', '匹配组状态', [
      ['all', '任意组状态'], ['已评估', '已评估组'], ['待评估', '待评估组'], ['缺测', '缺测组'],
    ]);
    managementGroupStatus.value = 'all';
    function managementPercent(kind, title) {
      const label = create('label');
      label.textContent = title;
      const input = create('input');
      input.type = 'number';
      input.className = 'input';
      input.min = '0';
      input.max = '100';
      input.step = '1';
      input.value = '';
      input.inputMode = 'numeric';
      input.dataset.sourceCardRead = `comparison-history-manage-${kind}`;
      label.appendChild(input);
      managementFilters.appendChild(label);
      return input;
    }
    const managementMinimumHealth = managementPercent('minimum-health', '组健康率至少 %');
    const managementMaximumHealth = managementPercent('maximum-health', '组健康率至多 %');
    const managementDateBasis = managementFilterSelect('date-basis', '日期依据', [
      ['saved_at_utc', '本机保存 UTC 日期'], ['observed_at_utc', '快照观察 UTC 日期'],
    ]);
    managementDateBasis.value = 'saved_at_utc';
    function managementDate(kind, title) {
      const label = create('label');
      label.textContent = title;
      const input = create('input');
      input.type = 'date';
      input.className = 'input';
      input.value = '';
      input.dataset.sourceCardRead = `comparison-history-manage-${kind}`;
      label.appendChild(input);
      managementFilters.appendChild(label);
      return input;
    }
    const managementFrom = managementDate('from', '开始 UTC 日期（含）');
    const managementTo = managementDate('to', '结束 UTC 日期（含）');
    const managementWindowLabel = create('label');
    managementWindowLabel.textContent = '快速 UTC 日期范围';
    const managementWindow = create('select');
    managementWindow.className = 'input';
    managementWindow.dataset.sourceCardRead = 'comparison-history-manage-date-window';
    for (const [value, text] of [['all', '全部日期'], ['7', '最新有效日期起 7 日'],
      ['30', '最新有效日期起 30 日'], ['custom', '自定义 UTC 日期']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      managementWindow.appendChild(option);
    }
    managementWindow.value = 'all';
    managementWindowLabel.appendChild(managementWindow);
    managementFilters.appendChild(managementWindowLabel);
    const managementFilterClear = create('button');
    managementFilterClear.type = 'button';
    managementFilterClear.className = 'btn btn-ghost btn-sm';
    managementFilterClear.dataset.sourceCardRead = 'comparison-history-manage-clear-filters';
    managementFilterClear.textContent = '清除历史筛选';
    managementFilters.appendChild(managementFilterClear);
    const managementFilterSummary = create('p');
    managementFilterSummary.className = 'source-card-history-management-filter-summary';
    managementFilterSummary.dataset.sourceCardRead = 'comparison-history-manage-filter-summary';
    managementFilterSummary.setAttribute('role', 'status');
    managementFilterSummary.setAttribute('aria-live', 'polite');
    const managementChoices = create('div');
    managementChoices.className = 'source-card-history-management-choices';
    managementChoices.dataset.sourceCardRead = 'comparison-history-manage-choices';
    const managementDeletePreview = create('section');
    managementDeletePreview.className = 'source-card-history-delete-preview';
    managementDeletePreview.dataset.sourceCardRead = 'comparison-history-manage-delete-preview';
    managementDeletePreview.setAttribute('role', 'region');
    managementDeletePreview.setAttribute('aria-label', '批量删除确认对象');
    managementDeletePreview.tabIndex = -1;
    const managementStatus = create('span');
    managementStatus.setAttribute('role', 'status');
    managementStatus.setAttribute('aria-live', 'polite');
    managementStatus.dataset.sourceCardRead = 'comparison-history-manage-status';
    const managementActions = create('div');
    managementActions.className = 'source-card-history-management-actions';
    const managementSelectAll = create('button');
    managementSelectAll.type = 'button';
    managementSelectAll.className = 'btn btn-ghost btn-sm';
    managementSelectAll.dataset.sourceCardRead = 'comparison-history-manage-select-all';
    managementSelectAll.textContent = '选择当前筛选历史';
    const managementInvert = create('button');
    managementInvert.type = 'button';
    managementInvert.className = 'btn btn-ghost btn-sm';
    managementInvert.dataset.sourceCardRead = 'comparison-history-manage-invert';
    managementInvert.textContent = '反选当前筛选';
    const managementClear = create('button');
    managementClear.type = 'button';
    managementClear.className = 'btn btn-ghost btn-sm';
    managementClear.dataset.sourceCardRead = 'comparison-history-manage-clear-selection';
    managementClear.textContent = '清除选择';
    const managementDelete = create('button');
    managementDelete.type = 'button';
    managementDelete.className = 'btn btn-ghost btn-sm';
    managementDelete.dataset.sourceCardRead = 'comparison-history-manage-delete';
    managementDelete.textContent = '删除所选历史';
    const managementCancel = create('button');
    managementCancel.type = 'button';
    managementCancel.className = 'btn btn-ghost btn-sm';
    managementCancel.dataset.sourceCardRead = 'comparison-history-manage-cancel';
    managementCancel.textContent = '取消删除';
    const managementUndo = create('button');
    managementUndo.type = 'button';
    managementUndo.className = 'btn btn-ghost btn-sm';
    managementUndo.dataset.sourceCardRead = 'comparison-history-manage-undo';
    managementUndo.textContent = '撤销最近删除';
    const managementUndoCancel = create('button');
    managementUndoCancel.type = 'button';
    managementUndoCancel.className = 'btn btn-ghost btn-sm';
    managementUndoCancel.dataset.sourceCardRead = 'comparison-history-manage-undo-cancel';
    managementUndoCancel.textContent = '取消撤销';
    managementUndoCancel.hidden = true;
    const managementExports = new Map();
    for (const format of ['json', 'csv']) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.dataset.sourceCardRead = `comparison-history-manage-export-${format}`;
      button.textContent = `导出所选摘要 ${format.toUpperCase()}`;
      button.addEventListener('click', () => exportManagedHistory(format, button));
      managementExports.set(format, button);
    }
    const managementDiffExports = new Map();
    for (const format of ['json', 'csv']) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.dataset.sourceCardRead = `comparison-history-manage-diff-export-${format}`;
      button.textContent = `导出相邻快照差异 ${format.toUpperCase()}`;
      button.addEventListener('click', () => exportManagedHistoryChanges(format, button));
      managementDiffExports.set(format, button);
    }
    managementActions.append(managementSelectAll, managementInvert, managementClear,
      ...managementExports.values(), ...managementDiffExports.values(), managementDelete, managementCancel,
      managementUndo, managementUndoCancel);
    management.append(managementTitle, managementHelp, managementPresetsSlot, managementFilters, managementFilterSummary,
      managementChoices, managementDeletePreview, managementStatus, managementActions);
    const remove = create('button');
    remove.type = 'button';
    remove.className = 'btn btn-ghost btn-sm';
    remove.dataset.sourceCardRead = 'comparison-history-delete';
    remove.textContent = '删除所选历史';
    const clear = create('button');
    clear.type = 'button';
    clear.className = 'btn btn-ghost btn-sm';
    clear.dataset.sourceCardRead = 'comparison-history-clear';
    clear.textContent = '清空全部历史';
    const exportWindowLabel = create('label');
    exportWindowLabel.textContent = '导出时间范围';
    const exportWindow = create('select');
    exportWindow.className = 'input';
    exportWindow.dataset.sourceCardRead = 'comparison-history-export-window';
    for (const [value, text] of [['0', '全部留存'], ['7', '最新记录日起 7 个 UTC 日'], ['30', '最新记录日起 30 个 UTC 日'], ['custom', '自定义 UTC 日期']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      exportWindow.appendChild(option);
    }
    exportWindow.value = '0';
    exportWindowLabel.appendChild(exportWindow);
    const exportDateBasisLabel = create('label');
    exportDateBasisLabel.textContent = '导出日期依据';
    const exportDateBasis = create('select');
    exportDateBasis.className = 'input';
    exportDateBasis.dataset.sourceCardRead = 'comparison-history-export-date-basis';
    for (const [value, text] of [['saved_at_utc', '本机保存时间'], ['observed_at_utc', '快照观察时间（排除未知时间）']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      exportDateBasis.appendChild(option);
    }
    exportDateBasis.value = 'saved_at_utc';
    exportDateBasisLabel.appendChild(exportDateBasis);
    function historyDateField(kind, title) {
      const label = create('label');
      label.textContent = title;
      const input = create('input');
      input.type = 'date';
      input.className = 'input';
      input.value = '';
      input.dataset.sourceCardRead = kind;
      label.appendChild(input);
      return [label, input];
    }
    const [exportFromLabel, exportFrom] = historyDateField('comparison-history-export-from', '导出开始 UTC 日期（含）');
    const [exportToLabel, exportTo] = historyDateField('comparison-history-export-to', '导出结束 UTC 日期（含）');
    const exportGranularityLabel = create('label');
    exportGranularityLabel.textContent = '导出粒度';
    const exportGranularity = create('select');
    exportGranularity.className = 'input';
    exportGranularity.dataset.sourceCardRead = 'comparison-history-export-granularity';
    for (const [value, text] of [['group', '按组明细（默认）'], ['summary', '按历史汇总'], ['daily', '按 UTC 日汇总'], ['weekly', '按 UTC 周汇总']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      exportGranularity.appendChild(option);
    }
    exportGranularity.value = 'group';
    exportGranularityLabel.appendChild(exportGranularity);
    const exportTemplateLabel = create('label');
    exportTemplateLabel.textContent = '模板过滤';
    const exportTemplate = create('select');
    exportTemplate.className = 'input';
    exportTemplate.dataset.sourceCardRead = 'comparison-history-export-template';
    for (const [value, text] of [['all', '全部模板'], ...[...REPORT_TEMPLATES].map(([key, definition]) => [key, definition.label])]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      exportTemplate.appendChild(option);
    }
    exportTemplate.value = 'all';
    exportTemplateLabel.appendChild(exportTemplate);
    const exportStatusLabel = create('label');
    exportStatusLabel.textContent = '组状态过滤';
    const exportStatusFilter = create('select');
    exportStatusFilter.className = 'input';
    exportStatusFilter.dataset.sourceCardRead = 'comparison-history-export-status';
    for (const [value, text] of [['all', '全部状态'], ['已评估', '已评估'], ['待评估', '待评估'], ['缺测', '缺测']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      exportStatusFilter.appendChild(option);
    }
    exportStatusFilter.value = 'all';
    exportStatusLabel.appendChild(exportStatusFilter);
    const exportCoverageLabel = create('label');
    exportCoverageLabel.textContent = '覆盖情况过滤';
    const exportCoverage = create('select');
    exportCoverage.className = 'input';
    exportCoverage.dataset.sourceCardRead = 'comparison-history-export-coverage';
    for (const [value, text] of [['all', '全部覆盖'], ['complete', '完整评估'], ['partial', '部分评估'], ['pending', '仅待评估'], ['unobserved', '无已评估组']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      exportCoverage.appendChild(option);
    }
    exportCoverage.value = 'all';
    exportCoverageLabel.appendChild(exportCoverage);
    const exportGroupLabel = create('label');
    exportGroupLabel.textContent = '组名包含（可选）';
    const exportGroup = create('input');
    exportGroup.className = 'input';
    exportGroup.type = 'search';
    exportGroup.maxLength = 160;
    exportGroup.autocomplete = 'off';
    exportGroup.value = '';
    exportGroup.dataset.sourceCardRead = 'comparison-history-export-group';
    exportGroupLabel.appendChild(exportGroup);
    function historyPercentFilter(kind, title) {
      const label = create('label');
      label.textContent = title;
      const input = create('input');
      input.className = 'input';
      input.type = 'number';
      input.min = '0';
      input.max = '100';
      input.step = '1';
      input.value = '';
      input.inputMode = 'numeric';
      input.dataset.sourceCardRead = `comparison-history-export-${kind}`;
      label.appendChild(input);
      return [label, input];
    }
    const [exportMinimumHealthLabel, exportMinimumHealth] = historyPercentFilter('minimum-health', '组健康率最小值 %');
    const [exportMaximumHealthLabel, exportMaximumHealth] = historyPercentFilter('maximum-health', '组健康率最大值 %');
    const exportJson = create('button');
    exportJson.type = 'button';
    exportJson.className = 'btn btn-ghost btn-sm';
    exportJson.dataset.sourceCardRead = 'comparison-history-export-json';
    exportJson.textContent = '导出历史 JSON';
    const exportCsv = create('button');
    exportCsv.type = 'button';
    exportCsv.className = 'btn btn-ghost btn-sm';
    exportCsv.dataset.sourceCardRead = 'comparison-history-export-csv';
    exportCsv.textContent = '导出历史 CSV';
    const exportFilterPresetKey = key ? `${key}.export-filter-presets.v1` : '';
    const exportFilterPresets = savedFilters({
      key: exportFilterPresetKey,
      scope: 'comparison-history-export-',
      label: '健康历史导出',
      help: '仅保存时间窗、日期依据、粒度、模板/状态/覆盖、组名和健康率边界，不保存历史数据。组名条件可能敏感，预设只留在当前账号的本机。',
      current: () => current(),
      capture: () => {
        if (!historyExportFilters()) return null;
        return { window: exportWindow.value, dateBasis: exportDateBasis.value, from: exportWindow.value === 'custom' ? exportFrom.value : '',
          to: exportWindow.value === 'custom' ? exportTo.value : '', granularity: exportGranularity.value,
          template: exportTemplate.value, status: exportStatusFilter.value, coverage: exportCoverage.value,
          group: exportGroup.value.trim(), minimumHealth: exportMinimumHealth.value, maximumHealth: exportMaximumHealth.value };
      },
      valid(values) {
        if (!values || Object.keys(values).sort().join(',') !==
            'coverage,dateBasis,from,granularity,group,maximumHealth,minimumHealth,status,template,to,window') return false;
        const validCount = value => value === '' || /^\d{1,3}$/.test(value) && Number(value) <= 100;
        const from = historyDateValue(values.from);
        const to = historyDateValue(values.to);
        return ['0', '7', '30', 'custom'].includes(values.window) &&
          ['saved_at_utc', 'observed_at_utc'].includes(values.dateBasis) &&
          (values.window !== 'custom' ? values.from === '' && values.to === '' :
            Number.isFinite(from) && Number.isFinite(to) && from <= to) &&
          ['group', 'summary', 'daily', 'weekly'].includes(values.granularity) &&
          (values.template === 'all' || REPORT_TEMPLATES.has(values.template)) &&
          ['all', '已评估', '待评估', '缺测'].includes(values.status) &&
          ['all', 'complete', 'partial', 'pending', 'unobserved'].includes(values.coverage) &&
          typeof values.group === 'string' && values.group.length <= 160 && !/[\u0000-\u001f\u007f]/.test(values.group) &&
          validCount(values.minimumHealth) && validCount(values.maximumHealth) &&
          (values.minimumHealth === '' || values.maximumHealth === '' || Number(values.minimumHealth) <= Number(values.maximumHealth));
      },
      describe(values) {
        return [['时间窗', ({ 0: '全部', 7: '最近 7 日', 30: '最近 30 日', custom: '自定义 UTC 日期' })[values.window]],
          ['日期依据', values.dateBasis === 'saved_at_utc' ? '本机保存时间' : '快照观察时间'],
          ['日期范围', values.window === 'custom' ? `${values.from} 至 ${values.to}` : '不适用'],
          ['粒度', values.granularity], ['模板', values.template], ['组状态', values.status], ['覆盖', values.coverage],
          ['组名包含', values.group || '不限'], ['健康率', `${values.minimumHealth || '不限'}–${values.maximumHealth || '不限'}%`]];
      },
      apply(values) {
        exportWindow.value = values.window;
        exportDateBasis.value = values.dateBasis;
        exportFrom.value = values.from;
        exportTo.value = values.to;
        exportGranularity.value = values.granularity;
        exportTemplate.value = values.template;
        exportStatusFilter.value = values.status;
        exportCoverage.value = values.coverage;
        exportGroup.value = values.group;
        exportMinimumHealth.value = values.minimumHealth;
        exportMaximumHealth.value = values.maximumHealth;
        refresh('已应用本机健康历史导出筛选预设；预设仅调整导出条件，不改动历史。');
      },
    });
    controls.append(save, compare, reviewActions, remove, clear, exportWindowLabel, exportDateBasisLabel, exportFromLabel, exportToLabel, exportGranularityLabel,
      exportTemplateLabel, exportStatusLabel, exportCoverageLabel, exportGroupLabel,
      exportMinimumHealthLabel, exportMaximumHealthLabel, exportJson, exportCsv);
    const output = create('ol');
    output.dataset.sourceCardRead = 'comparison-history-result';
    output.setAttribute('aria-live', 'polite');
    output.setAttribute('aria-label', '两份历史对比结果');
    const status = create('span');
    status.setAttribute('role', 'status');
    status.dataset.sourceCardRead = 'comparison-history-status';
    status.id = `source-card-history-status-${++groupSequence}`;
    reviewStatus.id = `source-card-history-review-status-${++groupSequence}`;
    reviewFilterStatus.id = `source-card-history-review-filter-status-${++groupSequence}`;
    reviewFavoriteStatus.id = `source-card-history-review-favorite-status-${++groupSequence}`;
    for (const control of [reviewSearch, reviewGroupType, reviewAvailability, reviewState]) {
      control.setAttribute('aria-describedby', reviewFilterStatus.id);
    }
    reviewFavoriteName.setAttribute('aria-describedby', reviewFavoriteStatus.id);
    reviewFavoriteList.setAttribute('aria-describedby', reviewFavoriteStatus.id);
    for (const button of reviewExports.values()) button.setAttribute('aria-describedby', reviewStatus.id);
    for (const input of [exportFrom, exportTo, exportDateBasis, exportWindow]) input.setAttribute('aria-describedby', status.id);
    const historyStatistics = create('details');
    historyStatistics.className = 'source-card-history-statistics';
    const historyStatisticsTitle = create('summary');
    historyStatisticsTitle.textContent = '当前导出筛选的组级纵向统计';
    const historyStatisticsHelp = create('p');
    historyStatisticsHelp.textContent = '沿用导出筛选，按组类型和组名对齐。只有通过筛选的已评估组参与健康率分布；首末变化只用有效观察时间。缺测、未包含和被组条件排除单独计数，不补零。此处独立导出包含组名，可能敏感。';
    const historyStatisticsRows = create('ol');
    historyStatisticsRows.dataset.sourceCardRead = 'comparison-history-statistics-rows';
    historyStatisticsRows.setAttribute('aria-label', '导出筛选内各组的样本覆盖与纵向统计');
    const historyStatisticsTimelineTitle = create('h4');
    historyStatisticsTimelineTitle.textContent = '筛选历史的 UTC 日期汇总';
    const historyStatisticsTimelineHelp = create('p');
    historyStatisticsTimelineHelp.textContent = '沿用同一日期、模板、覆盖和组条件；日期轴遵循当前日期依据。仅列有匹配留存快照的日期，来源覆盖按筛选组明细加总，不跨快照去重。';
    const historyStatisticsTimelineRows = create('ol');
    historyStatisticsTimelineRows.className = 'source-card-history-statistics-timeline';
    historyStatisticsTimelineRows.dataset.sourceCardRead = 'comparison-history-statistics-timeline-rows';
    historyStatisticsTimelineRows.setAttribute('aria-label', '筛选历史的 UTC 日期健康与来源覆盖统计');
    const historyStatisticsStatus = create('p');
    historyStatisticsStatus.dataset.sourceCardRead = 'comparison-history-statistics-status';
    historyStatisticsStatus.setAttribute('role', 'status');
    const historyStatisticsActions = create('div');
    historyStatisticsActions.className = 'source-card-history-trend-actions';
    const historyStatisticsButtons = new Map();
    for (const format of ['json', 'csv']) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.dataset.sourceCardRead = `comparison-history-statistics-${format}`;
      button.textContent = `导出组级统计 ${format.toUpperCase()}`;
      button.addEventListener('click', () => exportHistoryStatistics(format, button));
      historyStatisticsButtons.set(format, button);
      historyStatisticsActions.appendChild(button);
    }
    historyStatistics.append(historyStatisticsTitle, historyStatisticsHelp, historyStatisticsRows,
      historyStatisticsTimelineTitle, historyStatisticsTimelineHelp, historyStatisticsTimelineRows,
      historyStatisticsActions, historyStatisticsStatus);
    const sharing = create('details');
    sharing.className = 'source-card-snapshot-sharing';
    const sharingTitle = create('summary');
    sharingTitle.textContent = '分享或接收健康摘要快照';
    const sharingHelp = create('p');
    sharingHelp.textContent = '快照包含组名、组类型、健康汇总和观察时间，可能敏感；不含本机历史名称、账号、来源或节点明细。分享后不能撤回，收到的数据未经服务端核验，不代表实时状态。接收只在本机预览，确认保存后才加入历史。';
    const selectedSnapshot = create('div');
    selectedSnapshot.className = 'source-card-snapshot-preview';
    selectedSnapshot.dataset.sourceCardRead = 'snapshot-selected';
    selectedSnapshot.tabIndex = 0;
    selectedSnapshot.setAttribute('role', 'region');
    selectedSnapshot.setAttribute('aria-label', '即将分享的所选历史摘要');
    const sharingControls = create('div');
    sharingControls.className = 'source-card-snapshot-actions';
    const receivingControls = create('div');
    receivingControls.className = 'source-card-snapshot-actions';
    const shareReviewLabel = create('label');
    const shareReview = create('input');
    shareReview.type = 'checkbox';
    shareReview.checked = false;
    shareReview.dataset.sourceCardRead = 'snapshot-review';
    shareReviewLabel.textContent = '我已核对所选历史的组名和健康汇总，可以分享';
    shareReviewLabel.prepend(shareReview);
    function shareButton(kind, text, controls = sharingControls) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.dataset.sourceCardRead = `snapshot-${kind}`;
      button.textContent = text;
      controls.appendChild(button);
      return button;
    }
    function shareField(kind, text, readOnly = false) {
      const label = create('label');
      label.textContent = text;
      const field = create('textarea');
      field.className = 'input';
      field.rows = 3;
      field.maxLength = HEALTH_SNAPSHOT_LIMIT;
      field.readOnly = readOnly;
      field.spellcheck = false;
      field.autocomplete = 'off';
      field.dataset.sourceCardRead = `snapshot-${kind}`;
      label.appendChild(field);
      sharing.appendChild(label);
      return field;
    }
    sharing.append(sharingTitle, sharingHelp, selectedSnapshot, shareReviewLabel, sharingControls);
    const generateSnapshot = shareButton('generate', '生成所选历史快照码');
    const copySnapshot = shareButton('copy', '复制快照码');
    const snapshotCode = shareField('output', '只读健康快照分享码', true);
    const snapshotInput = shareField('input', '粘贴收到的健康快照码');
    const previewSnapshot = shareButton('preview', '验证并预览快照', receivingControls);
    const importSnapshot = shareButton('import', '确认保存预览快照', receivingControls);
    const importNameLabel = create('label');
    importNameLabel.textContent = '接收后保存的本机名称（最多 40 字）';
    const importName = create('input');
    importName.className = 'input';
    importName.maxLength = 40;
    importName.autocomplete = 'off';
    importName.dataset.sourceCardRead = 'snapshot-name';
    importNameLabel.appendChild(importName);
    const snapshotPreview = create('div');
    snapshotPreview.className = 'source-card-snapshot-preview';
    snapshotPreview.dataset.sourceCardRead = 'snapshot-preview-result';
    snapshotPreview.tabIndex = 0;
    snapshotPreview.setAttribute('role', 'region');
    snapshotPreview.setAttribute('aria-label', '收到的健康摘要快照预览');
    const snapshotStatus = create('span');
    snapshotStatus.setAttribute('role', 'status');
    snapshotStatus.dataset.sourceCardRead = 'snapshot-status';
    sharing.append(importNameLabel, receivingControls, snapshotPreview, snapshotStatus);

    const historyArchive = create('details');
    historyArchive.className = 'source-card-history-archive';
    const historyArchiveTitle = create('summary');
    historyArchiveTitle.textContent = '完整历史归档';
    const historyArchiveHelp = create('p');
    historyArchiveHelp.textContent = '归档用于在浏览器间或清理前搬运完整本机历史，不会上传。文件含历史名称、组名、UTC 时间和健康汇总，可能敏感；不含账号标识、来源 URL 或节点明细。导入前会逐项预览同名处理与容量，确认后一次写入当前账号本机存储。';
    const archiveControls = create('div');
    archiveControls.className = 'source-card-history-archive-controls';
    const archiveExportReviewLabel = create('label');
    const archiveExportReview = create('input');
    archiveExportReview.type = 'checkbox';
    archiveExportReview.checked = false;
    archiveExportReview.dataset.sourceCardRead = 'comparison-history-archive-export-review';
    archiveExportReviewLabel.textContent = '我已核对完整归档将包含历史名称和组名';
    archiveExportReviewLabel.prepend(archiveExportReview);
    const archiveExport = create('button');
    archiveExport.type = 'button';
    archiveExport.className = 'btn btn-ghost btn-sm';
    archiveExport.dataset.sourceCardRead = 'comparison-history-archive-export';
    archiveExport.textContent = '导出完整历史 JSON';
    const archiveFileLabel = create('label');
    archiveFileLabel.textContent = '选择 JSON 归档文件（也可直接粘贴）';
    const archiveFile = create('input');
    archiveFile.type = 'file';
    archiveFile.accept = '.json,application/json';
    archiveFile.className = 'input';
    archiveFile.dataset.sourceCardRead = 'comparison-history-archive-file';
    archiveFileLabel.appendChild(archiveFile);
    const archiveInputLabel = create('label');
    archiveInputLabel.textContent = '归档 JSON 内容';
    const archiveInput = create('textarea');
    archiveInput.className = 'input';
    archiveInput.rows = 5;
    archiveInput.value = '';
    archiveInput.maxLength = REPORT_COMPARISON_HISTORY_ARCHIVE_SIZE;
    archiveInput.spellcheck = false;
    archiveInput.autocomplete = 'off';
    archiveInput.dataset.sourceCardRead = 'comparison-history-archive-input';
    archiveInputLabel.appendChild(archiveInput);
    const archiveConflictLabel = create('label');
    archiveConflictLabel.textContent = '同名历史处理';
    const archiveConflict = create('select');
    archiveConflict.className = 'input';
    archiveConflict.dataset.sourceCardRead = 'comparison-history-archive-conflict';
    for (const [value, text] of [['keep', '保留本机同名项'], ['replace', '用归档替换本机同名项']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      archiveConflict.appendChild(option);
    }
    archiveConflict.value = 'keep';
    archiveConflictLabel.appendChild(archiveConflict);
    const archivePreviewButton = create('button');
    archivePreviewButton.type = 'button';
    archivePreviewButton.className = 'btn btn-ghost btn-sm';
    archivePreviewButton.dataset.sourceCardRead = 'comparison-history-archive-preview';
    archivePreviewButton.textContent = '验证并预览归档';
    const archiveApplyButton = create('button');
    archiveApplyButton.type = 'button';
    archiveApplyButton.className = 'btn btn-ghost btn-sm';
    archiveApplyButton.dataset.sourceCardRead = 'comparison-history-archive-apply';
    archiveApplyButton.textContent = '确认导入归档';
    const archiveStatus = create('span');
    archiveStatus.dataset.sourceCardRead = 'comparison-history-archive-status';
    archiveStatus.setAttribute('role', 'status');
    archiveStatus.setAttribute('aria-live', 'polite');
    const archivePreview = create('div');
    archivePreview.className = 'source-card-history-archive-preview';
    archivePreview.dataset.sourceCardRead = 'comparison-history-archive-preview-result';
    archivePreview.setAttribute('role', 'region');
    archivePreview.setAttribute('aria-label', '完整历史归档导入预览');
    archivePreview.tabIndex = 0;
    const archiveDiffExportControls = create('div');
    archiveDiffExportControls.className = 'source-card-history-archive-diff-controls';
    const archiveDiffExportReviewLabel = create('label');
    const archiveDiffExportReview = create('input');
    archiveDiffExportReview.type = 'checkbox';
    archiveDiffExportReview.checked = false;
    archiveDiffExportReview.dataset.sourceCardRead = 'comparison-history-archive-diff-review';
    archiveDiffExportReviewLabel.textContent = '我已检查差异文件可能包含历史名称、组名和健康汇总';
    archiveDiffExportReviewLabel.prepend(archiveDiffExportReview);
    const archiveDiffExports = new Map();
    for (const format of ['json', 'csv']) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = `导出归档差异 ${format.toUpperCase()}`;
      button.dataset.sourceCardRead = `comparison-history-archive-diff-${format}`;
      button.disabled = true;
      archiveDiffExports.set(format, button);
    }
    const archiveDiffExportStatus = create('p');
    archiveDiffExportStatus.dataset.sourceCardRead = 'comparison-history-archive-diff-status';
    archiveDiffExportStatus.setAttribute('role', 'status');
    archiveDiffExportStatus.setAttribute('aria-live', 'polite');
    archiveDiffExportControls.append(archiveDiffExportReviewLabel, ...archiveDiffExports.values(), archiveDiffExportStatus);
    archiveControls.append(archiveExportReviewLabel, archiveExport, archiveFileLabel, archiveInputLabel,
      archiveConflictLabel, archivePreviewButton, archiveApplyButton, archiveStatus, archivePreview, archiveDiffExportControls);
    historyArchive.append(historyArchiveTitle, historyArchiveHelp, archiveControls);

    const healthTrend = create('section');
    healthTrend.className = 'source-card-history-trend';
    const healthTitle = create('h4');
    healthTitle.textContent = '已保存快照的组健康趋势';
    const healthControls = create('div');
    const healthGroupLabel = create('label');
    healthGroupLabel.textContent = '趋势分组';
    const healthGroup = create('select');
    healthGroup.className = 'input';
    healthGroup.dataset.sourceCardRead = 'history-trend-group';
    healthGroupLabel.appendChild(healthGroup);
    const healthWindowLabel = create('label');
    healthWindowLabel.textContent = '从最新观察时间回看';
    const healthWindow = create('select');
    healthWindow.className = 'input';
    healthWindow.dataset.sourceCardRead = 'history-trend-window';
    for (const [value, text] of [['0', '全部历史'], ['7', '最近 7 天'], ['30', '最近 30 天']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      healthWindow.appendChild(option);
    }
    healthWindow.value = '0';
    healthWindowLabel.appendChild(healthWindow);
    const healthSampleLimitLabel = create('label');
    healthSampleLimitLabel.textContent = '图表与趋势导出样本上限';
    const healthSampleLimit = create('select');
    healthSampleLimit.className = 'input';
    healthSampleLimit.dataset.sourceCardRead = 'history-trend-sample-limit';
    for (const [value, text] of [['all', '全部窗口样本'], ['1', '最新 1 份'], ['2', '最新 2 份'], ['4', '最新 4 份'], ['8', '最新 8 份']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      healthSampleLimit.appendChild(option);
    }
    healthSampleLimit.value = 'all';
    healthSampleLimitLabel.appendChild(healthSampleLimit);
    const healthPeriodLabel = create('label');
    healthPeriodLabel.textContent = '前后周期长度';
    const healthPeriodWindow = create('select');
    healthPeriodWindow.className = 'input';
    healthPeriodWindow.dataset.sourceCardRead = 'history-trend-period-window';
    for (const [value, text] of [['7', '对照 7 日与前 7 日'], ['30', '对照 30 日与前 30 日']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      healthPeriodWindow.appendChild(option);
    }
    healthPeriodWindow.value = '7';
    healthPeriodLabel.appendChild(healthPeriodWindow);
    const healthMetricLabel = create('label');
    healthMetricLabel.textContent = '趋势指标';
    const healthMetric = create('select');
    healthMetric.className = 'input';
    healthMetric.dataset.sourceCardRead = 'history-trend-metric';
    for (const [value, text] of [['health', '组健康率'], ['coverage', '来源评估覆盖率']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      healthMetric.appendChild(option);
    }
    healthMetric.value = 'health';
    healthMetricLabel.appendChild(healthMetric);
    const healthStateLabel = create('label');
    healthStateLabel.textContent = '样本覆盖状态';
    const healthStateFilter = create('select');
    healthStateFilter.className = 'input';
    healthStateFilter.dataset.sourceCardRead = 'history-trend-state-filter';
    for (const [value, text] of [['all', '全部状态'], ['已评估', '仅已评估'], ['待评估', '仅待评估'],
      ['缺测', '仅缺测'], ['unobserved', '仅未包含/省略']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      healthStateFilter.appendChild(option);
    }
    healthStateFilter.value = 'all';
    healthStateLabel.appendChild(healthStateFilter);
    function trendPercentFilter(kind, title) {
      const label = create('label');
      label.textContent = title;
      const input = create('input');
      input.className = 'input';
      input.type = 'number';
      input.min = '0';
      input.max = '100';
      input.step = '1';
      input.inputMode = 'numeric';
      input.dataset.sourceCardRead = `history-trend-${kind}`;
      label.appendChild(input);
      return [label, input];
    }
    const [healthMinimumLabel, healthMinimum] = trendPercentFilter('minimum-percent', '指标最小值 %');
    const [healthMaximumLabel, healthMaximum] = trendPercentFilter('maximum-percent', '指标最大值 %');
    const [healthFromLabel, healthFrom] = historyDateField('history-trend-from', '观察开始 UTC 日期（含）');
    const [healthToLabel, healthTo] = historyDateField('history-trend-to', '观察结束 UTC 日期（含）');
    const healthTemplateLabel = create('label');
    healthTemplateLabel.textContent = '快照模板过滤';
    const healthTemplate = create('select');
    healthTemplate.className = 'input';
    healthTemplate.dataset.sourceCardRead = 'history-trend-template';
    for (const [value, text] of [['all', '全部模板'], ...[...REPORT_TEMPLATES].map(([key, item]) => [key, item.label])]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      healthTemplate.appendChild(option);
    }
    healthTemplate.value = 'all';
    healthTemplateLabel.appendChild(healthTemplate);
    const healthFilterReset = create('button');
    healthFilterReset.type = 'button';
    healthFilterReset.className = 'btn btn-ghost btn-sm';
    healthFilterReset.textContent = '重置分析过滤';
    healthFilterReset.dataset.sourceCardRead = 'history-trend-filter-reset';
    const healthAnomalyNext = create('button');
    healthAnomalyNext.type = 'button';
    healthAnomalyNext.className = 'btn btn-ghost btn-sm';
    healthAnomalyNext.textContent = '定位异常偏离';
    healthAnomalyNext.dataset.sourceCardRead = 'history-trend-anomaly-next';
    const healthAnomalySettingsPanel = create('details');
    healthAnomalySettingsPanel.className = 'source-card-history-anomaly-settings';
    const healthAnomalySettingsTitle = create('summary');
    healthAnomalySettingsTitle.textContent = '配置统计异常阈值';
    const healthAnomalySettingsHelp = create('p');
    healthAnomalySettingsHelp.textContent = '阈值仅影响当前账号本机的图表分类与说明，不是告警，不写入趋势 v4 文件。至少样本数为 3–32；百分点为 0.1–100；修正 MAD 分数为 1–10；IQR 乘数为 0.5–3。可先载入内置或自定义模板作草稿；模板不会自动应用，点击保存阈值后才重算。每账号最多 8 个自定义模板。';
    healthAnomalySettingsHelp.id = `source-card-health-anomaly-settings-help-${++groupSequence}`;
    const healthAnomalySettingsControls = create('div');
    healthAnomalySettingsControls.className = 'source-card-history-anomaly-settings-controls';
    const healthAnomalyTemplateNameLabel = create('label');
    healthAnomalyTemplateNameLabel.textContent = '阈值模板名称';
    const healthAnomalyTemplateName = create('input');
    healthAnomalyTemplateName.type = 'text';
    healthAnomalyTemplateName.className = 'input';
    healthAnomalyTemplateName.maxLength = 40;
    healthAnomalyTemplateName.autocomplete = 'off';
    healthAnomalyTemplateName.dataset.sourceCardRead = 'history-trend-anomaly-template-name';
    healthAnomalyTemplateNameLabel.appendChild(healthAnomalyTemplateName);
    const healthAnomalyTemplateLabel = create('label');
    healthAnomalyTemplateLabel.textContent = '阈值模板';
    const healthAnomalyTemplate = create('select');
    healthAnomalyTemplate.className = 'input';
    healthAnomalyTemplate.dataset.sourceCardRead = 'history-trend-anomaly-template';
    healthAnomalyTemplateLabel.appendChild(healthAnomalyTemplate);
    const healthAnomalyTemplateSave = create('button');
    healthAnomalyTemplateSave.type = 'button';
    healthAnomalyTemplateSave.className = 'btn btn-ghost btn-sm';
    healthAnomalyTemplateSave.dataset.sourceCardRead = 'history-trend-anomaly-template-save';
    healthAnomalyTemplateSave.textContent = '保存为模板';
    const healthAnomalyTemplateApply = create('button');
    healthAnomalyTemplateApply.type = 'button';
    healthAnomalyTemplateApply.className = 'btn btn-ghost btn-sm';
    healthAnomalyTemplateApply.dataset.sourceCardRead = 'history-trend-anomaly-template-apply';
    healthAnomalyTemplateApply.textContent = '载入为草稿';
    const healthAnomalyTemplateDelete = create('button');
    healthAnomalyTemplateDelete.type = 'button';
    healthAnomalyTemplateDelete.className = 'btn btn-ghost btn-sm';
    healthAnomalyTemplateDelete.dataset.sourceCardRead = 'history-trend-anomaly-template-delete';
    healthAnomalyTemplateDelete.textContent = '删除自定义模板';
    const healthAnomalyTemplateTransfer = create('details');
    healthAnomalyTemplateTransfer.className = 'source-card-anomaly-template-transfer';
    const healthAnomalyTemplateTransferTitle = create('summary');
    healthAnomalyTemplateTransferTitle.textContent = '模板导入与导出';
    const healthAnomalyTemplateTransferHelp = create('p');
    healthAnomalyTemplateTransferHelp.textContent = '模板包只保存名称和四项数字阈值，不包含账号、历史、组名或来源。任何拿到文件的人都能读取这些阈值；文件不会授予账号、管理权限或服务端访问。导入只保存接收方本机模板，不会应用阈值，也不会跨设备同步。';
    const healthAnomalyTemplateExport = create('button');
    healthAnomalyTemplateExport.type = 'button';
    healthAnomalyTemplateExport.className = 'btn btn-ghost btn-sm';
    healthAnomalyTemplateExport.dataset.sourceCardRead = 'history-trend-anomaly-template-export';
    healthAnomalyTemplateExport.textContent = '生成模板导出 JSON';
    const healthAnomalyTemplateExportCodeLabel = create('label');
    healthAnomalyTemplateExportCodeLabel.textContent = '可复制的模板 JSON';
    const healthAnomalyTemplateExportCode = create('textarea');
    healthAnomalyTemplateExportCode.className = 'input';
    healthAnomalyTemplateExportCode.rows = 3;
    healthAnomalyTemplateExportCode.readOnly = true;
    healthAnomalyTemplateExportCode.maxLength = HEALTH_TREND_ANOMALY_TEMPLATE_TRANSFER_SIZE;
    healthAnomalyTemplateExportCode.spellcheck = false;
    healthAnomalyTemplateExportCode.dataset.sourceCardRead = 'history-trend-anomaly-template-export-code';
    healthAnomalyTemplateExportCodeLabel.appendChild(healthAnomalyTemplateExportCode);
    const healthAnomalyTemplateFileLabel = create('label');
    healthAnomalyTemplateFileLabel.textContent = '选择模板 JSON 文件（也可直接粘贴）';
    const healthAnomalyTemplateFile = create('input');
    healthAnomalyTemplateFile.type = 'file';
    healthAnomalyTemplateFile.accept = '.json,application/json';
    healthAnomalyTemplateFile.className = 'input';
    healthAnomalyTemplateFile.dataset.sourceCardRead = 'history-trend-anomaly-template-file';
    healthAnomalyTemplateFileLabel.appendChild(healthAnomalyTemplateFile);
    const healthAnomalyTemplateImportLabel = create('label');
    healthAnomalyTemplateImportLabel.textContent = '模板导入 JSON';
    const healthAnomalyTemplateImport = create('textarea');
    healthAnomalyTemplateImport.className = 'input';
    healthAnomalyTemplateImport.rows = 4;
    healthAnomalyTemplateImport.maxLength = HEALTH_TREND_ANOMALY_TEMPLATE_TRANSFER_SIZE;
    healthAnomalyTemplateImport.spellcheck = false;
    healthAnomalyTemplateImport.autocomplete = 'off';
    healthAnomalyTemplateImport.dataset.sourceCardRead = 'history-trend-anomaly-template-import';
    healthAnomalyTemplateImportLabel.appendChild(healthAnomalyTemplateImport);
    const healthAnomalyTemplateConflictLabel = create('label');
    healthAnomalyTemplateConflictLabel.textContent = '同名模板处理';
    const healthAnomalyTemplateConflict = create('select');
    healthAnomalyTemplateConflict.className = 'input';
    healthAnomalyTemplateConflict.dataset.sourceCardRead = 'history-trend-anomaly-template-conflict';
    for (const [value, text] of [['keep', '保留本机同名模板'], ['replace', '用文件替换本机同名模板']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      healthAnomalyTemplateConflict.appendChild(option);
    }
    healthAnomalyTemplateConflict.value = 'keep';
    healthAnomalyTemplateConflictLabel.appendChild(healthAnomalyTemplateConflict);
    const healthAnomalyTemplatePreviewButton = create('button');
    healthAnomalyTemplatePreviewButton.type = 'button';
    healthAnomalyTemplatePreviewButton.className = 'btn btn-ghost btn-sm';
    healthAnomalyTemplatePreviewButton.dataset.sourceCardRead = 'history-trend-anomaly-template-preview';
    healthAnomalyTemplatePreviewButton.textContent = '验证并预览模板导入';
    const healthAnomalyTemplateApplyImport = create('button');
    healthAnomalyTemplateApplyImport.type = 'button';
    healthAnomalyTemplateApplyImport.className = 'btn btn-ghost btn-sm';
    healthAnomalyTemplateApplyImport.dataset.sourceCardRead = 'history-trend-anomaly-template-import-apply';
    healthAnomalyTemplateApplyImport.textContent = '确认导入模板';
    healthAnomalyTemplateApplyImport.disabled = true;
    const healthAnomalyTemplatePreview = create('div');
    healthAnomalyTemplatePreview.className = 'source-card-anomaly-template-preview';
    healthAnomalyTemplatePreview.dataset.sourceCardRead = 'history-trend-anomaly-template-preview-result';
    healthAnomalyTemplatePreview.setAttribute('role', 'region');
    healthAnomalyTemplatePreview.setAttribute('aria-label', '异常阈值模板导入预览');
    healthAnomalyTemplatePreview.tabIndex = 0;
    const healthAnomalyTemplateTransferStatus = create('p');
    healthAnomalyTemplateTransferStatus.dataset.sourceCardRead = 'history-trend-anomaly-template-transfer-status';
    healthAnomalyTemplateTransferStatus.setAttribute('role', 'status');
    healthAnomalyTemplateTransferStatus.setAttribute('aria-live', 'polite');
    healthAnomalyTemplateTransfer.append(healthAnomalyTemplateTransferTitle, healthAnomalyTemplateTransferHelp,
      healthAnomalyTemplateExport, healthAnomalyTemplateExportCodeLabel, healthAnomalyTemplateFileLabel,
      healthAnomalyTemplateImportLabel, healthAnomalyTemplateConflictLabel, healthAnomalyTemplatePreviewButton,
      healthAnomalyTemplateApplyImport, healthAnomalyTemplatePreview, healthAnomalyTemplateTransferStatus);
    const healthAnomalyTemplateVersionsPanel = create('details');
    healthAnomalyTemplateVersionsPanel.className = 'source-card-anomaly-template-versions';
    const healthAnomalyTemplateVersionsTitle = create('summary');
    healthAnomalyTemplateVersionsTitle.textContent = '模板版本、差异与恢复';
    const healthAnomalyTemplateVersionsHelp = create('p');
    healthAnomalyTemplateVersionsHelp.textContent = '模板修改、替换或删除前会留存旧版本；最多保留 32 条账号本机版本。比较只显示四项阈值；恢复会用旧值替换当前模板并同时留存当前值，之后仍需单独载入草稿并保存阈值才会应用。';
    const healthAnomalyTemplateVersionNameLabel = create('label');
    healthAnomalyTemplateVersionNameLabel.textContent = '查看模板';
    const healthAnomalyTemplateVersionName = create('select');
    healthAnomalyTemplateVersionName.className = 'input';
    healthAnomalyTemplateVersionName.dataset.sourceCardRead = 'history-trend-anomaly-template-version-name';
    healthAnomalyTemplateVersionNameLabel.appendChild(healthAnomalyTemplateVersionName);
    const healthAnomalyTemplateVersionLabel = create('label');
    healthAnomalyTemplateVersionLabel.textContent = '历史版本';
    const healthAnomalyTemplateVersion = create('select');
    healthAnomalyTemplateVersion.className = 'input';
    healthAnomalyTemplateVersion.dataset.sourceCardRead = 'history-trend-anomaly-template-version';
    healthAnomalyTemplateVersionLabel.appendChild(healthAnomalyTemplateVersion);
    const healthAnomalyTemplateVersionCompare = create('button');
    healthAnomalyTemplateVersionCompare.type = 'button';
    healthAnomalyTemplateVersionCompare.className = 'btn btn-ghost btn-sm';
    healthAnomalyTemplateVersionCompare.dataset.sourceCardRead = 'history-trend-anomaly-template-version-compare';
    healthAnomalyTemplateVersionCompare.textContent = '比较所选版本';
    const healthAnomalyTemplateVersionRestore = create('button');
    healthAnomalyTemplateVersionRestore.type = 'button';
    healthAnomalyTemplateVersionRestore.className = 'btn btn-ghost btn-sm';
    healthAnomalyTemplateVersionRestore.dataset.sourceCardRead = 'history-trend-anomaly-template-version-restore';
    healthAnomalyTemplateVersionRestore.textContent = '恢复此模板版本';
    const healthAnomalyTemplateVersionPreview = create('div');
    healthAnomalyTemplateVersionPreview.className = 'source-card-anomaly-template-version-preview';
    healthAnomalyTemplateVersionPreview.dataset.sourceCardRead = 'history-trend-anomaly-template-version-preview';
    healthAnomalyTemplateVersionPreview.setAttribute('role', 'region');
    healthAnomalyTemplateVersionPreview.setAttribute('aria-label', '阈值模板版本差异');
    healthAnomalyTemplateVersionPreview.tabIndex = 0;
    const healthAnomalyTemplateVersionStatus = create('p');
    healthAnomalyTemplateVersionStatus.dataset.sourceCardRead = 'history-trend-anomaly-template-version-status';
    healthAnomalyTemplateVersionStatus.setAttribute('role', 'status');
    healthAnomalyTemplateVersionStatus.setAttribute('aria-live', 'polite');
    healthAnomalyTemplateVersionsPanel.append(healthAnomalyTemplateVersionsTitle, healthAnomalyTemplateVersionsHelp,
      healthAnomalyTemplateVersionNameLabel, healthAnomalyTemplateVersionLabel, healthAnomalyTemplateVersionCompare,
      healthAnomalyTemplateVersionRestore, healthAnomalyTemplateVersionPreview, healthAnomalyTemplateVersionStatus);
    function anomalySettingInput(kind, labelText, min, max, step, value) {
      const label = create('label');
      label.textContent = labelText;
      const input = create('input');
      input.type = 'number';
      input.className = 'input';
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(value);
      input.inputMode = 'decimal';
      input.dataset.sourceCardRead = `history-trend-anomaly-${kind}`;
      label.appendChild(input);
      healthAnomalySettingsControls.appendChild(label);
      return input;
    }
    const healthAnomalyMinimumSamples = anomalySettingInput('minimum-samples', '不同 UTC 时刻最少样本数', 3, 32, 1,
      HEALTH_TREND_ANOMALY_DEFAULTS.minimumSamples);
    const healthAnomalyMinimumDeviation = anomalySettingInput('minimum-deviation', 'MAD/平坦基线最小偏差百分点', 0.1, 100, 0.1,
      HEALTH_TREND_ANOMALY_DEFAULTS.minimumDeviation);
    const healthAnomalyMadScore = anomalySettingInput('mad-score', '修正 MAD 最低分数', 1, 10, 0.1,
      HEALTH_TREND_ANOMALY_DEFAULTS.modifiedMadScore);
    const healthAnomalyIqrMultiplier = anomalySettingInput('iqr-multiplier', 'IQR 栅栏乘数', 0.5, 3, 0.1,
      HEALTH_TREND_ANOMALY_DEFAULTS.iqrMultiplier);
    const healthAnomalySave = create('button');
    healthAnomalySave.type = 'button';
    healthAnomalySave.className = 'btn btn-ghost btn-sm';
    healthAnomalySave.dataset.sourceCardRead = 'history-trend-anomaly-save';
    healthAnomalySave.textContent = '保存并重算阈值';
    const healthAnomalyReset = create('button');
    healthAnomalyReset.type = 'button';
    healthAnomalyReset.className = 'btn btn-ghost btn-sm';
    healthAnomalyReset.dataset.sourceCardRead = 'history-trend-anomaly-reset';
    healthAnomalyReset.textContent = '恢复默认并保存';
    const healthAnomalySettingsStatus = create('p');
    healthAnomalySettingsStatus.dataset.sourceCardRead = 'history-trend-anomaly-settings-status';
    healthAnomalySettingsStatus.setAttribute('role', 'status');
    healthAnomalySettingsStatus.setAttribute('aria-live', 'polite');
    healthAnomalySettingsStatus.id = `source-card-health-anomaly-settings-${++groupSequence}`;
    const healthAnomalyTemplateStatus = create('p');
    healthAnomalyTemplateStatus.dataset.sourceCardRead = 'history-trend-anomaly-template-status';
    healthAnomalyTemplateStatus.setAttribute('role', 'status');
    healthAnomalyTemplateStatus.setAttribute('aria-live', 'polite');
    healthAnomalyTemplateStatus.id = `source-card-health-anomaly-template-status-${++groupSequence}`;
    for (const input of [healthAnomalyMinimumSamples, healthAnomalyMinimumDeviation, healthAnomalyMadScore, healthAnomalyIqrMultiplier]) {
      input.setAttribute('aria-describedby', `${healthAnomalySettingsHelp.id} ${healthAnomalySettingsStatus.id}`);
    }
    healthAnomalyTemplateName.setAttribute('aria-describedby', `${healthAnomalySettingsHelp.id} ${healthAnomalyTemplateStatus.id}`);
    healthAnomalyTemplate.setAttribute('aria-describedby', `${healthAnomalySettingsHelp.id} ${healthAnomalyTemplateStatus.id}`);
    healthAnomalySettingsControls.append(healthAnomalyTemplateNameLabel, healthAnomalyTemplateLabel,
      healthAnomalyTemplateSave, healthAnomalyTemplateApply, healthAnomalyTemplateDelete,
      healthAnomalyTemplateStatus, healthAnomalySave, healthAnomalyReset, healthAnomalySettingsStatus);
    healthAnomalySettingsPanel.append(healthAnomalySettingsTitle, healthAnomalySettingsHelp,
      healthAnomalySettingsControls, healthAnomalyTemplateTransfer, healthAnomalyTemplateVersionsPanel);
    const healthTrendExports = create('div');
    healthTrendExports.className = 'source-card-history-trend-actions';
    const healthTrendExportButtons = new Map();
    for (const format of ['json', 'csv']) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = `导出趋势覆盖 ${format.toUpperCase()}`;
      button.dataset.sourceCardRead = `history-trend-export-${format}`;
      button.addEventListener('click', () => exportHealthTrend(format, button));
      healthTrendExportButtons.set(format, button);
      healthTrendExports.appendChild(button);
    }
    const healthTrendExportStatus = create('span');
    healthTrendExportStatus.id = `source-card-health-trend-status-${++groupSequence}`;
    healthTrendExportStatus.dataset.sourceCardRead = 'history-trend-export-status';
    healthTrendExportStatus.setAttribute('role', 'status');
    healthTrendExportStatus.setAttribute('aria-live', 'polite');
    for (const input of [healthFrom, healthTo, healthTemplate]) input.setAttribute('aria-describedby', healthTrendExportStatus.id);
    healthControls.append(healthGroupLabel, healthWindowLabel, healthSampleLimitLabel, healthPeriodLabel, healthMetricLabel,
      healthStateLabel, healthMinimumLabel, healthMaximumLabel, healthFromLabel, healthToLabel, healthTemplateLabel,
      healthFilterReset, healthAnomalyNext, healthAnomalySettingsPanel, healthTrendExports);
    const healthSummary = create('p');
    healthSummary.dataset.sourceCardRead = 'history-trend-summary';
    healthSummary.setAttribute('role', 'status');
    const healthTrendStatistics = create('p');
    healthTrendStatistics.className = 'source-card-history-trend-statistics';
    healthTrendStatistics.dataset.sourceCardRead = 'history-trend-statistics';
    healthTrendStatistics.setAttribute('role', 'status');
    const healthAnomalyStatus = create('p');
    healthAnomalyStatus.className = 'source-card-history-anomaly-status';
    healthAnomalyStatus.dataset.sourceCardRead = 'history-trend-anomaly-status';
    healthAnomalyStatus.id = `source-card-health-anomaly-status-${++groupSequence}`;
    healthAnomalyNext.setAttribute('aria-describedby', healthAnomalyStatus.id);
    healthAnomalyStatus.setAttribute('role', 'status');
    healthAnomalyStatus.setAttribute('aria-live', 'polite');
    const healthPeriodSummary = create('p');
    healthPeriodSummary.className = 'source-card-history-period-summary';
    healthPeriodSummary.dataset.sourceCardRead = 'history-trend-period-summary';
    healthPeriodSummary.setAttribute('role', 'status');
    const healthPeriodRows = create('dl');
    healthPeriodRows.className = 'source-card-history-period-results';
    healthPeriodRows.dataset.sourceCardRead = 'history-trend-period-rows';
    healthPeriodRows.setAttribute('aria-label', '前后 UTC 周期健康和评估覆盖对比');
    const healthChart = create('figure');
    const healthDetails = create('details');
    const healthDetailsTitle = create('summary');
    healthDetailsTitle.textContent = '逐快照样本与评估覆盖';
    const healthTable = create('table');
    healthTable.setAttribute('aria-label', '已保存健康快照的逐点计数与评估覆盖');
    const healthTableHead = create('thead');
    const healthTableTitles = create('tr');
    for (const text of ['样本序号 / UTC 观察时间', '组级结果', '评估覆盖', '趋势偏离']) {
      const heading = create('th');
      heading.setAttribute('scope', 'col');
      heading.textContent = text;
      healthTableTitles.appendChild(heading);
    }
    const healthTableBody = create('tbody');
    healthTableBody.dataset.sourceCardRead = 'history-trend-rows';
    healthTableHead.appendChild(healthTableTitles);
    healthTable.append(healthTableHead, healthTableBody);
    healthDetails.append(healthDetailsTitle, healthTable);
    let healthAnomalyCursor = -1;
    let healthAnomalyDefinition = '';
    healthAnomalyNext.addEventListener('click', () => {
      if (healthAnomalyNext.disabled || !healthDetails.isConnected) return;
      const markedRows = [...healthTableBody.children].filter(row => row.dataset.healthTrendAnomaly === 'true');
      if (!markedRows.length) return;
      healthAnomalyCursor = (healthAnomalyCursor + 1) % markedRows.length;
      const row = markedRows[healthAnomalyCursor];
      healthDetails.open = true;
      row.focus();
      healthAnomalyStatus.textContent = `已定位第 ${healthAnomalyCursor + 1}/${markedRows.length} 个统计偏离样本：${row.getAttribute('aria-label')}。${healthAnomalyDefinition}；不是服务事故或告警。`;
    });
    healthTrend.append(healthTitle, healthControls, healthSummary, healthTrendStatistics, healthTrendExportStatus,
      healthAnomalyStatus, healthPeriodSummary, healthPeriodRows, healthChart, healthDetails);
    const templateTrend = create('details');
    templateTrend.className = 'source-card-template-trend';
    const templateTrendTitle = create('summary');
    templateTrendTitle.textContent = '报告模板留存趋势';
    const templateTrendHelp = create('p');
    templateTrendHelp.textContent = '仅统计当前账号本机仍保留的对比历史，按保存时间的 UTC 日汇总；不是使用次数或下载次数。窗口从最新留存日期回看，删除历史会同步扣除。导出包含前后周期逐模板占比和百分点变化；空周期分母为零时不计算占比。文件只含模板类型、日期和数量，不含账号、历史名、组名或健康数据。';
    const templateTrendControls = create('div');
    const templateTrendWindowLabel = create('label');
    templateTrendWindowLabel.textContent = '模板趋势窗口';
    const templateTrendWindow = create('select');
    templateTrendWindow.className = 'input';
    templateTrendWindow.dataset.sourceCardRead = 'template-trend-window';
    for (const days of [7, 30]) {
      const option = create('option');
      option.value = String(days);
      option.textContent = `最新留存日起 ${days} 天`;
      templateTrendWindow.appendChild(option);
    }
    templateTrendWindow.value = '7';
    templateTrendWindowLabel.appendChild(templateTrendWindow);
    const templateTrendFilterLabel = create('label');
    templateTrendFilterLabel.textContent = '模板类型';
    const templateTrendFilter = create('select');
    templateTrendFilter.className = 'input';
    templateTrendFilter.dataset.sourceCardRead = 'template-trend-filter';
    for (const [value, text] of [['all', '全部模板'], ...[...REPORT_TEMPLATES].map(([value, definition]) => [value, definition.label])]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      templateTrendFilter.appendChild(option);
    }
    templateTrendFilter.value = 'all';
    templateTrendFilterLabel.appendChild(templateTrendFilter);
    const trendPresetNameLabel = create('label');
    trendPresetNameLabel.textContent = '趋势预设名称';
    const trendPresetName = create('input');
    trendPresetName.className = 'input';
    trendPresetName.maxLength = 40;
    trendPresetName.autocomplete = 'off';
    trendPresetName.dataset.sourceCardRead = 'template-trend-preset-name';
    trendPresetNameLabel.appendChild(trendPresetName);
    const trendPresetPickerLabel = create('label');
    trendPresetPickerLabel.textContent = '已保存趋势预设';
    const trendPresetPicker = create('select');
    trendPresetPicker.className = 'input';
    trendPresetPicker.dataset.sourceCardRead = 'template-trend-preset-picker';
    trendPresetPickerLabel.appendChild(trendPresetPicker);
    const trendPresetComparePanel = create('fieldset');
    trendPresetComparePanel.className = 'source-card-trend-preset-compare';
    const trendPresetCompareLegend = create('legend');
    trendPresetCompareLegend.textContent = '趋势预设并列复盘';
    const trendPresetCompareHelp = create('p');
    trendPresetCompareHelp.textContent = '选择 2–4 个预设，对照健康指标趋势、相邻观察日健康周期与模板留存周期；高级状态/日期/健康模板筛选仅作用健康指标趋势。缺测、待评估及未知指标不补成零。此操作不切换当前趋势。';
    const trendPresetCompareChoices = create('div');
    trendPresetCompareChoices.dataset.sourceCardRead = 'template-trend-preset-compare-choices';
    const trendPresetCompareFilters = create('div');
    trendPresetCompareFilters.className = 'source-card-trend-preset-compare-filters';
    const trendPresetCompareSearchLabel = create('label');
    trendPresetCompareSearchLabel.textContent = '复盘名称或分组查找';
    const trendPresetCompareSearch = create('input');
    trendPresetCompareSearch.type = 'search';
    trendPresetCompareSearch.className = 'input';
    trendPresetCompareSearch.maxLength = 64;
    trendPresetCompareSearch.value = '';
    trendPresetCompareSearch.autocomplete = 'off';
    trendPresetCompareSearch.dataset.sourceCardRead = 'template-trend-preset-compare-search';
    trendPresetCompareSearchLabel.appendChild(trendPresetCompareSearch);
    const trendPresetCompareMetricLabel = create('label');
    trendPresetCompareMetricLabel.textContent = '复盘指标';
    const trendPresetCompareMetric = create('select');
    trendPresetCompareMetric.className = 'input';
    trendPresetCompareMetric.dataset.sourceCardRead = 'template-trend-preset-compare-metric';
    for (const [value, text] of [['all', '全部指标'], ['health', '健康率'], ['coverage', '来源评估覆盖率']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      trendPresetCompareMetric.appendChild(option);
    }
    trendPresetCompareMetric.value = 'all';
    trendPresetCompareMetricLabel.appendChild(trendPresetCompareMetric);
    const trendPresetCompareDirectionLabel = create('label');
    trendPresetCompareDirectionLabel.textContent = '稳健趋势方向';
    const trendPresetCompareDirection = create('select');
    trendPresetCompareDirection.className = 'input';
    trendPresetCompareDirection.dataset.sourceCardRead = 'template-trend-preset-compare-direction';
    for (const [value, text] of [['all', '全部方向'], ['improving', '改善'], ['declining', '下降'], ['stable', '稳定'], ['insufficient', '样本不足']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      trendPresetCompareDirection.appendChild(option);
    }
    trendPresetCompareDirection.value = 'all';
    trendPresetCompareDirectionLabel.appendChild(trendPresetCompareDirection);
    const trendPresetCompareMinimumLabel = create('label');
    trendPresetCompareMinimumLabel.textContent = '至少有效指标点';
    const trendPresetCompareMinimum = create('input');
    trendPresetCompareMinimum.type = 'number';
    trendPresetCompareMinimum.className = 'input';
    trendPresetCompareMinimum.min = '0';
    trendPresetCompareMinimum.max = String(REPORT_COMPARISON_HISTORY_LIMIT);
    trendPresetCompareMinimum.step = '1';
    trendPresetCompareMinimum.value = '0';
    trendPresetCompareMinimum.inputMode = 'numeric';
    trendPresetCompareMinimum.dataset.sourceCardRead = 'template-trend-preset-compare-minimum';
    trendPresetCompareMinimumLabel.appendChild(trendPresetCompareMinimum);
    const trendPresetCompareChangeMinimumLabel = create('label');
    trendPresetCompareChangeMinimumLabel.textContent = '最低百分点变化';
    const trendPresetCompareChangeMinimum = create('input');
    trendPresetCompareChangeMinimum.type = 'number';
    trendPresetCompareChangeMinimum.className = 'input';
    trendPresetCompareChangeMinimum.min = '-100';
    trendPresetCompareChangeMinimum.max = '100';
    trendPresetCompareChangeMinimum.step = '0.1';
    trendPresetCompareChangeMinimum.value = '';
    trendPresetCompareChangeMinimum.inputMode = 'decimal';
    trendPresetCompareChangeMinimum.dataset.sourceCardRead = 'template-trend-preset-compare-change-minimum';
    trendPresetCompareChangeMinimumLabel.appendChild(trendPresetCompareChangeMinimum);
    const trendPresetCompareChangeMaximumLabel = create('label');
    trendPresetCompareChangeMaximumLabel.textContent = '最高百分点变化';
    const trendPresetCompareChangeMaximum = create('input');
    trendPresetCompareChangeMaximum.type = 'number';
    trendPresetCompareChangeMaximum.className = 'input';
    trendPresetCompareChangeMaximum.min = '-100';
    trendPresetCompareChangeMaximum.max = '100';
    trendPresetCompareChangeMaximum.step = '0.1';
    trendPresetCompareChangeMaximum.value = '';
    trendPresetCompareChangeMaximum.inputMode = 'decimal';
    trendPresetCompareChangeMaximum.dataset.sourceCardRead = 'template-trend-preset-compare-change-maximum';
    trendPresetCompareChangeMaximumLabel.appendChild(trendPresetCompareChangeMaximum);
    const trendPresetCompareFilterClear = create('button');
    trendPresetCompareFilterClear.type = 'button';
    trendPresetCompareFilterClear.className = 'btn btn-ghost btn-sm';
    trendPresetCompareFilterClear.textContent = '清除复盘筛选';
    trendPresetCompareFilterClear.dataset.sourceCardRead = 'template-trend-preset-compare-filter-clear';
    trendPresetCompareFilters.append(trendPresetCompareSearchLabel, trendPresetCompareMetricLabel,
      trendPresetCompareDirectionLabel, trendPresetCompareMinimumLabel, trendPresetCompareChangeMinimumLabel,
      trendPresetCompareChangeMaximumLabel, trendPresetCompareFilterClear);
    const trendPresetCompareActions = create('div');
    trendPresetCompareActions.className = 'source-card-comparison-history-controls';
    const trendPresetCompareSelect = create('button');
    trendPresetCompareSelect.type = 'button';
    trendPresetCompareSelect.className = 'btn btn-ghost btn-sm';
    trendPresetCompareSelect.textContent = '选择前四份';
    trendPresetCompareSelect.dataset.sourceCardRead = 'template-trend-preset-compare-select';
    const trendPresetCompareClear = create('button');
    trendPresetCompareClear.type = 'button';
    trendPresetCompareClear.className = 'btn btn-ghost btn-sm';
    trendPresetCompareClear.textContent = '清除复盘选择';
    trendPresetCompareClear.dataset.sourceCardRead = 'template-trend-preset-compare-clear';
    const trendPresetCompareRun = create('button');
    trendPresetCompareRun.type = 'button';
    trendPresetCompareRun.className = 'btn btn-ghost btn-sm';
    trendPresetCompareRun.textContent = '生成并列复盘';
    trendPresetCompareRun.dataset.sourceCardRead = 'template-trend-preset-compare-run';
    trendPresetCompareActions.append(trendPresetCompareSelect, trendPresetCompareClear, trendPresetCompareRun);
    const trendPresetCompareStatus = create('p');
    trendPresetCompareStatus.dataset.sourceCardRead = 'template-trend-preset-compare-status';
    trendPresetCompareStatus.setAttribute('role', 'status');
    trendPresetCompareStatus.setAttribute('aria-live', 'polite');
    const trendPresetCompareRows = create('div');
    trendPresetCompareRows.dataset.sourceCardRead = 'template-trend-preset-compare-results';
    trendPresetCompareRows.setAttribute('role', 'region');
    trendPresetCompareRows.setAttribute('aria-label', '趋势预设本机并列复盘结果');
    trendPresetCompareRows.tabIndex = -1;
    trendPresetComparePanel.append(trendPresetCompareLegend, trendPresetCompareHelp, trendPresetCompareChoices,
      trendPresetCompareFilters, trendPresetCompareActions, trendPresetCompareStatus, trendPresetCompareRows);
    const trendPresetSave = create('button');
    trendPresetSave.type = 'button';
    trendPresetSave.className = 'btn btn-ghost btn-sm';
    trendPresetSave.dataset.sourceCardRead = 'template-trend-preset-save';
    trendPresetSave.textContent = '保存趋势预设';
    const trendPresetApply = create('button');
    trendPresetApply.type = 'button';
    trendPresetApply.className = 'btn btn-ghost btn-sm';
    trendPresetApply.dataset.sourceCardRead = 'template-trend-preset-apply';
    trendPresetApply.textContent = '应用趋势预设';
    const trendPresetDelete = create('button');
    trendPresetDelete.type = 'button';
    trendPresetDelete.className = 'btn btn-ghost btn-sm';
    trendPresetDelete.dataset.sourceCardRead = 'template-trend-preset-delete';
    trendPresetDelete.textContent = '删除趋势预设';
    const trendPresetRefresh = create('button');
    trendPresetRefresh.type = 'button';
    trendPresetRefresh.className = 'btn btn-ghost btn-sm';
    trendPresetRefresh.dataset.sourceCardRead = 'template-trend-preset-refresh';
    trendPresetRefresh.textContent = '重新读取预设';
    function trendManagementButton(kind, text) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = text;
      button.dataset.sourceCardRead = `template-trend-preset-${kind}`;
      return button;
    }
    const trendPresetRename = trendManagementButton('rename', '按输入名称重命名所选');
    const trendPresetDuplicate = trendManagementButton('duplicate', '复制所选为新预设');
    const trendPresetCompare = trendManagementButton('compare', '对照当前趋势条件');
    const trendPresetUpdate = trendManagementButton('update', '预览以当前条件更新所选');
    const trendPresetConfirmUpdate = trendManagementButton('confirm-update', '确认更新趋势预设');
    const trendPresetCancelUpdate = trendManagementButton('cancel-update', '取消更新');
    const trendPresetEditPreview = create('div');
    trendPresetEditPreview.className = 'source-card-filter-preset-transfer-preview';
    trendPresetEditPreview.dataset.sourceCardRead = 'template-trend-preset-edit-preview';
    trendPresetEditPreview.setAttribute('role', 'region');
    trendPresetEditPreview.setAttribute('aria-label', '所选趋势预设更新前后差异');
    trendPresetEditPreview.setAttribute('aria-live', 'polite');
    const trendPresetComparePreview = create('div');
    trendPresetComparePreview.className = 'source-card-filter-preset-transfer-preview';
    trendPresetComparePreview.dataset.sourceCardRead = 'template-trend-preset-compare-preview';
    trendPresetComparePreview.setAttribute('role', 'region');
    trendPresetComparePreview.setAttribute('aria-label', '保存趋势预设与当前条件对照');
    trendPresetComparePreview.setAttribute('aria-live', 'polite');
    trendPresetComparePreview.tabIndex = -1;
    const trendPresetExportScopeLabel = create('label');
    trendPresetExportScopeLabel.textContent = '预设文件范围（含名称和组键）';
    const trendPresetExportScope = create('select');
    trendPresetExportScope.className = 'input';
    trendPresetExportScope.dataset.sourceCardRead = 'template-trend-preset-export-scope';
    for (const [value, text] of [['selected', '仅所选预设'], ['all', '全部本机预设']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      trendPresetExportScope.appendChild(option);
    }
    trendPresetExportScope.value = 'selected';
    trendPresetExportScopeLabel.appendChild(trendPresetExportScope);
    const trendPresetExports = new Map();
    for (const format of ['json', 'csv']) {
      const button = trendManagementButton(`export-${format}`, `导出预设 ${format.toUpperCase()}`);
      button.addEventListener('click', () => exportTrendPresets(format, button));
      trendPresetExports.set(format, button);
    }
    const trendPresetStatus = create('span');
    trendPresetStatus.setAttribute('role', 'status');
    trendPresetStatus.setAttribute('aria-live', 'polite');
    trendPresetStatus.dataset.sourceCardRead = 'template-trend-preset-status';
    const trendPresetSharing = create('details');
    trendPresetSharing.className = 'source-card-health-trend-preset-sharing';
    const trendPresetSharingTitle = create('summary');
    trendPresetSharingTitle.textContent = '健康趋势预设分享与迁移';
    const trendPresetSharingHelp = create('p');
    trendPresetSharingHelp.textContent = '分享码仅包含趋势预设名称、组键和窗口条件，不包含健康历史、账号或历史名称；组名可能敏感。接收方预览后才写入本机，找不到的分组会在预览和应用时明确提示。';
    const trendPresetSharingControls = create('div');
    trendPresetSharingControls.className = 'source-card-template-trend-controls';
    const trendPresetShareSelected = create('button');
    trendPresetShareSelected.type = 'button';
    trendPresetShareSelected.className = 'btn btn-ghost btn-sm';
    trendPresetShareSelected.textContent = '分享所选趋势预设';
    trendPresetShareSelected.dataset.sourceCardRead = 'template-trend-share-selected';
    const trendPresetShareAll = create('button');
    trendPresetShareAll.type = 'button';
    trendPresetShareAll.className = 'btn btn-ghost btn-sm';
    trendPresetShareAll.textContent = '分享全部趋势预设';
    trendPresetShareAll.dataset.sourceCardRead = 'template-trend-share-all';
    const trendPresetShareOutputLabel = create('label');
    trendPresetShareOutputLabel.textContent = '本机生成的趋势预设分享码';
    const trendPresetShareOutput = create('textarea');
    trendPresetShareOutput.className = 'input';
    trendPresetShareOutput.readOnly = true;
    trendPresetShareOutput.value = '';
    trendPresetShareOutput.rows = 2;
    trendPresetShareOutput.maxLength = REPORT_HISTORY_TREND_SHARE_LIMIT;
    trendPresetShareOutput.spellcheck = false;
    trendPresetShareOutput.dataset.sourceCardRead = 'template-trend-share-output';
    trendPresetShareOutputLabel.appendChild(trendPresetShareOutput);
    const trendPresetShareCopy = create('button');
    trendPresetShareCopy.type = 'button';
    trendPresetShareCopy.className = 'btn btn-ghost btn-sm';
    trendPresetShareCopy.textContent = '复制趋势预设分享码';
    trendPresetShareCopy.dataset.sourceCardRead = 'template-trend-share-copy';
    const trendPresetShareInputLabel = create('label');
    trendPresetShareInputLabel.textContent = '粘贴趋势预设分享码或导出的 JSON';
    const trendPresetShareInput = create('textarea');
    trendPresetShareInput.className = 'input';
    trendPresetShareInput.rows = 2;
    trendPresetShareInput.value = '';
    trendPresetShareInput.maxLength = REPORT_HISTORY_TREND_SHARE_LIMIT;
    trendPresetShareInput.spellcheck = false;
    trendPresetShareInput.autocomplete = 'off';
    trendPresetShareInput.dataset.sourceCardRead = 'template-trend-share-input';
    trendPresetShareInputLabel.appendChild(trendPresetShareInput);
    const trendPresetShareModeLabel = create('label');
    trendPresetShareModeLabel.textContent = '同名预设处理';
    const trendPresetShareMode = create('select');
    trendPresetShareMode.className = 'input';
    trendPresetShareMode.dataset.sourceCardRead = 'template-trend-share-mode';
    for (const [value, text] of [['keep', '保留本机同名项'], ['replace', '用分享内容替换同名项']]) {
      const option = create('option');
      option.value = value;
      option.textContent = text;
      trendPresetShareMode.appendChild(option);
    }
    trendPresetShareMode.value = 'keep';
    trendPresetShareModeLabel.appendChild(trendPresetShareMode);
    const trendPresetShareSelectAll = create('button');
    trendPresetShareSelectAll.type = 'button';
    trendPresetShareSelectAll.className = 'btn btn-ghost btn-sm';
    trendPresetShareSelectAll.textContent = '全选分享预设';
    trendPresetShareSelectAll.dataset.sourceCardRead = 'template-trend-share-select-all';
    trendPresetShareSelectAll.disabled = true;
    const trendPresetShareSelectNone = create('button');
    trendPresetShareSelectNone.type = 'button';
    trendPresetShareSelectNone.className = 'btn btn-ghost btn-sm';
    trendPresetShareSelectNone.textContent = '清空导入选择';
    trendPresetShareSelectNone.dataset.sourceCardRead = 'template-trend-share-select-none';
    trendPresetShareSelectNone.disabled = true;
    const trendPresetSharePreviewButton = create('button');
    trendPresetSharePreviewButton.type = 'button';
    trendPresetSharePreviewButton.className = 'btn btn-ghost btn-sm';
    trendPresetSharePreviewButton.textContent = '预览趋势预设导入';
    trendPresetSharePreviewButton.dataset.sourceCardRead = 'template-trend-share-preview';
    const trendPresetShareApplyButton = create('button');
    trendPresetShareApplyButton.type = 'button';
    trendPresetShareApplyButton.className = 'btn btn-ghost btn-sm';
    trendPresetShareApplyButton.textContent = '确认导入趋势预设';
    trendPresetShareApplyButton.dataset.sourceCardRead = 'template-trend-share-apply';
    trendPresetShareApplyButton.disabled = true;
    const trendPresetSharePreview = create('div');
    trendPresetSharePreview.className = 'source-card-filter-preset-transfer-preview';
    trendPresetSharePreview.dataset.sourceCardRead = 'template-trend-share-preview-result';
    trendPresetSharePreview.setAttribute('role', 'region');
    trendPresetSharePreview.setAttribute('aria-label', '健康趋势预设导入差异');
    trendPresetSharePreview.setAttribute('aria-live', 'polite');
    trendPresetSharePreview.tabIndex = -1;
    const trendPresetShareStatus = create('span');
    trendPresetShareStatus.dataset.sourceCardRead = 'template-trend-share-status';
    trendPresetShareStatus.setAttribute('role', 'status');
    trendPresetShareStatus.setAttribute('aria-live', 'polite');
    trendPresetSharingControls.append(trendPresetShareSelected, trendPresetShareAll, trendPresetShareOutputLabel,
      trendPresetShareCopy, trendPresetShareInputLabel, trendPresetShareModeLabel, trendPresetShareSelectAll,
      trendPresetShareSelectNone, trendPresetSharePreviewButton, trendPresetShareApplyButton);
    trendPresetSharing.append(trendPresetSharingTitle, trendPresetSharingHelp, trendPresetSharingControls,
      trendPresetSharePreview, trendPresetShareStatus);
    const templateTrendStatus = create('p');
    templateTrendStatus.dataset.sourceCardRead = 'template-trend-status';
    templateTrendStatus.setAttribute('aria-live', 'polite');
    const templateTrendRows = create('div');
    templateTrendRows.className = 'source-card-template-trend-rows';
    templateTrendRows.dataset.sourceCardRead = 'template-trend-rows';
    templateTrendRows.setAttribute('role', 'list');
    templateTrendRows.setAttribute('aria-label', '各 UTC 日留存的报告模板数量');
    templateTrendRows.tabIndex = 0;
    templateTrendControls.append(templateTrendWindowLabel, templateTrendFilterLabel, trendPresetNameLabel,
      trendPresetPickerLabel, trendPresetSave, trendPresetApply, trendPresetDelete, trendPresetRefresh,
      trendPresetRename, trendPresetDuplicate, trendPresetCompare, trendPresetUpdate, trendPresetConfirmUpdate, trendPresetCancelUpdate,
      trendPresetExportScopeLabel, ...trendPresetExports.values());
    const templateTrendExports = new Map();
    for (const format of ['json', 'csv']) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = `导出模板趋势 ${format.toUpperCase()}`;
      button.dataset.sourceCardRead = `template-trend-${format}`;
      button.addEventListener('click', () => exportTemplateTrend(format, button));
      templateTrendExports.set(format, button);
      templateTrendControls.appendChild(button);
    }
    templateTrend.append(templateTrendTitle, templateTrendHelp, templateTrendControls, trendPresetEditPreview,
      trendPresetComparePreview, trendPresetStatus, trendPresetComparePanel,
      trendPresetSharing,
      templateTrendStatus, templateTrendRows);
    panel.append(summary, help, coverageStatus, coverageComparison, nameLabel, listLabel, baselineLabel, targetLabel,
      exportFilterPresets.panel, controls, historyStatistics, output,
      status, series, management, sharing, historyArchive, healthTrend, templateTrend);
    let entries = [];
    let snapshot;
    let pending = '';
    let archivePreviewData = null;
    let archiveConflictChoices = new Map();
    let historyReviewHasRendered = false;
    let healthAnomalySettings = { ...HEALTH_TREND_ANOMALY_DEFAULTS };
    let healthAnomalySettingsSnapshot = null;
    let healthAnomalySettingsMessage = '';
    let healthAnomalySettingsFeedback = '';
    const managedNames = new Set();
    let pendingManagement = '';
    let pendingManagementUndo = false;
    let historyDeletionUndo = null;
    let reviewFavoriteEntries = [];
    let reviewFavoriteSnapshot;
    let reviewFavoriteWriteBlocked = false;
    let reviewFavoriteFeedback = '';
    let pendingReviewFavoriteDelete = '';
    let reviewFavoriteTransferPreviewData = null;
    let reviewFavoriteTransferFeedback = '';
    let healthAnomalyTemplateEntries = [];
    let healthAnomalyTemplateSnapshot;
    let healthAnomalyTemplateWriteBlocked = false;
    let healthAnomalyTemplateFeedback = '';
    let pendingHealthAnomalyTemplateDelete = '';
    let healthAnomalyTemplateTransferPreviewData = null;
    let healthAnomalyTemplateTransferFeedback = '';
    let healthAnomalyTemplateFileReadGeneration = 0;
    let healthAnomalyTemplateVersionEntries = [];
    let healthAnomalyTemplateVersionSnapshot;
    let healthAnomalyTemplateVersionWriteBlocked = false;
    let healthAnomalyTemplateVersionFeedback = '';
    let pendingHealthAnomalyTemplateRestore = '';
    let healthAnomalyTemplateVersionCompared = false;
    const managementPresets = savedFilters({
      key: key ? `${key}.management-filter-presets.v1` : '',
      scope: 'comparison-history-manage-',
      label: '历史管理',
      help: '仅保存本机历史管理筛选，不保存快照内容。搜索词、组名和日期可能敏感；预设分享/导出也会包含这些条件，请先审查。',
      current: () => current() && Boolean(key) && snapshot !== undefined,
      capture: () => ({
        query: managementSearch.value.trim().normalize('NFC'),
        template: managementTemplate.value,
        coverage: managementCoverage.value,
        group_status: managementGroupStatus.value,
        minimum_health_percent: managementMinimumHealth.value === '' ? null : Number(managementMinimumHealth.value),
        maximum_health_percent: managementMaximumHealth.value === '' ? null : Number(managementMaximumHealth.value),
        date_basis: managementDateBasis.value,
        from_date_utc: managementFrom.value,
        to_date_utc: managementTo.value,
      }),
      valid(values) {
        const fields = Object.keys(values || {}).sort().join(',');
        const expected = 'coverage,date_basis,from_date_utc,group_status,maximum_health_percent,minimum_health_percent,query,template,to_date_utc';
        const from = typeof values?.from_date_utc === 'string' ? historyDateValue(values.from_date_utc) : NaN;
        const to = typeof values?.to_date_utc === 'string' ? historyDateValue(values.to_date_utc) : NaN;
        const minimum = values?.minimum_health_percent;
        const maximum = values?.maximum_health_percent;
        const validPercent = value => value === null || Number.isSafeInteger(value) && value >= 0 && value <= 100;
        return fields === expected && typeof values.query === 'string' && values.query.length <= 64 &&
          values.query === values.query.normalize('NFC') && !/[\u0000-\u001f\u007f]/.test(values.query) &&
          (values.template === 'all' || REPORT_TEMPLATES.has(values.template)) &&
          ['all', 'complete', 'partial', 'pending', 'unobserved'].includes(values.coverage) &&
          ['all', '已评估', '待评估', '缺测'].includes(values.group_status) &&
          validPercent(minimum) && validPercent(maximum) && !(minimum !== null && maximum !== null && minimum > maximum) &&
          ['saved_at_utc', 'observed_at_utc'].includes(values.date_basis) && !Number.isNaN(from) && !Number.isNaN(to) &&
          !(from !== null && to !== null && from > to);
      },
      describe(values) {
        const template = values.template === 'all' ? '全部模板' : REPORT_TEMPLATES.get(values.template)?.label || '无效模板';
        const coverage = { all: '全部覆盖', complete: '完整评估', partial: '部分评估', pending: '仅待评估', unobserved: '无已评估组' }[values.coverage];
        const dates = values.from_date_utc || values.to_date_utc
          ? `${values.from_date_utc || '不限'} 至 ${values.to_date_utc || '不限'} UTC` : '不限日期';
        return [['名称/组查找', values.query ? '含本机搜索词' : '不限'], ['模板', template], ['覆盖', coverage],
          ['组状态', values.group_status], ['健康率', `${values.minimum_health_percent ?? '不限'}–${values.maximum_health_percent ?? '不限'}%`],
          ['日期依据', values.date_basis], ['UTC 日期', dates]];
      },
      apply(values) {
        if (!historyUnchanged()) return '本机历史已变化；未应用筛选预设，请重新读取后重试。';
        managementSearch.value = values.query;
        managementTemplate.value = values.template;
        managementCoverage.value = values.coverage;
        managementGroupStatus.value = values.group_status;
        managementMinimumHealth.value = values.minimum_health_percent ?? '';
        managementMaximumHealth.value = values.maximum_health_percent ?? '';
        managementDateBasis.value = values.date_basis;
        managementFrom.value = values.from_date_utc;
        managementTo.value = values.to_date_utc;
        pendingManagement = '';
        renderHistoryManagement('已应用本机历史管理筛选；已有批量选择保持不变。');
      },
    });
    managementPresetsSlot.appendChild(managementPresets.panel);
    const trendPresetKey = key ? `${key}.trend-presets.v1` : '';
    let trendPresets = [];
    let trendPresetSnapshot;
    let pendingTrendPreset = '';
    let pendingTrendEdit;
    let trendPresetComparison;
    const trendPresetCompareSelection = new Set();
    let trendPresetCompareData;
    let trendPresetShareCode = '';
    let trendPresetSharePreviewData;
    const seriesSelectionState = new Set();
    let receivedSnapshot;
    let generatedSnapshot = '';
    let snapshotGeneration = 0;
    const selected = () => entries.find(entry => entry.name === list.value);
    const record = nameValue => ({
      name: nameValue,
      saved_at_utc: new Date().toISOString(),
      template: REPORT_TEMPLATES.has(layout.trendFile?.template) ? layout.trendFile.template : 'full',
      file: { ...getReport().file },
      current: { ...getReport().current },
      omitted_groups: Math.max(0, getReport().groups.length - 32),
      groups: getReport().groups.slice(0, 32).map(row => ({
        group: String(row.group || '').slice(0, 160),
        group_type: row.group_type,
        status: row.current?.status || row.status,
        current: row.current ? Object.fromEntries(SNAPSHOT_FIELDS.map(field => [field, row.current[field]])) : null,
      })),
    });
    const capture = () => {
      const report = getReport();
      if (!report || !report.file || !report.current || !Array.isArray(report.groups) || !report.groups.length) return null;
      const clean = safeReportTemplateName(name.value);
      if (!clean || clean !== name.value.trim() || entries.length >= REPORT_COMPARISON_HISTORY_LIMIT ||
          entries.some(entry => entry.name.toLocaleLowerCase() === clean.toLocaleLowerCase())) return null;
      return record(clean);
    };

    function historyCoverage(entry) {
      const totalGroups = entry.groups.length + entry.omitted_groups;
      let observedGroups = 0;
      let evaluatedGroups = 0;
      let pendingGroups = 0;
      let assessedSources = 0;
      let unknownSources = 0;
      const add = (current, value) => current !== null && Number.isSafeInteger(current + value) ? current + value : null;
      for (const group of entry.groups) {
        if (group.status === '已评估' && group.current?.status === '已评估') {
          observedGroups++;
          evaluatedGroups++;
        } else if (group.status === '待评估' && group.current?.status === '待评估') {
          observedGroups++;
          pendingGroups++;
        }
        if (group.current && group.current.status === group.status && ['已评估', '待评估'].includes(group.status)) {
          assessedSources = add(assessedSources, group.current.assessed_sources);
          unknownSources = add(unknownSources, group.current.unknown_sources);
        }
      }
      const denominator = assessedSources === null || unknownSources === null ? null : add(assessedSources, unknownSources);
      const groupCoveragePercent = totalGroups ? Math.round(evaluatedGroups * 100 / totalGroups) : null;
      const sourceCoveragePercent = denominator > 0 && assessedSources !== null
        ? Math.round(assessedSources * 100 / denominator) : null;
      const state = evaluatedGroups === totalGroups && totalGroups ? 'complete' : evaluatedGroups ? 'partial'
        : pendingGroups ? 'pending' : 'unobserved';
      return { state, total_groups: totalGroups, observed_groups: observedGroups,
        evaluated_groups: evaluatedGroups, pending_groups: pendingGroups,
        missing_groups: Math.max(0, totalGroups - observedGroups), group_coverage_percent: groupCoveragePercent,
        assessed_sources: assessedSources, unknown_sources: unknownSources, source_coverage_percent: sourceCoveragePercent };
    }

    function historyCoverageSummary(sourceEntries) {
      const totals = { complete_entries: 0, partial_entries: 0, pending_entries: 0, unobserved_entries: 0,
        total_groups: 0, observed_groups: 0, evaluated_groups: 0, pending_groups: 0, missing_groups: 0,
        assessed_sources: 0, unknown_sources: 0 };
      let overflow = false;
      for (const entry of sourceEntries) {
        const coverage = historyCoverage(entry);
        totals[`${coverage.state}_entries`]++;
        for (const key of ['total_groups', 'observed_groups', 'evaluated_groups', 'pending_groups', 'missing_groups',
          'assessed_sources', 'unknown_sources']) {
          const value = coverage[key];
          if (value === null || !Number.isSafeInteger(totals[key] + value)) overflow = true;
          else totals[key] += value;
        }
      }
      const sourceTotal = totals.assessed_sources + totals.unknown_sources;
      return { ...totals,
        group_coverage_percent: totals.total_groups ? Math.round(totals.evaluated_groups * 100 / totals.total_groups) : null,
        source_coverage_percent: !overflow && Number.isSafeInteger(sourceTotal) && sourceTotal > 0
          ? Math.round(totals.assessed_sources * 100 / sourceTotal) : null,
        overflowed: overflow };
    }

    function renderHistoryCoverage() {
      renderCoverageComparison();
      if (!entries.length) {
        coverageStatus.textContent = '保存快照后可查看分组观测覆盖；缺测、待评估及省略组均不会当作零健康率。';
        return;
      }
      const data = historyCoverageSummary(entries);
      const sourceCoverage = data.source_coverage_percent === null ? '组样本加权来源评估率不可计算' : `组样本加权来源评估率 ${data.source_coverage_percent}%`;
      const groupCoverage = data.group_coverage_percent === null ? '组评估覆盖不可计算' : `组评估覆盖 ${data.group_coverage_percent}%`;
      coverageStatus.textContent = `覆盖统计 · 完整评估 ${data.complete_entries} 份 · 部分评估 ${data.partial_entries} 份 · 仅待评估 ${data.pending_entries} 份 · 无已评估组 ${data.unobserved_entries} 份 · ${data.observed_groups}/${data.total_groups} 组有观测 · ${data.evaluated_groups} 组已评估 · ${data.pending_groups} 组待评估 · ${data.missing_groups} 组缺测或未存档 · ${groupCoverage} · ${sourceCoverage}${data.overflowed ? ' · 数值累计超出安全整数范围' : ''}。统计仅限当前账号最近留存快照。`;
    }

    function coverageComparisonData() {
      const parseDate = value => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
        const time = Date.parse(`${value}T00:00:00.000Z`);
        return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
      };
      const custom = coverageWindow.value === 'custom';
      let end = custom ? parseDate(coverageTo.value) : entries.length
        ? Math.floor(Math.max(...entries.map(entry => Date.parse(entry.saved_at_utc))) / DAY) * DAY : null;
      let start = custom ? parseDate(coverageFrom.value) : end === null ? null
        : end - (Number(coverageWindow.value) - 1) * DAY;
      const valid = ['7', '30', 'custom'].includes(coverageWindow.value) && start !== null && end !== null &&
        Number.isFinite(start) && Number.isFinite(end) && start <= end && (end - start) / DAY < 366;
      coverageFrom.setAttribute('aria-invalid', String(custom && !valid));
      coverageTo.setAttribute('aria-invalid', String(custom && !valid));
      if (!valid) return null;
      const days = (end - start) / DAY + 1;
      const previousStart = start - days * DAY;
      if (previousStart < Date.parse('0000-01-01T00:00:00.000Z')) return null;
      const period = (from, until) => {
        const selectedEntries = entries.filter(entry => {
          const time = Date.parse(entry.saved_at_utc);
          return time >= from && time < until;
        });
        const observedDays = new Set(selectedEntries.map(entry => entry.saved_at_utc.slice(0, 10))).size;
        return { from_date_utc: new Date(from).toISOString().slice(0, 10),
          to_date_utc: new Date(until - DAY).toISOString().slice(0, 10),
          snapshots: selectedEntries.length, days_with_retained_snapshots: observedDays,
          days_without_retained_snapshots: days - observedDays, ...historyCoverageSummary(selectedEntries) };
      };
      const currentPeriod = period(start, end + DAY);
      const previous = period(previousStart, start);
      const difference = field => previous[field] === null || currentPeriod[field] === null
        ? null : currentPeriod[field] - previous[field];
      return { schema: 'subhub.group-health-coverage-comparison.v1', version: 1,
        window_days: days, date_basis: 'saved_at_utc', retained_snapshots: entries.length,
        definition: '仅留存快照；组评估覆盖按组样本加权，来源评估覆盖按组级来源计数加权；无样本为 null，不跨组或跨快照去重',
        previous, current: currentPeriod,
        changes: { snapshots: difference('snapshots'), group_coverage_percentage_points: difference('group_coverage_percent'),
          source_coverage_percentage_points: difference('source_coverage_percent') } };
    }

    function renderCoverageComparison() {
      const locked = !current() || !key || snapshot === undefined;
      coverageWindow.disabled = locked || !entries.length;
      coverageFrom.disabled = coverageTo.disabled = locked || coverageWindow.value !== 'custom';
      const data = coverageComparisonData();
      for (const button of coverageExportButtons.values()) button.disabled = locked || !data ||
        !data.current.snapshots && !data.previous.snapshots;
      coverageComparisonRows.replaceChildren();
      if (!data) {
        coverageComparisonStatus.textContent = coverageWindow.value === 'custom'
          ? '请选择有效的 UTC 起止日期（含两端），顺序不能颠倒，最多 366 日。'
          : '暂无留存快照可确定覆盖对照日期窗。';
        return;
      }
      const percentage = value => value === null ? '不可计算' : `${value}%`;
      for (const [label, side] of [['前一周期', data.previous], ['当前周期', data.current]]) {
        const term = create('dt');
        term.textContent = `${label} · ${side.from_date_utc} 至 ${side.to_date_utc} UTC`;
        const value = create('dd');
        value.textContent = `${side.snapshots} 份快照 · ${side.days_with_retained_snapshots}/${data.window_days} 日有留存 · 组覆盖 ${percentage(side.group_coverage_percent)}（${side.evaluated_groups}/${side.total_groups}） · 来源覆盖 ${percentage(side.source_coverage_percent)}（已评估 ${side.assessed_sources} / 待评估 ${side.unknown_sources}） · 待评估组 ${side.pending_groups} · 缺测/未存档组 ${side.missing_groups}${side.overflowed ? ' · 来源累计溢出，覆盖不可计算' : ''}`;
        coverageComparisonRows.append(term, value);
      }
      const delta = value => value === null ? '不可计算' : `${value > 0 ? '+' : ''}${value} 个百分点`;
      coverageComparisonStatus.textContent = `前后各 ${data.window_days} 个 UTC 日 · 组覆盖变化 ${delta(data.changes.group_coverage_percentage_points)} · 来源覆盖变化 ${delta(data.changes.source_coverage_percentage_points)}。缺少留存日不补零；统计不代表连续监测。`;
    }

    function exportCoverageComparison(format, button) {
      if (!ready(button) || !historyUnchanged()) return;
      const data = coverageComparisonData();
      if (!data || !data.current.snapshots && !data.previous.snapshots) return;
      try {
        const started = downloadExport(format, data, 'subhub-group-health-coverage-comparison', report => {
          const fields = Object.keys(report.current);
          const metadata = ['schema', 'version', 'window_days', 'date_basis', 'retained_snapshots', 'definition', 'changes_json', 'period'];
          const rows = ['previous', 'current'].map(period => [report.schema, report.version, report.window_days,
            report.date_basis, report.retained_snapshots, report.definition, JSON.stringify(report.changes), period,
            ...fields.map(field => report[period][field])].map(csvCell).join(','));
          return `\ufeff${[...metadata, ...fields].join(',')}\r\n${rows.join('\r\n')}\r\n`;
        });
        coverageComparisonStatus.textContent = started
          ? `已发起覆盖对照 ${format.toUpperCase()} 下载；仅含日期、组/来源汇总和定义，不含名称或账号。`
          : '当前浏览器不支持文件下载。';
      } catch {
        coverageComparisonStatus.textContent = '覆盖对照下载失败；本机存档未改变，请检查浏览器下载权限。';
      }
    }

    coverageWindow.addEventListener('change', () => {
      if (!ready(coverageWindow)) return;
      if (coverageWindow.value === 'custom' && !coverageFrom.value && !coverageTo.value && entries.length) {
        const end = Math.floor(Math.max(...entries.map(entry => Date.parse(entry.saved_at_utc))) / DAY) * DAY;
        coverageTo.value = new Date(end).toISOString().slice(0, 10);
        coverageFrom.value = new Date(end - 6 * DAY).toISOString().slice(0, 10);
      }
      renderCoverageComparison();
    });
    for (const input of [coverageFrom, coverageTo]) input.addEventListener('change', () => {
      if (ready(input)) renderCoverageComparison();
    });

    function selectedManagedEntries() {
      return entries.filter(entry => managedNames.has(entry.name));
    }

    function exportManagedHistory(format, button) {
      if (!ready(button) || !['json', 'csv'].includes(format) || !historyUnchanged()) {
        if (button?.isConnected && panel.contains(button)) {
          managementStatus.textContent = '本机历史已变化或不可用；未导出旧选择，请重新读取并核对。';
        }
        return;
      }
      const selected = selectedManagedEntries();
      if (!selected.length) return;
      const rows = selected.map(entry => {
        const coverage = historyCoverage(entry);
        return { name: entry.name, template: entry.template, saved_at_utc: entry.saved_at_utc,
          observed_at_utc: entry.current.observed_at_utc || null, coverage_state: coverage.state,
          total_groups: coverage.total_groups, evaluated_groups: coverage.evaluated_groups,
          pending_groups: coverage.pending_groups, missing_groups: coverage.missing_groups,
          group_coverage_percent: coverage.group_coverage_percent,
          assessed_sources: coverage.assessed_sources, unknown_sources: coverage.unknown_sources,
          source_coverage_percent: coverage.source_coverage_percent };
      });
      const report = { schema: 'subhub.report-comparison-history-selected-summary.v1', version: 1,
        scope: 'explicitly_selected_local_history', selected_entries: rows.length,
        retained_entries: entries.length, hidden_selections_included: true,
        records: rows };
      try {
        const started = downloadExport(format, report, 'subhub-comparison-history-selected-summary', data => {
          const columns = ['name', 'template', 'saved_at_utc', 'observed_at_utc', 'coverage_state',
            'total_groups', 'evaluated_groups', 'pending_groups', 'missing_groups', 'group_coverage_percent',
            'assessed_sources', 'unknown_sources', 'source_coverage_percent'];
          return `\ufeffschema,version,scope,selected_entries,retained_entries,hidden_selections_included,${columns.join(',')}\r\n` +
            data.records.map(row => [data.schema, data.version, data.scope, data.selected_entries, data.retained_entries,
              data.hidden_selections_included, ...columns.map(column => row[column] ?? '')].map(csvCell).join(',')).join('\r\n') + '\r\n';
        });
        managementStatus.textContent = started
          ? `已发起所选历史摘要 ${format.toUpperCase()} 下载（${rows.length} 份，含筛选隐藏选择）；备注名称会写入文件，不含组名或原始节点明细。`
          : '当前浏览器不支持历史摘要下载。';
      } catch {
        managementStatus.textContent = '历史摘要导出失败；本机选择与存档未改变，请检查下载权限。';
      }
    }

    function exportManagedHistoryChanges(format, button) {
      if (!ready(button) || !['json', 'csv'].includes(format) || !historyUnchanged()) {
        if (button?.isConnected && panel.contains(button)) {
          managementStatus.textContent = '本机历史已变化或不可用；未导出旧选择，请重新读取并核对。';
        }
        return;
      }
      const selected = selectedManagedEntries();
      if (selected.length < 2) return;
      const ordered = selected.map((entry, index) => ({ entry, index }))
        .sort((left, right) => Date.parse(left.entry.saved_at_utc) - Date.parse(right.entry.saved_at_utc) || left.index - right.index);
      const metrics = ['total_groups', 'evaluated_groups', 'pending_groups', 'missing_groups',
        'group_coverage_percent', 'assessed_sources', 'unknown_sources', 'source_coverage_percent'];
      const coverageByEntry = new Map(ordered.map(({ entry }) => [entry, historyCoverage(entry)]));
      const records = ordered.slice(1).map(({ entry: current }, index) => {
        const previous = ordered[index].entry;
        const previousCoverage = coverageByEntry.get(previous);
        const currentCoverage = coverageByEntry.get(current);
        const compatibleTemplates = previous.template === current.template;
        const changes = Object.fromEntries(metrics.map(metric => {
          const from = previousCoverage[metric];
          const to = currentCoverage[metric];
          const valid = compatibleTemplates && Number.isSafeInteger(from) && Number.isSafeInteger(to);
          const delta = valid && Number.isSafeInteger(to - from) ? to - from : null;
          const reason = delta !== null ? null : !compatibleTemplates
            ? '模板不同，指标语义不可直接比较' : valid
              ? '差值超出安全整数范围' : '至少一侧不可计算或超出安全整数范围';
          return [metric, { previous: from, current: to, delta, delta_available: delta !== null, unavailable_reason: reason }];
        }));
        return { comparison_index: index + 1, date_basis: 'saved_at_utc',
          comparable: compatibleTemplates, comparison_status: compatibleTemplates ? 'same_template' : 'different_template',
          previous: { name: previous.name, template: previous.template, saved_at_utc: previous.saved_at_utc,
            observed_at_utc: previous.current.observed_at_utc, coverage_state: previousCoverage.state },
          current: { name: current.name, template: current.template, saved_at_utc: current.saved_at_utc,
            observed_at_utc: current.current.observed_at_utc, coverage_state: currentCoverage.state }, changes };
      });
      const report = { schema: 'subhub.report-comparison-history-selected-deltas.v1', version: 1,
        scope: 'adjacent_explicitly_selected_local_history', selected_entries: ordered.length,
        comparisons: records.length, hidden_selections_included: true,
        continuity: '按所选记录的本机保存时间排序，只比较相邻已选快照；间隔不代表连续观测；不含组名或原始节点明细', records };
      try {
        const started = downloadExport(format, report, 'subhub-comparison-history-selected-deltas', data => {
          const header = ['schema', 'version', 'scope', 'selected_entries', 'comparison_index', 'date_basis',
            'previous_name', 'current_name', 'previous_template', 'current_template', 'previous_saved_at_utc',
            'current_saved_at_utc', 'previous_observed_at_utc', 'current_observed_at_utc',
            'previous_coverage_state', 'current_coverage_state', 'metric', 'previous_value', 'current_value',
            'delta', 'delta_available', 'unavailable_reason'];
          const rows = data.records.flatMap(record => Object.entries(record.changes).map(([metric, change]) => [
            data.schema, data.version, data.scope, data.selected_entries, record.comparison_index, record.date_basis,
            record.previous.name, record.current.name, record.previous.template, record.current.template,
            record.previous.saved_at_utc, record.current.saved_at_utc, record.previous.observed_at_utc,
            record.current.observed_at_utc, record.previous.coverage_state, record.current.coverage_state, metric,
            change.previous, change.current, change.delta, change.delta_available, change.unavailable_reason,
          ].map(csvCell).join(',')));
          return `\ufeff${header.join(',')}\r\n${rows.join('\r\n')}\r\n`;
        });
        managementStatus.textContent = started
          ? `已发起 ${records.length} 组相邻快照差异 ${format.toUpperCase()} 下载；顺序按本机保存时间，缺失或溢出指标为空且有原因。文件包含所选历史备注名，不含组名或原始节点明细。`
          : '当前浏览器不支持快照差异下载。';
      } catch {
        managementStatus.textContent = '相邻快照差异导出失败；本机选择与存档未改变，请检查下载权限。';
      }
    }

    function historyManagementFilterData() {
      const template = managementTemplate.value;
      const coverage = managementCoverage.value;
      const dateBasis = managementDateBasis.value;
      const from = historyDateValue(managementFrom.value);
      const to = historyDateValue(managementTo.value);
      const query = managementSearch.value.trim().normalize('NFC').toLocaleLowerCase();
      const percent = input => {
        if (input.validity?.badInput) return NaN;
        if (!input.value) return null;
        if (!/^\d{1,3}$/.test(input.value)) return NaN;
        const value = Number(input.value);
        return value <= 100 ? value : NaN;
      };
      const minimumHealth = percent(managementMinimumHealth);
      const maximumHealth = percent(managementMaximumHealth);
      const validQuery = query.length <= 64 && !/[\u0000-\u001f\u007f]/.test(query);
      const validTemplate = template === 'all' || REPORT_TEMPLATES.has(template);
      const validCoverage = ['all', 'complete', 'partial', 'pending', 'unobserved'].includes(coverage);
      const validGroupStatus = ['all', '已评估', '待评估', '缺测'].includes(managementGroupStatus.value);
      const validHealth = !Number.isNaN(minimumHealth) && !Number.isNaN(maximumHealth) &&
        !(minimumHealth !== null && maximumHealth !== null && minimumHealth > maximumHealth);
      const validDateBasis = ['saved_at_utc', 'observed_at_utc'].includes(dateBasis);
      const validDates = !Number.isNaN(from) && !Number.isNaN(to) &&
        !(from !== null && to !== null && from > to);
      managementSearch.setAttribute('aria-invalid', String(!validQuery));
      managementDateBasis.setAttribute('aria-invalid', String(!validDateBasis));
      managementMinimumHealth.setAttribute('aria-invalid', String(!validHealth));
      managementMaximumHealth.setAttribute('aria-invalid', String(!validHealth));
      managementFrom.setAttribute('aria-invalid', String(Number.isNaN(from) || from !== null && to !== null && from > to));
      managementTo.setAttribute('aria-invalid', String(Number.isNaN(to) || from !== null && to !== null && from > to));
      return validQuery && validTemplate && validCoverage && validGroupStatus && validHealth && validDateBasis && validDates
        ? { template, coverage, groupStatus: managementGroupStatus.value, minimumHealth, maximumHealth, dateBasis, from, to, query } : null;
    }

    function historyManagementMatches(entry, filters) {
      if (filters.template !== 'all' && entry.template !== filters.template) return false;
      const coverage = historyCoverage(entry);
      if (filters.coverage !== 'all' && coverage.state !== filters.coverage) return false;
      if (filters.groupStatus !== 'all' || filters.minimumHealth !== null || filters.maximumHealth !== null) {
        const hasMatchingGroup = entry.groups.some(group => {
          if (filters.groupStatus !== 'all' && group.status !== filters.groupStatus) return false;
          if (filters.minimumHealth === null && filters.maximumHealth === null) return true;
          if (group.status !== '已评估' || !Number.isFinite(group.current?.health_percent)) return false;
          return (filters.minimumHealth === null || group.current.health_percent >= filters.minimumHealth) &&
            (filters.maximumHealth === null || group.current.health_percent <= filters.maximumHealth);
        });
        if (!hasMatchingGroup) return false;
      }
      if (filters.from !== null || filters.to !== null) {
        const rawTime = filters.dateBasis === 'saved_at_utc' ? entry.saved_at_utc : entry.current.observed_at_utc;
        const timestamp = Date.parse(rawTime || '');
        if (!Number.isFinite(timestamp) || filters.from !== null && timestamp < filters.from ||
            filters.to !== null && timestamp >= filters.to + DAY) return false;
      }
      if (filters.query) {
        const templateName = REPORT_TEMPLATES.get(entry.template)?.label || '';
        const text = [entry.name, templateName, entry.saved_at_utc, entry.current.observed_at_utc || '',
          ...entry.groups.map(group => group.group)].join(' ').normalize('NFC').toLocaleLowerCase();
        if (!filters.query.split(/\s+/).every(word => text.includes(word))) return false;
      }
      return true;
    }

    function renderHistoryManagement(message = '') {
      const locked = !current() || !key || snapshot === undefined;
      const retainedNames = new Set(entries.map(entry => entry.name));
      for (const selectedName of managedNames) if (!retainedNames.has(selectedName)) managedNames.delete(selectedName);
      const selected = selectedManagedEntries();
      const filters = historyManagementFilterData();
      const visibleEntries = filters ? entries.filter(entry => historyManagementMatches(entry, filters)) : [];
      const visibleNames = new Set(visibleEntries.map(entry => entry.name));
      const selectedVisible = visibleEntries.filter(entry => managedNames.has(entry.name)).length;
      const selectedHidden = selected.length - selectedVisible;
      const unknownDates = filters?.dateBasis === 'observed_at_utc' && (filters.from !== null || filters.to !== null)
        ? entries.filter(entry => !Number.isFinite(Date.parse(entry.current.observed_at_utc || ''))).length : 0;
      const healthRange = filters && (filters.minimumHealth !== null || filters.maximumHealth !== null)
        ? ` · 组健康率 ${filters.minimumHealth ?? '不限'}–${filters.maximumHealth ?? '不限'}%` : '';
      managementFilterSummary.textContent = !filters
        ? '历史筛选值无效；列表为空，不能选择筛选结果。修正或清除日期与条件后重试。'
        : `显示 ${visibleEntries.length}/${entries.length} 份 · 当前已选择 ${selected.length} 份（可见 ${selectedVisible}、筛选隐藏 ${selectedHidden}）。选择匹配项会追加到既有选择，筛选不会清除隐藏项。` +
          (filters.groupStatus !== 'all' ? ` 组状态：${filters.groupStatus}。` : '') + healthRange +
          (unknownDates ? ` ${unknownDates} 份观察时间未知且不会匹配日期范围。` : '');
      const filtersLocked = locked || !entries.length;
      managementSearch.disabled = managementTemplate.disabled = managementCoverage.disabled = managementGroupStatus.disabled =
        managementMinimumHealth.disabled = managementMaximumHealth.disabled = managementDateBasis.disabled =
        managementFrom.disabled = managementTo.disabled = managementWindow.disabled = filtersLocked;
      const filtersChanged = Boolean(managementSearch.value || managementTemplate.value !== 'all' ||
        managementCoverage.value !== 'all' || managementGroupStatus.value !== 'all' || managementMinimumHealth.value ||
        managementMaximumHealth.value || managementDateBasis.value !== 'saved_at_utc' || managementFrom.value || managementTo.value);
      managementFilterClear.disabled = filtersLocked || !filtersChanged;
      managementChoices.replaceChildren(...visibleEntries.map(entry => {
        const label = create('label');
        const checkbox = create('input');
        checkbox.type = 'checkbox';
        checkbox.disabled = locked || !filters;
        checkbox.checked = managedNames.has(entry.name);
        checkbox.dataset.sourceCardRead = 'comparison-history-manage-pick';
        checkbox.value = entry.name;
        checkbox.addEventListener('change', () => {
          if (!current() || !checkbox.isConnected || snapshot === undefined) return;
          pendingManagement = '';
          if (checkbox.checked) managedNames.add(entry.name);
          else managedNames.delete(entry.name);
          renderHistoryManagement();
          [...managementChoices.querySelectorAll('input')].find(input => input.value === entry.name)?.focus();
        });
        const text = create('span');
        const coverage = historyCoverage(entry);
        const groupCoverage = coverage.group_coverage_percent === null ? '不可计算' : `${coverage.group_coverage_percent}%`;
        text.textContent = `${entry.name} · ${entry.saved_at_utc.slice(0, 10)} UTC · ${groupCoverage} 组评估覆盖`;
        label.append(checkbox, text);
        return label;
      }));
      const selectedSignature = JSON.stringify(selected.map(entry => entry.name).sort());
      if (pendingManagement && pendingManagement !== selectedSignature) pendingManagement = '';
      const confirmingDelete = Boolean(pendingManagement && pendingManagement === selectedSignature);
      managementDeletePreview.hidden = !confirmingDelete;
      managementDeletePreview.replaceChildren();
      if (confirmingDelete) {
        const heading = create('strong');
        heading.textContent = `再次确认删除 ${selected.length} 份本机历史`;
        const explanation = create('p');
        explanation.textContent = '下列对象将被精确删除；被当前筛选隐藏的选择也会删除。取消或按 Esc 可保留全部历史。';
        const preview = create('ol');
        preview.setAttribute('aria-label', '将删除的对比历史名称与保存日期');
        const ordered = selected.map((entry, index) => ({ entry, index }))
          .sort((left, right) => Date.parse(left.entry.saved_at_utc) - Date.parse(right.entry.saved_at_utc) || left.index - right.index);
        for (const { entry } of ordered) {
          const item = create('li');
          const hidden = !visibleNames.has(entry.name);
          item.textContent = `${entry.name} · ${entry.saved_at_utc.slice(0, 10)} UTC${hidden ? ' · 当前筛选隐藏，仍会删除' : ' · 当前筛选内'}`;
          preview.appendChild(item);
        }
        managementDeletePreview.append(heading, explanation, preview);
      }
      managementSelectAll.disabled = locked || !filters || !visibleEntries.length || selectedVisible === visibleEntries.length;
      managementInvert.disabled = locked || !filters || !visibleEntries.length;
      managementClear.disabled = locked || !selected.length;
      managementDelete.disabled = locked || !filters || !selected.length;
      managementUndo.disabled = locked || !historyDeletionUndo || historyDeletionUndo.key !== key;
      managementUndoCancel.hidden = managementUndoCancel.disabled = !pendingManagementUndo;
      for (const button of managementExports.values()) button.disabled = locked || !selected.length;
      for (const button of managementDiffExports.values()) button.disabled = locked || selected.length < 2;
      managementDelete.textContent = pendingManagement ? '确认删除所选历史' : '删除所选历史';
      managementUndo.textContent = pendingManagementUndo ? '确认撤销最近删除'
        : historyDeletionUndo ? `撤销最近删除（${historyDeletionUndo.count} 份）` : '撤销最近删除';
      managementCancel.hidden = managementCancel.disabled = !pendingManagement;
      managementStatus.textContent = locked ? '历史当前不可读取或账号不可用；不会覆盖旧数据。'
        : message || (pendingManagementUndo ? `将恢复最近一次成功删除的 ${historyDeletionUndo?.count || 0} 份历史；只有本机会话中的存档版本未变化时才会恢复。按 Esc 可取消。`
          : pendingManagement ? `待删除 ${selected.length} 份历史；再次确认后仅影响本机留存。按 Esc 可取消。`
          : filters ? `批量管理范围 ${visibleEntries.length}/${entries.length} 份 · 已选择 ${selected.length} 份，其中 ${selectedHidden} 份被当前筛选隐藏。删除仍作用于全部已选项；确认前请核对选择。最多保留 ${REPORT_COMPARISON_HISTORY_LIMIT} 份。`
            : '筛选无效；批量删除已锁定，原选择保留。');
      managementPresets.refresh();
    }

    function validTrendPresetList(value) {
      const legacyKeys = ['group', 'name', 'period', 'template', 'templateWindow', 'window'].sort().join(',');
      const currentKeys = [...legacyKeys.split(','), 'metric'].sort().join(',');
      return Array.isArray(value) && value.length <= REPORT_HISTORY_TREND_PRESET_LIMIT &&
        value.every(item => item && [legacyKeys, currentKeys].includes(Object.keys(item).sort().join(',')) &&
          typeof item.group === 'string' && item.group.length <= 320 &&
          safeReportTemplateName(item.name) === item.name && item.name.length > 0 &&
          ['0', '7', '30'].includes(item.window) && ['7', '30'].includes(item.period) &&
          ['7', '30'].includes(item.templateWindow) &&
          (item.template === 'all' || REPORT_TEMPLATES.has(item.template)) &&
          (item.metric === undefined || ['health', 'coverage'].includes(item.metric))) &&
        new Set(value.map(item => item.name.toLocaleLowerCase())).size === value.length;
    }

    function readTrendPresets(message = '') {
      pendingTrendEdit = null;
      trendPresetComparison = null;
      trendPresetCompareSelection.clear();
      trendPresetCompareData = null;
      trendPresetComparePreview.replaceChildren();
      try {
        if (!trendPresetKey) throw new Error();
        const stored = globalThis.localStorage.getItem(trendPresetKey);
        if (stored === null) trendPresets = [];
        else {
          if (typeof stored !== 'string' || stored.length > REPORT_HISTORY_TREND_PRESET_SIZE) throw new Error();
          const data = JSON.parse(stored);
          if (data?.schema !== REPORT_HISTORY_TREND_PRESET_SCHEMA || Object.keys(data).length !== 2 ||
              !validTrendPresetList(data.entries)) throw new Error();
          trendPresets = data.entries.map(item => ({ metric: 'health', ...item }));
        }
        trendPresetSnapshot = stored;
        pendingTrendPreset = '';
      } catch {
        trendPresets = [];
        trendPresetSnapshot = undefined;
      }
      trendPresetSharePreviewData = null;
      trendPresetShareCode = '';
      trendPresetShareOutput.value = '';
      trendPresetSharePreview.replaceChildren();
      renderTrendPresets(message);
    }

    function selectedTrendPreset() {
      return trendPresets.find(item => item.name === trendPresetPicker.value);
    }

    function trendPresetCompareSignature() {
      return JSON.stringify({ selected: [...trendPresetCompareSelection].sort(),
        filters: [healthStateFilter.value, healthMinimum.value, healthMaximum.value, healthFrom.value,
          healthTo.value, healthTemplate.value] });
    }

    function trendPresetComparisonFilterData() {
      const rawQuery = String(trendPresetCompareSearch.value || '');
      const query = rawQuery.trim().normalize('NFC').toLocaleLowerCase();
      const metric = trendPresetCompareMetric.value;
      const direction = trendPresetCompareDirection.value;
      const rawMinimum = trendPresetCompareMinimum.value;
      const minimum = rawMinimum === '' ? 0 : Number(rawMinimum);
      const signedChange = input => {
        const raw = String(input.value || '');
        if (input.validity?.badInput) return NaN;
        if (!raw) return null;
        if (!/^-?(?:0|[1-9]\d?|100)(?:\.\d)?$/.test(raw)) return NaN;
        const value = Number(raw);
        return value >= -100 && value <= 100 ? value : NaN;
      };
      const minimumChange = signedChange(trendPresetCompareChangeMinimum);
      const maximumChange = signedChange(trendPresetCompareChangeMaximum);
      const validQuery = rawQuery.length <= 64 && !/[\u0000-\u001f\u007f]/.test(rawQuery);
      const validMetric = ['all', 'health', 'coverage'].includes(metric);
      const validDirection = ['all', 'improving', 'declining', 'stable', 'insufficient'].includes(direction);
      const validMinimum = !trendPresetCompareMinimum.validity?.badInput && /^\d{1,2}$/.test(rawMinimum || '0') &&
        Number.isSafeInteger(minimum) && minimum >= 0 && minimum <= REPORT_COMPARISON_HISTORY_LIMIT;
      const validChangeRange = !Number.isNaN(minimumChange) && !Number.isNaN(maximumChange) &&
        !(minimumChange !== null && maximumChange !== null && minimumChange > maximumChange);
      trendPresetCompareSearch.setAttribute('aria-invalid', String(!validQuery));
      trendPresetCompareMetric.setAttribute('aria-invalid', String(!validMetric));
      trendPresetCompareDirection.setAttribute('aria-invalid', String(!validDirection));
      trendPresetCompareMinimum.setAttribute('aria-invalid', String(!validMinimum));
      trendPresetCompareChangeMinimum.setAttribute('aria-invalid', String(!validChangeRange));
      trendPresetCompareChangeMaximum.setAttribute('aria-invalid', String(!validChangeRange));
      return validQuery && validMetric && validDirection && validMinimum && validChangeRange
        ? { query, metric, direction, minimum, minimumChange, maximumChange } : null;
    }

    function renderTrendPresetComparison() {
      for (const name of trendPresetCompareSelection) {
        if (!trendPresets.some(entry => entry.name === name)) trendPresetCompareSelection.delete(name);
      }
      const locked = !current() || trendPresetSnapshot === undefined || snapshot === undefined;
      const selectedCount = trendPresetCompareSelection.size;
      trendPresetCompareSearch.disabled = trendPresetCompareMetric.disabled = trendPresetCompareDirection.disabled =
        trendPresetCompareMinimum.disabled = trendPresetCompareChangeMinimum.disabled = trendPresetCompareChangeMaximum.disabled = locked;
      const filters = trendPresetComparisonFilterData();
      const hasFilterValues = Boolean(String(trendPresetCompareSearch.value || '').trim()) ||
        trendPresetCompareMetric.value !== 'all' || trendPresetCompareDirection.value !== 'all' ||
        trendPresetCompareMinimum.value !== '0' || trendPresetCompareChangeMinimum.value !== '' || trendPresetCompareChangeMaximum.value !== '';
      trendPresetCompareFilterClear.disabled = locked || !hasFilterValues;
      trendPresetCompareChoices.replaceChildren(...trendPresets.map(entry => {
        const label = create('label');
        const checkbox = create('input');
        checkbox.type = 'checkbox';
        checkbox.checked = trendPresetCompareSelection.has(entry.name);
        checkbox.value = entry.name;
        checkbox.disabled = locked || !checkbox.checked && selectedCount >= 4;
        checkbox.dataset.sourceCardRead = 'template-trend-preset-compare-pick';
        checkbox.setAttribute('aria-label', `并列复盘趋势预设 ${entry.name}`);
        const text = create('span');
        text.textContent = `${entry.name} · ${entry.metric === 'coverage' ? '覆盖率' : '健康率'} · ${entry.window === '0' ? '全部留存' : `${entry.window} 日`}`;
        label.append(checkbox, text);
        checkbox.addEventListener('change', () => {
          if (!ready(checkbox)) return;
          if (checkbox.checked && trendPresetCompareSelection.size >= 4) checkbox.checked = false;
          else if (checkbox.checked) trendPresetCompareSelection.add(entry.name);
          else trendPresetCompareSelection.delete(entry.name);
          renderTrendPresets();
          [...trendPresetCompareChoices.querySelectorAll('[data-source-card-read="template-trend-preset-compare-pick"]')]
            .find(item => item.value === entry.name)?.focus();
        });
        return label;
      }));
      trendPresetCompareSelect.disabled = locked || trendPresets.length < 2;
      trendPresetCompareClear.disabled = locked || !selectedCount;
      trendPresetCompareRun.disabled = locked || selectedCount < 2 || selectedCount > 4;
      if (!filters) {
        trendPresetCompareStatus.textContent = '复盘筛选无效；请修正查找词、指标、方向、有效点数和百分点变化范围。';
        trendPresetCompareRows.replaceChildren();
        return;
      }
      if (!trendPresetCompareData) {
        trendPresetCompareStatus.textContent = locked ? '趋势复盘不可用；本机历史和预设不会被覆盖。'
          : `已选择 ${selectedCount}/4 份预设。并列复盘只读取本机趋势快照，不改动当前图表或筛选。`;
        trendPresetCompareRows.replaceChildren();
        return;
      }
      const stale = trendPresetCompareData.historySnapshot !== snapshot ||
        trendPresetCompareData.presetSnapshot !== trendPresetSnapshot ||
        trendPresetCompareData.signature !== trendPresetCompareSignature();
      if (stale) {
        trendPresetCompareStatus.textContent = '历史、预设选择或高级筛选已变化；旧复盘已失效，请重新生成。';
        trendPresetCompareRows.replaceChildren();
        return;
      }
      const rows = trendPresetCompareData.rows.filter(row => {
        const searchable = String(row.label || '').normalize('NFC').toLocaleLowerCase();
        return (!filters.query || searchable.includes(filters.query)) &&
          (filters.metric === 'all' || row.metric_key === filters.metric) &&
          (filters.direction === 'all' || row.direction === filters.direction) &&
          row.metric_samples >= filters.minimum &&
          (filters.minimumChange === null || Number.isFinite(row.change) && row.change >= filters.minimumChange) &&
          (filters.maximumChange === null || Number.isFinite(row.change) && row.change <= filters.maximumChange);
      });
      trendPresetCompareStatus.textContent = `复盘筛选命中 ${rows.length}/${trendPresetCompareData.rows.length} 份预设 · ` +
        `指标 ${filters.metric === 'all' ? '全部' : filters.metric === 'health' ? '健康率' : '来源评估覆盖率'} · ` +
        `稳健方向 ${filters.direction === 'all' ? '全部' : { improving: '改善', declining: '下降', stable: '稳定', insufficient: '样本不足' }[filters.direction]} · ` +
        `至少 ${filters.minimum} 个有效指标点 · 变化 ${filters.minimumChange ?? '不限'} 至 ${filters.maximumChange ?? '不限'} 个百分点。` +
        '复盘仅包含本机留存历史；缺测、待评估和未知指标不补成零。';
      if (!rows.length) {
        trendPresetCompareRows.replaceChildren();
        return;
      }
      const table = create('table');
      const caption = create('caption');
      caption.textContent = '本机趋势预设指标与覆盖并列对照';
      const header = create('tr');
      for (const title of ['预设 / 分组', '指标 / 窗口', '窗口样本', '有效指标点', '稳健方向', '首值 → 末值',
        '百分点变化', 'OLS 斜率', 'Theil–Sen 斜率', '斜率 MAD', '覆盖状态', '相邻健康周期', '模板留存周期']) {
        const cell = create('th');
        cell.scope = 'col';
        cell.textContent = title;
        header.appendChild(cell);
      }
      const head = create('thead');
      head.appendChild(header);
      const body = create('tbody');
      for (const row of rows) {
        const line = create('tr');
        const directionLabel = { improving: '改善', declining: '下降', stable: '稳定', insufficient: '样本不足' }[row.direction];
        const values = [row.label, row.metric, row.samples, row.measured, directionLabel,
          `${row.first ?? '不可计算'} → ${row.last ?? '不可计算'}`,
          row.change === null ? '不可计算' : `${row.change > 0 ? '+' : ''}${row.change}`,
          row.linearSlope === null ? '不可计算' : `${row.linearSlope > 0 ? '+' : ''}${row.linearSlope}`,
          row.slope === null ? '不可计算' : `${row.slope > 0 ? '+' : ''}${row.slope}`,
          row.slopeMad === null ? '不可计算' : String(row.slopeMad),
          row.coverage, row.periodComparison, row.templateRetention];
        for (const value of values) {
          const cell = create('td');
          cell.textContent = String(value);
          line.appendChild(cell);
        }
        body.appendChild(line);
      }
      table.append(caption, head, body);
      trendPresetCompareRows.replaceChildren(table);
    }

    function sameTrendPreset(left, right) {
      return Boolean(left && right && ['name', 'group', 'window', 'period', 'templateWindow', 'template', 'metric']
        .every(field => left[field] === right[field]));
    }

    function renderTrendPresets(message = '') {
      const chosen = trendPresetPicker.value;
      trendPresetPicker.replaceChildren(...[['', trendPresets.length ? '选择趋势预设' : '暂无已保存预设'],
        ...trendPresets.map(item => [item.name, `${item.name} · ${item.window} 日 · ${item.metric === 'coverage' ? '覆盖率' : '健康率'} · ${item.template}`])]
        .map(([value, text]) => {
          const option = create('option');
          option.value = value;
          option.textContent = text;
          return option;
        }));
      trendPresetPicker.value = trendPresets.some(item => item.name === chosen) ? chosen : '';
      const entry = selectedTrendPreset();
      const locked = !current() || !trendPresetKey || trendPresetSnapshot === undefined;
      if (pendingTrendEdit && (pendingTrendEdit.snapshot !== trendPresetSnapshot || pendingTrendEdit.name !== entry?.name ||
          !sameTrendPreset(pendingTrendEdit.next, entry && captureTrendPreset(entry.name)))) {
        pendingTrendEdit = null;
      }
      if (trendPresetComparison && (trendPresetComparison.snapshot !== trendPresetSnapshot ||
          trendPresetComparison.name !== entry?.name ||
          !sameTrendPreset(trendPresetComparison.current, entry && captureTrendPreset(entry.name)))) {
        trendPresetComparison = null;
        trendPresetComparePreview.replaceChildren();
      }
      if (!pendingTrendEdit) trendPresetEditPreview.replaceChildren();
      const draft = captureTrendPreset(trendPresetName.value);
      const nameValue = safeReportTemplateName(trendPresetName.value);
      const duplicate = trendPresets.some(item => item.name.toLocaleLowerCase() === nameValue.toLocaleLowerCase());
      const full = trendPresets.length >= REPORT_HISTORY_TREND_PRESET_LIMIT;
      trendPresetName.disabled = locked;
      trendPresetPicker.disabled = locked || !trendPresets.length;
      trendPresetSave.disabled = locked || !draft || duplicate || full;
      trendPresetApply.disabled = locked || !entry || !entries.length;
      trendPresetDelete.disabled = locked || !entry;
      trendPresetDelete.textContent = pendingTrendPreset ? '确认删除趋势预设' : '删除趋势预设';
      trendPresetRefresh.disabled = !trendPresetKey;
      trendPresetRename.disabled = locked || !entry || !nameValue || nameValue !== trendPresetName.value.trim() ||
        nameValue === entry.name || trendPresets.some(item => item !== entry && item.name.toLocaleLowerCase() === nameValue.toLocaleLowerCase());
      trendPresetDuplicate.disabled = locked || !entry || !nameValue || nameValue !== trendPresetName.value.trim() ||
        nameValue === entry.name || full || trendPresets.some(item => item.name.toLocaleLowerCase() === nameValue.toLocaleLowerCase());
      trendPresetCompare.disabled = locked || !entry || !captureTrendPreset(entry.name);
      const replacement = entry && captureTrendPreset(entry.name);
      trendPresetUpdate.disabled = locked || !replacement || sameTrendPreset(replacement, entry);
      trendPresetConfirmUpdate.hidden = trendPresetCancelUpdate.hidden = !pendingTrendEdit;
      trendPresetConfirmUpdate.disabled = trendPresetCancelUpdate.disabled = locked || !pendingTrendEdit;
      trendPresetExportScope.disabled = locked || !trendPresets.length;
      const canExport = trendPresetExportScope.value === 'all' ? trendPresets.length > 0
        : trendPresetExportScope.value === 'selected' && Boolean(entry);
      for (const button of trendPresetExports.values()) button.disabled = locked || !canExport;
      trendPresetShareSelected.disabled = locked || !entry;
      trendPresetShareAll.disabled = locked || !trendPresets.length;
      trendPresetShareCopy.disabled = locked || !trendPresetShareCode || trendPresetShareOutput.value !== trendPresetShareCode;
      trendPresetSharePreviewButton.disabled = locked || !trendPresetShareInput.value.trim();
      trendPresetShareSelectAll.disabled = locked || !trendPresetSharePreviewData ||
        trendPresetSharePreviewData.selectedNames.length === trendPresetSharePreviewData.incoming.length;
      trendPresetShareSelectNone.disabled = locked || !trendPresetSharePreviewData || !trendPresetSharePreviewData.selectedNames.length;
      trendPresetShareApplyButton.disabled = locked || !trendPresetSharePreviewCurrent() ||
        !trendPresetSharePreviewData?.hasChanges || !trendPresetSharePreviewData?.valid;
      trendPresetStatus.textContent = locked ? '趋势预设不可读取或账号不可用；原存档保留且不覆盖。'
        : message || (pendingTrendPreset ? `再次确认删除“${pendingTrendPreset}”；按 Esc 可取消。`
          : duplicate ? '趋势预设名称已存在；请使用新名称，保存不会覆盖已有条件。'
            : !draft ? '填写有效名称并选择有效分组和趋势窗口后，可保存趋势预设。'
              : full ? `本机趋势预设已满 ${REPORT_HISTORY_TREND_PRESET_LIMIT} 份；删除已有预设后再保存。`
                : `本机已保存 ${trendPresets.length}/${REPORT_HISTORY_TREND_PRESET_LIMIT} 份趋势条件；仅包含分组、指标和窗口选择，不导出历史名称。`);
      renderTrendPresetComparison();
    }

    function captureTrendPreset(nameValue) {
      const name = safeReportTemplateName(nameValue);
      if (!name || name !== nameValue.trim() || !healthGroup.value || !['0', '7', '30'].includes(healthWindow.value) ||
          !['7', '30'].includes(healthPeriodWindow.value) || !['7', '30'].includes(templateTrendWindow.value) ||
          (templateTrendFilter.value !== 'all' && !REPORT_TEMPLATES.has(templateTrendFilter.value)) ||
          !['health', 'coverage'].includes(healthMetric.value)) return null;
      return { name, group: healthGroup.value, window: healthWindow.value, period: healthPeriodWindow.value,
        templateWindow: templateTrendWindow.value, template: templateTrendFilter.value, metric: healthMetric.value };
    }

    function writeTrendPresets(next, message) {
      const serialized = JSON.stringify({ schema: REPORT_HISTORY_TREND_PRESET_SCHEMA, entries: next });
      if (!current() || !trendPresetKey || trendPresetSnapshot === undefined || !validTrendPresetList(next) ||
          serialized.length > REPORT_HISTORY_TREND_PRESET_SIZE) {
        renderTrendPresets('趋势预设无效、容量不足或账号不可用；原存档保持不变。');
        return false;
      }
      try {
        if (globalThis.localStorage.getItem(trendPresetKey) !== trendPresetSnapshot) {
          readTrendPresets('检测到其他标签页更改趋势预设，操作已取消；已载入最新内容。');
          return false;
        }
        globalThis.localStorage.setItem(trendPresetKey, serialized);
        trendPresetSnapshot = serialized;
        trendPresets = next;
        trendPresetCompareSelection.clear();
        trendPresetCompareData = null;
        pendingTrendPreset = '';
        pendingTrendEdit = null;
        trendPresetComparison = null;
        trendPresetComparePreview.replaceChildren();
        trendPresetSharePreviewData = null;
        trendPresetSharePreview.replaceChildren();
        trendPresetShareCode = '';
        trendPresetShareOutput.value = '';
        renderTrendPresets(message);
        return true;
      } catch {
        renderTrendPresets('本机保存失败；趋势预设原存档保持不变。');
        return false;
      }
    }

    function makeTrendPresetShareCode(items) {
      return REPORT_HISTORY_TREND_SHARE_PREFIX + encodeURIComponent(JSON.stringify({
        schema: REPORT_HISTORY_TREND_SHARE_SCHEMA, version: 1,
        entries: items.map(({ name, group, window, period, templateWindow, template, metric }) =>
          ({ name, group, window, period, templateWindow, template, metric: metric || 'health' })),
      }));
    }

    function parseTrendPresetShareCode(code) {
      if (typeof code !== 'string' || code.length > REPORT_HISTORY_TREND_SHARE_LIMIT) return null;
      try {
        const raw = code.startsWith(REPORT_HISTORY_TREND_SHARE_PREFIX)
          ? decodeURIComponent(code.slice(REPORT_HISTORY_TREND_SHARE_PREFIX.length)) : code;
        if (raw.length > REPORT_HISTORY_TREND_PRESET_SIZE) return null;
        const data = JSON.parse(raw);
        if (!data || Object.keys(data).sort().join(',') !== ['entries', 'schema', 'version'].sort().join(',') ||
            data.schema !== REPORT_HISTORY_TREND_SHARE_SCHEMA || data.version !== 1 ||
            !validTrendPresetList(data.entries) || !data.entries.length) return null;
        return data.entries.map(item => ({ metric: 'health', ...item }));
      } catch { return null; }
    }

    function exportTrendPresets(format, button) {
      if (!ready(button) || !['selected', 'all'].includes(trendPresetExportScope.value)) return;
      const selectedEntry = selectedTrendPreset();
      const items = trendPresetExportScope.value === 'all' ? trendPresets : selectedEntry ? [selectedEntry] : [];
      if (!items.length || !validTrendPresetList(items)) return;
      try {
        if (trendPresetSnapshot === undefined || globalThis.localStorage.getItem(trendPresetKey) !== trendPresetSnapshot) {
          readTrendPresets('其他标签页已更改趋势预设；已取消旧文件下载，请核对后重试。');
          return;
        }
        const data = JSON.parse(decodeURIComponent(makeTrendPresetShareCode(items).slice(REPORT_HISTORY_TREND_SHARE_PREFIX.length)));
        const started = downloadExport(format, data, 'subhub-health-trend-presets', report => {
          const columns = ['name', 'group', 'metric', 'window', 'period', 'templateWindow', 'template'];
          return `\ufeffschema,version,${columns.join(',')}\r\n${report.entries.map(item =>
            [report.schema, report.version, ...columns.map(column => item[column])].map(csvCell).join(',')).join('\r\n')}\r\n`;
        });
        trendPresetStatus.textContent = started
          ? `已导出 ${items.length} 份趋势预设 ${format.toUpperCase()}；含名称和组键，不含健康历史。JSON 可粘贴到分享导入框预览恢复，CSV 仅供查阅。`
          : '当前浏览器不支持文件下载。';
      } catch {
        trendPresetStatus.textContent = '趋势预设导出失败；请检查浏览器存储与下载权限，本机预设未更改。';
      }
    }

    function clearTrendPresetSharePreview(message = '') {
      trendPresetSharePreviewData = null;
      trendPresetSharePreview.replaceChildren();
      trendPresetShareApplyButton.disabled = true;
      if (message) trendPresetShareStatus.textContent = message;
      renderTrendPresets();
    }

    function trendPresetSharePreviewCurrent() {
      const selectedNames = [...trendPresetSharePreview.querySelectorAll('[data-source-card-read="template-trend-share-choice"]')]
        .filter(choice => choice.checked).map(choice => choice.value);
      return Boolean(trendPresetSharePreviewData && JSON.stringify(selectedNames) === JSON.stringify(trendPresetSharePreviewData.selectedNames) &&
        trendPresetSharePreviewData.code === trendPresetShareInput.value.trim() &&
        trendPresetSharePreviewData.mode === trendPresetShareMode.value &&
        trendPresetSharePreviewData.snapshot === trendPresetSnapshot && trendPresetSharePreviewData.snapshot !== undefined);
    }

    function renderTrendPresetSharePreview(incoming, code, selectedNames) {
      const selectedSet = new Set(incoming.filter(item => selectedNames.includes(item.name)).map(item => item.name));
      const selected = incoming.filter(item => selectedSet.has(item.name));
      const mode = trendPresetShareMode.value;
      const next = trendPresets.map(item => ({ ...item }));
      let added = 0;
      let replaced = 0;
      const availableGroups = new Set(entries.flatMap(entry => entry.groups.map(group => `${group.group_type}:${group.group}`)));
      const lines = [];
      for (const item of incoming) {
        const included = selectedSet.has(item.name);
        const existing = trendPresets.find(record => record.name.toLocaleLowerCase() === item.name.toLocaleLowerCase());
        const index = next.findIndex(record => record.name.toLocaleLowerCase() === item.name.toLocaleLowerCase());
        let outcome = '未选择，不导入';
        if (included && index < 0) {
          next.push({ ...item });
          added++;
          outcome = '新增';
        } else if (included && mode === 'replace') {
          next[index] = { ...item };
          replaced++;
          outcome = '替换本机同名项';
        } else if (included && existing) outcome = '保留本机同名项';
        const groupStatus = availableGroups.has(item.group) ? '分组可用' : '分组未在本机历史中；应用时会提示回退';
        const condition = value => `分组 ${value.group} · 指标 ${value.metric === 'coverage' ? '来源评估覆盖率' : '健康率'} · 历史 ${value.window === '0' ? '全部' : value.window} 日 · 周期 ${value.period} 日 · 模板趋势 ${value.templateWindow} 日 · 模板 ${value.template}`;
        const choiceLabel = create('label');
        choiceLabel.className = 'source-card-template-trend-share-choice';
        const choice = create('input');
        choice.type = 'checkbox';
        choice.checked = included;
        choice.value = item.name;
        choice.dataset.sourceCardRead = 'template-trend-share-choice';
        choice.setAttribute('aria-label', `导入趋势预设 ${item.name}`);
        const detail = create('span');
        detail.textContent = `${item.name} · ${outcome} · 分享条件：${condition(item)}${existing ? ` · 本机条件：${condition(existing)}` : ''} · ${groupStatus}`;
        choiceLabel.append(choice, detail);
        choice.addEventListener('change', () => {
          if (!ready(choice)) return;
          const focusName = choice.value;
          const names = [...trendPresetSharePreview.querySelectorAll('[data-source-card-read="template-trend-share-choice"]')]
            .filter(input => input.checked).map(input => input.value);
          renderTrendPresetSharePreview(incoming, code, names);
          trendPresetSharePreview.querySelectorAll('[data-source-card-read="template-trend-share-choice"]')
            .find(input => input.value === focusName)?.focus();
        });
        lines.push(choiceLabel);
      }
      const serialized = JSON.stringify({ schema: REPORT_HISTORY_TREND_PRESET_SCHEMA, entries: next });
      const valid = selected.length > 0 && validTrendPresetList(next) && serialized.length <= REPORT_HISTORY_TREND_PRESET_SIZE;
      const heading = create('strong');
      heading.textContent = `选择导入 ${selected.length}/${incoming.length} 份 · 本机 ${trendPresets.length} 份 · 导入后 ${next.length} 份 · 新增 ${added} · 替换 ${replaced}`;
      const choices = create('fieldset');
      choices.className = 'source-card-template-trend-share-choices';
      const legend = create('legend');
      legend.textContent = '逐项选择本次导入内容';
      choices.append(legend, ...lines);
      trendPresetSharePreview.replaceChildren(heading, choices);
      trendPresetSharePreviewData = { code, mode, snapshot: trendPresetSnapshot, incoming,
        selectedNames: incoming.filter(item => selectedSet.has(item.name)).map(item => item.name), next,
        imported: added + replaced, hasChanges: added + replaced > 0, valid };
      if (!selected.length) trendPresetShareStatus.textContent = '至少选择一份趋势预设后才能继续；本机未更改。';
      else if (!valid) trendPresetShareStatus.textContent = `导入后超过 ${REPORT_HISTORY_TREND_PRESET_LIMIT} 份或存储容量；请减少选择或清理本机预设后重试。`;
      else if (!added && !replaced) trendPresetShareStatus.textContent = '所选同名取舍不会改变本机预设；可改为替换同名项或调整选择。';
      else trendPresetShareStatus.textContent = `请核对 ${selected.length} 份已选条件和同名处理；未选项不会导入，组键可能敏感，确认前不会写入本机。`;
      renderTrendPresets();
      trendPresetShareApplyButton.disabled = !valid || !added && !replaced || !trendPresetSharePreviewCurrent();
    }

    function previewTrendPresetShare() {
      if (!ready(trendPresetSharePreviewButton) || trendPresetSnapshot === undefined) {
        clearTrendPresetSharePreview('无法核对本机趋势预设；请重新读取后再预览。');
        return;
      }
      try {
        if (globalThis.localStorage.getItem(trendPresetKey) !== trendPresetSnapshot) {
          readTrendPresets('检测到其他标签页更改趋势预设；已载入最新内容，请重新预览。');
          return;
        }
      } catch {
        clearTrendPresetSharePreview('无法读取本机趋势预设；原存档保持不变。');
        return;
      }
      const code = trendPresetShareInput.value.trim();
      const incoming = parseTrendPresetShareCode(code);
      clearTrendPresetSharePreview();
      if (!incoming) {
        trendPresetShareStatus.textContent = code.length > REPORT_HISTORY_TREND_SHARE_LIMIT
          ? '趋势预设分享码超过长度限制；本机预设未更改。'
          : '趋势预设分享码版本或内容无效；本机预设未更改。';
        return;
      }
      const mode = trendPresetShareMode.value;
      if (!['keep', 'replace'].includes(mode)) {
        trendPresetShareStatus.textContent = '同名取舍方式无效；本机预设未更改。';
        return;
      }
      renderTrendPresetSharePreview(incoming, code, incoming.map(item => item.name));
      trendPresetShareApplyButton.focus();
    }

    function shareTrendPresets(items, button) {
      if (!ready(button) || !items.length || trendPresetSnapshot === undefined) return;
      try {
        if (globalThis.localStorage.getItem(trendPresetKey) !== trendPresetSnapshot) {
          readTrendPresets('检测到其他标签页更改趋势预设；已载入最新内容，请重新生成分享码。');
          trendPresetShareStatus.textContent = '本机预设已变化，未生成旧版本分享码。';
          return;
        }
      } catch {
        trendPresetShareStatus.textContent = '无法读取本机趋势预设；未生成分享码。';
        return;
      }
      const code = makeTrendPresetShareCode(items);
      if (code.length > REPORT_HISTORY_TREND_SHARE_LIMIT ||
          JSON.stringify({ schema: REPORT_HISTORY_TREND_SHARE_SCHEMA, version: 1, entries: items }).length > REPORT_HISTORY_TREND_PRESET_SIZE) {
        trendPresetShareStatus.textContent = '分享码超过安全长度；请减少分享预设后重试。';
        return;
      }
      trendPresetShareCode = code;
      trendPresetShareOutput.value = code;
      trendPresetShareStatus.textContent = `已生成 ${items.length} 份健康趋势预设分享码；码中包含预设名和组键，不含历史数据。`;
      renderTrendPresets();
      trendPresetShareOutput.focus();
      trendPresetShareOutput.select?.();
    }

    function historyDateValue(value) {
      if (!value) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
      const timestamp = Date.parse(`${value}T00:00:00.000Z`);
      return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : NaN;
    }

    function historyExportFilters() {
      const template = exportTemplate.value;
      const statusFilter = exportStatusFilter.value;
      const coverageFilter = exportCoverage.value;
      const groupQuery = exportGroup.value.trim().toLocaleLowerCase();
      const percent = input => {
        if (input.validity?.badInput) return NaN;
        if (!input.value) return null;
        if (!/^\d{1,3}$/.test(input.value)) return NaN;
        const value = Number(input.value);
        return value <= 100 ? value : NaN;
      };
      const minimumHealth = percent(exportMinimumHealth);
      const maximumHealth = percent(exportMaximumHealth);
      const validHealthRange = !Number.isNaN(minimumHealth) && !Number.isNaN(maximumHealth) &&
        !(minimumHealth !== null && maximumHealth !== null && minimumHealth > maximumHealth);
      exportMinimumHealth.setAttribute('aria-invalid', String(!validHealthRange));
      exportMaximumHealth.setAttribute('aria-invalid', String(!validHealthRange));
      const custom = exportWindow.value === 'custom';
      const from = custom ? historyDateValue(exportFrom.value) : null;
      const to = custom ? historyDateValue(exportTo.value) : null;
      const validDates = !custom || from !== null && to !== null && Number.isFinite(from) && Number.isFinite(to) && from <= to;
      exportFrom.setAttribute('aria-invalid', String(!validDates));
      exportTo.setAttribute('aria-invalid', String(!validDates));
      const valid = (template === 'all' || REPORT_TEMPLATES.has(template)) &&
        (statusFilter === 'all' || ['已评估', '待评估', '缺测'].includes(statusFilter)) &&
        ['all', 'complete', 'partial', 'pending', 'unobserved'].includes(coverageFilter) &&
        ['group', 'summary', 'daily', 'weekly'].includes(exportGranularity.value) && validHealthRange && validDates &&
        ['0', '7', '30', 'custom'].includes(exportWindow.value) &&
        ['saved_at_utc', 'observed_at_utc'].includes(exportDateBasis.value);
      return valid ? { template, status: statusFilter, coverage: coverageFilter, group: groupQuery || null,
        minimum_health_percent: minimumHealth, maximum_health_percent: maximumHealth,
        date_basis: exportDateBasis.value, from, to } : null;
    }

    function historyExportSelection() {
      const filters = historyExportFilters();
      if (!entries.length || !filters) return null;
      const timeOf = entry => Date.parse(filters.date_basis === 'saved_at_utc' ? entry.saved_at_utc : entry.current.observed_at_utc);
      const timed = entries.filter(entry => Number.isFinite(timeOf(entry)));
      const days = exportWindow.value === 'custom' ? null : Number(exportWindow.value);
      const newest = timed.length ? Math.max(...timed.map(timeOf)) : 0;
      const newestDay = Math.floor(newest / DAY) * DAY;
      const threshold = days === null ? filters.from : days ? newestDay - (days - 1) * DAY : -Infinity;
      const end = days === null ? filters.to + DAY : Infinity;
      const selectedEntries = timed.filter(entry => timeOf(entry) >= threshold && timeOf(entry) < end);
      const matched = selectedEntries.map(entry => {
        const coverage = historyCoverage(entry);
        const groups = entry.groups.filter(group =>
          (filters.status === 'all' || group.status === filters.status) &&
          (!filters.group || group.group.toLocaleLowerCase().includes(filters.group)) &&
          (filters.minimum_health_percent === null && filters.maximum_health_percent === null ||
            group.current?.status === '已评估' &&
              (filters.minimum_health_percent === null || group.current.health_percent >= filters.minimum_health_percent) &&
              (filters.maximum_health_percent === null || group.current.health_percent <= filters.maximum_health_percent)));
        return { entry, groups, coverage, templateMatches: filters.template === 'all' || entry.template === filters.template };
      }).filter(item => item.templateMatches && (filters.coverage === 'all' || item.coverage.state === filters.coverage) &&
        (filters.status === 'all' && !filters.group && filters.minimum_health_percent === null &&
          filters.maximum_health_percent === null || item.groups.length));
      return { days, filters, selectedEntries, matched, timeOf,
        fromDate: threshold === -Infinity ? null : new Date(threshold).toISOString().slice(0, 10),
        toDate: days === null ? exportTo.value : days && timed.length ? new Date(newestDay).toISOString().slice(0, 10) : null,
        unknownTimeEntries: entries.length - timed.length };
    }

    function historyExportData() {
      const selection = historyExportSelection();
      if (!selection) return null;
      const { days, filters, selectedEntries, matched, timeOf } = selection;
      const filteredGroupCoverage = groups => {
        const totals = { group_count: groups.length, evaluated_group_count: 0, pending_group_count: 0,
          missing_group_count: 0, other_status_group_count: 0, assessed_sources: 0, unknown_sources: 0 };
        let overflow = false;
        const add = (field, value) => {
          if (!Number.isSafeInteger(value) || value < 0 || totals[field] === null || !Number.isSafeInteger(totals[field] + value)) {
            overflow = true;
            totals[field] = null;
          } else totals[field] += value;
        };
        for (const group of groups) {
          if (group.status === '已评估' && group.current?.status === '已评估') totals.evaluated_group_count++;
          else if (group.status === '待评估' && group.current?.status === '待评估') totals.pending_group_count++;
          else if (group.status === '缺测') totals.missing_group_count++;
          else totals.other_status_group_count++;
          if (group.current && group.current.status === group.status && ['已评估', '待评估'].includes(group.status)) {
            add('assessed_sources', group.current.assessed_sources);
            add('unknown_sources', group.current.unknown_sources);
          }
        }
        const denominator = totals.assessed_sources + totals.unknown_sources;
        return { ...totals,
          group_coverage_percent: totals.group_count
            ? Math.round(totals.evaluated_group_count * 100 / totals.group_count) : null,
          source_coverage_percent: !overflow && Number.isSafeInteger(denominator) && denominator > 0
            ? Math.round(totals.assessed_sources * 100 / denominator) : null,
          overflowed: overflow };
      };
      let rows;
      if (exportGranularity.value === 'summary') {
        rows = matched.map(({ entry, groups, coverage }) => {
          const evaluated = groups.filter(group => group.status === '已评估');
          const pending = groups.filter(group => group.status === '待评估');
          const missing = groups.filter(group => group.status === '缺测');
          const percentages = evaluated.map(group => group.current?.health_percent).filter(Number.isFinite);
          return { saved_at_utc: entry.saved_at_utc, observed_at_utc: entry.current.observed_at_utc,
            template: entry.template, omitted_groups: entry.omitted_groups, group_count: groups.length,
            evaluated_groups: evaluated.length, pending_groups: pending.length, missing_groups: missing.length,
            snapshot_coverage_state: coverage.state, snapshot_group_coverage_percent: coverage.group_coverage_percent,
            snapshot_source_coverage_percent: coverage.source_coverage_percent,
            average_health_percent: percentages.length ? Math.round(percentages.reduce((sum, value) => sum + value, 0) / percentages.length) : null };
        });
      } else if (['daily', 'weekly'].includes(exportGranularity.value)) {
        const weekly = exportGranularity.value === 'weekly';
        const byPeriod = new Map();
        for (const item of matched) {
          const date = new Date(timeOf(item.entry)).toISOString().slice(0, 10);
          const dayTimestamp = Date.parse(`${date}T00:00:00.000Z`);
          const offset = (new Date(dayTimestamp).getUTCDay() + 6) % 7;
          const weekStart = new Date(dayTimestamp - offset * DAY).toISOString().slice(0, 10);
          const periodStart = weekly ? weekStart : date;
          const periodEnd = weekly ? new Date(Date.parse(`${weekStart}T00:00:00.000Z`) + 6 * DAY).toISOString().slice(0, 10) : date;
          const bucket = byPeriod.get(periodStart) || { entries: [], groups: [], healthValues: [], end: periodEnd };
          bucket.entries.push(item.entry);
          bucket.groups.push(...item.groups);
          for (const group of item.groups) {
            if (group.status === '已评估' && Number.isFinite(group.current?.health_percent)) {
              bucket.healthValues.push(group.current.health_percent);
            }
          }
          byPeriod.set(periodStart, bucket);
        }
        rows = [...byPeriod].sort(([left], [right]) => left.localeCompare(right)).map(([periodStart, bucket]) => {
          const coverage = historyCoverageSummary(bucket.entries);
          const filteredCoverage = filteredGroupCoverage(bucket.groups);
          const averageHealth = bucket.healthValues.length
            ? Math.round(bucket.healthValues.reduce((sum, value) => sum + value, 0) / bucket.healthValues.length) : null;
          const aggregate = { snapshot_count: bucket.entries.length,
            complete_snapshots: coverage.complete_entries, partial_snapshots: coverage.partial_entries,
            pending_snapshots: coverage.pending_entries, unobserved_snapshots: coverage.unobserved_entries,
            total_groups: coverage.total_groups, observed_groups: coverage.observed_groups,
            evaluated_groups: coverage.evaluated_groups, pending_groups: coverage.pending_groups,
            missing_groups: coverage.missing_groups, assessed_sources: coverage.assessed_sources,
            unknown_sources: coverage.unknown_sources, group_coverage_percent: coverage.group_coverage_percent,
            source_coverage_percent: coverage.source_coverage_percent,
            filtered_group_count: filteredCoverage.group_count,
            filtered_evaluated_group_count: filteredCoverage.evaluated_group_count,
            filtered_pending_group_count: filteredCoverage.pending_group_count,
            filtered_missing_group_count: filteredCoverage.missing_group_count,
            filtered_other_status_group_count: filteredCoverage.other_status_group_count,
            filtered_assessed_sources: filteredCoverage.assessed_sources,
            filtered_unknown_sources: filteredCoverage.unknown_sources,
            filtered_group_coverage_percent: filteredCoverage.group_coverage_percent,
            filtered_source_coverage_percent: filteredCoverage.source_coverage_percent,
            filtered_coverage_overflowed: filteredCoverage.overflowed,
            average_health_percent: averageHealth };
          return weekly ? { week_start_utc: periodStart, week_end_utc: bucket.end, ...aggregate }
            : { date_utc: periodStart, ...aggregate };
        });
      } else {
        rows = matched.flatMap(({ entry, groups, coverage }) => groups.map(group => ({
          saved_at_utc: entry.saved_at_utc,
          observed_at_utc: entry.current.observed_at_utc,
          template: entry.template,
          omitted_groups: entry.omitted_groups,
          group: group.group,
          group_type: group.group_type,
          status: group.status,
          healthy_sources: group.current?.healthy_sources ?? null,
          assessed_sources: group.current?.assessed_sources ?? null,
          unknown_sources: group.current?.unknown_sources ?? null,
          health_percent: group.current?.health_percent ?? null,
          snapshot_coverage_state: coverage.state,
          snapshot_group_coverage_percent: coverage.group_coverage_percent,
          snapshot_source_coverage_percent: coverage.source_coverage_percent,
        })));
      }
      const unknownSavedAt = selectedEntries.filter(entry => !Number.isFinite(Date.parse(entry.saved_at_utc))).length;
      const weekly = exportGranularity.value === 'weekly';
      return { schema: 'subhub.group-health-comparison-history-export.v7', version: 7,
        window_days: days, date_basis: filters.date_basis, from_date_utc: selection.fromDate,
        to_date_utc: selection.toDate, excluded_unknown_date_entries: selection.unknownTimeEntries,
        retained_entries: selectedEntries.length, matched_entries: matched.length,
        excluded_entries: selectedEntries.length - matched.length, unknown_saved_at_entries: unknownSavedAt,
        granularity: exportGranularity.value,
        filters: { template: filters.template, status: filters.status, coverage: filters.coverage, group: filters.group,
          minimum_health_percent: filters.minimum_health_percent, maximum_health_percent: filters.maximum_health_percent },
        coverage_definition: { group_assessment: '已评估留存组数 / 存档组总数（含省略组）',
          group_source_assessment: '已留存组中已评估来源之和 /（已留存组中已评估来源 + 待评估来源）之和；不跨组或跨快照去重；省略组无来源明细，不计入来源覆盖' },
        group_scope_definition: 'total_groups、group_coverage_percent 等原组覆盖字段表示完整快照范围（含省略组）；原 assessed_sources、unknown_sources 与 source_coverage_percent 只能汇总有明细的已留存组，无法计入省略组；filtered_*_group 与 filtered_*_sources 只统计通过状态、组名和健康率条件的已留存组；分母分别是匹配留存组数与匹配组已评估来源加待评估来源',
        daily_definition: `每日按 ${filters.date_basis} 汇总，仅包含至少一份命中筛选的留存快照的 UTC 日期；未出现的日期省略，不代表零活动。原组数/组覆盖率包含省略组，原来源计数和来源覆盖率仅汇总已留存组明细；filtered_* 列仅覆盖通过组条件的留存组`,
        ...(weekly ? { weekly_definition: `每周按 ${filters.date_basis} 汇总，周一至周日为 UTC 周界；只列至少一份命中筛选的留存快照所在周，缺少的周省略且不代表零活动。组覆盖保留完整快照口径，筛选组统计仅覆盖匹配的已留存组` } : {}),
        coverage_summary: historyCoverageSummary(matched.map(item => item.entry)), rows };
    }

    function historyStatisticsData() {
      const selection = historyExportSelection();
      if (!selection) return null;
      const { matched, filters } = selection;
      const groups = new Map(matched.flatMap(item => item.groups.map(group => [`${group.group_type}:${group.group}`, group])));
      const rows = [...groups].map(([groupKey, group]) => {
        const samples = matched.map(item => ({ entry: item.entry,
          value: item.groups.find(candidate => `${candidate.group_type}:${candidate.group}` === groupKey),
          present: item.entry.groups.some(candidate => `${candidate.group_type}:${candidate.group}` === groupKey) }));
        const evaluated = samples.filter(sample => sample.value?.status === '已评估' && Number.isFinite(sample.value.current?.health_percent));
        const values = evaluated.map(sample => sample.value.current.health_percent).sort((left, right) => left - right);
        const timed = evaluated.filter(sample => sample.entry.current.observed_at_utc !== null)
          .sort((left, right) => Date.parse(left.entry.current.observed_at_utc) - Date.parse(right.entry.current.observed_at_utc));
        const first = timed[0];
        const last = timed.at(-1);
        const median = values.length ? values.length % 2 ? values[(values.length - 1) / 2]
          : (values[values.length / 2 - 1] + values[values.length / 2]) / 2 : null;
        const elapsed = timed.length > 1 && Date.parse(last.entry.current.observed_at_utc) > Date.parse(first.entry.current.observed_at_utc);
        return { group: group.group, group_type: group.group_type, matched_snapshots: matched.length,
          matched_group_samples: samples.filter(sample => sample.value).length, evaluated_samples: evaluated.length,
          pending_samples: samples.filter(sample => sample.value?.status === '待评估').length,
          missing_samples: samples.filter(sample => sample.value?.status === '缺测').length,
          other_state_samples: samples.filter(sample => sample.value && !['已评估', '待评估', '缺测'].includes(sample.value.status)).length,
          not_present_in_retained_group_rows: samples.filter(sample => !sample.present).length,
          excluded_by_group_filters: samples.filter(sample => sample.present && !sample.value).length,
          unknown_observation_time_samples: evaluated.length - timed.length,
          minimum_health_percent: values.length ? values[0] : null, maximum_health_percent: values.length ? values.at(-1) : null,
          mean_health_percent: values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 100) / 100 : null,
          median_health_percent: median,
          first_observed_at_utc: first?.entry.current.observed_at_utc ?? null,
          last_observed_at_utc: last?.entry.current.observed_at_utc ?? null,
          first_health_percent: first?.value.current.health_percent ?? null,
          last_health_percent: last?.value.current.health_percent ?? null,
          change_percentage_points: elapsed ? last.value.current.health_percent - first.value.current.health_percent : null };
      });
      const daily = new Map();
      for (const item of matched) {
        const date = new Date(selection.timeOf(item.entry)).toISOString().slice(0, 10);
        const day = daily.get(date) || { entries: new Set(), evaluated: 0, pending: 0, missing: 0,
          assessed: 0, unknown: 0, health: [] };
        day.entries.add(item.entry);
        for (const group of item.groups) {
          if (group.status === '已评估' && group.current?.status === '已评估' && Number.isFinite(group.current.health_percent)) {
            day.evaluated++;
            day.health.push(group.current.health_percent);
          } else if (group.status === '待评估' && group.current?.status === '待评估') day.pending++;
          else if (group.status === '缺测') day.missing++;
          if (group.current && group.current.status === group.status && ['已评估', '待评估'].includes(group.status)) {
            day.assessed += group.current.assessed_sources;
            day.unknown += group.current.unknown_sources;
          }
        }
        daily.set(date, day);
      }
      const dailyRows = [...daily].sort(([left], [right]) => left.localeCompare(right)).map(([date, day]) => {
        const denominator = day.assessed + day.unknown;
        return { date_utc: date, snapshots: day.entries.size, evaluated_groups: day.evaluated,
          pending_groups: day.pending, missing_groups: day.missing, assessed_sources: day.assessed,
          unknown_sources: day.unknown,
          source_coverage_percent: Number.isSafeInteger(denominator) && denominator > 0
            ? Math.round(day.assessed * 100 / denominator) : null,
          mean_health_percent: day.health.length
            ? Math.round(day.health.reduce((sum, value) => sum + value, 0) / day.health.length * 100) / 100 : null };
      });
      const dailyByDate = new Map(dailyRows.map(row => [row.date_utc, row]));
      const dailyComparisons = dailyRows.map(row => {
        const previousDate = new Date(Date.parse(`${row.date_utc}T00:00:00.000Z`) - DAY).toISOString().slice(0, 10);
        const previous = dailyByDate.get(previousDate);
        return { ...row, previous_date_utc: previous ? previousDate : null,
          snapshot_change: previous ? row.snapshots - previous.snapshots : null,
          health_change_percentage_points: previous && row.mean_health_percent !== null && previous.mean_health_percent !== null
            ? Math.round((row.mean_health_percent - previous.mean_health_percent) * 100) / 100 : null,
          source_coverage_change_percentage_points: previous && row.source_coverage_percent !== null && previous.source_coverage_percent !== null
            ? row.source_coverage_percent - previous.source_coverage_percent : null };
      });
      return { schema: 'subhub.group-health-history-statistics.v2', version: 2,
        date_basis: filters.date_basis, from_date_utc: selection.fromDate, to_date_utc: selection.toDate,
        matched_snapshots: matched.length, window_snapshots: selection.selectedEntries.length,
        excluded_unknown_date_entries: selection.unknownTimeEntries,
        definition: '分布只统计通过导出组条件的已评估组；首末按有效观察时间排序且需不同时间，不足时为 null；未包含/省略与被组过滤排除分别计数；不跨组或跨快照去重来源',
        filters: { template: filters.template, status: filters.status, coverage: filters.coverage, group: filters.group,
          minimum_health_percent: filters.minimum_health_percent, maximum_health_percent: filters.maximum_health_percent,
          date_basis: filters.date_basis, from_date_utc: selection.fromDate, to_date_utc: selection.toDate }, rows, daily_rows: dailyComparisons };
    }

    function renderHistoryStatistics(locked) {
      const data = historyStatisticsData();
      for (const button of historyStatisticsButtons.values()) button.disabled = locked || !data?.rows.length;
      historyStatisticsRows.replaceChildren(...(!locked && data ? data.rows : []).map(row => {
        const item = create('li');
        const title = create('strong');
        title.textContent = `${row.group} · ${row.group_type} · 已评估 ${row.evaluated_samples}/${row.matched_snapshots}`;
        const distribution = create('span');
        distribution.textContent = `健康率最小/中位/平均/最大 ${row.minimum_health_percent ?? '不可计算'} / ${row.median_health_percent ?? '不可计算'} / ${row.mean_health_percent ?? '不可计算'} / ${row.maximum_health_percent ?? '不可计算'}%`;
        const coverage = create('span');
        coverage.textContent = `待评估 ${row.pending_samples} · 缺测 ${row.missing_samples} · 其他状态 ${row.other_state_samples} · 未出现在留存组行 ${row.not_present_in_retained_group_rows}（可能因省略）· 被组条件排除 ${row.excluded_by_group_filters} · 已评估但观察时间未知 ${row.unknown_observation_time_samples}`;
        const chronology = create('span');
        chronology.textContent = `首末有效观察 ${row.first_observed_at_utc ?? '未知'} → ${row.last_observed_at_utc ?? '未知'} · 变化 ${row.change_percentage_points === null ? '不可计算' : `${row.change_percentage_points > 0 ? '+' : ''}${row.change_percentage_points} 个百分点`}`;
        item.append(title, distribution, coverage, chronology);
        return item;
      }));
      historyStatisticsTimelineRows.replaceChildren(...(!locked && data ? data.daily_rows : []).map(row => {
        const item = create('li');
        const title = create('strong');
        title.textContent = `${row.date_utc} UTC · ${row.snapshots} 份留存快照`;
        const coverage = create('span');
        coverage.textContent = `组状态：已评估 ${row.evaluated_groups} · 待评估 ${row.pending_groups} · 缺测 ${row.missing_groups}；来源 ${row.assessed_sources}/${row.assessed_sources + row.unknown_sources} · ${row.source_coverage_percent ?? '不可计算'}%`;
        const health = create('span');
        health.textContent = `筛选组平均健康率 ${row.mean_health_percent ?? '不可计算'}%`;
        const comparison = create('span');
        const signed = value => value === null ? '不可计算' : `${value > 0 ? '+' : ''}${value}`;
        comparison.textContent = row.previous_date_utc
          ? `较 ${row.previous_date_utc} UTC：留存快照 ${signed(row.snapshot_change)} · 平均健康率 ${signed(row.health_change_percentage_points)} 个百分点 · 来源覆盖 ${signed(row.source_coverage_change_percentage_points)} 个百分点`
          : '无连续前一 UTC 日；不计算日环比。';
        item.append(title, coverage, health, comparison);
        return item;
      }));
      historyStatisticsStatus.textContent = locked ? '本机历史不可用；组级统计不计算。' : !data
        ? '导出筛选无效；组级统计未计算。' : `当前日期窗 ${data.window_snapshots} 份，筛选命中 ${data.matched_snapshots} 份、${data.rows.length} 组、${data.daily_rows.length} 个 UTC 收录日；未知日期排除 ${data.excluded_unknown_date_entries} 份。只代表仍留存的本机快照，不推断实时健康。`;
    }

    function exportHistoryStatistics(format, button) {
      if (!ready(button) || !historyUnchanged()) return;
      const data = historyStatisticsData();
      if (!data?.rows.length) return;
      try {
        const started = downloadExport(format, data, 'subhub-group-health-history-statistics', report => {
          const columns = Object.keys(report.rows[0]);
          const dailyColumns = Object.keys(report.daily_rows[0] || { date_utc: '', snapshots: 0, evaluated_groups: 0,
            pending_groups: 0, missing_groups: 0, assessed_sources: 0, unknown_sources: 0,
            source_coverage_percent: null, mean_health_percent: null });
          const metadata = ['schema', 'version', 'date_basis', 'from_date_utc', 'to_date_utc',
            'matched_snapshots', 'window_snapshots', 'excluded_unknown_date_entries', 'definition'];
          const header = [...metadata, 'filters_json', 'row_type', ...columns.map(key => `group_${key}`),
            ...dailyColumns.map(key => `daily_${key}`)];
          const groupRows = report.rows.map(row => [...metadata.map(key => report[key]), JSON.stringify(report.filters), 'group',
            ...columns.map(key => row[key]), ...dailyColumns.map(() => '')]);
          const dailyRows = report.daily_rows.map(row => [...metadata.map(key => report[key]), JSON.stringify(report.filters), 'daily',
            ...columns.map(() => ''), ...dailyColumns.map(key => row[key])]);
          return `\ufeff${header.join(',')}\r\n${[...groupRows, ...dailyRows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
        });
        historyStatisticsStatus.textContent = started ? `已发起组级统计 ${format.toUpperCase()} 下载；包含组名和汇总数字，不含历史名、账号或来源/节点明细。`
          : '当前浏览器不支持文件下载。';
      } catch {
        historyStatisticsStatus.textContent = '组级统计导出失败；本机历史未更改，请检查下载权限。';
      }
    }

    function selectedSeries() {
      return entries.filter(entry => seriesSelectionState.has(entry.name)).sort((left, right) => {
        const leftTime = Date.parse(left.current.observed_at_utc || left.saved_at_utc);
        const rightTime = Date.parse(right.current.observed_at_utc || right.saved_at_utc);
        return leftTime - rightTime || Date.parse(left.saved_at_utc) - Date.parse(right.saved_at_utc);
      });
    }

    function historySeriesData() {
      const selectedEntries = selectedSeries();
      if (selectedEntries.length < 2 || selectedEntries.length > 4) return null;
      const groupMaps = selectedEntries.map(entry => new Map(entry.groups.map(group => [`${group.group_type}:${group.group}`, group])));
      const groupKeys = [...new Set(groupMaps.flatMap(groups => [...groups.keys()]))];
      const rows = groupKeys.map(keyName => {
        const first = groupMaps[0].get(keyName)?.current;
        const last = groupMaps.at(-1).get(keyName)?.current;
        const delta = first?.status === '已评估' && last?.status === '已评估'
          ? last.health_percent - first.health_percent : null;
        return {
          group: groupMaps.map(groups => groups.get(keyName)).find(Boolean).group,
          group_type: groupMaps.map(groups => groups.get(keyName)).find(Boolean).group_type,
          samples: groupMaps.map(groups => {
            const group = groups.get(keyName);
            const value = group?.current;
            return {
              status: !group ? '未包含' : value?.status || group.status,
              health_percent: value?.status === '已评估' ? value.health_percent : null,
              healthy_sources: value && value.status !== '缺测' ? value.healthy_sources : null,
              assessed_sources: value && value.status !== '缺测' ? value.assessed_sources : null,
              unknown_sources: value && value.status !== '缺测' ? value.unknown_sources : null,
            };
          }),
          first_to_last_health_percentage_points: delta,
        };
      });
      const series = selectedEntries.map((entry, index) => ({
        position: index + 1,
        saved_at_utc: entry.saved_at_utc,
        observed_at_utc: entry.current.observed_at_utc,
        template: entry.template,
        omitted_groups: entry.omitted_groups,
      }));
      return { schema: 'subhub.group-health-history-matrix.v1', version: 1,
        alignment: 'group_type_and_name', missing_policy: 'null_not_zero', series, rows };
    }

    function renderSeriesChoices() {
      const available = new Set(entries.map(entry => entry.name));
      for (const selectedName of seriesSelectionState) if (!available.has(selectedName)) seriesSelectionState.delete(selectedName);
      seriesChoices.replaceChildren(...entries.map(entry => {
        const label = create('label');
        const checkbox = create('input');
        checkbox.type = 'checkbox';
        checkbox.value = entry.name;
        checkbox.checked = seriesSelectionState.has(entry.name);
        checkbox.disabled = !current() || snapshot === undefined;
        checkbox.dataset.sourceCardRead = 'comparison-history-series-pick';
        const text = create('span');
        text.textContent = `${entry.name} · ${entry.current.observed_at_utc || '观察时间未知'}`;
        label.append(checkbox, text);
        checkbox.addEventListener('change', () => {
          if (!ready(checkbox) || !historyUnchanged()) return;
          if (checkbox.checked && seriesSelectionState.size >= 4) {
            checkbox.checked = false;
            seriesStatus.textContent = '最多选择 4 份历史；当前选择保持不变。';
            return;
          }
          if (checkbox.checked) seriesSelectionState.add(entry.name);
          else seriesSelectionState.delete(entry.name);
          seriesOutput.replaceChildren();
          renderSeriesChoices();
          refresh(`已选择 ${seriesSelectionState.size} 份历史；两至四份可生成矩阵。`);
        });
        return label;
      }));
    }

    function renderHistorySeries() {
      if (!ready(compareSeries) || !historyUnchanged()) return;
      const data = historySeriesData();
      if (!data) {
        seriesOutput.replaceChildren();
        seriesStatus.textContent = '请选择 2–4 份历史后再生成矩阵。';
        return;
      }
      const table = create('table');
      table.className = 'source-card-history-series-table';
      table.setAttribute('aria-label', '按组类型和名称对齐的多份健康历史矩阵');
      const head = create('thead');
      const header = create('tr');
      for (const text of ['组名 / 类型', ...selectedSeries().map(entry => `${entry.name} · ${entry.current.observed_at_utc || '观察时间未知'}`), '首末健康率变化']) {
        const cell = create('th');
        cell.setAttribute('scope', 'col');
        cell.textContent = text;
        header.appendChild(cell);
      }
      head.appendChild(header);
      const body = create('tbody');
      for (const row of data.rows) {
        const tableRow = create('tr');
        const group = create('th');
        group.setAttribute('scope', 'row');
        group.textContent = `${row.group} · ${row.group_type}`;
        tableRow.appendChild(group);
        for (const sample of row.samples) {
          const cell = create('td');
          cell.textContent = sample.status === '已评估' ? `${sample.health_percent}%（健康 ${sample.healthy_sources}/${sample.assessed_sources}，待评估 ${sample.unknown_sources}）`
            : sample.status === '未包含' ? '未包含' : sample.status === '缺测' ? '缺测' : '待评估';
          tableRow.appendChild(cell);
        }
        const delta = create('td');
        delta.textContent = row.first_to_last_health_percentage_points === null
          ? '至少一侧未评估，不计算' : `${row.first_to_last_health_percentage_points > 0 ? '+' : ''}${row.first_to_last_health_percentage_points} 个百分点`;
        tableRow.appendChild(delta);
        body.appendChild(tableRow);
      }
      table.append(head, body);
      seriesOutput.replaceChildren(table);
      seriesStatus.textContent = `已按观察时间对齐 ${data.series.length} 份历史、${data.rows.length} 个组；缺组和未评估不按零处理。`;
    }

    function exportHistorySeries(format) {
      const button = format === 'json' ? seriesJson : seriesCsv;
      if (!ready(button) || !historyUnchanged()) return;
      const data = historySeriesData();
      if (!data?.rows.length) {
        seriesStatus.textContent = '请选择至少两份历史且存在组数据后再导出。';
        return;
      }
      try {
        const started = downloadExport(format, data, 'subhub-group-health-history-matrix', report => {
          const columns = ['series_position', 'saved_at_utc', 'observed_at_utc', 'template', 'omitted_groups',
            'group', 'group_type', 'status', 'health_percent', 'healthy_sources', 'assessed_sources', 'unknown_sources',
            'first_to_last_health_percentage_points'];
          const rows = report.rows.flatMap(row => row.samples.map((sample, index) => ({
            series_position: report.series[index].position, saved_at_utc: report.series[index].saved_at_utc,
            observed_at_utc: report.series[index].observed_at_utc, template: report.series[index].template,
            omitted_groups: report.series[index].omitted_groups, group: row.group, group_type: row.group_type, ...sample,
            first_to_last_health_percentage_points: row.first_to_last_health_percentage_points,
          })));
          return `\ufeff${columns.join(',')}\r\n${rows.map(row => columns.map(column => csvCell(row[column])).join(',')).join('\r\n')}\r\n`;
        });
        seriesStatus.textContent = started ? `已发起 ${format.toUpperCase()} 矩阵统计下载；不含账号或本机历史名称。`
          : '当前浏览器不支持文件下载。';
      } catch {
        seriesStatus.textContent = '矩阵统计导出失败，请检查浏览器下载权限后重试。';
      }
    }

    function historyExportCsv(data) {
      const columns = data.granularity === 'weekly'
        ? ['week_start_utc', 'week_end_utc', 'snapshot_count', 'complete_snapshots', 'partial_snapshots', 'pending_snapshots',
          'unobserved_snapshots', 'total_groups', 'observed_groups', 'evaluated_groups', 'pending_groups',
          'missing_groups', 'assessed_sources', 'unknown_sources', 'group_coverage_percent',
          'source_coverage_percent', 'filtered_group_count', 'filtered_evaluated_group_count',
          'filtered_pending_group_count', 'filtered_missing_group_count', 'filtered_other_status_group_count',
          'filtered_assessed_sources', 'filtered_unknown_sources', 'filtered_group_coverage_percent',
          'filtered_source_coverage_percent', 'filtered_coverage_overflowed', 'average_health_percent']
        : data.granularity === 'daily'
        ? ['date_utc', 'snapshot_count', 'complete_snapshots', 'partial_snapshots', 'pending_snapshots',
          'unobserved_snapshots', 'total_groups', 'observed_groups', 'evaluated_groups', 'pending_groups',
          'missing_groups', 'assessed_sources', 'unknown_sources', 'group_coverage_percent',
          'source_coverage_percent', 'filtered_group_count', 'filtered_evaluated_group_count',
          'filtered_pending_group_count', 'filtered_missing_group_count', 'filtered_other_status_group_count',
          'filtered_assessed_sources', 'filtered_unknown_sources', 'filtered_group_coverage_percent',
          'filtered_source_coverage_percent', 'filtered_coverage_overflowed', 'average_health_percent']
        : data.granularity === 'summary'
        ? ['saved_at_utc', 'observed_at_utc', 'template', 'omitted_groups', 'group_count', 'evaluated_groups',
          'pending_groups', 'missing_groups', 'snapshot_coverage_state', 'snapshot_group_coverage_percent',
          'snapshot_source_coverage_percent',
          'average_health_percent']
        : ['saved_at_utc', 'observed_at_utc', 'template', 'omitted_groups', 'group', 'group_type', 'status',
          'healthy_sources', 'assessed_sources', 'unknown_sources', 'health_percent', 'snapshot_coverage_state',
          'snapshot_group_coverage_percent', 'snapshot_source_coverage_percent'];
      const metadata = ['granularity', 'template_filter', 'status_filter', 'coverage_filter', 'group_filter',
        'minimum_health_percent', 'maximum_health_percent', 'matched_entries', 'excluded_entries', 'date_basis',
        'excluded_unknown_date_entries', 'unknown_saved_at_entries', 'coverage_definition_json', 'group_scope_definition',
        'daily_definition', ...(data.weekly_definition ? ['weekly_definition'] : []), 'coverage_summary_json'];
      const header = ['window_days', 'from_date_utc', 'to_date_utc', 'retained_entries', ...columns, ...metadata];
      return `\ufeff${header.join(',')}\r\n${data.rows.map(row => {
        const values = [data.window_days, data.from_date_utc, data.to_date_utc, data.retained_entries,
          ...columns.map(column => row[column]), data.granularity, data.filters.template, data.filters.status,
          data.filters.coverage, data.filters.group, data.filters.minimum_health_percent, data.filters.maximum_health_percent,
          data.matched_entries, data.excluded_entries, data.date_basis, data.excluded_unknown_date_entries,
          data.unknown_saved_at_entries, JSON.stringify(data.coverage_definition), data.group_scope_definition, data.daily_definition,
          ...(data.weekly_definition ? [data.weekly_definition] : []),
          JSON.stringify(data.coverage_summary)];
        return values.map(csvCell).join(',');
      }).join('\r\n')}\r\n`;
    }

    function exportHistory(format, button) {
      if (!ready(button) || !historyUnchanged()) return;
      const data = historyExportData();
      if (!data?.rows.length) {
        status.textContent = '当前范围没有可导出的历史样本。';
        return;
      }
      try {
        const started = downloadExport(format, data, 'subhub-group-health-comparison-history',
          report => historyExportCsv(report));
        status.textContent = started
          ? `已发起历史 ${format.toUpperCase()} 下载；文件不含本机历史名称、账号或来源明细。`
          : '当前浏览器不支持文件下载。';
      } catch {
        status.textContent = '历史导出失败，请检查下载权限后重试。';
      }
    }

    function validMeta(value) {
      return value && Object.keys(value).length === 4 && ['csv', 'json'].includes(value.format) &&
        typeof value.window === 'string' && value.window.length <= 40 && integer(value.sample_index) && value.sample_index > 0 &&
        (value.observed_at_utc === null || typeof value.observed_at_utc === 'string' && Number.isFinite(Date.parse(value.observed_at_utc)) &&
          new Date(value.observed_at_utc).toISOString() === value.observed_at_utc);
    }

    function validCurrentMeta(value) {
      return value && Object.keys(value).length === 3 && typeof value.window === 'string' && value.window.length <= 40 &&
        integer(value.sample_index) && value.sample_index > 0 &&
        (value.observed_at_utc === null || typeof value.observed_at_utc === 'string' && Number.isFinite(Date.parse(value.observed_at_utc)) &&
          new Date(value.observed_at_utc).toISOString() === value.observed_at_utc);
    }

    function validSnapshot(value) {
      if (!value || Object.keys(value).length !== SNAPSHOT_FIELDS.length || !SNAPSHOT_FIELDS.every(field => Object.hasOwn(value, field)) ||
          !['已评估', '待评估', '缺测'].includes(value.status)) return false;
      if (value.status === '缺测') return SNAPSHOT_FIELDS.slice(1).every(field => value[field] === null);
      return integer(value.healthy_sources) && integer(value.assessed_sources) && integer(value.unknown_sources) &&
        value.healthy_sources <= value.assessed_sources && (value.health_percent === null || integer(value.health_percent) && value.health_percent <= 100) &&
        (value.assessed_sources ? value.status === '已评估' && value.health_percent !== null : value.status === '待评估' && value.health_percent === null);
    }

    function snapshotPayload(entry) {
      return { schema: HEALTH_SNAPSHOT_SCHEMA, observed_at_utc: entry.current.observed_at_utc,
        omitted_groups: entry.omitted_groups, groups: entry.groups };
    }

    function parseSnapshot(code) {
      if (typeof code !== 'string' || code.length > HEALTH_SNAPSHOT_LIMIT || !code.startsWith(HEALTH_SNAPSHOT_PREFIX)) return null;
      try {
        const data = JSON.parse(decodeURIComponent(code.slice(HEALTH_SNAPSHOT_PREFIX.length)));
        if (!data || Object.keys(data).length !== 4 || data.schema !== HEALTH_SNAPSHOT_SCHEMA || !integer(data.omitted_groups) ||
            !validCurrentMeta({ window: '分享摘要快照', sample_index: 1, observed_at_utc: data.observed_at_utc }) || !data.groups?.length) return null;
        const entry = snapshotEntry(data, '预览');
        if (!validHistory([entry]) || !data.groups.every(validSharedGroup)) return null;
        return data;
      } catch { return null; }
    }

    function validSharedGroup(group) {
      if (!group.group.trim() || /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(group.group)) return false;
      const value = group.current;
      if (!value) return !['已评估', '待评估', '缺测'].includes(group.status);
      if (value.status !== group.status) return false;
      if (value.status === '缺测') return true;
      return integer(value.assessed_sources + value.unknown_sources) && (!value.assessed_sources ||
        value.health_percent === Math.round(value.healthy_sources / value.assessed_sources * 100));
    }

    function showSnapshotPreview(container, data) {
      container.replaceChildren();
      if (!data) return;
      const description = create('p');
      description.textContent = `${data.observed_at_utc || '观察时间未知'} · ${data.groups.length} 组，另有 ${data.omitted_groups} 组未包含。`;
      container.appendChild(description);
      for (const group of data.groups) {
        const line = create('p');
        line.textContent = `${group.group} · ${group.group_type} · ${group.current ? snapshotLabel(group.current) : group.status}`;
        container.appendChild(line);
      }
    }

    function snapshotEntry(data, title) {
      const meta = { window: '分享摘要快照', sample_index: 1, observed_at_utc: data.observed_at_utc };
      return { name: title, saved_at_utc: new Date().toISOString(), template: 'full', file: { format: 'json', ...meta },
        current: meta, omitted_groups: data.omitted_groups, groups: data.groups };
    }

    function resetSnapshotSharing() {
      snapshotGeneration++;
      generatedSnapshot = '';
      receivedSnapshot = null;
      shareReview.checked = false;
      snapshotCode.value = '';
      snapshotPreview.replaceChildren();
      snapshotStatus.textContent = '';
    }

    function historyUnchanged() {
      try { if (key && snapshot !== undefined && globalThis.localStorage.getItem(key) === snapshot) return true; } catch {}
      read('本机历史已变化或无法读取，请核对后重试。');
      return false;
    }

    function parseHistoryArchive(text) {
      if (typeof text !== 'string' || !text.trim() || text.length > REPORT_COMPARISON_HISTORY_ARCHIVE_SIZE ||
          utf8ByteLength(text) > REPORT_COMPARISON_HISTORY_ARCHIVE_SIZE) return null;
      try {
        const archive = JSON.parse(text);
        if (!archive || Object.keys(archive).length !== 4 || archive.schema !== REPORT_COMPARISON_HISTORY_ARCHIVE_SCHEMA ||
            archive.version !== 1 || typeof archive.exported_at_utc !== 'string' ||
            !Number.isFinite(Date.parse(archive.exported_at_utc)) ||
            new Date(archive.exported_at_utc).toISOString() !== archive.exported_at_utc ||
            !Array.isArray(archive.entries) || !archive.entries.length || !validHistory(archive.entries)) return null;
        return archive;
      } catch {
        return null;
      }
    }

    function historyArchivePreviewCurrent() {
      return Boolean(archivePreviewData && archivePreviewData.valid && archivePreviewData.changed &&
        archivePreviewData.snapshot === snapshot && archivePreviewData.text === String(archiveInput.value || '').trim() &&
        archivePreviewData.conflict === archiveConflict.value &&
        archivePreviewData.choiceSignature === historyArchiveConflictChoiceSignature());
    }

    function historyArchiveDiffPreviewCurrent() {
      return Boolean(archivePreviewData && archivePreviewData.valid && archivePreviewData.snapshot === snapshot &&
        archivePreviewData.text === String(archiveInput.value || '').trim() && archivePreviewData.conflict === archiveConflict.value &&
        archivePreviewData.choiceSignature === historyArchiveConflictChoiceSignature());
    }

    function historyArchiveConflictChoiceSignature() {
      return JSON.stringify([...archiveConflictChoices.entries()].sort(([left], [right]) => left.localeCompare(right)));
    }

    function historyArchiveDiffCsv(report) {
      const columns = ['archive_decision', 'history_name', 'change_index', 'change'];
      const rows = report.decisions.flatMap(decision => decision.changes.map((change, index) =>
        [decision.action, decision.name, index + 1, change].map(csvCell).join(',')));
      return `\ufeff${columns.join(',')}\r\n${rows.join('\r\n')}\r\n`;
    }

    function historyArchiveDiff(before, after) {
      const changes = [];
      const addField = (label, oldValue, newValue) => {
        if (oldValue !== newValue) changes.push(`${label}：${oldValue ?? '未知'} → ${newValue ?? '未知'}`);
      };
      addField('历史名称', before.name, after.name);
      addField('模板', REPORT_TEMPLATES.get(before.template)?.label || before.template,
        REPORT_TEMPLATES.get(after.template)?.label || after.template);
      addField('保存时间', before.saved_at_utc, after.saved_at_utc);
      addField('观察时间', before.current.observed_at_utc, after.current.observed_at_utc);
      addField('未包含组数', before.omitted_groups, after.omitted_groups);
      const previous = new Map(before.groups.map(group => [`${group.group_type}:${group.group}`, group]));
      const incoming = new Map(after.groups.map(group => [`${group.group_type}:${group.group}`, group]));
      for (const groupKey of new Set([...previous.keys(), ...incoming.keys()])) {
        const left = previous.get(groupKey);
        const right = incoming.get(groupKey);
        const label = group => `${group.group} · ${group.group_type}`;
        if (!left) {
          changes.push(`新增组：${label(right)}（${archiveGroupSummary(right)}）`);
          continue;
        }
        if (!right) {
          changes.push(`移除组：${label(left)}（${archiveGroupSummary(left)}）`);
          continue;
        }
        if (archiveGroupSummary(left) !== archiveGroupSummary(right)) {
          changes.push(`${label(right)}：${archiveGroupSummary(left)} → ${archiveGroupSummary(right)}`);
        }
      }
      return changes.length ? changes : ['归档与本机同名历史没有可见字段或分组变化。'];
    }

    function archiveGroupSummary(group) {
      const value = group.current;
      if (!value) return group.status;
      if (value.status === '缺测') return '缺测';
      return value.status === '已评估'
        ? `已评估 · 健康率 ${value.health_percent}% · 健康 ${value.healthy_sources}/${value.assessed_sources} · 待评估 ${value.unknown_sources}`
        : `${value.status} · 健康 ${value.healthy_sources}/${value.assessed_sources} · 待评估 ${value.unknown_sources}`;
    }

    function renderHistoryArchivePreview() {
      if (!ready(archivePreviewButton)) return;
      archivePreviewData = null;
      archivePreview.replaceChildren();
      archiveDiffExportReview.checked = false;
      archiveDiffExportStatus.textContent = '';
      if (!historyUnchanged()) {
        archiveStatus.textContent = '本机历史变化或无法读取；未生成归档预览。';
        refresh();
        return;
      }
      const text = String(archiveInput.value || '').trim();
      if (text.length > REPORT_COMPARISON_HISTORY_ARCHIVE_SIZE || utf8ByteLength(text) > REPORT_COMPARISON_HISTORY_ARCHIVE_SIZE) {
        archiveStatus.textContent = `归档超过 ${REPORT_COMPARISON_HISTORY_ARCHIVE_SIZE / 1024} KiB UTF-8 上限；本机历史未更改。`;
        refresh();
        return;
      }
      const archive = parseHistoryArchive(text);
      if (!archive) {
        archiveStatus.textContent = '归档 JSON 版本、字段、时间戳、条目或健康数校验失败；本机历史未更改。';
        refresh();
        return;
      }
      if (!['keep', 'replace'].includes(archiveConflict.value)) {
        archiveStatus.textContent = '同名处理选项无效；本机历史未更改。';
        refresh();
        return;
      }
      const next = [...entries];
      const decisions = [];
      let added = 0;
      let replaced = 0;
      let kept = 0;
      for (const incoming of archive.entries) {
        const index = next.findIndex(entry => entry.name.toLocaleLowerCase() === incoming.name.toLocaleLowerCase());
        if (index < 0) {
          next.push(incoming);
          added++;
          decisions.push({ name: incoming.name, action: '新增', incoming });
        } else {
          const choiceKey = incoming.name.toLocaleLowerCase();
          const choice = archiveConflictChoices.get(choiceKey) || archiveConflict.value;
          const previous = next[index];
          if (choice === 'replace') {
            next[index] = incoming;
            replaced++;
            decisions.push({ name: incoming.name, action: '替换本机同名项', before: previous, incoming, choice });
          } else {
            kept++;
            decisions.push({ name: incoming.name, action: '保留本机同名项', before: previous, incoming, choice: 'keep' });
          }
        }
      }
      const serialized = JSON.stringify({ schema: REPORT_COMPARISON_HISTORY_SCHEMA, entries: next });
      const fits = validHistory(next) && serialized.length <= REPORT_COMPARISON_HISTORY_SIZE;
      const changed = JSON.stringify(next) !== JSON.stringify(entries);
      const heading = create('strong');
      heading.textContent = `归档 ${archive.entries.length} 份 · 新增 ${added} · 替换 ${replaced} · 保留本机 ${kept} · 导入后 ${next.length}/${REPORT_COMPARISON_HISTORY_LIMIT} 份${fits ? '' : ' · 超出数量或存储容量'}`;
      const list = create('ul');
      for (const decision of decisions) {
        const item = create('li');
        const heading = create('strong');
        heading.textContent = `${decision.name}：${decision.action}`;
        item.appendChild(heading);
        if (decision.before && decision.incoming) {
          const choiceLabel = create('label');
          choiceLabel.textContent = `“${decision.name}”的合并取舍`;
          const choice = create('select');
          choice.className = 'input';
          choice.dataset.sourceCardRead = 'comparison-history-archive-conflict-choice';
          choice.setAttribute('aria-label', `归档历史“${decision.name}”的合并取舍`);
          for (const [value, text] of [['keep', '保留本机版本'], ['replace', '采用归档版本']]) {
            const option = create('option');
            option.value = value;
            option.textContent = text;
            choice.appendChild(option);
          }
          choice.value = decision.choice;
          choice.addEventListener('change', () => {
            if (!ready(choice) || !['keep', 'replace'].includes(choice.value)) return;
            archiveConflictChoices.set(decision.name.toLocaleLowerCase(), choice.value);
            renderHistoryArchivePreview();
          });
          choiceLabel.appendChild(choice);
          item.appendChild(choiceLabel);
          const details = create('details');
          const summary = create('summary');
          summary.textContent = decision.choice === 'replace'
            ? `替换差异 · ${historyArchiveDiff(decision.before, decision.incoming).length} 项`
            : '保留本机 · 归档候选差异';
          const differences = create('ul');
          for (const change of historyArchiveDiff(decision.before, decision.incoming)) {
            const detail = create('li');
            detail.textContent = change;
            differences.appendChild(detail);
          }
          details.append(summary, differences);
          item.appendChild(details);
        }
        list.appendChild(item);
      }
      archivePreview.append(heading, list);
      archivePreviewData = { archive, text, snapshot, conflict: archiveConflict.value,
        choiceSignature: historyArchiveConflictChoiceSignature(), next,
        decisions, added, replaced, kept, fits, valid: fits, changed };
      archiveStatus.textContent = !fits
        ? `导入结果超过 ${REPORT_COMPARISON_HISTORY_LIMIT} 份或 ${REPORT_COMPARISON_HISTORY_SIZE / 1024} KiB；调整同名取舍后重新预览。`
        : !changed ? '所选同名取舍不会改变本机历史；选择替换同名项或换一份归档。'
          : `请核对 ${decisions.length} 项归档取舍后确认；预览基于当前本机快照，尚未写入。`;
      refresh();
      archivePreview.focus();
    }

    function exportHistoryArchiveDiff(format, button) {
      if (!ready(button) || !archiveDiffExportReview.checked || !historyArchiveDiffPreviewCurrent()) {
        archiveDiffExportStatus.textContent = '请重新验证当前归档预览并确认敏感字段；未导出差异。';
        refresh();
        return;
      }
      if (!historyUnchanged()) {
        archiveDiffExportStatus.textContent = '本机历史已变化；旧差异预览作废，请重新验证。';
        refresh();
        return;
      }
      const preview = archivePreviewData;
      const decisions = preview.decisions.map(decision => ({
        name: decision.name,
        action: decision.action,
        changes: decision.before
          ? historyArchiveDiff(decision.before, decision.incoming)
          : ['归档新增项；本机没有同名历史可比较。'],
      }));
      const report = { schema: REPORT_COMPARISON_HISTORY_DIFF_SCHEMA, version: 1,
        exported_at_utc: new Date().toISOString(), conflict_policy: preview.conflict,
        counts: { added: preview.added, replaced: preview.replaced, kept: preview.kept }, decisions };
      try {
        const started = downloadExport(format, report, 'subhub-group-health-comparison-history-diff', historyArchiveDiffCsv);
        archiveDiffExportStatus.textContent = started
          ? `已发起差异 ${format.toUpperCase()} 下载（${decisions.length} 项）；文件可能包含历史名称、组名和健康汇总。`
          : '当前浏览器不支持差异文件下载；本机历史未更改。';
      } catch {
        archiveDiffExportStatus.textContent = '差异导出失败；本机历史未更改，请检查浏览器下载权限后重试。';
      }
    }

    function exportHistoryArchive(button) {
      if (!ready(button) || !archiveExportReview.checked || !historyUnchanged()) {
        archiveStatus.textContent = '请先核对敏感内容并确保本机历史未变化；未导出归档。';
        return;
      }
      if (!entries.length) return;
      const archive = { schema: REPORT_COMPARISON_HISTORY_ARCHIVE_SCHEMA, version: 1,
        exported_at_utc: new Date().toISOString(), entries };
      if (utf8ByteLength(JSON.stringify(archive, null, 2)) > REPORT_COMPARISON_HISTORY_ARCHIVE_SIZE) {
        archiveStatus.textContent = `归档超过 ${REPORT_COMPARISON_HISTORY_ARCHIVE_SIZE / 1024} KiB UTF-8 上限；本机历史未更改，也未发起下载。`;
        return;
      }
      try {
        const started = downloadExport('json', archive, 'subhub-group-health-comparison-history-archive');
        archiveStatus.textContent = started
          ? `已发起完整历史归档下载（${entries.length} 份）；请妥善保管含组名和历史名称的文件。`
          : '当前浏览器不支持完整历史归档下载。';
      } catch {
        archiveStatus.textContent = '完整历史归档下载失败；本机数据未更改，请检查浏览器下载权限。';
      }
    }

    async function readHistoryArchiveFile() {
      if (!ready(archiveFile)) return;
      const file = archiveFile.files?.[0];
      archiveFile.value = '';
      archivePreviewData = null;
      archiveConflictChoices.clear();
      archivePreview.replaceChildren();
      archiveDiffExportReview.checked = false;
      archiveDiffExportStatus.textContent = '';
      if (!file) return;
      if (Number.isFinite(file.size) && file.size > REPORT_COMPARISON_HISTORY_ARCHIVE_SIZE) {
        archiveStatus.textContent = `归档文件超过 ${REPORT_COMPARISON_HISTORY_ARCHIVE_SIZE / 1024} KiB；未读取。`;
        refresh();
        return;
      }
      try {
        if (typeof file.text !== 'function') throw new Error();
        const text = await file.text();
        if (text.length > REPORT_COMPARISON_HISTORY_ARCHIVE_SIZE ||
            utf8ByteLength(text) > REPORT_COMPARISON_HISTORY_ARCHIVE_SIZE) throw new Error();
        archiveInput.value = text;
        archiveStatus.textContent = '文件已载入编辑区；请验证并预览后再确认导入。';
      } catch {
        archiveStatus.textContent = '无法读取归档文件或文件超出大小上限；本机历史未更改。';
      }
      refresh();
      archiveInput.focus();
    }

    function healthPeriodTotals(timed, groupKey, start, end) {
      const samples = timed.filter(entry => {
        const observed = Date.parse(entry.current.observed_at_utc);
        return observed >= start && observed < end;
      });
      const totals = { snapshots: samples.length, reported_snapshots: 0, evaluated_snapshots: 0,
        pending_snapshots: 0, healthy_sources: 0, assessed_sources: 0, unknown_sources: 0 };
      const add = (field, value) => {
        if (totals[field] === null) return;
        const sum = totals[field] + value;
        totals[field] = Number.isSafeInteger(sum) && sum >= 0 ? sum : null;
      };
      for (const entry of samples) {
        const group = entry.groups.find(item => `${item.group_type}:${item.group}` === groupKey);
        const value = group?.current;
        if (!value || !['已评估', '待评估'].includes(value.status)) continue;
        totals.reported_snapshots++;
        if (value.status === '已评估') totals.evaluated_snapshots++;
        else totals.pending_snapshots++;
        add('healthy_sources', value.healthy_sources || 0);
        add('assessed_sources', value.assessed_sources || 0);
        add('unknown_sources', value.unknown_sources || 0);
      }
      const denominator = Number.isSafeInteger(totals.assessed_sources + totals.unknown_sources)
        ? totals.assessed_sources + totals.unknown_sources : null;
      totals.health_percent = totals.assessed_sources > 0 && totals.healthy_sources !== null && totals.assessed_sources !== null
        ? Math.round(totals.healthy_sources / totals.assessed_sources * 100) : null;
      totals.coverage_percent = denominator > 0 && totals.assessed_sources !== null
        ? Math.round(totals.assessed_sources / denominator * 100) : null;
      totals.unreported_snapshots = totals.snapshots - totals.reported_snapshots;
      return totals;
    }

    function healthPeriodComparison(timed) {
      const days = Number(healthPeriodWindow.value);
      if (!timed.length || !['7', '30'].includes(healthPeriodWindow.value) || !healthGroup.value) return null;
      const anchor = Math.floor(Math.max(...timed.map(entry => Date.parse(entry.current.observed_at_utc))) / DAY) * DAY;
      const currentStart = anchor - (days - 1) * DAY;
      const nextDay = anchor + DAY;
      const previousStart = currentStart - days * DAY;
      return {
        days,
        current: { from_utc: new Date(currentStart).toISOString().slice(0, 10),
          to_utc: new Date(anchor).toISOString().slice(0, 10), ...healthPeriodTotals(timed, healthGroup.value, currentStart, nextDay) },
        previous: { from_utc: new Date(previousStart).toISOString().slice(0, 10),
          to_utc: new Date(currentStart - DAY).toISOString().slice(0, 10), ...healthPeriodTotals(timed, healthGroup.value, previousStart, currentStart) },
      };
    }

    function renderHealthPeriod(timed) {
      const report = healthPeriodComparison(timed);
      healthPeriodRows.replaceChildren();
      if (!report) {
        healthPeriodSummary.textContent = '至少需要一份带有效 UTC 观察时间的快照和一个分组，才能比较相邻周期。';
        return;
      }
      const healthDelta = report.current.health_percent === null || report.previous.health_percent === null
        ? '至少一侧没有已评估来源，不计算健康率差值'
        : `健康率 ${report.current.health_percent - report.previous.health_percent > 0 ? '+' : ''}${report.current.health_percent - report.previous.health_percent} 个百分点`;
      const coverageDelta = report.current.coverage_percent === null || report.previous.coverage_percent === null
        ? '覆盖率至少一侧不可计算'
        : `覆盖率 ${report.current.coverage_percent - report.previous.coverage_percent > 0 ? '+' : ''}${report.current.coverage_percent - report.previous.coverage_percent} 个百分点`;
      const sideLabel = side => `${side.from_utc} 至 ${side.to_utc} UTC · ${side.snapshots} 份时间样本 · ${side.reported_snapshots} 份有评估数据 · ${side.unreported_snapshots} 份该组缺测/未包含`;
      healthPeriodSummary.textContent = `前后各 ${report.days} 个 UTC 日。前一周期 ${sideLabel(report.previous)}；当前周期 ${sideLabel(report.current)}。${healthDelta}；${coverageDelta}。缺测与未包含组不会按零值计入。`;
      const value = (previous, current, suffix = '') => previous === null || current === null
        ? `${previous === null ? '不可计算' : `${previous}${suffix}`} → ${current === null ? '不可计算' : `${current}${suffix}`}`
        : `${previous}${suffix} → ${current}${suffix}（${current - previous > 0 ? '+' : ''}${current - previous}${suffix}）`;
      const rows = [
        ['加权健康率', value(report.previous.health_percent, report.current.health_percent, '%')],
        ['评估覆盖率', value(report.previous.coverage_percent, report.current.coverage_percent, '%')],
        ['健康 / 已评估来源', `${report.previous.healthy_sources ?? '超出安全范围'} / ${report.previous.assessed_sources ?? '超出安全范围'} → ${report.current.healthy_sources ?? '超出安全范围'} / ${report.current.assessed_sources ?? '超出安全范围'}`],
        ['已评估快照', `${report.previous.evaluated_snapshots} → ${report.current.evaluated_snapshots}（共 ${report.previous.pending_snapshots + report.current.pending_snapshots} 份待评估快照不作健康率样本）`],
      ];
      for (const [label, text] of rows) {
        const term = create('dt');
        term.textContent = label;
        const detail = create('dd');
        detail.textContent = text;
        healthPeriodRows.append(term, detail);
      }
    }

    function templateTrendData() {
      const days = Number(templateTrendWindow.value);
      const filter = templateTrendFilter.value;
      if (!entries.length || ![7, 30].includes(days) || filter !== 'all' && !REPORT_TEMPLATES.has(filter)) return null;
      const end = Math.floor(Math.max(...entries.map(entry => Date.parse(entry.saved_at_utc))) / DAY) * DAY;
      const start = end - (days - 1) * DAY;
      const currentEnd = end + DAY;
      const previousStart = start - days * DAY;
      const rows = Array.from({ length: days }, (_, index) => ({
        date_utc: new Date(start + index * DAY).toISOString().slice(0, 10), full: 0, summary: 0, risk: 0, changes: 0, total: 0,
      }));
      const dates = new Map(rows.map(row => [row.date_utc, row]));
      let outside = 0;
      const matchingEntries = [];
      for (const entry of entries) {
        if (filter !== 'all' && entry.template !== filter) continue;
        matchingEntries.push(entry);
        const row = dates.get(entry.saved_at_utc.slice(0, 10));
        if (!row) { outside++; continue; }
        row[entry.template]++;
        row.total++;
      }
      for (const [index, row] of rows.entries()) {
        const rollingRows = rows.slice(Math.max(0, index - 6), index + 1);
        row.rolling_window_days = rollingRows.length;
        row.rolling_7_day_average = Math.round(rollingRows.reduce((sum, item) => sum + item.total, 0) /
          rollingRows.length * 100) / 100;
      }
      const templateCounts = sourceRows => Object.fromEntries([...REPORT_TEMPLATES.keys()].map(template =>
        [template, sourceRows.filter(entry => entry.template === template).length]));
      const periodSummary = (from, until) => {
        const periodEntries = matchingEntries.filter(entry => {
          const time = Date.parse(entry.saved_at_utc);
          return time >= from && time < until;
        });
        const retainedDates = new Set(periodEntries.map(entry => entry.saved_at_utc.slice(0, 10)));
        const counts = templateCounts(periodEntries);
        const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
        const templateShares = Object.fromEntries([...REPORT_TEMPLATES.keys()].map(template => [template,
          total ? Math.round(counts[template] / total * 10000) / 100 : null]));
        return { from_date_utc: new Date(from).toISOString().slice(0, 10),
          to_date_utc: new Date(until - DAY).toISOString().slice(0, 10),
          retained_snapshots: periodEntries.length, retained_dates: retainedDates.size,
          dates_without_retained_snapshots: days - retainedDates.size, template_counts: counts,
          template_share_percentages: templateShares, total };
      };
      const previousPeriod = periodSummary(previousStart, start);
      const currentPeriod = periodSummary(start, currentEnd);
      const deltaCounts = Object.fromEntries([...REPORT_TEMPLATES.keys()].map(template =>
        [template, currentPeriod.template_counts[template] - previousPeriod.template_counts[template]]));
      const percentChanges = Object.fromEntries([...REPORT_TEMPLATES.keys()].map(template => [template,
        previousPeriod.template_counts[template] > 0
          ? Math.round((currentPeriod.template_counts[template] - previousPeriod.template_counts[template]) /
            previousPeriod.template_counts[template] * 10000) / 100 : null]));
      const comparisonDelta = currentPeriod.total - previousPeriod.total;
      const comparisonPercent = previousPeriod.total > 0
        ? Math.round(comparisonDelta / previousPeriod.total * 10000) / 100 : null;
      const templateShareChanges = Object.fromEntries([...REPORT_TEMPLATES.keys()].map(template => {
        const previous = previousPeriod.template_share_percentages[template];
        const current = currentPeriod.template_share_percentages[template];
        return [template, previous === null || current === null ? null :
          Math.round((current - previous) * 100) / 100];
      }));
      const averageDaily = Math.round(rows.reduce((sum, row) => sum + row.total, 0) / rows.length * 100) / 100;
      const maximumDaily = Math.max(...rows.map(row => row.total));
      const peakDates = rows.filter(row => row.total === maximumDaily).map(row => row.date_utc);
      const meanIndex = (rows.length - 1) / 2;
      const meanCount = rows.reduce((sum, row) => sum + row.total, 0) / rows.length;
      const slopeDenominator = rows.reduce((sum, _row, index) => sum + (index - meanIndex) ** 2, 0);
      const slope = slopeDenominator ? rows.reduce((sum, row, index) =>
        sum + (index - meanIndex) * (row.total - meanCount), 0) / slopeDenominator : null;
      const latestRolling = rows.at(-1);
      const seriesSummary = { calendar_days: rows.length, included_snapshots: rows.reduce((sum, row) => sum + row.total, 0),
        average_per_calendar_day: averageDaily, peak_per_calendar_day: maximumDaily, peak_dates_utc: peakDates,
        latest_rolling_7_day_average: latestRolling.rolling_7_day_average,
        latest_rolling_window_days: latestRolling.rolling_window_days,
        linear_slope_snapshots_per_day: slope === null ? null : Math.round(slope * 10000) / 10000,
        direction: slope === null ? 'insufficient' : slope > 0.01 ? 'increasing' : slope < -0.01 ? 'decreasing' : 'stable' };
      return { schema: 'subhub.report-template-retention-trend.v4', version: 4, window_days: days, template: filter,
        start_date_utc: rows[0].date_utc, end_date_utc: rows.at(-1).date_utc,
        retained_snapshots: entries.length, included_snapshots: rows.reduce((sum, row) => sum + row.total, 0),
        series_summary: seriesSummary,
        matching_outside_window: outside, period_comparison: { window_days: days,
          definition: '相邻 UTC 日窗内当前仍留存的本机快照数量对照；缺少留存日期不代表零次分享或没有使用',
          previous: previousPeriod, current: currentPeriod,
          changes: { total: comparisonDelta, percentage: comparisonPercent, template_counts: deltaCounts,
            template_percentage_changes: percentChanges,
            template_share_percentage_point_changes: templateShareChanges } }, rows };
    }

    function renderTemplateTrend() {
      const data = templateTrendData();
      const locked = snapshot === undefined || !key || !current();
      templateTrendWindow.disabled = templateTrendFilter.disabled = locked || !entries.length;
      for (const button of templateTrendExports.values()) button.disabled = locked || !data?.included_snapshots;
      templateTrendRows.replaceChildren();
      if (!data) {
        templateTrendStatus.textContent = locked ? '本机历史不可用，无法计算模板趋势。' : '保存对比历史后可查看模板留存趋势。';
        return;
      }
      const maximum = Math.max(1, ...data.rows.map(row => row.total));
      templateTrendRows.replaceChildren(...data.rows.map(row => {
        const item = create('div');
        item.setAttribute('role', 'listitem');
        const heading = create('strong');
        heading.textContent = `${row.date_utc} UTC · ${row.total} 份`;
        const counts = create('span');
        counts.textContent = [...REPORT_TEMPLATES].filter(([value]) => data.template === 'all' || data.template === value)
          .map(([value, definition]) => `${definition.label} ${row[value]}`).join(' · ') +
          ` · ${row.rolling_window_days} 日窗口均值 ${row.rolling_7_day_average}`;
        const bar = create('div');
        bar.className = 'source-card-template-trend-bar';
        bar.setAttribute('aria-hidden', 'true');
        for (const [index, value] of [...REPORT_TEMPLATES.keys()].entries()) {
          const segment = create('span');
          segment.className = `source-card-template-segment-${index}`;
          segment.style.width = `${row[value] * 100 / maximum}%`;
          bar.appendChild(segment);
        }
        item.append(heading, counts, bar);
        return item;
      }));
      const label = data.template === 'all' ? '全部模板' : REPORT_TEMPLATES.get(data.template).label;
      const comparison = data.period_comparison;
      const change = comparison.changes.percentage === null ? '百分比不可计算（前期基线为 0）'
        : `变化 ${comparison.changes.total > 0 ? '+' : ''}${comparison.changes.total} 份（${comparison.changes.percentage > 0 ? '+' : ''}${comparison.changes.percentage}%）`;
      const shareLabel = period => [...REPORT_TEMPLATES].map(([kind, definition]) =>
        `${definition.label} ${period.template_share_percentages[kind] === null ? '不可计算' : `${period.template_share_percentages[kind]}%`}`).join(' · ');
      const shareChangeLabel = Object.entries(comparison.changes.template_share_percentage_point_changes).map(([kind, value]) =>
        `${REPORT_TEMPLATES.get(kind).label} ${value === null ? '不可计算' : `${value > 0 ? '+' : ''}${value} 个百分点`}`).join(' · ');
      templateTrendStatus.textContent = `${data.start_date_utc} 至 ${data.end_date_utc} UTC · ${label} · 窗口内 ${data.included_snapshots} 份，窗口外 ${data.matching_outside_window} 份。本机总留存 ${data.retained_snapshots}/${REPORT_COMPARISON_HISTORY_LIMIT} 份；零值表示该日无匹配留存，不代表未使用。` +
        ` ${data.window_days} 日均值 ${data.series_summary.average_per_calendar_day} 份/日，峰值 ${data.series_summary.peak_per_calendar_day} 份（${data.series_summary.peak_dates_utc.join('、')}）；最近 ${data.series_summary.latest_rolling_window_days} 日滚动均值 ${data.series_summary.latest_rolling_7_day_average}，线性变化 ${data.series_summary.linear_slope_snapshots_per_day ?? '不可计算'} 份/日（${data.series_summary.direction}）。` +
        ` 相邻等长周期 ${comparison.previous.from_date_utc} 至 ${comparison.previous.to_date_utc}（留存 ${comparison.previous.retained_snapshots} 份，${comparison.previous.retained_dates}/${data.window_days} 日有留存；模板份额 ${shareLabel(comparison.previous)}）→ ` +
        `${comparison.current.from_date_utc} 至 ${comparison.current.to_date_utc}（留存 ${comparison.current.retained_snapshots} 份，${comparison.current.retained_dates}/${data.window_days} 日有留存；模板份额 ${shareLabel(comparison.current)}），${change}；份额变化 ${shareChangeLabel}。缺失留存日不补零，也不代表无分享活动。`;
    }

    function exportTemplateTrend(format, button) {
      if (!ready(button) || !historyUnchanged()) return;
      const data = templateTrendData();
      if (!data?.included_snapshots) return;
      try {
        const started = downloadExport(format, data, 'subhub-report-template-trend', report => {
          const columns = ['date_utc', 'full', 'summary', 'risk', 'changes', 'total', 'rolling_window_days', 'rolling_7_day_average',
            'previous_from_date_utc', 'previous_to_date_utc', 'previous_retained_snapshots', 'previous_retained_dates',
            'previous_dates_without_retained_snapshots', 'previous_template_counts_json', 'previous_template_share_percentages_json',
            'current_from_date_utc', 'current_to_date_utc', 'current_retained_snapshots', 'current_retained_dates',
            'current_dates_without_retained_snapshots', 'current_template_counts_json', 'current_template_share_percentages_json', 'change_total',
            'change_percentage', 'template_count_changes_json', 'template_percentage_changes_json', 'template_share_percentage_point_changes_json'];
          const comparison = report.period_comparison;
          return `\ufefftemplate,window_days,series_summary_json,${columns.join(',')}\r\n${report.rows.map(row =>
            [report.template, report.window_days,
              JSON.stringify(report.series_summary), ...columns.slice(0, 8).map(column => row[column]),
              comparison.previous.from_date_utc, comparison.previous.to_date_utc,
              comparison.previous.retained_snapshots, comparison.previous.retained_dates,
              comparison.previous.dates_without_retained_snapshots, JSON.stringify(comparison.previous.template_counts),
              JSON.stringify(comparison.previous.template_share_percentages),
              comparison.current.from_date_utc, comparison.current.to_date_utc,
              comparison.current.retained_snapshots, comparison.current.retained_dates,
              comparison.current.dates_without_retained_snapshots, JSON.stringify(comparison.current.template_counts),
              JSON.stringify(comparison.current.template_share_percentages),
              comparison.changes.total, comparison.changes.percentage,
              JSON.stringify(comparison.changes.template_counts), JSON.stringify(comparison.changes.template_percentage_changes),
              JSON.stringify(comparison.changes.template_share_percentage_point_changes),
            ].map(csvCell).join(',')).join('\r\n')}\r\n`;
        });
        templateTrendStatus.textContent = started
          ? `已发起模板留存趋势下载；最近 ${data.series_summary.latest_rolling_window_days} 日滚动均值 ${data.series_summary.latest_rolling_7_day_average} 份，线性变化 ${data.series_summary.linear_slope_snapshots_per_day ?? '不可计算'} 份/日；文件含逐日数量和前后等长 UTC 留存对照，不含名称或健康明细。`
          : '当前浏览器不支持下载。';
      } catch {
        templateTrendStatus.textContent = '模板趋势导出失败，请检查下载权限后重试。';
      }
    }
    templateTrendWindow.addEventListener('change', () => {
      if (!ready(templateTrendWindow)) return;
      renderTemplateTrend();
      renderTrendPresets();
    });
    templateTrendFilter.addEventListener('change', () => {
      if (!ready(templateTrendFilter)) return;
      renderTemplateTrend();
      renderTrendPresets();
    });
    trendPresetName.addEventListener('input', () => {
      pendingTrendPreset = '';
      renderTrendPresets();
    });
    trendPresetPicker.addEventListener('change', () => {
      if (!ready(trendPresetPicker)) return;
      pendingTrendPreset = '';
      pendingTrendEdit = null;
      trendPresetName.value = selectedTrendPreset()?.name || '';
      renderTrendPresets();
    });
    trendPresetRename.addEventListener('click', () => {
      const entry = selectedTrendPreset();
      const newName = safeReportTemplateName(trendPresetName.value);
      if (!ready(trendPresetRename) || !entry || !newName || newName !== trendPresetName.value.trim() ||
          trendPresets.some(item => item !== entry && item.name.toLocaleLowerCase() === newName.toLocaleLowerCase())) return;
      if (writeTrendPresets(trendPresets.map(item => item === entry ? { ...item, name: newName } : item),
        `已重命名为“${newName}”；预设条件和健康历史未更改。`)) {
        trendPresetPicker.value = newName;
        renderTrendPresets(trendPresetStatus.textContent);
        trendPresetPicker.focus();
      }
    });
    trendPresetDuplicate.addEventListener('click', () => {
      const entry = selectedTrendPreset();
      const nameValue = safeReportTemplateName(trendPresetName.value);
      if (!ready(trendPresetDuplicate) || !entry || !nameValue || nameValue !== trendPresetName.value.trim() ||
          nameValue === entry.name || trendPresets.length >= REPORT_HISTORY_TREND_PRESET_LIMIT ||
          trendPresets.some(item => item.name.toLocaleLowerCase() === nameValue.toLocaleLowerCase()) || !historyUnchanged()) return;
      const duplicate = { ...entry, name: nameValue };
      if (writeTrendPresets([duplicate, ...trendPresets], `已复制“${entry.name}”为“${nameValue}”；原预设与当前趋势条件未更改。`)) {
        trendPresetPicker.value = nameValue;
        renderTrendPresets(trendPresetStatus.textContent);
        trendPresetPicker.focus();
      }
    });
    trendPresetCompare.addEventListener('click', () => {
      const entry = selectedTrendPreset();
      const currentConditions = entry && captureTrendPreset(entry.name);
      if (!ready(trendPresetCompare) || !entry || !currentConditions || !historyUnchanged()) return;
      try {
        if (globalThis.localStorage.getItem(trendPresetKey) !== trendPresetSnapshot) {
          readTrendPresets('检测到其他标签页更改趋势预设；已载入最新内容，请重新比较。');
          return;
        }
      } catch {
        readTrendPresets('无法确认本机趋势预设版本；未比较过期条件。');
        return;
      }
      const labels = { group: '趋势分组', metric: '趋势指标', window: '历史窗口', period: '对照周期',
        templateWindow: '模板趋势窗口', template: '模板条件' };
      const display = (field, value) => field === 'metric' ? value === 'coverage' ? '来源评估覆盖率' : '健康率'
        : field === 'window' ? value === '0' ? '全部留存历史' : `${value} 日`
          : ['period', 'templateWindow'].includes(field) ? `${value} 日`
            : field === 'template' ? REPORT_TEMPLATES.get(value)?.label || '全部模板' : value;
      trendPresetComparison = { name: entry.name, snapshot: trendPresetSnapshot, current: currentConditions };
      const changed = Object.keys(labels).filter(field => entry[field] !== currentConditions[field]);
      const heading = create('strong');
      heading.textContent = `“${entry.name}”与当前趋势条件：${changed.length ? `${changed.length} 项不同` : '完全一致'}；仅供比较，不会应用或覆盖。`;
      const rows = Object.entries(labels).map(([field, label]) => {
        const row = create('p');
        const same = entry[field] === currentConditions[field];
        row.dataset.sourceCardRead = 'template-trend-preset-compare-row';
        row.textContent = `${label}：已存“${display(field, entry[field])}” · 当前“${display(field, currentConditions[field])}” · ${same ? '相同' : '不同'}`;
        return row;
      });
      trendPresetComparePreview.replaceChildren(heading, ...rows);
      trendPresetComparePreview.focus();
      renderTrendPresets(`${heading.textContent}`);
    });
    trendPresetUpdate.addEventListener('click', () => {
      const entry = selectedTrendPreset();
      const next = entry && captureTrendPreset(entry.name);
      if (!ready(trendPresetUpdate) || !entry || !next) return;
      pendingTrendPreset = '';
      pendingTrendEdit = { name: entry.name, snapshot: trendPresetSnapshot, next };
      const labels = { group: '趋势分组', metric: '趋势指标', window: '历史窗口', period: '对照周期',
        templateWindow: '模板趋势窗口', template: '模板条件' };
      trendPresetEditPreview.replaceChildren(...Object.entries(labels).map(([field, label]) => {
        const row = create('p');
        row.textContent = `${label}：${entry[field]} → ${next[field]}${entry[field] === next[field] ? '（不变）' : '（将更改）'}`;
        return row;
      }));
      renderTrendPresets(`请核对“${entry.name}”的新旧条件；确认前不写入，按 Esc 可取消。`);
      trendPresetConfirmUpdate.focus();
    });
    trendPresetConfirmUpdate.addEventListener('click', () => {
      const entry = selectedTrendPreset();
      const preview = pendingTrendEdit;
      if (!ready(trendPresetConfirmUpdate) || !preview || !entry) return;
      if (preview.name !== entry.name || preview.snapshot !== trendPresetSnapshot ||
          !sameTrendPreset(preview.next, captureTrendPreset(entry.name))) {
        pendingTrendEdit = null;
        renderTrendPresets('当前趋势条件已变化；更新已取消，请重新预览。');
        return;
      }
      if (writeTrendPresets(trendPresets.map(item => item === entry ? preview.next : item),
        `已更新“${entry.name}”趋势条件；健康历史未更改。`)) trendPresetUpdate.focus();
    });
    trendPresetCancelUpdate.addEventListener('click', () => {
      if (!ready(trendPresetCancelUpdate)) return;
      pendingTrendEdit = null;
      renderTrendPresets('已取消更新；趋势预设未更改。');
      trendPresetUpdate.focus();
    });
    trendPresetExportScope.addEventListener('change', () => {
      if (ready(trendPresetExportScope)) renderTrendPresets('已更改预设导出范围；下载不包含健康历史。');
    });
    trendPresetSave.addEventListener('click', () => {
      const entry = captureTrendPreset(trendPresetName.value);
      if (!ready(trendPresetSave) || !entry || !historyUnchanged()) return;
      if (trendPresets.some(item => item.name.toLocaleLowerCase() === entry.name.toLocaleLowerCase())) {
        trendPresetStatus.textContent = '趋势预设名称已存在；请改名后再保存，避免覆盖旧条件。';
        return;
      }
      if (writeTrendPresets([entry, ...trendPresets], `已保存“${entry.name}”趋势预设；筛选值只保存在本机。`)) {
        trendPresetPicker.value = entry.name;
        renderTrendPresets(trendPresetStatus.textContent);
      }
    });
    trendPresetApply.addEventListener('click', () => {
      const entry = selectedTrendPreset();
      if (!ready(trendPresetApply) || !entry || !historyUnchanged()) return;
      healthGroup.value = entry.group;
      healthWindow.value = entry.window;
      healthSampleLimit.value = 'all';
      healthPeriodWindow.value = entry.period;
      healthMetric.value = entry.metric || 'health';
      templateTrendWindow.value = entry.templateWindow;
      templateTrendFilter.value = entry.template;
      const hasGroup = [...healthGroup.children].some(option => option.value === entry.group);
      if (!hasGroup) healthGroup.value = '';
      render();
      trendPresetStatus.textContent = hasGroup
        ? `已应用“${entry.name}”趋势预设。`
        : `已应用“${entry.name}”趋势预设，但原分组已不在留存历史中；已回退到可用分组。`;
    });
    trendPresetDelete.addEventListener('click', () => {
      const entry = selectedTrendPreset();
      if (!ready(trendPresetDelete) || !entry) return;
      if (pendingTrendPreset !== entry.name) {
        pendingTrendPreset = entry.name;
        renderTrendPresets(`再次确认删除“${entry.name}”；按 Esc 可取消。`);
        trendPresetDelete.focus();
        return;
      }
      if (writeTrendPresets(trendPresets.filter(item => item !== entry), `已删除“${entry.name}”趋势预设；健康历史未改变。`)) {
        trendPresetPicker.value = '';
        trendPresetName.value = '';
        renderTrendPresets(trendPresetStatus.textContent);
      }
    });
    trendPresetRefresh.addEventListener('click', () => {
      if (!ready(trendPresetRefresh)) return;
      readTrendPresets('已重新读取本机趋势预设。');
    });
    trendPresetCompareSelect.addEventListener('click', () => {
      if (!ready(trendPresetCompareSelect)) return;
      trendPresetCompareSelection.clear();
      for (const entry of trendPresets.slice(0, 4)) trendPresetCompareSelection.add(entry.name);
      trendPresetCompareData = null;
      renderTrendPresets('已选择前四份趋势预设；原趋势筛选未改变。');
      trendPresetCompareRun.focus();
    });
    trendPresetCompareClear.addEventListener('click', () => {
      if (!ready(trendPresetCompareClear)) return;
      trendPresetCompareSelection.clear();
      trendPresetCompareData = null;
      renderTrendPresets('已清除并列复盘选择；原趋势筛选未改变。');
      trendPresetCompareClear.focus();
    });
    trendPresetCompareRun.addEventListener('click', () => {
      if (!ready(trendPresetCompareRun) || trendPresetCompareSelection.size < 2 ||
          trendPresetCompareSelection.size > 4 || !historyUnchanged()) return;
      if (!healthTrendFilters()) {
        trendPresetCompareData = null;
        renderTrendPresets();
        trendPresetCompareStatus.textContent = '趋势分析筛选无效；请修正状态、百分比与 UTC 日期后再生成并列复盘。';
        return;
      }
      try {
        if (trendPresetSnapshot === undefined || globalThis.localStorage.getItem(trendPresetKey) !== trendPresetSnapshot) {
          readTrendPresets('其他标签页已更改趋势预设；请重新读取并选择。');
          return;
        }
      } catch {
        renderTrendPresets('无法核对趋势预设版本；没有生成旧复盘。');
        return;
      }
      const controls = [healthGroup, healthWindow, healthPeriodWindow, healthMetric,
        templateTrendWindow, templateTrendFilter, healthSampleLimit];
      const original = controls.map(control => control.value);
      const timed = entries.filter(entry => entry.current.observed_at_utc !== null)
        .sort((left, right) => Date.parse(left.current.observed_at_utc) - Date.parse(right.current.observed_at_utc));
      const rows = [];
      try {
        for (const entry of trendPresets.filter(item => trendPresetCompareSelection.has(item.name))) {
          healthGroup.value = entry.group;
          healthWindow.value = entry.window;
          healthPeriodWindow.value = entry.period;
          healthMetric.value = entry.metric || 'health';
          templateTrendWindow.value = entry.templateWindow;
          templateTrendFilter.value = entry.template;
          healthSampleLimit.value = 'all';
          const data = healthTrendData();
          const period = healthPeriodComparison(timed);
          const retention = templateTrendData();
          const templateLabel = REPORT_TEMPLATES.get(entry.template)?.label || '未知模板';
          const periodComparison = period
            ? `按 UTC 观察日：健康 ${period.previous.health_percent ?? '不可计算'}% → ${period.current.health_percent ?? '不可计算'}%；覆盖 ${period.previous.coverage_percent ?? '不可计算'}% → ${period.current.coverage_percent ?? '不可计算'}%（各 ${period.days} 日）`
            : '观察周期不可计算';
          const previousTemplateCount = retention?.period_comparison.previous.template_counts[entry.template];
          const currentTemplateCount = retention?.period_comparison.current.template_counts[entry.template];
          const templateRetention = previousTemplateCount === undefined || currentTemplateCount === undefined
            ? '留存周期不可计算'
            : `按 UTC 保存日 ${templateLabel}：${previousTemplateCount} → ${currentTemplateCount}（${currentTemplateCount - previousTemplateCount > 0 ? '+' : ''}${currentTemplateCount - previousTemplateCount}，各 ${entry.templateWindow} 日）`;
          rows.push(data ? { label: `${entry.name} · ${data.group.name} · ${data.group.type}`,
            metric_key: entry.metric || 'health',
            metric: `${data.metric_label} · ${data.window_days ?? '全部留存'} 日`,
            samples: data.summary.window_sample_count,
            measured: data.summary.metric_samples,
            metric_samples: data.summary.metric_samples,
            direction: data.summary.theil_sen_direction,
            first: data.summary.first_percent,
            last: data.summary.last_percent,
            change: data.summary.change_percentage_points,
            linearSlope: data.summary.slope_percentage_points_per_day,
            slope: data.summary.theil_sen_slope_percentage_points_per_day,
            slopeMad: data.summary.theil_sen_slope_mad_percentage_points_per_day,
            coverage: Object.entries(data.summary.window_status_counts).map(([state, count]) => `${state} ${count}`).join(' · ') || '合法筛选下无样本',
            periodComparison, templateRetention }
            : { label: `${entry.name} · ${entry.group}`, metric_key: entry.metric || 'health',
              metric: entry.metric === 'coverage' ? '来源评估覆盖率' : '健康率',
              samples: '不可计算', measured: '不可计算', metric_samples: 0, direction: 'insufficient',
              first: null, last: null, change: null, linearSlope: null, slope: null, slopeMad: null,
              coverage: '预设分组在留存历史中不可用', periodComparison, templateRetention });
        }
      } finally {
        controls.forEach((control, index) => { control.value = original[index]; });
      }
      trendPresetCompareData = { presetSnapshot: trendPresetSnapshot, historySnapshot: snapshot,
        signature: trendPresetCompareSignature(), rows };
      renderTrendPresets();
      trendPresetCompareRows.focus();
    });
    trendPresetShareSelected.addEventListener('click', () => {
      const entry = selectedTrendPreset();
      if (entry) shareTrendPresets([entry], trendPresetShareSelected);
    });
    trendPresetShareAll.addEventListener('click', () => shareTrendPresets(trendPresets, trendPresetShareAll));
    trendPresetShareCopy.addEventListener('click', async () => {
      if (!ready(trendPresetShareCopy) || !trendPresetShareCode ||
          trendPresetShareOutput.value !== trendPresetShareCode) return;
      try {
        await globalThis.navigator.clipboard.writeText(trendPresetShareCode);
        if (ready(trendPresetShareCopy) && trendPresetShareOutput.value === trendPresetShareCode) {
          trendPresetShareStatus.textContent = '已复制趋势预设分享码；接收方需先预览并确认。';
        }
      } catch {
        trendPresetShareOutput.focus();
        trendPresetShareOutput.select?.();
        trendPresetShareStatus.textContent = '剪贴板不可用，请手动复制已选中的趋势预设分享码。';
      }
    });
    trendPresetShareInput.addEventListener('input', () => {
      clearTrendPresetSharePreview(trendPresetShareInput.value ? '分享码已变化，请重新预览。' : '');
    });
    trendPresetShareMode.addEventListener('change', () => {
      clearTrendPresetSharePreview('同名处理方式已变化，请重新预览。');
    });
    trendPresetSharePreviewButton.addEventListener('click', previewTrendPresetShare);
    trendPresetShareSelectAll.addEventListener('click', () => {
      const preview = trendPresetSharePreviewData;
      if (!ready(trendPresetShareSelectAll) || !preview) return;
      renderTrendPresetSharePreview(preview.incoming, preview.code, preview.incoming.map(item => item.name));
      trendPresetSharePreview.focus();
    });
    trendPresetShareSelectNone.addEventListener('click', () => {
      const preview = trendPresetSharePreviewData;
      if (!ready(trendPresetShareSelectNone) || !preview) return;
      renderTrendPresetSharePreview(preview.incoming, preview.code, []);
      trendPresetSharePreview.focus();
    });
    trendPresetShareApplyButton.addEventListener('click', () => {
      const pendingImport = trendPresetSharePreviewData;
      if (!ready(trendPresetShareApplyButton) || !pendingImport || !pendingImport.valid || !pendingImport.hasChanges) return;
      if (!trendPresetSharePreviewCurrent()) {
        clearTrendPresetSharePreview('趋势预设或分享预览已变化；导入已取消，请重新读取并预览。');
        return;
      }
      if (writeTrendPresets(pendingImport.next,
        `已导入 ${pendingImport.imported} 份趋势预设；本机历史和当前趋势筛选保持不变。`)) {
        trendPresetShareInput.value = '';
        trendPresetShareStatus.textContent = `已导入 ${pendingImport.imported} 份趋势预设；本机历史和当前趋势筛选保持不变。`;
        trendPresetShareInput.focus();
      }
    });

    function syncHealthAnomalySettingsControls() {
      healthAnomalyMinimumSamples.value = String(healthAnomalySettings.minimumSamples);
      healthAnomalyMinimumDeviation.value = String(healthAnomalySettings.minimumDeviation);
      healthAnomalyMadScore.value = String(healthAnomalySettings.modifiedMadScore);
      healthAnomalyIqrMultiplier.value = String(healthAnomalySettings.iqrMultiplier);
    }

    function validHealthAnomalyTemplateEntries(value) {
      return Array.isArray(value) && value.length <= HEALTH_TREND_ANOMALY_TEMPLATES_LIMIT &&
        value.every(item => {
          const name = safeReportTemplateName(item?.name);
          const settings = normalizeHealthAnomalySettings(item?.settings);
          return item && Object.keys(item).sort().join(',') === 'name,settings' && name === item.name && Boolean(name) &&
            !HEALTH_TREND_ANOMALY_BUILTINS.some(builtin => builtin.name.toLocaleLowerCase() === name.toLocaleLowerCase()) &&
            settings && Object.keys(settings).every(field => settings[field] === item.settings[field]);
        }) && new Set(value.map(item => item.name.toLocaleLowerCase())).size === value.length;
    }

    function readHealthAnomalyTemplates(message = '') {
      healthAnomalyTemplateFileReadGeneration++;
      healthAnomalyTemplateEntries = [];
      healthAnomalyTemplateSnapshot = undefined;
      healthAnomalyTemplateWriteBlocked = false;
      healthAnomalyTemplateTransferPreviewData = null;
      pendingHealthAnomalyTemplateDelete = '';
      healthAnomalyTemplateFeedback = message;
      try {
        if (!anomalyTemplatesKey) throw new Error();
        const stored = globalThis.localStorage.getItem(anomalyTemplatesKey);
        if (stored !== null) {
          if (typeof stored !== 'string' || utf8ByteLength(stored) > HEALTH_TREND_ANOMALY_TEMPLATES_SIZE) throw new Error();
          const data = JSON.parse(stored);
          if (!data || Object.keys(data).length !== 2 || data.schema !== HEALTH_TREND_ANOMALY_TEMPLATES_SCHEMA ||
              !validHealthAnomalyTemplateEntries(data.entries)) throw new Error();
          healthAnomalyTemplateEntries = data.entries;
        }
        healthAnomalyTemplateSnapshot = stored;
        if (!message) healthAnomalyTemplateFeedback = healthAnomalyTemplateEntries.length
          ? `已读取 ${healthAnomalyTemplateEntries.length} 个当前账号自定义阈值模板；内置模板始终可用。`
          : '内置模板可直接载入为草稿；自定义模板只保存在当前账号本机。';
      } catch {
        healthAnomalyTemplateSnapshot = undefined;
        healthAnomalyTemplateWriteBlocked = true;
        healthAnomalyTemplateFeedback = message || '阈值模板存档无效或不可读取；为避免覆盖未知内容，写入已禁用。';
      }
      healthAnomalyTemplate.value = 'builtin:balanced';
      readHealthAnomalyTemplateVersions();
    }

    function validHealthAnomalyTemplateVersions(value) {
      return Array.isArray(value) && value.length <= HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_LIMIT &&
        value.every(entry => {
          const name = safeReportTemplateName(entry?.name);
          const settings = normalizeHealthAnomalySettings(entry?.settings);
          return entry && Object.keys(entry).sort().join(',') === 'name,saved_at_utc,settings' &&
            Boolean(name) && name === entry.name &&
            typeof entry.saved_at_utc === 'string' && Number.isFinite(Date.parse(entry.saved_at_utc)) &&
            new Date(entry.saved_at_utc).toISOString() === entry.saved_at_utc && settings &&
            Object.keys(settings).every(field => settings[field] === entry.settings[field]);
        });
    }

    function readHealthAnomalyTemplateVersions(message = '') {
      healthAnomalyTemplateVersionEntries = [];
      healthAnomalyTemplateVersionSnapshot = undefined;
      healthAnomalyTemplateVersionWriteBlocked = false;
      pendingHealthAnomalyTemplateRestore = '';
      healthAnomalyTemplateVersionCompared = false;
      healthAnomalyTemplateVersionFeedback = message;
      try {
        if (!anomalyTemplateVersionsKey) throw new Error();
        const stored = globalThis.localStorage.getItem(anomalyTemplateVersionsKey);
        if (stored !== null) {
          if (typeof stored !== 'string' || utf8ByteLength(stored) > HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_SIZE) throw new Error();
          const data = JSON.parse(stored);
          if (!data || Object.keys(data).length !== 2 || data.schema !== HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_SCHEMA ||
              !validHealthAnomalyTemplateVersions(data.entries)) throw new Error();
          healthAnomalyTemplateVersionEntries = data.entries;
        }
        healthAnomalyTemplateVersionSnapshot = stored;
        if (!message) healthAnomalyTemplateVersionFeedback = healthAnomalyTemplateVersionEntries.length
          ? `已读取 ${healthAnomalyTemplateVersionEntries.length}/${HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_LIMIT} 条本机模板历史；保存旧版本前会核对该存档。`
          : '模板首次新增不会生成旧版本；后续替换或删除时自动留存可恢复版本。';
      } catch {
        healthAnomalyTemplateVersionSnapshot = undefined;
        healthAnomalyTemplateVersionWriteBlocked = true;
        healthAnomalyTemplateVersionFeedback = message || '模板版本存档损坏或不可读取；不会覆盖未知版本数据。';
      }
    }

    function healthAnomalyTemplateVersionsUnchanged() {
      try {
        return healthAnomalyTemplateVersionSnapshot !== undefined &&
          globalThis.localStorage.getItem(anomalyTemplateVersionsKey) === healthAnomalyTemplateVersionSnapshot;
      } catch {
        return false;
      }
    }

    function healthAnomalyTemplateSettingsEqual(left, right) {
      return Boolean(left && right && Object.keys(HEALTH_TREND_ANOMALY_DEFAULTS)
        .every(field => left[field] === right[field]));
    }

    function healthAnomalyTemplateVersionFor(entry, savedAt = new Date().toISOString()) {
      return { name: entry.name, saved_at_utc: savedAt, settings: { ...entry.settings } };
    }

    function saveHealthAnomalyTemplateVersions(entries) {
      const serialized = JSON.stringify({ schema: HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_SCHEMA, entries });
      if (!validHealthAnomalyTemplateVersions(entries) ||
          entries.length > HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_LIMIT ||
          utf8ByteLength(serialized) > HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_SIZE) return false;
      globalThis.localStorage.setItem(anomalyTemplateVersionsKey, serialized);
      healthAnomalyTemplateVersionEntries = entries;
      healthAnomalyTemplateVersionSnapshot = serialized;
      healthAnomalyTemplateVersionFeedback = `${entries.length}/${HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_LIMIT} 条本机模板历史；最近替换或删除的旧值可恢复。`;
      pendingHealthAnomalyTemplateRestore = '';
      healthAnomalyTemplateVersionCompared = false;
      return true;
    }

    function changedHealthAnomalyTemplateVersions(next) {
      const nextByName = new Map(next.map(entry => [entry.name.toLocaleLowerCase(), entry]));
      const timestamp = new Date().toISOString();
      return healthAnomalyTemplateEntries
        .filter(entry => {
          const replacement = nextByName.get(entry.name.toLocaleLowerCase());
          return !replacement || !healthAnomalyTemplateSettingsEqual(entry.settings, replacement.settings);
        })
        .map(entry => healthAnomalyTemplateVersionFor(entry, timestamp));
    }

    function persistHealthAnomalyTemplateHistory(nextTemplates) {
      const previousVersions = healthAnomalyTemplateVersionEntries;
      const additions = changedHealthAnomalyTemplateVersions(nextTemplates).filter(version =>
        !previousVersions.some(item => item.name.toLocaleLowerCase() === version.name.toLocaleLowerCase() &&
          healthAnomalyTemplateSettingsEqual(item.settings, version.settings)));
      if (!additions.length) return 0;
      const nextVersions = [...additions, ...previousVersions].slice(0, HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_LIMIT);
      if (!validHealthAnomalyTemplateVersions(nextVersions) ||
          utf8ByteLength(JSON.stringify({ schema: HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_SCHEMA, entries: nextVersions })) >
            HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_SIZE) {
        healthAnomalyTemplateFeedback = '模板历史达到本机容量限制；原模板未更改。请先清理旧版本后重试。';
        return false;
      }
      try {
        if (!healthAnomalyTemplateVersionsUnchanged()) {
          readHealthAnomalyTemplateVersions('检测到其他标签页更改模板版本；操作已取消，请重新核对。');
          return false;
        }
        saveHealthAnomalyTemplateVersions(nextVersions);
        return additions.length;
      } catch {
        healthAnomalyTemplateVersionWriteBlocked = true;
        healthAnomalyTemplateVersionFeedback = '模板版本未能安全留存；当前模板未更改。';
        return false;
      }
    }

    function selectedHealthAnomalyTemplate() {
      const selected = healthAnomalyTemplate.value;
      const builtin = HEALTH_TREND_ANOMALY_BUILTINS.find(item => item.id === selected);
      if (builtin) return { name: builtin.name, settings: builtin.settings, builtin: true };
      const name = selected.startsWith('custom:') ? selected.slice('custom:'.length) : '';
      const custom = healthAnomalyTemplateEntries.find(item => item.name === name);
      return custom ? { ...custom, builtin: false } : null;
    }

    function renderHealthAnomalyTemplates() {
      const chosen = healthAnomalyTemplate.value || 'builtin:balanced';
      const options = [
        ...HEALTH_TREND_ANOMALY_BUILTINS.map(item => [item.id, `內置 · ${item.name}`]),
        ...healthAnomalyTemplateEntries.map(item => [`custom:${item.name}`, `自定义 · ${item.name}`]),
      ].map(([value, text]) => {
        const option = create('option');
        option.value = value;
        option.textContent = text;
        return option;
      });
      healthAnomalyTemplate.replaceChildren(...options);
      healthAnomalyTemplate.value = options.some(option => option.value === chosen) ? chosen : 'builtin:balanced';
      const selected = selectedHealthAnomalyTemplate();
      const name = safeReportTemplateName(healthAnomalyTemplateName.value);
      const duplicate = HEALTH_TREND_ANOMALY_BUILTINS.some(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase()) ||
        healthAnomalyTemplateEntries.some(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase());
      const locked = !current() || !anomalyTemplatesKey || healthAnomalyTemplateSnapshot === undefined ||
        healthAnomalyTemplateWriteBlocked || healthAnomalyTemplateVersionSnapshot === undefined ||
        healthAnomalyTemplateVersionWriteBlocked;
      const selectedIsCustom = Boolean(selected && !selected.builtin);
      healthAnomalyTemplateName.disabled = locked;
      healthAnomalyTemplate.disabled = !current();
      healthAnomalyTemplateSave.disabled = locked || !healthAnomalySettingsDraft() || !name ||
        name !== healthAnomalyTemplateName.value.trim() || duplicate ||
        healthAnomalyTemplateEntries.length >= HEALTH_TREND_ANOMALY_TEMPLATES_LIMIT;
      healthAnomalyTemplateApply.disabled = !current() || !selected;
      healthAnomalyTemplateDelete.disabled = locked || !selectedIsCustom;
      healthAnomalyTemplateDelete.textContent = pendingHealthAnomalyTemplateDelete
        ? '确认删除自定义模板' : '删除自定义模板';
      healthAnomalyTemplateStatus.textContent = locked ? '阈值模板不可写入；已有本机存档不会被覆盖。'
        : healthAnomalyTemplateFeedback || (pendingHealthAnomalyTemplateDelete
          ? `再次确认删除“${pendingHealthAnomalyTemplateDelete}”；按 Esc 可取消。`
          : duplicate ? '模板名称与内置或自定义模板重复。'
            : healthAnomalyTemplateEntries.length >= HEALTH_TREND_ANOMALY_TEMPLATES_LIMIT
              ? `自定义阈值模板已达 ${HEALTH_TREND_ANOMALY_TEMPLATES_LIMIT} 个；删除后才能新增。`
              : '载入模板只填入阈值草稿；点击“保存并重算阈值”后才会应用。');
      renderHealthAnomalyTemplateVersions();
    }

    function healthAnomalyTemplateVersionKey(entry) {
      return JSON.stringify([entry.name, entry.saved_at_utc, entry.settings]);
    }

    function selectedHealthAnomalyTemplateVersion() {
      const key = healthAnomalyTemplateVersion.value;
      const entry = healthAnomalyTemplateVersionEntries.find(item => healthAnomalyTemplateVersionKey(item) === key);
      return entry ? { key, entry } : null;
    }

    function renderHealthAnomalyTemplateVersions() {
      const selectedName = healthAnomalyTemplateVersionName.value;
      const selectedVersionKey = healthAnomalyTemplateVersion.value;
      const names = [...new Set([...healthAnomalyTemplateEntries.map(item => item.name),
        ...healthAnomalyTemplateVersionEntries.map(item => item.name)])].sort((left, right) => left.localeCompare(right));
      const options = [['', names.length ? '选择模板或已删除模板' : '暂无模板版本'], ...names.map(name => [name, name])]
        .map(([value, text]) => {
          const option = create('option');
          option.value = value;
          option.textContent = text;
          return option;
        });
      healthAnomalyTemplateVersionName.replaceChildren(...options);
      const fallbackName = selectedHealthAnomalyTemplate()?.name || '';
      healthAnomalyTemplateVersionName.value = names.includes(selectedName) ? selectedName :
        names.includes(fallbackName) ? fallbackName : '';
      const selectedNameKey = healthAnomalyTemplateVersionName.value.toLocaleLowerCase();
      const versions = healthAnomalyTemplateVersionEntries.filter(item => item.name.toLocaleLowerCase() === selectedNameKey)
        .sort((left, right) => right.saved_at_utc.localeCompare(left.saved_at_utc));
      const versionOptions = [['', versions.length ? '选择可恢复的历史版本' : '此模板暂无历史版本'], ...versions
        .map(item => [healthAnomalyTemplateVersionKey(item), `${item.saved_at_utc.replace('T', ' ').replace('.000Z', ' UTC')} · ` +
          `样本 ${item.settings.minimumSamples} · 偏差 ${item.settings.minimumDeviation} · MAD ${item.settings.modifiedMadScore} · IQR ${item.settings.iqrMultiplier}`])]
        .map(([value, text]) => {
          const option = create('option');
          option.value = value;
          option.textContent = text;
          return option;
        });
      healthAnomalyTemplateVersion.replaceChildren(...versionOptions);
      healthAnomalyTemplateVersion.value = versionOptions.some(option => option.value === selectedVersionKey)
        ? selectedVersionKey : versionOptions[1]?.value || '';
      const selectedVersion = selectedHealthAnomalyTemplateVersion();
      const currentTemplate = healthAnomalyTemplateEntries.find(item => item.name.toLocaleLowerCase() === selectedNameKey);
      const locked = !current() || !anomalyTemplateVersionsKey ||
        healthAnomalyTemplateSnapshot === undefined || healthAnomalyTemplateVersionSnapshot === undefined ||
        healthAnomalyTemplateWriteBlocked || healthAnomalyTemplateVersionWriteBlocked;
      healthAnomalyTemplateVersionName.disabled = !current() || !names.length;
      healthAnomalyTemplateVersion.disabled = !current() || !versions.length;
      healthAnomalyTemplateVersionCompare.disabled = !current() || !selectedVersion;
      healthAnomalyTemplateVersionRestore.disabled = locked || !selectedVersion || !healthAnomalyTemplateVersionCompared;
      healthAnomalyTemplateVersionRestore.textContent = pendingHealthAnomalyTemplateRestore
        ? '确认恢复此模板版本' : '恢复此模板版本';
      if (!selectedVersion) {
        healthAnomalyTemplateVersionPreview.textContent = '选择包含历史的模板后，可比较并恢复该模板的旧阈值。';
      } else if (!healthAnomalyTemplateVersionCompared) {
        healthAnomalyTemplateVersionPreview.textContent = '所选历史版本尚未与当前模板比较；先查看差异，再确认恢复。';
      } else {
        const title = create('strong');
        title.textContent = `${selectedVersion.entry.name} · ${selectedVersion.entry.saved_at_utc}`;
        const list = create('ul');
        const fields = [
          ['最少样本', 'minimumSamples'], ['最小偏差百分点', 'minimumDeviation'],
          ['修正 MAD 分数', 'modifiedMadScore'], ['IQR 乘数', 'iqrMultiplier'],
        ];
        const differences = fields.filter(([, field]) => !currentTemplate ||
          currentTemplate.settings[field] !== selectedVersion.entry.settings[field]);
        if (!currentTemplate) {
          const item = create('li');
          item.textContent = `当前已无“${selectedVersion.entry.name}”模板；恢复将重新创建。`;
          list.appendChild(item);
        } else if (!differences.length) {
          const item = create('li');
          item.textContent = '当前模板与所选历史版本完全一致。';
          list.appendChild(item);
        } else {
          for (const [label, field] of differences) {
            const item = create('li');
            item.textContent = `${label}：当前 ${currentTemplate.settings[field]} → 历史 ${selectedVersion.entry.settings[field]}`;
            list.appendChild(item);
          }
        }
        healthAnomalyTemplateVersionPreview.replaceChildren(title, list);
      }
      const historyCount = versions.length;
      healthAnomalyTemplateVersionStatus.textContent = healthAnomalyTemplateVersionWriteBlocked
        ? '模板版本存档不可写；不会覆盖损坏或未知版本。'
        : healthAnomalyTemplateVersionSnapshot === undefined
          ? '无法读取模板版本；恢复操作保持锁定。'
          : pendingHealthAnomalyTemplateRestore
            ? `再次确认恢复“${selectedVersion?.entry.name || '模板'}”的历史阈值；当前阈值也会留存为新版本。按 Esc 可取消。`
            : healthAnomalyTemplateVersionFeedback ||
              `${healthAnomalyTemplateVersionEntries.length}/${HEALTH_TREND_ANOMALY_TEMPLATE_VERSIONS_LIMIT} 条历史版本 · ` +
              `${healthAnomalyTemplateVersionName.value || '未选择模板'}：${historyCount} 条。恢复只修改模板，不会立即应用阈值。`;
    }

    function parseHealthAnomalyTemplateTransfer(text) {
      if (typeof text !== 'string' || !text.trim() || text.length > HEALTH_TREND_ANOMALY_TEMPLATE_TRANSFER_SIZE ||
          utf8ByteLength(text) > HEALTH_TREND_ANOMALY_TEMPLATE_TRANSFER_SIZE) return null;
      try {
        const data = JSON.parse(text);
        if (!data || Object.keys(data).sort().join(',') !== 'entries,exported_at_utc,schema,version' ||
            data.schema !== HEALTH_TREND_ANOMALY_TEMPLATE_TRANSFER_SCHEMA || data.version !== 1 ||
            typeof data.exported_at_utc !== 'string' || !Number.isFinite(Date.parse(data.exported_at_utc)) ||
            new Date(data.exported_at_utc).toISOString() !== data.exported_at_utc ||
            !validHealthAnomalyTemplateEntries(data.entries) || !data.entries.length) return null;
        return data;
      } catch {
        return null;
      }
    }

    function healthAnomalyTemplatesUnchanged() {
      try {
        return healthAnomalyTemplateSnapshot !== undefined &&
          globalThis.localStorage.getItem(anomalyTemplatesKey) === healthAnomalyTemplateSnapshot;
      } catch {
        return false;
      }
    }

    function healthAnomalyTemplateTransferPreviewCurrent() {
      return Boolean(healthAnomalyTemplateTransferPreviewData && healthAnomalyTemplateTransferPreviewData.valid &&
        healthAnomalyTemplateTransferPreviewData.text === String(healthAnomalyTemplateImport.value || '').trim() &&
        healthAnomalyTemplateTransferPreviewData.conflict === healthAnomalyTemplateConflict.value &&
        healthAnomalyTemplateTransferPreviewData.snapshot === healthAnomalyTemplateSnapshot);
    }

    function renderHealthAnomalyTemplateTransfer() {
      const locked = !current() || !anomalyTemplatesKey || healthAnomalyTemplateSnapshot === undefined ||
        healthAnomalyTemplateWriteBlocked;
      const hasInput = Boolean(String(healthAnomalyTemplateImport.value || '').trim());
      const previewCurrent = healthAnomalyTemplateTransferPreviewCurrent();
      healthAnomalyTemplateExport.disabled = locked || !healthAnomalyTemplateEntries.length;
      healthAnomalyTemplateFile.disabled = locked;
      healthAnomalyTemplateImport.disabled = locked;
      healthAnomalyTemplateConflict.disabled = locked || !hasInput;
      healthAnomalyTemplatePreviewButton.disabled = locked || !hasInput;
      healthAnomalyTemplateApplyImport.disabled = locked || !previewCurrent ||
        !healthAnomalyTemplateTransferPreviewData.fits || !healthAnomalyTemplateTransferPreviewData.changed;
      healthAnomalyTemplateTransferStatus.textContent = locked
        ? '模板传输只读；本机模板存档不可核对时不会覆盖。'
        : healthAnomalyTemplateTransferFeedback || (previewCurrent
          ? `${healthAnomalyTemplateTransferPreviewData.added} 新增 · ${healthAnomalyTemplateTransferPreviewData.replaced} 替换 · ${healthAnomalyTemplateTransferPreviewData.kept} 保留；确认只存模板，不应用阈值。`
          : `本机 ${healthAnomalyTemplateEntries.length}/${HEALTH_TREND_ANOMALY_TEMPLATES_LIMIT} 个自定义模板；导入上限 ${HEALTH_TREND_ANOMALY_TEMPLATE_TRANSFER_SIZE / 1024} KiB。`);
    }

    function exportHealthAnomalyTemplateTransfer(button) {
      if (!ready(button) || !historyUnchanged() || !healthAnomalyTemplatesUnchanged()) {
        if (healthAnomalyTemplateSnapshot !== undefined && !healthAnomalyTemplatesUnchanged()) {
          readHealthAnomalyTemplates('本机阈值模板已由其他标签页更改；已载入最新版本，请重新选择导出内容。');
          renderHealthAnomalyTemplates();
        }
        healthAnomalyTemplateTransferFeedback = '本机历史或模板版本不可核对；未生成模板包。';
        renderHealthAnomalyTemplateTransfer();
        return;
      }
      if (!healthAnomalyTemplateEntries.length) return;
      const transfer = { schema: HEALTH_TREND_ANOMALY_TEMPLATE_TRANSFER_SCHEMA, version: 1,
        exported_at_utc: new Date().toISOString(), entries: healthAnomalyTemplateEntries };
      const text = JSON.stringify(transfer, null, 2);
      if (utf8ByteLength(text) > HEALTH_TREND_ANOMALY_TEMPLATE_TRANSFER_SIZE) {
        healthAnomalyTemplateTransferFeedback = '模板导出超过 16 KiB UTF-8；本机模板未更改。';
        renderHealthAnomalyTemplateTransfer();
        return;
      }
      healthAnomalyTemplateExportCode.value = text;
      try {
        const started = downloadExport('json', transfer, 'subhub-health-anomaly-templates');
        healthAnomalyTemplateTransferFeedback = started
          ? '已生成并下载模板包；也可复制文本分享。包不包含健康历史或账号标识。'
          : '模板 JSON 已生成在文本框；当前浏览器不支持下载，可手动复制。';
      } catch {
        healthAnomalyTemplateTransferFeedback = '模板 JSON 已生成在文本框；下载失败，可手动复制。';
      }
      renderHealthAnomalyTemplateTransfer();
      healthAnomalyTemplateExportCode.focus();
      healthAnomalyTemplateExportCode.select?.();
    }

    function previewHealthAnomalyTemplateTransfer(button) {
      if (!ready(button) || !historyUnchanged() || !healthAnomalyTemplatesUnchanged()) {
        if (healthAnomalyTemplateSnapshot !== undefined && !healthAnomalyTemplatesUnchanged()) {
          readHealthAnomalyTemplates('本机阈值模板已由其他标签页更改；预览已取消并载入最新版本。');
          renderHealthAnomalyTemplates();
        }
        healthAnomalyTemplateTransferPreviewData = null;
        healthAnomalyTemplateTransferFeedback = '本机历史或模板版本不可核对；请重试预览。';
        renderHealthAnomalyTemplateTransfer();
        return;
      }
      const text = String(healthAnomalyTemplateImport.value || '').trim();
      const transfer = parseHealthAnomalyTemplateTransfer(text);
      healthAnomalyTemplatePreview.replaceChildren();
      healthAnomalyTemplateTransferPreviewData = null;
      if (!transfer || !['keep', 'replace'].includes(healthAnomalyTemplateConflict.value)) {
        healthAnomalyTemplateTransferFeedback = '模板包无效、版本不支持或超过 16 KiB UTF-8；本机模板未更改。';
        renderHealthAnomalyTemplateTransfer();
        return;
      }
      const next = [...healthAnomalyTemplateEntries];
      const decisions = [];
      let added = 0;
      let replaced = 0;
      let kept = 0;
      for (const item of transfer.entries) {
        const index = next.findIndex(entry => entry.name.toLocaleLowerCase() === item.name.toLocaleLowerCase());
        if (index < 0) {
          next.push(item);
          added++;
          decisions.push({ item, action: '新增' });
        } else if (healthAnomalyTemplateConflict.value === 'replace') {
          next[index] = item;
          replaced++;
          decisions.push({ item, action: '替换本机同名模板' });
        } else {
          kept++;
          decisions.push({ item, action: '保留本机同名模板' });
        }
      }
      const serialized = JSON.stringify({ schema: HEALTH_TREND_ANOMALY_TEMPLATES_SCHEMA, entries: next });
      const fits = validHealthAnomalyTemplateEntries(next) && utf8ByteLength(serialized) <= HEALTH_TREND_ANOMALY_TEMPLATES_SIZE;
      const changed = JSON.stringify(next) !== JSON.stringify(healthAnomalyTemplateEntries);
      const heading = create('strong');
      heading.textContent = `分享包 ${transfer.entries.length} 项 · 新增 ${added} · 替换 ${replaced} · 保留本机 ${kept} · 导入后 ${next.length}/${HEALTH_TREND_ANOMALY_TEMPLATES_LIMIT}${fits ? '' : ' · 超出数量或存储容量'}`;
      const list = create('ul');
      for (const decision of decisions) {
        const item = create('li');
        item.textContent = `${decision.item.name}：${decision.action} · 最少样本 ${decision.item.settings.minimumSamples} · 最小偏差 ${decision.item.settings.minimumDeviation} · MAD ${decision.item.settings.modifiedMadScore} · IQR ${decision.item.settings.iqrMultiplier}`;
        list.appendChild(item);
      }
      healthAnomalyTemplatePreview.append(heading, list);
      healthAnomalyTemplateTransferPreviewData = { text, conflict: healthAnomalyTemplateConflict.value,
        snapshot: healthAnomalyTemplateSnapshot, transfer, next, added, replaced, kept, fits, changed, valid: fits };
      healthAnomalyTemplateTransferFeedback = !fits
        ? `合并后超过 ${HEALTH_TREND_ANOMALY_TEMPLATES_LIMIT} 个或本机存储容量；调整同名处理后重新预览。`
        : !changed ? '同名取舍不会更改本机模板；调整取舍或选择其他模板包。'
          : '请核对每个名称和阈值；确认后仅保存模板，不会应用到当前趋势。';
      renderHealthAnomalyTemplateTransfer();
      healthAnomalyTemplatePreview.focus();
    }

    function applyHealthAnomalyTemplateTransfer(button) {
      if (!ready(button) || !healthAnomalyTemplateTransferPreviewCurrent()) return;
      const preview = healthAnomalyTemplateTransferPreviewData;
      if (!historyUnchanged() || !healthAnomalyTemplatesUnchanged()) {
        healthAnomalyTemplateTransferPreviewData = null;
        healthAnomalyTemplateTransferFeedback = '本机历史或模板已变化；模板预览作废。';
        if (healthAnomalyTemplateSnapshot !== undefined && !healthAnomalyTemplatesUnchanged()) {
          readHealthAnomalyTemplates(healthAnomalyTemplateTransferFeedback);
          renderHealthAnomalyTemplates();
        }
        renderHealthAnomalyTemplateTransfer();
        return;
      }
      const selectedValue = preview.next[0] ? `custom:${preview.next[0].name}` : 'builtin:balanced';
      if (writeHealthAnomalyTemplates(preview.next, selectedValue,
        `已导入 ${preview.added + preview.replaced} 个模板（新增 ${preview.added}、替换 ${preview.replaced}、保留 ${preview.kept}）；阈值草稿未应用。`)) {
        healthAnomalyTemplateImport.value = '';
        healthAnomalyTemplateFile.value = '';
        healthAnomalyTemplatePreview.replaceChildren();
        healthAnomalyTemplateTransferPreviewData = null;
        healthAnomalyTemplateTransferFeedback = '模板已保存到当前账号本机；选择“载入为草稿”并保存阈值后才会应用。';
        renderHealthAnomalyTemplateTransfer();
        healthAnomalyTemplate.value = selectedValue;
        renderHealthAnomalyTemplates();
      }
    }

    async function readHealthAnomalyTemplateFile() {
      const readGeneration = ++healthAnomalyTemplateFileReadGeneration;
      if (!ready(healthAnomalyTemplateFile)) return;
      const file = healthAnomalyTemplateFile.files?.[0];
      healthAnomalyTemplateFile.value = '';
      healthAnomalyTemplateImport.value = '';
      healthAnomalyTemplateTransferPreviewData = null;
      healthAnomalyTemplatePreview.replaceChildren();
      if (!file) return;
      if (Number.isFinite(file.size) && file.size > HEALTH_TREND_ANOMALY_TEMPLATE_TRANSFER_SIZE) {
        healthAnomalyTemplateTransferFeedback = '模板文件超过 16 KiB；未读取。';
        renderHealthAnomalyTemplateTransfer();
        return;
      }
      const templatesKey = anomalyTemplatesKey;
      const templatesSnapshot = healthAnomalyTemplateSnapshot;
      healthAnomalyTemplateTransferFeedback = '正在读取模板文件；完成后仍需验证并预览。';
      renderHealthAnomalyTemplateTransfer();
      try {
        if (typeof file.text !== 'function') throw new Error();
        const text = await file.text();
        if (text.length > HEALTH_TREND_ANOMALY_TEMPLATE_TRANSFER_SIZE ||
            utf8ByteLength(text) > HEALTH_TREND_ANOMALY_TEMPLATE_TRANSFER_SIZE) throw new Error();
        if (readGeneration !== healthAnomalyTemplateFileReadGeneration || !current() ||
            !healthAnomalyTemplateFile.isConnected || anomalyTemplatesKey !== templatesKey) return;
        if (healthAnomalyTemplateSnapshot !== templatesSnapshot || !healthAnomalyTemplatesUnchanged()) {
          readHealthAnomalyTemplates('本机阈值模板在读取期间已变化；未载入旧文件，请重新选择。');
          renderHealthAnomalyTemplates();
          renderHealthAnomalyTemplateTransfer();
          return;
        }
        healthAnomalyTemplateImport.value = text;
        healthAnomalyTemplateTransferFeedback = '文件已载入编辑区；请验证并预览后再确认。';
      } catch {
        if (readGeneration !== healthAnomalyTemplateFileReadGeneration) return;
        healthAnomalyTemplateTransferFeedback = '无法读取模板文件或文件超出大小上限；本机模板未更改。';
      }
      if (readGeneration !== healthAnomalyTemplateFileReadGeneration) return;
      renderHealthAnomalyTemplateTransfer();
      healthAnomalyTemplateImport.focus();
    }

    function writeHealthAnomalyTemplates(next, selectedValue, message) {
      const serialized = JSON.stringify({ schema: HEALTH_TREND_ANOMALY_TEMPLATES_SCHEMA, entries: next });
      let archivedCount = 0;
      if (!current() || !anomalyTemplatesKey || healthAnomalyTemplateSnapshot === undefined || healthAnomalyTemplateWriteBlocked ||
          healthAnomalyTemplateVersionSnapshot === undefined || healthAnomalyTemplateVersionWriteBlocked ||
          !validHealthAnomalyTemplateEntries(next) || utf8ByteLength(serialized) > HEALTH_TREND_ANOMALY_TEMPLATES_SIZE) {
        healthAnomalyTemplateFeedback = '阈值模板无效、超出容量或账号不可用；原存档未更改。';
        renderHealthAnomalyTemplates();
        renderHealthAnomalyTemplateTransfer();
        return false;
      }
      try {
        if (globalThis.localStorage.getItem(anomalyTemplatesKey) !== healthAnomalyTemplateSnapshot ||
            !healthAnomalyTemplateVersionsUnchanged()) {
          readHealthAnomalyTemplates('检测到其他标签页更改阈值模板；操作已取消并载入最新内容。');
          renderHealthAnomalyTemplates();
          renderHealthAnomalyTemplateTransfer();
          return false;
        }
        const savedVersions = persistHealthAnomalyTemplateHistory(next);
        if (savedVersions === false) {
          renderHealthAnomalyTemplates();
          renderHealthAnomalyTemplateTransfer();
          return false;
        }
        archivedCount = savedVersions;
        globalThis.localStorage.setItem(anomalyTemplatesKey, serialized);
      } catch {
        healthAnomalyTemplateFeedback = '阈值模板保存失败；原本机存档保持不变。';
        renderHealthAnomalyTemplates();
        renderHealthAnomalyTemplateTransfer();
        return false;
      }
      healthAnomalyTemplateFileReadGeneration++;
      healthAnomalyTemplateSnapshot = serialized;
      healthAnomalyTemplateEntries = next;
      pendingHealthAnomalyTemplateDelete = '';
      pendingHealthAnomalyTemplateRestore = '';
      healthAnomalyTemplateVersionCompared = false;
      healthAnomalyTemplate.value = selectedValue;
      if (next.some(item => item.name === String(healthAnomalyTemplateName.value || '').trim())) healthAnomalyTemplateName.value = '';
      healthAnomalyTemplateFeedback = message;
      healthAnomalyTemplateVersionFeedback = archivedCount
        ? `模板更新完成；已留存 ${archivedCount} 个被替换或删除的旧值。`
        : '模板更新完成；没有新增历史版本（首次新增或旧值已留存）。';
      renderHealthAnomalyTemplates();
      renderHealthAnomalyTemplateTransfer();
      healthAnomalyTemplateStatus.focus?.();
      return true;
    }

    function reloadHealthAnomalyTemplateVersions(message) {
      readHealthAnomalyTemplates(message);
      renderHealthAnomalyTemplates();
      renderHealthAnomalyTemplateTransfer();
    }

    function compareSelectedHealthAnomalyTemplateVersion() {
      const selected = selectedHealthAnomalyTemplateVersion();
      if (!ready(healthAnomalyTemplateVersionCompare) || !selected) return;
      if (!healthAnomalyTemplatesUnchanged() || !healthAnomalyTemplateVersionsUnchanged()) {
        reloadHealthAnomalyTemplateVersions('检测到其他标签页更改模板或版本；已载入最新内容，请重新选择并比较。');
        return;
      }
      healthAnomalyTemplateVersionCompared = true;
      pendingHealthAnomalyTemplateRestore = '';
      healthAnomalyTemplateVersionFeedback = '当前模板与所选历史版本已比较；差异只包含四项阈值。';
      renderHealthAnomalyTemplateVersions();
      healthAnomalyTemplateVersionPreview.focus();
    }

    function restoreSelectedHealthAnomalyTemplateVersion() {
      const selected = selectedHealthAnomalyTemplateVersion();
      if (!ready(healthAnomalyTemplateVersionRestore) || !selected || !healthAnomalyTemplateVersionCompared) return;
      if (!healthAnomalyTemplatesUnchanged() || !healthAnomalyTemplateVersionsUnchanged()) {
        reloadHealthAnomalyTemplateVersions('模板或版本在比较后发生变化；恢复已取消，请重新比较。');
        return;
      }
      if (pendingHealthAnomalyTemplateRestore !== selected.key) {
        pendingHealthAnomalyTemplateRestore = selected.key;
        healthAnomalyTemplateVersionFeedback = `将恢复“${selected.entry.name}”的历史值；再次确认前不会写入。按 Esc 可取消。`;
        renderHealthAnomalyTemplateVersions();
        healthAnomalyTemplateVersionRestore.focus();
        return;
      }
      const name = selected.entry.name;
      if (HEALTH_TREND_ANOMALY_BUILTINS.some(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
        pendingHealthAnomalyTemplateRestore = '';
        healthAnomalyTemplateVersionFeedback = '此历史名称与内置模板冲突；为保护内置规则，未恢复。';
        renderHealthAnomalyTemplateVersions();
        return;
      }
      const index = healthAnomalyTemplateEntries.findIndex(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase());
      const existing = index >= 0 ? healthAnomalyTemplateEntries[index] : null;
      if (existing && healthAnomalyTemplateSettingsEqual(existing.settings, selected.entry.settings)) {
        pendingHealthAnomalyTemplateRestore = '';
        healthAnomalyTemplateVersionFeedback = '当前模板已与所选历史完全一致；没有写入。';
        renderHealthAnomalyTemplateVersions();
        return;
      }
      if (!existing && healthAnomalyTemplateEntries.length >= HEALTH_TREND_ANOMALY_TEMPLATES_LIMIT) {
        pendingHealthAnomalyTemplateRestore = '';
        healthAnomalyTemplateVersionFeedback = `自定义模板已达 ${HEALTH_TREND_ANOMALY_TEMPLATES_LIMIT} 个；请先删除一个模板再恢复。`;
        renderHealthAnomalyTemplateVersions();
        return;
      }
      const restored = { name, settings: { ...selected.entry.settings } };
      const next = existing
        ? healthAnomalyTemplateEntries.map((entry, entryIndex) => entryIndex === index ? restored : entry)
        : [...healthAnomalyTemplateEntries, restored];
      writeHealthAnomalyTemplates(next, `custom:${name}`,
        `已恢复“${name}”的所选模板版本；阈值仍需载入草稿并保存后才会应用。`);
    }

    function readHealthAnomalySettings() {
      healthAnomalySettings = { ...HEALTH_TREND_ANOMALY_DEFAULTS };
      healthAnomalySettingsSnapshot = undefined;
      healthAnomalySettingsFeedback = '';
      if (!anomalySettingsKey) {
        healthAnomalySettingsMessage = '当前账号不可用，阈值配置保持默认且不会写入。';
        syncHealthAnomalySettingsControls();
        return;
      }
      try {
        healthAnomalySettingsSnapshot = globalThis.localStorage.getItem(anomalySettingsKey);
        if (healthAnomalySettingsSnapshot === null) healthAnomalySettingsMessage = '当前账号使用默认阈值；保存后仅写入本机偏好。';
        else {
          const stored = JSON.parse(healthAnomalySettingsSnapshot);
          const settings = stored && Object.keys(stored).length === 2 &&
            stored.schema === HEALTH_TREND_ANOMALY_SETTINGS_SCHEMA
            ? normalizeHealthAnomalySettings(stored.settings) : null;
          if (settings) {
            healthAnomalySettings = { ...settings };
            healthAnomalySettingsMessage = '已读取当前账号本机阈值；趋势 v4 导出不包含此配置。';
          } else healthAnomalySettingsMessage = '本机阈值存档无效，当前使用安全默认值；保存或恢复默认值可替换损坏存档。';
        }
      } catch {
        healthAnomalySettingsSnapshot = undefined;
        healthAnomalySettingsMessage = '无法读取本机阈值存档；为避免覆盖未知内容，配置写入已禁用。';
      }
      syncHealthAnomalySettingsControls();
    }

    function healthAnomalySettingsDraft() {
      const fields = [
        [healthAnomalyMinimumSamples, 'minimumSamples', 3, 32, true],
        [healthAnomalyMinimumDeviation, 'minimumDeviation', 0.1, 100, false],
        [healthAnomalyMadScore, 'modifiedMadScore', 1, 10, false],
        [healthAnomalyIqrMultiplier, 'iqrMultiplier', 0.5, 3, false],
      ];
      const settings = {};
      let invalid = false;
      for (const [input, keyName, minimum, maximum, wholeNumber] of fields) {
        const text = String(input.value || '');
        const value = Number(text);
        const validText = wholeNumber ? /^\d{1,2}$/.test(text) : /^\d{1,3}(?:\.\d)?$/.test(text);
        const validStep = wholeNumber || Number.isInteger(value * 10);
        const valid = !input.validity?.badInput && validText && Number.isFinite(value) &&
          value >= minimum && value <= maximum && validStep;
        input.setAttribute('aria-invalid', String(!valid));
        invalid ||= !valid;
        settings[keyName] = value;
      }
      const normalized = invalid ? null : normalizeHealthAnomalySettings(settings);
      healthAnomalySave.disabled = !normalized || !anomalySettingsKey || healthAnomalySettingsSnapshot === undefined ||
        JSON.stringify(normalized) === JSON.stringify(healthAnomalySettings);
      healthAnomalyReset.disabled = !anomalySettingsKey || healthAnomalySettingsSnapshot === undefined ||
        !current() || !panel.isConnected;
      return normalized;
    }

    function saveHealthAnomalySettings(next, button, message) {
      if (!ready(button) || !next || healthAnomalySettingsSnapshot === undefined) return false;
      try {
        if (globalThis.localStorage.getItem(anomalySettingsKey) !== healthAnomalySettingsSnapshot) {
          readHealthAnomalySettings();
          healthAnomalySettingsFeedback = '检测到其它标签页更改阈值；已读取最新设置，当前图表未覆盖。';
          healthAnomalySettingsStatus.textContent = healthAnomalySettingsFeedback;
          renderHealthTrend();
          return false;
        }
        const serialized = JSON.stringify({ schema: HEALTH_TREND_ANOMALY_SETTINGS_SCHEMA, settings: next });
        globalThis.localStorage.setItem(anomalySettingsKey, serialized);
        healthAnomalySettingsSnapshot = serialized;
      } catch {
        healthAnomalySettingsStatus.textContent = '本机阈值写入失败；当前图表保持原规则，未更改趋势历史。';
        return false;
      }
      healthAnomalySettings = { ...next };
      healthAnomalySettingsMessage = message;
      healthAnomalySettingsFeedback = message;
      syncHealthAnomalySettingsControls();
      healthAnomalySettingsStatus.textContent = message;
      renderHealthTrend();
      healthAnomalySettingsStatus.focus?.();
      return true;
    }

    function healthTrendFilters() {
      const percent = input => {
        if (input.validity?.badInput) return NaN;
        if (!input.value) return null;
        if (!/^\d{1,3}$/.test(input.value)) return NaN;
        const value = Number(input.value);
        return value <= 100 ? value : NaN;
      };
      const minimum = percent(healthMinimum);
      const maximum = percent(healthMaximum);
      const from = historyDateValue(healthFrom.value);
      const to = historyDateValue(healthTo.value);
      const state = healthStateFilter.value;
      const validState = ['all', '已评估', '待评估', '缺测', 'unobserved'].includes(state);
      const validRange = !Number.isNaN(minimum) && !Number.isNaN(maximum) &&
        !(minimum !== null && maximum !== null && minimum > maximum);
      const validDates = !Number.isNaN(from) && !Number.isNaN(to) && !(from !== null && to !== null && from > to);
      const validTemplate = healthTemplate.value === 'all' || REPORT_TEMPLATES.has(healthTemplate.value);
      healthMinimum.setAttribute('aria-invalid', String(!validRange));
      healthMaximum.setAttribute('aria-invalid', String(!validRange));
      healthStateFilter.setAttribute('aria-invalid', String(!validState));
      healthFrom.setAttribute('aria-invalid', String(Number.isNaN(from) || from !== null && to !== null && from > to));
      healthTo.setAttribute('aria-invalid', String(Number.isNaN(to) || from !== null && to !== null && from > to));
      healthTemplate.setAttribute('aria-invalid', String(!validTemplate));
      return validState && validRange && validDates && validTemplate ? { state, minimum, maximum, from, to,
        fromDate: healthFrom.value || null, toDate: healthTo.value || null, template: healthTemplate.value } : null;
    }

    function healthTrendData() {
      const groups = new Map(entries.flatMap(entry => entry.groups.map(group => [`${group.group_type}:${group.group}`, group])));
      const group = groups.get(healthGroup.value);
      const groupKey = healthGroup.value;
      const metric = healthMetric.value;
      const days = ['0', '7', '30'].includes(healthWindow.value) ? Number(healthWindow.value) : null;
      const sampleLimit = ['all', '1', '2', '4', '8'].includes(healthSampleLimit.value) ? healthSampleLimit.value : null;
      const filters = healthTrendFilters();
      if (!group || !groupKey || days === null || sampleLimit === null || !['health', 'coverage'].includes(metric) || !filters) return null;
      const timed = entries.filter(entry => entry.current.observed_at_utc !== null)
        .sort((left, right) => Date.parse(left.current.observed_at_utc) - Date.parse(right.current.observed_at_utc));
      const latest = timed.length ? Date.parse(timed.at(-1).current.observed_at_utc) : 0;
      const dateFrom = filters.from === null ? -Infinity : filters.from;
      const dateTo = filters.to === null ? Infinity : filters.to + DAY;
      const dateTemplateRows = timed.filter(entry => {
        const observed = Date.parse(entry.current.observed_at_utc);
        return observed >= dateFrom && observed < dateTo &&
          (filters.template === 'all' || entry.template === filters.template);
      });
      const visible = dateTemplateRows.filter(entry => !days || Date.parse(entry.current.observed_at_utc) >= latest - days * DAY);
      const maximumSamples = sampleLimit === 'all' ? Infinity : Number(sampleLimit);
      const selectedVisible = visible.slice(-maximumSamples);
      const sampleOffset = visible.length - selectedVisible.length;
      const windowRows = selectedVisible.map((entry, index) => {
        const savedGroup = entry.groups.find(item => `${item.group_type}:${item.group}` === groupKey);
        const value = savedGroup?.current;
        const status = savedGroup ? value?.status || savedGroup.status
          : entry.omitted_groups ? '省略未存档' : '未包含';
        const countsAvailable = value && value.status !== '缺测';
        const healthy = countsAvailable ? value.healthy_sources : null;
        const assessed = countsAvailable ? value.assessed_sources : null;
        const unknown = countsAvailable ? value.unknown_sources : null;
        const denominator = assessed !== null && unknown !== null && integer(assessed + unknown) ? assessed + unknown : null;
        const healthPercent = status === '已评估' ? value.health_percent : null;
        const coveragePercent = denominator > 0 ? Math.round(assessed * 100 / denominator) : null;
        return { sample_index: sampleOffset + index + 1, observed_at_utc: entry.current.observed_at_utc,
          coverage_state: status, healthy_sources: healthy, assessed_sources: assessed, unknown_sources: unknown,
          health_percent: healthPercent, coverage_percent: coveragePercent,
          metric_value: metric === 'health' ? healthPercent : coveragePercent, history_entry: entry };
      });
      const rows = windowRows.filter(row => {
        const unobserved = row.coverage_state === '未包含' || row.coverage_state === '省略未存档';
        if (filters.state !== 'all' && (filters.state === 'unobserved' ? !unobserved : row.coverage_state !== filters.state)) return false;
        if (filters.minimum !== null || filters.maximum !== null) {
          if (row.metric_value === null || filters.minimum !== null && row.metric_value < filters.minimum ||
              filters.maximum !== null && row.metric_value > filters.maximum) return false;
        }
        return true;
      });
      const anomalySummary = classifyHealthTrendAnomalies(rows, healthAnomalySettings);
      const metricValues = rows.map(row => row.metric_value).filter(value => Number.isFinite(value));
      const sortedValues = [...metricValues].sort((left, right) => left - right);
      const median = sortedValues.length ? sortedValues.length % 2
        ? sortedValues[(sortedValues.length - 1) / 2]
        : Math.round((sortedValues[sortedValues.length / 2 - 1] + sortedValues[sortedValues.length / 2]) / 2 * 100) / 100 : null;
      const rawMean = metricValues.length ? metricValues.reduce((sum, value) => sum + value, 0) / metricValues.length : null;
      const mean = rawMean === null ? null : Math.round(rawMean * 100) / 100;
      const points = rows.map(row => Date.parse(row.observed_at_utc)).filter(Number.isFinite);
      const intervals = points.slice(1).map((time, index) => (time - points[index]) / 3600000).filter(value => value >= 0);
      const first = rows.find(row => row.metric_value !== null)?.metric_value ?? null;
      const last = [...rows].reverse().find(row => row.metric_value !== null)?.metric_value ?? null;
      const statuses = rows.reduce((result, row) => {
        result[row.coverage_state] = (result[row.coverage_state] || 0) + 1;
        return result;
      }, {});
      const windowStatuses = windowRows.reduce((result, row) => {
        result[row.coverage_state] = (result[row.coverage_state] || 0) + 1;
        return result;
      }, {});
      const quantile = fraction => {
        if (!sortedValues.length) return null;
        const position = (sortedValues.length - 1) * fraction;
        const lower = Math.floor(position);
        const upper = Math.ceil(position);
        const value = sortedValues[lower] + (sortedValues[upper] - sortedValues[lower]) * (position - lower);
        return Math.round(value * 100) / 100;
      };
      const standardDeviation = rawMean === null ? null : Math.sqrt(metricValues.reduce((sum, value) => sum + (value - rawMean) ** 2, 0) / metricValues.length);
      const timedMetricRows = rows.filter(row => Number.isFinite(row.metric_value)).map(row => ({
        x: Date.parse(row.observed_at_utc) / DAY, y: row.metric_value,
      }));
      const xMean = timedMetricRows.length ? timedMetricRows.reduce((sum, point) => sum + point.x, 0) / timedMetricRows.length : 0;
      const yMean = rawMean ?? 0;
      const xVariance = timedMetricRows.reduce((sum, point) => sum + (point.x - xMean) ** 2, 0);
      const slope = timedMetricRows.length > 1 && xVariance > 0
        ? Math.round(timedMetricRows.reduce((sum, point) => sum + (point.x - xMean) * (point.y - yMean), 0) / xVariance * 1000) / 1000 : null;
      const direction = slope === null ? 'insufficient' : slope > 0.25 ? 'improving' : slope < -0.25 ? 'declining' : 'stable';
      const pairwiseSlopes = [];
      for (let left = 0; left < timedMetricRows.length; left++) {
        for (let right = left + 1; right < timedMetricRows.length; right++) {
          const elapsedDays = timedMetricRows[right].x - timedMetricRows[left].x;
          if (elapsedDays > 0) pairwiseSlopes.push((timedMetricRows[right].y - timedMetricRows[left].y) / elapsedDays);
        }
      }
      const medianOf = values => {
        if (!values.length) return null;
        const ordered = [...values].sort((left, right) => left - right);
        const middle = Math.floor(ordered.length / 2);
        return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
      };
      const rawTheilSenSlope = medianOf(pairwiseSlopes);
      const rawTheilSenMad = rawTheilSenSlope === null ? null
        : medianOf(pairwiseSlopes.map(value => Math.abs(value - rawTheilSenSlope)));
      const theilSenSlope = rawTheilSenSlope === null ? null : Math.round(rawTheilSenSlope * 1000) / 1000;
      const theilSenMad = rawTheilSenMad === null ? null : Math.round(rawTheilSenMad * 1000) / 1000;
      const theilSenDirection = rawTheilSenSlope === null ? 'insufficient'
        : rawTheilSenSlope > 0.25 ? 'improving' : rawTheilSenSlope < -0.25 ? 'declining' : 'stable';
      const observedChanges = [];
      let previousMeasuredPoint = null;
      for (const point of timedMetricRows) {
        if (previousMeasuredPoint) {
          const elapsedDays = point.x - previousMeasuredPoint.x;
          if (elapsedDays > 0) observedChanges.push({ delta: point.y - previousMeasuredPoint.y, elapsedDays });
        }
        previousMeasuredPoint = point;
      }
      const intervalCounts = observedChanges.reduce((counts, change) => {
        const directionKey = change.delta > 0 ? 'improving' : change.delta < 0 ? 'declining' : 'flat';
        counts[directionKey]++;
        return counts;
      }, { improving: 0, declining: 0, flat: 0 });
      const averageObservedChangePerDay = observedChanges.length
        ? observedChanges.reduce((sum, change) => sum + change.delta / change.elapsedDays, 0) / observedChanges.length : null;
      const summary = { sample_count: rows.length, metric_samples: metricValues.length,
        sample_limit: sampleLimit, date_template_sample_count: visible.length,
        excluded_by_sample_limit: visible.length - windowRows.length,
        window_sample_count: windowRows.length, excluded_by_analysis_filters: windowRows.length - rows.length,
        excluded_by_date_template_filters: timed.length - dateTemplateRows.length,
        excluded_outside_window: dateTemplateRows.length - visible.length,
        window_status_counts: windowStatuses,
        evaluated_snapshots: statuses['已评估'] || 0, pending_snapshots: statuses['待评估'] || 0,
        missing_snapshots: statuses['缺测'] || 0, unobserved_snapshots: (statuses['未包含'] || 0) + (statuses['省略未存档'] || 0),
        minimum_percent: sortedValues.length ? sortedValues[0] : null,
        maximum_percent: sortedValues.length ? sortedValues.at(-1) : null, mean_percent: mean, median_percent: median,
        lower_quartile_percent: quantile(0.25), upper_quartile_percent: quantile(0.75),
        interquartile_range_percent: quantile(0.75) === null ? null : Math.round((quantile(0.75) - quantile(0.25)) * 100) / 100,
        population_standard_deviation_percent: standardDeviation === null ? null : Math.round(standardDeviation * 100) / 100,
        first_percent: first, last_percent: last, change_percentage_points: first === null || last === null ? null : last - first,
        slope_percentage_points_per_day: slope, direction,
        theil_sen_slope_percentage_points_per_day: theilSenSlope,
        theil_sen_slope_mad_percentage_points_per_day: theilSenMad,
        theil_sen_pair_count: pairwiseSlopes.length, theil_sen_direction: theilSenDirection,
        observed_change_intervals: observedChanges.length, improving_intervals: intervalCounts.improving,
        declining_intervals: intervalCounts.declining, flat_intervals: intervalCounts.flat,
        largest_increase_percentage_points: intervalCounts.improving
          ? Math.max(...observedChanges.filter(change => change.delta > 0).map(change => change.delta)) : null,
        largest_decrease_percentage_points: intervalCounts.declining
          ? Math.min(...observedChanges.filter(change => change.delta < 0).map(change => change.delta)) : null,
        average_observed_change_percentage_points_per_interval_day: averageObservedChangePerDay === null
          ? null : Math.round(averageObservedChangePerDay * 1000) / 1000,
        mean_interval_hours: intervals.length ? Math.round(intervals.reduce((sum, value) => sum + value, 0) / intervals.length * 100) / 100 : null,
        maximum_interval_hours: intervals.length ? Math.max(...intervals) : null, status_counts: statuses };
      return { schema: 'subhub.group-health-history-trend.v4', version: 4,
        group: { name: group.group, type: group.group_type }, metric, metric_label: metric === 'health' ? '健康率' : '来源评估覆盖率',
        window_days: days || null, window_definition: days ? `从最新有效 UTC 观察时间回看 ${days} 日` : '全部保留历史',
        filters: { sample_limit: sampleLimit, coverage_state: filters.state, minimum_percent: filters.minimum, maximum_percent: filters.maximum,
          from_date_utc: filters.fromDate, to_date_utc: filters.toDate, template: filters.template },
        excluded_unknown_time_snapshots: entries.length - timed.length, retained_snapshots: entries.length,
        coverage_definition: '来源评估覆盖率 = 已评估来源数 /（已评估来源数 + 待评估来源数）；缺测、未包含和省略组为 null，不补零',
        summary, anomalySummary, rows };
    }

    function healthTrendCsv(data) {
      const columns = ['schema', 'version', 'group_name', 'group_type', 'metric', 'window_days', 'window_definition',
        'coverage_definition', 'retained_snapshots', 'excluded_unknown_time_snapshots', 'filters_json', 'summary_json',
        'sample_index', 'observed_at_utc',
        'coverage_state', 'healthy_sources', 'assessed_sources', 'unknown_sources', 'health_percent', 'coverage_percent', 'metric_value'];
      const metadata = [data.schema, data.version, data.group.name, data.group.type, data.metric, data.window_days,
        data.window_definition, data.coverage_definition, data.retained_snapshots,
        data.excluded_unknown_time_snapshots, JSON.stringify(data.filters), JSON.stringify(data.summary)];
      return `\ufeff${columns.join(',')}\r\n${data.rows.map(row => [
        ...metadata, row.sample_index, row.observed_at_utc, row.coverage_state, row.healthy_sources,
        row.assessed_sources, row.unknown_sources, row.health_percent, row.coverage_percent, row.metric_value,
      ].map(csvCell).join(',')).join('\r\n')}\r\n`;
    }

    function exportHealthTrend(format, button) {
      if (!ready(button)) return;
      if (!historyUnchanged()) {
        healthTrendExportStatus.textContent = '本机历史已变化或无法核对；已取消旧趋势下载，请重新读取。';
        return;
      }
      const data = healthTrendData();
      if (!data?.rows.length) return;
      const { anomalySummary, ...rawReport } = data;
      const exportData = { ...rawReport, rows: data.rows.map(({ history_entry, anomaly, anomaly_delta_percentage_points,
        anomaly_explanation, ...row }) => row) };
      try {
        const started = downloadExport(format, exportData, 'subhub-group-health-history-trend', healthTrendCsv);
        healthTrendExportStatus.textContent = started
          ? `已发起趋势覆盖 ${format.toUpperCase()} 下载；数据仅来自本机最多 ${REPORT_COMPARISON_HISTORY_LIMIT} 份留存快照，文件包含组名和健康/覆盖数字。`
          : '当前浏览器不支持文件下载。';
      } catch {
        healthTrendExportStatus.textContent = '趋势覆盖导出失败；本机历史未更改，请检查浏览器下载权限后重试。';
      }
    }

    function renderHealthTrend() {
      const chosen = healthGroup.value;
      const groups = new Map(entries.flatMap(entry => entry.groups.map(group => [`${group.group_type}:${group.group}`, group])));
      healthGroup.replaceChildren(...[...groups].map(([value, group]) => {
        const option = create('option');
        option.value = value;
        option.textContent = `${group.group} · ${group.group_type}`;
        return option;
      }));
      healthGroup.value = groups.has(chosen) ? chosen : groups.keys().next().value || '';
      healthGroup.disabled = healthWindow.disabled = healthSampleLimit.disabled = healthPeriodWindow.disabled = healthMetric.disabled =
        healthStateFilter.disabled = healthMinimum.disabled = healthMaximum.disabled = healthFrom.disabled = healthTo.disabled =
        healthTemplate.disabled = !groups.size;
      const filters = healthTrendFilters();
      healthFilterReset.disabled = !groups.size || filters?.state === 'all' && filters.minimum === null && filters.maximum === null &&
        filters.from === null && filters.to === null && filters.template === 'all';
      healthChart.replaceChildren();
      healthTableBody.replaceChildren();
      const timed = entries.filter(entry => entry.current.observed_at_utc !== null)
        .sort((left, right) => Date.parse(left.current.observed_at_utc) - Date.parse(right.current.observed_at_utc));
      renderHealthPeriod(timed);
      const data = healthTrendData();
      const locked = !key || snapshot === undefined || !current();
      for (const input of [healthAnomalyMinimumSamples, healthAnomalyMinimumDeviation, healthAnomalyMadScore,
        healthAnomalyIqrMultiplier]) input.disabled = locked;
      healthAnomalySettingsStatus.textContent = healthAnomalySettingsFeedback || healthAnomalySettingsMessage;
      healthAnomalySettingsStatus.hidden = false;
      healthAnomalySettingsDraft();
      renderHealthAnomalyTemplates();
      renderHealthAnomalyTemplateTransfer();
      if (locked) healthAnomalySave.disabled = healthAnomalyReset.disabled = true;
      healthAnomalyDefinition = data?.anomalySummary.definition || '当前没有有效异常分类样本';
      for (const button of healthTrendExportButtons.values()) button.disabled = locked || !data?.rows.length;
      healthAnomalyCursor = -1;
      healthAnomalyNext.disabled = locked || !data?.anomalySummary.count;
      healthAnomalyNext.textContent = data?.anomalySummary.count
        ? `定位异常偏离（${data.anomalySummary.count} 个）` : '暂无异常偏离';
      if (!groups.size || !data?.rows.length) {
        const invalidFilters = !filters;
        const timedCount = entries.filter(entry => entry.current.observed_at_utc !== null).length;
        healthSummary.textContent = invalidFilters ? '趋势过滤值无效；百分比须为 0–100 的整数，UTC 日期须有效且不倒置，模板需为有效选项。'
          : data?.summary.excluded_by_analysis_filters
            ? `当前分析过滤没有命中样本；已排除 ${data.summary.excluded_by_analysis_filters}/${data.summary.window_sample_count} 个窗口样本。`
            : !groups.size ? '保存或接收快照后可查看组级趋势。'
              : timedCount ? '所选分组在当前窗口没有可用样本；未知观察时间不参与趋势。' : '没有带有效观察时间的快照；未知时间不参与趋势。';
        healthTrendStatistics.textContent = '没有可计算的历史趋势统计；无样本、缺测和未包含状态均不会补成零值。';
        healthAnomalyStatus.textContent = `异常偏离识别不可用：${data?.anomalySummary.definition || '没有已评估指标样本'}。该提示仅作统计浏览，不构成服务告警。`;
        healthDetails.hidden = true;
        return;
      }
      healthDetails.hidden = false;
      const label = data.metric_label;
      const metricRows = data.rows.filter(row => row.metric_value !== null);
      const change = data.summary.change_percentage_points === null ? '首尾至少一侧无可计算指标，不比较变化'
        : `首尾${label}变化 ${data.summary.change_percentage_points > 0 ? '+' : ''}${data.summary.change_percentage_points} 个百分点`;
      const sampleLabel = data.metric === 'health' ? '份有已评估数据' : `份有可计算${label}`;
      const description = `${groups.get(healthGroup.value).group}组 · ${metricRows.length}/${data.rows.length} ${sampleLabel} · ${change}`;
      const filterLabel = data.filters.coverage_state === 'all' ? '全部覆盖状态'
        : data.filters.coverage_state === 'unobserved' ? '未包含/省略' : data.filters.coverage_state;
      const rangeLabel = data.filters.minimum_percent === null && data.filters.maximum_percent === null ? '不限指标值'
        : `${data.filters.minimum_percent ?? 0}–${data.filters.maximum_percent ?? 100}%`;
      const dateLabel = data.filters.from_date_utc || data.filters.to_date_utc
        ? `${data.filters.from_date_utc || '不限'} 至 ${data.filters.to_date_utc || '不限'} UTC` : '不限 UTC 日期';
      const templateLabel = data.filters.template === 'all' ? '全部模板' : REPORT_TEMPLATES.get(data.filters.template)?.label || '无效模板';
      const windowCoverage = Object.entries(data.summary.window_status_counts).map(([state, count]) => `${state} ${count}`).join(' · ') || '无状态样本';
      healthSummary.textContent = `${description} · 最新样本上限 ${data.filters.sample_limit === 'all' ? '不限' : data.filters.sample_limit} · 覆盖筛选 ${filterLabel} · 指标范围 ${rangeLabel} · 观察日期 ${dateLabel} · 模板 ${templateLabel} · 窗口状态 ${windowCoverage} · 样本上限排除 ${data.summary.excluded_by_sample_limit}、分析排除 ${data.summary.excluded_by_analysis_filters}/${data.summary.window_sample_count}、日期/模板排除 ${data.summary.excluded_by_date_template_filters}、窗口外 ${data.summary.excluded_outside_window}。另有 ${data.excluded_unknown_time_snapshots} 份观察时间未知。按 UTC 观察时间排序，同一时刻保留保存顺序；趋势图横轴按实际 UTC 时间缩放，缺测、待评估和未包含处断线，成员可能不同。`;
      const intervalText = data.summary.mean_interval_hours === null ? '间隔不可计算'
        : `平均间隔 ${data.summary.mean_interval_hours} 小时，最大间隔 ${data.summary.maximum_interval_hours} 小时`;
      const trendDirection = data.summary.direction === 'improving' ? '改善' : data.summary.direction === 'declining' ? '下降'
        : data.summary.direction === 'stable' ? '稳定' : '样本不足';
      const robustDirection = data.summary.theil_sen_direction === 'improving' ? '改善'
        : data.summary.theil_sen_direction === 'declining' ? '下降'
          : data.summary.theil_sen_direction === 'stable' ? '稳定' : '样本不足';
      const largestRise = data.summary.largest_increase_percentage_points === null ? '无上升区间'
        : `最大上升 +${data.summary.largest_increase_percentage_points} 个百分点`;
      const largestDrop = data.summary.largest_decrease_percentage_points === null ? '无下降区间'
        : `最大下降 ${data.summary.largest_decrease_percentage_points} 个百分点`;
      healthTrendStatistics.textContent = `${label}统计 · 最小 ${data.summary.minimum_percent ?? '不可计算'}% · 最大 ${data.summary.maximum_percent ?? '不可计算'}% · 平均 ${data.summary.mean_percent ?? '不可计算'}% · 中位 ${data.summary.median_percent ?? '不可计算'}% · Q1/Q3 ${data.summary.lower_quartile_percent ?? '不可计算'}/${data.summary.upper_quartile_percent ?? '不可计算'}% · IQR ${data.summary.interquartile_range_percent ?? '不可计算'} · 总体标准差 ${data.summary.population_standard_deviation_percent ?? '不可计算'} · 线性趋势 ${data.summary.slope_percentage_points_per_day ?? '不可计算'} 个百分点/日（${trendDirection}） · Theil–Sen 稳健趋势 ${data.summary.theil_sen_slope_percentage_points_per_day ?? '不可计算'} 个百分点/日（${robustDirection}，${data.summary.theil_sen_pair_count} 对，斜率 MAD ${data.summary.theil_sen_slope_mad_percentage_points_per_day ?? '不可计算'}） · ${data.summary.improving_intervals} 个上升区间、${data.summary.declining_intervals} 个下降区间、${data.summary.flat_intervals} 个持平区间 · ${largestRise} · ${largestDrop} · 已评估 ${data.summary.evaluated_snapshots} 份 · 待评估 ${data.summary.pending_snapshots} 份 · 缺测 ${data.summary.missing_snapshots} 份 · 未包含/省略 ${data.summary.unobserved_snapshots} 份 · ${intervalText}。只计算有效点。`;
      const anomaly = data.anomalySummary;
      const anomalyMethod = anomaly.method === 'modified_mad' ? `中位数 ${anomaly.median}%、MAD ${anomaly.mad}、修正 MAD 分数` :
        anomaly.method === 'iqr_fence' ? `Q1 ${data.summary.lower_quartile_percent}%、Q3 ${data.summary.upper_quartile_percent}%、栅栏 ${anomaly.lower_fence}%–${anomaly.upper_fence}%` :
          anomaly.method === 'flat_baseline' ? `平坦中位数基线 ${anomaly.median}%、${anomaly.minimum_deviation_percentage_points} 个百分点下限` : anomaly.definition;
      const madThresholdHelp = anomaly.method === 'modified_mad'
        ? `修正 MAD 同时要求绝对偏差至少 ${anomaly.minimum_deviation_percentage_points} 个百分点和标准分至少 ${anomaly.modified_mad_score_threshold}。` : '';
      healthAnomalyStatus.textContent = `统计异常偏离 · ${anomaly.count} 点 · ${anomaly.sample_count}/${anomaly.minimum_sample_threshold} 个不同 UTC 时刻 · ${anomalyMethod}。${anomaly.definition}。${madThresholdHelp}阈值仅作当前账号本机统计浏览；重复时刻只计首个，待评估、缺测和无效时间不进入分类，不是服务事故或告警。`;
      for (const sample of data.rows) {
        const entry = sample.history_entry;
        const row = create('tr');
        if (sample.anomaly) {
          row.dataset.healthTrendAnomaly = 'true';
          row.className = 'source-card-history-anomaly-row';
          row.tabIndex = -1;
          row.setAttribute('aria-label', `第 ${sample.sample_index} 点 ${sample.observed_at_utc}：${label} ${sample.metric_value}%。${sample.anomaly_explanation}`);
        }
        const heading = create('th');
        heading.setAttribute('scope', 'row');
        heading.textContent = `${sample.sample_index} · ${sample.observed_at_utc.replace('T', ' ').replace('Z', ' UTC')}`;
        const counts = create('td');
        const value = entry.groups.find(group => `${group.group_type}:${group.group}` === healthGroup.value)?.current;
        counts.textContent = value ? snapshotLabel(value) : sample.coverage_state;
        const coverage = create('td');
        const total = sample.assessed_sources !== null && sample.unknown_sources !== null
          ? sample.assessed_sources + sample.unknown_sources : null;
        coverage.textContent = total > 0 ? `${sample.assessed_sources}/${total}（${sample.coverage_percent}%）` : '无可计算覆盖';
        const anomalyCell = create('td');
        if (sample.anomaly) {
          const badge = create('span');
          badge.className = 'source-card-history-anomaly-badge';
          badge.textContent = sample.anomaly_explanation;
          badge.setAttribute('aria-label', `统计异常判定依据：${sample.anomaly_explanation}`);
          anomalyCell.appendChild(badge);
        } else anomalyCell.textContent = sample.metric_value === null ? '无可计算指标' : '—';
        row.append(heading, counts, coverage, anomalyCell);
        healthTableBody.appendChild(row);
      }
      const caption = create('figcaption');
      caption.textContent = metricRows.length
        ? `${label}时间轴按 UTC 观察时刻线性缩放；纵轴 0–100%。空值样本处断线，日期刻度为 UTC。`
        : `当前筛选命中 ${data.rows.length} 个样本，但无可绘制的${label}；待评估、缺测与未包含仍保留在逐点表格和导出中。`;
      healthChart.appendChild(caption);
      const svg = healthTrendPlot(data.rows, label, anomaly);
      if (svg) healthChart.appendChild(svg);
    }

    function validHistory(value) {
      return Array.isArray(value) && value.length <= REPORT_COMPARISON_HISTORY_LIMIT && value.every(entry =>
        entry && Object.keys(entry).length === 7 && typeof entry.name === 'string' &&
        entry.name === safeReportTemplateName(entry.name) && entry.name.length <= 40 &&
        typeof entry.saved_at_utc === 'string' && Number.isFinite(Date.parse(entry.saved_at_utc)) &&
        new Date(entry.saved_at_utc).toISOString() === entry.saved_at_utc && REPORT_TEMPLATES.has(entry.template) &&
        validMeta(entry.file) && validCurrentMeta(entry.current) && integer(entry.omitted_groups) &&
        Array.isArray(entry.groups) && entry.groups.length <= 32 && entry.groups.every(group =>
          group && Object.keys(group).length === 4 && typeof group.group === 'string' && group.group.length <= 160 &&
          ['自动', '自定义'].includes(group.group_type) && ['已评估', '待评估', '缺测', '组名歧义', '未匹配', '空分组', '未勾选'].includes(group.status) &&
          (group.current === null || validSnapshot(group.current))) &&
        new Set(entry.groups.map(group => `${group.group_type}:${group.group}`)).size === entry.groups.length) &&
        new Set(value.map(entry => entry.name.toLocaleLowerCase())).size === value.length;
    }

    function ready(button) {
      return current() && panel.isConnected && !button.disabled && button.isConnected && panel.contains(button);
    }

    function populate(select, selection) {
      const options = [['', entries.length ? '选择历史' : '暂无已保存历史'], ...entries.map(entry => [entry.name,
        `${entry.name} · ${entry.saved_at_utc.replace('T', ' ').replace('.000Z', ' UTC')}`])].map(([value, text]) => {
        const option = create('option');
        option.value = value;
        option.textContent = text;
        return option;
      });
      select.replaceChildren(...options);
      select.value = entries.some(entry => entry.name === selection) ? selection : '';
    }

    function refresh(message = '') {
      const locked = !key || snapshot === undefined || !current();
      const item = selected();
      const canSave = Boolean(capture());
      summary.textContent = `对比历史 · ${entries.length}/${REPORT_COMPARISON_HISTORY_LIMIT}`;
      list.disabled = locked || !entries.length;
      baseline.disabled = target.disabled = locked || entries.length < 2;
      save.disabled = locked || !canSave;
      compare.disabled = locked || !baseline.value || !target.value || baseline.value === target.value;
      const hasReviewPair = Boolean(baseline.value && target.value && baseline.value !== target.value &&
        entries.some(entry => entry.name === baseline.value) && entries.some(entry => entry.name === target.value));
      const reviewData = hasReviewPair ? filteredHistoryReviewData() : null;
      renderHistoryReviewFavorites(locked, hasReviewPair, Boolean(reviewData));
      for (const button of reviewExports.values()) button.disabled = locked || !hasReviewPair || !reviewData?.rows.length;
      reviewFilterStatus.textContent = !hasReviewPair ? '选择两份不同历史后可筛选组级复盘。'
        : !reviewData ? '复盘筛选无效；检查搜索文本与筛选选项。'
          : `复盘筛选命中 ${reviewData.rows.length}/${reviewData.scope.unfiltered_aligned_stored_group_count} 组；筛选不更改本机历史。`;
      remove.disabled = locked || !item;
      clear.disabled = locked || !entries.length;
      const exportData = historyExportData();
      exportWindow.disabled = exportGranularity.disabled = exportTemplate.disabled = exportStatusFilter.disabled =
        exportCoverage.disabled = exportGroup.disabled = exportMinimumHealth.disabled = exportMaximumHealth.disabled =
        exportDateBasis.disabled = locked || !entries.length;
      exportFrom.disabled = exportTo.disabled = locked || !entries.length || exportWindow.value !== 'custom';
      exportJson.disabled = exportCsv.disabled = locked || !entries.length || !exportData?.rows.length;
      renderHistoryStatistics(locked);
      const seriesCount = selectedSeries().length;
      compareSeries.disabled = locked || seriesCount < 2 || seriesCount > 4;
      seriesJson.disabled = seriesCsv.disabled = locked || seriesCount < 2 || seriesCount > 4 || !entries.some(entry => entry.groups.length);
      generateSnapshot.disabled = locked || !item || !shareReview.checked;
      copySnapshot.disabled = locked || !generatedSnapshot || !snapshotCode.value;
      showSnapshotPreview(selectedSnapshot, item && snapshotPayload(item));
      importSnapshot.disabled = locked || !receivedSnapshot || !safeReportTemplateName(importName.value) ||
        safeReportTemplateName(importName.value) !== importName.value.trim() || entries.length >= REPORT_COMPARISON_HISTORY_LIMIT ||
        entries.some(entry => entry.name.toLocaleLowerCase() === safeReportTemplateName(importName.value).toLocaleLowerCase());
      archiveExportReview.disabled = locked || !entries.length;
      archiveExport.disabled = locked || !entries.length || !archiveExportReview.checked;
      archiveFile.disabled = archiveInput.disabled = locked;
      archiveConflict.disabled = locked || !archiveInput.value.trim();
      archivePreviewButton.disabled = locked || !archiveInput.value.trim();
      archiveApplyButton.disabled = locked || !historyArchivePreviewCurrent();
      archiveDiffExportReview.disabled = locked || !historyArchiveDiffPreviewCurrent();
      for (const button of archiveDiffExports.values()) {
        button.disabled = locked || !archiveDiffExportReview.checked || !historyArchiveDiffPreviewCurrent();
      }
      const exportFilters = historyExportFilters();
      status.textContent = locked ? '本机对比历史不可用；原存档保留且不会被覆盖。' : !exportFilters
        ? '历史导出筛选无效；请修正 UTC 日期范围、模板、状态、覆盖情况或导出粒度。' : message ||
        (item ? `已选中“${item.name}” · ${item.groups.length} 组${item.omitted_groups ? `，另有 ${item.omitted_groups} 组未存档` : ''}。` :
          '历史仅在本机保留；选择两份记录即可查看健康率和计数差异。');
    }

    function render(message = '', selectedName = list.value, baseName = baseline.value, targetName = target.value) {
      populate(list, selectedName);
      populate(baseline, baseName);
      populate(target, targetName);
      renderHistoryCoverage();
      renderHistoryManagement(message);
      renderHealthTrend();
      renderTemplateTrend();
      renderTrendPresets();
      renderSeriesChoices();
      refresh(message);
    }

    function read(message = '') {
      try {
        if (!key) throw new Error();
        snapshot = globalThis.localStorage.getItem(key);
        if (snapshot === null) entries = [];
        else {
          if (typeof snapshot !== 'string' || snapshot.length > REPORT_COMPARISON_HISTORY_SIZE) throw new Error();
          const data = JSON.parse(snapshot);
          if (data?.schema !== REPORT_COMPARISON_HISTORY_SCHEMA || Object.keys(data).length !== 2 || !validHistory(data.entries)) throw new Error();
          entries = data.entries;
        }
      } catch {
        entries = [];
        snapshot = undefined;
      }
      pending = '';
      archivePreviewData = null;
      archiveConflictChoices.clear();
      archivePreview.replaceChildren();
      archiveStatus.textContent = '';
      resetSnapshotSharing();
      output.replaceChildren();
      seriesOutput.replaceChildren();
      pendingManagement = '';
      pendingManagementUndo = false;
      historyDeletionUndo = null;
      historyReviewHasRendered = false;
      readHealthAnomalySettings();
      readHealthAnomalyTemplates();
      readHistoryReviewFavorites();
      readTrendPresets();
      render(message, '', entries.length > 1 ? entries.at(-2).name : '', entries.at(-1)?.name || '');
    }

    function write(next, selectedName, message, trackDeletionUndo = false) {
      pending = '';
      pendingManagement = '';
      const serialized = JSON.stringify({ schema: REPORT_COMPARISON_HISTORY_SCHEMA, entries: next });
      if (!validHistory(next) || serialized.length > REPORT_COMPARISON_HISTORY_SIZE) {
        refresh('历史条目无效或超出本机容量，原存档保持不变。');
        return false;
      }
      try {
        if (!key || snapshot === undefined || globalThis.localStorage.getItem(key) !== snapshot) {
          read('检测到其他标签页更新，操作已取消。已载入最新历史，请重新预览。');
          return false;
        }
        globalThis.localStorage.setItem(key, serialized);
      } catch {
        refresh('本机写入失败，原历史保持不变。请检查浏览器存储权限或容量。');
        return false;
      }
      const beforeSnapshot = snapshot;
      snapshot = serialized;
      archivePreviewData = null;
      archiveConflictChoices.clear();
      archivePreview.replaceChildren();
      historyDeletionUndo = trackDeletionUndo && typeof beforeSnapshot === 'string'
        ? { key, beforeSnapshot, afterSnapshot: serialized, count: Math.max(0, entries.length - next.length) } : null;
      pendingManagementUndo = false;
      entries = next;
      resetSnapshotSharing();
      output.replaceChildren();
      historyReviewHasRendered = false;
      seriesOutput.replaceChildren();
      render(message, selectedName, next.length > 1 ? next.at(-2).name : '', next.at(-1)?.name || '');
      return true;
    }

    function undoRecentHistoryDeletion() {
      const undo = historyDeletionUndo;
      if (!ready(managementUndo) || !undo || undo.key !== key || undo.afterSnapshot !== snapshot) return;
      try {
        if (globalThis.localStorage.getItem(key) !== undo.afterSnapshot) {
          read('本机历史已被其他标签页或操作更改；为避免覆盖新内容，撤销记录已作废。');
          return;
        }
      } catch {
        renderHistoryManagement('无法核对本机历史版本；未执行撤销，请重新读取后再试。');
        return;
      }
      try {
        globalThis.localStorage.setItem(key, undo.beforeSnapshot);
      } catch {
        renderHistoryManagement('恢复写入失败；当前历史未改变，撤销记录仍可重试。');
        return;
      }
      const count = undo.count;
      read(`已撤销最近删除并恢复 ${count} 份历史；后续其它写入或存档变化会使本次撤销失效。`);
      managementSearch.focus();
    }

    function historyReviewData() {
      const from = entries.find(entry => entry.name === baseline.value);
      const to = entries.find(entry => entry.name === target.value);
      if (!from || !to || from === to) return null;
      const before = new Map(from.groups.map(group => [`${group.group_type}:${group.group}`, group]));
      const after = new Map(to.groups.map(group => [`${group.group_type}:${group.group}`, group]));
      const keys = [...new Set([...before.keys(), ...after.keys()])];
      const sameTemplate = from.template === to.template;
      const sameStoredScope = sameTemplate && from.omitted_groups === to.omitted_groups &&
        before.size === after.size && keys.every(groupKey => before.has(groupKey) === after.has(groupKey));
      const snapshotSummary = entry => {
        const coverage = historyCoverage(entry);
        return { name: entry.name, template: entry.template,
          template_label: REPORT_TEMPLATES.get(entry.template)?.label || entry.template,
          saved_at_utc: entry.saved_at_utc, observed_at_utc: entry.current.observed_at_utc,
          stored_group_count: entry.groups.length, omitted_group_count: entry.omitted_groups,
          coverage_state: coverage.state, total_group_count: coverage.total_groups,
          evaluated_group_count: coverage.evaluated_groups, pending_group_count: coverage.pending_groups,
          missing_group_count: coverage.missing_groups, group_coverage_percent: coverage.group_coverage_percent,
          assessed_sources: coverage.assessed_sources, unknown_sources: coverage.unknown_sources,
          source_coverage_percent: coverage.source_coverage_percent };
      };
      const rows = keys.map(groupKey => {
        const left = before.get(groupKey);
        const right = after.get(groupKey);
        const leftValue = left?.current;
        const rightValue = right?.current;
        const bothEvaluated = leftValue?.status === '已评估' && rightValue?.status === '已评估';
        const reason = !sameTemplate ? '报告模板不同；为避免范围误读，不计算逐组差值'
          : !left || !right ? '一侧没有该组的已存档数据；不按零值计算'
            : !bothEvaluated ? '至少一侧待评估或缺测；不计算数值差值'
              : null;
        const metrics = ['health_percentage_points', 'healthy_sources', 'assessed_sources', 'unknown_sources'];
        const values = (value, group) => ({ status: group ? value?.status || group.status : '未包含或未存档',
          health_percent: value?.status === '已评估' ? value.health_percent : null,
          healthy_sources: value && value.status !== '缺测' ? value.healthy_sources : null,
          assessed_sources: value && value.status !== '缺测' ? value.assessed_sources : null,
          unknown_sources: value && value.status !== '缺测' ? value.unknown_sources : null });
        const baselineValues = values(leftValue, left);
        const targetValues = values(rightValue, right);
        const baselineMetric = { health_percentage_points: baselineValues.health_percent,
          healthy_sources: baselineValues.healthy_sources, assessed_sources: baselineValues.assessed_sources,
          unknown_sources: baselineValues.unknown_sources };
        const targetMetric = { health_percentage_points: targetValues.health_percent,
          healthy_sources: targetValues.healthy_sources, assessed_sources: targetValues.assessed_sources,
          unknown_sources: targetValues.unknown_sources };
        const deltas = Object.fromEntries(metrics.map(metric => {
          const difference = targetMetric[metric] - baselineMetric[metric];
          const delta = reason === null && Number.isSafeInteger(baselineMetric[metric]) &&
            Number.isSafeInteger(targetMetric[metric]) && Number.isSafeInteger(difference) ? difference : null;
          return [metric, { baseline: baselineMetric[metric], target: targetMetric[metric], delta,
            available: delta !== null, unavailable_reason: delta === null
              ? reason || '差值无效或超出安全整数范围' : null }];
        }));
        return { group: right?.group || left.group, group_type: right?.group_type || left.group_type,
          baseline: baselineValues, target: targetValues, changes: deltas };
      });
      return { schema: 'subhub.group-health-history-review.v1', version: 1,
        generated_at_utc: new Date().toISOString(), comparison_basis: 'baseline_to_target',
        baseline: snapshotSummary(from), target: snapshotSummary(to),
        scope: { same_template: sameTemplate, same_stored_scope: sameStoredScope,
          shared_stored_group_count: keys.filter(groupKey => before.has(groupKey) && after.has(groupKey)).length,
          baseline_only_stored_group_count: keys.filter(groupKey => before.has(groupKey) && !after.has(groupKey)).length,
          target_only_stored_group_count: keys.filter(groupKey => !before.has(groupKey) && after.has(groupKey)).length,
          aligned_stored_group_count: keys.length, omitted_groups_are_unaligned: true },
        definitions: { alignment: '按组类型与组名对齐已存档组；被省略组没有组名，不参与对齐',
          difference: '只在模板相同且双方均为已评估时计算；缺组、待评估、缺测和未知值不补零',
          interpretation: '本报告比较两个已保存快照，不表示连续监控、当前状态或服务事故' }, rows };
    }

    function historyReviewFilters() {
      const query = String(reviewSearch.value || '').trim().normalize('NFC');
      const groupType = reviewGroupType.value;
      const availability = reviewAvailability.value;
      const stateFilter = reviewState.value;
      const validQuery = query.length <= 80 && !/[\u0000-\u001f\u007f]/.test(query);
      const validGroupType = ['all', '自动', '自定义'].includes(groupType);
      const validAvailability = ['all', 'available', 'unavailable'].includes(availability);
      const validState = ['all', 'evaluated', 'pending', 'missing'].includes(stateFilter);
      reviewSearch.setAttribute('aria-invalid', String(!validQuery));
      reviewGroupType.setAttribute('aria-invalid', String(!validGroupType));
      reviewAvailability.setAttribute('aria-invalid', String(!validAvailability));
      reviewState.setAttribute('aria-invalid', String(!validState));
      return validQuery && validGroupType && validAvailability && validState
        ? { query, group_type: groupType, availability, state: stateFilter } : null;
    }

    function validReviewFavoriteEntries(value) {
      const favoriteKeys = ['baseline', 'filters', 'name', 'target'].join(',');
      const filterKeys = ['availability', 'group_type', 'query', 'state'].join(',');
      return Array.isArray(value) && value.length <= REPORT_HISTORY_REVIEW_FAVORITES_LIMIT &&
        value.every(item => {
          const filters = item?.filters;
          const name = safeReportTemplateName(item?.name);
          const baselineName = safeReportTemplateName(item?.baseline);
          const targetName = safeReportTemplateName(item?.target);
          return item && Object.keys(item).sort().join(',') === favoriteKeys && name === item.name && Boolean(name) &&
            baselineName === item.baseline && Boolean(baselineName) && targetName === item.target && Boolean(targetName) &&
            baselineName !== targetName && filters && Object.keys(filters).sort().join(',') === filterKeys &&
            typeof filters.query === 'string' && filters.query.length <= 80 &&
            filters.query === filters.query.normalize('NFC') && !/[\u0000-\u001f\u007f]/.test(filters.query) &&
            ['all', '自动', '自定义'].includes(filters.group_type) &&
            ['all', 'available', 'unavailable'].includes(filters.availability) &&
            ['all', 'evaluated', 'pending', 'missing'].includes(filters.state);
        }) && new Set(value.map(item => item.name.toLocaleLowerCase())).size === value.length;
    }

    function parseReviewFavoriteShare(text) {
      if (typeof text !== 'string' || !text.trim() || text.length > REPORT_HISTORY_REVIEW_FAVORITES_SHARE_SIZE ||
          utf8ByteLength(text) > REPORT_HISTORY_REVIEW_FAVORITES_SHARE_SIZE) return null;
      try {
        const data = JSON.parse(text);
        if (!data || Object.keys(data).sort().join(',') !== 'entries,exported_at_utc,schema,version' ||
            data.schema !== REPORT_HISTORY_REVIEW_FAVORITES_SHARE_SCHEMA || data.version !== 1 ||
            typeof data.exported_at_utc !== 'string' || !Number.isFinite(Date.parse(data.exported_at_utc)) ||
            new Date(data.exported_at_utc).toISOString() !== data.exported_at_utc ||
            !validReviewFavoriteEntries(data.entries) || !data.entries.length) return null;
        return data;
      } catch {
        return null;
      }
    }

    function reviewFavoriteImportPreviewCurrent() {
      return Boolean(reviewFavoriteTransferPreviewData && reviewFavoriteTransferPreviewData.valid &&
        reviewFavoriteTransferPreviewData.text === String(reviewFavoriteImport.value || '').trim() &&
        reviewFavoriteTransferPreviewData.conflict === reviewFavoriteImportConflict.value &&
        reviewFavoriteTransferPreviewData.snapshot === reviewFavoriteSnapshot &&
        reviewFavoriteTransferPreviewData.historySnapshot === snapshot);
    }

    function renderHistoryReviewFavoriteTransfer(locked) {
      const writeLocked = locked || reviewFavoriteWriteBlocked || reviewFavoriteSnapshot === undefined;
      const hasInput = Boolean(String(reviewFavoriteImport.value || '').trim());
      const previewCurrent = reviewFavoriteImportPreviewCurrent();
      reviewFavoriteShareReview.disabled = writeLocked || !reviewFavoriteEntries.length;
      reviewFavoriteShare.disabled = writeLocked || !reviewFavoriteEntries.length || !reviewFavoriteShareReview.checked;
      reviewFavoriteImport.disabled = writeLocked;
      reviewFavoriteImportConflict.disabled = writeLocked || !hasInput;
      reviewFavoriteImportPreviewButton.disabled = writeLocked || !hasInput;
      reviewFavoriteImportApplyButton.disabled = writeLocked || !previewCurrent ||
        !reviewFavoriteTransferPreviewData.fits || !reviewFavoriteTransferPreviewData.changed ||
        reviewFavoriteTransferPreviewData.missingReferences > 0;
      reviewFavoriteTransferStatus.textContent = writeLocked
        ? '复盘收藏传输只读；先恢复可核对的账号本机存档。'
        : reviewFavoriteTransferFeedback || !reviewFavoriteEntries.length
          ? reviewFavoriteTransferFeedback || '先保存一份复盘收藏，再生成分享包。'
          : previewCurrent
            ? `${reviewFavoriteTransferPreviewData.added} 新增 · ${reviewFavoriteTransferPreviewData.replaced} 替换 · ${reviewFavoriteTransferPreviewData.kept} 保留；` +
              `${reviewFavoriteTransferPreviewData.missingReferences} 条缺少对应本机历史，导入前需先载入历史归档。`
            : '生成分享包前请检查名称与搜索条件；导入先验证并预览，确认前不会写入。';
    }

    function previewReviewFavoriteImport(button) {
      if (!ready(button) || !historyUnchanged() || !historyReviewFavoritesUnchanged()) {
        reviewFavoriteTransferPreviewData = null;
        renderHistoryReviewFavoriteTransfer(!current());
        return;
      }
      const text = String(reviewFavoriteImport.value || '').trim();
      const shared = parseReviewFavoriteShare(text);
      reviewFavoriteTransferPreview.replaceChildren();
      reviewFavoriteTransferPreviewData = null;
      if (!shared || !['keep', 'replace'].includes(reviewFavoriteImportConflict.value)) {
        reviewFavoriteTransferFeedback = '分享包无效、版本不支持或超过 16 KiB UTF-8；本机收藏未更改。';
        refresh();
        return;
      }
      const next = [...reviewFavoriteEntries];
      const decisions = [];
      let added = 0;
      let replaced = 0;
      let kept = 0;
      let missingReferences = 0;
      for (const favorite of shared.entries) {
        const missing = !entries.some(entry => entry.name === favorite.baseline) ||
          !entries.some(entry => entry.name === favorite.target);
        if (missing) missingReferences++;
        const index = next.findIndex(item => item.name.toLocaleLowerCase() === favorite.name.toLocaleLowerCase());
        if (index < 0) {
          next.push(favorite);
          added++;
          decisions.push({ favorite, action: '新增', missing });
        } else if (reviewFavoriteImportConflict.value === 'replace') {
          next[index] = favorite;
          replaced++;
          decisions.push({ favorite, action: '替换本机同名收藏', missing });
        } else {
          kept++;
          decisions.push({ favorite, action: '保留本机同名收藏', missing });
        }
      }
      const serialized = JSON.stringify({ schema: REPORT_HISTORY_REVIEW_FAVORITES_SCHEMA, entries: next });
      const fits = validReviewFavoriteEntries(next) && utf8ByteLength(serialized) <= REPORT_HISTORY_REVIEW_FAVORITES_SIZE;
      const changed = JSON.stringify(next) !== JSON.stringify(reviewFavoriteEntries);
      const heading = create('strong');
      heading.textContent = `分享包 ${shared.entries.length} 项 · 新增 ${added} · 替换 ${replaced} · 保留本机 ${kept} · 导入后 ${next.length}/${REPORT_HISTORY_REVIEW_FAVORITES_LIMIT}${fits ? '' : ' · 超出数量或存储容量'}`;
      const list = create('ul');
      for (const decision of decisions) {
        const item = create('li');
        item.textContent = `${decision.favorite.name}：${decision.action} · ${decision.favorite.baseline} → ${decision.favorite.target}` +
          (decision.missing ? ' · 缺少对应本机历史' : '');
        list.appendChild(item);
      }
      reviewFavoriteTransferPreview.append(heading, list);
      reviewFavoriteTransferPreviewData = { text, conflict: reviewFavoriteImportConflict.value, snapshot: reviewFavoriteSnapshot,
        historySnapshot: snapshot, shared, next, added, replaced, kept, missingReferences, fits, changed, valid: fits };
      reviewFavoriteTransferFeedback = !fits
        ? `合并后超过 ${REPORT_HISTORY_REVIEW_FAVORITES_LIMIT} 项或本机存储容量；调整同名取舍后重新预览。`
        : missingReferences
          ? '分享包引用的历史不在本机；先导入对应历史归档再预览，避免收藏成为不可用条件。'
          : !changed ? '同名取舍不会改变本机收藏；调整取舍或选择另一份分享包。'
            : '核对每项收藏引用和同名取舍；确认后只保存本机条件，不应用筛选。';
      refresh();
      reviewFavoriteTransferPreview.focus();
    }

    function exportReviewFavoriteShare(button) {
      if (!ready(button) || !reviewFavoriteShareReview.checked || !historyUnchanged() || !historyReviewFavoritesUnchanged()) {
        reviewFavoriteTransferFeedback = '请先核对分享内容并确认本机历史、收藏未变化；未生成分享包。';
        refresh();
        return;
      }
      if (!reviewFavoriteEntries.length) return;
      const share = { schema: REPORT_HISTORY_REVIEW_FAVORITES_SHARE_SCHEMA, version: 1,
        exported_at_utc: new Date().toISOString(), entries: reviewFavoriteEntries };
      const text = JSON.stringify(share, null, 2);
      if (utf8ByteLength(text) > REPORT_HISTORY_REVIEW_FAVORITES_SHARE_SIZE) {
        reviewFavoriteTransferFeedback = '分享包超过 16 KiB UTF-8 上限；本机收藏未更改。';
        refresh();
        return;
      }
      reviewFavoriteShareCode.value = text;
      reviewFavoriteTransferFeedback = '分享包已生成，可复制 JSON 发送；接收方需先导入引用的两份历史。';
      refresh();
      reviewFavoriteShareCode.focus();
      reviewFavoriteShareCode.select?.();
    }

    function applyReviewFavoriteImport(button) {
      if (!ready(button) || !reviewFavoriteImportPreviewCurrent()) return;
      const preview = reviewFavoriteTransferPreviewData;
      if (preview.missingReferences || !historyUnchanged() || !historyReviewFavoritesUnchanged()) {
        reviewFavoriteTransferPreviewData = null;
        reviewFavoriteTransferFeedback = preview.missingReferences
          ? '引用历史缺失或本机存档在预览后变化；未导入收藏。' : '本机收藏版本已变化；旧预览作废并重新读取。';
        if (!preview.missingReferences) readHistoryReviewFavorites(reviewFavoriteTransferFeedback);
        refresh();
        return;
      }
      const firstName = preview.shared.entries[0]?.name || '';
      if (!writeHistoryReviewFavorites(preview.next, firstName,
        `已导入 ${preview.added + preview.replaced} 项收藏（新增 ${preview.added}、替换 ${preview.replaced}、保留 ${preview.kept}）；阈值和历史未更改。`)) return;
      reviewFavoriteImport.value = '';
      reviewFavoriteTransferPreviewData = null;
      reviewFavoriteTransferPreview.replaceChildren();
      reviewFavoriteTransferFeedback = '复盘收藏已保存；需载入对应历史后手动应用条件。';
      refresh();
      reviewFavoriteList.focus();
    }

    function readHistoryReviewFavorites(message = '') {
      pendingReviewFavoriteDelete = '';
      reviewFavoriteWriteBlocked = false;
      reviewFavoriteEntries = [];
      reviewFavoriteSnapshot = undefined;
      reviewFavoriteName.value = '';
      reviewFavoriteShareReview.checked = false;
      reviewFavoriteShareCode.value = '';
      reviewFavoriteImport.value = '';
      reviewFavoriteImportPreview.replaceChildren();
      reviewFavoriteTransferPreviewData = null;
      reviewFavoriteFeedback = message;
      reviewFavoriteTransferFeedback = '';
      try {
        if (!reviewFavoritesKey) throw new Error();
        const stored = globalThis.localStorage.getItem(reviewFavoritesKey);
        if (stored !== null) {
          if (typeof stored !== 'string' || utf8ByteLength(stored) > REPORT_HISTORY_REVIEW_FAVORITES_SIZE) throw new Error();
          const data = JSON.parse(stored);
          if (!data || Object.keys(data).length !== 2 || data.schema !== REPORT_HISTORY_REVIEW_FAVORITES_SCHEMA ||
              !validReviewFavoriteEntries(data.entries)) throw new Error();
          reviewFavoriteEntries = data.entries;
        }
        reviewFavoriteSnapshot = stored;
        if (!message) reviewFavoriteFeedback = reviewFavoriteEntries.length
          ? `已读取 ${reviewFavoriteEntries.length} 份当前账号的本机复盘收藏；只保存历史名称与筛选条件。`
          : '保存的复盘收藏只记录基准、目标和筛选条件，不包含快照或组数据。';
      } catch {
        reviewFavoriteWriteBlocked = true;
        reviewFavoriteSnapshot = undefined;
        reviewFavoriteFeedback = message || '复盘收藏存档无效或不可读取；为避免覆盖未知内容，写入已禁用。';
      }
      reviewFavoriteList.value = '';
    }

    function renderHistoryReviewFavorites(locked, hasReviewPair, hasReviewData) {
      const chosen = reviewFavoriteList.value;
      reviewFavoriteList.replaceChildren(...[['', reviewFavoriteEntries.length ? '选择复盘收藏' : '暂无复盘收藏'],
        ...reviewFavoriteEntries.map(item => [item.name, `${item.name} · ${item.baseline} → ${item.target}`])]
        .map(([value, text]) => {
          const option = create('option');
          option.value = value;
          option.textContent = text;
          return option;
        }));
      reviewFavoriteList.value = reviewFavoriteEntries.some(item => item.name === chosen) ? chosen : '';
      const selected = reviewFavoriteEntries.find(item => item.name === reviewFavoriteList.value);
      const name = safeReportTemplateName(reviewFavoriteName.value);
      const duplicate = reviewFavoriteEntries.some(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase());
      const writeLocked = locked || reviewFavoriteWriteBlocked || reviewFavoriteSnapshot === undefined;
      reviewFavoriteName.disabled = writeLocked;
      reviewFavoriteList.disabled = locked || !reviewFavoriteEntries.length;
      reviewFavoriteSave.disabled = writeLocked || !hasReviewPair || !hasReviewData || !name ||
        name !== reviewFavoriteName.value.trim() || duplicate || reviewFavoriteEntries.length >= REPORT_HISTORY_REVIEW_FAVORITES_LIMIT;
      reviewFavoriteApply.disabled = locked || !selected;
      reviewFavoriteDelete.disabled = locked || !selected;
      reviewFavoriteDelete.textContent = pendingReviewFavoriteDelete ? '确认删除复盘收藏' : '删除复盘收藏';
      reviewFavoriteStatus.textContent = locked ? '本机历史不可用或账号不可用；复盘收藏保持只读。'
        : reviewFavoriteFeedback || (pendingReviewFavoriteDelete
          ? `再次确认删除“${pendingReviewFavoriteDelete}”；按 Esc 可取消。`
          : duplicate ? '收藏名称已存在；请使用不同名称。'
            : reviewFavoriteEntries.length >= REPORT_HISTORY_REVIEW_FAVORITES_LIMIT
              ? `复盘收藏已达 ${REPORT_HISTORY_REVIEW_FAVORITES_LIMIT} 份；删除后才能新增。`
              : `已保存 ${reviewFavoriteEntries.length}/${REPORT_HISTORY_REVIEW_FAVORITES_LIMIT} 份收藏；${hasReviewPair ? '可收藏当前基准、目标和筛选。' : '选择两份不同历史后可收藏复盘。'}`);
      renderHistoryReviewFavoriteTransfer(locked);
    }

    function writeHistoryReviewFavorites(next, selectedName, message) {
      const serialized = JSON.stringify({ schema: REPORT_HISTORY_REVIEW_FAVORITES_SCHEMA, entries: next });
      if (!current() || !reviewFavoritesKey || reviewFavoriteSnapshot === undefined || reviewFavoriteWriteBlocked ||
          !validReviewFavoriteEntries(next) || utf8ByteLength(serialized) > REPORT_HISTORY_REVIEW_FAVORITES_SIZE) {
        reviewFavoriteFeedback = '复盘收藏无效、超出本机容量或账号不可用；原存档未更改。';
        refresh();
        return false;
      }
      try {
        if (globalThis.localStorage.getItem(reviewFavoritesKey) !== reviewFavoriteSnapshot) {
          readHistoryReviewFavorites('检测到其他标签页更改复盘收藏；操作已取消并载入最新内容。');
          refresh();
          return false;
        }
        globalThis.localStorage.setItem(reviewFavoritesKey, serialized);
      } catch {
        reviewFavoriteFeedback = '复盘收藏保存失败；原本机存档保持不变。';
        refresh();
        return false;
      }
      reviewFavoriteSnapshot = serialized;
      reviewFavoriteEntries = next;
      reviewFavoriteShareReview.checked = false;
      reviewFavoriteShareCode.value = '';
      pendingReviewFavoriteDelete = '';
      reviewFavoriteList.value = selectedName;
      if (next.some(item => item.name === reviewFavoriteName.value.trim())) reviewFavoriteName.value = '';
      reviewFavoriteFeedback = message;
      refresh();
      reviewFavoriteStatus.focus?.();
      return true;
    }

    function historyReviewFavoritesUnchanged() {
      try {
        return reviewFavoriteSnapshot !== undefined &&
          globalThis.localStorage.getItem(reviewFavoritesKey) === reviewFavoriteSnapshot;
      } catch {
        return false;
      }
    }

    function applyHistoryReviewFavorite() {
      const favorite = reviewFavoriteEntries.find(item => item.name === reviewFavoriteList.value);
      if (!ready(reviewFavoriteApply) || !favorite || !historyUnchanged()) return;
      if (!historyReviewFavoritesUnchanged()) {
        readHistoryReviewFavorites('本机复盘收藏已由其他标签页更改；请重新选择。');
        refresh();
        return;
      }
      if (!entries.some(entry => entry.name === favorite.baseline) || !entries.some(entry => entry.name === favorite.target)) {
        reviewFavoriteFeedback = `收藏“${favorite.name}”引用的历史已被删除或更名；筛选未应用。`;
        refresh();
        return;
      }
      baseline.value = favorite.baseline;
      target.value = favorite.target;
      reviewSearch.value = favorite.filters.query;
      reviewGroupType.value = favorite.filters.group_type;
      reviewAvailability.value = favorite.filters.availability;
      reviewState.value = favorite.filters.state;
      historyReviewHasRendered = true;
      reviewFavoriteFeedback = `已载入“${favorite.name}”复盘条件；当前历史未修改。`;
      refresh();
      compareEntries();
      reviewFavoriteStatus.focus?.();
    }

    function filteredHistoryReviewData() {
      const report = historyReviewData();
      const filters = historyReviewFilters();
      if (!report || !filters) return null;
      const query = filters.query.normalize('NFKC').toLocaleLowerCase();
      const rows = report.rows.filter(row => {
        if (filters.group_type !== 'all' && row.group_type !== filters.group_type) return false;
        if (query && !`${row.group} ${row.group_type}`.normalize('NFKC').toLocaleLowerCase().includes(query)) return false;
        const deltaAvailable = row.changes.health_percentage_points.available;
        if (filters.availability !== 'all' && deltaAvailable !== (filters.availability === 'available')) return false;
        const baselineMissing = row.baseline.status === '未包含或未存档';
        const targetMissing = row.target.status === '未包含或未存档';
        const bothEvaluated = row.baseline.status === '已评估' && row.target.status === '已评估';
        if (filters.state === 'evaluated' && !bothEvaluated) return false;
        if (filters.state === 'pending' && (baselineMissing || targetMissing || bothEvaluated)) return false;
        if (filters.state === 'missing' && !(baselineMissing || targetMissing)) return false;
        return true;
      });
      const scope = { ...report.scope, unfiltered_aligned_stored_group_count: report.rows.length,
        filtered_group_count: rows.length };
      return { ...report, schema: 'subhub.group-health-history-review.v2', version: 2,
        scope, filters, rows };
    }

    function historyReviewCsv(data) {
      const columns = ['baseline_name', 'target_name', 'baseline_template', 'target_template',
        'baseline_saved_at_utc', 'target_saved_at_utc', 'baseline_observed_at_utc', 'target_observed_at_utc',
        'same_template', 'same_stored_scope', 'filtered_group_count', 'unfiltered_aligned_stored_group_count',
        'filter_group_type', 'filter_availability', 'filter_state', 'filter_group_query',
        'group', 'group_type', 'baseline_status', 'target_status',
        'baseline_health_percent', 'target_health_percent', 'health_percentage_points_delta',
        'baseline_healthy_sources', 'target_healthy_sources', 'healthy_sources_delta',
        'baseline_assessed_sources', 'target_assessed_sources', 'assessed_sources_delta',
        'baseline_unknown_sources', 'target_unknown_sources', 'unknown_sources_delta', 'difference_unavailable_reason'];
      const rows = data.rows.map(row => [data.baseline.name, data.target.name, data.baseline.template,
        data.target.template, data.baseline.saved_at_utc, data.target.saved_at_utc,
        data.baseline.observed_at_utc, data.target.observed_at_utc, data.scope.same_template,
        data.scope.same_stored_scope, data.scope.filtered_group_count, data.scope.unfiltered_aligned_stored_group_count,
        data.filters.group_type, data.filters.availability, data.filters.state, data.filters.query,
        row.group, row.group_type, row.baseline.status, row.target.status,
        row.baseline.health_percent, row.target.health_percent, row.changes.health_percentage_points.delta,
        row.baseline.healthy_sources, row.target.healthy_sources, row.changes.healthy_sources.delta,
        row.baseline.assessed_sources, row.target.assessed_sources, row.changes.assessed_sources.delta,
        row.baseline.unknown_sources, row.target.unknown_sources, row.changes.unknown_sources.delta,
        [...new Set(Object.values(row.changes).map(change => change.unavailable_reason).filter(Boolean))].join('；')]
        .map(csvCell).join(','));
      return `\ufeff${columns.join(',')}\r\n${rows.join('\r\n')}\r\n`;
    }

    function exportHistoryReview(format, button) {
      if (!ready(button) || !['json', 'csv'].includes(format) || !historyUnchanged()) {
        reviewStatus.textContent = '本机历史已变化或无法核对；未导出过期复盘包，请重新读取。';
        return;
      }
      const data = filteredHistoryReviewData();
      if (!data) {
        reviewStatus.textContent = '请选择不同的基准与目标历史，并修正无效复盘筛选。';
        return;
      }
      if (!data.rows.length) {
        reviewStatus.textContent = '当前复盘筛选没有命中组；未生成空文件。';
        return;
      }
      try {
        const started = downloadExport(format, data, 'subhub-group-health-history-review', historyReviewCsv);
        reviewStatus.textContent = started
          ? `已发起复盘 ${format.toUpperCase()} 下载 · 命中 ${data.rows.length}/${data.scope.unfiltered_aligned_stored_group_count} 组；文件含历史名称、组名和筛选词，请确认接收方。`
          : '当前浏览器不支持复盘文件下载。';
      } catch {
        reviewStatus.textContent = '复盘导出失败；本机历史未更改，请检查浏览器下载权限后重试。';
      }
    }

    function compareEntries() {
      const from = entries.find(entry => entry.name === baseline.value);
      const to = entries.find(entry => entry.name === target.value);
      if (!from || !to || from === to) return;
      const review = filteredHistoryReviewData();
      if (!review) {
        output.replaceChildren();
        reviewFilterStatus.textContent = '复盘筛选无效；请修正搜索文本或选项。';
        return;
      }
      const visibleKeys = new Set(review.rows.map(row => `${row.group_type}:${row.group}`));
      const byKey = entry => new Map(entry.groups.map(group => [`${group.group_type}:${group.group}`, group]));
      const before = byKey(from);
      const after = byKey(to);
      const keys = [...new Set([...before.keys(), ...after.keys()])];
      output.replaceChildren();
      const baselineTemplate = REPORT_TEMPLATES.get(from.template)?.label || from.template;
      const targetTemplate = REPORT_TEMPLATES.get(to.template)?.label || to.template;
      const sameTemplate = from.template === to.template;
      const sameStoredScope = sameTemplate && from.omitted_groups === to.omitted_groups &&
        before.size === after.size && keys.every(keyName => before.has(keyName) === after.has(keyName));
      const scopeSummary = create('li');
      scopeSummary.className = 'source-card-history-comparison-scope';
      scopeSummary.dataset.sourceCardRead = 'comparison-history-scope';
      const scopeHeading = create('strong');
      scopeHeading.textContent = sameStoredScope ? '比较范围一致' : '比较范围提示';
      const scopeDetails = create('span');
      const baselineScope = `基准 ${baselineTemplate}（已存档 ${before.size} 组、另省略 ${from.omitted_groups} 组）`;
      const targetScope = `目标 ${targetTemplate}（已存档 ${after.size} 组、另省略 ${to.omitted_groups} 组）`;
      const sharedGroups = [...before.keys()].filter(keyName => after.has(keyName)).length;
      const baselineOnly = [...before.keys()].filter(keyName => !after.has(keyName)).length;
      const targetOnly = [...after.keys()].filter(keyName => !before.has(keyName)).length;
      scopeDetails.textContent = `${baselineScope} → ${targetScope} · 共同已存档组 ${sharedGroups} · 基准独有 ${baselineOnly} · 目标独有 ${targetOnly}。筛选显示 ${review.rows.length}/${keys.length} 个对齐组。不同模板、组集合或省略数只表示留存范围有差异，不代表完整库存差异；未知组不补零。`;
      scopeSummary.append(scopeHeading, scopeDetails);
      output.appendChild(scopeSummary);
      for (const keyName of keys) {
        if (!visibleKeys.has(keyName)) continue;
        const left = before.get(keyName);
        const right = after.get(keyName);
        const heading = create('strong');
        const item = create('li');
        heading.textContent = `${right?.group || left.group} · ${right?.group_type || left.group_type}`;
        const leftValue = left?.current;
        const rightValue = right?.current;
        const details = create('span');
        const label = value => !value ? '本快照未存档此组（可能未包含或省略，原因不可区分）' : value.status === '已评估'
          ? `${value.health_percent}%（健康 ${value.healthy_sources}/${value.assessed_sources}，待评估 ${value.unknown_sources}）`
          : value.status === '缺测' ? '缺测' : `待评估（健康 ${value.healthy_sources}/${value.assessed_sources}，待评估 ${value.unknown_sources}）`;
        const delta = create('span');
        if (leftValue && rightValue && leftValue.status === '已评估' && rightValue.status === '已评估') {
          const points = rightValue.health_percent - leftValue.health_percent;
          const signed = value => value > 0 ? `+${value}` : String(value);
          const templateCaveat = sameTemplate ? '' : ' · 两模板范围不同，变化仅供同名已存档组局部参考';
          delta.textContent = `变化 · 健康率 ${signed(points)} 个百分点 · 健康 ${signed(rightValue.healthy_sources - leftValue.healthy_sources)} · 已评估 ${signed(rightValue.assessed_sources - leftValue.assessed_sources)} · 待评估 ${signed(rightValue.unknown_sources - leftValue.unknown_sources)}${templateCaveat}`;
        } else if (leftValue && rightValue) delta.textContent = '变化 · 至少一侧待评估或缺测，健康率差值不计算。';
        else delta.textContent = `变化 · ${left ? '目标' : '基准'}侧没有该组的已存档数据，不按零值计算。`;
        details.textContent = `基准 · ${label(leftValue)} → 目标 · ${label(rightValue)}`;
        item.append(heading, details, delta);
        output.appendChild(item);
      }
      if (from.omitted_groups || to.omitted_groups) {
        const note = create('li');
        note.textContent = `存档范围有限：基准省略 ${from.omitted_groups} 组、目标省略 ${to.omitted_groups} 组；受每份最多 32 组限制，未保存组名无法对齐。`;
        output.appendChild(note);
      }
      status.textContent = `已比较“${from.name}”与“${to.name}” · 筛选 ${review.rows.length}/${keys.length} 个已存档组键；健康率仅在双方均已评估时计算，缺组不当作零。${sameStoredScope ? '' : ' 请同时阅读范围提示，不能据此推断未存档组。'}`;
    }

    save.addEventListener('click', () => {
      const entry = capture();
      const clean = safeReportTemplateName(name.value);
      if (!ready(save) || !entry || !clean) return;
      if (entries.some(item => item.name.toLocaleLowerCase() === clean.toLocaleLowerCase())) {
        status.textContent = '历史名称重复，请换一个名称。';
        return;
      }
      write([...entries, entry].slice(-REPORT_COMPARISON_HISTORY_LIMIT), clean, `已保存“${clean}”到本机对比历史。`);
    });
    list.addEventListener('change', () => {
      if (!ready(list)) return;
      name.value = '';
      resetSnapshotSharing();
      output.replaceChildren();
      historyReviewHasRendered = false;
      refresh();
    });
    for (const select of [baseline, target]) select.addEventListener('change', () => {
      if (!ready(select)) return;
      output.replaceChildren();
      historyReviewHasRendered = false;
      reviewFavoriteFeedback = '';
      pendingReviewFavoriteDelete = '';
      refresh();
    });
    compare.addEventListener('click', () => {
      if (!ready(compare)) return;
      historyReviewHasRendered = true;
      compareEntries();
    });
    for (const control of [reviewSearch, reviewGroupType, reviewAvailability, reviewState]) {
      for (const eventName of control === reviewSearch ? ['input', 'change'] : ['change']) {
        control.addEventListener(eventName, () => {
          if (!ready(control)) return;
          reviewFavoriteFeedback = '';
          pendingReviewFavoriteDelete = '';
          refresh();
          if (historyReviewHasRendered) compareEntries();
        });
      }
    }
    reviewFilterReset.addEventListener('click', () => {
      if (!ready(reviewFilterReset)) return;
      reviewSearch.value = '';
      reviewGroupType.value = reviewAvailability.value = reviewState.value = 'all';
      reviewFavoriteFeedback = '';
      pendingReviewFavoriteDelete = '';
      refresh();
      if (historyReviewHasRendered) compareEntries();
      reviewSearch.focus();
    });
    reviewFavoriteName.addEventListener('input', () => {
      if (!current() || !reviewFavoriteName.isConnected) return;
      pendingReviewFavoriteDelete = '';
      reviewFavoriteFeedback = '';
      refresh();
    });
    reviewFavoriteList.addEventListener('change', () => {
      if (!ready(reviewFavoriteList)) return;
      pendingReviewFavoriteDelete = '';
      reviewFavoriteFeedback = '';
      refresh();
    });
    reviewFavoriteSave.addEventListener('click', () => {
      if (!ready(reviewFavoriteSave) || !historyUnchanged()) return;
      const clean = safeReportTemplateName(reviewFavoriteName.value);
      const filters = historyReviewFilters();
      const hasPair = baseline.value !== target.value && entries.some(entry => entry.name === baseline.value) &&
        entries.some(entry => entry.name === target.value);
      const data = hasPair ? filteredHistoryReviewData() : null;
      if (!clean || clean !== reviewFavoriteName.value.trim() || !filters || !data ||
          reviewFavoriteEntries.some(item => item.name.toLocaleLowerCase() === clean.toLocaleLowerCase()) ||
          reviewFavoriteEntries.length >= REPORT_HISTORY_REVIEW_FAVORITES_LIMIT) {
        reviewFavoriteFeedback = '请提供未重复且有效的名称，选择不同历史并确保复盘筛选有效；未保存收藏。';
        refresh();
        return;
      }
      const favorite = { name: clean, baseline: baseline.value, target: target.value, filters };
      if (writeHistoryReviewFavorites([...reviewFavoriteEntries, favorite], clean,
        `已收藏“${clean}”复盘条件；只保存历史名称与筛选，不复制快照数据。`)) {
        reviewFavoriteName.value = '';
      }
    });
    reviewFavoriteApply.addEventListener('click', applyHistoryReviewFavorite);
    reviewFavoriteDelete.addEventListener('click', () => {
      const favorite = reviewFavoriteEntries.find(item => item.name === reviewFavoriteList.value);
      if (!ready(reviewFavoriteDelete) || !favorite) return;
      if (pendingReviewFavoriteDelete !== favorite.name) {
        pendingReviewFavoriteDelete = favorite.name;
        reviewFavoriteFeedback = `将删除“${favorite.name}”收藏；再次确认后只移除本机条件记录。按 Esc 可取消。`;
        refresh();
        reviewFavoriteDelete.focus();
        return;
      }
      writeHistoryReviewFavorites(reviewFavoriteEntries.filter(item => item !== favorite), '',
        `已删除“${favorite.name}”复盘收藏；历史快照和筛选内容未更改。`);
    });
    reviewFavoriteShareReview.addEventListener('change', () => {
      if (!ready(reviewFavoriteShareReview)) return;
      if (!reviewFavoriteShareReview.checked) reviewFavoriteShareCode.value = '';
      reviewFavoriteTransferFeedback = reviewFavoriteShareReview.checked
        ? '已确认分享范围；生成前仍会核对当前账号本机收藏。'
        : '已取消分享确认；不会生成分享包。';
      refresh();
    });
    reviewFavoriteShare.addEventListener('click', () => exportReviewFavoriteShare(reviewFavoriteShare));
    reviewFavoriteImport.addEventListener('input', () => {
      if (!current() || !reviewFavoriteImport.isConnected) return;
      reviewFavoriteTransferPreviewData = null;
      reviewFavoriteTransferPreview.replaceChildren();
      reviewFavoriteTransferFeedback = '分享包已更改；请重新验证并预览，尚未写入。';
      refresh();
    });
    reviewFavoriteImportConflict.addEventListener('change', () => {
      if (!ready(reviewFavoriteImportConflict)) return;
      reviewFavoriteTransferPreviewData = null;
      reviewFavoriteTransferPreview.replaceChildren();
      reviewFavoriteTransferFeedback = '同名取舍已更改；请重新预览后确认。';
      refresh();
    });
    reviewFavoriteImportPreviewButton.addEventListener('click', () => previewReviewFavoriteImport(reviewFavoriteImportPreviewButton));
    reviewFavoriteImportApplyButton.addEventListener('click', () => applyReviewFavoriteImport(reviewFavoriteImportApplyButton));
    compareSeries.addEventListener('click', renderHistorySeries);
    seriesJson.addEventListener('click', () => exportHistorySeries('json'));
    seriesCsv.addEventListener('click', () => exportHistorySeries('csv'));
    for (const control of [managementSearch, managementTemplate, managementCoverage, managementGroupStatus,
      managementMinimumHealth, managementMaximumHealth, managementDateBasis, managementFrom, managementTo]) {
      for (const eventName of control === managementSearch ? ['input', 'change'] : ['change', 'input']) {
        control.addEventListener(eventName, () => {
          if (!ready(control)) return;
          if (control === managementFrom || control === managementTo || control === managementDateBasis) managementWindow.value = 'custom';
          pendingManagement = '';
          renderHistoryManagement();
          control.focus();
        });
      }
    }
    managementWindow.addEventListener('change', () => {
      if (!ready(managementWindow)) return;
      if (managementWindow.value === 'custom') {
        managementFrom.focus();
        managementStatus.textContent = '设置自定义 UTC 日期；已有批量选择保持不变。';
        return;
      }
      if (managementWindow.value === 'all') {
        managementFrom.value = managementTo.value = '';
        pendingManagement = '';
        renderHistoryManagement('已清除日期范围；现有多维条件和批量选择保留。');
        return;
      }
      const days = Number(managementWindow.value);
      const timestamps = entries.map(entry => Date.parse(managementDateBasis.value === 'saved_at_utc'
        ? entry.saved_at_utc : entry.current.observed_at_utc || '')).filter(Number.isFinite);
      if (![7, 30].includes(days) || !timestamps.length) {
        managementWindow.value = 'all';
        managementStatus.textContent = '所选日期依据没有有效 UTC 时间；未更改筛选。';
        return;
      }
      const latest = Math.floor(Math.max(...timestamps) / DAY) * DAY;
      managementFrom.value = new Date(latest - (days - 1) * DAY).toISOString().slice(0, 10);
      managementTo.value = new Date(latest).toISOString().slice(0, 10);
      pendingManagement = '';
      renderHistoryManagement(`已按最新有效 ${managementDateBasis.value === 'saved_at_utc' ? '保存' : '观察'}日期设置 ${days} 日范围；筛选隐藏的选择仍保留。`);
      managementFrom.focus();
    });
    managementFilterClear.addEventListener('click', () => {
      if (!ready(managementFilterClear)) return;
      managementSearch.value = '';
      managementTemplate.value = managementCoverage.value = managementGroupStatus.value = 'all';
      managementMinimumHealth.value = managementMaximumHealth.value = '';
      managementDateBasis.value = 'saved_at_utc';
      managementFrom.value = managementTo.value = '';
      managementWindow.value = 'all';
      pendingManagement = '';
      renderHistoryManagement('已清除本机历史筛选；批量选择保持不变。');
      managementSearch.focus();
    });
    managementSelectAll.addEventListener('click', () => {
      const filters = historyManagementFilterData();
      if (!ready(managementSelectAll) || !filters) return;
      const visibleEntries = entries.filter(entry => historyManagementMatches(entry, filters));
      for (const entry of visibleEntries) managedNames.add(entry.name);
      pendingManagement = '';
      renderHistoryManagement(`已选择当前筛选的 ${visibleEntries.length} 份历史；筛选隐藏的既有选择保留。`);
    });
    managementInvert.addEventListener('click', () => {
      const filters = historyManagementFilterData();
      if (!ready(managementInvert) || !filters) return;
      const visibleEntries = entries.filter(entry => historyManagementMatches(entry, filters));
      for (const entry of visibleEntries) {
        if (managedNames.has(entry.name)) managedNames.delete(entry.name);
        else managedNames.add(entry.name);
      }
      pendingManagement = '';
      renderHistoryManagement(`已反选当前筛选的 ${visibleEntries.length} 份历史；筛选隐藏的选择保持不变。`);
      managementInvert.focus();
    });
    managementClear.addEventListener('click', () => {
      if (!ready(managementClear)) return;
      managedNames.clear();
      pendingManagement = '';
      renderHistoryManagement('已清除批量管理选择；本机历史未更改。');
    });
    managementDelete.addEventListener('click', () => {
      const selectedEntries = selectedManagedEntries();
      if (!ready(managementDelete) || !selectedEntries.length || !historyUnchanged()) return;
      const names = selectedEntries.map(entry => entry.name).sort();
      const signature = JSON.stringify(names);
      if (pendingManagement !== signature) {
        pendingManagement = signature;
        renderHistoryManagement(`将删除 ${selectedEntries.length} 份已勾选历史；再次确认执行，按 Esc 可取消。`);
        managementDelete.focus();
        return;
      }
      const selectedSet = new Set(names);
      const next = entries.filter(entry => !selectedSet.has(entry.name));
      if (write(next, '', `已删除 ${selectedEntries.length} 份所选历史；趋势预设保持不变。`, true)) {
        managedNames.clear();
        pendingManagement = '';
        renderHistoryManagement('已批量删除所选历史；其它本机设置保持不变。');
      }
    });
    managementCancel.addEventListener('click', () => {
      if (!ready(managementCancel)) return;
      pendingManagement = '';
      renderHistoryManagement('已取消批量删除；历史未更改。');
      managementDelete.focus();
    });
    managementUndo.addEventListener('click', () => {
      if (!ready(managementUndo) || !historyDeletionUndo) return;
      if (!pendingManagementUndo) {
        pendingManagementUndo = true;
        renderHistoryManagement();
        managementUndo.focus();
        return;
      }
      undoRecentHistoryDeletion();
    });
    managementUndoCancel.addEventListener('click', () => {
      if (!ready(managementUndoCancel)) return;
      pendingManagementUndo = false;
      renderHistoryManagement('已取消撤销；本机历史保持删除后的状态。');
      managementUndo.focus();
    });
    remove.addEventListener('click', () => {
      const entry = selected();
      if (!ready(remove) || !entry) return;
      if (pending !== `remove:${entry.name}`) {
        pending = `remove:${entry.name}`;
        refresh(`再次确认删除“${entry.name}”。`);
        return;
      }
      write(entries.filter(item => item !== entry), '', `已删除“${entry.name}”。`, true);
    });
    clear.addEventListener('click', () => {
      if (!ready(clear)) return;
      if (pending !== 'clear') {
        pending = 'clear';
        refresh('再次确认清空所有本机对比历史。');
        return;
      }
      write([], '', '已清空本机对比历史；已导出的文件不受影响。', true);
    });
    exportWindow.addEventListener('change', () => {
      if (!ready(exportWindow)) return;
      refresh(exportWindow.value === 'custom' ? '已切换自定义 UTC 日期导出范围；选择日期后才可下载。' : '已更新历史导出时间范围。');
    });
    exportDateBasis.addEventListener('change', () => {
      if (ready(exportDateBasis)) refresh(exportDateBasis.value === 'observed_at_utc'
        ? '已按快照观察 UTC 日期筛选；观察时间未知的快照会排除。' : '已按本机保存 UTC 日期筛选。');
    });
    for (const input of [exportFrom, exportTo]) {
      for (const eventName of ['input', 'change']) input.addEventListener(eventName, () => {
        if (ready(input)) refresh(historyExportFilters()
          ? '已按包含端点的 UTC 日期范围筛选历史导出。'
          : 'UTC 日期范围无效；自定义范围须输入有效日期且开始不晚于结束。');
      });
    }
    exportGranularity.addEventListener('change', () => { if (ready(exportGranularity)) refresh('已更新历史导出粒度；默认按组明细保留兼容格式。'); });
    exportTemplate.addEventListener('change', () => { if (ready(exportTemplate)) refresh('已按报告模板过滤历史导出。'); });
    exportStatusFilter.addEventListener('change', () => { if (ready(exportStatusFilter)) refresh('已按组状态过滤历史导出。'); });
    exportCoverage.addEventListener('change', () => { if (ready(exportCoverage)) refresh('已按分组观测覆盖筛选历史导出；待评估与缺测保持不同状态。'); });
    exportGroup.addEventListener('input', () => { if (ready(exportGroup)) refresh('已按组名过滤历史导出。'); });
    for (const input of [exportMinimumHealth, exportMaximumHealth]) {
      for (const eventName of ['input', 'change']) input.addEventListener(eventName, () => {
        if (ready(input)) refresh(historyExportFilters()
          ? '已按组健康率边界过滤历史导出；待评估和缺测组不计作 0%。'
          : '健康率范围无效；请输入 0–100 且最小值不大于最大值。');
      });
    }
    exportJson.addEventListener('click', () => exportHistory('json', exportJson));
    exportCsv.addEventListener('click', () => exportHistory('csv', exportCsv));
    for (const [format, button] of reviewExports) {
      button.addEventListener('click', () => exportHistoryReview(format, button));
    }
    name.addEventListener('input', () => { pending = ''; refresh(); });
    shareReview.addEventListener('change', () => {
      snapshotGeneration++;
      generatedSnapshot = '';
      snapshotCode.value = '';
      refresh();
    });
    generateSnapshot.addEventListener('click', () => {
      const entry = selected();
      if (!ready(generateSnapshot) || !entry || !shareReview.checked || !historyUnchanged()) return;
      const code = HEALTH_SNAPSHOT_PREFIX + encodeURIComponent(JSON.stringify(snapshotPayload(entry)));
      if (!parseSnapshot(code)) {
        snapshotStatus.textContent = '此快照无法分享或超过 48 KiB，请改用其他快照。';
        return;
      }
      snapshotCode.value = code;
      snapshotGeneration++;
      generatedSnapshot = JSON.stringify(snapshotPayload(entry));
      snapshotStatus.textContent = '已生成快照分享码；包含组名与健康汇总，发出后无法撤回。';
      refresh();
      snapshotCode.focus();
      snapshotCode.select?.();
    });
    copySnapshot.addEventListener('click', async () => {
      const entry = selected();
      const code = snapshotCode.value;
      const generation = snapshotGeneration;
      if (!ready(copySnapshot) || !entry || !shareReview.checked || !historyUnchanged() ||
          generatedSnapshot !== JSON.stringify(snapshotPayload(entry)) || code !== HEALTH_SNAPSHOT_PREFIX + encodeURIComponent(generatedSnapshot)) return;
      try {
        await globalThis.navigator.clipboard.writeText(code);
        if (ready(copySnapshot) && snapshotCode.value === code && generation === snapshotGeneration) snapshotStatus.textContent = '已复制快照码；复制成功不代表对方已接收。';
      } catch {
        if (!ready(copySnapshot) || snapshotCode.value !== code || generation !== snapshotGeneration) return;
        snapshotCode.focus();
        snapshotCode.select?.();
        snapshotStatus.textContent = '剪贴板不可用，请手动复制已选中的快照码。';
      }
    });
    snapshotInput.addEventListener('input', () => {
      receivedSnapshot = null;
      snapshotPreview.replaceChildren();
      snapshotStatus.textContent = '内容已更改，请重新预览。';
      refresh();
    });
    previewSnapshot.addEventListener('click', () => {
      if (!ready(previewSnapshot)) return;
      const code = String(snapshotInput.value || '').trim();
      const data = parseSnapshot(code);
      receivedSnapshot = null;
      snapshotPreview.replaceChildren();
      if (!data) snapshotStatus.textContent = '快照码无效、数据不一致或超过 48 KiB；本机历史未更改。';
      else {
        receivedSnapshot = { code, data };
        showSnapshotPreview(snapshotPreview, data);
        snapshotStatus.textContent = '已预览收到的健康摘要；请核对组名、观察时间和健康计数，另取本机名称再确认保存。';
      }
      refresh();
    });
    importName.addEventListener('input', () => refresh());
    importSnapshot.addEventListener('click', () => {
      if (!ready(importSnapshot) || !receivedSnapshot) return;
      const code = String(snapshotInput.value || '').trim();
      if (code !== receivedSnapshot.code || !parseSnapshot(code)) {
        receivedSnapshot = null;
        snapshotStatus.textContent = '快照码已变化，请重新预览。';
        refresh();
        return;
      }
      const title = safeReportTemplateName(importName.value);
      if (write([...entries, snapshotEntry(receivedSnapshot.data, title)], title, `已接收“${title}”到本机历史；未请求服务端。`)) {
        snapshotInput.value = '';
        importName.value = '';
        list.focus();
      }
    });
    archiveExportReview.addEventListener('change', () => {
      if (!ready(archiveExportReview)) return;
      archiveStatus.textContent = archiveExportReview.checked
        ? '已确认归档包含历史名称和组名；尚未下载。'
        : '未确认敏感内容；归档下载保持禁用。';
      refresh();
    });
    archiveExport.addEventListener('click', () => exportHistoryArchive(archiveExport));
    archiveDiffExportReview.addEventListener('change', () => {
      if (!ready(archiveDiffExportReview)) return;
      archiveDiffExportStatus.textContent = archiveDiffExportReview.checked
        ? '已确认差异文件可能包含历史名称、组名和健康汇总；尚未下载。'
        : '未确认差异敏感内容；差异下载保持禁用。';
      refresh();
    });
    for (const [format, button] of archiveDiffExports) {
      button.addEventListener('click', () => exportHistoryArchiveDiff(format, button));
    }
    archiveFile.addEventListener('change', () => { void readHistoryArchiveFile(); });
    archiveInput.addEventListener('input', () => {
      if (!ready(archiveInput)) return;
      archivePreviewData = null;
      archiveConflictChoices.clear();
      archivePreview.replaceChildren();
      archiveDiffExportReview.checked = false;
      archiveDiffExportStatus.textContent = '';
      archiveStatus.textContent = '归档内容已更改；请重新验证并预览。';
      refresh();
    });
    archiveConflict.addEventListener('change', () => {
      if (!ready(archiveConflict)) return;
      archivePreviewData = null;
      archiveConflictChoices.clear();
      archivePreview.replaceChildren();
      archiveDiffExportReview.checked = false;
      archiveDiffExportStatus.textContent = '';
      archiveStatus.textContent = '同名处理方式已更改；请重新预览后确认。';
      refresh();
    });
    archivePreviewButton.addEventListener('click', renderHistoryArchivePreview);
    archiveApplyButton.addEventListener('click', () => {
      if (!ready(archiveApplyButton) || !historyArchivePreviewCurrent()) return;
      if (!historyUnchanged()) {
        archiveStatus.textContent = '本机历史在预览后发生变化；旧预览已作废，请重新核对。';
        refresh();
        return;
      }
      const preview = archivePreviewData;
      const imported = preview.added + preview.replaced;
      const message = `已导入 ${imported} 份历史（新增 ${preview.added}、替换 ${preview.replaced}、保留本机同名 ${preview.kept}）；本机历史一次写入，未请求服务端。`;
      if (write(preview.next, list.value, message)) {
        archiveInput.value = '';
        archiveFile.value = '';
        archiveExportReview.checked = false;
        archiveDiffExportReview.checked = false;
        archiveDiffExportStatus.textContent = '';
        archiveStatus.textContent = message;
        refresh();
        archiveStatus.focus?.();
      }
    });
    for (const input of [healthAnomalyMinimumSamples, healthAnomalyMinimumDeviation, healthAnomalyMadScore,
      healthAnomalyIqrMultiplier]) {
      for (const eventName of ['input', 'change']) input.addEventListener(eventName, () => {
        if (!ready(input)) return;
        const next = healthAnomalySettingsDraft();
        healthAnomalyTemplateFeedback = '';
        healthAnomalySettingsFeedback = next
          ? JSON.stringify(next) === JSON.stringify(healthAnomalySettings)
            ? '阈值与已保存设置相同。'
            : '阈值草稿有效；保存后重算当前图表，取消输入不会更改偏好。'
          : '阈值无效；检查每项范围、精度和浏览器数字输入，图表保持当前规则。';
        healthAnomalySettingsStatus.textContent = healthAnomalySettingsFeedback;
        renderHealthAnomalyTemplates();
      });
    }
    healthAnomalyTemplateName.addEventListener('input', () => {
      if (!current() || !healthAnomalyTemplateName.isConnected) return;
      pendingHealthAnomalyTemplateDelete = '';
      healthAnomalyTemplateFeedback = '';
      renderHealthAnomalyTemplates();
    });
    healthAnomalyTemplate.addEventListener('change', () => {
      if (!ready(healthAnomalyTemplate)) return;
      pendingHealthAnomalyTemplateDelete = '';
      healthAnomalyTemplateFeedback = '';
      renderHealthAnomalyTemplates();
    });
    healthAnomalyTemplateVersionName.addEventListener('change', () => {
      if (!ready(healthAnomalyTemplateVersionName)) return;
      healthAnomalyTemplateVersionCompared = false;
      pendingHealthAnomalyTemplateRestore = '';
      healthAnomalyTemplateVersionFeedback = '模板选择已更改；请重新比较后再恢复。';
      renderHealthAnomalyTemplateVersions();
    });
    healthAnomalyTemplateVersion.addEventListener('change', () => {
      if (!ready(healthAnomalyTemplateVersion)) return;
      healthAnomalyTemplateVersionCompared = false;
      pendingHealthAnomalyTemplateRestore = '';
      healthAnomalyTemplateVersionFeedback = '历史版本选择已更改；请重新比较后再恢复。';
      renderHealthAnomalyTemplateVersions();
    });
    healthAnomalyTemplateVersionCompare.addEventListener('click', compareSelectedHealthAnomalyTemplateVersion);
    healthAnomalyTemplateVersionRestore.addEventListener('click', restoreSelectedHealthAnomalyTemplateVersion);
    healthAnomalyTemplateExport.addEventListener('click', () => exportHealthAnomalyTemplateTransfer(healthAnomalyTemplateExport));
    healthAnomalyTemplateFile.addEventListener('change', () => { void readHealthAnomalyTemplateFile(); });
    healthAnomalyTemplateImport.addEventListener('input', () => {
      if (!current() || !healthAnomalyTemplateImport.isConnected) return;
      healthAnomalyTemplateFileReadGeneration++;
      healthAnomalyTemplateTransferPreviewData = null;
      healthAnomalyTemplatePreview.replaceChildren();
      healthAnomalyTemplateTransferFeedback = '模板 JSON 已更改；请重新验证并预览。';
      renderHealthAnomalyTemplateTransfer();
    });
    healthAnomalyTemplateConflict.addEventListener('change', () => {
      if (!ready(healthAnomalyTemplateConflict)) return;
      healthAnomalyTemplateTransferPreviewData = null;
      healthAnomalyTemplatePreview.replaceChildren();
      healthAnomalyTemplateTransferFeedback = '同名处理已更改；请重新预览后确认。';
      renderHealthAnomalyTemplateTransfer();
    });
    healthAnomalyTemplatePreviewButton.addEventListener('click', () => previewHealthAnomalyTemplateTransfer(healthAnomalyTemplatePreviewButton));
    healthAnomalyTemplateApplyImport.addEventListener('click', () => applyHealthAnomalyTemplateTransfer(healthAnomalyTemplateApplyImport));
    healthAnomalyTemplateSave.addEventListener('click', () => {
      if (!ready(healthAnomalyTemplateSave)) return;
      const nameValue = safeReportTemplateName(healthAnomalyTemplateName.value);
      const settings = healthAnomalySettingsDraft();
      if (!nameValue || nameValue !== healthAnomalyTemplateName.value.trim() || !settings ||
          HEALTH_TREND_ANOMALY_BUILTINS.some(item => item.name.toLocaleLowerCase() === nameValue.toLocaleLowerCase()) ||
          healthAnomalyTemplateEntries.some(item => item.name.toLocaleLowerCase() === nameValue.toLocaleLowerCase()) ||
          healthAnomalyTemplateEntries.length >= HEALTH_TREND_ANOMALY_TEMPLATES_LIMIT) {
        healthAnomalyTemplateFeedback = '请填写未重复名称并校验四项阈值；未保存模板。';
        renderHealthAnomalyTemplates();
        return;
      }
      const next = [...healthAnomalyTemplateEntries, { name: nameValue, settings }];
      writeHealthAnomalyTemplates(next, `custom:${nameValue}`,
        `已保存“${nameValue}”阈值模板；当前分析规则未改变。`);
    });
    healthAnomalyTemplateApply.addEventListener('click', () => {
      const selected = selectedHealthAnomalyTemplate();
      if (!ready(healthAnomalyTemplateApply) || !selected) return;
      if (!selected.builtin) {
        try {
          if (globalThis.localStorage.getItem(anomalyTemplatesKey) !== healthAnomalyTemplateSnapshot) {
            readHealthAnomalyTemplates('检测到其他标签页更改阈值模板；已载入最新内容，未应用旧模板。');
            renderHealthAnomalyTemplates();
            return;
          }
        } catch {
          readHealthAnomalyTemplates('无法核对本机阈值模板；未应用。');
          renderHealthAnomalyTemplates();
          return;
        }
      }
      healthAnomalyMinimumSamples.value = String(selected.settings.minimumSamples);
      healthAnomalyMinimumDeviation.value = String(selected.settings.minimumDeviation);
      healthAnomalyMadScore.value = String(selected.settings.modifiedMadScore);
      healthAnomalyIqrMultiplier.value = String(selected.settings.iqrMultiplier);
      healthAnomalySettingsFeedback = `已载入“${selected.name}”为阈值草稿；点击保存并重算后才会应用。`;
      healthAnomalySettingsStatus.textContent = healthAnomalySettingsFeedback;
      healthAnomalyTemplateFeedback = `“${selected.name}”已载入；仅更新草稿，尚未保存或重算。`;
      healthAnomalyTemplateStatus.textContent = healthAnomalyTemplateFeedback;
      healthAnomalySettingsDraft();
      renderHealthAnomalyTemplates();
      renderHealthTrend();
      healthAnomalyMinimumSamples.focus();
    });
    healthAnomalyTemplateDelete.addEventListener('click', () => {
      const selected = selectedHealthAnomalyTemplate();
      if (!ready(healthAnomalyTemplateDelete) || !selected || selected.builtin) return;
      if (pendingHealthAnomalyTemplateDelete !== selected.name) {
        pendingHealthAnomalyTemplateDelete = selected.name;
        healthAnomalyTemplateFeedback = `将删除“${selected.name}”自定义阈值模板；再次确认后不可撤销。按 Esc 可取消。`;
        renderHealthAnomalyTemplates();
        healthAnomalyTemplateDelete.focus();
        return;
      }
      writeHealthAnomalyTemplates(healthAnomalyTemplateEntries.filter(item => item.name !== selected.name),
        'builtin:balanced', `已删除“${selected.name}”阈值模板；已保存阈值不变。`);
    });
    healthAnomalySave.addEventListener('click', () => {
      if (!ready(healthAnomalySave)) return;
      const next = healthAnomalySettingsDraft();
      if (!next) {
        healthAnomalySettingsFeedback = '阈值无效；偏好和图表未更改。';
        healthAnomalySettingsStatus.textContent = healthAnomalySettingsFeedback;
        return;
      }
      saveHealthAnomalySettings(next, healthAnomalySave, '已保存并应用本机异常阈值；趋势 v4 文件保持原格式。');
    });
    healthAnomalyReset.addEventListener('click', () => {
      if (!ready(healthAnomalyReset)) return;
      saveHealthAnomalySettings({ ...HEALTH_TREND_ANOMALY_DEFAULTS }, healthAnomalyReset,
        '已恢复并保存默认异常阈值；当前趋势已按默认规则重算。');
    });
    healthGroup.addEventListener('change', () => {
      if (!ready(healthGroup)) return;
      healthTrendExportStatus.textContent = '趋势分组已更新；下载只会包含当前组。';
      renderHealthTrend();
      renderTrendPresets();
    });
    healthWindow.addEventListener('change', () => {
      if (!ready(healthWindow)) return;
      healthTrendExportStatus.textContent = '趋势时间窗已更新；下载只会包含当前范围。';
      renderHealthTrend();
      renderTrendPresets();
    });
    healthSampleLimit.addEventListener('change', () => {
      if (!ready(healthSampleLimit)) return;
      healthTrendExportStatus.textContent = '趋势样本上限已更新；统计和下载仅使用所选的最新样本数。';
      renderHealthTrend();
    });
    healthPeriodWindow.addEventListener('change', () => {
      if (!ready(healthPeriodWindow)) return;
      renderHealthTrend();
      renderTrendPresets();
    });
    healthMetric.addEventListener('change', () => {
      if (!ready(healthMetric)) return;
      healthTrendExportStatus.textContent = '趋势指标已更新；导出将只包含当前组和时间窗。';
      renderHealthTrend();
      renderTrendPresets();
    });
    for (const control of [healthStateFilter, healthMinimum, healthMaximum, healthFrom, healthTo, healthTemplate]) {
      for (const eventName of ['input', 'change']) control.addEventListener(eventName, () => {
        if (!ready(control)) return;
        healthTrendExportStatus.textContent = '趋势分析过滤已更新；图表、统计、逐点表格与 JSON/CSV 共用当前筛选。';
        renderHealthTrend();
        renderTrendPresets();
      });
    }
    for (const control of [trendPresetCompareSearch, trendPresetCompareMetric, trendPresetCompareDirection,
      trendPresetCompareMinimum, trendPresetCompareChangeMinimum, trendPresetCompareChangeMaximum]) {
      for (const eventName of control === trendPresetCompareSearch || control === trendPresetCompareMinimum ||
          control === trendPresetCompareChangeMinimum || control === trendPresetCompareChangeMaximum
        ? ['input', 'change'] : ['change']) {
        control.addEventListener(eventName, () => {
          if (ready(control)) renderTrendPresetComparison();
        });
      }
    }
    trendPresetCompareFilterClear.addEventListener('click', () => {
      if (!ready(trendPresetCompareFilterClear)) return;
      trendPresetCompareSearch.value = '';
      trendPresetCompareMetric.value = 'all';
      trendPresetCompareDirection.value = 'all';
      trendPresetCompareMinimum.value = '0';
      trendPresetCompareChangeMinimum.value = '';
      trendPresetCompareChangeMaximum.value = '';
      renderTrendPresetComparison();
      trendPresetCompareSearch.focus();
    });
    healthFilterReset.addEventListener('click', () => {
      if (!ready(healthFilterReset)) return;
      healthStateFilter.value = 'all';
      healthMinimum.value = healthMaximum.value = '';
      healthSampleLimit.value = 'all';
      healthFrom.value = healthTo.value = '';
      healthTemplate.value = 'all';
      healthTrendExportStatus.textContent = '已重置趋势过滤；恢复当前分组和时间窗的全部样本。';
      renderHealthTrend();
      renderTrendPresets();
      healthFrom.focus();
    });
    panel.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing ||
          (!pending && !pendingManagement && !pendingManagementUndo && !pendingTrendPreset && !pendingTrendEdit &&
            !pendingReviewFavoriteDelete && !pendingHealthAnomalyTemplateDelete && !pendingHealthAnomalyTemplateRestore)) return;
      const editing = Boolean(pendingTrendEdit);
      const undoing = pendingManagementUndo;
      const deletingFavorite = Boolean(pendingReviewFavoriteDelete);
      const deletingAnomalyTemplate = Boolean(pendingHealthAnomalyTemplateDelete);
      const restoringAnomalyTemplate = Boolean(pendingHealthAnomalyTemplateRestore);
      const returnControl = restoringAnomalyTemplate ? healthAnomalyTemplateVersionRestore
        : editing ? trendPresetUpdate : undoing ? managementUndo
        : pendingManagement ? managementDelete : pendingTrendPreset ? trendPresetDelete
          : deletingFavorite ? reviewFavoriteDelete : deletingAnomalyTemplate ? healthAnomalyTemplateDelete
            : pending === 'clear' ? clear : remove;
      event.preventDefault();
      event.stopPropagation();
      pending = '';
      pendingManagement = '';
      pendingManagementUndo = false;
      pendingTrendPreset = '';
      pendingTrendEdit = null;
      pendingReviewFavoriteDelete = '';
      pendingHealthAnomalyTemplateDelete = '';
      pendingHealthAnomalyTemplateRestore = '';
      if (deletingFavorite) reviewFavoriteFeedback = '已取消删除复盘收藏；本机收藏未更改。';
      if (deletingAnomalyTemplate) healthAnomalyTemplateFeedback = '已取消删除阈值模板；本机模板未更改。';
      if (restoringAnomalyTemplate) healthAnomalyTemplateVersionFeedback = '已取消恢复；模板和版本历史未更改。';
      renderHistoryManagement(undoing ? '已取消撤销；本机历史保持删除后的状态。' : '已取消删除；历史未更改。');
      renderTrendPresets(editing ? '已取消更新；趋势预设未更改。' : '已取消预设删除；预设未更改。');
      renderHealthAnomalyTemplates();
      renderHealthAnomalyTemplateVersions();
      refresh(undoing ? '已取消撤销。' : '已取消删除。');
      returnControl.focus();
    });
    read();
    return { panel, refresh };
  }

  function comparisonRisk({ current, status }) {
    if (!current) return '';
    const reasons = [];
    if (status === '缺测') reasons.push('缺测');
    if (status === '待评估') reasons.push('无已评估数据');
    if (current.healthy_sources < current.assessed_sources) reasons.push('本页有非健康来源');
    if (current.unknown_sources > 0) reasons.push('本页有待评估来源');
    return reasons.join('、');
  }

  function reportTemplateData(report, template) {
    if (template === 'full') return report;
    const columns = comparisonColumns(template);
    const groups = [];
    for (const row of report.groups) {
      if (template === 'changes' && !row.delta) continue;
      if (template === 'changes' && !Object.values(row.delta).some(value => Number.isFinite(value) && value !== 0)) continue;
      const source = { ...row };
      if (template === 'risk') {
        source.risk_reason = comparisonRisk(row);
        if (!source.risk_reason) continue;
      }
      groups.push(Object.fromEntries(columns.map(([name, value]) => [name, value(source, report)])));
    }
    return { ...report, schema: REPORT_TEMPLATE_SCHEMA, template, template_label: REPORT_TEMPLATES.get(template).label,
      template_scope: REPORT_TEMPLATES.get(template).scope, columns: columns.map(([name]) => name),
      notes: ['缺测表示该快照没有该组数据，指标和差值留空。', '无数据或待评估不等同于健康率 0%，请结合已评估来源数判断。'], groups };
  }

  function comparisonRow(group, baseline, sample) {
    const status = group === null ? '组名歧义' : !group ? '未匹配' : !group.members.size ? '空分组' : !sample ? '未勾选'
      : baseline.status === '缺测' || sample.status === '缺测' ? '缺测'
      : baseline.health_percent === null || sample.health_percent === null ? '待评估' : '已评估';
    const values = point => Object.fromEntries(SNAPSHOT_FIELDS.map(field => [field, point[field]]));
    return {
      group: sample ? group.name : baseline.group,
      group_type: baseline.group_type,
      status,
      file: values(baseline),
      current: sample ? values(sample) : null,
      delta: !sample || status === '缺测' ? null : {
        healthy_sources: sample.healthy_sources - baseline.healthy_sources,
        assessed_sources: sample.assessed_sources - baseline.assessed_sources,
        unknown_sources: sample.unknown_sources - baseline.unknown_sources,
        health_percentage_points: status === '待评估' ? null : sample.health_percent - baseline.health_percent,
      },
    };
  }

  function snapshotLabel(sample) {
    if (!sample || sample.status === '缺测') return '缺测';
    const percent = sample.health_percent === null ? '待评估' : `${sample.health_percent}%`;
    return `${percent}（健康 ${sample.healthy_sources} / 已评估 ${sample.assessed_sources}，待评估 ${sample.unknown_sources}）`;
  }

  function snapshotDifference({ status, delta }) {
    if (!delta) return {
      '缺测': '缺少快照，无法计算差值。',
      '组名歧义': 'CSV 组名有歧义，请改用 JSON 文件。',
      '未匹配': '本页没有同名同类型分组。',
      '空分组': '本页对应分组为空。',
      '未勾选': '勾选本页对应分组后可对比。',
    }[status];
    const signed = value => value > 0 ? `+${value}` : String(value);
    const rate = delta.health_percentage_points === null
      ? '健康率待评估' : `健康率 ${signed(delta.health_percentage_points)} 个百分点`;
    return `${rate} · 健康 ${signed(delta.healthy_sources)} · 已评估 ${signed(delta.assessed_sources)} · 待评估 ${signed(delta.unknown_sources)}`;
  }

  function trendReader(panel, layout, groups, box) {
    const section = create('div');
    section.className = 'source-card-trend-reader';
    const label = create('label');
    label.textContent = '回读对比 · 选择本面板导出的 CSV 或 JSON（最多 64 KiB，仅本页读取）';
    const file = create('input');
    file.dataset.sourceCardRead = 'file';
    file.type = 'file';
    file.accept = '.csv,.json';
    label.appendChild(file);
    const clear = create('button');
    clear.type = 'button';
    clear.className = 'btn btn-ghost btn-sm';
    clear.dataset.sourceCardRead = 'clear';
    clear.textContent = '清除对比文件';
    const status = create('span');
    status.setAttribute('role', 'status');
    const selectors = create('div');
    selectors.className = 'source-card-trend-selectors';
    const reportActions = create('div');
    reportActions.className = 'source-card-trend-report';
    const reportHint = create('span');
    reportHint.id = `source-card-report-scope-${++groupSequence}`;
    reportHint.setAttribute('aria-live', 'polite');
    const templateLabel = create('label');
    templateLabel.textContent = '对比报告模板';
    const template = create('select');
    template.className = 'input source-card-layout-select';
    template.dataset.sourceCardRead = 'report-template';
    template.setAttribute('data-source-card-report-template', 'true');
    template.setAttribute('aria-describedby', reportHint.id);
    for (const [key, { label }] of REPORT_TEMPLATES) {
      const option = create('option');
      option.value = key;
      option.textContent = label;
      template.appendChild(option);
    }
    templateLabel.appendChild(template);
    const preview = create('details');
    const columnCount = create('summary');
    const columnNames = create('code');
    preview.append(columnCount, columnNames);
    const shareDetails = create('details');
    shareDetails.className = 'source-card-report-sharing';
    const shareSummary = create('summary');
    shareSummary.textContent = '分享报告模板';
    const shareHelp = create('p');
    shareHelp.textContent = '本机模板库按账号隔离，最多保存 12 项，仅记录名称、内置模板编号、星标、收藏分组和批量移动标识。取消星标会移出分组，空组自动消失。分享码仅含模板配置，不含名称、星标、快照、分组名称或来源数据。';
    const createShareCode = create('button');
    createShareCode.type = 'button';
    createShareCode.className = 'btn btn-ghost btn-sm';
    createShareCode.dataset.sourceCardRead = 'share-template-create';
    createShareCode.textContent = '生成当前模板分享码';
    const shareCodeLabel = create('label');
    shareCodeLabel.textContent = '模板分享码';
    const shareCode = create('textarea');
    shareCode.className = 'input';
    shareCode.dataset.sourceCardRead = 'share-template-code';
    shareCode.setAttribute('aria-label', '只读的对比报告模板分享码');
    shareCode.setAttribute('readonly', '');
    shareCode.readOnly = true;
    shareCode.maxLength = REPORT_TEMPLATE_SHARE_LIMIT;
    shareCode.rows = 3;
    shareCode.spellcheck = false;
    shareCodeLabel.appendChild(shareCode);
    const copyShare = create('button');
    copyShare.type = 'button';
    copyShare.className = 'btn btn-ghost btn-sm';
    copyShare.dataset.sourceCardRead = 'share-template-copy';
    copyShare.textContent = '复制模板码';
    copyShare.disabled = true;
    const shareStatus = create('span');
    shareStatus.setAttribute('role', 'status');
    const importCodeLabel = create('label');
    importCodeLabel.textContent = '粘贴他人分享的模板码';
    const importCode = create('textarea');
    importCode.className = 'input';
    importCode.dataset.sourceCardRead = 'share-template-import-code';
    importCode.setAttribute('aria-label', '粘贴对比报告模板分享码');
    importCode.maxLength = REPORT_TEMPLATE_SHARE_LIMIT;
    importCode.spellcheck = false;
    importCode.autocomplete = 'off';
    importCode.rows = 3;
    importCodeLabel.appendChild(importCode);
    const previewImport = create('button');
    previewImport.type = 'button';
    previewImport.className = 'btn btn-ghost btn-sm';
    previewImport.dataset.sourceCardRead = 'share-template-preview';
    previewImport.textContent = '验证并预览模板';
    const applyImport = create('button');
    applyImport.type = 'button';
    applyImport.className = 'btn btn-ghost btn-sm';
    applyImport.dataset.sourceCardRead = 'share-template-apply';
    applyImport.textContent = '应用导入模板';
    applyImport.disabled = true;
    const importPreview = create('span');
    importPreview.dataset.sourceCardRead = 'share-template-preview-result';
    importPreview.setAttribute('role', 'status');
    shareDetails.append(shareSummary, shareHelp, createShareCode, shareCodeLabel, copyShare, shareStatus,
      importCodeLabel, previewImport, importPreview, applyImport);
    reportActions.append(templateLabel, reportHint, preview, shareDetails);
    const reportStatus = create('span');
    reportStatus.setAttribute('role', 'status');
    const rows = create('ol');
    rows.dataset.sourceCardRead = 'trend-reader-comparison-rows';
    rows.setAttribute('aria-label', '当前快照相对文件快照的变化');
    rows.setAttribute('aria-live', 'polite');
    section.append(label, clear, status, selectors, rows, reportActions);
    panel.appendChild(section);
    let request = 0;
    let pending = false;
    let comparison;
    const current = () => box.isConnected && layoutStates.get(box) === layout && section.isConnected && panel.contains(section);
    const reportButtons = [];
    let sourceReport;
    let selectedReport;
    let importedTemplate = null;
    let shareCodeTemplate = '';
    const comparisonHistory = comparisonHistoryPanel(layout, current, () => sourceReport);
    section.appendChild(comparisonHistory.panel);
    const templateLibrary = reportTemplateLibrary(layout, current, templateKey => {
      if (!sourceReport?.groups.some(row => row.current && row.status !== '空分组')) return false;
      layout.trendFile.template = templateKey;
      resetSharing();
      updateReport();
      return true;
    }, copyTemplateCode, () => validatedImport());
    shareDetails.appendChild(templateLibrary.library);
    const shareRegistry = reportShareRegistry(layout, () => current() && !pending, () => {
      const generated = shareCode.value;
      if (generated && generated === reportTemplateShareCode(shareCodeTemplate) && parseReportTemplateShareCode(generated)) {
        return { code: generated, source: 'sent' };
      }
      const received = String(importCode.value || '').trim();
      const parsed = parseReportTemplateShareCode(received);
      if (parsed && importedTemplate?.template === parsed.template) return { code: received, source: 'received' };
      return null;
    }, code => {
      importCode.value = code;
      importCode.dispatch('input');
      previewImport.click();
      importCode.focus();
    });
    shareDetails.appendChild(shareRegistry.panel);
    function syncSharing() {
      const matched = Boolean(sourceReport?.groups.some(row => row.current && row.status !== '空分组'));
      const locked = !layout.trendFile || pending;
      applyImport.disabled = locked || !matched || !importedTemplate;
      templateLibrary.refresh(locked, matched, importedTemplate);
      shareRegistry.refresh();
    }
    function validatedImport() {
      if (!importedTemplate) return null;
      const validated = parseReportTemplateShareCode(importCode.value);
      if (validated?.template === importedTemplate.template) return validated;
      importedTemplate = null;
      importPreview.textContent = '分享码已更改，请重新验证。';
      syncSharing();
      return null;
    }
    function resetSharing() {
      shareCode.value = '';
      shareCodeTemplate = '';
      copyShare.disabled = true;
      shareStatus.textContent = '';
      importCode.value = '';
      importPreview.textContent = '';
      importedTemplate = null;
      syncSharing();
    }
    async function copyTemplateCode(templateKey) {
      if (!current() || pending || !layout.trendFile || !REPORT_TEMPLATES.has(templateKey)) return;
      const code = reportTemplateShareCode(templateKey);
      if (!code) return;
      shareCodeTemplate = templateKey;
      shareCode.value = code;
      copyShare.disabled = false;
      syncSharing();
      try {
        await globalThis.navigator.clipboard.writeText(code);
        if (current() && code === shareCode.value) shareStatus.textContent = '已复制模板分享码。';
      } catch {
        if (!current() || code !== shareCode.value) return;
        shareCode.focus();
        shareCode.select?.();
        shareStatus.textContent = '无法自动复制，请手动复制已选中的模板码。';
      }
    }
    template.addEventListener('change', () => {
      if (!current() || !section.contains(template) || !layout.trendFile) return;
      if (!pending && REPORT_TEMPLATES.has(template.value)) layout.trendFile.template = template.value;
      const generated = Boolean(shareCode.value);
      resetSharing();
      if (generated) shareStatus.textContent = '当前模板已更改；如需分享，请重新生成分享码。';
      updateReport();
    });
    createShareCode.addEventListener('click', () => {
      if (!current() || pending || !layout.trendFile || !section.contains(createShareCode)) return;
      const code = reportTemplateShareCode(layout.trendFile.template || 'full');
      if (!code) {
        shareStatus.textContent = '无法生成模板分享码，请重新选择模板。';
        return;
      }
      shareCode.value = code;
      shareCodeTemplate = layout.trendFile.template || 'full';
      copyShare.disabled = false;
      syncSharing();
      shareCode.focus();
      shareCode.select?.();
      shareStatus.textContent = '已生成模板分享码。代码仅包含模板配置，可用键盘复制后发送。';
    });
    copyShare.addEventListener('click', async () => {
      const code = shareCode.value;
      if (!current() || pending || !layout.trendFile || !code || !section.contains(copyShare) ||
          code !== reportTemplateShareCode(shareCodeTemplate)) return;
      await copyTemplateCode(shareCodeTemplate);
    });
    importCode.addEventListener('input', () => {
      importedTemplate = null;
      importPreview.textContent = '';
      syncSharing();
    });
    previewImport.addEventListener('click', () => {
      if (!current() || pending || !layout.trendFile || !section.contains(previewImport)) return;
      importedTemplate = parseReportTemplateShareCode(importCode.value);
      if (!importedTemplate) {
        importPreview.textContent = '分享码无效、内容超限或模板版本不兼容；当前模板未更改。';
        syncSharing();
        return;
      }
      importPreview.textContent = `预览：${importedTemplate.label} · ${importedTemplate.scope} · ${importedTemplate.columns.length} 列。不包含报告数据；应用后会按本页当前快照重新计算。`;
      syncSharing();
    });
    applyImport.addEventListener('click', () => {
      if (!current() || pending || !layout.trendFile || !importedTemplate || applyImport.disabled || !section.contains(applyImport)) return;
      const validated = validatedImport();
      if (!validated) return;
      const { template: key, label } = validated;
      layout.trendFile.template = key;
      resetSharing();
      updateReport();
      importPreview.textContent = `已应用“${label}”；报告已按当前快照和分组重新计算。`;
      shareStatus.textContent = '模板已应用；原始趋势文件和本页数据未更改。';
    });
    for (const format of ['csv', 'json']) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.dataset.sourceCardRead = `report-${format}`;
      button.textContent = `导出 ${format.toUpperCase()} 对比报告`;
      button.setAttribute('aria-describedby', reportHint.id);
      button.addEventListener('click', () => {
        if (!current() || pending || button.disabled || !section.contains(button) || !selectedReport) return;
        try {
          const started = downloadTrend(format, selectedReport);
          reportStatus.textContent = started ? `已发起 ${format.toUpperCase()} 对比报告下载。` : '当前浏览器不支持文件下载。';
        } catch {
          reportStatus.textContent = '对比报告导出失败，请检查浏览器下载权限后重试。';
        }
      });
      reportActions.appendChild(button);
      reportButtons.push(button);
    }
    reportActions.appendChild(reportStatus);

    function updateReport(report = sourceReport) {
      sourceReport = report;
      const key = layout.trendFile?.template || 'full';
      const { label, scope } = REPORT_TEMPLATES.get(key);
      template.value = key;
      template.disabled = !layout.trendFile || pending;
      selectedReport = report && !pending ? reportTemplateData(report, key) : null;
      reportActions.hidden = !layout.trendFile;
      reportStatus.textContent = '';
      preview.hidden = !selectedReport;
      const columns = comparisonColumns(key);
      columnCount.textContent = `预览 CSV 的 ${columns.length} 列（JSON ${key === 'full' ? '按快照分层' : '按组平铺'}）`;
      columnNames.textContent = columns.map(([name]) => name).join(', ');
      const count = selectedReport?.groups.length || 0;
      const matched = report?.groups.some(row => row.current && row.status !== '空分组') || false;
      comparisonHistory.refresh();
      template.disabled = !layout.trendFile || pending || !matched;
      createShareCode.disabled = !layout.trendFile || pending;
      previewImport.disabled = createShareCode.disabled;
      syncSharing();
      for (const button of reportButtons) button.disabled = !count || !matched;
      if (pending) {
        reportHint.textContent = '正在读取文件，暂不可导出对比报告。';
        return;
      }
      if (!report) {
        reportHint.textContent = '请先勾选本页分组，再导出对比报告。';
        return;
      }
      if (!matched) {
        reportHint.textContent = '当前快照没有可匹配的本页分组，模板导出已禁用；请切换快照、文件或勾选本页分组。';
        return;
      }
      const paired = report.groups.filter(row => row.delta).length;
      const range = `文件第 ${report.file.sample_index} 次 → 本页第 ${report.current.sample_index} 次`;
      const totals = key === 'full' ? `${report.groups.length} 组中 ${paired} 组可计算数量差` : `导出 ${count}/${report.groups.length} 组`;
      const names = selectedReport.groups.map(row => `${row.group}（${row.group_type}）`).join('、');
      const included = count ? `包含 ${names}，不含来源明细。` : '无匹配分组，请调整快照、勾选范围或切换模板。';
      reportHint.textContent = `${range} · ${totals}。${label} · ${scope}。${included}缺测表示该快照没有样本，待评估表示无已评估数据。无数据或无法计算时 CSV 留空、JSON 为 null，0 为实际值。`;
    }

    function selector(kind, title, times, index, change) {
      const field = create('label');
      field.textContent = title;
      const select = create('select');
      select.className = 'input source-card-layout-select';
      select.dataset.sourceCardRead = kind;
      for (const [offset, time] of times.entries()) {
        const option = create('option');
        option.value = String(offset + 1);
        option.textContent = `第 ${offset + 1} 次 · ${time ? time.replace('T', ' ').replace('Z', ' UTC') : '时间未知'}`;
        select.appendChild(option);
      }
      if (!times.length) {
        const empty = create('option');
        empty.textContent = '请先勾选分组';
        select.appendChild(empty);
        select.disabled = true;
      } else select.value = String(index);
      select.addEventListener('change', () => {
        const next = Number(select.value);
        if (current() && selectors.contains(select) && integer(next) && next > 0 && next <= times.length) change(next);
      });
      field.appendChild(select);
      selectors.appendChild(field);
    }

    function redraw(next = comparison) {
      comparison = next;
      const data = layout.trendFile;
      clear.hidden = !data && !pending;
      selectors.replaceChildren();
      rows.replaceChildren();
      if (!data) return updateReport(null);
      const local = trendExportData(comparison, groups);
      const times = local.samples.slice(0, comparison.times.length).map(sample => sample.observed_at_utc);
      let localIndex = times.length;
      const matches = new Map();
      for (const group of groups.values()) {
        const name = data.csv ? csvText(group.name) : group.name;
        const key = group.custom ? customGroupKey(name) : autoGroupKey(name);
        matches.set(key, matches.has(key) ? null : group);
      }
      function compare() {
        rows.replaceChildren();
        const reportGroups = [];
        for (const [key, series] of data.series) {
          const group = matches.get(key);
          const baseline = series.samples.get(data.index);
          const sample = group && local.samples.find(row => row.sample_index === localIndex && row.group === group.name && row.group_type === baseline.group_type);
          const row = comparisonRow(group, baseline, sample);
          reportGroups.push(row);
          const item = create('li');
          const heading = create('strong');
          heading.textContent = groupLabel(sample ? group : series);
          const past = create('span');
          past.textContent = `文件 · ${snapshotLabel(baseline)}`;
          const result = create('span');
          item.append(heading, past);
          if (sample) {
            const present = create('span');
            present.textContent = `本页 · ${snapshotLabel(sample)}`;
            item.appendChild(present);
          }
          result.textContent = snapshotDifference(row);
          item.appendChild(result);
          rows.appendChild(item);
        }
        updateReport(!localIndex ? null : {
          schema: TREND_REPORT_SCHEMA,
          direction: '本页减文件',
          file: { format: data.csv ? 'csv' : 'json', window: data.window, sample_index: data.index, observed_at_utc: data.times[data.index - 1] },
          current: { window: local.window, sample_index: localIndex, observed_at_utc: times[localIndex - 1] },
          groups: reportGroups,
        });
      }
      selector('baseline', `${data.csv ? 'CSV' : 'JSON'} 文件 · ${data.window}`, data.times, data.index, index => { data.index = index; compare(); });
      selector('current', `本页 · ${local.window}`, times, localIndex, index => { localIndex = index; compare(); });
      const hint = create('span');
      hint.textContent = '差值为本页减去文件。按组名和类型匹配，成员可能已改变。';
      selectors.appendChild(hint);
      compare();
    }

    clear.addEventListener('click', () => {
      if (!current()) return;
      request++;
      pending = false;
      resetSharing();
      delete layout.trendFile;
      redraw();
      status.textContent = '已清除对比文件。';
      file.focus();
    });
    file.addEventListener('change', async () => {
      const selected = file.files?.[0];
      if (!selected || !current()) return;
      const token = ++request;
      file.value = '';
      pending = true;
      resetSharing();
      updateReport();
      clear.hidden = false;
      status.textContent = '正在读取文件…';
      let data;
      let message = '读取失败，请重新选择文件。';
      if (!integer(selected.size) || !selected.size || selected.size > TREND_FILE_LIMIT) message = '请选择非空且不超过 64 KiB 的趋势文件。';
      else {
        try {
          const text = await selected.text();
          if (!current() || token !== request) return;
          message = '趋势文件格式不符、分组重复或数据不一致，请重新导出 CSV 或 JSON。';
          if (typeof text === 'string' && text.length <= TREND_FILE_LIMIT) data = parseTrendFile(text.trim());
        } catch {}
      }
      if (!current() || token !== request) return;
      pending = false;
      if (data) {
        layout.trendFile = data;
        redraw();
        status.textContent = `已读取 ${data.series.size} 组、${data.times.length} 次快照。`;
      } else {
        clear.hidden = !layout.trendFile;
        updateReport();
        status.textContent = message + (layout.trendFile ? '仍显示上次读取的文件。' : '');
      }
    });
    return redraw;
  }

  function drawComparison(result, groups, { times, lines, minutes }) {
    const summary = create('figcaption');
    result.replaceChildren(summary);
    if (lines.length < 2) {
      summary.textContent = [...groups.values()].filter(group => group.members.size).length < 2
        ? '有来源的分组不足两个，添加或分配来源后可对比。' : '请选择至少两个有来源的分组进行对比。';
      return;
    }
    const timestamps = times.map(trendTime);
    const available = lines.filter(line => line.samples.some(point => point && point.percent !== null));
    const period = `${COMPARE_WINDOWS.get(minutes)} · ${timestamps.length} 次快照`;
    if (!available.length) {
      summary.textContent = `${period} · 所选分组都没有已评估的来源。`;
      return;
    }
    const guidance = timestamps.length === 1 ? '仅 1 次快照，可扩大时间窗或刷新来源。' : '按刷新顺序等距对齐，缺测和待评估处断线。';
    summary.textContent = `${period} · ${available.length}/${lines.length} 组有数据。纵轴为健康率 0–100%。${guidance}`;
    const svg = trendPlot(`分组健康对比，纵轴 0 至 100%，横轴依次为 ${timestamps.join('、')}。各组数值见图例。`);
    const range = create('p');
    range.textContent = timestamps.length === 1 ? timestamps[0] : `${timestamps[0]} → ${timestamps.at(-1)}`;
    result.append(svg, range);
    for (const [index, { key, samples }] of lines.entries()) {
      const [style, dash] = COMPARE_LINES[index];
      const legend = create('p');
      const label = create('strong');
      label.className = `source-card-series-${index}`;
      label.textContent = `${style} · ${groupLabel(groups.get(key))}`;
      const values = create('span');
      values.textContent = samples.map(point => !point ? '缺测' : point.percent === null ? '待评估' : `${point.percent}%`).join(' → ');
      legend.append(label, values);
      result.appendChild(legend);
      const series = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      series.setAttribute('class', label.className);
      series.dataset.sourceCardSeries = key;
      plotSeries(series, samples, dash);
      svg.appendChild(series);
    }
    const statistics = trendStatisticsData({ times, lines, minutes }, groups);
    const details = create('details');
    details.className = 'source-card-trend-statistics';
    const detailsTitle = create('summary');
    detailsTitle.textContent = '趋势统计（分位、实际 UTC 日斜率与连续性）';
    const explanation = create('p');
    explanation.textContent = '四分位数采用线性插值，标准差为总体标准差，MAD 为中位绝对偏差。斜率按有效 UTC 观察日做最小二乘，单位为百分点/日；相邻有效观察区间另报告稳健斜率中位数、MAD 和方向一致率。缺测、待评估及无效时间不当作零；同刻快照不生成区间，绝对斜率不超过 0.25 个百分点/日标记为稳定。';
    const table = create('table');
    table.setAttribute('aria-label', '所选分组健康趋势统计');
    const head = create('thead');
    const heading = create('tr');
    for (const title of ['分组', '样本', '已评估', '评估覆盖', '缺测', '待评估', '最小', '最大', '平均', '中位', 'Q1', 'Q3',
      'IQR', 'MAD', '总体标准差', '最长连续评估', '观察跨度（日）', '最大有效间隔（日）', '有效区间', '改善/稳定/下降区间',
      '相邻斜率中位', '相邻斜率 MAD', '总体方向一致率', '首末变化', '斜率/UTC 日', '方向']) {
      const cell = create('th');
      cell.scope = 'col';
      cell.textContent = title;
      heading.appendChild(cell);
    }
    head.appendChild(heading);
    const body = create('tbody');
    for (const row of statistics.groups) {
      const line = create('tr');
      const cells = [
        `${row.group} · ${row.group_type}`,
        row.samples,
        row.evaluated_samples,
        row.evaluated_coverage_percent === null ? '—' : `${row.evaluated_coverage_percent}%`,
        row.missing_samples,
        row.pending_samples,
        row.minimum_percent === null ? '—' : `${row.minimum_percent}%`,
        row.maximum_percent === null ? '—' : `${row.maximum_percent}%`,
        row.average_percent === null ? '—' : `${row.average_percent}%`,
        row.median_percent === null ? '—' : `${row.median_percent}%`,
        row.lower_quartile_percent === null ? '—' : `${row.lower_quartile_percent}%`,
        row.upper_quartile_percent === null ? '—' : `${row.upper_quartile_percent}%`,
        row.interquartile_range_percent === null ? '—' : `${row.interquartile_range_percent} 个百分点`,
        row.median_absolute_deviation_percent === null ? '—' : `${row.median_absolute_deviation_percent} 个百分点`,
        row.population_standard_deviation_percent === null ? '—' : `${row.population_standard_deviation_percent} 个百分点`,
        row.longest_evaluated_streak,
        row.observation_span_days === null ? '—' : row.observation_span_days,
        row.maximum_evaluated_gap_days === null ? '—' : row.maximum_evaluated_gap_days,
        row.evaluated_interval_count,
        `${row.improving_intervals}/${row.stable_intervals}/${row.declining_intervals}`,
        row.median_interval_slope_percentage_points_per_utc_day === null ? '—'
          : `${row.median_interval_slope_percentage_points_per_utc_day} 个百分点/日`,
        row.median_absolute_interval_slope_deviation_percentage_points_per_utc_day === null ? '—'
          : `${row.median_absolute_interval_slope_deviation_percentage_points_per_utc_day} 个百分点/日`,
        row.direction_consistency_percent === null ? '—' : `${row.direction_consistency_percent}%`,
        row.change_percent === null ? '—' : `${row.change_percent > 0 ? '+' : ''}${row.change_percent} 个百分点`,
        row.slope_percentage_points_per_utc_day === null ? '—'
          : `${row.slope_percentage_points_per_utc_day > 0 ? '+' : ''}${row.slope_percentage_points_per_utc_day} 个百分点/日`,
        { improving: '改善', declining: '下降', stable: '稳定', insufficient: '样本不足' }[row.direction],
      ];
      for (const value of cells) {
        const cell = create('td');
        cell.textContent = String(value);
        line.appendChild(cell);
      }
      body.appendChild(line);
    }
    table.append(head, body);
    details.append(detailsTitle, explanation, table);
    result.appendChild(details);
  }

  function renderComparison(overview, layout, groups, box) {
    const panel = overview.querySelector('.source-card-comparison');
    const keys = [...groups.values()].filter(group => group.members.size).map(group => group.key);
    const previous = panel.contains(document.activeElement) ? document.activeElement : null;
    panel.hidden = !groups.size;
    const title = create('legend');
    title.textContent = `健康趋势对比 · 选择 2–${COMPARE_LINES.length} 组，单组也可导出`;
    const period = create('label');
    period.className = 'source-card-layout-label';
    period.textContent = '从最新快照回看';
    const select = create('select');
    select.className = 'input source-card-layout-select';
    select.dataset.sourceCardWindow = 'true';
    for (const [minutes, label] of COMPARE_WINDOWS) {
      const option = create('option');
      option.value = String(minutes);
      option.textContent = label;
      select.appendChild(option);
    }
    select.value = String(layout.compareMinutes || 0);
    period.appendChild(select);
    const picks = create('div');
    picks.className = 'source-card-compare-choices';
    const inputs = new Map();
    const selected = layout.compareKeys || new Set(keys.slice(0, 2));
    for (const key of selected) if (!groups.get(key)?.members.size) selected.delete(key);
    if (selected.size >= 2) layout.compareKeys = selected;
    for (const key of keys) {
      const label = create('label');
      label.className = 'source-card-pick';
      const input = create('input');
      input.type = 'checkbox';
      input.dataset.sourceCardCompare = key;
      const text = create('span');
      text.textContent = groupLabel(groups.get(key));
      label.append(input, text);
      picks.appendChild(label);
      inputs.set(key, input);
    }
    const result = create('figure');
    result.setAttribute('aria-live', 'polite');
    const actions = create('div');
    actions.className = 'source-card-trend-export';
    const scope = create('span');
    scope.id = `source-card-export-scope-${++groupSequence}`;
    const status = create('span');
    status.setAttribute('role', 'status');
    const buttons = new Map();
    const statisticsButtons = new Map();
    let comparison;
    actions.appendChild(scope);
    for (const format of ['csv', 'json']) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.dataset.sourceCardExport = format;
      button.textContent = `导出 ${format.toUpperCase()}`;
      button.setAttribute('aria-describedby', scope.id);
      button.addEventListener('click', () => {
        if (button.disabled || !button.isConnected || !box.isConnected || layoutStates.get(box) !== layout || !panel.contains(button)) return;
        try {
          const started = downloadTrend(format, trendExportData(comparison, groups));
          status.textContent = started ? `已发起 ${format.toUpperCase()} 下载。` : '当前浏览器不支持文件下载。';
        } catch {
          status.textContent = '导出失败，请检查浏览器下载权限后重试。';
        }
      });
      actions.appendChild(button);
      buttons.set(format, button);
    }
    for (const format of ['csv', 'json']) {
      const button = create('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.dataset.sourceCardExport = `statistics-${format}`;
      button.textContent = `导出统计 ${format.toUpperCase()}`;
      button.setAttribute('aria-describedby', scope.id);
      button.addEventListener('click', () => {
        if (button.disabled || !button.isConnected || !box.isConnected || layoutStates.get(box) !== layout || !panel.contains(button)) return;
        try {
          const started = downloadTrendStatistics(format, trendStatisticsData(comparison, groups));
          status.textContent = started ? `已发起统计 ${format.toUpperCase()} 下载。` : '当前浏览器不支持文件下载。';
        } catch {
          status.textContent = '统计导出失败，请检查浏览器下载权限后重试。';
        }
      });
      actions.appendChild(button);
      statisticsButtons.set(format, button);
    }
    panel.replaceChildren(title, period, picks, result, actions, status);
    const updateReader = trendReader(panel, layout, groups, box);
    function redraw() {
      for (const [key, input] of inputs) {
        input.checked = selected.has(key);
        input.disabled = !input.checked && selected.size >= COMPARE_LINES.length;
      }
      comparison = compareSeries(layout, selected, layout.compareMinutes || 0);
      drawComparison(result, groups, comparison);
      updateReader(comparison);
      status.textContent = '';
      const count = comparison.times.length;
      for (const button of buttons.values()) button.disabled = !count;
      for (const button of statisticsButtons.values()) button.disabled = !count || !comparison.lines.some(line =>
        line.samples.some(point => point && point.percent !== null));
      const range = selected.size === 1 ? groupLabel(groups.get(comparison.lines[0].key)) : `所选 ${selected.size} 组`;
      scope.textContent = count
        ? `仅导出${range} · ${COMPARE_WINDOWS.get(comparison.minutes)} · ${count} 次快照（UTC）。含组名与健康统计，不含来源和节点明细。`
        : '勾选至少一个有来源的分组即可导出。';
    }
    picks.addEventListener('change', event => {
      const input = event.target;
      const key = input.dataset.sourceCardCompare;
      if (inputs.get(key) !== input || !panel.contains(picks)) return;
      if (!input.checked) selected.delete(key);
      else if (selected.size < COMPARE_LINES.length) selected.add(key);
      layout.compareKeys = selected;
      redraw();
    });
    select.addEventListener('change', () => {
      const minutes = Number(select.value);
      if (!panel.contains(select) || !COMPARE_WINDOWS.has(minutes)) return;
      layout.compareMinutes = minutes;
      redraw();
    });
    redraw();
    if (previous && overview.open) {
      const control = inputs.get(previous.dataset.sourceCardCompare) || buttons.get(previous.dataset.sourceCardExport) ||
        statisticsButtons.get(previous.dataset.sourceCardExport)
        || [...panel.querySelectorAll('[data-source-card-read]')].find(node => node.dataset.sourceCardRead === previous.dataset.sourceCardRead);
      (control && !control.disabled && !control.hidden ? control : select).focus();
    }
  }

  function renderGroupOverview(box, layout, byId) {
    const overview = box.parentNode?.querySelector?.('[data-source-card-overview]');
    if (!overview) return;
    const rows = overview.querySelector('.source-card-overview-rows');
    const groups = groupStatistics(layout, byId);
    sampleGroupTrends(layout, groups);
    renderComparison(overview, layout, groups, box);
    overview.querySelector('summary').textContent = `分组统计概览 · ${groups.size} 组`;
    rows.replaceChildren();
    for (const group of groups.values()) {
      const row = create('li');
      row.dataset.sourceCardStats = group.key;
      const label = create('strong');
      label.textContent = groupLabel(group);
      row.appendChild(label);
      const counts = create('span');
      const size = group.members.size;
      if (!size) {
        counts.textContent = '空分组';
        row.appendChild(counts);
      } else {
        const references = group.references ? `（含 ${group.references} 个引用）` : '';
        const nodes = !group.nodeSources ? '未知' : integer(group.nodes) ? group.nodes : '超出安全范围';
        counts.textContent = `${size} 个来源${references} · 节点 ${nodes}（${group.nodeSources}/${size} 个来源已知）`;
        const health = create('span');
        health.className = 'source-card-overview-health';
        health.textContent = `健康 ${group.healthy} · 需关注 ${group.attention} · 已到期 ${group.expired} · 同步过久 ${group.stale} · 待评估 ${group.unknown}`;
        const quota = create('span');
        quota.textContent = quotaSummary(group);
        row.append(counts, health, quota);
      }
      row.appendChild(renderGroupTrend(group, layout.trends.get(group.key)));
      rows.appendChild(row);
    }
  }

  function restoreCardsToBox(box, cards) {
    for (const card of cards) { card.remove?.(); box.appendChild(card); }
    for (const group of [...box.querySelectorAll('.source-card-group')]) group.remove();
  }

  function applyLayout(box, subscriptions) {
    const layout = layoutFor(box);
    const cards = orderedCards(box, layout);
    restoreCardsToBox(box, cards);
    const byId = new Map(subscriptions.map(source => [safeId(source?.id), source]));
    renderGroupOverview(box, layout, byId);
    if (!cards.length) return;
    if (!layout.grouped) return;
    const groups = new Map();
    function contentFor({ key, name: groupName, custom }) {
      let group = groups.get(key);
      if (!group) {
        group = create('section');
        group.className = 'source-card-group';
        group.dataset.group = groupName;
        group.dataset.groupKey = key;
        const heading = create('div');
        heading.className = 'source-card-group-heading';
        const toggle = create('button');
        toggle.type = 'button';
        toggle.className = 'source-card-group-title';
        toggle.dataset.sourceCardCollapse = key;
        toggle.id = `source-card-group-${++groupSequence}`;
        toggle.textContent = groupName;
        toggle.setAttribute('aria-expanded', String(!layout.collapsed.includes(key)));
        const content = create('div');
        content.className = 'source-card-group-content';
        content.id = `${toggle.id}-content`;
        content.hidden = layout.collapsed.includes(key);
        toggle.setAttribute('aria-controls', content.id);
        heading.appendChild(toggle);
        if (custom) {
          const marker = create('span');
          marker.className = 'source-card-custom-group-label';
          marker.textContent = '自定义';
          heading.appendChild(marker);
        }
        group.setAttribute('role', 'group');
        group.setAttribute('aria-labelledby', toggle.id);
        group.append(heading, content);
        groups.set(key, content);
        box.appendChild(group);
      }
      return groups.get(key);
    }
    const originals = new Map();
    for (const card of cards) {
      const id = safeId(card.dataset?.id);
      originals.set(id, card);
      card.remove?.();
      contentFor(assignedGroup(layout, byId.get(id), layout.snapshotAt)).appendChild(card);
    }
    for (const [name, members] of layout.references) {
      for (const id of members) {
        const card = originals.get(id);
        if (!card || !byId.has(id)) continue;
        const content = contentFor({ key: customGroupKey(name), name, custom: true });
        const row = create('div');
        row.className = 'source-card-reference';
        row.dataset.sourceCardReference = id;
        const label = safeId(byId.get(id).name) || id;
        const locate = create('button');
        locate.type = 'button'; locate.className = 'btn btn-ghost btn-sm';
        locate.textContent = `定位原卡 · ${label}`;
        locate.addEventListener('click', () => {
          if (card.parentNode.hidden) card.closest('.source-card-group')?.querySelector('[data-source-card-collapse]')?.click();
          card.focus();
        });
        const remove = create('button');
        remove.type = 'button'; remove.className = 'btn btn-ghost btn-sm';
        remove.textContent = '移除引用';
        remove.setAttribute('aria-label', `从“${name}”移除 ${label} 的引用`);
        remove.addEventListener('click', () => {
          layout.references.set(name, members.filter(member => member !== id));
          applyLayout(box, subscriptions);
          const toggle = [...box.querySelectorAll('[data-source-card-collapse]')].find(button => button.dataset.sourceCardCollapse === customGroupKey(name));
          (toggle || box.parentNode.querySelectorAll('[data-source-card-rename-value]')[layout.groups.indexOf(name)])?.focus();
          saveGroupLayout(box, layout, `已从“${name}”移除引用，原卡保留。`);
        });
        row.append(locate, remove);
        content.appendChild(row);
      }
    }
  }

  function refreshPositions(box) {
    const scopes = layoutFor(box).grouped ? box.querySelectorAll('.source-card-group-content') : [box];
    for (const scope of scopes) {
      const cards = scope.querySelectorAll('.sub-source');
      cards.forEach((card, index) => {
        const state = cardStates.get(card);
        if (!state) return;
        state.position = index + 1;
        card.setAttribute('aria-posinset', String(index + 1));
        card.setAttribute('aria-setsize', String(cards.length));
        card.setAttribute('aria-label', `订阅来源 ${index + 1}，${state.healthLabel || '待评估'}`);
        state.trigger?.setAttribute('aria-label', `打开订阅来源 ${index + 1} 快捷操作`);
        state.moveUp.disabled = index === 0;
        state.moveDown.disabled = index === cards.length - 1;
      });
    }
  }

  function announceLayout(box, message) {
    const status = box.parentNode?.querySelector?.('[data-source-card-layout-status]');
    if (status && status.textContent !== message) status.textContent = message;
  }

  function moveCard(box, card, direction, target) {
    const layout = layoutFor(box);
    if (target && card.parentNode !== target.parentNode) {
      announceLayout(box, '仅限组内排序，跨组排序请切换到平铺。');
      return;
    }
    const cards = [...card.parentNode.querySelectorAll('.sub-source')];
    const from = cards.indexOf(card);
    let to = target ? cards.indexOf(target) : from + (direction === 'up' ? -1 : 1);
    if (target && from < to) to--;
    if (from < 0 || to < 0 || to >= cards.length) return;
    if (from === to) {
      announceLayout(box, '已在目标位置，顺序未变。');
      return;
    }
    const ids = cards.map(item => safeId(item.dataset.id));
    const members = new Set(ids);
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved);
    let next = 0;
    layout.order = layout.order.map(id => members.has(id) ? ids[next++] : id);
    writeLayout(layout);
    applyLayout(box, layout.sources || []);
    refreshPositions(box);
    announceLayout(box, `已移至${layout.grouped ? '组内' : ''}第 ${to + 1} 位，共 ${cards.length} 项。`);
    const control = direction && card.querySelector(`[data-source-card-move="${direction}"]`);
    (control && !control.disabled ? control : card).focus?.({ preventScroll: true });
  }

  function renderGroupManager(box, toolbar, layout) {
    const list = toolbar?.querySelector?.('[data-source-card-custom-groups]');
    if (!list) return;
    const target = toolbar.querySelector('[data-source-card-batch-target]');
    const previous = layout.batchTarget;
    target.replaceChildren();
    for (const name of [...layout.groups, '']) {
      const option = create('option');
      option.value = name;
      option.textContent = name || '恢复自动分组';
      target.appendChild(option);
    }
    target.value = previous === '' || layout.groups.includes(previous) ? previous : layout.groups[0] || '';
    if (!layout.groups.length) layout.selected.clear();
    refreshSelection(box, toolbar, layout);
    list.replaceChildren();
    list.hidden = !layout.groups.length;
    for (const name of layout.groups) {
      const row = create('div');
      row.className = 'source-card-custom-group-row';
      const input = create('input');
      input.type = 'text'; input.maxLength = 40; input.value = name;
      input.className = 'input source-card-group-name'; input.dataset.sourceCardRenameValue = name;
      input.setAttribute('aria-label', `重命名自定义分组 ${name}`);
      const rename = create('button'); rename.type = 'button'; rename.className = 'btn btn-ghost btn-sm';
      rename.dataset.sourceCardRename = name; rename.textContent = '重命名';
      const copy = create('button'); copy.type = 'button'; copy.className = 'btn btn-ghost btn-sm';
      copy.dataset.sourceCardCopyGroup = name; copy.textContent = '复制分组';
      copy.setAttribute('aria-label', `复制“${name}”分组和成员引用`);
      const remove = create('button'); remove.type = 'button'; remove.className = 'btn btn-ghost btn-sm';
      remove.dataset.sourceCardDeleteGroup = name; remove.textContent = '删除分组';
      remove.setAttribute('aria-label', `删除分组 ${name}，组内原卡返回自动分组，引用移除`);
      row.append(input, rename, copy, remove); list.appendChild(row);
    }
  }

  function refreshSelection(box, toolbar, layout) {
    const batch = toolbar?.querySelector('[data-source-card-batch]');
    if (!batch) return;
    batch.hidden = !layout.groups.length;
    const count = layout.selected.size;
    batch.querySelector('[data-source-card-batch-count]').textContent = `已选 ${count} / ${layout.order.length}`;
    batch.querySelector('[data-source-card-batch-apply]').disabled = !count;
    batch.querySelector('[data-source-card-batch-clear]').disabled = !count;
    for (const input of box.querySelectorAll('[data-source-card-pick]')) {
      input.parentNode.hidden = batch.hidden;
      input.checked = layout.selected.has(input.dataset.sourceCardPick);
    }
  }

  function assignCards(layout, ids, group) {
    if (group && !layout.groups.includes(group)) return false;
    const assigned = new Set(Object.keys(layout.assignments));
    if (group && new Set([...assigned, ...ids]).size > 500) return false;
    for (const id of ids) {
      if (group) layout.assignments[id] = group;
      else delete layout.assignments[id];
    }
    if (layout.references.has(group)) {
      layout.references.set(group, layout.references.get(group).filter(id => !ids.has(id)));
    }
    return true;
  }

  function moveSelection(box, toolbar, layout) {
    const target = toolbar.querySelector('[data-source-card-batch-target]');
    const group = target.value;
    const count = layout.selected.size;
    if (!count) return;
    if (!assignCards(layout, layout.selected, group)) {
      announceLayout(box, '批量移动未执行，请核对目标分组及 500 张卡片上限。');
      return;
    }
    layout.selected.clear();
    applyLayout(box, layout.sources);
    refreshPositions(box);
    refreshCardGroupSelects(box, layout);
    refreshSelection(box, toolbar, layout);
    target.focus();
    saveGroupLayout(box, layout, `已将 ${count} 张卡片${group ? `移至“${group}”` : '恢复自动分组'}。`);
  }

  function copyGroup(box, toolbar, layout, original) {
    if (!layout.groups.includes(original)) return;
    if (layout.groups.length >= 20) return announceLayout(box, '最多创建 20 个自定义分组。');
    const names = new Set(layout.groups.map(group => group.toLocaleLowerCase()));
    let number = 1;
    let name;
    do {
      const suffix = ` 副本${number === 1 ? '' : number}`;
      name = original.slice(0, 40 - suffix.length).replace(/[\ud800-\udbff]$/, '') + suffix;
      number++;
    } while (names.has(name.toLocaleLowerCase()));
    const originals = layout.order.filter(id => layout.assignments[id] === original);
    const members = [...new Set([...originals, ...(layout.references.get(original) || [])])];
    if (members.length > 500) return announceLayout(box, '每组最多复制 500 个成员。');
    layout.groups.push(name);
    layout.references.set(name, members);
    layout.grouped = true;
    toolbar.querySelector('[data-source-card-group-mode]').value = 'grouped';
    renderGroupManager(box, toolbar, layout);
    applyLayout(box, layout.sources);
    refreshPositions(box);
    refreshCardGroupSelects(box, layout);
    toolbar.querySelectorAll('[data-source-card-rename-value]')[layout.groups.indexOf(name)]?.focus();
    saveGroupLayout(box, layout, `已复制为“${name}”，包含 ${members.length} 个独立引用。原卡位置不变。`);
  }

  function validateGroupName(value, layout, original = '') {
    const name = safeGroupName(value);
    if (!name) return { error: '分组名称不能为空。' };
    const duplicate = layout.groups.some(group => group !== original && group.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (duplicate) return { error: '已有同名分组。' };
    if (!layout.groups.includes(original) && layout.groups.length >= 20) return { error: '最多创建 20 个自定义分组。' };
    return { name };
  }

  function saveGroupLayout(box, layout, message) {
    const saved = writeLayout(layout);
    announceLayout(box, saved ? message : `${message}本地保存失败，仅本次有效。`);
  }

  function toggleGroup(box, key, button) {
    const layout = layoutFor(box);
    const collapsed = new Set(layout.collapsed);
    if (collapsed.has(key)) collapsed.delete(key);
    else collapsed.add(key);
    layout.collapsed = [...collapsed];
    const group = button.closest('.source-card-group');
    const target = group?.querySelector('.source-card-group-content');
    const isCollapsed = collapsed.has(key);
    if (target) target.hidden = isCollapsed;
    button.setAttribute('aria-expanded', String(!isCollapsed));
    saveGroupLayout(box, layout, `${button.textContent}分组已${isCollapsed ? '折叠' : '展开'}。`);
  }

  function updateGroupSelect(select, source, layout) {
    if (!select) return;
    const id = safeId(source?.id);
    const current = layout.assignments[id] && layout.groups.includes(layout.assignments[id]) ? layout.assignments[id] : '';
    select.replaceChildren();
    const automatic = create('option');
    automatic.value = '';
    automatic.textContent = `自动分组（${sourceGroup(source, layout.snapshotAt)}）`;
    select.appendChild(automatic);
    for (const name of layout.groups) {
      const option = create('option');
      option.value = name;
      option.textContent = name;
      select.appendChild(option);
    }
    select.value = current;
    select.setAttribute('aria-label', `为 ${safeId(source?.name || source?.id) || '订阅源'}选择分组`);
  }

  function refreshCardGroupSelects(box, layout) {
    const byId = new Map((layout.sources || []).map(source => [safeId(source?.id), source]));
    for (const card of box.querySelectorAll('.sub-source')) {
      const state = cardStates.get(card);
      const source = byId.get(safeId(card.dataset?.id));
      if (state?.groupSelect && source) updateGroupSelect(state.groupSelect, source, layout);
    }
  }

  function changeCardGroup(box, card, source, value) {
    const layout = layoutFor(box);
    const id = safeId(source?.id || card?.dataset?.id);
    const group = safeGroupName(value);
    if (!assignCards(layout, new Set([id]), group)) {
      refreshCardGroupSelects(box, layout);
      return announceLayout(box, '移动未执行，请核对目标分组及 500 张卡片上限。');
    }
    applyLayout(box, layout.sources || []);
    refreshPositions(box);
    refreshCardGroupSelects(box, layout);
    const next = card.parentNode.hidden ? card.closest('.source-card-group')?.querySelector('[data-source-card-collapse]') : card.querySelector('[data-source-card-group-select]');
    next?.focus?.({ preventScroll: true });
    saveGroupLayout(box, layout, group ? `已将订阅源移入“${group}”分组。` : '已恢复自动分组。');
  }

  function replaceGroup(layout, original, replacement) {
    layout.groups = layout.groups.map(group => group === original ? replacement : group);
    if (layout.batchTarget === original) layout.batchTarget = replacement;
    if (layout.references.has(original) && original !== replacement) {
      layout.references.set(replacement, layout.references.get(original));
      layout.references.delete(original);
    }
    for (const [id, group] of Object.entries(layout.assignments)) {
      if (group === original) layout.assignments[id] = replacement;
    }
    const oldKey = customGroupKey(original);
    const newKey = customGroupKey(replacement);
    layout.collapsed = layout.collapsed.map(key => key === oldKey ? newKey : key);
  }

  function removeGroup(layout, name) {
    layout.groups = layout.groups.filter(group => group !== name);
    if (layout.batchTarget === name) delete layout.batchTarget;
    layout.references.delete(name);
    for (const [id, group] of Object.entries(layout.assignments)) if (group === name) delete layout.assignments[id];
    layout.collapsed = layout.collapsed.filter(key => key !== customGroupKey(name));
  }

  function handleGroupManagerClick(box, toolbar, target) {
    const layout = layoutFor(box);
    const copy = target.closest?.('[data-source-card-copy-group]');
    if (copy) return copyGroup(box, toolbar, layout, copy.dataset.sourceCardCopyGroup);
    if (target.closest?.('[data-source-card-create-group]')) {
      const input = toolbar.querySelector('[data-source-card-new-group]');
      const result = validateGroupName(input?.value, layout);
      if (result.error) { announceLayout(box, result.error); input?.focus?.(); return; }
      layout.groups.push(result.name);
      input.value = '';
      renderGroupManager(box, toolbar, layout);
      renderGroupOverview(box, layout, new Map(layout.sources.map(source => [safeId(source?.id), source])));
      refreshCardGroupSelects(box, layout);
      saveGroupLayout(box, layout, `已创建“${result.name}”分组。`);
      input.focus();
      return;
    }
    const rename = target.closest?.('[data-source-card-rename]');
    if (rename) {
      const original = safeGroupName(rename.dataset.sourceCardRename);
      const input = rename.parentNode?.querySelector?.('[data-source-card-rename-value]');
      const result = validateGroupName(input?.value, layout, original);
      if (result.error) { announceLayout(box, result.error); input?.focus?.(); return; }
      replaceGroup(layout, original, result.name);
      renderGroupManager(box, toolbar, layout);
      applyLayout(box, layout.sources || []);
      refreshPositions(box);
      refreshCardGroupSelects(box, layout);
      saveGroupLayout(box, layout, `已将分组重命名为“${result.name}”。`);
      toolbar.querySelectorAll('[data-source-card-rename-value]')[layout.groups.indexOf(result.name)]?.focus();
      return;
    }
    const remove = target.closest?.('[data-source-card-delete-group]');
    if (remove) {
      const name = safeGroupName(remove.dataset.sourceCardDeleteGroup);
      removeGroup(layout, name);
      renderGroupManager(box, toolbar, layout);
      applyLayout(box, layout.sources || []);
      refreshPositions(box);
      refreshCardGroupSelects(box, layout);
      saveGroupLayout(box, layout, `已删除“${name}”分组，组内原卡恢复自动分组，引用已移除。`);
      toolbar.querySelector('[data-source-card-new-group]')?.focus();
    }
  }

  function createLayoutToolbar(box) {
    const parent = box.parentNode;
    if (!parent || parent.querySelector?.('[data-source-card-layout]')) return parent?.querySelector?.('[data-source-card-layout]') || null;
    const toolbar = create('div');
    toolbar.className = 'source-card-layout';
    toolbar.dataset.sourceCardLayout = 'true';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', '订阅源布局');
    const label = create('label'); label.className = 'source-card-layout-label'; label.textContent = '显示方式';
    const select = create('select'); select.className = 'input source-card-layout-select'; select.dataset.sourceCardGroupMode = 'true';
    select.setAttribute('aria-label', '订阅源显示方式');
    for (const [value, text] of [['flat', '平铺排序'], ['grouped', '按分组显示']]) { const option = create('option'); option.value = value; option.textContent = text; select.appendChild(option); }
    const reset = create('button'); reset.type = 'button'; reset.className = 'btn btn-ghost btn-sm'; reset.dataset.sourceCardReset = 'true'; reset.textContent = '恢复默认顺序';
    const manager = create('div'); manager.className = 'source-card-group-manager'; manager.dataset.sourceCardGroupManager = 'true';
    const managerLabel = create('label'); managerLabel.className = 'source-card-group-manager-label'; managerLabel.textContent = '自定义分组';
    const newGroup = create('input'); newGroup.type = 'text'; newGroup.className = 'input source-card-group-name'; newGroup.maxLength = 40; newGroup.placeholder = '新分组名称'; newGroup.dataset.sourceCardNewGroup = 'true'; newGroup.setAttribute('aria-label', '新建自定义分组名称');
    const createGroup = create('button'); createGroup.type = 'button'; createGroup.className = 'btn btn-ghost btn-sm'; createGroup.dataset.sourceCardCreateGroup = 'true'; createGroup.textContent = '添加分组';
    const groupList = create('div'); groupList.className = 'source-card-custom-groups'; groupList.dataset.sourceCardCustomGroups = 'true'; groupList.hidden = true; groupList.setAttribute('aria-label', '自定义分组列表');
    const batch = create('div'); batch.className = 'source-card-batch'; batch.dataset.sourceCardBatch = 'true';
    batch.setAttribute('role', 'group'); batch.setAttribute('aria-label', '批量移动订阅卡片');
    const count = create('span'); count.dataset.sourceCardBatchCount = 'true'; count.setAttribute('role', 'status');
    const all = create('button'); all.type = 'button'; all.className = 'btn btn-ghost btn-sm'; all.textContent = '全选卡片（含折叠）';
    all.dataset.sourceCardBatchAll = 'true';
    const clear = create('button'); clear.type = 'button'; clear.className = 'btn btn-ghost btn-sm'; clear.textContent = '清空选择';
    clear.dataset.sourceCardBatchClear = 'true';
    const target = create('select'); target.className = 'input source-card-layout-select';
    target.dataset.sourceCardBatchTarget = 'true'; target.setAttribute('aria-label', '批量移动目标分组');
    const apply = create('button'); apply.type = 'button'; apply.className = 'btn btn-ghost btn-sm'; apply.textContent = '移动所选';
    apply.dataset.sourceCardBatchApply = 'true';
    batch.append(count, all, clear, target, apply);
    all.addEventListener('click', () => {
      const layout = layoutFor(box);
      layout.selected = new Set(layout.order);
      refreshSelection(box, toolbar, layout);
    });
    clear.addEventListener('click', () => {
      const layout = layoutFor(box);
      layout.selected.clear();
      refreshSelection(box, toolbar, layout);
      all.focus();
    });
    target.addEventListener('change', () => { layoutFor(box).batchTarget = target.value; });
    apply.addEventListener('click', () => moveSelection(box, toolbar, layoutFor(box)));
    managerLabel.append(newGroup, createGroup); manager.append(managerLabel, groupList, batch);
    const status = create('span');
    status.dataset.sourceCardLayoutStatus = 'true';
    status.setAttribute('role', 'status');
    const overview = create('details');
    overview.className = 'source-card-overview';
    overview.dataset.sourceCardOverview = 'true';
    const note = create('p');
    note.textContent = '每组按来源去重，引用可跨组重复。节点数按来源相加，配额仅汇总已知快照，剩余按各来源分别计算。健康小图仅记录本页最近 7 次来源刷新，按刷新顺序等距显示；待评估不计入分母，成员变化重置，切换账号或刷新页面清除，不代表服务器历史可用率。';
    const rows = create('ul');
    rows.className = 'source-card-overview-rows';
    rows.setAttribute('aria-label', '各组来源健康与流量配额');
    const comparison = create('fieldset');
    comparison.className = 'source-card-comparison';
    overview.append(create('summary'), note, comparison, rows);
    label.appendChild(select); toolbar.append(status, label, reset, overview, manager);
    parent.insertBefore(toolbar, box);
    toolbar.addEventListener('change', event => {
      if (!event.target?.matches?.('[data-source-card-group-mode]')) return;
      const layout = layoutFor(box); layout.grouped = event.target.value === 'grouped'; writeLayout(layout); applyLayout(box, layout.sources || []); refreshPositions(box);
      announceLayout(box, layout.grouped ? '分组显示时仅限组内排序。' : '可拖拽或使用上移、下移排序。');
    });
    toolbar.addEventListener('click', event => {
      if (event.target?.closest?.('[data-source-card-create-group], [data-source-card-rename], [data-source-card-delete-group], [data-source-card-copy-group]')) {
        handleGroupManagerClick(box, toolbar, event.target);
        return;
      }
      if (!event.target?.closest?.('[data-source-card-reset]')) return;
      const layout = layoutFor(box);
      layout.order = (layout.sources || []).map(source => safeId(source?.id)).filter(Boolean);
      writeLayout(layout);
      applyLayout(box, layout.sources || []);
      refreshPositions(box);
      announceLayout(box, '已恢复默认顺序。');
    });
    return toolbar;
  }

  function parseTime(value, now = Date.now()) {
    let parsed = null;
    if (integer(value) && value > 0) parsed = value < 100000000000 ? value * 1000 : value;
    else if (typeof value === 'string' && value.trim() && value.length <= 64) {
      const normalized = value.trim().replace(' ', 'T');
      parsed = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : normalized + '+08:00');
    }
    if (!integer(parsed) || parsed > MAX_DATE || parsed > now) return null;
    return parsed;
  }

  function formatBytes(value) {
    if (!integer(value)) return '未知';
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let amount = value, index = 0;
    while (amount >= 1024 && index < units.length - 1) { amount /= 1024; index++; }
    const digits = index === 0 ? 0 : amount >= 10 ? 1 : 2;
    return `${amount.toFixed(digits)} ${units[index]}`;
  }

  function trafficInfo(subscription) {
    const traffic = subscription && typeof subscription.traffic === 'object' && !Array.isArray(subscription.traffic) ? subscription.traffic : null;
    const total = traffic && integer(traffic.total) && traffic.total > 0 ? traffic.total : null;
    const upload = traffic && integer(traffic.upload) ? traffic.upload : null;
    const download = traffic && integer(traffic.download) ? traffic.download : null;
    const used = total !== null && upload !== null && download !== null && Number.isSafeInteger(upload + download) ? upload + download : null;
    const percent = used === null ? null : Math.min(100, Math.round(used / total * 100));
    const remaining = used === null ? null : Math.max(0, total - used);
    const expire = traffic && integer(traffic.expire) && traffic.expire > 0 && traffic.expire <= Math.floor(MAX_DATE / 1000) ? traffic.expire * 1000 : null;
    return { known: used !== null, total, upload, download, used, remaining, percent, expire, over: used !== null && used > total };
  }

  function healthInfo(subscription, now = Date.now()) {
    const traffic = trafficInfo(subscription);
    const sync = parseTime(subscription?.last_sync, now);
    const trafficAt = parseTime(subscription?.traffic_updated, now);
    const age = sync === null ? null : now - sync;
    const expiryDays = traffic.expire === null ? null : Math.ceil((traffic.expire - now) / DAY);
    let state = 'unknown', label = '待评估', reason = '尚未提供有效同步时间。';
    if (traffic.expire !== null && traffic.expire <= now) {
      state = 'expired'; label = '已到期'; reason = '来源到期时间已过去。';
    } else if (traffic.remaining === 0) {
      state = 'attention'; label = traffic.over ? '超出配额' : '配额耗尽'; reason = '已用流量达到或超过配额。';
    } else if (traffic.known && traffic.used / traffic.total >= 0.9) {
      state = 'attention'; label = '流量告急'; reason = '已用流量达到配额的 90%。';
    } else if (expiryDays !== null && expiryDays <= 2) {
      state = 'attention'; label = '即将到期'; reason = '订阅将在两天内到期。';
    } else if (age !== null && age > 7 * DAY) {
      state = 'stale'; label = '同步过久'; reason = '上次同步超过七天。';
    } else if (age !== null && age > 2 * DAY) {
      state = 'attention'; label = '需关注'; reason = '上次同步超过两天，建议刷新来源。';
    } else if (traffic.known && trafficAt !== null && now - trafficAt > 2 * DAY) {
      state = 'attention'; label = '流量待更新'; reason = '流量快照超过两天。';
    } else if (age !== null) {
      state = 'healthy'; label = '健康'; reason = '最近两天内已同步。';
    }
    return { state, label, reason, age, traffic, sync, trafficAt, expiryDays };
  }

  function cardFor(target) {
    const card = target?.closest?.('.sub-source');
    return card && cardStates.has(card) ? card : null;
  }

  function ensureMenu() {
    if (menu || typeof document === 'undefined' || !document.body) return menu;
    menu = create('div');
    menu.id = 'source-card-menu';
    menu.className = 'source-card-menu';
    menu.hidden = true;
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '订阅源快捷操作');
    menu.tabIndex = -1;
    document.body.appendChild(menu);
    menu.addEventListener('keydown', event => {
      const items = [...(menu.querySelectorAll?.('[role="menuitem"]') || [])].filter(item => !item.disabled && !item.hidden);
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMenu(); return; }
      if (event.key === 'Tab') { closeMenu(); return; }
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus?.();
      }
    });
    return menu;
  }

  function closeMenu(restore = true) {
    const previous = active?.trigger;
    active = null;
    previous?.setAttribute('aria-expanded', 'false');
    previous?.removeAttribute('aria-controls');
    if (menu) { menu.hidden = true; menu.replaceChildren(); }
    if (restore) previous?.focus?.({ preventScroll: true });
  }

  function openMenu(card, clientX, clientY) {
    clearLongPress();
    const trigger = cardStates.get(card)?.trigger;
    if (!trigger || trigger.disabled || !card.isConnected) return false;
    const target = ensureMenu();
    if (!target) return false;
    closeMenu(false);
    active = { card, trigger };
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', target.id);
    const actions = [
      ['edit', '编辑来源', 'data-editsub'],
      ['sync', '立即同步', 'data-sync'],
      ['delete', '删除来源', 'data-delsub'],
    ];
    for (const [action, label, attr] of actions) {
      const item = create('button');
      item.type = 'button'; item.className = 'source-card-menu-item'; item.dataset.sourceCardAction = action;
      item.setAttribute('role', 'menuitem'); item.textContent = label;
      const original = card.querySelector(`[${attr}]`);
      item.disabled = !original || original.disabled;
      item.tabIndex = -1;
      item.addEventListener('click', event => {
        event.preventDefault();
        if (item.disabled || original.disabled || !card.isConnected || active?.card !== card) return;
        closeMenu(false);
        original?.focus?.({ preventScroll: true });
        original?.click?.();
      });
      target.appendChild(item);
    }
    target.hidden = false;
    const anchor = trigger.getBoundingClientRect();
    const left = clientX ?? anchor.right - target.offsetWidth;
    const top = clientY ?? anchor.bottom + 4;
    target.style.left = `${Math.max(8, Math.min(left, innerWidth - target.offsetWidth - 8))}px`;
    target.style.top = `${Math.max(8, Math.min(top, innerHeight - target.offsetHeight - 8))}px`;
    const first = [...(target.querySelectorAll?.('[role="menuitem"]') || [])].find(item => !item.disabled);
    (first || target).focus({ preventScroll: true });
    return true;
  }

  function clearLongPress() {
    if (longPress) clearTimeout(longPress.timer);
    longPress = null;
  }

  function interactive(target) {
    return Boolean(target?.closest?.('button, a, input, label, select, textarea, summary, [contenteditable], [role="button"]'));
  }

  function bindBox(box) {
    if (!box || boxes.has(box)) return;
    boxes.add(box);
    box.addEventListener('click', event => {
      const collapse = event.target?.closest?.('[data-source-card-collapse]');
      if (collapse && box.contains(collapse)) {
        event.preventDefault();
        toggleGroup(box, collapse.dataset.sourceCardCollapse, collapse);
        return;
      }
      const move = event.target?.closest?.('[data-source-card-move]');
      const movedCard = cardFor(event.target);
      if (move && movedCard) {
        if (!move.disabled) moveCard(box, movedCard, move.dataset.sourceCardMove);
        return;
      }
      const trigger = event.target?.closest?.('[data-source-card-menu-trigger]');
      const card = cardFor(event.target);
      if (!trigger || !card) return;
      event.preventDefault(); event.stopPropagation();
      if (active?.card === card) closeMenu();
      else openMenu(card);
    });
    box.addEventListener('contextmenu', event => {
      const card = cardFor(event.target);
      if (!card || interactive(event.target)) return;
      event.preventDefault();
      openMenu(card, event.clientX, event.clientY);
    });
    box.addEventListener('keydown', event => {
      const card = cardFor(event.target);
      if (!card || interactive(event.target) && !event.target.matches?.('[data-source-card-menu-trigger]')) return;
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault(); openMenu(card);
      }
    });
    box.addEventListener('dragstart', event => {
      const card = cardFor(event.target);
      if (!card || interactive(event.target)) return;
      card.dataset.sourceCardDragging = 'true';
      if (event.dataTransfer?.setData) event.dataTransfer.setData('application/x-subhub-source-order', 'move');
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    box.addEventListener('dragover', event => {
      const card = cardFor(event.target);
      const source = box.querySelector('[data-source-card-dragging="true"]');
      if (!card || !source || source === card) return;
      event.preventDefault();
      if (source.parentNode !== card.parentNode) {
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
        announceLayout(box, '仅限组内排序，跨组排序请切换到平铺。');
        return;
      }
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      announceLayout(box, '松开后移到目标订阅源前。');
      card.dataset.sourceCardDropTarget = 'true';
    });
    box.addEventListener('dragleave', event => {
      const card = cardFor(event.target);
      if (card && !card.contains(event.relatedTarget)) delete card.dataset.sourceCardDropTarget;
    });
    box.addEventListener('drop', event => {
      const source = box.querySelector('[data-source-card-dragging="true"]');
      const target = cardFor(event.target);
      if (!source || !target || source === target) return;
      event.preventDefault();
      moveCard(box, source, null, target);
      delete source.dataset.sourceCardDragging;
      delete target.dataset.sourceCardDropTarget;
    });
    box.addEventListener('dragend', () => {
      if (box.querySelector('[data-source-card-dragging]')) announceLayout(box, '未移动订阅源，顺序未变。');
      box.querySelectorAll('[data-source-card-dragging], [data-source-card-drop-target]').forEach(card => {
        delete card.dataset.sourceCardDragging; delete card.dataset.sourceCardDropTarget;
      });
    });
    box.addEventListener('pointerdown', event => {
      clearLongPress();
      const card = cardFor(event.target);
      if (!card || interactive(event.target) || !['touch', 'pen'].includes(event.pointerType)) return;
      const { clientX, clientY } = event;
      longPress = { clientX, clientY, timer: setTimeout(() => openMenu(card, clientX, clientY), 560) };
    }, { passive: true });
    box.addEventListener('pointermove', event => {
      if (longPress && Math.hypot(event.clientX - longPress.clientX, event.clientY - longPress.clientY) > 10) clearLongPress();
    }, { passive: true });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) box.addEventListener(type, clearLongPress, { passive: true });
  }

  function enhanceCard(card, subscription, index, now, box, layout) {
    const info = healthInfo(subscription, now);
    const { expire, known, percent, remaining } = info.traffic;
    if (!cardStates.has(card)) {
      const badge = create('span');
      badge.dataset.sourceCardHealth = 'true';
      badge.className = 'source-card-health';
      const expiry = create('span');
      expiry.className = 'source-card-expiry';
      const trigger = create('button');
      trigger.type = 'button';
      trigger.dataset.sourceCardMenuTrigger = 'true';
      trigger.className = 'icon-btn source-card-menu-trigger';
      trigger.textContent = '⋯';
      trigger.setAttribute('aria-haspopup', 'menu');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.setAttribute('aria-keyshortcuts', 'Shift+F10');
      const groupSelect = create('select');
      groupSelect.className = 'input source-card-group-select';
      groupSelect.dataset.sourceCardGroupSelect = 'true';
      groupSelect.setAttribute('aria-label', '选择订阅源分组');
      const moveUp = create('button');
      moveUp.type = 'button'; moveUp.className = 'btn btn-ghost btn-sm source-card-move'; moveUp.dataset.sourceCardMove = 'up'; moveUp.textContent = '上移';
      moveUp.setAttribute('aria-label', '上移订阅源');
      const moveDown = create('button');
      moveDown.type = 'button'; moveDown.className = 'btn btn-ghost btn-sm source-card-move'; moveDown.dataset.sourceCardMove = 'down'; moveDown.textContent = '下移';
      moveDown.setAttribute('aria-label', '下移订阅源');
      const details = card.querySelector('.sub-source-info');
      const actions = card.querySelector('.sub-source-actions');
      if (!details || !actions) return;
      const pickLabel = create('label');
      pickLabel.className = 'source-card-pick';
      pickLabel.textContent = '选择';
      const pick = create('input');
      pick.type = 'checkbox';
      pick.addEventListener('change', () => {
        const current = layoutFor(box);
        if (pick.checked) current.selected.add(pick.dataset.sourceCardPick);
        else current.selected.delete(pick.dataset.sourceCardPick);
        refreshSelection(box, box.parentNode?.querySelector('[data-source-card-layout]'), current);
      });
      pickLabel.prepend(pick);
      details.prepend(pickLabel);
      (details.querySelector('.sub-source-name') || details).prepend(badge);
      details.appendChild(expiry);
      actions.append(moveUp, moveDown, groupSelect, trigger);
      const progress = card.querySelector('.traffic-bar');
      card.draggable = true;
      card.tabIndex = 0;
      card.setAttribute('aria-roledescription', '可排序订阅源');
      groupSelect.addEventListener('change', () => changeCardGroup(box, card, subscription, groupSelect.value));
      cardStates.set(card, { badge, expiry, progress, trigger, moveUp, moveDown, groupSelect, pickLabel, pick });
    }
    const { badge, expiry, progress, trigger, groupSelect } = cardStates.get(card);
    const state = cardStates.get(card);
    state.pickLabel.hidden = !layout.groups.length;
    state.pick.dataset.sourceCardPick = safeId(subscription.id);
    state.pick.checked = layout.selected.has(state.pick.dataset.sourceCardPick);
    state.pick.setAttribute('aria-label', `选择 ${safeId(subscription.name || subscription.id)} 进行批量移动`);
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', `订阅来源 ${index + 1}，${info.label}`);
    state.healthLabel = info.label;
    updateGroupSelect(groupSelect, subscription, layout);
    trigger.setAttribute('aria-label', `打开订阅来源 ${index + 1} 快捷操作`);
    badge.dataset.state = info.state;
    badge.textContent = info.label;
    badge.title = info.reason;
    badge.setAttribute('aria-label', `健康状态：${info.label}。${info.reason}`);
    expiry.dataset.state = expire === null ? 'unknown' : expire <= now ? 'expired' : info.expiryDays <= 7 ? 'soon' : 'active';
    const date = expire === null ? '未知' : new Date(expire).toLocaleDateString('zh-CN');
    const quota = known ? `剩余 ${formatBytes(remaining)}` : '配额未知';
    expiry.textContent = `${expire !== null && expire <= now ? '已到期' : '到期'} ${date} · ${quota}`;
    if (progress) {
      progress.setAttribute('role', 'progressbar');
      progress.setAttribute('aria-label', '已用流量');
      if (known) progress.setAttribute('aria-valuenow', String(percent));
      else progress.removeAttribute('aria-valuenow');
      progress.setAttribute('aria-valuetext', known ? `已用 ${percent}%，${quota}` : quota);
    }
  }

  function resetCard(card) {
    const state = cardStates.get(card);
    if (!state) return;
    if (active?.card === card) closeMenu(false);
    for (const node of [state.badge, state.expiry, state.moveUp, state.moveDown, state.groupSelect, state.trigger, state.pickLabel]) node.remove();
    for (const name of ['role', 'aria-label', 'aria-valuenow', 'aria-valuetext']) state.progress?.removeAttribute(name);
    card.removeAttribute('role');
    card.removeAttribute('aria-label');
    card.removeAttribute('aria-posinset');
    card.removeAttribute('aria-setsize');
    card.removeAttribute('aria-roledescription');
    card.removeAttribute('draggable');
    card.removeAttribute('tabindex');
    cardStates.delete(card);
  }

  function update(box, subscriptions, options = {}) {
    if (!box || typeof box.querySelectorAll !== 'function') return false;
    bindBox(box);
    const list = Array.isArray(subscriptions) ? subscriptions : [];
    const previous = layoutStates.get(box);
    const layout = layoutFor(box, options.user);
    if (previous && previous !== layout) {
      const draft = box.parentNode?.querySelector?.('[data-source-card-new-group]');
      if (draft) draft.value = '';
      const overview = box.parentNode?.querySelector?.('[data-source-card-overview]');
      if (overview) overview.open = false;
    }
    layout.snapshotAt = integer(options.now) ? options.now : Date.now();
    layout.snapshotVersion = (layout.snapshotVersion || 0) + 1;
    layout.sources = list;
    ensureOrder(layout, list);
    createLayoutToolbar(box);
    const toolbar = box.parentNode?.querySelector?.('[data-source-card-layout]');
    if (toolbar) toolbar.hidden = list.length === 0;
    renderGroupManager(box, toolbar, layout);
    const select = toolbar?.querySelector?.('[data-source-card-group-mode]');
    if (select) select.value = layout.grouped ? 'grouped' : 'flat';
    announceLayout(box, layout.grouped ? '分组显示时仅限组内排序。' : '可拖拽或使用上移、下移排序。');
    applyLayout(box, list);
    const byId = new Map(list.filter(source => source?.id).map(source => [String(source.id), source]));
    clearLongPress();
    [...box.querySelectorAll('.sub-source')].forEach((card, index) => {
      const source = byId.get(card.dataset?.id);
      if (source) enhanceCard(card, source, index, layout.snapshotAt, box, layout);
      else resetCard(card);
    });
    refreshPositions(box);
    if (active?.card && !box.contains?.(active.card)) closeMenu(false);
    return true;
  }

  function clear() {
    clearLongPress(); closeMenu(false);
    for (const box of boxes) {
      const cards = [...box.querySelectorAll('.sub-source')];
      for (const card of cards) resetCard(card);
      for (const card of cards) { card.remove?.(); box.appendChild(card); }
      for (const group of [...box.querySelectorAll('.source-card-group')]) group.remove();
      const toolbar = box.parentNode?.querySelector?.('[data-source-card-layout]');
      if (toolbar) {
        toolbar.hidden = true;
        toolbar.querySelector('[data-source-card-new-group]').value = '';
        toolbar.querySelector('[data-source-card-custom-groups]').replaceChildren();
        toolbar.querySelector('[data-source-card-batch-target]').replaceChildren();
        toolbar.querySelector('[data-source-card-batch-count]').textContent = '';
        toolbar.querySelector('[data-source-card-batch]').hidden = true;
        toolbar.querySelector('[data-source-card-layout-status]').textContent = '';
        toolbar.querySelector('[data-source-card-group-mode]').value = 'flat';
        const overview = toolbar.querySelector('[data-source-card-overview]');
        overview.open = false;
        overview.querySelector('summary').textContent = '';
        overview.querySelector('.source-card-comparison').replaceChildren();
        overview.querySelector('.source-card-overview-rows').replaceChildren();
      }
      layoutStates.delete(box);
    }
  }

  function installDocumentListener() {
    if (listenersReady || typeof document === 'undefined') return;
    listenersReady = true;
    document.addEventListener('pointerdown', event => {
      if (active && !menu.contains(event.target) && !active.trigger.contains(event.target)) closeMenu(false);
    }, true);
    document.addEventListener('focusin', event => {
      if (active && !menu.contains(event.target) && active.trigger !== event.target) closeMenu(false);
    });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && active) { event.preventDefault(); closeMenu(); } });
  }

  installDocumentListener();
  globalThis.SubHubSourceCards = Object.freeze({ update, clear, healthInfo, trafficInfo, formatBytes });
})();
