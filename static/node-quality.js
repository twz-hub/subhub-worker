'use strict';

(() => {
  const HOUR = 3600000;
  const labels = { excellent: '优秀', good: '良好', fair: '一般', poor: '较差', unknown: '待评估' };
  const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const time = value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 64) return NaN;
    const text = value.trim().replace(' ', 'T');
    return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : text + '+08:00');
  };
  const skipped = new Set(['udp_unsupported', 'platform_restricted', 'dns']);

  function scoreNodeQuality(input, now = Date.now()) {
    const node = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const clock = finite(now) ? now : 0;
    const history = (Array.isArray(node.history) ? node.history : []).slice(-14)
      .filter(entry => entry && typeof entry === 'object' && !skipped.has(entry.reason) && (entry.ok === 0 || entry.ok === 1) &&
        Number.isFinite(time(entry.t)) && time(entry.t) <= clock + 5 * 60000);
    const latency = finite(node.latency_ms) ? node.latency_ms : null;
    const measured = node.status === 'alive' || node.status === 'dead' || history.length > 0 || latency !== null;
    const deductions = [];
    const deduct = (code, points, reason) => deductions.push({ code, points, reason });
    if (!measured) return { score: null, grade: 'unknown', label: labels.unknown,
      reasons: ['暂无有效测活数据，请测活后再评估'], deductions, samples: 0 };

    if (node.status === 'dead') deduct('unavailable', 55, '最近一次测活失败（−55）');
    else if (node.status !== 'alive') deduct('status', 10, '当前可用状态尚未确认（−10）');

    if (latency === null) deduct('latency_missing', 15, '缺少有效 TCP 延迟（−15）');
    else if (latency > 3000) deduct('latency', 35, 'TCP 延迟超过 3000 ms（−35）');
    else if (latency > 1000) deduct('latency', 25, 'TCP 延迟超过 1000 ms（−25）');
    else if (latency > 500) deduct('latency', 15, 'TCP 延迟超过 500 ms（−15）');
    else if (latency > 200) deduct('latency', 5, 'TCP 延迟超过 200 ms（−5）');

    if (history.length < 3) deduct('samples', 10, `有效历史仅 ${history.length} 次，稳定性证据不足（−10）`);
    if (history.length) {
      const failures = history.filter(entry => entry.ok === 0).length;
      const points = Math.round(30 * failures / history.length);
      if (points) deduct('stability', points, `最近 ${history.length} 次测活有 ${failures} 次失败（−${points}）`);
    }
    const streak = finite(node.fail_streak) ? Math.floor(node.fail_streak) : 0;
    if (streak > 0) {
      const points = Math.min(20, streak * 5);
      deduct('fail_streak', points, `连续失败 ${streak} 次（−${points}）`);
    }

    const checked = time(node.last_check);
    const latest = (node.status === 'alive' || node.status === 'dead') && Number.isFinite(checked) ? checked :
      history.reduce((value, entry) => Math.max(value, time(entry.t)), -Infinity);
    if (!Number.isFinite(latest) || latest > clock + 5 * 60000) deduct('freshness_missing', 10, '缺少可信测活时间（−10）');
    else {
      const age = Math.max(0, clock - latest);
      if (age > 7 * 24 * HOUR) deduct('freshness', 25, '测活数据已超过 7 天（−25）');
      else if (age > 72 * HOUR) deduct('freshness', 15, '测活数据已超过 3 天（−15）');
      else if (age > 24 * HOUR) deduct('freshness', 5, '测活数据已超过 24 小时（−5）');
    }
    const score = Math.max(0, 100 - deductions.reduce((total, item) => total + item.points, 0));
    const grade = score >= 90 ? 'excellent' : score >= 75 ? 'good' : score >= 50 ? 'fair' : 'poor';
    return { score, grade, label: labels[grade], reasons: deductions.length ? deductions.map(item => item.reason) : ['近期 TCP 测活表现良好，无扣分项'],
      deductions, samples: history.length };
  }

  globalThis.SubHubNodeQuality = Object.freeze({ scoreNodeQuality });
})();
