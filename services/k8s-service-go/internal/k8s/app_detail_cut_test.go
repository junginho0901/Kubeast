package k8s

import (
	"encoding/json"
	"fmt"
	"slices"
	"testing"
)

// An application's screen names at most appObjectsListed objects of a kind: those with a problem stay and come first,
// and the counts are of all.
func TestApplicationDetailNamesAtMostSoManyOfAKind(t *testing.T) {
	d := &appDetail{key: "shop/web"}
	for i := range 5000 {
		d.objects = append(d.objects, ApplicationObject{Kind: "ConfigMap", Namespace: "shop", Name: fmt.Sprintf("config-%05d", i)})
	}
	for i := range 300 {
		o := ApplicationObject{Group: "apps", Kind: "Deployment", Namespace: "shop", Name: fmt.Sprintf("web-%03d", i), State: appLevelNames[appHealthy]}
		switch i {
		case 298:
			o.State = appLevelNames[appWarning]
		case 299:
			o.State = appLevelNames[appError]
		}
		d.objects = append(d.objects, o)
		pod := ApplicationObject{Kind: "Pod", Namespace: "shop", Name: o.Name + "-x", State: o.State}
		d.pods = append(d.pods, pod)
	}
	d.objects = append(d.objects, ApplicationObject{Kind: "Service", Namespace: "shop", Name: "web"})
	out := d.answer(&ApplicationList{})
	listed := map[string][]string{}
	for _, o := range out.Objects {
		listed[o.Kind] = append(listed[o.Kind], o.Name)
	}
	for kind, want := range map[string]int{"ConfigMap": 200, "Deployment": 200, "Pod": 200, "Service": 1} {
		if len(listed[kind]) != want {
			t.Errorf("%s: %d listed, want %d", kind, len(listed[kind]), want)
		}
	}
	if got := listed["Deployment"]; len(got) == 200 && (got[0] != "web-299" || got[1] != "web-298" || got[2] != "web-000") {
		t.Errorf("Deployments begin with %v, want the error, the warning, then by name", got[:3])
	}
	if got := listed["Pod"]; len(got) == 200 && got[0] != "web-299-x" {
		t.Errorf("Pods begin with %v", got[:3])
	}
	if got := listed["ConfigMap"]; len(got) == 200 && (got[0] != "config-00000" || got[199] != "config-00199") {
		t.Errorf("ConfigMaps: %s to %s", got[0], got[199])
	}
	if out.Total != 5601 || out.PodsTotal != 300 || out.Counts["ConfigMap"] != 5000 || out.Counts["Deployment"] != 300 || out.Counts["Pod"] != 300 {
		t.Errorf("total %d, pods %d, counts %v: want those of all", out.Total, out.PodsTotal, out.Counts)
	}
	b, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("answer: %d objects, %d bytes", len(out.Objects), len(b))
}

// Of the Pods with a problem those still wanted to run come before the ended ones, which come before the healthy.
func TestApplicationDetailKeepsTheFailingPodOverEndedOnes(t *testing.T) {
	type rows struct {
		prefix, phase string
		health        uint8
		n             int
	}
	// why names the Pod the application's reason points at, where it points at one
	listed := func(reverse bool, why string, in ...rows) []string {
		var pods []*podRow
		for _, r := range in {
			for i := range r.n {
				pods = append(pods, &podRow{namespace: "shop", name: fmt.Sprintf("%s-%03d", r.prefix, i), phase: r.phase, health: r.health})
			}
		}
		if reverse {
			slices.Reverse(pods)
		}
		fold := newAppFold(nil, nil, true)
		for _, p := range pods {
			fold.add(p)
		}
		d := &appDetail{key: "shop/web"}
		for _, g := range fold.list() {
			d.pods = append(d.pods, g.pods...)
		}
		list := &ApplicationList{}
		if why != "" {
			list.Applications = []*ApplicationRow{{Key: d.key, Reason: &AppObjectRef{Kind: "Pod", Namespace: "shop", Name: why}}}
		}
		var names []string
		for _, o := range d.answer(list).Objects {
			names = append(names, o.Name)
		}
		return names
	}
	evicted := rows{"a-evicted", "Failed", podHealthError, 250}
	failing := rows{"z-failing", "Pending", podHealthError, 1}
	waiting := rows{"z-waiting", "Pending", podHealthWarn, 250}
	for _, reverse := range []bool{false, true} {
		got := listed(reverse, "", evicted, failing, rows{"z-waiting", "Pending", podHealthWarn, 1}, rows{"b-up", "Running", podHealthOK, 1})
		if len(got) != appObjectsListed || got[0] != "z-failing-000" || got[1] != "a-evicted-000" || got[20] != "a-evicted-019" ||
			got[21] != "z-waiting-000" || got[22] != "a-evicted-020" || got[199] != "a-evicted-197" {
			t.Errorf("reverse %v: %d listed, %v ... %v ... %s", reverse, len(got), got[:3], got[20:23], got[len(got)-1])
		}
		if got := listed(reverse, "", rows{"a-up", "Running", podHealthOK, 250}, rows{"z-evicted", "Failed", podHealthError, 1}); got[0] != "z-evicted-000" {
			t.Errorf("reverse %v: an ended Pod with a problem stands behind the healthy: %v", reverse, got[:3])
		}
		// more warnings than are listed leave the ended errors in
		if got := listed(reverse, "", rows{"tool", "Failed", podHealthError, 1}, waiting); got[0] != "tool-000" || got[1] != "z-waiting-000" {
			t.Errorf("reverse %v: the one failed Pod among many waiting: %v", reverse, got[:3])
		}
		got = listed(reverse, "", rows{"oom", "Failed", podHealthError, 10}, waiting)
		if got[0] != "oom-000" || got[9] != "oom-009" || got[10] != "z-waiting-000" {
			t.Errorf("reverse %v: ten OOMKilled among many waiting: %v ... %v", reverse, got[:3], got[9:11])
		}
		// the Pod the reason names is one of the ended errors that stay before the warnings
		got = listed(reverse, "z-last-000", evicted, rows{"z-last", "Failed", podHealthError, 1}, waiting)
		if got[0] != "z-last-000" || got[19] != "a-evicted-018" || got[20] != "z-waiting-000" || slices.Index(got, "a-evicted-019") >= 0 {
			t.Errorf("reverse %v: the reason's Pod: %v ... %v", reverse, got[:3], got[19:22])
		}
		// a Pod that succeeded has ended too
		got = listed(reverse, "", rows{"a-done", "Succeeded", podHealthError, 250}, failing)
		if got[0] != "z-failing-000" {
			t.Errorf("reverse %v: a succeeded Pod stands before the failing one: %v", reverse, got[:3])
		}
	}
}
