package handler

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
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

// An answer that says a newer list is not ready is kept for its person 5 s, so Refresh soon asks again. The events here
// are the list past its time, and each kind of the rollouts is one page, read for this answer.
func TestAnAnswerWithAListPastItsTimeIsKeptFiveSeconds(t *testing.T) {
	restore := k8s.SetKeptTimesForTest(time.Nanosecond, 0)
	t.Cleanup(restore)
	api := &pagedEventsAPI{}
	srv := httptest.NewServer(api)
	t.Cleanup(srv.Close)
	blob := strings.Replace(middlewareKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)
	mr := miniredis.RunT(t)
	port, err := strconv.Atoi(mr.Port())
	if err != nil {
		t.Fatal(err)
	}
	svc, err := k8s.NewService(context.Background(), canIRegistry{blob: blob}, false, cache.New(mr.Host(), port, 0, ""), k8s.ServiceOptions{Impersonation: true, NoInformers: true})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{svc: svc}
	ask := func(query string) (older bool) {
		rec := askAs(h.GetClusterTimeline, "/api/v1/timeline?hours=24&limit=500&late_ok=true"+query, person("a"))
		var out struct {
			Summary map[string]interface{} `json:"summary"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || rec.Code != http.StatusOK {
			t.Fatalf("%s: %d %v", query, rec.Code, err)
		}
		return out.Summary["newer_not_ready"] == true
	}
	if ask("") {
		t.Fatal("the first answer is of a list past its time")
	}
	before := mr.Keys()
	t.Cleanup(api.hold()) // before restore, which waits for the read made again
	if !ask("&type=Normal") {
		t.Fatal("no list past its time")
	}
	var stored []string
	for _, key := range mr.Keys() {
		if !slices.Contains(before, key) {
			stored = append(stored, key)
		}
	}
	if len(stored) != 1 || mr.TTL(stored[0]) != 5*time.Second {
		t.Fatalf("stored %v for %v, want one for 5 s", stored, mr.TTL(strings.Join(stored, "")))
	}
	mr.FastForward(5 * time.Second)
	if mr.Exists(stored[0]) {
		t.Error("the answer is still stored after 5 s")
	}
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

// A first read under way is answered with nothing but that it is read, which is not kept for the person.
func TestATimelineStillReadAnswersOnlyThatAndKeepsNothing(t *testing.T) {
	t.Cleanup(k8s.SetFirstWaitForTest(10 * time.Millisecond))
	api := &pagedEventsAPI{}
	srv := httptest.NewServer(api)
	t.Cleanup(srv.Close)
	blob := strings.Replace(middlewareKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)
	mr := miniredis.RunT(t)
	port, err := strconv.Atoi(mr.Port())
	if err != nil {
		t.Fatal(err)
	}
	svc, err := k8s.NewService(context.Background(), canIRegistry{blob: blob}, false, cache.New(mr.Host(), port, 0, ""), k8s.ServiceOptions{Impersonation: true, NoInformers: true})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{svc: svc}
	ask := func() map[string]interface{} {
		rec := askAs(h.GetClusterTimeline, "/api/v1/timeline?hours=24&limit=500&late_ok=true&progress_ok=true", person("a"))
		var out map[string]interface{}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || rec.Code != http.StatusOK {
			t.Fatalf("%d %v", rec.Code, err)
		}
		return out
	}
	free := api.hold()
	t.Cleanup(free) // before the first wait goes back, which waits for the read
	got := ask()
	if _, ok := got["reading"]; !ok || len(got) != 1 {
		t.Fatalf("answered %v, want reading alone", got)
	}
	for _, key := range mr.Keys() {
		if value, _ := mr.Get(key); strings.Contains(value, `"reading"`) {
			t.Errorf("kept %s", key)
		}
	}
	free()
	for deadline := time.Now().Add(5 * time.Second); ; {
		got = ask()
		if _, ok := got["summary"]; ok {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("still %v", got)
		}
	}
}
