#!/usr/bin/env bash
# Runs frontend/public/downloads/kubeast-cluster-add.sh against a fake kubectl and a fake curl put first on the PATH:
# the calls it makes and their order, that it stops when the identity is not cluster-admin or the kubeconfig skips TLS
# verification, that --dry-run applies nothing, that --remove deletes only what the script made, that the code and the
# token are on no command line and in no output. Written for bash 3.2 (macOS); run it with /bin/bash to hold that.
# No cluster, no network. Run from anywhere in the checkout.
set -u
cd "$(dirname "$0")/.." || exit 1
SCRIPT="$PWD/frontend/public/downloads/kubeast-cluster-add.sh"
CODE=kbr_TESTCODETESTCODETESTCODETESTCODETESTCODE000
TOKEN=the-token-value-from-the-cluster
fail=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }

T=$(mktemp -d "${TMPDIR:-/tmp}/cluster-add-test.XXXXXX") || exit 1
trap 'rm -rf "$T"' EXIT
mkdir "$T/bin"

cat > "$T/bin/kubectl" <<'FAKE'
#!/usr/bin/env bash
echo "kubectl $*" >> "$FAKE_LOG"
args=" $* "
case "$args" in
  *" config current-context "*) echo "ctx-a" ;;
  *"jsonpath=found:"*)
    # the label read of --remove: absent (nothing), without the Kubeast label (found:), or with it
    case "${FAKE_REMOVE:-ours}" in
      absent) ;;
      unlabeled) printf '%s' "found::" ;;
      other) printf '%s' "found:something-else:x" ;;
      *) printf '%s' "found:kubeast:kubeast-a" ;;
    esac ;;
  *"jsonpath={.clusters[0].cluster.server}"*) printf '%s' "https://203.0.113.9:6443" ;;
  *"insecure-skip-tls-verify}"*) printf '%s' "${FAKE_INSECURE:-}" ;;
  *"certificate-authority-data}"*) printf '%s' "Q0E=" ;;
  *" auth can-i "*) echo "${FAKE_CAN_I:-yes}" ;;
  *" get namespace "*)
    ns=${args#* get namespace }; ns=${ns%% *}
    [ -z "${FAKE_NS_FORBIDDEN:-}" ] || { echo "forbidden" >&2; exit 1; }
    case " ${FAKE_NO_NS:-} " in *" $ns "*) ;; *) echo "namespace/$ns" ;; esac ;;
  *" apply -f "*)
    for a in "$@"; do f=$a; done
    # as kubectl apply: an object of a namespace that is not there fails the call after the others were applied
    for ns in ${FAKE_NO_NS:-}; do
      if grep -qx "  namespace: $ns" "$f"; then echo "namespaces \"$ns\" not found" >&2; exit 1; fi
    done
    cp "$f" "$FAKE_APPLIED-$(basename "$f")"
    echo "applied: $(grep -m 1 '^kind:' "$f")" >> "$FAKE_LOG"
    [ -z "${FAKE_APPLY_FAIL:-}" ] || { echo "admission webhook denied the request" >&2; exit 1; } ;;
  *" get secret kubeast-token"*"base64decode"*)
    case "${FAKE_TOKEN_MODE:-}" in fail) exit 1 ;; empty) ;; *) printf '%s' "$FAKE_TOKEN" ;; esac ;;
  *" get secret kubeast-token"*) printf '%s' "dG9r" ;;
  *" create secret generic "*)
    for a in "$@"; do case "$a" in --from-file=kubeconfig=*) cp "${a#--from-file=kubeconfig=}" "$FAKE_KUBECONFIG" ;; esac; done
    printf '%s' "ZmFrZS1iYXNlNjQ=" ;;
  *" delete "*) ;;
  *) echo "unexpected kubectl call: $*" >&2; exit 9 ;;
esac
FAKE

cat > "$T/bin/curl" <<'FAKE'
#!/usr/bin/env bash
echo "curl $*" >> "$FAKE_LOG"
cat > "$FAKE_STDIN"   # the config read from standard input (-K -): the header with the code
method=GET out="" url="" hdr=/dev/null
while [ $# -gt 0 ]; do
  case "$1" in
    -X) method=$2; shift 2 ;;
    -o) out=$2; shift 2 ;;
    --data-binary) cp "${2#@}" "$FAKE_BODY"; shift 2 ;;
    -D) hdr=$2; shift 2 ;;
    -H|-w|--max-time) shift 2 ;;
    -K) shift 2 ;;
    -*) shift ;;
    *) url=$1; shift ;;
  esac
