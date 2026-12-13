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
  return { buckets, generatedAt: `2026-12-${String(days).padStart(2, '0')}T18:00:00.000Z` };
}

test('coverage distinguishes low sample days, complete failures and missing runs, excluding the partial day', () => {
  const sample = data();
  sample.buckets = [0, 1, 3, 2, 0, 0, 0].map((samples, index) => ({ day: sample.buckets[index].day, samples, successes: 0, failures: samples, rate: samples ? 0 : null }));
  assert.deepEqual({ ...view().coverage(sample), gap: { ...view().coverage(sample).gap } }, {
    total: 6, measured: 1, sparse: 2, missing: 3, gap: { length: 2, from: '2026-12-05', through: '2026-12-06' },
  });
});

test('coverage neither invents a gap nor counts a partial day', () => {
  const api = view();
  for (const days of [1, 7, 14, 30]) {
    assert.deepEqual({ ...api.coverage(data(days)) }, { total: days - 1, measured: days - 1, sparse: 0, missing: 0, gap: null });
  }
});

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

test('daily signal compares first and last adequately sampled day only', () => {
  const value = data();
  value.buckets[0].rate = null; value.buckets[0].samples = 2;
  value.buckets[1].rate = 25; value.buckets[1].samples = 4;
  value.buckets[2].rate = null; value.buckets[2].samples = 0;
  value.buckets[3].rate = 75; value.buckets[3].samples = 4;
  for (const bucket of value.buckets.slice(4, 6)) { bucket.rate = null; bucket.samples = 2; }
  value.buckets[6].rate = 100; value.buckets[6].samples = 4;
  const result = view().dailySignal(value);
  assert.equal(result.from, '2026-12-02');
  assert.equal(result.through, '2026-12-04');
  assert.equal(result.delta, 50);
  assert.equal(result.days, 2);
});

test('daily signal excludes generatedAt UTC day even when it has sufficient samples', () => {
  const value = data();
  value.buckets[0].rate = 20; value.buckets[0].samples = 4;
  for (const bucket of value.buckets.slice(1, 5)) { bucket.rate = null; bucket.samples = 2; }
  value.buckets[5].rate = 100; value.buckets[5].samples = 4;
  value.buckets[6].rate = 100; value.buckets[6].samples = 20;
  const result = view().dailySignal(value);
  assert.equal(result.through, '2026-12-06');
  assert.equal(result.delta, 80);
});

test('daily signal with fewer than two sampled days reports unknown', () => {
  const value = data();
  for (const bucket of value.buckets) { bucket.samples = 2; bucket.rate = 100; }
  assert.deepEqual({ ...view().dailySignal(value) }, { from: null, through: null, delta: null, days: 0 });
});

test('daily extremes compare only complete days with enough samples and retain earliest ties', () => {
  const value = data();
  value.buckets[0].rate = 50;
  value.buckets[1].rate = 100;
  value.buckets[2].rate = 100;
  value.buckets[3].samples = 2; value.buckets[3].rate = 0;
  value.buckets[6].rate = 0;
  const result = view().dailyExtremes(value);
  assert.equal(result.days, 5);
  assert.equal(result.best.day, '2026-12-02');
  assert.equal(result.worst.day, '2026-12-01');
});

test('daily extremes remain unavailable with fewer than two adequately sampled complete days', () => {
  const value = data();
  for (const bucket of value.buckets) { bucket.samples = 0; bucket.rate = null; }
  value.buckets[0].samples = 4; value.buckets[0].rate = 100;
  value.buckets[6].samples = 40; value.buckets[6].rate = 0;
  assert.deepEqual({ ...view().dailyExtremes(value) }, { days: 1, best: null, worst: null });
});

test('latency series preserves missing observations and never merges them with success rate', () => {
  const value = data();
  value.buckets[1].latency = null;
  const result = view().latencySeries(value);
  assert.equal(result.length, value.buckets.length);
  assert.deepEqual({ ...result[1] }, { day: '2026-12-02', latency: null, samples: 4, successes: 2 });
  assert.equal(result[0].latency, 20);
});

test('latency point descriptions do not mislabel success counts as latency sample counts', () => {
  const point = { day: '2026-12-04', latency: 25, samples: 8, successes: 6 };
  assert.equal(view().latencyPointDescription(point), '2026-12-04 · 25 ms');
});
