package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// A list that failed leaves no counts: the answer says so, or the class reads as one nothing uses.
func TestDescribeStorageClass_SaysUsageNotRead(t *testing.T) {
	for _, refused := range []string{"", "persistentvolumes", "persistentvolumeclaims"} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch {
			case refused != "" && strings.HasSuffix(r.URL.Path, "/"+refused):
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"` + refused + ` is forbidden"}`))
			case strings.Contains(r.URL.Path, "/storageclasses/"):
				_, _ = w.Write([]byte(`{"kind":"StorageClass","apiVersion":"storage.k8s.io/v1","metadata":{"name":"fast"},"provisioner":"p"}`))
			default:
				_, _ = w.Write([]byte(`{"items":[]}`))
			}
		}))
		cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
		if err != nil {
			t.Fatal(err)
		}
		s := &Service{}
		s.defaultBundle.Store(&clientBundle{clientset: cs})
		out, err := s.DescribeStorageClass(context.Background(), "fast")
		srv.Close()
		if err != nil {
			t.Fatal(err)
		}
		reason, said := out["usage_error"]
		if said != (refused != "") || (said && reason != refused+" is forbidden") {
			t.Errorf("refused %q: usage_error %#v", refused, reason)
		}
		// refused claims leave the volumes' counts, without any of the claims'
		usage, counted := out["usage"].(map[string]interface{})
		if counted != (refused != "persistentvolumes") {
			t.Errorf("refused %q: usage counted %v", refused, counted)
		}
		if _, ok := usage["pvc_count"]; counted && ok != (refused == "") {
			t.Errorf("refused %q: claims counted %v", refused, ok)
		}
	}
}
