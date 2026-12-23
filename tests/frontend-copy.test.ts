import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const start = app.indexOf('async function copyText(text, btn) {');
const end = app.indexOf('\nfunction remoteHttpAvailable(', start);
assert.ok(start >= 0 && end > start, 'copyText implementation must remain present');
const source = app.slice(start, end);

function harness(options: {
  writeText?: (text: string) => Promise<void>;
  execCommand?: () => boolean;
  appendError?: Error;
  boundary?: { token: () => string; check: (owner: string) => boolean };
}) {
  const messages: Array<{ text: string; type?: string }> = [];
  const classes: string[] = [];
  const attributes = new Map<string, string>();
  const timers = new Map<number, () => void>();
  const allTimers = new Map<number, () => void>();
  let nextTimer = 0;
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
    disabled: false,
    innerHTML: '<span>copy</span>',
    style: { inlineSize: '', blockSize: '' }, offsetWidth: 96, offsetHeight: 38,
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    getAttribute: (name: string) => attributes.get(name) ?? null,
    removeAttribute: (name: string) => attributes.delete(name),
    hasAttribute: (name: string) => attributes.has(name),
    classList: { contains: (_value: string) => false,
      add: (value: string) => classes.push(value), remove: (value: string) => classes.push('removed:' + value) },
  };
  const actions = runInNewContext('(() => { let authEpoch = 0; ' + source + '\nreturn { copyText, btnBusy, expire() { authEpoch++; } }; })()', {
    navigator: { clipboard: { writeText: options.writeText ?? (() => Promise.reject(new Error('clipboard unavailable'))) } },
    document: {
      createElement: (tag: string) => { assert.equal(tag, 'textarea'); return textarea; },
      body: { appendChild: () => { if (options.appendError) throw options.appendError; appended = true; } },
      execCommand: (command: string) => { assert.equal(command, 'copy'); return options.execCommand?.() ?? false; },
    },
    iconHTML: () => '<svg></svg>',
    SubHubSessionBoundary: options.boundary,
    setTimeout: (callback: () => void) => { const id = ++nextTimer; timers.set(id, callback); allTimers.set(id, callback); return id; },
    clearTimeout: (id: number) => timers.delete(id),
    toast: (text: string, type?: string) => messages.push({ text, type }),
  }) as { copyText: (text: string, btn?: typeof button) => Promise<boolean>;
    btnBusy: (btn: typeof button, busy: boolean, label?: string) => void; expire: () => void };
  return { ...actions, button, messages, classes, textarea, timers, allTimers, attributes, get appended() { return appended; },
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

test('repeated copying keeps the original label and ignores an expired feedback timer', async () => {
  const view = harness({ writeText: async () => {} });
  view.button.style.inlineSize = '8rem';
  view.button.setAttribute('aria-label', 'Copy subscription');
  await view.copyText('first', view.button);
  const firstTimer = [...view.timers.keys()][0];
  assert.equal(view.button.style.inlineSize, '96px');
  assert.equal(view.button.style.blockSize, '38px');
  await view.copyText('second', view.button);
  assert.equal(view.timers.has(firstTimer), false);
  view.allTimers.get(firstTimer)!();
  assert.match(view.button.innerHTML, /已复制/);
  [...view.timers.values()][0]();
  assert.equal(view.button.innerHTML, '<span>copy</span>');
  assert.equal(view.button.style.inlineSize, '8rem');
  assert.equal(view.button.style.blockSize, '');
  assert.equal(view.button.getAttribute('aria-label'), 'Copy subscription');
  assert.equal(view.button.dataset.html, undefined);
});

test('failed repeated copy removes stale success without showing a new success state', async () => {
  let calls = 0;
  const view = harness({ writeText: async () => { if (++calls > 1) throw new Error('denied'); } });
  await view.copyText('first', view.button);
  assert.equal(await view.copyText('second', view.button), false);
  assert.equal(view.button.innerHTML, '<span>copy</span>');
  assert.equal(view.button.style.inlineSize, '');
  assert.equal(view.timers.size, 0);
  assert.equal(view.messages.at(-1)?.type, 'err');
});

test('clipboard completions from an older attempt or expired session cannot overwrite the current state', async () => {
  const pending: Array<() => void> = [];
  const view = harness({ writeText: () => new Promise<void>(resolve => pending.push(resolve)) });
  const first = view.copyText('first', view.button);
  const second = view.copyText('second', view.button);
  pending[1]();
  await second;
  pending[0]();
  await first;
  assert.equal(view.messages.length, 1);
  assert.equal(view.timers.size, 1);
  const expired = view.copyText('expired', view.button);
  view.expire();
  pending[2]();
  await expired;
  assert.equal(view.messages.length, 1);
  assert.equal(view.button.innerHTML, '<span>copy</span>');
});

test('a shared session change blocks a rejected clipboard fallback before execCommand', async () => {
  let release: ((reason?: Error) => void) | undefined;
  let marker = 'first';
  let execCalls = 0;
  const view = harness({
    writeText: () => new Promise<void>((_resolve, reject) => { release = reject; }),
    execCommand: () => { execCalls++; return true; },
    boundary: { token: () => 'first', check: owner => owner === marker },
  });
  const pending = view.copyText('stale value', view.button);
  marker = 'second';
  release?.(new Error('clipboard denied'));
  assert.equal(await pending, false);
  assert.equal(execCalls, 0);
  assert.equal(view.appended, false);
  assert.deepEqual(view.messages, []);
});

test('busy state preserves original dimensions and label across repeated updates and copy feedback', async () => {
  const view = harness({ writeText: async () => {} });
  view.button.dataset.html = 'unrelated existing data';
  await view.copyText('value', view.button);
  const staleCopyTimer = [...view.allTimers.values()][0];
  view.btnBusy(view.button, true, 'Saving');
  assert.equal(view.button.disabled, true);
  assert.equal(view.button.getAttribute('aria-busy'), 'true');
  assert.equal(view.button.getAttribute('aria-label'), 'Saving');
  assert.equal(view.button.style.inlineSize, '96px');
  view.btnBusy(view.button, true, 'Still saving');
  staleCopyTimer();
  assert.match(view.button.innerHTML, /Still saving/);
  view.btnBusy(view.button, false);
  assert.equal(view.button.innerHTML, '<span>copy</span>');
  assert.equal(view.button.disabled, false);
  assert.equal(view.button.getAttribute('aria-busy'), null);
  assert.equal(view.button.getAttribute('aria-label'), null);
  assert.equal(view.button.style.inlineSize, '');
  assert.equal(view.button.style.blockSize, '');
  assert.equal(view.button.dataset.html, 'unrelated existing data');
});

test('icon-only actions keep visual feedback within the existing icon footprint', async () => {
  const view = harness({ writeText: async () => {} });
  view.button.classList.contains = value => value === 'icon-btn';
  view.button.setAttribute('aria-label', 'Refresh');
  view.btnBusy(view.button, true);
  assert.match(view.button.innerHTML, /class="spin"/);
  assert.doesNotMatch(view.button.innerHTML, /button-feedback-label/);
  assert.equal(view.button.getAttribute('aria-label'), '处理中…');
  view.btnBusy(view.button, false);
  assert.equal(view.button.getAttribute('aria-label'), 'Refresh');
  await view.copyText('value', view.button);
  assert.equal(view.button.innerHTML, '<svg></svg>');
  assert.equal(view.button.getAttribute('aria-label'), '已复制');
});
