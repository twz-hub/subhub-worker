import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-data-wizard.js', import.meta.url), 'utf8');
class Element {
  children = []; attributes = {}; events = {}; hidden = false; disabled = false; textContent = ''; parentNode = null; focused = false;
  constructor(tagName, document) { this.tagName = tagName; this.document = document; }
  append(...children) { for (const child of children) this.appendChild(child); }
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  setSelectionRange(start, end, direction) { this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction; }
  addEventListener(type, callback) { this.events[type] = callback; }
  focus() { this.focused = true; if (this.document) this.document.activeElement = this; }
  remove() { this.removed = true; if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); }
  querySelector(selector) {
    if (selector === '[aria-pressed="true"]') return this.children.find(child => child.attributes['aria-pressed'] === 'true') || null;
    if (selector === '[data-wizard-choice]') return this.children[0] || null;
    return null;
  }
  querySelectorAll(selector) { return descendants(this).filter(child => selector.split(', ').includes(child.tagName)); }
}
function descendants(root) { return [root, ...root.children.flatMap(descendants)]; }
function fixture(language = 'zh') {
  let admin = true, epoch = 4, navigation = [], actions = [];
  const document = { activeElement: null, createElement: tag => new Element(tag, document) };
  const context = { window: {}, document,
    SubHubI18n: { getLang: () => language },
    fetch() { assert.fail('wizard cannot make requests'); }, localStorage: { setItem() { assert.fail('wizard cannot persist data'); } },
  };
  runInNewContext(script, context);
  const api = context.window.SubHubPanelDataWizard;
  api.bind({ authorized: () => admin, epoch: () => epoch,
    goto: page => navigation.push(page), onTarget: target => { actions.push(target); return true; } });
  const parent = new Element(), root = api.mount(parent);
  return { api, root, parent, actions, navigation,
    nodes: () => root.children[3], details: () => root.children[4], status: () => root.children[2],
    changeSession(authorized = admin) { epoch++; admin = authorized; },
    setLanguage(value) { language = value; api.update(); }, document,
  };
}

test('wizard presents accessible fixed intents without data access or persistence', () => {
  const view = fixture();
  assert.equal(view.root.children[2].attributes['aria-live'], 'polite');
  assert.equal(view.nodes().attributes.role, 'group');
  assert.deepEqual([...view.api.choices], ['paste', 'file', 'export', 'preferences', 'backup']);
  assert.equal(view.api.getState().step, 0);
  assert.equal(view.nodes().children.at(-1).disabled, true);
});

test('explicit two-step choice confirms and navigates only to existing whitelisted destination', () => {
  const view = fixture();
  const paste = view.nodes().children.find(button => button.textContent === '导入节点正文');
  paste.events.click();
  assert.equal(view.nodes().children.find(button => button.textContent === '导入节点正文').attributes['aria-pressed'], 'true');
  assert.equal(view.nodes().children.at(-1).disabled, false);
  view.nodes().children.at(-1).events.click();
  assert.equal(view.api.getState().step, 1);
  assert.match(view.status().textContent, /不会上传或抓取/);
  view.details().children.at(-1).events.click();
  assert.deepEqual(view.actions, ['paste']);
  assert.deepEqual(view.navigation, []);
  assert.equal(view.api.getState().step, 0);
});

test('back returns to selection without navigating or losing current choice', () => {
  const view = fixture();
  view.api.choose('preferences'); view.api.showConfirmation();
  view.details().children[2].events.click();
  assert.equal(view.api.getState().step, 0);
  assert.equal(view.api.getState().selected, 'preferences');
  assert.equal(view.nodes().children[3].attributes['aria-pressed'], 'true');
  assert.deepEqual(view.navigation, []);
});

test('permission loss or session change invalidates confirmation callback', () => {
  const view = fixture();
  view.api.choose('backup'); view.api.showConfirmation();
  const confirm = view.details().children.at(-1);
  view.changeSession(false);
  confirm.events.click();
  assert.deepEqual(view.actions, []); assert.deepEqual(view.navigation, []);
  assert.equal(view.api.update(), false); assert.equal(view.root.hidden, true);
});

test('rejected existing route stays actionable and avoids arbitrary route injection', () => {
  const view = fixture();
  view.api.bind({ authorized: () => true, epoch: () => 4, goto: value => view.navigation.push(value), onTarget: () => false });
  view.api.choose('export'); view.api.showConfirmation(); view.details().children.at(-1).events.click();
  assert.match(view.status().textContent, /无法打开/);
  assert.deepEqual(view.navigation, []);
  assert.equal(view.api.choose('../../secret'), false);
});