done
echo "request: $method ${url#https://kubeast.example.com}" >> "$FAKE_LOG"
n=$(cat "$FAKE_STATE" 2>/dev/null || echo 0)
code=200
case "$method $url" in
  "GET "*"/status?part=read_proxy_yaml") printf 'kind: Role\n' > "$out" ;;
  "GET "*"/status")
    if [ "${FAKE_FLOW:-}" = slow ] && [ ! -e "$FAKE_STATE.slow" ]; then
      : > "$FAKE_STATE.slow"
      printf 'HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7\r\n\r\n' > "$hdr"
      printf '{"detail":"Too many requests"}\n' > "$out"
      printf '429'
      exit 0
    fi
    echo $((n + 1)) > "$FAKE_STATE"
    case "${FAKE_FLOW:-ok}" in
      capped) printf '{"id":"id1","state":"expired","expires_at":"2026-12-15T10:15:00Z"}\n' > "$out" ;;
      unknown) code=404; printf '{"detail":"Unknown code"}\n' > "$out" ;;
      expired) code=410; printf '{"detail":"This code has expired"}\n' > "$out" ;;
      failed) if [ "$n" -ge 2 ]; then printf '{"state":"failed","display_name":"prod","failure":"Connection test failed: dial tcp 203.0.113.9:6443: refused"}\n' > "$out"; else printf '{"state":"waiting","display_name":"prod"}\n' > "$out"; fi ;;
      *) if [ "$n" -ge 3 ]; then printf '{"state":"registered","display_name":"prod","cluster_id":"prod"}\n' > "$out"
         elif [ "$n" -ge 2 ]; then printf '{"state":"received","display_name":"prod"}\n' > "$out"
         else printf '{"state":"waiting","display_name":"prod"}\n' > "$out"; fi ;;
    esac ;;
  "GET "*"part=rbac") if [ -n "${FAKE_RBAC:-}" ]; then cp "$FAKE_RBAC" "$out"; else printf 'kind: ClusterRole\n' > "$out"; fi ;;
  "GET "*"part=credential") printf 'kind: ServiceAccount\n' > "$out" ;;
  "PUT "*"/credential") echo 2 > "$FAKE_STATE"; printf '{"state":"received"}\n' > "$out" ;;
  *) code=500; printf '{"detail":"unexpected"}\n' > "$out" ;;
esac
printf '%s' "$code"
FAKE
printf '#!/bin/sh\necho "sleep $*" >> "$FAKE_LOG"\nexit 0\n' > "$T/bin/sleep"
chmod +x "$T/bin/kubectl" "$T/bin/curl" "$T/bin/sleep"

# run <name> <stdin> <args...>: the script under the fakes; its output in $T/out, its calls in $T/log, its status in $rc
run() {
  local name=$1 input=$2; shift 2
  : > "$T/log"; : > "$T/out"; rm -f "$T/state" "$T/kubeconfig" "$T/body"
  rm -f "$T/state.slow" "$T"/applied-*
  printf '%s\n' "$input" | env PATH="$T/bin:$PATH" HOME="$T" FAKE_LOG="$T/log" FAKE_STATE="$T/state" FAKE_STDIN="$T/stdin" \
    FAKE_BODY="$T/body" FAKE_KUBECONFIG="$T/kubeconfig" FAKE_TOKEN="$TOKEN" KUBEAST_REGISTER_CODE="${RUN_CODE-$CODE}" \
    ${FAKE_CAN_I:+FAKE_CAN_I=$FAKE_CAN_I} ${FAKE_INSECURE:+FAKE_INSECURE=$FAKE_INSECURE} ${FAKE_FLOW:+FAKE_FLOW=$FAKE_FLOW} \
    ${FAKE_TOKEN_MODE:+FAKE_TOKEN_MODE=$FAKE_TOKEN_MODE} ${FAKE_REMOVE:+FAKE_REMOVE=$FAKE_REMOVE} FAKE_APPLIED="$T/applied" \
    FAKE_NO_NS="${FAKE_NO_NS:-}" FAKE_NS_FORBIDDEN="${FAKE_NS_FORBIDDEN:-}" FAKE_APPLY_FAIL="${FAKE_APPLY_FAIL:-}" FAKE_RBAC="${FAKE_RBAC:-}" \
    /bin/bash "$SCRIPT" "$@" > "$T/out" 2>&1
  rc=$?
  CASE=$name
}
has() { grep -qF -- "$1" "$T/$2"; }
expect() { if "$@"; then ok "$CASE: $LABEL"; else bad "$CASE: $LABEL"; fi; }
check() { LABEL=$1; shift; expect "$@"; }
no() { ! "$@"; }
applied() { grep -c '^applied: ' "$T/log"; }
calls() { grep -c '^request: ' "$T/log"; }

