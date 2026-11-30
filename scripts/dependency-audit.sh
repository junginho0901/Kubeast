#!/usr/bin/env bash
# Known-advisory checks of the code the images ship: CI runs them on every pull request (.github/workflows/ci.yaml)
# and the weekly scan on main (.github/workflows/dependency-scan.yaml).
#   scripts/dependency-audit.sh go MODULE...   govulncheck in each Go module: an advisory on a reachable call path, of
#                                              any severity, fails (scan with the images' Go, as CI sets it up)
#   scripts/dependency-audit.sh go --all       the same in every module under services/ with a .go file that is not a test
#   scripts/dependency-audit.sh npm LEVEL      npm ci, then npm audit of the frontend's runtime packages: an advisory
#                                              rated LEVEL (low, moderate, high, critical) or above fails
#   scripts/dependency-audit.sh pip            pip-audit of ai-service's requirements.txt, then with
#                                              requirements-claude-code.txt added (the -claude-code image installs both)
set -euo pipefail
GOVULNCHECK_VERSION=v1.9.0
PIP_AUDIT_VERSION=2.10.1
cd "$(git rev-parse --show-toplevel)"
usage() { echo "usage: $0 go MODULE...|--all | npm low|moderate|high|critical | pip" >&2; exit 2; }

failed=0
case ${1:-} in
  go)
    shift
    [ $# -ge 1 ] || usage
    if [ "$1" = --all ]; then
      modules=()
      while IFS= read -r f; do
        dir=$(dirname "$f")
        # grep reads every name (no -q), so under pipefail git is never cut off by an early exit
        if git ls-files "$dir/*.go" | grep -v '_test\.go$' > /dev/null; then modules+=("$dir"); fi
      done < <(git ls-files 'services/*go.mod')
      [ "${#modules[@]}" -gt 0 ] || { echo "$0: no Go module under services/" >&2; exit 1; }
      set -- "${modules[@]}"
    fi
    for module in "$@"; do
      [ -f "$module/go.mod" ] || { echo "$0: no go.mod in $module" >&2; exit 2; }
      echo "::group::govulncheck $module"
      (cd "$module" && go run "golang.org/x/vuln/cmd/govulncheck@${GOVULNCHECK_VERSION}" ./...) || { failed=1; echo "::error::govulncheck: $module"; }
      echo "::endgroup::"
    done
    ;;
  npm)
    [ $# -eq 2 ] || usage
    case $2 in low|moderate|high|critical) ;; *) usage ;; esac
    cd frontend
    npm ci
    npm audit --omit=dev --audit-level="$2" || failed=1
    ;;
  pip)
    [ $# -eq 1 ] || usage
    pip install "pip-audit==${PIP_AUDIT_VERSION}"
    pip-audit -r services/ai-service/requirements.txt || failed=1
    pip-audit -r services/ai-service/requirements.txt -r services/ai-service/requirements-claude-code.txt || failed=1
    ;;
  *) usage ;;
esac
exit "$failed"
