/* Application-observed quotas and safe scheduler diagnostics. */
(function () {
  'use strict';

  const PHASES = Object.freeze({ inventory: '库存统计', health: '节点测活', sync: '订阅同步',
    backup: '自动备份', clash: 'Clash 延迟同步', cleanup: '历史清理' });
  const ERRORS = Object.freeze({ daily_quota: '用量保护，等待预算恢复', data_busy: '数据正在更新，稍后自动重试',
    task_failed: '任务执行失败，将自动重试', scheduler_failed: '调度暂时失败，将自动重试' });
  const IDS = ['cloudBudgetLevel', 'cloudHealthBudget', 'cloudBudgetCountdown', 'cloudBudgetNotice', 'd1UsageReset',
    'cloudTaskStatus', 'cloudTaskPhase', 'cloudTaskNext', 'cloudTaskError', 'cloudTaskErrorAt'];
  const number = new Intl.NumberFormat('zh-CN');
  let timer = null;
  let snapshot = null;
  let authorized = () => false;

  const element = id => document.getElementById(id);
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const count = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  const timestamp = value => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 &&
    Number.isFinite(new Date(value).getTime()) ? value : null;
  const phase = value => typeof value === 'string' && Object.hasOwn(PHASES, value) ? PHASES[value] : '未知阶段';
  function setText(id, value) { const node = element(id); if (node) node.textContent = value; }
  function beijing(at) {
    if (at === null) return '暂不可用';
    return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .format(new Date(at)) + '（北京时间）';
  }
  function stopTimer() {
    if (timer !== null) clearInterval(timer);
    timer = null;
  }
  function allowed() {
    try { return authorized() === true && element('authMask')?.hidden === true; }
    catch (_) { return false; }
  }
  function visible() {
    return !document.hidden && element('page-settings')?.hidden === false;
  }
  function clear() {
    stopTimer();
    snapshot = null;
    authorized = () => false;
    for (const id of IDS) setText(id, id === 'cloudTaskErrorAt' ? '—' : '暂不可用');
    for (const id of ['cloudBudgetLevel', 'cloudBudgetNotice']) {
      const node = element(id);
      if (node) delete node.dataset.level;
    }
  }
  function ratio(used, limit) {
    const amount = count(used), allowance = count(limit);
    return amount !== null && allowance !== null && allowance > 0 ? amount / allowance : null;
  }
  function display(currentTime) {
    const rt = record(snapshot), cloud = record(rt.cloud), usage = record(cloud.usage);
    const scheduler = record(cloud.scheduler), error = record(scheduler.last_error);
    const pausedAt = timestamp(cloud.health_paused_until);
    const paused = pausedAt !== null && pausedAt > currentTime;
    setText('d1UsageReset', beijing(pausedAt ?? timestamp(usage.resets_at)));
    const remaining = count(cloud.health_budget_remaining), allowance = count(cloud.health_daily_write_allowance);
    const healthAvailable = remaining !== null && allowance !== null && allowance > 0 && remaining <= allowance;
    setText('cloudHealthBudget', healthAvailable
      ? '剩余 ' + number.format(remaining) + ' / ' + number.format(allowance) + ' 次估算写入' : '暂不可用');

    const readRatio = ratio(usage.rows_read, usage.read_soft_limit);
    const writeRatio = ratio(usage.rows_written, usage.write_soft_limit);
    const healthRatio = healthAvailable ? 1 - remaining / allowance : null;
    const ratios = [readRatio, writeRatio, healthRatio].filter(value => value !== null);
    const highest = ratios.length ? Math.max(...ratios) : null;
    let level = 'unknown', label = '用量暂不可用', notice = '暂时无法读取应用预算状态，请稍后刷新。';
    if (paused) {
      level = 'limit'; label = '预算保护暂停';
      notice = '测活已因应用预算保护暂停，已完成进度会保留，预计在恢复时间后继续。';
    } else if (highest !== null && highest >= 1) {
      level = 'limit'; label = '达到应用预算';
      notice = '已达到应用软预算，相关操作可能暂停；当前用量只反映本应用已观察到的消耗。';
    } else if (highest !== null && highest >= 0.8) {
      level = 'warn'; label = '接近应用预算';
      notice = '至少一项应用预算已使用 80% 以上，可减少手动测活或同步，等待下个预算窗口。';
    } else if (highest !== null) {
      level = 'ok'; label = '应用预算正常';
      notice = '当前已观察到的用量低于应用软预算，不代表 Cloudflare 账号剩余额度。';
    }
    setText('cloudBudgetLevel', label);
    setText('cloudBudgetNotice', notice);
    for (const id of ['cloudBudgetLevel', 'cloudBudgetNotice']) {
      const node = element(id); if (node) node.dataset.level = level;
    }

    if (paused) {
      const seconds = Math.max(0, Math.ceil((pausedAt - currentTime) / 1000));
      const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60);
      setText('cloudBudgetCountdown', hours + ' 小时 ' + minutes + ' 分 ' + seconds % 60 + ' 秒');
    } else setText('cloudBudgetCountdown', pausedAt === null ? '当前未暂停' : '已到预计恢复时间，等待调度确认');

    setText('cloudTaskStatus', paused ? '测活预算保护暂停' : rt.checking === true ? '测活进行中' :
      cloud.scheduler ? '等待云端调度' : '云端状态暂不可用');
    setText('cloudTaskPhase', scheduler.last_phase == null ? '尚无执行记录' : phase(scheduler.last_phase));
    const enabled = count(cloud.requested_check_interval_min ?? rt.check_interval_min);
    const nextHealthAt = timestamp(scheduler.next_health_at);
    setText('cloudTaskNext', enabled === 0 && rt.checking !== true ? '自动测活已关闭' :
      beijing(nextHealthAt === null ? null : Math.max(nextHealthAt, paused ? pausedAt : 0)));
    if (scheduler.last_error == null) {
      setText('cloudTaskError', cloud.scheduler ? '无已记录异常' : '暂不可用');
      setText('cloudTaskErrorAt', '—');
    } else {
      // Never interpolate upstream exceptions, URLs or arbitrary error codes.
      const description = typeof error.code === 'string' && Object.hasOwn(ERRORS, error.code)
        ? ERRORS[error.code] : '后台任务出现异常，请稍后刷新';
      setText('cloudTaskError', phase(error.phase) + '：' + description);
      setText('cloudTaskErrorAt', beijing(timestamp(error.at)));
    }
    return paused;
  }
  function tick() {
    if (!allowed()) { clear(); return; }
    if (!visible()) { stopTimer(); return; }
    if (!display(Date.now())) stopTimer();
  }
  function render(rt, options) {
    authorized = typeof options?.authorized === 'function' ? options.authorized : () => false;
    if (!allowed()) { clear(); return; }
    snapshot = rt;
    const paused = display(Date.now());
    stopTimer();
    if (paused && visible()) timer = setInterval(tick, 1000);
  }
  document.addEventListener('visibilitychange', () => {
    if (!allowed()) { clear(); return; }
    stopTimer();
    if (snapshot !== null && visible() && display(Date.now())) timer = setInterval(tick, 1000);
  });
  window.SubHubRuntimeStatus = Object.freeze({ render, clear });
})();
