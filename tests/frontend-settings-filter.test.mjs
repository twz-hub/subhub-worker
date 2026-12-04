import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');

test('settings categories filter existing sections and restore them all', () => {
  const buttons = Array.from(html.matchAll(/data-category="(.*?)"/g), ([, category]) => ({
    dataset: { category }, setAttribute(name, value) { this[name] = value; },
  }));
  const sections = Array.from(html.matchAll(/data-settings-section="(.*?)"/g), ([, settingsSection]) => ({ dataset: { settingsSection } }));
  const filter = runInNewContext(app.slice(app.indexOf('function setSettingsCategory'), app.indexOf("$('#settingsFilter').addEventListener")) + '; setSettingsCategory', {
    $$: selector => selector.includes('data-category') ? buttons : sections,
  });
  for (const category of ['access', 'runtime', 'data', 'all']) {
    filter(category);
    assert.deepEqual(buttons.filter(b => b['aria-pressed'] === 'true').map(b => b.dataset.category), [category]);
    const visible = sections.filter(s => !s.hidden);
    assert.ok(visible.length);
    if (category === 'all') assert.equal(visible.length, sections.length);
    else assert.deepEqual([...new Set(visible.map(s => s.dataset.settingsSection))], [category]);
  }
});
