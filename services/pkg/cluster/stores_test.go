package cluster

import (
	"slices"
	"strings"
	"testing"
)

func TestValidStoreName(t *testing.T) {
	for _, ok := range []string{"a", "app", "vl-main", "audit2", "0", strings.Repeat("a", 32)} {
		if err := ValidStoreName(ok); err != nil {
			t.Errorf("ValidStoreName(%q) = %v, want nil", ok, err)
		}
	}
	for _, bad := range []string{"", "App", "-a", "a-", "a--b", "a_b", "a.b", "install", strings.Repeat("a", 33), "한글"} {
		if err := ValidStoreName(bad); err == nil {
			t.Errorf("ValidStoreName(%q) = nil, want a refusal", bad)
		}
	}
}

// A store's Secret is never another cluster's, another store's or a cluster's own old one: cluster "prod" with a store
// "eu" and cluster "prod-eu" with its old single store are the two names a plain "-" would have made one.
func TestStoreSecretNamesNeverMeet(t *testing.T) {
	if got, old := StoreSecretName(SignalLogs, "prod", "eu"), LogSearchSecretName("prod-eu"); got == old {
		t.Fatalf("store eu of prod and the old store of prod-eu share the Secret %s", got)
	}
	if got, old := StoreSecretName(SignalTraces, "prod", "eu"), TraceStoreSecretName("prod-eu"); got == old {
		t.Fatalf("trace store eu of prod and the old one of prod-eu share the Secret %s", got)
	}
	seen := map[string]string{}
	for _, id := range []ID{"a", "a-b", "a-b-c", "b"} {
		for _, name := range []string{"b", "b-c", "c", "app"} {
			for _, sig := range []Signal{SignalLogs, SignalTraces} {
				n := StoreSecretName(sig, id, name)
				who := string(sig) + "/" + string(id) + "/" + name
				if other, ok := seen[n]; ok {
					t.Errorf("%s and %s share the Secret %s", who, other, n)
				}
				seen[n] = who
			}
		}
	}
	for _, id := range []ID{"a", "a-b", "a-b-c", "b"} {
		for n, who := range seen {
			if n == LogSearchSecretName(id) || n == TraceStoreSecretName(id) || n == PrometheusSecretName(id) || n == SecretName(id) {
				t.Errorf("%s has the Secret %s, which is cluster %s's old one", who, n, id)
			}
		}
	}
}

func TestSplitStoreKind(t *testing.T) {
	cases := []struct {
		signal     Signal
		in         string
		kind, rest string
	}{
		{SignalLogs, "https://loki.example", "", "https://loki.example"},
		{SignalLogs, "loki+https://loki.example", "loki", "https://loki.example"},
		{SignalLogs, "victorialogs+mon/vl:9428", "victorialogs", "mon/vl:9428"},
		{SignalLogs, "loki+", "loki", ""},
		{SignalLogs, "loki+victorialogs+x", "", ""},
		{SignalTraces, "tempo+https://t.example", "tempo", "https://t.example"},
		{SignalTraces, "jaeger+tempo+x", "", ""},
		{SignalTraces, "https://t.example", "", "https://t.example"},
	}
	for _, c := range cases {
		kind, rest := splitStoreKind(c.signal, c.in)
		if kind != c.kind || rest != c.rest {
			t.Errorf("splitStoreKind(%s, %q) = %q, %q; want %q, %q", c.signal, c.in, kind, rest, c.kind, c.rest)
		}
	}
}

// The old column keeps the address behind the kind's prefix, as the release before reads it back.
func TestStoreLegacyValueRoundTrips(t *testing.T) {
	for _, s := range []Store{
		{Signal: SignalLogs, Kind: "", URL: "https://loki.example"},
		{Signal: SignalLogs, Kind: LogStoreKindVictoriaLogs, URL: "https://vl.example"},
		{Signal: SignalTraces, Kind: TraceStoreKindJaeger, URL: "https://j.example"},
	} {
		kind, rest := splitStoreKind(s.Signal, s.legacyValue(s.URL))
		if kind != s.Kind || rest != s.URL {
			t.Errorf("%+v went to the old column and came back as %q, %q", s, kind, rest)
		}
	}
}

func TestStoreKindsOfASignal(t *testing.T) {
	if got := StoreKinds(SignalLogs); len(got) != 2 {
		t.Errorf("log store kinds = %v", got)
	}
	if got := StoreKinds(SignalTraces); len(got) != 3 {
		t.Errorf("trace store kinds = %v", got)
	}
	if got := StoreKinds(SignalMetrics); len(got) != 1 || got[0] != StoreKindPrometheus {
		t.Errorf("metrics store kinds = %v", got)
	}
	if got := StoreKinds(SignalProfiles); len(got) != 1 || got[0] != StoreKindPyroscope {
		t.Errorf("profiles store kinds = %v", got)
	}
	// the profile reads know Parca; no store can be saved as one until StoreKinds lists it
	if slices.Contains(StoreKinds(SignalProfiles), StoreKindParca) {
		t.Error("a Parca store can be registered")
	}
	if got := StoreKinds("events"); got != nil {
		t.Errorf("an unknown signal has kinds %v", got)
	}
	if Signal("events").Valid() || !SignalMetrics.Valid() || !SignalProfiles.Valid() {
		t.Error("Signal.Valid is wrong")
	}
}

// The Secret of a profiles store is named as the other signals' are: the signal, the cluster and the store, joined by
// "--", so it is never another signal's, another store's or the cluster's own old Secret.
func TestStoreSecretNameOfEachSignal(t *testing.T) {
	for signal, want := range map[Signal]string{
		SignalLogs:     "cluster-logsearch-c1--main",
		SignalTraces:   "cluster-tracestore-c1--main",
		SignalMetrics:  "cluster-prometheus-c1--main",
		SignalProfiles: "cluster-profilestore-c1--main",
	} {
		if got := StoreSecretName(signal, "c1", "main"); got != want {
			t.Errorf("%s: %q, want %q", signal, got, want)
		}
	}
}

// The old columns of a metrics store never had a kind prefix, and a read of them is the one kind prometheus.
func TestMetricsOldColumnsHaveNoKindPrefix(t *testing.T) {
	s := Store{Signal: SignalMetrics, Kind: StoreKindPrometheus}
	if got := s.legacyValue("https://prom.example"); got != "https://prom.example" {
		t.Errorf("legacy value of a metrics store = %q", got)
	}
	if kind, rest := splitStoreKind(SignalMetrics, "monitoring/prometheus:9090"); kind != StoreKindPrometheus || rest != "monitoring/prometheus:9090" {
		t.Errorf("split = %q, %q", kind, rest)
	}
	l := Store{Signal: SignalLogs, Kind: "loki"}
	if got := l.legacyValue("https://loki.example"); got != "loki+https://loki.example" {
		t.Errorf("a log store's legacy value changed: %q", got)
	}
}

// A patch of a Prometheus column touches the stores, so it takes the old columns in first as a patch of the other
// signals' columns does.
func TestAPatchOfAPrometheusColumnTouchesTheStores(t *testing.T) {
	v := "x"
	for name, p := range map[string]MetaPatch{
		"url": {PrometheusURL: &v}, "service": {PrometheusService: &v}, "auth": {PrometheusAuthSecretName: &v},
		"tenant": {PrometheusTenant: &v}, "label": {PrometheusClusterLabel: &v},
	} {
		if !p.storesTouched() {
			t.Errorf("a patch of prometheus %s does not touch the stores", name)
		}
	}
	if (MetaPatch{DisplayName: &v}).storesTouched() {
		t.Error("a patch of the display name touches the stores")
	}
}
