package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

const parcaProfileType = "parca_agent:samples:count:cpu:nanoseconds:delta"

// parcaFixture is the profile fixture whose cluster also registered Parca stores, "parca" (the default) and "second",
// and the Pyroscope store "pyro". asked are the requests the Parca stores got.
func parcaFixture(t *testing.T, answer string) (*profileFixture, *[]string) {
	t.Helper()
	t.Setenv(storeurl.AllowedHostsEnv, "127.0.0.1") // a registered URL is read under storeurl's address rule
	f := newProfileFixture(t, 50)
	asked := &[]string{}
	parca := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*asked = append(*asked, r.URL.Path)
		if strings.HasPrefix(answer, "<") {
			w.Header().Set("Content-Type", "text/html")
		}
		_, _ = w.Write([]byte(answer))
	}))
	t.Cleanup(parca.Close)
	pyro := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(profileFlame))
	}))
	t.Cleanup(pyro.Close)
	place := func(kind, url string) profiles.Place {
		return profiles.Place{Kind: kind, URL: url, ClusterValue: "own-value"}
	}
	f.h.profileStore.OwnStores = func(context.Context, string) []profiles.NamedPlace {
		return []profiles.NamedPlace{
			{Name: "parca", Default: true, Place: place(profiles.KindParca, parca.URL)},
			{Name: "second", Place: place(profiles.KindParca, parca.URL)},
			{Name: "pyro", Place: place(profiles.KindPyroscope, pyro.URL)},
		}
	}
	return f, asked
}

var parcaLimited = auth.TokenPayload{UserID: "u3", Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}, Namespaces: map[string][]string{"self": {"shop"}}}

func TestAParcaStoreRefusesAGrantLimitedToNamespaces(t *testing.T) {
	f, asked := parcaFixture(t, `{}`)
	pool := NewQueryPool(f.h, QueryPoolOptions{NamespaceScope: true})
	const refusal = "this profile store cannot keep a namespace limit; it needs access to the whole cluster"
	typed := "?type=" + parcaProfileType
	reads := []struct {
		name, target string
		h            http.HandlerFunc
		audited      bool
	}{
		{"types", "/api/v1/profiles/types", pool.ProfileTypes, false},
		{"labels", "/api/v1/profiles/labels" + typed, pool.ProfileLabels, false},
		{"labels with no type", "/api/v1/profiles/labels", pool.ProfileLabels, false},
		{"values", "/api/v1/profiles/labels" + typed + "&label=pod", pool.ProfileLabels, false},
		{"render", "/api/v1/profiles/render" + typed, pool.ProfileRender, true},
		{"top", "/api/v1/profiles/top" + typed + "&compare_before=1h", pool.ProfileTop, true},
		{"series", "/api/v1/profiles/series" + typed + "&by=pod", pool.ProfileSeries, true},
		{"flame chart", "/api/v1/profiles/flamechart?since=5m&pod=web&type=" + parcaFlameType, pool.ProfileFlameChart, true},
		{"own namespace filter", "/api/v1/profiles/render" + typed + "&label=namespace=shop", pool.ProfileRender, true},
	}
	for _, read := range reads {
		rows := len(f.audit.rows)
		w := f.top(read.h, read.target, parcaLimited)
		var body map[string]interface{}
		_ = json.Unmarshal(w.Body.Bytes(), &body)
		if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), refusal) || len(*asked) != 0 {
			t.Errorf("%s: %d %s asked %v", read.name, w.Code, w.Body, *asked)
		}
		if read.audited {
			if len(f.audit.rows) != rows+1 {
				t.Errorf("%s: %d rows", read.name, len(f.audit.rows)-rows)
				continue
			}
			if row := f.audit.rows[rows]; !strings.Contains(row.Error, refusal) || !strings.Contains(string(row.After), `"store_kind":"parca"`) {
				t.Errorf("%s: row %q %s", read.name, row.Error, row.After)
			}
		}
	}
	// the same pool and grant read the Pyroscope store: the refusal is the Parca store's
	rows := len(f.audit.rows)
	stores := f.h.profileStore.OwnStores(context.Background(), "self")
	stores[0].Default, stores[2].Default = false, true
	own := f.h.profileStore.OwnStores
	f.h.profileStore.OwnStores = func(context.Context, string) []profiles.NamedPlace { return stores }
	if w := f.top(pool.ProfileTop, "/api/v1/profiles/top?type="+profileType, parcaLimited); w.Code != http.StatusOK {
		t.Fatalf("pyroscope: %d %s", w.Code, w.Body)
	}
	if after := string(f.audit.rows[rows].After); strings.Contains(after, "store_kind") {
		t.Fatalf("a Pyroscope row changed: %s", after)
	}

	f.h.profileStore.OwnStores = own

	// with namespaceScope off, or no pool, the door refuses such a grant before the store is looked at
	off := NewQueryPool(f.h, QueryPoolOptions{})
	for name, h := range map[string]http.HandlerFunc{"scope off": off.ProfileTop, "no pool": f.h.ProfileTop} {
		w := f.top(h, "/api/v1/profiles/top"+typed, parcaLimited)
		if w.Code != http.StatusForbidden || strings.Contains(w.Body.String(), refusal) || len(*asked) != 0 {
			t.Errorf("%s: %d %s asked %v", name, w.Code, w.Body, *asked)
		}
	}
}

