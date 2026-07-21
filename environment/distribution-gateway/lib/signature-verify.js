'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function canonicalEncode(val) {
  if (Array.isArray(val)) {
    return `[${val.map(canonicalEncode).join(',')}]`;
  }
  if (val !== null && typeof val === 'object') {
    const pairs = Object.keys(val)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalEncode(val[key])}`);
    return `{${pairs.join(',')}}`;
  }
  return JSON.stringify(val);
}

function verifyDetachedSignature(descriptorBytes, signaturePem) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-verify-'));
  const contentFile = path.join(tmpDir, 'content.bin');
  const sigFile = path.join(tmpDir, 'sig.pem');

  try {
    fs.writeFileSync(contentFile, descriptorBytes);
    fs.writeFileSync(sigFile, signaturePem);

    const certPath =
      process.env.CURRENT_CERT_PATH || '/app/keys/current/current.cert.pem';

    execFileSync(
      'openssl',
      [
        'cms',
        '-verify',
        '-inform',
        'PEM',
        '-in',
        sigFile,
        '-content',
        contentFile,
        '-certfile',
        certPath,
        '-CAfile',
        certPath,
        '-purpose',
        'any',
        '-no_check_time',
        '-binary',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    return { trusted: true };
  } catch {
    return { trusted: false };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = { verifyDetachedSignature, canonicalEncode };
