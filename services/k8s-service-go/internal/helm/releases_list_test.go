package helm

import (
	"context"
	"encoding/json"
	"runtime"
	"slices"
	"sort"
	"strconv"
	"testing"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/release"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// The release list against the same stand-in API server: the release Secrets of a namespace or of every namespace
// listed as metadata, each release's newest Secret read, and the list action.List gives for every status filter.

const otherNS = "team-b"

// in moves the revisions to namespace.
func in(namespace string, rels []*release.Release) []*release.Release {
	for _, r := range rels {
		r.Namespace = namespace
	}
	return rels
}

// newestAs gives the release's newest revision the status.
func newestAs(status release.Status, rels []*release.Release) []*release.Release {
	rels[len(rels)-1].Info.Status = status
	return rels
}

func (a *releaseAPI) remove(namespace, name string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.secrets, namespace+"/"+name)
}

// sdkListAnswer is what ListReleases answered before it read the Secrets itself: action.List as it set it up.
func sdkListAnswer(t *testing.T, s *Service, namespace, status string) ([]ReleaseSummary, error) {
	t.Helper()
	cfg, err := s.actionConfig(context.Background(), namespace)
	if err != nil {
		t.Fatal(err)
	}
	lister := action.NewList(cfg)
	lister.All = true
	lister.AllNamespaces = namespace == ""
	lister.SetStateMask()
	if status != "" {
		lister.StateMask = parseStateMask(status)
	}
	rels, err := lister.Run()
	if err != nil {
		return nil, translateSDKError(err)
	}
	out := make([]ReleaseSummary, 0, len(rels))
	for _, r := range rels {
		out = append(out, toSummary(r))
	}
	return out, nil
}

// listJSON is a list in sortReleases' order, a release's revisions by number (superseded alone lists them side by side).
func listJSON(t *testing.T, list []ReleaseSummary) string {
	t.Helper()
	list = slices.Clone(list)
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].Namespace != list[j].Namespace {
			return list[i].Namespace < list[j].Namespace
		}
		if list[i].Name != list[j].Name {
			return list[i].Name < list[j].Name
		}
		return list[i].Revision < list[j].Revision
	})
	b, err := json.Marshal(list)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// listOf is ListReleases past the cache, with the requests it made: whether it listed Secrets with their data (the
// SDK's read), its metadata-only lists and the Secrets it read one by one.
func listOf(t *testing.T, a *releaseAPI, s *Service, namespace, status string) (list []ReleaseSummary, viaSDK bool, meta []apiAsk, gets []string, err error) {
	t.Helper()
	a.reset()
	list, err = s.ListReleases(context.Background(), namespace, status, true)
	return list, len(a.lists(false)) > 0, a.lists(true), a.getsIn(), err
}

func TestReleaseListReadsTheNewestSecretOfEachRelease(t *testing.T) {
	a := newReleaseAPI(t)
	a.store(t, revisions("shop", 157)...)
	a.store(t, revisions("other", 3)...)
	a.store(t, in(otherNS, revisions("web", 5))...)
	a.store(t, in(otherNS, revisions("shop", 12))...)
	s := a.service()

	for _, tc := range []struct {
		namespace, path string
		gets            []string
	}{
		{"", "/api/v1/secrets", []string{"apps/sh.helm.release.v1.other.v3", "apps/sh.helm.release.v1.shop.v157",
			"team-b/sh.helm.release.v1.shop.v12", "team-b/sh.helm.release.v1.web.v5"}},
		{apiNS, "/api/v1/namespaces/apps/secrets", []string{"apps/sh.helm.release.v1.other.v3", "apps/sh.helm.release.v1.shop.v157"}},
	} {
		got, viaSDK, meta, gets, err := listOf(t, a, s, tc.namespace, "")
		if err != nil {
			t.Fatalf("namespace %q: %v", tc.namespace, err)
		}
		if viaSDK {
			t.Errorf("namespace %q: listed the Secrets with their data", tc.namespace)
		}
		if len(meta) != 1 || meta[0].path != tc.path || meta[0].selector != "owner=helm" || meta[0].limit != strconv.Itoa(releaseMetadataPage) {
			t.Errorf("namespace %q: metadata lists %+v, want one of owner=helm at %s", tc.namespace, meta, tc.path)
		}
		if !slices.Equal(gets, tc.gets) {
			t.Errorf("namespace %q: read the Secrets %v, want %v", tc.namespace, gets, tc.gets)
		}
		want, err := sdkListAnswer(t, s, tc.namespace, "")
		if err != nil {
			t.Fatal(err)
		}
		if listJSON(t, got) != listJSON(t, want) {
			t.Errorf("namespace %q: list %s\nthe SDK's %s", tc.namespace, listJSON(t, got), listJSON(t, want))
		}
	}
}

