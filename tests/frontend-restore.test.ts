import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const start = app.indexOf("$('#restoreFile').addEventListener('change'");
const end = app.indexOf('/* ---------------- 全局轮询 ---------------- */', start);
assert.ok(start >= 0 && end > start, 'restore upload handler must remain present');
const handler = app.slice(start, end);

test('backup restore posts the original File for Cloudflare-side parsing', () => {
  assert.match(handler, /file\.size\s*>\s*maxSize/);
  assert.match(handler, /const maxSize\s*=\s*32\s*\*\s*1024\s*\*\s*1024/);
  assert.match(handler, /await confirmModal\('恢复备份'/);
  assert.ok(handler.indexOf("await confirmModal('恢复备份'") < handler.indexOf("await api('/api/restore'"),
    'confirmation must precede upload');
  assert.match(handler, /await api\('\/api\/restore',\s*\{[\s\S]*?method:\s*'POST'/);
  assert.match(handler, /headers:\s*\{\s*'Content-Type':\s*'application\/json'\s*\}/);
  assert.match(handler, /body:\s*file\s*,/);
  assert.doesNotMatch(handler, /file\.text\s*\(|JSON\.parse\s*\(/);
});
