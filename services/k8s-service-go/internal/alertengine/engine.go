package alertengine

import (
	"context"
	"errors"
	"log/slog"
	"math"
	"sync"
	"sync/atomic"
	"time"

	corev1 "k8s.io/api/core/v1"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"golang.org/x/time/rate"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// Reader is the engine's reads of a target cluster and its metrics store (internal/k8s, engine_read.go).
type Reader interface {
	EngineStore(ctx context.Context, store string) (k8s.EngineStore, error)
	// EngineStoreDelayed: known is false when the store did not say what it is.
	EngineStoreDelayed(ctx context.Context, store string) (late, known bool)
	EngineQuery(ctx context.Context, owner k8s.EngineOwner, store, expr string, ts time.Time, max int) ([]k8s.PrometheusInstantSeries, error)
	// EngineWarningEvents gives each Warning event to keep; complete is false when the cluster holds more than max.
	EngineWarningEvents(ctx context.Context, max int, keep func(*corev1.Event)) (complete bool, err error)
}

// Clusters is the registry's answer to which clusters there are and what they are called. List is one read of the
// database; it opens no Secret and asks no cluster.
type Clusters interface {
	List(ctx context.Context) ([]cluster.Info, error)
}

// Lock is the one evaluator's lock (services/pkg/pglock).
type Lock interface {
	Held(ctx context.Context) bool
	Close()
}

// Config is what one engine process runs with; a zero duration or limit takes its default.
type Config struct {
	Holder        string
	AuthURL       string
	InternalToken string
	// EvalDelay shifts every query back; nil picks 30 s for a store that collects late and 0 otherwise.
	EvalDelay        *time.Duration
	MaxPerStore      int
	QueriesPerSecond float64
	MaxInstances     int
	MaxPerCluster    int

	LeaderEvery, Tick, Reload, Status, Drain time.Duration
	// HistoryEvery is how often the history is trimmed, HistoryKeep how old a row may get.
	HistoryEvery, HistoryKeep time.Duration
	// Flush is how often what is to be notified is worked out.
	Flush time.Duration

	// ContactDir holds the mounted Secrets of the contact points, one directory per name of ContactSecrets.
	ContactDir          string
	ContactSecrets      []string
	ContactBaseURLs     map[string]string
	ContactAllowedHosts []string

	// InboxURL is ai-service while alerts are investigated; "" hands nothing to the inbox.
	InboxURL string
}

func (c *Config) defaults() {
	or := func(d *time.Duration, v time.Duration) {
		if *d <= 0 {
			*d = v
		}
	}
	or(&c.LeaderEvery, 5*time.Second)
	or(&c.Tick, time.Second)
	or(&c.Reload, 10*time.Second)
	or(&c.Status, time.Minute)
	or(&c.Drain, 15*time.Second)
	or(&c.HistoryEvery, historyEvery)
	or(&c.HistoryKeep, historyKeep)
	or(&c.Flush, 10*time.Second)
	if c.MaxPerStore <= 0 {
		c.MaxPerStore = 2
	}
	if c.QueriesPerSecond <= 0 {
		c.QueriesPerSecond = 10
	}
	if c.MaxInstances <= 0 {
		c.MaxInstances = 10000
	}
	if c.MaxPerCluster <= 0 {
		c.MaxPerCluster = c.MaxInstances / 2
	}
}

// Engine evaluates the metric rules and sends their notifications while it holds the lock.
type Engine struct {
	cfg      Config
	db       db
	rules    *alertrules.Store
	reader   Reader
	clusters Clusters
	audit    audit.Writer
	lock     Lock
	owners   *ownerChecks
	metrics  *engineMetrics
	// now is the pod's clock and wall the one it is compared with the database's by; they differ only in tests.
	now, wall func() time.Time
	// what an evaluation wrote; the sender reads the database instead, so Run drops it
	events chan []Change
	// heldAt is wall's time, in nanoseconds, of the last proof that the lock is held.
	heldAt atomic.Int64
	// newSender makes the sender of a contact point; a test replaces it.
	newSender func(alertrules.ContactPoint) (sender, error)
}

// holds reports whether the lock was proved held recently enough to send: a replica cut off from the database must not
// go on sending beside the one that took over.
func (e *Engine) holds() bool { return e.wall().Sub(time.Unix(0, e.heldAt.Load())) <= lockProof }

func New(cfg Config, pool *pgxpool.Pool, reader Reader, clusters Clusters, w audit.Writer, lock Lock) *Engine {
	cfg.defaults()
	// whole microseconds, which is what the database keeps
	now := func() time.Time { return time.Now().UTC().Truncate(time.Microsecond) }
	e := &Engine{cfg: cfg, db: db{pool}, rules: alertrules.NewStore(pool), reader: reader, clusters: clusters, audit: w, lock: lock,
		owners: newOwnerChecks(cfg.AuthURL, cfg.InternalToken, now), metrics: newEngineMetrics(), now: now, wall: time.Now, events: make(chan []Change, 100)}
	files := secretFiles{dir: cfg.ContactDir, names: cfg.ContactSecrets, baseURLs: cfg.ContactBaseURLs}
	e.newSender = func(c alertrules.ContactPoint) (sender, error) { return files.newSender(c, cfg.ContactAllowedHosts) }
	return e
}

// emit hands on what was written; an evaluation never waits for the reader.
func (e *Engine) emit(changes []Change) {
	if len(changes) == 0 {
		return
	}
	select {
	case e.events <- changes:
	default:
	}
}

// Collectors is the engine's metrics.
func (e *Engine) Collectors() []prometheus.Collector { return e.metrics.collectors() }

// Run evaluates while this replica holds the lock, until ctx ends.
func (e *Engine) Run(ctx context.Context) {
	defer e.lock.Close()
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-e.events:
			}
		}
	}()
	var s *session
	var done chan struct{}
	end := func(lost bool) {
		if s == nil {
			return
		}
		if lost {
			s.abandon()
		}
		s.stop()
		<-done
		s, done = nil, nil
	}
	tick := time.NewTicker(e.cfg.LeaderEvery)
	defer tick.Stop()
	for {
		asked := e.wall()
		held := e.lock.Held(ctx)
		if held {
			e.heldAt.Store(asked.UnixNano())
		}
		if ctx.Err() != nil {
			end(false)
			return
		}
		if s != nil {
			select {
			case <-done:
				s, done = nil, nil
			default:
				if !held {
					end(true)
				}
			}
		}
		if held && s == nil {
			s, done = e.newSession(), make(chan struct{})
			go func(s *session, done chan struct{}) {
				defer close(done)
				s.run()
			}(s, done)
		}
		select {
		case <-ctx.Done():
			end(false)
			return
		case <-tick.C:
		}
	}
}

