import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-onboarding.js', import.meta.url), 'utf8');
const statsScript = readFileSync(new URL('../static/panel-onboarding-stats.js', import.meta.url), 'utf8');

class ElementStub {
  children = [];
  listeners = new Map();
  parentNode = null;
  className = '';
  hidden = false;
  disabled = false;
  open = false;
  id = '';
  type = '';
  ownerDocument = null;
  dataset = {};
  attributes = new Map();
  _text = '';
  constructor(tag) { this.tagName = tag; }
  set textContent(value) { this.replaceChildren(); this._text = String(value ?? ''); }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  append(...children) { for (const child of children) { child.parentNode = this; this.children.push(child); } }
  appendChild(child) { this.append(child); return child; }
  replaceChildren(...children) { this.children = []; this._text = ''; this.append(...children); }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  focus() {
    for (let current = this; current; current = current.parentNode) if (current.disabled || current.hidden) return;
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  addEventListener(type, callback) { this.listeners.set(type, callback); }
  dispatch(type, event = {}) { return this.listeners.get(type)?.({ target: this, ...event }); }
  click() { return this.listeners.get('click')?.({ target: this }); }
  removeChild(child) { this.children = this.children.filter(item => item !== child); child.parentNode = null; }
  insertBefore(child, before) { const index = this.children.indexOf(before); this.children.splice(index < 0 ? this.children.length : index, 0, child); child.parentNode = this; }
}

function fixture({ admin = true, snapshot = {} } = {}) {
  const parent = new ElementStub('main');
  const downloads = [];
  const revoked = [];
  const urls = new Map();
  const window = {
    Blob,
    URL: {
      createObjectURL(blob) {
        const url = `blob:onboarding-${urls.size}`;
        urls.set(url, blob);
        return url;
      },
      revokeObjectURL(url) { revoked.push(url); },
    },
    setTimeout(callback) { callback(); },
  };
  const document = { body: parent, activeElement: null };
  parent.ownerDocument = document;
  const makeElement = tag => {
    const element = new ElementStub(tag);
    element.ownerDocument = document;
    if (tag === 'a') {
      element.download = '';
      element.click = () => downloads.push({ name: element.download, blob: urls.get(element.href) });
      element.remove = () => element.parentNode?.removeChild(element);
    }
    return element;
  };
  document.createElement = makeElement;
  document.createElementNS = (_namespace, tag) => makeElement(tag);
  const context = { window, Blob, URL: window.URL, document,
    localStorage: {
      getItem() { assert.fail('onboarding statistics must not read localStorage'); },
      setItem() { assert.fail('onboarding statistics must not write localStorage'); },
    },
    fetch() { assert.fail('onboarding must not call fetch'); } };
  let statsLoads = 0;
  window.SubHubPanelDeferredAssets = { loadAsset: async name => {
    assert.equal(name, 'onboardingStats');
    statsLoads++;
    runInNewContext(statsScript, context);
    return true;
  } };
  const navigated = [];
  const actions = [];
  let allowed = admin;
  let epoch = 1;
  let stateSnapshot = { ...snapshot };
  runInNewContext(script, context);
  const onboarding = window.SubHubPanelOnboarding;
  onboarding.bind({
    authorized: () => allowed,
    epoch: () => epoch,
    getState: () => stateSnapshot,
    goto: page => navigated.push(page),
    onAction: action => actions.push(action),
  });
  const root = onboarding.mount(parent);
  return {
    window,
    onboarding,
    root,
    document,
    navigated,
    actions,
    downloads,
    revoked,
    statsLoads: () => statsLoads,
    async openStats() {
      const details = root.children[5];
      details.open = true;
      details.dispatch('toggle');
      await new Promise(resolve => setImmediate(resolve));
      return details;
    },
    setState(next) { stateSnapshot = { ...next }; },
    setAuth(nextAllowed, nextEpoch = epoch + 1) { allowed = nextAllowed; epoch = nextEpoch; },
  };
}

test('distinguishes unloaded data, empty filtered query, empty inventory, and empty sources', async () => {
  const view = fixture({ snapshot: { summaryLoaded: false, nodesLoaded: false, subsLoaded: false } });
  assert.equal(view.root.dataset.kind, 'unloaded');
  assert.match(view.root.textContent, /等待数据加载/);
  assert.doesNotMatch(view.root.textContent, /首次使用引导：尚未导入节点/);

  view.setState({ summaryLoaded: true, totalNodes: 12, loadedNodes: 0, visibleNodes: 0, hasFilters: true, subsLoaded: true, subsCount: 1 });
  view.onboarding.update();
  assert.equal(view.root.dataset.kind, 'empty_query');
  assert.match(view.root.textContent, /并非为空/);

  view.setState({ summaryLoaded: true, totalNodes: 0, loadedNodes: 0, visibleNodes: 0, hasFilters: false, subsLoaded: true, subsCount: 0 });
  view.onboarding.update();
  assert.equal(view.root.dataset.kind, 'empty_inventory_and_sources');
  assert.match(view.root.textContent, /单独粘贴或上传正文不会自动建立订阅源记录/);

  view.setState({ summaryLoaded: true, totalNodes: 5, loadedNodes: 5, visibleNodes: 5, hasFilters: false, subsLoaded: true, subsCount: 0 });
  view.onboarding.update();
  assert.equal(view.root.dataset.kind, 'empty_sources');
  assert.match(view.root.textContent, /单独正文导入不保证建立订阅源记录/);

  view.setState({ summaryLoaded: true, totalNodes: 5, loadedNodes: 5, visibleNodes: 5, hasFilters: false, subsLoaded: true, subsCount: 2 });
  view.onboarding.update();
  assert.equal(view.root.dataset.kind, 'ready');
  assert.equal(view.root.hidden, false);
  assert.equal(view.root.children[3].hidden, true);
  assert.equal(view.onboarding.getSessionStats().completions, 1);
  assert.equal(view.statsLoads(), 0);
  const statsDetails = await view.openStats();
  assert.match(statsDetails.textContent, /完成 1\/1 次进入引导/);
});

test('does not show empty-inventory guidance until all three inventories finish loading', () => {
  const view = fixture({ snapshot: { summaryLoaded: true, nodesLoaded: true, totalNodes: 0, loadedNodes: 0,
    visibleNodes: 0, subsLoaded: false, subsCount: 0, hasFilters: true } });
  assert.equal(view.root.dataset.kind, 'unloaded');
  assert.match(view.root.textContent, /尚未完成库存、节点列表或订阅源读取/);
  view.setState({ summaryLoaded: true, nodesLoaded: true, totalNodes: 0, loadedNodes: 0,
    visibleNodes: 0, subsLoaded: true, subsCount: 0, hasFilters: true });
  view.onboarding.update();
  assert.equal(view.root.dataset.kind, 'empty_inventory_and_sources');
});

test('local sample preview stays read-only, keyboard-accessible, and routes navigation via bind goto', () => {
  const view = fixture({ snapshot: { summaryLoaded: true, totalNodes: 0, subsLoaded: true, subsCount: 0 } });
  const actions = view.root.children[3];
  const buttons = actions.children;
  assert.equal(buttons[0].textContent, '前往导入节点');
  assert.equal(buttons[1].textContent, '打开节点管理');
  assert.equal(buttons[2].textContent, '查看订阅导出');
  const sampleToggle = buttons[3];
  assert.equal(sampleToggle.tagName, 'button');
  assert.equal(sampleToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(sampleToggle.getAttribute('aria-controls'), 'panelOnboardingSample');

  sampleToggle.click();
  assert.equal(sampleToggle.getAttribute('aria-expanded'), 'true');
  const samplePanel = view.root.children[4];
  assert.equal(samplePanel.hidden, false);
  assert.match(samplePanel.textContent, /不会写入数据库/);
  assert.match(samplePanel.textContent, /东京节点/);

  buttons[0].click();
  buttons[1].click();
  buttons[2].click();
  assert.deepEqual(view.navigated, ['import', 'nodes', 'sub']);
});

test('unauthorized and logged-out sessions clear sample preview and ignore stale clicks', () => {
  const guest = fixture({ admin: false, snapshot: { summaryLoaded: true, totalNodes: 0, subsLoaded: true, subsCount: 0 } });
  assert.equal(guest.root.hidden, true);
  assert.equal(guest.root.dataset.kind, 'cleared');

  const view = fixture({ snapshot: { summaryLoaded: true, totalNodes: 0, subsLoaded: true, subsCount: 0 } });
  const importBtn = view.root.children[3].children[0];
  const sampleBtn = view.root.children[3].children[3];
  sampleBtn.click();
  assert.equal(view.root.children[4].hidden, false);

  view.setAuth(false);
  view.onboarding.clear();
  assert.equal(view.root.hidden, true);
  assert.equal(view.root.children[4].hidden, true);
  assert.equal(sampleBtn.getAttribute('aria-expanded'), 'false');

  importBtn.click();
  assert.deepEqual(view.navigated, []);
});

test('each incomplete stage offers an explicit safe next step without automatic actions', () => {
  const view = fixture({ snapshot: {} });
  assert.deepEqual(view.actions, []);
  view.root.children[3].children.at(-1).click();
  assert.deepEqual(view.actions, ['refresh']);
  view.setState({ totalNodes: 3, loadedNodes: 3, visibleNodes: 0, subsCount: 1, hasFilters: true });
  view.onboarding.update();
  view.root.children[3].children.at(-1).click();
  assert.deepEqual(view.actions, ['refresh', 'resetFilters']);
  view.setState({ totalNodes: 3, loadedNodes: 3, visibleNodes: 3, subsCount: 0 });
  view.onboarding.update();
  assert.match(view.root.textContent, /无需为使用节点额外创建来源/);
  view.root.children[3].children.at(-1).click();
  assert.deepEqual(view.actions, ['refresh', 'resetFilters', 'wizard']);
});

test('same-session clear and redraw invalidate previously captured action buttons', () => {
  const view = fixture({ snapshot: { totalNodes: 0, loadedNodes: 0, subsCount: 0 } });
  const previousNavigation = view.root.children[3].children[0];
  const previousAction = view.root.children[3].children.at(-1);
  view.onboarding.clear();
  view.onboarding.update();
  previousNavigation.click(); previousAction.click();
  assert.deepEqual(view.actions, []);
  assert.deepEqual(view.navigated, []);
  view.root.children[3].children.at(-1).click();
  assert.deepEqual(view.actions, ['wizard']);
});

test('session guide statistics load on demand, count actions and require an accessible clear confirmation', async () => {
  const view = fixture({ snapshot: { summaryLoaded: true, totalNodes: 0, loadedNodes: 0,
    nodesLoaded: true, subsLoaded: true, subsCount: 0 } });
  let stats = view.onboarding.getSessionStats();
  assert.equal(stats.guideStarts, 1);
  assert.equal(stats.completions, 0);

  view.root.children[3].children.at(-1).click();
  view.root.children[3].children[0].click();
  stats = view.onboarding.getSessionStats();
  assert.equal(stats.recommendations.wizard, 1);
  assert.equal(stats.navigationClicks, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(stats.trend.map(([event]) => event))), [
    'start',
    'action_wizard',
    'nav',
  ]);

  view.setState({ summaryLoaded: true, totalNodes: 4, loadedNodes: 4,
    visibleNodes: 4, hasFilters: false, nodesLoaded: true, subsLoaded: true, subsCount: 1 });
  view.onboarding.update();
  assert.equal(view.onboarding.getSessionStats().completions, 1);

  view.setState({ summaryLoaded: true, totalNodes: 0, loadedNodes: 0,
    nodesLoaded: true, subsLoaded: true, subsCount: 0 });
  view.onboarding.update();
  assert.equal(view.onboarding.getSessionStats().guideStarts, 2);

  assert.equal(view.statsLoads(), 0);
  const details = await view.openStats();
  assert.equal(view.statsLoads(), 1);
  assert.match(details.textContent, /不代表测活、导出或订阅同步已完成/);
  const trendFigure = details.children[8];
  const trendPlot = trendFigure.children[2];
  const trendRows = trendFigure.children[3];
  assert.equal(trendPlot.getAttribute('role'), 'img');
  assert.equal(trendPlot.getAttribute('aria-labelledby'), 'panel-onboarding-trend-caption');
  assert.equal(trendPlot.getAttribute('aria-describedby'), 'panel-onboarding-trend-summary');
  assert.match(trendFigure.children[0].textContent, /库存就绪比例趋势/);
  assert.match(trendFigure.children[1].textContent, /横轴为窗口内事件序号.*不代表测活/);
  assert.equal(trendRows.children.length, 5);
  assert.match(trendRows.textContent, /库存状态转为已就绪/);
  assert.match(trendPlot.children.find(child => child.tagName === 'path' && child.getAttribute('stroke-width') === '2').getAttribute('d'), /^M /);
  const clear = details.children[5];
  clear.click();
  assert.match(view.root.textContent, /再次确认清除/);
  view.root.children[5].listeners.get('keydown')({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(view.onboarding.getSessionStats().guideStarts, 2);
  clear.click();
  clear.click();
  stats = view.onboarding.getSessionStats();
  assert.equal(stats.guideStarts, 0);
  assert.equal(stats.completions, 0);
  assert.equal(stats.recommendations.wizard, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(stats.trend)), []);
});

test('session trend keeps only the latest 24 ordered snapshots', async () => {
  const view = fixture({ snapshot: { totalNodes: 0, loadedNodes: 0, subsCount: 0 } });
  const navigation = view.root.children[3].children[0];
  for (let index = 0; index < 30; index++) navigation.click();

  const stats = view.onboarding.getSessionStats();
  assert.equal(stats.navigationClicks, 30);
  assert.equal(stats.trend.length, 24);
  assert.equal(stats.trend[0][0], 'nav');
  assert.equal(stats.trend.at(-1)[0], 'nav');
  assert.equal(stats.trend[0][1], 1);
  assert.equal(stats.trend.at(-1)[1], 1);
  assert.equal(stats.trend.at(-1)[2], 0);

  const details = await view.openStats();
  const figure = details.children[8];
  assert.equal(figure.children[3].children.length, 24);
  assert.deepEqual(figure.children[3].children.map(point => point.dataset.onboardingStatsTrendPoint),
    Array.from({ length: 24 }, (_value, index) => String(index + 1)));
  assert.match(figure.children[1].textContent, /最多 24 个/);
  assert.match(figure.children[1].textContent, /当前 0\/1 次（0%）/);
  assert.equal(figure.children[2].children.filter(child => child.tagName === 'circle').length, 24);

  const noDenominatorDetails = new ElementStub('details');
  view.window.SubHubPanelOnboardingStats.mount(noDenominatorDetails, {
    authorized: () => true,
    getStats: () => ({ guideStarts: 0, completions: 0, navigationClicks: 1,
      recommendations: { refresh: 0, resetFilters: 0, wizard: 0 },
      trend: [['nav', 0, 0]] }),
  });
  const noDenominatorFigure = noDenominatorDetails.children.at(-1);
  assert.match(noDenominatorFigure.children[1].textContent, /当前 0\/0 次（暂无）/);
  assert.equal(noDenominatorFigure.children.some(child => child.tagName === 'svg'), false);
  assert.match(noDenominatorFigure.children.at(-1).textContent, /面板导航点击.*就绪比例 暂无/);
});

test('session trend only attaches a chart for real readiness rates and removes it after clear', async () => {
  const view = fixture({ snapshot: { totalNodes: 1, loadedNodes: 1, visibleNodes: 1, subsCount: 1 } });
  const details = await view.openStats();
  const figure = details.children[8];
  const hasChart = () => figure.children.some(child => child.tagName === 'svg');
  const points = () => figure.children.find(child => child.tagName === 'ol');
  assert.equal(hasChart(), false);
  assert.equal(points().children.length, 0);
  assert.equal(details.children[5].disabled, true);
  assert.equal(details.children[6].disabled, true);
  assert.equal(details.children[7].disabled, true);

  view.setState({ totalNodes: 1, loadedNodes: 0, visibleNodes: 0, hasFilters: true, subsCount: 1 });
  view.onboarding.update();
  view.root.children[3].children[0].click();
  assert.equal(hasChart(), false);
  assert.equal(points().children.length, 1);
  assert.match(points().textContent, /面板导航点击.*就绪比例 暂无/);
  assert.equal(details.children[5].disabled, false);
  assert.equal(details.children[6].disabled, false);
  assert.equal(details.children[7].disabled, false);

  view.setState({ totalNodes: 0, loadedNodes: 0, visibleNodes: 0, subsCount: 0 });
  view.onboarding.update();
  assert.equal(hasChart(), true);
  assert.equal(points().children.length, 2);
  const plot = figure.children.find(child => child.tagName === 'svg');
  assert.equal(plot.children.filter(child => child.tagName === 'circle').length, 1);
  assert.match(points().textContent, /进入引导.*就绪比例 0%/);

  const clear = details.children[5];
  clear.click(); clear.click();
  assert.equal(hasChart(), false);
  assert.equal(points().children.length, 0);
  assert.match(figure.children[1].textContent, /本次会话暂无可绘制事件/);
  assert.equal(clear.disabled, true);
  assert.equal(details.children[6].disabled, true);
  assert.equal(details.children[7].disabled, true);
});

test('clearing statistics moves focus from the disabled action to the current summary and preserves later confirmation focus', async () => {
  const view = fixture({ snapshot: { totalNodes: 0, loadedNodes: 0, visibleNodes: 0, subsCount: 0 } });
  const details = await view.openStats(), summary = details.children[2], clear = details.children[5];
  assert.equal(summary.className, 'onboarding-stats-summary');
  assert.equal(summary.getAttribute('tabindex'), '-1');
  clear.focus();
  clear.click();
  assert.equal(view.document.activeElement, clear);
  assert.match(clear.textContent, /再次确认/);
  details.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(view.document.activeElement, clear);
  assert.doesNotMatch(clear.textContent, /再次确认/);
  clear.click(); clear.click();
  assert.equal(clear.disabled, true);
  assert.equal(view.document.activeElement, summary);
  assert.match(summary.textContent, /完成 0\/0/);
  clear.focus();
  assert.equal(view.document.activeElement, summary, 'disabled controls do not accept browser focus');
  const sample = view.root.children[4];
  sample.focus();
  assert.equal(view.document.activeElement, summary, 'hidden controls do not accept browser focus');

  view.onboarding.update();
  assert.equal(clear.disabled, false);
  assert.match(summary.textContent, /完成 0\/1/);
  clear.focus(); clear.click();
  assert.equal(view.document.activeElement, clear);
  assert.match(clear.textContent, /再次确认/);
  clear.click();
  assert.equal(view.document.activeElement, summary);
});

test('session guide statistics reset on logout and remain memory-only', () => {
  const view = fixture({ snapshot: { totalNodes: 0, loadedNodes: 0, subsCount: 0 } });
  assert.equal(view.onboarding.getSessionStats().guideStarts, 1);
  view.setAuth(false);
  view.onboarding.clear();
  assert.deepEqual(JSON.parse(JSON.stringify(view.onboarding.getSessionStats())), {
    guideStarts: 0, completions: 0, navigationClicks: 0,
    recommendations: { refresh: 0, resetFilters: 0, wizard: 0 },
    trend: [],
  });
  view.setAuth(true, 2);
  view.onboarding.update();
  assert.deepEqual(JSON.parse(JSON.stringify(view.onboarding.getSessionStats().trend.map(([event]) => event))), ['start']);
});

test('a pending statistics clear confirmation is discarded when the session epoch changes', async () => {
  const view = fixture({ snapshot: { totalNodes: 0, loadedNodes: 0, subsCount: 0 } });
  const details = await view.openStats();
  const clear = details.children[5];
  clear.click();
  assert.match(details.textContent, /再次确认清除/);

  view.setAuth(true, 2);
  view.onboarding.update();
  assert.doesNotMatch(details.textContent, /再次确认清除/);
  assert.equal(clear.disabled, false);
  assert.equal(view.onboarding.getSessionStats().guideStarts, 1);
  assert.deepEqual(details.children[8].children[3].children.map(point => point.dataset.onboardingStatsTrendPoint), ['1']);
  assert.match(details.children[8].children[3].textContent, /第 1 个事件：进入引导/);
});

test('session guide statistics export privacy-safe JSON and CSV without persistence or network access', async () => {
  const view = fixture({ snapshot: { summaryLoaded: true, totalNodes: 0, loadedNodes: 0,
    nodesLoaded: true, subsLoaded: true, subsCount: 0 } });
  view.root.children[3].children[0].click();
  view.root.children[3].children.at(-1).click();
  view.setState({ summaryLoaded: true, totalNodes: 2, loadedNodes: 2, visibleNodes: 2,
    nodesLoaded: true, subsLoaded: true, subsCount: 1 });
  view.onboarding.update();
  const details = await view.openStats();
  const json = details.children[6];
  const csv = details.children[7];
  assert.equal(json.disabled, false);
  assert.equal(json.getAttribute('aria-describedby'), details.children[4].id);
  json.click();
  assert.equal(view.downloads.length, 1);
  assert.match(view.downloads[0].name, /^subhub-onboarding-session-stats-\d{4}-\d{2}-\d{2}\.json$/);
  const report = JSON.parse(await view.downloads[0].blob.text());
  assert.equal(report.schema, 'subhub.panel-onboarding-session-stats.v1');
  assert.deepEqual(JSON.parse(JSON.stringify(report.stats)), {
    guideStarts: 1, completions: 1, navigationClicks: 1,
    recommendations: { refresh: 0, resetFilters: 0, wizard: 1 },
  });
  assert.doesNotMatch(JSON.stringify(report), /alice|account|password|token|private/i);
  assert.match(details.children[4].textContent, /不含用户标识或个人信息/);
  csv.click();
  assert.equal(view.downloads.length, 2);
  const csvText = await view.downloads[1].blob.text();
  assert.match(csvText, /"guide_starts","1"/);
  assert.match(csvText, /"completions","1"/);
  assert.doesNotMatch(csvText, /alice|account|password|token|private/i);
  assert.equal(view.revoked.length, 2);
  assert.equal(view.downloads.every(file => file.blob instanceof Blob), true);

  view.setAuth(false);
  json.click();
  assert.equal(view.downloads.length, 2);
});
