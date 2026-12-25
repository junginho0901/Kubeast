#!/usr/bin/env bash
# A stand-in for the CloudWatch exporter (YACE) on the target cluster of scripts/kind-target-stack.sh: one pod that
# serves made-up AWS series, with the Service and ServiceMonitor shape of the prometheus-yet-another-cloudwatch-exporter
# chart. No AWS call and no AWS credential. Passing against it does not show that a real exporter uses these names.
#
#   scripts/kind-aws-metrics.sh up        # apply to the kind cluster (kube-prometheus-stack must be there)
#   scripts/kind-aws-metrics.sh render    # print the manifests; touches no cluster
#   scripts/kind-aws-metrics.sh down      # remove the stand-in's namespace (everything in it)
#
# MODE=yace (default) | yace_quiet (the metrics a working setup can lack are absent) |
#      yace_noiam (the exporter runs, its IAM role is wrong) | cloudwatch_exporter | off (scraped, serves no series)
# Prometheus still answers with the previous MODE's (or KEEP_NAMESPACE_LABEL's) series for an hour, and the connection
# check and the templates tab look back an hour: before judging another one, restart Prometheus (its data is an emptyDir;
# `up` prints the command) and wait for two scrapes. `up` does not restart it itself: that drops every series it holds.
# KEEP_NAMESPACE_LABEL=1 leaves out the relabeling that drops the exporter's `namespace` label.
# TARGET_CLUSTER (default kubeast-target) names a kind cluster; nothing else is written to. Needs kind and kubectl.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER="$ROOT/scripts/kind-aws-metrics/server.py"
TARGET="${TARGET_CLUSTER:-kubeast-target}"
MODE="${MODE:-yace}"
KEEP_NAMESPACE_LABEL="${KEEP_NAMESPACE_LABEL:-0}"

NS=cloudwatch-exporter
APP=prometheus-yet-another-cloudwatch-exporter
NAME=yace-$APP
IMAGE=python:3.12-alpine

usage() {
  echo "usage: $0 up|render|down (MODE=yace|yace_quiet|yace_noiam|cloudwatch_exporter|off, KEEP_NAMESPACE_LABEL=0|1)" >&2
  exit 2
}

check_switches() {
  case "$MODE" in
    yace | yace_quiet | yace_noiam | cloudwatch_exporter | off) ;;
    *) echo "unknown MODE: $MODE" >&2; usage ;;
  esac
  case "$KEEP_NAMESPACE_LABEL" in
    0 | 1) ;;
    *) echo "KEEP_NAMESPACE_LABEL must be 0 or 1: $KEEP_NAMESPACE_LABEL" >&2; usage ;;
  esac
}

render() {
  local checksum
  checksum=$(cksum < "$SERVER" | cut -d' ' -f1)
  cat <<EOF
apiVersion: v1
kind: Namespace
metadata:
  name: $NS
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: $NAME
  namespace: $NS
data:
  server.py: |
EOF
  sed 's/^./    &/' "$SERVER"
  cat <<EOF
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: $NAME
  namespace: $NS
  labels: {app.kubernetes.io/name: $APP, app.kubernetes.io/instance: yace}
spec:
  replicas: 1
  selector:
    matchLabels: {app.kubernetes.io/name: $APP, app.kubernetes.io/instance: yace}
  template:
    metadata:
      labels: {app.kubernetes.io/name: $APP, app.kubernetes.io/instance: yace}
      annotations:
        checksum/server: "$checksum"
    spec:
      terminationGracePeriodSeconds: 0
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        runAsUser: 65534
        seccompProfile: {type: RuntimeDefault}
      containers:
        - name: exporter
          image: $IMAGE
          imagePullPolicy: IfNotPresent
          command: [python, -u, /app/server.py]
          env:
            - {name: MODE, value: "$MODE"}
          ports: [{name: http, containerPort: 5000}]
          readinessProbe:
            httpGet: {path: /healthz, port: http}
            periodSeconds: 5
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: {drop: [ALL]}
          resources: {requests: {cpu: 5m, memory: 32Mi}, limits: {memory: 64Mi}}
          volumeMounts: [{name: app, mountPath: /app}]
      volumes: [{name: app, configMap: {name: $NAME}}]
---
apiVersion: v1
kind: Service
metadata:
  name: $NAME
  namespace: $NS
  labels: {app.kubernetes.io/name: $APP, app.kubernetes.io/instance: yace}
spec:
  selector: {app.kubernetes.io/name: $APP, app.kubernetes.io/instance: yace}
  ports: [{name: http, port: 80, targetPort: 5000}]
---
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: $NAME
  namespace: $NS
  labels: {app.kubernetes.io/name: $APP, app.kubernetes.io/instance: yace}
spec:
  selector:
    matchLabels: {app.kubernetes.io/name: $APP, app.kubernetes.io/instance: yace}
  endpoints:
    - port: http
      metricRelabelings:
        - action: drop
          sourceLabels: [__name__]
          regex: aws_.+_info
EOF
  if [ "$KEEP_NAMESPACE_LABEL" = 0 ]; then
    cat <<EOF
      relabelings:
        - action: labeldrop
          regex: namespace
EOF
  fi
}

# Writes the kubeconfig of the kind cluster $TARGET to $KC, or stops: no other cluster can be reached from here.
kind_only() {
  if ! kind get clusters 2>/dev/null | grep -Fx -- "$TARGET" >/dev/null; then
    echo "no kind cluster named $TARGET (scripts/kind-target-stack.sh up creates it)" >&2
    exit 1
  fi
  KC=$(mktemp)
  trap 'rm -f "$KC"' EXIT
  kind get kubeconfig --name "$TARGET" > "$KC"
  local context
  context=$(kubectl --kubeconfig "$KC" config current-context)
  if [ "$context" != "kind-$TARGET" ]; then
    echo "refusing to continue: context is $context, not kind-$TARGET" >&2
    exit 1
  fi
}

case "${1:-}" in
  up)
    check_switches
    kind_only
    if ! kubectl --kubeconfig "$KC" get crd servicemonitors.monitoring.coreos.com >/dev/null; then
      echo "kube-prometheus-stack is not installed in $TARGET (scripts/kind-target-stack.sh up)" >&2
      exit 1
    fi
    render | kubectl --kubeconfig "$KC" apply -f -
    kubectl --kubeconfig "$KC" -n "$NS" rollout status "deployment/$NAME" --timeout 3m
    echo "stand-in is up in $TARGET (MODE=$MODE, KEEP_NAMESPACE_LABEL=$KEEP_NAMESPACE_LABEL); wait for two scrapes"
    echo "if another MODE or KEEP_NAMESPACE_LABEL ran in the last hour, its series are still answered; restart Prometheus:"
    echo "  kubectl --kubeconfig <(kind get kubeconfig --name $TARGET) -n monitoring delete pod -l app.kubernetes.io/name=prometheus"
    ;;
  render)
    check_switches
    render
    ;;
  down)
    kind_only
    kubectl --kubeconfig "$KC" delete namespace "$NS" --ignore-not-found
    ;;
  *)
    usage
    ;;
esac
