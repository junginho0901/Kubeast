package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// marksHarness is newHarness with the personal marks served.
func marksHarness(t *testing.T) (*harness, *memMarks) {
	t.Helper()
	hs := newHarness(t)
	marks := newMemMarks(hs.store)
	hs.api.Marks = marks
	return hs, marks
}

type recentAnswer struct {
	Items []struct {
		ID       string `json:"id"`
		ViewedAt string `json:"viewed_at"`
	} `json:"items"`
}

func (hs *harness) recent(p auth.TokenPayload) (recentAnswer, int) {
	hs.t.Helper()
	rec := hs.do(p, http.MethodGet, "/recent", nil)
	var a recentAnswer
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &a); err != nil {
			hs.t.Fatal(err)
		}
	}
	return a, rec.Code
}

func TestAStarIsThePersonsOwnAndAsksOnlyAReadOfTheDashboard(t *testing.T) {
	hs, marks := marksHarness(t)
	shared := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	private := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID

	if rec := hs.do(reader, http.MethodPut, "/"+shared+"/star", nil); rec.Code != http.StatusNoContent {
		t.Fatalf("star by a reader = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(reader, http.MethodPut, "/"+shared+"/star", nil); rec.Code != http.StatusNoContent {
		t.Fatalf("star again = %d", rec.Code)
	}
	// another person's private dashboard, one on a cluster the person cannot read, an id that is none, a bad id
	for name, c := range map[string]struct {
		p  auth.TokenPayload
		id string
		to int
	}{"another's private": {reader, private, http.StatusNotFound}, "no read on its cluster": {elsewhere, shared, http.StatusNotFound},
		"none": {reader, "00000000-0000-4000-8000-999999999999", http.StatusNotFound}, "bad id": {reader, "x", http.StatusBadRequest}} {
		if rec := hs.do(c.p, http.MethodPut, "/"+c.id+"/star", nil); rec.Code != c.to {
			t.Errorf("%s: star = %d, want %d", name, rec.Code, c.to)
		}
	}
	if len(marks.stars[reader.UserID]) != 1 || len(marks.stars[writer.UserID]) != 0 || len(marks.stars[elsewhere.UserID]) != 0 {
		t.Fatalf("stars = %v", marks.stars)
	}
	// a star is taken off without a read: the dashboard may have gone away from the person since
	if rec := hs.do(reader, http.MethodDelete, "/"+shared+"/star", nil); rec.Code != http.StatusNoContent || len(marks.stars[reader.UserID]) != 0 {
		t.Fatalf("unstar = %d %v", rec.Code, marks.stars)
	}
	if rec := hs.do(reader, http.MethodDelete, "/"+shared+"/star", nil); rec.Code != http.StatusNoContent {
		t.Fatalf("unstar again = %d", rec.Code)
	}
	if rows := hs.rows.take(); len(rows) != 0 {
		t.Fatalf("a star left audit rows: %+v", rows)
	}
}

func TestStarsHaveALimitPerPerson(t *testing.T) {
	hs, marks := marksHarness(t)
	marks.cap = 2
	var ids []string
	for _, n := range []string{"a", "b", "c"} {
		ids = append(ids, hs.create(writer, doc(n), "shared").Dashboard.Metadata.ID)
	}
	for i, want := range []int{http.StatusNoContent, http.StatusNoContent, http.StatusConflict} {
		if rec := hs.do(reader, http.MethodPut, "/"+ids[i]+"/star", nil); rec.Code != want {
			t.Fatalf("star %d = %d, want %d", i, rec.Code, want)
		}
	}
	// the one already starred is no new star, and another person has a limit of their own
	if rec := hs.do(reader, http.MethodPut, "/"+ids[0]+"/star", nil); rec.Code != http.StatusNoContent {
		t.Fatalf("again at the limit = %d", rec.Code)
	}
	if rec := hs.do(writer, http.MethodPut, "/"+ids[2]+"/star", nil); rec.Code != http.StatusNoContent {
		t.Fatalf("another person's star = %d", rec.Code)
	}
}

func TestAReadThatIsNotTheScreenOpeningItIsNotARecentView(t *testing.T) {
	hs, _ := marksHarness(t)
	id := hs.create(writer, doc("one"), "shared").Dashboard.Metadata.ID
	// the AI's dashboards_get and an MCP read are a plain GET /{id}
	for _, path := range []string{"/" + id, "/" + id + "?opened=0", "/" + id + "?part=spec"} {
		if rec := hs.do(writer, http.MethodGet, path, nil); rec.Code != http.StatusOK {
			t.Fatalf("get %s = %d", path, rec.Code)
		}
	}
	if got, code := hs.recent(writer); code != http.StatusOK || len(got.Items) != 0 {
		t.Fatalf("a read that is not an open was noted: %d %+v", code, got)
	}
	if rec := hs.do(writer, http.MethodGet, "/"+id+"?opened=1", nil); rec.Code != http.StatusOK {
		t.Fatalf("open = %d", rec.Code)
	}
	if got, _ := hs.recent(writer); len(got.Items) != 1 {
		t.Fatalf("the screen's open was not noted: %+v", got)
	}
}

func TestOpeningADashboardIsNotedForThePersonAlone(t *testing.T) {
	hs, marks := marksHarness(t)
	one := hs.create(writer, doc("one"), "shared").Dashboard.Metadata.ID
	two := hs.create(writer, doc("two"), "shared").Dashboard.Metadata.ID
	private := hs.create(writer, doc("hidden"), "private").Dashboard.Metadata.ID
	for _, id := range []string{one, two, one, private} {
		if rec := hs.do(writer, http.MethodGet, "/"+id+"?opened=1", nil); rec.Code != http.StatusOK {
			t.Fatalf("get = %d", rec.Code)
		}
	}
	// a refused read notes nothing
	if rec := hs.do(reader, http.MethodGet, "/"+private, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("reader of a private one = %d", rec.Code)
	}
	if rec := hs.do(reader, http.MethodGet, "/"+two+"?opened=1", nil); rec.Code != http.StatusOK {
		t.Fatalf("reader get = %d", rec.Code)
	}
	mine, code := hs.recent(writer)
	if code != http.StatusOK || len(mine.Items) != 3 || mine.Items[0].ID != private || mine.Items[1].ID != one || mine.Items[2].ID != two {
		t.Fatalf("writer's recent = %d %+v", code, mine)
	}
	theirs, _ := hs.recent(reader)
	if len(theirs.Items) != 1 || theirs.Items[0].ID != two {
		t.Fatalf("reader's recent = %+v", theirs)
	}
	// a dashboard the person can no longer read is not answered: the writer's private one, as seen by a writer that is another person
	other, _ := hs.recent(otherWriter)
	if len(other.Items) != 0 {
		t.Fatalf("another person's recent = %+v", other)
	}
	// a row of a dashboard the person cannot read now (it went private, or its cluster went) is left out of the answer
	marks.recent[reader.UserID][private] = marks.clock.Add(time.Hour)
	if got, _ := hs.recent(reader); len(got.Items) != 1 || got.Items[0].ID != two {
		t.Fatalf("reader's recent with another's private one = %+v", got)
	}
	if _, code := hs.recent(nobody); code != http.StatusForbidden {
		t.Fatalf("recent without a read grant = %d", code)
	}
	if rec := hs.do(writer, http.MethodDelete, "/"+one, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	if after, _ := hs.recent(writer); len(after.Items) != 2 {
		t.Fatalf("recent after a delete = %+v", after)
	}
}

func TestWithoutTheMarksStoreTheRoutesAreNotServedAndTheListIgnoresTheirFlags(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	for _, c := range []struct{ method, path string }{{http.MethodPut, "/" + id + "/star"}, {http.MethodDelete, "/" + id + "/star"}, {http.MethodGet, "/recent"}} {
		if rec := hs.do(reader, c.method, c.path, nil); rec.Code != http.StatusNotFound {
			t.Errorf("%s %s = %d", c.method, c.path, rec.Code)
		}
	}
	rec := hs.do(reader, http.MethodGet, "/?starred=1&stars_first=1", nil)
	var got struct{ Items []summary }
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != http.StatusOK || len(got.Items) != 1 {
		t.Fatalf("list = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(reader, http.MethodGet, "/", nil); rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), `"starred"`) {
		t.Fatalf("a plain list holds starred: %s", rec.Body.String())
	}
}

func TestTheListNarrowsByAuthor(t *testing.T) {
	hs, _ := marksHarness(t)
	hs.create(writer, doc("a"), "shared")
	hs.create(otherWriter, doc("b"), "shared")
	list := func(q string) []summary {
		rec := hs.do(reader, http.MethodGet, "/"+q, nil)
		var got struct{ Items []summary }
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != http.StatusOK {
			t.Fatalf("list %s = %d %s", q, rec.Code, rec.Body.String())
		}
		return got.Items
	}
	if all := list(""); len(all) != 2 {
		t.Fatalf("all = %+v", all)
	}
	if got := list("?author=" + otherWriter.UserID); len(got) != 1 || got[0].Owner != otherWriter.UserID {
		t.Fatalf("by author = %+v", got)
	}
	if got := list("?author=nobody-wrote-it"); len(got) != 0 {
		t.Fatalf("by an author with none = %+v", got)
	}
	long := make([]byte, 300)
	for i := range long {
		long[i] = 'a'
	}
	if rec := hs.do(reader, http.MethodGet, "/?author="+string(long), nil); rec.Code != http.StatusBadRequest {
		t.Fatalf("a long author = %d", rec.Code)
	}
}
