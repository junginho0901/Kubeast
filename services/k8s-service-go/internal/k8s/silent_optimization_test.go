package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// storeCluster is a cluster with no pods, whose API server holds a proxy read open until the reader leaves.
func storeCluster(t *testing.T) *Service {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "/proxy/") {
			<-r.Context().Done()
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"items":[]}`))
	}))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
	if err != nil {
		t.Fatal(err)
	}
	return newPromService(cs, nil)
}

// A store's error answer leaves the table without its history and says the store's words.
func TestOptimizationSaysWhyTheStoreCouldNotBeRead(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	for code, words := range map[int]string{
		http.StatusUnprocessableEntity: "query processing would load too many samples",
		http.StatusBadRequest:          "invalid parameter query",
		http.StatusUnauthorized:        "token expired",
		http.StatusServiceUnavailable:  "store is starting",
	} {
		store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(code)
			_, _ = w.Write([]byte(`{"status":"error","errorType":"execution","error":"` + words + `"}`))
		}))
		s := storeCluster(t)
		bundle := s.defaultBundle.Load()
		bundle.promExt, bundle.prom = &promExternal{baseURL: store.URL}, &promCache{}
		res, err := s.CollectOptimization(context.Background(), "ns", 24)
		store.Close()
		if err != nil {
			t.Errorf("%d: %v", code, err)
			continue
		}
		if !res.StoreFailed || !strings.Contains(res.StoreFailedReason, words) || strings.Contains(res.StoreFailedReason, "127.0.0.1") {
			t.Errorf("%d: failed %v reason %q", code, res.StoreFailed, res.StoreFailedReason)
		}
	}
}

// A store that takes the connection and never answers, at a URL or behind the API server's proxy, is given up on in time.
func TestOptimizationGivesUpOnAStoreThatNeverAnswers(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	was := optimizationStoreLimit
	optimizationStoreLimit = 200 * time.Millisecond
	defer func() { optimizationStoreLimit = was }()
	stop := make(chan struct{})
	store := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-stop:
		}
	}))
	defer store.Close()
	defer close(stop)
	for name, set := range map[string]func(*clientBundle){
		"url": func(b *clientBundle) { b.promExt = &promExternal{baseURL: store.URL} },
		"proxy": func(b *clientBundle) {
			b.promSvc = &promServiceInfo{Namespace: "monitoring", Name: "prometheus", Port: 9090}
		},
	} {
		s := storeCluster(t)
		bundle := s.defaultBundle.Load()
		bundle.prom = &promCache{}
		set(bundle)
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		res, err := s.CollectOptimization(ctx, "ns", 24)
		cancel()
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if !res.StoreFailed || res.StoreFailedReason == "" {
			t.Errorf("%s: failed %v reason %q", name, res.StoreFailed, res.StoreFailedReason)
		}
	}
}

// A store at a URL whose series carry several cluster values, read with no cluster value of this cluster's own: the
// table says so, and takes no pod that is not listed here.
func TestOptimizationSaysWhenTheStoreMixesClusters(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if !strings.Contains(r.URL.Query().Get("query"), "by (cluster, pod, container)") {
			t.Errorf("query: %s", r.URL.Query().Get("query"))
		}
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[` +
			`{"metric":{"cluster":"a","pod":"p","container":"c"},"value":[1,"1"]},{"metric":{"cluster":"b","pod":"p","container":"c"},"value":[1,"2"]}]}}`))
	}))
	defer store.Close()
	s := storeCluster(t)
	bundle := s.defaultBundle.Load()
	bundle.promExt, bundle.prom = &promExternal{baseURL: store.URL}, &promCache{}
	res, err := s.CollectOptimization(context.Background(), "ns", 24)
	if err != nil || !res.StoreMixesClusters {
		t.Errorf("mixed: %v %+v", err, res)
	}
}
