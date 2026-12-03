// Package bigwrite writes a big body several callers are given, part by part and taking turns with the other big ones:
// the answers internal/handler writes to those who share them, and the first rows internal/ws sends on a live list's
// socket. Both hold the same places, so the bodies under way at once, each kept by its socket's kernel outside the Go
// memory limit, are bounded together.
package bigwrite

import (
	"context"
	"errors"
	"fmt"
	"io"
	"sync/atomic"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// A big body several callers are given (the node list and node box answers, shared or not, the Pods page's and the node
// map's, a shared read's answer to those who waited, and a live list's first rows), longer than one socket's kernel
// queue holds under the server's send buffer cap (cmd/server connSendBufferBytes, doubled), is written Part at a time
// holding one of Places. The node list is built again each second while its callers wait for it, and they then wrote
// it all at once: 73 copies of 0.9 MiB in 30 ms, each kept by its socket's kernel outside the Go memory limit.
const (
	Threshold = 256 << 10
	Part      = 64 << 10
	Places    = 16
	Turn      = 100 * time.Millisecond
	Wait      = time.Second
)

var (
	// Slots are the server's places for writing a big body.
	Slots        = limits.NewSlots("big shared answer write", Places)
	withoutPlace atomic.Int64
)

// ErrLeftPartWay is WriteInTurns' answer for a caller that left while it waited for a place after part of the body had
// gone out.
var ErrLeftPartWay = errors.New("caller left part way through a shared body")

// WaitBuckets are internal/k8s clientWaitBuckets, so the two wait histograms share their le.
var WaitBuckets = []float64{0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60}

// waited times each take of a write place in WriteInTurns, a take that stopped waiting too, under places="big_write".
// A take waits at most until its body's deadline (PlaceWait), so no observation passes Wait.
var waited = prometheus.NewHistogram(prometheus.HistogramOpts{
	Name:        "kubeast_shared_write_place_wait_seconds",
	Help:        "Seconds a node list, node box, Pods page, node map or shared read answer past 256 KiB waited for one of the write places, each time it took one (a few microseconds when one was free), a take that stopped waiting too.",
	ConstLabels: prometheus.Labels{"service": "k8s", "places": "big_write"},
	Buckets:     WaitBuckets,
})

// PlaceWait is the seconds a take of a place begun at start waited, up to deadline and no further: a take that reached
// the deadline stopped there, and its timer firing late is no wait for a place (1 s would read as 1.000x s, past the
// le="1" bucket). A take begun after the deadline waited 0.
func PlaceWait(start, deadline time.Time) float64 {
	w := time.Since(start)
	if most := max(deadline.Sub(start), 0); w > most {
		w = most
	}
	return w.Seconds()
}

// WithoutPlace is how many big bodies waited Wait in all for places and wrote the rest without one.
func WithoutPlace() int64 { return withoutPlace.Load() }

// Collectors are the write place wait histogram, for the service's registry.
func Collectors() []prometheus.Collector { return []prometheus.Collector{waited} }

// Write writes body to w taking turns with the other big bodies of the server; the bytes are the same.
func Write(ctx context.Context, w io.Writer, body []byte) error {
	return WriteInTurns(ctx, w, body, Slots, Turn, Wait)
}

// WriteInTurns keeps its place from part to part while each goes out within turn. A part that took longer, a reader
// slower than the others, gives the place back so the next writer goes first: a slow reader holds a place for one part,
// not its whole body. The waits for places share one deadline, wait from the start: past it the rest is written at
// once without a place, as before the places, so no body stops behind places held by readers that stopped reading. A
// caller that leaves while it waits writes nothing more, and ErrLeftPartWay says part of the body had gone out. Each
// take of a place is observed in waited, whether it got one or not, up to the deadline (PlaceWait). A body of Threshold
// or less is one write, without a place.
func WriteInTurns(ctx context.Context, w io.Writer, body []byte, places *limits.Slots, turn, wait time.Duration) error {
	if len(body) <= Threshold {
		_, err := w.Write(body)
		return err
	}
	deadline := time.Now().Add(wait)
	started := false
	var give func()
	defer func() {
		if give != nil {
			give()
		}
	}()
	for len(body) > 0 {
		if give == nil {
			waitCtx, cancel := context.WithDeadline(ctx, deadline)
			start := time.Now()
			var err error
			give, err = places.Take(waitCtx)
			waited.Observe(PlaceWait(start, deadline))
			cancel()
			if err != nil {
				if ctx.Err() != nil {
					if started {
						return fmt.Errorf("%w: %w", ErrLeftPartWay, ctx.Err())
					}
					return ctx.Err()
				}
				withoutPlace.Add(1)
				_, err = w.Write(body)
				return err
			}
		}
		n := min(len(body), Part)
		began := time.Now()
		if _, err := w.Write(body[:n]); err != nil {
			return err
		}
		started = true
		body = body[n:]
		if time.Since(began) > turn {
			give()
			give = nil
		}
	}
	return nil
}
