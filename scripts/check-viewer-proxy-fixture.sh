#!/usr/bin/env bash
# The chart's impersonation-viewer-proxy.yaml rendered with fixed values must equal
# services/k8s-service-go/internal/connectioncheck/testdata/viewer-proxy-case.yaml (labels left out): the Go test
# TestViewerProxyFixMeansWhatTheChartRenders holds the fix Admin → Clusters → Check shows to that file, so the two
# cannot drift apart.
set -euo pipefail
cd "$(dirname "$0")/.."
fixture=services/k8s-service-go/internal/connectioncheck/testdata/viewer-proxy-case.yaml
rendered=$(helm template kubeast helm/kubeast -s templates/impersonation-viewer-proxy.yaml \
  --set auth.impersonation.enabled=true \
  --set features.alertInvestigation.enabled=true \
  --set 'auth.impersonation.viewerProxyServices[0].namespace=monitoring' \
  --set 'auth.impersonation.viewerProxyServices[0].service=opencost' \
  --set 'auth.impersonation.viewerProxyServices[0].port=9003' \
  --set 'auth.impersonation.viewerProxyServices[1].namespace=monitoring' \
  --set 'auth.impersonation.viewerProxyServices[1].service=prometheus-server' \
  --set 'auth.impersonation.viewerProxyServices[1].port=80' |
  awk '
    /^# Source/ { next }
    /^---$/ { if (seen++) print; next }
    /^  labels:$/ { skip = 1; next }
    skip && /^    / { next }
    { skip = 0 }
    NF { print }
  ')
if ! diff <(printf '%s\n' "$rendered") "$fixture"; then
  echo "check-viewer-proxy-fixture: the chart renders something else than $fixture" >&2
  exit 1
fi
echo "check-viewer-proxy-fixture: ok"
