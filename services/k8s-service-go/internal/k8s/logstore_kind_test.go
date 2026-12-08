package k8s

import (
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A registered address or Service may start with the kind of its store; a prefix with nothing after it or a second prefix is no store.
func TestLogStoreFromInfoReadsTheKindPrefix(t *testing.T) {
	for _, c := range []struct {
		name         string
		url, service string
		kind         string // "" with nil = no store
		wantNil      bool
		wantURL      string
		wantService  string
	}{
		{name: "plain address", url: "https://loki.example.com/", wantURL: "https://loki.example.com"},
		{name: "victorialogs address", url: "victorialogs+https://vl.example.com/", kind: "victorialogs", wantURL: "https://vl.example.com"},
		{name: "loki address", url: "loki+http://loki:3100", kind: "loki", wantURL: "http://loki:3100"},
		{name: "capital prefix is no prefix", url: "VictoriaLogs+https://a", wantURL: "VictoriaLogs+https://a"},
		{name: "empty rest", url: "victorialogs+", wantNil: true},
		{name: "second prefix", url: "victorialogs+loki+https://a", wantNil: true},
		{name: "plain Service", service: "loki/loki:3100", wantService: "loki/loki:3100"},
		{name: "victorialogs Service", service: "victorialogs+vl/https:vl-server:9428", kind: "victorialogs", wantService: "vl/https:vl-server:9428"},
		{name: "loki Service", service: "loki+loki/loki:3100", kind: "loki", wantService: "loki/loki:3100"},
		{name: "Service empty rest", service: "loki+", wantNil: true},
		{name: "Service second prefix", service: "loki+victorialogs+vl/vl:9428", wantNil: true},
		{name: "address before Service", url: "loki+http://a:3100", service: "victorialogs+vl/vl:9428", kind: "loki", wantURL: "http://a:3100"},
		{name: "nothing"},
		{name: "slash alone falls to the Service", url: "/", service: "victorialogs+vl/vl:9428", kind: "victorialogs", wantService: "vl/vl:9428"},
	} {
		t.Run(c.name, func(t *testing.T) {
			got := logStoreFromInfo(cluster.Info{ID: "c", LogSearchURL: c.url, LogSearchService: c.service})
			if c.wantURL == "" && c.wantService == "" {
				if got != nil {
					t.Fatalf("store %+v, want none", got)
				}
				return
			}
			if got == nil {
				t.Fatal("no store")
			}
			if got.Kind != c.kind || got.URL != c.wantURL {
				t.Errorf("kind %q url %q, want %q %q", got.Kind, got.URL, c.kind, c.wantURL)
			}
			if (got.Service == nil) != (c.wantService == "") || (got.Service != nil && got.Service.String() != c.wantService) {
				t.Errorf("service %v, want %q", got.Service, c.wantService)
			}
		})
	}
}
