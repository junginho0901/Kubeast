package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

var clockStart = time.Date(2026, 12, 11, 9, 0, 0, 0, time.UTC)

// temporaryHarness is a harness with the temporary dashboards on (at most 24 hours) and a clock a test moves.
func temporaryHarness(t *testing.T) (*harness, *time.Time) {
	t.Helper()
	now := clockStart
	hs := newHarnessWith(t, func(hs *harness, a *API) {
		hs.store.now = func() time.Time { return now }
		a.Temporary = &Temporary{MaxHours: 24, Now: func() time.Time { return now }}
	})
	return hs, &now
}

func (hs *harness) createTemporary(p auditPerson, name string, hours any, visibility string) (*httptest.ResponseRecorder, envelope) {
	hs.t.Helper()
	rec := hs.do(p, http.MethodPost, "/", map[string]any{"dashboard": doc(name), "visibility": visibility, "expires_in_hours": hours})
	var e envelope
	if rec.Code == http.StatusCreated {
		if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
			hs.t.Fatal(err)
		}
	}
	return rec, e
}

func TestTemporaryOffByDefaultRefusesTheFieldAndHasNoRoute(t *testing.T) {
	hs := newHarness(t)
	// the route is not there: the word reads as a dashboard's id, as any other word does
	got, other := hs.do(writer, http.MethodGet, "/temporary", nil), hs.do(writer, http.MethodGet, "/nothing-here", nil)
	if got.Code != other.Code || got.Body.String() != other.Body.String() {
		t.Fatalf("GET /temporary with them off = %d %s, want what any other word gets: %d %s", got.Code, got.Body.String(), other.Code, other.Body.String())
	}
	rec, _ := hs.createTemporary(writer, "off", 2, "private")
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "temporary dashboards are not on") {
		t.Fatalf("create naming expires_in_hours with them off = %d %s", rec.Code, rec.Body.String())
	}
	row := one(t, hs.rows.take())
	if row.Action != ActionCreate || row.Result != "failure" || row.Error != errInvalid {
		t.Fatalf("the refusal's row = %+v", row)
	}
	// a dashboard made as before answers with no expires_at at all: the bytes are those of a build without the field
	plain := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": doc("plain")})
	if plain.Code != http.StatusCreated || strings.Contains(plain.Body.String(), "expires_at") {
		t.Fatalf("a plain create = %d %s", plain.Code, plain.Body.String())
	}
	if list := hs.do(writer, http.MethodGet, "/", nil); strings.Contains(list.Body.String(), "expires_at") {
		t.Fatalf("the list names expires_at with the dashboards off: %s", list.Body.String())
	}
}

func TestTemporaryLimitsAreForWriters(t *testing.T) {
	hs, _ := temporaryHarness(t)
	rec := hs.do(writer, http.MethodGet, "/temporary", nil)
	var got map[string]int
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &got) != nil || got["max_hours"] != 24 {
		t.Fatalf("GET /temporary = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(reader, http.MethodGet, "/temporary", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("a reader's GET /temporary = %d, want 403", rec.Code)
	}
}

func TestTemporaryCreateSetsTheEndAndLeavesARow(t *testing.T) {
	hs, _ := temporaryHarness(t)
	rec, e := hs.createTemporary(writer, "tmp", 2, "private")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	if e.ExpiresAt == nil || !e.ExpiresAt.Equal(clockStart.Add(2*time.Hour)) {
		t.Fatalf("expires_at = %v, want %v", e.ExpiresAt, clockStart.Add(2*time.Hour))
	}
	row := one(t, hs.rows.take())
	if row.Action != ActionCreate || row.Result != "success" {
		t.Fatalf("row = %+v", row)
	}
	if field(t, row.After, "temporary") != true || field(t, row.After, "expires_at") != clockStart.Add(2*time.Hour).Format(time.RFC3339) {
		t.Fatalf("after = %s", row.After)
	}
	list := hs.do(writer, http.MethodGet, "/", nil)
	if !strings.Contains(list.Body.String(), `"expires_at":"`+clockStart.Add(2*time.Hour).Format(time.RFC3339)) {
		t.Fatalf("the list does not show the end: %s", list.Body.String())
	}
}

