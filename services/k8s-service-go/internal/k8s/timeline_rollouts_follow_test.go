package k8s

import (
	"context"
	"fmt"
	"math/rand/v2"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
)

// followedRollouts is randomRollouts, each kind of more than one page, as an API server lists them, served to a
// Service that follows them and to one that reads at every asking.
func followedRollouts(t *testing.T, may func(user, resource, namespace string) bool) (api *rolloutCluster, followed, own *Service) {
	t.Helper()
	api = randomRollouts(rand.New(rand.NewPCG(5, 6)), time.Now().Truncate(time.Second), time.Hour)
	for i := range 600 {
		api.deploys = append(api.deploys, appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("e-%d", i), Namespace: "gamma"}})
	}
	order := func(a, b *metav1.ObjectMeta) int {
		return strings.Compare(a.Namespace+"/"+a.Name, b.Namespace+"/"+b.Name)
	}
	slices.SortFunc(api.deploys, func(a, b appsv1.Deployment) int { return order(&a.ObjectMeta, &b.ObjectMeta) })
	slices.SortFunc(api.sets, func(a, b appsv1.ReplicaSet) int { return order(&a.ObjectMeta, &b.ObjectMeta) })
	slices.SortFunc(api.revs, func(a, b appsv1.ControllerRevision) int { return order(&a.ObjectMeta, &b.ObjectMeta) })
	identify := func(kind string, m *metav1.ObjectMeta) {
		m.UID, m.ResourceVersion = types.UID(kind+m.Namespace+"/"+m.Name), "1"
	}
	for i := range api.deploys {
		identify("d", &api.deploys[i].ObjectMeta)
	}
	for i := range api.sets {
		identify("rs", &api.sets[i].ObjectMeta)
	}
	for i := range api.revs {
		identify("cr", &api.revs[i].ObjectMeta)
	}
	api.may = may
	followed, own = api.start(t)
	b := followed.defaultBundle.Load()
	b.follows.on = true
	t.Cleanup(func() {
		b.follows.close()
		followRuns.Wait()
	})
	return api, followed, own
}

// everyFollow says each of the three kinds is followed, and is as is says.
func everyFollow(s *Service, is func(*follower) bool) bool {
	f := &s.defaultBundle.Load().follows
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, kind := range rolloutKinds {
		if w := f.kinds[kind]; w == nil || !is(w) {
			return false
		}
	}
	return true
}

func sameRollouts(t *testing.T, ctx context.Context, followed, own *Service) *TimelineResult {
	t.Helper()
	got, err := followed.GetNamespaceTimeline(ctx, "", 24, 100, "")
	if err != nil {
		t.Error(err)
		return nil
	}
	want, err := own.GetNamespaceTimeline(ctx, "", 24, 100, "")
	if err != nil {
		t.Error(err)
		return nil
	}
	if !reflect.DeepEqual(got.RolloutHistory, want.RolloutHistory) {
		t.Errorf("%d rollouts, or in another order; a read gives %d", len(got.RolloutHistory), len(want.RolloutHistory))
	}
	for _, part := range []string{"rollouts_error", "not_read_in"} {
		if !reflect.DeepEqual(got.Summary[part], want.Summary[part]) {
			t.Errorf("%s %v, a read says %v", part, got.Summary[part], want.Summary[part])
		}
	}
	return got
}

// Followed rollouts are what a read gives, across the cluster and for a grant of two namespaces.
func TestFollowedRolloutsAreWhatAReadGives(t *testing.T) {
	api, followed, own := followedRollouts(t, func(string, string, string) bool { return true })
	sameRollouts(t, wideCaller("a@example.com"), followed, own)
	if !everyFollow(followed, func(w *follower) bool { return w.table != nil }) {
		t.Fatal("not every kind is followed")
	}
	sameRollouts(t, grantCaller("two@example.com", "alpha", "beta"), followed, own)
	sameRollouts(t, wideCaller("b@example.com"), followed, own)
	api.mu.Lock()
	defer api.mu.Unlock()
	if api.watches != len(rolloutKinds) {
		t.Errorf("%d watches, want one a kind", api.watches)
	}
}

