package k8s

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// appSortedCluster is applications of one name in twelve namespaces, listed last namespace first and last name first,
// with more Deployments scaled to zero in one than a row names.
func appSortedCluster() *appShare {
	var namespaces []string
	for i := 11; i >= 0; i-- {
		namespaces = append(namespaces, fmt.Sprintf("ns%02d", i))
	}
	items := appShareItems(namespaces...)
	for _, ns := range namespaces {
		items["deployments"] = append(items["deployments"], appDeploymentJSON(ns, "zz"), appDeploymentJSON(ns, "aa"))
	}
	for _, name := range []string{"off-z", "off-y", "off-x", "off-w", "off-v", "off-u", "off-t"} {
		items["deployments"] = append(items["deployments"], appJSON("ns05", name, `,"spec":{"replicas":0}`))
	}
	return &appShare{c: appCluster{items: items}}
}

// appSortedViews is the list and one application's screen for each kind of caller.
func appSortedViews(t *testing.T, s *Service) map[string]func() (any, error) {
	t.Helper()
	var ten []string
	for i := range 10 {
		ten = append(ten, fmt.Sprintf("ns%02d", i))
	}
	views := map[string]func() (any, error){}
	for name, tc := range map[string]struct {
		ctx    context.Context
		chosen []string
		app    string
	}{
		"everything":     {wideCaller("a@x"), nil, "ns03/web"},
		"ten namespaces": {grantCaller("b@x", ten...), nil, "ns03/web"},
		"one namespace":  {grantCaller("c@x", "ns07"), nil, "ns07/web"},
		"nothing there":  {grantCaller("d@x", "none"), nil, ""},
		"chosen nothing": {wideCaller("e@x"), []string{"none"}, ""},
	} {
		views[name] = func() (any, error) {
			out, err := s.GetApplications(tc.ctx, tc.chosen, false)
			if err != nil {
				return nil, err
			}
			out.ReadAt = ""
			return out, nil
		}
		if tc.app != "" {
			views[name+", one application"] = func() (any, error) {
				out, err := s.GetApplicationObjects(tc.ctx, tc.app, tc.chosen, false)
				if err != nil {
					return nil, err
				}
				out.ReadAt = ""
				return out, nil
			}
		}
	}
	return views
}

func appSortedSay(t *testing.T, view func() (any, error)) string {
	t.Helper()
	out, err := view()
	if err != nil {
		t.Error(err)
		return ""
	}
	raw, err := json.Marshal(out)
	if err != nil {
		t.Error(err)
	}
	return string(raw)
}

// appSortedBundles calls fn with every kept bundle, which is then kept past the test.
func appSortedBundles(t *testing.T, b *clientBundle, fn func(*appBundle)) {
	t.Helper()
	appReadsEnd(t)
	n := 0
	for _, p := range b.apps.places {
		p.mu.Lock()
		if p.kept != nil {
			p.kept.until = time.Now().Add(time.Hour)
			p.timer.Stop()
			fn(p.kept)
			n++
		}
		p.mu.Unlock()
	}
	if n == 0 {
		t.Fatal("no bundle is kept")
	}
}

func TestAppBundleIsKeptInOrder(t *testing.T) {
	s, b := appSortedCluster().service(t)
	appShareRead(t, s, wideCaller("a@x"))
	appSortedBundles(t, b, func(kept *appBundle) {
		if len(kept.objects) == 0 || !slices.IsSortedFunc(kept.objects, func(a, b appObject) int { return compareAppObjects(&a, &b) }) {
			t.Errorf("%d objects, not in order", len(kept.objects))
		}
		if len(kept.workloads) == 0 || !slices.IsSortedFunc(kept.workloads, func(a, b appWorkload) int { return compareOwners(a.Owner, b.Owner) }) {
			t.Errorf("%d workloads, not in order", len(kept.workloads))
		}
	})
}

// appStoppedNames is the stopped objects the row of key names, in the order it names them.
func appStoppedNames(t *testing.T, list, key string) string {
	t.Helper()
	var out ApplicationList
	if err := json.Unmarshal([]byte(list), &out); err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, row := range out.Applications {
		if row.Key == key {
			for _, o := range row.Stopped {
				names = append(names, o.Name)
			}
		}
	}
	return strings.Join(names, " ")
}

// The answers do not depend on the order the bundle is kept in.
func TestAppAnswersAreTheSameFromABundleInAnyOrder(t *testing.T) {
	s, b := appSortedCluster().service(t, appRunningPod("ns07", "zz"), appRunningPod("ns03", "aa"))
	views := appSortedViews(t, s)
	want := map[string]string{}
	for name, view := range views {
		appSortedSay(t, view)
		appReadsEnd(t)
		want[name] = appSortedSay(t, view)
		t.Logf("answer %q %d bytes %x", name, len(want[name]), sha256.Sum256([]byte(want[name])))
	}
	const stopped = "off-t off-u off-v off-w off-x"
	if got := appStoppedNames(t, want["everything"], "ns05/web"); got != stopped {
		t.Errorf("stopped %q, want %q", got, stopped)
	}
	appSortedBundles(t, b, func(kept *appBundle) {
		slices.Reverse(kept.objects)
		slices.Reverse(kept.workloads)
	})
	if got := appStoppedNames(t, appSortedSay(t, views["everything"]), "ns05/web"); got != stopped {
		t.Errorf("stopped from the reversed bundle %q, want %q", got, stopped)
	}
	for name, view := range views {
		if got := appSortedSay(t, view); got != want[name] {
			t.Errorf("%s:\n got %s\nwant %s", name, got, want[name])
		}
	}
}

// Many callers read one bundle at once and none changes it.
func TestAppSortedBundleIsOnlyRead(t *testing.T) {
	s, b := appSortedCluster().service(t, appRunningPod("ns07", "zz"), appRunningPod("ns03", "aa"))
	views := appSortedViews(t, s)
	want := map[string]string{}
	for name, view := range views {
		appSortedSay(t, view)
		appReadsEnd(t)
		want[name] = appSortedSay(t, view)
	}
	held := func() (out []string) {
		appSortedBundles(t, b, func(kept *appBundle) {
			out = append(out, fmt.Sprintf("%+v %+v %d", kept.objects, kept.workloads, len(kept.pods)))
		})
		slices.Sort(out)
		return out
	}
	before := held()
	var all sync.WaitGroup
	for name, view := range views {
		for range 8 {
			all.Go(func() {
				if got := appSortedSay(t, view); got != want[name] {
					t.Errorf("%s: another answer among the others", name)
				}
			})
		}
	}
	all.Wait()
	if !slices.Equal(before, held()) {
		t.Error("a caller changed a kept bundle")
	}
}
