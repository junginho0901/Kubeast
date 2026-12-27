package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// crCluster serves the discovery and the objects of a few groups. Its CustomResourceDefinitions are read or refused
// (crdRead), as a role with or without that read sees them.
type crCluster struct {
	mu      sync.Mutex
	crdRead bool
	asked   []string
}

var crClusterKinds = map[string]map[string]string{
	"example.com/v1":               {"widgets": "Widget"},
	"example.com/v1beta1":          {"widgets": "Widget"},
	"gateway.networking.k8s.io/v1": {"httproutes": "HTTPRoute", "gateways": "Gateway"},
	"autoscaling.k8s.io/v1":        {"verticalpodautoscalers": "VerticalPodAutoscaler"},
	"networking.istio.io/v1":       {"gateways": "Gateway"},
	"wgpolicyk8s.io/v1alpha2":      {"policyreports": "PolicyReport", "clusterpolicyreports": "ClusterPolicyReport"},
	"apps/v1":                      {"deployments": "Deployment"},
	"rbac.authorization.k8s.io/v1": {"roles": "Role"},
}

func (c *crCluster) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	send := func(status int, v interface{}) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(v)
	}
	status := func(code int, reason string) {
		send(code, map[string]interface{}{"kind": "Status", "apiVersion": "v1", "status": "Failure", "reason": reason, "code": code, "message": reason})
	}
	group := func(name string) map[string]interface{} {
		var versions []map[string]string
		for gv := range crClusterKinds {
			if g, v, _ := strings.Cut(gv, "/"); g == name {
				versions = append(versions, map[string]string{"groupVersion": gv, "version": v})
			}
		}
		if name == "down.example.com" {
			versions = []map[string]string{{"groupVersion": name + "/v1", "version": "v1"}}
		}
		return map[string]interface{}{"name": name, "versions": versions, "preferredVersion": versions[0]}
	}
	switch {
	case r.URL.Path == "/api":
		send(200, map[string]interface{}{"kind": "APIVersions", "versions": []string{"v1"}})
		return
	case r.URL.Path == "/api/v1":
		send(200, map[string]interface{}{"kind": "APIResourceList", "groupVersion": "v1", "resources": []interface{}{}})
		return
	case r.URL.Path == "/apis":
		names := []string{"down.example.com"}
		for gv := range crClusterKinds {
			if g, _, _ := strings.Cut(gv, "/"); !slices.Contains(names, g) {
				names = append(names, g)
			}
		}
		var groups []interface{}
		for _, n := range names {
			groups = append(groups, group(n))
		}
		send(200, map[string]interface{}{"kind": "APIGroupList", "apiVersion": "v1", "groups": groups})
		return
	}
	if kinds, ok := crClusterKinds[strings.TrimPrefix(r.URL.Path, "/apis/")]; ok && r.Method == http.MethodGet {
		var list []interface{}
		for plural, kind := range kinds {
			list = append(list, map[string]interface{}{"name": plural, "kind": kind, "namespaced": true, "verbs": []string{"get", "list", "delete"}})
		}
		send(200, map[string]interface{}{"kind": "APIResourceList", "groupVersion": strings.TrimPrefix(r.URL.Path, "/apis/"), "resources": list})
		return
	}
	if r.URL.Path == "/apis/down.example.com/v1" {
		status(503, "ServiceUnavailable")
		return
	}
	c.mu.Lock()
	c.asked = append(c.asked, r.Method+" "+r.URL.Path)
	crdRead := c.crdRead
	c.mu.Unlock()
	if name, ok := strings.CutPrefix(r.URL.Path, "/apis/apiextensions.k8s.io/v1/customresourcedefinitions/"); ok {
		if !crdRead {
			status(403, "Forbidden")
			return
		}
		plural, g, _ := strings.Cut(name, ".")
		send(200, map[string]interface{}{"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinition", "metadata": map[string]string{"name": name},
			"spec": map[string]interface{}{"group": g, "names": map[string]string{"plural": plural}, "versions": []map[string]interface{}{{"name": "v1", "served": true}, {"name": "v1alpha2", "served": true}}}})
		return
	}
	if r.URL.Path == "/apis/apiextensions.k8s.io/v1/customresourcedefinitions" {
		var crds []interface{}
		for _, c := range [][3]string{{"example.com", "widgets", "Widget"}, {"wgpolicyk8s.io", "policyreports", "PolicyReport"}, {"wgpolicyk8s.io", "clusterpolicyreports", "ClusterPolicyReport"}} {
			version := "v1"
			if c[0] == "wgpolicyk8s.io" {
				version = "v1alpha2"
			}
			crds = append(crds, map[string]interface{}{"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinition", "metadata": map[string]string{"name": c[1] + "." + c[0]},
				"spec": map[string]interface{}{"group": c[0], "scope": "Namespaced", "names": map[string]string{"plural": c[1], "kind": c[2]}, "versions": []map[string]interface{}{{"name": version, "served": true, "storage": true}}}})
		}
		send(200, map[string]interface{}{"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinitionList", "metadata": map[string]string{}, "items": crds})
		return
	}
	if gv, plural := path.Split(strings.TrimPrefix(r.URL.Path, "/apis/")); r.Method == http.MethodGet {
		if kind := crClusterKinds[strings.TrimSuffix(gv, "/")][plural]; kind != "" {
			apiVersion := strings.TrimSuffix(gv, "/")
			send(200, map[string]interface{}{"apiVersion": apiVersion, "kind": kind + "List", "metadata": map[string]string{},
				"items": []interface{}{map[string]interface{}{"apiVersion": apiVersion, "kind": kind, "metadata": map[string]string{"name": "w", "namespace": "ns1"}}}})
			return
		}
	}
	switch {
	case r.Method == http.MethodDelete:
		send(200, map[string]interface{}{"kind": "Status", "apiVersion": "v1", "status": "Success"})
	case strings.HasSuffix(r.URL.Path, "/events"):
		send(200, map[string]interface{}{"kind": "EventList", "apiVersion": "v1", "items": []interface{}{}})
	case r.Method == http.MethodPost:
		send(201, map[string]interface{}{"kind": "SelfSubjectAccessReview", "apiVersion": "authorization.k8s.io/v1", "status": map[string]bool{"allowed": true}})
	default:
		send(200, map[string]interface{}{"kind": "Table", "apiVersion": "meta.k8s.io/v1", "columnDefinitions": []map[string]string{{"name": "Name", "type": "string", "format": "name"}},
			"rows": []map[string]interface{}{{"cells": []string{"w"}, "object": map[string]interface{}{"apiVersion": "example.com/v1", "kind": "Widget", "metadata": map[string]string{"name": "w", "namespace": "ns1", "uid": "u1"}}}}})
	}
}

