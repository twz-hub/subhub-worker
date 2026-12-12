'use strict';

(() => {
  const pages = Object.freeze({ dashboard: ['总览', 'Overview'], nodes: ['节点工作区', 'Node workspace'], import: ['导入', 'Import'], sub: ['订阅', 'Subscriptions'], settings: ['设置', 'Settings'], 'my-subscription': ['我的订阅', 'My subscription'] });
  let dependencies = {}, root = null, button = null, status = null, owner = null, revision = 0;
  const allowed = () => dependencies.authorized?.() === true;
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (chinese, translated) => english() ? translated : chinese;
  const page = () => Object.hasOwn(pages, dependencies.getPage?.()) ? dependencies.getPage() : null;
  const visible = element => !!element && element.isConnected !== false && !element.hidden && !element.closest?.('[hidden], [inert]');
  const create = (tag, className) => { const element = document.createElement(tag); element.className = className; return element; };

  function clear() {
    revision++; owner = null; button = status = null;
    if (root) { root.replaceChildren(); root.hidden = true; }
  }

  function jump() {
    if (!allowed() || owner !== dependencies.epoch?.() || !page()) return false;
    const dialog = Array.from(document.querySelectorAll?.('[role="dialog"], dialog[open]') || []).find(visible);
    if (dialog) return false;
    const section = document.getElementById('page-' + page());
    if (!visible(section)) return false;
    const heading = section.querySelector?.('h1, h2');
    const target = visible(heading) ? heading : section;
    target.setAttribute('tabindex', '-1');
    target.focus?.();
    return true;
  }

  function update() {
    if (!root) return false;
    if (!allowed()) { clear(); return false; }
    if (owner !== dependencies.epoch?.() || !button) {
      clear(); owner = dependencies.epoch?.();
      const captured = owner, version = revision;
      button = create('button', 'panel-accessibility-skip'); button.type = 'button';
      button.addEventListener('click', () => {
        if (version === revision && captured === dependencies.epoch?.()) jump();
      });
      status = create('p', 'panel-accessibility-context');
      status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
      root.append(button, status);
    }
    const currentPage = page();
    root.hidden = !currentPage;
    root.setAttribute('aria-label', text('页面辅助导航', 'Page accessibility navigation'));
    button.textContent = text('跳过导航，前往当前页面内容', 'Skip navigation to current page content');
    button.setAttribute('aria-controls', currentPage ? 'page-' + currentPage : '');
    const message = currentPage ? text('当前页面：', 'Current page: ') + pages[currentPage][english() ? 1 : 0] : '';
    if (status.textContent !== message) status.textContent = message;
    return !!currentPage;
  }

  function mount(parent = document.body) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('nav', 'panel-accessibility');
    parent.prepend(root); update(); return root;
  }

  window.SubHubPanelAccessibility = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, jump });
})();
