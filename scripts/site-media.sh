#!/usr/bin/env bash
# Record the clips of the project site (site/) on the dev kind clusters and write site/media/<name>.mp4 and a
# poster <name>.webp (its last frame); the floating-chat clip also becomes docs/images/floating-chat.gif, the README's
# picture. Each clip is one e2e/demo/<name>.demo.ts; the shop in e2e/demo/shop.yaml
# and a Helm release of e2e/demo/chart with three revisions are put on the second cluster for the run and removed
# after (helm.spec.ts expects no release there). For "changes" the shop of e2e/demo/shop-traffic.yaml, whose
# workloads talk to each other, is put on the Cilium cluster of scripts/kind-cilium.sh (Resource Graph traffic
# lines) and removed after. Dev data only.
#
#   scripts/site-media.sh                 # every clip: put the shops up, record, remove
#   scripts/site-media.sh logs helm       # only these
#
# The same in three steps, so the shop can run for a while before recording (the dashboard clips draw the last
# hour, so put it up more than an hour ahead):
#
#   scripts/site-media.sh up [name...]      # the shops only (changes' Cilium shop when it is named, or none is)
#   scripts/site-media.sh record [name...]  # record on the shops already up; may be run again
#   scripts/site-media.sh down              # remove the shops
#
# Needs ffmpeg and cwebp (brew install ffmpeg webp), the dev clusters of scripts/kind-deploy.sh with the second cluster's add-ons,
# the dashboards module on (modules.dashboards.enabled in deploy/kind/values.local.yaml), and E2E_USER_EMAIL /
# E2E_USER_PASSWORD as for the e2e. The AI clips need a default model that answers well:
# scripts/kind-model-subscription.sh up <token-file> before, down after.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MAIN="${KIND_CLUSTER_NAME:-kubeast}"
NAMESPACE="${NAMESPACE:-kubeast}"
RELEASE="${RELEASE:-kubeast}"
SECOND="${SECOND_CLUSTER:-kubeast-b}"
CILIUM="${CILIUM_CLUSTER:-kubeast-cilium}"
CLIPS="$ROOT/e2e/test-results/clips"
MEDIA="$ROOT/site/media"

mode=all
case "${1:-}" in
  up | record | down) mode="$1"; shift ;;
esac
for name in "$@"; do
  [ -f "$ROOT/e2e/demo/$name.demo.ts" ] || { echo "no such clip: $name (see e2e/demo/*.demo.ts)" >&2; exit 2; }
done

kc="$(mktemp)"
ckc="$(mktemp)"
mkc="$(mktemp)"
remove_shops() {
  helm --kubeconfig "$kc" -n shop uninstall storefront-settings >/dev/null 2>&1 || true
  kubectl --kubeconfig "$kc" delete namespace shop --ignore-not-found --wait=false >/dev/null
  if [ -s "$ckc" ]; then kubectl --kubeconfig "$ckc" delete namespace shop --ignore-not-found --wait=false >/dev/null; fi
}
cleanup() {
  if [ "$mode" = all ] && [ -s "$kc" ]; then remove_shops; fi
  rm -f "$kc" "$ckc" "$mkc"
}
trap cleanup EXIT

