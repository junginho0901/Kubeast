package k8s

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// keptSettings gives the kept reads room of their own, a time to live and a clock, restored after the test.
func keptSettings(t *testing.T, places int, bytes int64, ttl time.Duration) (room *keptBudget) {
	t.Helper()
	wasRoom, wasFor, wasNow, wasAfter, wasLate := keptRoom, keptWindowFor, keptNow, keptAfter, keptLateAge
	// no late readers unless the test asks: a kept read then ends with its time
	keptRoom, keptWindowFor, keptLateAge = newKeptBudget(places, bytes), ttl, 0
	t.Cleanup(func() {
		keptRoom, keptWindowFor, keptNow, keptAfter, keptLateAge = wasRoom, wasFor, wasNow, wasAfter, wasLate
	})
	return keptRoom
}

// timelineOf is the Timeline of namespace for ctx, which must be read.
func timelineOf(t *testing.T, s *Service, ctx context.Context, namespace string) *TimelineResult {
	t.Helper()
	res, err := s.GetNamespaceTimeline(ctx, namespace, 24, 500, "")
	if err != nil {
		t.Fatalf("timeline of %q: %v", namespace, err)
	}
	return res
}

func keptEventsCluster(may func(string, string) bool) *windowCluster {
	return &windowCluster{may: may, events: windowEvents(time.Now().Truncate(time.Second))}
}

func cacheReadsOfEvents(a *windowCluster) int {
	_, reads := a.count(overviewCacheUser)
	return reads
}

// Someone who may not list a namespace's events never gets them from what another's read kept, whoever read first: not
// across the cluster, and a grant limited to a namespace only that namespace.
func TestAKeptTimelineReadGoesOnlyToWhoMayListIt(t *testing.T) {
	keptSettings(t, 32, 1<<30, time.Minute)
	api := keptEventsCluster(func(user, namespace string) bool {
		return user == "wide@example.com" || namespace == "bulk"
	})
	s, own := api.start(t)
	wide, one, grant := wideCaller("wide@example.com"), wideCaller("one@example.com"), grantCaller("grant@example.com", "bulk")
	for round, order := range [][]context.Context{{wide, grant}, {grant, wide}} {
		// a new bundle's worth of kept reads each round
		s.defaultBundle.Load().keptEvents.held = nil
		for _, ctx := range order {
			timelineOf(t, s, ctx, "")
		}
		got := timelineSaid(t, timelineOf(t, s, grant, ""), nil)
		res, err := own.GetNamespaceTimeline(grant, "", 24, 500, "")
		if want := timelineSaid(t, res, err); got != want {
			t.Errorf("round %d: the grant's timeline is not its own read's:\n got %.300s\nwant %.300s", round, got, want)
		}
		if strings.Contains(got, `"namespace":"shop"`) || strings.Contains(got, `"namespace":"kube-system"`) {
			t.Errorf("round %d: the grant got another namespace's rows", round)
		}
		// the cluster's events are kept now; one who may not list them across the cluster is refused, not given them
		timelineOf(t, s, wide, "")
		if res, err := s.GetNamespaceTimeline(one, "", 24, 500, ""); err == nil || !strings.Contains(err.Error(), "forbidden") {
			t.Errorf("round %d: %s to one who may not list the events across the cluster", round, timelineSaid(t, res, err))
		}
	}
}

// A person whose right is taken back while a read is kept is refused at the next request.
func TestAKeptTimelineReadIsRefusedOnceTheRightIsGone(t *testing.T) {
	keptSettings(t, 32, 1<<30, time.Minute)
	var mu sync.Mutex
	gone := false
	api := keptEventsCluster(func(string, string) bool {
		mu.Lock()
		defer mu.Unlock()
		return !gone
	})
	s, _ := api.start(t)
	ctx := wideCaller("a@example.com")
	timelineOf(t, s, ctx, "bulk")
	mu.Lock()
	gone = true
	mu.Unlock()
	what, _ := listCheck("", "events", "bulk")
	s.accessAnswers.set(s.clusterCacheKey(ctx, what), false, time.Now().Add(time.Minute), answerWho{})
	if res, err := s.GetNamespaceTimeline(ctx, "bulk", 24, 500, ""); err == nil {
		t.Errorf("%d events after the right was taken back", len(res.Events))
	}
}

