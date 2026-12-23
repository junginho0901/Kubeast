#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KIND_CLUSTER_NAME="${KIND_CLUSTER_NAME:-kubeast}"
NAMESPACE="${NAMESPACE:-kubeast}"
RELEASE="${RELEASE:-kubeast}"
IMAGE_TAG="${IMAGE_TAG:-local}"
WAIT="${WAIT:-true}"
DEFAULT_KUBECONFIG_PATH="/tmp/kubeast-kubeconfig"

resolve_kubeconfig_path() {
  # Priority:
  # 1) explicit KUBECONFIG_PATH
  # 2) explicit KUBECONFIG (single file path only)
  # 3) repo-local .kubeconfig-kind
  # 4) legacy default path
  if [[ -n "${KUBECONFIG_PATH:-}" ]]; then
    printf '%s\n' "${KUBECONFIG_PATH}"
    return
  fi

  if [[ -n "${KUBECONFIG:-}" && "${KUBECONFIG}" != *:* ]]; then
    printf '%s\n' "${KUBECONFIG}"
    return
  fi

  if [[ -f "${ROOT}/.kubeconfig-kind" ]]; then
    printf '%s\n' "${ROOT}/.kubeconfig-kind"
    return
  fi

  printf '%s\n' "${DEFAULT_KUBECONFIG_PATH}"
}

KUBECONFIG_PATH="$(resolve_kubeconfig_path)"
export KUBECONFIG="${KUBECONFIG_PATH}"

usage() {
  cat <<USAGE
Usage: scripts/rebuild-kind.sh [options] <service...>

Rebuild one or more service images, load into kind, and rollout restart.

Options:
  --all                Rebuild all known services
  --list               List available services
  --tag <tag>           Image tag (default: dev)
  --cluster <name>      Kind cluster name (default: kubeast)
  --namespace <ns>      Kubernetes namespace (default: kubeast)
  --no-wait             Do not wait for rollout to finish
  -h, --help            Show this help

Examples:
  scripts/rebuild-kind.sh ai-service frontend
  scripts/rebuild-kind.sh --tag dev --cluster kubeast tool-server
  scripts/rebuild-kind.sh --all
USAGE
}

list_services() {
  printf '%s\n' "Available services:" \
    "  auth-service" \
    "  ai-service" \
    "  k8s-service" \
    "  session-service (Go)" \
    "  frontend" \
    "  tool-server" \
    "  model-config-controller-go" \
    "  dashboards-service (Go; rolled out only where modules.dashboards.enabled installed it)" \
    "  gateway (no image build: helm upgrade with the release's values re-renders nginx.conf)"
}

if ! command -v kind >/dev/null 2>&1; then
  echo "kind is required but not installed." >&2
  exit 1
fi

if ! command -v kubectl >/dev/null 2>&1; then
  echo "kubectl is required but not installed." >&2
  exit 1
fi

if [[ ! -f "$KUBECONFIG_PATH" ]]; then
  echo "KUBECONFIG not found at ${KUBECONFIG_PATH}." >&2
  echo "Set KUBECONFIG_PATH, or export KUBECONFIG to a single file path, or place .kubeconfig-kind at repo root." >&2
  exit 1
fi

get_context() {
  case "$1" in
    auth-service) echo "services" ;;
    ai-service) echo "services/ai-service" ;;
    k8s-service) echo "services" ;;
    session-service) echo "services" ;;
    frontend) echo "frontend" ;;
    tool-server) echo "services" ;;
    model-config-controller-go) echo "services/model-config-controller-go" ;;
    dashboards-service) echo "services" ;;
    *) echo "" ;;
  esac
}

# Returns a custom Dockerfile path relative to context, if needed.
get_dockerfile() {
  case "$1" in
    auth-service) echo "auth-service-go/Dockerfile" ;;
    session-service) echo "session-service-go/Dockerfile" ;;
    k8s-service) echo "k8s-service-go/Dockerfile" ;;
    tool-server) echo "tool-server/Dockerfile" ;;
    dashboards-service) echo "dashboards-service-go/Dockerfile" ;;
    *) echo "" ;;
  esac
}

