'use strict';

(() => {
  const MAX_SOURCES = 100;
  const STALE_AFTER_MS = 48 * 60 * 60 * 1000;
  const HIGH_HASH_RATE = 0.8;
  const LOW_HASH_RATE = 0.2;
  const SCHEDULES = {
    remote_disabled: '部署策略已暂停远程同步',
    auto_sync_disabled: '自动同步未启用',
    quota_paused: '用量保护暂停同步',
    scheduled: '自动同步已启用',
  };
  const ERRORS = Object.freeze({
    parse_failed: '最近一次尝试未通过解析',
    fetch_failed: '最近一次尝试未能获取内容',
    quota_limited: '最近一次尝试受到用量限制',
    sync_failed: '最近一次尝试未成功',
  });

  let root = null;
  let status = null;
  let list = null;
  let retry = null;
  let dependencies = {};
  let sources = [];
  let observations = new Map();
  let ownerEpoch = null;
  let request = null;
  let requestSequence = 0;
  let lastLoadedAt = 0;
  let loadError = false;
  let hasLoaded = false;

  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function authorized() {
    return typeof dependencies.authorized === 'function' && dependencies.authorized();
  }

  function epoch() {
    return typeof dependencies.epoch === 'function' ? dependencies.epoch() : null;
  }

  function validCounter(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  function validTimestamp(value, now = Date.now()) {
    if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) return null;
    const stamp = Date.parse(value);
    return Number.isFinite(stamp) && stamp <= now + 5 * 60 * 1000 ? stamp : null;
  }

  function describe(source, now = Date.now()) {
    const schedule = Object.hasOwn(SCHEDULES, source?.scheduleReason) ? source.scheduleReason : null;
    const available = source?.observationAvailable !== false;
    const attempts = available ? validCounter(source?.attempts) : null;
    const rawSuccesses = available ? validCounter(source?.successes) : null;
    const rawHits = available ? validCounter(source?.lastHashHit) : null;
    const successes = rawSuccesses !== null && attempts !== null && rawSuccesses <= attempts ? rawSuccesses : null;
    const hits = rawHits !== null && successes !== null && rawHits <= successes ? rawHits : null;
    // Derive the rate only from mutually consistent counters. A standalone or
    // contradictory hashHitRate is not enough evidence for a user-facing claim.
    const rate = hits !== null && successes !== null && (successes > 0 || hits === 0)
      ? (successes ? hits / successes : 0) : null;
    const lastSuccess = validTimestamp(source?.lastSyncAt, now);
    const observedSince = validTimestamp(source?.observedSince, now);
    const baseline = lastSuccess ?? observedSince;
    const isStale = schedule === 'scheduled' && baseline !== null && now - baseline >= STALE_AFTER_MS;
    const time = stamp => stamp === null ? null : new Date(stamp).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
    let freshness = '同步新鲜度未知：没有可信的最近成功时间或观察起点。';
    if (isStale) freshness = '警告：自动同步已超过 48 小时未成功。请检查来源与调度状态。';
    else if (schedule === 'scheduled' && baseline !== null) freshness = '最近成功：' + (time(lastSuccess) || '当前观察窗口尚无成功记录') + '。';
    else if (lastSuccess !== null) freshness = '最近成功：' + time(lastSuccess) + '。';

    let hashMessage = '命中率未知：当前观察窗口没有可用成功样本。';
    if (rate !== null) {
      const sampleText = successes === null ? '' : '（' + successes + ' 次成功）';
      hashMessage = '相同正文命中率 ' + Math.round(rate * 100) + '%' + sampleText + '。';
      if (successes !== null && successes >= 10 && rate >= HIGH_HASH_RATE) hashMessage += '命中率较高；稳定订阅常见，仅作提示。';
      else if (successes !== null && successes >= 10 && rate <= LOW_HASH_RATE) hashMessage += '命中率较低；正文可能经常变化，仅作提示。';
    }

    const errorCode = source?.lastError?.code;
    const error = typeof errorCode === 'string' && Object.hasOwn(ERRORS, errorCode) ? ERRORS[errorCode] : null;
    const errorAt = validTimestamp(source?.lastError?.at, now);
    const errorMessage = error ? error + (errorAt ? '（' + time(errorAt) + '）' : '') + '。' : null;
    const nextSync = validTimestamp(source?.nextSyncAt, now);
    const lastAttempt = validTimestamp(source?.lastAttemptAt, now);
    const lastChanged = validTimestamp(source?.lastContentChangedAt, now);
    const lastHitAt = validTimestamp(source?.lastHashHitAt, now);

    return {
      schedule: schedule ? SCHEDULES[schedule] : '同步状态字段不完整。',
      freshness,
      warning: isStale,
      hashMessage,
      errorMessage,
      counts: '观察期尝试 ' + (attempts === null ? '未知' : attempts) + ' 次 · 成功 ' + (successes === null ? '未知' : successes) + ' 次',
      details: [
        lastAttempt === null ? null : '最近尝试 ' + time(lastAttempt),
        lastChanged === null ? null : '正文最近变化 ' + time(lastChanged),
        hits === null ? null : '近期正文未变 ' + hits + ' 次' + (lastHitAt === null ? '' : '（' + time(lastHitAt) + '）'),
        nextSync === null ? null : '预计最早自动同步 ' + time(nextSync),
      ].filter(Boolean),
    };
  }

  function render() {
    if (!root || !status || !list) return;
    if (!authorized() || ownerEpoch !== epoch()) { clear(); return; }
    list.replaceChildren();
    if (request) {
      status.textContent = '正在读取云端同步状态…';
      return;
    }
    if (loadError) {
      status.textContent = '云端同步状态暂时不可用；请检查网络后重试。';
      return;
    }
    const reports = sources.slice(0, MAX_SOURCES).map((item, index) => {
      const data = item && typeof item.id === 'string' ? observations.get(item.id) : null;
      const card = element('li', 'source-sync-status-item');
      card.appendChild(element('h4', 'source-sync-status-title', '来源 ' + (index + 1)));
      if (!data) {
        card.appendChild(element('p', 'source-sync-status-detail', observations.size ? '当前状态未提供。' : '尚无可用状态。'));
        return card;
      }
      const report = describe(data);
      card.appendChild(element('p', 'source-sync-status-schedule', report.schedule));
      card.appendChild(element('p', report.warning ? 'source-sync-status-warning' : 'source-sync-status-detail', report.freshness));
      card.appendChild(element('p', 'source-sync-status-detail', report.counts));
      card.appendChild(element('p', 'source-sync-status-detail', report.hashMessage));
      if (report.errorMessage) card.appendChild(element('p', 'source-sync-status-warning', report.errorMessage));
      if (report.details.length) card.appendChild(element('p', 'source-sync-status-detail', report.details.join(' · ')));
      return card;
    });
    list.replaceChildren(...reports);
    status.textContent = sources.length ? '云端只读状态已加载；来源按面板顺序匿名编号，不显示 URL、名称、标识或上游错误文本。预计时间不是执行保证。' : '暂无订阅来源。';
  }

  async function refresh(force = false) {
    if (!root || !authorized()) { clear(); return false; }
    const nextEpoch = epoch();
    if (ownerEpoch !== nextEpoch) {
      clear();
      ownerEpoch = nextEpoch;
    }
    if (request) return request.promise;
    if (!force && hasLoaded && Date.now() - lastLoadedAt < 30000) { render(); return !loadError; }
    const id = ++requestSequence;
    const owner = { id, epoch: nextEpoch, promise: null };
    request = owner;
    loadError = false;
    status.textContent = '正在读取云端同步状态…';
    retry.hidden = true;
    render();
    owner.promise = (async () => {
      try {
        const response = await dependencies.api('/api/subs/status');
        if (request !== owner || epoch() !== owner.epoch || !authorized()) return false;
        const rows = Array.isArray(response?.sources) ? response.sources.slice(0, MAX_SOURCES) : [];
        observations = new Map(rows.filter(row => row && typeof row === 'object' && typeof row.id === 'string' && row.id.length <= 256)
          .map(row => [row.id, row]));
        lastLoadedAt = Date.now();
        hasLoaded = true;
        return true;
      } catch {
        if (request !== owner || epoch() !== owner.epoch || !authorized()) return false;
        observations = new Map();
        hasLoaded = false;
        loadError = true;
        retry.hidden = false;
        return false;
      } finally {
        if (request === owner) request = null;
        if (epoch() === owner.epoch && authorized()) render();
      }
    })();
    return owner.promise;
  }

  function update(nextSources, options = {}) {
    const nextEpoch = epoch();
    if (!authorized()) { clear(); return Promise.resolve(false); }
    if (ownerEpoch !== nextEpoch) {
      clear();
      ownerEpoch = nextEpoch;
    }
    sources = Array.isArray(nextSources) ? nextSources.slice(0, MAX_SOURCES) : [];
    render();
    return refresh(options.force === true);
  }

  function clear() {
    requestSequence++;
    request = null;
    observations = new Map();
    sources = [];
    ownerEpoch = authorized() ? epoch() : null;
    lastLoadedAt = 0;
    loadError = false;
    hasLoaded = false;
    if (list) list.replaceChildren();
    if (status) status.textContent = authorized() ? '同步状态已清除。' : '需要管理员登录以查看同步状态。';
    if (retry) retry.hidden = true;
  }

  function mount(parent, before = null) {
    if (!parent || typeof parent.appendChild !== 'function') return null;
    if (root?.parentNode) root.parentNode.removeChild(root);
    root = element('section', 'source-sync-status');
    root.setAttribute('aria-labelledby', 'sourceSyncStatusTitle');
    const heading = element('div', 'source-sync-status-heading');
    const title = element('h3', 'card-title', '云端同步状态');
    title.id = 'sourceSyncStatusTitle';
    retry = element('button', 'btn btn-ghost btn-sm', '重试读取');
    retry.type = 'button';
    retry.hidden = true;
    retry.addEventListener('click', () => refresh(true));
    heading.append(title, retry);
    status = element('p', 'source-sync-status-message', '等待读取状态…');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    list = element('ul', 'source-sync-status-list');
    root.append(heading, status, list);
    if (before && before.parentNode === parent && typeof parent.insertBefore === 'function') parent.insertBefore(root, before);
    else parent.appendChild(root);
    if (authorized()) refresh(); else clear();
    return root;
  }

  window.SubHubSourceSyncStatus = Object.freeze({
    bind(value) { dependencies = value && typeof value === 'object' ? value : {}; },
    mount,
    update,
    refresh,
    clear,
    describe,
  });
})();
