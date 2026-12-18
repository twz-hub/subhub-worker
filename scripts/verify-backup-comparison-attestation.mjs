import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { verifyBackupComparisonEvidenceAttestationWithManifest,
  verifyBackupComparisonEvidenceAttestationWithoutManifest } from '../src/backup-comparison-evidence-signature.ts';

const attestationLimit = 256 * 1024;
const manifestLimit = 32 * 1024;

function optionsFrom(args) {
  const options = { '--allow-unsigned': false };
  for (let index = 0; index < args.length; index++) {
    const key = args[index];
    if (key === '--allow-unsigned') {
      if (options[key]) throw new Error('Usage: node --import tsx scripts/verify-backup-comparison-attestation.mjs --attestation <file> [--keys <file> --pin <sha256>] [--allow-unsigned]');
      options[key] = true;
      continue;
    }
    const value = args[index + 1];
    if (!['--attestation', '--keys', '--pin'].includes(key) || !value || options[key]) {
      throw new Error('Usage: node --import tsx scripts/verify-backup-comparison-attestation.mjs --attestation <file> [--keys <file> --pin <sha256>] [--allow-unsigned]');
    }
    options[key] = value;
    index++;
  }
  if (!options['--attestation'] || Boolean(options['--keys']) !== Boolean(options['--pin'])) {
    throw new Error('Usage: node --import tsx scripts/verify-backup-comparison-attestation.mjs --attestation <file> [--keys <file> --pin <sha256>] [--allow-unsigned]');
  }
  if (options['--pin'] && !/^[a-f0-9]{64}$/u.test(options['--pin'])) throw new Error('Pinned fingerprint must be 64 lowercase hex characters.');
  return options;
}

function readBounded(path, maximumBytes, label) {
  const absolutePath = resolve(path);
  const size = statSync(absolutePath).size;
  if (size < 1 || size > maximumBytes) throw new Error(`${label} exceeds its ${maximumBytes}-byte limit.`);
  return readFileSync(absolutePath, 'utf8');
}

async function main(args) {
  const options = optionsFrom(args);
  const attestationText = readBounded(options['--attestation'], attestationLimit, 'Attestation');
  const parsedAttestation = JSON.parse(attestationText);
  const isSigned = parsedAttestation && typeof parsedAttestation === 'object' && !Array.isArray(parsedAttestation) &&
    Object.hasOwn(parsedAttestation, 'signature');
  if (isSigned && !options['--keys']) throw new Error('Signed attestation requires --keys and a pinned --pin fingerprint.');
  if (!isSigned && options['--keys']) throw new Error('Trusted key verification requires a signed attestation; signature is missing.');
  if (!isSigned && !options['--allow-unsigned']) throw new Error('Unsigned attestation requires explicit --allow-unsigned; signature stripping cannot be detected without trusted metadata.');
  const result = isSigned && options['--keys']
    ? await verifyBackupComparisonEvidenceAttestationWithManifest(parsedAttestation,
      readBounded(options['--keys'], manifestLimit, 'Trusted key manifest'))
    : await verifyBackupComparisonEvidenceAttestationWithoutManifest(parsedAttestation);
  if (isSigned && options['--pin'] && result.signerKeyFingerprint !== options['--pin']) {
    throw new Error('Signer fingerprint does not match the pinned fingerprint.');
  }
  const output = { integrity: result.integrity, authenticity: result.authenticity,
    reasons: result.reasons, verifiedEntries: result.verifiedEntries, retainedEntries: result.retainedEntries,
    signerKeyId: result.signerKeyId, signerKeyDisposition: result.signerKeyDisposition,
    signerKeyFingerprint: result.signerKeyFingerprint };
  console.log(JSON.stringify(output));
  if (result.integrity === 'invalid' || result.authenticity === 'invalid' ||
      result.authenticity === 'unknown_key' || isSigned && result.authenticity !== 'verified') return 1;
  return result.integrity === 'partial' ? 2 : 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Attestation verification failed.');
  process.exitCode = 1;
}
