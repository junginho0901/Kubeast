package handler

import (
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func strp(s string) *string { return &s }

func TestLogStorePrefixOnAddressAndService(t *testing.T) {
	for _, ok := range []string{"victorialogs+https://vl.example.com", "loki+http://loki.logging.svc:3100"} {
		if err := validateLogSearchURL(ok); err != nil {
			t.Errorf("url %q: %v", ok, err)
		}
	}
	for _, bad := range []string{"victorialogs+", "loki+", "victorialogs+loki+https://a.example.com", "VictoriaLogs+https://a.example.com", "foo+https://a.example.com"} {
		if err := validateLogSearchURL(bad); err == nil {
			t.Errorf("url %q accepted", bad)
		}
	}
	for _, ok := range []string{"victorialogs+victorialogs/https:vl-server:9428", "loki+loki/loki:3100"} {
		if err := validateLogSearchService(model.UpdateClusterRequest{LogSearchService: strp(ok)}); err != nil {
			t.Errorf("service %q: %v", ok, err)
		}
	}
	for _, bad := range []string{"victorialogs+", "victorialogs+loki+loki/loki:3100", "victorialogs+loki:3100"} {
		if err := validateLogSearchService(model.UpdateClusterRequest{LogSearchService: strp(bad)}); err == nil {
			t.Errorf("service %q accepted", bad)
		}
	}
}

func TestLogStorePrefixRefusalsSayWhy(t *testing.T) {
	for in, want := range map[string]string{
		"victorialogs+": "nothing after",
		"loki+":         "nothing after",
		"victorialogs+loki+https://a.example.com": "only one",
		"loki+loki+https://a.example.com":         "only one",
	} {
		err := validateLogSearchURL(in)
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("url %q: %v, want %q", in, err, want)
		}
		err = validateLogSearchService(model.UpdateClusterRequest{LogSearchService: strp(in)})
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("service %q: %v, want %q", in, err, want)
		}
	}
}

func TestEffectiveLogStoreKind(t *testing.T) {
	prev := logSearchVictoriaLogs
	defer func() { logSearchVictoriaLogs = prev }()
	vl, lk := cluster.LogStoreKindVictoriaLogs, cluster.LogStoreKindLoki
	cases := []struct {
		name   string
		env    bool
		req    model.UpdateClusterRequest
		before *cluster.Meta
		want   string
	}{
		{"env loki", false, model.UpdateClusterRequest{}, nil, lk},
		{"env vl", true, model.UpdateClusterRequest{}, nil, vl},
		{"request url prefix", false, model.UpdateClusterRequest{LogSearchURL: strp("victorialogs+https://a.example.com")}, nil, vl},
		{"stored url prefix", false, model.UpdateClusterRequest{}, &cluster.Meta{LogSearchURL: "victorialogs+https://a.example.com"}, vl},
		{"request url overrides stored", true, model.UpdateClusterRequest{LogSearchURL: strp("loki+https://a.example.com")}, &cluster.Meta{LogSearchURL: "victorialogs+https://a.example.com"}, lk},
		{"cleared url falls to service", false, model.UpdateClusterRequest{LogSearchURL: strp("")}, &cluster.Meta{LogSearchURL: "loki+https://a.example.com", LogSearchService: "victorialogs+ns/s:9428"}, vl},
		{"stored service prefix", false, model.UpdateClusterRequest{}, &cluster.Meta{LogSearchService: "victorialogs+ns/s:9428"}, vl},
		{"url without prefix keeps env, service ignored", true, model.UpdateClusterRequest{}, &cluster.Meta{LogSearchURL: "https://a.example.com", LogSearchService: "loki+ns/s:3100"}, vl},
		{"cleared both falls to env", true, model.UpdateClusterRequest{LogSearchURL: strp(""), LogSearchService: strp("")}, &cluster.Meta{LogSearchURL: "loki+https://a.example.com"}, vl},
	}
	for _, c := range cases {
		logSearchVictoriaLogs = c.env
		if got := effectiveLogStoreKind(c.req, c.before); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
	}
}

func TestTenantIsReadAsTheKindTheClusterEndsUpWith(t *testing.T) {
	prev := logSearchVictoriaLogs
	defer func() { logSearchVictoriaLogs = prev }()
	logSearchVictoriaLogs = false
	vlURL := "victorialogs+https://vl.example.com"
	cases := []struct {
		name   string
		req    model.UpdateClusterRequest
		before *cluster.Meta
		ok     bool
	}{
		{"vl cluster takes 12:34", model.UpdateClusterRequest{LogSearchURL: strp(vlURL), LogSearchTenant: strp("12:34")}, nil, true},
		{"vl cluster refuses team-a", model.UpdateClusterRequest{LogSearchURL: strp(vlURL), LogSearchTenant: strp("team-a")}, nil, false},
		{"no prefix refuses 12:34 under a Loki install", model.UpdateClusterRequest{LogSearchURL: strp("https://l.example.com"), LogSearchTenant: strp("12:34")}, nil, false},
		{"switching to loki with 12:34 kept is refused", model.UpdateClusterRequest{LogSearchURL: strp("loki+https://l.example.com")}, &cluster.Meta{LogSearchURL: vlURL, LogSearchTenant: "12:34"}, false},
		{"switching to vl with a loki tenant kept is refused", model.UpdateClusterRequest{LogSearchURL: strp(vlURL)}, &cluster.Meta{LogSearchURL: "https://l.example.com", LogSearchTenant: "team-a"}, false},
		{"service prefix switches the kind too", model.UpdateClusterRequest{LogSearchService: strp("victorialogs+ns/s:9428")}, &cluster.Meta{LogSearchTenant: "12:34"}, true},
		{"untouched store fields are not looked at", model.UpdateClusterRequest{}, &cluster.Meta{LogSearchTenant: "12:34"}, true},
		{"no tenant, nothing to check", model.UpdateClusterRequest{LogSearchURL: strp(vlURL)}, nil, true},
	}
	for _, c := range cases {
		if err := checkLogSearchTenantAfter(c.req, c.before); (err == nil) != c.ok {
			t.Errorf("%s: err=%v, ok want %v", c.name, err, c.ok)
		}
	}
}
