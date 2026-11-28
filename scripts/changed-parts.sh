#!/usr/bin/env bash
# Which parts of Kubeast (docs/core-and-modules.md) the changes since <base> touch, and what that asks to run: a change
# inside one of the modules dashboards, deploy or ci alone asks for that module's tests, the core's quick checks and
# the render with the module off; any other change (the core, console, the chart, the gateway, the migrations, CI,
# scripts) asks for everything. It reports and decides nothing: CI runs everything either way.
# Usage: scripts/changed-parts.sh [<base>]   (default: the merge base with origin/main)
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
base=${1:-$(git merge-base origin/main HEAD)}
# A path's part, by its longest prefix in this table; the Go modules are those of scripts/check-module-boundaries.sh
# and the screens' parts those of frontend/eslint.boundaries.config.js.
part_of() {
  case $1 in
    services/dashboards-service-go/* | frontend/src/modules/dashboards/* | helm/kubeast/files/modules/dashboards.yaml) echo dashboards ;;
    services/deploy-service-go/* | frontend/src/modules/deploy/* | helm/kubeast/files/modules/deploy.yaml) echo deploy ;;
    services/ci-controller-go/* | frontend/src/modules/ci/* | helm/kubeast/files/modules/ci.yaml) echo ci ;;
    services/k8s-service-go/* | services/tool-server/* | services/ai-service/* | services/session-service-go/* | \
      services/model-config-controller-go/* | services/netpol-oracle/* | frontend/src/pages/* | \
      frontend/src/components/resource-detail/* | frontend/src/modules/console/* | evals/*) echo console ;;
    docs/* | README.md | README.ko.md | CHANGELOG.md | site/*) echo docs ;;
    *) echo core ;;
  esac
}
files=$(git diff --name-only "$base" HEAD)
if [ -z "$files" ]; then
  echo "no change since ${base:0:12}"
  exit 0
fi
parts=$(while IFS= read -r f; do printf '%s\t%s\n' "$(part_of "$f")" "$f"; done <<<"$files")
printf '%s\n' "$parts" | sort | awk -F'\t' '{n[$1]++} END {for (p in n) printf "  %-10s %d files\n", p, n[p]}' | sort
touched=$(printf '%s\n' "$parts" | cut -f1 | grep -vx docs | sort -u || true)
case $(printf '%s\n' "$touched" | grep -c . || true) in
  0) echo "asks for: the docs checks only" ;;
  1)
    case $touched in
      dashboards | deploy | ci) echo "asks for: the $touched module's tests, the core's quick checks and the render with $touched off" ;;
      *) echo "asks for: everything ($touched)" ;;
    esac
    ;;
  *) echo "asks for: everything ($(tr '\n' ' ' <<<"$touched"| sed 's/ $//'))" ;;
esac