// A read of more than one page answers the next people for a while, with the time it started; after it, and for those
// who do not take kept reads (/events, one object's timeline), it is read again. Any window and limit take one read.
func TestAKeptTimelineReadAnswersUntilItsTime(t *testing.T) {
	keptSettings(t, 32, 1<<30, time.Minute)
	api := keptEventsCluster(func(string, string) bool { return true })
	s, own := api.start(t)
	start := time.Now()
	ctx := wideCaller("a@example.com")
	first := timelineOf(t, s, ctx, "bulk")
	for _, ask := range []struct{ hours, limit int }{{24, 500}, {2, 500}, {24, 200}, {6, 7}} {
		res, err := s.GetNamespaceTimeline(wideCaller("b@example.com"), "bulk", ask.hours, ask.limit, "")
		got := timelineSaid(t, res, err)
		res, err = own.GetNamespaceTimeline(wideCaller("b@example.com"), "bulk", ask.hours, ask.limit, "")
		if want := timelineSaid(t, res, err); got != want {
			t.Errorf("%+v:\n got %.300s\nwant %.300s", ask, got, want)
		}
	}
	if n := cacheReadsOfEvents(api); n != 1 {
		t.Errorf("%d reads of the events as kubeast:cache, want 1", n)
	}
	readAt, err := time.Parse(time.RFC3339, fmt.Sprint(first.Summary["read_at"]))
	if err != nil || readAt.Before(start.Add(-time.Second)) || readAt.After(time.Now()) {
		t.Errorf("read_at %v: %v", first.Summary["read_at"], err)
	}
	if first.FreshUntil.Before(start.Add(50*time.Second)) || first.FreshUntil.After(time.Now().Add(time.Minute)) {
		t.Errorf("fresh until %v", first.FreshUntil)
	}
	// a kept answer's window ends when the list was read, not when it is answered
	time.Sleep(1100 * time.Millisecond)
	later := timelineOf(t, s, wideCaller("b@example.com"), "bulk")
	if span := later.Summary["time_range"].(map[string]interface{}); span["end"] != later.Summary["read_at"] {
		t.Errorf("time_range ends %v, read_at %v", span["end"], later.Summary["read_at"])
	}

	if _, _, err := s.newestEventsSince(ctx, "bulk", metav1.ListOptions{}, time.Time{}, 500, ""); err != nil {
		t.Fatal(err)
	}
	if n := cacheReadsOfEvents(api); n != 2 {
		t.Errorf("%d reads after /events' read, want 2: it takes no kept read", n)
	}
	if _, err := s.GetResourceTimeline(ctx, "bulk", "Pod", "pod-1", 24, 500, ""); err != nil {
		t.Fatal(err)
	}
	if n := cacheReadsOfEvents(api); n != 3 {
		t.Errorf("%d reads after one object's timeline, want 3: it takes no kept read", n)
	}

	keptNow = func() time.Time { return time.Now().Add(61 * time.Second) }
	timelineOf(t, s, ctx, "bulk")
	if n := cacheReadsOfEvents(api); n != 4 {
		t.Errorf("%d reads after the kept read's time, want 4", n)
	}
}

// One kept read lists all, Normal or Warning events: another type takes no read, and each is what its own read gives.
func TestOneKeptReadListsEveryType(t *testing.T) {
	keptSettings(t, 32, 1<<30, time.Minute)
	api := keptEventsCluster(func(string, string) bool { return true })
	s, own := api.start(t)
	ctx := wideCaller("a@example.com")
	for _, eventType := range []string{corev1.EventTypeWarning, "", corev1.EventTypeNormal, corev1.EventTypeWarning} {
		for _, limit := range []int{500, 30} {
			res, err := s.GetNamespaceTimeline(ctx, "bulk", 24, limit, eventType)
			got := timelineSaid(t, res, err)
			res, err = own.GetNamespaceTimeline(ctx, "bulk", 24, limit, eventType)
			if want := timelineSaid(t, res, err); got != want {
				t.Errorf("%q, %d:\n got %.300s\nwant %.300s", eventType, limit, got, want)
			}
		}
	}
	if n := cacheReadsOfEvents(api); n != 1 {
		t.Errorf("%d reads of the events as kubeast:cache, want 1", n)
	}
}

// A list longer than a page is read as before: not kept, and no room taken.
func TestATimelineLongerThanAPageIsNotKept(t *testing.T) {
	room := keptSettings(t, 32, 1<<30, time.Minute)
	api := keptEventsCluster(func(string, string) bool { return true })
	s, _ := api.start(t)
	for i := 0; i < 2; i++ {
		res, err := s.GetNamespaceTimeline(wideCaller("a@example.com"), "bulk", 24, eventPageSize+1, "")
		if err != nil || res.Summary["read_at"] != nil || len(res.Events) != eventPageSize+1 {
			t.Fatalf("limit past a page: %s", timelineSaid(t, res, err))
		}
	}
	if n := cacheReadsOfEvents(api); n != 2 || room.places.InUse() != 0 {
		t.Errorf("%d reads (want 2), %d places taken (want 0)", n, room.places.InUse())
	}
}

