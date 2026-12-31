package k8s

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	k8sruntime "k8s.io/apimachinery/pkg/runtime"
)

// appSetsFixture is a pod no name explains in each of 51 namespaces, with its ReplicaSet.
func appSetsFixture() (namespaces []string, a *appShare, pods []k8sruntime.Object) {
	for i := range replicaSetNamespaces + 1 {
		namespaces = append(namespaces, fmt.Sprintf("ns-%02d", i))
	}
	a = &appShare{c: appCluster{items: appShareItems(namespaces...)}}
	for _, ns := range namespaces {
		lone := appRunningPod(ns, "legacy")
		lone.Name, lone.GenerateName, lone.Labels = "lone-"+ns, "", nil
		pods = append(pods, lone)
		a.c.items["replicasets"] = append(a.c.items["replicasets"], `{"metadata":{"namespace":"`+ns+
			`","name":"legacy-abc","ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"web-`+ns+`","controller":true}]}}`)
	}
	return namespaces, a, pods
}

// appSetLists counts the ReplicaSet lists of kubeast:cache in a namespace and of the cluster.
func appSetLists(a *appShare) (namespaced, whole int) {
	for _, path := range a.lists(overviewCacheUser) {
		switch {
		case path == "/apis/apps/v1/replicasets":
			whole++
		case strings.HasSuffix(path, "/replicasets"):
			namespaced++
		}
	}
	return namespaced, whole
}

// T19: the ReplicaSets of the whole cluster answer for a namespace.
func TestAppSharedOneCopyOfTheReplicaSets(t *testing.T) {
	namespaces, a, pods := appSetsFixture()
	ten := namespaces[:appNamespaceLists]
	s, _ := a.service(t, pods...)
	defer appReadsEnd(t)
	few := grantCaller("b@x", ten...)
	_, alone, alonePods := appSetsFixture()
	other, _ := alone.service(t, alonePods...)
	want := appShareRead(t, other, few)
	if n, _ := appSetLists(alone); n != len(ten) {
		t.Fatalf("read alone: %d namespace lists", n)
	}
	appShareRead(t, s, wideCaller("a@x"))
	if got := appShareRead(t, s, few); got != want {
		t.Errorf("from the cluster's:\n%s\nread alone:\n%s", got, want)
	}
	if n, whole := appSetLists(a); n != 0 || whole != 1 {
		t.Errorf("%d namespace lists, %d of the cluster", n, whole)
	}
}

// The namespaces' copies go, and their bytes with them, when the cluster's is kept.
func TestAppSharedOneCopyIsCounted(t *testing.T) {
	namespaces, a, pods := appSetsFixture()
	s, b := a.service(t, pods...)
	defer appReadsEnd(t)
	appOwnRoom(t)
	before := appRoom.bytes.Load()
	appShareRead(t, s, grantCaller("b@x", namespaces[:appNamespaceLists]...))
	appShareRead(t, s, wideCaller("a@x"))
	appReadsEnd(t)
	b.apps.mu.Lock()
	places := make([]*appPlace, 0, len(b.apps.places))
	for _, p := range b.apps.places {
		places = append(places, p)
	}
	b.apps.mu.Unlock()
	var want int64
	for _, p := range places {
		p.mu.Lock()
		if kept := p.kept; kept != nil {
			want += int64(len(kept.objects)+len(kept.workloads))*appObjectBytes + int64(len(kept.pods))*appRowBytes
			kept.mu.Lock()
			if len(kept.sets) != 1 || kept.sets[""] == nil {
				t.Errorf("%d sets kept", len(kept.sets))
			}
			for _, st := range kept.sets {
				want += int64(len(st.objects)) * appObjectBytes
			}
			kept.mu.Unlock()
		}
		p.mu.Unlock()
	}
	if got := appRoom.bytes.Load() - before; got != want {
		t.Errorf("counted %d bytes, kept %d", got, want)
	}
	for _, p := range places {
		p.mu.Lock()
		p.drop()
		p.mu.Unlock()
	}
	if got := appRoom.bytes.Load() - before; got != 0 {
		t.Errorf("%d bytes counted after the bundles went", got)
	}
}

