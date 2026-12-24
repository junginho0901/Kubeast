#!/usr/bin/env bash
# The gateway's locations of a module come from the api of its contract (helm/kubeast/files/modules/<name>.yaml,
# kubeast.moduleLocations). This renders a copy of the chart with an example contract that has two entries and a wrong one:
# turned off, the gateway renders as this chart's does; turned on, its locations are mounted in the server block and
# nothing else of the gateway changes; a contract with a wrong entry stops the render. Run from anywhere in the checkout.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
args=(--namespace kubeast --show-only templates/gateway.yaml)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fail=0
say() { echo "$1"; fail=1; }

cp -R helm/kubeast "$work/chart"
contract="$work/chart/files/modules/example.yaml"
write_contract() { printf 'name: %s\napi:\n%s' "$1" "$2" > "$contract"; }
two='  - {prefix: /api/v1/example/, service: example-service, port: 8080}
  - {prefix: /hooks/example, service: example-hooks, port: 8081}
'

for set in "" "--set streams.enabled=true --set gateway.servedByHeader=true"; do
  # shellcheck disable=SC2086 # the value set is words
  helm template kubeast helm/kubeast "${args[@]}" $set > "$work/chart.yaml"
  write_contract example "$two"
  # shellcheck disable=SC2086
  helm template kubeast "$work/chart" "${args[@]}" $set > "$work/off.yaml"
  # shellcheck disable=SC2086
  helm template kubeast "$work/chart" "${args[@]}" $set --set modules.example.enabled=true > "$work/on.yaml"
  name="example module${set:+ with $set}"
  cmp -s "$work/chart.yaml" "$work/off.yaml" || say "$name off: the gateway renders otherwise than this chart's"
  # turned on, the gateway loses no line but its config's checksum
  gone=$(diff "$work/off.yaml" "$work/on.yaml" | grep '^<' || true)
  if [ "$(grep -c . <<<"$gone")" != 1 ] || ! grep -q 'checksum/nginx-config:' <<<"$gone"; then
    say "$name on: lines other than the checksum went: $gone"
  fi
  [ "$(grep -c '^            include /etc/nginx/conf.d/kubeast/server/\*\.conf;$' "$work/on.yaml")" = 1 ] ||
    say "$name on: nginx.conf has not one include of conf.d/kubeast/server"
  grep -A2 'include /etc/nginx/conf.d/kubeast/server/\*\.conf;' "$work/on.yaml" | tail -2 | tr '\n' '|' | grep -qx '        }|    }|' ||
    say "$name on: the include is not the server block's last line"
  for want in '  module-locations.conf: |' '            location ^~ /api/v1/example/ {' '                proxy_pass http://example-service:8080;' \
    '            location ^~ /hooks/example {' '                proxy_pass http://example-hooks:8081;' \
    '              mountPath: /etc/nginx/conf.d/kubeast/server/module-locations.conf' '              subPath: module-locations.conf'; do
    grep -qxF -- "$want" "$work/on.yaml" || say "$name on: no line '$want'"
  done
  grep -q 'add_header' <(sed -n '/module-locations.conf: |/,/^---/p' "$work/on.yaml") && say "$name on: a module location has an add_header"
done

stop() {
  write_contract "$1" "$2"
  if out=$(helm template kubeast "$work/chart" "${args[@]}" --set modules.example.enabled=true 2>&1); then
    say "a contract with $3 renders"
  elif ! grep -qF "$4" <<<"$out"; then
    say "a contract with $3 stops otherwise: $(grep -m1 Error <<<"$out")"
  fi
}
stop other "$two" "another name than its file's" 'name is "other", not "example"'
stop example '  - {prefix: /api, service: example-service, port: 8080}
' "a one-segment prefix" "is not two or more lowercase path segments"
stop example '  - {prefix: /api/v1/clusters, service: example-service, port: 8080}
' "a prefix nginx.conf has" "which files/nginx.conf has a location of already"
stop example '  - {prefix: /api/v1/example/, service: Example_Service, port: 8080}
' "a service that is no Service's name" "is not the name of a Service"
stop example '  - {prefix: /api/v1/example/, service: example-service, port: 70000}
' "port 70000" "is not a port number"
stop example '  - {prefix: /api/v1/example/, service: example-service, port: 8080, path: /api/v1}
' "a path not ending in /" 'api path "/api/v1" in place of prefix "/api/v1/example/"'
stop example '  - {prefix: /api/v1/example, service: example-service, port: 8080, path: /api/v1/}
' "a path for a prefix not ending in /" 'api path "/api/v1/" in place of prefix "/api/v1/example"'

[ "$fail" = 0 ] && echo "module locations: off renders as this chart, on adds them to the server block, wrong entries stop"
exit "$fail"
