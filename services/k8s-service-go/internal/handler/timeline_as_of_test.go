package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/alicebob/miniredis/v2"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// An answer of followed lists is as of the request and says no read time; one kept to be given again (with_ended,
// shared) says when it was made.
func TestAKeptAnswerOfFollowedListsSaysWhenItWasMade(t *testing.T) {
	api := &pagedEventsAPI{}
	over := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("watch") == "true" {
			w.Header().Set("Content-Type", "application/json")
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
			case <-over:
			}
			return
		}
		api.ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	t.Cleanup(func() { close(over) }) // before the server, whose watches it holds open
	blob := strings.Replace(middlewareKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)
	mr := miniredis.RunT(t)
	port, err := strconv.Atoi(mr.Port())
	if err != nil {
		t.Fatal(err)
	}
	svc, err := k8s.NewService(context.Background(), canIRegistry{blob: blob}, false, cache.New(mr.Host(), port, 0, ""), k8s.ServiceOptions{Impersonation: true})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{svc: svc}
	summary := func(who, query string) map[string]interface{} {
		rec := askAs(h.GetClusterTimeline, "/api/v1/timeline?hours=24&limit=500"+query, person(who))
		var out struct {
			Summary map[string]interface{} `json:"summary"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || rec.Code != http.StatusOK {
			t.Fatalf("%s: %d %v", query, rec.Code, err)
		}
		return out.Summary
	}
	if plain := summary("a", ""); plain["read_at"] != nil {
		t.Errorf("an answer as of the request says read_at: %v", plain)
	}
	for _, c := range []struct{ query, second string }{{"&with_ended=true", "a"}, {"&shared=true", "b"}} {
		first, again := summary("a", c.query), summary(c.second, c.query)
		end := first["time_range"].(map[string]interface{})["end"]
		if first["read_at"] == nil || first["read_at"] != again["read_at"] || end != first["read_at"] || first["newer_not_ready"] != nil {
			t.Errorf("%s: first %v, again %v", c.query, first, again)
		}
	}
}
