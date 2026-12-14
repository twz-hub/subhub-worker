import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-components.js', import.meta.url), 'utf8');

class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.events = {}; this.textContent = ''; this.className = ''; }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.children.push(child); return child; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener(name, callback) { this.events[name] = callback; }
}

function components() {
  const context = { document: { createElement: tag => new Element(tag) } };
  context.globalThis = context;
  runInNewContext(source, context);
  return context.SubHubPanelComponents;
}

test('text components use textContent and reject arbitrary element names', () => {
  const ui = components();
  const status = ui.status('<img src=x onerror=alert(1)>', 'error');
  assert.equal(status.textContent, '<img src=x onerror=alert(1)>');
  assert.equal(status.children.length, 0);
  assert.equal(status.attributes.role, 'alert');
  assert.equal(status.attributes['aria-live'], 'assertive');
  assert.throws(() => ui.element('script', 'bad'), /Unsupported panel component element/);
});

test('empty state has accessible optional action and safely renders copy', () => {
  const ui = components(); let actions = 0;
  const empty = ui.emptyState({ title: '<b>Nothing</b>', description: 'Try again', actionLabel: 'Retry', onAction: () => actions++ });
  assert.equal(empty.attributes['aria-label'], '<b>Nothing</b>');
  assert.equal(empty.children[0].textContent, '<b>Nothing</b>');
  assert.equal(empty.children[0].children.length, 0);
  assert.equal(empty.children[2].type, 'button');
  empty.children[2].events.click();
  assert.equal(actions, 1);
  const unnamed = ui.emptyState({ actionLabel: 'No callback' });
  assert.equal(unnamed.children.length, 0);
  assert.equal(unnamed.attributes.role, undefined);
});

test('metrics expose bounded semantic groups, unknown values and safe tone classes', () => {
  const ui = components();
  const group = ui.metrics([{ label: 'Available', value: 0, note: 'Current' }, { label: 'Unknown', value: null, tone: 'hostile' }, null], 'Summary');
  assert.equal(group.attributes.role, 'group');
  assert.equal(group.attributes['aria-label'], 'Summary');
  assert.equal(group.children.length, 2);
  assert.equal(group.children[0].children[1].textContent, '0');
  assert.equal(group.children[1].children[1].textContent, '—');
  assert.equal(group.children[1].className, 'panel-ui-metric panel-ui-metric--neutral');
  assert.equal(ui.metrics(Array.from({ length: 30 }, () => ({}))).children.length, 12);
  assert.equal(ui.metrics([]).attributes.role, undefined);
});
