package cluster

import "testing"

func sameKey(a, at, b, bt string) bool { return sameStore(StoreKey(a, at), StoreKey(b, bt)) }

// The same store written another way is one store; a different one is not.
func TestStoreKeyFormsOfOneStore(t *testing.T) {
	same := [][4]string{
		{"http://loki:80", "", "http://loki", ""},
		{"https://Loki.example:443/", "", "https://loki.example", ""},
		{"http://localhost:3100", "", "http://127.0.0.1:3100", ""},
		{"http://[::1]:3100", "", "http://localhost:3100/", ""},
		{"http://loki.example.:3100", "", "http://loki.example:3100", ""},
		{"https://mimir.example", "c1|c2", "https://mimir.example", "c2"},
		{"https://mimir.example", "c1|c2", "https://mimir.example", " c1 | c3"},
	}
	for _, c := range same {
		if !sameKey(c[0], c[1], c[2], c[3]) {
			t.Errorf("%v are one store", c)
		}
	}
	different := [][4]string{
		{"http://loki:8080", "", "http://loki", ""},
		{"https://loki:80", "", "https://loki", ""},
		{"http://loki", "", "https://loki", ""},
		{"http://localhost:3100", "", "http://localhost:3101", ""},
		{"https://mimir.example", "c1|c2", "https://mimir.example", "c3"},
		{"https://mimir.example", "c1", "https://mimir.example", ""},
		{"http://loki/a", "", "http://loki/b", ""},
	}
	for _, c := range different {
		if sameKey(c[0], c[1], c[2], c[3]) {
			t.Errorf("%v are two stores", c)
		}
	}
}

// The forms of a Kubernetes Service's name, and an explicit default port, are one store; another namespace, another
// Service, an IP address or another DNS name are not.
func TestServiceNameFormsAreOneStore(t *testing.T) {
	t.Setenv("POD_NAMESPACE", "monitoring")
	forms := []string{
		"http://loki:3100", "http://loki.monitoring:3100", "http://loki.monitoring.svc:3100",
		"http://loki.monitoring.svc.cluster.local:3100", "http://Loki.Monitoring.svc.cluster.local.:3100/",
	}
	for _, f := range forms[1:] {
		if !sameKey(forms[0], "", f, "") {
			t.Errorf("%s and %s are one store", forms[0], f)
		}
	}
	if !sameKey("http://loki.monitoring.svc.cluster.local", "", "http://loki:80", "") {
		t.Error("an explicit port 80 is the default port")
	}
	for _, other := range []string{"http://loki.other:3100", "http://promtail:3100", "http://10.1.2.3:3100", "http://loki.example.com:3100"} {
		if sameKey(forms[0], "", other, "") {
			t.Errorf("%s is not %s", other, forms[0])
		}
	}
	t.Setenv("POD_NAMESPACE", "")
	if sameKey("http://loki:3100", "", "http://loki.monitoring:3100", "") {
		t.Error("a bare name cannot be placed without the install's namespace")
	}
}

// A federated tenant that overlaps another cluster's tenant is a shared store.
func TestAFederatedTenantIsASharedStore(t *testing.T) {
	infos := []Info{
		infoWith("c1", func(i *Info) {
			i.PrometheusURL, i.PrometheusTenant, i.PrometheusClusterLabel = "https://mimir.example", "c1", "c1"
		}),
		infoWith("c2", func(i *Info) { i.PrometheusURL, i.PrometheusTenant = "https://mimir.example:443", "c1|c2" }),
	}
	uses := StoreUses(SignalMetrics, infos, nil, "", "")
	for _, u := range uses {
		if u.Cluster == "c2" && !UnnamedShared(uses, u) {
			t.Error("c2 reads tenant c1 with no value and is not seen")
		}
	}
}

// A cluster that reads a store alone with no value is the one a second cluster there would refuse.
func TestNewlyRefusedIsTheUnnamedReaderThatHasTheStoreAlone(t *testing.T) {
	infos := []Info{
		infoWith("c1", func(i *Info) { i.PrometheusURL = "https://vm.example" }),
		infoWith("c2", func(i *Info) { i.PrometheusURL, i.PrometheusClusterLabel = "https://vm.example", "c2" }),
		infoWith("c3", func(i *Info) { i.PrometheusURL = "https://other.example" }),
	}
	// c1 and c2 already share: nothing is newly refused by c4 at that address
	uses := StoreUses(SignalMetrics, infos, nil, "", "")
	if got := NewlyRefused(uses, StoreUse{Cluster: "c4", Signal: SignalMetrics, Key: StoreKey("https://vm.example", "")}); len(got) != 0 {
		t.Errorf("c1 is refused already: %v", got)
	}
	got := NewlyRefused(uses, StoreUse{Cluster: "c4", Signal: SignalMetrics, Key: StoreKey("https://other.example", "")})
	if len(got) != 1 || got[0] != "c3" {
		t.Errorf("c3 reads the store alone with no value: %v", got)
	}
	if got := NewlyRefused(uses, StoreUse{Cluster: "c3", Signal: SignalMetrics, Key: StoreKey("https://other.example", "")}); len(got) != 0 {
		t.Errorf("a cluster is not refused by itself: %v", got)
	}
}

