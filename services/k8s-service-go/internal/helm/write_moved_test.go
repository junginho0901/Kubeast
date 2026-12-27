package helm

import (
	"context"
	"errors"
	"testing"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/storage"
	"helm.sh/helm/v3/pkg/storage/driver"
)

// A save says which revision its preview was made of; one that arrived since is not written over.
func TestUpgradeValuesRefusesARevisionTheReleaseLeft(t *testing.T) {
	for name, save := range map[string]func(*Service) func(string, bool, ...int) (*UpgradeResult, error){
		"reveal": func(s *Service) func(string, bool, ...int) (*UpgradeResult, error) {
			return func(v string, dry bool, p ...int) (*UpgradeResult, error) {
				return s.UpgradeValues(identity("u1"), testNS, testRelease, v, dry, p...)
			}
		},
		"masked": func(s *Service) func(string, bool, ...int) (*UpgradeResult, error) {
			return func(v string, dry bool, p ...int) (*UpgradeResult, error) {
				return s.UpgradeValuesWithoutReveal(identity("u1"), testNS, testRelease, v, dry, p...)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newHelmFixture(t)
			up := save(f.svc)
			preview, err := up("a: 1\n", true)
			if err != nil || preview.FromRevision != 2 {
				t.Fatalf("preview: %+v, %v", preview, err)
			}
			f.seed(t, testRelease, 3, release.StatusDeployed) // CI in between
			if _, err := up("a: 1\n", false, preview.FromRevision); !errors.Is(err, ErrReleaseMoved) {
				t.Fatalf("a save onto a newer revision must be refused, got %v", err)
			}
			if _, err := f.store.Get(testRelease, 4); err == nil {
				t.Fatal("a refused save wrote a revision")
			}
			// the revision it is at now, and a caller that says none, save as before
			if res, err := up("a: 1\n", false, 3); err != nil || res.NewRevision != 4 {
				t.Fatalf("save of the latest: %+v, %v", res, err)
			}
			if res, err := up("a: 2\n", false, 0); err != nil || res.NewRevision != 5 {
				t.Fatalf("save without a revision: %+v, %v", res, err)
			}
		})
	}
}

// A revision that arrives after the release was read is not written over either: the save would carry the chart read before it.
func TestUpgradeValuesRefusesARevisionThatArrivedWhileSaving(t *testing.T) {
	for name, previewed := range map[string][]int{"with the preview's revision": {2}, "without one": nil} {
		t.Run(name, func(t *testing.T) {
			f := newHelmFixture(t)
			_, err := f.svc.upgradeValues(identity("u1"), testNS, testRelease, "a: 1\n", false, previewed, func(_ *release.Release, v map[string]interface{}) (map[string]interface{}, error) {
				f.seed(t, testRelease, 3, release.StatusDeployed) // CI in between
				return v, nil
			})
			if !errors.Is(err, ErrReleaseMoved) {
				t.Fatalf("want ErrReleaseMoved, got %v", err)
			}
			if _, err := f.store.Get(testRelease, 4); err == nil {
				t.Fatal("a refused save wrote a revision")
			}
		})
	}
}

// arrive runs during at the n-th actionConfig call: 1 is the read of the release, 2 the save's own config.
func arrive(f *helmFixture, n int, during func()) {
	inner, calls := f.svc.configOverride, 0
	f.svc.configOverride = func(ctx context.Context, ns string) (*action.Configuration, error) {
		calls++
		if calls == n {
			during()
		}
		return inner(ctx, ns)
	}
}

func keptRevisions(t *testing.T, s *storage.Storage) []int {
	t.Helper()
	h, err := s.History(testRelease)
	if err != nil {
		t.Fatal(err)
	}
	out := []int{}
	for _, r := range h {
		out = append(out, r.Version)
	}
	return out
}

// A refused save prunes nothing.
func TestARefusedSaveKeepsTheHistory(t *testing.T) {
	for _, kept := range []int{10, 50} {
		f := newHelmFixture(t)
		f.svc.maxHistory = 10
		for v := 3; v <= kept; v++ {
			f.seed(t, testRelease, v, release.StatusSuperseded)
		}
		arrive(f, 2, func() { f.seed(t, testRelease, kept+1, release.StatusDeployed) })
		before := kept + 1
		_, err := f.svc.UpgradeValuesWithoutReveal(identity("u1"), testNS, testRelease, "a: 1\n", false, 0)
		if !errors.Is(err, ErrReleaseMoved) {
			t.Errorf("%d: want ErrReleaseMoved, got %v", kept, err)
		}
		after := len(keptRevisions(t, f.store))
		if after != before {
			t.Errorf("%d: a refused save deleted %d revisions", kept, before-after)
		}
	}
}

// racing is a driver where another save of the same number lands just before Create.
type racing struct {
	driver.Driver
	at func(key string, rel *release.Release)
}

func (r *racing) Create(key string, rel *release.Release) error {
	if r.at != nil {
		at := r.at
		r.at = nil
		at(key, rel)
	}
	return r.Driver.Create(key, rel)
}

// The one that loses a race for a revision number is told the release moved.
func TestTheLaterOfTwoSavesOfOneNumberIsToldTheReleaseMoved(t *testing.T) {
	f := newHelmFixture(t)
	race := &racing{Driver: f.mem}
	f.store.Driver = race
	race.at = func(key string, rel *release.Release) {
		other := *rel
		if err := f.mem.Create(key, &other); err != nil {
			t.Fatal(err)
		}
	}
	_, err := f.svc.UpgradeValues(identity("u1"), testNS, testRelease, "a: 1\n", false, 2)
	if !errors.Is(err, ErrReleaseMoved) {
		t.Errorf("want ErrReleaseMoved, got %v", err)
	}
}
