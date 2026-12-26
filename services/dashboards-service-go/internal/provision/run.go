package provision

// The scans: one at a time, started by the start, by a change in a folder, by the timer and by a person. Every pod
// scans its own folders and takes no turn: the rows decide which pod writes.

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
)

// What started a scan.
const (
	TriggerStart     = "start"
	TriggerSettle    = "settle"
	TriggerWatch     = "watch"
	TriggerReconcile = "reconcile"
	TriggerRetry     = "retry"
	TriggerReload    = "reload"
)

// What a file came to.
const (
	Unchanged = "unchanged"
	Created   = "created"
	Updated   = "updated"
	Restored  = "restored"
	Failed    = "failed"
)

const (
	// settleAfter is one scan more after the start: a pod of the settings before may have written after the first.
	settleAfter = 5 * time.Minute
	// debounce is how long the folders must be quiet before a change is read.
	debounce = 500 * time.Millisecond
	// the wait after a scan the database stopped: doubled each time, up to retryMax
	retryFirst = 30 * time.Second
	retryMax   = 5 * time.Minute
)

// ErrSource is a Begin error of the settings: the source is left out of the scan and not tried again at once.
var ErrSource = errors.New("the source cannot be used")

// Unique is names in order, each once.
func Unique(names []string) []string {
	out := slices.Clone(names)
	slices.Sort(out)
	return slices.Compact(out)
}

// ErrLate is an Apply error of one file that did not get its database time: the file is left for another scan, and the
// files after it are still applied.
var ErrLate = errors.New("a dashboard file was not done in time")

const (
	// after every askAfter late files of a scan the database is asked its simplest question (Runner.Ping), for
	// answerWait at most: while it answers, the files are slow and not the database, and the scan goes on
	askAfter = 3
	// one second, since the question may have to open a connection anew: a late file's query closes its own
	answerWait = time.Second
	// maxLateRetries is how many scans in a row are tried again for a source's late files; after them the files wait
	// for the next change, timer or reload. A stopped scan is not counted and is always tried again.
	maxLateRetries = 3
	// the reasons of a late file: read again soon, and after the last of those readings
	lateAgain = "not done in time, tried again"
	lateWaits = "not done in time, waits for the next change, timer or reload"
)

// File is one dashboard file of a source.
type File struct {
	ConfigMap, Name string
}

func (f File) String() string { return f.ConfigMap + "/" + f.Name }

// Outcome is what a file came to; Reason says why one failed: a place and a rule, at most with a short name of the file's
// own (a field's, a link's scheme, a variable's).
type Outcome struct {
	Result, Reason string
}

// Applier makes the dashboards of the files.
type Applier interface {
	// Begin reads what one scan of one source starts from. An error stops the source, which is tried again.
	Begin(ctx context.Context, s Source, trigger string) (Session, error)
}

// Session is one scan of one source. An error is the database's, or that the file got no turn: nothing is said of the
// file, and the source is tried again.
type Session interface {
	Apply(ctx context.Context, f File, content []byte) (Outcome, error)
	// Unread records a file that could not be read.
	Unread(ctx context.Context, f File, reason string) Outcome
	// Finish ends the scan; complete says that every folder and every file was read and none was left out. It gives
	// how many dashboards are newly or still without their file. judged says that it could tell, so that a dashboard
	// whose file is gone is marked: everything was read and every file told apart.
	Finish(ctx context.Context, complete bool) (missing int, judged bool, err error)
}

// Failure is a file that made no dashboard.
type Failure struct {
	File   string `json:"file"`
	Reason string `json:"reason"`
}

// SourceStatus is the last scan of one source by this pod.
type SourceStatus struct {
	Name       string     `json:"name"`
	Visibility string     `json:"visibility"`
	LastScanAt *time.Time `json:"last_scan_at,omitempty"`
	Trigger    string     `json:"trigger,omitempty"`
	Files      int        `json:"files"`
	Unchanged  int        `json:"unchanged"`
	Created    int        `json:"created"`
	Updated    int        `json:"updated"`
	Restored   int        `json:"restored"`
	Missing    int        `json:"missing"`
	Ignored    int        `json:"ignored"`
	Failed     int        `json:"failed"` // every failure; Failures names the first ones
	Failures   []Failure  `json:"failures"`
	// Complete is false when the scan could not tell every file apart or did not read them all: no dashboard of the
	// source was marked missing.
	Complete bool `json:"complete"`
}

// Status is what this pod knows of its files.
type Status struct {
	Watch            string         `json:"watch"`
	ReconcileMinutes int            `json:"reconcile_minutes"`
	Sources          []SourceStatus `json:"sources"`
}

