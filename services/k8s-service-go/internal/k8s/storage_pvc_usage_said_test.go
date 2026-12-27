package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// Usage with no Prometheus, and a trend that could not be read, are each said on the claims.
func TestPVCUsageSaysWhatItDidNotRead(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if strings.HasPrefix(r.Form.Get("query"), "max by") && strings.Contains(r.Form.Get("query"), "deriv(") {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[{"metric":{"namespace":"a","persistentvolumeclaim":"data"},"value":[1,"50"]}]}}`))
	}))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	service := func() *Service {
		s := &Service{}
		s.defaultBundle.Store(&clientBundle{clientset: cs, discovery: cs.Discovery(), restConfig: &rest.Config{Host: srv.URL}, promExt: externalFromInfo(cluster.Info{})})
		return s
	}
	claims := func() []map[string]interface{} {
		return []map[string]interface{}{{"namespace": "a", "name": "data"}}
	}

	t.Setenv("PROMETHEUS_URL", srv.URL)
	items := claims()
	service().addPVCUsage(context.Background(), items)
	if items[0]["usage"] == nil || items[0]["usage_trend_unread"] != true || items[0]["usage_unread"] != nil {
		t.Fatalf("trend unread: %v", items[0])
	}

	t.Setenv("PROMETHEUS_ENABLED", "false")
	items = claims()
	service().addPVCUsage(context.Background(), items)
	if items[0]["usage_unread"] != "off" {
		t.Fatalf("no Prometheus: %v", items[0])
	}
}
