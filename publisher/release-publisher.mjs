import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import duckdb from 'duckdb';

const GATEWAY_URL = process.env.GATEWAY_URL || 'http://127.0.0.1:7070';
const DB_PATH = 'releases.duckdb';

// Canonicalizes JSON payload by sorting object keys lexicographically
function canonicalEncode(val) {
  if (Array.isArray(val)) {
    return '[' + val.map(canonicalEncode).join(',') + ']';
  }
  if (val !== null && typeof val === 'object') {
    const kvs = Object.keys(val)
      .sort()
      .map(k => JSON.stringify(k) + ':' + canonicalEncode(val[k]));
    return '{' + kvs.join(',') + '}';
  }
  return JSON.stringify(val);
}

// Generates a detached CMS signature over the canonical descriptor using OpenSSL
function signDescriptor(payload, certPath, keyPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sig-'));
  const tmpIn = path.join(tmpDir, 'in.bin');
  
  try {
    fs.writeFileSync(tmpIn, payload, 'utf8');
    
    const openssl = process.platform === 'win32'
      ? 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'
      : 'openssl';
      
    const sig = execFileSync(
      openssl,
      [
        'cms', '-sign',
        '-in', tmpIn,
        '-signer', certPath,
        '-inkey', keyPath,
        '-outform', 'PEM',
        '-binary'
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    return sig.toString('utf8');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function resolvePath(filePath) {
  if (fs.existsSync(filePath)) {
    return filePath;
  }
  const rel = filePath.replace(/^[\/\\]app[\/\\]?/, '');
  if (fs.existsSync(rel)) {
    return rel;
  }
  const envRel = path.join('environment', rel);
  if (fs.existsSync(envRel)) {
    return envRel;
  }
  return filePath;
}

// Main execution entry point
async function main() {
  if (!process.argv.includes('--report')) {
    console.error('Usage: node publisher/release-publisher.mjs --report');
    process.exit(1);
  }

  let csvPath = resolvePath('fixtures/build_manifest.csv');
  if (!fs.existsSync(csvPath)) {
    console.error('Build manifest not found');
    process.exit(1);
  }

  const db = new duckdb.Database(DB_PATH);
  
  // Promise-based wrapper for DuckDB all method
  const queryAll = (sql, params = []) => {
    return new Promise((resolve, reject) => {
      db.all(sql, ...params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
  };

  // Promise-based wrapper for DuckDB run method
  const runSql = (sql, params = []) => {
    return new Promise((resolve, reject) => {
      db.run(sql, ...params, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  };

  await runSql(`
    CREATE TABLE IF NOT EXISTS publications (
      bundle_id VARCHAR PRIMARY KEY,
      request_token VARCHAR UNIQUE,
      publication_id VARCHAR,
      status VARCHAR,
      recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await runSql(`
    CREATE OR REPLACE TABLE manifest AS
    SELECT DISTINCT * FROM read_csv_auto('${csvPath.replace(/'/g, "''")}')
  `);

  let keyMeta;
  try {
    const res = await fetch(`${GATEWAY_URL}/v1/signing-key/current`);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    keyMeta = await res.json();
  } catch (err) {
    console.error('Failed to get current signing key:', err.message);
    db.close();
    process.exit(1);
  }

  const keyId = keyMeta.key_id;
  const certPath = resolvePath(keyMeta.certificate_ref);
  const keyPath = resolvePath(keyMeta.certificate_ref.replace('.cert.pem', '.key.pem'));

  const reconcileSql = `
    WITH withdrawals AS (
      SELECT DISTINCT supersedes_id 
      FROM manifest 
      WHERE record_type = 'WITHDRAWAL' 
        AND supersedes_id IS NOT NULL 
        AND supersedes_id != ''
    ),
    surviving AS (
      SELECT * 
      FROM manifest
      WHERE record_type = 'BUILD'
        AND entry_id NOT IN (SELECT supersedes_id FROM withdrawals)
    )
    SELECT 
      bundle_id,
      COUNT(*)::INTEGER as artifact_count,
      SUM(size_bytes)::BIGINT as total_bytes
    FROM surviving
    GROUP BY bundle_id
    ORDER BY bundle_id ASC
  `;

  let bundles;
  try {
    bundles = await queryAll(reconcileSql);
  } catch (err) {
    console.error('Reconciliation failed:', err.message);
    db.close();
    process.exit(1);
  }

  for (const bundle of bundles) {
    const { bundle_id: bundleId, artifact_count: count, total_bytes: bytes } = bundle;
    const token = `token-${bundleId}`;

    console.log(`BUNDLE ${bundleId} SIGNED KEY=${keyId}`);

    let receipt;
    try {
      const rows = await queryAll('SELECT * FROM publications WHERE bundle_id = ?', [bundleId]);
      if (rows.length > 0) {
        receipt = rows[0];
      }
    } catch (err) {
      console.error(`DB error for ${bundleId}:`, err.message);
      db.close();
      process.exit(1);
    }

    if (!receipt) {
      const descriptor = canonicalEncode({
        artifact_count: Number(count),
        bundle_id: bundleId,
        total_bytes: Number(bytes)
      });

      let signature;
      try {
        signature = signDescriptor(descriptor, certPath, keyPath);
      } catch (err) {
        console.error(`Signing failed for ${bundleId}:`, err.message);
        db.close();
        process.exit(1);
      }

      try {
        const res = await fetch(`${GATEWAY_URL}/v1/publications`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            descriptor,
            signature,
            request_token: token
          })
        });

        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || body.message || `HTTP ${res.status}`);
        }

        const data = await res.json();
        if (data.error) {
          throw new Error(data.error);
        }

        await runSql(
          'INSERT INTO publications (bundle_id, request_token, publication_id, status) VALUES (?, ?, ?, ?)',
          [bundleId, token, data.publication_id, data.status]
        );

        receipt = {
          publication_id: data.publication_id,
          request_token: token,
          status: data.status
        };
      } catch (err) {
        console.error(`Publish failed for ${bundleId}:`, err.message);
        db.close();
        process.exit(1);
      }
    }

    console.log(`BUNDLE ${bundleId} PUBLISHED RECEIPT=${receipt.publication_id} TOKEN=${receipt.request_token} STATUS=${receipt.status}`);
  }

  await new Promise((resolve) => db.close(() => resolve()));
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
