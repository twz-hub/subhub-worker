'use strict';

(() => {
  const DAY = 86400000, OFFSET = 8 * 3600000;
  const skipped = new Set(['udp_unsupported', 'platform_restricted', 'dns']);
  let dependencies = {}, root = null, body = null, heading = null, generation = 0;
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (chinese, translated) => english() ? translated : chinese;
  const create = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = String(value);
    if (className) element.className = className;
    return element;
  };
  const timestamp = value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 64) return NaN;
    if (globalThis.SubHubTime && !globalThis.SubHubTime.validCalendarDate(value)) return NaN;
    const normalized = value.trim().replace(' ', 'T');
    return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : normalized + '+08:00');
  };
  function aggregate(nodes, now = Date.now()) {
    const clock = Number.isFinite(now) && now >= 0 ? now : 0;
    const end = Math.floor((clock + OFFSET) / DAY);
    const days = Array.from({ length: 28 }, (_, index) => ({
      date: new Date((end - 27 + index) * DAY).toISOString().slice(0, 10), samples: 0, failures: 0, successRate: null,
    }));
    let count = 0;
    for (const node of Array.isArray(nodes) ? nodes.slice(0, 5000) : []) {
      if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
      count++;
      for (const entry of (Array.isArray(node.history) ? node.history : []).slice(-14)) {
        if (!entry || skipped.has(entry.reason) || (entry.ok !== 0 && entry.ok !== 1)) continue;
        const measured = timestamp(entry.t);
        if (!Number.isFinite(measured) || measured > clock) continue;
        const index = Math.floor((measured + OFFSET) / DAY) - end + 27;
        if (index < 0 || index >= days.length) continue;
        days[index].samples++;
        days[index].failures += entry.ok === 0 ? 1 : 0;
      }
    }
    for (const day of days) if (day.samples) day.successRate = Math.round(100 * (day.samples - day.failures) / day.samples);
    return { count, days, samples: days.reduce((sum, day) => sum + day.samples, 0) };
  }
  function clear() {
    generation++;
    body?.replaceChildren();
    if (root) root.hidden = true;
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
    if (target && key.startsWith('day:')) {
      for (const sibling of target.parentNode?.children || []) sibling.tabIndex = sibling === target ? 0 : -1;
    }
    (target || heading)?.focus?.({ preventScroll: true });
  }
  function update() {
    if (!root || !body) return null;
    if (dependencies.authorized?.() !== true) { clear(); return null; }
    const focusKey = focusedKey();
    const owner = dependencies.epoch?.(), render = ++generation;
    const data = aggregate(dependencies.getNodes?.());
    root.hidden = false; body.replaceChildren();
    body.appendChild(create('p', text(
      '北京日期近 28 天；仅当前已加载节点（最多 5000 个），每节点最后 14 条保留 TCP 历史。排除跳过及未来记录；不混入 Clash 延迟，不代表全库存 SLA。',
      'Last 28 Beijing dates; loaded nodes only (up to 5,000), with each node’s last 14 retained TCP observations. Skipped and future records are excluded. No Clash latency; not an inventory-wide SLA.'
    ), 'panel-health-calendar-note'));
    body.appendChild(create('p', text('范围：', 'Scope: ') + data.count + text(' 个节点 · 有效样本 ', ' nodes · Valid samples ') + data.samples));
    if (!data.samples) {
      body.appendChild(create('p', text('暂无窗口内有效历史；未知不等于 0% 可用。测活并刷新节点后再查看。', 'No valid history in this window. Unknown does not mean 0% availability. Run health checks and refresh nodes.')));
      restoreFocus(focusKey);
      return data;
    }
    const grid = create('div', undefined, 'panel-health-calendar-grid');
    grid.setAttribute('role', 'group'); grid.setAttribute('aria-label', text('按日期查看 TCP 历史', 'TCP history by date'));
    const detail = create('p', text('选择日期查看样本。', 'Select a date to inspect samples.'));
    detail.setAttribute('role', 'status'); detail.setAttribute('aria-live', 'polite');
    const describe = day => day.date + text('：样本 ', ': samples ') + day.samples + text('，失败 ', ', failures ') + day.failures + text('，成功率 ', ', success rate ') + (day.successRate === null ? text('未知', 'unknown') : day.successRate + '%');
    const buttons = [];
    const focusButton = button => {
      for (const sibling of buttons) sibling.tabIndex = sibling === button ? 0 : -1;
      button?.focus?.();
    };
    for (const [index, day] of data.days.entries()) {
      const level = day.successRate === null ? 'unknown' : day.successRate === 100 ? 'good' : day.successRate >= 50 ? 'mixed' : 'poor';
      const button = create('button', day.date.slice(5), 'panel-health-calendar-day panel-health-calendar-' + level);
      button.type = 'button'; button.setAttribute('aria-label', describe(day)); button.setAttribute('aria-pressed', 'false');
      button.setAttribute('data-panel-focus-key', 'day:' + day.date);
      button.tabIndex = buttons.length ? -1 : 0;
      const current = () => dependencies.authorized?.() === true && owner === dependencies.epoch?.() && render === generation;
      button.addEventListener('click', () => {
        if (!current()) return;
        for (const sibling of buttons) sibling.setAttribute('aria-pressed', String(sibling === button));
        for (const sibling of buttons) sibling.tabIndex = sibling === button ? 0 : -1;
        detail.textContent = describe(day);
      });
      button.addEventListener('keydown', event => {
        if (!current()) return;
        const movement = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
        if (movement === undefined) return;
        event.preventDefault();
        const target = buttons[Math.max(0, Math.min(27, index + movement))];
        if (target) focusButton(target);
      });
      buttons.push(button); grid.appendChild(button);
    }
    body.append(grid, detail);
    const disclosure = create('details'), summary = create('summary', text('查看等价文字表', 'Equivalent text table'));
    summary.setAttribute('data-panel-focus-key', 'table');
    const table = create('table'), caption = create('caption', text('近 28 个北京日期的保留 TCP 历史', 'Retained TCP history for the last 28 Beijing dates'));
    const head = create('thead'), headings = create('tr');
    for (const title of [text('日期', 'Date'), text('样本', 'Samples'), text('失败', 'Failures'), text('成功率', 'Success rate')]) {
      const cell = create('th', title); cell.setAttribute('scope', 'col'); headings.appendChild(cell);
    }
    head.appendChild(headings);
    const entries = create('tbody');
    for (const day of data.days) {
      const row = create('tr');
      for (const value of [day.date, day.samples, day.failures, day.successRate === null ? text('未知', 'Unknown') : day.successRate + '%']) row.appendChild(create('td', value));
      entries.appendChild(row);
    }
    table.append(caption, head, entries); disclosure.append(summary, table); body.appendChild(disclosure);
    restoreFocus(focusKey);
    return data;
  }
  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section', undefined, 'panel-health-calendar');
    heading = create('h2', text('节点健康日历', 'Node health calendar')); heading.tabIndex = -1;
    root.appendChild(heading);
    body = create('div'); root.appendChild(body); parent.appendChild(root); update(); return root;
  }
  window.SubHubPanelHealthCalendar = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, aggregate });
})();
