'use strict';

(() => {
  const DAY = 86400000;
  const MAX_DATE = 8640000000000000;
  const boxes = new Set();
  const cardStates = new WeakMap();
  let active = null;
  let menu = null;
  let longPress = null;
  let listenersReady = false;

  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const create = tag => document.createElement(tag);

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
    return Boolean(target?.closest?.('button, a, input, select, textarea, summary, [contenteditable], [role="button"]'));
  }

  function bindBox(box) {
    if (!box || boxes.has(box)) return;
    boxes.add(box);
    box.addEventListener('click', event => {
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

  function enhanceCard(card, subscription, index, now) {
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
      const details = card.querySelector('.sub-source-info');
      const actions = card.querySelector('.sub-source-actions');
      if (!details || !actions) return;
      (details.querySelector('.sub-source-name') || details).prepend(badge);
      details.appendChild(expiry);
      actions.appendChild(trigger);
      const progress = card.querySelector('.traffic-bar');
      cardStates.set(card, { badge, expiry, progress, trigger });
    }
    const { badge, expiry, progress, trigger } = cardStates.get(card);
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', `订阅来源 ${index + 1}，${info.label}`);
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
    for (const node of [state.badge, state.expiry, state.trigger]) node.remove();
    for (const name of ['role', 'aria-label', 'aria-valuenow', 'aria-valuetext']) state.progress?.removeAttribute(name);
    card.removeAttribute('role');
    card.removeAttribute('aria-label');
    cardStates.delete(card);
  }

  function update(box, subscriptions, options = {}) {
    if (!box || typeof box.querySelectorAll !== 'function') return false;
    bindBox(box);
    const list = Array.isArray(subscriptions) ? subscriptions : [];
    const byId = new Map(list.filter(source => source?.id).map(source => [String(source.id), source]));
    const now = integer(options.now) ? options.now : Date.now();
    clearLongPress();
    [...box.querySelectorAll('.sub-source')].forEach((card, index) => {
      const source = byId.get(card.dataset?.id);
      if (source) enhanceCard(card, source, index, now);
      else resetCard(card);
    });
    if (active?.card && !box.contains?.(active.card)) closeMenu(false);
    return true;
  }

  function clear() {
    clearLongPress(); closeMenu(false);
    for (const box of boxes) {
      for (const card of box.querySelectorAll('.sub-source')) resetCard(card);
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
