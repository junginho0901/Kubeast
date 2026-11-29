package helm

import (
	"context"
	"encoding/json"
	"fmt"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/release"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// The manifests of Cluster Hygiene's removed-API check against the stand-in API server: the release Secrets of every
// namespace listed as metadata, each release's newest Secret read, and the manifests action.List gives by default
// (each release's newest revision when deployed or failed).

// sdkManifests is what ListManifests answered before it read the Secrets itself: action.List as it set it up.
func sdkManifests(t *testing.T, s *Service) ([]k8s.HelmManifest, error) {
	t.Helper()
	cfg, err := s.actionConfig(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	lister := action.NewList(cfg)
	lister.AllNamespaces = true
	lister.SetStateMask()
	releases, err := lister.Run()
	if err != nil {
		return nil, fmt.Errorf("list releases: %w", err)
	}
	out := make([]k8s.HelmManifest, 0, len(releases))
	for _, r := range releases {
		out = append(out, k8s.HelmManifest{Namespace: r.Namespace, Name: r.Name, Manifest: r.Manifest})
	}
	return out, nil
}

// byName is the manifests in action.List's order, by name, a name's namespaces in order: action.List leaves releases of
// one name in the order of a map.
func byName(list []k8s.HelmManifest) []k8s.HelmManifest {
	list = slices.Clone(list)
	slices.SortStableFunc(list, func(a, b k8s.HelmManifest) int {
		return strings.Compare(a.Name+"\x00"+a.Namespace, b.Name+"\x00"+b.Namespace)
	})
	return list
}

func manifestsJSON(t *testing.T, list []k8s.HelmManifest) string {
	t.Helper()
	b, err := json.Marshal(list)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// manifestsOf is ListManifests with the requests it made: whether it listed Secrets with their data (the SDK's read),
// its metadata-only lists and the Secrets it read one by one.
func manifestsOf(t *testing.T, a *releaseAPI, s *Service) (list []k8s.HelmManifest, viaSDK bool, meta []apiAsk, gets []string, err error) {
	t.Helper()
	a.reset()
	list, err = s.ListManifests(context.Background())
	return list, len(a.lists(false)) > 0, a.lists(true), a.getsIn(), err
}

func TestReleaseManifestsAreTheNewestDeployedOrFailedRevisions(t *testing.T) {
	a := newReleaseAPI(t)
	a.store(t, revisions("shop", 157)...)
	a.store(t, newestAs(release.StatusFailed, revisions("broken", 4))...)
	a.store(t, newestAs(release.StatusPendingInstall, revisions("fresh", 1))...)
	a.store(t, newestAs(release.StatusPendingUpgrade, revisions("moving", 3))...)
	a.store(t, newestAs(release.StatusPendingRollback, revisions("back", 5))...)
	a.store(t, newestAs(release.StatusUninstalling, revisions("leaving", 2))...)
	a.store(t, newestAs(release.StatusUninstalled, revisions("gone", 3))...)
	a.store(t, newestAs(release.StatusSuperseded, revisions("odd", 2))...)
	a.store(t, newestAs(release.StatusUnknown, revisions("lost", 2))...)
	a.store(t, in(otherNS, revisions("shop", 6))...)
	a.store(t, in(otherNS, newestAs(release.StatusFailed, revisions("web", 2)))...)
	a.store(t, in(otherNS, revisions("api", 9))...)
	s := a.service()

	got, viaSDK, meta, gets, err := manifestsOf(t, a, s)
	if err != nil {
		t.Fatal(err)
	}
	if viaSDK {
		t.Error("listed the Secrets with their data")
	}
	if len(meta) != 1 || meta[0].path != "/api/v1/secrets" || meta[0].selector != "owner=helm" || meta[0].limit != strconv.Itoa(releaseMetadataPage) {
		t.Errorf("metadata lists %+v, want one of owner=helm at /api/v1/secrets", meta)
	}
	wantGets := []string{"apps/sh.helm.release.v1.back.v5", "apps/sh.helm.release.v1.broken.v4", "apps/sh.helm.release.v1.fresh.v1",
		"apps/sh.helm.release.v1.gone.v3", "apps/sh.helm.release.v1.leaving.v2", "apps/sh.helm.release.v1.lost.v2",
		"apps/sh.helm.release.v1.moving.v3", "apps/sh.helm.release.v1.odd.v2", "apps/sh.helm.release.v1.shop.v157",
		"team-b/sh.helm.release.v1.api.v9", "team-b/sh.helm.release.v1.shop.v6", "team-b/sh.helm.release.v1.web.v2"}
	if !slices.Equal(gets, wantGets) {
		t.Errorf("read the Secrets %v, want each release's newest %v", gets, wantGets)
	}

	want, err := sdkManifests(t, s)
	if err != nil {
		t.Fatal(err)
	}
	if manifestsJSON(t, got) != manifestsJSON(t, byName(want)) {
		t.Errorf("manifests %s\nthe SDK's %s", manifestsJSON(t, got), manifestsJSON(t, byName(want)))
	}
	rows := []string{}
	for _, m := range got {
		rows = append(rows, m.Namespace+"/"+m.Name)
	}
	if wantRows := []string{"team-b/api", "apps/broken", "apps/shop", "team-b/shop", "team-b/web"}; !slices.Equal(rows, wantRows) {
		t.Errorf("releases %v, want %v", rows, wantRows)
	}
	for i, newest := range []int{9, 4, 157, 6, 2} {
		if i < len(got) && !strings.Contains(got[i].Manifest, fmt.Sprintf("image: shop:%d\n", newest)) {
			t.Errorf("%s/%s: not the manifest of revision %d", got[i].Namespace, got[i].Name, newest)
		}
	}
}

func TestReleaseManifestsReadThroughTheSDKWhenItCannotReadTheNewest(t *testing.T) {
	cases := unreadableNewest()
	for i := range cases {
		setUp := cases[i].make
		cases[i].make = func(t *testing.T, a *releaseAPI) {
			setUp(t, a)
			a.store(t, revisions("web", 2)...) // a deployed release after shop, whose manifest the SDK gives
		}
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			a := newReleaseAPI(t)
			tc.make(t, a)
			s := a.service()
			got, viaSDK, _, gets, err := manifestsOf(t, a, s)
			want, sdkErr := sdkManifests(t, s)
			if err != nil || sdkErr != nil {
				t.Fatalf("err %v, the SDK's %v", err, sdkErr)
			}
			if manifestsJSON(t, byName(got)) != manifestsJSON(t, byName(want)) || len(want) == 0 {
				t.Errorf("manifests %s\nthe SDK's %s", manifestsJSON(t, byName(got)), manifestsJSON(t, byName(want)))
			}
			if !viaSDK {
				t.Errorf("not read through the SDK (%+v)", a.asked())
			}
			if !slices.Equal(gets, tc.gets) {
				t.Errorf("read the Secrets %v, want %v", gets, tc.gets)
			}
		})
	}
}

// What the report shows when the manifests cannot be read is the error: the same text as action.List's.
func TestReleaseManifestsFailWithTheSDKsError(t *testing.T) {
	for _, tc := range []struct {
		name     string
		make     func(a *releaseAPI)
		listsAny bool // whether a list of Secrets is asked at all
	}{
		{name: "a cluster that does not answer", make: func(a *releaseAPI) { a.versionDown = true }},
		{name: "every list of Secrets refused", make: func(a *releaseAPI) { a.expired = func(apiAsk) bool { return true } }, listsAny: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := newReleaseAPI(t)
			a.store(t, revisions("shop", 3)...)
			tc.make(a)
			s := a.service()
			_, viaSDK, meta, gets, err := manifestsOf(t, a, s)
			_, sdkErr := sdkManifests(t, s)
			if err == nil || sdkErr == nil || err.Error() != sdkErr.Error() {
				t.Fatalf("err %v, want the SDK's %v", err, sdkErr)
			}
			if asked := viaSDK || len(meta) > 0; asked != tc.listsAny || len(gets) > 0 {
				t.Errorf("listed Secrets %v (%d metadata lists) and read %v; want lists %v and no read", viaSDK, len(meta), gets, tc.listsAny)
			}
		})
	}
}

