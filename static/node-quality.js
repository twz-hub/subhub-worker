'use strict';

(() => {
  const HOUR = 3600000;
  const labels = { excellent: '优秀', good: '良好', fair: '一般', poor: '较差', unknown: '待评估' };
  const filterReasons = Object.freeze(['unavailable', 'status', 'latency_missing', 'latency', 'samples', 'stability',
    'fail_streak', 'freshness_missing', 'freshness', 'unrated', 'no-deductions', 'error']);
  const filterReasonSet = new Set(['', ...filterReasons]);
  const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const time = value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 64) return NaN;
    const text = value.trim().replace(' ', 'T');
    return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : text + '+08:00');
  };
  const skipped = new Set(['udp_unsupported', 'platform_restricted', 'dns']);
  const explanationText = {
    grades: { excellent: ['优秀', 'Excellent'], good: ['良好', 'Good'], fair: ['一般', 'Fair'], poor: ['较差', 'Poor'], unknown: ['待评估', 'Unrated'] },
    reasons: {
      unavailable: ['最近一次测活未成功', 'The most recent probe was unsuccessful'],
      status: ['当前可用状态尚未确认', 'Current availability is unconfirmed'],
      latency_missing: ['缺少有效 TCP 延迟证据', 'Valid TCP latency evidence is missing'],
      latency: ['TCP 延迟超过评分阈值', 'TCP latency exceeded a scoring threshold'],
      samples: ['有效历史样本不足 3 次，稳定性证据有限', 'Fewer than three valid history samples; stability evidence is limited'],
      stability: ['近期有效历史中存在测活失败', 'Recent valid history includes failed probes'],
      fail_streak: ['记录了连续测活失败', 'A consecutive probe-failure streak is recorded'],
      freshness_missing: ['缺少可信测活时间', 'A trustworthy probe timestamp is missing'],
      freshness: ['测活证据已超过新鲜度阈值', 'Probe evidence exceeded a freshness threshold'],
    },
    details: {
      unavailable: ['最新一次测活没有成功；该分数反映节点侧 TCP 探测，不代表客户端代理连接。', 'The latest probe did not succeed. This is node-side TCP evidence, not a client proxy connection test.'],
      status: ['当前状态未知或未确认；缺失状态按证据不足处理。', 'Current status is unknown or unconfirmed; missing status is treated as limited evidence.'],
      latency_missing: ['没有有效 TCP 延迟样本，不能把缺失值当作零延迟。', 'No valid TCP latency sample is available; a missing value is not zero latency.'],
      latency: ['根据当前 TCP 延迟与固定评分阈值扣分；不使用 Clash 延迟。', 'Deducted using current TCP latency and fixed scoring thresholds; Clash latency is excluded.'],
      samples: ['最多检查历史队列末尾 14 条记录；DNS、UDP 与平台跳过记录不计入有效样本，实际样本可能更少。', 'Inspects at most the final 14 history entries; DNS, UDP and platform-skipped entries are excluded, so the valid sample count may be lower.'],
      stability: ['失败比例来自上述有效 TCP 历史样本，不代表长期 SLA。', 'Failure ratio uses the valid TCP history above and is not a long-term SLA.'],
      fail_streak: ['连续失败次数使用节点现有字段；不额外测活。', 'Consecutive failures use the existing node field; no probe is started.'],
      freshness_missing: ['没有可用测活时间，不用入库时间推断新鲜度。', 'No usable probe time exists; insertion time is not used as a freshness proxy.'],
      freshness: ['新鲜度只依据可验证的测活时间。', 'Freshness uses only a verifiable probe timestamp.'],
    },
    nextSteps: {
      unavailable: ['确认节点仍应保留后，再手动复测。', 'Confirm the node should remain, then retest it manually.'],
      status: ['手动测活以确认当前可用状态。', 'Probe manually to confirm current availability.'],
      latency_missing: ['手动测活以获取有效 TCP 延迟证据。', 'Probe manually to obtain valid TCP latency evidence.'],
      latency: ['检查网络路径并手动复测；延迟不代表带宽。', 'Check the network path and retest manually; latency is not throughput.'],
      samples: ['如需稳定性证据，可在不同时段手动测活。', 'For stability evidence, probe manually at different times.'],
      stability: ['检查近期失败时段与网络路径，再手动复测。', 'Review recent failure times and network path, then retest manually.'],
      fail_streak: ['核对连续失败是否仍存在，再手动复测确认。', 'Check whether consecutive failures persist, then retest manually.'],
      freshness_missing: ['手动测活以产生带可信时间的最新证据。', 'Probe manually to produce current evidence with a trustworthy timestamp.'],
      freshness: ['手动测活以更新过期的测活证据。', 'Probe manually to refresh stale probe evidence.'],
    },
    coverage: { limited: ['有限', 'Limited'], developing: ['初步', 'Developing'], broader: ['较广', 'Broader'], unknown: ['未知', 'Unknown'] },
  };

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

  function explainQuality(result, language = 'zh-CN') {
    const english = language === 'en' || language === 'en-US';
    const choose = pair => pair[english ? 1 : 0];
    const grades = Object.keys(explanationText.grades);
    const grade = result && grades.includes(result.grade) ? result.grade : 'unknown';
    const rated = typeof result?.score === 'number' && Number.isFinite(result.score) && result.score >= 0 && result.score <= 100;
    const rawDeductions = Array.isArray(result?.deductions) ? result.deductions : [];
    const deductions = rawDeductions.filter(item => item &&
      Object.hasOwn(explanationText.reasons, item.code) && Number.isSafeInteger(item.points) && item.points >= 0 && item.points <= 100);
    const thresholdDetail = item => {
      if (item.code === 'latency') {
        const thresholds = { 5: 200, 15: 500, 25: 1000, 35: 3000 };
        const threshold = thresholds[item.points];
        if (threshold) return choose([
          `此扣分档对应 TCP 延迟超过 ${threshold} ms；结果不包含精确实测值，也不使用 Clash 延迟。`,
          `TCP latency exceeded ${threshold} ms; not an exact measurement. Clash latency is excluded.`,
        ]);
      }
      if (item.code === 'freshness') {
        const threshold = { 5: ['24 小时', '24 hours'], 15: ['72 小时', '72 hours'], 25: ['7 天', '7 days'] }[item.points];
        if (threshold) return choose([
          `此扣分档对应可验证测活时间超过 ${threshold[0]}；不使用节点入库时间推断新鲜度。`,
          `Probe age exceeded ${threshold[1]}; node creation time is excluded.`,
        ]);
      }
      return choose(explanationText.details[item.code]);
    };
    const reasons = deductions.map(item => {
      const nextStep = choose(explanationText.nextSteps[item.code]);
      return { code: item.code, points: item.points,
        title: choose(explanationText.reasons[item.code]),
        detail: thresholdDetail(item) + choose([' 建议：' + nextStep, ' Next step: ' + nextStep]), nextStep };
    });
    const deductionPoints = deductions.reduce((total, item) => total + item.points, 0);
    const rawScore = 100 - deductionPoints;
    const expectedScore = Math.max(0, rawScore);
    const expectedGrade = result?.score >= 90 ? 'excellent' : result?.score >= 75 ? 'good' : result?.score >= 50 ? 'fair' : 'poor';
    const consistent = rated && rawDeductions.length === deductions.length && result.score === expectedScore && grade === expectedGrade;
    const calculationNote = !rated
      ? choose(['待评估不参与计算。', 'Unrated nodes are not calculated.'])
      : !consistent
        ? choose(['扣分明细与显示分数不一致，无法核实评分计算。', 'The deduction details do not match the displayed score; calculation could not be verified.'])
      : rawScore < 0
        ? choose([`100 − ${deductionPoints} = ${rawScore}，最低为 0，显示 0。`, `100 − ${deductionPoints} = ${rawScore}; floored at 0, displaying 0.`])
        : choose([`100 − ${deductionPoints} = ${result.score}。`, `100 − ${deductionPoints} = ${result.score}.`]);
    const samples = Number.isSafeInteger(result?.samples) && result.samples >= 0 && result.samples <= 14 ? result.samples : null;
    if (!rated) reasons.push({ code: 'unrated', points: null,
      title: choose(['暂无足够证据评分', 'Not enough evidence to score']),
      detail: choose(['没有可信测活记录时显示待评估，不将缺失数据当作零分。', 'Missing probe evidence is shown as unrated, not as a zero score.']),
      nextStep: choose(['手动测活后再查看评分；缺少证据不补零。', 'Probe manually before reviewing; missing evidence is not scored as zero.']) });
    else if (!consistent) reasons.push({ code: 'calculation', points: null,
      title: choose(['评分摘要无法核实', 'Score summary could not be verified']),
      detail: choose(['扣分明细或等级与显示分数不匹配；当前摘要可能过期或格式不完整。', 'Deductions or grade do not match the displayed score; the summary may be stale or incomplete.']),
      nextStep: choose(['刷新节点评分摘要后再查看。', 'Refresh the node score summary before reviewing it.']) });
    else if (!reasons.length) reasons.push({ code: 'no-deductions', points: 0,
      title: choose(['当前证据没有触发扣分', 'Current evidence triggered no deductions']),
      detail: choose(['这不代表代理带宽或用户侧连通性保证。', 'This does not guarantee proxy throughput or client-side connectivity.']),
        nextStep: choose(['无需为此评分操作；客户端体验请单独验证。', 'No action needed for this score; verify client experience separately.']) });
    reasons.sort((left, right) => (right.points ?? 0) - (left.points ?? 0));
    const coverage = samples === null ? 'unknown' : samples < 3 ? 'limited' : samples < 8 ? 'developing' : 'broader';
    return { score: rated ? result.score : null, grade, gradeLabel: choose(explanationText.grades[grade]),
      calculation: { startingScore: 100, deductionPoints, floorApplied: rated && rawScore < 0,
        displayedScore: rated ? result.score : null, consistent: rated ? consistent : null,
        note: calculationNote },
      assessed: rated, evidence: { type: choose(['近期 TCP 测活', 'Recent TCP probes']), samples,
        maximumSamples: 14, coverage, coverageLabel: choose(explanationText.coverage[coverage]),
        coverageNote: choose(['覆盖级别仅描述样本数量，不是统计置信度；窗口限于历史队列末尾最多 14 条记录。', 'Coverage describes sample count only, not statistical confidence; the window is limited to the final 14 history entries.']),
        skipped: choose(['DNS、UDP 与平台跳过记录不参与评分。', 'DNS, UDP and platform-skipped observations are excluded.']) },
      reasons };
  }

  function isFilterReason(value) { return typeof value === 'string' && filterReasonSet.has(value); }

  function filterReasonLabel(reason, language = 'zh-CN') {
    if (reason === 'unrated') return language === 'en' || language === 'en-US' ? 'Unrated (insufficient evidence)' : '待评估（证据不足）';
    if (reason === 'no-deductions') return language === 'en' || language === 'en-US' ? 'No deductions' : '无扣分项';
    if (reason === 'error') return language === 'en' || language === 'en-US' ? 'Scoring unavailable' : '评分暂不可用';
    return explanationText.reasons[reason] ? (language === 'en' || language === 'en-US' ? explanationText.reasons[reason][1] : explanationText.reasons[reason][0]) : '';
  }

  function filterFailureDetail(language = 'zh-CN') {
    return language === 'en' || language === 'en-US'
      ? 'Scoring evidence could not be read. Refresh nodes to retry.'
      : '评分依据暂时无法读取；刷新节点后可重试。';
  }

  function safeScoreNodeQuality(node) {
    try { return scoreNodeQuality(node); }
    catch { return { score: null, grade: 'unknown', label: labels.unknown, reasons: [], deductions: [], error: true }; }
  }

  function presentQuality(result, language = 'zh-CN') {
    const english = language === 'en' || language === 'en-US';
    if (result?.error) return { label: filterReasonLabel('error', language), details: filterFailureDetail(language) };
    const explanation = explainQuality(result, language);
    return { label: explanation.gradeLabel,
      details: explanation.reasons.map(reason => reason.title + (!reason.points ? '' : (english ? ' (−' + reason.points + ')' : '（−' + reason.points + '）')) +
        (english ? ': ' : '：') + reason.detail).join(english ? '; ' : '；') + ' · ' + (explanation.calculation?.note || '') + ' ' +
        (explanation.evidence.samples === null ? (english ? 'Samples unknown' : '样本未知') : explanation.evidence.samples + ' / ' + explanation.evidence.maximumSamples +
          (english ? ' valid TCP samples' : ' 个有效TCP样本')) + ' · ' + explanation.evidence.skipped };
  }

  function matchesFilterReason(result, reason) {
    if (!isFilterReason(reason)) return false;
    if (!reason) return true;
    if (reason === 'error') return result?.error === true;
    if (!result || result.error === true) return false;
    if (reason === 'unrated') return result.score === null;
    if (reason === 'no-deductions') return typeof result.score === 'number' && Array.isArray(result.deductions) && result.deductions.length === 0;
    return Array.isArray(result.deductions) && result.deductions.some(item => item && item.code === reason);
  }

  globalThis.SubHubNodeQuality = Object.freeze({ scoreNodeQuality, explainQuality, filterReasons, isFilterReason, matchesFilterReason,
    filterReasonLabel, filterFailureDetail, safeScoreNodeQuality, presentQuality });
})();
