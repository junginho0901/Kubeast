#!/usr/bin/env bash
# The profile store for e2e/tests/profiles-reads.spec.ts (E2E_PROFILES=1): a Pyroscope with a Grafana Alloy that scrapes
# its own Go pprof endpoint (service_name=pyroscope-self; Pyroscope's own push of its CPU profile is off so the scrape is
# not refused) and Alloy's own (alloy-self) in the second kind cluster (deploy/kind/profiles-pyroscope.yaml), and the install's
# features.profileStore pointed at it for the cluster `default` (deploy/kind/profiles-values.yaml).
#
#   scripts/kind-profiles.sh up     # applies the store to kubeast-b, waits for it, upgrades the release with the profile values
#   scripts/kind-profiles.sh down   # turns features.profileStore off, empties the store address list and deletes the store from kubeast-b
#
# The release is the dev install of scripts/kind-deploy.sh (context kind-$KIND_CLUSTER_NAME, namespace $KUBEAST_NAMESPACE).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MAIN="${KIND_CLUSTER_NAME:-kubeast}"
SECOND="${KUBEAST_SECOND_CLUSTER:-kubeast-b}"
NAMESPACE="${KUBEAST_NAMESPACE:-kubeast}"
RELEASE="${KUBEAST_RELEASE:-kubeast}"
STORE="$ROOT/deploy/kind/profiles-pyroscope.yaml"
VALUES="$ROOT/deploy/kind/profiles-values.yaml"

KC="$(mktemp)"
trap 'rm -f "$KC"' EXIT
kind get kubeconfig --name "$SECOND" > "$KC"
second_kubectl() { kubectl --kubeconfig "$KC" "$@"; }
main_helm() { helm --kube-context "kind-$MAIN" -n "$NAMESPACE" "$@"; }

case "${1:-}" in
  up)
    second_kubectl apply -f "$STORE"
    for d in $(second_kubectl -n pyroscope get deploy -o name); do
      second_kubectl -n pyroscope rollout status "$d" --timeout=240s
    done
    main_helm upgrade "$RELEASE" "$ROOT/helm/kubeast" --reset-then-reuse-values -f "$VALUES" --history-max 0 --wait --timeout 5m
    ;;
  down)
    main_helm upgrade "$RELEASE" "$ROOT/helm/kubeast" --reuse-values --set features.profileStore.enabled=false --set-json 'features.clusterStoreAllowedHosts=[]' --history-max 0 --wait --timeout 5m
    second_kubectl delete -f "$STORE" --ignore-not-found --wait=false
    ;;
  *)
    echo "usage: $0 up|down" >&2
    exit 2
    ;;
esac
