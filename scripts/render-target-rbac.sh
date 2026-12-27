#!/usr/bin/env bash
# Render every object a registered cluster needs from Kubeast — the
# impersonation roles, custom roles, the Read group's proxy Roles, the log
# files grant, the alert investigator, the alert rule and receiver editors and the FlowSchemas — from the install
# values plus that cluster's own overlay, so a single apply covers the cluster:
#
#   scripts/render-target-rbac.sh -f values.yaml -f cluster-b.yaml | kubectl --context cluster-b apply -f -
#
# Extra arguments go to `helm template` as they are (`--set`, `--version` with
# KUBEAST_CHART=oci://…). A template that renders nothing for these values (no
# custom roles or proxy services, log files, investigation or FlowSchemas off) is skipped
# with a note on stderr: helm fails on an empty --show-only, so each template
# is rendered on its own. Any other helm error stops the script.
# docs/cluster-requirements.md §1.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CHART="${KUBEAST_CHART:-$ROOT/helm/kubeast}"
TEMPLATES=(impersonation-rbac impersonation-custom-roles impersonation-viewer-proxy logfiles-rbac impersonation-investigator impersonation-alert-engine impersonation-alert-editor impersonation-alert-receiver-editor flowschemas)

if [ $# -eq 0 ]; then
  echo "usage: $0 -f <values.yaml> [-f <cluster values.yaml>] [helm template flags]" >&2
  exit 2
fi

err=$(mktemp)
trap 'rm -f "$err"' EXIT
for t in "${TEMPLATES[@]}"; do
  extra=()
  # the install release may leave the bindings out; a target cluster always gets them
  [ "$t" = logfiles-rbac ] && extra=(--set features.logFiles.bindings=true)
  if out=$(helm template kubeast "$CHART" --show-only "templates/$t.yaml" "$@" ${extra[@]+"${extra[@]}"} 2>"$err"); then
    # from the first document: Helm 4.2.1 to 4.2.x print an OCI chart's Pulled and Digest lines on stdout before it
    printf '%s\n' "$out" | sed -n '/^---/,$p'
  elif grep -q "could not find template templates/$t.yaml" "$err"; then
    echo "skipped templates/$t.yaml: renders nothing for these values" >&2
  else
    cat "$err" >&2
    exit 1
  fi
done
