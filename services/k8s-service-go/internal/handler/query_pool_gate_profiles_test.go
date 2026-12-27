package handler

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// profileListFixture is the profile fixture whose cluster registered one store of kind that answers body to every read.
// Its reads have a minute, so that one waiting for room is not cut by the store's time.
func profileListFixture(t *testing.T, kind, body string) *profileFixture {
	t.Helper()
	t.Setenv(storeurl.AllowedHostsEnv, "127.0.0.1") // a registered URL is read under storeurl's address rule
	f := newProfileFixture(t, 100)
	// the fixture's access check notes each namespace asked, and these reads run at once
	var mu sync.Mutex
	canI := f.h.logSearchCanI
	f.h.logSearchCanI = func(ctx context.Context, ns string) (bool, error) {
		mu.Lock()
		defer mu.Unlock()
		return canI(ctx, ns)
	}
	cfg := f.h.profileStore.Config()
	cfg.Timeout, cfg.PerUserPerMinute = time.Minute, 100
	s, err := profiles.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	s.OwnStores = func(context.Context, string) []profiles.NamedPlace {
		return []profiles.NamedPlace{{Name: "main", Default: true, Place: profiles.Place{Kind: kind, URL: srv.URL, ClusterValue: "own-value"}}}
	}
	f.h.SetProfileStore(s)
	return f
}

func nameList(size int) string {
	const item = `"label_name_of_a_profile_store"`
	return `{"names":[` + joinedItems(size/(len(item)+1), func(int) string { return item }) + `]}`
}

// With the gate full, a large list of a profile store is refused with when to ask again, a small one is not.
func TestSmallProfileListsPassAFullGate(t *testing.T) {
	for name, c := range map[string]struct {
		size, want int
	}{"small": {50 << 10, http.StatusOK}, "large": {15 << 20, http.StatusServiceUnavailable}} {
		f := profileListFixture(t, profiles.KindPyroscope, nameList(c.size))
		g := newByteGate(64 << 20)
		// two others hold the whole gate, and pass it as the one read that may
		var release []func()
		for _, person := range []string{"a", "b"} {
			r, err := g.reserve(context.Background(), person, g.budget/2)
			if err != nil {
				t.Fatal(err)
			}
			release = append(release, r.release)
		}
		other := &reservation{g: g, person: "c"}
		g.mu.Lock()
		g.over = other
		g.mu.Unlock()
		serve := g.middleware(100*time.Millisecond, http.HandlerFunc(f.h.ProfileLabels))
		w := httptest.NewRecorder()
		serve.ServeHTTP(w, logSearchRequestAs("/api/v1/profiles/labels", "self", "", podReader))
		if w.Code != c.want || (c.want == http.StatusServiceUnavailable) != (w.Header().Get("Retry-After") != "") {
			t.Errorf("%s: %d %q %.300s", name, w.Code, w.Header().Get("Retry-After"), w.Body)
		}
		for _, f := range release {
			f()
		}
		other.release()
	}
}

func TestTheGateCountsAProfileListAndASplitAlike(t *testing.T) {
	for path, want := range map[string][2]int64{
		"/api/v1/profiles/labels":     {queryPoolHeapPerProfileListByte, queryPoolSmallBytes},
		"/api/v1/profiles/types":      {queryPoolHeapPerProfileListByte, queryPoolSmallBytes},
		"/api/v1/profiles/series":     {queryPoolHeapPerProfileListByte, 0},
		"/api/v1/profiles/render":     {queryPoolHeapPerFlameByte, 0},
		"/api/v1/profiles/flamechart": {queryPoolHeapPerChartByte, 0},
		"/api/v1/profiles/top":        {queryPoolHeapPerTopByte, 0},
	} {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		if got := [2]int64{poolHeapPerByte(r), poolFreeBytes(r)}; got != want {
			t.Errorf("%s: %v, want %v", path, got, want)
		}
	}
}

// Ten reads of one label's values from a Parca store answering 16 MiB as its gateway writes them: they take turns at
// the gate and the heap stays under the Go limit of the query pool's pod.
func TestProfileValueReadsAtOnceStayInMemory(t *testing.T) {
	// the peak heap is measured over hundreds of MiB, which -short leaves out and -race would swell
	if testing.Short() {
		t.Skip("allocates hundreds of MiB")
	}
	series := func(i int) string {
		return `{"labelset":{"labels":[{"name":"cluster","value":"own-value"},{"name":"namespace","value":"shop"},{"name":"pod","value":"api-` + strconv.Itoa(1000000000+i) + `"},{"name":"node","value":"ip-10-0-0-1"}]},"samples":[{"timestamp":"2027-01-02T02:00:00Z","value":"30","valuePerSecond":30,"duration":"0"}],"periodType":{"type":"space","unit":"bytes"},"sampleType":{"type":"inuse_space","unit":"bytes"}}`
	}
	body := `{"series":[` + joinedItems((16<<20-64)/(len(series(0))+1), series) + `]}`
	f := profileListFixture(t, profiles.KindParca, body)
	g := newByteGate(defaultPodBudget)
	serve := g.middleware(queryPoolGateWait, http.HandlerFunc(f.h.ProfileLabels))
	target := "/api/v1/profiles/labels?label=pod&type=" + parcaProfileType
	var ok, busy atomic.Int64
	peak := peakHeap(func() {
		var wg sync.WaitGroup
		for i := range 10 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				w := &discard{header: http.Header{}, code: http.StatusOK}
				person := auth.TokenPayload{UserID: "u" + strconv.Itoa(i%5), Perms: auth.PermissionMatrix{"*": {"*"}}}
				serve.ServeHTTP(w, logSearchRequestAs(target, "self", "", person))
				switch w.code {
				case http.StatusOK:
					ok.Add(1)
				case http.StatusServiceUnavailable:
					busy.Add(1)
				}
			}()
		}
		wg.Wait()
	})
	t.Logf("10 value reads of %d MiB: %d answered, %d busy, peak heap %.1f MiB", len(body)>>20, ok.Load(), busy.Load(), float64(peak)/(1<<20))
	if ok.Load()+busy.Load() != 10 || ok.Load() == 0 {
		t.Fatalf("%d answered, %d busy of 10", ok.Load(), busy.Load())
	}
	if peak > 435<<20 {
		t.Errorf("peak heap %d MiB, over the pod's memory limit", peak>>20)
	}
	if g.used != 0 || len(g.growing) != 0 || g.over != nil {
		t.Fatalf("left in the gate: %d bytes, %d growing", g.used, len(g.growing))
	}
}
