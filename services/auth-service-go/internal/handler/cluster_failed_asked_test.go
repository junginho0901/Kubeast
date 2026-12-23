package handler

import (
	"encoding/json"
	"testing"
)

// The failure row of an update says that label names were asked also when a header credential changed with them, and
// never what the names were.
func TestFailedPatchAsked_SaysLabelNamesWithOrWithoutCredentials(t *testing.T) {
	for name, tc := range map[string]struct {
		prom, log, trace string
		names            bool
		want             string
	}{
		"nothing":            {want: "null"},
		"names only":         {names: true, want: `{"label_names":"asked"}`},
		"credential only":    {prom: "set", want: `{"log_search_auth":"","prometheus_auth":"set","trace_store_auth":""}`},
		"credential + names": {trace: "cleared", names: true, want: `{"label_names":"asked","log_search_auth":"","prometheus_auth":"","trace_store_auth":"cleared"}`},
	} {
		b, err := json.Marshal(failedPatchAsked(tc.prom, tc.log, tc.trace, tc.names))
		if err != nil || string(b) != tc.want {
			t.Errorf("%s: %s %v, want %s", name, b, err, tc.want)
		}
	}
}
