package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// limitProm answers instant queries by which metric and which ReplicaSet the query names, keeps what it was asked and
// can hold every answer for a time.
type limitProm struct {
	mu    sync.Mutex
	asked []string
	delay time.Duration
	fail  bool
	// value gives the answer for a metric name and a ReplicaSet name; ok false is an empty answer
	value func(metric, set string) (float64, bool)
}

func (p *limitProm) serve(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query().Get("query")
	p.mu.Lock()
	p.asked = append(p.asked, query)
	p.mu.Unlock()
	if p.delay > 0 {
		select {
		case <-time.After(p.delay):
		case <-r.Context().Done():
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	if p.fail {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"status":"error","errorType":"execution","error":"boom"}`))
		return
	}
	metric := "throttle"
	switch {
	case strings.Contains(query, "container_memory_working_set_bytes"):
		metric = "memory"
	case strings.Contains(query, "kube_pod_container_status_last_terminated_reason"):
		metric = "oom"
	}
	set := ""
	for _, name := range []string{"web-1", "web-2", "web-3", "web-4", "web-5", "api-1", "api-2"} {
		if strings.Contains(query, `pod=~"`+name+`-[a-z0-9]+"`) {
			set = name
		}
	}
	if v, ok := p.value(metric, set); ok {
		_, _ = fmt.Fprintf(w, `{"status":"success","data":{"resultType":"vector","result":[{"metric":{},"value":[1,"%v"]}]}}`, v)
		return
	}
	_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[]}}`))
}

func withResources(rs appsv1.ReplicaSet, cpu string) appsv1.ReplicaSet {
	rs.Spec.Template.Spec.Containers[0].Resources.Limits = corev1.ResourceList{corev1.ResourceCPU: resource.MustParse(cpu)}
	return rs
}

func limitRead(t *testing.T, api *changesAPI, prom *limitProm, namespace string, opts ChangesOptions) (*TimelineChangesResult, time.Duration) {
	t.Helper()
	return limitReadAs(t, context.Background(), api, prom, namespace, opts)
}

func limitReadAs(t *testing.T, ctx context.Context, api *changesAPI, prom *limitProm, namespace string, opts ChangesOptions) (*TimelineChangesResult, time.Duration) {
	t.Helper()
	promDiscoveryEnv(t)
	s := api.service(t)
	if prom != nil {
		srv := httptest.NewServer(http.HandlerFunc(prom.serve))
		t.Cleanup(srv.Close)
		s.defaultBundle.Load().promExt = &promExternal{baseURL: srv.URL}
	}
	_, since, until := chgWindow()
	started := time.Now()
	res, err := s.GetTimelineChangesWith(ctx, namespace, since, until, TimelineChangesMax, opts)
	if err != nil {
		t.Fatal(err)
	}
	return res, time.Since(started)
}

func rolloutOf(res *TimelineChangesResult, name string) TimelineChange {
	for _, ch := range res.Changes {
		if ch.What == "rollout" && ch.Name == name {
			return ch
		}
	}
	return TimelineChange{}
}