// Runner scans the sources. Run must be called once; Reload and Status may be called from any goroutine.
type Runner struct {
	Dir     string
	Sources []Source
	Every   time.Duration // between two scans; 0 is none
	Applier Applier
	// Ready says whether an audit row can be stored: a scan changes nothing while it cannot.
	Ready   func(ctx context.Context) error
	NoWatch bool
	// Ping asks the database its simplest question, after late files only; nil counts as no answer.
	Ping func(ctx context.Context) error

	after func(time.Duration) <-chan time.Time // the tests' clock

	once     sync.Once
	kick     chan struct{}
	mu       sync.Mutex
	pending  string        // the trigger of the scan that is asked for
	started  int           // scans begun
	finished int           // scans ended
	done     chan struct{} // closed and made anew as a scan ends
	watch    string
	status   map[string]SourceStatus
	late     map[string]int // by source: the scans in a row that left a file late
}

func (r *Runner) init() {
	r.once.Do(func() {
		r.kick = make(chan struct{}, 1)
		r.done = make(chan struct{})
		r.watch = "off"
		r.status = map[string]SourceStatus{}
		r.late = map[string]int{}
		if r.after == nil {
			r.after = time.After
		}
	})
}

// signal asks for a scan. Signals that come while one runs are one scan after it.
func (r *Runner) signal(trigger string) int {
	r.mu.Lock()
	if r.pending == "" || trigger == TriggerReload {
		r.pending = trigger
	}
	next := r.started + 1
	r.mu.Unlock()
	select {
	case r.kick <- struct{}{}:
	default:
	}
	return next
}

// Reload asks for a scan and waits until one that began after the ask has ended, or ctx is done.
func (r *Runner) Reload(ctx context.Context) bool {
	r.init()
	want := r.signal(TriggerReload)
	for {
		r.mu.Lock()
		ended, done := r.finished >= want, r.done
		r.mu.Unlock()
		if ended {
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-done:
		}
	}
}

// Status is a copy of the last scan of each source.
func (r *Runner) Status() Status {
	r.init()
	r.mu.Lock()
	defer r.mu.Unlock()
	out := Status{Watch: r.watch, ReconcileMinutes: int(r.Every / time.Minute), Sources: make([]SourceStatus, len(r.Sources))}
	for i, s := range r.Sources {
		st, ok := r.status[s.Name]
		if !ok {
			st = SourceStatus{Name: s.Name, Visibility: s.Visibility}
		}
		st.Failures = append([]Failure{}, st.Failures...)
		out.Sources[i] = st
	}
	return out
}

// Run scans until ctx is done: at once, after settleAfter, on a change and every Every.
func (r *Runner) Run(ctx context.Context) {
	r.init()
	if r.Ping == nil {
		slog.Warn("dashboards: the database cannot be asked, a source stops at its third late file")
	}
	if !r.NoWatch {
		if w := r.watcher(); w != nil {
			defer func() { _ = w.Close() }()
			go r.watchFor(ctx, w)
		}
	}
	settle := r.after(settleAfter)
	var reconcile, retry <-chan time.Time
	wait := retryFirst
	r.signal(TriggerStart)
	if r.Every > 0 {
		reconcile = r.after(jitter(r.Every))
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-settle:
			settle = nil
			r.signal(TriggerSettle)
		case <-reconcile:
			reconcile = r.after(jitter(r.Every))
			r.signal(TriggerReconcile)
		case <-retry:
			retry = nil
			r.signal(TriggerRetry)
		case <-r.kick:
			if r.Scan(ctx) {
				retry, wait = nil, retryFirst
			} else if ctx.Err() == nil {
				retry = r.after(wait)
				wait = min(2*wait, retryMax)
			}
		}
	}
}

// jitter keeps the pods of one install from scanning in the same second: d, give or take a tenth.
func jitter(d time.Duration) time.Duration {
	return d - d/10 + rand.N(d/5+1)
}

// watcher watches each ConfigMap's folder, not what is in it: the kubelet changes a volume by swapping a link in it.
func (r *Runner) watcher() *fsnotify.Watcher {
	w, err := fsnotify.NewWatcher()
	if err == nil {
		for _, s := range r.Sources {
			for _, cm := range s.ConfigMaps {
				if err = w.Add(filepath.Join(r.Dir, s.Name, cm)); err != nil {
					break
				}
			}
			if err != nil {
				break
			}
		}
		if err != nil {
			_ = w.Close()
		}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err != nil {
		slog.Warn("dashboards: the dashboard folders are not watched, the timer reads them", "error", err)
		return nil
	}
	r.watch = "on"
	return w
}

func (r *Runner) watchFor(ctx context.Context, w *fsnotify.Watcher) {
	var quiet <-chan time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case e, ok := <-w.Events:
			if !ok {
				return
			}
			if e.Op != fsnotify.Chmod {
				quiet = time.After(debounce)
			}
		case err, ok := <-w.Errors:
			if !ok {
				return
			}
			// an overflow among them: something changed that was not told
			slog.Warn("dashboards: watching the dashboard folders", "error", err)
			quiet = time.After(debounce)
		case <-quiet:
			quiet = nil
			r.signal(TriggerWatch)
		}
	}
}