// The install's log store is read by every cluster it lists, each by its value, whether or not the cluster also has a log
// store of its own: the install's store holds its data and is read by ?source=install.
func TestInstallLogUses(t *testing.T) {
	t.Setenv("LOG_SEARCH_ENABLED", "true")
	t.Setenv("LOG_SEARCH_URL", "http://loki:3100/")
	t.Setenv("LOG_SEARCH_CLUSTERS", "c1=c1,c2=c2,c3=c3")
	uses := AddInstallLogUses(nil, InstallStoresFromEnv(), nil)
	if len(uses) != 3 || uses[0].Cluster != "c1" || uses[2].Cluster != "c3" || !uses[0].Named {
		t.Fatalf("uses %+v", uses)
	}
	t.Setenv("LOG_SEARCH_LABEL_CLUSTER", "")
	for _, u := range AddInstallLogUses(nil, InstallStoresFromEnv(), nil) {
		if u.Named {
			t.Errorf("%s names itself in a store with no label", u.Cluster)
		}
	}
	t.Setenv("LOG_SEARCH_ENABLED", "false")
	if got := AddInstallLogUses(nil, InstallStoresFromEnv(), nil); len(got) != 0 {
		t.Errorf("log search is off: %+v", got)
	}
}

// A VictoriaLogs tenant is one tenant however it is written.
func TestVictoriaLogsTenantFormsAreOneStore(t *testing.T) {
	const vl = LogStoreKindVictoriaLogs
	for _, c := range [][2]string{{"1", "1:0"}, {"01", "1"}, {"7:3", "07:03"}, {"", "0"}, {"", "0:0"}, {" ", "00"}} {
		if !sameStore(KeyOf(SignalLogs, vl, "http://vl:9428", c[0]), KeyOf(SignalLogs, vl, "http://vl:9428", c[1])) {
			t.Errorf("tenants %q and %q are one", c[0], c[1])
		}
	}
	for _, c := range [][2]string{{"1", "1:1"}, {"1", "2"}, {"", "0:1"}} {
		if sameStore(KeyOf(SignalLogs, vl, "http://vl:9428", c[0]), KeyOf(SignalLogs, vl, "http://vl:9428", c[1])) {
			t.Errorf("tenants %q and %q are two", c[0], c[1])
		}
	}
	// a Loki tenant is a string: "01" and "1" are two tenants there, and so is a metrics tenant
	for _, kind := range []string{LogStoreKindLoki, ""} {
		if sameStore(KeyOf(SignalLogs, kind, "http://loki:3100", "1"), KeyOf(SignalLogs, kind, "http://loki:3100", "01")) {
			t.Errorf("kind %q: Loki tenants 1 and 01 are two", kind)
		}
	}
	if sameStore(KeyOf(SignalMetrics, "", "http://m:9009", "1"), KeyOf(SignalMetrics, "", "http://m:9009", "01")) {
		t.Error("a metrics tenant is not read as a VictoriaLogs one")
	}
	// no kind is the install's backend
	t.Setenv("LOG_SEARCH_BACKEND", "victorialogs")
	if !sameStore(KeyOf(SignalLogs, "", "http://vl:9428", "1"), KeyOf(SignalLogs, "", "http://vl:9428", "1:0")) {
		t.Error("a store with no kind is of the install's backend")
	}
}

// What a string shows to be one address is one: a leading zero of a port, the forms of an IPv6 address, an IPv4 address
// in an IPv6 one and the percent-encoding of the path.
func TestAddressFormsOfOneStoreAreOneStore(t *testing.T) {
	same := [][2]string{
		{"http://loki:03100", "http://loki:3100"},
		{"http://loki:080", "http://loki"},
		{"https://loki:0443/", "https://loki"},
		{"http://[fd00::0a]:3100", "http://[fd00::a]:3100"},
		{"http://[FD00::A]:3100", "http://[fd00::a]:3100"},
		{"http://[0:0:0:0:0:0:0:1]:3100", "http://localhost:3100"},
		{"http://[::ffff:10.0.0.1]:3100", "http://10.0.0.1:3100"},
		{"http://loki.example/%6Coki", "http://loki.example/loki"},
		{"http://loki.example/a%2Fb", "http://loki.example/a/b"},
	}
	for _, c := range same {
		if !sameKey(c[0], "", c[1], "") {
			t.Errorf("%s and %s are one store", c[0], c[1])
		}
	}
	for _, c := range [][2]string{{"http://loki:3101", "http://loki:3100"}, {"http://[fd00::a]:3100", "http://[fd00::b]:3100"}, {"http://loki.example/a", "http://loki.example/b"}} {
		if sameKey(c[0], "", c[1], "") {
			t.Errorf("%s and %s are two stores", c[0], c[1])
		}
	}
}