// A rollout that changed a container's resources, with no event or restart after it, says what the new pods measured against
// the old ones over windows of one length; a rollout that changed the image alone says nothing; asked not to, the answer is
// the bytes it was whatever Prometheus holds.
func TestLimitEffect_AResourceChangeIsMeasuredAndAnImageChangeIsNot(t *testing.T) {
	now, _, _ := chgWindow()
	old := chgReplicaSet("shop", "web-1", "web", "1", now.Add(-48*time.Hour), "web:1")
	next := withResources(chgReplicaSet("shop", "web-2", "web", "2", now.Add(-time.Hour), "web:1"), "200m")
	oldApi := chgReplicaSet("shop", "api-1", "api", "1", now.Add(-48*time.Hour), "api:1")
	nextApi := chgReplicaSet("shop", "api-2", "api", "2", now.Add(-time.Hour), "api:2")
	api := &changesAPI{rs: []appsv1.ReplicaSet{old, next, oldApi, nextApi}}
	prom := &limitProm{value: func(metric, set string) (float64, bool) {
		switch {
		case metric == "throttle" && set == "web-2":
			return 0.30, true
		case metric == "throttle" && set == "web-1":
			return 0.02, true
		case metric == "memory" && set == "web-2":
			return 0.93, true
		case metric == "oom" && set == "web-2":
			return 2, true
		}
		return 0, false
	}}
	res, _ := limitRead(t, api, prom, "shop", ChangesOptions{LimitEffect: true})
	web := rolloutOf(res, "web")
	if web.LimitEffect == nil || web.LimitEffectNotRead != "" {
		t.Fatalf("web rollout %+v", web)
	}
	e := web.LimitEffect
	if e.After.ReplicaSet != "web-2" || e.Before.ReplicaSet != "web-1" || e.Window == "" || e.After.Read == "" || e.Before.Read == "" {
		t.Fatalf("effect %+v", e)
	}
	if e.After.CPUThrottled == nil || *e.After.CPUThrottled != 0.30 || e.Before.CPUThrottled == nil || *e.Before.CPUThrottled != 0.02 {
		t.Fatalf("throttling %+v %+v", e.After, e.Before)
	}
	if e.After.MemoryOfLimit == nil || *e.After.MemoryOfLimit != 0.93 || e.Before.MemoryOfLimit != nil {
		t.Fatalf("memory %+v %+v", e.After, e.Before)
	}
	if e.After.OOMKilled == nil || *e.After.OOMKilled != 2 || e.Before.OOMKilled != nil {
		t.Fatalf("oom %+v %+v", e.After, e.Before)
	}
	if got := rolloutOf(res, "api"); got.LimitEffect != nil || got.LimitEffectNotRead != "" {
		t.Fatalf("an image change has a limit effect: %+v", got)
	}
	// six queries for the one resource change: three metrics for each ReplicaSet
	if len(prom.asked) != 6 {
		t.Fatalf("queries %d: %v", len(prom.asked), prom.asked)
	}
	for _, name := range []string{"container_cpu_cfs_throttled_periods_total", "container_cpu_cfs_periods_total", "container_memory_working_set_bytes", "kube_pod_container_resource_limits", "kube_pod_container_status_last_terminated_reason"} {
		found := false
		for _, q := range prom.asked {
			found = found || strings.Contains(q, name)
		}
		if !found {
			t.Errorf("no query holds %s", name)
		}
	}

	// off: the answer's bytes do not depend on what Prometheus holds, and nothing is asked
	off := &limitProm{value: prom.value}
	resOff, _ := limitRead(t, &changesAPI{rs: []appsv1.ReplicaSet{old, next, oldApi, nextApi}}, off, "shop", ChangesOptions{})
	if len(off.asked) != 0 {
		t.Fatalf("asked while off: %v", off.asked)
	}
	a, _ := json.Marshal(resOff)
	if strings.Contains(string(a), "limit_effect") {
		t.Fatalf("off: %s", a)
	}
}