// Whatever state the tables are in (first read, followed, broken off), someone refused one of the three kinds, and
// someone of two namespaces refused a kind in one, get what their own reads give.
func TestAFollowedRolloutTableGoesOnlyToWhoMayList(t *testing.T) {
	const refused, two = "not@example.com", "two@example.com"
	for _, state := range []string{"first read", "followed", "broken off"} {
		for _, kind := range rolloutKinds {
			for _, caller := range []string{refused, two} {
				t.Run(state+"/"+kind+"/"+caller, func(t *testing.T) {
					keptSettings(t, 32, 1<<30, 30*time.Second)
					clock := newKeptClock()
					api, followed, own := followedRollouts(t, func(user, resource, namespace string) bool {
						return resource != kind || user != refused && (user != two || namespace != "beta")
					})
					ctx := wideCaller(refused)
					if caller == two {
						ctx = grantCaller(two, "alpha", "beta")
					}
					release := func() {}
					if state == "first read" {
						hold := make(chan struct{})
						api.holdFollow, release = hold, sync.OnceFunc(func() { close(hold) })
						t.Cleanup(release)
					}
					first := make(chan struct{})
					go func() {
						defer close(first)
						if _, err := followed.GetNamespaceTimeline(wideCaller("a@example.com"), "", 24, 100, ""); err != nil {
							t.Error(err)
						}
					}()
					defer func() { release(); <-first }()
					switch state {
					case "first read":
						if !eventually(t, 5*time.Second, func() bool { return everyFollow(followed, func(w *follower) bool { return w.table == nil }) }) {
							t.Fatal("no first read under way")
						}
					default:
						<-first
						if !everyFollow(followed, func(w *follower) bool { return w.table != nil }) {
							t.Fatal("not every kind is followed")
						}
					}
					if state == "broken off" {
						api.mu.Lock()
						api.noWatch = true
						close(api.cut)
						api.mu.Unlock()
						if !eventually(t, 5*time.Second, func() bool { return everyFollow(followed, func(w *follower) bool { return !w.broken.IsZero() }) }) {
							t.Fatal("not noted as broken off")
						}
						clock.advance(3 * time.Second)
					}
					if state == "first read" && caller == refused {
						// its other two kinds wait for the first read; the refused one is its own read at once
						done := make(chan struct{})
						go func() { defer close(done); sameRollouts(t, ctx, followed, own) }()
						if !eventually(t, 5*time.Second, func() bool { pages, _ := api.count(refused, kind); return pages > 0 }) {
							t.Errorf("%s not asked as %s during the first read", kind, refused)
						}
						release()
						<-done
						return
					}
					res := sameRollouts(t, ctx, followed, own)
					if res != nil && caller == two {
						for _, row := range res.RolloutHistory {
							if row["namespace"] == "gamma" {
								t.Fatalf("a row of a namespace not granted: %v", row)
							}
						}
					}
				})
			}
		}
	}
}

// A kind of one page is not followed, and is asked for as many times as without following.
func TestARolloutKindOfOnePageIsAskedAsBefore(t *testing.T) {
	reads := map[bool]map[string]int{}
	for _, on := range []bool{false, true} {
		api := &rolloutCluster{
			may:     func(string, string, string) bool { return true },
			deploys: []appsv1.Deployment{{ObjectMeta: metav1.ObjectMeta{Name: "d", Namespace: "alpha", UID: "d", ResourceVersion: "1"}}},
		}
		s, _ := api.start(t)
		b := s.defaultBundle.Load()
		b.follows.on = on
		for range 3 {
			if _, err := s.GetNamespaceTimeline(wideCaller("a@example.com"), "", 24, 100, ""); err != nil {
				t.Fatal(err)
			}
		}
		b.follows.close()
		followRuns.Wait()
		reads[on] = map[string]int{}
		for _, kind := range rolloutKinds {
			reads[on][kind], _ = api.count(overviewCacheUser, kind)
		}
		if api.watches != 0 {
			t.Errorf("following %v: %d watches of lists of one page", on, api.watches)
		}
	}
	if !reflect.DeepEqual(reads[true], reads[false]) {
		t.Errorf("pages asked when following %v, without %v", reads[true], reads[false])
	}
}

