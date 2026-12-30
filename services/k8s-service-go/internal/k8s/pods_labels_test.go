package k8s

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
)

// labelledRows are the rows of pods with random labels, some with none and some with an empty value, and the pods.
func labelledRows(n int) ([]*podRow, []*corev1.Pod) {
	rng := rand.New(rand.NewSource(7))
	in := newInterner()
	var rows []*podRow
	var pods []*corev1.Pod
	for i := range n {
		p := overviewPod([]string{"a", "b", "c"}[rng.Intn(3)], fmt.Sprintf("p%d", i), corev1.PodRunning)
		p.Labels = map[string]string{}
		if rng.Intn(5) > 0 {
			for _, key := range []string{"app", "tier", "env", "Team", "app.kubernetes.io/name"} {
				if rng.Intn(2) == 0 {
					p.Labels[key] = []string{"", "web", "DB", "prod", "v2"}[rng.Intn(5)]
				}
			}
		}
		pods = append(pods, p)
		rows = append(rows, toPodRow(p, in))
	}
	return rows, pods
}

// countedByHand is what the answers must say, counted pod by pod.
func countedByHand(pods []*corev1.Pod) (map[string]int, map[string]map[string]int) {
	names, values := map[string]int{}, map[string]map[string]int{}
	for _, p := range pods {
		for k, v := range p.Labels {
			names[k]++
			if values[k] == nil {
				values[k] = map[string]int{}
			}
			values[k][v]++
		}
	}
	return names, values
}

func TestPodLabelCountsAreThoseOfTheRows(t *testing.T) {
	rows, pods := labelledRows(3000)
	names, values := countedByHand(pods)
	got := podLabelNamesFrom(rows, "")
	if !got.Ready || got.Total != len(names) || len(got.Names) != len(names) {
		t.Fatalf("names %+v, want %d", got, len(names))
	}
	if !slices.IsSortedFunc(got.Names, func(a, b PodLabelName) int { return strings.Compare(a.Key, b.Key) }) {
		t.Errorf("names are not in order: %+v", got.Names)
	}
	for _, n := range got.Names {
		if n.Pods != names[n.Key] || n.Values != len(values[n.Key]) {
			t.Errorf("%s: %d pods %d values, want %d and %d", n.Key, n.Pods, n.Values, names[n.Key], len(values[n.Key]))
		}
		vals := podLabelValuesFrom(rows, n.Key, "")
		if vals.Total != len(values[n.Key]) || len(vals.Values) != vals.Total {
			t.Fatalf("%s values %+v, want %v", n.Key, vals, values[n.Key])
		}
		for _, v := range vals.Values {
			if v.Pods != values[n.Key][v.Value] {
				t.Errorf("%s=%q: %d pods, want %d", n.Key, v.Value, v.Pods, values[n.Key][v.Value])
			}
		}
		if !slices.IsSortedFunc(vals.Values, func(a, b PodLabelValue) int {
			return cmp.Or(cmp.Compare(b.Pods, a.Pods), strings.Compare(a.Value, b.Value))
		}) {
			t.Errorf("%s values are not most pods first: %+v", n.Key, vals.Values)
		}
	}
	if raw := string(answerBytes(podLabelNamesFrom(nil, ""))); raw != `{"ready":true,"names":[],"total":0}`+"\n" {
		t.Errorf("no pods: %s", raw)
	}
	if raw := string(answerBytes(podLabelValuesFrom(rows, "nothing", ""))); raw != `{"ready":true,"key":"nothing","values":[],"total":0}`+"\n" {
		t.Errorf("no such name: %s", raw)
	}
}

func TestPodLabelAnswersAreCutAndSearched(t *testing.T) {
	in := newInterner()
	var rows []*podRow
	for i := range PodLabelNamesMax + 1 {
		p := overviewPod("a", fmt.Sprintf("p%d", i), corev1.PodRunning)
		p.Labels = map[string]string{fmt.Sprintf("Name-%04d", i): "x"}
		if i <= PodLabelValuesMax {
			p.Labels["id"] = fmt.Sprintf("Value-%04d", i)
		}
		rows = append(rows, toPodRow(p, in))
	}
	names := podLabelNamesFrom(rows, "")
	if len(names.Names) != PodLabelNamesMax || names.Total != PodLabelNamesMax+2 {
		t.Errorf("names: %d of %d", len(names.Names), names.Total)
	}
	values := podLabelValuesFrom(rows, "id", "")
	if len(values.Values) != PodLabelValuesMax || values.Total != PodLabelValuesMax+1 {
		t.Errorf("values: %d of %d", len(values.Values), values.Total)
	}
	// the search is asked in lower case (GetPodLabelsJSON)
	if got := podLabelNamesFrom(rows, "name-0500"); got.Total != 1 || got.Names[0].Key != "Name-0500" {
		t.Errorf("name search: %+v", got)
	}
	if got := podLabelValuesFrom(rows, "id", "value-0200"); got.Total != 1 || got.Values[0].Value != "Value-0200" {
		t.Errorf("value search: %+v", got)
	}
}

