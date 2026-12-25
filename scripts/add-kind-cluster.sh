#!/usr/bin/env bash
# Spin up an extra local kind cluster and register it with kubeast as an
# EXTERNAL cluster, so you can exercise the multi-cluster paths with 3+ clusters
# without needing more real K8s servers.
#
# How the networking works: kind puts every cluster's control-plane container on
# the shared `kind` docker bridge. The kubeast pods reach it through their own
# node (which is on that bridge). We use `kind get kubeconfig --internal`, whose
# server is the CONTAINER NAME (https://<name>-control-plane:6443) rather than an
# IP — docker's embedded DNS resolves that name to the container's CURRENT IP, so
# the registration SURVIVES docker restarts that reshuffle bridge IPs. The kind
# apiserver cert already lists the container name in its SANs, so TLS verifies
# normally (no insecure-skip needed).
#
# Usage:
#   scripts/add-kind-cluster.sh <name> [--token <admin-jwt>] [--gateway http://localhost:30080] [--addons]
#   scripts/add-kind-cluster.sh test2
#   scripts/add-kind-cluster.sh default --addons   # the e2e suite's second cluster: metrics-server,
#                                                   # kube-state-metrics, Prometheus, OpenCost (deploy/kind/second-cluster.yaml)
#                                                   # and Kyverno 1.20.0 with two Audit policies (deploy/kind/kyverno-*.yaml)
#
# Provide an admin JWT via --token or KUBEAST_TOKEN, or set
# KUBEAST_EMAIL/KUBEAST_PASSWORD to log in automatically.
set -euo pipefail

NAME="${1:?usage: add-kind-cluster.sh <name>}"; shift || true
GATEWAY="${KUBEAST_GATEWAY:-http://localhost:30080}"
TOKEN="${KUBEAST_TOKEN:-}"
ADDONS=0
while [ $# -gt 0 ]; do
  case "$1" in
    --token) TOKEN="$2"; shift 2;;
    --gateway) GATEWAY="$2"; shift 2;;
    --addons) ADDONS=1; shift;;
    *) echo "unknown arg: $1" >&2; exit 1;;
  esac
done

# 1. Create the kind cluster (idempotent).
if ! kind get clusters 2>/dev/null | grep -x "$NAME" >/dev/null; then
  echo "═══ creating kind cluster '$NAME' ═══"
  kind create cluster --name "$NAME"
else
  echo "kind cluster '$NAME' already exists"
fi

# 2. Build an in-cluster-reachable kubeconfig. `--internal` points the server at
#    the control-plane CONTAINER NAME, which docker DNS resolves to its current
#    IP — stable across docker restarts, and TLS-verifiable against the kind cert.
CP="${NAME}-control-plane"
echo "control-plane $CP → https://$CP:6443 (docker-DNS name, IP-reshuffle-proof)"
KUBECONFIG_BLOB=$(kind get kubeconfig --internal --name "$NAME")

# 4. Get an admin token if not supplied.
if [ -z "$TOKEN" ]; then
  if [ -n "${KUBEAST_EMAIL:-}" ] && [ -n "${KUBEAST_PASSWORD:-}" ]; then
    TOKEN=$(curl -s -o /dev/null -D - -X POST -H 'Content-Type: application/json' \
      -d "$(jq -nc --arg e "$KUBEAST_EMAIL" --arg p "$KUBEAST_PASSWORD" '{email:$e,password:$p}')" \
      "$GATEWAY/api/v1/auth/login" | awk -f "$(dirname "$0")/session-token.awk")
  fi
fi
[ -n "$TOKEN" ] || { echo "no admin token — pass --token or set KUBEAST_EMAIL/PASSWORD" >&2; exit 1; }

# 4b. Cluster-side RBAC for impersonation: kubeast acts as the signed-in user in
#     groups kubeast:viewer/operator/admin, so those groups need bindings here.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
echo "═══ applying impersonation RBAC to '$NAME' ═══"
kubectl --kubeconfig <(kind get kubeconfig --name "$NAME") apply -f "$ROOT/helm/kubeast/files/impersonation-rbac.yaml"

