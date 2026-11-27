package logsearch

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
)

// Off (the default) the pod matcher stays in the stream selector, byte for byte as before; on, it follows the
// selector as a label filter, the only way LogQL reads structured metadata. A search without a pod is the same both
// ways.
func TestLogQL_PodInMetadataMovesThePodMatcherAfterTheSelector(t *testing.T) {
	off := testConfig("http://loki:3100")
	on := off
	on.Labels.PodInMetadata = true
	pattern := (&anomaly.Workload{Kind: "Deployment", Name: "api"}).PodPattern()
	for _, c := range []struct {
		req     Request
		off, on string
	}{
		{
			Request{Namespace: "apps", Pod: "web-0", Container: "app", Text: "boom"},
			`{k8s_cluster_name="kubeast", k8s_namespace_name="apps", k8s_pod_name="web-0", k8s_container_name="app"} |= "boom"`,
			`{k8s_cluster_name="kubeast", k8s_namespace_name="apps", k8s_container_name="app"} | k8s_pod_name="web-0" |= "boom"`,
		},
		{
			Request{Namespace: "apps", WorkloadKind: "Deployment", WorkloadName: "api", Text: "x", IgnoreCase: true},
			`{k8s_cluster_name="kubeast", k8s_namespace_name="apps", k8s_pod_name=~` + strconv.Quote(pattern) + `} |~ "(?i)x"`,
			`{k8s_cluster_name="kubeast", k8s_namespace_name="apps"} | k8s_pod_name=~` + strconv.Quote(pattern) + ` |~ "(?i)x"`,
		},
		{
			Request{Namespace: "apps", Container: "app"},
			`{k8s_cluster_name="kubeast", k8s_namespace_name="apps", k8s_container_name="app"}`,
			`{k8s_cluster_name="kubeast", k8s_namespace_name="apps", k8s_container_name="app"}`,
		},
		{
			Request{Pod: "web-0", HiddenNamespace: "kubeast-node-shell"},
			`{k8s_cluster_name="kubeast", k8s_namespace_name=~".+", k8s_namespace_name!="kubeast-node-shell", k8s_pod_name="web-0"}`,
			`{k8s_cluster_name="kubeast", k8s_namespace_name=~".+", k8s_namespace_name!="kubeast-node-shell"} | k8s_pod_name="web-0"`,
		},
	} {
		if got := off.LogQL(c.req, "kubeast"); got != c.off {
			t.Errorf("off\n got %s\nwant %s", got, c.off)
		}
		if got := on.LogQL(c.req, "kubeast"); got != c.on {
			t.Errorf("on\n got %s\nwant %s", got, c.on)
		}
	}
	// the filter's value is a quoted literal like every other
	hostile := `x" | line_format "y`
	if got := on.LogQL(Request{Namespace: "apps", Pod: hostile}, "kubeast"); got != `{k8s_cluster_name="kubeast", k8s_namespace_name="apps"} | k8s_pod_name="x\" | line_format \"y"` {
		t.Errorf("a pod value broke out of its quotes: %s", got)
	}
}

func TestLoadConfig_PodInMetadataIsOffUnlessSwitchedOn(t *testing.T) {
	for _, c := range []struct {
		env  string
		set  bool
		want bool
	}{{"", false, false}, {"true", true, true}, {"on", true, true}, {"false", true, false}, {"", true, false}} {
		if c.set {
			t.Setenv("LOG_SEARCH_LABEL_POD_IN_METADATA", c.env)
		}
		if got := LoadConfig().Labels.PodInMetadata; got != c.want {
			t.Errorf("LOG_SEARCH_LABEL_POD_IN_METADATA=%q (set %v): %v, want %v", c.env, c.set, got, c.want)
		}
	}
}

// A search with the switch on sends the label filter to Loki and still names each line's pod from the stream Loki
// answers with, which carries the structured metadata among its labels.
func TestSearch_PodInMetadataSendsTheLabelFilter(t *testing.T) {
	var query string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query = r.URL.Query().Get("query")
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"streams","result":[
		 {"stream":{"namespace":"apps","container":"app","pod":"web-0"},"values":[["1760443200000000000","a"]]}]}}`))
	}))
	defer srv.Close()
	c := testConfig(srv.URL)
	c.Labels = Labels{Cluster: "cluster", Namespace: "namespace", Pod: "pod", Container: "container", PodInMetadata: true}
	s, err := New(c)
	if err != nil {
		t.Fatal(err)
	}
	req := Request{Cluster: "self", Namespace: "apps", Pod: "web-0", Limit: 10}
	if err := c.Normalize(&req, time.Now()); err != nil {
		t.Fatal(err)
	}
	res, err := s.Search(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	if query != `{cluster="kubeast", namespace="apps"} | pod="web-0"` {
		t.Errorf("query %s", query)
	}
	if len(res.Lines) != 1 || res.Lines[0].Pod != "web-0" {
		t.Errorf("lines %+v", res.Lines)
	}
}
