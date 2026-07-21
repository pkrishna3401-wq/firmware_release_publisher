"""Verifier tests for the firmware release publisher task.

Each test maps to a functional_criteria[] entry in scaffold_plan.yaml. The verifier
runs inside the task container with the distribution gateway started on localhost:7070.
Both the Node.js and Python publisher implementations are exercised.
Run via tests/test.sh, which writes /logs/verifier/reward.txt.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import duckdb
import pytest
import requests

APP_ROOT = Path("/app") if Path("/app").exists() else Path(__file__).resolve().parent.parent
EXPECTED_REPORT = APP_ROOT / "reports" / "publications.expected.txt"
if not EXPECTED_REPORT.exists():
    EXPECTED_REPORT = APP_ROOT / "environment" / "reports" / "publications.expected.txt"
DB_PATH = APP_ROOT / "releases.duckdb"
GATEWAY_LEDGER = APP_ROOT / "distribution-gateway" / "data" / "gateway.json"
if not GATEWAY_LEDGER.parent.exists():
    GATEWAY_LEDGER = APP_ROOT / "environment" / "distribution-gateway" / "data" / "gateway.json"
GATEWAY_URL = "http://127.0.0.1:7070"
RECEIPT_MASK = re.compile(r"RECEIPT=[^ ]+")

PUBLISHERS = {
    "node": ["node", "publisher/release-publisher.mjs", "--report"],
    "python": [sys.executable, "publisher/release_publisher.py", "--report"],
}


def _mask_receipts(text: str) -> str:
    return RECEIPT_MASK.sub("RECEIPT=<id>", text)


def _wait_for_gateway(timeout_sec: float = 15.0) -> None:
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        try:
            res = requests.get(f"{GATEWAY_URL}/healthz", timeout=1)
            if res.status_code == 200:
                return
        except requests.RequestException:
            pass
        time.sleep(0.25)
    raise RuntimeError("distribution gateway did not become healthy in time")


def _reset_publisher_state() -> None:
    for target in [DB_PATH, GATEWAY_LEDGER, Path(str(DB_PATH) + ".wal")]:
        if target.exists():
            for _ in range(20):
                try:
                    target.unlink()
                    break
                except PermissionError:
                    time.sleep(0.1)
                except Exception:
                    break


def _run_report(impl: str) -> str:
    proc = subprocess.run(
        PUBLISHERS[impl],
        cwd=APP_ROOT,
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"Publisher {impl} failed with exit {proc.returncode}:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
        )
    return proc.stdout.strip()


@pytest.fixture(params=["node", "python"])
def publisher_impl(request):
    _reset_publisher_state()
    return request.param


def test_report_output_matches(publisher_impl):
    """functional_criteria[id=report_output_matches]: report matches golden output."""
    actual = _run_report(publisher_impl)
    expected = EXPECTED_REPORT.read_text(encoding="utf-8").strip()
    assert _mask_receipts(actual) == _mask_receipts(expected)


def test_withdrawals_and_duplicates_reconciled(publisher_impl):
    """functional_criteria[id=withdrawals_and_duplicates_reconciled]: SQL reconciliation is correct."""
    _run_report(publisher_impl)
    con = duckdb.connect(str(DB_PATH), read_only=True)
    try:
        bundles = {
            row[0]
            for row in con.execute(
                """
                SELECT bundle_id
                FROM manifest
                WHERE record_type = 'BUILD'
                  AND entry_id NOT IN (
                    SELECT supersedes_id
                    FROM manifest
                    WHERE record_type = 'WITHDRAWAL'
                      AND supersedes_id IS NOT NULL
                      AND supersedes_id != ''
                  )
                GROUP BY bundle_id
                """
            ).fetchall()
        }
    finally:
        con.close()

    assert bundles == {"BND-101", "BND-102", "BND-103"}
    assert "BND-104" not in bundles


def test_bundles_signed_with_current_key_accepted(publisher_impl):
    """functional_criteria[id=bundles_signed_with_current_key_accepted]: submissions are PUBLISHED."""
    output = _run_report(publisher_impl)
    assert "UNTRUSTED_SIGNATURE" not in output
    assert all(
        "STATUS=PUBLISHED" in line
        for line in output.splitlines()
        if "PUBLISHED" in line
    )


def test_receipts_and_tokens_persisted_in_duckdb(publisher_impl):
    """functional_criteria[id=receipts_and_tokens_persisted_in_duckdb]: DuckDB stores receipts."""
    _run_report(publisher_impl)
    con = duckdb.connect(str(DB_PATH), read_only=True)
    try:
        rows = con.execute(
            "SELECT bundle_id, request_token, publication_id, status FROM publications ORDER BY bundle_id"
        ).fetchall()
    finally:
        con.close()

    assert len(rows) == 3
    for bundle_id, request_token, publication_id, status in rows:
        assert request_token == f"token-{bundle_id}"
        assert publication_id
        assert status == "PUBLISHED"


def test_idempotent_rerun_no_duplicate_publications(publisher_impl):
    """functional_criteria[id=idempotent_rerun_no_duplicate_publications]: reruns are identical."""
    first = _run_report(publisher_impl)
    second = _run_report(publisher_impl)
    assert first == second

    res = requests.get(f"{GATEWAY_URL}/v1/signing-key/current", timeout=5)
    assert res.status_code == 200


def test_revoked_key_signature_rejected():
    """functional_criteria[id=revoked_key_signature_rejected]: revoked signatures fail verification."""
    descriptor = '{"artifact_count":1,"bundle_id":"BND-TEST","total_bytes":100}'
    with tempfile.TemporaryDirectory() as tmp_dir:
        descriptor_file = Path(tmp_dir) / "descriptor-test.bin"
        sig_file = Path(tmp_dir) / "sig-test.pem"
        descriptor_file.write_text(descriptor, encoding="utf-8")

        revoked_cert = APP_ROOT / "keys" / "revoked" / "revoked.cert.pem"
        if not revoked_cert.exists():
            revoked_cert = APP_ROOT / "environment" / "keys" / "revoked" / "revoked.cert.pem"
        revoked_key = APP_ROOT / "keys" / "revoked" / "revoked.key.pem"
        if not revoked_key.exists():
            revoked_key = APP_ROOT / "environment" / "keys" / "revoked" / "revoked.key.pem"

        openssl_bin = r"C:\Program Files\Git\usr\bin\openssl.exe" if sys.platform == "win32" else "openssl"

        subprocess.run(
            [
                openssl_bin,
                "cms",
                "-sign",
                "-in",
                str(descriptor_file),
                "-signer",
                str(revoked_cert),
                "-inkey",
                str(revoked_key),
                "-outform",
                "PEM",
                "-binary",
                "-out",
                str(sig_file),
            ],
            check=True,
            capture_output=True,
        )

        res = requests.post(
            f"{GATEWAY_URL}/v1/publications",
            json={
                "descriptor": descriptor,
                "signature": sig_file.read_text(encoding="utf-8"),
                "request_token": "token-revoked-test",
            },
            timeout=5,
        )
        body = res.json()
        assert res.status_code == 400
        assert body.get("error") == "UNTRUSTED_SIGNATURE"


def test_gateway_health():
    """Sanity check that the verifier started the gateway before pytest."""
    _wait_for_gateway()
    res = requests.get(f"{GATEWAY_URL}/healthz", timeout=5)
    assert res.status_code == 200
    assert res.json() == {"status": "ok"}
