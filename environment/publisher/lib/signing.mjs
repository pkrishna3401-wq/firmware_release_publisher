import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PATHS } from './config.mjs';

// UTF-8 JSON, keys listed in sorted order, no insignificant whitespace.
export function canonicalDescriptor(bundleId, artifactCount, totalBytes) {
  return JSON.stringify({
    artifact_count: artifactCount,
    bundle_id: bundleId,
    total_bytes: totalBytes,
  });
}

export function signDetached(descriptorBytes) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-publisher-'));
  const descriptorFile = path.join(scratch, 'descriptor.bin');
  try {
    fs.writeFileSync(descriptorFile, descriptorBytes);
    return execFileSync(
      'openssl',
      [
        'cms', '-sign',
        '-in', descriptorFile,
        '-signer', PATHS.currentCert,
        '-inkey', PATHS.currentKey,
        '-outform', 'PEM',
        '-binary',
      ],
      { encoding: 'utf8' }
    );
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