// A failed query, an answer after the two seconds and a window under a minute are said in limit_effect_not_read, and
// no limit_effect stands for a part that was not read.
func TestLimitEffect_WhatCannotBeReadIsSaid(t *testing.T) {
	now, _, _ := chgWindow()
	old := chgReplicaSet("shop", "web-1", "web", "1", now.Add(-48*time.Hour), "web:1")
	next := withResources(chgReplicaSet("shop", "web-2", "web", "2", now.Add(-time.Hour), "web:1"), "200m")
	mk := func() *changesAPI { return &changesAPI{rs: []appsv1.ReplicaSet{old, next}} }
	one := func(float64) func(string, string) (float64, bool) {
		return func(string, string) (float64, bool) { return 0.1, true }
	}(0)

	res, _ := limitRead(t, mk(), &limitProm{fail: true, value: one}, "shop", ChangesOptions{LimitEffect: true})
	if ch := rolloutOf(res, "web"); ch.LimitEffect != nil || !strings.Contains(ch.LimitEffectNotRead, "failed") {
		t.Fatalf("failed query: %+v", ch)
	}

	res, took := limitRead(t, mk(), &limitProm{delay: 5 * time.Second, value: one}, "shop", ChangesOptions{LimitEffect: true})
	if ch := rolloutOf(res, "web"); ch.LimitEffect != nil || ch.LimitEffectNotRead == "" {
		t.Fatalf("slow queries: %+v", ch)
	}
	if took > limitEffectWait+2*time.Second {
		t.Fatalf("the read took %s, over the %s a call may take", took, limitEffectWait)
	}

	young := withResources(chgReplicaSet("shop", "web-2", "web", "2", now.Add(-20*time.Second), "web:1"), "200m")
	res, _ = limitRead(t, &changesAPI{rs: []appsv1.ReplicaSet{old, young}}, &limitProm{value: one}, "shop", ChangesOptions{LimitEffect: true})
	if ch := rolloutOf(res, "web"); ch.LimitEffect != nil || !strings.Contains(ch.LimitEffectNotRead, "under a minute") {
		t.Fatalf("young rollout: %+v", ch)
	}

	res, _ = limitRead(t, mk(), nil, "shop", ChangesOptions{LimitEffect: true})
	if ch := rolloutOf(res, "web"); ch.LimitEffect != nil || !strings.Contains(ch.LimitEffectNotRead, "no Prometheus") {
		t.Fatalf("no Prometheus: %+v", ch)
	}
}

// Of four resource changes only the newest three are measured, the fourth says so; the queries of all three go side by side
// within the three seconds.
func TestLimitEffect_OnlyTheNewestThreeAreMeasured(t *testing.T) {
	now, _, _ := chgWindow()
	var sets []appsv1.ReplicaSet
	for i, name := range []string{"web", "api", "app", "job"} {
		sets = append(sets, chgReplicaSet("shop", name+"-1", name, "1", now.Add(-48*time.Hour), name+":1"),
			withResources(chgReplicaSet("shop", name+"-2", name, "2", now.Add(-time.Duration(30+i*10)*time.Minute), name+":1"), "100m"))
	}
	prom := &limitProm{delay: 400 * time.Millisecond, value: func(string, string) (float64, bool) { return 0.5, true }}
	res, took := limitRead(t, &changesAPI{rs: sets}, prom, "shop", ChangesOptions{LimitEffect: true})
	measured, said := 0, 0
	for _, ch := range res.Changes {
		if ch.LimitEffect != nil {
			measured++
		}
		if strings.Contains(ch.LimitEffectNotRead, "newest 3") {
			said++
			if ch.Name != "job" {
				t.Fatalf("the oldest is the one left out, not %s", ch.Name)
			}
		}
	}
	if measured != 3 || said != 1 {
		t.Fatalf("measured %d, said %d", measured, said)
	}
	if len(prom.asked) != 18 {
		t.Fatalf("queries %d", len(prom.asked))
	}
	if took > 2*time.Second {
		t.Fatalf("eighteen queries of 400 ms did not run side by side: %s", took)
	}
}

