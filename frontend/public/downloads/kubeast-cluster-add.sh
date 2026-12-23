#!/usr/bin/env bash
# kubeast-cluster-add.sh: register the cluster a kubeconfig context points at with Kubeast, from your laptop.
#
# Register cluster -> CLI in Kubeast makes a one-time code and shows the command that runs this script:
#
#   curl -fsSLo kubeast-cluster-add.sh https://<kubeast>/downloads/kubeast-cluster-add.sh
#   KUBEAST_REGISTER_CODE=kbr_... bash kubeast-cluster-add.sh --url https://<kubeast> --context <your-context>
#
# What it does, in order: reads the install text for the cluster from Kubeast with the code, applies it to the cluster
# (the RBAC Kubeast needs and a service account token), builds a kubeconfig from that token, hands it to Kubeast with
# the code, waits while the Register cluster window (keep it open) registers the cluster, and applies the Read-proxy
# grant the registration found. It needs only bash (3.2 is enough), kubectl and curl, and the identity of the context
# must be allowed to create ClusterRoleBindings. Nothing is printed or logged of the token or the code.
#
#   --url <address>      Kubeast's address (required)
#   KUBEAST_REGISTER_CODE the one-time code, in the environment so it is not in the process list (there is no --code)
#   --context <name>     the kubeconfig context of the cluster to register (default: the current context)
#   --server <address>   the API server address Kubeast connects to, when it is not the one in the kubeconfig (for
#                        example a kind cluster's 127.0.0.1, which Kubeast cannot reach)
#   --yes                do not ask before changing the cluster
#   --dry-run            print the YAML that would be applied and change nothing
#   --remove             delete what this script made (service account, token, bindings) when it carries the Kubeast
#                        label, say so for one that does not, and print the command that deletes the rest
#   --wait <seconds>     how long to wait for the window to register (default 900)
#
# Saved as kubectl-kubeast on the PATH it also runs as `kubectl kubeast ...`.
set -u
umask 077

NS=kube-system
SA=kubeast
TOKEN_SECRET=kubeast-token
CRBS="kubeast-impersonator-sa kubeast-impersonator-custom-roles-sa"

URL=""
CODE="${KUBEAST_REGISTER_CODE:-}"
CONTEXT=""
SERVER=""
YES=0
DRY=0
REMOVE=0
WAIT=900

die() { echo "kubeast-cluster-add: $*" >&2; exit 1; }

usage() { sed -n '2,/^set -u/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
  case "$1" in
    --url) [ $# -ge 2 ] || die "--url needs an address"; URL=$2; shift 2 ;;
    --code) die "--code is not an option: set KUBEAST_REGISTER_CODE, so the code is not in the process list" ;;
    --context) [ $# -ge 2 ] || die "--context needs a name"; CONTEXT=$2; shift 2 ;;
    --server) [ $# -ge 2 ] || die "--server needs an address"; SERVER=$2; shift 2 ;;
    --wait) [ $# -ge 2 ] || die "--wait needs seconds"; WAIT=$2; shift 2 ;;
    --yes|-y) YES=1; shift ;;
    --dry-run) DRY=1; shift ;;
    --remove) REMOVE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done

command -v kubectl >/dev/null 2>&1 || die "kubectl is not installed or not on the PATH"
case "$WAIT" in ''|*[!0-9]*) die "--wait must be a number of seconds" ;; esac

k() {
  if [ -n "$CONTEXT" ]; then kubectl --context "$CONTEXT" "$@"; else kubectl "$@"; fi
}

if [ -z "$CONTEXT" ]; then
  CONTEXT=$(kubectl config current-context 2>/dev/null) || die "no --context and kubectl has no current context"
fi

