package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The PV counts stand when the claims cannot be read, and claims left out of some namespaces are said.
func TestAStorageClassCountsWhatItCouldRead(t *testing.T) {
	describe := func(scope []string) map[string]interface{} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch {
			case strings.HasSuffix(r.URL.Path, "/storageclasses/fast"):
				_, _ = w.Write([]byte(`{"metadata":{"name":"fast"}}`))
			case strings.HasSuffix(r.URL.Path, "/persistentvolumes"):
				_, _ = w.Write([]byte(`{"items":[{"metadata":{"name":"v"},"spec":{"storageClassName":"fast"},"status":{"phase":"Bound"}}]}`))
			case strings.HasSuffix(r.URL.Path, "/namespaces/a/persistentvolumeclaims"):
				_, _ = w.Write([]byte(`{"items":[{"metadata":{"name":"c","namespace":"a"},"spec":{"storageClassName":"fast"},"status":{"phase":"Bound"}}]}`))
			case strings.HasSuffix(r.URL.Path, "/persistentvolumeclaims"):
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"claims are forbidden"}`))
			default:
				_, _ = w.Write([]byte(`{"items":[]}`))
			}
		}))
		t.Cleanup(srv.Close)
		cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: 1000, Burst: 1000})
		if err != nil {
			t.Fatal(err)
		}
		s := &Service{}
		s.defaultBundle.Store(&clientBundle{clientset: cs})
		ctx := context.Background()
		if scope != nil {
			ctx = auth.WithPayload(ctx, auth.TokenPayload{UserID: "u", Namespaces: map[string][]string{"default": scope}})
		}
		res, err := s.DescribeStorageClass(ctx, "fast")
		if err != nil {
			t.Fatal(err)
		}
		return res
	}

	all := describe(nil)
	usage, _ := all["usage"].(map[string]interface{})
	if usage["pv_count"] != 1 || usage["pv_bound_count"] != 1 {
		t.Errorf("claims refused: usage = %v, want the PV counts", all["usage"])
	}
	if _, ok := usage["pvc_count"]; ok {
		t.Errorf("claims refused: pvc_count = %v, want none", usage["pvc_count"])
	}
	if v, _ := all["usage_error"].(string); v == "" {
		t.Error("claims refused: usage_error is not said")
	}

	some := describe([]string{"a", "b"})
	usage, _ = some["usage"].(map[string]interface{})
	if usage["pvc_count"] != 1 {
		t.Errorf("one namespace refused: usage = %v", usage)
	}
	if v, _ := some["usage_partial"].(string); !strings.Contains(v, "not read in b") {
		t.Errorf("usage_partial = %q", v)
	}
}
