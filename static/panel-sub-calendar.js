'use strict';

(() => {
  const OFFSET = 8 * 3600000, MAX_TIME = 253402271999000;
  let dependencies = {}, root = null, body = null, heading = null, owner = null, generation = 0, monthOffset = 0, selectedDay = '';
  const allowed = () => dependencies.authorized?.() === true;
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const create = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = String(value);
    if (className) element.className = className;
    return element;
  };
  const dateKey = value => new Date(value + OFFSET).toISOString().slice(0, 10);
  function timestamp(value, clock) {
    if (typeof value !== 'string' || value.length > 64) return null;
    const normalized = value.trim().replace(' ', 'T');
    const match = /^(\d{4})-(\d{2})-(\d{2})T/.exec(normalized);
    if (!match || Number(match[1]) < 1970 || Number(match[2]) < 1 || Number(match[2]) > 12 || Number(match[3]) < 1 || Number(match[3]) > new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate()) return null;
    const parsed = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : normalized + '+08:00');
    return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= clock && parsed <= MAX_TIME ? parsed : null;
  }
  function aggregate(subs, now = Date.now()) {
    const clock = Number.isSafeInteger(now) && now >= 0 && now <= MAX_TIME ? now : Date.now();
    const events = [];
    let sources = 0;
    for (const source of Array.isArray(subs) ? subs.slice(0, 100) : []) {
      if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
      const index = ++sources;
      for (const [kind, value] of [['sync', source.last_sync], ['attempt', source.last_attempt]]) {
        const at = timestamp(value, clock);
        if (at !== null) events.push({ source: index, kind, day: dateKey(at) });
      }
      const expiry = source.traffic?.expire;
      if (Number.isSafeInteger(expiry) && expiry > 0 && expiry <= Math.floor(MAX_TIME / 1000)) events.push({ source: index, kind: 'expiry', day: dateKey(expiry * 1000) });
    }
    events.sort((first, second) => first.day.localeCompare(second.day) || first.source - second.source || first.kind.localeCompare(second.kind));
    return { sources, events, today: dateKey(clock) };
  }
  const eventLabel = kind => kind === 'sync' ? text('最近同步成功', 'Last successful sync') : kind === 'attempt' ? text('最近同步尝试（结果未知）', 'Last sync attempt (outcome unknown)') : text('供应商声明到期', 'Provider-reported expiry');
  function clear() {
    generation++; owner = null; monthOffset = 0; selectedDay = '';
    body?.replaceChildren(); if (root) root.hidden = true;
  }
  function focusedKey() {
    const active = document.activeElement;
    return body?.contains(active) ? active.getAttribute?.('data-panel-focus-key') || null : null;
  }
  function restoreFocus(key) {
    if (!key) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement && active.isConnected !== false) return;
    const pending = [body];
    let target = null;
    while (pending.length && !target) {
      const candidate = pending.shift();
      if (candidate?.getAttribute?.('data-panel-focus-key') === key) target = candidate;
      else pending.push(...(candidate?.children || []));
    }
    (target || heading)?.focus?.({ preventScroll: true });
  }
  function update() {
    if (!root || !body) return null;
    if (!allowed()) { clear(); return null; }
    if (owner !== dependencies.epoch?.()) { clear(); owner = dependencies.epoch?.(); }
    const focusKey = focusedKey();
    const revision = ++generation, session = owner;
    const current = () => allowed() && session === dependencies.epoch?.() && revision === generation;
    const data = aggregate(dependencies.getSubs?.());
    const [year, month] = data.today.split('-').map(Number);
    const display = new Date(Date.UTC(year, month - 1 + monthOffset, 1));
    const key = display.toISOString().slice(0, 7);
    const days = new Date(Date.UTC(display.getUTCFullYear(), display.getUTCMonth() + 1, 0)).getUTCDate();
    const events = data.events.filter(event => event.day.startsWith(key));
    if (!selectedDay.startsWith(key)) selectedDay = monthOffset === 0 ? data.today : key + '-01';
    root.hidden = false; body.replaceChildren();
    root.setAttribute('aria-label', text('订阅快照日历', 'Subscription snapshot calendar'));
    heading = create('h2', text('订阅快照日历', 'Subscription snapshot calendar')); heading.tabIndex = -1;
    body.appendChild(heading);
    body.appendChild(create('p', text('北京时间（UTC+8）。仅展示最多 100 个已加载来源的最近同步、最近尝试和供应商声明到期日；不是完整历史或自动同步计划。空白日期不代表没有操作。尝试不等于失败，到期日不保证服务届时失效。', 'Beijing time (UTC+8). Shows only the latest sync, latest attempt and provider-reported expiry from up to 100 loaded sources. This is not complete history or an automatic sync schedule. Empty days do not prove inactivity. Attempts are not failures; expiry does not guarantee service termination.')));
    if (!data.events.length) {
      body.appendChild(create('p', data.sources
        ? text('暂无可展示的有效快照事件。同步订阅后可查看已有快照；本工具不会发起同步。', 'No valid snapshot events. Sync subscriptions to see available snapshots; this tool does not start syncs.')
        : text('暂无来源。添加并同步订阅后可查看已有快照；本工具不会发起同步。', 'No sources. Add and sync subscriptions to see available snapshots; this tool does not start syncs.')));
      restoreFocus(focusKey);
      return data;
    }
    const navigation = create('div', undefined, 'sub-calendar-navigation');
    for (const [delta, label] of [[-1, text('上个月', 'Previous month')], [1, text('下个月', 'Next month')]]) {
      const button = create('button', label, 'btn btn-ghost'); button.type = 'button'; button.disabled = Math.abs(monthOffset + delta) > 12;
      button.setAttribute('data-panel-focus-key', 'month:' + (delta < 0 ? 'previous' : 'next'));
      button.addEventListener('click', () => {
        if (!current() || Math.abs(monthOffset + delta) > 12) return;
        monthOffset += delta; selectedDay = ''; update();
        body.querySelector?.('[aria-pressed="true"]')?.focus?.();
      });
      navigation.appendChild(button);
    }
    const monthHeading = create('strong', key); monthHeading.setAttribute('role', 'status'); navigation.appendChild(monthHeading); body.appendChild(navigation);
    body.appendChild(create('p', text('本月快照事件：', 'Snapshot events this month: ') + events.length + text(' · 来源：', ' · Sources: ') + data.sources));
    if (!events.length) body.appendChild(create('p', text('本月没有可展示的有效快照事件。可切换月份；未知日期不会补零或推断。', 'No valid snapshot events this month. Try another month; unknown dates are not inferred.')));
    const grid = create('div', undefined, 'sub-calendar-days'); grid.setAttribute('role', 'group'); grid.setAttribute('aria-label', text('选择日期查看事件', 'Select a date to inspect events'));
    for (const label of text('一 二 三 四 五 六 日', 'Mon Tue Wed Thu Fri Sat Sun').split(' ')) {
      const weekday = create('span', label, 'sub-calendar-weekday'); grid.appendChild(weekday);
    }
    const firstWeekday = (display.getUTCDay() + 6) % 7;
    for (let blank = 0; blank < firstWeekday; blank++) {
      const spacer = create('span'); spacer.setAttribute('aria-hidden', 'true'); grid.appendChild(spacer);
    }
    for (let day = 1; day <= days; day++) {
      const dayKey = key + '-' + String(day).padStart(2, '0'), count = events.filter(event => event.day === dayKey).length;
      const button = create('button', day + (count ? ' · ' + count : ''), 'btn btn-ghost'); button.type = 'button';
      button.setAttribute('data-panel-focus-key', 'day:' + dayKey);
      button.setAttribute('aria-label', dayKey + ' · ' + (count ? count + text(' 条快照事件', ' snapshot events') : text('无记录快照', 'No recorded snapshot')));
      button.setAttribute('aria-pressed', String(dayKey === selectedDay));
      button.tabIndex = dayKey === selectedDay ? 0 : -1;
      if (dayKey === data.today) button.setAttribute('aria-current', 'date');
      button.addEventListener('click', () => { if (current()) { selectedDay = dayKey; update(); body.querySelector?.('[aria-pressed="true"]')?.focus?.(); } });
      button.addEventListener('keydown', event => {
        if (!current() || event.altKey || event.ctrlKey || event.metaKey) return;
        const targets = { ArrowLeft: day - 1, ArrowRight: day + 1, ArrowUp: day - 7, ArrowDown: day + 7, Home: 1, End: days };
        if (!Object.hasOwn(targets, event.key)) return;
        event.preventDefault();
        selectedDay = key + '-' + String(Math.min(days, Math.max(1, targets[event.key]))).padStart(2, '0');
        update(); body.querySelector?.('[aria-pressed="true"]')?.focus?.();
      });
      grid.appendChild(button);
    }
    body.appendChild(grid);
    const detail = create('div'); detail.setAttribute('role', 'status');
    detail.appendChild(create('h3', selectedDay));
    const selected = events.filter(event => event.day === selectedDay), list = create('ul');
    for (const event of selected) list.appendChild(create('li', text('来源 ', 'Source ') + event.source + ' · ' + eventLabel(event.kind)));
    if (!selected.length) detail.appendChild(create('p', text('该日期没有记录快照，不能据此判断未发生同步。', 'No snapshot recorded on this date; sync inactivity cannot be inferred.')));
    detail.appendChild(list); body.appendChild(detail);
    const disclosure = create('details'), summary = create('summary', text('本月全部事件文字列表', 'All monthly events as text'));
    summary.setAttribute('data-panel-focus-key', 'events'); disclosure.appendChild(summary);
    const full = create('ul');
    for (const event of events) full.appendChild(create('li', event.day + ' · ' + text('来源 ', 'Source ') + event.source + ' · ' + eventLabel(event.kind)));
    if (!events.length) full.appendChild(create('li', text('无可展示事件', 'No events to display')));
    disclosure.appendChild(full); body.appendChild(disclosure);
    restoreFocus(focusKey);
    return data;
  }
  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section', undefined, 'panel-sub-calendar'); body = create('div'); root.appendChild(body); parent.appendChild(root); update(); return root;
  }
  window.SubHubPanelSubCalendar = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, aggregate });
})();
