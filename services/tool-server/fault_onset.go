// From when a failing object's state is known, in the answers of issues and anomaly_rank with AI_FAULT_ONSET (chart
// ai.faultOnset, on in the chart, off without the env): k8s-service works it out of the lists it reads anyway, says when each finding was first
// seen and which are background (no longer failing, or failing since well before the symptom's start the tool was given
// as symptom_start), and lists those last. Off, neither is asked for it and the answers are as they were.

package main

import (
	"net/url"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/config"
)

// faultOnset is AI_FAULT_ONSET by the one switch rule (config.SwitchOn), read at each call.
func faultOnset() bool { return config.EnvSwitch("AI_FAULT_ONSET") }

// askSince asks k8s-service for it when the switch is on.
func askSince(q url.Values) {
	if faultOnset() {
		q.Set("with_since", "true")
		q.Set("with_onset", "true")
	}
}

// askSymptomStart passes the tool's symptom_start on when the switch is on: an RFC3339 time, or 10m, 2h or 1d back from now.
func askSymptomStart(args map[string]interface{}, q url.Values, now time.Time) error {
	raw := strings.TrimSpace(argString(args, "symptom_start", ""))
	if !faultOnset() || raw == "" {
		return nil
	}
	t, err := parseFromTime(raw, now)
	if err != nil {
		return wrapBadRequest("symptom_start: " + err.Error())
	}
	q.Set("symptom_start", t.UTC().Format(time.RFC3339))
	return nil
}

// issuesBackgroundNote says in the issues' answer what background is, when a row it lists has it.
const issuesBackgroundNote = "Rows with background are listed after the rest: stopped is no longer failing as the record shows, " +
	"before_symptom has failed without a gap since more than 5 minutes before symptom_start, before_window since before the event " +
	"window and an hour more. Such a row is still a cause when the question is about that object or a result shows the symptom coming from it."

// noteBackground adds background_total and the note to the issues' answer when a row it lists has background.
func noteBackground(result map[string]interface{}, kept []map[string]interface{}) {
	n := 0
	for _, row := range kept {
		if b, _ := row["background"].(string); b != "" {
			n++
		}
	}
	if n > 0 {
		result["background_total"] = n
		result["background_note"] = issuesBackgroundNote
	}
}
