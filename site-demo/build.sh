#!/usr/bin/env bash
# Builds the project site's demo (site/demo/) from the released console, unchanged, and the sample layer in site-demo/.
# Which release and which commit: release.json.
#
#   site-demo/build.sh                                        # npm ci of the release's own lock, then the build
#   KUBEAST_DEMO_NODE_MODULES=<dir> site-demo/build.sh        # use an installed node_modules instead of npm ci
#   KUBEAST_DEMO_BASE=/site/demo/ site-demo/build.sh          # another path than /Kubeast/demo/ (a local preview)
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
HERE="$ROOT/site-demo"
RELEASE="$HERE/.release"
COMMIT=$(node -p 'require(process.argv[1]).commit' "$HERE/release.json")

# The console's source and its starter dashboards at that commit (a shallow clone fetches that one commit).
if [ ! -f "$RELEASE/SOURCE" ] || [ "$(cat "$RELEASE/SOURCE")" != "$COMMIT" ]; then
  if ! git -C "$ROOT" -c gc.auto=0 cat-file -e "$COMMIT^{commit}" 2>/dev/null; then
    git -C "$ROOT" -c gc.auto=0 fetch --no-tags --depth 1 origin "$COMMIT"
  fi
  rm -rf "$RELEASE"
  mkdir -p "$RELEASE"
  git -C "$ROOT" -c gc.auto=0 archive "$COMMIT" frontend services/dashboards-service-go/internal/templates/files | tar -x -C "$RELEASE"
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
# Every query of the demo's dashboards, with every variable value, must have an answer.
node "$HERE/check-queries.mjs"

node "$HERE/build.mjs"