# --remove: what this script made, by name. The RBAC the install text holds is shared with other registrations, so it
# stays unless you delete it yourself.
if [ "$REMOVE" -eq 1 ]; then
  echo "Context $CONTEXT, server $(k config view --minify -o 'jsonpath={.clusters[0].cluster.server}' 2>/dev/null)"
  if [ "$YES" -ne 1 ]; then
    printf 'Delete the service account %s/%s, its token and its bindings from this cluster? Any other Kubeast that registered this cluster this way uses the same ones and loses its access too. [y/N] ' "$NS" "$SA"
    read -r answer || answer=""
    case "$answer" in y|Y|yes|YES) ;; *) echo "Nothing changed."; exit 1 ;; esac
  fi
  # An object of this name is deleted only when it carries the label the install text puts on every object it makes
  # (app.kubernetes.io/part-of=kubeast): one of the same name that came another way stays. Every Kubeast install makes
  # these same names, so the one it deletes may be another install's: its instance label is printed.
  remove_if_ours() {
    local kind=$1 name=$2 seen
    shift 2
    seen=$(k "$@" get "$kind" "$name" -o 'jsonpath=found:{.metadata.labels.app\.kubernetes\.io/part-of}:{.metadata.labels.app\.kubernetes\.io/instance}' --ignore-not-found 2>/dev/null) ||
      die "could not read $kind $name"
    case "$seen" in
      "") echo "Not there: $kind $name" ;;
      found:kubeast:*)
        echo "Deleting $kind $name (instance ${seen#found:kubeast:})"
        k "$@" delete "$kind" "$name" --ignore-not-found || die "could not delete $kind $name" ;;
      *) echo "Left alone: $kind $name has no app.kubernetes.io/part-of=kubeast label, so the install text did not make it" ;;
    esac
  }
  for b in $CRBS; do remove_if_ours clusterrolebinding "$b"; done
  remove_if_ours secret "$TOKEN_SECRET" -n "$NS"
  remove_if_ours serviceaccount "$SA" -n "$NS"
  echo "Done with what this script made. The roles and group bindings of the install text are still there; to delete them too:"
  echo "  kubectl --context $CONTEXT delete clusterrole,clusterrolebinding,role,rolebinding --all-namespaces -l app.kubernetes.io/part-of=kubeast"
  echo "Then delete the cluster in Kubeast: Admin -> Clusters."
  exit 0
fi

[ -n "$URL" ] || die "--url is required (see --help)"
[ -n "$CODE" ] || die "KUBEAST_REGISTER_CODE is not set: copy the command from Register cluster -> CLI"
command -v curl >/dev/null 2>&1 || die "curl is not installed or not on the PATH"
URL=${URL%/}
case "$URL" in
  https://*) ;;
  http://localhost|http://localhost:*|http://localhost/*|http://127.0.0.1|http://127.0.0.1:*|http://127.0.0.1/*|http://\[::1\]*) ;;
  *) die "--url must be an https:// address (plain http:// only for localhost or 127.0.0.1): the code and the token would cross the network in the clear" ;;
esac

WORK=$(mktemp -d "${TMPDIR:-/tmp}/kubeast-cluster-add.XXXXXX") || die "cannot make a temporary folder"
trap 'rm -rf "$WORK"' EXIT
trap 'exit 130' INT TERM

# call <method> <path> <out-file> [body-file]: the answer's status in $HTTP. The code goes to curl on its standard
# input, not on the command line, so it is not in the process list.
HTTP=""
call() {
  local method=$1 path=$2 out=$3 body=${4:-} tries=0 pause
  while :; do
    : > "$WORK/headers"
    if [ -n "$body" ]; then
      HTTP=$(printf 'header = "X-Kubeast-Register-Code: %s"\n' "$CODE" |
        curl -sS -K - -X "$method" -H 'Content-Type: application/json' --data-binary "@$body" --max-time 60 -D "$WORK/headers" -o "$out" -w '%{http_code}' "$URL$path") || HTTP=000
    else
      HTTP=$(printf 'header = "X-Kubeast-Register-Code: %s"\n' "$CODE" |
        curl -sS -K - -X "$method" --max-time 60 -D "$WORK/headers" -o "$out" -w '%{http_code}' "$URL$path") || HTTP=000
    fi
    # Too many requests from this address (every tool behind one proxy counts as one): wait as Kubeast says and go on,
    # also after the credential was sent, when the state is still to be read
    if [ "$HTTP" = 429 ] && [ "$tries" -lt 6 ]; then
      tries=$((tries + 1))
      pause=$(sed -nE 's/^[Rr]etry-[Aa]fter: *([0-9]+).*/\1/p' "$WORK/headers" | head -n 1)
      case "$pause" in ''|*[!0-9]*) pause=30 ;; esac
      [ "$pause" -le 120 ] || pause=120
      echo "Kubeast asks to slow down; waiting $pause s." >&2
      sleep "$pause"
      continue
    fi
    break
  done
}

# json_field <file> <name>: a string field of Kubeast's one-line JSON answers
json_field() { sed -nE 's/.*"'"$2"'":"(([^"\\]|\\.)*)".*/\1/p' "$1" | head -n 1; }

# refuse <what>: stop on an answer that is not 200, with the reason Kubeast gave
refuse() {
  local why
  why=$(json_field "$WORK/answer" detail)
  case "$HTTP" in
    000) die "$1: could not reach $URL" ;;
    404) die "$1: Kubeast does not know this code, or the command-line registration is off (auth.clusterRegisterCodes.enabled)" ;;
    410) die "$1: ${why:-the code has expired or was used}. Make a new one in Register cluster -> CLI" ;;
    429) die "$1: too many requests from this address; wait a minute" ;;
    *) die "$1: HTTP $HTTP${why:+: $why}" ;;
  esac
}