common=(--url https://kubeast.example.com --context ctx-a)

# 1. the whole way, with --yes
run happy "" "${common[@]}" --yes
check "exits 0" test "$rc" -eq 0
check "says it registered as the code's name" has "Registered as prod." out
order=$(grep -E '^request: |^applied: |kubectl .*can-i' "$T/log" | sed -E 's/^kubectl .*can-i.*/can-i/' | tr '\n' '|')
want='request: GET /api/v1/clusters/register-code/status|request: GET /api/v1/clusters/register-code/target-rbac?part=rbac|request: GET /api/v1/clusters/register-code/target-rbac?part=credential|can-i|applied: kind: ClusterRole|applied: kind: ServiceAccount|request: PUT /api/v1/clusters/register-code/credential|request: GET /api/v1/clusters/register-code/status|request: GET /api/v1/clusters/register-code/status|request: GET /api/v1/clusters/register-code/status?part=read_proxy_yaml|applied: kind: Role|'
check "calls in order: code, install text, can-i, RBAC, credential, send, poll, Read proxy" test "$order" = "$want"
check "the code is on no command line" no has "$CODE" log
check "the code reached curl on its standard input" has "X-Kubeast-Register-Code: $CODE" stdin
check "the code is in no output" no has "$CODE" out
check "the token is in no output" no has "$TOKEN" out
check "the token is on no command line" no has "$TOKEN" log
check "the kubeconfig has the token" has "token: $TOKEN" kubeconfig
check "the kubeconfig has the cluster's server" has "server: https://203.0.113.9:6443" kubeconfig
check "the kubeconfig has the CA" has "certificate-authority-data: Q0E=" kubeconfig
check "the body sends it in base64" has '{"kubeconfig_base64":"ZmFrZS1iYXNlNjQ="}' body
check "it asks the cluster's token with the context" has "kubectl --context ctx-a -n kube-system get secret kubeast-token" log

# 2. --server changes where Kubeast connects, only
run server "" "${common[@]}" --yes --server https://host.docker.internal:6443
check "exits 0" test "$rc" -eq 0
check "the kubeconfig names the address Kubeast can reach" has "server: https://host.docker.internal:6443" kubeconfig
check "it says what Kubeast will use" has "Kubeast will use: https://host.docker.internal:6443" out

# 3. an identity that is not cluster-admin stops it before anything is applied
FAKE_CAN_I=no run notadmin "" "${common[@]}" --yes
check "exits nonzero" test "$rc" -ne 0
check "names cluster-admin" has "cluster-admin" out
check "applied nothing" test "$(applied)" -eq 0
check "sent nothing" no has "request: PUT" log

# 4. a kubeconfig that skips TLS verification stops it
FAKE_INSECURE=true run insecure "" "${common[@]}" --yes
check "exits nonzero" test "$rc" -ne 0
check "says why" has "insecure-skip-tls-verify" out
check "applied nothing" test "$(applied)" -eq 0

# 5. --dry-run prints the YAML and changes nothing
run dry "" "${common[@]}" --dry-run
check "exits 0" test "$rc" -eq 0
check "prints the RBAC" has "kind: ClusterRole" out
check "applied nothing" test "$(applied)" -eq 0
check "sent no credential" no has "request: PUT" log
check "did not ask the cluster whether it may" no has "can-i" log
check "says what an apply would leave out" has "a Role or RoleBinding of a namespace this cluster does not have is left out" out

# 6. no answer is a no
run declined "" "${common[@]}"
check "exits nonzero" test "$rc" -ne 0
check "says nothing changed" has "Nothing changed." out
check "applied nothing" test "$(applied)" -eq 0
run declined_n "n" "${common[@]}"
check "n is a no" test "$(applied)" -eq 0
run accepted "y" "${common[@]}"
check "y goes on" test "$rc" -eq 0

# 7. --remove deletes what the script made and nothing else
run remove "" --url https://kubeast.example.com --context ctx-a --remove --yes
check "exits 0" test "$rc" -eq 0
check "deletes the two bindings" test "$(grep -c 'delete clusterrolebinding kubeast-impersonator' "$T/log")" -eq 2
check "deletes the token secret" has "delete secret kubeast-token" log
check "deletes the service account" has "delete serviceaccount kubeast" log
check "deletes nothing else" test "$(grep -c ' delete ' "$T/log")" -eq 4
check "applies and sends nothing" test "$(applied)$(calls)" = "00"
check "prints the command for the rest" has "delete clusterrole,clusterrolebinding,role,rolebinding" out
check "reads each object's label before it deletes" test "$(grep -c 'jsonpath=found:' "$T/log")" -eq 4
check "says whose instance it deletes" has "Deleting serviceaccount kubeast (instance kubeast-a)" out
run remove_ask "y" "${common[@]}" --remove
check "asks, and says other installs lose their access too" has "loses its access too" out
check "deletes after a yes" test "$(grep -c ' delete ' "$T/log")" -eq 4

# 7a. a code whose failed registrations used up its kubeconfigs is read as ended: nothing is applied or asked of the cluster
FAKE_FLOW=capped run capped "" "${common[@]}" --yes
check "stops" test "$rc" -ne 0
check "says the code is expired" has "this code is expired" out
check "applied nothing" test "$(applied)" -eq 0
check "did not ask the cluster whether it may" no has "can-i" log
check "sent no credential" no has "request: PUT" log

# 7b. an object of the same name without the Kubeast label is not deleted, and the script says so
FAKE_REMOVE=unlabeled run remove_unlabeled "" "${common[@]}" --remove --yes
check "exits 0" test "$rc" -eq 0
check "deletes nothing" test "$(grep -c ' delete ' "$T/log")" -eq 0
check "says the binding was left alone" has "Left alone: clusterrolebinding kubeast-impersonator-sa" out
check "says the token secret was left alone" has "Left alone: secret kubeast-token" out
check "says the service account was left alone" has "Left alone: serviceaccount kubeast" out
FAKE_REMOVE=other run remove_other "" "${common[@]}" --remove --yes
check "another part-of value is left alone too" test "$(grep -c ' delete ' "$T/log")" -eq 0
FAKE_REMOVE=absent run remove_absent "" "${common[@]}" --remove --yes
check "an object that is not there is not deleted" test "$(grep -c ' delete ' "$T/log")" -eq 0
check "says it is not there" has "Not there: serviceaccount kubeast" out

# 8. what Kubeast answers is said
FAKE_FLOW=unknown run unknown "" "${common[@]}" --yes
check "an unknown code stops it" test "$rc" -ne 0
check "applied nothing" test "$(applied)" -eq 0
FAKE_FLOW=expired run expired "" "${common[@]}" --yes
check "an expired code stops it, with the reason" has "This code has expired" out
FAKE_FLOW=failed run failed "" "${common[@]}" --yes
check "a failed registration exits nonzero" test "$rc" -ne 0
check "shows the reason" has "Connection test failed" out
check "points at --server" has "--server" out

# 9. what it needs is said
run nourl "" --context ctx-a
check "no --url" test "$rc" -ne 0
RUN_CODE= run nocode "" "${common[@]}"
check "no code" test "$rc" -ne 0
check "names the variable" has "KUBEAST_REGISTER_CODE" out
run badflag "" --nope
check "an unknown flag" test "$rc" -ne 0
run codeflag "" "${common[@]}" --code "$CODE" --yes
check "the code is not an option: it would be in the process list" test "$rc" -ne 0
check "it says where the code goes" has "KUBEAST_REGISTER_CODE" out
check "it sent nothing" test "$(calls)" -eq 0

# 10. plain http only to this machine: the code and the token would cross the network in the clear
run http_remote "" --url http://kubeast.example.com --context ctx-a --yes
check "http to another host is refused" test "$rc" -ne 0
check "it sent nothing" test "$(calls)" -eq 0
run http_localhost "" --url http://localhost:8000 --context ctx-a --dry-run
check "http to localhost is taken" test "$rc" -eq 0
run http_loopback "" --url http://127.0.0.1:8000 --context ctx-a --dry-run
check "http to 127.0.0.1 is taken" test "$rc" -eq 0
run http_lookalike "" --url http://localhost.evil.example --context ctx-a --dry-run
check "a host that only starts with localhost is refused" test "$rc" -ne 0

# 11. a token that cannot be read stops it before anything is sent
FAKE_TOKEN_MODE=fail run token_fail "" "${common[@]}" --yes
check "an unreadable token stops it" test "$rc" -ne 0
check "it sent no credential" no has "request: PUT" log
FAKE_TOKEN_MODE=empty run token_empty "" "${common[@]}" --yes
check "an empty token stops it" test "$rc" -ne 0
check "it sent no credential" no has "request: PUT" log

# 12. too many requests: wait as Kubeast says and go on
FAKE_FLOW=slow run slow "" "${common[@]}" --yes
check "it goes on after the wait" test "$rc" -eq 0
check "it waited the seconds Kubeast named" has "sleep 7" log

# 13. a Role of a namespace the cluster does not have is left out and said; the rest is applied and it registers
{
  printf -- '---\nkind: ClusterRole\nmetadata:\n  name: kubeast:logfile-reader\n'
  for ns in team-a gone; do
    printf -- '---\nkind: RoleBinding\nmetadata:\n  name: kubeast:logfile-reader\n  namespace: %s\nsubjects:\n  - kind: Group\n    name: kubeast:viewer\n' "$ns"
  done
  printf -- '---\nkind: ClusterRoleBinding\nmetadata:\n  name: kubeast-impersonator\nsubjects:\n  - kind: ServiceAccount\n    name: k8s-service\n    namespace: gone\n'
} > "$T/rbac-ns.yaml"
FAKE_RBAC="$T/rbac-ns.yaml" FAKE_NO_NS=gone run missing_ns "" "${common[@]}" --yes
check "exits 0" test "$rc" -eq 0
check "registers" has "Registered as prod." out
check "names the namespace and what stops working" has "namespace gone: RoleBinding kubeast:logfile-reader; not working: the log files view there" out
check "applies the binding of the namespace that is there" has "namespace: team-a" applied-rbac.apply.yaml
check "leaves the other out" no grep -qx "  namespace: gone" "$T/applied-rbac.apply.yaml"
check "keeps a cluster-wide object whose subject is of that namespace" has "kind: ClusterRoleBinding" applied-rbac.apply.yaml
check "creates no namespace" no has "create namespace" log
FAKE_RBAC="$T/rbac-ns.yaml" run all_ns "" "${common[@]}" --yes
check "applies the whole text when every namespace is there" cmp -s "$T/rbac-ns.yaml" "$T/applied-rbac.yaml"
FAKE_RBAC="$T/rbac-ns.yaml" FAKE_NO_NS=gone FAKE_APPLY_FAIL=1 run other_failure "" "${common[@]}" --yes
check "any other apply failure still stops it" test "$rc" -ne 0
check "sent no credential" no has "request: PUT" log
FAKE_RBAC="$T/rbac-ns.yaml" FAKE_NS_FORBIDDEN=1 run ns_unreadable "" "${common[@]}" --yes
check "a namespace that cannot be read stops it" test "$rc" -ne 0
check "applied nothing" test "$(applied)" -eq 0
# the script runs from the checkout here, whose files a "*" would stand for
printf -- '---\nkind: RoleBinding\nmetadata:\n  name: kubeast:logfile-reader\n  namespace: "*"\n' > "$T/rbac-star.yaml"
FAKE_RBAC="$T/rbac-star.yaml" run star_ns "" "${common[@]}" --yes
check "a namespace named * is one name, asked once" test "$(grep -c ' get namespace ' "$T/log")" -eq 1

[ "$fail" -eq 0 ] && echo "all passed" || echo "FAILED"
exit "$fail"
