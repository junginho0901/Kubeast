#!/usr/bin/env bash
# VictoriaLogs beside the Loki of scripts/kind-logsearch.sh (run that first: `scripts/kind-logsearch.sh up`): one
# VictoriaLogs in the second cluster (kubeast-b) and a second OpenTelemetry Collector in each cluster sending the same
# container logs to it over OTLP. Kubeast is switched to it with deploy/victorialogs/kubeast-values.yaml.
# deploy/victorialogs/smoke.sh runs the checks against it.
#
#   scripts/kind-victorialogs.sh up       # VictoriaLogs, collectors, seed lines (Kubeast is not touched)
#   scripts/kind-victorialogs.sh seed     # the seed lines again, with new times
#   scripts/kind-victorialogs.sh kubeast  # Kubeast on VictoriaLogs (features.logSearch.backend: victorialogs)
#   scripts/kind-victorialogs.sh loki-smoke  # Kubeast on Loki with the seed lines readable (cluster "default" = kind-dev)
#   scripts/kind-victorialogs.sh loki     # Kubeast back on the Loki of scripts/kind-logsearch.sh
#   scripts/kind-victorialogs.sh down     # VictoriaLogs and the second collectors removed; Kubeast back on Loki
#
# One store kind per cluster (deploy/victorialogs/smoke-mix.sh, the head of that file tells the two scenes):
#   scripts/kind-victorialogs.sh mix-rbac && scripts/kind-victorialogs.sh mix-seed   # Service reads through kubeast-b; mix lines
#   scripts/kind-victorialogs.sh loki-smoke && MIX_SCENE=1 deploy/victorialogs/smoke.sh mix   # installation on Loki
#   scripts/kind-victorialogs.sh mix-qmb-probe && MIX_SCENE=1 MIX_M6_PRE=1 deploy/victorialogs/smoke.sh mix   # M6 query, estimate above 1; then mix-qmb-off if M6 is not run next
#   scripts/kind-victorialogs.sh mix-qmb && MIX_SCENE=1 MIX_QMB=1 deploy/victorialogs/smoke.sh mix; scripts/kind-victorialogs.sh mix-qmb-off
#   scripts/kind-victorialogs.sh kubeast && MIX_SCENE=2 deploy/victorialogs/smoke.sh mix       # installation on VictoriaLogs
#   scripts/kind-victorialogs.sh mix-rbac-down                                                  # the two Roles removed
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KIT="$ROOT/deploy/victorialogs"
KUBECONFIG_PATH="${KUBECONFIG_PATH:-$ROOT/.kubeconfig-kind}"
MAIN="${KIND_CLUSTER_NAME:-kubeast}"
STORE="${LOGSEARCH_STORE_CLUSTER:-kubeast-b}"
NAMESPACE="${NAMESPACE:-kubeast}"
RELEASE="${RELEASE:-kubeast}"
CHART_VERSION="0.13.14"
VL_IMAGE="victoriametrics/victoria-logs:v1.55.0"
COLLECTOR_IMAGE="otel/opentelemetry-collector-contrib:0.166.0"
# the Service the chart makes for release "victorialogs" (helm template vm/victoria-logs-single --version 0.13.14)
VL_SERVICE="victorialogs-victoria-logs-single-server"

main_kubectl() { kubectl --kubeconfig "$KUBECONFIG_PATH" --context "kind-$MAIN" "$@"; }
# helm reads a process-substitution kubeconfig as empty, so the store cluster's kubeconfig goes to a file
STORE_KUBECONFIG="${STORE_KUBECONFIG:-${TMPDIR:-/tmp}/kind-victorialogs-store-kubeconfig}"
store_kubeconfig() { kind export kubeconfig --name "$STORE" --kubeconfig "$STORE_KUBECONFIG" >/dev/null 2>&1; echo "$STORE_KUBECONFIG"; }
store_kubectl() { kubectl --kubeconfig "$(store_kubeconfig)" "$@"; }
kubeast_helm() {
  helm --kubeconfig "$KUBECONFIG_PATH" --kube-context "kind-$MAIN" -n "$NAMESPACE" upgrade "$RELEASE" "$ROOT/helm/kubeast" \
    --reset-then-reuse-values "$@" --wait --timeout 5m | grep -E "REVISION|STATUS"
}

# The node pulls the image itself; where it cannot (a proxy), it is imported from the host's docker.
import_image() {
  docker exec "$1-control-plane" crictl pull "docker.io/$2" >/dev/null 2>&1 && return
  docker image inspect "$2" >/dev/null 2>&1 || docker pull -q "$2" >/dev/null
  docker save "$2" | docker exec --privileged -i "$1-control-plane" \
    ctr --namespace=k8s.io images import --digests --snapshotter=overlayfs - >/dev/null
}

# collector_manifest <k8s.cluster.name> <OTLP logs endpoint>
collector_manifest() {
  sed -e "s|CLUSTER_NAME|$1|" -e "s|VL_OTLP|$2|" "$KIT/collector.yaml"
}

