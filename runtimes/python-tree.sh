#!/usr/bin/env bash
# python-tree.sh <folder with a whole Python> <new folder> <requirements.lock>
# Makes the folder that a Python runtime is started from: a copy of that Python
# and the packages of the lock file. It downloads only those packages, each by
# its digest and none from source. It holds no model and no credential. The last
# line is the digest for a grant.
set -euo pipefail
python=$(cd "$1" && pwd -P) out=$2 lock=$(cd "$(dirname "$3")" && pwd)/$(basename "$3")
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
[ ! -e "$out" ] || { echo "$out is already there" >&2; exit 2; }
[ -f "$lock" ] || { echo "there is no $lock" >&2; exit 2; }
if grep -vE '^[a-z0-9][a-zA-Z0-9._-]*==[^ ]+( ; [^\\]+)? \\$|^    --hash=sha256:[0-9a-f]{64}( \\)?$' "$lock" | grep -q .; then echo "the lock file has a line without a pinned version or digest" >&2; exit 2; fi

mkdir "$out" && out=$(cd "$out" && pwd -P)
cp -a "$python/." "$out/"
program=$(find "$out/bin" -maxdepth 1 -type f -name 'python3.*' ! -name '*config*' | head -1)
[ -n "$program" ] || { echo "there is no python3 in $python/bin" >&2; exit 2; }
# An empty environment: no index, token or option of the user reaches pip.
env -i PATH=/usr/bin:/bin HOME="$out/none" LANG=C.UTF-8 ${HTTPS_PROXY:+HTTPS_PROXY="$HTTPS_PROXY"} ${SSL_CERT_FILE:+SSL_CERT_FILE="$SSL_CERT_FILE"} \
  "$program" -I -B -m pip install --quiet --isolated --no-input --no-cache-dir --no-compile --no-deps --only-binary :all: --require-hashes --break-system-packages -r "$lock" >&2
# What differs from build to build, or could be started by name.
find "$out" -type d -name __pycache__ -prune -exec rm -rf {} +
find "$out/bin" -maxdepth 1 -type f ! -name 'python3.*' -delete
if find "$out" -type f \( -name '*.safetensors' -o -name '*.gguf' \) | grep -q .; then echo "a package holds model weights" >&2; exit 1; fi
chmod -R go-w "$out"
node "$root/runtimes/tree-digest.mjs" "$out"
