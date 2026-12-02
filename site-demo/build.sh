#!/usr/bin/env bash
# Builds the project site's demo (site/demo/) from the v0.8.2 console, unchanged, and the sample layer in site-demo/.
#
#   site-demo/build.sh                                        # npm ci of v0.8.2's own lock, then the build
#   KUBEAST_DEMO_NODE_MODULES=<dir> site-demo/build.sh        # use an installed node_modules instead of npm ci
#   KUBEAST_DEMO_BASE=/site/demo/ site-demo/build.sh          # another path than /Kubeast/demo/ (a local preview)
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
HERE="$ROOT/site-demo"
RELEASE="$HERE/.release"
COMMIT=49b1e68c1176af833db6c12237cee35f024e6a8b   # v0.8.2

# The console's source at v0.8.2 (a shallow clone fetches that one commit).
if [ ! -f "$RELEASE/SOURCE" ] || [ "$(cat "$RELEASE/SOURCE")" != "$COMMIT" ]; then
  if ! git -C "$ROOT" -c gc.auto=0 cat-file -e "$COMMIT^{commit}" 2>/dev/null; then
    git -C "$ROOT" -c gc.auto=0 fetch --no-tags --depth 1 origin "$COMMIT"
  fi
  rm -rf "$RELEASE"
  mkdir -p "$RELEASE"
  git -C "$ROOT" -c gc.auto=0 archive "$COMMIT" frontend | tar -x -C "$RELEASE"
  echo "$COMMIT" > "$RELEASE/SOURCE"
fi

# Its dependencies.
if [ ! -e "$RELEASE/frontend/node_modules" ]; then
  if [ -n "${KUBEAST_DEMO_NODE_MODULES:-}" ]; then
    ln -s "$KUBEAST_DEMO_NODE_MODULES" "$RELEASE/frontend/node_modules"
  else
    (cd "$RELEASE/frontend" && npm ci --no-audit --no-fund)
  fi
fi
# The demo's own imports (react, axios, …) resolve to the same packages as the console's.
ln -sfn "$RELEASE/frontend/node_modules" "$HERE/node_modules"
# vite builds without a type check, so the entry and the sample layer are checked against the console first.
"$HERE/node_modules/.bin/tsc" -p "$HERE/tsconfig.check.json"

node "$HERE/build.mjs"
