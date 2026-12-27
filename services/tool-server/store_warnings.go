// What a metrics store says of data it left out of an answer (a partial response: some of its stores did not answer),
// carried to the model with AI_STORE_WARNINGS (chart ai.storeWarnings). k8s-service passes the warnings of the answer
// it read; this adds at most two lines of 200 characters and one sentence saying the series may be a part of the data.
// Off, or an answer with no warnings, the result is as it was.

package main

import (
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// storeWarningsOn is AI_STORE_WARNINGS by the one switch rule, read at each answer.
func storeWarningsOn() bool { return config.EnvSwitch("AI_STORE_WARNINGS") }

const (
	storeWarningMaxLines = 2
	storeWarningMaxChars = 200

	// storeWarningsPartial is said once beside the lines, never with a conclusion about the cluster.
	storeWarningsPartial = "The store answered with part of the data: these series may be a part of what exists, so a missing series or a low value may come from that."
)

// splitStoreNotice takes k8s-service's line about the store's registration out of warnings: it is not a partial answer,
// so it is given in full beside the store's own lines and takes none of their places.
func splitStoreNotice(warnings []string) (notice string, rest []string) {
	for _, w := range warnings {
		if w == storeurl.ServiceValueWarning {
			notice = w
			continue
		}
		rest = append(rest, w)
	}
	return notice, rest
}

// storeInfosNote is said beside Prometheus's "infos": remarks on a query; some name samples it left out.
const storeInfosNote = "The store's remarks on the query. Some are false positives (a counter name without _total). One that says samples were ignored or did not match means those samples are not in this result."

// storeTextLines is the non-empty lines of a store's text, at most two, each cut at 200 characters.
func storeTextLines(said []string) []string {
	var lines []string
	for _, w := range said {
		w = strings.TrimSpace(w)
		if w == "" {
			continue
		}
		if r := []rune(w); len(r) > storeWarningMaxChars {
			w = string(r[:storeWarningMaxChars]) + "…"
		}
		lines = append(lines, w)
		if len(lines) == storeWarningMaxLines {
			break
		}
	}
	return lines
}

// addStoreWarnings puts store_warnings and store_warnings_note into result when the switch is on and the store named
// warnings. Lines past two and characters past 200 of a line are cut.
func addStoreWarnings(result map[string]interface{}, warnings []string) {
	if !storeWarningsOn() {
		return
	}
	lines := storeTextLines(warnings)
	if len(lines) == 0 {
		return
	}
	result["store_warnings"] = lines
	result["store_warnings_note"] = storeWarningsPartial
}
