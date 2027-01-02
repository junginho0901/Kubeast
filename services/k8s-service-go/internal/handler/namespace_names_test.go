package handler_test

import (
	"encoding/json"
	"net/http"
	"slices"
	"testing"
)

func namespaceNames(t *testing.T, body []byte) []string {
	t.Helper()
	var rows []map[string]interface{}
	if err := json.Unmarshal(body, &rows); err != nil {
		t.Fatalf("%v: %.200s", err, body)
	}
	names := []string{}
	for _, row := range rows {
		name, _ := row["name"].(string)
		names = append(names, name)
	}
	return names
}

// A picker's read of a limited grant answers the names the full read answers, and sends the cluster nothing.
func TestScopedNamespaceNamesAskTheClusterNothing(t *testing.T) {
	rig := newScopeRig(t, payloadFor(inside, second), nil)
	full := rig.do("GET", "/api/v1/namespaces", "")
	if full.Code != http.StatusOK || len(rig.api.callerCalls()) == 0 {
		t.Fatalf("full read: status %d, %d calls", full.Code, len(rig.api.callerCalls()))
	}
	rig.api.reset()
	names := rig.do("GET", "/api/v1/namespaces?names_only=1", "")
	if names.Code != http.StatusOK {
		t.Fatalf("status %d: %s", names.Code, names.Body)
	}
	if got, want := namespaceNames(t, names.Body.Bytes()), namespaceNames(t, full.Body.Bytes()); !slices.Equal(got, want) {
		t.Errorf("names %v, want %v", got, want)
	}
	if calls := rig.api.callerCalls(); len(calls) != 0 {
		t.Errorf("the cluster was asked: %+v", calls)
	}
}

// A grant taken back takes the name out of the next read.
func TestNamespaceNamesFollowTheGrant(t *testing.T) {
	for _, grant := range [][]string{{inside, second}, {inside}} {
		rig := newScopeRig(t, payloadFor(grant...), nil)
		w := rig.do("GET", "/api/v1/namespaces?names_only=1", "")
		if got := namespaceNames(t, w.Body.Bytes()); !slices.Equal(got, grant) {
			t.Errorf("names %v of grant %v", got, grant)
		}
	}
}

// Who is not limited gets the full read's answer: which names there are is the cluster's to say.
func TestUnscopedNamespaceNamesAreTheFullRead(t *testing.T) {
	rig := newScopeRig(t, payloadFor(), nil)
	full := rig.do("GET", "/api/v1/namespaces", "")
	fullCalls := len(rig.api.callerCalls())
	rig.api.reset()
	names := rig.do("GET", "/api/v1/namespaces?names_only=1", "")
	if names.Code != full.Code || names.Body.String() != full.Body.String() {
		t.Errorf("status %d %s, want %d %s", names.Code, names.Body, full.Code, full.Body)
	}
	if n := len(rig.api.callerCalls()); n != fullCalls {
		t.Errorf("%d calls, want the full read's %d", n, fullCalls)
	}
}

// A grant that names namespaces of several clusters answers only the asked cluster's.
func TestNamespaceNamesAreOfTheAskedClusterOnly(t *testing.T) {
	payload := payloadFor(inside)
	payload.Namespaces["d"] = []string{"secret-of-d"}
	rig := newScopeRig(t, payload, nil)
	w := rig.do("GET", "/api/v1/namespaces?cluster=c&names_only=1", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	if got := namespaceNames(t, w.Body.Bytes()); !slices.Equal(got, []string{inside}) {
		t.Errorf("names %v, want %v", got, []string{inside})
	}
}
