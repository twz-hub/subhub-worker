'use strict';

(() => {
  const text = (zh, en) => globalThis.SubHubI18n?.getLang?.() === 'en' ? en : zh;
  const MAX = 100;
  let dependencies = {}, root = null, body = null, button = null, status = null, owner = null, generation = 0;
  const allowed = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const create = (tag, text, cls) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = String(text); if (cls) node.className = cls; return node; };
  const nodes = () => {
    const all = dependencies.getNodes?.(), selected = dependencies.getSelected?.();
    const ids = selected && typeof selected[Symbol.iterator] === 'function' ? new Set(selected) : new Set();
    return (Array.isArray(all) ? all.slice(0, 5000) : []).filter(node => node && typeof node.id === 'string' && ids.has(node.id));
  };
  function update() {
    if (!root || !body) return [];
    if (!allowed()) { clear(); return []; }
    const list = nodes(), render = ++generation; owner = epoch(); body.replaceChildren(); root.hidden = false;
    body.appendChild(create('p', text('批量测速仅触发已有 TCP 测活流程，不测带宽，也不代表用户侧代理速度。', 'Batch testing uses the existing TCP health check. It does not measure bandwidth or client-side proxy speed.'), 'panel-batch-speed-note'));
    body.appendChild(create('p', text('当前选择：' + list.length + ' 个已加载节点（最多展示 100 个）。开始操作交给原有批量流程，以该流程确认的完整选择范围为准。', 'Selected: ' + list.length + ' loaded nodes (showing up to 100). The existing batch flow confirms the complete selection before starting.'), 'panel-batch-speed-summary'));
    if (!list.length) body.appendChild(create('p', text('请先在节点列表选择节点。', 'Select nodes in the node list first.')));
    const table = create('ul', undefined, 'panel-batch-speed-list');
    for (const node of list.slice(0, MAX)) {
      const latency = Number.isFinite(node.latency_ms) && node.latency_ms >= 0 ? node.latency_ms + ' ms' : '—';
      const state = typeof node.status === 'string' ? node.status : 'unknown';
      table.appendChild(create('li', (typeof node.name === 'string' ? node.name.slice(0, 120) : text('未命名节点', 'Unnamed node')) + ' · ' + state + ' · TCP ' + latency));
    }
    body.appendChild(table);
    button.disabled = !list.length || typeof dependencies.start !== 'function';
    button.onclick = () => {
      if (!allowed() || owner !== epoch() || render !== generation || button.disabled) return;
      status.textContent = dependencies.start() === false
        ? text('批量测活暂不可用，请稍后重试。', 'Batch health checks are unavailable. Please try again later.')
        : text('已尝试触发原有批量测活流程；请查看节点状态确认，若未启动请稍后重试。',
          'Requested the existing batch health-check flow. Confirm task status; retry if it did not start.');
    };
    return list;
  }
  function clear() { generation++; owner = null; if (root) root.hidden = true; body?.replaceChildren(); if (button) button.disabled = true; }
  function mount(parent) {
    if (!parent) return null; clear(); root?.remove(); root = create('section', undefined, 'panel-batch-speed'); root.setAttribute('aria-labelledby', 'panelBatchSpeedTitle');
    const heading = create('h2', text('批量测速预览', 'Batch test preview')); heading.id = 'panelBatchSpeedTitle'; root.appendChild(heading); const controls = create('div', undefined, 'panel-batch-speed-controls'); button = create('button', text('开始批量测活', 'Start batch health check'), 'btn btn-ghost'); button.type = 'button'; controls.appendChild(button); status = create('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); body = create('div'); root.append(controls, status, body); parent.appendChild(root); update(); return root;
  }
  globalThis.SubHubPanelBatchSpeed = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, selected: nodes });
})();