// session is one epoch: from taking the lock to losing it or stopping.
type session struct {
	e     *Engine
	epoch int64

	// ctx ends when the session stops scheduling, jobs when what runs must stop too.
	ctx     context.Context
	stop    context.CancelFunc
	jobs    context.Context
	abandon context.CancelFunc
	wg      sync.WaitGroup
	limit   *storeLimit
	// eventLimit is apart from limit: an event read is one a cluster, and takes no place of a metrics query.
	eventLimit *storeLimit
	breakers   *breakers
	rate       *rate.Limiter
	delayedMu  sync.Mutex
	delayed    map[string]delayedStore
	// events is what the event rules read, one read a cluster.
	events eventSource
	// offset is what the database's clock is ahead of the pod's.
	offset atomic.Int64

	// when each part last did its work, on the database's clock (watchdog.go), and the contact point it is sent to
	tickedAt, evaluatedAt, flushedAt, committedAt atomic.Int64
	reloadedAt, unwrittenAt                       atomic.Int64
	watchContact                                  atomic.Pointer[alertrules.ContactPoint]

	mu sync.Mutex
	// names are the clusters' as they were last read; the scheduling loop alone writes them, holding mu.
	names  map[string]string
	rules  map[string]*ruleRun
	counts map[string]int    // instances each rule holds
	of     map[string]string // the cluster of each rule counted
	missed int64
}

