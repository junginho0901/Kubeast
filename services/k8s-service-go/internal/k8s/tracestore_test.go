package k8s

import (
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func TestParseTraceStore(t *testing.T) {
	info := func(url, svc, value string) cluster.Info {
		return cluster.Info{ID: "c", TraceStoreURL: url, TraceStoreService: svc, TraceStoreClusterValue: value, TraceStoreTenant: " 12:34 ", TraceStoreAuthHeader: "Bearer t"}
	}
	for name, tc := range map[string]struct {
		in   cluster.Info
		why  string
		kind string
		url  string
		svc  string
	}{
		"none":              {in: info("", "", ""), why: ""},
		"url":               {in: info("tempo+http://tempo:3200/", "", "kb"), kind: "tempo", url: "http://tempo:3200"},
		"url over service":  {in: info("jaeger+http://j:16686", "tempo+obs/t:3200", "kb"), kind: "jaeger", url: "http://j:16686"},
		"service":           {in: info("", "victoriatraces+obs/vt:10428/base", "kb"), kind: "victoriatraces", svc: "obs/vt:10428/base"},
		"no prefix":         {in: info("http://tempo:3200", "", "kb"), why: "no kind prefix"},
		"upper case prefix": {in: info("Tempo+http://tempo:3200", "", "kb"), why: "no kind prefix"},
		"empty rest":        {in: info("tempo+", "", "kb"), why: "empty address after the kind prefix"},
		"twice":             {in: info("tempo+jaeger+http://x", "", "kb"), why: "repeated kind prefix"},
		"log prefix":        {in: info("victorialogs+http://x", "", "kb"), why: "no kind prefix"},
		"no value":          {in: info("tempo+http://tempo:3200", "", ""), why: "no cluster value"},
		"bad service":       {in: info("", "tempo+nonsense", "kb"), why: "Service: "},
	} {
		p, why := parseTraceStore(tc.in)
		if tc.why != "" {
			if p != nil || len(why) < len(tc.why) || why[:len(tc.why)] != tc.why {
				t.Errorf("%s: %+v %q", name, p, why)
			}
			continue
		}
		if tc.kind == "" {
			if p != nil || why != "" {
				t.Errorf("%s: %+v %q", name, p, why)
			}
			continue
		}
		if p == nil || p.Kind != tc.kind || p.URL != tc.url || p.ClusterValue != "kb" || p.Tenant != "12:34" {
			t.Errorf("%s: %+v %q", name, p, why)
			continue
		}
		if tc.url != "" && (!p.Registered || p.AuthHeader != "Bearer t" || p.Service != nil) {
			t.Errorf("%s url: %+v", name, p)
		}
		if tc.svc != "" && (p.Service == nil || p.Service.String() != tc.svc || p.URL != "" || p.Registered) {
			t.Errorf("%s service: %+v", name, p)
		}
	}
}
