# Training grant verifier (#386)

This is the proposed replacement for Python's cryptography -> cffi dependency.
The owner declined cffi 2.1.1 and 2.0.0 and selected a native Rust verifier subject
to licence review. No training authority is introduced; `REVIEWED_AUTHORITY`
stays `None`. No dependency approval or licence exception is added.

## Protocol

One frame on stdin: ASCII SCNGRNT1 (8 bytes), canonical RFC 8410 Ed25519
SubjectPublicKeyInfo DER (44 bytes, fixed 12-byte prefix then raw 32-byte
public key), 64-byte signature, u32 big-endian message length, exact signed
message bytes (max 2 MiB). Domain prefix is
`sceno.model.training-grant/v1\n`. The process accepts no CLI arguments,
writes no output, and returns success only on strict Ed25519 verification.
Truncated/oversized frames, trailing bytes, malformed or weak keys and
invalid signatures refuse. Python still independently checks the exact key ID,
canonical signature, authority, approval, revocation, time, machine, rights,
and budgets. No key or signer exists in the native executable's interface.

A reviewed Authority must explicitly set the executable's absolute canonical
path and SHA-256. It must reside in a deployment directory inaccessible to
untrusted writes (hash checking alone does not prevent executable replacement
between check and launch). Never select it from a request, model, or environment
variable. Absence, digest mismatch, malformed input, timeout, or process errors
deny permission. The test-only Node signer issues disposable synthetic grants.

## Dependency and verification record

* ed25519-dalek 3.0.0, BSD-3-Clause, upstream strict verification API:
  https://docs.rs/ed25519-dalek/3.0.0/ed25519_dalek/struct.VerifyingKey.html
  and https://docs.rs/crate/ed25519-dalek/latest/source/Cargo.toml
* curve25519-dalek 5.0.0 and subtle 2.6.1: BSD-3-Clause. The derive crate,
  ed25519, signature, rustc_version, and semver declare MIT/Apache-2.0
  alternatives; fiat-crypto 0.3.0 declares MIT OR Apache-2.0 OR BSD-1-Clause.
  See their version-specific manifests on docs.rs. Existing SHA-2/build
  dependencies reuse the already documented versions in native/DEPENDENCIES.md.
* Candidate Cargo.lock assembled from exact registry index checksums and
  existing repository pins; not claimed to be generated or validated by
  Cargo yet. CI must successfully resolve it with --locked, check the exact
  manifest licences before compiling, and run tests. New crate build scripts
  and advisories require independent review before accepting.
* Both uv locks remove only cryptography/cffi/pycparser and their edges.
  uv lock --check --offline passed on the candidate manifests and locks.
  CUDA packages are not installed as part of this verification.
* Rust tests cover RFC 8032 and malformed inputs; Python tests require the
  actual release executable and cover the existing independent signed grant
  vector, dynamic grants, malformed keys, tampering, expiry, revocation,
  rights and budgets, and missing/changed verifier. No test skips.

Local build (Rust 1.97, Node 22.18, repository-pinned uv):
```sh
cd native/grant-verifier
cargo metadata --locked --all-features --format-version 1 | python3 check_licences.py
cargo test --locked
cargo build --release --locked
cd ../../ml
uv sync --locked
uv run --locked pytest tests/ranker/test_authority.py
```

Do not merge or propagate this candidate to PR stacks before exact lock,
licence, full CI and independent security review pass. No production training
or deployment is authorized by this change.
