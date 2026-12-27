package handler

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func okStore() cluster.Store {
	return cluster.Store{Signal: cluster.SignalLogs, Name: "app", Kind: cluster.LogStoreKindLoki, URL: "https://loki.example"}
}

func TestCheckStoreAcceptsEachKindWithItsAddress(t *testing.T) {
	for _, s := range []cluster.Store{
		okStore(),
		{Signal: cluster.SignalLogs, Name: "vl", Kind: cluster.LogStoreKindVictoriaLogs, URL: "https://vl.example", Tenant: "1:2"},
		{Signal: cluster.SignalLogs, Name: "svc", Kind: cluster.LogStoreKindLoki, Service: "mon/loki:3100", Tenant: "team-a", ClusterValue: "prod"},
		{Signal: cluster.SignalTraces, Name: "tempo", Kind: cluster.TraceStoreKindTempo, URL: "https://t.example", ClusterValue: "prod", Tenant: "team"},
		{Signal: cluster.SignalTraces, Name: "jaeger", Kind: cluster.TraceStoreKindJaeger, Service: "mon/jaeger:16686", ClusterValue: "prod"},
		{Signal: cluster.SignalTraces, Name: "vt", Kind: cluster.TraceStoreKindVictoriaTraces, URL: "https://vt.example", ClusterValue: "prod", Tenant: "7"},
		{Signal: cluster.SignalMetrics, Name: "mimir", Kind: cluster.StoreKindPrometheus, URL: "https://mimir.example", ClusterValue: "prod", Tenant: "team-a|team-b"},
		{Signal: cluster.SignalMetrics, Name: "svc", Kind: cluster.StoreKindPrometheus, Service: "monitoring/vmselect:8481/select/0/prometheus"},
		{Signal: cluster.SignalProfiles, Name: "pyro", Kind: cluster.StoreKindPyroscope, URL: "https://pyro.example", Tenant: "team", ClusterValue: "prod"},
	} {
		if err := checkStore(s, true, storeNeeds{}); err != nil {
			t.Errorf("%s %s: %v", s.Signal, s.Name, err)
		}
	}
}

func TestCheckStoreRefusals(t *testing.T) {
	with := func(f func(*cluster.Store)) cluster.Store {
		s := okStore()
		f(&s)
		return s
	}
	cases := []struct {
		name  string
		store cluster.Store
		needs storeNeeds
		want  string
	}{
		{"metrics kind", with(func(s *cluster.Store) { s.Signal = cluster.SignalMetrics }), storeNeeds{}, "kind: one of prometheus"},
		{"metrics service", cluster.Store{Signal: cluster.SignalMetrics, Name: "m", Kind: "prometheus", Service: "no-slash"}, storeNeeds{}, "service"},
		{"metrics tenant", cluster.Store{Signal: cluster.SignalMetrics, Name: "m", Kind: "prometheus", URL: "https://m.example", Tenant: "a b"}, storeNeeds{}, "tenant: at most 150"},
		{"metrics Service + cluster_value", cluster.Store{Signal: cluster.SignalMetrics, Name: "m", Kind: "prometheus", Service: "monitoring/thanos-query:9090", ClusterValue: "alpha"}, storeNeeds{}, "cluster_value: a metrics store named as a Service"},
		{"metrics Service + tenant", cluster.Store{Signal: cluster.SignalMetrics, Name: "m", Kind: "prometheus", Service: "monitoring/thanos-query:9090", Tenant: "team-a"}, storeNeeds{}, "tenant: a metrics store named as a Service"},
		{"metrics service with a header", cluster.Store{Signal: cluster.SignalMetrics, Name: "m", Kind: "prometheus", Service: "monitoring/prom:9090"}, storeNeeds{hasAuth: true}, "sends no Authorization header"},
		{"profiles kind", cluster.Store{Signal: cluster.SignalProfiles, Name: "p", Kind: "tempo", URL: "https://p.example"}, storeNeeds{}, "kind: one of pyroscope, parca"},
		{"parca tenant", cluster.Store{Signal: cluster.SignalProfiles, Name: "p", Kind: cluster.StoreKindParca, URL: "https://p.example", ClusterValue: "c", Tenant: "team"}, storeNeeds{}, "tenant: Parca takes no tenant"},
		{"profiles without a cluster value", cluster.Store{Signal: cluster.SignalProfiles, Name: "p", Kind: "pyroscope", URL: "https://p.example"}, storeNeeds{}, "cluster_value: required for a profile store"},
		{"profiles by a Service", cluster.Store{Signal: cluster.SignalProfiles, Name: "p", Kind: "pyroscope", Service: "mon/pyroscope:4040", ClusterValue: "c"}, storeNeeds{}, "service: a profile store is read by its URL"},
		{"signal", with(func(s *cluster.Store) { s.Signal = "events" }), storeNeeds{}, "signal"},
		{"name", with(func(s *cluster.Store) { s.Name = "install" }), storeNeeds{}, "install"},
		{"name case", with(func(s *cluster.Store) { s.Name = "App" }), storeNeeds{}, "name"},
		{"kind", with(func(s *cluster.Store) { s.Kind = "tempo" }), storeNeeds{}, "kind: one of loki, victorialogs"},
		{"no kind", with(func(s *cluster.Store) { s.Kind = "" }), storeNeeds{}, "kind"},
		{"trace kind", cluster.Store{Signal: cluster.SignalTraces, Name: "t", Kind: "loki", URL: "https://t.example", ClusterValue: "c"}, storeNeeds{}, "kind: one of tempo"},
		{"both", with(func(s *cluster.Store) { s.Service = "mon/loki:3100" }), storeNeeds{}, "not both"},
		{"neither", with(func(s *cluster.Store) { s.URL = "" }), storeNeeds{}, "needs a URL or a Service"},
		{"url with credentials", with(func(s *cluster.Store) { s.URL = "https://u:p@loki.example" }), storeNeeds{}, "url: put credentials in auth"},
		{"url with a prefix", with(func(s *cluster.Store) { s.URL = "loki+https://loki.example" }), storeNeeds{}, "url"},
		{"metadata address", with(func(s *cluster.Store) { s.URL = "http://169.254.169.254/" }), storeNeeds{}, "url"},
		{"service", with(func(s *cluster.Store) { s.URL = ""; s.Service = "no-slash" }), storeNeeds{}, "service"},
		{"service with a header", with(func(s *cluster.Store) { s.URL = ""; s.Service = "mon/loki:3100" }), storeNeeds{hasAuth: true}, "sends no Authorization header"},
		{"loki tenant", with(func(s *cluster.Store) { s.Tenant = "a b" }), storeNeeds{}, "tenant: at most 150"},
		{"victorialogs tenant", cluster.Store{Signal: cluster.SignalLogs, Name: "v", Kind: "victorialogs", URL: "https://v.example", Tenant: "team"}, storeNeeds{}, "tenant: VictoriaLogs takes"},
		{"jaeger tenant", cluster.Store{Signal: cluster.SignalTraces, Name: "j", Kind: "jaeger", URL: "https://j.example", Tenant: "team", ClusterValue: "c"}, storeNeeds{}, "Jaeger takes no tenant"},
		{"cluster value", with(func(s *cluster.Store) { s.ClusterValue = "a b" }), storeNeeds{}, "cluster_value: letters"},
		{"trace cluster value", cluster.Store{Signal: cluster.SignalTraces, Name: "t", Kind: "tempo", URL: "https://t.example"}, storeNeeds{}, "cluster_value: required"},
		{"display name", with(func(s *cluster.Store) { s.DisplayName = strings.Repeat("x", 1000) }), storeNeeds{}, "display_name"},
	}
	for _, c := range cases {
		err := checkStore(c.store, true, c.needs)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v, want a refusal with %q", c.name, err, c.want)
		}
		if err != nil && strings.Contains(err.Error(), "log_search_tenant") {
			t.Errorf("%s: the message names the old field: %v", c.name, err)
		}
	}
}

