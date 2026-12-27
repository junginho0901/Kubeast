package helm

import (
	"errors"
	"testing"

	"helm.sh/helm/v3/pkg/release"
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
