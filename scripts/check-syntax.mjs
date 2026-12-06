import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = ['static', 'scripts', 'tests'].flatMap(directory =>
  readdirSync(join(root, directory), { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.m?js$/.test(entry.name))
    .map(entry => join(directory, entry.name))).sort();

for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', join(root, file)], {
    cwd: root, stdio: 'inherit', windowsHide: true, timeout: 30000,
  });
  if (result.error || result.status !== 0) {
    console.error(`Syntax check failed: ${file}`);
    process.exit(1);
  }
}
console.log(`Syntax checks passed: ${files.length} JavaScript files.`);