// labelPods is one labelled pod per namespace and number, namespace ns with its own label name and value.
func labelPods(namespaces ...string) []k8sruntime.Object {
	var out []k8sruntime.Object
	for i, ns := range namespaces {
		for j := 0; j <= i; j++ {
			p := overviewPod(ns, fmt.Sprintf("%s-p%d", ns, j), corev1.PodRunning)
			p.Labels = map[string]string{"app": "of-" + ns, "only-" + ns: "yes"}
			out = append(out, p)
		}
	}
	return out
}

func askLabels(s *Service, ctx context.Context, q PodLabelQuery) string {
	return said(s.GetPodLabelsJSON(ctx, q))
}

func TestPodLabelsHoldOnlyWhatTheCallerMayList(t *testing.T) {
	grants := map[string][]string{"all@example.com": {""}, "two@example.com": {"a", "b"}}
	s, _ := shareCluster(t, labelPods("a", "b", "c"), grants)
	two, all := grantCaller("two@example.com", "a", "b"), wideCaller("all@example.com")
	for _, q := range []PodLabelQuery{{}, {Key: "app"}, {Search: "only"}, {Key: "app", Search: "of"}} {
		g := watchBuilds(t, s, &buildGate{step: "place", hold: func(nth, _ int) bool { return nth == 1 }})
		wide := askNow(func() string { return askLabels(s, all, q) })
		waitFor(t, "the first build is held", func() bool { return g.held() == 1 })
		// an answer of another decision does not wait for the held one
		narrow := askNow(func() string { return askLabels(s, two, q) })
		got := narrow.wait(t)
		g.open()
		everything := wide.wait(t)
		if strings.Contains(got, "only-c") || strings.Contains(got, "of-c") {
			t.Errorf("%+v: the grant's answer holds namespace c: %s", q, got)
		}
		if q.Key == "" && !strings.Contains(everything, "only-c") || q.Key == "app" && !strings.Contains(everything, "of-c") {
			t.Errorf("%+v: the wide answer %s", q, everything)
		}
	}
	// one caller asking two things at once: neither waits for, or is handed, the other's answer
	for _, q := range []PodLabelQuery{{Key: "app"}, {Search: "only-a"}} {
		g := watchBuilds(t, s, &buildGate{step: "place", hold: func(nth, _ int) bool { return nth == 1 }})
		names := askNow(func() string { return askLabels(s, two, PodLabelQuery{}) })
		waitFor(t, "the first build is held", func() bool { return g.held() == 1 })
		other := askNow(func() string { return askLabels(s, two, q) })
		got := other.wait(t)
		g.open()
		if first := names.wait(t); got == first || !strings.Contains(first, "only-b") || strings.Contains(got, "only-b") {
			t.Errorf("%+v was answered %s, the names %s", q, got, first)
		}
	}
	for q, want := range map[*PodLabelQuery]string{
		{}:                                      `{"ready":true,"names":[{"key":"app","pods":3,"values":2},{"key":"only-a","pods":1,"values":1},{"key":"only-b","pods":2,"values":1}],"total":3}`,
		{Key: "app"}:                            `{"ready":true,"key":"app","values":[{"value":"of-b","pods":2},{"value":"of-a","pods":1}],"total":2}`,
		{Key: "app", Namespaces: []string{"a"}}: `{"ready":true,"key":"app","values":[{"value":"of-a","pods":1}],"total":1}`,
		{Search: "ONLY-B"}:                      `{"ready":true,"names":[{"key":"only-b","pods":2,"values":1}],"total":1}`,
	} {
		if got := askLabels(s, two, *q); got != want+"\n" {
			t.Errorf("%+v:\n got %s\nwant %s", q, got, want)
		}
	}
	for _, q := range []PodLabelQuery{{Namespaces: []string{"c"}}, {Key: "app", Namespaces: []string{"a", "c"}}} {
		if got := askLabels(s, two, q); !strings.HasPrefix(got, "error: ") || !strings.Contains(got, `"c"`) && !strings.Contains(got, "namespaces c ") {
			t.Errorf("%+v: %s", q, got)
		}
	}
}

// Until the rows are there the answer says so and the cluster is asked nothing: no list, no review, no watch started.
func TestPodLabelsNeverReadTheCluster(t *testing.T) {
	api := &clusterAPI{review: rbac(map[string][]string{"all@example.com": {""}})}
	s, b := api.start(t, labelPods("a")...)
	b.inf = nil
	for _, q := range []PodLabelQuery{{}, {Key: "app"}} {
		if got := askLabels(s, wideCaller("all@example.com"), q); got != `{"ready":false}`+"\n" {
			t.Errorf("no informers: %s", got)
		}
	}
	if b.inf != nil {
		t.Error("asking for labels started the informers")
	}
	held := &clusterAPI{review: api.review, holdCache: make(chan struct{})}
	s, b = held.start(t)
	b.inf = newClusterInformers(b.cacheClient, time.Hour, nil)
	t.Cleanup(b.inf.stopNow)
	t.Cleanup(func() { close(held.holdCache) })
	if got := askLabels(s, wideCaller("all@example.com"), PodLabelQuery{}); got != `{"ready":false}`+"\n" {
		t.Errorf("informers not synced: %s", got)
	}
	asked := func(c apiCall) bool { return c.user != overviewCacheUser }
	if n, m := api.count(func(apiCall) bool { return true }), held.count(asked); n != 0 || m != 0 {
		t.Errorf("requests to the cluster: %d without informers, %d for the caller while they sync", n, m)
	}
}