// The install's missing label name is the missing name of the install's kind of store only: a store of the other kind reads
// with its own default names, and a cluster's own label name for the kind is a name too.
func TestTheInstallsMissingLabelNameIsNoNameForTheInstallsKindAloneAndNotOfAClusterWithItsOwn(t *testing.T) {
	t.Setenv("LOG_SEARCH_ENABLED", "true")
	t.Setenv("LOG_SEARCH_URL", "")
	t.Setenv("LOG_SEARCH_LABEL_CLUSTER", "")
	t.Setenv("LOG_SEARCH_BACKEND", "loki")
	own := `{"logs":{"kind":"loki","cluster":"my_cluster"}}`
	ownOtherKind := `{"logs":{"kind":"victorialogs","cluster":"my.cluster"}}`
	infos := []Info{
		infoWith("plain", func(i *Info) { i.LogSearchURL, i.LogSearchClusterLabel = "http://loki.example", "plain" }),
		infoWith("other", func(i *Info) {
			i.LogSearchURL, i.LogSearchClusterLabel = "victorialogs+http://vl.example:9428", "other"
		}),
		infoWith("own", func(i *Info) {
			i.LogSearchURL, i.LogSearchClusterLabel, i.LabelNames = "http://loki.example", "own", own
		}),
		infoWith("ownvl", func(i *Info) {
			i.LogSearchURL, i.LogSearchClusterLabel, i.LabelNames = "http://loki.example", "ownvl", ownOtherKind
		}),
	}
	named := map[ID]bool{}
	for _, u := range AddInstallLogUses(StoreUses(SignalLogs, infos, nil, "", ""), InstallStoresFromEnv(), infos) {
		named[u.Cluster] = u.Named
	}
	want := map[ID]bool{"plain": false, "other": true, "own": true, "ownvl": false}
	for id, w := range want {
		if named[id] != w {
			t.Errorf("%s: names itself %v, want %v", id, named[id], w)
		}
	}
}

// With no cluster label name in the install, a value in a registered store names no cluster in a read of it, and the
// save side counts it so too.
func TestWithNoLabelNameAValueIsNoNameInTheUses(t *testing.T) {
	infos := []Info{infoWith("c1", func(i *Info) { i.LogSearchURL, i.LogSearchClusterLabel = "http://loki.example", "c1" })}
	t.Setenv("LOG_SEARCH_ENABLED", "true")
	t.Setenv("LOG_SEARCH_URL", "")
	uses := AddInstallLogUses(StoreUses(SignalLogs, infos, nil, "", ""), InstallStoresFromEnv(), infos)
	if len(uses) != 1 || !uses[0].Named {
		t.Fatalf("with the default label a value names the cluster: %+v", uses)
	}
	t.Setenv("LOG_SEARCH_LABEL_CLUSTER", "")
	uses = AddInstallLogUses(StoreUses(SignalLogs, infos, nil, "", ""), InstallStoresFromEnv(), infos)
	if len(uses) != 1 || uses[0].Named {
		t.Fatalf("with no label a value names no cluster: %+v", uses)
	}
}

// The install's log store lists clusters by value: the value names the cluster in a read of it by the same rule as a
// cluster's own store's: not with no install label name, unless the cluster has a label name of its own of that kind.
func TestInstallLogUsesNameAClusterByTheSameRuleAsItsOwnStores(t *testing.T) {
	t.Setenv("LOG_SEARCH_ENABLED", "true")
	t.Setenv("LOG_SEARCH_BACKEND", "loki")
	t.Setenv("LOG_SEARCH_URL", "http://loki.invalid:3100")
	t.Setenv("LOG_SEARCH_LABEL_CLUSTER", "")
	t.Setenv("LOG_SEARCH_CLUSTERS", "plain=a,own=b,ownvl=c,novalue")
	infos := []Info{
		{ID: "plain"},
		{ID: "own", LabelNames: `{"logs":{"kind":"loki","cluster":"my_cluster"}}`},
		{ID: "ownvl", LabelNames: `{"logs":{"kind":"victorialogs","cluster":"my.cluster"}}`},
		{ID: "novalue", LabelNames: `{"logs":{"kind":"loki","cluster":"my_cluster"}}`},
	}
	named := map[ID]bool{}
	for _, u := range AddInstallLogUses(nil, InstallStoresFromEnv(), infos) {
		named[u.Cluster] = u.Named
	}
	want := map[ID]bool{"plain": false, "own": true, "ownvl": false, "novalue": false}
	for id, w := range want {
		if named[id] != w {
			t.Errorf("%s: names itself in the install's store %v, want %v", id, named[id], w)
		}
	}
}