# 1. the code, and what it is for
call GET /api/v1/clusters/register-code/status "$WORK/answer"
[ "$HTTP" = 200 ] || refuse "reading the code"
NAME=$(json_field "$WORK/answer" display_name)
STATE=$(json_field "$WORK/answer" state)
case "$STATE" in
  waiting|failed) ;;
  received) die "this code has its cluster's credential already: the window registers the cluster; keep it open" ;;
  registered) die "this code was used already. Make a new one in Register cluster -> CLI" ;;
  *) die "this code is $STATE. Make a new one in Register cluster -> CLI" ;;
esac

# 2. the cluster this would change
cluster_server=$(k config view --minify -o 'jsonpath={.clusters[0].cluster.server}' 2>/dev/null) || die "cannot read the context $CONTEXT"
[ -n "$cluster_server" ] || die "the context $CONTEXT names no server"
[ "$(k config view --minify -o 'jsonpath={.clusters[0].cluster.insecure-skip-tls-verify}' 2>/dev/null)" != true ] ||
  die "the context $CONTEXT skips TLS verification (insecure-skip-tls-verify); Kubeast refuses such a kubeconfig. Give the cluster's CA in the kubeconfig first"
connect_to=${SERVER:-$cluster_server}

echo "Kubeast:        $URL"
echo "Register as:    $NAME"
echo "Context:        $CONTEXT"
echo "Cluster server: $cluster_server"
[ "$connect_to" = "$cluster_server" ] || echo "Kubeast will use: $connect_to"

# 3. the install text, read with the code
call GET "/api/v1/clusters/register-code/target-rbac?part=rbac" "$WORK/rbac.yaml"
if [ "$HTTP" != 200 ]; then cp "$WORK/rbac.yaml" "$WORK/answer" 2>/dev/null; refuse "reading the RBAC"; fi
call GET "/api/v1/clusters/register-code/target-rbac?part=credential" "$WORK/credential.yaml"
if [ "$HTTP" != 200 ]; then cp "$WORK/credential.yaml" "$WORK/answer" 2>/dev/null; refuse "reading the credential"; fi

if [ "$DRY" -eq 1 ]; then
  echo "--- RBAC ---"; cat "$WORK/rbac.yaml"
  echo "--- credential ---"; cat "$WORK/credential.yaml"
  echo "Dry run: nothing was applied."
  echo "Without --dry-run, a Role or RoleBinding of a namespace this cluster does not have is left out."
  exit 0
fi

# 4. may this identity do it, then ask
[ "$(k auth can-i create clusterrolebindings 2>/dev/null)" = yes ] ||
  die "the identity of the context $CONTEXT cannot create ClusterRoleBindings; it needs cluster-admin for this one step"
if [ "$YES" -ne 1 ]; then
  printf 'Apply the Kubeast RBAC and a service account token to this cluster and register it? [y/N] '
  read -r answer || answer=""
  case "$answer" in y|Y|yes|YES) ;; *) echo "Nothing changed."; exit 1 ;; esac
fi

# 5. apply
# A Role or RoleBinding of a namespace this cluster does not have is left out, so that one such namespace does not stop
# the registration. The script creates no namespace, and any other failure stops it as before.
# The namespace of each document of $WORK/rbac.yaml that names one in its metadata:
namespaces_named() {
  awk '/^---/ { meta = 0; next } /^[^ #]/ { meta = ($0 ~ /^metadata:/) } meta && /^  namespace:/ { gsub(/["\047]/, "", $2); print $2 }' "$WORK/rbac.yaml" | sort -u
}
missing=""
set -f # a name of "*" is a name, not the files of this folder
for ns in $(namespaces_named); do
  found=$(k get namespace "$ns" --ignore-not-found -o name) || die "cannot read the namespace $ns of the context $CONTEXT"
  [ -n "$found" ] || missing="$missing $ns"
done
set +f
rbac="$WORK/rbac.yaml"
if [ -n "$missing" ]; then
  rbac="$WORK/rbac.apply.yaml"
  awk -v skip="$missing " -v left="$WORK/left" '
    function flush() {
      if (doc != "" && ns != "" && index(skip, " " ns " ")) print ns, kind, name >> left
      else printf "%s", doc
      doc = ""; ns = ""; kind = ""; name = ""; meta = 0
    }
    /^---/ { flush() }
    /^[^ #]/ { meta = ($0 ~ /^metadata:/) }
    /^kind:/ { kind = $2 }
    meta && /^  name:/ { name = $2 }
    meta && /^  namespace:/ { ns = $2; gsub(/["\047]/, "", ns) }
    { doc = doc $0 "\n" }
    END { flush() }
  ' "$WORK/rbac.yaml" > "$rbac" || die "could not leave out the missing namespaces"
fi
# said after the apply and again at the end
say_skipped() {
  [ -n "$missing" ] || return 0
  local ns kind name what
  echo "Left out, because this cluster has no such namespace:" >&2
  while read -r ns kind name; do
    case "$name" in
      kubeast:logfile-reader) what="the log files view there (features.logFiles)" ;;
      kubeast:viewer-proxy) what="the Read group's reads of a Service there through the API server proxy (auth.impersonation.viewerProxyServices)" ;;
      kubeast-role-*) what="what a custom role grants there (auth.impersonation.customRoles)" ;;
      *) what="what it grants there" ;;
    esac
    echo "  namespace $ns: $kind $name; not working: $what" >&2
  done < "$WORK/left"
  echo "To add them later: create the namespaces, then apply the RBAC shown in Register cluster." >&2
}
k apply -f "$rbac" || die "applying the RBAC failed"
say_skipped
k apply -f "$WORK/credential.yaml" || die "applying the credential failed"

