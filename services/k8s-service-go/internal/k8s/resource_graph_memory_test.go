package k8s

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/alicebob/miniredis/v2/server"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

var encodedGraphOptions = []ResourceGraphOptions{{}, {GroupBy: "app"}, {GroupBy: "node", GroupPods: true}, {GroupBy: "app", GroupPods: true}}

// GetResourceGraphJSON answers the bytes of GetResourceGraph's answer, and a kept one as it was stored.
func TestResourceGraphJSONIsTheAnswerByteForByte(t *testing.T) {
	for _, o := range encodedGraphOptions {
		for _, refused := range [][]string{nil, {"b"}} {
			var asked, other []string
			answer, err := rsServer(t, refused, &other).GetResourceGraph(context.Background(), []string{"a", "b"}, o)
			if err != nil {
				t.Fatal(err)
			}
			want, err := json.Marshal(answer)
			if err != nil {
				t.Fatal(err)
			}
			s := rsServer(t, refused, &asked)
			fresh, err := s.GetResourceGraphJSON(context.Background(), []string{"a", "b"}, o)
			if err != nil {
				t.Fatal(err)
			}
			requests := len(asked)
			kept, err := s.GetResourceGraphJSON(context.Background(), []string{"a", "b"}, o)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(fresh, want) || !bytes.Equal(kept, want) || len(asked) != requests {
				t.Errorf("%+v refused %v: fresh same %v, kept same %v, requests for the kept one %d", o, refused, bytes.Equal(fresh, want), bytes.Equal(kept, want), len(asked)-requests)
			}
			// a reader of the map reads what the encoded path kept
			parts, err := s.GetResourceGraph(context.Background(), []string{"a", "b"}, o)
			if err != nil || parts["nodes"] == nil || len(asked) != requests {
				t.Errorf("%+v: the map path after the encoded one: err %v, requests %d", o, err, len(asked)-requests)
			}
		}
	}
}

// A kept answer goes only to the caller it was made for.
func TestResourceGraphKeptAnswerIsTheCallersOwn(t *testing.T) {
	var asked []string
	s := rsServer(t, nil, &asked)
	one := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "one", Namespaces: map[string][]string{"default": {"a"}}})
	two := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "two", Namespaces: map[string][]string{"default": {"b"}}})
	first, err := s.GetResourceGraphJSON(one, nil, ResourceGraphOptions{})
	if err != nil {
		t.Fatal(err)
	}
	requests := len(asked)
	second, err := s.GetResourceGraphJSON(two, nil, ResourceGraphOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if len(asked) == requests || bytes.Equal(first, second) || strings.Contains(string(second), "ns/a") {
		t.Fatalf("the second caller was answered with the first's graph: requests %d, same %v", len(asked)-requests, bytes.Equal(first, second))
	}
	// the same namespace asked by name is still each caller's own
	requests = len(asked)
	if _, err := s.GetResourceGraphJSON(two, []string{"a"}, ResourceGraphOptions{}); err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(asked[requests:], func(r string) bool { return strings.Contains(r, "/namespaces/a/") }) {
		t.Fatal("answered from another caller's entry")
	}
}

