'use strict';

(() => {
  const MAX_SOURCES = 100;
  const FRESH_MS = 48 * 60 * 60 * 1000;
  const MAX_DATE = 8640000000000000;
  let dependencies = {}, root = null, body = null, owner = null;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (chinese, translated) => english() ? translated : chinese;
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const safeBytes = value => Number.isSafeInteger(value) && value >= 0;
  const create = (tag, value, className) => {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = String(value);
    if (className) node.className = className;
    return node;
  };
  const timestamp = value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 64) return null;
    const normalized = value.trim().replace(' ', 'T');
    const parsed = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : normalized + '+08:00');
    return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_DATE ? parsed : null;
  };

  function aggregate(subs, now = Date.now()) {
    const clock = Number.isSafeInteger(now) && now >= 0 && now <= MAX_DATE ? now : Date.now();
    let quotaTotal = 0, usedTotal = 0, remainingTotal = 0, totalSafe = true;
    const sources = [];
    for (const subscription of Array.isArray(subs) ? subs.slice(0, MAX_SOURCES) : []) {
      if (!record(subscription)) continue;
      const traffic = record(subscription.traffic) ? subscription.traffic : null;
      const valid = traffic && safeBytes(traffic.total) && traffic.total > 0 && safeBytes(traffic.upload) && safeBytes(traffic.download) &&
        Number.isSafeInteger(traffic.upload + traffic.download);
      const used = valid ? traffic.upload + traffic.download : null;
      const remaining = valid ? Math.max(0, traffic.total - used) : null;
      const overQuota = valid && used > traffic.total;
      const updatedAt = timestamp(subscription.traffic_updated);
      const updateState = updatedAt === null ? 'unknown' : updatedAt > clock ? 'future' : clock - updatedAt <= FRESH_MS ? 'fresh' : 'stale';
      const expiry = traffic && safeBytes(traffic.expire) && traffic.expire > 0 && traffic.expire <= Math.floor(MAX_DATE / 1000) ? traffic.expire * 1000 : null;
      const expiryState = expiry === null ? 'unknown' : expiry <= clock ? 'expired' : 'active';
      sources.push({
        labelIndex: sources.length + 1,
        known: Boolean(valid),
        total: valid ? traffic.total : null,
        used,
        remaining,
        percent: valid ? Math.min(100, Math.round(used / traffic.total * 100)) : null,
        overQuota: Boolean(overQuota),
        updateState,
        updatedAt,
        expiryState,
        expiry,
      });
      if (valid) {
        if (Number.isSafeInteger(quotaTotal + traffic.total) && Number.isSafeInteger(usedTotal + used) && Number.isSafeInteger(remainingTotal + remaining)) {
          quotaTotal += traffic.total; usedTotal += used; remainingTotal += remaining;
        } else totalSafe = false;
      }
    }
    const known = sources.filter(source => source.known).length;
    return {
      sources,
      totalSources: sources.length,
      known,
      unknown: sources.length - known,
      quotaTotal: totalSafe && known ? quotaTotal : null,
      usedTotal: totalSafe && known ? usedTotal : null,
      remainingTotal: totalSafe && known ? remainingTotal : null,
      freshness: {
        fresh: sources.filter(source => source.updateState === 'fresh').length,
        stale: sources.filter(source => source.updateState === 'stale').length,
        unknown: sources.filter(source => source.updateState === 'unknown' || source.updateState === 'future').length,
      },
    };
  }

  function formatBytes(value) {
    if (value === 0) return '0 B';
    let amount = value, unit = 0;
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit++; }
    return (unit >= 3 ? amount.toFixed(2) : Math.round(amount)) + ' ' + units[unit];
  }

  function stateLabel(source) {
    const freshness = source.updateState === 'fresh' ? text('较新', 'Recent') : source.updateState === 'stale' ? text('超过 48 小时', 'Older than 48 hours') : source.updateState === 'future' ? text('更新时间无效', 'Invalid update time') : text('更新时间未知', 'Update time unknown');
    const expiry = source.expiryState === 'active' ? text('到期 ', 'Expires ') + new Date(source.expiry).toLocaleDateString(english() ? 'en-US' : 'zh-CN') :
      source.expiryState === 'expired' ? text('已到期', 'Expired') : text('到期时间未知', 'Expiry unknown');
    return freshness + ' · ' + expiry;
  }

  function clear() {
    owner = null;
    body?.replaceChildren();
    if (root) root.hidden = true;
  }

  function update() {
    if (!root || !body) return null;
    if (!authorized()) { clear(); return null; }
    owner = epoch();
    const data = aggregate(dependencies.getSubs?.());
    root.hidden = false;
    body.replaceChildren();
    body.appendChild(create('p', text('只展示当前已加载的订阅流量快照（最多 100 个来源）。这是供应商配额快照，不是历史用量趋势，也不是 Cloudflare 平台额度。更新时间以 traffic_updated 为准；超过 48 小时视为过旧，缺失/异常不会用同步时间代替。', 'Loaded subscription traffic snapshots only (up to 100 sources). These are provider quota snapshots, not historical usage trends or Cloudflare platform quotas. Freshness uses traffic_updated; over 48 hours is stale, and missing/invalid values are not replaced with sync time.'), 'panel-subscription-traffic-note'));
    const summary = data.known && data.quotaTotal !== null
      ? text('已知配额 ', 'Known quota ') + formatBytes(data.usedTotal) + ' / ' + formatBytes(data.quotaTotal) + text(' 已用 · 剩余 ', ' used · remaining ') + formatBytes(data.remainingTotal)
      : text('暂无可汇总的有效配额数据。', 'No valid quota data to summarize.');
    body.appendChild(create('p', summary + ' · ' + text('可用数据 ', 'Known ') + data.known + ' / ' + data.totalSources + ' · ' + text('较新 ', 'recent ') + data.freshness.fresh + ' · ' + text('过旧 ', 'stale ') + data.freshness.stale + ' · ' + text('未知时间 ', 'unknown time ') + data.freshness.unknown, 'panel-subscription-traffic-summary'));
    if (!data.totalSources) {
      body.appendChild(create('p', text('暂无已加载订阅来源。添加来源或刷新订阅后，可在此查看供应商提供的流量快照。', 'No loaded subscription sources. Add or refresh subscriptions to view provider traffic snapshots here.')));
      return data;
    }
    if (!data.known) body.appendChild(create('p', text('所有来源的配额字段均缺失或无效；未知数据不会按零流量计算。', 'Quota fields are missing or invalid for every source. Unknown values are not counted as zero usage.')));
    const chart = create('div', undefined, 'panel-subscription-traffic-chart');
    chart.setAttribute('role', 'list');
    chart.setAttribute('aria-label', text('订阅流量配额快照', 'Subscription traffic quota snapshots'));
    for (const source of data.sources) {
      const row = create('div', undefined, 'panel-subscription-traffic-row');
      row.setAttribute('role', 'listitem');
      row.appendChild(create('span', text('来源 ', 'Source ') + source.labelIndex, 'panel-subscription-traffic-name'));
      const value = source.known
        ? formatBytes(source.used) + ' / ' + formatBytes(source.total) + ' · ' + source.percent + '%' + (source.overQuota ? text(' · 超配额', ' · over quota') : '')
        : text('配额未知', 'Quota unknown');
      row.appendChild(create('span', value, 'panel-subscription-traffic-value'));
      const bar = create('div', undefined, 'panel-subscription-traffic-track');
      bar.setAttribute('aria-hidden', 'true');
      if (source.known) {
        const fill = create('span', undefined, 'panel-subscription-traffic-fill' + (source.overQuota ? ' is-over' : ''));
        fill.style.width = source.percent + '%';
        bar.appendChild(fill);
      } else bar.classList.add('is-unknown');
      row.appendChild(bar);
      row.appendChild(create('span', stateLabel(source), 'panel-subscription-traffic-meta'));
      chart.appendChild(row);
    }
    body.appendChild(chart);
    body.appendChild(create('p', text('来源按当前加载顺序匿名编号；图表最多展示 100 个来源。条形表示已用配额比例，超额时实际数字保留且条形封顶。未知或无效数据不会补零。', 'Sources are anonymized in loaded order; at most 100 are shown. Bars represent used quota and cap visually at 100%; over-quota values remain visible in text. Unknown or invalid values are never filled in as zero.'), 'panel-subscription-traffic-note'));
    return data;
  }

  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove();
    root = create('section', undefined, 'panel-subscription-traffic');
    root.appendChild(create('h2', text('订阅流量快照', 'Subscription traffic snapshots')));
    body = create('div'); root.appendChild(body); parent.appendChild(root); update(); return root;
  }

  window.SubHubPanelSubscriptionTraffic = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, aggregate });
})();