test('clear resets state and detached prior-session actions cannot run', () => {
  const view = fixture();
  view.api.choose('file'); view.api.showConfirmation();
  const stale = view.details().children.at(-1);
  view.api.clear();
  stale.events.click();
  assert.deepEqual(view.actions, []); assert.deepEqual(view.navigation, []);
  assert.equal(view.api.getState().selected, '');
  assert.equal(view.api.getState().step, 0);
});

test('stale choice buttons cannot affect a cleared or rebound session and update restores fresh controls', () => {
  const view = fixture();
  const stale = view.nodes().children[0];
  view.api.clear(); view.api.update();
  stale.events.click();
  assert.equal(view.api.getState().selected, '');
  view.nodes().children[1].events.click();
  assert.equal(view.api.getState().selected, 'file');
  const prior = view.nodes().children[2];
  view.changeSession(); view.api.update(); prior.events.click();
  assert.equal(view.api.getState().selected, '');
});

test('fallback navigation runs only when no target callback exists', () => {
  const view = fixture();
  view.api.bind({ authorized: () => true, epoch: () => 4, goto: page => view.navigation.push(page) });
  view.api.choose('export'); view.api.showConfirmation();
  view.details().children.at(-1).events.click();
  assert.deepEqual(view.navigation, ['sub']);
});

test('route errors remain actionable without exposing arbitrary exception details', () => {
  const view = fixture();
  view.api.bind({ authorized: () => true, epoch: () => 4, onTarget() { throw new Error('PRIVATE'); } });
  view.api.choose('export'); view.api.showConfirmation();
  view.details().children.at(-1).events.click();
  assert.match(view.status().textContent, /无法打开/);
  assert.doesNotMatch(view.status().textContent, /PRIVATE/);
});

test('optional import recognition classifies formats without exposing sample contents', () => {
  const view = fixture();
  view.api.choose('paste'); view.api.showConfirmation();
  const description = view.details().children[1];
  const input = description.children.find(child => child.tagName === 'textarea' || child.id === 'dataWizardSample');
  assert.ok(input);
  const recognize = descendants(description).find(child => child.textContent === '识别格式');
  input.value = 'https://example.invalid/sub?token=secret'; recognize.events.click();
  assert.match(description.children.at(-1).textContent, /不是订阅正文/);
  assert.doesNotMatch(description.children.at(-1).textContent, /secret|example/);
  input.value = 'vless://secret@host'; recognize.events.click();
  assert.match(description.children.at(-1).textContent, /分享链接类型/);
  input.value = '{"proxies":[]}'; recognize.events.click();
  assert.match(description.children.at(-1).textContent, /JSON/);
  input.value = 'proxies:\n  - name: sample'; recognize.events.click();
  assert.match(description.children.at(-1).textContent, /YAML/);
  input.value = 'mixed-port: 7890\nmode: rule'; recognize.events.click();
  assert.match(description.children.at(-1).textContent, /YAML/);
  input.value = 'Q'.repeat(40); recognize.events.click();
  assert.match(description.children.at(-1).textContent, /可能是 Base64/);
  assert.match(description.children.at(-1).textContent, /未解码/);
  input.value = 'private arbitrary text'; recognize.events.click();
  assert.match(description.children.at(-1).textContent, /无法识别/);
  assert.equal(view.api.getState().hasSample, true);
  view.api.clear();
  assert.equal(input.value, '');
  assert.equal(view.api.getState().hasSample, false);
});

test('recognized text never changes the existing import destination', () => {
  const view = fixture();
  view.api.choose('paste'); view.api.showConfirmation();
  const description = view.details().children[1];
  const input = description.children.find(child => child.id === 'dataWizardSample');
  input.value = 'vmess://sensitive'; descendants(description).find(child => child.textContent === '识别格式').events.click();
  view.details().children.at(-1).events.click();
  assert.deepEqual(view.actions, ['paste']);
  assert.deepEqual(view.navigation, []);
});

