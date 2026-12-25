import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { subscriptionTarget } from '../src/subscription-distribution.ts';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
function section(startMarker: string, endMarker: string) {
  const start = app.indexOf(startMarker);
  const end = app.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'expected ' + startMarker);
  return app.slice(start, end);
}
const source = section('const EXPORT_FORMATS = {', "\n$('#btnCopyLinks').addEventListener") +
  section('function renderTokens() {', "\n$('#btnCreateToken').addEventListener") +
  section("$('#tokenList').addEventListener", '\n/*');
const token = 'sk-synthetic-subscription-token';
const origin = 'https://panel.example.invalid';
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g,
  char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));

function fixture(local = false) {
  const elements = new Map<string, any>();
  const element = (selector: string) => {
    if (!elements.has(selector)) elements.set(selector, {
      value: '', textContent: '', innerHTML: '', href: '', hidden: false, listeners: {} as Record<string, Function>,
      addEventListener(event: string, listener: Function) { this.listeners[event] = listener; },
    });
    return elements.get(selector);
  };
  const state = {
    exportTarget: 'clash', me: { authenticated: true }, summary: { total: 10, lan_ip: '192.168.1.12' },
    tokens: [{ id: 'token-id', token, remark: '<img src=x onerror=alert(1)>', created: '2026-11-29' }],
  };
  const requests: Array<{ path: string; resolve: (value: unknown) => void; reject: (error: Error) => void }> = [];
  const copied: string[] = [];
  const actions = runInNewContext('(() => { ' + source + '\nreturn { refreshPreview, renderTokens }; })()', {
    state, $: element, authEpoch: 0, esc: escapeHtml, isAdmin: () => true,
    location: { origin, hostname: local ? 'localhost' : 'panel.example.invalid', port: local ? '8797' : '' },
    iconHTML: (icon: string) => '<svg data-icon="' + icon + '"></svg>',
    api: (path: string) => new Promise((resolve, reject) => requests.push({ path, resolve, reject })),
    copyText: async (text: string) => { copied.push(text); return true; },
  }) as { refreshPreview: () => Promise<void>; renderTokens: () => void };
  return {
    ...actions, state, element, requests, copied,
    change: (value: string) => element('#exportTarget').listeners.change({ target: { value } }) as Promise<void>,
    copy: (attribute = 'copyurl') => element('#tokenList').listeners.click({
      target: { closest: (selector: string) => selector === '[data-' + attribute + ']'
        ? { dataset: { [attribute]: 'token-id' } } : null },
    }) as Promise<void>,
  };
}

function preview(target: string, name = target + '-group') {
  const structured = target !== 'base64';
  return {
    target,
    info: { proxy_count: 4, group_count: structured ? 1 : 0, countries: structured ? [{ key: 'US' }] : [],
      singbox_skipped: 4, links_skipped: 4, excluded_count: 2 },
    groups: structured ? [{ name, type: target === 'clash' ? 'select' : 'selector', count: 4 }] : [],
  };
}

test('format selection keeps package downloads, subscription links and copied URLs consistent', async () => {
  const view = fixture();
  const formats = [
    ['clash', '', '/api/export/yaml?download=1'],
    ['singbox', '?target=singbox', '/api/export/singbox?download=1'],
    ['base64', '?target=base64', '/api/export/links?format=base64&download=1'],
  ];
  for (const [target, suffix, download] of formats) {
    const pending = view.change(target);
    const request = view.requests.at(-1)!;
    assert.equal(request.path, '/api/preview' + suffix);
    assert.equal(view.element('#btnDownloadYaml').href, download);
    assert.equal(view.element('#clashDnsRow').hidden, target !== 'clash');
    assert.equal(view.element('#exportGroupDetails').hidden, target === 'base64');
    await view.copy();
    const browser = 'Mozilla/5.0 (X11; Linux x86_64; rv:137.0) Gecko/20100101 Firefox/137.0';
    assert.equal(subscriptionTarget(new URL(view.copied.at(-1)!), browser), target);
    const expected = origin + '/sub/' + token + '?target=' + target;
    const html = view.element('#tokenList').innerHTML;
    assert.ok(html.includes('title="' + expected + '"'));
    assert.ok(html.includes('href="' + escapeHtml(expected + '&download=1') + '"'));
    assert.doesNotMatch(html, /data-copyv2ray|<img/);
    assert.match(html, /&lt;img/);
    assert.equal(view.copied.at(-1), expected);
    request.resolve(preview(target));
    await pending;
    assert.match(view.element('#pkgNodes').textContent, /^4 /);
    assert.match(view.element('#pkgNodes').textContent, /2 /);
    assert.equal(view.element('#pkgGroups').textContent.startsWith(target === 'base64' ? '0 ' : '1 '), true);
  }
});

test('rapid format changes discard earlier successful and failed previews', async () => {
  const view = fixture();
  const clash = view.refreshPreview();
  const singbox = view.change('singbox');
  const base64 = view.change('base64');
  view.requests[2].resolve(preview('base64'));
  await base64;
  const expected = view.element('#groupPreview').innerHTML;
  view.requests[1].reject(new Error('old singbox failure'));
  view.requests[0].resolve(preview('clash', 'old-clash-group'));
  await Promise.all([clash, singbox]);
  assert.equal(view.element('#groupPreview').innerHTML, expected);
  assert.doesNotMatch(expected, /old-clash-group|old singbox failure/);
  assert.equal(view.element('#pkgGroups').textContent.startsWith('0 '), true);
});

test('Base64 preview reports unavailable sing-box conversion counts without inventing zero', async () => {
  const view = fixture();
  for (const [count, expected] of [[null, '暂不可用'], [4, '4 个'], [0, '0 个'], [undefined, '0 个']] as const) {
    const pending = view.change('base64');
    const response = preview('base64');
    view.requests.at(-1)!.resolve({ ...response, info: { ...response.info, singbox_skipped: count } });
    await pending;
    assert.equal(view.element('#pkgSingboxSkipped').textContent, expected);
    assert.match(view.element('#pkgNodes').textContent, /^4 /);
    assert.equal(view.element('#pkgLinksSkipped').textContent, '4 个');
    assert.equal(view.element('#pkgGroups').textContent.startsWith('0 '), true);
    assert.doesNotMatch(view.element('#groupPreview').innerHTML, /预览加载失败/);
  }
});

test('a pending preview cannot apply after the selected target changes without a new request', async () => {
  const view = fixture();
  const pending = view.refreshPreview();
  view.state.exportTarget = 'singbox';
  view.element('#groupPreview').innerHTML = 'current selection';
  view.requests[0].resolve(preview('clash', 'outdated-group'));
  await pending;
  assert.equal(view.element('#groupPreview').innerHTML, 'current selection');
});

test('LAN subscriptions use the selected format and invalid choices recover to Clash', async () => {
  const view = fixture(true);
  const singbox = view.change('singbox');
  await view.copy('copylan');
  assert.equal(view.copied.at(-1), 'http://192.168.1.12:8797/sub/' + token + '?target=singbox');
  view.requests[0].resolve(preview('singbox'));
  await singbox;
  const invalid = view.change('unsupported');
  assert.equal(view.state.exportTarget, 'clash');
  assert.equal(view.element('#exportTarget').value, 'clash');
  assert.equal(view.requests[1].path, '/api/preview');
  view.requests[1].resolve(preview('clash'));
  await invalid;
});
