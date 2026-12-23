#!/usr/bin/env bash
# Core and module boundaries of the Go code, run in a CI job that is not a required check. The parts and
# their rules are in docs/core-and-modules.md; by rule 3 a module does not call another and uses the core's API
# (sign-in, audit and the cluster registry, which keeps each cluster's connection details). Every go.mod is in the
# table below with its part; of the modules in this repository a module requires services/pkg only, and services/pkg
# none, but a module of tests only nested in a service, under "tested", may require that service, whose internal
# packages it tests; there is no go.work, under which a module imports another without requiring it; and a service
# module has no package outside internal/ but main and those under "offered". Prints each crossing; exits 1 on one.
# Usage: scripts/check-module-boundaries.sh
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
own=github.com/junginho0901/kubeast/
modules='
services/pkg                         core
services/auth-service-go             core
services/k8s-service-go              console
services/tool-server                 console
services/tool-server/kubectl         console
services/session-service-go          console
services/model-config-controller-go  console
services/netpol-oracle               console
services/k8s-service-go/internal/promscope/oracle  console
services/dashboards-service-go       dashboards
sdk/go/dashboards                    dashboards
services/deploy-service-go           deploy
services/ci-controller-go            ci
'
offered='
services/model-config-controller-go/api/v1alpha1
services/ci-controller-go/schema
sdk/go/dashboards
'
# a module of tests only (no package but its tests) and the service it is nested in, which it may require
tested='
services/k8s-service-go/internal/promscope/oracle  services/k8s-service-go
'
crossings() {
  find . -name go.mod -not -path '*/node_modules/*' -not -path '*/testdata/*' | sort | while read -r mod; do
    dir=${mod#./}; dir=${dir%/go.mod}
    awk -v d="$dir" '$1 == d { found = 1 } END { exit !found }' <<<"$modules" ||
      echo "module: $dir is in no part; add it to the table in $0"
  done
  find . -name go.work -not -path '*/node_modules/*' | sort | while read -r w; do
    echo "go.work: ${w#./} lets a module import another without requiring it"
  done
  while read -r dir part; do
    [ -n "$dir" ] || continue
    allowed=${own}services/pkg
    [ "$dir" = services/pkg ] && allowed=
    awk '/^require[ \t]*\(/ { block = 1; next } block && /^\)/ { block = 0; next } block { print $1; next }
         /^require[ \t]/ { print $2 }' "$dir/go.mod" | grep -F "$own" | while read -r req; do
      [ "$req" = "$allowed" ] && continue
      awk -v d="$dir" -v r="${req#"$own"}" '$1 == d && $2 == r && index(d, r "/") == 1 { found = 1 } END { exit !found }' <<<"$tested" && continue
      echo "require: $dir ($part) requires ${req#"$own"}; of this repository a module requires services/pkg only, and services/pkg none"
    done
    [ "$dir" = services/pkg ] && continue
    nested=$(awk -v d="$dir/" 'index($1, d) == 1 { print $1 }' <<<"$modules")
    find "$dir" -name '*.go' -not -name '*_test.go' -not -path '*/testdata/*' | sort | while read -r f; do
      d=${f%/*}
      for n in $nested; do case "$d/" in "$n"/*) continue 2 ;; esac; done
      echo "$d $(awk '/^package / { print $2; exit }' "$f")"
    done | sort -u | while read -r d pkg; do
      [ "$pkg" = main ] && continue
      case "${d#"$dir"}/" in */internal/*) continue ;; esac
      grep -qxF "$d" <<<"$offered" ||
        echo "offered: $d (package $pkg) is outside internal/; move it there or add it to offered in $0"
    done
  done <<<"$modules"
}
found=$(crossings)
if [ -n "$found" ]; then
  echo "$found"
  echo "$(wc -l <<<"$found" | tr -d ' ') boundary crossings in the Go code"
  exit 1
fi
echo "Go module boundaries: no crossings"