test('mixed URLs and node links remain distinct with private bilingual guidance', () => {
  const view = fixture(); view.api.choose('paste'); view.api.showConfirmation();
  const samples = [
    'https://example.invalid/private-sub?token=secret\r\n\r\nVLESS://private-node@private-host',
    'VLESS://private-node@private-host\nhttps://example.invalid/private-sub?token=secret',
  ];
  for (const sample of samples) {
    const report = view.api.inspect(sample);
    assert.equal(report.kind, 'mixed');
    assert.deepEqual([...report.kinds].sort(), ['share', 'url']);
    const feedback = view.api.identify(sample);
    assert.match(feedback, /检测到混合内容/);
    assert.match(feedback, /节点分享链接/);
    assert.match(feedback, /URL 不会被抓取/);
    assert.doesNotMatch(feedback, /private|secret|share|text/);
  }
  const input = descendants(view.details()).find(child => child.id === 'dataWizardSample');
  input.value = samples[0];
  descendants(view.details()).find(child => child.textContent === '识别格式').events.click();
  view.setLanguage('en');
  const feedback = descendants(view.details()).find(child => child.attributes['aria-live'] === 'polite');
  assert.match(feedback.textContent, /Mixed content detected \(URLs, node share links\)/);
  assert.match(feedback.textContent, /URLs will not be fetched/);
  assert.doesNotMatch(feedback.textContent, /private|secret/);
  assert.deepEqual(view.actions, []);
  view.details().children.at(-1).events.click();
  assert.deepEqual(view.actions, ['paste']);
});

test('recognition preserves homogeneous URL and share-link samples and identifies mixed plain text', () => {
  const view = fixture('en');
  assert.equal(view.api.inspect('https://example.invalid\ncustom://example').kind, 'url');
  assert.equal(view.api.inspect('ss://example\nVLESS://example').kind, 'share');
  const feedback = view.api.identify('ss://example\nprivate plain text');
  assert.match(feedback, /Mixed content detected \(node share links, other text\)/);
  assert.doesNotMatch(feedback, /private|example/);
});

test('English format feedback and session cleanup do not reveal sample text', () => {
  const view = fixture('en');
  assert.equal(view.root.children[0].textContent, 'Data import and export guide');
  view.api.choose('paste'); view.api.showConfirmation();
  const description = view.details().children[1];
  const input = description.children.find(child => child.id === 'dataWizardSample');
  input.value = 'https://example.invalid/private';
  const button = descendants(description).find(child => child.textContent === 'Identify format');
  button.events.click();
  const feedback = description.children.at(-1);
  assert.match(feedback.textContent, /will not be fetched/);
  assert.doesNotMatch(feedback.textContent, /private/);
  view.changeSession(false); view.api.update(); button.events.click();
  assert.equal(input.value, '');
  assert.equal(view.root.hidden, true);
  assert.deepEqual(view.actions, []);
  assert.match(view.api.identify('x'.repeat(200001)), /exceeds.*limit/);
});

test('language changes preserve choice focus and export details while ignoring detached actions', () => {
  const view = fixture();
  view.nodes().children[2].events.click();
  const oldNext = view.nodes().children.at(-1), oldChoice = view.nodes().children[0];
  view.setLanguage('en');
  assert.equal(view.document.activeElement, view.nodes().children[2]);
  assert.equal(view.nodes().attributes['aria-label'], 'Choose a data task');
  assert.match(view.status().textContent, /Selected Export client config/);
  oldChoice.events.click(); oldNext.events.click();
  assert.equal(view.api.getState().selected, 'export');
  assert.equal(view.api.getState().step, 0);
  view.nodes().children.at(-1).events.click();
  const oldConfirm = view.details().children.at(-1);
  assert.equal(view.document.activeElement, oldConfirm);
  assert.ok(view.nodes().children.every(control => control.disabled));
  assert.match(descendants(view.details()).map(node => node.textContent).join(' '), /Base64 node list/);
  const outside = view.document.createElement('button'); outside.focus();
  view.setLanguage('zh');
  oldConfirm.events.click();
  assert.deepEqual(view.actions, []);
  assert.equal(view.document.activeElement, outside);
  assert.ok(view.nodes().children.every(control => control.disabled));
  assert.match(view.status().textContent, /第 2 步/);
  assert.equal(view.nodes().children[2].textContent, '导出客户端配置');
  assert.match(descendants(view.details()).map(node => node.textContent).join(' '), /Base64 节点列表/);
  view.details().children.at(-1).events.click();
  assert.deepEqual(view.actions, ['export']);
  assert.equal(view.nodes().children[2].disabled, false);
});

