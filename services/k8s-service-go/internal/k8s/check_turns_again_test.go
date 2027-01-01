package k8s

import (
	"slices"
	"testing"
	"time"
)

// came is a request coming a microsecond after the last one, made to wait.
func came(t *testing.T, s *lineSim, class turnClass, again bool) *turnWaiter {
	t.Helper()
	s.now = s.now.Add(time.Microsecond)
	w := s.ask(class, again)
	if w == nil {
		t.Fatalf("class %d went at once", class)
	}
	return w
}

// fullLine is a line with no token left.
func fullLine() *lineSim {
	s := newLineSim(100, 1)
	s.ask(turnFront, false)
	return s
}

var graphClasses = []turnClass{turnGraphPages, turnGraphLists}

// A check asked again keeps its turn against a large graph's requests that came after it, without waiting passOverLimit.
func TestACheckAskedAgainGoesBeforeALargeGraphsLaterRequests(t *testing.T) {
	for _, class := range graphClasses {
		s := fullLine()
		want := []*turnWaiter{came(t, s, turnFront, true)}
		for range 5 {
			want = append(want, came(t, s, class, false))
		}
		s.run(time.Second)
		if !slices.Equal(s.order, want) {
			t.Errorf("class %d: the check was not first", class)
		}
	}
}

// The graph's requests that came before a check asked again go before it, however many checks follow.
func TestALargeGraphIsNotStarvedByChecksAskedAgain(t *testing.T) {
	for _, class := range graphClasses {
		s := fullLine()
		var graph []*turnWaiter
		for range 200 {
			graph = append(graph, came(t, s, class, false))
		}
		// forty checks a second for three seconds
		for i := range 120 {
			s.run(time.Duration(i) * 25 * time.Millisecond)
			came(t, s, turnFront, true)
		}
		s.run(time.Minute)
		if !slices.Equal(s.order[:len(graph)], graph) {
			t.Fatalf("class %d: a check went before a request of the graph that came first", class)
		}
		// as in one line in the order of arrival
		if last := s.given[graph[len(graph)-1]]; last > 2100*time.Millisecond {
			t.Errorf("class %d: the graph's %d requests took %v", class, len(graph), last)
		}
	}
}

// A screen's first request still passes a check asked again, which goes before the graph's requests that came after it.
func TestAScreensFirstRequestPassesACheckAskedAgainAheadOfAGraph(t *testing.T) {
	for _, class := range graphClasses {
		s := fullLine()
		again := came(t, s, turnFront, true)
		first := came(t, s, turnFront, false)
		graph := came(t, s, class, false)
		s.run(time.Second)
		if want := []*turnWaiter{first, again, graph}; !slices.Equal(s.order, want) {
			t.Errorf("class %d: not the screen's request, the check, the graph's", class)
		}
	}
}

// A screen's first request that came after the graph's goes before both: the graph's is not before the check.
func TestAScreensLaterFirstRequestPassesACheckAskedAgainBehindAGraph(t *testing.T) {
	for _, class := range graphClasses {
		s := fullLine()
		again := came(t, s, turnFront, true)
		graph := came(t, s, class, false)
		first := came(t, s, turnFront, false)
		s.run(time.Second)
		if want := []*turnWaiter{first, again, graph}; !slices.Equal(s.order, want) {
			t.Errorf("class %d: not the screen's request, the check, the graph's", class)
		}
		// with no check waiting the graph's and a screen's go in the order they came
		s = fullLine()
		want := []*turnWaiter{came(t, s, class, false), came(t, s, turnFront, false)}
		s.run(time.Second)
		if !slices.Equal(s.order, want) {
			t.Errorf("class %d: not in the order they came", class)
		}
	}
}

// While first requests keep the line full a check asked again goes after passOverLimit, and then the graph's behind it.
func TestALargeGraphBehindACheckAskedAgainGoesAfterPassOverLimit(t *testing.T) {
	for _, class := range graphClasses {
		s := fullLine()
		again := came(t, s, turnFront, true)
		var graph []*turnWaiter
		for range 20 {
			graph = append(graph, came(t, s, class, false))
		}
		// more first requests a second than the line gives
		for i := range 105 * 60 {
			s.run(time.Duration(i) * time.Second / 105)
			s.now = s.now.Add(time.Microsecond)
			s.ask(turnFront, false)
		}
		if at, ok := s.given[again]; !ok || at < passOverLimit || at > passOverLimit+time.Second {
			t.Errorf("class %d: the check went at %v (%t)", class, at, ok)
		}
		for i, w := range graph {
			if at, ok := s.given[w]; !ok || at < s.given[again] || at > time.Minute {
				t.Fatalf("class %d: request %d of the graph went at %v (%t)", class, i, at, ok)
			}
		}
	}
}

// With the applications' requests filling the line a large graph stands behind: a check asked again goes before it,
// whichever came first.
func TestACheckAskedAgainGoesBeforeAGraphThatStandsBehind(t *testing.T) {
	for _, class := range graphClasses {
		s := fullLine()
		s.appsBusy()
		graph := came(t, s, class, false)
		again := came(t, s, turnFront, true)
		s.run(time.Second)
		if want := []*turnWaiter{again, graph}; !slices.Equal(s.order, want) {
			t.Errorf("class %d: the check was not first", class)
		}
	}
}
