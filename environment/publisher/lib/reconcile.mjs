import { PATHS } from './config.mjs';
import { dbAll, dbRun } from './db.mjs';

// Loads the manifest, collapses exact-duplicate rows, drops builds cancelled by
// a WITHDRAWAL, and returns one row per publishable bundle in bundle_id order.
export async function reconcilePublishableBundles(con) {
  await dbRun(con, `
    CREATE OR REPLACE TABLE manifest AS
    SELECT DISTINCT *
    FROM read_csv_auto(?, header = true);
  `, PATHS.manifest);

  await dbRun(con, `
    CREATE OR REPLACE TEMP TABLE withdrawn_entries AS
    SELECT DISTINCT supersedes_id AS entry_id
    FROM manifest
    WHERE record_type = 'WITHDRAWAL' AND supersedes_id IS NOT NULL AND supersedes_id != '';
  `);

  return dbAll(con, `
    SELECT bundle_id,
           COUNT(*) AS artifact_count,
           SUM(size_bytes) AS total_bytes
    FROM manifest
    WHERE record_type = 'BUILD'
      AND entry_id NOT IN (SELECT entry_id FROM withdrawn_entries)
    GROUP BY bundle_id
    ORDER BY bundle_id;
  `);
}
