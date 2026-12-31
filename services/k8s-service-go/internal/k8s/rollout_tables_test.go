package k8s

import (
	"context"
	"math/rand/v2"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
)

// Filled in any order, the tables give what a read of the same objects gives, rows and order.
func TestTheRolloutTablesGiveWhatAReadGives(t *testing.T) {
	r := rand.New(rand.NewPCG(3, 4))
	api := randomRollouts(r, time.Now().Truncate(time.Second), time.Hour) // whole seconds, as the wire carries
	// an API server lists by namespace/name
	key := func(m metav1.ObjectMeta) string { return m.Namespace + "/" + m.Name }
	slices.SortFunc(api.deploys, func(a, b appsv1.Deployment) int { return strings.Compare(key(a.ObjectMeta), key(b.ObjectMeta)) })
	slices.SortFunc(api.sets, func(a, b appsv1.ReplicaSet) int { return strings.Compare(key(a.ObjectMeta), key(b.ObjectMeta)) })
	slices.SortFunc(api.revs, func(a, b appsv1.ControllerRevision) int { return strings.Compare(key(a.ObjectMeta), key(b.ObjectMeta)) })
	deploys, sets, revs := newDeploymentTable(), newReplicaSetTable(), newRevisionTable()
	for _, i := range r.Perm(len(api.deploys)) {
		d := &api.deploys[i]
		d.UID, d.ResourceVersion = types.UID("d/"+key(d.ObjectMeta)), "1"
		deploys.put(d)
	}
	for _, i := range r.Perm(len(api.sets)) {
		rs := &api.sets[i]
		rs.UID, rs.ResourceVersion = types.UID("rs/"+key(rs.ObjectMeta)), "1"
		sets.put(rs)
	}
	for _, i := range r.Perm(len(api.revs)) {
		cr := &api.revs[i]
		cr.UID, cr.ResourceVersion = types.UID("cr/"+key(cr.ObjectMeta)), "1"
		revs.put(cr)
	}
	shared, _ := api.start(t)
	client := shared.defaultBundle.Load().cacheClient
	for _, ns := range []string{"", "beta", "none"} {
		ctx := context.Background()
		wantKeys, err := readRolloutDeployments(ctx, client, ns)
		if err != nil {
			t.Fatal(err)
		}
		if got := deploymentKeys(deploys, ns); !reflect.DeepEqual(got, wantKeys) {
			t.Errorf("deployments of %q: %d, a read gives %d", ns, len(got), len(wantKeys))
		}
		wantSets, err := readRolloutReplicaSets(ctx, client, ns, time.Time{})
		if err != nil {
			t.Fatal(err)
		}
		if got := sets.rows(ns); !slices.EqualFunc(got, wantSets, func(a, b rolloutRS) bool { return reflect.DeepEqual(a, b) }) {
			t.Errorf("replicasets of %q: %d, a read gives %d, or in another order", ns, len(got), len(wantSets))
		}
		wantRevs, err := readRolloutRevisions(ctx, client, ns, time.Time{})
		if err != nil {
			t.Fatal(err)
		}
		if got := revs.rows(ns); !slices.EqualFunc(got, wantRevs, func(a, b rolloutCR) bool { return reflect.DeepEqual(a, b) }) {
			t.Errorf("revisions of %q: %d, a read gives %d, or in another order", ns, len(got), len(wantRevs))
		}
	}
}

func versionedSet(namespace, name, version, revision string) *appsv1.ReplicaSet {
	rs := &appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{Namespace: namespace, Name: name, UID: types.UID(namespace + "/" + name), ResourceVersion: version,
		OwnerReferences: []metav1.OwnerReference{{Kind: "Deployment", Name: "web"}}}}
	if revision != "" {
		rs.Annotations = map[string]string{"deployment.kubernetes.io/revision": revision}
	}
	return rs
}

// A page read before what the watch said does not undo it.
func TestARolloutTableKeepsTheLaterState(t *testing.T) {
	table := newReplicaSetTable()
	revisions := func() []int64 {
		var all []int64
		for _, rs := range table.rows("") {
			all = append(all, rs.revision)
		}
		return all
	}
	table.put(versionedSet("a", "changed", "20", "2"))
	table.put(versionedSet("a", "changed", "9", "1")) // the page: older
	table.drop(versionedSet("a", "gone", "30", "3"))
	table.put(versionedSet("a", "gone", "10", "3"))
	table.put(versionedSet("a-b", "unfit", "40", "")) // no revision now
	table.put(versionedSet("a-b", "unfit", "11", "4"))
	if got := revisions(); !slices.Equal(got, []int64{2}) {
		t.Fatalf("revisions %v, want only the changed one's later state", got)
	}
	table.put(versionedSet("a-b", "unfit", "41", "5")) // fits again, and "a-b/" lists before "a/"
	if got := revisions(); !slices.Equal(got, []int64{5, 2}) {
		t.Errorf("revisions %v, want [5 2]", got)
	}
	table.whole()
	table.put(versionedSet("a", "changed", "50", "")) // no longer a rollout
	table.drop(versionedSet("a-b", "unfit", "51", "5"))
	rows, bytes := table.size()
	if rows != 0 || bytes != 0 || len(table.rows("")) != 0 || len(table.rows("a")) != 0 {
		t.Errorf("%d rows, %d bytes left, want none", rows, bytes)
	}
}

// A version that is no number ends the follow of its kind, as for the events.
func TestARolloutTableOfAVersionThatIsNoNumberIsNotUsed(t *testing.T) {
	meta := metav1.ObjectMeta{Namespace: "a", Name: "x", UID: "x", ResourceVersion: "v1"}
	for _, c := range []struct {
		table  followTable
		object runtime.Object
	}{
		{newDeploymentTable(), &appsv1.Deployment{ObjectMeta: meta}},
		{newReplicaSetTable(), &appsv1.ReplicaSet{ObjectMeta: meta}}, // one that is no rollout counts too
		{newRevisionTable(), &appsv1.ControllerRevision{ObjectMeta: meta}},
	} {
		unfit := c.table.(interface{ unusable() bool })
		if unfit.unusable() {
			t.Fatalf("%T unusable when empty", c.object)
		}
		c.table.put(c.object)
		if rows, _ := c.table.size(); !unfit.unusable() || rows != 0 {
			t.Errorf("%T of version v1: unusable %v, %d rows", c.object, unfit.unusable(), rows)
		}
	}
}
