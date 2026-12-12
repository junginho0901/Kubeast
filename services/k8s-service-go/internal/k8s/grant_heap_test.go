//go:build !race

package k8s

import (
	"fmt"
	"os"
	gort "runtime"
	"runtime/pprof"
	"testing"

	rbacv1 "k8s.io/api/rbac/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/scheme"
	k8stesting "k8s.io/client-go/testing"
)

// sw8Lists are the RBAC lists of the SW-8 seed (rbac-seed.py's shape: 500 bindings in each of 10 namespaces, 1,995
// cluster roles of two to six rules and five of 1,600, 50 different bundles of rules) as the bytes a cluster sends. Each
// read of a list decodes them again, so what a watch holds is what it would hold of a list it read, not of objects
// made in the test (those share their strings and have exact capacities, which makes the old shapes look small).
type sw8Lists struct {
	mode string
	raw  map[string][]byte
}

func (l sw8Lists) decodeFresh(resource string) runtime.Object {
	out, err := runtime.Decode(scheme.Codecs.UniversalDeserializer(), l.raw[resource])
	if err != nil {
		panic(err)
	}
	return out
}

func sw8Bundle(i int) []rbacv1.PolicyRule {
	verbs := [][]string{{"get", "list", "watch"}, {"get", "list", "create"}, {"update", "patch", "delete"}, {"get", "watch", "list"}}
	groups := []string{"", "apps", "batch", "networking.k8s.io", "example.com"}
	n := 2 + i%5
	rules := make([]rbacv1.PolicyRule, n)
	for j := range rules {
		rules[j] = rbacv1.PolicyRule{
			Verbs:     append([]string(nil), verbs[(i+j)%len(verbs)]...),
			APIGroups: []string{groups[(i+j)%len(groups)]},
			Resources: []string{fmt.Sprintf("resource-%d", (i*7+j)%40)},
		}
	}
	return rules
}

func sw8Build(t *testing.T, mode string, bindingsPerNS, namespaces, roles, bigRules int) sw8Lists {
	t.Helper()
	rbl := &rbacv1.RoleBindingList{}
	for n := 0; n < namespaces; n++ {
		ns := fmt.Sprintf("team-%d", n)
		for i := 0; i < bindingsPerNS; i++ {
			rbl.Items = append(rbl.Items, rbacv1.RoleBinding{
				ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("binding-%d", i), Namespace: ns, ResourceVersion: fmt.Sprint(1000 + n*bindingsPerNS + i), UID: "00000000-0000-0000-0000-000000000000",
					Labels: map[string]string{"app.kubernetes.io/managed-by": "seed"}},
				Subjects: []rbacv1.Subject{
					{Kind: rbacv1.UserKind, APIGroup: rbacv1.GroupName, Name: fmt.Sprintf("user-%d-%d@example.com", n, i)},
					{Kind: rbacv1.GroupKind, APIGroup: rbacv1.GroupName, Name: fmt.Sprintf("group-%d", i%50)},
				},
				RoleRef: rbacv1.RoleRef{APIGroup: rbacv1.GroupName, Kind: "ClusterRole", Name: fmt.Sprintf("seed-role-%d", (n*bindingsPerNS+i)%roles)},
			})
		}
	}
	crl := &rbacv1.ClusterRoleList{}
	for i := 0; i < roles; i++ {
		crl.Items = append(crl.Items, rbacv1.ClusterRole{
			ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("seed-role-%d", i), ResourceVersion: fmt.Sprint(5000 + i), UID: "00000000-0000-0000-0000-000000000000",
				Labels: map[string]string{"app.kubernetes.io/managed-by": "seed"}},
			Rules: sw8Bundle(i % 50),
		})
	}
	for b := 0; b < 5; b++ {
		big := make([]rbacv1.PolicyRule, bigRules)
		for j := range big {
			big[j] = rbacv1.PolicyRule{Verbs: []string{"get"}, APIGroups: []string{"example.com"}, Resources: []string{fmt.Sprintf("big-%d-%d", b, j)}, ResourceNames: []string{fmt.Sprintf("name-%d", j)}}
		}
		crl.Items = append(crl.Items, rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("seed-big-%d", b), ResourceVersion: fmt.Sprint(9000 + b)}, Rules: big})
	}
	media := "application/json"
	if mode == "protobuf" {
		media = "application/vnd.kubernetes.protobuf"
	}
	info, ok := runtime.SerializerInfoForMediaType(scheme.Codecs.SupportedMediaTypes(), media)
	if !ok {
		t.Fatal("no serializer for " + media)
	}
	enc := scheme.Codecs.EncoderForVersion(info.Serializer, rbacv1.SchemeGroupVersion)
	encode := func(o runtime.Object) []byte {
		b, err := runtime.Encode(enc, o)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	return sw8Lists{mode: mode, raw: map[string][]byte{
		"rolebindings":        encode(rbl),
		"clusterrolebindings": encode(&rbacv1.ClusterRoleBindingList{}),
		"roles":               encode(&rbacv1.RoleList{}),
		"clusterroles":        encode(crl),
	}}
}

