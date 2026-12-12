'use strict';

(() => {
  let dependencies = {}, root = null, owner = null, revision = 0, plan = null, busy = false, message = '', resumeFocus = null;
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const allowed = () => dependencies.authorized?.() === true;
  const validId = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
  const create = (tag, value) => { const element = document.createElement(tag); if (value !== undefined) element.textContent = String(value); return element; };
  function selectedNodes() {
    const nodes = dependencies.getNodes?.(), selected = dependencies.getSelected?.();
    if (!Array.isArray(nodes) || !selected || typeof selected.has !== 'function') return [];
    const seen = new Set();
    return nodes.slice(0, 5000).filter(node => {
      if (!node || !validId(node.id) || !selected.has(node.id) || seen.has(node.id)) return false;
      seen.add(node.id); return true;
    });
  }
  const signature = nodes => nodes.map(node => node.id).sort().join('\n');
  function clear() {
    revision++; owner = null; plan = null; busy = false; message = ''; resumeFocus = null;
    if (root) { root.replaceChildren(); root.hidden = true; }
  }
  const current = (epoch, version) => allowed() && owner === epoch && dependencies.epoch?.() === epoch && revision === version;
  function preview(format = 'csv') {
    if (!allowed() || owner !== dependencies.epoch?.() || busy || format !== 'csv') return false;
    const nodes = selectedNodes();
    if (!nodes.length) return false;
    revision++;
    plan = { format, ids: nodes.map(node => node.id), signature: signature(nodes), names: nodes.slice(0, 10).map(node => typeof node.name === 'string' ? node.name.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 120) || text('未命名节点', 'Unnamed node') : text('未命名节点', 'Unnamed node')) };
    message = ''; render(); return true;
  }
  async function confirm() {
    if (!plan || busy || !allowed() || owner !== dependencies.epoch?.()) return false;
    if (plan.signature !== signature(selectedNodes())) {
      plan = null; message = text('选择已变化，请重新预览。', 'Selection changed. Preview again.'); render(); return false;
    }
    const captured = owner, version = revision, capturedPlan = plan;
    busy = true; message = text('正在生成本地清单…', 'Generating the local inventory…'); render();
    try {
      if (typeof dependencies.onExport !== 'function') throw new Error('unavailable');
      const result = await dependencies.onExport({ format: capturedPlan.format, ids: capturedPlan.ids.slice() });
      if (!current(captured, version)) return false;
      if (result === false) throw new Error('failed');
      plan = null; message = text('已交给浏览器下载；请检查下载列表。', 'Handed to the browser download. Check your downloads.'); return true;
    } catch {
      if (!current(captured, version)) return false;
      message = text('导出未完成。检查浏览器下载权限后重试，或返回重新预览。', 'Export did not finish. Check browser download permissions and retry, or preview again.'); return false;
    } finally {
      if (current(captured, version)) { busy = false; render(); }
    }
  }
  function render() {
    if (!root) return;
    if (!allowed() || owner !== dependencies.epoch?.()) { clear(); return; }
    const focusKey = document.activeElement?.dataset?.exportAction;
    if (focusKey) resumeFocus = focusKey;
    const focusTargets = new Map();
    root.hidden = false; root.replaceChildren();
    root.appendChild(create('h2', text('批量导出向导', 'Batch export guide')));
    root.appendChild(create('p', text('仅导出当前选中且已加载的节点，最多 5000 个。CSV 是清单，不是可导入客户端的订阅配置。', 'Exports selected, loaded nodes only, up to 5000. CSV is an inventory, not a client subscription configuration.')));
    root.appendChild(create('p', text('清单含名称、服务器、端口、协议、地区、状态及分组，可能属于敏感资产信息；不含连接密钥或订阅凭证。请妥善保管文件。', 'Inventory includes names, servers, ports, protocols, regions, status and groups, which may be sensitive asset information. Connection secrets and subscription credentials are excluded. Protect the file.')));
    const nodes = selectedNodes(), groups = new Map();
    for (const node of nodes) {
      const protocol = typeof node.type === 'string' && /^[a-z0-9_-]{1,24}$/i.test(node.type) ? node.type : text('未知', 'Unknown');
      groups.set(protocol, (groups.get(protocol) || 0) + 1);
    }
    root.appendChild(create('p', text('当前范围：', 'Current scope: ') + nodes.length));
    const list = create('ul');
    for (const [protocol, count] of [...groups].sort((first, second) => first[0].localeCompare(second[0]))) list.appendChild(create('li', protocol + ': ' + count));
    root.appendChild(list);
    const label = create('label', text('导出格式', 'Export format')), select = create('select');
    select.dataset.exportAction = 'format'; focusTargets.set('format', select);
    select.setAttribute('aria-label', text('导出格式', 'Export format')); select.disabled = busy;
    const option = create('option', text('CSV 节点清单（选中范围）', 'CSV node inventory (selection)')); option.value = 'csv'; select.appendChild(option); label.appendChild(select); root.appendChild(label);
    root.appendChild(create('p', text('Clash、sing-box、Base64 目前仅有整库导出契约，不支持按选中 ID 导出。需要客户端配置时，请使用订阅页并核对其范围。', 'Clash, sing-box and Base64 currently export the full inventory, with no selected-ID contract. Use the subscriptions page for client configurations and check its scope.')));
    const captured = owner, version = revision;
    const action = (key, labelText, handler, disabled = false) => {
      const button = create('button', labelText); button.type = 'button'; button.className = 'btn btn-ghost'; button.disabled = disabled || busy;
      button.dataset.exportAction = key; focusTargets.set(key, button);
      button.addEventListener('click', () => { if (current(captured, version) && !busy) handler(); }); root.appendChild(button); return button;
    };
    if (plan) {
      root.appendChild(create('p', text('已预览：CSV，', 'Previewed: CSV, ') + plan.ids.length + text(' 个节点。确认后仅生成本地文件。', ' nodes. Confirm to generate a local file.')));
      const preview = create('p', text('选中名称预览（最多 10 个，不含服务器地址）：', 'Selected names (up to 10; server addresses are hidden):'));
      const nameList = create('ul');
      plan.names.forEach(name => nameList.appendChild(create('li', name)));
      if (plan.ids.length > plan.names.length) nameList.appendChild(create('li', text('另有 ', 'And ') + (plan.ids.length - plan.names.length) + text(' 个节点未列出。', ' more nodes not shown.')));
      root.appendChild(preview); root.appendChild(nameList);
      action('confirm', text('确认导出 CSV', 'Confirm CSV export'), () => { void confirm(); });
      action('back', text('返回重新预览', 'Back to preview'), () => { plan = null; message = ''; revision++; render(); });
    } else action('preview', text('预览所选清单', 'Preview selected inventory'), () => preview(select.value), !nodes.length);
    const status = create('p', message || (!nodes.length ? text('请先在节点列表中选择节点。', 'Select nodes in the node list first.') : ''));
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); root.appendChild(status);
    root.setAttribute('aria-busy', String(busy));
    const restoreKey = focusKey || (document.activeElement === document.body || document.activeElement?.isConnected === false ? resumeFocus : null);
    const focusTarget = focusTargets.get(restoreKey) || (restoreKey ? focusTargets.get(plan ? 'confirm' : 'preview') : null);
    if (!busy) { resumeFocus = null; if (!focusTarget?.disabled) focusTarget?.focus?.({ preventScroll: true }); }
  }
  function update() {
    if (!allowed()) { clear(); return; }
    if (owner !== dependencies.epoch?.()) { clear(); owner = dependencies.epoch?.(); }
    if (busy) return;
    if (plan && plan.signature !== signature(selectedNodes())) { plan = null; message = text('选择已变化，请重新预览。', 'Selection changed. Preview again.'); }
    revision++; render();
  }
  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove?.(); root = create('section'); root.className = 'panel-batch-export'; parent.appendChild(root); update(); return root;
  }
  globalThis.SubHubPanelBatchExport = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, preview, confirm });
})();
