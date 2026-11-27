#!/usr/bin/env bash
# Prints the images of a chart values file as one JSON array of {"path": "<values path>", "image": "<reference>"}, the
# matrix of the trivy jobs in .github/workflows/dependency-scan.yaml. An image is a string under a key named `images`,
# in a map (images.postgres) or a list (nodeShell.images[0]).
#   scripts/chart-images.sh [FILE]             the images the chart runs as they are published: those whose value
#                                              names its own tag or digest (postgres:18-alpine, name@sha256:...)
#   scripts/chart-images.sh --kubeast [FILE]   Kubeast's own images: those with no tag or digest, at the file's
#                                              global.imageTag, and images.aiService again with
#                                              ai.providers.claudeCode.imageTagSuffix, the image the chart runs when
#                                              ai.providers.claudeCode.enabled is on
# FILE defaults to helm/kubeast/values.yaml. A file with no such image fails, so a scan never passes on an empty list.
# Needs helm and jq (scripts/values-paths.sh). Tests: scripts/test-chart-images.sh.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
mode=published
[ "${1:-}" = --kubeast ] && { mode=kubeast; shift; }
[ $# -le 1 ] || { echo "usage: $0 [--kubeast] [FILE]" >&2; exit 2; }
file=${1:-$here/../helm/kubeast/values.yaml}
[ -f "$file" ] || { echo "$0: no file $file" >&2; exit 2; }

json=$("$here/values-paths.sh" --json "$file")
out=$(jq -c --arg mode "$mode" '
  . as $v
  # a tag (:1.31-alpine) or a digest (@sha256:...) puts a ":" after the last "/"; a registry port comes before it
  | def pinned: split("/") | last | contains(":");
    [paths(type == "string") as $p
      | select(($p | length) >= 2 and $p[-2] == "images")
      | {path: ($p | map(if type == "number" then "[\(.)]" else ".\(.)" end) | join("") | ltrimstr(".")),
         image: ($v | getpath($p))}]
  | if $mode == "published" then map(select(.image | pinned))
    else ($v.global.imageTag // "") as $tag
      | if ($tag | type) != "string" or $tag == "" then error("global.imageTag is not set") else . end
      | map(select(.image | pinned | not) | .image += ":\($tag)")
      | ($v.ai.providers.claudeCode.imageTagSuffix // "") as $suffix
      | if $suffix != "" and ($v.images.aiService | type) == "string"
        then . + [{path: "images.aiService", image: "\($v.images.aiService):\($tag)\($suffix)"}]
        else . end
    end' <<<"$json")
[ "$out" != "[]" ] || { echo "$0: no $mode image under an images key in $file" >&2; exit 1; }
echo "$out"
