package k8s

import (
	"context"
	"fmt"
	"math/rand/v2"
	"reflect"
	"slices"
	"sync"
	"testing"
	"time"
)

var timelineCheckedKinds = append([]string{"events"}, rolloutKinds...)

func checkNamespaces(n int) []string {
	names := make([]string, n)
	for i := range names {
		names[i] = fmt.Sprintf("ns-%02d", i)
	}
	return names
}

// askedChecks notes every access review by resource and namespace; its may says yes to all of them.
type askedChecks struct {
	mu    sync.Mutex
	asked map[string]int
}

func (c *askedChecks) may(_, resource, namespace string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.asked == nil {
		c.asked = map[string]int{}
	}
	c.asked[resource+"/"+namespace]++
	return true
}

func wantChecks(namespaces []string, left ...string) map[string]int {
	want := map[string]int{}
	for _, ns := range namespaces {
		for _, kind := range timelineCheckedKinds {
			if !slices.Contains(left, kind+"/"+ns) {
				want[kind+"/"+ns] = 1
			}
		}
	}
	return want
}

// The checks of a limited grant's Timeline are all in flight together, 40 at most, one of each kind and namespace, and
// their remembered answers serve its reads and the next Timeline.
func TestTheTimelinesChecksAreAskedAllAtOnce(t *testing.T) {
	for _, n := range []int{8, 20} {
		namespaces := checkNamespaces(n)
		want := min(n*len(timelineCheckedKinds), timelineChecksAtOnce)
		var asked askedChecks
		var mu sync.Mutex
		waiting, peak := 0, 0
		hold := make(chan struct{})
		release := sync.OnceFunc(func() { close(hold) })
		api := &rolloutCluster{
			may: func(user, resource, namespace string) bool {
				asked.may(user, resource, namespace)
				mu.Lock()
				waiting++
				peak = max(peak, waiting)
				mu.Unlock()
				<-hold
				mu.Lock()
				waiting--
				mu.Unlock()
				return true
			},
			list: func(string, string, string) bool { return true },
		}
		shared, _ := api.start(t)
		t.Cleanup(release)
		ctx := grantCaller("many@example.com", namespaces...)

		done := make(chan error, 1)
		go func() {
			_, err := shared.GetNamespaceTimeline(ctx, "", 24, 100, "")
			done <- err
		}()
		for end := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
			mu.Lock()
			now := waiting
			mu.Unlock()
			if now >= want || time.Now().After(end) {
				break
			}
		}
		time.Sleep(200 * time.Millisecond)
		mu.Lock()
		now := peak
		mu.Unlock()
		if now != want {
			t.Errorf("%d namespaces: %d checks in flight together, want %d", n, now, want)
		}
		release()
		if err := <-done; err != nil {
			t.Fatal(err)
		}
		if _, err := shared.GetNamespaceTimeline(ctx, "", 24, 100, ""); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(asked.asked, wantChecks(namespaces)) {
			t.Errorf("%d namespaces: asked %v, want each kind of each namespace once", n, asked.asked)
		}
	}
}

// A kind kubeast:cache was just refused in a namespace is not asked about, as its read would not be shared.
func TestTheTimelineAsksNothingOfWhatWasJustRefused(t *testing.T) {
	var asked askedChecks
	api := &rolloutCluster{may: asked.may, list: func(string, string, string) bool { return true }}
	shared, _ := api.start(t)
	namespaces := checkNamespaces(3)
	b := shared.defaultBundle.Load()
	b.eventsRefused.Store(namespaces[0], time.Now().Add(time.Minute))
	b.rolloutsRefused.Store("replicasets\x00"+namespaces[1], time.Now().Add(time.Minute))

	if _, err := shared.GetNamespaceTimeline(grantCaller("some@example.com", namespaces...), "", 24, 100, ""); err != nil {
		t.Fatal(err)
	}
	want := wantChecks(namespaces, "events/"+namespaces[0], "replicasets/"+namespaces[1])
	if !reflect.DeepEqual(asked.asked, want) {
		t.Errorf("asked %v, want %v", asked.asked, want)
	}
}

// One check that fails or refuses changes nothing of the answer: the caller's own reads decide it, as before.
func TestATimelineCheckThatFailsOrRefusesAnswersAsTheCallersOwnReads(t *testing.T) {
	for _, kind := range timelineCheckedKinds {
		for _, refuses := range []bool{false, true} {
			api := randomRollouts(rand.New(rand.NewPCG(1, 2)), time.Now(), time.Hour)
			may := func(_, resource, namespace string) bool { return resource != kind || namespace != "beta" }
			if refuses {
				api.may = may
			} else {
				api.may = func(string, string, string) bool { return true }
				api.reviewFailsFor = func(resource, namespace string) bool { return !may("", resource, namespace) }
			}
			api.list = api.may
			shared, own := api.start(t)
			ctx := grantCaller("two@example.com", "alpha", "beta")
			got, err := shared.GetNamespaceTimeline(ctx, "", 24, 100, "")
			if err != nil {
				t.Fatal(err)
			}
			want, err := own.GetNamespaceTimeline(ctx, "", 24, 100, "")
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got.RolloutHistory, want.RolloutHistory) || !reflect.DeepEqual(got.Events, want.Events) ||
				!reflect.DeepEqual(got.Summary["not_read_in"], want.Summary["not_read_in"]) {
				t.Errorf("%s, refuses %v: %d rollouts, not read in %v; the caller's own %d, %v",
					kind, refuses, len(got.RolloutHistory), got.Summary["not_read_in"], len(want.RolloutHistory), want.Summary["not_read_in"])
			}
		}
	}
}

// A check that failed is not asked a second time by the read it was for, and the next Timeline asks it again: the
// failure is one request's.
func TestTheTimelineAsksAFailedCheckOnce(t *testing.T) {
	for name, wrap := range map[string]func(context.Context) context.Context{
		"a caller that waits": func(ctx context.Context) context.Context { return ctx },
		"one that asks again": WithProgressReads,
	} {
		t.Run(name, func(t *testing.T) { timelineAsksAFailedCheckOnce(t, wrap) })
	}
}

func timelineAsksAFailedCheckOnce(t *testing.T, wrap func(context.Context) context.Context) {
	var asked askedChecks
	api := &rolloutCluster{
		may:  func(string, string, string) bool { return true },
		list: func(string, string, string) bool { return true },
		reviewFailsFor: func(resource, namespace string) bool {
			asked.may("", resource, namespace)
			return true
		},
	}
	shared, _ := api.start(t)
	namespaces := checkNamespaces(20)
	for request := 1; request <= 2; request++ {
		if _, err := shared.GetNamespaceTimeline(wrap(grantCaller("some@example.com", namespaces...)), "", 24, 100, ""); err != nil {
			t.Fatal(err)
		}
		want := wantChecks(namespaces)
		for check := range want {
			want[check] = request
		}
		if !reflect.DeepEqual(asked.asked, want) {
			t.Errorf("after %d Timelines asked %v, want each kind of each namespace once a Timeline", request, asked.asked)
		}
	}
}
