package sharedwatch

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

var nodesOn = Limits{Enabled: true, Nodes: true}

func TestNothingIsSharedBeforeTheFirstReading(t *testing.T) {
	if Unread(nodesOn).Shares("c1", GroupNodes) {
		t.Fatal("an unread switch shares")
	}
	var none *Snapshot
	if none.Shares("c1", GroupNodes) || none.Any() {
		t.Fatal("no switch shares")
	}
}

func TestTheOffListOnlyNarrowsTheChartsLimits(t *testing.T) {
	cases := []struct {
		name   string
		limits Limits
		off    Off
		want   bool
	}{
		{"chart on, nothing off", nodesOn, Off{}, true},
		{"chart off", Limits{Nodes: true}, Off{}, false},
		{"chart's node group off", Limits{Enabled: true}, Off{}, false},
		{"chart excludes the cluster", Limits{Enabled: true, Nodes: true, ExcludeClusters: []string{"c1"}}, Off{}, false},
		{"chart excludes another cluster", Limits{Enabled: true, Nodes: true, ExcludeClusters: []string{"c2"}}, Off{}, true},
		{"all off", nodesOn, Off{All: true}, false},
		{"node group off", nodesOn, Off{Groups: []string{GroupNodes}}, false},
		{"cluster off", nodesOn, Off{Clusters: []string{"c1"}}, false},
		{"another cluster off", nodesOn, Off{Clusters: []string{"c2"}}, true},
		// nothing in an off list turns on what the chart left off
		{"chart off, off list empty", Limits{}, Off{}, false},
	}
	for _, c := range cases {
		got := NewSnapshot(c.limits, c.off, 3).Shares("c1", GroupNodes)
		if got != c.want {
			t.Errorf("%s: Shares = %v, want %v", c.name, got, c.want)
		}
	}
	if NewSnapshot(nodesOn, Off{}, 1).Shares("c1", "secrets") {
		t.Error("a group that is not one shares")
	}
}

func TestAnOffListNamingWhatNoSharedListHasIsRefused(t *testing.T) {
	for _, off := range []Off{
		{Groups: []string{"secrets"}},
		{Groups: []string{"nodes", "everything"}},
		{Kinds: []string{"secrets"}},
		{Kinds: []string{"nodes"}},
		{Kinds: []string{"pvs"}},
		{Kinds: []string{"pvcs"}},
		{Kinds: []string{"configmaps", "secrets"}},
		{Groups: []string{"namespacedKinds"}},
	} {
		if off.Check() == nil {
			t.Errorf("%+v passes", off)
		}
	}
	for _, off := range []Off{
		{}, {All: true}, {Groups: []string{"nodes"}}, {Groups: []string{"clusterScoped"}}, {Groups: []string{"namespaced"}},
		{Kinds: []string{"storageclasses"}}, {Kinds: []string{"pods", "configmaps"}}, {Clusters: []string{"anything"}},
	} {
		if err := off.Check(); err != nil {
			t.Errorf("%+v: %v", off, err)
		}
	}
}

// scripted answers each ReadOff with the next of its answers, the last one again once they are through.
type scripted struct {
	mu      sync.Mutex
	answers []answer
	reads   atomic.Int32
}

type answer struct {
	version int64
	off     Off
	err     error
}

func (s *scripted) ReadOff(context.Context) (int64, Off, error) {
	s.reads.Add(1)
	s.mu.Lock()
	defer s.mu.Unlock()
	a := s.answers[0]
	if len(s.answers) > 1 {
		s.answers = s.answers[1:]
	}
	return a.version, a.off, a.err
}

