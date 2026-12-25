'use strict';

(() => {
  const DAY = 86400000;
  const BEIJING_OFFSET = 8 * 3600000;
  const MAX_DATE = 8640000000000000;
  let dependencies = {}, root = null, body = null, selectedSources = new Set(), batchBusy = false, batchMessage = '', batchGeneration = 0;
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (chinese, translated) => english() ? translated : chinese;
  const focusVisible = element => element && element.isConnected !== false && !element.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
    (typeof element.getClientRects !== 'function' || element.getClientRects().length > 0);
  const documentVisible = () => !document.hidden && document.visibilityState !== 'hidden';
  const create = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = String(value);
    if (className) element.className = className;
    return element;
  };
  function timestamp(value, clock) {
    if (typeof value !== 'string' || !value.trim() || value.length > 64) return null;
    if (globalThis.SubHubTime && !globalThis.SubHubTime.validCalendarDate(value)) return null;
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
      let expiryDays = expiry === null ? null : Math.floor((expiry + BEIJING_OFFSET) / DAY) - Math.floor((clock + BEIJING_OFFSET) / DAY);
      if (expiry !== null && expiry <= clock && expiryDays >= 0) expiryDays = -1;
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
    batchGeneration++;
    selectedSources.clear(); batchBusy = false; batchMessage = '';
    body?.replaceChildren();
    if (root) root.hidden = true;
  }
  function renderExpiryCalendar(sources, parent, filter) {
    const calendar = create('section', undefined, 'panel-sub-health-calendar');
    const title = create('h3', text('到期日历', 'Expiry calendar')); title.id = 'subExpiryCalendarTitle'; calendar.setAttribute('aria-labelledby', title.id); calendar.appendChild(title);
    const days = new Map();
    sources.forEach(source => { if (source.expiryDays !== null) { const day = source.expiryDays; days.set(day, (days.get(day) || 0) + 1); } });
    const list = create('div', undefined, 'panel-sub-health-calendar-grid');
    for (let day = 0; day <= 14; day++) {
      const cell = create('button', undefined, 'panel-sub-health-calendar-day'); cell.type = 'button'; if (cell.dataset) cell.dataset.days = String(day);
      cell.setAttribute('aria-label', text(day === 0 ? '今天到期' : day + ' 天后到期', day === 0 ? 'Expires today' : 'Expires in ' + day + ' days'));
      cell.textContent = day === 0 ? text('今天', 'Today') : '+' + day;
      const count = days.get(day) || 0;
      cell.disabled = !count;
      cell.setAttribute('aria-pressed', 'false');
      if (count && cell.dataset) { cell.dataset.count = String(count); cell.title = text(count + ' 个来源', count + ' sources'); }
      cell.addEventListener('click', () => filter(cell, source => source.expiryDays === day));
      list.appendChild(cell);
    }
    calendar.appendChild(list); parent.appendChild(calendar);
  }
  function renderAnomalies(sources, parent) {
    const anomalies = sources.filter(source => source.newerAttempt);
    if (!anomalies.length) return;
    const section = create('section', undefined, 'panel-sub-health-anomalies');
    const heading = create('h3', text('同步异常', 'Sync anomalies')); heading.id = 'subHealthAnomaliesTitle';
    section.setAttribute('aria-labelledby', heading.id); section.appendChild(heading);
    const drill = create('details');
    const summary = create('summary', text('查看异常（' + anomalies.length + '）', 'View anomalies (' + anomalies.length + ')'));
    drill.appendChild(summary);
    const list = create('ul');
    anomalies.slice(0, 20).forEach(source => list.appendChild(create('li', text('来源 ' + source.labelIndex + '：有较新尝试但同步结果未知。', 'Source ' + source.labelIndex + ': newer attempt has no known sync result.'))));
    drill.appendChild(list); section.appendChild(drill);
    parent.appendChild(section);
  }
  function renderScoreDrilldown(sources, cards, parent) {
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
    const filter = (button, predicate) => {
      parent.querySelectorAll?.('[aria-pressed="true"]')?.forEach(item => item.setAttribute('aria-pressed', 'false'));
      button.setAttribute('aria-pressed', 'true');
      let visible = 0;
      cards.querySelectorAll?.('.panel-sub-health-card')?.forEach((card, cardIndex) => {
        const show = predicate(sources[cardIndex]); card.hidden = !show; if (show) visible++;
      });
      status.textContent = text(`当前显示 ${visible} / ${sources.length} 个来源。`, `Showing ${visible} of ${sources.length} sources.`);
    };
    groups.forEach(([key, label, predicate], index) => {
      const button = create('button', label, 'btn btn-ghost btn-sm'); button.type = 'button';
      button.setAttribute('aria-pressed', String(index === 0)); if (button.dataset) button.dataset.filter = key;
      button.addEventListener('click', () => filter(button, predicate));
      controls.appendChild(button);
    });
    section.appendChild(controls); section.appendChild(status); return { section, filter };
  }
  function update() {
    if (!root || !body) return null;
    if (dependencies.authorized?.() !== true) { clear(); return null; }
    const restoreBatchStatusFocus = body.contains?.(document.activeElement) && document.activeElement?.className === 'panel-sub-health-batch-status';
    const loadedSubs = dependencies.getSubs?.();
    const subscriptions = Array.isArray(loadedSubs) ? loadedSubs.slice(0, 100) : [];
    const editableSubscriptions = subscriptions.filter(subscription => record(subscription) && typeof subscription.id === 'string' && subscription.id);
    const editableIds = new Set(editableSubscriptions.map(subscription => subscription.id));
    for (const selected of selectedSources) if (!editableIds.has(selected)) selectedSources.delete(selected);
    const data = aggregate(subscriptions);
    root.setAttribute('aria-label', text('订阅证据评分', 'Subscription evidence scores'));
    root.hidden = false;
    body.replaceChildren();
    body.appendChild(create('h2', text('订阅证据评分卡', 'Subscription evidence scorecards')));
    if (!data.total) {
      body.appendChild(create('p', text('添加订阅并同步后，可查看证据评分。', 'Add and sync subscriptions to view evidence scores.')));
      return data;
    }
    body.appendChild(create('p', text('仅评估已加载元数据的完整性与新鲜度，不代表节点技术健康或连通率。同步占 60 分，配额证据占 25 分，节点数量占 15 分；48 小时与 7 天为证据窗口。无有效时间证据时不评分。', 'Scores describe completeness and freshness of loaded metadata, not node technical health or availability. Sync contributes 60 points, quota evidence 25, and node count 15; evidence windows are 48 hours and 7 days. No valid time evidence means unrated.'), 'panel-sub-health-note'));
    body.appendChild(create('p', text('已评分 ', 'Rated ') + data.rated + ' / ' + data.total + text(' · 平均 ', ' · Average ') + (data.average ?? '—')));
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
    if (editableSubscriptions.length && typeof dependencies.updateSource === 'function') {
      const batch = create('section', undefined, 'panel-sub-health-batch');
      const batchTitle = create('h3', text('批量编辑来源名称', 'Batch edit source names')); batchTitle.id = 'subBatchEditTitle';
      batch.setAttribute('aria-labelledby', batchTitle.id); batch.appendChild(batchTitle);
      batch.appendChild(create('p', text('选择来源并为名称添加统一前缀；逐项保存，部分失败会明确列出。', 'Select sources and add a shared name prefix; updates save individually and partial failures are reported.')));
      const choices = create('div', undefined, 'panel-sub-health-batch-list');
      editableSubscriptions.forEach(subscription => {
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
        const prefixValue = String(prefix.value || '').slice(0, 40);
        const targets = subscriptions.filter(item => selectedSources.has(item?.id));
        if (!prefixValue.trim() || !targets.length || batchBusy || typeof dependencies.updateSource !== 'function') {
          batchMessage = batchStatus.textContent = text('请输入名称前缀并选择至少一个来源。', 'Enter a prefix and select at least one source.'); return;
        }
        const owner = dependencies.epoch?.();
        const generation = ++batchGeneration;
        const current = () => generation === batchGeneration && dependencies.authorized?.() === true && owner === dependencies.epoch?.();
        const hadFocus = document.activeElement === apply || document.activeElement === batchStatus;
        batchBusy = true; apply.disabled = true; batchMessage = batchStatus.textContent = text('正在逐项保存…', 'Saving each source…');
        const results = [];
        for (const item of targets) {
          if (!current()) return;
          try {
            await dependencies.updateSource(item.id, { name: (prefixValue + String(item.name || '')).slice(0, 120) });
            if (!current()) return;
            results.push(true);
          } catch {
            if (!current()) return;
            results.push(false);
          }
        }
        if (!current()) return;
        batchBusy = false;
        const saved = results.filter(Boolean).length, failed = results.length - saved;
        batchMessage = batchStatus.textContent = failed
          ? text('已保存 ', 'Saved ') + saved + text(' 项；', ' items; ') + failed + text(' 项失败。失败项保留原值，可重新选择重试。', ' failed. Failed items keep their previous values and can be retried.')
          : text('已逐项保存 ', 'Saved ') + saved + text(' 个来源。', ' sources individually.');
        if (saved) { selectedSources.clear(); void Promise.resolve(dependencies.onBatchUpdated?.()).catch(() => {}); }
        if (!current()) return;
        const active = document.activeElement;
        const restoreFocus = hadFocus && (!active || active === apply || active === batchStatus || active === document.body ||
          active === document.documentElement);
        update();
        const target = body.querySelector?.('.panel-sub-health-batch-status');
        if (restoreFocus && current() && documentVisible() && focusVisible(root) && focusVisible(target)) target.focus?.({ preventScroll: true });
      });
      batch.appendChild(apply); batch.appendChild(batchStatus);
      body.appendChild(batch);
      if (restoreBatchStatusFocus && documentVisible() && focusVisible(root) && focusVisible(batchStatus)) batchStatus.focus?.({ preventScroll: true });
    }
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
    const drilldown = renderScoreDrilldown(data.sources, cards, body);
    body.appendChild(drilldown.section);
    if (data.sources.some(source => source.expiryDays !== null && source.expiryDays >= 0 && source.expiryDays <= 14)) renderExpiryCalendar(data.sources, body, drilldown.filter);
    renderAnomalies(data.sources, body);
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
  window.SubHubPanelSubHealth = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, aggregate, mount, update, clear });
})();