func heapAfterGC() gort.MemStats {
	gort.GC()
	gort.GC()
	var m gort.MemStats
	gort.ReadMemStats(&m)
	return m
}

// held is what the SW-8 gate reads: the heap the process got from the OS and has not given back, and the stacks.
func held(m gort.MemStats) uint64 { return m.HeapSys - m.HeapReleased + m.StackInuse }

const mib = 1 << 20

func TestGrantWatchHeapAtSW8Scale(t *testing.T) {
	if os.Getenv("KUBEAST_HEAP_MEASURE") == "" {
		t.Skip("KUBEAST_HEAP_MEASURE=1")
	}
	type run struct {
		name                 string
		mode                 string
		perNS, ns, roles, rr int
		times                int
	}
	for _, c := range []run{
		{"json", "json", 500, 10, 1995, 1600, 3},
		{"protobuf", "protobuf", 500, 10, 1995, 1600, 3},
		{"json-half", "json", 250, 10, 995, 800, 1},
	} {
		lists := sw8Build(t, c.mode, c.perNS, c.ns, c.roles, c.rr)
		objects := c.perNS*c.ns + c.roles + 5
		for i := 0; i < c.times; i++ {
			r := newGrantRig(t, true)
			r.cs.PrependReactor("list", "*", func(a k8stesting.Action) (bool, runtime.Object, error) {
				return true, lists.decodeFresh(a.GetResource().Resource), nil
			})
			m0 := heapAfterGC()
			g := r.started(t)
			m1 := heapAfterGC()
			if path := os.Getenv("KUBEAST_HEAP_PROFILE"); path != "" && c.name == "json" && i == 0 {
				f, err := os.Create(path)
				if err != nil {
					t.Fatal(err)
				}
				if err := pprof.Lookup("heap").WriteTo(f, 0); err != nil {
					t.Fatal(err)
				}
				f.Close()
			}
			gort.KeepAlive(g)
			dAlloc := (float64(m1.HeapAlloc) - float64(m0.HeapAlloc)) / mib
			dInuse := (float64(m1.HeapInuse) - float64(m0.HeapInuse)) / mib
			dObjs := int64(m1.HeapObjects) - int64(m0.HeapObjects)
			dHeld := (float64(held(m1)) - float64(held(m0))) / mib
			t.Logf("MEASURE %s #%d HeapAlloc %+.2f MiB | HeapInuse %+.2f MiB | HeapObjects %+d | held %+.2f MiB | bytes/object %.0f (objects %d)",
				c.name, i, dAlloc, dInuse, dObjs, dHeld, dAlloc*mib/float64(objects), objects)
			r.b.stopGrants()
			g = nil
			_ = g
		}
	}
}