case "${1:-}" in
  up)
    echo "═══ images ═══"
    import_image "$STORE" "$VL_IMAGE"
    import_image "$STORE" "$COLLECTOR_IMAGE"
    import_image "$MAIN" "$COLLECTOR_IMAGE"
    echo "═══ VictoriaLogs in $STORE ═══"
    helm repo add vm https://victoriametrics.github.io/helm-charts/ >/dev/null 2>&1 || true
    helm repo update vm >/dev/null
    helm --kubeconfig "$(store_kubeconfig)" upgrade --install victorialogs vm/victoria-logs-single \
      --version "$CHART_VERSION" -n victorialogs --create-namespace -f "$KIT/values.yaml" --wait --timeout 5m
    echo "═══ collectors ═══"
    collector_manifest "$STORE" "http://$VL_SERVICE.victorialogs.svc:9428/insert/opentelemetry/v1/logs" | store_kubectl apply -f -
    collector_manifest "$MAIN" "http://$STORE-control-plane:31428/insert/opentelemetry/v1/logs" | main_kubectl apply -f -
    store_kubectl -n otel-vl rollout status ds/otel-collector --timeout=120s
    main_kubectl -n otel-vl rollout status ds/otel-collector --timeout=120s
    echo "═══ seed lines ═══"
    "$KIT/seed.sh" both
    echo "Next: scripts/kind-victorialogs.sh kubeast   (Kubeast on VictoriaLogs), then deploy/victorialogs/smoke.sh"
    echo "      (by hand: helm upgrade $RELEASE helm/kubeast --reset-then-reuse-values -f deploy/victorialogs/kubeast-values.yaml)"
    ;;
  seed)
    "$KIT/seed.sh" both
    ;;
  kubeast)
    kubeast_helm -f "$KIT/kubeast-values.yaml"
    ;;
  loki)
    kubeast_helm -f "$ROOT/deploy/kind/logsearch-values.yaml" -f "$KIT/loki-values.yaml"
    ;;
  loki-smoke)
    kubeast_helm -f "$ROOT/deploy/kind/logsearch-values.yaml" -f "$KIT/loki-values.yaml" -f "$KIT/loki-smoke-values.yaml"
    ;;
  down)
    kubeast_helm -f "$ROOT/deploy/kind/logsearch-values.yaml" -f "$KIT/loki-values.yaml"
    main_kubectl delete namespace otel-vl --ignore-not-found
    store_kubectl delete namespace otel-vl --ignore-not-found
    helm --kubeconfig "$(store_kubeconfig)" -n victorialogs uninstall victorialogs || true
    store_kubectl delete namespace victorialogs --ignore-not-found
    ;;
  mix-rbac)
    # The Read group may read the Loki and the VictoriaLogs Services through kubeast-b's API server (the Service stores of
    # the mixed-store checks, deploy/victorialogs/smoke-mix.sh), as scripts/kind-logsearch.sh proxy-rbac does for Loki.
    helm template "$RELEASE" "$ROOT/helm/kubeast" -n "$NAMESPACE" -s templates/impersonation-viewer-proxy.yaml \
      --set 'auth.impersonation.viewerProxyServices[0].namespace=loki' \
      --set 'auth.impersonation.viewerProxyServices[0].service=loki' \
      --set 'auth.impersonation.viewerProxyServices[0].port=3100' \
      --set 'auth.impersonation.viewerProxyServices[1].namespace=victorialogs' \
      --set "auth.impersonation.viewerProxyServices[1].service=$VL_SERVICE" \
      --set 'auth.impersonation.viewerProxyServices[1].port=9428' | store_kubectl apply -f -
    ;;
  mix-rbac-down)
    store_kubectl -n loki delete rolebinding,role kubeast:viewer-proxy --ignore-not-found
    store_kubectl -n victorialogs delete rolebinding,role kubeast:viewer-proxy --ignore-not-found
    ;;
  mix-seed)
    "$KIT/seed-mix.sh"
    ;;
  mix-qmb)
    kubeast_helm -f "$ROOT/deploy/kind/logsearch-values.yaml" -f "$KIT/loki-values.yaml" -f "$KIT/loki-smoke-values.yaml" -f "$KIT/mix-qmb-values.yaml"
    ;;
  mix-qmb-probe)
    kubeast_helm -f "$ROOT/deploy/kind/logsearch-values.yaml" -f "$KIT/loki-values.yaml" -f "$KIT/loki-smoke-values.yaml" -f "$KIT/mix-qmb-probe-values.yaml"
    ;;
  mix-qmb-off)
    kubeast_helm -f "$ROOT/deploy/kind/logsearch-values.yaml" -f "$KIT/loki-values.yaml" -f "$KIT/loki-smoke-values.yaml"
    ;;
  *)
    echo "usage: $0 up|seed|kubeast|loki|loki-smoke|down|mix-rbac|mix-rbac-down|mix-seed|mix-qmb-probe|mix-qmb|mix-qmb-off" >&2
    exit 2
    ;;
esac