// ruleRun is one rule's place in the schedule.
type ruleRun struct {
	// write puts the commits of one rule in turn
	write sync.Mutex

	rule        alertrules.Rule
	clusterName string
	next        time.Time
	busy        bool
	late        bool
	written     bool      // the evaluation under way has been written
	due         time.Time // the turn the evaluation under way is for
	store       string    // the label of the store it last used
	valuesAt    time.Time
}

func (e *Engine) newSession() *session {
	s := &session{e: e, rules: map[string]*ruleRun{}, counts: map[string]int{}, of: map[string]string{}, delayed: map[string]delayedStore{},
		limit: newStoreLimit(e.cfg.MaxPerStore), eventLimit: newStoreLimit(1), breakers: newBreakers(),
		rate: rate.NewLimiter(rate.Limit(e.cfg.QueriesPerSecond), max(1, int(math.Ceil(e.cfg.QueriesPerSecond))))}
	s.ctx, s.stop = context.WithCancel(context.Background())
	s.jobs, s.abandon = context.WithCancel(context.Background())
	return s
}

func (s *session) run() {
	defer s.abandon()
	defer s.stop()
	if err := s.begin(s.ctx); err != nil {
		if s.ctx.Err() == nil {
			slog.Error("alert engine: could not start evaluating", "error", err)
		}
		return
	}
	m := s.e.metrics
	m.leader.Set(1)
	defer func() {
		m.leader.Set(0)
		m.lastEval.Set(0)
		m.condition.Reset()
		m.rules.Set(0)
		m.instances.Reset()
		m.breakerOpen.Reset()
	}()

	tick, reload, status := time.NewTicker(s.e.cfg.Tick), time.NewTicker(s.e.cfg.Reload), time.NewTicker(s.e.cfg.Status)
	defer tick.Stop()
	defer reload.Stop()
	defer status.Stop()
	// apart from the loop below: a long delete must not hold back the turns
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		s.trimHistory(s.ctx)
	}()
	// apart too: a slow destination must not hold back an evaluation
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		newNotifier(s).run(s.ctx)
	}()
	// each on its own: neither an evaluation nor the grouping decides when these go
	s.wg.Add(2)
	go func() {
		defer s.wg.Done()
		newForwarder(s).run(s.ctx)
	}()
	go func() {
		defer s.wg.Done()
		newWatchdog(s).run(s.ctx)
	}()
	s.pass(s.ctx)
	for {
		select {
		case <-s.ctx.Done():
			s.drain()
			return
		case <-tick.C:
			s.tick(s.now())
		case <-reload.C:
			s.reload(s.ctx)
		case <-status.C:
			s.pass(s.ctx)
		}
	}
}

// now is the time on the database's clock: an evaluator that takes over must not count for by another pod's.
func (s *session) now() time.Time { return s.e.now().Add(time.Duration(s.offset.Load())) }

// clockOffsetWarn is how far the pod's clock may be from the database's before it is said.
const clockOffsetWarn = 5 * time.Second

func (s *session) setClock(database time.Time) {
	// whole seconds: clocks that agree give no offset at all
	d := database.Sub(s.e.wall()).Round(time.Second)
	if old := time.Duration(s.offset.Swap(int64(d))); d.Abs() > clockOffsetWarn && (d-old).Abs() > clockOffsetWarn {
		slog.Warn("alert engine: the pod's clock differs from the database's, which is used", "database_ahead", d)
	}
}

