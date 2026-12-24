#!/usr/bin/env bash
# The images a release publishes are listed once, in deploy/images.txt. Each other place that names them holds the
# same names: the release workflow's matrix (an entry with image: is a variant of that image), scripts/rebuild-kind.sh
# --all (with the gateway, which is a ConfigMap and no image), scripts/upgrade-rehearsal.sh's IMAGES, scripts/verify-release.sh's IMAGES (without its ai-service:claude-code
# variant), scripts/push-images.sh's ALL_SERVICES, scripts/kind-deploy.sh's IMAGES, and the package
# list of docs/architecture.md and docs/ko/architecture.md. Prints each place that differs; exits 1 on one.
# Usage: scripts/check-image-lists.sh
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
want=$(grep -v '^#' deploy/images.txt | sed '/^$/d' | sort)
bad=0
compare() {
  got=$(printf '%s\n' "$2" | sed '/^$/d' | sort -u)
  if [ "$got" != "$want" ]; then
    echo "$1 names $(tr '\n' ' ' <<<"$got")and deploy/images.txt $(tr '\n' ' ' <<<"$want")"
    bad=1
  fi
}
compare ".github/workflows/release.yaml matrix" "$(awk '
  /^ *matrix:/ { m = 1 }
  m && /^ *steps:/ { if (cur != "") print cur; exit }
  m && /^ *- name: / { if (cur != "") print cur; cur = $3 }
  m && /^ *image: / { cur = $2 }
' .github/workflows/release.yaml)"
compare "scripts/rebuild-kind.sh --all" "$(grep -m1 '^ *SERVICES=("' scripts/rebuild-kind.sh | grep -o '"[^"]*"' | tr -d '"' | grep -vx gateway)"
compare "scripts/verify-release.sh IMAGES" "$(grep -m1 '^IMAGES=(' scripts/verify-release.sh | sed 's/^IMAGES=(//; s/)$//' | tr ' ' '\n' | grep -v ':')"
compare "scripts/push-images.sh ALL_SERVICES" "$(sed -n '/^ALL_SERVICES=(/,/^)/p' scripts/push-images.sh | grep -o '^ *"[^":]*' | tr -d ' "')"
compare "scripts/kind-deploy.sh IMAGES" "$(sed -n '/^IMAGES=(/,/^)/p' scripts/kind-deploy.sh | grep -o '^ *"[^":]*' | tr -d ' "')"
compare "scripts/upgrade-rehearsal.sh IMAGES" "$(grep -m1 '^IMAGES="' scripts/upgrade-rehearsal.sh | cut -d'"' -f2 | tr ' ' '\n')"
for doc in docs/architecture.md docs/ko/architecture.md; do
  compare "$doc" "$(grep -o '^ghcr.io/junginho0901/kubeast-[a-z0-9-]*$' "$doc" | sed 's#^ghcr.io/junginho0901/kubeast-##')"
done
[ "$bad" = 0 ] && echo "image lists: each place names the images of deploy/images.txt"
exit "$bad"
