package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// restoreCase is one person's restore of a version of the dashboard and what it answers.
type restoreCase struct {
	name    string
	p       auth.TokenPayload
	version string
	status  int
	// the failure row's code, "" for a restore that is saved
	code   string
	detail string
}

// runRestores restores each case's version on a dashboard of its own made by setup, and checks the answer, the one
// audit row and that a refused restore saved nothing.
func runRestores(t *testing.T, setup func(hs *harness) string, cases []restoreCase) {
	t.Helper()
	for _, c := range cases {
		hs := newHarness(t)
		id := setup(hs)
		hs.rows.take()
		before := hs.store.rows[id].Doc
		rec := hs.do(c.p, http.MethodPost, "/"+id+"/versions/"+c.version+"/restore", nil)
		if rec.Code != c.status {
			t.Errorf("%s: restore of version %s = %d %s, want %d", c.name, c.version, rec.Code, rec.Body.String(), c.status)
			continue
		}
		row := one(t, hs.rows.take())
		if row.Action != ActionRestore {
			t.Errorf("%s: row action %s", c.name, row.Action)
		}
		if c.code == "" {
			if row.Result != audit.ResultSuccess || hs.store.rows[id].Doc.Metadata.Version != before.Metadata.Version+1 {
				t.Errorf("%s: row %+v, version %d after %d", c.name, row, hs.store.rows[id].Doc.Metadata.Version, before.Metadata.Version)
			}
			continue
		}
		if row.Result != audit.ResultFailure || row.Error != c.code {
			t.Errorf("%s: row %s %s, want a failure %s", c.name, row.Result, row.Error, c.code)
		}
		if got := detail(t, rec); got != c.detail {
			t.Errorf("%s: detail %q, want %q", c.name, got, c.detail)
		}
		if after := hs.store.rows[id].Doc; after.Metadata.Version != before.Metadata.Version || after.Metadata.Scope.Cluster != before.Metadata.Scope.Cluster {
			t.Errorf("%s: a refused restore changed the dashboard to version %d of %s", c.name, after.Metadata.Version, after.Metadata.Scope.Cluster)
		}
	}
}

// A restore of a version saved while the dashboard was of another cluster asks read on that cluster, by the rule the
// version and the versions list read it by: a person who may write there but not read it is refused (403, naming no
// cluster) with a failure row asking resource.dashboard.read, and nothing is saved. A grant there limited to namespaces
// reads the version and is then refused the write as a move to that cluster is; one limited to no namespace reads none.
func TestARestoreOfAnotherClustersVersionAsksReadOnThatCluster(t *testing.T) {
	readWrite := []string{"resource.*.read", "resource.dashboard.write"}
	both := auth.TokenPayload{UserID: "u-both", Email: "both@example.com", Perms: auth.PermissionMatrix{"c1": readWrite, "c2": readWrite}}
	writesTheOld := auth.TokenPayload{UserID: "u-writes-old", Email: "wo@example.com",
		Perms: auth.PermissionMatrix{"c1": readWrite, "c2": {"resource.dashboard.write"}}}
	readsTheOld := auth.TokenPayload{UserID: "u-reads-old", Email: "ro@example.com",
		Perms: auth.PermissionMatrix{"c1": readWrite, "c2": {"resource.*.read"}}}
	limitedOnTheOld := auth.TokenPayload{UserID: "u-limited-old", Email: "lo@example.com",
		Perms: auth.PermissionMatrix{"c1": readWrite, "c2": readWrite}, Namespaces: map[string][]string{"c2": {"api"}}}
	noneOnTheOld := auth.TokenPayload{UserID: "u-none-old", Email: "no@example.com",
		Perms: auth.PermissionMatrix{"c1": readWrite, "c2": readWrite}, Namespaces: map[string][]string{"c2": {}}}

	// version 1 of c2, version 2 moved to c1
	setup := func(hs *harness) string {
		first := doc("web")
		first.Metadata.Scope.Cluster = "c2"
		created := hs.create(both, first, "shared").Dashboard
		moved := created
		moved.Metadata.Scope.Cluster = "c1"
		if rec := hs.do(both, http.MethodPut, "/"+created.Metadata.ID, map[string]any{"dashboard": moved}); rec.Code != http.StatusOK {
			t.Fatalf("move = %d %s", rec.Code, rec.Body.String())
		}
		return created.Metadata.ID
	}
	const refused = "Version 1 of this dashboard was of a cluster whose dashboards you do not read"
	runRestores(t, setup, []restoreCase{
		{"write on c2 without read", writesTheOld, "1", 403, errPermission, refused},
		{"a grant of c2 limited to no namespace", noneOnTheOld, "1", 403, errPermission, refused},
		{"a grant of c2 limited to namespaces", limitedOnTheOld, "1", 403, errNamespaceLimited,
			"Your grant on cluster c2 is limited to namespaces: such a grant changes no dashboard"},
		{"read on c2 without write", readsTheOld, "1", 403, errPermission, "You do not hold resource.dashboard.write on cluster c2"},
		{"read and write on both, its owner", both, "1", 200, "", ""},
		// a restore that moves the dashboard to another cluster is its owner's alone
		{"every cluster, not its owner", admin, "1", 403, errPermission, "Only its owner moves a dashboard to another cluster"},
		{"a version of the cluster it is of", writer, "2", 200, "", ""},
	})

	// the refusal of the read names no cluster, and its row says what it asked
	hs := newHarness(t)
	id := setup(hs)
	hs.rows.take()
	rec := hs.do(writesTheOld, http.MethodPost, "/"+id+"/versions/1/restore", nil)
	if strings.Contains(rec.Body.String(), "c2") {
		t.Fatalf("the refusal names the version's cluster: %s", rec.Body.String())
	}
	row := one(t, hs.rows.take())
	if field(t, row.After, "permission") != PermRead || field(t, row.After, "restored_from") != float64(1) || row.Cluster != "c1" {
		t.Fatalf("refusal row = %+v after %s", row, row.After)
	}
}

