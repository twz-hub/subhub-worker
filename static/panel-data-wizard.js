'use strict';

(() => {
  const choices = Object.freeze({
    paste: { title: '导入节点正文', description: '粘贴订阅正文或节点分享链接，再预览确认。不会自动抓取订阅 URL。', page: 'import', action: 'paste', button: '打开粘贴导入' },
    file: { title: '从本地文件导入', description: '选择已有配置文件；文件读取与解析仍由现有导入页面完成。', page: 'import', action: 'file', button: '打开文件导入' },
    export: { title: '导出客户端配置', description: '前往订阅页选择客户端格式并使用现有导出流程。', page: 'sub', action: 'export', button: '打开订阅导出' },
    preferences: { title: '迁移本地偏好', description: '导入主题、密度、语言与减少动态效果偏好。版本 2 兼容原版本 1；不包含账号、节点、凭证或云端设置。', page: 'settings', action: 'preferences', button: '打开偏好迁移' },
    backup: { title: '备份与恢复', description: '前往现有备份说明与管理入口；本向导不会创建、下载或恢复备份。', page: 'settings', action: 'backup', button: '打开备份管理' },
  });
  let dependencies = {}, root = null, choicesNode = null, status = null, details = null;
  let selected = '', step = 0, ownerEpoch = null, revision = 0;

  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const create = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  function clear() {
    revision++;
    selected = '';
    step = 0;
    ownerEpoch = null;
    choicesNode?.replaceChildren();
    details?.replaceChildren();
    if (status) status.textContent = '';
    if (root) root.hidden = !authorized();
  }

  function current(captured = ownerEpoch) {
    return authorized() && captured !== null && captured === epoch() && captured === ownerEpoch;
  }

  function choose(key) {
    if (!current() || !Object.hasOwn(choices, key)) return false;
    selected = key;
    revision++;
    renderChoices();
    status.textContent = '已选择「' + choices[key].title + '」。请继续查看下一步。';
    return true;
  }

  function renderChoices() {
    const capturedEpoch = ownerEpoch, capturedRevision = revision;
    choicesNode.replaceChildren();
    choicesNode.setAttribute('aria-current', 'step');
    details.setAttribute('aria-current', 'false');
    for (const [key, item] of Object.entries(choices)) {
      const button = create('button', undefined, 'btn btn-ghost data-wizard-choice');
      button.type = 'button';
      button.textContent = item.title;
      button.setAttribute('data-wizard-choice', key);
      button.setAttribute('aria-pressed', String(selected === key));
      button.addEventListener('click', () => {
        if (!current(capturedEpoch) || capturedRevision !== revision) return;
        choose(key);
        choicesNode.querySelector?.('[aria-pressed="true"]')?.focus?.();
      });
      choicesNode.appendChild(button);
    }
    details.replaceChildren();
    const next = create('button', '下一步', 'btn btn-primary');
    next.type = 'button'; next.disabled = !selected;
    next.addEventListener('click', () => {
      if (current(capturedEpoch) && capturedRevision === revision) showConfirmation();
    });
    choicesNode.appendChild(next);
  }

  function showConfirmation() {
    if (!current() || !Object.hasOwn(choices, selected)) return false;
    step = 1;
    const item = choices[selected], capturedEpoch = ownerEpoch, capturedRevision = revision;
    details.replaceChildren();
    choicesNode.setAttribute('aria-current', 'false');
    details.setAttribute('aria-current', 'step');
    const title = create('h3', item.title);
    const description = create('p', item.description);
    const back = create('button', '返回选择', 'btn btn-ghost');
    back.type = 'button';
    back.addEventListener('click', () => {
      if (!current(capturedEpoch) || capturedRevision !== revision) return;
      step = 0; renderChoices(); status.textContent = '返回选择；尚未离开向导。';
      choicesNode.querySelector?.('[aria-pressed="true"]')?.focus?.();
    });
    const confirm = create('button', item.button, 'btn btn-primary');
    confirm.type = 'button';
    confirm.addEventListener('click', () => {
      if (!current(capturedEpoch) || capturedRevision !== revision || step !== 1) return;
      let result;
      try {
        result = typeof dependencies.onTarget === 'function'
          ? dependencies.onTarget(item.action) : dependencies.goto?.(item.page);
      } catch {
        if (current(capturedEpoch)) status.textContent = '无法打开该入口；请检查权限后重试。';
        return;
      }
      if (result === false || !current(capturedEpoch)) {
        status.textContent = '无法打开该入口；请检查权限后重试。';
        return;
      }
      status.textContent = '已打开现有「' + item.title + '」页面；实际导入、导出或备份需在该页单独确认。';
      step = 0; selected = ''; revision++; renderChoices();
    });
    details.append(title, description, back, confirm);
    status.textContent = '第 2 步，共 2 步。确认后只会跳转到现有功能，不会在此读取或传输数据。';
    confirm.focus?.();
    return true;
  }

  function mount(parent) {
    if (!parent || typeof parent.appendChild !== 'function') return null;
    clear(); root?.remove();
    ownerEpoch = epoch();
    root = create('section', undefined, 'panel-data-wizard');
    root.setAttribute('aria-labelledby', 'panelDataWizardTitle');
    const title = create('h2', '数据导入与导出向导'); title.id = 'panelDataWizardTitle';
    const note = create('p', '选择要完成的任务。向导只提供现有面板入口，不读取、解析、上传或保存数据。');
    status = create('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
    choicesNode = create('div', undefined, 'panel-data-wizard-choices');
    choicesNode.setAttribute('role', 'group'); choicesNode.setAttribute('aria-label', '选择数据任务');
    details = create('div', undefined, 'panel-data-wizard-confirmation');
    root.append(title, note, status, choicesNode, details); parent.appendChild(root);
    root.hidden = !authorized();
    renderChoices();
    return root;
  }

  function update() {
    if (!authorized()) { clear(); return false; }
    if (ownerEpoch !== epoch()) {
      clear(); ownerEpoch = epoch();
      if (choicesNode && details) renderChoices();
    }
    if (root) root.hidden = false;
    return true;
  }

  window.SubHubPanelDataWizard = Object.freeze({
    bind(value) { clear(); dependencies = value || {}; ownerEpoch = epoch(); },
    mount, update, clear, choose, showConfirmation,
    getState: () => ({ selected, step, revision }),
    choices: Object.freeze(Object.keys(choices)),
  });
})();
