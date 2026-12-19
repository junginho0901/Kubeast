package traces

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

func TestTempoSearchAsksForTheNewestAndSaysSo(t *testing.T) {
	srv, seen := recordingStore(t, func(string) string { return emptySearch })
	s := ownStoreWith(t, installConfig(srv.URL), nil)
	res, err := s.Search(context.Background(), Scope{Cluster: "self"}, `{ status = error }`, winStart, winEnd, 5, 2)
	if err != nil || !res.NewestFirst || len(*seen) != 1 || !strings.HasSuffix((*seen)[0].query["q"][0], " with (most_recent=true)") {
		t.Fatalf("%v %+v %+v", err, res, *seen)
	}
}

func TestTempoSearchLeavesAQueryWithItsOwnHintAlone(t *testing.T) {
	srv, seen := recordingStore(t, func(string) string { return emptySearch })
	s := ownStoreWith(t, installConfig(srv.URL), nil)
	res, err := s.Search(context.Background(), Scope{Cluster: "self"}, `{ status = error } with (sample=true)`, winStart, winEnd, 5, 2)
	if err != nil || res.NewestFirst || strings.Contains((*seen)[0].query["q"][0], "most_recent") {
		t.Fatalf("%v %+v %+v", err, res, *seen)
	}
}

func TestVictoriaTracesAndJaegerAreNotAskedAndNotSaidToBeNewest(t *testing.T) {
	vt, vtSeen := recordingStore(t, func(string) string { return emptySearch })
	s := ownStoreWith(t, installConfig("http://install.invalid"), map[string]*Place{
		"vt": {Kind: BackendVictoriaTraces, URL: vt.URL, Tenant: "7", Registered: true, ClusterValue: "x"},
	})
	res, err := s.Search(context.Background(), Scope{Cluster: "vt"}, `{}`, winStart, winEnd, 5, 2)
	if err != nil || res.NewestFirst || strings.Contains((*vtSeen)[0].query["q"][0], "most_recent") {
		t.Fatalf("%v %+v %+v", err, res, *vtSeen)
	}
}

func TestATempoThatRefusesTheHintIsAskedAgainOnceAndThenNotAtAll(t *testing.T) {
	t.Setenv(storeurl.AllowedHostsEnv, "127.0.0.1")
	var qs []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query().Get("q")
		qs = append(qs, q)
		if strings.Contains(q, "most_recent") {
			http.Error(w, "parse error at line 1, col 20: syntax error: unexpected with", http.StatusBadRequest)
			return
		}
		_, _ = w.Write([]byte(emptySearch))
	}))
	t.Cleanup(srv.Close)
	s := ownStoreWith(t, installConfig(srv.URL), nil)
	for i := 0; i < 2; i++ {
		res, err := s.Search(context.Background(), Scope{Cluster: "self"}, `{ status = error }`, winStart, winEnd, 5, 2)
		if err != nil || res.NewestFirst {
			t.Fatalf("round %d: %v %+v", i, err, res)
		}
	}
	if len(qs) != 3 || !strings.Contains(qs[0], "most_recent") || strings.Contains(qs[1], "most_recent") || strings.Contains(qs[2], "most_recent") {
		t.Fatalf("queries %q", qs)
	}
}

func TestABadQueryIsNotTakenForAnOldTempo(t *testing.T) {
	t.Setenv(storeurl.AllowedHostsEnv, "127.0.0.1")
	n := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n++
		http.Error(w, "bad query", http.StatusBadRequest)
	}))
	t.Cleanup(srv.Close)
	s := ownStoreWith(t, installConfig(srv.URL), nil)
	if _, err := s.Search(context.Background(), Scope{Cluster: "self"}, `{ status = error }`, winStart, winEnd, 5, 2); err == nil {
		t.Fatal("want the store's refusal")
	}
	if atomic.LoadInt32(&s.tempo.noMostRecent) == 1 || n != 2 {
		t.Fatalf("remembered %v after %d calls", atomic.LoadInt32(&s.tempo.noMostRecent) == 1, n)
	}
}
