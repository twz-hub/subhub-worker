'use strict';

(() => {
  const DAY = 86400000;
  const MAX_DATE = 8640000000000000;
  let dependencies = {}, root = null, body = null;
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
      sources.push({ labelIndex: sources.length + 1, score, nodeCount, deductions, newerAttempt: attempt !== null && (sync === null || attempt > sync) });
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
    body?.replaceChildren();
    if (root) root.hidden = true;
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
    if (!data.total) body.appendChild(create('p', text('添加订阅并同步后，可查看证据评分。', 'Add and sync subscriptions to view evidence scores.')));
    const cards = create('div', undefined, 'panel-sub-health-cards');
    for (const source of data.sources) {
      const card = create('article', undefined, 'panel-sub-health-card');
      card.appendChild(create('h3', text('来源 ', 'Source ') + source.labelIndex));
      card.appendChild(create('strong', source.score === null ? text('待评估', 'Unrated') : source.score + ' / 100', 'panel-sub-health-score'));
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
  window.SubHubPanelSubHealth = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, aggregate, mount, update, clear });
})();
