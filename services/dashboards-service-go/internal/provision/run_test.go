package provision

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// fake is an Applier that says what was asked of it.
type fake struct {
	mu       sync.Mutex
	triggers []string
	complete []bool
	applied  []string
	begun    chan string
	hold     chan struct{} // a scan waits for it, when set
	fail     error         // of the next Apply
}

func newFake() *fake { return &fake{begun: make(chan string, 200)} }

func (f *fake) Begin(_ context.Context, _ Source, trigger string) (Session, error) {
	f.mu.Lock()
	f.triggers = append(f.triggers, trigger)
	f.mu.Unlock()
	f.begun <- trigger
	if f.hold != nil {
		<-f.hold
	}
	return f, nil
}

func (f *fake) Apply(_ context.Context, file File, _ []byte) (Outcome, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.fail; err != nil {
		f.fail = nil
		return Outcome{}, err
	}
	f.applied = append(f.applied, file.String())
	return Outcome{Result: Created}, nil
}

func (f *fake) Unread(_ context.Context, file File, reason string) Outcome {
	return Outcome{Result: Failed, Reason: reason}
}

func (f *fake) Finish(_ context.Context, complete bool) (int, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.complete = append(f.complete, complete)
	return 0, complete, nil
}

func (f *fake) next(t *testing.T) string {
	t.Helper()
	select {
	case trigger := <-f.begun:
		return trigger
	case <-time.After(5 * time.Second):
		t.Fatal("no scan")
		return ""
	}
}

func (f *fake) quiet(t *testing.T) {
	t.Helper()
	select {
	case trigger := <-f.begun:
		t.Fatalf("a scan of %q", trigger)
	case <-time.After(200 * time.Millisecond):
	}
}

// refusing fails what its source is named for: Begin of "down", every file of "bad", and Apply of "broke" with an error.
type refusing struct {
	fake
	source string
}

func (f *refusing) Begin(_ context.Context, s Source, _ string) (Session, error) {
	if s.Name == "down" {
		return nil, errors.New("secret database words")
	}
	return &refusing{source: s.Name}, nil
}

func (f *refusing) Apply(context.Context, File, []byte) (Outcome, error) {
	switch f.source {
	case "bad":
		return Outcome{Result: Failed, Reason: "a rule"}, nil
	case "broke":
		return Outcome{}, errors.New("secret database words")
	}
	return Outcome{Result: Created}, nil
}