// Kept rollouts beside events read at each asking: the answer says so, and is kept per person (timelineKeepFor).
func TestAKeptReadBesideOneThatIsNotKeptSaysSo(t *testing.T) {
	keptSettings(t, 32, 1<<30, time.Minute)
	api := manyRollouts(time.Now().Truncate(time.Second))
	api.may = func(string, string, string) bool { return true }
	s, _ := api.start(t)
	res, err := s.GetNamespaceTimeline(wideCaller("a@example.com"), "", 24, eventPageSize+1, "")
	if err != nil {
		t.Fatal(err)
	}
	if res.FreshUntil.IsZero() || !res.ReadAnew {
		t.Errorf("kept rollouts and events past a page: fresh until %v, read anew %v", res.FreshUntil, res.ReadAnew)
	}
}

// A rollout kind's kept read is not made again at the next asking; one's own read is.
func TestEachRolloutReadSaysWhetherItIsMadeAgain(t *testing.T) {
	keptSettings(t, 32, 1<<30, time.Minute)
	api := manyRollouts(time.Now().Truncate(time.Second))
	api.may = func(user, _, _ string) bool { return user == "wide@example.com" }
	s, _ := api.start(t)
	for kind, read := range map[string]func(context.Context) error{
		"deployments":         func(ctx context.Context) error { _, err := s.rolloutDeployments(ctx, ""); return err },
		"replicasets":         func(ctx context.Context) error { _, err := s.rolloutReplicaSets(ctx, "", time.Time{}); return err },
		"controllerrevisions": func(ctx context.Context) error { _, err := s.rolloutRevisions(ctx, "", time.Time{}); return err },
	} {
		// the one who may not list the kind reads as itself and is refused
		for user, own := range map[string]bool{"wide@example.com": false, "one@example.com": true} {
			ctx, age := withReadAge(wideCaller(user))
			err := read(ctx)
			if _, _, anew := age.when(); anew != own || (err != nil) != own {
				t.Errorf("%s as %s: read anew %v, %v", kind, user, anew, err)
			}
		}
	}
}

// Each of the two checks alone keeps what another's read kept from one who may not list it.
func TestEachCheckAloneGuardsAKeptRead(t *testing.T) {
	keptSettings(t, 32, 1<<30, time.Minute)
	s, _ := keptEventsCluster(func(user, _ string) bool { return user == "wide@example.com" }).start(t)
	timelineOf(t, s, wideCaller("wide@example.com"), "") // kept now
	wide, _ := withReadAge(wideCaller("wide@example.com"))
	one, _ := withReadAge(wideCaller("one@example.com"))
	if s.eventReviews(one, []string{""}, 500)[""] {
		t.Error("the review before the reads let one in")
	}
	if _, shared, err := s.eventWindowFor(wide, "", metav1.ListOptions{}, 500, "", false); shared || err != nil {
		t.Errorf("a refusal before the reads was not kept to: %v", err)
	}
	if w, shared, err := s.eventWindowFor(one, "", metav1.ListOptions{}, 500, "", true); shared || w != nil || err != nil {
		t.Errorf("the review at the read let one in: %v", err)
	}
}

// A read of one page is kept for no one and its answer says no time.
func TestAOnePageTimelineReadIsNotKept(t *testing.T) {
	room := keptSettings(t, 32, 1<<30, time.Minute)
	api := keptEventsCluster(func(string, string) bool { return true })
	s, own := api.start(t)
	for i := 0; i < 2; i++ {
		res := timelineOf(t, s, wideCaller("a@example.com"), "shop")
		if res.Summary["read_at"] != nil || !res.FreshUntil.IsZero() {
			t.Errorf("read_at %v, fresh until %v", res.Summary["read_at"], res.FreshUntil)
		}
		want, err := own.GetNamespaceTimeline(wideCaller("a@example.com"), "shop", 24, 500, "")
		if got := timelineSaid(t, res, nil); got != timelineSaid(t, want, err) {
			t.Errorf("got %.300s", got)
		}
	}
	if n := cacheReadsOfEvents(api); n != 2 || room.places.InUse() != 0 {
		t.Errorf("%d reads (want 2), %d places taken (want 0)", n, room.places.InUse())
	}
}

