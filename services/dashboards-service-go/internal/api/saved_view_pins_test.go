package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func pinsBody(visibility string, pins ...map[string]string) map[string]any {
	return map[string]any{"cluster": "c1", "signal": "logs", "title": "log-pins:" + visibility, "visibility": visibility,
		"state": map[string]any{"pins": pins}}
}

type pinList struct {
	Items []struct {
		ID         string          `json:"id"`
		Owner      string          `json:"owner_user_id"`
		Visibility string          `json:"visibility"`
		State      json.RawMessage `json:"state"`
	} `json:"items"`
	Total int `json:"total"`
}

func (vh *viewHarness) pins(p auth.TokenPayload) pinList {
	vh.t.Helper()
	rec := vh.do(p, http.MethodGet, "/saved-views?pins=true", nil)
	var l pinList
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &l) != nil {
		vh.t.Fatalf("pins = %d %s", rec.Code, rec.Body.String())
	}
	return l
}

// A set of log pins is a saved view kept in the saved views' table, whose state holds the pins: one private and one
// shared set per person and cluster, found by ?pins=true alone (never by the list of views or the dashboard search),
// seen by the people who read its cluster (a shared one) or by its owner (a private one), and removed by its owner.
func TestLogPinsAreSharedWithTheClusterAndSeenByNoOtherCluster(t *testing.T) {
	vh := newViewHarness(t)
	web := map[string]string{"field": "namespace", "value": "web"}
	level := map[string]string{"field": "json.level"}

	mine, rec := vh.add(writer, pinsBody("private", web))
	if rec.Code != http.StatusCreated {
		t.Fatalf("private set = %d %s", rec.Code, rec.Body.String())
	}
	shared, rec := vh.add(writer, pinsBody("shared", web, level))
	if rec.Code != http.StatusCreated {
		t.Fatalf("shared set = %d %s", rec.Code, rec.Body.String())
	}
	// one set of each kind per person and cluster: a second shared set takes the title of the first
	if _, rec := vh.add(writer, pinsBody("shared", web)); rec.Code != http.StatusConflict {
		t.Fatalf("a second shared set = %d %s", rec.Code, rec.Body.String())
	}
	other, rec := vh.add(otherWriter, pinsBody("private", map[string]string{"field": "pod", "value": "secret-pod"}))
	if rec.Code != http.StatusCreated {
		t.Fatalf("another's private set = %d %s", rec.Code, rec.Body.String())
	}
	if _, rec := vh.add(writer, viewBody("kept search")); rec.Code != http.StatusCreated {
		t.Fatalf("a view = %d", rec.Code)
	}
	vh.rows.take()

	// the list of views and the search of dashboards hold no pin
	if l, code := vh.list(writer, ""); code != http.StatusOK || len(l.Items) != 1 || l.Items[0].Title != "kept search" {
		t.Fatalf("list of views = %d %+v", code, l)
	}
	rec = vh.do(writer, http.MethodGet, "/?saved=true&q=log", nil)
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), "log-pins") {
		t.Fatalf("the search finds a pin: %d %s", rec.Code, rec.Body.String())
	}

	// the pins: the caller's own first, another's private set not at all, and the state is there
	l := vh.pins(writer)
	if len(l.Items) != 2 || l.Items[0].Owner != writer.UserID || l.Items[1].Owner != writer.UserID || !strings.Contains(string(l.Items[0].State), "pins") {
		t.Fatalf("writer's pins: %+v", l)
	}
	// a reader of the cluster sees the shared set and no private one; another writer sees its own private set and the shared one
	if l := vh.pins(reader); len(l.Items) != 1 || l.Items[0].ID != shared.ID || l.Items[0].Visibility != "shared" {
		t.Fatalf("reader's pins: %+v", l)
	}
	if l := vh.pins(otherWriter); len(l.Items) != 2 || l.Items[0].ID != other.ID || l.Items[1].ID != shared.ID {
		t.Fatalf("other writer's pins (own first): %+v", l)
	}
	// a person of another cluster sees none of c1's, shared or not
	if l := vh.pins(elsewhere); len(l.Items) != 0 {
		t.Fatalf("a person of another cluster sees %+v", l)
	}
	if rec := vh.do(elsewhere, http.MethodGet, "/saved-views/"+shared.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("a shared set read from another cluster = %d", rec.Code)
	}
	// nor does anyone see another's private set by its id
	if rec := vh.do(reader, http.MethodGet, "/saved-views/"+mine.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("a private set read by another = %d", rec.Code)
	}

	// only the creator removes a set: another writer, a reader and a person of another cluster are refused
	for _, c := range []struct {
		p    auth.TokenPayload
		want int
	}{{otherWriter, http.StatusForbidden}, {reader, http.StatusForbidden}, {elsewhere, http.StatusNotFound}} {
		if rec := vh.do(c.p, http.MethodDelete, "/saved-views/"+shared.ID, nil); rec.Code != c.want {
			t.Errorf("%s removing the shared set = %d %s, want %d", c.p.UserID, rec.Code, rec.Body.String(), c.want)
		}
	}
	vh.rows.take()
	if rec := vh.do(writer, http.MethodDelete, "/saved-views/"+shared.ID, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("the creator removing it = %d %s", rec.Code, rec.Body.String())
	}
	// the audit row holds the title and the size, never a pinned value
	row := one(t, vh.rows.take())
	if row.Action != ActionSavedViewDelete || row.Result != audit.ResultSuccess || strings.Contains(string(row.Before), "web") {
		t.Fatalf("row = %+v", row)
	}
	if l := vh.pins(reader); len(l.Items) != 0 {
		t.Fatalf("a removed set is still listed: %+v", l)
	}
}