func TestAReadingTakesANewVersionAndTellsTheChangeOnce(t *testing.T) {
	src := &scripted{answers: []answer{{version: 0}, {version: 0}, {version: 4, off: Off{Groups: []string{GroupNodes}}}, {version: 4, off: Off{Groups: []string{GroupNodes}}}}}
	s := NewSync(src, nodesOn, nil)
	var changes []int64
	s.OnChange(func(before, now *Snapshot) { changes = append(changes, now.Version) })
	results := map[string]int{}
	s.CountReads(func(r string) { results[r]++ })
	ctx := context.Background()
	s.Read(ctx)
	if !s.Now().Shares("c1", GroupNodes) || s.Now().Version != 0 {
		t.Fatalf("after a reading with no off list: version %d, shares %v", s.Now().Version, s.Now().Shares("c1", GroupNodes))
	}
	s.Read(ctx)
	s.Read(ctx)
	if s.Now().Shares("c1", GroupNodes) {
		t.Fatal("the node group was turned off and still shares")
	}
	s.Read(ctx)
	if len(changes) != 2 || changes[0] != 0 || changes[1] != 4 {
		t.Fatalf("changes told = %v, want [0 4]", changes)
	}
	if results[ReadOK] != 4 {
		t.Fatalf("results = %v", results)
	}
}

func TestAFailedOrUnreadableReadingKeepsTheLastOne(t *testing.T) {
	boom := errors.New("database paused")
	src := &scripted{answers: []answer{
		{err: boom},  // before the first good reading: nothing shared
		{version: 2}, // read: shared
		{err: boom},  // a failure keeps it
		{version: 3, off: Off{Kinds: []string{"x"}}}, // an off list naming no shared kind keeps it
		{version: 5, off: Off{All: true}},            // a good one is taken
	}}
	s := NewSync(src, nodesOn, nil)
	results := map[string]int{}
	s.CountReads(func(r string) { results[r]++ })
	ctx := context.Background()
	s.Read(ctx)
	if s.Now().Shares("c1", GroupNodes) || s.Now().Version != -1 {
		t.Fatal("a failure before the first reading shares")
	}
	s.Read(ctx)
	want := []bool{true, true, true, false}
	got := []bool{s.Now().Shares("c1", GroupNodes)}
	s.Read(ctx)
	got = append(got, s.Now().Shares("c1", GroupNodes))
	s.Read(ctx)
	got = append(got, s.Now().Shares("c1", GroupNodes))
	s.Read(ctx)
	got = append(got, s.Now().Shares("c1", GroupNodes))
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("shares after each reading = %v, want %v", got, want)
		}
	}
	if results[ReadFailed] != 2 || results[ReadBadDoc] != 1 || results[ReadOK] != 2 {
		t.Fatalf("results = %v", results)
	}
}

func TestANoticeReadsAtOnceAndTheClockReadsWithinItsWait(t *testing.T) {
	src := &scripted{answers: []answer{{version: 1}}}
	notices := make(chan struct{}, 1)
	s := NewSync(src, nodesOn, notices)
	s.every = func() time.Duration { return time.Hour }
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); s.Run(ctx) }()
	waitReads(t, src, 1)
	notices <- struct{}{}
	waitReads(t, src, 2)
	cancel()
	<-done

	clock := &scripted{answers: []answer{{version: 1}}}
	s = NewSync(clock, nodesOn, nil)
	s.every = func() time.Duration { return 5 * time.Millisecond }
	ctx, cancel = context.WithCancel(context.Background())
	done = make(chan struct{})
	go func() { defer close(done); s.Run(ctx) }()
	waitReads(t, clock, 3)
	cancel()
	<-done
}

func TestTheDefaultWaitIsFiveSecondsGiveOrTakeAFifth(t *testing.T) {
	s := NewSync(NoOff{}, nodesOn, nil)
	for range 1000 {
		if w := s.wait(); w < 4*time.Second || w >= 6*time.Second {
			t.Fatalf("wait %v outside [4 s, 6 s)", w)
		}
	}
}

func waitReads(t *testing.T, s *scripted, n int32) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for s.reads.Load() < n {
		if time.Now().After(deadline) {
			t.Fatalf("reads = %d, want %d", s.reads.Load(), n)
		}
		time.Sleep(time.Millisecond)
	}
}