// The handler's status filter is any text a caller or the AI sends: parseStateMask's tokens, a list of them, unknown
// words (all), and superseded alone, which action.List answers with every superseded revision.
func TestReleaseListIsTheSDKsForEveryStatusFilter(t *testing.T) {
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
	s := a.service()

	statuses := []string{"", "deployed", "failed", "pending", "pending-install", "pending-upgrade", "pending-rollback",
		"superseded", "uninstalled", "uninstalling", "deployed,failed", "superseded,deployed", " failed , pending-upgrade ",
		"unknown", "nothing-known"}
	newest := map[string]int{"": 11, apiNS: 9, otherNS: 2}
	for _, namespace := range []string{"", apiNS, otherNS} {
		for _, status := range statuses {
			got, viaSDK, meta, gets, err := listOf(t, a, s, namespace, status)
			want, sdkErr := sdkListAnswer(t, s, namespace, status)
			if err != nil || sdkErr != nil {
				t.Fatalf("namespace %q status %q: err %v, the SDK's %v", namespace, status, err, sdkErr)
			}
			if listJSON(t, got) != listJSON(t, want) {
				t.Errorf("namespace %q status %q: list %s\nthe SDK's %s", namespace, status, listJSON(t, got), listJSON(t, want))
			}
			superseded := status == "superseded"
			if viaSDK != superseded || (len(meta) == 0) != superseded {
				t.Errorf("namespace %q status %q: read through the SDK %v, %d metadata lists; want the SDK only for superseded alone", namespace, status, viaSDK, len(meta))
			}
			if !superseded && len(gets) != newest[namespace] {
				t.Errorf("namespace %q status %q: read %d Secrets, want each release's newest, %d", namespace, status, len(gets), newest[namespace])
			}
		}
	}
	if got, _, _, _, _ := listOf(t, a, s, "", "superseded"); len(got) < 157 {
		t.Errorf("superseded alone listed %d rows, want every superseded revision", len(got))
	}
}

type unreadableCase struct {
	name string
	make func(t *testing.T, a *releaseAPI)
	gets []string // the Secrets read one by one before the SDK read
}