// begin takes the epoch, then reads what the evaluator before left.
func (s *session) begin(ctx context.Context) error {
	epoch, lastPass, database, err := s.e.db.Take(ctx, s.e.cfg.Holder)
	if err != nil {
		return err
	}
	s.epoch = epoch
	s.setClock(database)
	counts, of, err := s.e.db.counts(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.counts, s.of = counts, of
	s.mu.Unlock()
	if err := s.resume(ctx, s.now(), lastPass); err != nil {
		return err
	}
	s.reload(ctx)
	return nil
}

// resume moves the for of pending alerts past the time nobody evaluated.
func (s *session) resume(ctx context.Context, lockedAt, lastPass time.Time) error {
	if lastPass.IsZero() || lockedAt.Sub(lastPass) <= shortGap {
		return nil
	}
	ids, err := s.e.db.pending(ctx)
	if err != nil {
		return err
	}
	var rules []alertrules.Rule
	for _, id := range ids {
		rule, err := s.e.rules.Get(ctx, id)
		if errors.Is(err, alertrules.ErrNotFound) {
			continue
		}
		if err != nil {
			return err
		}
		rules = append(rules, rule)
	}
	held, err := s.e.db.resume(ctx, s.epoch, rules, lockedAt, lastPass)
	if err != nil {
		s.fenced(err)
		return err
	}
	for _, rule := range rules {
		s.count(rule, held[rule.ID])
	}
	return nil
}

// reload follows the rules as they are now: new ones are scheduled, edits applied to their state, stopped ones ended.
func (s *session) reload(ctx context.Context) {
	all, err := s.e.rules.ListAll(ctx)
	if err != nil {
		slog.Warn("alert engine: could not read the rules", "error", err)
		return
	}
	// A list that could not be read says nothing: no cluster is gone by it, and each keeps the name it was last read
	// with. A rule of a cluster no list has named yet is not evaluated, since another name in its labels would resolve
	// what fires and raise it again.
	var registered map[string]string
	if list, err := s.e.clusters.List(ctx); err != nil {
		slog.Warn("alert engine: could not read the clusters", "error", err)
	} else {
		registered = make(map[string]string, len(list))
		for _, info := range list {
			name := info.DisplayName
			if name == "" {
				name = string(info.ID)
			}
			registered[string(info.ID)] = name
		}
		s.mu.Lock()
		s.names = registered
		s.mu.Unlock()
	}

	now := s.now()
	live, owners, read := map[string]bool{}, []string{}, map[string]bool{}
	var evaluated map[string]time.Time
	for _, rule := range all {
		if !rule.Enabled {
			continue
		}
		if registered != nil {
			if _, ok := registered[rule.ClusterID]; !ok {
				s.clusterGone(ctx, rule)
				continue
			}
		}
		if rule.Kind == alertrules.KindEvent {
			read[rule.ClusterID] = true
		}
		name, ok := s.names[rule.ClusterID]
		if !ok {
			continue
		}
		live[rule.ID] = true
		owners = append(owners, rule.OwnerUserID)
		// a rule taken up whose turn has passed since it was last evaluated does not wait for the next
		missed := false
		if !s.follows(rule.ID) {
			if evaluated == nil {
				if evaluated, err = s.e.db.evaluated(ctx); err != nil {
					slog.Warn("alert engine: could not read when the rules were evaluated", "error", err)
				}
			}
			missed = evaluated != nil && evaluated[rule.ID].Before(lastSlot(rule, now))
		}
		s.follow(ctx, rule, name, now, missed)
	}
	s.e.owners.Want(owners)
	s.events.keep(read)

	s.mu.Lock()
	for id := range s.rules {
		if !live[id] {
			delete(s.rules, id)
		}
	}
	s.e.metrics.rules.Set(float64(len(s.rules)))
	s.mu.Unlock()
	s.endStopped(ctx)
	if registered != nil {
		s.reloadedAt.Store(s.now().UnixNano())
	}
}

// written notes how the writing of a result went, for the Watchdog.
func (s *session) written(ok bool) {
	now := s.now().UnixNano()
	if !ok {
		s.unwrittenAt.CompareAndSwap(0, now)
		return
	}
	s.unwrittenAt.Store(0)
	s.evaluatedAt.Store(now)
}

// noteWrite reads what a commit ended with: only a finished evaluation counts as one, and only a write as written.
func (s *session) noteWrite(err error, lateMark bool) {
	switch {
	case errors.Is(err, errStale):
		// it finished all the same, and says nothing about the writing
		if !lateMark {
			s.evaluatedAt.Store(s.now().UnixNano())
		}
	case err != nil:
		s.written(false)
	case lateMark:
		s.unwrittenAt.Store(0)
	default:
		s.written(true)
	}
}

func (s *session) follows(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.rules[id] != nil
}

// follow schedules a rule, or takes its edit.
func (s *session) follow(ctx context.Context, rule alertrules.Rule, clusterName string, now time.Time, missed bool) {
	s.mu.Lock()
	r := s.rules[rule.ID]
	if r == nil {
		next := firstSlot(rule, now)
		if missed {
			next = now
		}
		s.rules[rule.ID] = &ruleRun{rule: rule, clusterName: clusterName, next: next}
		s.mu.Unlock()
		return
	}
	before := r.rule
	r.clusterName = clusterName
	s.mu.Unlock()
	if before.Version == rule.Version {
		return
	}
	r.write.Lock()
	defer r.write.Unlock()
	_, err := s.change(ctx, rule, func(prev State) (State, []Change) { return Reconfigure(before, rule, prev, s.now()) })
	if err != nil {
		if !errors.Is(err, errStale) {
			slog.Warn("alert engine: could not apply a rule's edit", "rule", rule.ID, "error", err)
		}
		return
	}
	s.mu.Lock()
	if r.rule.IntervalS != rule.IntervalS {
		r.next = firstSlot(rule, now)
	}
	r.rule = rule
	s.mu.Unlock()
}

// change rewrites the state of a rule that is still the version given.
func (s *session) change(ctx context.Context, rule alertrules.Rule, edit func(State) (State, []Change)) ([]Change, error) {
	var changes []Change
	var held int
	err := s.e.db.forRule(ctx, s.epoch, rule, func(tx txn) error {
		prev, err := LoadState(ctx, tx, rule.ID)
		if err != nil {
			return err
		}
		var next State
		next, changes = edit(prev)
		held = active(next.Instances)
		if err := SaveState(ctx, tx, rule.ID, next); err != nil {
			return err
		}
		return writeHistory(ctx, tx, rule, changes)
	})
	if err != nil {
		s.fenced(err)
		return nil, err
	}
	s.count(rule, held)
	return changes, nil
}

func (s *session) count(rule alertrules.Rule, held int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.counts[rule.ID], s.of[rule.ID] = held, rule.ClusterID
}

// fenced ends the session of an evaluator another one has taken over from.
func (s *session) fenced(err error) {
	if errors.Is(err, ErrFenced) {
		slog.Warn("alert engine: another evaluator has taken over", "epoch", s.epoch)
		s.abandon()
		s.stop()
	}
}

func (s *session) clusterGone(ctx context.Context, rule alertrules.Rule) {
	err := s.e.db.fenced(ctx, s.epoch, func(tx txn) error {
		_, err := disable(ctx, tx, rule, alertrules.DisabledClusterGone)
		return err
	})
	if err != nil {
		s.fenced(err)
		slog.Warn("alert engine: could not stop the rule of a cluster that is gone", "rule", rule.ID, "error", err)
	}
}

// endStopped resolves the alerts of rules that are not evaluated any more.
func (s *session) endStopped(ctx context.Context) {
	ids, err := s.e.db.stopped(ctx)
	if err != nil {
		slog.Warn("alert engine: could not read the stopped rules", "error", err)
		return
	}
	for _, id := range ids {
		rule, err := s.e.rules.Get(ctx, id)
		if err != nil {
			continue
		}
		reason := ReasonDisabled
		switch {
		case rule.DeletedAt != nil:
			reason = ReasonDeleted
		case rule.DisabledReason == alertrules.DisabledClusterGone:
			reason = ReasonClusterGone
		}
		var changes []Change
		var held int
		var stopped bool
		err = s.e.db.fenced(ctx, s.epoch, func(tx txn) error {
			if err := tx.QueryRow(ctx, `SELECT NOT enabled OR deleted_at IS NOT NULL FROM alert_rules WHERE id = $1 FOR SHARE`, id).Scan(&stopped); err != nil || !stopped {
				return err
			}
			state, err := LoadState(ctx, tx, id)
			if err != nil {
				return err
			}
			state.Instances, changes = Stop(state.Instances, reason, s.now())
			held = active(state.Instances)
			if err := SaveState(ctx, tx, id, state); err != nil {
				return err
			}
			return writeHistory(ctx, tx, rule, changes)
		})
		if err != nil {
			s.fenced(err)
			slog.Warn("alert engine: could not end the alerts of a stopped rule", "rule", id, "error", err)
			continue
		}
		// a rule switched on again since the list keeps what it holds
		if stopped {
			s.count(rule, held)
		}
	}
}

// pass records that the evaluator goes on, and tidies what no evaluation touches.
func (s *session) pass(ctx context.Context) {
	now := s.now()
	s.mu.Lock()
	rules, missed := len(s.rules), s.missed
	s.mu.Unlock()
	database, err := s.e.db.Pass(ctx, s.epoch, now, rules, missed)
	if err != nil {
		s.fenced(err)
		slog.Warn("alert engine: could not write its status", "error", err)
		return
	}
	// a clock set while the session runs is followed too
	s.setClock(database)
	s.committedAt.Store(s.now().UnixNano())
	if err := s.e.db.purge(ctx, s.epoch, now); err != nil {
		s.fenced(err)
		slog.Warn("alert engine: could not tidy the alert state", "error", err)
		return
	}
	counts, _, err := s.e.db.counts(ctx)
	if err != nil {
		slog.Warn("alert engine: could not count the alerts", "error", err)
		return
	}
	s.mu.Lock()
	for id := range s.counts {
		if _, ok := counts[id]; !ok {
			delete(s.counts, id)
		}
	}
	s.mu.Unlock()
	states, err := s.e.db.states(ctx)
	if err != nil {
		return
	}
	for _, phase := range []Phase{PhaseNormal, PhasePending, PhaseFiring} {
		s.e.metrics.instances.WithLabelValues(string(phase)).Set(float64(states[string(phase)]))
	}
}

// trimHistory bounds the history when the session begins and every HistoryEvery after, until ctx ends.
func (s *session) trimHistory(ctx context.Context) {
	tick := time.NewTicker(s.e.cfg.HistoryEvery)
	defer tick.Stop()
	for {
		if err := s.e.db.trimHistory(ctx, s.epoch, s.now().Add(-s.e.cfg.HistoryKeep), historyRows, historyChunk); err != nil && ctx.Err() == nil {
			s.fenced(err)
			slog.Warn("alert engine: could not trim the alert history", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// drain waits for the evaluations under way, which a lost lock has already cut.
func (s *session) drain() {
	idle := make(chan struct{})
	go func() {
		s.wg.Wait()
		close(idle)
	}()
	select {
	case <-idle:
	case <-time.After(s.e.cfg.Drain):
		s.abandon()
		<-idle
	}
	if s.jobs.Err() == nil {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		s.pass(ctx)
	}
}

// engineContext is ctx with the engine's identity for the reads of one cluster.
func engineContext(ctx context.Context, clusterID string) context.Context {
	return auth.WithAlertEngine(cluster.WithID(ctx, cluster.ID(clusterID)), clusterID)
}
