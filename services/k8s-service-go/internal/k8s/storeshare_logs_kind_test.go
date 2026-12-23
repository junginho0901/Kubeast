package k8s

import (
	"errors"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A VictoriaLogs read with no tenant sends no header, which the store reads as tenant 0:0: a cluster with no tenant and one
// with tenant 0 read one store, so the one with no value is refused as soon as the install's clusters read it by value.
func TestAVictoriaLogsStoreWithNoTenantIsTenantZeroZero(t *testing.T) {
	const addr = "http://vl.invalid:9428"
	t.Setenv("LOG_SEARCH_BACKEND", "victorialogs")
	setLogInstall(t, addr, "c1=c1,c2=c2", nil)
	for _, tenant := range []string{"0", "0:0", "00"} {
		reg := logClusters("", nil)
		for _, id := range []cluster.ID{"c1", "c2", "c3"} {
			reg.clusters[id] = extCluster(id)
		}
		c3 := reg.clusters["c3"]
		c3.LogSearchURL, c3.LogSearchTenant = addr, tenant
		reg.clusters["c3"] = c3
		s := newTestService(t, reg)
		sr := logSearcherOf(t, s)
		if err := logsOf(t, sr, "c3"); !errors.Is(err, cluster.ErrSharedStoreNoValue) {
			t.Errorf("tenant %q with no value at the install's store, which has none: %v", tenant, err)
		}
		if err := logsOf(t, sr, "c1"); errors.Is(err, cluster.ErrSharedStoreNoValue) {
			t.Errorf("c1 names itself in the store: %v", err)
		}
	}
	// another tenant is another store
	reg := logClusters("", nil)
	for _, id := range []cluster.ID{"c1", "c2", "c3"} {
		reg.clusters[id] = extCluster(id)
	}
	c3 := reg.clusters["c3"]
	c3.LogSearchURL, c3.LogSearchTenant = addr, "7"
	reg.clusters["c3"] = c3
	if err := logsOf(t, logSearcherOf(t, newTestService(t, reg)), "c3"); errors.Is(err, cluster.ErrSharedStoreNoValue) {
		t.Errorf("tenant 7 is not the install's tenant: %v", err)
	}
}

// A loki+ column at the address of a VictoriaLogs install, with no tenant or tenant 0, reads the store the install's
// clusters read by value: the two kinds' readings of the tenant make it one store, so the read with no value is refused.
func TestALokiColumnAtAVictoriaLogsInstallsAddressIsTheSameStore(t *testing.T) {
	const addr = "http://vl.invalid:9428"
	t.Setenv("LOG_SEARCH_BACKEND", "victorialogs")
	setLogInstall(t, addr, "c1=c1,c2=c2", nil)
	for _, c := range []struct {
		tenant  string
		refused bool
	}{{"", true}, {"0", true}, {"0:0", true}, {"7", false}} {
		reg := logClusters("", nil)
		for _, id := range []cluster.ID{"c1", "c2", "c3"} {
			reg.clusters[id] = extCluster(id)
		}
		c3 := reg.clusters["c3"]
		c3.LogSearchURL, c3.LogSearchTenant = "loki+"+addr, c.tenant
		reg.clusters["c3"] = c3
		sr := logSearcherOf(t, newTestService(t, reg))
		if err := logsOf(t, sr, "c3"); errors.Is(err, cluster.ErrSharedStoreNoValue) != c.refused {
			t.Errorf("loki+ column with tenant %q: refused=%v, want %v (%v)", c.tenant, !c.refused, c.refused, err)
		}
	}
}

// A loki+ column keeps its tenant as a string under a VictoriaLogs install: tenants 1 and 01 are two Loki stores, so the
// read of the one with no value is not refused. A search that lost the column's kind would read both as VictoriaLogs'
// tenant 1 and refuse it.
func TestALokiColumnKeepsItsTenantAsAStringUnderAVictoriaLogsInstall(t *testing.T) {
	const addr = "loki+http://loki.invalid:3100"
	t.Setenv("LOG_SEARCH_BACKEND", "victorialogs")
	setLogInstall(t, "", "", nil)
	reg := logClusters("", nil)
	for _, id := range []cluster.ID{"c1", "c2"} {
		reg.clusters[id] = extCluster(id)
	}
	c1, c2 := reg.clusters["c1"], reg.clusters["c2"]
	c1.LogSearchURL, c1.LogSearchTenant, c1.LogSearchClusterLabel = addr, "1", "c1"
	c2.LogSearchURL, c2.LogSearchTenant = addr, "01"
	reg.clusters["c1"], reg.clusters["c2"] = c1, c2
	sr := logSearcherOf(t, newTestService(t, reg))
	if err := logsOf(t, sr, "c2"); errors.Is(err, cluster.ErrSharedStoreNoValue) {
		t.Errorf("Loki tenants 1 and 01 are two stores: %v", err)
	}
}

// Under a Loki install, two clusters at a victorialogs+ address with tenants 1 and 01 read one store (VictoriaLogs reads
// both as tenant 1), and the one with no value is refused. The test holds that reading of the two tenants; that the
// read keeps the column's kind at all is held by TestALokiColumnKeepsItsTenantAsAStringUnderAVictoriaLogsInstall above.
func TestVictoriaLogsColumnsUnderALokiInstallReadTenants1And01AsOneStore(t *testing.T) {
	const addr = "victorialogs+http://vl.invalid:9428"
	t.Setenv("LOG_SEARCH_BACKEND", "loki")
	setLogInstall(t, "", "", nil)
	reg := logClusters("", nil)
	for _, id := range []cluster.ID{"c1", "c2"} {
		reg.clusters[id] = extCluster(id)
	}
	c1, c2 := reg.clusters["c1"], reg.clusters["c2"]
	c1.LogSearchURL, c1.LogSearchTenant, c1.LogSearchClusterLabel = addr, "1", "c1"
	c2.LogSearchURL, c2.LogSearchTenant = addr, "01"
	reg.clusters["c1"], reg.clusters["c2"] = c1, c2
	sr := logSearcherOf(t, newTestService(t, reg))
	if err := logsOf(t, sr, "c2"); !errors.Is(err, cluster.ErrSharedStoreNoValue) {
		t.Errorf("tenants 1 and 01 are one tenant of a VictoriaLogs store: %v", err)
	}
	if err := logsOf(t, sr, "c1"); errors.Is(err, cluster.ErrSharedStoreNoValue) {
		t.Errorf("c1 names itself in the store: %v", err)
	}
}
