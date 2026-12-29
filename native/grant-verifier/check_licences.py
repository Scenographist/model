"""Pre-build evidence gate for the isolated verifier candidate (#386).

No exceptions to the existing native licence policy are added. Check the actual
registry manifests for every locked package, not only the direct dependency.
"""

import json
import sys
import tomllib
from pathlib import Path

LOCK = Path(__file__).with_name("Cargo.lock")
REGISTRY = "registry+https://github.com/rust-lang/crates.io-index"
# All other packages are already documented in native/DEPENDENCIES.md.
DUAL = {"MIT OR Apache-2.0", "Apache-2.0 OR MIT", "MIT/Apache-2.0", "Apache-2.0/MIT"}
ACCEPTED = {
    "ed25519-dalek": {"BSD-3-Clause"},
    "curve25519-dalek": {"BSD-3-Clause"},
    "subtle": {"BSD-3-Clause"},
    "fiat-crypto": {"MIT OR Apache-2.0 OR BSD-1-Clause"},
    "unicode-ident": {"(MIT OR Apache-2.0) AND Unicode-3.0"},
}
locked = {
    (p["name"], p["version"]): p
    for p in tomllib.loads(LOCK.read_text())["package"]
    if p.get("source") == REGISTRY
}
metadata = {
    (p["name"], p["version"]): p
    for p in json.load(sys.stdin)["packages"]
    if p["source"] is not None
}
if locked.keys() != metadata.keys():
    raise SystemExit("registry metadata and committed lock list different packages")
for key, package in sorted(metadata.items()):
    licence = package["license"]
    if package["source"] != REGISTRY or licence not in ACCEPTED.get(key[0], DUAL):
        raise SystemExit(f"{key}: unreviewed source or licence: {licence!r}")
    checksum = locked[key].get("checksum", "")
    if len(checksum) != 64 or set(checksum) - set("0123456789abcdef"):
        raise SystemExit(f"{key}: absent or invalid checksum")
    print(f"{key[0]} {key[1]} | {licence} | {checksum}")