// Scan reads every source once and says whether all of them were gone through.
func (r *Runner) Scan(ctx context.Context) bool {
	r.init()
	r.mu.Lock()
	trigger := r.pending
	if trigger == "" {
		trigger = TriggerStart
	}
	r.pending = ""
	r.started++
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		r.finished++
		close(r.done)
		r.done = make(chan struct{})
		r.mu.Unlock()
	}()
	if r.Ready != nil {
		if err := r.Ready(ctx); err != nil {
			slog.Warn("dashboards: files not applied, the audit store is not writable", "error", err)
			return false
		}
	}
	all := true
	for _, s := range r.Sources {
		if ctx.Err() != nil {
			return false
		}
		if err := r.source(ctx, s, trigger); err != nil {
			slog.Error("dashboards: files not applied", "source", s.Name, "error", err)
			all = false
		}
	}
	return all
}

// maxFailures is how many failed files of a source a status names.
const maxFailures = 50

// source scans one source. A file's failure stops no other; an error is one to try again.
func (r *Runner) source(ctx context.Context, s Source, trigger string) error {
	now := time.Now().UTC()
	st := SourceStatus{Name: s.Name, Visibility: s.Visibility, LastScanAt: &now, Trigger: trigger, Failures: []Failure{}}
	fail := func(file, reason string) {
		st.Failed++
		if len(st.Failures) < maxFailures {
			st.Failures = append(st.Failures, Failure{File: file, Reason: reason})
		}
	}
	keep := func() {
		r.mu.Lock()
		r.status[s.Name] = st
		r.mu.Unlock()
	}
	defer keep()
	session, err := r.Applier.Begin(ctx, s, trigger)
	if err != nil {
		if errors.Is(err, ErrSource) {
			fail("", err.Error())
			slog.Warn("dashboards: a source was not read", "source", s.Name, "error", err)
			return nil
		}
		// a database's error is not told to who reads the status
		fail("", "not read, tried again")
		return err
	}
	files, ignored, err := list(r.Dir, s)
	if err != nil {
		// the folders are the kubelet's: nothing to try again at once, and no row is said to have lost its file
		fail("", err.Error())
		slog.Warn("dashboards: a source was not read", "source", s.Name, "error", err)
		return nil
	}
	st.Files, st.Ignored = len(files), ignored
	complete := true
	late := 0
	for _, e := range files {
		if err := ctx.Err(); err != nil {
			return err
		}
		f := File{ConfigMap: e.configMap, Name: e.name}
		var out Outcome
		var content []byte
		if e.past {
			err = ErrTooMany
		} else {
			content, err = read(filepath.Join(r.Dir, s.Name, e.configMap), e.name)
		}
		if err != nil {
			complete = false
			out = session.Unread(ctx, f, err.Error())
		} else if out, err = session.Apply(ctx, f, content); errors.Is(err, ErrLate) {
			complete = false
			late++
			fail(f.String(), lateAgain)
			slog.Warn("dashboards: a file was not done in time", "source", s.Name, "file", f.String(), "error", err)
			if late%askAfter == 0 && !r.answers(ctx) {
				return err
			}
			continue
		} else if err != nil {
			fail(f.String(), "not written, tried again")
			return err
		}
		switch out.Result {
		case Unchanged:
			st.Unchanged++
		case Created:
			st.Created++
		case Updated:
			st.Updated++
		case Restored:
			st.Restored++
		case Failed:
			fail(f.String(), out.Reason)
		}
	}
	if st.Missing, st.Complete, err = session.Finish(ctx, complete); err != nil {
		return err
	}
	if err = r.lateFiles(s.Name, late); err == nil && late > 0 {
		for i := range st.Failures {
			if st.Failures[i].Reason == lateAgain {
				st.Failures[i].Reason = lateWaits
			}
		}
	}
	return err
}

// answers says whether the database answers at all.
func (r *Runner) answers(ctx context.Context) bool {
	if r.Ping == nil {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, answerWait)
	defer cancel()
	err := r.Ping(ctx)
	if err != nil {
		slog.Warn("dashboards: the database does not answer, the source is read again later", "error", err)
	}
	return err == nil
}

// lateFiles is the error that has a source read again for its late files, the first maxLateRetries scans in a row.
func (r *Runner) lateFiles(source string, late int) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if late == 0 {
		delete(r.late, source)
		return nil
	}
	if r.late[source]++; r.late[source] > maxLateRetries {
		return nil
	}
	return fmt.Errorf("%w: %d files", ErrLate, late)
}
