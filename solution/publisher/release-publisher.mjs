import { existsSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import duckdb from 'duckdb';

const ENV_GATEWAY = process.env.GATEWAY_URL || process.env.GATEWAY_BASE_URL || 'http://127.0.0.1:7070';

function findWorkingPath(relativePath) {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const searchPaths = [
    join(process.cwd(), normalized),
    join('/app', normalized),
    join(process.cwd(), 'environment', normalized),
  ];
  for (let p of searchPaths) {
    if (existsSync(p)) return p;
  }
  return searchPaths[0];
}

const csvFile = findWorkingPath('fixtures/build_manifest.csv').replace(/\\/g, '/');
const signerCert = findWorkingPath('keys/current/current.cert.pem').replace(/\\/g, '/');
const signerKey = findWorkingPath('keys/current/current.key.pem').replace(/\\/g, '/');

const database = new duckdb.Database(join(process.cwd(), 'releases.duckdb'));
const connection = database.connect();

const execOpenSSL = (inFile) => {
  let bin = 'openssl';
  if (process.platform === 'win32' && existsSync('C:/Program Files/Git/usr/bin/openssl.exe')) {
    bin = 'C:/Program Files/Git/usr/bin/openssl.exe';
  }
  return execFileSync(bin, [
    'cms', '-sign',
    '-in', inFile,
    '-signer', signerCert,
    '-inkey', signerKey,
    '-outform', 'PEM',
    '-binary'
  ], { encoding: 'utf8' });
};

async function runPublisher() {
  await new Promise((res, rej) => {
    connection.run(`
      CREATE TABLE IF NOT EXISTS publications (
        bundle_id VARCHAR PRIMARY KEY,
        publication_id VARCHAR,
        request_token VARCHAR,
        key_id VARCHAR,
        status VARCHAR
      )`, err => err ? rej(err) : res()
    );
  });

  await new Promise((res, rej) => {
    connection.run(`CREATE OR REPLACE TABLE manifest AS SELECT DISTINCT * FROM read_csv_auto('${csvFile}')`, err => err ? rej(err) : res());
  });

  const sqlReconciliation = `
    SELECT bundle_id, 
           CAST(COUNT(entry_id) AS INTEGER) as artifact_count, 
           CAST(SUM(size_bytes) AS BIGINT) as total_bytes
    FROM manifest
    WHERE record_type = 'BUILD' 
      AND entry_id NOT IN (
        SELECT supersedes_id FROM manifest
        WHERE record_type = 'WITHDRAWAL' AND supersedes_id IS NOT NULL AND supersedes_id != ''
      )
    GROUP BY bundle_id
    HAVING COUNT(entry_id) > 0
    ORDER BY bundle_id ASC
  `;

  const validReleases = await new Promise((res, rej) => {
    connection.all(sqlReconciliation, (err, data) => err ? rej(err) : res(data));
  });

  const gwUrl = ENV_GATEWAY.replace(/\/+$/, '');
  const keyResponse = await fetch(`${gwUrl}/v1/signing-key/current`);
  if (!keyResponse.ok) {
    throw new Error(`Failed to fetch key: ${keyResponse.statusText}`);
  }
  
  const { key_id: activeKeyId } = await keyResponse.json();

  for (let i = 0; i < validReleases.length; i++) {
    const release = validReleases[i];
    const bId = release.bundle_id;
    const reqToken = `token-${bId}`;

    const cached = await new Promise((res, rej) => {
      connection.all(
        `SELECT publication_id, request_token, status FROM publications WHERE bundle_id = ?`,
        bId,
        (err, rows) => err ? rej(err) : res(rows && rows.length > 0 ? rows[0] : null)
      );
    });

    console.log(`BUNDLE ${bId} SIGNED KEY=${activeKeyId}`);

    if (cached) {
      console.log(`BUNDLE ${bId} PUBLISHED RECEIPT=${cached.publication_id} TOKEN=${cached.request_token} STATUS=${cached.status}`);
      continue;
    }

    const payloadObj = {
      artifact_count: Number(release.artifact_count),
      bundle_id: bId,
      total_bytes: Number(release.total_bytes)
    };
    const jsonStr = JSON.stringify(payloadObj);

    const tempFolder = mkdtempSync(join(tmpdir(), 'release-sig-'));
    const tempFile = join(tempFolder, 'payload.bin');

    try {
      writeFileSync(tempFile, jsonStr, 'utf8');
      const sigPem = execOpenSSL(tempFile);

      const pubReq = await fetch(`${gwUrl}/v1/publications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          descriptor: jsonStr,
          signature: sigPem,
          request_token: reqToken
        })
      });

      const bodyData = await pubReq.json();

      if (!pubReq.ok || bodyData.error) {
        throw new Error(`Gateway Error: ${bodyData.error || pubReq.statusText}`);
      }

      const receipt = bodyData.publication_id;
      const finalStatus = bodyData.status || 'PUBLISHED';

      await new Promise((res, rej) => {
        connection.run(
          `INSERT OR REPLACE INTO publications (bundle_id, publication_id, request_token, key_id, status) VALUES (?, ?, ?, ?, ?)`,
          bId, receipt, reqToken, activeKeyId, finalStatus,
          (err) => err ? rej(err) : res()
        );
      });

      console.log(`BUNDLE ${bId} PUBLISHED RECEIPT=${receipt} TOKEN=${reqToken} STATUS=${finalStatus}`);
    } finally {
      if (existsSync(tempFolder)) {
        rmSync(tempFolder, { recursive: true, force: true });
      }
    }
  }
}

runPublisher()
  .then(() => {
    connection.close(() => {
      database.close(() => process.exit(0));
    });
  })
  .catch((e) => {
    console.error("Fatal exception:", e.message || e);
    connection.close(() => {
      database.close(() => process.exit(1));
    });
  });
