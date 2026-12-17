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
      attributes: {}, dataset: {}, handlers: {}, children: [], parentElement: null, value: '',
      setAttribute(name, value) { this.attributes[name] = String(value); },
      getAttribute(name) { return this.attributes[name] ?? null; },
      hasAttribute(name) { return Object.hasOwn(this.attributes, name); },
      removeAttribute(name) { delete this.attributes[name]; },
      addEventListener(name, handler) {
        if (!this.handlers[name]) this.handlers[name] = [];
        this.handlers[name].push(handler);
      },
      dispatch(name) { for (const handler of this.handlers[name] || []) handler({ currentTarget: this }); },
      focus() { this.focused = true; },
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
      append(...children) { for (const child of children) this.appendChild(child); },
      replaceChildren(...children) {
        this.children = [];
        for (const child of children) this.appendChild(child);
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
  for (const id of ['authSetupToken', 'authUsername', 'authPassword', 'authConfirmPassword', 'authGo', 'authErr', 'authCapsLock', 'authNotice']) {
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
  assert.equal(view.guide().tabIndex, -1, 'the restored guidance can receive programmatic keyboard focus');
  assert.equal(view.dialog.getAttribute('aria-describedby'), 'authSub authFlowGuide authFlowProgressSummary');
  assert.match(view.elements.get('authFlowProgressSummary').textContent, /登录进度 0\/2/);
  assert.match(view.elements.get('authFlowProgressSteps').children[0].textContent, /当前步骤/);
  assert.equal(view.form.children.indexOf(view.guide()), view.form.children.indexOf(view.subtitle) + 1);

  const username = view.elements.get('authUsername');
  username.value = 'private-login-name';
  username.dispatch('input');
  assert.match(view.elements.get('authFlowProgressSummary').textContent, /登录进度 1\/2/);
  const password = view.elements.get('authPassword');
  password.value = 'private-login-password';
  password.dispatch('input');
  assert.match(view.elements.get('authFlowProgressSummary').textContent, /登录进度 2\/2/);
  assert.match(view.elements.get('authFlowProgressSummary').textContent, /所有必填项已填写/);
  assert.doesNotMatch(view.form.children.map(child => child.textContent).join(' '), /private-login-name|private-login-password/);

  view.register.setAttribute('aria-pressed', 'true');
  view.title.textContent = '创建账号';
  view.subtitle.textContent = '创建普通用户账号，订阅权限需管理员审核';
  view.confirm.hidden = false;
  view.observers[0].flush();
  assert.match(view.guide().textContent, /注册会创建普通用户账号/);
  assert.match(view.guide().textContent, /管理员审核/);
  assert.match(view.guide().textContent, /12 至 256 位/);
  assert.match(view.elements.get('authFlowProgressSummary').textContent, /注册进度 2\/3/);
  view.elements.get('authConfirmPassword').value = 'private-registration-password';
  view.elements.get('authConfirmPassword').dispatch('input');
  assert.match(view.elements.get('authFlowProgressSummary').textContent, /注册进度 2\/3/);
  view.elements.get('authPassword').value = 'private-registration-password';
  view.elements.get('authPassword').dispatch('input');
  assert.match(view.elements.get('authFlowProgressSummary').textContent, /注册进度 3\/3/);
  assert.match(view.elements.get('authFlowProgressSteps').children[2].getAttribute('aria-current') || '', /^$/);

  view.elements.get('authUsername').value = '';
  view.elements.get('authPassword').value = '';
  view.elements.get('authConfirmPassword').value = '';
  view.setup.hidden = false;
  view.title.textContent = '创建管理员';
  view.subtitle.textContent = '输入初始化令牌，设置管理员账号与密码';
  view.observers[0].flush();
  assert.match(view.guide().textContent, /首次初始化会创建管理员/);
  assert.match(view.guide().textContent, /不要向他人发送令牌或密码/);
  assert.doesNotMatch(view.guide().textContent, /private-token|secret-password/);
  assert.match(view.elements.get('authFlowProgressSummary').textContent, /初始化进度 0\/3/);
  view.elements.get('authSetupToken').value = 'private-token';
  view.elements.get('authSetupToken').dispatch('input');
  assert.match(view.elements.get('authFlowProgressSummary').textContent, /初始化进度 1\/3/);
  assert.doesNotMatch(view.elements.get('authFlowProgressSummary').textContent, /private-token/);

  view.setup.hidden = true;
  view.register.setAttribute('aria-pressed', 'false');
  view.title.textContent = '欢迎回来';
  view.observers[0].flush();
  assert.match(view.guide().textContent, /使用已创建的账号登录/);
  assert.equal(view.elements.get('authFlowProgressSteps').children.length, 2);
  assert.equal(view.form.children.filter(child => child.id === 'authFlowGuide').length, 1);
  assert.equal(view.observers.length, 1, 're-evaluating the recovery asset does not add an observer');
  assert.equal(view.elements.get('authUsername').handlers.input.length, 1, 're-evaluating the recovery asset does not duplicate input handlers');
  assert.equal(view.elements.get('authFlowGuideSkip').handlers.click.length, 1, 're-evaluating the recovery asset does not duplicate skip handlers');
});

