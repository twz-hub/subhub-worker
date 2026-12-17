import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/auth-recovery.js', import.meta.url), 'utf8');

function fixture() {
  const elements = new Map();
  const observers = [];
  function makeElement(tagName = 'div', id = '', className = '') {
    const element = {
      tagName: tagName.toUpperCase(), id, className, hidden: false, disabled: false, textContent: '',
      attributes: {}, handlers: {}, children: [], parentElement: null,
      setAttribute(name, value) { this.attributes[name] = String(value); },
      getAttribute(name) { return this.attributes[name] ?? null; },
      removeAttribute(name) { delete this.attributes[name]; },
      addEventListener(name, handler) { this.handlers[name] = handler; },
      closest(selector) {
        for (let current = this; current; current = current.parentElement) {
          if (selector === '.auth-form' && current.className === 'auth-form') return current;
          if (selector === '.auth-panel' && current.className === 'auth-panel') return current;
        }
        return null;
      },
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      insertBefore(child, reference) {
        child.parentElement = this;
        const index = this.children.indexOf(reference);
        this.children.splice(index < 0 ? this.children.length : index, 0, child);
        return child;
      },
      get nextSibling() {
        const siblings = this.parentElement?.children || [];
        return siblings[siblings.indexOf(this) + 1] || null;
      },
    };
    Object.defineProperty(element, 'id', {
      get() { return this._id || ''; },
      set(value) { this._id = String(value); if (this._id) elements.set(this._id, this); },
    });
    if (id) elements.set(id, element);
    element._id = id;
    return element;
  }
  const document = {
    getElementById(id) { return elements.get(id) || null; },
    createElement(tagName) { return makeElement(tagName); },
  };
  class MutationObserver {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(target, options) { this.target = target; this.options = options; }
    flush() { this.callback([]); }
  }

  const mask = makeElement('div', 'authMask');
  const dialog = mask.appendChild(makeElement('section', '', 'auth-panel'));
  const form = dialog.appendChild(makeElement('div', '', 'auth-form'));
  const title = form.appendChild(makeElement('h2', 'authTitle'));
  const subtitle = form.appendChild(makeElement('p', 'authSub'));
  const modes = form.appendChild(makeElement('div', 'authModes'));
  const login = modes.appendChild(makeElement('button', 'authModeLogin'));
  const register = modes.appendChild(makeElement('button', 'authModeRegister'));
  const setup = form.appendChild(makeElement('div', 'authSetupRow'));
  setup.hidden = true;
  const confirm = form.appendChild(makeElement('div', 'authConfirmRow'));
  confirm.hidden = true;
  for (const id of ['authUsername', 'authPassword', 'authConfirmPassword', 'authGo', 'authErr', 'authCapsLock', 'authNotice']) {
    makeElement(id === 'authGo' ? 'button' : 'input', id);
  }
  elements.get('authErr').hidden = true;
  elements.get('authCapsLock').hidden = true;
  elements.get('authNotice').hidden = true;
  title.textContent = '欢迎回来';
  subtitle.id = 'authSub';
  login.setAttribute('aria-pressed', 'true');
  register.setAttribute('aria-pressed', 'false');

  const context = { document, MutationObserver };
  runInNewContext(source, context);
  return { ...context, observers, elements, mask, dialog, form, title, subtitle, login, register, setup, confirm,
    guide: () => elements.get('authFlowGuide') };
}

test('authentication onboarding follows setup, login and registration paths with accessible private-safe guidance', () => {
  const view = fixture();
  runInNewContext(source, view);
  view.SubHubAuthOnboarding.sync();
  assert.match(view.guide().textContent, /使用已创建的账号登录/);
  assert.match(view.guide().textContent, /首次部署需要先由站点所有者初始化管理员/);
  assert.equal(view.guide().getAttribute('role'), 'status');
  assert.equal(view.guide().getAttribute('aria-live'), 'polite');
  assert.equal(view.dialog.getAttribute('aria-describedby'), 'authSub authFlowGuide');
  assert.equal(view.form.children.indexOf(view.guide()), view.form.children.indexOf(view.subtitle) + 1);

  view.register.setAttribute('aria-pressed', 'true');
  view.title.textContent = '创建账号';
  view.subtitle.textContent = '创建普通用户账号，订阅权限需管理员审核';
  view.confirm.hidden = false;
  view.observers[0].flush();
  assert.match(view.guide().textContent, /注册会创建普通用户账号/);
  assert.match(view.guide().textContent, /管理员审核/);
  assert.match(view.guide().textContent, /12 至 256 位/);

  view.setup.hidden = false;
  view.title.textContent = '创建管理员';
  view.subtitle.textContent = '输入初始化令牌，设置管理员账号与密码';
  view.observers[0].flush();
  assert.match(view.guide().textContent, /首次初始化会创建管理员/);
  assert.match(view.guide().textContent, /不要向他人发送令牌或密码/);
  assert.doesNotMatch(view.guide().textContent, /private-token|secret-password/);

  view.setup.hidden = true;
  view.register.setAttribute('aria-pressed', 'false');
  view.title.textContent = '欢迎回来';
  view.observers[0].flush();
  assert.match(view.guide().textContent, /使用已创建的账号登录/);
  assert.equal(view.form.children.filter(child => child.id === 'authFlowGuide').length, 1);
});

test('auth UX requests the onboarding guide only when the authentication dialog activates', () => {
  const authUx = readFileSync(new URL('../static/auth-ux.js', import.meta.url), 'utf8');
  const recovery = readFileSync(new URL('../static/auth-recovery.js', import.meta.url), 'utf8');
  assert.match(authUx, /function activate\(\)[\s\S]*?loadAsset\('authRecovery'\)/);
  assert.doesNotMatch(authUx, /syncOnboardingGuide|MutationObserver/);
  const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /<script[^>]+src="\/auth-recovery\.js"/);
  assert.match(recovery, /SubHubAuthOnboarding = Object\.freeze/);
});
