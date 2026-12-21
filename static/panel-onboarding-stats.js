'use strict';

(() => {
  const TREND_LIMIT = 24;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const TREND_EVENT_LABELS = Object.freeze({
    start: '进入引导',
    ready: '库存状态转为已就绪',
    nav: '面板导航点击',
    action_refresh: '建议动作：重新读取数据',
    action_resetFilters: '建议动作：清除筛选',
    action_wizard: '建议动作：选择导入或导出向导',
  });

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const svgEl = tag => document.createElementNS(SVG_NS, tag);

  function mount(details, callbacks = {}) {
    if (!details || details.dataset.statsMounted || typeof callbacks.getStats !== 'function') return null;
    details.dataset.statsMounted = 'true';
    let pendingClear = false;
    const summary = el('p', 'onboarding-stats-summary');
    summary.setAttribute('tabindex', '-1');
    const rows = el('ul', 'onboarding-stats-list');
    rows.setAttribute('aria-label', '本次会话引导统计');
    const status = el('p', 'onboarding-stats-status');
    status.id = 'panel-onboarding-stats-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const trendFigure = el('figure', 'onboarding-stats-trend');
    const trendCaption = el('figcaption', 'onboarding-stats-trend-caption', '引导库存就绪比例趋势');
    trendCaption.id = 'panel-onboarding-trend-caption';
    const trendSummary = el('p', 'onboarding-stats-trend-summary');
    trendSummary.id = 'panel-onboarding-trend-summary';
    const trendPlot = svgEl('svg');
    trendPlot.dataset.onboardingStatsTrendPlot = 'true';
    trendPlot.setAttribute('viewBox', '0 0 224 68');
    trendPlot.setAttribute('role', 'img');
    trendPlot.setAttribute('aria-labelledby', trendCaption.id);
    trendPlot.setAttribute('aria-describedby', trendSummary.id);
    const trendPoints = el('ol', 'onboarding-stats-trend-points');
    trendPoints.dataset.onboardingStatsTrendPoints = 'true';
    trendPoints.setAttribute('aria-label', '当前登录会话引导事件趋势数据');
    trendFigure.append(trendCaption, trendSummary, trendPlot, trendPoints);
    const clear = el('button', 'btn btn-ghost btn-sm', '清除本次统计');
    clear.type = 'button';
    const exportJson = el('button', 'btn btn-ghost btn-sm', '导出统计 JSON');
    exportJson.type = 'button';
    exportJson.dataset.onboardingStatsExport = 'json';
    const exportCsv = el('button', 'btn btn-ghost btn-sm', '导出统计 CSV');
    exportCsv.type = 'button';
    exportCsv.dataset.onboardingStatsExport = 'csv';
    for (const button of [clear, exportJson, exportCsv]) button.setAttribute('aria-describedby', status.id || '');
    details.append(summary, rows, status, clear, exportJson, exportCsv, trendFigure);
    clear.addEventListener('click', () => {
      if (typeof callbacks.authorized === 'function' && !callbacks.authorized()) return;
      if (!pendingClear) {
        pendingClear = true;
        update(callbacks.getStats());
        clear.focus?.();
        return;
      }
      pendingClear = false;
      callbacks.clearStats?.();
      update(callbacks.getStats());
      (clear.disabled ? summary : clear).focus?.();
    });
    details.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || !pendingClear) return;
      event.preventDefault();
      event.stopPropagation();
      pendingClear = false;
      update(callbacks.getStats());
      clear.focus?.();
    });

    exportJson.addEventListener('click', () => exportStats('json'));
    exportCsv.addEventListener('click', () => exportStats('csv'));

    function safeCount(value) {
      return Number.isSafeInteger(value) && value >= 0 ? value : 0;
    }

    function snapshotStats(value = {}) {
      const recommendations = value?.recommendations || {};
      return {
        guideStarts: safeCount(value?.guideStarts),
        completions: safeCount(value?.completions),
        navigationClicks: safeCount(value?.navigationClicks),
        recommendations: {
          refresh: safeCount(recommendations.refresh),
          resetFilters: safeCount(recommendations.resetFilters),
          wizard: safeCount(recommendations.wizard),
        },
      };
    }

    function snapshotTrend(value = {}) {
      if (!Array.isArray(value?.trend)) return [];
      const points = [];
      for (const point of value.trend.slice(-TREND_LIMIT)) {
        if (!Array.isArray(point) || point.length !== 3) continue;
        const [event, guideStarts, completions] = point;
        if (!Object.hasOwn(TREND_EVENT_LABELS, event)) continue;
        points.push({
          sequence: points.length + 1,
          event,
          guideStarts: safeCount(guideStarts),
          completions: safeCount(completions),
        });
      }
      return points;
    }

    function renderTrend(value = {}) {
      const points = snapshotTrend(value);
      const drawable = points.some(point => point.guideStarts > 0);
      if (!drawable) {
        trendPlot.replaceChildren();
        trendPlot.parentNode?.removeChild(trendPlot);
      }
      trendPoints.replaceChildren(...points.map(point => {
        const item = el('li', 'onboarding-stats-trend-point');
        item.dataset.onboardingStatsTrendPoint = String(point.sequence);
        const label = TREND_EVENT_LABELS[point.event];
        const completionRate = point.guideStarts
          ? Math.round(point.completions / point.guideStarts * 100) : null;
        item.textContent = `第 ${point.sequence} 个事件：${label} · 引导进入 ${point.guideStarts} · 库存转为已就绪 ${point.completions} · 就绪比例 ${completionRate === null ? '暂无' : `${completionRate}%`}`;
        return item;
      }));

      if (!points.length) {
        trendSummary.textContent = '本次会话暂无可绘制事件；引导进入、库存状态转变、导航或建议动作点击后，趋势会按发生顺序更新。';
        trendPlot.setAttribute('aria-label', '本次会话暂无引导事件趋势数据');
        return;
      }

      const latest = points.at(-1);
      const latestRate = latest.guideStarts ? Math.round(latest.completions / latest.guideStarts * 100) : null;
      const latestRateLabel = latestRate === null ? '暂无' : `${latestRate}%`;
      trendSummary.textContent = `最近 ${points.length} 个有界事件点（最多 ${TREND_LIMIT} 个，按发生顺序；横轴为窗口内事件序号，纵轴为引导进入后库存转为已就绪的比例）。当前 ${latest.completions}/${latest.guideStarts} 次（${latestRateLabel}）；这不代表测活、导出或订阅同步完成。`;
      trendPlot.setAttribute('aria-label', `最近 ${points.length} 个引导事件的库存就绪比例趋势，纵轴 0 至 100 百分比；当前 ${latest.completions}/${latest.guideStarts} 次引导期间库存从未就绪转为已就绪。趋势不代表测活、导出或订阅同步完成。`);
      if (!drawable) return;

      const axis = svgEl('path');
      axis.setAttribute('d', 'M 16 8 H 216 M 16 56 H 216 M 16 8 V 56');
      axis.setAttribute('fill', 'none');
      axis.setAttribute('stroke', 'currentColor');
      axis.setAttribute('stroke-dasharray', '3 4');
      axis.setAttribute('opacity', '0.45');
      const highLabel = svgEl('text');
      highLabel.setAttribute('x', '0');
      highLabel.setAttribute('y', '11');
      highLabel.textContent = '100%';
      const lowLabel = svgEl('text');
      lowLabel.setAttribute('x', '3');
      lowLabel.setAttribute('y', '64');
      lowLabel.textContent = '0%';

      const coordinates = points.map((point, index) => {
        const rate = point.guideStarts ? point.completions / point.guideStarts : null;
        const x = points.length === 1 ? 116 : 16 + index * 200 / (points.length - 1);
        const y = rate === null ? null : 56 - rate * 48;
        return { x, y };
      });
      let connected = false;
      const line = svgEl('path');
      line.setAttribute('d', coordinates.map(({ x, y }) => {
        if (y === null) {
          connected = false;
          return '';
        }
        const command = connected ? 'L' : 'M';
        connected = true;
        return `${command} ${x.toFixed(1)} ${y.toFixed(1)}`;
      }).filter(Boolean).join(' '));
      line.setAttribute('fill', 'none');
      line.setAttribute('stroke', 'currentColor');
      line.setAttribute('stroke-width', '2');
      line.setAttribute('vector-effect', 'non-scaling-stroke');
      const markers = coordinates.filter(({ y }) => y !== null).map(({ x, y }) => {
        const marker = svgEl('circle');
        marker.setAttribute('cx', x.toFixed(1));
        marker.setAttribute('cy', y.toFixed(1));
        marker.setAttribute('r', '3');
        marker.setAttribute('fill', 'currentColor');
        return marker;
      });
      trendPlot.replaceChildren(axis, highLabel, lowLabel, line, ...markers);
      if (!trendPlot.parentNode) trendFigure.insertBefore(trendPlot, trendPoints);
    }

    function hasStats(value) {
      return Boolean(value.guideStarts || value.completions || value.navigationClicks ||
        value.recommendations.refresh || value.recommendations.resetFilters || value.recommendations.wizard);
    }

    function exportStats(format) {
      if (typeof callbacks.authorized === 'function' && !callbacks.authorized()) return;
      const stats = snapshotStats(callbacks.getStats());
      if (!hasStats(stats)) {
        status.textContent = '本次会话没有统计数据；没有创建下载文件。';
        return;
      }
      const exportedAt = new Date().toISOString();
      const report = {
        schema: 'subhub.panel-onboarding-session-stats.v1',
        version: 1,
        exported_at_utc: exportedAt,
        scope: '当前页面内存中的登录会话汇总；不含身份信息',
        stats,
      };
      const csvCell = value => `"${String(value).replaceAll('"', '""')}"`;
      const rowsForCsv = [
        ['metric', 'value'],
        ['guide_starts', stats.guideStarts],
        ['completions', stats.completions],
        ['navigation_clicks', stats.navigationClicks],
        ['recommendation_refresh', stats.recommendations.refresh],
        ['recommendation_reset_filters', stats.recommendations.resetFilters],
        ['recommendation_wizard', stats.recommendations.wizard],
      ];
      const content = format === 'json' ? JSON.stringify(report, null, 2)
        : rowsForCsv.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
      let url;
      let anchor;
      try {
        if (!window.Blob || typeof window.URL?.createObjectURL !== 'function' ||
            typeof window.URL.revokeObjectURL !== 'function') throw new Error();
        anchor = el('a');
        if (!('download' in anchor)) throw new Error();
        url = window.URL.createObjectURL(new window.Blob([content], {
          type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
        }));
        if (!url) throw new Error();
        anchor.href = url;
        anchor.download = `subhub-onboarding-session-stats-${exportedAt.slice(0, 10)}.${format}`;
        anchor.hidden = true;
        details.appendChild(anchor);
        anchor.click();
        status.textContent = `已发起 ${format.toUpperCase()} 下载；仅包含本次会话汇总，不含用户标识或个人信息，也未上传。`;
      } catch {
        status.textContent = '统计下载不可用；本次会话数据仍只保留在当前页面内存。';
      } finally {
        anchor?.remove?.();
        if (url) window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);
      }
    }

    function update(stats = {}) {
      const { guideStarts, completions, navigationClicks, recommendations } = snapshotStats(stats);
      const percent = guideStarts ? Math.round(completions / guideStarts * 100) : null;
      summary.textContent = `本次登录会话 · 完成 ${completions}/${guideStarts} 次进入引导${percent === null ? '' : ` · ${percent}%`}`;
      rows.replaceChildren(
        el('li', 'onboarding-stat-row', `进入引导 ${guideStarts} 次 · 已从未就绪转为库存就绪 ${completions} 次`),
        el('li', 'onboarding-stat-row', `建议动作点击：刷新 ${recommendations.refresh || 0} · 清除筛选 ${recommendations.resetFilters || 0} · 导入向导 ${recommendations.wizard || 0}`),
        el('li', 'onboarding-stat-row', `主动跳转 ${navigationClicks} 次 · 只统计本页会话内行为`),
      );
      clear.disabled = !guideStarts && !completions && !navigationClicks && !Object.values(recommendations).some(count => count > 0);
      exportJson.disabled = exportCsv.disabled = !hasStats(snapshotStats(stats)) ||
        (typeof callbacks.authorized === 'function' && !callbacks.authorized());
      clear.textContent = pendingClear ? '再次确认清除统计' : '清除本次统计';
      status.textContent = pendingClear
        ? '再次确认清除本次页面会话统计；按 Escape 可取消。'
        : '统计仅保存在当前页面内存。完成只表示引导期间的库存状态从未就绪变为已就绪，不代表测活、导出或订阅同步已完成；不上传、不保存个人信息。';
      renderTrend(stats);
    }

    function cancelClear() {
      pendingClear = false;
      update(callbacks.getStats());
    }

    update(callbacks.getStats());
    return { update, cancelClear };
  }

  window.SubHubPanelOnboardingStats = Object.freeze({ mount });
})();