test('language changes preserve the sample, recognition result, text selection, and keyboard focus', () => {
  const view = fixture();
  view.api.choose('paste');
  view.api.showConfirmation();
  const description = view.details().children[1];
  const sample = description.children.find(child => child.id === 'dataWizardSample');
  const identify = descendants(description).find(child => child.textContent === '识别格式');
  sample.value = 'https://example.invalid/private';
  identify.events.click();
  const clear = descendants(description).find(child => child.textContent === '清除样例');
  assert.equal(view.api.getState().hasSample, true);
  sample.focus(); sample.setSelectionRange(4, 13, 'backward');
  view.setLanguage('en');
  assert.equal(sample.value, '');
  clear.events.click(); sample.events.input();
  assert.equal(view.root.children[0].textContent, 'Data import and export guide');
  assert.equal(view.api.getState().selected, 'paste');
  assert.equal(view.api.getState().hasSample, true);
  const restored = view.details().children[1].children.find(child => child.id === 'dataWizardSample');
  assert.equal(view.document.activeElement, restored);
  assert.equal(restored.value, 'https://example.invalid/private');
  assert.deepEqual([restored.selectionStart, restored.selectionEnd, restored.selectionDirection], [4, 13, 'backward']);
  assert.match(view.details().children[1].children[2].textContent, /31 Unicode characters\. 199969 of 200000 UTF-16 code units remaining/);
  assert.match(view.details().children[1].children.at(-1).textContent, /URL detected/);
  assert.doesNotMatch(descendants(view.root).map(node => node.textContent).join(' '), /private/);
  view.details().children[2].focus();
  view.setLanguage('zh');
  assert.equal(view.document.activeElement, view.details().children[2]);
  assert.match(view.details().children[1].children.at(-1).textContent, /检测到 URL/);
  assert.equal(view.api.getState().hasSample, true);
});

test('switching languages never identifies an edited or cleared draft, or transfers it to another session', () => {
  const view = fixture(); view.api.choose('paste'); view.api.showConfirmation();
  const sample = () => descendants(view.details()).find(child => child.id === 'dataWizardSample');
  sample().value = 'plain'; sample().events.input();
  descendants(view.details()).find(child => child.textContent === '识别格式').events.click();
  sample().value = 'https://example.invalid/private'; sample().events.input();
  view.setLanguage('en');
  assert.match(view.details().children[1].children.at(-1).textContent, /previous result was cleared/);
  descendants(view.details()).find(child => child.textContent === 'Clear sample').events.click();
  view.setLanguage('zh');
  assert.equal(view.details().children[1].children.at(-1).textContent, '样例已清除。');
  const previous = sample(); previous.value = 'private'; previous.events.input();
  view.changeSession(); view.setLanguage('en');
  assert.equal(previous.value, '');
  assert.equal(sample(), undefined);
  assert.equal(view.api.getState().step, 0);
  assert.equal(view.api.getState().selected, '');
  assert.equal(view.api.getState().hasSample, false);
  assert.equal(view.nodes().children[0].textContent, 'Import node content');
});

test('mobile wizard buttons retain touch targets, visible focus and wrap safely', () => {
  const css = readFileSync(new URL('../static/panel-data-wizard.css', import.meta.url), 'utf8');
  assert.match(css, /min-height: 44px/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /max-width: 480px/);
  assert.match(css, /overflow-wrap: anywhere/);
});

test('sample edits invalidate old recognition and clear removes local text accessibly', () => {
  const view = fixture(); view.api.choose('paste'); view.api.showConfirmation();
  const description = view.details().children[1], descendantsList = descendants(description);
  const input = descendantsList.find(child => child.id === 'dataWizardSample');
  const recognize = descendantsList.find(child => child.textContent === '识别格式');
  const clear = descendantsList.find(child => child.textContent === '清除样例');
  const feedback = description.children.at(-1), counter = descendantsList.find(child => child.className === 'data-wizard-sample-count');
  input.value = 'vless://sample'; input.events.input();
  assert.equal(input.attributes['aria-describedby'], 'dataWizardSampleCount');
  assert.equal(counter.attributes['aria-live'], undefined);
  assert.match(counter.textContent, /14 个 Unicode 字符。共 200000 个 UTF-16 单元，剩余 199986 个/);
  recognize.events.click(); assert.match(feedback.textContent, /分享链接类型/);
  input.value = 'plain changed'; input.events.input();
  assert.match(feedback.textContent, /旧识别结论已清除/);
  assert.equal(clear.disabled, false);
  clear.events.click();
  assert.equal(input.value, ''); assert.equal(clear.disabled, true); assert.equal(input.focused, true);
  assert.match(feedback.textContent, /样例已清除/);
  assert.match(counter.textContent, /0 个 Unicode 字符。共 200000 个 UTF-16 单元，剩余 200000 个/);
});

