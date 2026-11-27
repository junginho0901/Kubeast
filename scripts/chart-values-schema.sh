#!/usr/bin/env bash
# helm/kubeast/values.schema.json is what scripts/values-schema.py writes from helm/kubeast/values.yaml, and it has an
# entry for every values path values.yaml has, as Helm reads the file (scripts/values-paths.sh), but those the
# generator leaves to the templates' own checks (--left-out) and the paths under them. A path with no entry takes a
# value of any type, and one set to the wrong type renders without a word. Run from anywhere in the checkout.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
values=helm/kubeast/values.yaml
schema=helm/kubeast/values.schema.json
make="python3 scripts/values-schema.py $values > $schema"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fail=0

# a values.yaml the generator cannot read stops here, with the line it stopped at
python3 scripts/values-schema.py "$values" > "$work/made"
scripts/values-paths.sh "$values" | sort > "$work/values"
jq -r 'def entries($at): (.properties // {}) | to_entries[] | ($at + [.key]) as $p | ($p | join(".")), (.value | entries($p));
  entries([])' "$schema" | sort > "$work/schema"
python3 scripts/values-schema.py --left-out "$values" | sed 's/[.]/\\./g; s/.*/^&([.]|$)/' > "$work/left-out"
missing=$(comm -23 "$work/values" "$work/schema" | grep -v -E -f "$work/left-out" || true)
for p in $missing; do
  echo "$values has $p and $schema has no entry for it: run $make"
  fail=1
done

if ! diff -u "$schema" "$work/made" > "$work/diff"; then
  echo "$schema is not what scripts/values-schema.py writes from $values: run $make"
  head -n 40 "$work/diff"
  fail=1
fi
[ "$fail" = 1 ] || echo "$schema: an entry for every values path of $values, as scripts/values-schema.py writes it"
exit $fail
