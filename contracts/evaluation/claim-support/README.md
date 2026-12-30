# Claim support development fixtures

Forty fictional families exercise source removal, an independent alternate proof,
strongly matching distractors, corrections by revision, contradictory facts and
withheld sources. A request gives typed facts or alternate sufficient sets;
search sees the text and visible records. Ranking scores alone cannot satisfy a
fact. The verifier only releases exact authorized citations and rechecks every
contributing source. It retains no cross-query text or results.

From `ml/`, run `uv run --locked pytest tests/retrieval/test_claim_support.py` and
`uv run --locked python tests/retrieval/test_claim_support.py` for the measurement.
From the repository root, set `SCENO_ML_PYTHON` to the absolute path of the locked
interpreter and run `node bin/run-tests.mjs tests/retrieval/claim-support.test.ts`
to check the report against the fixture digest and required controls.
The ordinary Node-only run checks the fixture manifest. The same command with
the interpreter set also runs the locked cross-language integration.
The report compares lexical overlap, computed hybrid fusion and a typed gate over
the computed hybrid shortlist. These development arms are illustrative. The
separate #240 and #366 replays use the existing native and chain runners with
their historical thresholds. The synthetic timing and traced allocation are
local measurements. Learned quality and independent held-out qualification are
unavailable. The module has no production caller. Revert it to roll back.
