'use strict';

(() => {
  const namespace = 'http://www.w3.org/2000/svg';
  const owners = new WeakMap();
  const sourceLabels = { text: '粘贴导入', manual: '手动添加', url: '链接导入', subscription: '订阅来源', restore: '备份恢复', sample: '示例', demo: '示例' };
  const skipped = new Set(['udp_unsupported', 'platform_restricted', 'dns']);
  const text = value => typeof value === 'string' ? value : '';
  const stamp = value => {
    if (typeof value !== 'string' || value.length > 64) return NaN;
    const normalized = value.trim().replace(' ', 'T');
    return Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(normalized) ? normalized : normalized + '+08:00');
  };
  const samples = history => (Array.isArray(history) ? history : []).slice(-14).filter(item => item &&
    (item.ok === 0 || item.ok === 1) && !skipped.has(item.reason) && Number.isFinite(stamp(item.t)) && stamp(item.t) <= Date.now() + 300000);
  const latency = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  const element = (documentRef, tag, className, value) => {
    const result = documentRef.createElement(tag);
    if (className) result.className = className;
    if (value !== undefined) result.textContent = String(value);
    return result;
  };

  function buildHistorySvg(history) {
    const points = samples(history);
    const svg = document.createElementNS(namespace, 'svg');
    svg.setAttribute('viewBox', '0 0 560 160');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', '最近最多 14 条 TCP 测活：绿色为存活延迟，红色为失败；失败点不代表延迟为零');
    const title = document.createElementNS(namespace, 'title');
    title.textContent = points.length ? '近期 TCP 健康曲线（非代理网速）' : '暂无有效测活历史';
    svg.appendChild(title);
    const maximum = Math.max(1, ...points.filter(item => item.ok === 1).map(item => latency(item.ms) || 0));
    let previous = false;
    const segments = [];
    for (const [index, item] of points.entries()) {
      const horizontal = points.length === 1 ? 280 : 20 + index * 520 / (points.length - 1);
      const delay = latency(item.ms);
      const vertical = item.ok === 1 && delay !== null ? 120 - delay / maximum * 100 : 140;
      if (item.ok === 1 && delay !== null) {
        segments.push((previous ? 'L' : 'M') + horizontal.toFixed(1) + ' ' + vertical.toFixed(1));
        previous = true;
      } else previous = false;
      const circle = document.createElementNS(namespace, 'circle');
      circle.setAttribute('cx', String(horizontal)); circle.setAttribute('cy', String(vertical));
      circle.setAttribute('r', '5'); circle.setAttribute('class', item.ok === 1 ? 'detail-history-alive' : 'detail-history-dead');
      const label = document.createElementNS(namespace, 'title');
      label.textContent = item.t + ' · ' + (item.ok === 1 ? '存活 ' + (delay === null ? '延迟未提供' : delay + ' ms') : '失败');
      circle.appendChild(label); svg.appendChild(circle);
    }
    const path = document.createElementNS(namespace, 'path');
    path.setAttribute('d', segments.join(' ')); path.setAttribute('class', 'detail-history-line');
    svg.appendChild(path);
    return svg;
  }

  function clear(container) {
    if (!container) return;
    owners.delete(container);
    container.replaceChildren();
  }

  function render(container, node, options = {}) {
    if (!container || !node || typeof node !== 'object') return null;
    clear(container);
    const documentRef = container.ownerDocument || document;
    const owner = { nodeId: node.id };
    owners.set(container, owner);
    const authorized = () => typeof options.authorized === 'function' ? options.authorized() === true : options.authorized === true;
    const current = () => owners.get(container) === owner && (typeof options.current !== 'function' || options.current(owner.nodeId) === true);
    const section = element(documentRef, 'section', 'node-detail-content');
    section.setAttribute('role', 'region');
    section.setAttribute('aria-label', '节点详情内容');
    const business = value => globalThis.SubHubI18n?.business(value) ?? value;
    const heading = element(documentRef, 'h3', '', business('节点概况'));
    heading.id = 'nodeDetailHeading';
    section.setAttribute('aria-labelledby', heading.id);
    const metadata = element(documentRef, 'dl', 'detail-metadata');
    const origin = typeof node.source === 'string' && node.source.startsWith('sub:') ? '订阅来源'
      : typeof node.source === 'string' && /^batch:\d{4}-\d{2}-\d{2}T[\d:.]+Z:[a-f0-9]{16}$/.test(node.source) ? '粘贴导入'
        : Object.hasOwn(sourceLabels, node.source) ? sourceLabels[node.source] : '来源未提供或已脱敏';
    const safeGroup = text(node.group).slice(0, 128).replace(/https?:\/\/\S+/gi, '[来源地址已隐藏]');
    for (const [name, value] of [['协议', text(node.type) || '未知'], ['地址', text(node.server) + ':' + String(node.port ?? '—')], ['来源类型', origin], ['自定义分组', safeGroup || '未设置']]) {
      metadata.append(element(documentRef, 'dt', '', business(name)), element(documentRef, 'dd', '', value));
    }
    section.append(heading, metadata);
    const rawQuality = globalThis.SubHubNodeQuality?.scoreNodeQuality(node);
    const quality = globalThis.SubHubI18n?.translateQuality(rawQuality) || rawQuality;
    if (quality) section.appendChild(element(documentRef, 'p', 'detail-quality', '质量：' + (quality.score ?? '待评估') + ' · ' + quality.label + '。' + quality.reasons.join('；')));
    const history = samples(node.history);
    section.appendChild(element(documentRef, 'h3', '', business('近期 TCP 健康记录')));
    section.appendChild(element(documentRef, 'p', 'detail-history-note', history.length ? '最近 ' + history.length + ' 条有效记录，' + history.filter(item => item.ok === 1).length + ' 次存活；跳过项不计失败，不代表长期可用率或代理网速。' : '暂无有效测活历史，运行测活后可查看曲线。'));
    if (history.length) {
      section.appendChild(buildHistorySvg(history));
      const list = element(documentRef, 'ol', 'detail-history-list');
      for (const item of history) {
        const delay = latency(item.ms);
        const outcome = item.ok === 1 ? '存活 · ' + (delay === null ? '延迟未提供' : delay + ' ms') : '失败';
        list.appendChild(element(documentRef, 'li', '', item.t + ' · ' + outcome));
      }
      const details = element(documentRef, 'details', 'detail-history-details');
      details.setAttribute('aria-label', '可键盘展开的近期测活记录');
      details.append(element(documentRef, 'summary', '', '查看每次测活的时间与延迟'), list); section.appendChild(details);
    }
    const actions = element(documentRef, 'div', 'detail-quick-actions');
    actions.setAttribute('role', 'group');
    actions.setAttribute('aria-label', '节点快捷操作');
    const feedback = element(documentRef, 'p', 'detail-quick-feedback', '');
    feedback.setAttribute('role', 'status');
    feedback.setAttribute('aria-live', 'polite');
    feedback.setAttribute('aria-atomic', 'true');
    const writeClipboard = value => {
      const write = options.copyText || (typeof navigator !== 'undefined' ? navigator.clipboard?.writeText?.bind(navigator.clipboard) : null);
      if (!write) throw new Error('clipboard_unavailable');
      return write(value);
    };
    const addCopyAction = (label, getValue, success, disabled = false) => {
      const button = element(documentRef, 'button', 'btn btn-ghost', label);
      button.type = 'button';
      button.disabled = disabled;
      button.addEventListener('click', async () => {
        if (button.disabled || !current()) return;
        const value = getValue();
        if (!value) { feedback.textContent = '内容不可用。'; return; }
        const transferFocus = documentRef.activeElement === button;
        button.disabled = true;
        try {
          if (await writeClipboard(value) === false) throw new Error('clipboard_unavailable');
          if (current()) feedback.textContent = success;
        } catch {
          if (current()) feedback.textContent = '复制未完成，请检查浏览器剪贴板权限。';
        } finally {
          if (current()) {
            button.disabled = false;
            const active = documentRef.activeElement;
            if (transferFocus && (!active || active === documentRef.body || active === documentRef.documentElement || active?.isConnected === false) &&
                documentRef.visibilityState !== 'hidden' && button.isConnected !== false && !button.closest?.('[hidden], [inert]') &&
                button.getClientRects?.().length !== 0) button.focus?.({ preventScroll: true });
          }
        }
      });
      actions.appendChild(button);
    };
    addCopyAction('复制服务器地址', () => text(node.server) + (node.port == null ? '' : ':' + String(node.port)), '服务器地址已复制。');
    addCopyAction('复制节点名称', () => text(node.name), '节点名称已复制。');
    addCopyAction('复制健康摘要', () => {
      const alive = history.filter(item => item.ok === 1).length;
      const delays = history.filter(item => item.ok === 1 && latency(item.ms) !== null).map(item => latency(item.ms));
      const average = delays.length ? Math.round(delays.reduce((sum, value) => sum + value, 0) / delays.length) : null;
      return `TCP 测活：${alive}/${history.length} 次存活${average === null ? '' : `，平均延迟 ${average} ms`}`;
    }, '健康摘要已复制。', !history.length);
    actions.appendChild(feedback);
    if (authorized()) {
      const link = typeof options.linkResult === 'string' ? options.linkResult : text(options.linkResult?.link);
      const exports = element(documentRef, 'section', 'detail-export-preview');
      exports.appendChild(element(documentRef, 'h3', '', business('单节点导出预览')));
      const feedback = element(documentRef, 'p', 'detail-export-feedback', link ? '分享链接包含连接凭证，请勿泄露。' : '此节点当前没有可用分享链接；可使用订阅导出。');
      feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
      if (link) {
        const details = element(documentRef, 'details', 'detail-link-preview');
        const summary = element(documentRef, 'summary', '', '显示或隐藏分享链接');
        const pre = element(documentRef, 'pre', '', link); pre.tabIndex = 0; pre.setAttribute('aria-label', '包含凭证的分享链接');
        const copy = element(documentRef, 'button', 'btn btn-ghost', '复制分享链接'); copy.type = 'button';
        copy.addEventListener('click', async () => {
          if (!current() || !authorized()) return;
          const transferFocus = documentRef.activeElement === copy;
          let copied = false;
          copy.disabled = true;
          try {
            if (await writeClipboard(link) === false) throw new Error('clipboard_unavailable');
            copied = true;
            if (current() && authorized()) feedback.textContent = '分享链接已复制；包含连接凭证，请勿粘贴到不可信位置。';
          } catch {
            if (current() && authorized()) feedback.textContent = '复制未完成。请展开链接手动复制，或检查浏览器剪贴板权限。';
          } finally {
            if (current() && authorized()) {
              copy.disabled = false;
              const active = documentRef.activeElement;
              if (transferFocus && (active === documentRef.body || active === documentRef.documentElement || active?.isConnected === false)) {
                (copied ? copy : details.open ? pre : summary).focus?.({ preventScroll: true });
              }
            }
          }
        });
        details.append(summary, pre, copy); exports.appendChild(details);
      }
      const raw = element(documentRef, 'details', 'detail-raw-preview');
      let serialized;
      try { serialized = JSON.stringify(node.detail ?? {}, null, 2); } catch { serialized = '结构无法序列化，请刷新节点详情重试。'; }
      raw.append(element(documentRef, 'summary', '', '查看原始连接参数（可能含凭证）'), element(documentRef, 'pre', '', serialized));
      exports.append(raw, feedback); section.appendChild(exports);
    }
    section.appendChild(actions);
    container.appendChild(section);
    return section;
  }

  window.SubHubNodeDetail = Object.freeze({ render, clear, buildHistorySvg });
})();