// A kept answer is not decoded and encoded again: reading it takes a fraction of its size.
func TestResourceGraphKeptAnswerIsNotDecoded(t *testing.T) {
	var asked []string
	s := rsServer(t, nil, &asked)
	body, err := s.GetResourceGraphJSON(context.Background(), []string{"a", "b"}, ResourceGraphOptions{})
	if err != nil {
		t.Fatal(err)
	}
	const reads = 50
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	for range reads {
		if _, err := s.GetResourceGraphJSON(context.Background(), []string{"a", "b"}, ResourceGraphOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	runtime.ReadMemStats(&after)
	each := (after.TotalAlloc - before.TotalAlloc) / reads
	t.Logf("answer %d bytes, a kept read allocates %d", len(body), each)
	if each > uint64(len(body))/2 {
		t.Errorf("a kept read allocates %d bytes for an answer of %d", each, len(body))
	}
}

func TestResourceGraphJSONKeepsItsPlaceUntilTheAnswerIsCached(t *testing.T) {
	mr := miniredis.RunT(t)
	var stored, held atomic.Int64
	mr.Server().SetPreHook(func(_ *server.Peer, cmd string, args ...string) bool {
		if strings.EqualFold(cmd, "SET") && len(args) > 0 && strings.Contains(args[0], "resource-graph") {
			held.Store(int64(graphReadShare.all.InUse()))
			stored.Add(1)
		}
		return false
	})
	p := newPlaceServer(t, "")
	p.s.cache = redisCache(t, mr)
	if _, err := p.s.GetResourceGraphJSON(context.Background(), []string{"big-a"}, ResourceGraphOptions{}); err != nil {
		t.Fatal(err)
	}
	if stored.Load() != 1 || held.Load() != 1 {
		t.Fatalf("answers stored %d, graph places held while storing %d; want 1 and 1", stored.Load(), held.Load())
	}
	noPlaceTaken(t)
}

// memoryAt makes the graph places read held of a limit of 100 until the test ends.
func memoryAt(t *testing.T, held uint64) *atomic.Uint64 {
	t.Helper()
	var now atomic.Uint64
	now.Store(held)
	GraphMemoryFrom(func() (uint64, uint64) { return now.Load(), 100 })
	t.Cleanup(func() { GraphMemoryFrom(nil) })
	return &now
}

func takeGraphPlace(p *graphPlace) <-chan error {
	done := make(chan error, 1)
	go func() { done <- p.take(context.Background()) }()
	return done
}

func TestResourceGraphSecondPlaceWhereMemoryAllows(t *testing.T) {
	memoryAt(t, 45)
	var a, b graphPlace
	for _, p := range []*graphPlace{&a, &b} {
		if err := graphEnded(t, takeGraphPlace(p)); err != nil {
			t.Fatal(err)
		}
	}
	a.done()
	b.done()
	noPlaceTaken(t)
}

func TestResourceGraphSecondPlaceWaitsWhileMemoryIsShort(t *testing.T) {
	for _, eased := range []string{"the first ends", "the memory eases"} {
		t.Run(eased, func(t *testing.T) {
			held := memoryAt(t, 46)
			var a, b graphPlace
			defer a.done()
			defer b.done()
			// the first starts however short the memory is
			if err := graphEnded(t, takeGraphPlace(&a)); err != nil {
				t.Fatal(err)
			}
			waiting := takeGraphPlace(&b)
			select {
			case err := <-waiting:
				t.Fatalf("the second did not wait: %v", err)
			case <-time.After(3 * graphMemoryRecheck / 2):
			}
			if eased == "the first ends" {
				a.done()
			} else {
				held.Store(45)
			}
			if err := graphEnded(t, waiting); err != nil {
				t.Fatal(err)
			}
		})
		noPlaceTaken(t)
	}
}

func TestResourceGraphLeftWhileWaitingForMemory(t *testing.T) {
	memoryAt(t, 46)
	var a, b graphPlace
	if err := a.take(context.Background()); err != nil {
		t.Fatal(err)
	}
	gone, leave := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer leave()
	if err := b.take(gone); err == nil {
		t.Fatal("a place with the memory short")
	}
	if n := graphReadShare.all.InUse(); n != 1 {
		t.Fatal(fmt.Sprint("places taken after the one who left: ", n))
	}
	a.done()
	noPlaceTaken(t)
	if graphPast.running != 0 {
		t.Fatalf("graphs counted as running: %d", graphPast.running)
	}
}

// A large graph reads beside the other and builds alone; one that leaves while it waits for the turn gives its place back.
func TestResourceGraphBuildsOneAtATime(t *testing.T) {
	give, ok := graphBuild.TryTake()
	if !ok {
		t.Fatal("the turn was left taken")
	}
	given := false
	defer func() {
		if !given {
			give()
		}
	}()
	a, b := newPlaceServer(t, ""), newPlaceServer(t, "")
	gone, leave := context.WithCancel(context.Background())
	defer leave()
	first, second := a.graph(context.Background(), "big-a"), b.graph(gone, "big-a")
	// the second page of pods and the other kinds are read while the turn is another's
	graphReaches(t, "both graphs' places", func() bool { return graphReadShare.all.InUse() == 2 })
	select {
	case err := <-first:
		t.Fatalf("built out of turn: %v", err)
	case err := <-second:
		t.Fatalf("built out of turn: %v", err)
	case <-time.After(500 * time.Millisecond):
	}
	leave()
	if err := graphEnded(t, second); err == nil {
		t.Fatal("answered without its turn")
	}
	if n := graphReadShare.all.InUse(); n != 1 {
		t.Fatal("places taken after the one who left: ", n)
	}
	give()
	given = true
	if err := graphEnded(t, first); err != nil {
		t.Fatal(err)
	}
	noPlaceTaken(t)
	if graphBuild.InUse() != 0 {
		t.Fatal("the turn was not given back")
	}
}

func TestResourceGraphTurnIsGivenBackOnAPanic(t *testing.T) {
	func() {
		defer func() { _ = recover() }()
		var p graphPlace
		defer p.done()
		if err := p.take(context.Background()); err != nil {
			t.Error(err)
		}
		if err := p.build(context.Background()); err != nil {
			t.Error(err)
		}
		panic("in the build")
	}()
	noPlaceTaken(t)
	if graphBuild.InUse() != 0 || graphPast.running != 0 {
		t.Fatalf("turn %d, running %d", graphBuild.InUse(), graphPast.running)
	}
}