func TestTemporaryHoursMustBeWholeAndWithinTheMaximum(t *testing.T) {
	hs, _ := temporaryHarness(t)
	for _, hours := range []any{0, -1, 25, 1000} {
		rec, _ := hs.createTemporary(writer, "bad", hours, "private")
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "expires_in_hours") {
			t.Errorf("hours %v = %d %s, want 400 naming expires_in_hours", hours, rec.Code, rec.Body.String())
		}
	}
	if rec, _ := hs.createTemporary(writer, "frac", 1.5, "private"); rec.Code != http.StatusBadRequest {
		t.Errorf("hours 1.5 = %d, want 400", rec.Code)
	}
	if rec, _ := hs.createTemporary(writer, "max", 24, "private"); rec.Code != http.StatusCreated {
		t.Errorf("hours 24 (the maximum) = %d", rec.Code)
	}
	hs.rows.take()
}

func TestTemporaryEndedIsNotThereForAnyRead(t *testing.T) {
	hs, now := temporaryHarness(t)
	_, e := hs.createTemporary(writer, "short", 1, "shared")
	id := e.Dashboard.Metadata.ID
	if rec := hs.do(otherWriter, http.MethodGet, "/"+id, nil); rec.Code != http.StatusOK {
		t.Fatalf("before its end a shared temporary dashboard reads %d", rec.Code)
	}
	*now = clockStart.Add(time.Hour)
	for _, p := range []string{"/" + id, "/" + id + "/scope", "/" + id + "/versions", "/" + id + "/versions/1", "/" + id + "/export"} {
		if rec := hs.do(writer, http.MethodGet, p, nil); rec.Code != http.StatusNotFound {
			t.Errorf("GET %s after its end = %d, want 404", p, rec.Code)
		}
	}
	if list := hs.do(writer, http.MethodGet, "/", nil); strings.Contains(list.Body.String(), id) {
		t.Errorf("the list holds a dashboard past its end: %s", list.Body.String())
	}
	hs.rows.take()
	for method, path := range map[string]string{http.MethodDelete: "/" + id, http.MethodPut: "/" + id} {
		var body any
		if method == http.MethodPut {
			body = map[string]any{"dashboard": doc("short")}
		}
		if rec := hs.do(writer, method, path, body); rec.Code != http.StatusNotFound {
			t.Errorf("%s %s after its end = %d, want 404", method, path, rec.Code)
		}
	}
}

func TestTemporaryOthersPrivateOneIsNotYoursToSee(t *testing.T) {
	hs, _ := temporaryHarness(t)
	_, e := hs.createTemporary(writer, "mine", 3, "private")
	id := e.Dashboard.Metadata.ID
	if rec := hs.do(otherWriter, http.MethodGet, "/"+id, nil); rec.Code != http.StatusNotFound {
		t.Errorf("another's private temporary dashboard = %d, want 404", rec.Code)
	}
	if list := hs.do(otherWriter, http.MethodGet, "/", nil); strings.Contains(list.Body.String(), id) {
		t.Errorf("the list shows another's private temporary dashboard: %s", list.Body.String())
	}
}

func TestTemporaryASaveKeepsTheEndAndAnUpdateCannotSetOne(t *testing.T) {
	hs, _ := temporaryHarness(t)
	_, e := hs.createTemporary(writer, "keep", 5, "private")
	id := e.Dashboard.Metadata.ID
	d := e.Dashboard
	rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": d})
	if rec.Code != http.StatusOK {
		t.Fatalf("update = %d %s", rec.Code, rec.Body.String())
	}
	var saved envelope
	_ = json.Unmarshal(rec.Body.Bytes(), &saved)
	if saved.ExpiresAt == nil || !saved.ExpiresAt.Equal(*e.ExpiresAt) {
		t.Errorf("a save moved the end: %v, was %v", saved.ExpiresAt, e.ExpiresAt)
	}
	saved.Dashboard.Metadata.Version = 2
	rec = hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": saved.Dashboard, "expires_in_hours": 1})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "expires_in_hours") {
		t.Errorf("an update naming expires_in_hours = %d %s, want 400", rec.Code, rec.Body.String())
	}
}

func TestTemporaryADashboardMadeAsBeforeNeverEnds(t *testing.T) {
	hs, now := temporaryHarness(t)
	e := hs.create(writer, doc("forever"), "private")
	*now = clockStart.Add(10 * 365 * 24 * time.Hour)
	if rec := hs.do(writer, http.MethodGet, "/"+e.Dashboard.Metadata.ID, nil); rec.Code != http.StatusOK {
		t.Fatalf("a permanent dashboard ten years on = %d", rec.Code)
	}
}
