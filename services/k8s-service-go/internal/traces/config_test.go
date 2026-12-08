package traces

import (
	"strings"
	"testing"
)

func TestJaegerConfig(t *testing.T) {
	base := map[string]string{
		"TRACE_STORE_ENABLED": "true", "TRACE_STORE_URL": "http://store:16686", "TRACE_STORE_CLUSTERS": "self=demo",
		"TRACE_STORE_BACKEND": "", "TRACE_STORE_JAEGER_SERVICES": "", "TRACE_STORE_TENANT": "",
	}
	load := func(set map[string]string) Config {
		for k, v := range base {
			t.Setenv(k, v)
		}
		for k, v := range set {
			t.Setenv(k, v)
		}
		return LoadConfig()
	}
	if c := load(nil); c.Backend != BackendTempo || c.JaegerServices != nil || c.jaegerServicesErr != nil || c.Validate() != nil {
		t.Fatalf("default %+v %v", c, c.Validate())
	}
	two := "obs/jaeger:16686, shop/https:jaeger-query:16686/jaeger"
	c := load(map[string]string{"TRACE_STORE_BACKEND": "jaeger", "TRACE_STORE_JAEGER_SERVICES": two, "TRACE_STORE_URL": ""})
	if err := c.Validate(); err != nil || len(c.JaegerServices) != 2 || c.JaegerServices[1].ProxyName() != "https:jaeger-query:16686" {
		t.Fatalf("services %+v %v", c.JaegerServices, err)
	}
	if err := load(map[string]string{"TRACE_STORE_BACKEND": "jaeger"}).Validate(); err != nil {
		t.Fatalf("url path: %v", err)
	}
	for want, set := range map[string]map[string]string{
		"tempo or jaeger":             {"TRACE_STORE_BACKEND": "zipkin"},
		"without a tenant header":     {"TRACE_STORE_BACKEND": "jaeger", "TRACE_STORE_TENANT": "t"},
		"two ways to one store":       {"TRACE_STORE_BACKEND": "jaeger", "TRACE_STORE_JAEGER_SERVICES": two},
		"needs TRACE_STORE_BACKEND":   {"TRACE_STORE_JAEGER_SERVICES": two, "TRACE_STORE_URL": ""},
		"at most 5":                   {"TRACE_STORE_BACKEND": "jaeger", "TRACE_STORE_URL": "", "TRACE_STORE_JAEGER_SERVICES": strings.Repeat("a/b:1,", 6)},
		"want namespace/service:port": {"TRACE_STORE_BACKEND": "jaeger", "TRACE_STORE_URL": "", "TRACE_STORE_JAEGER_SERVICES": "a/b:1,nonsense"},
		"must be an http(s) URL":      {"TRACE_STORE_BACKEND": "jaeger", "TRACE_STORE_URL": ""},
	} {
		if err := load(set).Validate(); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", want, err)
		}
	}
}
