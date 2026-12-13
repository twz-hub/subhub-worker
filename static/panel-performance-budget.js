'use strict';

(() => {
  let dependencies = {}, root = null, owner = null, revision = 0, snapshot = null, failed = false;
  const allowed = () => dependencies.authorized?.() === true;
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const create = (tag, value) => { const element = document.createElement(tag); if (value !== undefined) element.textContent = String(value); return element; };
  const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
  function moduleCounts() {
    try {
      const value = globalThis.SubHubPanelDeferredAssets?.snapshot?.();
      const keys = ['registered', 'loaded', 'loading', 'failed'];
      if (!value || !keys.every(key => Number.isSafeInteger(value[key]) && value[key] >= 0 && value[key] <= 1000) ||
        value.loaded + value.loading + value.failed > value.registered) return null;
      return Object.fromEntries(keys.map(key => [key, value[key]]));
    } catch { return null; }
  }
  function clear() {
    revision++; owner = null; snapshot = null; failed = false;
    if (root) { root.replaceChildren(); root.hidden = true; }
  }
  function sample() {
    if (!allowed() || owner !== dependencies.epoch?.()) return false;
    try {
      if (typeof globalThis.performance?.getEntriesByType !== 'function') throw new Error('unavailable');
      const resources = performance.getEntriesByType('resource');
      const navigation = performance.getEntriesByType('navigation');
      if (!Array.isArray(resources) || !Array.isArray(navigation)) throw new Error('unavailable');
      let transfer = 0, encoded = 0, transferKnown = 0, encodedKnown = 0;
      const bounded = resources.slice(0, 500);
      for (const entry of bounded) {
        if (positive(entry?.transferSize) && Number.isSafeInteger(entry.transferSize) && Number.isSafeInteger(transfer + entry.transferSize)) { transfer += entry.transferSize; transferKnown++; }
        if (positive(entry?.encodedBodySize) && Number.isSafeInteger(entry.encodedBodySize) && Number.isSafeInteger(encoded + entry.encodedBodySize)) { encoded += entry.encodedBodySize; encodedKnown++; }
      }
      const timing = navigation[0];
      const nodes = dependencies.getNodes?.();
      snapshot = { at: new Date().toISOString(), entries: bounded.length, truncated: resources.length > 500,
        transfer: transferKnown ? transfer : null, encoded: encodedKnown ? encoded : null, transferKnown, encodedKnown,
        duration: positive(timing?.loadEventEnd) && positive(timing?.duration) ? timing.duration : null,
        rows: document.querySelectorAll?.('#nodeList .node-row')?.length ?? null,
        nodes: Array.isArray(nodes) ? Math.min(nodes.length, 5000) : null, modules: moduleCounts() };
      failed = false; render(); return true;
    } catch { snapshot = null; failed = true; render(); return false; }
  }
  function render() {
    if (!root) return;
    if (!allowed() || owner !== dependencies.epoch?.()) { clear(); return; }
    const focused = root.contains?.(document.activeElement);
    root.replaceChildren(); root.hidden = false;
    root.appendChild(create('h2', text('本地性能预算', 'Local performance budget')));
    root.appendChild(create('p', text('主动采样浏览器已保留的性能条目，不发请求、不上传。仅是当前页面观测，不是 D1、云端预算或服务端测速。', 'Samples timing entries already retained by this browser. No requests or uploads. These are page observations, not D1, cloud budgets or server benchmarks.')));
    const button = create('button', text('采样当前页面', 'Sample this page')); button.type = 'button'; button.className = 'btn btn-ghost';
    const captured = owner, version = ++revision;
    button.addEventListener('click', () => { if (allowed() && captured === dependencies.epoch?.() && version === revision) sample(); });
    root.appendChild(button);
    const status = create('p', failed ? text('浏览器未提供性能数据。可检查浏览器支持后重试；不会自动测速。', 'Timing data is unavailable. Check browser support and retry; no automatic benchmark runs.') : snapshot ? text('采样时间 UTC：', 'Sampled at UTC: ') + snapshot.at : text('尚未采样；点击后读取当前已有数据。', 'Not sampled. Click to read existing data.'));
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); root.appendChild(status);
    if (snapshot) {
      const list = create('dl');
      const unknown = text('未知 / 未提供', 'Unknown / unavailable');
      for (const [label, value] of [
        [text('资源条目（最多 500 条）', 'Resource entries (up to 500)'), snapshot.entries + (snapshot.truncated ? text(' · 已截断', ' · Truncated') : '')],
        [text('有值的传输字节合计', 'Reported transfer bytes'), snapshot.transfer === null ? unknown : snapshot.transfer + ' B (' + snapshot.transferKnown + ' / ' + snapshot.entries + ')'],
        [text('有值的编码正文合计', 'Reported encoded body bytes'), snapshot.encoded === null ? unknown : snapshot.encoded + ' B (' + snapshot.encodedKnown + ' / ' + snapshot.entries + ')'],
        [text('页面加载完成耗时', 'Completed page load duration'), snapshot.duration === null ? unknown : Math.round(snapshot.duration) + ' ms'],
        [text('当前列表 DOM 行 / 已加载节点', 'Current list DOM rows / loaded nodes'), (snapshot.rows ?? unknown) + ' / ' + (snapshot.nodes ?? unknown)],
        [text('当前分页行预算', 'Current page row budget'), snapshot.rows === null ? unknown : snapshot.rows <= 100 ? text('≤100 行', '≤100 rows') : text('超过 100 行，请检查分页或回退模式', 'Over 100 rows; check pagination or fallback mode')],
        [text('按需模块：已注册 / 已加载 / 加载中 / 失败', 'Optional modules: registered / loaded / loading / failed'), snapshot.modules ? ['registered', 'loaded', 'loading', 'failed'].map(key => snapshot.modules[key]).join(' / ') : unknown],
      ]) { list.appendChild(create('dt', label)); list.appendChild(create('dd', value)); }
      root.appendChild(list);
    }
    root.appendChild(create('p', text('字节为 0 可能来自缓存、权限限制或未提供，不能据此断言零开销；合计仅覆盖有值条目，不含导航正文，资源条目可能已被浏览器丢弃。字节不是 gzip 文件预算，加载耗时不是交互响应或首屏绘制。筛选和分页不代表完整库存。', 'Zero bytes may mean cache, restricted reporting or missing data, not zero cost. Totals cover reported entries only and exclude navigation bodies; browsers may have discarded entries. Bytes are not the gzip file budget, and load duration is not interaction latency or first paint. Filtered pages do not represent the full inventory.')));
    if (focused) button.focus?.({ preventScroll: true });
  }
  function update() {
    if (!allowed()) { clear(); return; }
    if (owner !== dependencies.epoch?.()) { clear(); owner = dependencies.epoch?.(); }
    render();
  }
  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section'); root.className = 'panel-performance-budget'; parent.appendChild(root); update(); return root;
  }
  window.SubHubPanelPerformanceBudget = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, sample });
})();