test('authentication guide can be skipped for the page and restored without changing credentials or submit state', () => {
  const view = fixture();
  const skip = view.elements.get('authFlowGuideSkip');
  const resume = view.elements.get('authFlowGuideResume');
  const guide = view.guide();
  const progress = view.elements.get('authFlowProgress');
  const username = view.elements.get('authUsername');
  const password = view.elements.get('authPassword');
  const submit = view.elements.get('authGo');
  username.value = 'retained-user';
  password.value = 'retained-password';
  assert.equal(skip.type, 'button');
  assert.equal(resume.type, 'button');
  assert.equal(skip.getAttribute('aria-controls'), 'authFlowGuide authFlowProgress');
  assert.equal(skip.getAttribute('aria-expanded'), 'true');

  skip.dispatch('click');
  assert.equal(guide.hidden, true);
  assert.equal(progress.hidden, true);
  assert.equal(skip.hidden, true);
  assert.equal(resume.hidden, false);
  assert.match(view.elements.get('authFlowGuideStatus').textContent, /必填项及提交规则保持不变/);
  assert.equal(view.elements.get('authFlowGuideStatus').getAttribute('aria-live'), 'polite');
  assert.equal(view.dialog.getAttribute('aria-describedby'), 'authSub authFlowGuideStatus');
  assert.equal(username.value, 'retained-user');
  assert.equal(password.value, 'retained-password');
  assert.equal(submit.disabled, false);

  resume.dispatch('click');
  assert.equal(guide.hidden, false);
  assert.equal(view.dialog.getAttribute('aria-describedby'), 'authSub authFlowGuide authFlowProgressSummary');
  assert.equal(progress.hidden, false);
  assert.equal(resume.hidden, true);
  assert.equal(skip.hidden, false);
  assert.equal(guide.focused, true, 'resuming returns keyboard focus to the guide');
  assert.equal(username.value, 'retained-user');
  assert.equal(password.value, 'retained-password');
  assert.equal(submit.disabled, false);

  skip.dispatch('click');
  view.register.setAttribute('aria-pressed', 'true');
  view.observers[0].flush();
  assert.equal(guide.hidden, false, 'switching authentication mode restores the guide');
  assert.match(view.elements.get('authFlowProgressSummary').textContent, /注册进度/);

  skip.dispatch('click');
  view.SubHubAuthRecovery.failure({ status: 401, data: {}, response: null, registering: false });
  assert.equal(guide.hidden, false, 'an authentication failure restores the contextual guide');
  assert.equal(view.elements.get('authPassword').focused, true);
  assert.equal(submit.disabled, false);
  assert.equal(username.value, 'retained-user');
  assert.equal(password.value, 'retained-password');
});

test('closing and reopening authentication clears the page-local skipped state', () => {
  const view = fixture();
  const skip = view.elements.get('authFlowGuideSkip');
  const guide = view.guide();
  const resume = view.elements.get('authFlowGuideResume');
  skip.dispatch('click');
  assert.equal(resume.hidden, false);
  view.mask.hidden = true;
  view.observers[0].flush();
  assert.equal(resume.hidden, true, 'the hidden authentication dialog does not expose stale controls');
  view.mask.hidden = false;
  view.observers[0].flush();
  assert.equal(guide.hidden, false, 'reopening authentication restores onboarding');
  assert.equal(skip.hidden, false);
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
