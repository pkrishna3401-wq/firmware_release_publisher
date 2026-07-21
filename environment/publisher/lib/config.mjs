import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const PATHS = {
  root: ROOT,
  manifest: path.join(ROOT, 'fixtures', 'build_manifest.csv'),
  database: path.join(ROOT, 'releases.duckdb'),
  currentCert: process.env.CURRENT_CERT_PATH || path.join(ROOT, 'keys', 'current', 'current.cert.pem'),
  currentKey: process.env.CURRENT_KEY_PATH || path.join(ROOT, 'keys', 'current', 'current.key.pem'),
};

export const GATEWAY_BASE_URL = process.env.GATEWAY_BASE_URL || 'http://127.0.0.1:7070';

export function requestTokenFor(bundleId) {
  return `token-${bundleId}`;
}
