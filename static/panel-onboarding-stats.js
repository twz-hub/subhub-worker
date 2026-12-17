'use strict';

(() => {
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function mount(details, callbacks = {}) {
    if (!details || details.dataset.statsMounted || typeof callbacks.getStats !== 'function') return null;
    details.dataset.statsMounted = 'true';
    let pendingClear = false;
    const summary = el('p', 'onboarding-stats-summary');
    const rows = el('ul', 'onboarding-stats-list');
    rows.setAttribute('aria-label', '本次会话引导统计');
    const status = el('p', 'onboarding-stats-status');
    status.id = 'panel-onboarding-stats-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const clear = el('button', 'btn btn-ghost btn-sm', '清除本次统计');
    clear.type = 'button';
    const exportJson = el('button', 'btn btn-ghost btn-sm', '导出统计 JSON');
    exportJson.type = 'button';
    exportJson.dataset.onboardingStatsExport = 'json';
    const exportCsv = el('button', 'btn btn-ghost btn-sm', '导出统计 CSV');
    exportCsv.type = 'button';
    exportCsv.dataset.onboardingStatsExport = 'csv';
    for (const button of [clear, exportJson, exportCsv]) button.setAttribute('aria-describedby', status.id || '');
    details.append(summary, rows, status, clear, exportJson, exportCsv);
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
      clear.focus?.();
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
