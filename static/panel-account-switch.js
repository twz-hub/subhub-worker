'use strict';

(() => {
  let dependencies = {}, root = null, trigger = null, panel = null, name = null, status = null;
  let confirm = null, cancel = null, owner = null, generation = 0, busy = false;
  const allowed = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const current = () => allowed() && owner === epoch();
  const create = (tag, value, className) => {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = String(value);
    if (className) node.className = className;
    return node;
  };

  function clear() {
    generation++;
    busy = false;
    root?.remove();
    root = trigger = panel = name = status = confirm = cancel = null;
    owner = null;
  }

  function dismiss() {
    if (!panel || !trigger) return;
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (status) status.textContent = '';
    owner = null;
    if (trigger.isConnected !== false) trigger.focus();
  }

  function open() {
    if (!allowed() || !panel || busy) return;
    owner = epoch();
    const account = dependencies.getAccount?.() || {};
    const username = typeof account.username === 'string' ? account.username.trim().slice(0, 128) : '';
    name.textContent = username || '当前登录账号';
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    status.textContent = '';
    confirm.focus();
  }

  async function switchAccount() {
    if (busy || !current()) return;
    const requestOwner = owner, request = ++generation;
    if (requestOwner === null) return;
    const isCurrent = () => request === generation && requestOwner === epoch() && allowed();
    busy = true;
    confirm.disabled = true;
    cancel.disabled = true;
    status.textContent = '正在退出当前账号…';
    try {
      if (typeof dependencies.onSwitch !== 'function') throw new Error('switch_unavailable');
      const result = await dependencies.onSwitch();
      if (!isCurrent()) return;
      if (result === false) throw new Error('switch_failed');
      status.textContent = '已请求退出当前账号。请在登录页手动输入另一个账号；此处不保存账号或密码。';
    } catch {
      if (isCurrent()) status.textContent = '退出未完成。请使用页面原有的退出入口重试；不会保存账号或密码。';
    } finally {
      if (isCurrent()) {
        busy = false;
        confirm.disabled = false;
        cancel.disabled = false;
      }
    }
  }

  function mount(parent) {
    clear();
    if (!parent || !allowed()) return null;
    root = create('div', undefined, 'panel-account-switch');
    const mounted = root, mountedEpoch = epoch();
    const guard = callback => () => { if (mounted === root && mountedEpoch === epoch() && allowed()) return callback(); };
    trigger = create('button', '切换账号');
    trigger.type = 'button';
    trigger.className = 'btn btn-ghost btn-sm';
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', 'panelAccountSwitchPanel');
    trigger.addEventListener('click', guard(open));
    panel = create('section');
    panel.id = 'panelAccountSwitchPanel';
    panel.hidden = true;
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-labelledby', 'panelAccountSwitchTitle');
    const heading = create('h2', '切换登录账号');
    heading.id = 'panelAccountSwitchTitle';
    const note = create('p', '当前面板一次只使用一个活动账号。继续后会退出当前账号并返回现有登录流程，再手动输入另一个账号。这里不提供已保存账号列表、并行会话或密码记忆。');
    const account = create('p', '当前账号：');
    name = create('strong', '');
    account.appendChild(name);
    const actions = create('div', undefined, 'panel-account-switch-actions');
    confirm = create('button', '退出并切换');
    confirm.type = 'button';
    confirm.className = 'btn btn-primary';
    confirm.addEventListener('click', guard(switchAccount));
    cancel = create('button', '取消');
    cancel.type = 'button';
    cancel.className = 'btn btn-ghost';
    cancel.addEventListener('click', guard(dismiss));
    actions.append(confirm, cancel);
    status = create('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    panel.append(heading, note, account, actions, status);
    root.append(trigger, panel);
    parent.appendChild(root);
    return root;
  }

  globalThis.SubHubPanelAccountSwitch = Object.freeze({
    bind(value) { dependencies = value || {}; },
    mount,
    clear,
  });
})();
