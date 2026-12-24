#!/usr/bin/env bash
# The standard target-cluster stack of docs/target-stack.md on a new kind cluster, so the document can be followed and
# checked from nothing: metrics-server, kube-prometheus-stack, OpenCost, Loki with an OpenTelemetry Collector, Tempo, each
# with the example values of deploy/examples/target-cluster/. e2e/tests/target-stack.spec.ts runs against this.
#
#   scripts/kind-target-stack.sh up            # create the cluster and install the stack
#   scripts/kind-target-stack.sh register      # register it with Kubeast and grant the Read group the proxy reads
#   scripts/kind-target-stack.sh down          # delete the cluster
#
# Behind a TLS-inspecting proxy the node must trust it before it pulls the images: set TARGET_NODE_HOOK to a command that
# gets the cluster name (run on every up), as CILIUM_NODE_HOOK for scripts/kind-cilium.sh.
# The cluster is a kind cluster of its own (TARGET_CLUSTER, default kubeast-target); the Kubeast install and the other
# development clusters are not touched. Needs kind, helm, kubectl and docker; `register` also curl and jq.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXAMPLES="$ROOT/deploy/examples/target-cluster"
TARGET="${TARGET_CLUSTER:-kubeast-target}"
MAIN="${KIND_CLUSTER_NAME:-kubeast}"
KUBECONFIG_PATH="${KUBECONFIG_PATH:-$ROOT/.kubeconfig-kind}"
NAMESPACE="${NAMESPACE:-kubeast}"
RELEASE="${RELEASE:-kubeast}"
COLLECTOR_CLUSTER_NAME="${COLLECTOR_CLUSTER_NAME:-$TARGET}"

METRICS_SERVER_VERSION=3.14.0
KPS_VERSION=96.2.1
OPENCOST_VERSION=2.5.35
LOKI_VERSION=22.0.1
OTEL_COLLECTOR_VERSION=0.184.3
TEMPO_VERSION=3.2.2

target_kubeconfig() { kind get kubeconfig --name "$TARGET"; }

# helm_install <release> <chart> <version> <namespace> [helm args...]
helm_install() {
  local release=$1 chart=$2 version=$3 ns=$4
  shift 4
  helm --kubeconfig "$KC" upgrade --install "$release" "$chart" --version "$version" \
    -n "$ns" --create-namespace --wait --timeout 10m "$@"
}

case "${1:-}" in
  up)
    KC=$(mktemp)
    OTEL_VALUES=$(mktemp)
    trap 'rm -f "$KC" "$OTEL_VALUES"' EXIT
    # --kubeconfig keeps kind from making the new cluster the default context of ~/.kube/config
    kind get clusters 2>/dev/null | grep -x "$TARGET" >/dev/null || kind create cluster --name "$TARGET" --kubeconfig "$KC"
    target_kubeconfig > "$KC"
    if [ -n "${TARGET_NODE_HOOK:-}" ]; then $TARGET_NODE_HOOK "$TARGET"; fi
    helm repo add metrics-server https://kubernetes-sigs.github.io/metrics-server/ >/dev/null 2>&1 || true
    helm repo add prometheus-community https://prometheus-community.github.io/helm-charts >/dev/null 2>&1 || true
    helm repo add opencost https://opencost.github.io/opencost-helm-chart >/dev/null 2>&1 || true
    helm repo add grafana-community https://grafana-community.github.io/helm-charts >/dev/null 2>&1 || true
    helm repo add open-telemetry https://open-telemetry.github.io/opentelemetry-helm-charts >/dev/null 2>&1 || true
    helm repo update >/dev/null
    echo "=== metrics-server ==="
    helm_install metrics-server metrics-server/metrics-server "$METRICS_SERVER_VERSION" kube-system \
      --set 'args={--kubelet-insecure-tls}'
    echo "=== kube-prometheus-stack ==="
    helm_install kube-prometheus-stack prometheus-community/kube-prometheus-stack "$KPS_VERSION" monitoring \
      -f "$EXAMPLES/kube-prometheus-stack-values.yaml"
    echo "=== OpenCost ==="
    helm_install opencost opencost/opencost "$OPENCOST_VERSION" opencost \
      -f "$EXAMPLES/opencost-values.yaml" \
      --set opencost.prometheus.internal.serviceName=kube-prometheus-stack-prometheus
    echo "=== Loki ==="
    helm_install loki grafana-community/loki "$LOKI_VERSION" loki -f "$EXAMPLES/loki-values.yaml"
    echo "=== OpenTelemetry Collector ==="
    sed "s|CLUSTER_NAME|$COLLECTOR_CLUSTER_NAME|" "$EXAMPLES/otel-collector-values.yaml" > "$OTEL_VALUES"
    helm_install otel-collector open-telemetry/opentelemetry-collector "$OTEL_COLLECTOR_VERSION" otel -f "$OTEL_VALUES"
    echo "=== Tempo ==="
    helm_install tempo grafana-community/tempo "$TEMPO_VERSION" tempo -f "$EXAMPLES/tempo-values.yaml"
    echo "stack is up in kind cluster $TARGET; next: scripts/kind-target-stack.sh register"
    ;;
  register)
    # impersonation RBAC and the Read group's proxy reads, as docs/target-stack.md "Kubeast settings" describes
    KC=$(mktemp)
    trap 'rm -f "$KC"' EXIT
    target_kubeconfig > "$KC"
    kubectl --kubeconfig "$KC" apply -f "$ROOT/helm/kubeast/files/impersonation-rbac.yaml"
    helm template "$RELEASE" "$ROOT/helm/kubeast" -n "$NAMESPACE" -s templates/impersonation-viewer-proxy.yaml \
      --set 'auth.impersonation.viewerProxyServices[0].namespace=monitoring' \
      --set 'auth.impersonation.viewerProxyServices[0].service=prometheus-operated' \
      --set 'auth.impersonation.viewerProxyServices[0].port=9090' \
      --set 'auth.impersonation.viewerProxyServices[1].namespace=opencost' \
      --set 'auth.impersonation.viewerProxyServices[1].service=opencost' \
      --set 'auth.impersonation.viewerProxyServices[1].port=9003' \
      --set 'auth.impersonation.viewerProxyServices[2].namespace=loki' \
      --set 'auth.impersonation.viewerProxyServices[2].service=loki' \
      --set 'auth.impersonation.viewerProxyServices[2].port=3100' \
      --set 'auth.impersonation.viewerProxyServices[3].namespace=tempo' \
      --set 'auth.impersonation.viewerProxyServices[3].service=tempo' \
      --set 'auth.impersonation.viewerProxyServices[3].port=3200' \
      | kubectl --kubeconfig "$KC" apply -f -
    # the Kubeast on kind has only features.prometheus on: turn on the three the spec reads
    helm --kubeconfig "$KUBECONFIG_PATH" --kube-context "kind-$MAIN" -n "$NAMESPACE" upgrade "$RELEASE" "$ROOT/helm/kubeast" \
      --reset-then-reuse-values --set features.logSearch.enabled=true --set features.traceStore.enabled=true \
      --set features.callGraph.enabled=true --wait --timeout 5m | grep -E "REVISION|STATUS"
    "$ROOT/scripts/add-kind-cluster.sh" "$TARGET"
    echo "registered; set the cluster's Prometheus, log and trace Services in Admin → Clusters → Edit (docs/target-stack.md)"
    ;;
  down)
    kind delete cluster --name "$TARGET"
    ;;
  *)
    echo "usage: $0 up|register|down" >&2
    exit 2
    ;;
esac
