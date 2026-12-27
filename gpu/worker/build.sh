#!/bin/sh
# Builds sceno-job so that the same source gives the same file on every Linux x64 machine: build.sh <cpu|gpu> <output file>
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
case ${1-} in cpu) with= ;; gpu) with='--features gpu' ;; *) echo 'usage: build.sh <cpu|gpu> <output file>' >&2; exit 2 ;; esac
# Cargo puts the path of the source into the program's symbols, so the source always lies at this path. Making the
# folder fails if it exists, so two builds never share it.
work=/tmp/sceno-job-build
mkdir -m 700 "$work" || { echo "$work exists. Another build is running, or one was killed: then remove it." >&2; exit 1; }
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
mkdir "$work/crates"
for crate in sceno-job sceno-gpu sceno-simulation; do cp -R "$root/native/crates/$crate" "$work/crates/"; done
(cd "$work/crates/sceno-job" && CARGO_TARGET_DIR=$work/target CARGO_INCREMENTAL=0 \
  RUSTFLAGS="--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo" cargo build --quiet --locked --release $with)
cp "$work/target/release/sceno-job" "$2"
sha256sum "$2" | cut -d' ' -f1
