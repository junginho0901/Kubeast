package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// dashboardAtTheCap stands in for dashboards-service with one dashboard, d1 of cluster self, stored at what a stored
// dashboard may hold: GET /api/v1/dashboards/d1 answers its whole document, past 4 MiB, and GET
// /api/v1/dashboards/d1/scope its scope alone. It counts each path's questions.
func dashboardAtTheCap(t *testing.T) (string, *atomic.Int32, *atomic.Int32) {
	t.Helper()
	var whole, scope atomic.Int32
	body := `{"dashboard":{"apiVersion":"kubeast.io/dashboards/v1alpha1","kind":"Dashboard","metadata":{"id":"d1","version":3,` +
		`"name":"big","title":"Big","description":"` + strings.Repeat("d", 4<<20-60) + `","scope":{"cluster":"self"}},` +
		`"spec":{"time":{"from":"now-6h","to":"now"},"panels":{},"layout":{}}},"visibility":"shared","owner_user_id":"u1",` +
		`"created_at":"2026-12-04T00:00:00Z","updated_at":"2026-12-04T00:00:00Z"}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/dashboards/d1":
			whole.Add(1)
			_, _ = w.Write([]byte(body))
		case "/api/v1/dashboards/d1/scope":
			scope.Add(1)
			_, _ = w.Write([]byte(`{"id":"d1","scope":{"cluster":"self"}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"detail":"No dashboard has this id"}`))
		}
	}))
	t.Cleanup(srv.Close)
	return srv.URL, &whole, &scope
}

func readableAs(d *dashboardReads, p auth.TokenPayload, id string) bool {
	r := httptest.NewRequest(http.MethodGet, "/api/v1/logsearch/query?dashboard="+id, nil)
	r.Header.Set("Authorization", "Bearer t")
	return d.readable(r.WithContext(context.WithValue(r.Context(), auth.TokenPayloadContextKey(), p)), id, "self")
}

// A dashboard at the stored cap, which the person may read, still makes its log reads ones made for a dashboard they
// may read: the pool asks dashboards-service its scope alone, never the whole document, once a minute (the answer kept).
func TestADashboardAtTheStoredCapIsReadableWithOneQuestionAMinute(t *testing.T) {
	url, whole, scope := dashboardAtTheCap(t)
	d := newDashboardReads(url, "kubeast.token")
	clock := time.Unix(1764800000, 0)
	d.now = func() time.Time { return clock }
	p := auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"self": {"resource.dashboard.read"}}}
	for i := 0; i < 6; i++ {
		if !readableAs(d, p, "d1") {
			t.Fatalf("read %d: a dashboard at the stored cap is not readable", i+1)
		}
		clock = clock.Add(10 * time.Second)
	}
	if whole.Load() != 0 || scope.Load() != 1 {
		t.Fatalf("a minute of reads asked the whole dashboard %d times and its scope %d times, want 0 and 1", whole.Load(), scope.Load())
	}
	clock = clock.Add(dashboardReadTTL)
	if !readableAs(d, p, "d1") || scope.Load() != 2 {
		t.Fatalf("after the kept answer's minute: scope asked %d times, want 2", scope.Load())
	}
}

// A question dashboards-service did not answer (a 5xx, no answer, an answer that is not its scope) is not a yes, and is
// kept dashboardReadFailTTL, so a panel's reads in that time do not each ask again; a person's other dashboard and
// another person ask for themselves.
func TestAFailedDashboardReadIsKeptBriefly(t *testing.T) {
	for _, c := range []struct {
		name  string
		serve func(w http.ResponseWriter)
	}{
		{"a 503", func(w http.ResponseWriter) { w.WriteHeader(http.StatusServiceUnavailable) }},
		{"an answer that is no JSON", func(w http.ResponseWriter) { _, _ = w.Write([]byte("<html>")) }},
	} {
		var asked atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			asked.Add(1)
			c.serve(w)
		}))
		d := newDashboardReads(srv.URL, "kubeast.token")
		clock := time.Unix(1764800000, 0)
		d.now = func() time.Time { return clock }
		p := auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"self": {"resource.dashboard.read"}}}
		for i := 0; i < 5; i++ {
			if readableAs(d, p, "d1") {
				t.Fatalf("%s: read %d is readable", c.name, i+1)
			}
			clock = clock.Add(time.Second)
		}
		if asked.Load() != 1 {
			t.Fatalf("%s: 5 reads in 5 s asked %d times, want 1", c.name, asked.Load())
		}
		readableAs(d, p, "d2")
		other := p
		other.UserID = "u2"
		readableAs(d, other, "d1")
		if asked.Load() != 3 {
			t.Fatalf("%s: another dashboard and another person asked %d times in all, want 3", c.name, asked.Load())
		}
		clock = clock.Add(dashboardReadFailTTL)
		readableAs(d, p, "d1")
		if asked.Load() != 4 {
			t.Fatalf("%s: after the failure's %s: asked %d times, want 4", c.name, dashboardReadFailTTL, asked.Load())
		}
		srv.Close()
	}
}
