#!/usr/bin/env node
// Reconciles the build manifest, signs each publishable bundle with the current
// code-signing key, submits it to the distribution gateway, and records the
// receipt so re-runs are idempotent. See CANDIDATE_GUIDE.md for the spec.

import duckdb from 'duckdb';
import { PATHS } from './lib/config.mjs';
import { ensurePublicationsTable } from './lib/db.mjs';
import { fetchCurrentSigningKey } from './lib/gateway.mjs';
import { formatPublicationLines, publishBundle } from './lib/publish.mjs';
import { reconcilePublishableBundles } from './lib/reconcile.mjs';

async function main() {
  const db = new duckdb.Database(PATHS.database);
  const con = db.connect();

  await ensurePublicationsTable(con);
  const bundles = await reconcilePublishableBundles(con);
  const signingKey = await fetchCurrentSigningKey();

  const lines = [];
  for (const bundle of bundles) {
    const published = await publishBundle(con, signingKey, bundle);
    lines.push(...formatPublicationLines(published));
  }

  console.log(lines.join('\n'));
  con.close();
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exit(1);
});