// Three releases whose revisions are each about half a MiB decoded: the check's read holds one newest revision and the
// manifests kept, however many revisions they keep. Helm's List held every revision of every release decoded at once.
func TestReleaseManifestsMemoryDoesNotGrowWithRevisions(t *testing.T) {
	if testing.Short() {
		t.Skip("stores 471 revisions of a quarter MiB each")
	}
	peakAbove := func(n int) float64 {
		a := newReleaseAPI(t)
		for _, name := range []string{"shop", "web", "api"} {
			a.store(t, bigRevisions(name, n)...)
		}
		s := a.service()
		ctx := context.Background()
		if _, err := s.ListManifests(ctx); err != nil { // the clients' first allocations are not per revision
			t.Fatal(err)
		}
		base := liveHeap()
		newest := fmt.Sprintf("image: shop:%d\n", n)
		peak := peakLive(func() {
			for range 3 {
				if got, err := s.ListManifests(ctx); err != nil || len(got) != 3 || !strings.Contains(got[0].Manifest, newest) {
					t.Errorf("ListManifests: %d manifests, %v", len(got), err)
				}
			}
		})
		if viaSDK := len(a.lists(false)) > 0; viaSDK {
			t.Errorf("%d revisions: listed the Secrets with their data", n)
		}
		runtime.KeepAlive(a)
		return float64(peak-min(peak, base)) / (1 << 20)
	}
	few, many := peakAbove(10), peakAbove(157)
	t.Logf("peak live heap above the start: manifests 3 × 10 revisions %.1f MiB, 3 × 157 revisions %.1f MiB", few, many)
	if many-few > 8 {
		t.Errorf("3 × 157 revisions took %.1f MiB more than 3 × 10 to read the manifests, want under 8", many-few)
	}
}
