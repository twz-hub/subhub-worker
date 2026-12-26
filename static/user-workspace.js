/* Personal workspace. Published metadata stays separate from administrator inventory. */
'use strict';

(() => {
  const STATUS = Object.freeze({ none: '未申请', pending: '待审核', approved: '已开通', rejected: '未通过', disabled: '已停用' });
  const LINE_STATUS = Object.freeze({ alive: 'TCP 可达', dead: 'TCP 不可达', unknown: '未检测', checking: '检测中' });
  const FORMATS = Object.freeze({ clash: 'Clash / Mihomo', singbox: 'sing-box', base64: 'Base64 通用链接' });
  const PAGES = new Set(['my-home', 'my-nodes', 'my-tools', 'my-account']);
  const ID = /^[\w-]{1,128}$/;
  const FAVORITES_LIMIT = 100;
  const FAVORITES_PREFIX = 'subhub:user-favorites:v1:';
  const regionNames = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['zh-CN'], { type: 'region' }) : null;
  const record = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
  const text = (value, max = 500) => typeof value === 'string' ? value.slice(0, max) : '';
  const rows = value => Array.isArray(value) ? value : [];
  let deps = null, controls = null, owner = null, overviewAt = 0;
  let page = '', searchTimer = null, storageWarning = false;
  let favorites = new Set(), favoriteSnapshot = null, nodeRows = [], nodeData = null, nodeAt = 0;
  let query = { q: '', country: '', status: '', sort: 'default', offset: 0, limit: 20, favorites: false };
  let target = 'clash', report = null, toolBusy = null, clearingFavorites = false;
  const active = { overview: null, nodes: null, tools: null };

  function element(tag, className, value, id) {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (value !== undefined) result.textContent = value;
    if (id) result.id = id;
    return result;
  }

  function button(label, icon, action, className = 'btn btn-ghost', id) {
    const result = element('button', className, undefined, id);
    result.type = 'button';
    if (icon) {
      const graphic = element('span', 'user-button-icon');
      graphic.setAttribute('aria-hidden', 'true');
      graphic.innerHTML = deps.iconHTML(icon);
      result.appendChild(graphic);
    }
    if (label) result.appendChild(element('span', '', label));
    else { result.title = action.title; result.setAttribute('aria-label', action.title); }
    result.addEventListener('click', typeof action === 'function' ? action : action.run);
    return result;
  }

  function iconButton(label, icon, action, id) {
    return button('', icon, { title: label, run: action }, 'icon-btn', id);
  }

  function heading(title, subtitle, refresh, id) {
    const head = element('div', 'user-page-head');
    const copy = element('div');
    copy.append(element('h1', '', title), element('p', 'user-subtitle', subtitle));
    head.append(copy, iconButton('刷新' + title, 'refresh', refresh, id));
    return head;
  }

  function statusLine(id) {
    const status = element('p', 'user-page-message', '', id);
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    return status;
  }

  function metric(label, id, detail) {
    const value = element('strong', 'user-metric-value', '-', id);
    const item = element('div', 'user-metric');
    item.append(element('span', 'user-metric-label', label), value);
    if (detail) item.appendChild(element('span', 'user-metric-detail', detail));
    return { item, value };
  }

  function option(select, value, label) {
    const item = element('option', '', label);
    item.value = value;
    select.appendChild(item);
  }

  function selectField(label, id, values) {
    const wrapper = element('label', 'user-filter-field');
    wrapper.appendChild(element('span', 'form-label', label));
    const input = element('select', 'input select', undefined, id);
    for (const [value, name] of values) option(input, value, name);
    input.value = values[0]?.[0] || '';
    wrapper.appendChild(input);
    return { wrapper, input };
  }

  function details(entries) {
    const list = element('dl', 'user-details');
    for (const [label, id] of entries) {
      const row = element('div');
      row.append(element('dt', '', label), element('dd', '', '-', id));
      list.appendChild(row);
    }
    return list;
  }

  function navigate(destination) {
    if (synchronize()) deps.goto(destination);
  }

  function buildHome(root) {
    const head = heading('我的总览', '个人订阅与已发布线路', loadOverview, 'userHomeRefresh');
    const message = statusLine('userHomeMessage');
    const body = element('div', 'user-home-body', undefined, 'userHomeBody');
    body.hidden = true;
    const welcome = element('div', 'user-overview-band');
    const welcomeCopy = element('div');
    welcomeCopy.append(element('h2', '', '', 'userHomeGreeting'), element('p', 'user-subtitle', '', 'userHomeSubscriptionHint'));
    const status = element('span', 'user-status', '', 'userHomeSubscriptionStatus');
    welcome.append(welcomeCopy, status);
    const review = element('p', 'user-review-note', '', 'userHomeReview');
    review.hidden = true;
    const links = element('div', 'user-shortcuts');
    for (const [destination, icon, title, note] of [
      ['my-subscription', 'link', '我的订阅', '申请与订阅链接'],
      ['my-nodes', 'globe', '线路状态', '地区与检测结果'],
      ['my-tools', 'download', '连接工具', '格式检查与下载'],
      ['my-account', 'shield', '账户中心', '账号与登录安全'],
    ]) {
      const item = button(title, icon, () => navigate(destination), 'user-shortcut');
      item.appendChild(element('span', 'user-shortcut-note', note));
      links.appendChild(item);
    }
    const inventory = element('section', 'user-inventory', undefined, 'userHomeInventory');
    const metrics = element('div', 'user-metrics');
    for (const [label, id, detail] of [
      ['已发布线路', 'userHomePublishedCount', '当前订阅可分发'],
      ['TCP 可达', 'userHomeAliveCount', '最近一次云端检测'],
      ['覆盖地区', 'userHomeCountriesCount', '按线路地区汇总'],
      ['我的收藏', 'userHomeFavoritesCount', '当前浏览器'],
    ]) metrics.appendChild(metric(label, id, detail).item);
    const distribution = element('div', 'user-distribution');
    const countries = element('section');
    countries.append(element('h2', '', '地区分布'), element('div', 'user-country-list', undefined, 'userHomeCountryList'));
    const health = element('section');
    health.append(element('h2', '', '最近检测'), element('div', 'user-health-breakdown', undefined, 'userHomeHealthBreakdown'),
      element('p', 'user-footnote', '', 'userHomeLastCheck'));
    distribution.append(countries, health);
    inventory.append(metrics, distribution);
    body.append(welcome, review, links, inventory);
    root.append(head, message, body);
  }

  function buildNodes(root) {
    const head = heading('线路状态', '已发布线路的最近检测结果', () => loadNodes(), 'userNodesRefresh');
    const message = statusLine('userNodeMessage');
    const filters = element('div', 'user-line-filters');
    const searchField = element('label', 'user-filter-field user-search-field');
    const search = element('input', 'input', undefined, 'userNodeSearch');
    search.type = 'search'; search.maxLength = 100; search.placeholder = '搜索线路名称';
    search.setAttribute('autocomplete', 'off');
    searchField.append(element('span', 'form-label', '线路名称'), search);
    const country = selectField('地区', 'userNodeCountry', [['', '全部地区']]);
    const status = selectField('检测状态', 'userNodeStatus', [['', '全部状态'], ...Object.entries(LINE_STATUS)]);
    const sort = selectField('排序', 'userNodeSort', [['default', '默认排序'], ['name', '名称'], ['latency', 'TCP 延迟']]);
    const onlyFavorites = element('label', 'user-favorite-toggle');
    const checkbox = element('input', '', undefined, 'userNodeFavorites');
    checkbox.type = 'checkbox';
    onlyFavorites.append(checkbox, element('span', '', '只看收藏'));
    const reset = button('重置筛选', 'x', () => {
      if (!synchronize()) return;
      query = { ...query, q: '', country: '', status: '', sort: 'default', offset: 0, favorites: false };
      syncFilters(); return loadNodes();
    }, 'btn btn-ghost btn-sm', 'userNodeReset');
    filters.append(searchField, country.wrapper, status.wrapper, sort.wrapper, onlyFavorites, reset);
    const countLine = element('div', 'user-line-meta');
    countLine.append(element('span', '', '', 'userNodeCount'), element('span', 'user-footnote', '收藏仅保存在此浏览器'));
    const table = element('div', 'user-line-table');
    table.setAttribute('role', 'table'); table.setAttribute('aria-label', '已发布线路');
    const labels = element('div', 'user-line-table-head'); labels.setAttribute('role', 'row');
    for (const label of ['收藏', '线路', '协议', '地区', '检测状态', 'TCP 延迟', '最近检测']) {
      const cell = element('span', '', label); cell.setAttribute('role', 'columnheader'); labels.appendChild(cell);
    }
    const list = element('div', '', undefined, 'userNodeList'); list.setAttribute('role', 'rowgroup');
    table.append(labels, list);
    const pager = element('div', 'user-line-pager');
    const pageSize = selectField('每页', 'userNodePageSize', [['20', '20 条'], ['50', '50 条'], ['100', '100 条']]);
    const buttons = element('div', 'user-pager-buttons');
    const previous = iconButton('上一页', 'arrow-right', () => {
      if (!synchronize() || active.nodes || query.offset < query.limit) return;
      query.offset = Math.max(0, query.offset - query.limit); return loadNodes();
    }, 'userNodePrevious');
    previous.className += ' user-previous';
    const next = iconButton('下一页', 'arrow-right', () => {
      if (!synchronize() || active.nodes || !nodeData || query.offset + query.limit >= count(nodeData.filtered)) return;
      query.offset += query.limit; return loadNodes();
    }, 'userNodeNext');
    buttons.append(previous, element('span', 'user-page-number', '-', 'userNodePageNumber'), next);
    pager.append(pageSize.wrapper, buttons);
    root.append(head, message, filters, countLine, table, pager,
      element('p', 'user-measurement-note', 'TCP 可达表示云端能连接线路端口，不等于协议认证成功或本机上网速度。UDP 协议可能没有 TCP 检测结果。'));

    search.addEventListener('input', () => {
      if (!synchronize()) return;
      query.q = search.value.trim().slice(0, 100); query.offset = 0;
      active.nodes = null;
      clearNodeResults();
      const session = owner;
      searchTimer = setTimeout(() => {
        searchTimer = null;
        if (sameSession(session, currentSession()) && (deps.getPage?.() || page) === 'my-nodes') loadNodes();
      }, 250);
      setMessage(controls.nodes.message, '正在搜索线路...'); updateNodeControls();
    });
    for (const [input, key, read] of [[country.input, 'country'], [status.input, 'status'], [sort.input, 'sort'],
      [checkbox, 'favorites', () => checkbox.checked], [pageSize.input, 'limit', () => Number(pageSize.input.value)]]) {
      input.addEventListener('change', () => {
        if (!synchronize()) return;
        query[key] = read ? read() : input.value; query.offset = 0;
        return loadNodes();
      });
    }
  }

  function buildTools(root) {
    const head = heading('连接工具', '订阅格式兼容性与配置下载', () => loadTools(), 'userToolCheck');
    const message = statusLine('userToolMessage');
    const field = selectField('客户端格式', 'userToolTarget', Object.entries(FORMATS));
    const description = element('p', 'user-format-description', '', 'userToolDescription');
    const result = element('div', 'user-tool-result', undefined, 'userToolResult');
    const actions = element('div', 'user-tool-actions');
    const copy = button('复制订阅链接', 'copy', () => useSubscription('copy'), 'btn btn-primary', 'userToolCopy');
    const download = button('下载配置', 'download', () => useSubscription('download'), 'btn btn-ghost', 'userToolDownload');
    actions.append(copy, download, button('管理订阅', 'link', () => navigate('my-subscription')));
    const notes = element('dl', 'user-compatibility-notes');
    for (const [title, detail] of [
      ['Clash / Mihomo', 'YAML 完整配置，包含线路选择与自动选择分组。'],
      ['sing-box', 'JSON 完整配置；无法等价转换的协议和参数会跳过，并计入未转换数量。'],
      ['Base64', '通用节点分享链接列表，不包含配置分组；无法表达的参数不会静默丢弃。'],
    ]) {
      const row = element('div'); row.append(element('dt', '', title), element('dd', '', detail)); notes.appendChild(row);
    }
    root.append(head, message, field.wrapper, description, result, actions, notes);
    field.input.addEventListener('change', () => {
      if (!synchronize()) return;
      target = Object.hasOwn(FORMATS, field.input.value) ? field.input.value : 'clash';
      field.input.value = target;
      toolBusy = null; report = null;
      return loadTools();
    });
  }

  function buildAccount(root) {
    const head = heading('账户中心', '账号资料与登录安全', loadOverview, 'userAccountRefresh');
    const message = statusLine('userAccountMessage');
    const body = element('div', 'user-account-body', undefined, 'userAccountBody');
    const profile = element('section', 'user-account-section');
    profile.append(element('h2', '', '账号资料'), details([
      ['用户名', 'userAccountName'], ['账号类型', 'userAccountRole'], ['注册时间', 'userAccountCreated'],
      ['订阅状态', 'userAccountSubscription'],
    ]));
    const security = element('section', 'user-account-section');
    security.append(element('h2', '', '登录安全'),
      element('p', 'user-subtitle', '修改密码或退出全部设备后，需要重新登录。'),
      button('账户安全', 'shield', () => { if (synchronize()) deps.openSecurity(); }, 'btn btn-ghost', 'userAccountSecurity'));
    const local = element('section', 'user-account-section');
    local.append(element('h2', '', '本机收藏'),
      element('p', 'user-subtitle', '', 'userAccountFavorites'),
      button('清空本机收藏', 'trash', clearFavorites, 'btn btn-danger-ghost', 'userClearFavorites'));
    body.append(profile, security, local);
    body.hidden = true;
    root.append(head, message, body);
  }

  function mount() {
    if (controls) return;
    const roots = Object.fromEntries([...PAGES].map(name => [name, document.getElementById('page-' + name)]));
    if (Object.values(roots).some(root => !root)) return;
    buildHome(roots['my-home']); buildNodes(roots['my-nodes']); buildTools(roots['my-tools']); buildAccount(roots['my-account']);
    const $ = id => document.getElementById(id);
    controls = {
      home: { message: $('userHomeMessage'), body: $('userHomeBody'), refresh: $('userHomeRefresh'),
        status: $('userHomeSubscriptionStatus'), greeting: $('userHomeGreeting'), hint: $('userHomeSubscriptionHint'),
        review: $('userHomeReview'), inventory: $('userHomeInventory'), total: $('userHomePublishedCount'),
        alive: $('userHomeAliveCount'), countries: $('userHomeCountriesCount'), favorites: $('userHomeFavoritesCount'),
        countryList: $('userHomeCountryList'), health: $('userHomeHealthBreakdown'), lastCheck: $('userHomeLastCheck') },
      nodes: { message: $('userNodeMessage'), refresh: $('userNodesRefresh'), list: $('userNodeList'), count: $('userNodeCount'),
        search: $('userNodeSearch'), country: $('userNodeCountry'), status: $('userNodeStatus'), sort: $('userNodeSort'),
        favorites: $('userNodeFavorites'), reset: $('userNodeReset'), previous: $('userNodePrevious'), next: $('userNodeNext'),
        pageSize: $('userNodePageSize'), pageNumber: $('userNodePageNumber') },
      tools: { message: $('userToolMessage'), refresh: $('userToolCheck'), target: $('userToolTarget'),
        description: $('userToolDescription'), result: $('userToolResult'), copy: $('userToolCopy'), download: $('userToolDownload') },
      account: { message: $('userAccountMessage'), refresh: $('userAccountRefresh'), body: $('userAccountBody'),
        name: $('userAccountName'), role: $('userAccountRole'), created: $('userAccountCreated'),
        subscription: $('userAccountSubscription'), favorites: $('userAccountFavorites'), clear: $('userClearFavorites') },
    };
  }

  function currentSession() {
    const session = deps?.getSession();
    return session?.authenticated && !session.admin && typeof session.id === 'string' && session.id
      ? { id: session.id, epoch: session.epoch } : null;
  }

  function sameSession(left, right) {
    return !!left && !!right && left.id === right.id && left.epoch === right.epoch;
  }

  function readFavorites() {
    favoriteSnapshot = null;
    if (!owner) return new Set();
    try {
      const raw = localStorage.getItem(FAVORITES_PREFIX + owner.id);
      favoriteSnapshot = raw;
      if (!raw || raw.length > 14000) return new Set();
      return new Set(rows(JSON.parse(raw)).filter(value => typeof value === 'string' && ID.test(value)).slice(0, FAVORITES_LIMIT));
    } catch { return new Set(); }
  }

  async function persistFavorites(session, edit, allowLocal = false) {
    const key = FAVORITES_PREFIX + session.id;
    const write = (localOnly = false) => {
      if (owner !== session || !sameSession(session, currentSession())) return;
      const next = new Set(favorites);
      const edited = edit(next);
      if (edited === false) return 'full';
      if (next.size > FAVORITES_LIMIT) return 'full';
      if (!localOnly) {
        try {
          if (localStorage.getItem(key) !== favoriteSnapshot) {
            favorites = readFavorites();
            return 'conflict';
          }
          const serialized = JSON.stringify([...next]);
          localStorage.setItem(key, serialized);
          favoriteSnapshot = serialized; storageWarning = false; favorites = next;
          return 'saved';
        } catch {}
      }
      if (allowLocal) favorites = next;
      return 'unavailable';
    };
    try {
      const locks = globalThis.navigator?.locks;
      return locks?.request ? await locks.request(key, { mode: 'exclusive' }, () => write()) : write();
    } catch { return write(true); }
  }

  function resetCountryOptions() {
    controls.nodes.country.replaceChildren(); option(controls.nodes.country, '', '全部地区');
  }

  function clearNodeResults() {
    clearTimeout(searchTimer); searchTimer = null;
    nodeRows = []; nodeData = null; nodeAt = 0;
    controls.nodes.list.replaceChildren(); controls.nodes.count.textContent = '';
  }

  function clear() {
    active.overview = active.nodes = active.tools = null;
    owner = null; favoriteSnapshot = null; overviewAt = 0;
    favorites = new Set(); report = null; toolBusy = null; clearingFavorites = false; storageWarning = false;
    target = 'clash'; page = '';
    query = { q: '', country: '', status: '', sort: 'default', offset: 0, limit: 20, favorites: false };
    if (!controls) return;
    clearNodeResults();
    controls.home.body.hidden = controls.account.body.hidden = true;
    controls.home.inventory.hidden = true;
    for (const value of [controls.home.greeting, controls.home.status, controls.home.hint, controls.home.review,
      controls.home.total, controls.home.alive, controls.home.countries, controls.home.favorites, controls.home.lastCheck,
      controls.account.name, controls.account.role, controls.account.created, controls.account.subscription, controls.account.favorites,
      controls.nodes.pageNumber]) value.textContent = '';
    for (const value of [controls.home.countryList, controls.home.health, controls.tools.result]) value.replaceChildren();
    for (const value of [controls.home.message, controls.nodes.message, controls.tools.message, controls.account.message]) setMessage(value, '');
    for (const value of [controls.home.refresh, controls.account.refresh, controls.nodes.refresh, controls.tools.refresh]) value.disabled = false;
    controls.tools.target.value = 'clash';
    controls.tools.description.textContent = '';
    resetCountryOptions();
    syncFilters(); updateNodeControls(); updateToolControls();
    controls.account.clear.disabled = false;
  }

  function synchronize() {
    const session = currentSession();
    if (!sameSession(owner, session)) {
      clear();
      owner = session;
      if (owner) { favorites = readFavorites(); renderFavoriteCounts(); }
    }
    return !!owner && !!controls;
  }

  function begin(kind) {
    if (!synchronize()) return null;
    const value = { session: owner };
    active[kind] = value;
    return value;
  }

  function current(kind, request) {
    return active[kind] === request && sameSession(request.session, currentSession());
  }

  function setMessage(value, message, error = false) {
    value.textContent = message;
    value.className = 'user-page-message' + (error ? ' is-error' : '');
    value.setAttribute('role', error ? 'alert' : 'status');
  }

  function formatTime(value) {
    const raw = text(value, 80);
    if (!raw) return '尚无记录';
    if (globalThis.SubHubTime && !globalThis.SubHubTime.validCalendarDate(raw)) return '时间暂不可用';
    const parsed = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? raw.replace(' ', 'T') + '+08:00' : raw);
    return Number.isFinite(parsed.getTime()) ? parsed.toLocaleString('zh-CN', { hour12: false }) : '时间暂不可用';
  }

  function region(value) {
    const key = text(value, 16);
    const result = deps.countryLabel?.(key);
    const label = Array.isArray(result) ? result.join(' ') : text(result, 80);
    if (label && label !== key) return label;
    return /^[A-Z]{2}$/.test(key) && regionNames ? regionNames.of(key) : key === 'OTHER' || !key ? '其他' : key;
  }

  function renderFavoriteCounts() {
    if (!controls) return;
    controls.home.favorites.textContent = String(favorites.size);
    controls.account.favorites.textContent = '已收藏 ' + favorites.size + ' 条线路，最多 ' + FAVORITES_LIMIT + ' 条。收藏按账号保存在当前浏览器，不包含订阅密钥。';
    controls.account.clear.disabled = clearingFavorites || !favorites.size;
  }

  function invalidatePublished(keepOverview = false) {
    clearNodeResults();
    report = null; toolBusy = null;
    active.nodes = active.tools = null;
    query.country = ''; query.offset = 0;
    resetCountryOptions(); syncFilters();
    controls.home.inventory.hidden = true;
    controls.home.countryList.replaceChildren(); controls.home.health.replaceChildren();
    for (const value of [controls.home.total, controls.home.alive, controls.home.countries, controls.home.lastCheck]) value.textContent = '';
    controls.tools.result.replaceChildren();
    for (const panel of [controls.nodes, controls.tools]) setMessage(panel.message, '订阅尚未开通或已停用，请在“我的订阅”确认权限。', true);
    if (!keepOverview) {
      overviewAt = 0; active.overview = null;
      controls.home.body.hidden = controls.account.body.hidden = true;
      controls.home.refresh.disabled = controls.account.refresh.disabled = false;
      for (const panel of [controls.home, controls.account]) setMessage(panel.message, '订阅权限已变化，请刷新重试。', true);
    }
    updateNodeControls(); updateToolControls();
  }

  function accessDenied(failure) { return failure?.status === 403 && failure?.code === 'SUBSCRIPTION_REQUIRED'; }

  function renderOverview(overview) {
    const profile = record(overview.profile), subscription = record(overview.subscription);
    const status = Object.hasOwn(STATUS, subscription.status) ? subscription.status : 'none';
    if (status !== 'approved') invalidatePublished(true);
    const home = controls.home, account = controls.account;
    home.body.hidden = account.body.hidden = false;
    home.greeting.textContent = text(profile.username, 64) + '，你好';
    home.status.textContent = STATUS[status]; home.status.setAttribute('data-status', status);
    home.hint.textContent = {
      none: '尚未提交订阅申请。', pending: '申请正在等待管理员审核。', approved: '订阅已开通，可查看线路并下载客户端配置。',
      rejected: '申请未通过，可补充说明后重新申请。', disabled: '订阅已停用，可查看审核说明并重新申请。',
    }[status];
    home.review.textContent = subscription.review_note ? '审核说明：' + text(subscription.review_note) : '';
    home.review.hidden = !subscription.review_note;
    const inventory = status === 'approved' && overview.inventory ? record(overview.inventory) : null;
    home.inventory.hidden = !inventory;
    home.countryList.replaceChildren(); home.health.replaceChildren();
    if (inventory) {
      home.total.textContent = String(count(inventory.total)); home.alive.textContent = String(count(inventory.alive));
      home.countries.textContent = String(rows(inventory.countries).length);
      for (const country of rows(inventory.countries)) {
        const key = text(country.country, 16);
        const session = owner;
        const item = button('', '', () => {
          if (!sameSession(session, currentSession()) || !synchronize()) return;
          clearTimeout(searchTimer); searchTimer = null;
          query = { ...query, q: '', country: key, status: '', sort: 'default', offset: 0, favorites: false };
          syncFilters(); deps.goto('my-nodes');
        }, 'user-country-row');
        item.setAttribute('data-country', key);
        item.setAttribute('aria-label', '查看' + region(key) + '线路');
        item.append(element('span', '', region(key)), element('strong', '', String(count(country.count))));
        home.countryList.appendChild(item);
      }
      if (!rows(inventory.countries).length) home.countryList.appendChild(element('p', 'user-empty', '暂无已发布线路'));
      for (const [key, name] of Object.entries(LINE_STATUS)) {
        const line = element('div', 'user-health-row');
        const badge = element('span', 'user-line-status', name); badge.setAttribute('data-status', key);
        line.append(badge, element('strong', '', String(count(inventory[key])))); home.health.appendChild(line);
      }
      home.lastCheck.textContent = '最近检测：' + formatTime(inventory.last_check);
    }
    account.name.textContent = text(profile.username, 64) || '-';
    account.role.textContent = '普通用户'; account.created.textContent = formatTime(profile.created);
    account.subscription.textContent = STATUS[status];
    renderFavoriteCounts();
  }

  async function loadOverview() {
    const request = begin('overview');
    if (!request) return;
    controls.home.refresh.disabled = controls.account.refresh.disabled = true;
    setMessage(controls.home.message, '正在读取个人总览...');
    setMessage(controls.account.message, '正在读取账号资料...');
    try {
      const response = await deps.api('/api/my/overview');
      if (!current('overview', request)) return;
      if (!response?.profile || !response?.subscription || response.profile.id !== request.session.id) throw new Error('账号资料暂不可用，请刷新重试');
      overviewAt = Date.now(); renderOverview(response);
      setMessage(controls.home.message, ''); setMessage(controls.account.message, '');
    } catch (failure) {
      if (!current('overview', request)) return;
      if (accessDenied(failure)) invalidatePublished();
      overviewAt = 0;
      controls.home.body.hidden = controls.account.body.hidden = true;
      const message = text(failure?.message) || '读取失败，请刷新重试';
      setMessage(controls.home.message, message, true); setMessage(controls.account.message, message, true);
    } finally {
      if (current('overview', request)) {
        active.overview = null; controls.home.refresh.disabled = controls.account.refresh.disabled = false;
      }
    }
  }

  function syncFilters() {
    if (!controls) return;
    const value = controls.nodes;
    value.search.value = query.q; value.country.value = query.country; value.status.value = query.status;
    value.sort.value = query.sort; value.favorites.checked = query.favorites; value.pageSize.value = String(query.limit);
  }

  function updateNodeControls() {
    if (!controls) return;
    const allowed = !!currentSession(), busy = !!active.nodes || searchTimer !== null;
    controls.nodes.refresh.disabled = !allowed || busy;
    controls.nodes.previous.disabled = !allowed || busy || !nodeData || query.offset < query.limit;
    controls.nodes.next.disabled = !allowed || busy || !nodeData || query.offset + query.limit >= count(nodeData.filtered);
    controls.nodes.pageNumber.textContent = nodeData ? (Math.floor(query.offset / query.limit) + 1) + ' / ' + Math.max(1, Math.ceil(count(nodeData.filtered) / query.limit)) : '-';
  }

  function renderNodeRows() {
    const list = controls.nodes.list;
    list.replaceChildren();
    for (const item of nodeRows) {
      const id = text(item.id, 128);
      if (!ID.test(id)) continue;
      const session = owner;
      const line = element('div', 'user-line-row');
      line.setAttribute('role', 'row'); line.setAttribute('data-node-id', id);
      const favorite = iconButton('收藏线路', 'star', () => {
        if (sameSession(session, currentSession())) return toggleFavorite(id, document.activeElement === favorite);
      });
      favorite.className += ' user-favorite-button';
      favorite.setAttribute('data-favorite-id', id); favorite.setAttribute('aria-pressed', String(favorites.has(id)));
      favorite.title = favorites.has(id) ? '取消收藏' : '收藏线路'; favorite.setAttribute('aria-label', favorite.title);
      const favoriteCell = element('div', 'user-favorite-cell'); favoriteCell.setAttribute('role', 'cell'); favoriteCell.appendChild(favorite);
      const name = element('strong', 'user-line-name', text(item.name, 300)); name.setAttribute('role', 'cell');
      const protocol = element('span', 'user-line-protocol', text(item.type, 30).toUpperCase()); protocol.setAttribute('role', 'cell');
      const country = element('span', 'user-line-country', region(item.country)); country.setAttribute('role', 'cell');
      const status = element('span', 'user-line-status', LINE_STATUS[item.status] || LINE_STATUS.unknown);
      status.setAttribute('data-status', Object.hasOwn(LINE_STATUS, item.status) ? item.status : 'unknown'); status.setAttribute('role', 'cell');
      const latency = typeof item.latency_ms === 'number' && Number.isFinite(item.latency_ms) && item.latency_ms >= 0 ? Math.round(item.latency_ms) + ' ms' : '-';
      const delay = element('span', 'user-line-latency', latency); delay.setAttribute('role', 'cell'); delay.setAttribute('data-label', 'TCP 延迟');
      const last = element('time', 'user-line-last', item.last_check ? text(deps.timeAgo?.(item.last_check), 100) || formatTime(item.last_check) : '未检测');
      last.title = formatTime(item.last_check); last.setAttribute('role', 'cell'); last.setAttribute('data-label', '最近检测');
      line.append(favoriteCell, name, protocol, country, status, delay, last); list.appendChild(line);
    }
    if (!list.children.length) list.appendChild(element('p', 'user-empty', query.favorites ?
      (favorites.size ? '收藏中没有符合筛选的已发布线路' : '暂无收藏，收藏线路后可在此查看') :
      (query.q || query.country || query.status ? '没有符合筛选的线路' : '暂无已发布线路')));
  }

  function renderNodes(response) {
    nodeData = response;
    nodeRows = rows(response.nodes).slice(0, query.limit);
    const countries = rows(record(response.summary).countries);
    resetCountryOptions();
    for (const country of countries) option(controls.nodes.country, text(country.country, 16), region(country.country) + ' (' + count(country.count) + ')');
    if (query.country && !countries.some(country => country.country === query.country)) option(controls.nodes.country, query.country, region(query.country));
    syncFilters(); renderNodeRows();
    const filtered = count(response.filtered), total = count(response.total);
    const from = filtered ? query.offset + 1 : 0, to = Math.min(query.offset + nodeRows.length, filtered);
    controls.nodes.count.textContent = from + '-' + to + ' / ' + filtered + ' 条' + (query.favorites ? '收藏匹配' : '匹配') + '，共 ' + total + ' 条已发布线路';
    setMessage(controls.nodes.message, ''); updateNodeControls();
  }

  async function loadNodes() {
    const request = begin('nodes');
    if (!request) return;
    const params = new URLSearchParams({ offset: String(query.offset), limit: String(query.limit), sort: query.sort });
    for (const key of ['q', 'country', 'status']) if (query[key]) params.set(key, query[key]);
    if (query.favorites) params.set('ids', [...favorites].join(','));
    clearNodeResults();
    setMessage(controls.nodes.message, '正在读取线路...'); updateNodeControls();
    try {
      const response = await deps.api('/api/my/nodes?' + params.toString());
      if (!current('nodes', request)) return;
      if (!Array.isArray(response?.nodes) || !Number.isSafeInteger(response.filtered)) throw new Error('线路数据暂不可用，请刷新重试');
      if (query.offset > 0 && query.offset >= response.filtered) {
        query.offset = response.filtered ? Math.floor((response.filtered - 1) / query.limit) * query.limit : 0;
        return loadNodes();
      }
      nodeAt = Date.now(); renderNodes(response);
    } catch (failure) {
      if (!current('nodes', request)) return;
      if (accessDenied(failure)) invalidatePublished();
      else clearNodeResults();
      setMessage(controls.nodes.message, text(failure?.message) || '线路读取失败，请刷新重试', true);
    } finally {
      if (current('nodes', request)) { active.nodes = null; updateNodeControls(); }
    }
  }

  function refreshFavorites(focusId) {
    renderFavoriteCounts();
    if ((deps.getPage?.() || page) !== 'my-nodes') return;
    if (query.favorites) {
      query.offset = 0;
      if (focusId) controls.nodes.search.focus?.({ preventScroll: true });
      return loadNodes();
    }
    if (nodeData) renderNodeRows();
    if (focusId) controls.nodes.list.querySelector?.(`[data-favorite-id="${focusId}"]`)?.focus?.({ preventScroll: true });
  }

  async function toggleFavorite(id, restoreFocus = false) {
    if (!synchronize() || !ID.test(id)) return;
    const session = owner;
    const shouldFavorite = !favorites.has(id);
    const result = await persistFavorites(session, next => {
      if (shouldFavorite) {
        if (!next.has(id) && next.size >= FAVORITES_LIMIT) return false;
        next.add(id);
      } else next.delete(id);
    }, true);
    if (owner !== session || !sameSession(session, currentSession())) return;
    if (result === 'full') { deps.toast('最多收藏 100 条线路，请先取消部分收藏。', 'warn'); return; }
    if (result === 'conflict') {
      deps.toast('其他标签页已更新收藏，本次操作未覆盖存档，请核对后重试。', 'warn');
    } else if (result === 'unavailable' && !storageWarning) {
      deps.toast('浏览器存储不可用，收藏仅在当前页面保留。', 'warn');
      storageWarning = true;
    }
    return refreshFavorites(restoreFocus ? id : null);
  }

  async function clearFavorites() {
    if (!synchronize() || clearingFavorites || !favorites.size) return;
    const session = owner, captured = [...favorites];
    clearingFavorites = true; renderFavoriteCounts();
    try {
      const confirmed = await deps.confirmModal('清空本机收藏', '将清除本账号在当前浏览器中的 ' + captured.length + ' 条收藏，是否继续？', '清空收藏');
      if (owner !== session || !sameSession(session, currentSession()) || !confirmed) return;
      const result = await persistFavorites(session, next => { for (const id of captured) next.delete(id); });
      if (owner !== session || !sameSession(session, currentSession())) return;
      if (result === 'unavailable') {
        deps.toast('本机收藏清理失败，请检查浏览器存储权限后重试。', 'err');
        return;
      }
      if (result === 'conflict') {
        deps.toast('其他标签页已更新收藏，本次清空已取消；请核对列表后重试。', 'warn');
      } else if (result === 'saved') deps.toast('本机收藏已清理');
      await refreshFavorites();
    } finally {
      if (owner === session && sameSession(session, currentSession())) { clearingFavorites = false; renderFavoriteCounts(); }
    }
  }

  function updateToolControls() {
    if (!controls) return;
    const allowed = !!currentSession(), busy = !!active.tools || !!toolBusy;
    const ready = allowed && !busy && report?.ready === true && count(report.exported) > 0 && report.target === target;
    controls.tools.refresh.disabled = !allowed || !!active.tools;
    controls.tools.copy.disabled = controls.tools.download.disabled = !ready;
  }

  function renderToolReport() {
    const container = controls.tools.result;
    container.replaceChildren();
    if (!report) return;
    const metrics = element('div', 'user-metrics user-tool-metrics');
    for (const [label, value] of [['候选线路', report.eligible], ['可转换', report.exported], ['未转换', report.skipped], ['配置分组', report.groups]]) {
      const item = metric(label); item.value.textContent = String(count(value)); metrics.appendChild(item.item);
    }
    container.appendChild(metrics);
    const issues = rows(report.issues).filter(value => typeof value === 'string');
    if (issues.length) {
      const list = element('ul', 'user-tool-issues');
      for (const issue of issues.slice(0, 20)) list.appendChild(element('li', '', text(issue, 500)));
      container.appendChild(list);
    }
    container.appendChild(element('p', 'user-footnote', '检查时间：' + formatTime(report.checked_at)));
    if (!report.ready || !count(report.exported)) container.appendChild(element('p', 'user-empty', '当前没有可下载的此格式线路'));
  }

  async function loadTools() {
    const request = begin('tools');
    if (!request) return;
    const requestedTarget = target;
    report = null; toolBusy = null; controls.tools.result.replaceChildren();
    controls.tools.description.textContent = target === 'base64' ? '节点分享链接列表，不包含配置分组。' :
      target === 'singbox' ? 'sing-box JSON 配置，检查无法等价转换的线路。' : 'Clash / Mihomo YAML 配置，包含线路选择分组。';
    setMessage(controls.tools.message, '正在检查格式兼容性...'); updateToolControls();
    try {
      const response = await deps.api('/api/my/subscription/check?target=' + requestedTarget);
      if (!current('tools', request) || target !== requestedTarget) return;
      const next = record(response?.check);
      if (next.target !== requestedTarget || !Number.isSafeInteger(next.exported)) throw new Error('兼容性检查结果暂不可用，请重试');
      report = next; renderToolReport();
      setMessage(controls.tools.message, report.ready && count(report.exported) ? '兼容性检查完成' : '当前格式暂无可用配置');
    } catch (failure) {
      if (!current('tools', request) || target !== requestedTarget) return;
      if (accessDenied(failure)) invalidatePublished();
      report = null; controls.tools.result.replaceChildren();
      setMessage(controls.tools.message, text(failure?.message) || '兼容性检查失败，请重试', true);
    } finally {
      if (current('tools', request)) { active.tools = null; updateToolControls(); }
    }
  }

  async function useSubscription(action) {
    if (!synchronize() || toolBusy || active.tools || report?.ready !== true || !count(report.exported)) return;
    const operation = { session: owner, target, report };
    toolBusy = operation; updateToolControls();
    const owns = () => toolBusy === operation && sameSession(operation.session, currentSession()) &&
      (deps.getPage?.() || page) === 'my-tools' && target === operation.target && report === operation.report;
    try {
      const loaded = await deps.subscription.load();
      if (!owns()) return;
      if (!loaded) throw new Error('订阅链接暂不可用，请在“我的订阅”刷新状态');
      if (loaded.status !== 'approved') {
        invalidatePublished();
        return;
      }
      const success = await deps.subscription[action](operation.target);
      if (!owns()) return;
      if (success === false) throw new Error(action === 'download' ? '下载未完成，请重试' : '复制未完成，请重试');
      setMessage(controls.tools.message, action === 'download' ? '配置已下载' : '订阅链接已复制');
    } catch (failure) {
      if (owns()) setMessage(controls.tools.message, text(failure?.message) || '操作失败，请重试', true);
    } finally {
      if (toolBusy === operation) { toolBusy = null; updateToolControls(); }
    }
  }

  async function load(name) {
    if (!PAGES.has(name) || !synchronize()) return;
    page = name;
    if (name === 'my-home' || name === 'my-account') return loadOverview();
    if (name === 'my-nodes') return loadNodes();
    if (name === 'my-tools') return loadTools();
  }

  function refresh(name) {
    if (!PAGES.has(name) || !synchronize() || page !== name) return;
    if ((name === 'my-home' || name === 'my-account') && !active.overview && Date.now() - overviewAt >= 60000) return loadOverview();
    if (name === 'my-nodes' && !active.nodes && !searchTimer && Date.now() - nodeAt >= 60000) return loadNodes();
  }

  window.SubHubUserWorkspace = Object.freeze({
    bind(value) { deps = value; mount(); clear(); }, clear, load, refresh, sync: synchronize,
  });
  window.addEventListener?.('storage', event => {
    if (!owner || !sameSession(owner, currentSession()) || (event.key !== null && event.key !== FAVORITES_PREFIX + owner.id)) return;
    try { if (event.storageArea !== localStorage) return; } catch { return; }
    favorites = readFavorites(); storageWarning = false;
    void refreshFavorites();
  });
})();
