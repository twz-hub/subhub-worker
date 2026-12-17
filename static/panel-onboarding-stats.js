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
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const clear = el('button', 'btn btn-ghost btn-sm', '清除本次统计');
    clear.type = 'button';
    details.append(summary, rows, status, clear);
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

    function update(stats = {}) {
      const { guideStarts = 0, completions = 0, navigationClicks = 0, recommendations = {} } = stats;
      const percent = guideStarts ? Math.round(completions / guideStarts * 100) : null;
      summary.textContent = `本次登录会话 · 完成 ${completions}/${guideStarts} 次进入引导${percent === null ? '' : ` · ${percent}%`}`;
      rows.replaceChildren(
        el('li', 'onboarding-stat-row', `进入引导 ${guideStarts} 次 · 已从未就绪转为库存就绪 ${completions} 次`),
        el('li', 'onboarding-stat-row', `建议动作点击：刷新 ${recommendations.refresh || 0} · 清除筛选 ${recommendations.resetFilters || 0} · 导入向导 ${recommendations.wizard || 0}`),
        el('li', 'onboarding-stat-row', `主动跳转 ${navigationClicks} 次 · 只统计本页会话内行为`),
      );
      clear.disabled = !guideStarts && !completions && !navigationClicks && !Object.values(recommendations).some(count => count > 0);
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
