package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const profileFlame = `{"flamebearer":{"names":["total","a","b"],"levels":[[0,100,10,0],[0,100,60,1],[0,40,40,2]],"numTicks":100},"metadata":{"units":"samples"}}`

type profileFixture struct {
	h        *Handler
	audit    *memAudit
	queries  []string
	reviews  []string
	limitPer int
}

func newProfileFixture(t *testing.T, perMinute int) *profileFixture {
	t.Helper()
	f := &profileFixture{audit: &memAudit{}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.queries = append(f.queries, r.URL.Query().Get("query"))
		_, _ = w.Write([]byte(profileFlame))
	}))
	t.Cleanup(srv.Close)
	cfg := profiles.LoadConfig()
	cfg.Enabled, cfg.URL, cfg.Clusters, cfg.PerUserPerMinute = true, srv.URL, map[string]string{"self": "kubeast"}, perMinute
	cfg.Timeout = time.Second
	s, err := profiles.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	f.h = &Handler{auditStore: f.audit}
	f.h.SetProfileStore(s)
	f.h.SetModulesOn("dashboards")
	f.h.logSearchCanI = func(_ context.Context, ns string) (bool, error) {
		f.reviews = append(f.reviews, ns)
		return ns != "secret-team", nil
	}
	return f
}

const profileType = "process_cpu:cpu:nanoseconds:cpu:nanoseconds"

func (f *profileFixture) top(h http.HandlerFunc, target string, payload auth.TokenPayload) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h(w, logSearchRequestAs(target, "self", "", payload))
	return w
}

func TestProfileTopIsScopedAuditedAndWorkedOutByCode(t *testing.T) {
	f := newProfileFixture(t, 5)
	w := f.top(f.h.ProfileTop, "/api/v1/profiles/top?type="+profileType+"&service=api&since=30m&limit=1", podReader)
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	var res profiles.TopResult
	_ = json.Unmarshal(w.Body.Bytes(), &res)
	if len(res.Functions) != 1 || res.Functions[0].Name != "a" || res.Functions[0].Self != 60 || res.More != 2 {
		t.Fatalf("%+v", res)
	}
	if want := profileType + `{cluster="kubeast",service_name="api"}`; len(f.queries) != 1 || f.queries[0] != want {
		t.Fatalf("store asked %v", f.queries)
	}
	if len(f.audit.rows) != 1 {
		t.Fatalf("rows %d", len(f.audit.rows))
	}
	row := f.audit.rows[0]
	var after map[string]interface{}
	_ = json.Unmarshal(row.After, &after)
	if row.Action != "k8s.profiles.query" || row.Result == audit.ResultFailure || after["kind"] != "top" || after["range_seconds"] != float64(1800) || after["functions"] != float64(1) {
		t.Fatalf("row %+v after %v", row, after)
	}
	if strings.Contains(string(row.After), `"name"`) {
		t.Fatal("the row carries function names")
	}
}

func TestProfileReadsNeedAStoreAPermissionAndPodLogs(t *testing.T) {
	f := newProfileFixture(t, 5)
	url := "/api/v1/profiles/render?type=" + profileType
	// a cluster the store does not list: 404, nothing asked
	w := httptest.NewRecorder()
	f.h.ProfileRender(w, logSearchRequestAs(url, "other", "", podReader))
	if w.Code != http.StatusNotFound || len(f.queries) != 0 || len(f.audit.rows) != 0 {
		t.Fatalf("no store: %d %s", w.Code, w.Body)
	}
	// no pod read
	if w := f.top(f.h.ProfileRender, url, auth.TokenPayload{UserID: "u2"}); w.Code != http.StatusForbidden || len(f.queries) != 0 {
		t.Fatalf("no permission: %d", w.Code)
	}
	// a request that is no read
	for _, bad := range []string{"/api/v1/profiles/render", "/api/v1/profiles/render?type=a%20b", "/api/v1/profiles/render?type=x&service=" + `a%22%7D`, "/api/v1/profiles/render?type=x&label=cluster=other", "/api/v1/profiles/render?type=x&source=A_B"} {
		if w := f.top(f.h.ProfileRender, bad, podReader); w.Code != http.StatusBadRequest {
			t.Errorf("%s: %d", bad, w.Code)
		}
	}
	if len(f.queries) != 0 {
		t.Fatalf("the store was asked %v", f.queries)
	}
}

func TestProfileReadsAreLimitedAMinute(t *testing.T) {
	f := newProfileFixture(t, 2)
	var codes []int
	for i := 0; i < 3; i++ {
		codes = append(codes, f.top(f.h.ProfileTop, "/api/v1/profiles/top?type="+profileType, podReader).Code)
	}
	if codes[0] != 200 || codes[1] != 200 || codes[2] != http.StatusTooManyRequests || len(f.queries) != 2 {
		t.Fatalf("%v asked %d", codes, len(f.queries))
	}
}

func TestProfileReadsOfAGrantLimitedToNamespaces(t *testing.T) {
	f := newProfileFixture(t, 5)
	limited := auth.TokenPayload{UserID: "u3", Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}, Namespaces: map[string][]string{"self": {"shop", "apps"}}}
	// the whole service refuses such a grant, as it does the other stores' reads
	if w := f.top(f.h.ProfileTop, "/api/v1/profiles/top?type="+profileType, limited); w.Code != http.StatusForbidden || len(f.queries) != 0 {
		t.Fatalf("whole service: %d asked %v", w.Code, f.queries)
	}
	// the pool with namespaceScope holds the read to the grant's namespaces
	pool := NewQueryPool(f.h, QueryPoolOptions{NamespaceScope: true})
	w := httptest.NewRecorder()
	pool.ProfileTop(w, logSearchRequestAs("/api/v1/profiles/top?type="+profileType, "self", "", limited))
	if w.Code != http.StatusOK || len(f.queries) != 1 || !strings.Contains(f.queries[0], `namespace=~"apps|shop"`) {
		t.Fatalf("pool: %d %s asked %v", w.Code, w.Body, f.queries)
	}
}

func TestProfileStoreFeatureIsAbsentWithTheModuleOffOrNoStore(t *testing.T) {
	f := newProfileFixture(t, 5)
	ctx := logSearchRequestAs("/", "self", "", podReader).Context()
	got := f.h.profileStoreFeature(ctx)
	if got == nil || got["enabled"] != true {
		t.Fatalf("on: %v", got)
	}
	f.h.SetModulesOn()
	if f.h.profileStoreFeature(ctx) != nil {
		t.Fatal("the key is there with the module off")
	}
	f.h.SetModulesOn("dashboards")
	f.h.SetProfileStore(nil)
	if f.h.profileStoreFeature(ctx) != nil {
		t.Fatal("the key is there with no store")
	}
}

// A read made for a dashboard the person may read (forLogRead hands the pool itself then) takes the pool's minute, the log and trace reads' too.
func TestProfileReadsTakeThePoolsLogMinute(t *testing.T) {
	f := newProfileFixture(t, 50)
	pool := NewQueryPool(f.h, QueryPoolOptions{LogReadsPerMinute: 1})
	var codes []int
	for i := 0; i < 2; i++ {
		w := httptest.NewRecorder()
		f.h.serveProfileTop(w, logSearchRequestAs("/api/v1/profiles/top?type="+profileType, "self", "", podReader), pool)
		codes = append(codes, w.Code)
	}
	if codes[0] != 200 || codes[1] != http.StatusTooManyRequests || len(f.queries) != 1 {
		t.Fatalf("%v asked %d", codes, len(f.queries))
	}
}
