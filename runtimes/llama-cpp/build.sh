#!/usr/bin/env bash
# build.sh <clone of llama.cpp> <new folder> <cpu|metal|cuda> [jobs]
# Builds llama-server from a clone that is already here. It downloads nothing,
# needs no model and installs nothing. The last line is the digest for a grant.
set -euo pipefail
src=$(cd "$1" && pwd) out=$2 kind=$3 jobs=${4:-2}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
read_json() { node -e 'const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const v = process.argv[2].split(".").reduce((a, k) => a?.[k], r); if (v === undefined) process.exit(3); console.log(Array.isArray(v) ? v.join("\n") : v)' "$here/runtime.v1.json" "$1"; }

[ ! -e "$out" ] || { echo "$out is already there" >&2; exit 2; }
special=$(read_json "options.$kind") || { echo "unknown kind of build: $kind" >&2; exit 2; }
[ "$(git -C "$src" rev-parse HEAD)" = "$(read_json source.commit)" ] || { echo "the clone is at another commit" >&2; exit 2; }
[ -z "$(git -C "$src" status --porcelain --ignored)" ] || { echo "the clone has changed or extra files" >&2; exit 2; }

flags=()
while read -r o; do flags+=("-D$o"); done < <(read_json options.all; echo "$special")
# The digest must not depend on where the clone lies.
map="-ffile-prefix-map=$src=/llama.cpp"
cmake -S "$src" -B "$out" "${flags[@]}" "-DCMAKE_C_FLAGS=$map" "-DCMAKE_CXX_FLAGS=$map" "-DFETCHCONTENT_FULLY_DISCONNECTED=ON" > "$out.configure.log" 2>&1 || { tail -20 "$out.configure.log" >&2; exit 1; }
cmake --build "$out" --config Release --target llama-server -j "$jobs" > "$out.build.log" 2>&1 || { tail -20 "$out.build.log" >&2; exit 1; }
server=$out/bin/llama-server
(sha256sum "$server" 2>/dev/null || shasum -a 256 "$server") | cut -d' ' -f1
