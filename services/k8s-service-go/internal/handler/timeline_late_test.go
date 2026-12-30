package handler

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	"k8s.io/client-go/kubernetes/scheme"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// pagedEventsAPI allows everyone everything, lists events in two pages, so their read is kept, and holds the second
// page while held is set.
type pagedEventsAPI struct {
	mu   sync.Mutex
	held chan struct{}
}

func (a *pagedEventsAPI) hold() (free func()) {
	held := make(chan struct{})
	a.mu.Lock()
	a.held = held
	a.mu.Unlock()
	return sync.OnceFunc(func() {
		a.mu.Lock()
		a.held = nil
		a.mu.Unlock()
		close(held)
	})
}

func (a *pagedEventsAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews") {
		body, _ := io.ReadAll(r.Body)
		review := &authorizationv1.SelfSubjectAccessReview{}
		if _, _, err := scheme.Codecs.UniversalDeserializer().Decode(body, nil, review); err != nil {
			http.Error(w, "unreadable review", http.StatusBadRequest)
			return
		}
		review.APIVersion, review.Kind = "authorization.k8s.io/v1", "SelfSubjectAccessReview"
		review.Status.Allowed = true
		_ = json.NewEncoder(w).Encode(review)
		return
	}
	resource := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
	if resource != "events" {
		_, _ = io.WriteString(w, `{"apiVersion":"apps/v1","kind":"`+listKinds[resource]+`","metadata":{},"items":[]}`)
		return
	}
	next := `,"continue":"2"`
	if r.URL.Query().Get("continue") != "" {
		next = ""
		a.mu.Lock()
		held := a.held
		a.mu.Unlock()
		if held != nil {
			select {
			case <-held:
			case <-r.Context().Done():
				return
			}
		}
	}
	_, _ = io.WriteString(w, `{"apiVersion":"v1","kind":"EventList","metadata":{"resourceVersion":"1"`+next+`},"items":[]}`)
}

// Only a request with late_ok=true is given a list past its time, and what one was given is not the answer of the same
// person's request without it.
func TestOnlyATimelineAskedWithLateOKIsGivenAListPastItsTime(t *testing.T) {
	// kept reads are past their time at once, and a late reader does not wait for the next
	restore := k8s.SetKeptTimesForTest(time.Nanosecond, 0)
	t.Cleanup(restore)
	api := &pagedEventsAPI{}
	srv := httptest.NewServer(api)
	t.Cleanup(srv.Close)
	blob := strings.Replace(middlewareKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)
	svc, err := k8s.NewService(context.Background(), canIRegistry{blob: blob}, false, cache.New("", 0, 0, ""), k8s.ServiceOptions{Impersonation: true, NoInformers: true})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{svc: svc}
	summary := func(query string) map[string]interface{} {
		rec := askAs(h.GetClusterTimeline, "/api/v1/timeline?hours=24&limit=500"+query, person("a"))
		var out struct {
			Summary map[string]interface{} `json:"summary"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || rec.Code != http.StatusOK {
			t.Errorf("%s: %d %v", query, rec.Code, err)
		}
		return out.Summary
	}
	if first := summary("&late_ok=true"); first["read_at"] == nil || first["newer_not_ready"] != nil {
		t.Fatalf("first: %v", first)
	}

	free := api.hold()
	t.Cleanup(free) // before restore, which waits for the read made again
	late := make(chan map[string]interface{}, 1)
	go func() { late <- summary("&late_ok=true&type=Normal") }()
	select {
	case got := <-late:
		if got["newer_not_ready"] != true {
			t.Fatalf("late_ok: %v", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("late_ok: no answer while the list is read again")
	}

	others := map[string]chan map[string]interface{}{}
	for _, query := range []string{"", "&type=Normal", "&shared=true", "&late_ok=false"} {
		ch := make(chan map[string]interface{}, 1)
		others[query] = ch
		go func() { ch <- summary(query) }()
	}
	for query, ch := range others {
		select {
		case got := <-ch:
			t.Fatalf("%q was answered while the list is read again: %v", query, got)
		case <-time.After(200 * time.Millisecond):
		}
	}
	free()
	for query, ch := range others {
		select {
		case got := <-ch:
			if got["newer_not_ready"] != nil {
				t.Errorf("%q: %v", query, got)
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("%q: no answer", query)
		}
	}
}
