'use strict';

(() => {
  const DAY = 86400000;
  const MAX_DATE = 8640000000000000;
  const boxes = new Set();
  const cardStates = new WeakMap();
  const layoutStates = new WeakMap();
  const STORAGE_KEY = 'subhub.source-card-layout.v2';
  let groupSequence = 0;
  let active = null;
  let menu = null;
  let longPress = null;
  let listenersReady = false;

  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const create = tag => document.createElement(tag);

  function safeId(value) {
    if (value === null || value === undefined) return '';
    const text = String(value).trim();
    return text.length > 160 ? text.slice(0, 160) : text;
  }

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
    const fallback = { order: [], grouped: false };
    try {
      const storage = globalThis.localStorage;
      const parsed = storage?.getItem?.(storageKey(user));
      if (!parsed) return fallback;
      const value = JSON.parse(parsed);
      if (!value || typeof value !== 'object') return fallback;
      const order = Array.isArray(value.order) ? [...new Set(value.order.map(safeId).filter(Boolean))].slice(0, 500) : [];
      return { order, grouped: value.grouped === true };
    } catch { return fallback; }
  }

  function writeLayout(layout) {
    try {
      globalThis.localStorage?.setItem?.(storageKey(layout.user), JSON.stringify({
        order: [...new Set((layout.order || []).map(safeId).filter(Boolean))].slice(0, 500),
        grouped: layout.grouped === true,
      }));
    } catch {}
  }

  function layoutFor(box, user) {
    let layout = layoutStates.get(box);
    if (!layout || arguments.length > 1 && layout.userKey !== userKey(user)) {
      layout = readLayout(user);
      layout.user = user;
      layout.userKey = userKey(user);
      layoutStates.set(box, layout);
    }
    return layout;
  }

  function ensureOrder(layout, list) {
    const ids = list.map(source => safeId(source?.id)).filter(Boolean);
    const known = new Set(ids);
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

  function restoreCardsToBox(box, cards) {
    for (const card of cards) { card.remove?.(); box.appendChild(card); }
    for (const group of [...box.querySelectorAll('.source-card-group')]) group.remove();
  }

  function applyLayout(box, subscriptions) {
    const layout = layoutFor(box);
    const cards = orderedCards(box, layout);
    if (!cards.length) return;
    restoreCardsToBox(box, cards);
    if (!layout.grouped) return;
    const groups = new Map();
    const byId = new Map(subscriptions.map(source => [safeId(source?.id), source]));
    for (const card of cards) {
      const groupName = sourceGroup(byId.get(safeId(card.dataset?.id)));
      let group = groups.get(groupName);
      if (!group) {
        group = create('section');
        group.className = 'source-card-group';
        group.dataset.group = groupName;
        const heading = create('h3');
        heading.className = 'source-card-group-title';
        heading.id = `source-card-group-${++groupSequence}`;
        heading.textContent = groupName;
        group.setAttribute('role', 'group');
        group.setAttribute('aria-labelledby', heading.id);
        group.appendChild(heading);
        groups.set(groupName, group);
        box.appendChild(group);
      }
      card.remove?.();
      group.appendChild(card);
    }
  }

  function refreshPositions(box) {
    const scopes = layoutFor(box).grouped ? box.querySelectorAll('.source-card-group') : [box];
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
    const status = create('span');
    status.dataset.sourceCardLayoutStatus = 'true';
    status.setAttribute('role', 'status');
    label.appendChild(select); toolbar.append(status, label, reset);
    parent.insertBefore(toolbar, box);
    toolbar.addEventListener('change', event => {
      if (!event.target?.matches?.('[data-source-card-group-mode]')) return;
      const layout = layoutFor(box); layout.grouped = event.target.value === 'grouped'; writeLayout(layout); applyLayout(box, layout.sources || []); refreshPositions(box);
      announceLayout(box, layout.grouped ? '分组显示时仅限组内排序。' : '可拖拽或使用上移、下移排序。');
    });
    toolbar.addEventListener('click', event => {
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
    return Boolean(target?.closest?.('button, a, input, select, textarea, summary, [contenteditable], [role="button"]'));
  }

  function bindBox(box) {
    if (!box || boxes.has(box)) return;
    boxes.add(box);
    box.addEventListener('click', event => {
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
      const moveUp = create('button');
      moveUp.type = 'button'; moveUp.className = 'btn btn-ghost btn-sm source-card-move'; moveUp.dataset.sourceCardMove = 'up'; moveUp.textContent = '上移';
      moveUp.setAttribute('aria-label', '上移订阅源');
      const moveDown = create('button');
      moveDown.type = 'button'; moveDown.className = 'btn btn-ghost btn-sm source-card-move'; moveDown.dataset.sourceCardMove = 'down'; moveDown.textContent = '下移';
      moveDown.setAttribute('aria-label', '下移订阅源');
      const details = card.querySelector('.sub-source-info');
      const actions = card.querySelector('.sub-source-actions');
      if (!details || !actions) return;
      (details.querySelector('.sub-source-name') || details).prepend(badge);
      details.appendChild(expiry);
      actions.append(moveUp, moveDown, trigger);
      const progress = card.querySelector('.traffic-bar');
      card.draggable = true;
      card.tabIndex = 0;
      card.setAttribute('aria-roledescription', '可排序订阅源');
      cardStates.set(card, { badge, expiry, progress, trigger, moveUp, moveDown });
    }
    const { badge, expiry, progress, trigger } = cardStates.get(card);
    const state = cardStates.get(card);
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', `订阅来源 ${index + 1}，${info.label}`);
    state.healthLabel = info.label;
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
    for (const node of [state.badge, state.expiry, state.moveUp, state.moveDown, state.trigger]) node.remove();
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
    const layout = layoutFor(box, options.user);
    layout.sources = list;
    ensureOrder(layout, list);
    createLayoutToolbar(box);
    const toolbar = box.parentNode?.querySelector?.('[data-source-card-layout]');
    if (toolbar) toolbar.hidden = list.length === 0;
    const select = toolbar?.querySelector?.('[data-source-card-group-mode]');
    if (select) select.value = layout.grouped ? 'grouped' : 'flat';
    announceLayout(box, layout.grouped ? '分组显示时仅限组内排序。' : '可拖拽或使用上移、下移排序。');
    applyLayout(box, list);
    const byId = new Map(list.filter(source => source?.id).map(source => [String(source.id), source]));
    const now = integer(options.now) ? options.now : Date.now();
    clearLongPress();
    [...box.querySelectorAll('.sub-source')].forEach((card, index) => {
      const source = byId.get(card.dataset?.id);
      if (source) enhanceCard(card, source, index, now);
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
      if (toolbar) toolbar.hidden = true;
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
