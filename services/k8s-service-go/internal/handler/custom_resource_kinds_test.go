package handler

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The custom resource routes serve a group, version and plural that a CustomResourceDefinition serves, and no other.
func TestCustomResourceRoutesServeCRDKindsOnly(t *testing.T) {
	const crdPath = "/apis/apiextensions.k8s.io/v1/customresourcedefinitions/"
	const table = `{"kind":"Table","apiVersion":"meta.k8s.io/v1","columnDefinitions":[{"name":"Name","type":"string","format":"name"}],"rows":[{"cells":["w"],"object":{"apiVersion":"example.com/v1","kind":"Widget","metadata":{"name":"w","namespace":"ns1","uid":"u1"}}}]}`
	var mu sync.Mutex
	var asked []string
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked = append(asked, r.Method+" "+r.URL.Path)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == crdPath+"widgets.example.com":
			_, _ = w.Write([]byte(`{"apiVersion":"apiextensions.k8s.io/v1","kind":"CustomResourceDefinition","metadata":{"name":"widgets.example.com"},"spec":{"group":"example.com","scope":"Namespaced","names":{"plural":"widgets","kind":"Widget"},"versions":[{"name":"v1","served":true,"storage":true},{"name":"v0","served":false}]}}`))
		case r.URL.Path == crdPath+"locked.example.com":
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","message":"customresourcedefinitions.apiextensions.k8s.io is forbidden","reason":"Forbidden","code":403}`))
		case r.URL.Path == crdPath+"broken.example.com":
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","message":"etcd is away","reason":"InternalError","code":500}`))
		case strings.HasPrefix(r.URL.Path, crdPath):
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`))
		case r.Method == http.MethodDelete:
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Success"}`))
		case strings.HasSuffix(r.URL.Path, "/events"):
			_, _ = w.Write([]byte(`{"kind":"EventList","apiVersion":"v1","items":[]}`))
		default:
			_, _ = w.Write([]byte(table))
		}
	}))
	t.Cleanup(api.Close)
	h := handlerOn(t, api.URL, k8s.ServiceOptions{})
	router := chi.NewRouter()
	router.Group(func(r chi.Router) {
		r.Use(PathParams)
		r.Use(h.ClusterMiddleware)
		r.Get("/api/v1/custom-resources/{group}/{version}/{plural}", h.GetCustomResourceInstances)
		r.Get("/api/v1/custom-resources/{group}/{version}/{plural}/{namespace}/{name}/describe", h.DescribeCustomResourceInstance)
		r.Delete("/api/v1/custom-resources/{group}/{version}/{plural}/{namespace}/{name}", h.DeleteCustomResourceInstance)
	})
	send := func(method, path string) (*httptest.ResponseRecorder, []string) {
		mu.Lock()
		asked = nil
		mu.Unlock()
		req := httptest.NewRequest(method, "/api/v1/custom-resources/"+path, nil)
		req = req.WithContext(auth.WithPayload(req.Context(), auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"c1": {"resource.customresource.read", "resource.customresource.delete"}}}))
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		mu.Lock()
		defer mu.Unlock()
		return rec, slices.Clone(asked)
	}
	requests := func(gvr, object string) [][2]string {
		return [][2]string{{"GET", gvr}, {"GET", gvr + "/" + object + "/describe"}, {"DELETE", gvr + "/" + object}}
	}
	for _, c := range []struct {
		gvr    string
		status int
		says   string
	}{
		{"apps/v1/deployments", http.StatusNotFound, "not a custom resource"},
		{"rbac.authorization.k8s.io/v1/roles", http.StatusNotFound, "not a custom resource"},
		{"metrics.k8s.io/v1beta1/pods", http.StatusNotFound, "not a custom resource"},
		{"example.com/v0/widgets", http.StatusNotFound, "not a custom resource"},
		{"example.com/v2/widgets", http.StatusNotFound, "not a custom resource"},
		{"example.com/v1/locked", http.StatusForbidden, "CustomResourceDefinition"},
		{"example.com/v1/broken", http.StatusInternalServerError, "CustomResourceDefinition"},
	} {
		for _, q := range requests(c.gvr, "ns1/w") {
			rec, got := send(q[0], q[1])
			if rec.Code != c.status || !strings.Contains(rec.Body.String(), c.says) {
				t.Errorf("%s %s = %d %s, want %d saying %q", q[0], q[1], rec.Code, rec.Body.String(), c.status, c.says)
			}
			for _, a := range got {
				if !strings.HasPrefix(a, "GET "+crdPath) {
					t.Errorf("%s %s asked the cluster %s", q[0], q[1], a)
				}
			}
		}
	}
	for _, q := range requests("example.com/v1/widgets", "ns1/w") {
		rec, got := send(q[0], q[1])
		if rec.Code != http.StatusOK {
			t.Errorf("%s %s = %d %s, want 200", q[0], q[1], rec.Code, rec.Body.String())
		}
		if q[0] == http.MethodDelete && !slices.Contains(got, "DELETE /apis/example.com/v1/namespaces/ns1/widgets/w") {
			t.Errorf("delete asked %v", got)
		}
		if slices.Contains(got, "GET "+strings.TrimSuffix(crdPath, "/")) {
			t.Errorf("%s %s read the whole CRD list: %v", q[0], q[1], got)
		}
	}
}