// Only the container whose resources changed is asked about (a sidecar's numbers do not mix in), the memory limit is read as
// the highest one in the window (a Recreate rollout has no pod of the old ReplicaSet at the rollout's time), an OOMKilled
// count with no pod ended that way is 0 and not left out, and a store with nothing for these pods is not_read.
func TestLimitEffect_OnlyTheChangedContainerAndHonestZeros(t *testing.T) {
	now, _, _ := chgWindow()
	old := chgReplicaSet("shop", "web-1", "web", "1", now.Add(-48*time.Hour), "web:1")
	old.Spec.Template.Spec.Containers = append(old.Spec.Template.Spec.Containers, corev1.Container{Name: "proxy", Image: "proxy:1"})
	next := withResources(chgReplicaSet("shop", "web-2", "web", "2", now.Add(-time.Hour), "web:1"), "200m")
	next.Spec.Template.Spec.Containers = append(next.Spec.Template.Spec.Containers, corev1.Container{Name: "proxy", Image: "proxy:1"})
	prom := &limitProm{value: func(metric, set string) (float64, bool) {
		if metric == "oom" {
			return 0, true // restart series and no OOMKilled: 0
		}
		return 0.1, true
	}}
	res, _ := limitRead(t, &changesAPI{rs: []appsv1.ReplicaSet{old, next}}, prom, "shop", ChangesOptions{LimitEffect: true})
	e := rolloutOf(res, "web").LimitEffect
	if e == nil || e.After.OOMKilled == nil || *e.After.OOMKilled != 0 || e.Before.OOMKilled == nil || *e.Before.OOMKilled != 0 {
		t.Fatalf("effect %+v", e)
	}
	for _, q := range prom.asked {
		if !strings.Contains(q, `container=~"web"`) || strings.Contains(q, "proxy") {
			t.Fatalf("a query is not of the changed container alone: %s", q)
		}
		if strings.Contains(q, "kube_pod_container_resource_limits") && !strings.Contains(q, "max_over_time(kube_pod_container_resource_limits") {
			t.Fatalf("the memory limit is not read over the window: %s", q)
		}
		if strings.Contains(q, "last_terminated_reason") && !strings.Contains(q, ") * 0)") {
			t.Fatalf("no zero for an OOMKilled count: %s", q)
		}
	}

	none := &limitProm{value: func(string, string) (float64, bool) { return 0, false }}
	res, _ = limitRead(t, &changesAPI{rs: []appsv1.ReplicaSet{old, next}}, none, "shop", ChangesOptions{LimitEffect: true})
	if ch := rolloutOf(res, "web"); ch.LimitEffect != nil || !strings.Contains(ch.LimitEffectNotRead, "no series") {
		t.Fatalf("a store with nothing: %+v", ch)
	}
}

// A grant limited to namespaces reads no Prometheus for it while PROMETHEUS_NAMESPACE_SCOPED_READS is off, as prometheus_query
// is refused; with it on the read goes through the grant's namespaces.
func TestLimitEffect_AGrantLimitedToNamespacesFollowsPrometheusQuery(t *testing.T) {
	now, _, _ := chgWindow()
	old := chgReplicaSet("shop", "web-1", "web", "1", now.Add(-48*time.Hour), "web:1")
	next := withResources(chgReplicaSet("shop", "web-2", "web", "2", now.Add(-time.Hour), "web:1"), "200m")
	ctx := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}, Namespaces: map[string][]string{"default": {"shop"}}})
	value := func(string, string) (float64, bool) { return 0.2, true }

	t.Setenv("PROMETHEUS_NAMESPACE_SCOPED_READS", "")
	prom := &limitProm{value: value}
	res, _ := limitReadAs(t, ctx, &changesAPI{rs: []appsv1.ReplicaSet{old, next}}, prom, "shop", ChangesOptions{LimitEffect: true})
	if ch := rolloutOf(res, "web"); ch.LimitEffect != nil || !strings.Contains(ch.LimitEffectNotRead, "limited to namespaces") || len(prom.asked) != 0 {
		t.Fatalf("a limited grant: %+v asked %d", ch, len(prom.asked))
	}

	t.Setenv("PROMETHEUS_NAMESPACE_SCOPED_READS", "true")
	prom = &limitProm{value: value}
	res, _ = limitReadAs(t, ctx, &changesAPI{rs: []appsv1.ReplicaSet{old, next}}, prom, "shop", ChangesOptions{LimitEffect: true})
	if ch := rolloutOf(res, "web"); ch.LimitEffect == nil || len(prom.asked) == 0 {
		t.Fatalf("a limited grant with scoped reads: %+v asked %d", ch, len(prom.asked))
	}
}
