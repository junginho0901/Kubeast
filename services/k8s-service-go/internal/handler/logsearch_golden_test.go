package handler

import (
	"context"
	"encoding/json"
	"flag"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
)

// What the cluster features, the log search status and the narrowing's log checks give and send on Loki, recorded before
// the VictoriaLogs store was added. They must not change: a deployment on Loki gets these bytes.
var updateLogSearchGolden = flag.Bool("update", false, "rewrite testdata/logsearch-golden")

var serverAddress = regexp.MustCompile(`127\.0\.0\.1:[0-9]+`)

func checkLogSearchGolden(t *testing.T, name string, v interface{}) {
	t.Helper()
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	b = append(serverAddress.ReplaceAll(b, []byte("<server>")), '\n')
	path := filepath.Join("testdata", "logsearch-golden", name+".json")
	if *updateLogSearchGolden {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, b, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%v (run with -update to write it)", err)
	}
	if string(want) != string(b) {
		t.Errorf("%s differs from its golden:\n got: %s\nwant: %s", name, b, want)
	}
}

func TestFeaturesGolden(t *testing.T) {
	checkLogSearchGolden(t, "features-off", (&Handler{}).logSearchFeature(context.Background()))
	f := newLogSearchFixture(t, lokiAnswers())
	checkLogSearchGolden(t, "features-on", f.h.logSearchFeature(context.Background()))
}

func TestLogSearchStatusGolden(t *testing.T) {
	w := httptest.NewRecorder()
	(&Handler{}).LogSearchStatus(w, logSearchRequestAs("/api/v1/logsearch/status", "self", "", podReader))
	var off interface{}
	_ = json.Unmarshal(w.Body.Bytes(), &off)
	checkLogSearchGolden(t, "status-off", off)

	f := newLogSearchFixture(t, lokiAnswers())
	w = httptest.NewRecorder()
	f.h.LogSearchStatus(w, logSearchRequestAs("/api/v1/logsearch/status", "self", "", podReader))
	var on interface{}
	_ = json.Unmarshal(w.Body.Bytes(), &on)
	checkLogSearchGolden(t, "status-on", map[string]interface{}{"code": w.Code, "body": on})

	w = httptest.NewRecorder()
	f.h.LogSearchStatus(w, logSearchRequestAs("/api/v1/logsearch/status", "nobody", "", podReader))
	var none interface{}
	_ = json.Unmarshal(w.Body.Bytes(), &none)
	checkLogSearchGolden(t, "status-no-store", map[string]interface{}{"code": w.Code, "body": none})
}

type recordedRequest struct {
	Method        string     `json:"method"`
	Path          string     `json:"path"`
	Query         [][]string `json:"query"`
	XScopeOrgID   string     `json:"xScopeOrgID"`
	Authorization string     `json:"authorization"`
}

func recordedRequests(reqs []*http.Request) []recordedRequest {
	out := []recordedRequest{}
	for _, r := range reqs {
		q := r.URL.Query()
		keys := make([]string, 0, len(q))
		for k := range q {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		rr := recordedRequest{Method: r.Method, Path: r.URL.Path, Query: [][]string{}, XScopeOrgID: r.Header.Get("X-Scope-OrgID"), Authorization: r.Header.Get("Authorization")}
		for _, k := range keys {
			for _, v := range q[k] {
				rr.Query = append(rr.Query, []string{k, v})
			}
		}
		out = append(out, rr)
	}
	// the checks run side by side: a fixed order
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Path != out[j].Path {
			return out[i].Path < out[j].Path
		}
		return len(out[i].Query) < len(out[j].Query) || (len(out[i].Query) == len(out[j].Query) && out[i].Query[0][1] < out[j].Query[0][1])
	})
	return out
}

func TestLogChecksGolden(t *testing.T) {
	for _, c := range []struct {
		name string
		edit func(*storeFixture)
	}{
		{"normal", func(*storeFixture) {}},
		{"no-lines-before", func(f *storeFixture) { f.noBefore = true }},
		{"no-lines", func(f *storeFixture) { f.noLines = true; f.stats = `{"streams":0,"chunks":0,"entries":0,"bytes":0}` }},
		{"too-large", func(f *storeFixture) { f.stats = `{"streams":3,"chunks":4,"entries":1000,"bytes":99999999999}` }},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := newStoreFixture(t, config.Config{})
			c.edit(f)
			res := f.get(t, "shop", podReader)
			checkLogSearchGolden(t, "logchecks-"+c.name, map[string]interface{}{"requests": recordedRequests(f.lokiReqs()), "result": res})
		})
	}
}
