import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const start = app.indexOf('async function copyText(text, btn) {');
const end = app.indexOf('\nfunction btnBusy(', start);
assert.ok(start >= 0 && end > start, 'copyText implementation must remain present');
const source = app.slice(start, end);

function harness(options: {
  writeText?: (text: string) => Promise<void>;
  execCommand?: () => boolean;
  appendError?: Error;
}) {
  const messages: Array<{ text: string; type?: string }> = [];
  const classes: string[] = [];
  let appended = false;
  let removed = false;
  let selected = false;
  const textarea = {
    value: '',
    select() { selected = true; },
    remove() { removed = true; },
  };
  const button = {
    dataset: {} as Record<string, string>,
    innerHTML: '<span>copy</span>',
    classList: { add: (value: string) => classes.push(value), remove: (value: string) => classes.push('removed:' + value) },
  };
  const copyText = runInNewContext('(() => { ' + source + '\nreturn copyText; })()', {
    navigator: { clipboard: { writeText: options.writeText ?? (() => Promise.reject(new Error('clipboard unavailable'))) } },
    document: {
      createElement: (tag: string) => { assert.equal(tag, 'textarea'); return textarea; },
      body: { appendChild: () => { if (options.appendError) throw options.appendError; appended = true; } },
      execCommand: (command: string) => { assert.equal(command, 'copy'); return options.execCommand?.() ?? false; },
    },
    iconHTML: () => '<svg></svg>',
    setTimeout: () => 0,
    toast: (text: string, type?: string) => messages.push({ text, type }),
  }) as (text: string, btn?: typeof button) => Promise<boolean>;
  return { copyText, button, messages, classes, textarea, get appended() { return appended; },
    get removed() { return removed; }, get selected() { return selected; } };
}

test('copyText reports success when the Clipboard API succeeds', async () => {
  let copiedText = '';
  const state = harness({ writeText: async (text) => { copiedText = text; } });

  assert.equal(await state.copyText('synthetic clipboard value', state.button), true);
  assert.equal(copiedText, 'synthetic clipboard value');
  assert.deepEqual(state.messages, [{ text: '已复制到剪贴板', type: undefined }]);
  assert.ok(state.button.innerHTML.includes('已复制'));
  assert.deepEqual(state.classes, ['copied-flash']);
  assert.equal(state.appended, false);
});

test('copyText only reports fallback success when execCommand confirms copying', async () => {
  const success = harness({ execCommand: () => true });
  assert.equal(await success.copyText('fallback value', success.button), true);
  assert.equal(success.textarea.value, 'fallback value');
  assert.equal(success.selected, true);
  assert.equal(success.removed, true);
  assert.deepEqual(success.messages, [{ text: '已复制到剪贴板', type: undefined }]);

  const failure = harness({ execCommand: () => false });
  assert.equal(await failure.copyText('fallback value', failure.button), false);
  assert.equal(failure.removed, true);
  assert.deepEqual(failure.messages, [{ text: '复制失败，请检查浏览器剪贴板权限后重试', type: 'err' }]);
  assert.equal(failure.button.innerHTML, '<span>copy</span>');
  assert.deepEqual(failure.classes, []);
});

test('copyText cleans up the fallback field and reports failure when fallback throws', async () => {
  const fallbackError = harness({ execCommand: () => { throw new Error('blocked'); } });
  assert.equal(await fallbackError.copyText('fallback value', fallbackError.button), false);
  assert.equal(fallbackError.removed, true);
  assert.deepEqual(fallbackError.messages, [{ text: '复制失败，请检查浏览器剪贴板权限后重试', type: 'err' }]);

  const appendError = harness({ appendError: new Error('DOM blocked') });
  assert.equal(await appendError.copyText('fallback value'), false);
  assert.equal(appendError.removed, true);
  assert.deepEqual(appendError.messages, [{ text: '复制失败，请检查浏览器剪贴板权限后重试', type: 'err' }]);
});
