#!/bin/sh
# Builds sceno-job so that the same source gives the same file: build.sh <cpu|gpu> <output file>
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
case ${1-} in cpu) with= ;; gpu) with='--features gpu' ;; *) echo 'usage: build.sh <cpu|gpu> <output file>' >&2; exit 2 ;; esac
out=${2:?usage: build.sh <cpu|gpu> <output file>}
[ ! -d "$out" ] || { echo "$out is a folder" >&2; exit 2; }
case $out in /*) ;; *) out=$PWD/$out ;; esac
home=${CARGO_HOME:-$HOME/.cargo}
# Settings from outside could run other programs or change the result.
for file in "$home/config" "$home/config.toml" /.cargo/config /.cargo/config.toml; do
  [ ! -e "$file" ] || { echo "$file would change the build. Set CARGO_HOME to a folder without it." >&2; exit 1; }
done
for name in $(env | sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p'); do
  case $name in CARGO_HOME|CARGO_HTTP_*|CARGO_NET_*) ;; CARGO*|RUST*) [ "$name" = RUSTUP_HOME ] || unset "$name" ;; esac
done
# Cargo puts the path of the source into the program's symbols, so the source always lies at this path. Making the
# folder fails if it exists, so two builds never share it and nobody can prepare it.
work=/tmp/sceno-job-build
mkdir -m 700 "$work" || { echo "$work exists. Another build is running, or one was killed: then remove it." >&2; exit 1; }
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
mkdir "$work/crates"
for crate in sceno-job sceno-gpu sceno-simulation; do cp -R "$root/native/crates/$crate" "$work/crates/"; done
# Cargo and rustup take settings from the folder they run in and all above it. /tmp is open to every user, so they run in /.
cd /
RUSTUP_TOOLCHAIN=$(sed -n 's/^channel *= *"\(.*\)"/\1/p' "$work/crates/sceno-job/rust-toolchain.toml") CARGO_TARGET_DIR=$work/target CARGO_INCREMENTAL=0 \
  RUSTFLAGS="--remap-path-prefix=$home=/cargo" cargo build --quiet --locked --release $with --manifest-path "$work/crates/sceno-job/Cargo.toml"
cp "$work/target/release/sceno-job" "$out"
sum=$(sha256sum "$out"); echo "${sum%% *}"