# Whether the clip is among those named; all are when none is. $1: the clip, then the names.
picked() {
  local want="$1"
  shift
  [ $# -eq 0 ] || printf '%s\n' "$@" | grep -x "$want" >/dev/null
}
has_cilium() { kind get clusters | grep -x "$CILIUM" >/dev/null; }

# Stop before any recording when the install would not show the screens.
preflight() {
  command -v ffmpeg >/dev/null || { echo "ffmpeg is not installed (brew install ffmpeg)" >&2; exit 1; }
  kind get kubeconfig --name "$MAIN" > "$mkc"
  local values
  values="$(helm --kubeconfig "$mkc" -n "$NAMESPACE" get values "$RELEASE" --all -o json)" \
    || { echo "cannot read the Helm release $RELEASE on the kind cluster $MAIN: run scripts/kind-deploy.sh first" >&2; exit 1; }
  printf '%s' "$values" | python3 -c '
import json, sys
v = json.load(sys.stdin)
if not v.get("modules", {}).get("dashboards", {}).get("enabled"):
    sys.exit("The dashboards module is off. Set modules.dashboards.enabled: true in deploy/kind/values.local.yaml, run scripts/kind-deploy.sh, then record.")
if not v.get("ai", {}).get("writeApproval", True):
    sys.exit("ai.writeApproval is off, so no dashboard draft can be made. Turn it on, then record.")
'
}

shops_up() {
  kind get kubeconfig --name "$SECOND" > "$kc"
  kubectl --kubeconfig "$kc" apply -f "$ROOT/e2e/demo/shop.yaml" >/dev/null
  # once: a second "up" must not add revisions to the release the helm clip shows
  if ! helm --kubeconfig "$kc" -n shop status storefront-settings >/dev/null 2>&1; then
    for set in "" "--set theme=dark" "--set theme=dark --set checkoutV2=true"; do
      # shellcheck disable=SC2086 # each entry is a list of flags
      helm --kubeconfig "$kc" -n shop upgrade --install storefront-settings "$ROOT/e2e/demo/chart" $set >/dev/null
    done
  fi
  kubectl --kubeconfig "$kc" -n shop rollout status deploy/storefront --timeout 120s >/dev/null

  # "changes" draws the traffic between the shop's workloads: on the Cilium cluster, with a rollout for Change History
  if picked changes "$@" && has_cilium; then
    kind get kubeconfig --name "$CILIUM" > "$ckc"
    kubectl --kubeconfig "$ckc" apply -f "$ROOT/e2e/demo/shop-traffic.yaml" >/dev/null
    for d in storefront checkout-api recommendations payments; do
      kubectl --kubeconfig "$ckc" -n shop rollout status "deploy/$d" --timeout 120s >/dev/null
    done
    kubectl --kubeconfig "$ckc" -n shop rollout restart deploy/checkout-api >/dev/null
    kubectl --kubeconfig "$ckc" -n shop rollout status deploy/checkout-api --timeout 120s >/dev/null
    sleep 30 # flows between them for the graph
  fi
}

record() {
  local args=() name status=0 keep raw from to
  kind get kubeconfig --name "$SECOND" > "$kc"
  kubectl --kubeconfig "$kc" -n shop get deploy/storefront >/dev/null 2>&1 \
    || { echo "the shop is not up: run scripts/site-media.sh up first" >&2; exit 1; }
  if picked changes "$@" && has_cilium; then
    kind get kubeconfig --name "$CILIUM" > "$ckc"
    kubectl --kubeconfig "$ckc" -n shop get deploy/storefront >/dev/null 2>&1 \
      || { echo "the Cilium shop is not up: run scripts/site-media.sh up changes first" >&2; exit 1; }
  fi
  for name in "$@"; do args+=("demo/$name.demo.ts"); done
  (cd "$ROOT/e2e" && E2E_DEMO=1 npx playwright test --project=demo ${args[@]+"${args[@]}"}) || status=$?

  mkdir -p "$MEDIA"
  for raw in "$CLIPS"/*.webm; do
    [ -e "$raw" ] || continue
    name="$(basename "$raw" .webm)"
    keep=""
    while read -r from to; do keep="${keep:+$keep+}between(t,$from,$to)"; done < "$CLIPS/$name.parts"
    ffmpeg -y -loglevel error -i "$raw" -an \
      -vf "fps=25,select='$keep',setpts=N/FRAME_RATE/TB" \
      -c:v libx264 -preset slow -crf 20 -pix_fmt yuv420p -movflags +faststart "$MEDIA/$name.mp4"
    ffmpeg -y -loglevel error -sseof -0.2 -i "$MEDIA/$name.mp4" -frames:v 1 "$CLIPS/$name.png"
    cwebp -quiet -q 72 -m 6 -sharp_yuv "$CLIPS/$name.png" -o "$MEDIA/$name.webp"
    if [ "$name" = floating-chat ]; then
      ffmpeg -y -loglevel error -i "$MEDIA/$name.mp4" -loop 0 \
        -vf "fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" \
        "$ROOT/docs/images/$name.gif"
    fi
    echo "$name: $(du -h "$MEDIA/$name.mp4" | cut -f1)"
  done

  # Each clip's step marks (the scripts' c.step) into site/media/steps.js; clips not recorded this run keep theirs,
  # and a clip whose script is gone (renamed) loses its entry.
  python3 - "$CLIPS" "$MEDIA/steps.js" "$ROOT/e2e/demo" <<'PY'
import glob, json, os, sys
clips, out, demo = sys.argv[1], sys.argv[2], sys.argv[3]
marks = {}
if os.path.exists(out):
    text = open(out).read()
    marks = json.loads(text[text.index('{'):text.rindex('}') + 1])
for f in sorted(glob.glob(os.path.join(clips, '*.steps.json'))):
    marks[os.path.basename(f)[:-len('.steps.json')]] = json.load(open(f))
marks = {k: v for k, v in marks.items() if os.path.exists(os.path.join(demo, k + '.demo.ts'))}
with open(out, 'w') as fh:
    fh.write('// Step marks of each clip in seconds, from the recording scripts (scripts/site-media.sh writes this).\n')
    fh.write('window.KUBEAST_STEPS = ' + json.dumps(marks, indent=2, sort_keys=True) + ';\n')
PY
  return "$status"
}

case "$mode" in
  up)
    preflight
    shops_up "$@"
    echo "the shop is up; record with: scripts/site-media.sh record [name...]"
    ;;
  record)
    preflight
    record "$@"
    ;;
  down)
    kind get kubeconfig --name "$SECOND" > "$kc"
    # A stopped Cilium cluster gives no kubeconfig: its shop, if any, stays until the cluster runs again.
    if has_cilium && ! kind get kubeconfig --name "$CILIUM" > "$ckc" 2>/dev/null; then
      : > "$ckc"
      echo "$CILIUM is not running: its shop is not removed" >&2
    fi
    remove_shops
    ;;
  all)
    preflight
    shops_up "$@"
    record "$@"
    ;;
esac