func newCRRig(t *testing.T, crdRead bool) func(method, path string, perms ...string) (*httptest.ResponseRecorder, []string) {
	t.Helper()
	c := &crCluster{crdRead: crdRead}
	api := httptest.NewServer(c)
	t.Cleanup(api.Close)
	h := handlerOn(t, api.URL, k8s.ServiceOptions{})
	router := chi.NewRouter()
	router.Group(func(r chi.Router) {
		r.Use(PathParams)
		r.Use(h.ClusterMiddleware)
		r.Get("/api/v1/custom-resources/all", h.GetAllCustomResourceInstances)
		r.Get("/api/v1/custom-resources/{group}/{version}/{plural}", h.GetCustomResourceInstances)
		r.Get("/api/v1/custom-resources/{group}/{version}/{plural}/{namespace}/{name}/describe", h.DescribeCustomResourceInstance)
		r.Delete("/api/v1/custom-resources/{group}/{version}/{plural}/{namespace}/{name}", h.DeleteCustomResourceInstance)
	})
	return func(method, path string, perms ...string) (*httptest.ResponseRecorder, []string) {
		c.mu.Lock()
		c.asked = nil
		c.mu.Unlock()
		req := httptest.NewRequest(method, "/api/v1/custom-resources/"+path, nil)
		req = req.WithContext(auth.WithPayload(req.Context(), auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"c1": perms}}))
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		c.mu.Lock()
		defer c.mu.Unlock()
		return rec, slices.Clone(c.asked)
	}
}