func TestASourceThatFailsStopsNoOtherAndTellsNoError(t *testing.T) {
	dir := t.TempDir()
	var sources []Source
	for name, files := range map[string]int{"bad": maxFailures + 10, "broke": 1, "down": 1, "ok": 1} {
		sources = append(sources, Source{Name: name, ConfigMaps: []string{"cm"}})
		folder := filepath.Join(dir, name, "cm")
		if err := os.MkdirAll(folder, 0o755); err != nil {
			t.Fatal(err)
		}
		for i := range files {
			if err := os.WriteFile(filepath.Join(folder, fmt.Sprintf("f%d.dashboard.json", i)), []byte("{}"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	// "down" and "broke" go first
	slices.SortFunc(sources, func(a, b Source) int {
		order := []string{"down", "broke", "bad", "ok"}
		return slices.Index(order, a.Name) - slices.Index(order, b.Name)
	})
	r := &Runner{Dir: dir, Sources: sources, NoWatch: true, Applier: &refusing{}}
	r.Scan(t.Context())
	got := map[string]SourceStatus{}
	for _, s := range r.Status().Sources {
		got[s.Name] = s
		for _, f := range s.Failures {
			if strings.Contains(f.Reason, "secret") {
				t.Errorf("%s: %s", s.Name, f.Reason)
			}
		}
	}
	if s := got["bad"]; s.Failed != maxFailures+10 || len(s.Failures) != maxFailures {
		t.Errorf("bad: %d failed, %d named", s.Failed, len(s.Failures))
	}
	if s := got["ok"]; s.Created != 1 {
		t.Errorf("ok: %+v", s)
	}
}

// clock hands out the timers a runner asks for.
type clock struct {
	asked chan timer
}

type timer struct {
	after time.Duration
	fire  chan time.Time
}

func newClock() *clock { return &clock{asked: make(chan timer, 100)} }

func (c *clock) after(d time.Duration) <-chan time.Time {
	t := timer{d, make(chan time.Time, 1)}
	c.asked <- t
	return t.fire
}

func (c *clock) next(t *testing.T) timer {
	t.Helper()
	select {
	case got := <-c.asked:
		return got
	case <-time.After(5 * time.Second):
		t.Fatal("no timer")
		return timer{}
	}
}

func (c *clock) none(t *testing.T) {
	t.Helper()
	select {
	case got := <-c.asked:
		t.Fatalf("a timer of %v", got.after)
	default:
	}
}

func oneSource(t *testing.T) (string, []Source) {
	root := t.TempDir()
	put(t, filepath.Join(root, "s", "cm", "a.dashboard.json"), []byte("{}"))
	return root, []Source{{Name: "s", ConfigMaps: []string{"cm"}, Visibility: "shared"}}
}

func running(t *testing.T, r *Runner) {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); r.Run(ctx) }()
	t.Cleanup(func() { cancel(); <-done })
}

func TestTheStartScansOnceMoreFiveMinutesLaterAndThenNotWithoutATimer(t *testing.T) {
	root, sources := oneSource(t)
	f, c := newFake(), newClock()
	running(t, &Runner{Dir: root, Sources: sources, Applier: f, NoWatch: true, after: c.after})
	settle := c.next(t)
	if settle.after != 5*time.Minute {
		t.Fatalf("settle after %v", settle.after)
	}
	if got := f.next(t); got != TriggerStart {
		t.Fatal(got)
	}
	settle.fire <- time.Now()
	if got := f.next(t); got != TriggerSettle {
		t.Fatal(got)
	}
	f.quiet(t)
	c.none(t)
}

func TestTheTimerScansAboutEverySoLong(t *testing.T) {
	root, sources := oneSource(t)
	f, c := newFake(), newClock()
	running(t, &Runner{Dir: root, Sources: sources, Applier: f, NoWatch: true, Every: time.Hour, after: c.after})
	_, reconcile := c.next(t), c.next(t)
	f.next(t)
	for range 3 {
		if reconcile.after < 54*time.Minute || reconcile.after > 66*time.Minute {
			t.Fatalf("after %v", reconcile.after)
		}
		reconcile.fire <- time.Now()
		reconcile = c.next(t)
		if got := f.next(t); got != TriggerReconcile {
			t.Fatal(got)
		}
	}
}

func TestSignalsDuringAScanAreOneScanAfterIt(t *testing.T) {
	root, sources := oneSource(t)
	f := newFake()
	f.hold = make(chan struct{})
	r := &Runner{Dir: root, Sources: sources, Applier: f, NoWatch: true}
	running(t, r)
	f.next(t)
	for range 100 {
		r.signal(TriggerWatch)
	}
	f.hold <- struct{}{}
	if got := f.next(t); got != TriggerWatch {
		t.Fatal(got)
	}
	f.hold <- struct{}{}
	f.quiet(t)
}

func TestAReloadWaitsForAScanThatBeganAfterIt(t *testing.T) {
	root, sources := oneSource(t)
	f := newFake()
	f.hold = make(chan struct{})
	r := &Runner{Dir: root, Sources: sources, Applier: f, NoWatch: true}
	running(t, r)
	f.next(t)
	done := make(chan bool)
	go func() { done <- r.Reload(context.Background()) }()
	time.Sleep(50 * time.Millisecond)
	f.hold <- struct{}{} // the scan under way ends: not the one asked for
	if got := f.next(t); got != TriggerReload {
		t.Fatal(got)
	}
	select {
	case <-done:
		t.Fatal("answered before the scan ended")
	case <-time.After(100 * time.Millisecond):
	}
	f.hold <- struct{}{}
	if !<-done {
		t.Fatal("not done")
	}
	if s := r.Status().Sources[0]; s.Trigger != TriggerReload || s.Files != 1 || s.Created != 1 {
		t.Fatalf("%+v", s)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	go func() { f.next(t) }()
	if r.Reload(ctx) {
		t.Fatal("done while its scan is held")
	}
	f.hold <- struct{}{}
}

func TestAScanTheDatabaseStoppedIsTriedAgain(t *testing.T) {
	root, sources := oneSource(t)
	f, c := newFake(), newClock()
	ready := errors.New("no audit store")
	var mu sync.Mutex
	running(t, &Runner{Dir: root, Sources: sources, Applier: f, NoWatch: true, after: c.after, Ready: func(context.Context) error {
		mu.Lock()
		defer mu.Unlock()
		return ready
	}})
	c.next(t) // settle
	for _, want := range []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 4 * time.Minute, 5 * time.Minute, 5 * time.Minute} {
		retry := c.next(t)
		if retry.after != want {
			t.Fatalf("after %v, want %v", retry.after, want)
		}
		f.quiet(t) // nothing is applied while no row can be stored
		retry.fire <- time.Now()
	}
	last := c.next(t)
	mu.Lock()
	ready = nil
	mu.Unlock()
	f.mu.Lock()
	f.fail = errors.New("the database")
	f.mu.Unlock()
	last.fire <- time.Now()
	f.next(t)
	again := c.next(t)
	again.fire <- time.Now()
	f.next(t)
	f.quiet(t)
	c.none(t)
}

func TestAFileThatCannotBeReadLeavesTheScanIncomplete(t *testing.T) {
	root, sources := oneSource(t)
	f := newFake()
	r := &Runner{Dir: root, Sources: sources, Applier: f}
	r.Scan(context.Background())
	link(t, "..data/gone.dashboard.json", filepath.Join(root, "s", "cm", "b.dashboard.json"))
	r.Scan(context.Background())
	if len(f.complete) != 2 || !f.complete[0] || f.complete[1] {
		t.Fatalf("complete = %v", f.complete)
	}
	s := r.Status().Sources[0]
	if s.Created != 1 || len(s.Failures) != 1 || s.Failures[0].File != "cm/b.dashboard.json" || strings.Contains(s.Failures[0].Reason, root) {
		t.Fatalf("%+v", s)
	}
}

func TestAChangeInAFolderIsScanned(t *testing.T) {
	root, sources := oneSource(t)
	f, c := newFake(), newClock()
	r := &Runner{Dir: root, Sources: sources, Applier: f, after: c.after}
	running(t, r)
	f.next(t)
	if r.Status().Watch != "on" {
		t.Fatal(r.Status().Watch)
	}
	put(t, filepath.Join(root, "s", "cm", "b.dashboard.json"), []byte("{}"))
	if got := f.next(t); got != TriggerWatch {
		t.Fatal(got)
	}
	f.quiet(t)
}

// tardy is an Applier whose files with mark in their name are not done in time, and the database a Runner asks then.
type tardy struct {
	fake
	mark     string   // "" is no file
	tried    []string // the files of the last scan, as it asked for them
	asked    int      // the questions of the last scan
	downFrom int      // from this question of a scan on the database gives an error; 0 is never
	hang     bool     // no answer until the question's time ends
}

func (a *tardy) Begin(context.Context, Source, string) (Session, error) {
	a.tried, a.asked = nil, 0
	return a, nil
}

func (a *tardy) ping(ctx context.Context) error {
	a.asked++
	if a.hang {
		<-ctx.Done()
		return ctx.Err()
	}
	if a.downFrom > 0 && a.asked >= a.downFrom {
		return errors.New("no answer")
	}
	return nil
}

func (a *tardy) Apply(_ context.Context, file File, _ []byte) (Outcome, error) {
	a.tried = append(a.tried, strings.TrimSuffix(file.Name, suffix))
	if a.mark != "" && strings.Contains(file.Name, a.mark) {
		return Outcome{}, ErrLate
	}
	return Outcome{Result: Created}, nil
}

// lateRunner reads one source of the named files.
func lateRunner(t *testing.T, mark string, names ...string) (*Runner, *tardy) {
	root := t.TempDir()
	folder := filepath.Join(root, "s", "cm")
	for _, name := range names {
		put(t, filepath.Join(folder, name+suffix), []byte("{}"))
	}
	a := &tardy{mark: mark}
	return &Runner{Dir: root, Sources: []Source{{Name: "s", ConfigMaps: []string{"cm"}}}, Applier: a, NoWatch: true, Ping: a.ping}, a
}

func TestFilesThatAreAlwaysLateKeepNoneBehindThem(t *testing.T) {
	// however many late files, the first scan reaches the file behind them
	for _, n := range []int{2, 3, 10, 30} {
		var names []string
		for i := range n {
			names = append(names, fmt.Sprintf("a%02d-slow", i))
		}
		r, a := lateRunner(t, "slow", append(names, "z-good")...)
		for scan := 1; scan <= 4; scan++ {
			// read again three times, after that the files wait for a change, the timer or a reload
			if ended := r.Scan(t.Context()); ended != (scan == 4) {
				t.Fatalf("%d late, scan %d: ended = %v", n, scan, ended)
			}
			// in the order of the names: of two files of one name the first stays the first
			if len(a.tried) != n+1 || !slices.IsSorted(a.tried) || a.asked != n/3 {
				t.Fatalf("%d late, scan %d: asked %d, tried %v", n, scan, a.asked, a.tried)
			}
			// the status says whether the pod reads them again by itself
			want := "not done in time, tried again"
			if scan == 4 {
				want = "not done in time, waits for the next change, timer or reload"
			}
			for _, f := range r.Status().Sources[0].Failures {
				if f.Reason != want {
					t.Fatalf("%d late, scan %d: %+v", n, scan, f)
				}
			}
		}
		if s := r.Status().Sources[0]; s.Failed != n || s.Created != 1 || s.Complete {
			t.Fatalf("%d late: %+v", n, s)
		}
	}
}

// tenLateTenGood is names that take turns: f00-a-slow, f00-b-good and so on.
func tenLateTenGood() (names []string) {
	for i := range 10 {
		names = append(names, fmt.Sprintf("f%02d-a-slow", i), fmt.Sprintf("f%02d-b-good", i))
	}
	return names
}

func TestLateFilesBetweenGoodOnesKeepNoneBehindThem(t *testing.T) {
	r, a := lateRunner(t, "slow", append(tenLateTenGood(), "z-last")...)
	for scan := 1; scan <= 4; scan++ {
		if ended := r.Scan(t.Context()); ended != (scan == 4) {
			t.Fatalf("scan %d: ended = %v", scan, ended)
		}
		if len(a.tried) != 21 || a.asked != 3 {
			t.Fatalf("scan %d: asked %d, tried %v", scan, a.asked, a.tried)
		}
	}
}

func TestADatabaseThatDoesNotAnswerStopsEveryScan(t *testing.T) {
	var names []string
	for i := range 12 {
		names = append(names, fmt.Sprintf("f%02d", i))
	}
	r, a := lateRunner(t, "f", names...)
	scan := func(ended bool, tried int) {
		t.Helper()
		if got := r.Scan(t.Context()); got != ended || len(a.tried) != tried {
			t.Fatalf("ended = %v, tried %v; want %v and %d files", got, a.tried, ended, tried)
		}
	}
	a.downFrom = 1
	for range 6 {
		scan(false, 3)
	}
	// an answer that takes too long is none
	a.downFrom, a.hang = 0, true
	scan(false, 3)
	// it answers again: the stopped scans were not counted, so the late files still get their three readings
	a.hang = false
	for range 3 {
		scan(false, 12)
	}
	scan(true, 12)
	// and files done in time are taken in
	a.mark = ""
	scan(true, 12)
	if s := r.Status().Sources[0]; s.Created != 12 || !s.Complete {
		t.Fatalf("%+v", s)
	}
}

func TestTheDatabaseIsAskedAtEveryThirdLateFile(t *testing.T) {
	r, a := lateRunner(t, "slow", tenLateTenGood()...)
	for _, c := range []struct{ downFrom, tried int }{{1, 5}, {2, 11}} {
		a.downFrom = c.downFrom
		if r.Scan(t.Context()) || len(a.tried) != c.tried {
			t.Fatalf("no answer from question %d on: tried %v", c.downFrom, a.tried)
		}
	}
	// with nothing to ask, the third late file stops the source
	a.downFrom, r.Ping = 0, nil
	if r.Scan(t.Context()) || len(a.tried) != 5 {
		t.Fatalf("nothing to ask: tried %v", a.tried)
	}
}