// The store a read names is the one judged, not the default.
func TestANamedParcaStoreBesideAPyroscopeDefaultRefusesALimitedGrant(t *testing.T) {
	f, asked := parcaFixture(t, `{}`)
	pool := NewQueryPool(f.h, QueryPoolOptions{NamespaceScope: true})
	pyroAsked := 0
	pyro := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { pyroAsked++ }))
	t.Cleanup(pyro.Close)
	stores := f.h.profileStore.OwnStores(context.Background(), "self")
	stores[0].Default, stores[2].Default, stores[2].Place.URL = false, true, pyro.URL
	f.h.profileStore.OwnStores = func(context.Context, string) []profiles.NamedPlace { return stores }
	for name, read := range map[string]struct {
		target string
		h      http.HandlerFunc
	}{
		"types":       {"/api/v1/profiles/types?source=second", pool.ProfileTypes},
		"labels":      {"/api/v1/profiles/labels?source=second&type=" + parcaProfileType, pool.ProfileLabels},
		"values":      {"/api/v1/profiles/labels?source=second&label=pod&type=" + parcaProfileType, pool.ProfileLabels},
		"render":      {"/api/v1/profiles/render?source=second&type=" + parcaProfileType, pool.ProfileRender},
		"top":         {"/api/v1/profiles/top?source=second&type=" + parcaProfileType, pool.ProfileTop},
		"series":      {"/api/v1/profiles/series?source=second&by=pod&type=" + parcaProfileType, pool.ProfileSeries},
		"flame chart": {"/api/v1/profiles/flamechart?source=second&since=5m&pod=web&type=" + parcaFlameType, pool.ProfileFlameChart},
	} {
		w := f.top(read.h, read.target, parcaLimited)
		if w.Code != http.StatusForbidden || len(*asked) != 0 || pyroAsked != 0 {
			t.Errorf("%s: %d %s, Parca asked %v, Pyroscope %d times", name, w.Code, w.Body, *asked, pyroAsked)
		}
	}
}

