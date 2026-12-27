#!/usr/bin/env bash
# The RBAC the chart's ConfigMap kubeast-target-rbac holds (templates/target-rbac-configmap.yaml, what auth-service gives
# the Register cluster window) is what scripts/render-target-rbac.sh renders. Two checks:
#   1. the template list of the script and the list of the ConfigMap's template are the same, in the same order;
#   2. for each values set below, the lines of rbac.yaml equal the script's output lines (comments, blank lines and
#      indentation left out), so a template's `if`, `fail` or file include cannot differ between the two.
# Needs helm. Run from anywhere in the checkout. docs/cluster-requirements.md §1.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
script=scripts/render-target-rbac.sh
cm=helm/kubeast/templates/target-rbac-configmap.yaml

want=$(sed -n 's/^TEMPLATES=(\(.*\))$/\1/p' "$script" | tr ' ' '\n')
have=$(grep -o 'list "[^)]*' "$cm" | head -n 1 | sed -e 's/^list //' -e 's/ *}}.*//' | tr -d '"' | tr ' ' '\n' | sed '/^$/d')
if [ -z "$want" ] || [ "$want" != "$have" ]; then
  echo "$script lists:" >&2; echo "$want" >&2
  echo "$cm lists:" >&2; echo "$have" >&2
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# one line per document, sorted: `helm template` puts the documents of a template in its kind order, the ConfigMap keeps
# the template's own, and apply takes them in any order
norm() {
  sed -e 's/^[[:space:]]*//' -e '/^#/d' -e '/^$/d' \
    | awk 'BEGIN{ORS=""} /^---$/{print "\n"; next} {print $0 "\\n"}' | sed '/^$/d' | sort
}

fail=0
# each set: a name, then the helm flags
check() {
  name=$1; shift
  helm template kubeast helm/kubeast --show-only templates/target-rbac-configmap.yaml -f helm/kubeast/values.yaml "$@" \
    | awk '/^  rbac.yaml: \|/{on=1; next} /^  credential.yaml: \|/{on=0} on' | norm > "$work/cm"
  scripts/render-target-rbac.sh -f helm/kubeast/values.yaml "$@" 2> /dev/null | norm > "$work/script"
  if [ ! -s "$work/script" ] || ! diff -u "$work/script" "$work/cm" > "$work/diff"; then
    echo "values set '$name': the ConfigMap's rbac.yaml differs from $script's output"
    head -n 40 "$work/diff" 2> /dev/null || true
    fail=1
  else
    echo "values set '$name': $(wc -l < "$work/script" | tr -d ' ') lines, equal"
  fi
}

check defaults
check "custom roles and proxy services" \
  --set 'auth.impersonation.customRoles[0].name=sre-readonly' --set 'auth.impersonation.customRoles[0].clusterRoles[0]=view' \
  --set 'auth.impersonation.viewerProxyServices[0].namespace=monitoring' --set 'auth.impersonation.viewerProxyServices[0].service=prometheus' --set 'auth.impersonation.viewerProxyServices[0].port=9090'
check "log files, investigator and FlowSchemas" \
  --set features.logFiles.enabled=true --set 'features.logFiles.namespaces[0]=team-a' --set 'features.logFiles.paths[0]=/var/log/app/*.log' \
  --set features.alertInvestigation.enabled=true --set multicluster.flowSchemas.enabled=true
check "alert engine" --set alerting.mode=c \
  --set 'auth.impersonation.viewerProxyServices[0].namespace=monitoring' --set 'auth.impersonation.viewerProxyServices[0].service=prometheus' --set 'auth.impersonation.viewerProxyServices[0].port=9090' \
  --set 'auth.impersonation.viewerProxyServices[0].alertEngine=true'
check "alert rule editor" --set auth.impersonation.alertEditor=true
check "alert receiver editor" --set auth.impersonation.alertReceiverEditor=true
# an install release that leaves the log files RoleBindings out still gives them to a registered cluster
check "log files without bindings in the release" \
  --set features.logFiles.enabled=true --set 'features.logFiles.namespaces[0]=team-a' --set 'features.logFiles.paths[0]=/var/log/app/*.log' \
  --set features.logFiles.bindings=false
# an install namespace other than helm's default: the service accounts the bindings name carry it (and the script, run
# without -n, puts "default" there)
check "another install namespace" -n kubeast \
  --set 'auth.impersonation.customRoles[0].name=sre-readonly' --set 'auth.impersonation.customRoles[0].clusterRoles[0]=view' \
  --set features.alertInvestigation.enabled=true
exit $fail
