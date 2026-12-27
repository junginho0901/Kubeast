// What a metrics store says of data it left out of an answer (a partial response: some of its stores did not answer),
// carried to the model with AI_STORE_WARNINGS (chart ai.storeWarnings). k8s-service passes the warnings of the answer
// it read; this adds at most two lines of 200 characters and one sentence saying the series may be a part of the data.
// Off, or an answer with no warnings, the result is as it was.

package main

import (
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/redact"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// storeWarningsOn is AI_STORE_WARNINGS by the one switch rule, read at each answer.
func storeWarningsOn() bool { return config.EnvSwitch("AI_STORE_WARNINGS") }

const (
	storeWarningMaxLines = 2
	storeWarningMaxChars = 200

	// storeWarningsPartial is said once beside the lines, never with a conclusion about the cluster.
	storeWarningsPartial = "The store answered with part of the data: these series may be a part of what exists, so a missing series or a low value may come from that. If your answer rests on them, for a number or for saying something is not there, tell the person once that the data was partial."
)

// splitStoreNotice takes k8s-service's line about the store's registration out of warnings: it is not a partial answer,
// so it is given in full beside the store's own lines and takes none of their places.
func splitStoreNotice(warnings []string) (notice string, rest []string) {
	for _, w := range warnings {
		if w == storeurl.ServiceValueWarning || w == storeurl.MixedClustersWarning {
			notice = w
			continue
		}
		rest = append(rest, w)
	}
	return notice, rest
}

// cappedWarnings is k8s-service's warnings of an answer as the model gets them: its line about the store's registration
// in full, any other within capStoreLines.
func cappedWarnings(warnings interface{}, numbers *redact.Numbers) []string {
	list, _ := warnings.([]interface{})
	said := make([]string, 0, len(list))
	for _, w := range list {
		if s, ok := w.(string); ok {
			said = append(said, s)
		}
	}
	notice, rest := splitStoreNotice(said)
	lines := capStoreLines(rest, numbers)
	if notice != "" {
		lines = append([]string{notice}, lines...)
	}
	return lines
}

// storeInfosNote is said beside Prometheus's "infos": remarks on a query; some name samples it left out.
const storeInfosNote = "The store's remarks on the query. Some are false positives (a counter name without _total). One that says samples were ignored or did not match means those samples are not in this result."

// queryWarningPrefix begins Prometheus' remark that the query is off, not that data was left out.
const queryWarningPrefix = "PromQL warning: "

// addStoreWarnings puts store_warnings and store_warnings_note into result when the switch is on and the store named
// warnings. Lines past two and characters past 200 of a line are cut.
func addStoreWarnings(result map[string]interface{}, warnings []string, numbers *redact.Numbers) {
	if !storeWarningsOn() {
		return
	}
	// those of a part first, so that the cap does not drop them
	var part, query []string
	for _, w := range warnings {
		switch w = strings.TrimSpace(w); {
		case w == "":
		case strings.HasPrefix(w, queryWarningPrefix):
			query = append(query, w)
		default:
			part = append(part, w)
		}
	}
	lines := capStoreLines(append(part, query...), numbers)
	if len(lines) == 0 {
		return
	}
	result["store_warnings"] = lines
	if len(part) > 0 {
		result["store_warnings_note"] = storeWarningsPartial
	}
}

// capStoreLines is what of a store's own lines reaches the model: blank ones dropped, two lines of 200 characters.
func capStoreLines(said []string, numbers *redact.Numbers) []string {
	var lines []string
	for _, w := range said {
		w = strings.TrimSpace(w)
		if w == "" {
			continue
		}
		if len([]rune(w)) > storeWarningMaxChars {
			w = maskedHead(w, maskedHeadBytes, numbers)
			if r := []rune(w); len(r) > storeWarningMaxChars {
				w = string(r[:storeWarningMaxChars]) + "…"
			}
		}
		lines = append(lines, w)
		if len(lines) == storeWarningMaxLines {
			break
		}
	}
	return lines
}