// What a set of log pins must be is checked on the way in: its title, signal and state; and no other saved view is one.
func TestALogPinSetMustBeWhatItsTitleSays(t *testing.T) {
	vh := newViewHarness(t)
	pin := map[string]string{"field": "namespace", "value": "web"}
	many := make([]map[string]string, 0, 51)
	for i := 0; i < 51; i++ {
		many = append(many, map[string]string{"field": "namespace", "value": "v"})
	}
	bad := map[string]map[string]any{
		"title does not match the visibility": func() map[string]any { b := pinsBody("shared", pin); b["title"] = "log-pins:private"; return b }(),
		"signal is not logs":                  func() map[string]any { b := pinsBody("private", pin); b["signal"] = "metrics"; return b }(),
		"another key in the state": func() map[string]any {
			b := pinsBody("private", pin)
			b["state"].(map[string]any)["query"] = "x"
			return b
		}(),
		"a field that is no label":       pinsBody("private", map[string]string{"field": "hostname", "value": "a"}),
		"a field with no name":           pinsBody("private", map[string]string{"value": "a"}),
		"a json path with no name":       pinsBody("private", map[string]string{"field": "json."}),
		"a long field":                   pinsBody("private", map[string]string{"field": "json." + strings.Repeat("a", 125)}),
		"a long value":                   pinsBody("private", map[string]string{"field": "pod", "value": strings.Repeat("a", 257)}),
		"51 pins":                        pinsBody("private", many...),
		"a view with the title of a set": func() map[string]any { b := viewBody("Log-Pins:private"); return b }(),
		"a view with pins in its state":  func() map[string]any { b := viewBody("mine"); b["state"] = map[string]any{"pins": []any{}}; return b }(),
	}
	for name, body := range bad {
		if rec := vh.do(writer, http.MethodPost, "/saved-views", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s = %d %s, want 400", name, rec.Code, rec.Body.String())
		}
	}
	if _, rec := vh.add(writer, pinsBody("private", map[string]string{"field": "json.a.b", "value": strings.Repeat("a", 256)}, map[string]string{"field": "level"})); rec.Code != http.StatusCreated {
		t.Fatalf("a valid set at the limits = %d %s", rec.Code, rec.Body.String())
	}
	// a pin set's visibility moves its title along; the title is not changed by hand; a view takes no pins
	set, _ := vh.list(writer, "")
	_ = set
	l := vh.pins(writer)
	id := l.Items[0].ID
	if rec := vh.do(writer, http.MethodPatch, "/saved-views/"+id, map[string]any{"title": "other"}); rec.Code != http.StatusBadRequest {
		t.Fatalf("a hand-changed title = %d %s", rec.Code, rec.Body.String())
	}
	rec := vh.do(writer, http.MethodPatch, "/saved-views/"+id, map[string]any{"visibility": "shared"})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"title":"log-pins:shared"`) {
		t.Fatalf("shared by a patch = %d %s", rec.Code, rec.Body.String())
	}
	plain, _ := vh.add(writer, viewBody("plain"))
	if rec := vh.do(writer, http.MethodPatch, "/saved-views/"+plain.ID, map[string]any{"state": map[string]any{"pins": []any{}}}); rec.Code != http.StatusBadRequest {
		t.Fatalf("pins into a view = %d %s", rec.Code, rec.Body.String())
	}
	if rec := vh.do(writer, http.MethodPatch, "/saved-views/"+plain.ID, map[string]any{"title": "log-pins:shared"}); rec.Code != http.StatusBadRequest {
		t.Fatalf("a set's title on a view = %d %s", rec.Code, rec.Body.String())
	}
}

// A person who may not write, or whose grant is limited to namespaces, sets no pin; the one who may write sets them.
func TestLogPinsAreWrittenByWhoMayWriteDashboards(t *testing.T) {
	vh := newViewHarness(t)
	pin := map[string]string{"field": "pod", "value": "a"}
	for name, p := range map[string]auth.TokenPayload{"reader": reader, "nobody": nobody, "namespace-limited": nsWriter} {
		if rec := vh.do(p, http.MethodPost, "/saved-views", pinsBody("private", pin)); rec.Code != http.StatusForbidden {
			t.Errorf("%s = %d %s, want 403", name, rec.Code, rec.Body.String())
		}
	}
}
