export function dbRun(con, sql, ...params) {
  return new Promise((resolve, reject) => {
    con.run(sql, ...params, (err) => (err ? reject(err) : resolve()));
  });
}

export function dbAll(con, sql, ...params) {
  return new Promise((resolve, reject) => {
    con.all(sql, ...params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
}

export async function ensurePublicationsTable(con) {
  await dbRun(con, `
    CREATE TABLE IF NOT EXISTS publications (
      bundle_id       VARCHAR PRIMARY KEY,
      request_token   VARCHAR NOT NULL,
      publication_id  VARCHAR NOT NULL,
      key_id          VARCHAR NOT NULL,
      status          VARCHAR NOT NULL,
      published_at    TIMESTAMP DEFAULT current_timestamp
    );
  `);
}

export async function findPublication(con, bundleId) {
  const rows = await dbAll(con, `SELECT * FROM publications WHERE bundle_id = ?;`, bundleId);
  return rows[0] || null;
}

export async function recordPublication(con, row) {
  await dbRun(
    con,
    `INSERT INTO publications (bundle_id, request_token, publication_id, key_id, status)
     VALUES (?, ?, ?, ?, ?);`,
    row.bundleId,
    row.requestToken,
    row.publicationId,
    row.keyId,
    row.status
  );
}
