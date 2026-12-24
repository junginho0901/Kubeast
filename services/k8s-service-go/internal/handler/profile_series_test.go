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
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func newSeriesFixture(t *testing.T, answer string, status int) (*profileFixture, *[]string) {
	t.Helper()
	f := &profileFixture{audit: &memAudit{}}
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Path)
		w.WriteHeader(status)
		_, _ = w.Write([]byte(answer))
	}))
	t.Cleanup(srv.Close)
	cfg := profiles.LoadConfig()
	cfg.Enabled, cfg.URL, cfg.Clusters, cfg.PerUserPerMinute, cfg.Timeout = true, srv.URL, map[string]string{"self": "kubeast"}, 5, time.Second
	s, err := profiles.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	f.h = &Handler{auditStore: f.audit}
	f.h.SetProfileStore(s)
	f.h.SetModulesOn("dashboards")
	f.h.logSearchCanI = func(_ context.Context, ns string) (bool, error) { return ns != "secret-team", nil }
	return f, &asked
}

const seriesAnswer = `{"series":[{"labels":[{"name":"pod","value":"a"}],"points":[{"value":3}]},{"labels":[{"name":"pod","value":"b"}],"points":[{"value":1}]}]}`

func TestProfileSeriesIsAnsweredAuditedAndTakesThePerPersonMinute(t *testing.T) {
	f, asked := newSeriesFixture(t, seriesAnswer, 200)
	target := "/api/v1/profiles/series?type=" + profileType + "&by=pod&since=30m"
	w := httptest.NewRecorder()
	f.h.ProfileSeries(w, logSearchRequestAs(target, "self", "", podReader))
	if w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	var res profiles.SeriesResult
	_ = json.Unmarshal(w.Body.Bytes(), &res)
	if len(res.Items) != 2 || res.Items[0].Value != "a" || res.Items[0].Pct != 75 {
		t.Fatalf("%+v", res)
	}
	if len(f.audit.rows) != 1 || f.audit.rows[0].Action != "k8s.profiles.query" || !strings.Contains(string(f.audit.rows[0].After), `"kind":"series"`) || strings.Contains(string(f.audit.rows[0].After), `"value"`) {
		t.Fatalf("rows %+v", f.audit.rows)
	}
	// no pod read: refused before the store
	w = httptest.NewRecorder()
	f.h.ProfileSeries(w, logSearchRequestAs(target, "self", "", auth.TokenPayload{UserID: "u2"}))
	if w.Code != http.StatusForbidden || len(*asked) != 1 {
		t.Fatalf("no permission: %d asked %v", w.Code, *asked)
	}
	// a label that is no label name: 400, the store not asked again
	w = httptest.NewRecorder()
	f.h.ProfileSeries(w, logSearchRequestAs("/api/v1/profiles/series?type="+profileType+"&by=a%22%7D", "self", "", podReader))
	if w.Code != http.StatusBadRequest || len(*asked) != 1 {
		t.Fatalf("bad by: %d asked %v", w.Code, *asked)
	}
}

func TestProfileSeriesSaysWhyWhenTheStoreAnswersAnotherShape(t *testing.T) {
	f, _ := newSeriesFixture(t, `{"unexpected":1}`, 200)
	w := httptest.NewRecorder()
	f.h.ProfileSeries(w, logSearchRequestAs("/api/v1/profiles/series?type="+profileType+"&by=pod", "self", "", podReader))
	if w.Code != http.StatusBadGateway || !strings.Contains(w.Body.String(), "expected shape") {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
}

func TestProfileSeriesOfAGrantLimitedToNamespacesAsksOnlyThem(t *testing.T) {
	f, _ := newSeriesFixture(t, seriesAnswer, 200)
	limited := auth.TokenPayload{UserID: "u3", Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}, Namespaces: map[string][]string{"self": {"shop", "apps"}}}
	pool := NewQueryPool(f.h, QueryPoolOptions{NamespaceScope: true})
	w := httptest.NewRecorder()
	pool.ProfileSeries(w, logSearchRequestAs("/api/v1/profiles/series?type="+profileType+"&by=pod", "self", "", limited))
	if w.Code != 200 || !strings.Contains(string(f.audit.rows[0].After), "apps") {
		t.Fatalf("%d %s rows %+v", w.Code, w.Body, f.audit.rows)
	}
}

func TestProfileTopCompareBeforeIsCheckedBeforeTheDoorAndReadsOneMore(t *testing.T) {
	f := newProfileFixture(t, 5)
	for _, bad := range []string{"0h", "h", "1", "1w", "-1h", "+1h", "91d", "1.5h", "1hh", "%20", "99999d"} {
		w := httptest.NewRecorder()
		f.h.ProfileTop(w, logSearchRequestAs("/api/v1/profiles/top?type="+profileType+"&compare_before="+bad, "self", "", podReader))
		if w.Code != http.StatusBadRequest {
			t.Errorf("%q: %d", bad, w.Code)
		}
	}
	if len(f.queries) != 0 || len(f.audit.rows) != 0 {
		t.Fatalf("the store was asked %v or audited %d", f.queries, len(f.audit.rows))
	}
	w := httptest.NewRecorder()
	f.h.ProfileTop(w, logSearchRequestAs("/api/v1/profiles/top?type="+profileType+"&compare_before=1d&since=30m", "self", "", podReader))
	if w.Code != 200 || len(f.queries) != 2 || !strings.Contains(w.Body.String(), "before_self_pct") || !strings.Contains(string(f.audit.rows[0].After), `"compare_before_seconds":86400`) {
		t.Fatalf("%d %s asked %v rows %s", w.Code, w.Body, f.queries, f.audit.rows[0].After)
	}
}

// Two profile reads of one filter and range that differ in what they split by, or in how far back they compare, are two
// reads for the audit fold: the second is not counted as a repeat of the first.
func TestProfileReadsThatSplitOrCompareDifferentlyAreNotOneReadForTheFold(t *testing.T) {
	target := func(query string) string {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/profiles/series?type="+profileType+query, nil)
		return profileFoldTarget(r, profiles.Filter{Type: profileType}, "")
	}
	if target("&by=pod") == target("&by=version") {
		t.Error("a split by pod and by version fold into one")
	}
	if target("&compare_before=1d") == target("") || target("&compare_before=1d") == target("&compare_before=1h") {
		t.Error("a top with no comparison, and with one of 1d or 1h, fold into one")
	}
	if target("&by=pod") != target("&by=pod") {
		t.Error("the same read is not the same")
	}
}
