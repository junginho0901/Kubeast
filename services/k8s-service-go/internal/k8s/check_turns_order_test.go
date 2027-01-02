package k8s

import (
	"testing"
	"time"
)

// A check asked again that waited the bound and came before every waiting first request goes before a check at the head.
func TestACheckAskedAgainAheadOfLaterFirstRequestsGoesBeforeTheHead(t *testing.T) {
	withPassOverLimit(t, time.Second)
	s := newLineSim(100, 1)
	s.ask(turnFront, false)
	again := s.ask(turnFront, true)
	s.now = s.now.Add(time.Millisecond)
	s.ask(turnFront, false)
	s.now = s.now.Add(2 * time.Second)
	s.l.bucket.AllowN(s.now, 1) // the line is busy when it comes
	s.askHead(turnFront, false)
	s.run(time.Minute)
	if s.order[0] != again {
		t.Errorf("the check asked again did not have the first token")
	}
}

// Four checks at the head cost the others four tokens, not the seconds of the checks asked again that waited the bound
// behind first requests that came before them.
func TestChecksAtHeadDoNotBringChecksAskedAgainForward(t *testing.T) {
	play := func(heads bool) []time.Duration {
		s := newLineSim(100, 200)
		var ws []*turnWaiter
		for range 2000 {
			ws = append(ws, s.ask(turnFront, false))
		}
		for i := range 60 * 60 {
			at := time.Duration(i) * time.Second / 60
			s.run(at)
			if s.now.Before(s.start.Add(at)) {
				s.now = s.start.Add(at)
			}
			ws = append(ws, s.ask(turnFront, false))
			if i%3 == 0 {
				ws = append(ws, s.ask(turnFront, true))
			}
			if heads && (i == 2*60 || i == 15*60) {
				for range 4 {
					s.askHead(turnFront, false)
				}
			}
		}
		s.run(time.Hour)
		var out []time.Duration
		for _, w := range ws {
			if w == nil {
				out = append(out, 0)
			} else {
				out = append(out, s.given[w]-w.since.Sub(s.start))
			}
		}
		return out
	}
	with, without := play(true), play(false)
	var most time.Duration
	for i := range with {
		most = max(most, with[i]-without[i])
	}
	t.Logf("the head cost one request at most %v", most)
	if most > 150*time.Millisecond {
		t.Errorf("the head cost one request %v, want the heads' own tokens", most)
	}
}