# 6. the token the cluster fills in
i=0
while :; do
  if [ -n "$(k -n "$NS" get secret "$TOKEN_SECRET" -o 'go-template={{index .data "token"}}' 2>/dev/null)" ]; then break; fi
  i=$((i + 1))
  [ "$i" -lt 30 ] || die "the cluster did not fill the token of $NS/$TOKEN_SECRET in 30 s (a cluster that creates no such tokens cannot use this script)"
  sleep 1
done

# 7. a kubeconfig of that token. The token and the CA go from kubectl into a file made with umask 077, never onto a command line.
ca=$(k config view --minify --raw --flatten -o 'jsonpath={.clusters[0].cluster.certificate-authority-data}' 2>/dev/null) ||
  die "could not read the cluster's CA from the context $CONTEXT"
# the token is read on its own, so a read that fails or comes back empty stops here and no kubeconfig without one is sent
token=$(k -n "$NS" get secret "$TOKEN_SECRET" -o 'go-template={{index .data "token" | base64decode}}') ||
  die "could not read the token of $NS/$TOKEN_SECRET"
[ -n "$token" ] || die "the token of $NS/$TOKEN_SECRET is empty"
{
  echo "apiVersion: v1"
  echo "kind: Config"
  echo "clusters:"
  echo "- name: kubeast"
  echo "  cluster:"
  echo "    server: $connect_to"
  [ -z "$ca" ] || echo "    certificate-authority-data: $ca"
  echo "contexts:"
  echo "- name: kubeast"
  echo "  context: {cluster: kubeast, user: kubeast}"
  echo "current-context: kubeast"
  echo "users:"
  echo "- name: kubeast"
  echo "  user:"
  echo "    token: $token"
} > "$WORK/kubeconfig"
unset token || die "could not build the kubeconfig"

# the kubeconfig in base64, made by kubectl so that this needs no base64 tool and nothing leaves the machine (client dry run)
b64=$(kubectl create secret generic kubeast-credential --from-file=kubeconfig="$WORK/kubeconfig" --dry-run=client -o 'jsonpath={.data.kubeconfig}') ||
  die "could not encode the kubeconfig"
printf '{"kubeconfig_base64":"%s"}' "$b64" > "$WORK/body.json"

# 8. hand it to Kubeast
call PUT /api/v1/clusters/register-code/credential "$WORK/answer" "$WORK/body.json"
[ "$HTTP" = 200 ] || refuse "sending the credential"
echo "Sent. Kubeast now registers the cluster: keep the Register cluster window open."

# 9. wait for the window
waited=0
while :; do
  call GET /api/v1/clusters/register-code/status "$WORK/answer"
  [ "$HTTP" = 200 ] || refuse "reading the state"
  STATE=$(json_field "$WORK/answer" state)
  case "$STATE" in
    registered) break ;;
    failed)
      echo "Kubeast could not register the cluster: $(json_field "$WORK/answer" failure)" >&2
      echo "If it could not reach $connect_to, run again with --server <an address Kubeast can reach>." >&2
      exit 1 ;;
    expired) die "the code expired before the window registered the cluster. Make a new one in Register cluster -> CLI" ;;
  esac
  waited=$((waited + 3))
  [ "$waited" -le "$WAIT" ] || die "the window did not register the cluster in $WAIT s. Keep Register cluster open and run again"
  sleep 3
done

# 10. the Read-proxy grant the registration found
call GET "/api/v1/clusters/register-code/status?part=read_proxy_yaml" "$WORK/read-proxy.yaml"
if [ "$HTTP" = 200 ] && [ -s "$WORK/read-proxy.yaml" ]; then
  k apply -f "$WORK/read-proxy.yaml" || echo "Registered, but applying the Read-proxy grant failed: Admin -> Clusters -> Check shows the text to apply." >&2
fi
echo "Registered as $NAME."
say_skipped