test('sample counts and local recognition count Unicode characters rather than UTF-16 code units', () => {
  const view = fixture(); view.api.choose('paste'); view.api.showConfirmation();
  const description = view.details().children[1];
  const input = description.children.find(child => child.id === 'dataWizardSample');
  const counter = description.children.find(child => child.id === 'dataWizardSampleCount');
  input.value = 'x😀'; input.events.input();
  assert.equal(counter.textContent, '2 个 Unicode 字符。共 200000 个 UTF-16 单元，剩余 199997 个。样例仅在此页内存。');
  assert.equal(view.api.inspect('x😀').chars, 2);
  assert.match(view.api.identify('x😀'), /2 个字符/);
  input.value = '😀'.repeat(100000); input.events.input();
  assert.match(counter.textContent, /100000 个 Unicode 字符。共 200000 个 UTF-16 单元，剩余 0 个/);
  assert.equal(view.api.inspect(input.value).tooLong, false);
  assert.equal(view.api.inspect(input.value + '😀').tooLong, true);
  view.setLanguage('en');
  assert.match(view.details().children[1].children[2].textContent, /100000 Unicode characters\. 0 of 200000 UTF-16 code units remaining/);
});

test('sample character counts treat combining marks and joined emoji as one visible character', () => {
  const view = fixture(); view.api.choose('paste'); view.api.showConfirmation();
  const description = view.details().children[1];
  const input = description.children.find(child => child.id === 'dataWizardSample');
  const counter = description.children.find(child => child.id === 'dataWizardSampleCount');
  input.value = 'e\u0301👩‍👩‍👧‍👦'; input.events.input();
  assert.equal(view.api.inspect(input.value).chars, 2);
  assert.match(counter.textContent, /2 个 Unicode 字符/);
  assert.match(counter.textContent, /共 200000 个 UTF-16 单元，剩余 199987 个/);
});

test('oversized sample paste is rejected instead of being silently truncated', () => {
  const view = fixture(); view.api.choose('paste'); view.api.showConfirmation();
  const input = descendants(view.details()).find(child => child.id === 'dataWizardSample');
  input.value = 'x'.repeat(199999);
  input.selectionStart = 199999; input.selectionEnd = 199999;
  let prevented = false;
  input.events.paste({ clipboardData: { getData: () => 'too long' }, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  const recognition = descendants(view.details()).find(child => child.attributes['aria-live'] === 'polite');
  assert.match(recognition.textContent, /超过 200000 个 UTF-16 单元上限，未粘贴任何内容/);
  assert.equal(input.value.length, 199999);
  input.selectionStart = 0; input.selectionEnd = 1;
  prevented = false;
  input.events.paste({ clipboardData: { getData: () => 'y' }, preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
});

test('export guide explains existing formats and scopes without passing a selection or exporting', () => {
  const view = fixture(); view.api.choose('export'); view.api.showConfirmation();
  const description = view.details().children[1];
  const guide = descendants(description).map(node => node.textContent).join(' ');
  assert.match(guide, /Clash \/ Mihomo YAML/);
  assert.match(guide, /sing-box JSON/);
  assert.match(guide, /Base64 节点列表/);
  assert.match(guide, /CSV.*不是客户端配置/);
  assert.match(guide, /不会向导出页传入选择/);
  assert.match(guide, /分享前先检查内容/);
  view.details().children.at(-1).events.click();
  assert.deepEqual(view.actions, ['export']); assert.deepEqual(view.navigation, []);
});

test('file guide explains actual UTF-8 size and preview limits without reading or importing files', () => {
  const view = fixture(); view.api.choose('file'); view.api.showConfirmation();
  const description = view.details().children[1];
  const guide = descendants(description).map(node => node.textContent).join(' ');
  assert.match(guide, /UTF-8/);
  assert.match(guide, /8 MiB/);
  assert.match(guide, /Clash YAML、Base64 与节点分享链接列表/);
  assert.match(guide, /此向导不会读取本地文件/);
  assert.match(guide, /检查预览与跳过原因，再确认写入/);
  assert.deepEqual(view.actions, []); assert.deepEqual(view.navigation, []);
  view.details().children.at(-1).events.click();
  assert.deepEqual(view.actions, ['file']); assert.deepEqual(view.navigation, []);
});
