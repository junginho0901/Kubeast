#!/usr/bin/env bash
# Writes sample/exports.json: the demo's three dashboards in the four Grafana forms the Export window offers, made by
# this checkout's own exporter (services/dashboards-service-go). Run it again when sample/dashboards.ts changes a
# document or release.json names another release (after build.sh, which extracts .release). Needs Go.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SERVICE="$HERE/../services/dashboards-service-go"
TOOL=$(mktemp -d "$SERVICE/cmd/demo-exports-XXXXXX")
trap 'rm -rf "$TOOL"' EXIT
cat > "$TOOL/main.go" <<'GO'
package main

import (
	"encoding/json"
	"os"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/importer/grafana"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

func main() {
	var docs []*model.Dashboard
	if err := json.NewDecoder(os.Stdin).Decode(&docs); err != nil {
		panic(err)
	}
	forms := map[string]func(*model.Dashboard) ([]byte, *grafana.ExportReport, error){
		"classic": grafana.Export, "classic-shared": grafana.ExportShared, "v2": grafana.ExportV2, "v2-shared": grafana.ExportV2Shared,
	}
	out := map[string]map[string]any{}
	for _, d := range docs {
		out[d.Metadata.ID] = map[string]any{}
		for name, form := range forms {
			body, rep, err := form(d)
			if err != nil {
				panic(err)
			}
			report := map[string]any{"inputs": append([]string{}, rep.Inputs...), "adjusted": append([]grafana.Finding{}, rep.Adjusted...)}
			out[d.Metadata.ID][name] = map[string]any{"format": name, "grafana": json.RawMessage(body), "report": report}
		}
	}
	if err := json.NewEncoder(os.Stdout).Encode(out); err != nil {
		panic(err)
	}
}
GO
node "$HERE/check-queries.mjs" --documents | (cd "$SERVICE" && go run "./cmd/$(basename "$TOOL")") > "$HERE/sample/exports.json.new"
mv "$HERE/sample/exports.json.new" "$HERE/sample/exports.json"
