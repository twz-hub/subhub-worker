import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../static/style.css', import.meta.url), 'utf8');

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
    const foreground = luminance(tokens.get('--text-faint'));
    for (const surface of ['--bg', '--panel', '--panel-strong']) {
      const background = luminance(tokens.get(surface));
      const ratio = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
      assert.ok(ratio >= 4.5, `${selector} ${surface}: ${ratio.toFixed(2)}:1`);
    }
  }
});
