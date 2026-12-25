'use strict';

(() => {
  const MAX_SOURCES = 100;
  const FRESH_MS = 48 * 60 * 60 * 1000;
  const MAX_DATE = 8640000000000000;
  const HISTORY_VERSION = 1;
  const MAX_HISTORY_SNAPSHOTS = 12;
  const MAX_HISTORY_CHARS = 192 * 1024;
  const MAX_HISTORY_ACCOUNTS = 8;
  const HISTORY_INDEX_KEY = 'subhub:subscription-traffic-history:index:v1';
  const MAX_ID_LENGTH = 128;
  const FINGERPRINT = /^[a-f0-9]{64}$/;
  let dependencies = {}, root = null, body = null, owner = null, renderVersion = 0;
  let historyOperation = 0;
  let focusHistoryAfterRender = false;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (chinese, translated) => english() ? translated : chinese;
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const safeBytes = value => Number.isSafeInteger(value) && value >= 0;
  const validId = value => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= MAX_ID_LENGTH && !/[\u0000-\u001f\u007f]/.test(value);
  const create = (tag, value, className) => {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = String(value);
    if (className) node.className = className;
    return node;
  };
  const timestamp = value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 64) return null;
    if (globalThis.SubHubTime && !globalThis.SubHubTime.validCalendarDate(value)) return null;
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

  function exactKeys(value, keys) {
    return record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  }

  function validateHistory(value) {
    if (!exactKeys(value, ['version', 'snapshots']) || value.version !== HISTORY_VERSION ||
      !Array.isArray(value.snapshots) || value.snapshots.length > MAX_HISTORY_SNAPSHOTS) return null;
    let previousCapture = -1;
    const snapshots = [];
    for (const snapshot of value.snapshots) {
      if (!exactKeys(snapshot, ['capturedAt', 'sources']) || !safeBytes(snapshot.capturedAt) || snapshot.capturedAt <= previousCapture ||
        !Array.isArray(snapshot.sources) || snapshot.sources.length > MAX_SOURCES) return null;
      const seen = new Set();
      const sources = [];
      for (const source of snapshot.sources) {
        if (!exactKeys(source, ['key', 'total', 'used', 'providerAt']) || typeof source.key !== 'string' || !FINGERPRINT.test(source.key) ||
          seen.has(source.key) || !safeBytes(source.total) || source.total === 0 || !safeBytes(source.used) ||
          !safeBytes(source.providerAt) || source.providerAt > snapshot.capturedAt) return null;
        seen.add(source.key);
        sources.push({ key: source.key, total: source.total, used: source.used, providerAt: source.providerAt });
      }
      snapshots.push({ capturedAt: snapshot.capturedAt, sources });
      previousCapture = snapshot.capturedAt;
    }
    return { version: HISTORY_VERSION, snapshots };
  }

  async function fingerprint(kind, value) {
    const crypto = globalThis.crypto;
    const Encoder = globalThis.TextEncoder;
    if (!crypto?.subtle || typeof Encoder !== 'function') throw new Error('fingerprint-unavailable');
    const input = new Encoder().encode('subhub-traffic-history:' + kind + ':' + value);
    const digest = await crypto.subtle.digest('SHA-256', input);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  function accountValue() {
    const value = dependencies.getUser?.();
    return validId(value) ? value.trim() : null;
  }

  async function storageKey(account = accountValue()) {
    if (!account) return null;
    return 'subhub:subscription-traffic-history:v1:' + await fingerprint('account', account);
  }

  function readHistory(key) {
    let raw;
    try {
      const storage = globalThis.localStorage;
      if (!storage || typeof storage.getItem !== 'function') return { state: 'unavailable', history: null };
      raw = storage.getItem(key);
    } catch {
      return { state: 'unavailable', history: null };
    }
    if (raw === null) return { state: 'empty', raw, history: { version: HISTORY_VERSION, snapshots: [] } };
    if (typeof raw !== 'string' || raw.length > MAX_HISTORY_CHARS) return { state: 'corrupt', history: null };
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return { state: 'corrupt', history: null }; }
    const history = validateHistory(parsed);
    return history ? { state: 'ready', raw, history } : { state: 'corrupt', history: null };
  }

  function readAccountIndex() {
    let raw;
    try {
      if (!globalThis.localStorage || typeof globalThis.localStorage.getItem !== 'function') return { state: 'unavailable', accounts: [] };
      raw = globalThis.localStorage.getItem(HISTORY_INDEX_KEY);
    } catch {
      return { state: 'unavailable', accounts: [] };
    }
    if (raw === null) return rebuildAccountIndex();
    if (typeof raw !== 'string' || raw.length > 1024) return rebuildAccountIndex();
    let value;
    try { value = JSON.parse(raw); } catch { return rebuildAccountIndex(); }
    if (!exactKeys(value, ['version', 'accounts']) || value.version !== 1 || !Array.isArray(value.accounts) ||
      value.accounts.length > MAX_HISTORY_ACCOUNTS || value.accounts.some(key => typeof key !== 'string' || !FINGERPRINT.test(key)) ||
      new Set(value.accounts).size !== value.accounts.length) return rebuildAccountIndex();
    return { state: 'ready', accounts: value.accounts.slice() };
  }

  function rebuildAccountIndex() {
    try {
      const storage = globalThis.localStorage;
      if (!storage || typeof storage.key !== 'function' || !Number.isSafeInteger(storage.length) || storage.length > 10000) return { state: 'corrupt', accounts: [] };
      const accounts = [];
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (typeof key !== 'string' || !key.startsWith('subhub:subscription-traffic-history:v1:')) continue;
        const account = key.slice('subhub:subscription-traffic-history:v1:'.length);
        const history = FINGERPRINT.test(account) ? readHistory(key) : { history: null };
        if (!history.history) return { state: 'corrupt', accounts: [] };
        accounts.push(account);
        if (accounts.length > MAX_HISTORY_ACCOUNTS) return { state: 'corrupt', accounts: [] };
      }
      return { state: accounts.length ? 'recovered' : 'empty', accounts };
    } catch {
      return { state: 'unavailable', accounts: [] };
    }
  }

  function writeAccountIndex(accounts) {
    try {
      const serialized = JSON.stringify({ version: 1, accounts });
      if (serialized.length > 1024 || !globalThis.localStorage || typeof globalThis.localStorage.setItem !== 'function') return false;
      globalThis.localStorage.setItem(HISTORY_INDEX_KEY, serialized);
      return true;
    } catch {
      return false;
    }
  }

  function writeHistory(key, history) {
    try {
      const serialized = JSON.stringify(history);
      if (serialized.length > MAX_HISTORY_CHARS || !globalThis.localStorage || typeof globalThis.localStorage.setItem !== 'function') return false;
      globalThis.localStorage.setItem(key, serialized);
      return true;
    } catch {
      return false;
    }
  }

  function compareObservations(previous, current) {
    if (!record(previous) || !record(current)) return { state: 'missing', delta: null };
    if (previous.total !== current.total) return { state: 'quota-changed', delta: null };
    if (current.providerAt < previous.providerAt) return { state: 'time-regressed', delta: null };
    if (current.providerAt === previous.providerAt) return { state: 'same-provider-snapshot', delta: null };
    if (current.used < previous.used) return { state: 'counter-reset', delta: null };
    if (current.used === previous.used) return { state: 'unchanged', delta: 0 };
    return { state: 'increased', delta: current.used - previous.used };
  }

  function compareSource(key, snapshots) {
    const matches = [];
    for (let index = snapshots.length - 1; index >= 0; index--) {
      const source = snapshots[index].sources.find(item => item.key === key);
      if (source) matches.push(source);
      if (matches.length === 2) break;
    }
    if (!matches.length) return { state: 'not-recorded', delta: null, sampleCount: 0 };
    if (matches.length === 1) return { state: 'baseline', delta: null, latest: matches[0], sampleCount: 1 };
    return { ...compareObservations(matches[1], matches[0]), latest: matches[0], previous: matches[1], sampleCount: 2 };
  }

  function qualifiedObservation(subscription, capturedAt) {
    if (!record(subscription) || !validId(subscription.id) || !record(subscription.traffic)) return null;
    const traffic = subscription.traffic;
    if (!safeBytes(traffic.total) || traffic.total === 0 || !safeBytes(traffic.upload) || !safeBytes(traffic.download) ||
      !Number.isSafeInteger(traffic.upload + traffic.download)) return null;
    const providerAt = timestamp(subscription.traffic_updated);
    if (providerAt === null || providerAt > capturedAt) return null;
    return { total: traffic.total, used: traffic.upload + traffic.download, providerAt };
  }

  async function collectObservations(subs, capturedAt) {
    const observations = [];
    const seen = new Set();
    for (const subscription of Array.isArray(subs) ? subs.slice(0, MAX_SOURCES) : []) {
      const observation = qualifiedObservation(subscription, capturedAt);
      if (!observation) continue;
      const key = await fingerprint('source', subscription.id.trim());
      if (seen.has(key)) continue;
      seen.add(key);
      observations.push({ key, ...observation });
    }
    return observations;
  }

  function sameSnapshot(left, right) {
    if (left.sources.length !== right.sources.length) return false;
    const byKey = new Map(left.sources.map(source => [source.key, source]));
    return right.sources.every(source => {
      const previous = byKey.get(source.key);
      return previous && previous.total === source.total && previous.used === source.used && previous.providerAt === source.providerAt;
    });
  }

  async function withHistoryLock(operation, failed) {
    try {
      const locks = globalThis.navigator?.locks;
      if (typeof locks?.request !== 'function') return operation();
      return await locks.request(HISTORY_INDEX_KEY, { mode: 'exclusive' }, operation);
    } catch { return { state: 'unavailable', ...failed }; }
  }

  async function capture(now = Date.now()) {
    if (!authorized()) return { state: 'unauthorized', saved: false };
    const operation = ++historyOperation;
    const capturedAt = Number.isSafeInteger(now) && now >= 0 && now <= MAX_DATE ? now : Date.now();
    const account = accountValue();
    if (!account) return { state: 'account-unavailable', saved: false };
    const capturedEpoch = epoch();
    const current = () => operation === historyOperation && authorized() && epoch() === capturedEpoch && accountValue() === account;
    let key;
    try { key = await storageKey(account); } catch { return { state: 'fingerprint-unavailable', saved: false }; }
    if (!current()) return { state: 'operation-cancelled', saved: false };
    const baseline = readHistory(key);
    if (!baseline.history) return { state: baseline.state, saved: false };
    let sources;
    try { sources = await collectObservations(dependencies.getSubs?.(), capturedAt); }
    catch { return { state: 'fingerprint-unavailable', saved: false }; }
    if (!current()) return { state: 'operation-cancelled', saved: false };
    if (!sources.length) return { state: 'no-valid-samples', saved: false };
    return withHistoryLock(() => current() ? saveCapture(key, baseline.raw, capturedAt, sources)
      : { state: 'operation-cancelled', saved: false }, { saved: false });
  }

  function saveCapture(key, expected, capturedAt, sources) {
    const existing = readHistory(key);
    if (!existing.history) return { state: existing.state, saved: false };
    if (existing.raw !== expected) return { state: 'storage-changed', saved: false };
    const index = readAccountIndex();
    if (index.state === 'unavailable' || index.state === 'corrupt') return { state: index.state, saved: false };
    const accountFingerprint = key.slice(key.lastIndexOf(':') + 1);
    const tracked = index.accounts.includes(accountFingerprint);
    if (!tracked && index.accounts.length >= MAX_HISTORY_ACCOUNTS) return { state: 'account-limit', saved: false };
    if (index.state === 'recovered' && !writeAccountIndex(index.accounts)) return { state: 'storage-limit', saved: false };
    const snapshot = { capturedAt, sources };
    const snapshots = existing.history.snapshots;
    if (snapshots.length && snapshots[snapshots.length - 1].capturedAt >= capturedAt) return { state: 'clock-not-advanced', saved: false };
    if (snapshots.length && sameSnapshot(snapshots[snapshots.length - 1], snapshot)) return { state: 'duplicate', saved: false };
    const next = { version: HISTORY_VERSION, snapshots: [...snapshots, snapshot].slice(-MAX_HISTORY_SNAPSHOTS) };
    while (next.snapshots.length > 1 && JSON.stringify(next).length > MAX_HISTORY_CHARS) next.snapshots.shift();
    if (!tracked && !writeAccountIndex([...index.accounts, accountFingerprint])) return { state: 'storage-limit', saved: false };
    if (!writeHistory(key, next)) {
      if (!tracked) {
        if (index.accounts.length) writeAccountIndex(index.accounts);
        else try { globalThis.localStorage.removeItem(HISTORY_INDEX_KEY); } catch {}
      }
      return { state: 'storage-limit', saved: false };
    }
    return { state: 'saved', saved: true, sourceCount: sources.length, snapshotCount: next.snapshots.length };
  }

  async function clearHistory() {
    if (!authorized()) return { state: 'unauthorized', cleared: false };
    const operation = ++historyOperation;
    const account = accountValue();
    if (!account) return { state: 'account-unavailable', cleared: false };
    const capturedEpoch = epoch();
    const current = () => operation === historyOperation && authorized() && epoch() === capturedEpoch && accountValue() === account;
    let key;
    try { key = await storageKey(account); } catch { return { state: 'fingerprint-unavailable', cleared: false }; }
    if (!current()) return { state: 'operation-cancelled', cleared: false };
    return withHistoryLock(() => {
      if (!current()) return { state: 'operation-cancelled', cleared: false };
      if (!globalThis.localStorage || typeof globalThis.localStorage.removeItem !== 'function') return { state: 'unavailable', cleared: false };
      globalThis.localStorage.removeItem(key);
      const index = readAccountIndex();
      if (index.state === 'ready' || index.state === 'recovered') {
        const accountFingerprint = key.slice(key.lastIndexOf(':') + 1);
        if (index.accounts.includes(accountFingerprint)) writeAccountIndex(index.accounts.filter(value => value !== accountFingerprint));
      }
      return { state: 'cleared', cleared: true };
    }, { cleared: false });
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
    historyOperation++;
    renderVersion++;
    owner = null;
    focusHistoryAfterRender = false;
    body?.replaceChildren();
    if (root) root.hidden = true;
  }

  function stillOwnsHistory(version, authOwner) {
    return version === renderVersion && Boolean(root) && !root.hidden && authorized() && epoch() === authOwner;
  }

  function statusText(state, count = 0) {
    const messages = {
      reading: text('正在读取本账号的本机历史…', 'Reading this account’s local history…'),
      empty: text('还没有记录。点击“记录当前快照”后才会保存；不会自动采样。', 'No observations recorded. Select “Record current snapshot” to save; sampling is never automatic.'),
      ready: text('本机保存 ', 'Saved locally: ') + count + text(' 次快照；每账号最多 12 次、192 KiB。差值只在同一来源、配额未变且供应商更新时间前进时计算。', ' observations; up to 12 observations and 192 KiB per account. Deltas require the same source, unchanged quota, and an advancing provider timestamp.'),
      corrupt: text('本机历史损坏或超出上限，已停止读取/写入；可清除后重新记录。', 'Local history is invalid or over the size limit. Reads and writes are disabled; clear it before recording again.'),
      unavailable: text('浏览器本机存储或安全摘要不可用；历史功能已停用。', 'Browser local storage or secure hashing is unavailable; history is disabled.'),
      accountLimit: text('最多保存 8 个账号的本机历史；请先清除一个账号的记录。', 'Local history is limited to eight accounts; clear one account’s history first.'),
      storageLimit: text('本机存储容量不足，未保存此次观察。', 'Local storage is full; this observation was not saved.'),
      clockNotAdvanced: text('本机时间未前进或发生回退；此次观察未保存。', 'The local clock did not advance; this observation was not saved.'),
      saved: text('快照已记录在此浏览器，仅当前账号可读取。', 'Snapshot recorded in this browser; only this account can read it.'),
      duplicate: text('没有新变化：供应商快照与上次记录完全相同。', 'No new observation: the provider snapshot matches the last record.'),
      noValid: text('没有可记录的完整快照；需要稳定来源 ID、完整计数和有效的 traffic_updated。', 'No complete snapshots to record; a stable source ID, complete counters, and valid traffic_updated are required.'),
      reset: text('计数器减少，按重置处理，不计算负差值。', 'Counter decreased; treated as a reset, not a negative delta.'),
      plan: text('配额总量改变，可能是计划变更，不比较用量差值。', 'Quota total changed; this may be a plan change, so no usage delta is calculated.'),
      sameTime: text('供应商更新时间未前进，不视为新用量。', 'Provider timestamp did not advance; this is not treated as new usage.'),
      regressed: text('供应商更新时间倒退，差异不可比较。', 'Provider timestamp moved backwards; observations cannot be compared.'),
      stable: text('在可比较的记录间未见用量增加。', 'No usage increase between comparable observations.'),
      baseline: text('只有一次记录，等待下一次有效观察。', 'Only one observation is recorded; waiting for another valid observation.'),
      missing: text('尚无该来源的本机观察记录。', 'No local observation for this source yet.'),
    };
    return messages[state] || text('操作未完成，请检查本机存储状态。', 'The operation could not be completed; check local storage.');
  }

  function historyRowLabel(comparison) {
    if (comparison.state === 'increased') return text('记录间增加 ', 'Increase between records: ') + formatBytes(comparison.delta) + text('；不是速率，也不代表实时用量。', '; not a rate or a live usage estimate.');
    if (comparison.state === 'counter-reset') return statusText('reset');
    if (comparison.state === 'quota-changed') return statusText('plan');
    if (comparison.state === 'same-provider-snapshot') return statusText('sameTime');
    if (comparison.state === 'time-regressed') return statusText('regressed');
    if (comparison.state === 'unchanged') return statusText('stable');
    if (comparison.state === 'baseline') return statusText('baseline');
    return statusText('missing');
  }

  async function keyedCurrentSources(subs) {
    const result = [];
    let labelIndex = 0;
    for (const subscription of Array.isArray(subs) ? subs.slice(0, MAX_SOURCES) : []) {
      if (!record(subscription)) continue;
      labelIndex++;
      if (!validId(subscription.id)) continue;
      result.push({ labelIndex, key: await fingerprint('source', subscription.id.trim()) });
    }
    return result;
  }

  function appendHistoryRows(list, history, sources) {
    list.replaceChildren();
    list.setAttribute('role', 'list');
    list.setAttribute('aria-label', text('已记录来源用量差异', 'Recorded source usage comparisons'));
    for (const source of sources) {
      const row = create('div', undefined, 'panel-subscription-traffic-history-row');
      row.setAttribute('role', 'listitem');
      const comparison = compareSource(source.key, history.snapshots);
      row.appendChild(create('strong', text('来源 ', 'Source ') + source.labelIndex));
      row.appendChild(create('span', historyRowLabel(comparison)));
      if (comparison.latest) {
        const time = new Date(comparison.latest.providerAt).toLocaleString(english() ? 'en-US' : 'zh-CN');
        row.appendChild(create('span', text('供应商更新时间 ', 'Provider updated ') + time, 'panel-subscription-traffic-history-time'));
      }
      list.appendChild(row);
    }
  }

  async function renderHistory(host, subscriptions, version, authOwner, storageChanged = false) {
    host.replaceChildren();
    const heading = create('h3', text('本机观察对比', 'Local observation comparison'));
    const note = create('p', text('历史仅在明确点击后保存于此浏览器，并按账号隔离；最多保留 8 个账号、每账号 12 次 / 192 KiB、每次 100 个来源，绝不上传或导出。只比较同一来源且配额未变、供应商更新时间递增的计数；计划变化、时间回退或计数器重置只标注原因，不推算速率。', 'History is saved in this browser only after an explicit action and is isolated by account; up to 8 accounts, 12 observations / 192 KiB per account, and 100 sources per observation. It is never uploaded or exported. Deltas require the same source, unchanged quota, and a later provider timestamp. Plan changes, timestamp regression, and counter resets are labeled without estimating a rate.'), 'panel-subscription-traffic-note');
    const actions = create('div', undefined, 'panel-subscription-traffic-history-actions');
    const captureButton = create('button', text('记录当前快照', 'Record current snapshot'), 'btn btn-primary btn-sm');
    captureButton.type = 'button'; captureButton.disabled = true;
    const clearButton = create('button', text('清除本账号历史', 'Clear this account’s history'), 'btn btn-ghost btn-sm');
    clearButton.type = 'button'; clearButton.hidden = true;
    const status = create('p', statusText('reading'), 'panel-subscription-traffic-history-status');
    status.id = 'panel-subscription-traffic-history-status';
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
    const rows = create('div', undefined, 'panel-subscription-traffic-history-list');
    captureButton.setAttribute('aria-describedby', status.id || '');
    clearButton.setAttribute('aria-describedby', status.id || '');
    actions.append(captureButton, clearButton);
    host.append(heading, note, actions, status, rows);
    let actionVersion = 0;

    let key = null;
    try {
      key = await storageKey();
    } catch { key = null; }
    if (!stillOwnsHistory(version, authOwner)) return;
    if (!key) {
      status.textContent = statusText('unavailable');
      return;
    }
    const loaded = readHistory(key);
    if (!loaded.history) {
      status.textContent = statusText(loaded.state === 'corrupt' ? 'corrupt' : 'unavailable');
      clearButton.hidden = loaded.state !== 'corrupt';
    } else {
      const history = loaded.history;
      const capturedAt = Date.now();
      const canCapture = (Array.isArray(subscriptions) ? subscriptions.slice(0, MAX_SOURCES) : [])
        .some(subscription => qualifiedObservation(subscription, capturedAt));
      status.textContent = history.snapshots.length ? statusText('ready', history.snapshots.length) : statusText(canCapture ? 'empty' : 'noValid');
      if (history.snapshots.length && !canCapture) status.textContent += ' ' + statusText('noValid');
      if (storageChanged) status.textContent += ' ' + text('其他标签页已更改历史；本次未保存，请核对后重试。', 'Another tab changed history. This snapshot was not saved; review and retry.');
      clearButton.hidden = history.snapshots.length === 0;
      if (history.snapshots.length) {
        try {
          const sources = await keyedCurrentSources(subscriptions);
          if (!stillOwnsHistory(version, authOwner)) return;
          appendHistoryRows(rows, history, sources);
          if (!sources.length) rows.appendChild(create('p', text('当前列表没有可关联的来源 ID；历史仍保留且不会被重配。', 'No source IDs are available to match the current list; history remains stored and is not reassigned.')));
        } catch {
          status.textContent = statusText('unavailable');
        }
      }
      captureButton.disabled = !canCapture;
      if (focusHistoryAfterRender) {
        const restoreFocus = focusHistoryAfterRender;
        focusHistoryAfterRender = false;
        const focusTarget = canCapture ? captureButton : clearButton.hidden ? heading : clearButton;
        if (focusTarget === heading) heading.setAttribute('tabindex', '-1');
        const active = document.activeElement;
        const focusReleased = !active || active === document.body || active === document.documentElement || active.isConnected === false;
        if (restoreFocus && focusReleased) focusTarget.focus?.({ preventScroll: true });
      }
    }

    captureButton.addEventListener('click', async () => {
      const action = ++actionVersion;
      const restoreFocus = document.activeElement === captureButton;
      captureButton.disabled = true;
      status.textContent = statusText('reading');
      const result = await capture();
      if (!stillOwnsHistory(version, authOwner) || action !== actionVersion) return;
      if (result.saved) {
        status.textContent = statusText('saved');
        focusHistoryAfterRender = restoreFocus;
        update();
      } else if (result.state === 'storage-changed') {
        focusHistoryAfterRender = restoreFocus;
        await renderHistory(host, subscriptions, version, authOwner, true);
      } else {
        status.textContent = statusText(result.state === 'no-valid-samples' ? 'noValid' : result.state === 'duplicate' ? 'duplicate' :
          result.state === 'corrupt' ? 'corrupt' : result.state === 'unavailable' || result.state === 'fingerprint-unavailable' ? 'unavailable' :
            result.state === 'account-limit' ? 'accountLimit' : result.state === 'storage-limit' ? 'storageLimit' : result.state === 'clock-not-advanced' ? 'clockNotAdvanced' : result.state);
        captureButton.disabled = result.state === 'no-valid-samples';
      }
    });

    clearButton.addEventListener('click', async () => {
      const restoreFocus = document.activeElement === clearButton;
      const confirmClear = dependencies.confirm || globalThis.confirm;
      if (typeof confirmClear === 'function' && !confirmClear(text('清除当前账号在此浏览器保存的订阅流量历史？', 'Clear this account’s subscription traffic history from this browser?'))) return;
      const action = ++actionVersion;
      clearButton.disabled = true;
      const result = await clearHistory();
      if (!stillOwnsHistory(version, authOwner)) return;
      if (action !== actionVersion) { clearButton.disabled = false; return; }
      if (result.cleared) {
        status.textContent = text('已清除本账号的本机历史。', 'This account’s local history was cleared.');
        focusHistoryAfterRender = restoreFocus;
        update();
      } else {
        status.textContent = statusText(result.state === 'unavailable' ? 'unavailable' : result.state);
        captureButton.disabled = !readHistory(key).history || !(Array.isArray(subscriptions) ? subscriptions.slice(0, MAX_SOURCES) : [])
          .some(subscription => qualifiedObservation(subscription, Date.now()));
        clearButton.disabled = false;
      }
    });
  }

  function update() {
    if (!root || !body) return null;
    if (!authorized()) { clear(); return null; }
    owner = epoch();
    const currentOwner = owner;
    const version = ++renderVersion;
    const subscriptions = dependencies.getSubs?.();
    const data = aggregate(subscriptions);
    root.hidden = false;
    body.replaceChildren();
    body.appendChild(create('p', text('只展示当前已加载的订阅流量快照（最多 100 个来源）。这是供应商配额快照，不是历史用量趋势，也不是 Cloudflare 平台额度。更新时间以 traffic_updated 为准；超过 48 小时视为过旧，缺失/异常不会用同步时间代替。', 'Loaded subscription traffic snapshots only (up to 100 sources). These are provider quota snapshots, not historical usage trends or Cloudflare platform quotas. Freshness uses traffic_updated; over 48 hours is stale, and missing/invalid values are not replaced with sync time.'), 'panel-subscription-traffic-note'));
    const summary = data.known && data.quotaTotal !== null
      ? text('已知配额 ', 'Known quota ') + formatBytes(data.usedTotal) + ' / ' + formatBytes(data.quotaTotal) + text(' 已用 · 剩余 ', ' used · remaining ') + formatBytes(data.remainingTotal)
      : text('暂无可汇总的有效配额数据。', 'No valid quota data to summarize.');
    body.appendChild(create('p', summary + ' · ' + text('可用数据 ', 'Known ') + data.known + ' / ' + data.totalSources + ' · ' + text('较新 ', 'recent ') + data.freshness.fresh + ' · ' + text('过旧 ', 'stale ') + data.freshness.stale + ' · ' + text('未知时间 ', 'unknown time ') + data.freshness.unknown, 'panel-subscription-traffic-summary'));
    const historyPanel = create('section', undefined, 'panel-subscription-traffic-history');
    body.appendChild(historyPanel);
    void renderHistory(historyPanel, subscriptions, version, currentOwner);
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

  window.SubHubPanelSubscriptionTraffic = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, aggregate,
    validateHistory, compareObservations, compareSource, storageKey, capture, clearHistory });
})();
