'use strict';

(() => {
  let dependencies = {};
  let mask = null;
  let input = null;
  let results = null;
  let status = null;
  let closeButton = null;
  let heading = null;
  let trigger = null;
  let origin = null;
  let owner = null;
  let matches = [];
  let recent = [];
  let active = 0;
  let searchGeneration = 0;
  const pages = [
    ['dashboard', '总览', 'Overview'], ['nodes', '节点管理', 'Nodes'], ['import', '导入节点', 'Import nodes'],
    ['sub', '订阅与导出', 'Subscriptions and export'], ['settings', '设置', 'Settings'],
  ];
  const actions = [
    ['refresh', '刷新当前页面', 'Refresh current page'],
    ['import', '打开导入节点', 'Open node import'],
    ['logout', '退出登录', 'Sign out'],
  ];
  const recentKey = 'subhub_command_recent_v2';
  const groups = { page: ['页面', 'Pages'], action: ['操作', 'Actions'], subscription: ['订阅', 'Subscriptions'], node: ['节点', 'Nodes'] };
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const label = (chinese, en) => english() ? en : chinese;
  const normalizeSearch = value => value.normalize('NFC').toLowerCase();
  const fuzzyScore = (text, terms) => {
    let score = 0;
    for (const term of terms) {
      if (text.includes(term)) { score += text.indexOf(term); continue; }
      let at = -1, last = -1;
      for (const ch of term) { at = text.indexOf(ch, at + 1); if (at < 0) return -1; score += at === last + 1 ? 1 : 4; last = at; }
      if (text.startsWith(term)) score -= 12;
    }
    return score;
  };
  const loadRecent = () => { try { const value = JSON.parse(localStorage.getItem(recentKey) || '[]'); return Array.isArray(value) ? value.slice(0, 12) : []; } catch { return []; } };
  const saveRecent = () => { try { localStorage.setItem(recentKey, JSON.stringify(recent.slice(0, 12))); } catch {} };
  const allowed = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const current = () => allowed() && owner === epoch();
  const visible = node => !!node && node.isConnected !== false && !node.hidden && !node.closest?.('[hidden], [inert]') && (node.getClientRects?.().length ?? 1) > 0;
  const blocked = () => Array.from(document.querySelectorAll('[role="dialog"], .modal-mask')).some(node => node !== mask && !mask?.contains(node) && visible(node));
  const create = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function close(restore = true) {
    if (!mask) return;
    const sameSession = current();
    if (!restore || !sameSession) { origin = null; recent = []; }
    mask.hidden = true;
    if (typeof dependencies.closeDialogFocus === 'function') dependencies.closeDialogFocus(mask);
    else if (restore && sameSession && visible(origin)) origin.focus();
    owner = null;
    origin = null;
    searchGeneration++;
    matches = [];
    input.value = '';
    results.replaceChildren();
    status.textContent = '';
    input.removeAttribute('aria-activedescendant');
    trigger?.setAttribute('aria-expanded', 'false');
  }

  function dismiss() {
    if (!input.value || !current()) { close(); return; }
    input.value = '';
    search();
    input.focus();
  }

  function choose(index, generation = searchGeneration) {
    if (generation !== searchGeneration) return;
    if (!current()) { close(false); return; }
    const item = matches[index];
    if (!item) return;
    recent = [{ kind: item.kind, id: item.id }, ...recent.filter(entry => entry.kind !== item.kind || entry.id !== item.id)].slice(0, 8);
    saveRecent();
    close();
    if (item.kind === 'page') dependencies.goto?.(item.id);
    else if (item.kind === 'action') dependencies.onAction?.(item.id);
    else if (item.kind === 'subscription') dependencies.onSubscription?.(item.id);
    else dependencies.onNode?.(item.id);
  }

  function highlight() {
    const rows = Array.from(results.children);
    for (const [index, row] of rows.entries()) row.setAttribute('aria-selected', String(index === active));
    const selected = rows[active];
    if (!selected) { input.removeAttribute('aria-activedescendant'); return; }
    input.setAttribute('aria-activedescendant', selected.id);
    if (results.scrollHeight > results.clientHeight) {
      const bounds = results.getBoundingClientRect();
      const row = selected.getBoundingClientRect();
      if (row.top < bounds.top || row.height > results.clientHeight) results.scrollTop += row.top - bounds.top;
      else if (row.bottom > bounds.bottom) results.scrollTop += row.bottom - bounds.bottom;
    }
  }

  function sync() {
    if (trigger) {
      trigger.hidden = !allowed();
      trigger.textContent = label('搜索跳转 Ctrl+K', 'Search Ctrl+K');
    }
    if (!mask) return;
    if (!mask.hidden && !current()) close(false);
    input.placeholder = label('搜索页面或节点（引号短语；type:/region:/status:/group:）', 'Search pages or nodes ("phrases"; type:/region:/status:/group:)');
    input.setAttribute('aria-label', label('搜索页面或节点名称，可按类型、地区、状态、分组筛选', 'Search pages or nodes; filter by type, region, status, or group'));
    heading.textContent = label('搜索与跳转', 'Search and navigate');
    closeButton.textContent = label('关闭', 'Close');
    if (!mask.hidden) search(true);
  }

  function parseQuery(value) {
    const terms = [];
    const filters = {};
    const tokens = [];
    let token = '';
    let quoted = false;
    for (const character of normalizeSearch(value.trim())) {
      if (character === '"') { quoted = !quoted; continue; }
      if (/\s/.test(character) && !quoted) {
        if (token) tokens.push(token);
        token = '';
      } else token += character;
    }
    if (quoted) return { error: label('引号中的短语尚未闭合。', 'Close the quoted phrase before searching.') };
    if (token) tokens.push(token);
    if (tokens.length > 12) return { error: label('最多输入 12 个关键词。', 'Use at most 12 query terms.') };
    for (const token of tokens) {
      const match = /^(type|region|status|group|score|latency|fresh):(.*)$/.exec(token);
      if (match) {
        const [, key, raw] = match;
        if (!raw) return { error: label(key + ': 后需要填写筛选值。', 'Add a value after ' + key + ':') };
        if (raw.length > 64) return { error: label(key + ' 筛选值过长。', key + ' filter value is too long.') };
        const value = raw;
        const valid = key === 'type' ? /^[a-z0-9_-]+$/.test(value)
          : key === 'region' ? /^(?:[a-z]{2}|other)$/.test(value)
            : key === 'status' ? ['alive', 'dead', 'unknown', 'checking'].includes(value)
            : key === 'group' ? value.trim().length > 0
              : key === 'score' ? ['excellent', 'good', 'fair', 'poor', 'unknown'].includes(value)
                : key === 'fresh' ? ['recent', 'stale', 'missing'].includes(value)
                  : /^(?:[<>]=?|[0-9]{1,5}(?:-[0-9]{1,5})?)$/.test(value);
        if (!valid) return { error: label('无效的 ' + key + ' 筛选值。', 'Invalid ' + key + ' filter value.') };
        if (filters[key] && filters[key] !== value) return { error: label('同一筛选条件只能指定一个值。', 'Use only one value per filter.') };
        if (key === 'latency') {
          const latency = /^(<=|>=|<|>)?([0-9]{1,5})(?:-([0-9]{1,5}))?$/.exec(value);
          if (!latency) return { error: label('latency 需要毫秒数或范围，例如 latency:<300、latency:100-500。', 'latency requires milliseconds or a range, e.g. latency:<300 or latency:100-500.') };
          const first = Number(latency[2]), second = latency[3] === undefined ? null : Number(latency[3]);
          if (second !== null && first > second) return { error: label('latency 范围起点不能大于终点。', 'latency range start cannot exceed its end.') };
          filters[key] = second === null ? { operator: latency[1] === '<' ? 'lt' : latency[1] === '<=' ? 'lte' : latency[1] === '>' ? 'gt' : latency[1] === '>=' ? 'gte' : 'lte', value: first } : { operator: 'range', min: first, max: second };
        } else filters[key] = value;
      } else if (/^[a-z][a-z0-9_-]*:/.test(token)) {
        return { error: label('未知筛选条件：' + token.split(':')[0] + '。支持 type、region、status、group、score、latency、fresh。', 'Unknown filter: ' + token.split(':')[0] + '. Use type, region, status, group, score, latency, or fresh.') };
      } else terms.push(token);
    }
    return { terms, filters, exactName: terms.join(' ') };
  }

  function nodeMatchScore(node, query) {
    if (!node || typeof node.id !== 'string' || typeof node.name !== 'string') return -1;
    const type = typeof node.type === 'string' ? normalizeSearch(node.type) : '';
    const region = typeof node.country === 'string' ? normalizeSearch(node.country) : '';
    const state = typeof node.status === 'string' ? normalizeSearch(node.status) : '';
    const group = typeof node.group === 'string' ? normalizeSearch(node.group) : '';
    const filters = query.filters;
    if (filters.type && type !== filters.type) return -1;
    if (filters.region && region !== filters.region) return -1;
    if (filters.status && state !== filters.status) return -1;
    if (filters.group && group !== filters.group) return -1;
    if (filters.score) {
      const scored = globalThis.SubHubNodeQuality?.scoreNodeQuality?.(node, Date.now());
      if ((scored?.grade || 'unknown') !== filters.score) return -1;
    }
    if (filters.latency) {
      const latency = Number(node.latency_ms), rule = filters.latency;
      if (!Number.isFinite(latency)) return -1;
      if (rule.operator === 'lt' && !(latency < rule.value)) return -1;
      if (rule.operator === 'lte' && !(latency <= rule.value)) return -1;
      if (rule.operator === 'gt' && !(latency > rule.value)) return -1;
      if (rule.operator === 'gte' && !(latency >= rule.value)) return -1;
      if (rule.operator === 'range' && (latency < rule.min || latency > rule.max)) return -1;
    }
    if (filters.fresh) {
      const stamp = Date.parse(node.last_check || ''), age = Number.isFinite(stamp) ? Date.now() - stamp : Infinity;
      const recent = age >= 0 && age <= 24 * 60 * 60 * 1000;
      if (filters.fresh === 'recent' && !recent) return -1;
      if (filters.fresh === 'stale' && recent) return -1;
      if (filters.fresh === 'missing' && Number.isFinite(stamp)) return -1;
    }
    const name = normalizeSearch(node.name);
    if (!query.terms.length || name === query.exactName) return 0;
    const fields = [name, type, region, state, group];
    if (!query.terms.every(term => fields.some(value => value.includes(term)))) return -1;
    if (query.terms.every(term => name.includes(term))) return name.startsWith(query.terms[0]) ? 1 : 2;
    return 3;
  }

  function search(refresh = false) {
    if (!current()) { close(false); return; }
    const previous = matches[active];
    const generation = ++searchGeneration;
    const queryText = input.value.trim().slice(0, 128);
    const parsed = parseQuery(queryText);
    matches = [];
    let selectionLost = false;
    const nodes = dependencies.getNodes?.();
    const hasQuery = queryText.length > 0;
    let currentRecent = [];
    if (!parsed.error && !hasQuery) {
      currentRecent = recent.flatMap(item => {
        if (item.kind === 'page') {
          const page = pages.find(candidate => candidate[0] === item.id);
          return page ? [{ ...item, name: label(page[1], page[2]) }] : [];
        }
        const node = Array.isArray(nodes) ? nodes.slice(0, 5000).find(candidate => candidate?.id === item.id && typeof candidate.name === 'string') : null;
        return node ? [{ ...item, name: node.name.slice(0, 256) }] : [];
      });
    }
    const recentPageIds = new Set(currentRecent.filter(item => item.kind === 'page').map(item => item.id));
    if (!parsed.error && !Object.keys(parsed.filters).length) {
      matches = pages.map(item => ({ item, score: fuzzyScore(normalizeSearch(item.join(' ')), parsed.terms) })).filter(item => !parsed.terms.length || item.score >= 0).sort((a,b) => a.score-b.score).map(({item}) => ({
        kind: 'page', id: item[0], name: label(item[1], item[2]),
      })).filter(item => hasQuery || !recentPageIds.has(item.id));
    }
    if (!parsed.error && parsed.terms.length) {
      const actionMatches = actions.map(item => ({ item, score: fuzzyScore(normalizeSearch(item.join(' ')), parsed.terms) })).filter(item => item.score >= 0).sort((a,b) => a.score-b.score)
        .map(({item}) => ({ kind: 'action', id: item[0], name: label(item[1], item[2]) }));
      matches.push(...actionMatches);
      const subscriptions = dependencies.getSubscriptions?.();
      if (Array.isArray(subscriptions)) {
        for (const sub of subscriptions.slice(0, 100)) {
          if (!sub || typeof sub.id !== 'string' || typeof sub.name !== 'string') continue;
          const haystack = normalizeSearch(sub.name);
          const score = fuzzyScore(haystack, parsed.terms); if (!parsed.terms.length || score >= 0) matches.push({ kind: 'subscription', id: sub.id, name: sub.name.slice(0, 256), score });
        }
      }
    }
    if (!parsed.error && !hasQuery) {
      matches = [...currentRecent.map(item => ({ ...item, recent: true })), ...matches];
    }
    if (!parsed.error && (parsed.terms.length || Object.keys(parsed.filters).length) && Array.isArray(nodes)) {
      const ranked = [[], [], [], []];
      for (const node of nodes.slice(0, 5000)) {
        const score = nodeMatchScore(node, parsed); const fuzzy = parsed.terms.length ? fuzzyScore(normalizeSearch([node.name, node.type, node.country, node.status, node.group].filter(Boolean).join(' ')), parsed.terms) : 0;
        if (score >= 0 && fuzzy >= 0 && ranked[score].length < 20) ranked[score].push({ kind: 'node', id: node.id, name: node.name.slice(0, 256), score: fuzzy });
      }
      matches.push(...ranked.flat().slice(0, Math.max(0, 20 - matches.length)));
    }
    matches = matches.slice(0, 20);
    if (!refresh) active = 0;
    else if (previous) {
      const previousIndex = matches.findIndex(item => item.kind === previous.kind && item.id === previous.id);
      active = previousIndex;
      selectionLost = previousIndex < 0 && matches.length > 0;
    } else if (!matches.length) active = -1;
    results.replaceChildren();
    results.scrollTop = 0;
    for (const [index, item] of matches.entries()) {
      const row = create('li', 'command-result');
      row.id = 'commandResult-' + index;
      row.setAttribute('role', 'option');
      const group = groups[item.kind] || groups.node;
      row.append(create('span', 'command-result-name', item.name), create('span', 'command-result-kind', item.recent ? label('最近打开', 'Recent') : item.kind === 'node' ? label('节点详情', 'Node details') : label(group[0], group[1])));
      row.addEventListener('click', () => choose(index, generation));
      results.appendChild(row);
    }
    const message = parsed.error || (matches.length ? label('找到 ', 'Found ') + matches.length + (hasQuery ? label(' 项，最多显示 20 项。仅搜索页面及当前已加载的前 5000 个节点名称、协议、地区、状态和分组。', ' results; up to 20 shown. Searches pages and name, type, region, status, and group of the first 5000 loaded nodes only.') : label(' 项；最近打开记录仅保存在本次登录会话中。', ' results; recent selections stay in this sign-in session only.'))
      : queryText ? label('没有匹配项。可输入关键词，或使用 type:、region:、status:、group: 筛选。', 'No matches. Try terms or type:, region:, status:, or group: filters.')
        : label('输入关键词搜索页面和当前已加载节点。支持 type:、region:、status:、group:；最多扫描 5000 个节点。', 'Search pages and currently loaded nodes. Supports type:, region:, status:, group:; scans at most 5000 nodes.'));
    const truncated = !parsed.error && hasQuery && Array.isArray(nodes) && nodes.length > 5000;
    status.textContent = message + (selectionLost
      ? label(' 原选项已不在结果中；请按上、下箭头选择后再按回车。', ' The previous result is no longer available. Use Up or Down to choose a result before pressing Enter.')
      : '') + (truncated
      ? label(' 当前已加载 ' + nodes.length + ' 个节点，本次仅扫描前 5000 个；结果可能不完整。', ' ' + nodes.length + ' nodes are loaded; only the first 5000 were searched, so results may be incomplete.')
      : '');
    highlight();
  }

  function open() {
    sync();
    if (!mask || !allowed() || blocked() || !mask.hidden) return false;
    owner = epoch(); origin = document.activeElement;
    mask.hidden = false;
    trigger?.setAttribute('aria-expanded', 'true');
    input.value = '';
    search();
    if (typeof dependencies.openDialogFocus === 'function') {
      const guardedOrigin = {
        get isConnected() { return current() && visible(origin); },
        closest(selector) { return origin?.closest?.(selector); },
        focus() { if (current() && visible(origin)) origin.focus(); },
      };
      dependencies.openDialogFocus(mask, input, guardedOrigin, dismiss);
    }
    else input.focus();
    return true;
  }

  function keydown(event) {
    if (event.isComposing || event.keyCode === 229 || event.repeat) return;
    if (mask && !mask.hidden) {
      if (!current()) { close(false); return; }
      if (event.defaultPrevented) return;
      if (['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key) &&
          (document.activeElement !== input || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)) return;
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation?.();
        dismiss();
      }
      else if (event.key === 'Home' || event.key === 'End') {
        if (!matches.length) return;
        event.preventDefault();
        active = event.key === 'Home' ? 0 : matches.length - 1;
        highlight();
      }
      else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        if (!matches.length) return;
        const next = event.key === 'ArrowDown' ? active + 1 : Math.max(active, 0) - 1;
        active = (next + matches.length) % matches.length;
        highlight();
      } else if (event.key === 'Enter' && document.activeElement === input) { event.preventDefault(); choose(active); }
      else if (event.key === 'Tab' && typeof dependencies.openDialogFocus !== 'function') {
        event.preventDefault();
        (document.activeElement === input ? closeButton : input).focus();
      }
      return;
    }
    if (event.defaultPrevented || event.altKey || !(event.ctrlKey || event.metaKey) || event.shiftKey || String(event.key).toLowerCase() !== 'k') return;
    const target = event.target || document.activeElement;
    if (target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName)) return;
    if (open()) event.preventDefault();
  }

  function mount(parent) {
    if (!parent || mask) return trigger;
    trigger = create('button', 'btn btn-ghost btn-sm', label('搜索跳转 Ctrl+K', 'Search Ctrl+K'));
    trigger.type = 'button'; trigger.setAttribute('aria-haspopup', 'dialog'); trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-keyshortcuts', 'Control+K Meta+K');
    trigger.addEventListener('click', open); parent.appendChild(trigger);
    mask = create('div', 'command-palette-mask'); mask.id = 'commandPaletteMask'; mask.hidden = true;
    const dialog = create('section', 'command-palette');
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'commandPaletteTitle');
    heading = create('h2', '', label('搜索与跳转', 'Search and navigate')); heading.id = 'commandPaletteTitle';
    input = create('input', 'input'); input.type = 'search'; input.maxLength = 128;
    input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'commandPaletteResults'); input.setAttribute('aria-label', label('搜索页面或节点名称', 'Search page or node names'));
    input.addEventListener('input', () => search());
    results = create('ul', 'command-results'); results.id = 'commandPaletteResults'; results.setAttribute('role', 'listbox');
    status = create('p', 'command-status'); status.id = 'commandPaletteStatus'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
    closeButton = create('button', 'btn btn-ghost', label('关闭', 'Close')); closeButton.type = 'button'; closeButton.addEventListener('click', () => close());
    dialog.setAttribute('aria-describedby', 'commandPaletteStatus');
    dialog.append(heading, input, results, status, closeButton); mask.appendChild(dialog); document.body.appendChild(mask);
    mask.addEventListener('click', event => { if (event.target === mask) close(); });
    document.addEventListener('keydown', keydown);
    sync();
    return trigger;
  }

  window.SubHubCommandPalette = Object.freeze({
    bind(value) { close(false); const stored = loadRecent(); if (stored.length) recent = stored; dependencies = value || {}; sync(); }, mount, open, sync,
    clear() { close(false); recent = []; sync(); }, isOpen: () => !!mask && !mask.hidden,
    parseQuery, nodeMatchScore,
  });
})();