// changeRollouts adds, changes, deletes and recreates an object of each kind, in api's lists and through its watches.
func changeRollouts(t *testing.T, api *rolloutCluster) {
	t.Helper()
	now := metav1.NewTime(time.Now().Truncate(time.Second))
	version := 10
	stamp := func(m *metav1.ObjectMeta, uid string) {
		version++
		m.ResourceVersion = fmt.Sprint(version)
		if uid != "" {
			m.UID, m.CreationTimestamp = types.UID(uid), now
		}
	}
	yes := true
	// changed in copies: a page being served keeps the objects as they were
	api.mu.Lock()
	deploys, sets, revs := slices.Clone(api.deploys), slices.Clone(api.sets), slices.Clone(api.revs)
	api.mu.Unlock()

	kind := metav1.TypeMeta{Kind: "Deployment", APIVersion: "apps/v1"}
	added := appsv1.Deployment{TypeMeta: kind, ObjectMeta: metav1.ObjectMeta{Name: "d-9", Namespace: "alpha"}}
	stamp(&added.ObjectMeta, "d-new")
	gone := deploys[0]
	gone.TypeMeta = kind
	stamp(&gone.ObjectMeta, "")
	deploys = append(deploys[1:], added)
	api.notify(t, "deployments", "DELETED", &gone)
	api.notify(t, "deployments", "ADDED", &added)

	kind = metav1.TypeMeta{Kind: "ReplicaSet", APIVersion: "apps/v1"}
	var rollouts []int // sets that are rows now
	for i := range sets {
		if _, ok := keptReplicaSet(&sets[i]); ok && sets[i].Namespace == "beta" {
			rollouts = append(rollouts, i)
		}
	}
	changed, unfit, removed := rollouts[0], rollouts[1], rollouts[2]
	sets[changed].Annotations = map[string]string{"deployment.kubernetes.io/revision": "99", "kubernetes.io/change-cause": "changed"}
	sets[unfit].Annotations = nil
	for _, i := range []int{changed, unfit, removed} {
		sets[i].TypeMeta = kind
		stamp(&sets[i].ObjectMeta, "")
	}
	api.notify(t, "replicasets", "MODIFIED", &sets[changed])
	api.notify(t, "replicasets", "MODIFIED", &sets[unfit])
	api.notify(t, "replicasets", "DELETED", &sets[removed])
	again := sets[removed] // the same name, another object
	stamp(&again.ObjectMeta, "rs-again")
	sets[removed] = again
	api.notify(t, "replicasets", "ADDED", &again)

	kind = metav1.TypeMeta{Kind: "ControllerRevision", APIVersion: "apps/v1"}
	cr := appsv1.ControllerRevision{TypeMeta: kind, Revision: 77, ObjectMeta: metav1.ObjectMeta{Name: "cr-new", Namespace: "alpha",
		OwnerReferences: []metav1.OwnerReference{{Kind: "StatefulSet", Name: "o-1", Controller: &yes}}}}
	stamp(&cr.ObjectMeta, "cr-new")
	first := revs[0]
	first.TypeMeta = kind
	stamp(&first.ObjectMeta, "")
	revs = append(revs[1:], cr)
	api.notify(t, "controllerrevisions", "DELETED", &first)
	api.notify(t, "controllerrevisions", "ADDED", &cr)
	slices.SortFunc(deploys, func(a, b appsv1.Deployment) int {
		return strings.Compare(a.Namespace+"/"+a.Name, b.Namespace+"/"+b.Name)
	})
	slices.SortFunc(revs, func(a, b appsv1.ControllerRevision) int {
		return strings.Compare(a.Namespace+"/"+a.Name, b.Namespace+"/"+b.Name)
	})
	api.mu.Lock()
	api.deploys, api.sets, api.revs = deploys, sets, revs
	api.mu.Unlock()
}

// What the watches say, during the first read or after it, leaves the followed rollouts what a read gives.
func TestFollowedRolloutsTakeWhatTheWatchSays(t *testing.T) {
	for _, state := range []string{"first read", "followed"} {
		t.Run(state, func(t *testing.T) {
			api, followed, own := followedRollouts(t, func(string, string, string) bool { return true })
			release := func() {}
			if state == "first read" {
				hold := make(chan struct{})
				api.holdRest, release = hold, sync.OnceFunc(func() { close(hold) })
				t.Cleanup(release)
			}
			ctx := wideCaller("a@example.com")
			done := make(chan error, 1)
			go func() {
				_, err := followed.GetNamespaceTimeline(ctx, "", 24, 100, "")
				done <- err
			}()
			if state == "followed" {
				if err := <-done; err != nil {
					t.Fatal(err)
				}
				before, err := own.GetNamespaceTimeline(ctx, "", 24, 100, "")
				if err != nil {
					t.Fatal(err)
				}
				changeRollouts(t, api)
				after, err := own.GetNamespaceTimeline(ctx, "", 24, 100, "")
				if err != nil {
					t.Fatal(err)
				}
				if reflect.DeepEqual(before.RolloutHistory, after.RolloutHistory) {
					t.Fatal("the changes change no row")
				}
			} else {
				// the watches say the changes first; the later pages, held until then, still show what was there before
				if !eventually(t, 5*time.Second, func() bool {
					api.mu.Lock()
					defer api.mu.Unlock()
					return api.watches == len(rolloutKinds)
				}) {
					t.Fatal("no watch during the first read")
				}
				changeRollouts(t, api)
				time.Sleep(300 * time.Millisecond)
				release()
				if err := <-done; err != nil {
					t.Fatal(err)
				}
			}
			want, err := own.GetNamespaceTimeline(ctx, "", 24, 100, "")
			if err != nil {
				t.Fatal(err)
			}
			var got *TimelineResult
			if !eventually(t, 10*time.Second, func() bool {
				got, err = followed.GetNamespaceTimeline(ctx, "", 24, 100, "")
				return err == nil && reflect.DeepEqual(got.RolloutHistory, want.RolloutHistory)
			}) {
				t.Fatalf("%d rollouts followed, or in another order; a read gives %d (%v)", len(got.RolloutHistory), len(want.RolloutHistory), err)
			}
			api.mu.Lock()
			defer api.mu.Unlock()
			if api.watches != len(rolloutKinds) {
				t.Errorf("%d watches, want one a kind", api.watches)
			}
		})
	}
}
