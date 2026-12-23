package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

func (hs *harness) addNote(p auditPerson, id string, body map[string]any) (annotationEnvelope, *httptest.ResponseRecorder) {
	hs.t.Helper()
	rec := hs.do(p, http.MethodPost, "/"+id+"/annotations", body)
	var n annotationEnvelope
	if rec.Code == http.StatusCreated {
		if err := json.Unmarshal(rec.Body.Bytes(), &n); err != nil {
			hs.t.Fatal(err)
		}
	}
	return n, rec
}

type noteList struct {
	Annotations []annotationEnvelope `json:"annotations"`
	More        bool                 `json:"more"`
}

func (hs *harness) notes(p auditPerson, id, query string) (noteList, int) {
	hs.t.Helper()
	rec := hs.do(p, http.MethodGet, "/"+id+"/annotations"+query, nil)
	var l noteList
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &l); err != nil {
			hs.t.Fatal(err)
		}
	}
	return l, rec.Code
}

func TestAnAnnotationIsAddedReadAndRemovedWithItsRows(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	n, rec := hs.addNote(writer, id, map[string]any{"time": "2026-12-01T10:00:00+09:00", "text": "  deploy of web  ", "tags": []string{"deploy", " ops "}, "panel": "req-rate"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("add = %d %s", rec.Code, rec.Body.String())
	}
	if n.Text != "deploy of web" || n.Author != writer.UserID || n.Panel != "req-rate" || n.Time.UTC().Hour() != 1 || len(n.Tags) != 2 || n.Tags[1] != "ops" || n.TimeEnd != nil {
		t.Fatalf("added = %+v", n)
	}
	row := one(t, hs.rows.take())
	if row.Action != ActionAnnotationCreate || row.Result != audit.ResultSuccess || row.Service != audit.ServiceDashboards ||
		row.TargetType != "dashboard" || row.TargetID != id || row.Cluster != "c1" || row.ActorUserID != writer.UserID {
		t.Fatalf("add row = %+v", row)
	}
	if field(t, row.After, "annotation_id") != n.ID || field(t, row.After, "text_chars") != float64(13) || field(t, row.After, "tags") != float64(2) {
		t.Fatalf("add row after = %s", row.After)
	}
	if strings.Contains(string(row.After), "deploy of web") || strings.Contains(string(row.After), "ops") {
		t.Fatalf("the row holds the note's text: %s", row.After)
	}

	// another reader of the dashboard sees it
	l, code := hs.notes(reader, id, "")
	if code != http.StatusOK || len(l.Annotations) != 1 || l.Annotations[0].ID != n.ID || l.More {
		t.Fatalf("read = %d %+v", code, l)
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("a read left rows: %+v", got)
	}

	// a second writer of the shared dashboard removes it
	if rec := hs.do(otherWriter, http.MethodDelete, "/"+id+"/annotations/"+n.ID, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	row = one(t, hs.rows.take())
	if row.Action != ActionAnnotationDelete || row.Result != audit.ResultSuccess || row.TargetID != id || row.ActorUserID != otherWriter.UserID ||
		field(t, row.Before, "annotation_id") != n.ID || field(t, row.Before, "author") != writer.UserID || strings.Contains(string(row.Before), "deploy of web") {
		t.Fatalf("delete row = %+v before %s", row, row.Before)
	}
	if l, _ := hs.notes(reader, id, ""); len(l.Annotations) != 0 {
		t.Fatalf("after the delete = %+v", l)
	}
	if rec := hs.do(writer, http.MethodDelete, "/"+id+"/annotations/"+n.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("second delete = %d", rec.Code)
	}
	if row = one(t, hs.rows.take()); row.Result != audit.ResultFailure || row.Error != errNotFound {
		t.Fatalf("second delete row = %+v", row)
	}
}

func TestAnAnnotationWriteAsksTheWritePermissionAndReadsAskTheReadPermission(t *testing.T) {
	hs := newHarness(t)
	shared := hs.create(writer, doc("shared"), "shared").Dashboard.Metadata.ID
	private := hs.create(writer, doc("private"), "private").Dashboard.Metadata.ID
	body := map[string]any{"time": "2026-12-01T10:00:00Z", "text": "n"}
	made, _ := hs.addNote(writer, shared, body)
	hs.rows.take()

	for _, c := range []struct {
		name   string
		p      auditPerson
		id     string
		status int
		code   string
	}{
		{"a reader may not add", reader, shared, http.StatusForbidden, errPermission},
		{"a person with no read gets not found", nobody, shared, http.StatusNotFound, errNotFound},
		{"a grant limited to namespaces changes none", limited, shared, http.StatusForbidden, errNamespaceLimited},
		{"a writer of another cluster gets not found", elsewhere, shared, http.StatusNotFound, errNotFound},
		{"another's private dashboard is not there", otherWriter, private, http.StatusNotFound, errNotFound},
	} {
		rec := hs.do(c.p, http.MethodPost, "/"+c.id+"/annotations", body)
		if rec.Code != c.status {
			t.Errorf("%s: add = %d %s", c.name, rec.Code, rec.Body.String())
		}
		if row := one(t, hs.rows.take()); row.Action != ActionAnnotationCreate || row.Result != audit.ResultFailure || row.Error != c.code {
			t.Errorf("%s: row = %+v", c.name, row)
		}
		rec = hs.do(c.p, http.MethodDelete, "/"+c.id+"/annotations/"+made.ID, nil)
		if rec.Code != c.status {
			t.Errorf("%s: delete = %d %s", c.name, rec.Code, rec.Body.String())
		}
		if row := one(t, hs.rows.take()); row.Action != ActionAnnotationDelete || row.Result != audit.ResultFailure || row.Error != c.code {
			t.Errorf("%s: delete row = %+v", c.name, row)
		}
	}
	if l, _ := hs.notes(writer, shared, ""); len(l.Annotations) != 1 {
		t.Fatalf("the refused writes changed the notes: %+v", l)
	}

	for _, c := range []struct {
		name   string
		p      auditPerson
		id     string
		status int
	}{
		{"a reader reads", reader, shared, http.StatusOK},
		{"a grant limited to namespaces reads", limited, shared, http.StatusOK},
		{"no read permission", nobody, shared, http.StatusNotFound},
		{"another cluster", elsewhere, shared, http.StatusNotFound},
		{"another's private dashboard", otherWriter, private, http.StatusNotFound},
		{"no dashboard", reader, "00000000-0000-4000-8000-0000000000ee", http.StatusNotFound},
		{"not an id", reader, "nope", http.StatusBadRequest},
	} {
		if _, code := hs.notes(c.p, c.id, ""); code != c.status {
			t.Errorf("%s: read = %d, want %d", c.name, code, c.status)
		}
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("reads left rows: %+v", got)
	}
}

func TestAnAnnotationThatIsNotValidIsRefusedWithItsProblems(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	ok := func() map[string]any { return map[string]any{"time": "2026-12-01T10:00:00Z", "text": "n"} }
	with := func(k string, v any) map[string]any { b := ok(); b[k] = v; return b }
	for name, c := range map[string]struct {
		body map[string]any
		path string
	}{
		"no text":            {with("text", "   "), "text"},
		"501 characters":     {with("text", strings.Repeat("가", 501)), "text"},
		"a NUL":              {with("text", "a\x00b"), "text"},
		"no time":            {map[string]any{"text": "n"}, "time"},
		"before 2000":        {with("time", "1999-12-31T23:59:59Z"), "time"},
		"after 2099":         {with("time", "2100-01-01T00:00:00Z"), "time"},
		"end before start":   {with("time_end", "2026-12-01T09:00:00Z"), "time_end"},
		"a range of a year+": {with("time_end", "2028-01-01T00:00:00Z"), "time_end"},
		"six tags":           {with("tags", []string{"a", "b", "c", "d", "e", "f"}), "tags"},
		"an empty tag":       {with("tags", []string{" "}), "tags[0]"},
		"a 31 character tag": {with("tags", []string{strings.Repeat("t", 31)}), "tags[0]"},
		"another's panel":    {with("panel", "no-such-panel"), "panel"},
	} {
		rec := hs.do(writer, http.MethodPost, "/"+id+"/annotations", c.body)
		var answer struct {
			Problems []struct{ Path string } `json:"problems"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &answer)
		if rec.Code != http.StatusBadRequest || len(answer.Problems) == 0 || answer.Problems[0].Path != c.path {
			t.Errorf("%s = %d %s", name, rec.Code, rec.Body.String())
		}
		if row := one(t, hs.rows.take()); row.Result != audit.ResultFailure || row.Error != errInvalid {
			t.Errorf("%s: row = %+v", name, row)
		}
	}
	// the limits themselves are allowed
	edge := map[string]any{"time": "2026-12-01T10:00:00Z", "time_end": "2027-12-02T10:00:00Z", "text": strings.Repeat("가", 500),
		"tags": []string{"a", "b", "c", "d", strings.Repeat("t", 30)}, "panel": "req-rate"}
	if _, rec := hs.addNote(writer, id, edge); rec.Code != http.StatusCreated {
		t.Fatalf("a note at the limits = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodPost, "/"+id+"/annotations", `{"time":"2026-12-01T10:00:00Z","text":"n","time_end":"yesterday"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("a time that is not RFC 3339 = %d", rec.Code)
	}
}

func TestADashboardHoldsAtMostItsLimitOfAnnotations(t *testing.T) {
	hs := newHarness(t)
	hs.ann.cap = 2
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	other := hs.create(writer, doc("other"), "shared").Dashboard.Metadata.ID
	body := map[string]any{"time": "2026-12-01T10:00:00Z", "text": "n"}
	var first annotationEnvelope
	for i := 0; i < 2; i++ {
		n, rec := hs.addNote(writer, id, body)
		if rec.Code != http.StatusCreated {
			t.Fatalf("add %d = %d", i, rec.Code)
		}
		if i == 0 {
			first = n
		}
	}
	hs.rows.take()
	if _, rec := hs.addNote(writer, id, body); rec.Code != http.StatusConflict {
		t.Fatalf("add past the limit = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Result != audit.ResultFailure || row.Error != errAnnotationLimit {
		t.Fatalf("limit row = %+v", row)
	}
	if _, rec := hs.addNote(writer, other, body); rec.Code != http.StatusCreated {
		t.Fatalf("another dashboard's add = %d", rec.Code)
	}
	if rec := hs.do(writer, http.MethodDelete, "/"+id+"/annotations/"+first.ID, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d", rec.Code)
	}
	if _, rec := hs.addNote(writer, id, body); rec.Code != http.StatusCreated {
		t.Fatalf("add after a delete = %d", rec.Code)
	}
	if store.MaxAnnotationsPerDashboard != 1000 || store.MaxAnnotationText != 500 || store.MaxAnnotationTags != 5 || store.MaxAnnotationTag != 30 {
		t.Fatal("the limits the docs name changed")
	}
}

func TestAnnotationsAreReadByRangeAndLimit(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	for _, at := range []string{"2026-12-01T10:00:00Z", "2026-12-01T12:00:00Z", "2026-12-01T14:00:00Z"} {
		if _, rec := hs.addNote(writer, id, map[string]any{"time": at, "text": at}); rec.Code != http.StatusCreated {
			t.Fatalf("add = %d", rec.Code)
		}
	}
	l, _ := hs.notes(reader, id, "")
	if len(l.Annotations) != 3 || l.Annotations[0].Text != "2026-12-01T10:00:00Z" {
		t.Fatalf("all = %+v", l)
	}
	l, _ = hs.notes(reader, id, "?from=2026-12-01T11:00:00Z&to=2026-12-01T13:00:00Z")
	if len(l.Annotations) != 1 || l.Annotations[0].Text != "2026-12-01T12:00:00Z" {
		t.Fatalf("range = %+v", l)
	}
	if l, _ = hs.notes(reader, id, "?limit=2"); len(l.Annotations) != 2 || !l.More {
		t.Fatalf("limit = %+v", l)
	}
	for _, q := range []string{"?from=yesterday", "?to=2026-12-01", "?limit=0", "?limit=x", "?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z"} {
		if _, code := hs.notes(reader, id, q); code != http.StatusBadRequest {
			t.Errorf("%s = %d, want 400", q, code)
		}
	}
}

func TestADeletedDashboardHasNoAnnotationsToRead(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	if _, rec := hs.addNote(writer, id, map[string]any{"time": "2026-12-01T10:00:00Z", "text": "n"}); rec.Code != http.StatusCreated {
		t.Fatal(rec.Code)
	}
	if rec := hs.do(writer, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusNoContent {
		t.Fatal(rec.Code)
	}
	hs.rows.take()
	if _, code := hs.notes(writer, id, ""); code != http.StatusNotFound {
		t.Fatalf("read after the delete = %d", code)
	}
	if _, rec := hs.addNote(writer, id, map[string]any{"time": "2026-12-01T10:00:00Z", "text": "n"}); rec.Code != http.StatusNotFound {
		t.Fatalf("add after the delete = %d", rec.Code)
	}
}

func TestWithoutAnAnnotationStoreTheRoutesAreNotThere(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	a := &API{Store: hs.store, Audit: hs.rows, NewID: func() string { return "x" }}
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	hs.h = r
	if _, code := hs.notes(writer, id, ""); code != http.StatusNotFound {
		t.Fatalf("read = %d", code)
	}
	if _, rec := hs.addNote(writer, id, map[string]any{"time": "2026-12-01T10:00:00Z", "text": "n"}); rec.Code != http.StatusNotFound {
		t.Fatalf("add = %d", rec.Code)
	}
	if rec := hs.do(writer, http.MethodDelete, "/"+id+"/annotations/00000000-0000-4000-8000-0000000000aa", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("delete = %d", rec.Code)
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("rows for routes that are not there: %+v", got)
	}
}

func TestAnAnnotationDeleteTakesNoBodyAndAnIDOfTheShape(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	n, _ := hs.addNote(writer, id, map[string]any{"time": "2026-12-01T10:00:00Z", "text": "n"})
	hs.rows.take()
	if rec := hs.do(writer, http.MethodDelete, "/"+id+"/annotations/not-an-id", nil); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad id = %d", rec.Code)
	}
	if row := one(t, hs.rows.take()); row.Result != audit.ResultFailure || row.Error != errInvalid {
		t.Fatalf("bad id row = %+v", row)
	}
	if rec := hs.do(writer, http.MethodDelete, "/"+id+"/annotations/"+n.ID, `{"x":1}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("a body = %d", rec.Code)
	}
	hs.rows.take()
	if l, _ := hs.notes(writer, id, ""); len(l.Annotations) != 1 {
		t.Fatalf("the refused deletes removed it: %+v", l)
	}
}