// A log store a migrated unprefixed value made has no kind; it keeps that until the request names one, and a new store
// never gets to have none.
func TestCheckStoreNoKindIsOnlyForAnUntouchedMigratedLogStore(t *testing.T) {
	s := okStore()
	s.Kind = ""
	if err := checkStore(s, false, storeNeeds{allowNoKind: true}); err != nil {
		t.Errorf("a migrated log store kept as it is: %v", err)
	}
	if err := checkStore(s, true, storeNeeds{}); err == nil {
		t.Error("a new log store with no kind was accepted")
	}
	s.Signal, s.ClusterValue = cluster.SignalTraces, "c"
	if err := checkStore(s, false, storeNeeds{allowNoKind: true}); err == nil {
		t.Error("a trace store with no kind was accepted")
	}
}

// A store's audit row has the name, the kind, the host and the flags, and no header, no secret name, no path or query.
func TestStoreAuditRowHoldsNoSecretNoPath(t *testing.T) {
	s := cluster.Store{Signal: cluster.SignalLogs, Name: "app", Kind: "loki", URL: "https://loki.example:3100/loki/api?token=x", Tenant: "t",
		AuthSecretName: "cluster-logsearch-prod--app", AuthHeader: "Bearer secret-value", IsDefault: true}
	raw, err := json.Marshal(auditOfStore(s, "set"))
	if err != nil {
		t.Fatal(err)
	}
	row := string(raw)
	for _, leak := range []string{"secret-value", "cluster-logsearch", "token=x", "/loki/api"} {
		if strings.Contains(row, leak) {
			t.Errorf("the audit row holds %q: %s", leak, row)
		}
	}
	for _, want := range []string{`"host":"loki.example:3100"`, `"name":"app"`, `"auth":true`, `"auth_change":"set"`, `"is_default":true`} {
		if !strings.Contains(row, want) {
			t.Errorf("the audit row lacks %s: %s", want, row)
		}
	}
	if asAudit(nil) != nil {
		t.Error("no audit body is not nil")
	}
}

// What the stores API lists does not hold the header or the Secret's name.
func TestStoreJSONHoldsNoHeaderNoSecretName(t *testing.T) {
	raw, err := json.Marshal(cluster.Store{Signal: cluster.SignalLogs, Name: "app", AuthSecretName: "cluster-logsearch-prod--app", AuthHeader: "Bearer secret-value", HasAuth: true})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "secret-value") || strings.Contains(string(raw), "cluster-logsearch") || !strings.Contains(string(raw), `"auth":true`) {
		t.Errorf("a store as JSON: %s", raw)
	}
}
