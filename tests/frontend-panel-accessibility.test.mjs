import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-accessibility.js', import.meta.url), 'utf8');
function fixture() {
  const element = () => ({ hidden: false, isConnected: true, children: [], attributes: {}, events: {}, textContent: '',
    setAttribute(key, value) { this.attributes[key] = value; }, closest() { return this.ancestorHidden ? {} : null; },
    replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); }, prepend(child) { this.children.unshift(child); },
    addEventListener(key, callback) { this.events[key] = callback; }, focus() { document.activeElement = this; }, remove() { this.isConnected = false; } });
  const heading = element(), section = element(), body = element(); section.querySelector = () => heading;
  let authorized = true, epoch = 1, page = 'nodes', language = 'zh-CN'; const dialogs = [];
  const document = { body, activeElement: null, createElement: element, getElementById: id => id === 'page-nodes' ? section : null, querySelectorAll: () => dialogs };
  const context = { document, window: {}, SubHubI18n: { getLang: () => language }, fetch() { assert.fail('no requests'); } };
  runInNewContext(source, context);
  const api = context.window.SubHubPanelAccessibility;
  api.bind({ authorized: () => authorized, epoch: () => epoch, getPage: () => page }); api.mount(body);
  return { api, body, section, heading, document, dialogs, element, setAllowed(value) { authorized = value; }, setEpoch(value) { epoch = value; }, setPage(value) { page = value; }, setLanguage(value) { language = value; } };
}

test('skip navigation focuses visible current heading only on explicit action', () => {
  const view = fixture(), root = view.body.children[0];
  assert.equal(view.document.activeElement, null);
  assert.match(root.children[1].textContent, /节点工作区/);
  root.children[0].events.click();
  assert.equal(view.document.activeElement, view.heading);
  assert.equal(view.heading.attributes.tabindex, '-1');
  assert.equal(root.children[0].attributes['aria-controls'], 'page-nodes');
});

test('hidden pages, invalid routes and visible dialogs block skip focus', () => {
  const view = fixture(); view.section.hidden = true;
  assert.equal(view.api.jump(), false);
  view.section.hidden = false; view.dialogs.push(view.element());
  assert.equal(view.api.jump(), false);
  view.dialogs[0].hidden = true;
  assert.equal(view.api.jump(), true);
  view.document.activeElement = null; view.setPage('../secret'); view.api.update();
  assert.equal(view.api.jump(), false);
  assert.equal(view.document.activeElement, null);
  assert.equal(view.body.children[0].hidden, true);
});

test('session loss clears context and stale skip handlers cannot focus new account', () => {
  const view = fixture(), root = view.body.children[0], previous = root.children[0];
  view.setEpoch(2); previous.events.click(); assert.equal(view.document.activeElement, null);
  view.api.update(); previous.events.click(); assert.equal(view.document.activeElement, null);
  view.setAllowed(false); view.api.update();
  assert.equal(root.children.length, 0); assert.equal(root.hidden, true);
  assert.equal(view.api.jump(), false);
});

test('language update announces translated page without moving focus or replacing active skip control', () => {
  const view = fixture(), root = view.body.children[0], button = root.children[0];
  view.document.activeElement = button; view.setLanguage('en'); view.api.update();
  assert.equal(view.document.activeElement, button);
  assert.equal(root.children[0], button);
  assert.match(button.textContent, /Skip navigation/);
  assert.equal(root.children[1].textContent, 'Current page: Node workspace');
  view.heading.hidden = true; view.api.jump(); assert.equal(view.document.activeElement, view.section);
});

test('skip control has visible focus, touch dimensions and reduced-motion support', () => {
  const css = readFileSync(new URL('../static/panel-accessibility.css', import.meta.url), 'utf8');
  assert.match(css, /min-height:44px/); assert.match(css, /:focus\{transform:none/); assert.match(css, /prefers-reduced-motion/);
});
