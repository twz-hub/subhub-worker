import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../static/style.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');

function luminance(hex) {
  const value = hex.length === 4 ? '#' + [...hex.slice(1)].map(channel => channel + channel).join('') : hex;
  const channels = value.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

test('effective faint text meets normal-text contrast on every solid theme surface', () => {
  for (const selector of [':root', 'body.light']) {
    const tokens = new Map();
    const pattern = new RegExp('(?:^|\\n)' + selector.replace('.', '\\.') + '\\s*\\{([^}]+)\\}', 'g');
    for (const match of css.matchAll(pattern)) {
      for (const token of match[1].matchAll(/(--[\w-]+):\s*(#[\da-f]{3}(?:[\da-f]{3})?)\s*;/gi)) tokens.set(token[1], token[2]);
    }
    for (const textToken of ['--text', '--text-dim', '--text-faint']) {
      const foreground = luminance(tokens.get(textToken));
      for (const surface of ['--bg', '--panel', '--panel-strong']) {
        const background = luminance(tokens.get(surface));
        const ratio = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
        assert.ok(ratio >= 4.5, `${selector} ${textToken} on ${surface}: ${ratio.toFixed(2)}:1`);
      }
    }
  }
});

test('static ARIA ID references resolve to unique nonempty elements', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'static element IDs must be unique');
  const available = new Set(ids);
  for (const attribute of ['aria-controls', 'aria-describedby', 'aria-labelledby']) {
    for (const match of html.matchAll(new RegExp(attribute + '=\"([^\"]*)\"', 'g'))) {
      const references = match[1].trim().split(/\s+/).filter(Boolean);
      assert.ok(references.length, `${attribute} must not be empty`);
      for (const reference of references) assert.ok(available.has(reference), `${attribute} references missing #${reference}`);
    }
  }
});

test('shared prompt input is named and described by its current dialog content', () => {
  const prompt = html.match(/<input\b[^>]*\bid="modalInput"[^>]*>/)?.[0];
  assert.ok(prompt);
  assert.match(prompt, /\baria-labelledby="modalTitle"/);
  assert.match(prompt, /\baria-describedby="modalBody"/);
});

test('base stylesheet omits unused legacy status and icon selectors', () => {
  assert.doesNotMatch(css, /\.(?:ok-text|bad-text|ic-lg|auth-logo)(?![\w-])/);
});

test('static keyboard order avoids positive tabindex and icon-only buttons have names', () => {
  assert.doesNotMatch(html, /\btabindex="[1-9]\d*"/);
  for (const match of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
    const attributes = match[1];
    const visibleText = match[2].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    assert.ok(/\baria-label=|\btitle=/.test(attributes) || visibleText, `button requires an accessible name: ${match[0].slice(0, 120)}`);
  }
  assert.match(css, /:where\(a\[href\], button, input, select, textarea, summary, \[tabindex\]\):focus-visible\s*\{[^}]*outline:/);
  assert.match(css, /\.card-foot > label\.btn:has\(> #restoreFile:focus-visible\)\s*\{[^}]*outline:/);
});

test('static tabs and tab panels have reciprocal accessible relationships', () => {
  const tabs = [...html.matchAll(/<[^>]+\brole="tab"[^>]*>/g)];
  const panels = [...html.matchAll(/<[^>]+\brole="tabpanel"[^>]*>/g)];
  assert.ok(tabs.length > 0);
  assert.equal(tabs.length, panels.length);
  const attributes = tag => Object.fromEntries([...tag.matchAll(/\b([\w-]+)="([^"]*)"/g)].map(match => [match[1], match[2]]));
  const tabById = new Map(tabs.map(match => { const attrs = attributes(match[0]); return [attrs.id, attrs]; }));
  const panelById = new Map(panels.map(match => { const attrs = attributes(match[0]); return [attrs.id, attrs]; }));
  for (const [, tab] of tabById) {
    assert.ok(['true', 'false'].includes(tab['aria-selected']), `tab #${tab.id} must expose selection state`);
    const panel = panelById.get(tab['aria-controls']);
    assert.ok(panel, `tab #${tab.id} must control an existing tab panel`);
    assert.equal(panel['aria-labelledby'], tab.id, `panel #${panel.id} must reference its tab`);
  }
});