// With the rows there, nothing is listed, and after a pods/page of the same caller no access review is asked either.
func TestPodLabelsAskNothingMoreThanThePodsPage(t *testing.T) {
	api := &clusterAPI{review: rbac(map[string][]string{"all@example.com": {""}, "two@example.com": {"a", "b"}})}
	s, _ := api.start(t, labelPods("a", "b", "c")...)
	for _, c := range []struct {
		ctx    context.Context
		chosen []string
	}{{wideCaller("all@example.com"), nil}, {grantCaller("two@example.com", "a", "b"), nil}, {grantCaller("two@example.com", "a", "b"), []string{"a"}}} {
		q := PodPageQuery{Limit: 50, Namespaces: c.chosen}
		if _, err := s.GetPodPageJSON(c.ctx, q); err != nil {
			t.Fatal(err)
		}
		before := api.count(func(apiCall) bool { return true })
		for _, ask := range []PodLabelQuery{{Namespaces: c.chosen}, {Key: "app", Namespaces: c.chosen}} {
			if got := askLabels(s, c.ctx, ask); !strings.HasPrefix(got, `{"ready":true`) {
				t.Fatal(got)
			}
		}
		if after := api.count(func(apiCall) bool { return true }); after != before {
			t.Errorf("%v: %d more requests to the cluster", c.chosen, after-before)
		}
	}
	if n := api.count(func(c apiCall) bool { return c.verb == "list" }); n != 0 {
		t.Errorf("%d lists", n)
	}
}

// At 50,000 pods an answer of names or values allocates about no more than the pods/page answer of the same rows, a
// Job's labels (four names with a value of their own on every pod) included. The quarter over is for what a run varies
// by. The times are logged (go test -v).
func TestPodLabelsAtFiftyThousandPods(t *testing.T) {
	if testing.Short() {
		t.Skip("short")
	}
	for name, shape := range map[string]struct {
		perSet int
		jobs   bool
	}{"10 pods a label set": {perSet: 10}, "every pod its own set": {perSet: 1}, "a job a pod": {perSet: 1, jobs: true}} {
		perSet, widest := shape.perSet, "pod-template-hash"
		in := newInterner()
		rows := make([]*podRow, 50_000)
		for i := range rows {
			p := overviewPod(fmt.Sprintf("ns-%d", i%50), fmt.Sprintf("web-%05d", i), corev1.PodRunning)
			p.Labels = map[string]string{"app": fmt.Sprintf("app-%d", i/perSet%800), "pod-template-hash": fmt.Sprintf("%08x", i/perSet),
				"app.kubernetes.io/name": "web", "tier": []string{"web", "api", "db"}[i%3], "env": "prod"}
			if shape.jobs {
				uid, job := fmt.Sprintf("%08x-0000-4000-8000-%012x", i, i), fmt.Sprintf("report-%05d", i)
				p.Labels = map[string]string{"batch.kubernetes.io/controller-uid": uid, "controller-uid": uid,
					"batch.kubernetes.io/job-name": job, "job-name": job}
			}
			rows[i] = toPodRow(p, in)
		}
		measure := func(build func(rows []*podRow) any) (time.Duration, uint64, int) {
			var best time.Duration
			var bytes uint64
			var size int
			for range 5 {
				own := slices.Clone(rows)
				var before, after runtime.MemStats
				runtime.GC()
				runtime.ReadMemStats(&before)
				start := time.Now()
				raw := answerBytes(build(own))
				took := time.Since(start)
				runtime.ReadMemStats(&after)
				if best == 0 || took < best {
					best = took
				}
				bytes, size = after.TotalAlloc-before.TotalAlloc, len(raw)
				if !json.Valid(raw) {
					t.Fatal("no answer")
				}
			}
			return best, bytes, size
		}
		pageTime, pageBytes, _ := measure(func(rows []*podRow) any {
			return podPageFrom(rows, "r", "index", PodPageQuery{Limit: 50}, shareNow)
		})
		if shape.jobs {
			widest = "job-name"
		}
		for what, build := range map[string]func([]*podRow) any{
			"names":                     func(rows []*podRow) any { return podLabelNamesFrom(rows, "") },
			"values of the widest name": func(rows []*podRow) any { return podLabelValuesFrom(rows, widest, "") },
		} {
			took, bytes, size := measure(build)
			t.Logf("%s, %s: %s, %d KiB allocated, %d bytes answered (pods/page: %s, %d KiB)",
				name, what, took, bytes>>10, size, pageTime, pageBytes>>10)
			limit := pageBytes * 5 / 4
			if bytes > limit {
				t.Errorf("%s, %s: %d bytes allocated, at most %d", name, what, bytes, limit)
			}
		}
	}
}