// Every restore asks read on the version's cluster, the dashboard's own included: a custom role with
// resource.dashboard.write and no read on the dashboard's cluster restores none of its versions (403 with the failure
// row), while the same role with read there restores them.
func TestARestoreOfAVersionOfTheSameClusterAsksReadThereToo(t *testing.T) {
	writesNoRead := auth.TokenPayload{UserID: "u-writes-only", Email: "wn@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.dashboard.write"}}}
	writesAndReads := auth.TokenPayload{UserID: "u-writes-reads", Email: "wr@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.dashboard.read", "resource.dashboard.write"}}}
	// versions 1 and 2, both of c1
	setup := func(hs *harness) string {
		created := hs.create(writer, doc("web"), "shared").Dashboard
		next := created
		next.Metadata.Title = "Web, changed"
		if rec := hs.do(writer, http.MethodPut, "/"+created.Metadata.ID, map[string]any{"dashboard": next}); rec.Code != http.StatusOK {
			t.Fatalf("update = %d %s", rec.Code, rec.Body.String())
		}
		return created.Metadata.ID
	}
	runRestores(t, setup, []restoreCase{
		{"write without read on the dashboard's cluster", writesNoRead, "1", 403, errPermission, "Version 1 of this dashboard was of a cluster whose dashboards you do not read"},
		{"write and read on the dashboard's cluster", writesAndReads, "1", 200, "", ""},
	})

	hs := newHarness(t)
	id := setup(hs)
	hs.rows.take()
	rec := hs.do(writesNoRead, http.MethodPost, "/"+id+"/versions/1/restore", nil)
	if rec.Code != http.StatusForbidden || strings.Contains(rec.Body.String(), "c1") {
		t.Fatalf("restore without read = %d %s", rec.Code, rec.Body.String())
	}
	row := one(t, hs.rows.take())
	if row.Action != ActionRestore || row.Result != audit.ResultFailure || row.Error != errPermission ||
		field(t, row.After, "permission") != PermRead || field(t, row.After, "restored_from") != float64(1) || row.Cluster != "c1" || row.TargetID != id {
		t.Fatalf("refusal row = %+v after %s", row, row.After)
	}
}

// A version saved while the dashboard was of every cluster ("*") is restored only by a person who may read a dashboard
// of every cluster, whatever they may write there.
func TestARestoreOfAVersionOfEveryClusterAsksReadOnEveryCluster(t *testing.T) {
	writesEvery := auth.TokenPayload{UserID: "u-writes-every", Email: "we@example.com",
		Perms: auth.PermissionMatrix{"*": {"resource.dashboard.write"}, "c1": {"resource.*.read"}}}
	limitedEvery := auth.TokenPayload{UserID: "u-limited-every", Email: "le@example.com",
		Perms: auth.PermissionMatrix{"*": {"resource.*.read", "resource.dashboard.write"}}, Namespaces: map[string][]string{"*": {"web"}}}
	setup := func(hs *harness) string {
		first := doc("web")
		first.Metadata.Scope.Cluster = "*"
		created := hs.create(admin, first, "shared").Dashboard
		moved := created
		moved.Metadata.Scope.Cluster = "c1"
		if rec := hs.do(admin, http.MethodPut, "/"+created.Metadata.ID, map[string]any{"dashboard": moved}); rec.Code != http.StatusOK {
			t.Fatalf("move = %d %s", rec.Code, rec.Body.String())
		}
		return created.Metadata.ID
	}
	const refused = "Version 1 of this dashboard was of a cluster whose dashboards you do not read"
	runRestores(t, setup, []restoreCase{
		{"write on every cluster, read on c1", writesEvery, "1", 403, errPermission, refused},
		{"read and write on c1", writer, "1", 403, errPermission, refused},
		{"a grant of every cluster limited to namespaces", limitedEvery, "1", 403, errNamespaceLimited,
			"Your grant on every cluster is limited to namespaces: such a grant changes no dashboard"},
		{"every cluster", admin, "1", 200, "", ""},
	})
}
