package helm

import (
	"errors"
	"fmt"
	"sort"
	"testing"

	"helm.sh/helm/v3/pkg/release"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
)

// newHistoryFixture holds revisions 1 to 12 of the release, the last deployed, behind NewService with maxHistory.
func newHistoryFixture(t *testing.T, maxHistory int) *helmFixture {
	t.Helper()
	f := newHelmFixture(t)
	if _, err := f.store.Delete(testRelease, 2); err != nil {
		t.Fatal(err)
	}
	for v := 2; v <= 11; v++ {
		f.seed(t, testRelease, v, release.StatusSuperseded)
	}
	f.seed(t, testRelease, 12, release.StatusDeployed)
	s := NewService(nil, cache.New("", 0, 0, ""), maxHistory)
	s.configOverride = f.svc.configOverride
	f.svc = s
	return f
}

func (f *helmFixture) revisions(t *testing.T, name string) string {
	t.Helper()
	f.mem.SetNamespace(testNS)
	h, err := f.store.History(name)
	if err != nil {
		t.Fatal(err)
	}
	var out []int
	for _, r := range h {
		out = append(out, r.Version)
	}
	sort.Ints(out)
	return fmt.Sprint(out)
}

func revisionRange(from, to int) string {
	var out []int
	for v := from; v <= to; v++ {
		out = append(out, v)
	}
	return fmt.Sprint(out)
}

// Kubeast's upgrade and rollback leave the newest maxHistory revisions, as helm upgrade --history-max; 0 leaves all.
func TestKubeastsUpgradeAndRollbackLeaveTheRevisionsItIsSetTo(t *testing.T) {
	for _, c := range []struct {
		name                    string
		maxHistory              int
		afterUpgrade, afterRoll string
		firstAfter              int
		// the revisions each said it deleted
		upgradeDeleted, rollDeleted string
	}{
		{"the chart's default of 10", 10, revisionRange(4, 13), revisionRange(5, 14), 5, revisionRange(1, 3), revisionRange(4, 4)},
		{"3 set", 3, revisionRange(11, 13), revisionRange(12, 14), 12, revisionRange(1, 10), revisionRange(11, 11)},
		{"0, every revision", 0, revisionRange(1, 13), revisionRange(1, 14), 1, "[]", "[]"},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := newHistoryFixture(t, c.maxHistory)
			if got := f.revisions(t, testRelease); got != revisionRange(1, 12) {
				t.Fatalf("seeded %s", got)
			}
			preview, err := f.svc.UpgradeValues(identity("admin"), testNS, testRelease, "replicas: 2\n", true)
			if err != nil {
				t.Fatal(err)
			}
			if got := f.revisions(t, testRelease); got != revisionRange(1, 12) || preview.DeletedRevisions != nil {
				t.Errorf("after an upgrade preview %s (deleted %v), want every revision", got, preview.DeletedRevisions)
			}
			up, err := f.svc.UpgradeValues(identity("admin"), testNS, testRelease, "replicas: 2\n", false)
			if err != nil {
				t.Fatal(err)
			}
			if got := f.revisions(t, testRelease); up.NewRevision != 13 || got != c.afterUpgrade {
				t.Errorf("after the upgrade to %d %s, want %s", up.NewRevision, got, c.afterUpgrade)
			}
			if got := fmt.Sprint(up.DeletedRevisions); got != c.upgradeDeleted {
				t.Errorf("the upgrade says it deleted %s, want %s", got, c.upgradeDeleted)
			}
			back, err := f.svc.Rollback(identity("admin"), testNS, testRelease, 12, false)
			if err != nil {
				t.Fatal(err)
			}
			if got := f.revisions(t, testRelease); back.NewRevision != 14 || back.Status != "deployed" || got != c.afterRoll {
				t.Errorf("after the rollback to 12 (%+v) %s, want %s", back, got, c.afterRoll)
			}
			if got := fmt.Sprint(back.DeletedRevisions); got != c.rollDeleted {
				t.Errorf("the rollback says it deleted %s, want %s", got, c.rollDeleted)
			}
			if got := f.revisions(t, "other"); got != revisionRange(1, 1) {
				t.Errorf("the other release holds %s", got)
			}
			if c.firstAfter > 1 {
				if _, err := f.svc.Rollback(identity("admin"), testNS, testRelease, c.firstAfter-1, false); !errors.Is(err, ErrNotFound) {
					t.Errorf("a rollback to revision %d, which is gone, gave %v, want ErrNotFound", c.firstAfter-1, err)
				}
			}
			if _, err := f.svc.Rollback(identity("admin"), testNS, testRelease, c.firstAfter, false); err != nil {
				t.Errorf("a rollback to revision %d, the oldest left: %v", c.firstAfter, err)
			}
		})
	}
}
