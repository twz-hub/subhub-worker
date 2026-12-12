import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/health-trends-api.js', import.meta.url), 'utf8');
class Element {
  children = []; attributes = {}; events = {}; hidden = false; value = ''; _text = '';
  constructor(tag) { this.tag = tag; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(' '); }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; this._text = ''; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  addEventListener(key, callback) { this.events[key] = callback; }
  remove() {}
}
function view() {
  const window = {};
  runInNewContext(script, { window, document: { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag) }, Date, setInterval() { throw new Error('polling is forbidden'); } });
  return window.SubHubHealthTrends;
}
function data(days = 7) {
  const buckets = Array.from({ length: days }, (_, index) => ({ day: `2026-12-${String(index + 1).padStart(2, '0')}`, samples: 4, successes: index < Math.floor(days / 2) ? 2 : 4, failures: index < Math.floor(days / 2) ? 2 : 0, rate: index < Math.floor(days / 2) ? 50 : 100, latency: 20 }));
  return { buckets };
}

test('comparison uses complete equal windows and weighted rates', () => {
  const result = view().comparison(data());
  assert.equal(result.width, 3);
  assert.equal(result.previous.samples, 12);
  assert.equal(result.previous.rate, 50);
  assert.equal(result.recent.samples, 12);
  assert.equal(result.recent.rate, 100);
  assert.equal(result.delta, 50);
  assert.equal(result.previous.through, '2026-12-03');
  assert.equal(result.recent.from, '2026-12-04');
});

test('one-day window reports no comparison instead of inventing evidence', () => {
  const result = view().comparison(data(1));
  assert.equal(result.width, 0);
  assert.equal(result.previous.rate, null);
  assert.equal(result.recent.rate, null);
  assert.equal(result.delta, null);
});

test('comparison remains unknown when a period has fewer than three samples', () => {
  const value = data();
  value.buckets[0].samples = 1; value.buckets[0].successes = 1; value.buckets[0].failures = 0;
  value.buckets[1].samples = 1; value.buckets[1].successes = 0; value.buckets[1].failures = 1;
  value.buckets[2].samples = 0; value.buckets[2].successes = 0; value.buckets[2].failures = 0;
  const result = view().comparison(value);
  assert.equal(result.previous.samples, 2);
  assert.equal(result.previous.rate, null);
  assert.equal(result.recent.rate, 100);
  assert.equal(result.delta, null);
});

test('14- and 30-day windows omit the partial day and report compared dates across empty buckets', () => {
  for (const days of [14, 30]) {
    const value = data(days);
    value.buckets[4] = { day: value.buckets[4].day, samples: 0, successes: 0, failures: 0, rate: null, latency: null };
    const result = view().comparison(value);
    const width = Math.floor((days - 1) / 2);
    assert.equal(result.width, width);
    assert.equal(result.previous.from, value.buckets[1].day);
    assert.equal(result.previous.through, value.buckets[width].day);
    assert.equal(result.recent.from, value.buckets[width + 1].day);
    assert.equal(result.recent.through, value.buckets[width * 2].day);
    assert.equal(result.previous.samples, (width - 1) * 4);
  }
});
