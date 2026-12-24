package cluster

import "testing"

func TestStoreKeyIgnoresCaseAndTrailingSlash(t *testing.T) {
	a := StoreKey("HTTPS://VM.example:8428/", " team ")
	b := StoreKey("https://vm.example:8428", "team")
	if a == "" || a != b {
		t.Fatalf("%q != %q", a, b)
	}
	if StoreKey("https://vm.example/a", "") == StoreKey("https://vm.example/b", "") {
		t.Error("two paths are one store")
	}
	if StoreKey("https://vm.example", "a") == StoreKey("https://vm.example", "b") {
		t.Error("two tenants are one store")
	}
	if StoreKey("not an address", "") != "" {
		t.Error("a word is a store")
	}
}

func infoWith(id ID, f func(*Info)) Info {
	i := Info{ID: id}
	f(&i)
	return i
}

// A store at one address and tenant that two clusters read, one of them without a value, is unnamed-shared for that one
// alone; each signal on its own.
func TestUnnamedSharedPerSignal(t *testing.T) {
	infos := []Info{
		infoWith("c1", func(i *Info) { i.PrometheusURL, i.PrometheusClusterLabel = "https://vm.example", "c1" }),
		infoWith("c2", func(i *Info) { i.PrometheusURL = "https://vm.example/" }),
		infoWith("c3", func(i *Info) { i.PrometheusURL = "https://other.example" }),
		infoWith("c4", func(i *Info) { i.LogSearchURL = "loki+https://loki.example" }),
		infoWith("c5", func(i *Info) { i.LogSearchURL, i.LogSearchClusterLabel = "https://loki.example", "c5" }),
	}
	metrics := StoreUses(SignalMetrics, infos, nil, "", "")
	logs := StoreUses(SignalLogs, infos, nil, "", "")
	for _, c := range []struct {
		uses []StoreUse
		id   ID
		want bool
	}{
		{metrics, "c1", false}, {metrics, "c2", true}, {metrics, "c3", false},
		{logs, "c4", true}, {logs, "c5", false},
	} {
		var use StoreUse
		for _, u := range c.uses {
			if u.Cluster == c.id {
				use = u
			}
		}
		if got := UnnamedShared(c.uses, use); got != c.want {
			t.Errorf("%s: %v, want %v", c.id, got, c.want)
		}
	}
}

// The install-wide address is what a cluster with no store of its own reads; a Service is never shared.
func TestInstallAddressAndServicesInStoreUses(t *testing.T) {
	infos := []Info{
		infoWith("c1", func(i *Info) { i.PrometheusClusterLabel = "c1" }),
		infoWith("c2", func(i *Info) {}),
		infoWith("c3", func(i *Info) { i.PrometheusService = "monitoring/prom:9090" }),
		infoWith("c4", func(i *Info) { i.PrometheusService = "monitoring/prom:9090" }),
	}
	uses := StoreUses(SignalMetrics, infos, nil, "https://vm.example", "")
	if len(uses) != 2 {
		t.Fatalf("%+v: Services must not be counted, the install's address must", uses)
	}
	for _, u := range uses {
		if want := u.Cluster == "c2"; UnnamedShared(uses, u) != want {
			t.Errorf("%s: unnamed-shared %v", u.Cluster, !want)
		}
	}
	// no one else reads it: a store of one cluster needs no value
	if one := StoreUses(SignalMetrics, infos[1:2], nil, "https://vm.example", ""); UnnamedShared(one, one[0]) {
		t.Error("the only cluster of a store was refused")
	}
}

// A registered store row counts like a column, in its own signal only.
func TestRegisteredStoreRowsAreUses(t *testing.T) {
	infos := []Info{{ID: "c1"}, {ID: "c2"}}
	stores := map[ID][]Store{
		"c1": {{Signal: SignalMetrics, Name: "m", URL: "https://mimir.example", Tenant: "t", ClusterValue: "c1"}},
		"c2": {{Signal: SignalMetrics, Name: "m", URL: "https://mimir.example", Tenant: "t"}, {Signal: SignalLogs, Name: "l", URL: "https://mimir.example", Tenant: "t"}},
	}
	m := StoreUses(SignalMetrics, infos, stores, "", "")
	if len(m) != 2 {
		t.Fatalf("%+v", m)
	}
	for _, u := range m {
		if want := u.Cluster == "c2"; UnnamedShared(m, u) != want {
			t.Errorf("%s: %v", u.Cluster, !want)
		}
	}
	if l := StoreUses(SignalLogs, infos, stores, "", ""); len(l) != 1 || UnnamedShared(l, l[0]) {
		t.Errorf("a log row alone at that address: %+v", l)
	}
}
