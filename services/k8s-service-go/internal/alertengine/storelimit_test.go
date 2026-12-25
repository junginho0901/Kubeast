package alertengine

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/pkg/pglock"
	"github.com/junginho0901/kubeast/services/pkg/turnlock"
)

func newTestLock(pool *pgxpool.Pool) Lock { return pglock.New(pool, turnlock.AlertEngine) }

func TestSlowAnswer(t *testing.T) {
	ranOut := fmt.Errorf("%w: %w", context.DeadlineExceeded, errors.New("cut"))
	for _, c := range []struct {
		took time.Duration
		err  error
		slow bool
	}{{4900 * time.Millisecond, nil, false}, {5100 * time.Millisecond, nil, true}, {time.Second, ranOut, true}, {time.Second, errors.New("refused"), false}} {
		if got := slowAnswer(c.took, c.err); got != c.slow {
			t.Errorf("%s, %v: %v", c.took, c.err, got)
		}
	}
}

func TestStoreLimit(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		l := newStoreLimit(2)
		var mu sync.Mutex
		running, most, order := map[string]int{}, map[string]int{}, []string{}
		release := make(chan struct{})
		job := func(name string) func() {
			return func() {
				mu.Lock()
				running[name]++
				running["all"]++
				most[name], most["all"] = max(most[name], running[name]), max(most["all"], running["all"])
				order = append(order, name)
				mu.Unlock()
				<-release
				mu.Lock()
				running[name]--
				running["all"]--
				mu.Unlock()
			}
		}
		// one cluster alone takes both places
		l.Submit("s", "a", job("a"))
		l.Submit("s", "a", job("a"))
		synctest.Wait()
		if running["a"] != 2 {
			t.Fatalf("one cluster alone runs %d", running["a"])
		}
		release <- struct{}{}
		release <- struct{}{}
		synctest.Wait()

		// with another cluster on the store, one leaves it a place
		clear(most)
		l.Submit("s", "b", job("b"))
		for range 4 {
			l.Submit("s", "a", job("a"))
		}
		l.Submit("s", "b", job("b"))
		// a store of another address is not held by this one
		l.Submit("t", "a", job("other"))
		synctest.Wait()
		if running["a"] != 1 || running["b"] != 1 || running["other"] != 1 {
			t.Fatalf("running %v", running)
		}
		close(release)
		synctest.Wait()
		if most["a"] != 1 || most["b"] != 1 || len(order) != 9 {
			t.Fatalf("at most %v at once, %d ran", most, len(order))
		}
	})
}

// Over every store together at most queriesAtOnce run, and a store that waits gets a place in its turn however much
// the others still have waiting.
func TestStoreLimitOverAllStores(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		l := newStoreLimit(2)
		var mu sync.Mutex
		running, started := 0, []string{}
		release := make(chan struct{})
		job := func(store string) func() {
			return func() {
				mu.Lock()
				running++
				started = append(started, store)
				mu.Unlock()
				<-release
				mu.Lock()
				running--
				mu.Unlock()
			}
		}
		const stores = 20
		for i := range stores {
			for range 5 {
				l.Submit(strconv.Itoa(i), "a", job(strconv.Itoa(i)))
			}
		}
		l.Submit("late", "a", job("late"))
		synctest.Wait()
		if running != queriesAtOnce {
			t.Fatalf("%d run", running)
		}
		// every store that waits has started once before any store starts a third
		for !slices.Contains(started, "late") {
			release <- struct{}{}
			synctest.Wait()
			if running > queriesAtOnce || len(started) > 3*stores {
				t.Fatalf("%d run, %d started, none late", running, len(started))
			}
		}
		seen := map[string]int{}
		for _, s := range started {
			seen[s]++
		}
		if len(seen) != stores+1 {
			t.Fatalf("%d stores have run: %v", len(seen), seen)
		}
		close(release)
		synctest.Wait()
		if len(started) != 5*stores+1 || l.running != 0 {
			t.Fatalf("%d ran, %d left", len(started), l.running)
		}
	})
}

// However many stores are slow, two places are left to the others; a job gives back the place it was counted for,
// whatever its store is said to be by then.
func TestStoreLimitKeepsPlacesFromSlowStores(t *testing.T) {
	for _, stores := range []int{9, 20} {
		synctest.Test(t, func(t *testing.T) {
			l := newStoreLimit(2)
			var mu sync.Mutex
			running := map[string]int{}
			release := map[string]chan struct{}{"slow": make(chan struct{}), "quick": make(chan struct{})}
			job := func(kind string) func() {
				return func() {
					mu.Lock()
					running[kind]++
					mu.Unlock()
					<-release[kind]
					mu.Lock()
					running[kind]--
					mu.Unlock()
				}
			}
			for i := range stores {
				name := strconv.Itoa(i)
				l.Submit(name, "a", func() {})
				synctest.Wait()
				l.Slow(name, true)
			}
			for i := range stores {
				for range 3 {
					l.Submit(strconv.Itoa(i), "a", job("slow"))
				}
			}
			for range 3 {
				l.Submit("quick", "a", job("quick"))
			}
			synctest.Wait()
			if running["slow"] != queriesAtOnce-quickPlaces || running["quick"] != quickPlaces {
				t.Fatalf("%d stores: running %v", stores, running)
			}
			// a place a slow store gives back goes to a slow store again
			release["slow"] <- struct{}{}
			synctest.Wait()
			if running["slow"] != queriesAtOnce-quickPlaces || running["quick"] != quickPlaces {
				t.Fatalf("%d stores, after one ended: running %v", stores, running)
			}
			// said to be quick while their jobs run: what was counted is still given back
			for i := range stores {
				l.Slow(strconv.Itoa(i), false)
			}
			close(release["slow"])
			close(release["quick"])
			synctest.Wait()
			if l.slow != 0 || l.running != 0 {
				t.Fatalf("%d stores: %d slow and %d running left", stores, l.slow, l.running)
			}
		})
	}
}

func TestBreakers(t *testing.T) {
	b, now := newBreakers(), time.Unix(0, 0)
	for i := 1; i < breakerFails; i++ {
		if b.Failed("k") {
			t.Fatalf("check after %d failures", i)
		}
	}
	if !b.Failed("k") || b.Before("k", now) != gateClosed {
		t.Fatal("the fifth failure asks the check, and nothing is held until it answers")
	}
	b.Probed("k", false, now)
	if b.Before("k", now.Add(breakerOpen-time.Second)) != gateOpen {
		t.Fatal("not held")
	}
	if b.Before("k", now.Add(breakerOpen)) != gateProbe || b.Before("k", now.Add(breakerOpen)) != gateOpen {
		t.Fatal("one caller checks")
	}
	b.Probed("k", true, now.Add(breakerOpen))
	if b.Before("k", now.Add(breakerOpen)) != gateClosed || b.Open("other") {
		t.Fatal("not closed")
	}
}

// Every query of a rule goes through the store's limit and breaker: the scheduler's evaluation alone calls EngineQuery.
func TestOnlyTheEvaluationQueriesAStore(t *testing.T) {
	var found []string
	err := filepath.WalkDir("..", func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") || strings.HasPrefix(path, "../k8s/") {
			return err
		}
		src, err := os.ReadFile(path)
		if strings.Contains(string(src), ".EngineQuery(") {
			found = append(found, path)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(found, []string{"../alertengine/eval_metric.go"}) {
		t.Fatalf("EngineQuery is called from %v", found)
	}
}
