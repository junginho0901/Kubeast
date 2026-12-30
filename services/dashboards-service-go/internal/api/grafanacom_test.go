package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/importer/grafanacom"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// the dashboard of these tests is made here, never taken from grafana.com
const smallGrafana = `{"title":"Made for the test","uid":"t1","schemaVersion":39,"panels":[{"id":1,"type":"text","title":"Note","gridPos":{"x":0,"y":0,"w":12,"h":4},"options":{"mode":"markdown","content":"made for the test"}}]}`

type fakeGrafanaCom struct {
	calls []int
	raw   string
	err   error
}

func (f *fakeGrafanaCom) Fetch(_ context.Context, id int) (json.RawMessage, error) {
	f.calls = append(f.calls, id)
	if f.err != nil {
		return nil, f.err
	}
	return json.RawMessage(f.raw), nil
}

func harnessWith(t *testing.T, g GrafanaCom) *harness {
	t.Helper()
	hs := &harness{t: t, store: newMemStore(), rows: &rows{}}
	hs.lib = newMemLibrary(hs.store)
	hs.ann = newMemAnnotations(hs.store)
	a := &API{Store: hs.store, Library: hs.lib, Annotations: hs.ann, Audit: hs.rows, GrafanaCom: g, Keep: store.Retention{Keep: 50}, NewID: func() string {
		hs.ids++
		return fmt.Sprintf("00000000-0000-4000-8000-%012d", hs.ids)
	}}
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	hs.h, hs.api = r, a
	return hs
}

func TestWithTheImportByNumberOffItsRoutesAndFieldDoNotExist(t *testing.T) {
	hs := newHarness(t)
	for _, c := range []struct{ method, path string }{{http.MethodGet, "/import/grafana-com"}, {http.MethodPost, "/import/grafana-com"}} {
		if rec := hs.do(writer, c.method, c.path, map[string]any{"gnet_id": 1860, "cluster": "c1"}); rec.Code != http.StatusNotFound && rec.Code != http.StatusMethodNotAllowed {
			t.Errorf("%s %s = %d, want no such route", c.method, c.path, rec.Code)
		}
	}
	for _, path := range []string{"/import", "/import/preview"} {
		rec := hs.do(writer, http.MethodPost, path, map[string]any{"gnet_id": 1860, "cluster": "c1"})
		if path == "/import" && rec.Code != http.StatusBadRequest {
			t.Errorf("import with gnet_id = %d %s, want 400 as for any unknown field", rec.Code, rec.Body.String())
		}
		if !contains(rec.Body.String(), `unknown field \"gnet_id\"`) {
			t.Errorf("%s answered %s, want an unknown field", path, rec.Body.String())
		}
	}
	if rows := hs.rows.take(); len(rows) != 1 || rows[0].Error != errInvalid {
		t.Errorf("rows = %+v, want the one refused import", rows)
	}
}

func contains(s, sub string) bool { return strings.Contains(s, sub) }

func indexOf(s, sub string) int { return strings.Index(s, sub) }