// unreadableNewest are stores whose newest revisions the list cannot read itself: ListReleases and ListManifests run
// them.
func unreadableNewest() []unreadableCase {
	return []unreadableCase{
		{name: "a version label that is not a number", make: func(t *testing.T, a *releaseAPI) {
			a.store(t, revisions("shop", 4)...)
			a.secret("sh.helm.release.v1.shop.v2").Labels["version"] = "two"
		}},
		{name: "a Secret of Helm's owner that names no release", make: func(t *testing.T, a *releaseAPI) {
			a.store(t, revisions("shop", 2)...)
			a.put(&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "not-a-release", Labels: map[string]string{"owner": "helm"}},
				Data: map[string][]byte{"release": []byte("not a release")}})
		}},
		{name: "two Secrets of one newest revision", make: func(t *testing.T, a *releaseAPI) {
			a.store(t, revisions("shop", 4)...)
			copied := a.secret("sh.helm.release.v1.shop.v4").DeepCopy()
			copied.Name = "shop-copy-v4"
			a.put(copied)
		}},
		{name: "the newest does not decode", make: func(t *testing.T, a *releaseAPI) {
			a.store(t, revisions("shop", 5)...)
			a.secret("sh.helm.release.v1.shop.v5").Data["release"] = []byte("not a release")
		}, gets: []string{"apps/sh.helm.release.v1.shop.v5"}},
		{name: "the newest deleted after the list", make: func(t *testing.T, a *releaseAPI) {
			a.store(t, revisions("shop", 6)...)
			a.afterMetadataList = func(a *releaseAPI) { a.remove(apiNS, "sh.helm.release.v1.shop.v6") }
		}, gets: []string{"apps/sh.helm.release.v1.shop.v6"}},
		{name: "the newest holds another release", make: func(t *testing.T, a *releaseAPI) {
			a.store(t, revisions("shop", 3)...)
			a.store(t, revisions("elsewhere", 3)[2])
			a.secret("sh.helm.release.v1.shop.v3").Data = a.secret("sh.helm.release.v1.elsewhere.v3").Data
			a.remove(apiNS, "sh.helm.release.v1.elsewhere.v3")
		}, gets: []string{"apps/sh.helm.release.v1.shop.v3"}},
		{name: "the newest holds a release of another namespace", make: func(t *testing.T, a *releaseAPI) {
			a.store(t, revisions("shop", 3)...)
			a.store(t, in(otherNS, revisions("shop", 3))[2])
			a.secret("sh.helm.release.v1.shop.v3").Data = a.secretIn(otherNS, "sh.helm.release.v1.shop.v3").Data
			a.remove(otherNS, "sh.helm.release.v1.shop.v3")
		}, gets: []string{"apps/sh.helm.release.v1.shop.v3"}},
		{name: "a user who may list Secrets and not get them", make: func(t *testing.T, a *releaseAPI) {
			a.store(t, revisions("shop", 3)...)
			a.store(t, revisions("web", 2)...)
			a.forbidGets = true
		}, gets: []string{"apps/sh.helm.release.v1.shop.v3"}},
		{name: "a metadata list the API server refuses", make: func(t *testing.T, a *releaseAPI) {
			a.store(t, revisions("shop", 3)...)
			a.expired = func(ask apiAsk) bool { return ask.metadata }
		}},
	}
}

func TestReleaseListReadsThroughTheSDKWhenItCannotReadTheNewest(t *testing.T) {
	for _, tc := range unreadableNewest() {
		t.Run(tc.name, func(t *testing.T) {
			a := newReleaseAPI(t)
			tc.make(t, a)
			s := a.service()
			got, viaSDK, _, gets, err := listOf(t, a, s, "", "")
			want, sdkErr := sdkListAnswer(t, s, "", "")
			if err != nil || sdkErr != nil {
				t.Fatalf("err %v, the SDK's %v", err, sdkErr)
			}
			if listJSON(t, got) != listJSON(t, want) {
				t.Errorf("list %s\nthe SDK's %s", listJSON(t, got), listJSON(t, want))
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

// Three releases whose revisions are each about half a MiB decoded: the list holds one newest revision at a time,
// however many revisions they keep. Helm's List held every revision of every release decoded at once.
func TestReleaseListMemoryDoesNotGrowWithRevisions(t *testing.T) {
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
		if _, err := s.ListReleases(ctx, "", "", true); err != nil { // the clients' first allocations are not per revision
			t.Fatal(err)
		}
		base := liveHeap()
		peak := peakLive(func() {
			for range 3 {
				if got, err := s.ListReleases(ctx, "", "", true); err != nil || len(got) != 3 || got[0].Revision != n {
					t.Errorf("ListReleases: %d rows, %v", len(got), err)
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
	t.Logf("peak live heap above the start: 3 × 10 revisions %.1f MiB, 3 × 157 revisions %.1f MiB", few, many)
	if many-few > 8 {
		t.Errorf("3 × 157 revisions took %.1f MiB more than 3 × 10 to list, want under 8", many-few)
	}
}
