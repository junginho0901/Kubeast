package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// fakeSharedSwitch keeps what it was asked to set.
type fakeSharedSwitch struct {
	calls  int
	off    sharedwatch.Off
	reason string
	by     string
	err    error
}

func (f *fakeSharedSwitch) SetOff(_ context.Context, off sharedwatch.Off, reason, by string) (int64, sharedwatch.Off, error) {
	f.calls++
	f.off, f.reason, f.by = off, reason, by
	if f.err != nil {
		return 0, sharedwatch.Off{}, f.err
	}
	return 7, sharedwatch.Off{Clusters: []string{"old"}}, nil
}

func putOff(h *Handler, body string, perms ...string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.PutSharedWatchOff(w, hygieneRequest(http.MethodPut, "/api/v1/sharedwatch/off", []byte(body), perms...))
	return w
}

func TestTheOffListIsAGlobalAdminsWithAReasonAndARow(t *testing.T) {
	rows := &memAudit{}
	sw := &fakeSharedSwitch{}
	h := &Handler{auditStore: rows}
	h.SetSharedSwitch(sw)

	w := putOff(h, `{"off":{"groups":["nodes"]},"reason":"node list bug, ticket 12"}`, "*")
	if w.Code != http.StatusOK || sw.calls != 1 || sw.reason != "node list bug, ticket 12" || sw.by != "admin@example.com" || len(sw.off.Groups) != 1 {
		t.Fatalf("%d %s, switch %+v", w.Code, w.Body, sw)
	}
	var answer struct {
		Version int64           `json:"version"`
		Off     sharedwatch.Off `json:"off"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &answer); err != nil || answer.Version != 7 || answer.Off.Groups[0] != "nodes" {
		t.Fatalf("answer %s (%v)", w.Body, err)
	}
	if len(rows.rows) != 1 {
		t.Fatalf("rows %d", len(rows.rows))
	}
	row := rows.rows[0]
	if row.Action != actionShareSwitch || row.Result != audit.ResultSuccess || row.ActorEmail != "admin@example.com" ||
		!strings.Contains(string(row.After), `"version":7`) || !strings.Contains(string(row.After), "ticket 12") || !strings.Contains(string(row.Before), `"old"`) {
		t.Fatalf("row %+v after %s before %s", row, row.After, row.Before)
	}

	refused := []struct {
		name, body string
		perms      []string
		status     int
	}{
		{"not a global admin", `{"off":{"all":true},"reason":"r"}`, []string{"admin.hygiene.read"}, http.StatusForbidden},
		{"no reason", `{"off":{"all":true},"reason":"  "}`, []string{"*"}, http.StatusBadRequest},
		{"a reason too long", `{"off":{"all":true},"reason":"` + strings.Repeat("é", sharedSwitchReasonMax+1) + `"}`, []string{"*"}, http.StatusBadRequest},
		{"a group no shared list has", `{"off":{"groups":["secrets"]},"reason":"r"}`, []string{"*"}, http.StatusBadRequest},
		{"a kind no shared list has", `{"off":{"kinds":["secrets"]},"reason":"r"}`, []string{"*"}, http.StatusBadRequest},
		{"an alias", `{"off":{"kinds":["pvcs"]},"reason":"r"}`, []string{"*"}, http.StatusBadRequest},
	}
	for _, c := range refused {
		before := len(rows.rows)
		w := putOff(h, c.body, c.perms...)
		if w.Code != c.status {
			t.Errorf("%s: %d %s", c.name, w.Code, w.Body)
		}
		if len(rows.rows) != before+1 || rows.rows[before].Result != audit.ResultFailure || rows.rows[before].Action != actionShareSwitch {
			t.Errorf("%s: no failure row", c.name)
		}
	}
	if sw.calls != 1 {
		t.Fatalf("a refused change reached the switch: %d calls", sw.calls)
	}

	// a reason of exactly the limit in characters, not bytes, is taken
	if w := putOff(h, `{"off":{"all":true},"reason":"`+strings.Repeat("é", sharedSwitchReasonMax)+`"}`, "*"); w.Code != http.StatusOK {
		t.Fatalf("a reason of %d characters: %d %s", sharedSwitchReasonMax, w.Code, w.Body)
	}

	// an unreadable body is the caller's mistake: a 400 and no row
	before := len(rows.rows)
	if w := putOff(h, `{"off":`, "*"); w.Code != http.StatusBadRequest || len(rows.rows) != before {
		t.Fatalf("bad JSON: %d, rows %d", w.Code, len(rows.rows)-before)
	}

	// the store failing is a 500 and a failure row
	sw.err = errors.New("database paused")
	if w := putOff(h, `{"off":{"all":true},"reason":"r"}`, "*"); w.Code != http.StatusInternalServerError || rows.rows[len(rows.rows)-1].Result != audit.ResultFailure {
		t.Fatalf("store failed: %d", w.Code)
	}
}

// The off list turns the list reads off alone: the switch is given listReads, the answer and the row say it, and a
// list without it is answered without it, as before.
func TestTheOffListTurnsTheListReadsOffAlone(t *testing.T) {
	rows := &memAudit{}
	sw := &fakeSharedSwitch{}
	h := &Handler{auditStore: rows}
	h.SetSharedSwitch(sw)
	w := putOff(h, `{"off":{"listReads":true},"reason":"list reads, ticket 13"}`, "*")
	if w.Code != http.StatusOK || !sw.off.ListReads || sw.off.All || len(sw.off.Groups) != 0 || len(sw.off.Kinds) != 0 {
		t.Fatalf("%d %s, switch %+v", w.Code, w.Body, sw.off)
	}
	if !strings.Contains(w.Body.String(), `"listReads":true`) || !strings.Contains(string(rows.rows[0].After), `"listReads":true`) {
		t.Fatalf("answer %s, row %s", w.Body, rows.rows[0].After)
	}
	w = putOff(h, `{"off":{"all":true},"reason":"r"}`, "*")
	if w.Code != http.StatusOK || sw.off.ListReads || strings.Contains(w.Body.String(), "listReads") || strings.Contains(string(rows.rows[1].After), "listReads") {
		t.Fatalf("without listReads: %d %s, row %s", w.Code, w.Body, rows.rows[1].After)
	}
}

func TestWithTheSharingOffTheOffListRouteAnswers404AndWritesNothing(t *testing.T) {
	rows := &memAudit{}
	h := &Handler{auditStore: rows}
	if w := putOff(h, `{"off":{"all":true},"reason":"r"}`, "*"); w.Code != http.StatusNotFound || len(rows.rows) != 0 {
		t.Fatalf("%d %s, rows %d", w.Code, w.Body, len(rows.rows))
	}
}
