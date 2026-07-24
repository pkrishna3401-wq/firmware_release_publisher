# Author Notes — Firmware Release Publisher (Python Only)

This document records the verification results demonstrating that the task package is complete, solvable, and correct for Python.

## Proof A — Empty Run (Reward = 0)
When the verifier is run against the container with no solution installed (i.e. empty `environment/publisher/` directory), the verifier fails as expected because the publisher program is missing.

### Execution Output:
```
distribution-gateway listening on 7070
============================= test session starts ==============================
platform linux -- Python 3.11.2, pytest-8.4.1, pluggy-1.6.0
rootdir: /tests
plugins: json-ctrf-0.3.5
collected 7 items

../tests/test_outputs.py FFFFF..                                         [100%]

=================================== FAILURES ===================================
______________________ test_report_output_matches[python] ______________________

publisher_impl = 'python'

    def test_report_output_matches(publisher_impl):
        """functional_criteria[id=report_output_matches]: report matches golden output."""
>       actual = _run_report(publisher_impl)
                 ^^^^^^^^^^^^^^^^^^^^^^^^^^^

/tests/test_outputs.py:91: 
_ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ 

impl = 'python'

    def _run_report(impl: str) -> str:
        proc = subprocess.run(
            PUBLISHERS[impl],
            cwd=APP_ROOT,
            capture_output=True,
            text=True,
        )
        if proc.returncode != 0:
>           raise RuntimeError(
                f"Publisher {impl} failed with exit {proc.returncode}:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
            )
E           RuntimeError: Publisher python failed with exit 2:
E           STDOUT:
E           
E           STDERR:
E           /usr/bin/python3: can't open file '/app/publisher/release_publisher.py': [Errno 2] No such file or directory

/tests/test_outputs.py:77: RuntimeError
...
FAILED ../tests/test_outputs.py::test_report_output_matches[python] - Runtime...
FAILED ../tests/test_outputs.py::test_withdrawals_and_duplicates_reconciled[python]
FAILED ../tests/test_outputs.py::test_bundles_signed_with_current_key_accepted[python]
FAILED ../tests/test_outputs.py::test_receipts_and_tokens_persisted_in_duckdb[python]
FAILED ../tests/test_outputs.py::test_idempotent_rerun_no_duplicate_publications[python]
========================= 5 failed, 2 passed in 1.10s ==========================
pytest exit code: 1
```

---

## Proof B — Solution Run (Reward = 1)
When the reference solution installer (`solution/publish.sh`) is executed, copying the solution files from `solution/publisher/` into `/app/publisher/`, all verification tests pass successfully.

### Execution Output:
```
Reference solution installed successfully.
distribution-gateway listening on 7070
============================= test session starts ==============================
platform linux -- Python 3.11.2, pytest-8.4.1, pluggy-1.6.0
rootdir: /tests
plugins: json-ctrf-0.3.5
collected 7 items

../tests/test_outputs.py .......                                         [100%]

==================================== PASSES ====================================
=========================== short test summary info ============================
PASSED ../tests/test_outputs.py::test_report_output_matches[python]
PASSED ../tests/test_outputs.py::test_withdrawals_and_duplicates_reconciled[python]
PASSED ../tests/test_outputs.py::test_bundles_signed_with_current_key_accepted[python]
PASSED ../tests/test_outputs.py::test_receipts_and_tokens_persisted_in_duckdb[python]
PASSED ../tests/test_outputs.py::test_idempotent_rerun_no_duplicate_publications[python]
PASSED ../tests/test_outputs.py::test_revoked_key_signature_rejected
PASSED ../tests/test_outputs.py::test_gateway_health
============================== 7 passed in 3.26s ===============================
pytest exit code: 0
```