// A read of the cluster's ReplicaSets under way, or one that did not give them all, does not serve a namespace.
func TestAppSharedSetsReadByNamespaceWithoutTheWhole(t *testing.T) {
	over := map[string]any{"metadata": map[string]any{"continue": "more", "remainingItemCount": appObjectCap + 1}, "items": []any{}}
	for name, answer := range map[string]func(http.ResponseWriter){
		"under way": nil,
		"too many":  func(w http.ResponseWriter) { writeJSON(w, over) },
		"refused":   func(w http.ResponseWriter) { writeStatus(w, http.StatusForbidden, "Forbidden", "no") },
		"broken":    func(w http.ResponseWriter) { writeStatus(w, http.StatusInternalServerError, "InternalError", "no") },
	} {
		t.Run(name, func(t *testing.T) {
			namespaces, a, pods := appSetsFixture()
			defer appReadsEnd(t)
			release := func() {}
			var held chan struct{}
			wholeSets := func(r *http.Request) bool {
				return r.URL.Path == "/apis/apps/v1/replicasets" && r.Header.Get("Impersonate-User") == overviewCacheUser
			}
			if answer == nil {
				held, release = appHold(a, wholeSets)
			} else {
				a.answer = func(w http.ResponseWriter, r *http.Request) bool {
					if !wholeSets(r) {
						return false
					}
					answer(w)
					return true
				}
			}
			defer release()
			s, _ := a.service(t, pods...)
			done := make(chan struct{})
			go func() {
				defer close(done)
				_, _ = s.GetApplications(wideCaller("a@x"), nil, false)
			}()
			if held != nil {
				<-held
			} else {
				<-done
			}
			ctx, cancel := context.WithTimeout(grantCaller("b@x", namespaces[:appNamespaceLists]...), 10*time.Second)
			defer cancel()
			if _, err := s.GetApplications(ctx, nil, false); err != nil {
				t.Error(err)
			}
			if n, _ := appSetLists(a); n != appNamespaceLists {
				t.Errorf("%d namespace lists", n)
			}
			release()
			<-done
		})
	}
}

// What a namespace gets of the cluster's ReplicaSets is its own alone, in the answer and against the cap, and one the
// caller may not list is not read however much is held.
func TestAppSharedSetsOfTheWholeAreCutToTheNamespaces(t *testing.T) {
	whole := &appSets{done: make(chan struct{})}
	add := func(ns string, n int) {
		for i := range n {
			o := appObject{}
			o.Group, o.Kind, o.Namespace, o.Name = "apps", "ReplicaSet", ns, fmt.Sprintf("set-%d", i)
			whole.objects = append(whole.objects, o)
		}
	}
	add("shop", 3)
	add("pay", 2)
	add("other", appObjectCap)
	close(whole.done)
	for _, tc := range []struct {
		held, got int
		notRead   []string
	}{{0, 3, []string{"pay"}}, {appObjectCap - 3, appObjectCap, []string{"pay"}}, {appObjectCap - 2, 0, []string{"pay", "shop"}}} {
		r := &appRead{left: map[string]map[string]bool{}, replicaSets: make([]*appObject, tc.held)}
		v := &appView{cb: &clientBundle{}, r: r, bundles: []*appBundle{{sets: map[string]*appSets{"": whole}}}}
		in := []string{"pay", "shop"}
		if err := v.gatherSets(context.Background(), nil, in, func(ns string) bool { return ns == "shop" }, []string{"shop"}); err != nil {
			t.Fatal(err)
		}
		v.putSets(nil)
		if len(r.replicaSets) != tc.got {
			t.Errorf("%d held: %d ReplicaSets, want %d", tc.held, len(r.replicaSets), tc.got)
		}
		var left []string
		for _, ns := range in {
			if !r.isRead("ReplicaSet", ns) {
				left = append(left, ns)
			}
		}
		if !slices.Equal(left, tc.notRead) {
			t.Errorf("%d held: not read %v, want %v", tc.held, left, tc.notRead)
		}
	}
}

// A namespace's ReplicaSets that arrive after the cluster's are kept are not kept beside them.
func TestAppSharedSetsBesideTheWholeAreNotKept(t *testing.T) {
	namespaces, a, pods := appSetsFixture()
	defer appReadsEnd(t)
	held, release := appHold(a, func(r *http.Request) bool {
		return r.URL.Path == "/apis/apps/v1/namespaces/"+namespaces[0]+"/replicasets" && r.Header.Get("Impersonate-User") == overviewCacheUser
	})
	defer release()
	s, b := a.service(t, pods...)
	appOwnRoom(t)
	before := appRoom.bytes.Load()
	few := make(chan error, 1)
	go func() {
		_, err := s.GetApplications(grantCaller("b@x", namespaces[:appNamespaceLists]...), nil, false)
		few <- err
	}()
	<-held
	appShareRead(t, s, wideCaller("a@x"))
	release()
	if err := <-few; err != nil {
		t.Fatal(err)
	}
	appReadsEnd(t)
	var want int64
	for _, p := range b.apps.places {
		p.mu.Lock()
		if kept := p.kept; kept != nil {
			want += int64(len(kept.objects)+len(kept.workloads))*appObjectBytes + int64(len(kept.pods))*appRowBytes
			kept.mu.Lock()
			for _, st := range kept.sets {
				want += int64(len(st.objects)) * appObjectBytes
			}
			kept.mu.Unlock()
		}
		p.mu.Unlock()
	}
	if got := appRoom.bytes.Load() - before; got != want {
		t.Errorf("counted %d bytes, kept %d", got, want)
	}
	for _, p := range b.apps.places {
		p.mu.Lock()
		p.drop()
		p.mu.Unlock()
	}
}