// A cluster's own cluster label name is a name only where a read takes it: one that is the install's namespace, pod or
// container label of the kind is ignored by the read, so the save side counts it as none.
func TestAnOwnLabelNameThatCollidesWithTheInstallsIsNoName(t *testing.T) {
	t.Setenv("LOG_SEARCH_BACKEND", "loki")
	t.Setenv("LOG_SEARCH_LABEL_NAMESPACE", "ns_label")
	for _, c := range []struct {
		names, kind string
		want        bool
	}{
		{`{"logs":{"kind":"loki","cluster":"my_cluster"}}`, "loki", true},
		{`{"logs":{"kind":"loki","cluster":"ns_label"}}`, "loki", false},
		{`{"logs":{"kind":"loki","cluster":"k8s_pod_name"}}`, "loki", false},
		{`{"logs":{"kind":"loki","cluster":"k8s_container_name"}}`, "loki", false},
		{`{"logs":{"kind":"victorialogs","cluster":"my.cluster"}}`, "victorialogs", true},
		{`{"logs":{"kind":"victorialogs","cluster":"k8s.namespace.name"}}`, "victorialogs", false},
		{`{"logs":{"kind":"victorialogs","cluster":"k8s_namespace_name"}}`, "victorialogs", true},
		{`{"logs":{"kind":"loki","cluster":"my_cluster"}}`, "victorialogs", false},
		{``, "loki", false},
	} {
		if got := LogOwnLabel(c.names, c.kind); got != c.want {
			t.Errorf("%s as %s: own name %v, want %v", c.names, c.kind, got, c.want)
		}
	}
}

// One address read as two kinds of store is one store when either kind's reading of the two tenants makes them one: a
// VictoriaLogs install and a loki+ column with no tenant are not told apart by the empty string and 0:0.
func TestOneAddressOfTwoKindsIsOneStoreWhenEitherReadingSaysSo(t *testing.T) {
	t.Setenv("LOG_SEARCH_BACKEND", "loki")
	const addr = "http://store.invalid:9428"
	same := [][2]string{{"", ""}, {"0:0", ""}, {"0", ""}, {"00", ""}, {" ", ""}, {"", "0"}, {"7", "7"}, {"abc", "abc"}}
	for _, c := range same {
		vl := UseOf("c1", SignalLogs, LogStoreKindVictoriaLogs, addr, c[0], true)
		loki := UseOf("c2", SignalLogs, LogStoreKindLoki, addr, c[1], false)
		if !sameUse(vl, loki) || !sameUse(loki, vl) {
			t.Errorf("victorialogs tenant %q and loki tenant %q are one store", c[0], c[1])
		}
		if got := SharedWith([]StoreUse{vl}, loki); len(got) != 1 {
			t.Errorf("victorialogs tenant %q and loki tenant %q: shared with %v", c[0], c[1], got)
		}
	}
	for _, c := range [][2]string{{"1", ""}, {"", "7"}, {"0:1", ""}, {"7", "8"}} {
		vl := UseOf("c1", SignalLogs, LogStoreKindVictoriaLogs, addr, c[0], true)
		loki := UseOf("c2", SignalLogs, LogStoreKindLoki, addr, c[1], false)
		if sameUse(vl, loki) {
			t.Errorf("victorialogs tenant %q and loki tenant %q are two stores", c[0], c[1])
		}
	}
	// the same kind keeps its own reading: Loki "" and "0" are two tenants
	a := UseOf("c1", SignalLogs, LogStoreKindLoki, addr, "", true)
	b := UseOf("c2", SignalLogs, LogStoreKindLoki, addr, "0", false)
	if sameUse(a, b) {
		t.Error("two Loki stores read their tenants as strings")
	}
	// another address is another store whatever the tenants
	if sameUse(UseOf("c1", SignalLogs, LogStoreKindVictoriaLogs, addr, "", true), UseOf("c2", SignalLogs, LogStoreKindLoki, "http://other.invalid:9428", "", false)) {
		t.Error("another address is another store")
	}
}
