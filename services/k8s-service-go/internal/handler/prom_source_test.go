package handler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// The pool's metrics reads take ?source= as a metrics store's name: none reads the default, a bad name is a 400, a name
// the cluster has no store of is a 404 with the stores it has, and a good one reaches the read in its context.
func TestPromSourceFromQueryCarriesAStoreNameAndRefusesTheRest(t *testing.T) {
	missing := &k8s.PromSourceMissingError{Source: "gone", Have: []string{"default", "mimir"}}
	problem := func(_ context.Context, name string) error {
		switch name {
		case "gone":
			return missing
		case "broken":
			return errors.New("registry down")
		}
		return nil
	}
	var seen string
	reached := false
	h := promSourceFromQuery(problem, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen, reached = k8s.PromSourceName(r.Context()), true
		w.WriteHeader(http.StatusNoContent)
	}))
	for _, c := range []struct {
		query   string
		code    int
		want    string
		reached bool
	}{
		{"", http.StatusNoContent, "", true},
		{"?cluster=c", http.StatusNoContent, "", true},
		{"?source=mimir", http.StatusNoContent, "mimir", true},
		{"?source=install", http.StatusNoContent, "install", true},
		{"?source=Bad_Name", http.StatusBadRequest, "", false},
		{"?source=a--b", http.StatusBadRequest, "", false},
		{"?source=gone", http.StatusNotFound, "", false},
		{"?source=broken", http.StatusInternalServerError, "", false},
	} {
		seen, reached = "", false
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/prometheus/query"+c.query, nil))
		if rec.Code != c.code || seen != c.want || reached != c.reached {
			t.Errorf("%q: code %d source %q reached %v, want %d %q %v", c.query, rec.Code, seen, reached, c.code, c.want, c.reached)
		}
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/prometheus/query?source=gone", nil))
	if body := rec.Body.String(); !strings.Contains(body, "default, mimir") {
		t.Errorf("the 404 does not list the stores: %s", body)
	}
}

// Only the query pool names a metrics store: k8s.WithPromSource is called where PromSourceFromQuery sets it and nowhere
// else, and that middleware is on the pool's routes (routes/query.go) and no other routes, so the console's graphs, the
// AI's cause search and the console chat read the cluster's default store whatever ?source= says.
func TestOnlyTheQueryPoolNamesAMetricsStore(t *testing.T) {
	// engine_read.go names the store a rule names: the engine's reads, and a rule's save and preview, whose request names
	// it in its body, never by ?source=.
	allowed := map[string]bool{"handler/prom_source.go": true, "k8s/prometheus_source.go": true, "k8s/engine_read.go": true}
	routeAllowed := map[string]bool{"routes/query.go": true, "handler/prom_source.go": true, "k8s/prometheus_source.go": true}
	err := filepath.WalkDir("..", func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		rel, _ := filepath.Rel("..", path)
		rel = filepath.ToSlash(rel)
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if strings.Contains(string(b), "WithPromSource(") && !allowed[rel] {
			t.Errorf("%s calls WithPromSource: only the query pool's middleware names a metrics store", rel)
		}
		if strings.Contains(string(b), "PromSourceFromQuery") && !routeAllowed[rel] {
			t.Errorf("%s uses PromSourceFromQuery: only the query pool's routes take ?source= for metrics", rel)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// With the dashboards module off, the features answer lists no metrics stores (the bytes it was).
func TestFeaturesListNoMetricsStoresWithTheModuleOff(t *testing.T) {
	h := &Handler{}
	if got := h.promStoresFeature(context.Background()); got != nil {
		t.Errorf("stores with the module off: %v", got)
	}
}

// With the query pool off a read that names a store (?source=) reaches the console's metrics routes: it is a 400, and
// no read goes to the default store under the name the person chose. A read with no source is as it was.
func TestTheConsolesMetricsReadsRefuseAStoreChoice(t *testing.T) {
	reached := 0
	h := RefuseStoreChoice(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached++
		w.WriteHeader(http.StatusNoContent)
	}))
	for _, c := range []struct {
		query   string
		code    int
		reached int
	}{
		{"", http.StatusNoContent, 1},
		{"?cluster=c", http.StatusNoContent, 1},
		{"?source=mimir", http.StatusBadRequest, 0},
	} {
		reached = 0
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/prometheus/query"+c.query, nil))
		if rec.Code != c.code || reached != c.reached {
			t.Errorf("%q: code %d reached %d, want %d and %d", c.query, rec.Code, reached, c.code, c.reached)
		}
		if c.code == http.StatusBadRequest && !strings.Contains(rec.Body.String(), "queryPool") {
			t.Errorf("the 400 does not say what to turn on: %s", rec.Body.String())
		}
	}
}
