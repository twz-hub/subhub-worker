import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const workflow = readFileSync(new URL('../.github/workflows/verify.yml', import.meta.url), 'utf8');

test('admin panel and personal workspace assets and routes coexist after merge', () => {
  for (const asset of ['panel-accessibility.css', 'mobile-ux.css']) {
    assert.match(html, new RegExp(`<link rel="stylesheet" href="/${asset}">`));
  }
  for (const asset of ['node-workspace.js', 'command-palette.js', 'panel-deferred-assets.js', 'app.js']) {
    assert.match(html, new RegExp(`<script defer src="/${asset}"></script>`));
  }
  assert.match(readFileSync(new URL('../static/panel-deferred-assets.js', import.meta.url), 'utf8'), /userWorkspace:.*script: 'user-workspace', style: 'user-workspace'/);
  assert.match(readFileSync(new URL('../static/personal-download.js', import.meta.url), 'utf8'), /window\.SubHubPersonalDownload/);
  for (const page of ['dashboard', 'nodes', 'import', 'sub', 'settings', 'my-home', 'my-subscription', 'my-nodes', 'my-tools', 'my-account']) {
    assert.match(html, new RegExp(`data-page="${page}"`));
  }
  assert.match(app, /function bindUserWorkspace\(\)/);
  assert.match(app, /loadAsset\('userWorkspace'\)/);
  assert.match(app, /window\.SubHubUserWorkspace\?\.clear\(\)/);
  assert.match(app, /window\.SubHubUserWorkspace\?\.sync\?\.\(\)/);
  assert.match(app, /globalThis\.SubHubCommandPalette\?\.mount\(/);
  assert.match(app, /globalThis\.SubHubPanelDashboardV2\?\.mount\(/);
  const shortcutSource = app.slice(app.indexOf('/* 数字键 1-5'), app.indexOf('/* Escape only'));
  const maps = shortcutSource.match(/const map = admin\s*\?\s*\{([^}]+)\}\s*:\s*\{([^}]+)\}/);
  assert.ok(maps, 'page shortcut maps remain explicit for both account roles');
  const pagesInMap = source => [...source.matchAll(/'([1-5])': '([^']+)'/g)]
    .sort(([left], [right]) => Number(left) - Number(right)).map(([, , page]) => page);
  const pagesInNavigation = role => [...html.matchAll(new RegExp(`<button class="[^"]*\\b${role}\\b[^"]*" data-page="([^"]+)"`, 'g'))]
    .map(([, page]) => page);
  assert.deepEqual(pagesInMap(maps[1]), pagesInNavigation('role-admin-only'));
  assert.deepEqual(pagesInMap(maps[2]), pagesInNavigation('role-user-only'));
});

test('verification workflow keeps manual dispatch (push trigger allowed on mirrors)', () => {
  assert.match(workflow, /^on:\s*\n(?:\s+.*\n)*?\s+workflow_dispatch:/m);
  assert.doesNotMatch(workflow, /^\s+pull_request:/m);
});
