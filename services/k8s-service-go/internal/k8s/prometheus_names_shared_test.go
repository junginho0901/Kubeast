package k8s

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// namesStore counts its reads and answers label values by the namespaces its match[] holds, metric metadata as none.
func namesStore(asked *atomic.Int32) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/metadata") {
			_, _ = w.Write([]byte(`{"status":"success","data":{}}`))
			return
		}
		value := "every"
		for _, ns := range []string{"shop", "billing"} {
			if strings.Contains(r.URL.Query().Get("match[]"), ns) {
				value = ns
			}
		}
		_, _ = fmt.Fprintf(w, `{"status":"success","data":["%s-pod"]}`, value)
	}
}

func namesService(t *testing.T, asked *atomic.Int32) *Service {
	t.Helper()
	t.Setenv("PROMETHEUS_ENABLED", "")
	srv := httptest.NewServer(namesStore(asked))
	t.Cleanup(srv.Close)
	s := &Service{promQ: newPromQueryCache(time.Minute)}
	s.defaultBundle.Store(&clientBundle{prom: &promCache{}, promExt: &promExternal{baseURL: srv.URL}})
	return s
}

func metricsReader(user string) context.Context {
	// no cluster in the context: the service's one bundle, under the id "default"
	return auth.WithPayload(context.Background(),
		auth.TokenPayload{UserID: user, Email: user, Perms: auth.PermissionMatrix{"default": {"resource.*.read"}}})
}

// withinOneSlot runs read, again when a new 30 s slot began under it, and gives the reads of the store it made.
func withinOneSlot(t *testing.T, asked *atomic.Int32, read func()) int32 {
	t.Helper()
	for range 2 {
		asked.Store(0)
		began := exploreEnd(time.Now())
		read()
		if exploreEnd(time.Now()).Equal(began) {
			break
		}
	}
	return asked.Load()
}

func TestNamesAreReadOnceForOneAndForFiftyViewers(t *testing.T) {
	for _, viewers := range []int{1, 50} {
		var asked atomic.Int32
		s := namesService(t, &asked)
		for name, c := range map[string]struct {
			want int32
			read func(ctx context.Context) error
		}{
			"label values": {1, func(ctx context.Context) error {
				_, err := s.PrometheusLabels(ctx, "pod", "", time.Hour, 200)
				return err
			}},
			// the names and the metadata
			"metric names": {2, func(ctx context.Context) error {
				_, _, err := s.PrometheusMetricNames(ctx, "", 10)
				return err
			}},
		} {
			got := withinOneSlot(t, &asked, func() {
				s.promQ.clear()
				var wg sync.WaitGroup
				for i := range viewers {
					wg.Add(1)
					go func() {
						defer wg.Done()
						if err := c.read(metricsReader(fmt.Sprintf("u%d", i))); err != nil {
							t.Error(err)
						}
					}()
				}
				wg.Wait()
				// one who comes after the others is answered from what they read
				if err := c.read(metricsReader("late")); err != nil {
					t.Error(err)
				}
			})
			if got != c.want {
				t.Errorf("%s, %d viewers: the store was read %d times, want %d", name, viewers, got, c.want)
			}
		}
	}
}

func TestNamesAreNotSharedAcrossNamespaceLimitsOrWithoutThePermission(t *testing.T) {
	var asked atomic.Int32
	s := namesService(t, &asked)
	read := func(ctx context.Context) string {
		vals, err := s.PrometheusLabels(ctx, "pod", "", time.Hour, 200)
		if err != nil {
			return "refused"
		}
		return strings.Join(vals, ",")
	}
	shop := WithPromNamespaces(metricsReader("a"), []string{"shop"})
	billing := WithPromNamespaces(metricsReader("b"), []string{"billing"})
	unbound := auth.WithPayload(context.Background(),
		auth.TokenPayload{UserID: "c", Perms: auth.PermissionMatrix{"default": {"menu.dashboard"}}})
	for range 2 {
		for who, c := range map[string]struct {
			ctx  context.Context
			want string
		}{"shop": {shop, "shop-pod"}, "billing": {billing, "billing-pod"}, "every": {metricsReader("d"), "every-pod"}, "no permission": {unbound, "refused"}} {
			if got := read(c.ctx); got != c.want {
				t.Errorf("%s reads %q, want %q", who, got, c.want)
			}
		}
	}
}

func TestNamesThroughTheAPIServerAreEachPersonsOwn(t *testing.T) {
	var asked atomic.Int32
	t.Setenv("PROMETHEUS_ENABLED", "")
	srv := httptest.NewServer(namesStore(&asked))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{promQ: newPromQueryCache(time.Minute)}
	s.defaultBundle.Store(&clientBundle{clientset: cs, prom: &promCache{}, promSvc: &promServiceInfo{Namespace: "monitoring", Name: "prometheus", Port: 9}})
	got := withinOneSlot(t, &asked, func() {
		s.promQ.clear()
		for _, user := range []string{"a", "b", "a", "b"} {
			if _, err := s.PrometheusLabels(metricsReader(user), "pod", "", time.Hour, 200); err != nil {
				t.Fatal(err)
			}
		}
	})
	if got != 2 {
		t.Errorf("two people read through the API server %d times, want one each", got)
	}
}

// The range of a name read ends with its slot, so one who comes seconds later is answered from the same read.
func TestNamesReadSecondsLaterInOneSlotAreNotReadAgain(t *testing.T) {
	var asked atomic.Int32
	s := namesService(t, &asked)
	got := withinOneSlot(t, &asked, func() {
		s.promQ.clear()
		for i := range 2 {
			if i > 0 {
				time.Sleep(1100 * time.Millisecond)
			}
			if _, err := s.PrometheusLabels(metricsReader("a"), "pod", "", time.Hour, 200); err != nil {
				t.Fatal(err)
			}
		}
	})
	if got != 1 {
		t.Errorf("the store was read %d times, want once", got)
	}
}

func TestTheExploreEndIsItsSlotsEnd(t *testing.T) {
	at := time.Date(2026, 1, 1, 10, 0, 1, 0, time.UTC)
	if exploreEnd(at) != exploreEnd(at.Add(28*time.Second)) || !exploreEnd(at).After(at) || exploreEnd(at) == exploreEnd(at.Add(30*time.Second)) {
		t.Errorf("the slots: %v %v", exploreEnd(at), exploreEnd(at.Add(30*time.Second)))
	}
}
