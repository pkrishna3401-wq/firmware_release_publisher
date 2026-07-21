"""Firmware release publisher — Python implementation."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import duckdb
import requests

GATEWAY_URL = os.environ.get("GATEWAY_URL", "http://127.0.0.1:7070")
DB_PATH = "releases.duckdb"


def resolve_path(file_path: str) -> str:
    if os.path.exists(file_path):
        return file_path
    clean = file_path.lstrip("/\\")
    if clean.startswith("app/") or clean.startswith("app\\"):
        clean = clean[4:]
    if os.path.exists(clean):
        return clean
    env_clean = os.path.join("environment", clean)
    if os.path.exists(env_clean):
        return env_clean
    return file_path


def canonical_encode(value):
    if isinstance(value, list):
        return "[" + ",".join(canonical_encode(item) for item in value) + "]"
    if isinstance(value, dict):
        pairs = [
            json.dumps(key) + ":" + canonical_encode(value[key])
            for key in sorted(value.keys())
        ]
        return "{" + ",".join(pairs) + "}"
    return json.dumps(value)


def sign_descriptor(payload: str, cert_path: str, key_path: str) -> str:
    temp_dir = tempfile.mkdtemp(prefix="sig-")
    temp_input_file = Path(temp_dir) / "in.bin"
    try:
        temp_input_file.write_text(payload, encoding="utf-8")
        openssl_binary = (
            r"C:\Program Files\Git\usr\bin\openssl.exe"
            if sys.platform == "win32"
            else "openssl"
        )
        result = subprocess.run(
            [
                openssl_binary,
                "cms",
                "-sign",
                "-in",
                str(temp_input_file),
                "-signer",
                cert_path,
                "-inkey",
                key_path,
                "-outform",
                "PEM",
                "-binary",
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
        )
        return result.stdout.decode("utf-8")
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


def main() -> None:
    if "--report" not in sys.argv:
        print("Usage: python3 publisher/release_publisher.py --report", file=sys.stderr)
        sys.exit(1)

    csv_path = resolve_path("fixtures/build_manifest.csv")
    if not os.path.exists(csv_path):
        print(f"Build manifest not found at {csv_path}", file=sys.stderr)
        sys.exit(1)

    db = duckdb.connect(DB_PATH)
    safe_csv_path = csv_path.replace("'", "''")

    db.execute(
        """
        CREATE TABLE IF NOT EXISTS publications (
          bundle_id      VARCHAR PRIMARY KEY,
          request_token  VARCHAR UNIQUE,
          publication_id VARCHAR,
          status         VARCHAR,
          recorded_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        """
    )

    db.execute(
        f"""
        CREATE OR REPLACE TABLE manifest AS
        SELECT DISTINCT * FROM read_csv_auto('{safe_csv_path}')
        """
    )

    try:
        response = requests.get(f"{GATEWAY_URL}/v1/signing-key/current", timeout=10)
        response.raise_for_status()
        key_metadata = response.json()
    except requests.RequestException as err:
        print(f"Could not retrieve signing key: {err}", file=sys.stderr)
        db.close()
        sys.exit(1)

    key_id = key_metadata["key_id"]
    cert_path = resolve_path(key_metadata["certificate_ref"])
    key_path = resolve_path(key_metadata["certificate_ref"].replace(".cert.pem", ".key.pem"))

    reconcile_sql = """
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
          COUNT(*)::INTEGER       AS artifact_count,
          SUM(size_bytes)::BIGINT AS total_bytes
        FROM surviving
        GROUP BY bundle_id
        ORDER BY bundle_id ASC
    """

    try:
        cursor = db.execute(reconcile_sql)
        columns = [col[0] for col in cursor.description]
        bundles = [dict(zip(columns, row)) for row in cursor.fetchall()]
    except Exception as err:
        print(f"Manifest reconciliation failed: {err}", file=sys.stderr)
        db.close()
        sys.exit(1)

    for bundle in bundles:
        bundle_id = bundle["bundle_id"]
        artifact_count = bundle["artifact_count"]
        total_bytes = bundle["total_bytes"]
        idempotency_token = f"token-{bundle_id}"

        print(f"BUNDLE {bundle_id} SIGNED KEY={key_id}")

        cursor = db.execute(
            "SELECT * FROM publications WHERE bundle_id = ?",
            [bundle_id],
        )
        columns = [col[0] for col in cursor.description]
        rows = [dict(zip(columns, row)) for row in cursor.fetchall()]
        existing_receipt = rows[0] if rows else None

        if existing_receipt is None:
            descriptor = canonical_encode(
                {
                    "artifact_count": int(artifact_count),
                    "bundle_id": bundle_id,
                    "total_bytes": int(total_bytes),
                }
            )

            try:
                signature = sign_descriptor(descriptor, cert_path, key_path)
            except subprocess.CalledProcessError as err:
                detail = err.stderr.decode("utf-8", "replace")
                print(f"Signing failed for {bundle_id}: {detail}", file=sys.stderr)
                db.close()
                sys.exit(1)

            try:
                response = requests.post(
                    f"{GATEWAY_URL}/v1/publications",
                    json={
                        "descriptor": descriptor,
                        "signature": signature,
                        "request_token": idempotency_token,
                    },
                    timeout=10,
                )
                response_body = response.json() if response.content else {}

                if not response.ok:
                    error_message = (
                        response_body.get("error")
                        or response_body.get("message")
                        or f"HTTP {response.status_code}"
                    )
                    raise RuntimeError(error_message)

                if response_body.get("error"):
                    raise RuntimeError(response_body["error"])

                db.execute(
                    "INSERT INTO publications (bundle_id, request_token, publication_id, status) "
                    "VALUES (?, ?, ?, ?)",
                    [
                        bundle_id,
                        idempotency_token,
                        response_body["publication_id"],
                        response_body["status"],
                    ],
                )

                existing_receipt = {
                    "publication_id": response_body["publication_id"],
                    "request_token": idempotency_token,
                    "status": response_body["status"],
                }
            except (requests.RequestException, RuntimeError) as err:
                print(f"Publish failed for {bundle_id}: {err}", file=sys.stderr)
                db.close()
                sys.exit(1)

        print(
            f"BUNDLE {bundle_id} PUBLISHED"
            f" RECEIPT={existing_receipt['publication_id']}"
            f" TOKEN={existing_receipt['request_token']}"
            f" STATUS={existing_receipt['status']}"
        )

    db.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as err:
        print(f"Unexpected fatal error: {err}", file=sys.stderr)
        sys.exit(1)