// Past the number or the size there is room for, an answer is given and not kept; the places come back with time.
func TestKeptTimelineReadsHaveARoom(t *testing.T) {
	for name, room := range map[string]struct {
		places int
		bytes  int64
		kept   int
	}{"one place": {1, 1 << 30, 1}, "no bytes": {32, 1000, 0}} {
		t.Run(name, func(t *testing.T) {
			b := keptSettings(t, room.places, room.bytes, 6*time.Second)
			var logged bytes.Buffer
			was := slog.Default()
			slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
			t.Cleanup(func() { slog.SetDefault(was) })
			api := keptEventsCluster(func(string, string) bool { return true })
			s, _ := api.start(t)
			ctx := wideCaller("a@example.com")
			timelineOf(t, s, ctx, "bulk")
			second := timelineOf(t, s, ctx, "")
			if second.Summary["read_at"] != nil || len(second.Events) != 500 {
				t.Errorf("past the room: read_at %v, %d events", second.Summary["read_at"], len(second.Events))
			}
			// a second refusal within the minute says nothing
			timelineOf(t, s, ctx, "")
			if n := strings.Count(logged.String(), "timeline read not kept"); n != 1 {
				t.Errorf("%d log lines of a read not kept, want 1: %s", n, logged.String())
			}
			if n := b.places.InUse(); n != room.kept {
				t.Errorf("%d places taken, want %d", n, room.kept)
			}
			if !eventually(t, 15*time.Second, func() bool { return b.places.InUse() == 0 && b.bytes.Load() == 0 }) {
				t.Errorf("after the time: %d places, %d bytes", b.places.InUse(), b.bytes.Load())
			}
		})
	}
}

// The first caller leaving a read under way ends it only when no one waits for it.
func TestAKeptReadGoesOnForThoseWhoWait(t *testing.T) {
	for _, waits := range []bool{true, false} {
		t.Run(fmt.Sprint("waits ", waits), func(t *testing.T) {
			keptSettings(t, 32, 1<<30, time.Minute)
			api := keptEventsCluster(func(string, string) bool { return true })
			arrived, release := make(chan struct{}), make(chan struct{})
			free := sync.OnceFunc(func() { close(release) })
			var once sync.Once
			stopped := make(chan struct{})
			api.onNextPage = func(r *http.Request) {
				first := false
				once.Do(func() { first = true })
				if !first {
					return
				}
				close(arrived)
				select {
				case <-release:
				case <-r.Context().Done():
					close(stopped)
				}
			}
			s, _ := api.start(t)
			t.Cleanup(free) // before the server closes, which waits for the held page
			read := func(ctx context.Context) error {
				ctx, _ = withReadAge(ctx)
				events, _, err := s.newestEventsSince(ctx, "bulk", metav1.ListOptions{}, time.Time{}, 500, "")
				if err == nil && len(events) != 500 {
					err = fmt.Errorf("%d events", len(events))
				}
				return err
			}
			ctx, leave := context.WithCancel(wideCaller("a@example.com"))
			defer leave()
			first, second := make(chan error, 1), make(chan error, 1)
			go func() { first <- read(ctx) }()
			<-arrived
			b, key := s.defaultBundle.Load(), eventWindowKey("bulk", metav1.ListOptions{}, 500, "")
			if waits {
				go func() { second <- read(wideCaller("b@example.com")) }()
				if !eventually(t, 5*time.Second, func() bool { return b.keptEvents.reads.Waiting(key) == 1 }) {
					t.Fatal("no one waits")
				}
			}
			leave()
			if !waits {
				select {
				case <-stopped:
				case <-time.After(5 * time.Second):
					t.Error("the read no one waits for went on")
				}
				free()
				<-first
				return
			}
			select {
			case <-stopped:
				t.Error("the read others wait for was ended")
			case <-time.After(200 * time.Millisecond):
			}
			free()
			<-first
			if err := <-second; err != nil {
				t.Errorf("the one who waited: %v", err)
			}
			if n := cacheReadsOfEvents(api); n != 1 {
				t.Errorf("%d reads, want 1", n)
			}
		})
	}
}

// Kept rows go to many answers, so none of them is changed: not by with_ended either.
func TestKeptTimelineRowsAreNotChanged(t *testing.T) {
	keptSettings(t, 32, 1<<30, time.Minute)
	api := keptEventsCluster(func(string, string) bool { return true })
	s, _ := api.start(t)
	said := func(res *TimelineResult) string {
		b, err := json.Marshal(res.Events)
		if err != nil {
			t.Error(err)
		}
		return string(b)
	}
	before := said(timelineOf(t, s, wideCaller("a@example.com"), "bulk"))
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ctx := wideCaller(fmt.Sprintf("u%d@example.com", i))
			res, err := s.GetNamespaceTimeline(ctx, "bulk", 24, 500, "")
			if err != nil {
				t.Error(err)
				return
			}
			if i%2 == 0 {
				s.MarkTimelineEnded(ctx, res, time.Now())
				if said(res) == before {
					t.Error("no row was marked: the pods of bulk are gone")
				}
			}
		}()
	}
	wg.Wait()
	if after := said(timelineOf(t, s, wideCaller("a@example.com"), "bulk")); after != before {
		t.Error("the kept rows changed")
	}
}