func TestAnImportByNumberReadsOnceAndStoresWithTheNumberInItsRow(t *testing.T) {
	fake := &fakeGrafanaCom{raw: smallGrafana}
	hs := harnessWith(t, fake)
	rec := hs.do(writer, http.MethodPost, "/import/grafana-com", map[string]any{"gnet_id": 1860, "cluster": "c1", "name": "from-gnet"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import by number = %d %s", rec.Code, rec.Body.String())
	}
	if len(fake.calls) != 1 || fake.calls[0] != 1860 {
		t.Fatalf("grafana.com was read %v, want once for 1860", fake.calls)
	}
	row := one(t, hs.rows.take())
	if row.Action != ActionImport || row.Error != "" || field(t, row.After, "gnet_id") != float64(1860) {
		t.Errorf("row = %+v after %s", row, row.After)
	}
	// the same body at /import (the AI's tool) is the same import
	rec = hs.do(writer, http.MethodPost, "/import", map[string]any{"gnet_id": 1860, "cluster": "c1", "name": "from-gnet-2"})
	if rec.Code != http.StatusCreated || len(fake.calls) != 2 {
		t.Fatalf("import with gnet_id = %d %s, reads %v", rec.Code, rec.Body.String(), fake.calls)
	}
}

func TestAnImportByNumberReadsNothingForWhoMayNotImportOrAsksNothingRight(t *testing.T) {
	fake := &fakeGrafanaCom{raw: smallGrafana}
	hs := harnessWith(t, fake)
	for name, c := range map[string]struct {
		who  string
		body map[string]any
		want int
	}{
		"reader":        {"reader", map[string]any{"gnet_id": 1, "cluster": "c1"}, http.StatusForbidden},
		"nobody":        {"nobody", map[string]any{"gnet_id": 1, "cluster": "c1"}, http.StatusForbidden},
		"other cluster": {"writer", map[string]any{"gnet_id": 1, "cluster": "c9"}, http.StatusForbidden},
		"limited":       {"limited", map[string]any{"gnet_id": 1, "cluster": "c1"}, http.StatusForbidden},
		"no number":     {"writer", map[string]any{"cluster": "c1"}, http.StatusBadRequest},
		"both":          {"writer", map[string]any{"gnet_id": 1, "cluster": "c1", "grafana": json.RawMessage(smallGrafana)}, http.StatusBadRequest},
	} {
		p := writer
		switch c.who {
		case "reader":
			p = reader
		case "nobody":
			p = nobody
		case "limited":
			p = limited
		}
		if rec := hs.do(p, http.MethodPost, "/import/grafana-com", c.body); rec.Code != c.want {
			t.Errorf("%s: %d %s, want %d", name, rec.Code, rec.Body.String(), c.want)
		}
	}
	if len(fake.calls) != 0 {
		t.Fatalf("grafana.com was read %v before the refusals", fake.calls)
	}
}

func TestAReadThatFailsStoresNothingAndIsNamed(t *testing.T) {
	for _, c := range []struct {
		kind grafanacom.Kind
		want int
	}{{grafanacom.KindNotFound, 404}, {grafanacom.KindTooLarge, 413}, {grafanacom.KindRedirect, 502}, {grafanacom.KindBlocked, 502}, {grafanacom.KindFailed, 502}, {grafanacom.KindInvalidID, 400}} {
		fake := &fakeGrafanaCom{err: &grafanacom.Error{Kind: c.kind, Detail: "detail"}}
		hs := harnessWith(t, fake)
		rec := hs.do(writer, http.MethodPost, "/import/grafana-com", map[string]any{"gnet_id": 5, "cluster": "c1"})
		row := one(t, hs.rows.take())
		if rec.Code != c.want || row.Error == "" {
			t.Errorf("%s: %d %s, row error %q, want %d", c.kind, rec.Code, rec.Body.String(), row.Error, c.want)
		}
		if len(hs.store.rows) != 0 {
			t.Errorf("%s stored something", c.kind)
		}
	}
}

func TestThePreviewReadsNothingOutsideAndTheStatusNamesTheHost(t *testing.T) {
	fake := &fakeGrafanaCom{raw: smallGrafana}
	hs := harnessWith(t, fake)
	if rec := hs.do(writer, http.MethodPost, "/import/preview", map[string]any{"gnet_id": 1860, "cluster": "c1"}); rec.Code != http.StatusMethodNotAllowed || len(fake.calls) != 0 {
		t.Errorf("preview = %d %s, reads %v", rec.Code, rec.Body.String(), fake.calls)
	}
	rec := hs.do(writer, http.MethodGet, "/import/grafana-com", nil)
	if rec.Code != http.StatusOK || indexOf(rec.Body.String(), `"host":"grafana.com"`) < 0 {
		t.Errorf("status = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(reader, http.MethodGet, "/import/grafana-com", nil); rec.Code != http.StatusForbidden {
		t.Errorf("status for a reader = %d, want 403", rec.Code)
	}
	// a body of grafana is the import it was
	if rec := hs.do(writer, http.MethodPost, "/import", map[string]any{"grafana": json.RawMessage(smallGrafana), "cluster": "c1"}); rec.Code != http.StatusCreated || len(fake.calls) != 0 {
		t.Errorf("import of a body = %d %s, reads %v", rec.Code, rec.Body.String(), fake.calls)
	}
}
