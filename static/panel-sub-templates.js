'use strict';

(() => {
  const templates = Object.freeze([
    { id: 'clash', format: 'clash', title: ['Clash / Mihomo 分组配置', 'Clash / Mihomo grouped configuration'], detail: ['适用于 Clash / Mihomo；使用现有来源、导入批次和自定义分组，具体结果需核对导出预览。', 'For Clash / Mihomo, using existing source, import-batch and custom groups. Check the existing export preview for actual results.'] },
    { id: 'singbox', format: 'singbox', title: ['sing-box 可转换配置', 'sing-box convertible configuration'], detail: ['适用于 sing-box；只保留现有导出器可转换的节点，格式支持不代表所有协议都能转换。', 'For sing-box. Only nodes supported by the existing converter are retained; format support does not guarantee every protocol converts.'] },
    { id: 'base64', format: 'base64', title: ['通用节点订阅列表', 'General node subscription list'], detail: ['适用于支持 Base64 节点订阅的客户端，如 v2rayN、Shadowrocket；不包含客户端分组。', 'For clients supporting Base64 node subscriptions, such as v2rayN and Shadowrocket. Client groups are not included.'] },
  ]);
  let dependencies = {}, root = null, owner = null, revision = 0, selected = '', message = '';
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const allowed = () => dependencies.authorized?.() === true;
  const current = (captured, version) => allowed() && owner === captured && captured === dependencies.epoch?.() && version === revision;
  const create = (tag, value) => { const element = document.createElement(tag); if (value !== undefined) element.textContent = value; return element; };
  function clear() {
    revision++; owner = null; selected = message = '';
    if (root) { root.replaceChildren(); root.hidden = true; }
  }
  function preview(id) {
    if (!allowed() || owner !== dependencies.epoch?.() || !templates.some(item => item.id === id)) return false;
    selected = id; message = ''; render('confirm'); return true;
  }
  function choose() {
    const item = templates.find(candidate => candidate.id === selected);
    if (!item || !allowed() || owner !== dependencies.epoch?.()) return false;
    const captured = owner, version = revision;
    try {
      if (typeof dependencies.onChoose !== 'function' || dependencies.onChoose({ format: item.format }) === false) throw new Error('unavailable');
      if (!current(captured, version)) return false;
      message = text('已打开现有订阅导出入口。请核对范围、预览和客户端格式，再手动下载。', 'Opened the existing subscription export. Check scope, preview and client format before downloading manually.');
      render(); return true;
    } catch {
      if (!current(captured, version)) return false;
      message = text('无法打开导出入口。请检查登录权限后重试；也可从订阅页选择格式。', 'Cannot open the export. Check sign-in permissions and retry, or choose the format on the subscriptions page.');
      render('confirm'); return false;
    }
  }
  function render(preferred) {
    if (!root) return;
    if (!allowed() || owner !== dependencies.epoch?.()) { clear(); return; }
    const focusKey = preferred || document.activeElement?.dataset?.templateAction;
    const captured = owner, version = ++revision;
    let focusTarget;
    root.replaceChildren(); root.hidden = false;
    root.appendChild(create('h2', text('订阅使用场景模板', 'Subscription scenario templates')));
    root.appendChild(create('p', text('模板仅帮助选择现有导出格式，不创建节点、不覆盖云端配置，也不会生成或下载配置。', 'Templates help choose an existing export format. They do not create nodes, overwrite cloud configuration, or generate or download files.')));
    const controls = create('div'); controls.className = 'sub-template-choices'; controls.setAttribute('role', 'group'); controls.setAttribute('aria-label', text('选择使用场景', 'Choose a scenario'));
    const action = (parent, label, key, handler) => {
      const button = create('button', label); button.type = 'button'; button.className = 'btn btn-ghost'; button.dataset.templateAction = key;
      button.addEventListener('click', () => { if (current(captured, version)) handler(); });
      if (key === focusKey) focusTarget = button;
      parent.appendChild(button); return button;
    };
    for (const item of templates) action(controls, text(...item.title), item.id, () => preview(item.id)).setAttribute('aria-pressed', String(selected === item.id));
    root.appendChild(controls);
    const item = templates.find(candidate => candidate.id === selected);
    if (item) {
      const details = create('section'); details.className = 'sub-template-preview'; details.setAttribute('aria-label', text('模板预览', 'Template preview'));
      details.appendChild(create('h3', text(...item.title))); details.appendChild(create('p', text(...item.detail)));
      details.appendChild(create('p', text('范围：沿用订阅页现有整库导出，不是节点列表的选中范围。禁用、协议支持和导出规则可能影响实际结果，请检查预览。', 'Scope: the existing full-inventory subscription export, not the node-list selection. Disabled nodes, protocol support and export rules may affect results. Check the preview.')));
      const checklist = create('ul');
      for (const pair of [['核对客户端与版本兼容性。', 'Check client and version compatibility.'], ['配置和订阅链接可能含连接凭证，请勿公开分享。', 'Configuration and subscription links may contain credentials. Do not share them publicly.'], ['确认导出范围和节点转换结果后再下载。', 'Check export scope and converted nodes before downloading.']]) checklist.appendChild(create('li', text(...pair)));
      details.appendChild(checklist);
      action(details, text('使用此格式，前往订阅页', 'Use this format on subscriptions page'), 'confirm', choose); root.appendChild(details);
    } else root.appendChild(create('p', text('选择场景后查看范围与隐私提示，再明确前往导出。', 'Choose a scenario to review scope and privacy guidance before opening the export.')));
    const status = create('p', message); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); root.appendChild(status);
    focusTarget?.focus?.({ preventScroll: true });
  }
  function update() {
    if (!allowed()) { clear(); return; }
    if (owner !== dependencies.epoch?.()) { clear(); owner = dependencies.epoch?.(); }
    render();
  }
  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section'); root.className = 'panel-sub-templates'; parent.appendChild(root); update(); return root;
  }
  globalThis.SubHubPanelSubTemplates = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, preview, choose });
})();
