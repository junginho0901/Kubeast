#!/usr/bin/env bash
# A Parca server in one kind cluster (deploy/kind/profiles-parca.yaml) and the profile store switch of the install there
# (deploy/kind/profiles-parca-values.yaml). The store itself is registered on screen or by the API.
#
#   KIND_CLUSTER_NAME=kubeast-v091 scripts/kind-profiles-parca.sh up
#   KIND_CLUSTER_NAME=kubeast-v091 scripts/kind-profiles-parca.sh down
#
# KIND_CLUSTER_NAME must be kubeast-v091: the labels and addresses of the two files are its own. up saves the values the
# release had (KUBEAST_VALUES_BACKUP) and down puts them back; a store registered by hand is deleted by hand.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLUSTER="${KIND_CLUSTER_NAME:-}"
[[ "$CLUSTER" == kubeast-v091 ]] || { echo "KIND_CLUSTER_NAME must be kubeast-v091" >&2; exit 2; }
SAVED="${KUBEAST_VALUES_BACKUP:-$HOME/.kubeast-values-before-parca.yaml}"
NAMESPACE="${KUBEAST_NAMESPACE:-kubeast}"
RELEASE="${KUBEAST_RELEASE:-kubeast}"
STORE="$ROOT/deploy/kind/profiles-parca.yaml"
VALUES="$ROOT/deploy/kind/profiles-parca-values.yaml"

KC="$(mktemp)"
trap 'rm -f "$KC"' EXIT
kind get kubeconfig --name "$CLUSTER" > "$KC"
kc() { kubectl --kubeconfig "$KC" "$@"; }
hm() { helm --kubeconfig "$KC" -n "$NAMESPACE" "$@"; }

case "${1:-}" in
  up)
    # a second up must not save the values the first one wrote
    if [[ ! -e "$SAVED" ]]; then
      hm get values "$RELEASE" -o yaml > "$SAVED.tmp"
      mv "$SAVED.tmp" "$SAVED"
    fi
    kc apply -f "$STORE"
    kc -n parca rollout status deploy/parca --timeout=240s
    hm upgrade "$RELEASE" "$ROOT/helm/kubeast" --reset-then-reuse-values -f "$VALUES" --history-max 0 --wait --timeout 5m
    ;;
  down)
    [[ -f "$SAVED" ]] || { echo "no saved values at $SAVED: nothing changed" >&2; exit 2; }
    hm upgrade "$RELEASE" "$ROOT/helm/kubeast" --reset-values -f "$SAVED" --history-max 0 --wait --timeout 5m
    rm -f "$SAVED"
    kc delete -f "$STORE" --ignore-not-found --wait=false
    ;;
  *)
    echo "usage: $0 up|down" >&2
    exit 2
    ;;
esac
