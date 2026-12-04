#!/usr/bin/env bash
# Tests of scripts/chart-images.sh on values files of its own and on the chart's helm/kubeast/values.yaml, and that
# docker-compose.yml runs the chart's PostgreSQL and Valkey images (images.postgres, images.redis).
# Needs helm and jq. Run by the image-list job of .github/workflows/dependency-scan.yaml.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
list=$here/chart-images.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
failed=0
digest=sha256:$(printf '%064d' 0)

# expect NAME WANT ARGS...: the images (one "path image" per line, sorted) the script prints for ARGS
expect() {
  local name=$1 want=$2 got
  shift 2
  if ! got=$("$list" "$@" | jq -r '.[] | "\(.path) \(.image)"' | LC_ALL=C sort); then
    echo "FAIL $name: the script failed" >&2
    failed=1
    return
  fi
  if [ "$got" != "$(printf '%s\n' "$want" | LC_ALL=C sort)" ]; then
    printf 'FAIL %s\n--- want\n%s\n--- got\n%s\n' "$name" "$want" "$got" >&2
    failed=1
    return
  fi
  echo "ok   $name"
}

# refuses NAME CODE ARGS...: the script exits with CODE (any: not 0)
refuses() {
  local name=$1 want=$2 code=0
  shift 2
  "$list" "$@" > /dev/null 2>&1 || code=$?
  if { [ "$want" = any ] && [ "$code" -eq 0 ]; } || { [ "$want" != any ] && [ "$code" -ne "$want" ]; }; then
    echo "FAIL $name: exit code $code, want $want" >&2
    failed=1
    return
  fi
  echo "ok   $name"
}

cat > "$work/values.yaml" <<EOF
global:
  imageTag: "v9.8.7"
images:
  aiService: ghcr.io/example/kubeast-ai-service
  own: ghcr.io/example/kubeast-own
  behindPort: registry.example:5000/kubeast-port
  byTag: postgres:18-alpine
  byDigest: valkey/valkey@$digest
  byBoth: registry.example:5000/nginx:1.31-alpine@$digest
nodeShell:
  images:
    - docker.io/library/busybox:1.38.0
    - registry.example/untagged-in-a-list
other:
  image: not-under-images:1.0
  imagesNote: also-not-an-image:1.0
ai:
  providers:
    claudeCode:
      imageTagSuffix: "-cc"
EOF

expect "published: a tag or a digest, in a map or a list" "images.byBoth registry.example:5000/nginx:1.31-alpine@$digest
images.byDigest valkey/valkey@$digest
images.byTag postgres:18-alpine
nodeShell.images[0] docker.io/library/busybox:1.38.0" "$work/values.yaml"

expect "kubeast: no tag or digest, at global.imageTag, ai-service again with the suffix" "images.aiService ghcr.io/example/kubeast-ai-service:v9.8.7
images.aiService ghcr.io/example/kubeast-ai-service:v9.8.7-cc
images.behindPort registry.example:5000/kubeast-port:v9.8.7
images.own ghcr.io/example/kubeast-own:v9.8.7
nodeShell.images[1] registry.example/untagged-in-a-list:v9.8.7" --kubeast "$work/values.yaml"

sed 's/"-cc"/""/' "$work/values.yaml" > "$work/no-suffix.yaml"
expect "kubeast: an empty suffix adds no image" "images.aiService ghcr.io/example/kubeast-ai-service:v9.8.7
images.behindPort registry.example:5000/kubeast-port:v9.8.7
images.own ghcr.io/example/kubeast-own:v9.8.7
nodeShell.images[1] registry.example/untagged-in-a-list:v9.8.7" --kubeast "$work/no-suffix.yaml"

printf 'images:\n  own: ghcr.io/example/kubeast-own\n' > "$work/none-published.yaml"
refuses "published: no image with a tag or a digest fails" 1 "$work/none-published.yaml"
printf 'global:\n  imageTag: ""\nimages:\n  own: ghcr.io/example/kubeast-own\n' > "$work/no-tag.yaml"
refuses "kubeast: no global.imageTag fails" any --kubeast "$work/no-tag.yaml"
refuses "usage: two files" 2 "$work/values.yaml" "$work/values.yaml"
refuses "usage: a file that is not there" 2 "$work/missing.yaml"

# The chart: the three images it runs as they are, none of Kubeast's own, and each of Kubeast's own once at a release tag.
chart=$("$list")
for path in images.postgres images.redis images.gateway; do
  if jq -e --arg p "$path" 'any(.[]; .path == $p)' <<<"$chart" > /dev/null; then
    echo "ok   chart: $path is listed"
  else
    echo "FAIL chart: $path is not listed" >&2
    failed=1
  fi
done
if jq -e 'any(.[]; .image | test("/kubeast-"))' <<<"$chart" > /dev/null; then
  echo "FAIL chart: a Kubeast image is listed as published" >&2
  failed=1
else
  echo "ok   chart: no Kubeast image among the published ones"
fi
sed 's/^  imageTag: .*/  imageTag: "v9.8.7"/' "$here/../helm/kubeast/values.yaml" > "$work/release.yaml"
own=$("$list" --kubeast "$work/release.yaml")
if jq -e 'length > 1 and all(.[]; .image | test(":v9[.]8[.]7(-.+)?$")) and (map(.image) | length == (unique | length))' <<<"$own" > /dev/null; then
  echo "ok   chart: Kubeast's images at the release tag, each once"
else
  echo "FAIL chart: Kubeast's images at the release tag: $own" >&2
  failed=1
fi

# same_image SERVICE KEY COMPOSE VALUES: nothing when Compose's SERVICE runs the values' images.KEY, else a line naming
# both and exit 1
same_image() {
  local compose_image chart_image
  compose_image=$("$here/values-paths.sh" --json "$3" | jq -r --arg s "$1" '.services[$s].image // ""') || return 2
  chart_image=$("$here/values-paths.sh" --json "$4" | jq -r --arg k "$2" '.images[$k] // ""') || return 2
  if [ -z "$compose_image" ] || [ "$compose_image" != "$chart_image" ]; then
    echo "${3##*/} runs $1 as \"$compose_image\" and ${4##*/} sets images.$2 to \"$chart_image\": make them the same image"
    return 1
  fi
}
compose=$here/../docker-compose.yml
values=$here/../helm/kubeast/values.yaml
# each: the Compose service, the chart's images key, and the image's name in docker-compose.yml before its tag
for row in "postgres postgres postgres" "redis redis valkey/valkey"; do
  read -r service key name <<<"$row"
  why=$(same_image "$service" "$key" "$compose" "$values") && code=0 || code=$?
  if [ "$code" -eq 0 ]; then
    echo "ok   compose: the $service service runs the chart's images.$key"
  else
    echo "FAIL compose: ${why:-a file could not be read (exit $code)}" >&2
    failed=1
  fi
  sed "s#^\(    image: $name:\).*#\1another-tag#" "$compose" > "$work/docker-compose.yml"
  why=$(same_image "$service" "$key" "$work/docker-compose.yml" "$values") && code=0 || code=$?
  if [ "$code" -eq 1 ]; then
    echo "ok   compose: a copy with another $service tag fails: $why"
  else
    echo "FAIL compose: a copy of docker-compose.yml with another $service tag gave exit $code, want 1" >&2
    failed=1
  fi
done

[ "$failed" -eq 0 ] || exit 1
echo "all passed"