# 4c. Optional add-ons (deploy/kind/second-cluster.yaml). Images present on the host are imported
#     the way kind-deploy.sh does it, so a node behind a proxy does not have to pull them.
if [ "$ADDONS" = 1 ]; then
  echo "═══ applying add-ons to '$NAME' ═══"
  sed -n 's/^ *image: *"\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "$ROOT/deploy/kind/second-cluster.yaml" "$ROOT/deploy/kind/alertmanager.yaml" | sort -u \
    | while IFS= read -r image; do
      if docker image inspect "$image" >/dev/null 2>&1; then
        docker save "$image" | docker exec --privileged -i "$CP" \
          ctr --namespace=k8s.io images import --digests --snapshotter=overlayfs - >/dev/null
      fi
    done
  kubectl --kubeconfig <(kind get kubeconfig --name "$NAME") apply -f "$ROOT/deploy/kind/second-cluster.yaml"
  for d in kube-system/metrics-server kube-system/kube-state-metrics monitoring/prometheus; do  # node-exporter is a DaemonSet, checked below
    kubectl --kubeconfig <(kind get kubeconfig --name "$NAME") -n "${d%/*}" rollout status "deploy/${d#*/}" --timeout=3m
  done
  kubectl --kubeconfig <(kind get kubeconfig --name "$NAME") -n monitoring rollout status ds/node-exporter --timeout=3m
  # Read users (kubeast:viewer) may GET this Prometheus and OpenCost through the API server proxy, nothing else
  # (templates/impersonation-viewer-proxy.yaml rendered with this cluster's two Services; viewer-proxy.spec.ts).
  # With the dev values the alert investigator is bound too (features.alertInvestigation on).
  helm template kubeast "$ROOT/helm/kubeast" -s templates/impersonation-viewer-proxy.yaml -f "$ROOT/deploy/kind/values.yaml" \
    --set-json 'auth.impersonation.viewerProxyServices=[{"namespace":"monitoring","service":"prometheus","port":9090},{"namespace":"opencost","service":"opencost","port":9003}]' \
    | kubectl --kubeconfig <(kind get kubeconfig --name "$NAME") apply -f -
  # The alert investigator (deploy/kind/values.yaml turns features.alertInvestigation on): impersonating
  # kubeast:investigator and its read-only ClusterRole (templates/impersonation-investigator.yaml).
  helm template kubeast "$ROOT/helm/kubeast" -s templates/impersonation-investigator.yaml -f "$ROOT/deploy/kind/values.yaml" \
    | kubectl --kubeconfig <(kind get kubeconfig --name "$NAME") apply -f -
  # Alertmanager (alert-investigation.spec.ts) sends every alert to Kubeast's webhook for cluster "default" with the
  # Bearer token copied from the Kubeast install (kubeast-secrets ALERT_WEBHOOK_TOKEN on $KUBEAST_CONTEXT).
  KUBEAST_CONTEXT="${KUBEAST_CONTEXT:-kind-${E2E_KIND_CLUSTER:-kubeast}}"
  kubectl --context "$KUBEAST_CONTEXT" -n "${KUBEAST_NAMESPACE:-kubeast}" get secret kubeast-secrets -o jsonpath='{.data.ALERT_WEBHOOK_TOKEN}' \
    | base64 -d | kubectl --kubeconfig <(kind get kubeconfig --name "$NAME") -n monitoring create secret generic alertmanager-kubeast-webhook \
      --from-file=token=/dev/stdin --dry-run=client -o yaml | kubectl --kubeconfig <(kind get kubeconfig --name "$NAME") apply -f -
  # its webhook goes to the Kubeast install's control plane, the one of KUBEAST_CONTEXT
  sed "s#//kubeast-control-plane:#//${KUBEAST_CONTEXT#kind-}-control-plane:#" "$ROOT/deploy/kind/alertmanager.yaml" \
    | kubectl --kubeconfig <(kind get kubeconfig --name "$NAME") apply -f -
  kubectl --kubeconfig <(kind get kubeconfig --name "$NAME") -n monitoring rollout status deploy/alertmanager --timeout=3m

  # 4d. Kyverno (policy-reports.spec.ts): the pinned chart rendered with deploy/kind/kyverno-values.yaml and
  #     applied server-side, so the cluster holds no Helm release (helm.spec.ts expects `default` to have
  #     none) — --no-hooks keeps the chart's pre-delete webhook cleanup Job from running on apply. Then two
  #     Audit policies (deploy/kind/kyverno-policies.yaml) so PolicyReports exist. Images are imported from
  #     the host when present, like the add-ons above.
  KYVERNO_CHART_VERSION=3.10.0
  for image in reg.kyverno.io/kyverno/kyverno:v1.20.0 reg.kyverno.io/kyverno/kyvernopre:v1.20.0 \
      reg.kyverno.io/kyverno/background-controller:v1.20.0 reg.kyverno.io/kyverno/reports-controller:v1.20.0; do
    if docker image inspect "$image" >/dev/null 2>&1; then
      docker save "$image" | docker exec --privileged -i "$CP" \
        ctr --namespace=k8s.io images import --digests --snapshotter=overlayfs - >/dev/null
    fi
  done
  helm repo add kyverno https://kyverno.github.io/kyverno/ >/dev/null 2>&1 || true
  helm repo update kyverno >/dev/null
  KC=$(mktemp); kind get kubeconfig --name "$NAME" > "$KC"
  kubectl --kubeconfig "$KC" create namespace kyverno --dry-run=client -o yaml | kubectl --kubeconfig "$KC" apply -f -
  SERVER_VERSION=$(kubectl --kubeconfig "$KC" version -o json | jq -r .serverVersion.gitVersion)
  helm template kyverno kyverno/kyverno --version "$KYVERNO_CHART_VERSION" -n kyverno --no-hooks \
    --kube-version "$SERVER_VERSION" -f "$ROOT/deploy/kind/kyverno-values.yaml" \
    | kubectl --kubeconfig "$KC" apply --server-side --force-conflicts -f -
  for d in kyverno-admission-controller kyverno-background-controller kyverno-reports-controller; do
    kubectl --kubeconfig "$KC" -n kyverno rollout status "deploy/$d" --timeout=3m
  done
  rm -f "$KC"
  # The policy webhook answers a few seconds after the pods are Ready ("connection refused" until then).
  for _ in $(seq 1 20); do
    kubectl --kubeconfig <(kind get kubeconfig --name "$NAME") apply -f "$ROOT/deploy/kind/kyverno-policies.yaml" && break
    sleep 3
  done
fi

# 5. Register with kubeast as an external cluster.
echo "═══ registering '$NAME' with kubeast ═══"
BODY=$(jq -nc --arg n "$NAME" --arg kc "$KUBECONFIG_BLOB" \
  '{mode:"external", display_name:$n, kubeconfig:$kc}')
RESP=$(curl -s -w '\n%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d "$BODY" "$GATEWAY/api/v1/clusters")
CODE=$(echo "$RESP" | tail -1); JSON=$(echo "$RESP" | sed '$d')
echo "HTTP $CODE: $JSON"
[ "$CODE" = "201" ] || { echo "registration failed" >&2; exit 1; }
echo "✓ '$NAME' registered — switch to it in the cluster picker."
