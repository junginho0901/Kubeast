package handler

import (
	"context"
	"testing"
	"time"
)

// Of the reads that wait to grow, the one that holds the most is served first: it is the nearest to its end.
func TestTheGrowingReadThatHoldsTheMostIsServedFirst(t *testing.T) {
	g := newByteGate(100)
	ctx := context.Background()
	reserve := func(person string, n int64) *reservation {
		r, err := g.reserve(ctx, person, n)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	little, much, filler := reserve("a", 10), reserve("b", 40), reserve("c", 50)
	g.mu.Lock()
	g.over = &reservation{g: g, person: "d"}
	g.mu.Unlock()
	served := make(chan string, 2)
	for i, read := range []struct {
		name string
		r    *reservation
		to   int64
	}{{"little", little, 20}, {"much", much, 50}} {
		go func() {
			if err := read.r.grow(ctx, read.to, 5*time.Second); err == nil {
				served <- read.name
			}
		}()
		for waiting := 0; waiting <= i; {
			time.Sleep(time.Millisecond)
			g.mu.Lock()
			waiting = len(g.growing)
			g.mu.Unlock()
		}
	}
	filler.shrink(40) // room for one of the two
	select {
	case name := <-served:
		if name != "much" {
			t.Errorf("served %s first", name)
		}
	case <-time.After(2 * time.Second):
		t.Error("none served")
	}
	much.release()
	<-served
	little.release()
	filler.release()
}
