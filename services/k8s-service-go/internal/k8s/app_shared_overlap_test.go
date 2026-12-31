package k8s

import (
	"fmt"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// appOverlapAsk is one caller's ask: an application's screen where key is set, else the list, of namespaces or of all.
type appOverlapAsk struct {
	user, key  string
	namespaces []string
}

// appOverlapOwners counts the owners of the pods put into a kept read, as the read itself does.
func appOverlapOwners(b *appBundle) {
	b.owners = appOwnersOf(b.pods, appPodLabelKeys(gitops.Config{InstanceLabel: "app.kubernetes.io/instance"}))
}

// appOverlap is what the asks hold together beside the kept read: each is held where its rows are made until all are
// there, so the places must let them in at once. The read is 4,900 Deployments with their workloads, 190 Services and
// 50,000 pods of 5,000 ReplicaSets; "pods@x" may list pods only.
func appOverlap(t *testing.T, asks []appOverlapAsk) uint64 {
	t.Helper()
	all := appSizeRead(false)
	var objects []appObject
	var workloads []appWorkload
	deployments, services := 0, 0
	for _, o := range appValues(all.objects) {
		switch {
		case o.Kind == "Deployment" && deployments < 4900:
			deployments++
			objects = append(objects, o)
		case o.Kind == "Service" && services < 190:
			services++
			objects = append(objects, o)
		}
	}
	for _, w := range appValues(all.workloads) {
		if w.Kind == "Deployment" && len(workloads) < 4900 {
			workloads = append(workloads, w)
		}
	}
	sets := appValues(appSizeRead(true).replicaSets)
	all = nil
	shared := map[string]*podShared{}
	pods := make([]*podRow, 50000)
	for i := range pods {
		o := sets[(i*3)%len(sets)]
		d := o.owners[0].Name
		if shared[d] == nil {
			shared[d] = &podShared{ownerGroup: "apps", workloadKind: "Deployment", workloadName: d}
		}
		pods[i] = appSizePod(shared[d], "ReplicaSet", o.Namespace, o.Name)
		pods[i].name = fmt.Sprintf("%s-%d", pods[i].name, i)
	}

	a := &appShare{may: func(user, resource, _ string) bool { return user != "pods@x" || resource == "pods" }}
	s, b := a.service(t)
	s.gitops = gitops.Config{TrackingAnnotation: gitops.DefaultTrackingAnnotation, InstanceLabel: "app.kubernetes.io/instance"}
	ask := func(c appOverlapAsk) {
		var err error
		if c.key == "" {
			_, err = s.GetApplications(wideCaller(c.user), c.namespaces, false)
		} else {
			_, err = s.GetApplicationObjects(wideCaller(c.user), c.key, c.namespaces, false)
		}
		if err != nil {
			t.Error(err)
		}
	}
	ask(appOverlapAsk{user: "a@x"}) // makes the place
	appReadsEnd(t)
	done := make(chan struct{})
	close(done)
	for _, p := range b.apps.places {
		p.mu.Lock()
		if kept := p.kept; kept != nil {
			kept.objects, kept.workloads, kept.pods = objects, workloads, pods
			appOverlapOwners(kept)
			kept.until = time.Now().Add(time.Hour)
			kept.sets = map[string]*appSets{"": {done: done, objects: sets}}
			p.timer.Stop()
		}
		p.mu.Unlock()
	}
	for _, c := range asks {
		ask(c) // what is asked once is not the cut's
	}
	appReadsEnd(t)
	before := heapInUse()
	var mu sync.Mutex
	var held uint64
	arrived := 0
	all3, giveUp := make(chan struct{}), make(chan struct{}) // closed: every one that waits is let go
	var late atomic.Bool
	defer time.AfterFunc(20*time.Second, func() { late.Store(true); close(giveUp) }).Stop()
	appAnswerMade = func(made ...any) {
		mu.Lock()
		if arrived++; arrived == len(asks) {
			held = heapInUse() - before
			close(all3)
		}
		mu.Unlock()
		select {
		case <-all3:
		case <-giveUp:
		}
		runtime.KeepAlive(made)
	}
	defer func() { appAnswerMade = nil }()
	var wg sync.WaitGroup
	for _, c := range asks {
		wg.Go(func() { ask(c) })
	}
	wg.Wait()
	if arrived != len(asks) || held == 0 || late.Load() {
		t.Fatalf("%d of %d arrived, not all held at once (waited out: %v)", arrived, len(asks), late.Load())
	}
	return held
}

func appNamespaces(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = fmt.Sprintf("ns%03d", i)
	}
	return out
}

// The most the places let be held at once is not more than what they let be held before large cuts went two at a time:
// appOverlapWas, one screen of every object and one of the pods alone, measured with this function at 1126e5334a.
func TestAppSharedOverlapMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates a large cluster")
	}
	if !inOwnProcess(t) {
		return
	}
	const appOverlapWas = 51_500_000
	const key = "ns001/app01000"
	screen := appOverlapAsk{user: "a@x", key: key}
	podsScreen := appOverlapAsk{user: "pods@x", key: key}
	list := func(user string, n int) appOverlapAsk { return appOverlapAsk{user: user, namespaces: appNamespaces(n)} }
	small := func(user string) appOverlapAsk { return list(user, 19) }
	smallScreen := func(user string) appOverlapAsk {
		return appOverlapAsk{user: user, key: key, namespaces: appNamespaces(3)}
	}
	// one cut just under each threshold: at most a third and a half of the one cut that was made alone, 11.5 MB
	for name, c := range map[string]struct {
		ask appOverlapAsk
		max uint64
	}{
		"a list under 2,000":    {small("b@x"), 3_800_000},
		"a screen under 2,000":  {smallScreen("b@x"), 3_800_000},
		"a list under 10,000":   {list("a@x", 99), 5_700_000},
		"a screen under 10,000": {appOverlapAsk{user: "a@x", key: key, namespaces: appNamespaces(18)}, 5_700_000},
	} {
		got := appOverlap(t, []appOverlapAsk{c.ask})
		t.Logf("ONE %-36s %.1f MB", name, float64(got)/1e6)
		if got > c.max {
			t.Errorf("%s: %d bytes, more than %d", name, got, c.max)
		}
	}
	for name, asks := range map[string][]appOverlapAsk{
		"a screen of all, two small lists":   {screen, small("b@x"), small("c@x")},
		"a screen of pods, two small lists":  {podsScreen, small("b@x"), small("c@x")},
		"a screen of all, two small screens": {screen, smallScreen("b@x"), smallScreen("c@x")},
		"two large lists, a small one":       {list("a@x", 99), list("b@x", 99), small("c@x")},
		"two large screens, a small one": {
			{user: "a@x", key: key, namespaces: appNamespaces(18)}, {user: "b@x", key: key, namespaces: appNamespaces(18)}, small("c@x")},
	} {
		got := appOverlap(t, asks)
		t.Logf("OVERLAP %-36s %.1f MB", name, float64(got)/1e6)
		if got > appOverlapWas {
			t.Errorf("%s: %d bytes, more than %d", name, got, appOverlapWas)
		}
	}
}