// manyRollouts is more than a page of each kind the Timeline's rollouts read, in alpha and beta.
func manyRollouts(base time.Time) *rolloutCluster {
	a := &rolloutCluster{}
	yes := true
	for i := 0; i < 1200; i++ {
		namespace := []string{"alpha", "beta"}[i%2]
		name := fmt.Sprintf("w-%04d", i)
		meta := metav1.ObjectMeta{Name: name, Namespace: namespace, CreationTimestamp: metav1.NewTime(base.Add(-time.Duration(i) * time.Second))}
		a.deploys = append(a.deploys, appsv1.Deployment{ObjectMeta: meta})
		rs := appsv1.ReplicaSet{ObjectMeta: meta}
		rs.OwnerReferences = []metav1.OwnerReference{{Kind: "Deployment", Name: name}}
		rs.Annotations = map[string]string{"deployment.kubernetes.io/revision": "1"}
		rs.Spec.Template.Spec.Containers = []corev1.Container{{Name: "c", Image: "img:1"}}
		a.sets = append(a.sets, rs)
		cr := appsv1.ControllerRevision{ObjectMeta: meta, Revision: 1}
		cr.OwnerReferences = []metav1.OwnerReference{{Kind: "StatefulSet", Name: name, Controller: &yes}}
		a.revs = append(a.revs, cr)
	}
	return a
}

// The rollouts of more than a page are kept and read once, and only those who may list a kind get what was kept.
func TestKeptTimelineRolloutsGoOnlyToWhoMayListThem(t *testing.T) {
	keptSettings(t, 32, 1<<30, time.Minute)
	api := manyRollouts(time.Now().Truncate(time.Second))
	api.may = func(user, resource, namespace string) bool {
		return resource == "events" || user != "one@example.com" && user != "grant@example.com" || namespace == "alpha"
	}
	s, own := api.start(t)
	for i := 0; i < 5; i++ {
		res := timelineOf(t, s, wideCaller(fmt.Sprintf("u%d@example.com", i)), "")
		if res.Summary["read_at"] == nil || len(res.RolloutHistory) == 0 {
			t.Fatalf("read_at %v, %d rollouts", res.Summary["read_at"], len(res.RolloutHistory))
		}
	}
	for kind, n := range cacheReads(api) {
		if n != 1 {
			t.Errorf("%d reads of %s as kubeast:cache, want 1", n, kind)
		}
	}
	res, err := s.GetNamespaceTimeline(wideCaller("one@example.com"), "", 24, 500, "")
	if err == nil && res.Summary["rollouts_error"] == nil {
		t.Errorf("%d rollouts to one who may not list them across the cluster", len(res.RolloutHistory))
	}
	grant := grantCaller("grant@example.com", "alpha")
	got := timelineSaid(t, timelineOf(t, s, grant, ""), nil)
	res, err = own.GetNamespaceTimeline(grant, "", 24, 500, "")
	if want := timelineSaid(t, res, err); got != want {
		t.Errorf("the grant's timeline:\n got %.400s\nwant %.400s", got, want)
	}
	if strings.Contains(got, `"namespace":"beta"`) {
		t.Error("the grant got beta's rows")
	}
}

// Refused one kind alone while every kind is kept, a person gets no rollout from what was kept.
func TestOneRefusedRolloutKindGetsNothingKept(t *testing.T) {
	for _, denied := range rolloutKinds {
		t.Run(denied, func(t *testing.T) {
			keptSettings(t, 32, 1<<30, time.Minute)
			api := manyRollouts(time.Now().Truncate(time.Second))
			api.may = func(user, resource, _ string) bool { return user != "one@example.com" || resource != denied }
			s, _ := api.start(t)
			if res := timelineOf(t, s, wideCaller("wide@example.com"), ""); res.Summary["read_at"] == nil || len(res.RolloutHistory) == 0 {
				t.Fatalf("nothing kept: %d rollouts", len(res.RolloutHistory))
			}
			res := timelineOf(t, s, wideCaller("one@example.com"), "")
			if res.Summary["rollouts_error"] == nil || len(res.RolloutHistory) != 0 {
				t.Errorf("%d rollouts, error %v, to one refused %s", len(res.RolloutHistory), res.Summary["rollouts_error"], denied)
			}
		})
	}
}
