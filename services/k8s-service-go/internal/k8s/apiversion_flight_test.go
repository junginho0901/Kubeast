package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// sloDiscovery answers discovery of the two SLO groups and counts /apis.
func sloDiscovery(t *testing.T) (*httptest.Server, func() int) {
	t.Helper()
	var mu sync.Mutex
	asked := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		group := func(name string) string {
			v := `{"groupVersion":"` + name + `/v1","version":"v1"}`
			return `{"name":"` + name + `","versions":[` + v + `],"preferredVersion":` + v + `}`
		}
		switch p := r.URL.Path; {
		case p == "/api":
			_, _ = w.Write([]byte(`{"kind":"APIVersions","versions":[]}`))
		case p == "/apis":
			mu.Lock()
			asked++
			mu.Unlock()
			time.Sleep(20 * time.Millisecond) // the others arrive meanwhile
			_, _ = w.Write([]byte(`{"kind":"APIGroupList","groups":[` + group("sloth.slok.dev") + "," + group("pyrra.dev") + `]}`))
		case strings.HasPrefix(p, "/apis/"):
			_, _ = w.Write([]byte(`{"kind":"APIResourceList","resources":[{"name":"prometheusservicelevels","namespaced":true},{"name":"servicelevelobjectives","namespaced":true}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, func() int { mu.Lock(); defer mu.Unlock(); return asked }
}

// Many windows of one cluster at once ask whether it serves a resource one time.
func TestOneQuestionPerResourceForEveryoneWaiting(t *testing.T) {
	srv, asked := sloDiscovery(t)
	s := callsService(t, srv.URL)
	var wg sync.WaitGroup
	for range 200 {
		for _, src := range sloSources {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, ok := s.resolveResource(context.Background(), src.group, src.resource); !ok {
					t.Errorf("%s: not served", src.group)
				}
			}()
		}
	}
	wg.Wait()
	if n := asked(); n != len(sloSources) {
		t.Errorf("/apis asked %d times for %d resources", n, len(sloSources))
	}
}

// The question does not stand in the queue of the people's requests.
func TestAResourceQuestionDoesNotWaitForThePeoplesQueue(t *testing.T) {
	srv, _ := sloDiscovery(t)
	wasRates := clientRates
	t.Cleanup(func() { clientRates = wasRates })
	reg := &identityRegistry{info: cluster.Info{ID: "c1", Mode: cluster.ModeExternal, KubeconfigBlob: strings.Replace(testKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)}}
	s, err := NewService(context.Background(), reg, false, cache.New("", 0, 0, ""), ServiceOptions{MaxClusters: 20, NoInformers: true, ClientQPS: 1, ClientBurst: 1})
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if _, ok := s.resolveResource(context.Background(), "pyrra.dev", "servicelevelobjectives"); !ok {
		t.Fatal("not served")
	}
	if took := time.Since(start); took > 900*time.Millisecond {
		t.Errorf("took %v", took)
	}
}
