package handler

import (
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func TestTraceStoreAddressNeedsOneKindPrefix(t *testing.T) {
	for _, ok := range []string{"tempo+http://tempo.tracing.svc:3200", "jaeger+http://jaeger:16686", "victoriatraces+https://vt.example.com:10428"} {
		if err := validateTraceStoreURL(ok); err != nil {
			t.Errorf("url %q: %v", ok, err)
		}
	}
	for in, want := range map[string]string{
		"http://tempo:3200":                 "start with tempo+",
		"Tempo+http://tempo:3200":           "start with tempo+",
		"tempo+":                            "nothing after",
		"tempo+jaeger+http://a.example.com": "only one",
		"victorialogs+http://a.example.com": "start with tempo+",
		"tempo+ftp://a.example.com":         "http or https",
	} {
		err := validateTraceStoreURL(in)
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("url %q: %v, want %q", in, err, want)
		}
	}
	if err := validateTraceStoreService("jaeger+tracing/jaeger-query:16686"); err != nil {
		t.Errorf("service: %v", err)
	}
	for in, want := range map[string]string{
		"tracing/jaeger-query:16686": "start with",
		"jaeger+":                    "nothing after",
		"jaeger+tempo+tracing/q:1":   "only one",
		"jaeger+jaeger-query:16686":  "namespace",
	} {
		err := validateTraceStoreService(in)
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("service %q: %v, want %q", in, err, want)
		}
	}
}

func TestTraceStoreChecksOnTheStateAfterThePatch(t *testing.T) {
	str := func(s string) *string { return &s }
	auth := func(typ string) *model.AuthHeaderRequest { return &model.AuthHeaderRequest{Type: typ, Token: "t"} }
	type tc struct {
		name   string
		req    model.UpdateClusterRequest
		before *cluster.Meta
		want   string // "" = accepted
	}
	cases := []tc{
		{"nothing asked", model.UpdateClusterRequest{DisplayName: str("x")}, &cluster.Meta{TraceStoreTenant: "bad tenant"}, ""},
		{"tempo ok", model.UpdateClusterRequest{TraceStoreURL: str("tempo+http://t:3200"), TraceStoreTenant: str("team-a"), TraceStoreClusterValue: str("c1")}, nil, ""},
		{"tempo with auth", model.UpdateClusterRequest{TraceStoreURL: str("tempo+http://t:3200"), TraceStoreAuth: auth("bearer"), TraceStoreClusterValue: str("c1")}, nil, ""},
		{"jaeger service ok", model.UpdateClusterRequest{TraceStoreService: str("jaeger+tracing/jaeger-query:16686"), TraceStoreClusterValue: str("c1")}, nil, ""},
		{"victoriatraces tenant ok", model.UpdateClusterRequest{TraceStoreURL: str("victoriatraces+http://vt:10428"), TraceStoreTenant: str("12:34"), TraceStoreClusterValue: str("c1")}, nil, ""},
		{"no prefix", model.UpdateClusterRequest{TraceStoreURL: str("http://t:3200"), TraceStoreClusterValue: str("c1")}, nil, "start with tempo+"},
		{"no value", model.UpdateClusterRequest{TraceStoreURL: str("tempo+http://t:3200")}, nil, "trace_store_cluster_value: required"},
		{"bad value", model.UpdateClusterRequest{TraceStoreURL: str("tempo+http://t:3200"), TraceStoreClusterValue: str("a b")}, nil, "letters, digits"},
		{"jaeger with tenant", model.UpdateClusterRequest{TraceStoreService: str("jaeger+tracing/q:16686"), TraceStoreTenant: str("t"), TraceStoreClusterValue: str("c1")}, nil, "Jaeger takes no tenant"},
		{"kind change meets stale tenant",
			model.UpdateClusterRequest{TraceStoreURL: str("jaeger+http://j:16686")},
			&cluster.Meta{TraceStoreURL: "tempo+http://t:3200", TraceStoreTenant: "team-a", TraceStoreClusterValue: "c1"}, "Jaeger takes no tenant"},
		{"kind change to victoriatraces meets text tenant",
			model.UpdateClusterRequest{TraceStoreURL: str("victoriatraces+http://vt:10428")},
			&cluster.Meta{TraceStoreURL: "tempo+http://t:3200", TraceStoreTenant: "team-a", TraceStoreClusterValue: "c1"}, "AccountID"},
		{"victoriatraces too big", model.UpdateClusterRequest{TraceStoreURL: str("victoriatraces+http://vt:10428"), TraceStoreTenant: str("4294967296"), TraceStoreClusterValue: str("c1")}, nil, "AccountID"},
		{"tempo tenant bad", model.UpdateClusterRequest{TraceStoreURL: str("tempo+http://t:3200"), TraceStoreTenant: str(".."), TraceStoreClusterValue: str("c1")}, nil, "not . or .."},
		{"service with auth", model.UpdateClusterRequest{TraceStoreService: str("tempo+tracing/tempo:3200"), TraceStoreAuth: auth("bearer"), TraceStoreClusterValue: str("c1")}, nil, "no Authorization header"},
		{"service with stored auth", model.UpdateClusterRequest{TraceStoreService: str("tempo+tracing/tempo:3200")},
			&cluster.Meta{TraceStoreURL: "tempo+http://t:3200", TraceStoreAuth: true, TraceStoreClusterValue: "c1"}, "not both"},
		{"service with stored auth cleared in the same patch",
			model.UpdateClusterRequest{TraceStoreService: str("tempo+tracing/tempo:3200"), TraceStoreURL: str(""), TraceStoreAuth: auth("none")},
			&cluster.Meta{TraceStoreURL: "tempo+http://t:3200", TraceStoreAuth: true, TraceStoreClusterValue: "c1"}, ""},
		{"url and service", model.UpdateClusterRequest{TraceStoreService: str("tempo+tracing/tempo:3200"), TraceStoreURL: str("tempo+http://t:3200"), TraceStoreClusterValue: str("c1")}, nil, "not both"},
		{"clearing the store needs no value", model.UpdateClusterRequest{TraceStoreURL: str("")},
			&cluster.Meta{TraceStoreURL: "tempo+http://t:3200", TraceStoreClusterValue: "c1"}, ""},
	}
	for _, c := range cases {
		err := checkTraceStoreAfter(c.req, c.before)
		switch {
		case c.want == "" && err != nil:
			t.Errorf("%s: refused: %v", c.name, err)
		case c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)):
			t.Errorf("%s: %v, want %q", c.name, err, c.want)
		}
	}
}

func TestTraceStoreAuthHeader(t *testing.T) {
	if h, err := traceStoreAuthHeader(model.AuthHeaderRequest{Type: "bearer", Token: " tok "}); err != nil || h != "Bearer tok" {
		t.Fatalf("bearer = %q %v", h, err)
	}
	if h, err := traceStoreAuthHeader(model.AuthHeaderRequest{Type: "none"}); err != nil || h != "" {
		t.Fatalf("none = %q %v", h, err)
	}
	if _, err := traceStoreAuthHeader(model.AuthHeaderRequest{Type: "basic", Username: "u"}); err == nil || !strings.Contains(err.Error(), "trace_store_auth") {
		t.Fatalf("basic without a password: %v", err)
	}
}