get_deploys() {
  case "$1" in
    auth-service) echo "auth-service" ;;
    ai-service) echo "ai-service" ;;
    k8s-service) echo "k8s-service k8s-service-query k8s-service-stream" ;;
    session-service) echo "session-service" ;;
    frontend) echo "frontend" ;;
    tool-server) echo "tool-server" ;;
    model-config-controller-go) echo "model-config-controller-go" ;;
    dashboards-service) echo "dashboards-service" ;;
    *) echo "" ;;
  esac
}

# A Deployment the release has only while a value turns it on: a module's (modules.<name>.enabled), and the query pool
# and the stream role, which run k8s-service's image.
optional_deploy() {
  case "$1" in
    dashboards-service | k8s-service-query | k8s-service-stream) return 0 ;;
    *) return 1 ;;
  esac
}

SERVICES=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --list)
      list_services
      exit 0
      ;;
    --all)
      SERVICES=("auth-service" "ai-service" "k8s-service" "session-service" "frontend" "tool-server" "model-config-controller-go" "dashboards-service" "gateway")
      shift
      ;;
    --tag)
      IMAGE_TAG="$2"
      shift 2
      ;;
    --cluster)
      KIND_CLUSTER_NAME="$2"
      shift 2
      ;;
    --namespace)
      NAMESPACE="$2"
      shift 2
      ;;
    --no-wait)
      WAIT="false"
      shift
      ;;
    *)
      SERVICES+=("$1")
      shift
      ;;
  esac
done

if [[ ${#SERVICES[@]} -eq 0 ]]; then
  usage
  exit 1
fi

if ! kind get clusters | grep -x "$KIND_CLUSTER_NAME" >/dev/null; then
  echo "Kind cluster '$KIND_CLUSTER_NAME' not found. Create it first." >&2
  exit 1
fi

# The gateway ConfigMap is chart output (helm/kubeast/files/nginx.conf), so it is re-rendered through helm with
# the values the release already has: helm keeps owning it, and the gateway Deployment's checksum annotation
# rolls the pods when nginx.conf changed. (Writing it with kubectl apply made kubectl the field owner, and the
# next helm upgrade — server-side apply in Helm 4 — stopped on the conflict.)
update_gateway() {
  echo "═══ Updating gateway (helm upgrade ${RELEASE} --reset-then-reuse-values) ═══"
  if [[ "$WAIT" == "true" ]]; then
    helm upgrade "$RELEASE" "$ROOT/helm/kubeast" -n "$NAMESPACE" --reset-then-reuse-values --wait --timeout 5m
  else
    helm upgrade "$RELEASE" "$ROOT/helm/kubeast" -n "$NAMESPACE" --reset-then-reuse-values
  fi
}

build_and_load() {
  local svc="$1"

  # gateway is ConfigMap-only, no image build
  if [[ "$svc" == "gateway" ]]; then
    update_gateway
    return
  fi

  local ctx
  ctx="$(get_context "$svc")"
  local image="kubeast/${svc}:${IMAGE_TAG}"

  if [[ -z "$ctx" ]]; then
    echo "Unknown service: $svc" >&2
    list_services
    exit 1
  fi

  local dockerfile
  dockerfile="$(get_dockerfile "$svc")"

  echo "═══ Building ${image} ═══"
  if [[ -n "$dockerfile" ]]; then
    docker build ${DOCKER_BUILD_ARGS:-} -t "$image" -f "$ROOT/$ctx/$dockerfile" "$ROOT/$ctx"
  else
    docker build ${DOCKER_BUILD_ARGS:-} -t "$image" "$ROOT/$ctx"
  fi
  echo "═══ Loading ${image} into kind (${KIND_CLUSTER_NAME}) ═══"
  kind load docker-image "$image" --name "$KIND_CLUSTER_NAME"

  echo "═══ Rolling out ${svc} ═══"
  local deploys
  deploys="$(get_deploys "$svc")"
  for dep in $deploys; do
    if optional_deploy "$dep" && ! kubectl -n "$NAMESPACE" get "deploy/${dep}" >/dev/null 2>&1; then
      echo "${dep} is not installed (it is off in the release): the image is loaded, nothing to roll out"
      continue
    fi
    kubectl -n "$NAMESPACE" rollout restart "deploy/${dep}"
    if [[ "$WAIT" == "true" ]]; then
      kubectl -n "$NAMESPACE" rollout status "deploy/${dep}" --timeout=180s
    fi
  done
}

for svc in "${SERVICES[@]}"; do
  build_and_load "$svc"
done

echo "Done."
