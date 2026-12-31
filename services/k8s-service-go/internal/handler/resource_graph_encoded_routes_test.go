package handler_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/alicebob/miniredis/v2"
	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// Both Resource Graph addresses answer the bytes GetResourceGraph's answer is written as, and a kept answer exactly as
// it was stored: a handler that decoded it and encoded it again would not send what the test put there.
func TestResourceGraphRoutesSendTheEncodedAnswer(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"items":[]}`))
	}))
	defer api.Close()
	blob := strings.Replace(standInKubeconfig, "SERVER", api.URL, 1)
	service := func(c *cache.Cache) *k8s.Service {
		svc, err := k8s.NewService(context.Background(), standInRegistry{blob: blob}, false, c, k8s.ServiceOptions{})
		if err != nil {
			t.Fatal(err)
		}
		return svc
	}

	for _, address := range []string{"/api/v1/resource-graph?namespaces=a", "/api/v1/namespaces/a/resource-graph"} {
		mr := miniredis.RunT(t)
		port, err := strconv.Atoi(mr.Port())
		if err != nil {
			t.Fatal(err)
		}
		h := handler.New(service(cache.New(mr.Host(), port, 0, "")), config.Config{}, &auditRows{})
		router := chi.NewRouter()
		router.Get("/api/v1/resource-graph", h.GetResourceGraph)
		router.Get("/api/v1/namespaces/{namespace}/resource-graph", h.GetNamespaceResourceGraph)
		ask := func() *httptest.ResponseRecorder {
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, address, nil))
			return rec
		}

		answer, err := service(cache.New("", 0, 0, "")).GetResourceGraph(context.Background(), []string{"a"}, k8s.ResourceGraphOptions{})
		if err != nil {
			t.Fatal(err)
		}
		want := httptest.NewRecorder()
		response.JSON(want, http.StatusOK, answer)
		for _, rec := range []*httptest.ResponseRecorder{ask(), ask()} {
			if rec.Code != want.Code || rec.Header().Get("Content-Type") != want.Header().Get("Content-Type") || rec.Body.String() != want.Body.String() {
				t.Errorf("%s: %d %q %q, want %d %q %q", address, rec.Code, rec.Header().Get("Content-Type"), rec.Body, want.Code, want.Header().Get("Content-Type"), want.Body)
			}
		}

		const kept = `{"nodes": [], "edges": []}`
		stored := 0
		for _, key := range mr.Keys() {
			if strings.Contains(key, "resource-graph") {
				if err := mr.Set(key, kept); err != nil {
					t.Fatal(err)
				}
				stored++
			}
		}
		if rec := ask(); stored != 1 || rec.Body.String() != kept+"\n" {
			t.Errorf("%s: %d entries, the kept answer was sent as %q", address, stored, rec.Body)
		}
	}
}
