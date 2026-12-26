package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The same search lists the library variables the person may read, and names none where there is none to list: the
// answer is then, byte for byte, the one of a server that keeps no library variables.
func TestTheDashboardSearchFindsTheLibraryVariablesThePersonReads(t *testing.T) {
	hs := newHarness(t)
	kept := hs.api.LibraryVariables
	hs.api.LibraryVariables = nil
	_, before := hs.search(writer, "q=web&library=true")
	hs.api.LibraryVariables = kept
	if strings.Contains(before, "library_variables") {
		t.Fatalf("a server without library variables names them: %s", before)
	}
	if _, none := hs.search(writer, "q=web&library=true"); none != before {
		t.Fatalf("with no library variable the answer changed: %s, was %s", none, before)
	}

	mine := hs.createVariable(otherWriter, "web_private", "c1", "private")
	// another's private one alone: nothing to list, and no key that says there is one
	if _, none := hs.search(writer, "q=web&library=true"); none != before {
		t.Fatalf("another's private variable changed the answer: %s, was %s", none, before)
	}
	shared := hs.createVariable(writer, "web_pod", "c1", "shared")
	hs.createVariable(writer, "db", "c1", "shared")

	_, body := hs.search(writer, "q=web&library=true")
	if !strings.Contains(body, shared.ID) || strings.Contains(body, mine.ID) || strings.Contains(body, `"expr"`) ||
		strings.Count(body, `"kind":"query"`) != 1 {
		t.Fatalf("the writer's find = %s", body)
	}
	if _, plain := hs.search(writer, "q=web"); strings.Contains(plain, "library_variables") {
		t.Fatalf("the search without library names library variables: %s", plain)
	}
	if _, tagged := hs.search(writer, "library=true&tag=a"); strings.Contains(tagged, "library_variables") {
		t.Fatalf("a search by tag names library variables: %s", tagged)
	}
	otherCluster := auditPerson{UserID: "u-c2", Perms: auth.PermissionMatrix{"c2": {"resource.*.read"}}}
	limited := auditPerson{UserID: "u-limited", Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}}, Namespaces: map[string][]string{"c1": {}}}
	for _, p := range []auditPerson{otherCluster, limited} {
		if _, got := hs.search(p, "q=web&library=true"); strings.Contains(got, "library_variables") {
			t.Fatalf("%s reads none of them: %s", p.UserID, got)
		}
	}
}

type searchAnswer struct {
	Items         []json.RawMessage `json:"items"`
	LibraryPanels []librarySummary  `json:"library_panels"`
}

func (hs *harness) search(p auditPerson, query string) (searchAnswer, string) {
	hs.t.Helper()
	rec := hs.do(p, http.MethodGet, "/?"+query, nil)
	if rec.Code != http.StatusOK {
		hs.t.Fatalf("search %q = %d %s", query, rec.Code, rec.Body.String())
	}
	var got searchAnswer
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		hs.t.Fatal(err)
	}
	return got, rec.Body.String()
}

// mayReadLibrary is the rule itself the store's filter repeats: the list and the search both end in it, so what the search
// shows is held to it here, one case for each way a library panel is not the caller's to see.
func TestAPersonSeesALibraryPanelOnlyWhenItIsSharedOrTheirsAndTheirGrantReadsItsCluster(t *testing.T) {
	limited := auditPerson{UserID: "u-limited", Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}}, Namespaces: map[string][]string{"c1": {}}}
	otherCluster := auditPerson{UserID: "u-c2", Perms: auth.PermissionMatrix{"c2": {"resource.*.read"}}}
	cases := []struct {
		name       string
		p          auditPerson
		visibility string
		owner      string
		cluster    string
		want       bool
	}{
		{"a shared panel of a cluster the person reads", writer, store.Shared, "u-other", "c1", true},
		{"the person's own private panel", writer, "private", writer.UserID, "c1", true},
		{"another's private panel", writer, "private", "u-other", "c1", false},
		{"a shared panel of a cluster the person has no read on", otherCluster, store.Shared, "u-other", "c1", false},
		{"a shared panel where the grant is limited to no namespace", limited, store.Shared, "u-other", "c1", false},
		{"the person's own panel where the grant is limited to no namespace", limited, "private", limited.UserID, "c1", false},
		{"a person with no permission at all", nobody, store.Shared, "u-other", "c1", false},
	}
	for _, c := range cases {
		if got := mayReadLibrary(c.p, c.visibility, c.owner, c.cluster); got != c.want {
			t.Errorf("%s: mayReadLibrary = %v, want %v", c.name, got, c.want)
		}
	}
}

// The dashboard search lists the library panels whose name holds the text only when it is asked to (?library=true), as
// the people who may read them: shared ones and the caller's own. The answer without it is the one it always was.
func TestTheDashboardSearchFindsLibraryPanelsOnlyWhenAsked(t *testing.T) {
	hs := newHarness(t)
	shared := hs.createLibrary(writer, "web latency", "shared", libPanel("up"))
	mine := hs.createLibrary(otherWriter, "web private of another", "private", libPanel("up"))
	hs.createLibrary(writer, "db size", "shared", libPanel("up"))

	_, plain := hs.search(writer, "q=web")
	if strings.Contains(plain, "library_panels") {
		t.Fatalf("the search without library names library panels: %s", plain)
	}
	got, body := hs.search(writer, "q=web&library=true")
	if len(got.LibraryPanels) != 1 || got.LibraryPanels[0].ID != shared.ID {
		t.Fatalf("library panels found = %+v", got.LibraryPanels)
	}
	if strings.Contains(body, mine.ID) || strings.Contains(body, `"expr"`) {
		t.Fatalf("the answer holds another's private panel or a query: %s", body)
	}
	if one, _ := hs.search(writer, "q=web&library=1"); len(one.LibraryPanels) != 1 {
		t.Fatalf("library=1 asks as library=true does: %+v", one.LibraryPanels)
	}
	// the other writer's own private one is theirs to find
	own, _ := hs.search(otherWriter, "q=web&library=true")
	ids := map[string]bool{}
	for _, l := range own.LibraryPanels {
		ids[l.ID] = true
	}
	if len(own.LibraryPanels) != 2 || !ids[shared.ID] || !ids[mine.ID] {
		t.Fatalf("the owner's find = %+v", own.LibraryPanels)
	}
	// by tag, folder or metric the search is for dashboards: none, and an empty list rather than none at all
	for _, q := range []string{"tag=a", "folder=f", "metric=up"} {
		_, raw := hs.search(writer, "library=true&"+q)
		var none searchAnswer
		if json.Unmarshal([]byte(raw), &none) != nil || none.LibraryPanels == nil || len(none.LibraryPanels) != 0 {
			t.Fatalf("%s = %s", q, raw)
		}
	}
	if rec := hs.do(nobody, http.MethodGet, "/?library=true", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("nobody's search = %d", rec.Code)
	}
}
