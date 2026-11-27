package handler

import (
	"errors"
	"net/http"
	"time"
)

var errSymptomStart = errors.New("symptom_start must be an RFC3339 time")

// onsetOf reads with_onset and symptom_start, which the issues and the anomalies take for the AI tools (AI_FAULT_ONSET in
// tool-server): whether to mark and order what they find by when it began, and the symptom's start to set it against
// (zero when not given; one after now is now). symptom_start without with_onset changes nothing.
func onsetOf(r *http.Request, now time.Time) (bool, time.Time, error) {
	on := queryParamBool(r, "with_onset", false)
	raw := r.URL.Query().Get("symptom_start")
	if !on || raw == "" {
		return on, time.Time{}, nil
	}
	t, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return on, time.Time{}, errSymptomStart
	}
	if t.After(now) {
		t = now
	}
	return on, t, nil
}
