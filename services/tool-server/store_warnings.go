// What a metrics store says of data it left out of an answer (a partial response: some of its stores did not answer),
// carried to the model with AI_STORE_WARNINGS (chart ai.storeWarnings). k8s-service passes the warnings of the answer
// it read; this adds at most two lines of 200 characters and one sentence saying the series may be a part of the data.
// Off, or an answer with no warnings, the result is as it was.

package main

import (
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/config"
)

// storeWarningsOn is AI_STORE_WARNINGS by the one switch rule, read at each answer.
func storeWarningsOn() bool { return config.EnvSwitch("AI_STORE_WARNINGS") }

const (
	storeWarningMaxLines = 2
	storeWarningMaxChars = 200

	// storeWarningsPartial is said once beside the lines, never with a conclusion about the cluster.
	storeWarningsPartial = "The store answered with part of the data: these series may be a part of what exists, so a missing series or a low value may come from that."
)

// addStoreWarnings puts store_warnings and store_warnings_note into result when the switch is on and the store named
// warnings. Lines past two and characters past 200 of a line are cut.
func addStoreWarnings(result map[string]interface{}, warnings []string) {
	if !storeWarningsOn() {
		return
	}
	var lines []string
	for _, w := range warnings {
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
	if len(lines) == 0 {
		return
	}
	result["store_warnings"] = lines
	result["store_warnings_note"] = storeWarningsPartial
}