// A refusal folds under its own outcome.
func TestAParcaRefusalIsFoldedAsDenied(t *testing.T) {
	f, _ := parcaFixture(t, `{}`)
	pool := NewQueryPool(f.h, QueryPoolOptions{NamespaceScope: true, LogAuditWindow: 5 * time.Minute, DashboardsURL: newDashboardsService(t).url})
	pool.fold.after = func(time.Duration, func()) {}
	for range 2 {
		if w := poolLog(pool.ProfileTop, "/api/v1/profiles/top?type="+parcaProfileType+"&dashboard=d1", parcaLimited); w.Code != http.StatusForbidden {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
	}
	if len(pool.fold.open) != 1 || len(f.audit.rows) != 1 {
		t.Fatalf("%d windows, %d rows", len(pool.fold.open), len(f.audit.rows))
	}
	for key := range pool.fold.open {
		if !slices.Contains(strings.Split(key, "\x00"), "denied") {
			t.Errorf("key %q", key)
		}
	}
}

func TestAParcaStoreAnswerTooLargeIsTheCallersError(t *testing.T) {
	f, _ := parcaFixture(t, `{}`)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"code":8,"message":"grpc: received message larger than max"}`))
	}))
	t.Cleanup(srv.Close)
	stores := f.h.profileStore.OwnStores(context.Background(), "self")
	stores[0].Place.URL = srv.URL
	f.h.profileStore.OwnStores = func(context.Context, string) []profiles.NamedPlace { return stores }
	if w := f.top(f.h.ProfileTop, "/api/v1/profiles/top?type="+parcaProfileType, podReader); w.Code != http.StatusBadRequest {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
}

func TestProfileStatusWithUnreadableSettingsKeepsAKind(t *testing.T) {
	f, _ := parcaFixture(t, `{}`)
	f.h.profileStore.NamesUnreadable = func(context.Context, string) bool { return true }
	w := f.top(f.h.ProfileStatus, "/api/v1/profiles/status", podReader)
	var body map[string]interface{}
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	if w.Code != http.StatusOK || body["kind"] != "pyroscope" || body["available"] != false {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
}

func TestAParcaReadOfTheWholeClusterAsksTheStore(t *testing.T) {
	f, asked := parcaFixture(t, `{"labelNames":["pod"]}`)
	w := f.top(f.h.ProfileLabels, "/api/v1/profiles/labels?type="+parcaProfileType, podReader)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"pod"`) || len(*asked) != 1 || (*asked)[0] != "/api/profiles/labels" {
		t.Fatalf("%d %s %v", w.Code, w.Body, *asked)
	}
	for _, target := range []string{"/api/v1/profiles/labels", "/api/v1/profiles/labels?type=a:b:c:d"} {
		if w := f.top(f.h.ProfileLabels, target, podReader); w.Code != http.StatusBadRequest || len(*asked) != 1 {
			t.Errorf("%s: %d %s", target, w.Code, w.Body)
		}
	}
	// a Pyroscope store takes no notice of the type
	if w := f.top(f.h.ProfileLabels, "/api/v1/profiles/labels?source=pyro&type=a%20b", podReader); w.Code == http.StatusBadRequest {
		t.Fatalf("pyroscope: %d %s", w.Code, w.Body)
	}
}

func TestAParcaStatusSaysItsKindAndWhetherTheTypeListReads(t *testing.T) {
	for answer, available := range map[string]bool{`{"types":[]}`: true, "<html></html>": false} {
		f, _ := parcaFixture(t, answer)
		for source, want := range map[string]string{"parca": "parca", "pyro": "pyroscope"} {
			w := f.top(f.h.ProfileStatus, "/api/v1/profiles/status?source="+source, podReader)
			var body map[string]interface{}
			_ = json.Unmarshal(w.Body.Bytes(), &body)
			if w.Code != http.StatusOK || body["kind"] != want || body["available"] != (want == "pyroscope" || available) {
				t.Errorf("%s answering %q: %d %s", source, answer, w.Code, w.Body)
			}
		}
	}
}

const parcaFlameType = "parca_agent:cpu:nanoseconds:cpu:nanoseconds:delta"

func TestAFlameChartIsAuditedAndAskedOfAParcaStoreOnly(t *testing.T) {
	f, asked := parcaFixture(t, `{"flamegraphArrow":{}}`)
	target := "/api/v1/profiles/flamechart?since=5m&pod=web&type=" + parcaFlameType
	w := f.top(f.h.ProfileFlameChart, target, podReader)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"bars":[]`) || len(*asked) != 1 || (*asked)[0] != "/api/profiles/query" {
		t.Fatalf("%d %s %v", w.Code, w.Body, *asked)
	}
	if after := string(f.audit.rows[len(f.audit.rows)-1].After); !strings.Contains(after, `"kind":"flamechart"`) || !strings.Contains(after, `"lanes":0`) {
		t.Fatalf("row %s", after)
	}
	// an answer in steps says its step in the row
	stepped, _ := parcaFixture(t, parcaFlameAnswer(t, 30_000, false))
	if w := stepped.top(stepped.h.ProfileFlameChart, target, podReader); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"stepMs":`) {
		t.Fatalf("%d %.300s", w.Code, w.Body)
	}
	if after := string(stepped.audit.rows[len(stepped.audit.rows)-1].After); !strings.Contains(after, `"step_ms":`) {
		t.Fatalf("row %s", after)
	}
	if after := string(f.audit.rows[len(f.audit.rows)-1].After); strings.Contains(after, "step_ms") {
		t.Fatalf("row %s", after)
	}
	for name, bad := range map[string]string{
		"16 minutes": "/api/v1/profiles/flamechart?since=16m&pod=web&type=" + parcaFlameType,
		"no pod":     "/api/v1/profiles/flamechart?since=5m&type=" + parcaFlameType,
		"pyroscope":  target + "&source=pyro",
	} {
		if w := f.top(f.h.ProfileFlameChart, bad, podReader); w.Code != http.StatusBadRequest || len(*asked) != 1 {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}
}
