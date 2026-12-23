package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

type asPerson struct{ next http.RoundTripper }

func (t asPerson) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	if p, ok := auth.FromContext(r.Context()); ok {
		r.Header.Set("X-Person", p.UserID)
	}
	return t.next.RoundTrip(r)
}

// Through the API server each person's read is theirs: a reads; then c (who may) and b (whom the API server refuses)
// come while a's read is under way, in either order. b gets no numbers and c gets its own answer. Two people alone do
// not show a wait keyed without the person.
func TestTheTSDBWaitIsNeverSharedBetweenPeopleThroughTheAPIServer(t *testing.T) {
	for _, order := range [][2]string{{"c", "b"}, {"b", "c"}} {
		t.Run(order[0]+" then "+order[1], func(t *testing.T) {
			tsdbMu.Lock()
			tsdbKept = map[string]tsdbEntry{}
			tsdbMu.Unlock()
			t.Setenv("PROMETHEUS_ENABLED", "")
			t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
			started, release := make(chan struct{}), make(chan struct{})
			var once sync.Once
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				who := r.Header.Get("X-Person")
				w.Header().Set("Content-Type", "application/json")
				if who == "b" {
					w.WriteHeader(http.StatusForbidden)
					_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403}`))
					return
				}
				if who == "a" {
					once.Do(func() { close(started) })
					<-release
				}
				_, _ = w.Write([]byte(`{"status":"success","data":` + tsdbBody + `}`))
			}))
			defer srv.Close()
			cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, WrapTransport: func(rt http.RoundTripper) http.RoundTripper { return asPerson{rt} }})
			if err != nil {
				t.Fatal(err)
			}
			s := &Service{promQ: newPromQueryCache(0)}
			s.defaultBundle.Store(&clientBundle{clientset: cs, prom: &promCache{}, promSvc: &promServiceInfo{Namespace: "monitoring", Name: "prometheus", Port: 9}})
			type got struct {
				who string
				has bool
				err error
			}
			out := make(chan got, 3)
			ask := func(who string) {
				p := auth.TokenPayload{UserID: who, Email: who + "@example.com", Perms: auth.PermissionMatrix{"*": {"resource.*.read"}}}
				st, _, err := s.PrometheusTSDBStatus(auth.WithPayload(context.Background(), p))
				out <- got{who, st != nil, err}
			}
			go ask("a")
			<-started
			go ask(order[0])
			time.Sleep(100 * time.Millisecond)
			go ask(order[1])
			time.Sleep(100 * time.Millisecond)
			close(release)
			for range 3 {
				g := <-out
				if g.who == "b" && g.has {
					t.Errorf("b was given numbers another person read")
				}
				if g.who != "b" && !g.has {
					t.Errorf("%s, who may read, was not answered: %v", g.who, g.err)
				}
			}
		})
	}
}

// When the kept answer expires, the people who ask while it is read again wait for that read: one of the store for one
// viewer and for fifty.
func TestTheTSDBStatusIsReadOnceWhenFiftyAskAtOnce(t *testing.T) {
	for _, viewers := range []int{1, 50} {
		tsdbMu.Lock()
		tsdbKept = map[string]tsdbEntry{}
		tsdbMu.Unlock()
		var reads atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			reads.Add(1)
			time.Sleep(300 * time.Millisecond)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"status":"success","data":` + tsdbBody + `}`))
		}))
		t.Setenv("PROMETHEUS_ENABLED", "")
		t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
		s := &Service{promQ: newPromQueryCache(0)}
		s.defaultBundle.Store(&clientBundle{prom: &promCache{}, promExt: &promExternal{baseURL: srv.URL}})
		var wg sync.WaitGroup
		for range viewers {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if status, _, err := s.PrometheusTSDBStatus(context.Background()); err != nil || status == nil || status.Series == nil || *status.Series != 120000 {
					t.Errorf("status = %+v %v", status, err)
				}
			}()
		}
		wg.Wait()
		srv.Close()
		t.Logf("%d viewers, %d reads", viewers, reads.Load())
		if got := reads.Load(); got != 1 {
			t.Fatalf("%d viewers: %d reads of the store", viewers, got)
		}
	}
}
