import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/source-cards.js', import.meta.url), 'utf8');
class Element {
  constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null; this.attributes = {}; this.dataset = {}; this.style = {}; this.events = {}; this.hidden = false; this.text = ''; this.classNames = new Set(); this.classList = { add: value => this.classNames.add(value), remove: value => this.classNames.delete(value), contains: value => this.classNames.has(value), toggle: (value, force) => force === undefined ? (this.classNames.has(value) ? this.classNames.delete(value) : this.classNames.add(value)) : (force ? this.classNames.add(value) : this.classNames.delete(value)) }; }
  set className(value) { this.classNames = new Set(String(value).split(/\s+/).filter(Boolean)); }
  get className() { return [...this.classNames].join(' '); }
  set textContent(value) { this.text = String(value); this.children = []; }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(' '); }
  append(...nodes) { nodes.forEach(node => { if (node) { node.parentNode = this; this.children.push(node); } }); }
  appendChild(node) { this.append(node); return node; }
  prepend(...nodes) { nodes.reverse().forEach(node => { if (node) { node.parentNode = this; this.children.unshift(node); } }); }
  replaceChildren(...nodes) { this.children = []; this.text = ''; this.append(...nodes); }
  remove() { this.parentNode?.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name]; }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(name, fn) { this.events[name] = fn; }
  focus() { this.ownerDocument.activeElement = this; }
  contains(node) { return node === this || this.children.some(child => child.contains?.(node)); }
  get isConnected() { return this.ownerDocument.body.contains(this); }
  get offsetWidth() { return 184; }
  get offsetHeight() { return 140; }
  getBoundingClientRect() { return { right: 290, bottom: 75 }; }
  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some(part => this.matches(part.trim()));
    if (selector.startsWith('.')) return this.classNames.has(selector.slice(1));
    const attribute = selector.match(/^\[([\w-]+)(?:="([^"]+)")?\]$/);
    if (!attribute) return selector === this.tagName.toLowerCase();
    const [, name, expected] = attribute;
    const value = name.startsWith('data-')
      ? this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())]
      : this.getAttribute(name);
    return value !== undefined && (expected === undefined || value === expected);
  }
  closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector) || null; }
  querySelectorAll(selector) { const out = []; const visit = node => { for (const child of node.children) { if (child.matches(selector) || selector.split(',').some(part => child.matches(part.trim()))) out.push(child); visit(child); } }; visit(this); return out; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  click() { if (!this.disabled) this.dispatch('click'); }
  dispatch(name, event = {}) {
    event.target ||= this;
    event.preventDefault ||= () => { event.defaultPrevented = true; };
    event.stopPropagation ||= () => { event.cancelBubble = true; };
    this.events[name]?.(event);
    if (!event.cancelBubble) this.parentNode?.dispatch(name, event);
  }
}
function fixture(timers = {}) {
  const body = new Element('body'); const document = { body, activeElement: null, createElement: tag => { const node = new Element(tag); node.ownerDocument = document; return node; }, addEventListener() {} };
  const context = { document, setTimeout, clearTimeout, Date, console, innerWidth: 320, innerHeight: 480, ...timers };
  runInNewContext(source, context);
  return { api: context.SubHubSourceCards, document, body };
}
function card(document, id, traffic = true) {
  const root = document.createElement('div'); root.className = 'sub-source'; root.dataset.id = id;
  const info = document.createElement('div'); info.className = 'sub-source-info'; const actions = document.createElement('div'); actions.className = 'sub-source-actions';
  for (const attr of ['data-editsub', 'data-sync', 'data-delsub']) { const button = document.createElement('button'); button.dataset[attr.slice(5)] = id; button.setAttribute(attr, id); actions.appendChild(button); }
  if (traffic) {
    const meter = document.createElement('div'); meter.className = 'traffic-wrap';
    const track = document.createElement('div'); track.className = 'traffic-bar';
    const label = document.createElement('span'); label.className = 'traffic-text';
    meter.append(track, label); info.appendChild(meter);
  }
  root.append(info, actions); return root;
}
test('health and traffic projection handles missing, stale, expired and over-quota evidence', () => {
  const { api } = fixture(); const now = Date.parse('2026-12-14T00:00:00Z');
  const healthy = api.healthInfo({ last_sync: new Date(now - 3600000).toISOString(), traffic_updated: new Date(now - 3600000).toISOString(), traffic: { total: 100, upload: 10, download: 20, expire: Math.floor((now + 3 * 86400000) / 1000) } }, now);
  assert.equal(healthy.state, 'healthy'); assert.equal(healthy.traffic.percent, 30); assert.equal(healthy.expiryDays, 3);
  assert.equal(api.healthInfo({ traffic: { total: 1, upload: 2, download: 0 } }, now).state, 'attention');
  assert.equal(api.healthInfo({ traffic: { total: 10, upload: 1, download: 1, expire: Math.floor((now - 1) / 1000) } }, now).state, 'expired');
  assert.equal(api.healthInfo({ last_sync: '2026-12-06 08:00:00', traffic_updated: now }, now).state, 'stale');
  assert.equal(api.healthInfo({ last_sync: '2026-12-14 08:00:00' }, now).age, 0);
  assert.equal(api.healthInfo({ last_sync: now, traffic: { total: 100, upload: 0, download: 90 } }, now).label, '流量告急');
  assert.equal(api.trafficInfo({ traffic: { total: 20, upload: -1, download: 8 } }).known, false);
  assert.equal(api.trafficInfo({}).known, false);
});
test('update adds one health badge, expiry detail and menu without duplicating existing traffic', () => {
  const view = fixture(); const box = view.document.createElement('section'); const row = card(view.document, 's1'); box.appendChild(row);
  view.body.appendChild(box);
  view.api.update(box, [{ id: 's1', last_sync: new Date().toISOString(), traffic_updated: new Date().toISOString(), traffic: { total: 100, upload: 10, download: 20 } }], { now: Date.now() });
  assert.equal(row.querySelectorAll('[data-source-card-health]').length, 1); assert.equal(row.querySelectorAll('.traffic-wrap').length, 1); assert.equal(row.querySelectorAll('[data-source-card-menu-trigger]').length, 1); assert.equal(row.getAttribute('role'), 'group');
  assert.equal(row.querySelector('.traffic-bar').getAttribute('aria-valuenow'), '30');
  const trigger = row.querySelector('[data-source-card-menu-trigger]');
  trigger.dispatch('keydown', { key: 'ContextMenu', preventDefault() {} });
  assert.equal(view.body.querySelectorAll('[role="menu"]').length, 1);
  assert.match(view.body.textContent, /编辑来源/);
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  const menu = view.body.querySelector('[role="menu"]');
  menu.dispatch('keydown', { key: 'End' });
  assert.equal(view.document.activeElement.textContent, '删除来源');
  menu.dispatch('keydown', { key: 'Escape' });
  assert.equal(view.document.activeElement, trigger);
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
});
test('context menu reuses existing controls and disables unavailable sync', () => {
  const view = fixture(); const box = view.document.createElement('section'); const row = card(view.document, 's2', false); const sync = row.querySelector('[data-sync]'); sync.disabled = true; box.appendChild(row); let clicked = 0; row.querySelector('[data-editsub]').addEventListener('click', () => { clicked++; });
  view.body.appendChild(box);
  view.api.update(box, [{ id: 's2', traffic: {} }]);
  row.dispatch('contextmenu', { clientX: 312, clientY: 470, preventDefault() {} });
  const menu = view.body.querySelector('[role="menu"]');
  assert.equal(menu.style.left, '128px');
  assert.equal(menu.style.top, '332px');
  const items = menu.querySelectorAll('[role="menuitem"]');
  assert.equal(items.length, 3); assert.equal(items[1].disabled, true);
  items[0].dispatch('click', { preventDefault() {} }); assert.equal(clicked, 1);
});
test('clear removes generated controls and menu state', () => {
  const view = fixture(); const box = view.document.createElement('section'); const row = card(view.document, 's3'); box.appendChild(row);
  view.body.appendChild(box);
  view.api.update(box, [{ id: 's3', traffic: { total: 20, upload: 1, download: 2 } }]);
  row.dispatch('keydown', { key: 'F10', shiftKey: true, preventDefault() {} });
  assert.equal(view.body.querySelector('[role="menu"]').hidden, false);
  view.api.clear();
  assert.equal(view.body.querySelector('[role="menu"]').hidden, true);
  assert.equal(row.querySelectorAll('[data-source-card-health]').length, 0);
  assert.equal(row.querySelectorAll('[data-source-card-menu-trigger]').length, 0);
  assert.equal(row.querySelectorAll('.traffic-wrap').length, 1);
});
test('stationary long press opens the menu, scrolling and clearing the card cancel it', () => {
  let scheduled = null;
  const view = fixture({
    setTimeout(callback, delay) { assert.equal(delay, 560); scheduled = callback; return 1; },
    clearTimeout() { scheduled = null; },
  });
  const box = view.document.createElement('section');
  const row = card(view.document, 's4');
  box.appendChild(row);
  view.body.appendChild(box);
  view.api.update(box, [{ id: 's4' }]);
  const hold = () => row.dispatch('pointerdown', { pointerType: 'touch', clientX: 90, clientY: 160 });
  hold();
  assert.equal(typeof scheduled, 'function');
  row.dispatch('pointermove', { clientX: 90, clientY: 200 });
  assert.equal(scheduled, null);
  hold();
  scheduled();
  const trigger = row.querySelector('[data-source-card-menu-trigger]');
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  trigger.click();
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  hold();
  view.api.clear();
  assert.equal(scheduled, null);
});
test('formatBytes never reveals source identity and uses bounded units', () => { const { api } = fixture(); assert.equal(api.formatBytes(0), '0 B'); assert.equal(api.formatBytes(1024), '1.00 KiB'); assert.equal(api.formatBytes(-1), '未知'); });
