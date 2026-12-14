import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { tsImport } from 'tsx/esm/api';

const usage = 'node scripts/verify-negotiation-archive.mjs --input FILE --sha256 HEX';

function readArchive(path, limit) {
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > limit) throw new Error();
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const length = readSync(descriptor, bytes, offset, bytes.length - offset, null);
      if (!length) break;
      offset += length;
    }
    if (offset !== stat.size) throw new Error();
    return bytes.subarray(0, offset);
  } finally {
    closeSync(descriptor);
  }
}

async function verify(args) {
  let options;
  try {
    const flags = { type: 'string', multiple: true };
    options = parseArgs({ args, options: { input: flags, sha256: flags } }).values;
    if (options.input?.length !== 1 || !options.input[0] || options.sha256?.length !== 1 ||
        !/^[a-f0-9]{64}$/i.test(options.sha256[0])) throw new Error();
  } catch {
    return { ok: false, error: 'INVALID_ARGUMENTS', usage };
  }
  const verifier = await tsImport('../src/verify-negotiation-archive.ts', import.meta.url);
  let bytes;
  try {
    bytes = readArchive(options.input[0], verifier.ARCHIVE_DOWNLOAD_MAX_BYTES);
  } catch {
    return { ok: false, error: 'UNREADABLE_OR_OVERSIZED_ARCHIVE' };
  }
  return verifier.verifyNegotiationArchive(bytes, options.sha256[0]);
}

const report = await verify(process.argv.slice(2)).catch(() => ({ ok: false, error: 'VERIFICATION_FAILED' }));
console.log(JSON.stringify(report));
process.exitCode = report.ok ? 0 : report.error ? 2 : 1;
