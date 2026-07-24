# Firmware Release Publisher

You are tasked with implementing the release publisher program that reconciles raw firmware build manifests, signs release bundles, and submits them to a distribution gateway.

## Goal

Write a publisher script that:
1. Ingests and reconciles build manifests using DuckDB.
2. Signs release descriptors using OpenSSL detached CMS signatures with the current active key.
3. Submits signed descriptors to the Express distribution gateway over HTTP.
4. Stores the publication receipts locally in DuckDB for idempotency.
5. Prints deterministic, ordered status reports.

## Deliverable

The implementation must be written in Python in the following file:
- `/app/publisher/release_publisher.py`

It must support running via:
```bash
npm run report
# Which runs: python3 publisher/release_publisher.py --report
```

---

## 1. Input Data & Reconciliation Rules

The raw input build manifest is available at:
- `/app/fixtures/build_manifest.csv`

### Manifest Schema
The CSV contains the following columns:
`entry_id,bundle_id,component_id,version,size_bytes,record_type,supersedes_id,recorded_at`

### Reconciliation SQL Logic
You must load this CSV into the DuckDB database at `/app/releases.duckdb` (e.g. into a table named `manifest`). Apply these rules:
1. **Collapse duplicates**: Rows that are identical across *all* columns are duplicate logs. Collapse them to count as a single record.
2. **Apply withdrawals**: A row with `record_type = 'WITHDRAWAL'` cancels the build whose `entry_id` matches the withdrawal's `supersedes_id`. The cancelled build is no longer part of any release.
3. **Determine publishability**: A bundle (`bundle_id`) is publishable if, after applying rules 1 & 2, it still contains at least one surviving build. If all builds for a bundle are withdrawn, the bundle must be skipped entirely.
4. **Aggregate metrics**: For each publishable bundle, calculate:
   - `artifact_count`: Number of surviving builds in the bundle.
   - `total_bytes`: Sum of `size_bytes` of surviving builds.

---

## 2. Gateway Integration & Cryptographic Signing

The distribution gateway service runs at `http://127.0.0.1:7070`.

### Retrieve Current Key
Call `GET http://127.0.0.1:7070/v1/signing-key/current` to fetch the current active key metadata:
```json
{
  "key_id": "fw-signing-2026-current",
  "algorithm": "sha256",
  "certificate_ref": "/app/keys/current/current.cert.pem",
  "status": "active"
}
```
The corresponding private key path is derived by replacing `.cert.pem` with `.key.pem`.

### Create Detached CMS Signature
For each publishable bundle, you must construct a canonical descriptor and sign it:
1. **Canonical Descriptor**: Build a JSON string containing `artifact_count` (number), `bundle_id` (string), and `total_bytes` (number). The keys must be sorted lexicographically with no extra whitespace:
   `{"artifact_count":1,"bundle_id":"BND-101","total_bytes":50000}`
2. **Detached Signature**: Run `openssl` to sign the descriptor:
   ```bash
   openssl cms -sign -in <descriptor_path> -signer <cert_path> -inkey <key_path> -outform PEM -binary -out <signature_path>
   ```
   Do not sign using the revoked key (`/app/keys/revoked/`).

### Submit Publication
Send a `POST` request to `http://127.0.0.1:7070/v1/publications` with the JSON payload:
```json
{
  "descriptor": "...",
  "signature": "...",
  "request_token": "token-<bundle_id>"
}
```

On success, the gateway returns:
```json
{
  "publication_id": "pub-...",
  "request_token": "token-...",
  "status": "PUBLISHED"
}
```

---

## 3. Local Persistence & Idempotency

Receipts must be stored in `/app/releases.duckdb` under a table named `publications`:
- `bundle_id` (VARCHAR PRIMARY KEY)
- `request_token` (VARCHAR UNIQUE)
- `publication_id` (VARCHAR)
- `status` (VARCHAR)
- `recorded_at` (TIMESTAMP DEFAULT CURRENT_TIMESTAMP)

Before publishing a bundle, check this table. If a receipt already exists for the bundle, reuse the stored details instead of contacting the gateway again.

---

## 4. Output Format

For each publishable bundle, ordered by `bundle_id` ascending, print exactly two lines on stdout:
```
BUNDLE <bundle_id> SIGNED KEY=<key_id>
BUNDLE <bundle_id> PUBLISHED RECEIPT=<publication_id> TOKEN=<request_token> STATUS=PUBLISHED
```

Example matching golden output:
`reports/publications.expected.txt`