// A kind with a permission of its own asks it on the custom resource routes too; the same Kind of another group does not.
func TestCustomResourceRoutesAskTheKindsOwnPermission(t *testing.T) {
	send := newCRRig(t, true)
	base := []string{"resource.customresource.read", "resource.customresource.delete"}
	for _, c := range []struct{ gvr, own string }{
		{"gateway.networking.k8s.io/v1/httproutes", "resource.httproute.delete"},
		{"gateway.networking.k8s.io/v1/gateways", "resource.gateway.delete"},
		{"autoscaling.k8s.io/v1/verticalpodautoscalers", "resource.vpa.delete"},
		{"wgpolicyk8s.io/v1alpha2/policyreports", "resource.policyreport.delete"},
		{"wgpolicyk8s.io/v1alpha2/clusterpolicyreports", "resource.policyreport.delete"},
	} {
		rec, got := send(http.MethodDelete, c.gvr+"/ns1/w", base...)
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), c.own) || slices.ContainsFunc(got, func(a string) bool { return strings.HasPrefix(a, "DELETE ") }) {
			t.Errorf("delete %s with the custom resource keys = %d %s %v, want 403 naming %s", c.gvr, rec.Code, rec.Body.String(), got, c.own)
		}
		if rec, _ := send(http.MethodDelete, c.gvr+"/ns1/w", c.own); rec.Code != http.StatusOK {
			t.Errorf("delete %s holding %s = %d %s", c.gvr, c.own, rec.Code, rec.Body.String())
		}
	}
	for _, path := range []string{"wgpolicyk8s.io/v1alpha2/policyreports", "wgpolicyk8s.io/v1alpha2/policyreports/ns1/w/describe"} {
		if rec, _ := send(http.MethodGet, path, base...); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "resource.policyreport.read") {
			t.Errorf("read %s without the reports' read = %d %s", path, rec.Code, rec.Body.String())
		}
		if rec, _ := send(http.MethodGet, path, "resource.policyreport.read"); rec.Code != http.StatusOK {
			t.Errorf("read %s holding the reports' read = %d %s", path, rec.Code, rec.Body.String())
		}
	}
	for _, gvr := range []string{"networking.istio.io/v1/gateways", "example.com/v1/widgets"} {
		if rec, _ := send(http.MethodDelete, gvr+"/ns1/w", base...); rec.Code != http.StatusOK {
			t.Errorf("delete %s with the custom resource keys = %d %s", gvr, rec.Code, rec.Body.String())
		}
	}
	if rec, _ := send(http.MethodGet, "gateway.networking.k8s.io/v1/httproutes", base...); rec.Code != http.StatusOK {
		t.Errorf("list of HTTPRoutes = %d %s", rec.Code, rec.Body.String())
	}
}

// The kinds are read from the cluster's discovery, so a role or grant that reads no CRD lists, describes and deletes.
func TestCustomResourceRoutesNeedNoCRDRead(t *testing.T) {
	send := newCRRig(t, false)
	keys := []string{"resource.customresource.read", "resource.customresource.delete"}
	for _, q := range [][2]string{{"GET", "example.com/v1/widgets"}, {"GET", "example.com/v1beta1/widgets/ns1/w/describe"}, {"GET", "example.com/v1/widgets/ns1/w/describe"}, {"DELETE", "example.com/v1/widgets/ns1/w"}} {
		rec, got := send(q[0], q[1], keys...)
		if rec.Code != http.StatusOK || slices.ContainsFunc(got, func(a string) bool { return strings.Contains(a, "customresourcedefinitions") }) {
			t.Errorf("%s %s = %d %s %v", q[0], q[1], rec.Code, rec.Body.String(), got)
		}
	}
	for _, c := range []struct {
		path   string
		status int
		says   string
	}{
		{"apps/v1/deployments", http.StatusNotFound, "not a custom resource"},
		{"rbac.authorization.k8s.io/v1/roles", http.StatusNotFound, "not a custom resource"},
		{"example.com/v2/widgets", http.StatusNotFound, "not listed"},
		{"example.com/v1/gadgets", http.StatusNotFound, "not listed"},
		{"down.example.com/v1/things", http.StatusServiceUnavailable, "did not answer"},
	} {
		for _, q := range [][2]string{{"GET", c.path}, {"DELETE", c.path + "/ns1/w"}} {
			rec, got := send(q[0], q[1], keys...)
			if rec.Code != c.status || !strings.Contains(rec.Body.String(), c.says) || len(got) != 0 {
				t.Errorf("%s %s = %d %s %v, want %d saying %q", q[0], q[1], rec.Code, rec.Body.String(), got, c.status, c.says)
			}
		}
	}
}

// The list of every custom resource leaves out the kinds whose own read the caller lacks, and names them.
func TestAllCustomResourcesLeaveOutUnreadableKinds(t *testing.T) {
	send := newCRRig(t, true)
	for _, c := range []struct {
		perms            []string
		listed, unlisted []string
	}{
		{[]string{"resource.objects.read"}, []string{"Widget"}, []string{"ClusterPolicyReport", "PolicyReport"}},
		{[]string{"resource.objects.read", "resource.policyreport.read"}, []string{"ClusterPolicyReport", "PolicyReport", "Widget"}, nil},
	} {
		rec, _ := send(http.MethodGet, "all?with_unlisted=1", c.perms...)
		var body struct {
			Items          []map[string]interface{} `json:"items"`
			ForbiddenKinds []string                 `json:"forbidden_kinds"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || rec.Code != http.StatusOK {
			t.Fatalf("list with %v = %d %s %v", c.perms, rec.Code, rec.Body.String(), err)
		}
		var listed []string
		for _, item := range body.Items {
			listed = append(listed, item["kind"].(string))
		}
		slices.Sort(listed)
		if !slices.Equal(listed, c.listed) || !slices.Equal(body.ForbiddenKinds, c.unlisted) {
			t.Errorf("list with %v holds %v and leaves out %v, want %v and %v", c.perms, listed, body.ForbiddenKinds, c.listed, c.unlisted)
		}
	}
}
