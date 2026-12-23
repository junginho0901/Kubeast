package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func withUID(d model.Dashboard, uid string) model.Dashboard {
	d.Source = &model.Source{Kind: model.SourceGrafanaV1, UID: uid}
	return d
}

type listBody struct {
	Items []summary `json:"items"`
	Total int       `json:"total"`
}

// A link /d/<uid> is found by the Grafana uid the dashboard was imported with, through the list's own rules: a
// dashboard the caller may not see (another's private one, one on a cluster they may not read) answers byte for byte as
// a uid no dashboard has, so nothing says that it exists.
func TestTheListFindsAnImportedDashboardByItsGrafanaUIDAndHidesWhatTheCallerMayNotSee(t *testing.T) {
	hs := newHarness(t)
	shared := hs.create(writer, withUID(doc("shared-one"), "uid-shared"), "shared")
	hs.create(writer, withUID(doc("private-one"), "uid-private"), "private")
	other := withUID(doc("elsewhere-one"), "uid-elsewhere")
	other.Metadata.Scope.Cluster = "c2"
	hs.create(elsewhere, other, "shared")
	hs.create(writer, doc("plain-one"), "shared")

	ask := func(p auth.TokenPayload, uid string) (int, string) {
		rec := hs.do(p, http.MethodGet, "/?uid="+uid, nil)
		return rec.Code, rec.Body.String()
	}
	code, body := ask(reader, "uid-shared")
	var got listBody
	if err := json.Unmarshal([]byte(body), &got); err != nil || code != http.StatusOK || len(got.Items) != 1 || got.Items[0].ID != shared.Dashboard.Metadata.ID {
		t.Fatalf("uid-shared as a reader = %d %s", code, body)
	}
	codeNone, bodyNone := ask(reader, "uid-nobody-has")
	if codeNone != http.StatusOK || strings.Contains(bodyNone, `"id"`) {
		t.Fatalf("an unknown uid = %d %s", codeNone, bodyNone)
	}
	for name, uid := range map[string]string{"another's private dashboard": "uid-private", "a dashboard of an unreadable cluster": "uid-elsewhere"} {
		code, body := ask(reader, uid)
		if code != codeNone || body != bodyNone {
			t.Errorf("%s answers %d %s, not as an unknown uid does (%d %s)", name, code, body, codeNone, bodyNone)
		}
	}
	// its owner finds the private one
	if code, body := ask(writer, "uid-private"); code != http.StatusOK || !strings.Contains(body, "private-one") {
		t.Errorf("the owner's own private dashboard = %d %s", code, body)
	}
	// a uid that could not be one
	if rec := hs.do(reader, http.MethodGet, "/?uid="+strings.Repeat("u", maxUID+1), nil); rec.Code != http.StatusBadRequest {
		t.Errorf("a very long uid = %d", rec.Code)
	}
}

// A source uid longer than the index holds is refused when the dashboard is saved, not stored to fail a later upgrade.
func TestASourceUIDLongerThanTheIndexHoldsIsRefusedOnSave(t *testing.T) {
	hs := newHarness(t)
	long := withUID(doc("long-uid"), strings.Repeat("u", model.MaxSourceUID+1))
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": long, "visibility": "shared"})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "source.uid") {
		t.Fatalf("a 129 character uid = %d %s", rec.Code, rec.Body.String())
	}
	ok := withUID(doc("max-uid"), strings.Repeat("u", model.MaxSourceUID))
	if rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": ok, "visibility": "shared"}); rec.Code != http.StatusCreated {
		t.Fatalf("a 128 character uid = %d %s", rec.Code, rec.Body.String())
	}
}

// A list that names several tags keeps the dashboards that carry all of them (a dashboards link by tags).
func TestTheListKeepsTheDashboardsThatCarryEveryTagAsked(t *testing.T) {
	hs := newHarness(t)
	both := doc("both")
	both.Metadata.Tags = []string{"a", "b"}
	hs.create(writer, both, "shared")
	onlyA := doc("only-a")
	onlyA.Metadata.Tags = []string{"a"}
	hs.create(writer, onlyA, "shared")
	var list listBody
	_ = json.Unmarshal(hs.do(reader, http.MethodGet, "/?tag=a&tag=b", nil).Body.Bytes(), &list)
	if len(list.Items) != 1 || list.Items[0].Name != "both" {
		t.Fatalf("tag=a&tag=b found %+v", list.Items)
	}
}
