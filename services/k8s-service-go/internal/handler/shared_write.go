package handler

import (
	"context"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/bigwrite"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// The big bodies this package writes go through internal/bigwrite, whose places the live lists' first rows hold too
// (internal/ws): the names here are its own, for the handlers and their tests.
const (
	bigSharedBody  = bigwrite.Threshold
	bigWritePart   = bigwrite.Part
	bigWritePlaces = bigwrite.Places
	bigWriteTurn   = bigwrite.Turn
	bigWriteWait   = bigwrite.Wait
)

var (
	bigWriteSlots         = bigwrite.Slots
	errLeftPartWay        = bigwrite.ErrLeftPartWay
	writePlaceWaitBuckets = bigwrite.WaitBuckets
)

func placeWait(start, deadline time.Time) float64 { return bigwrite.PlaceWait(start, deadline) }

// BigWritesWithoutPlace is how many big bodies waited bigWriteWait in all for places and wrote the rest without one.
func BigWritesWithoutPlace() int64 { return bigwrite.WithoutPlace() }

// BigWriteWaitCollectors are the write place wait histogram, for the service's registry.
func BigWriteWaitCollectors() []prometheus.Collector { return bigwrite.Collectors() }

// writeShared writes body taking turns with the other big ones; the bytes are the same.
func writeShared(w http.ResponseWriter, r *http.Request, body []byte) {
	abortIfCut(writeInTurns(r.Context(), w, body, bigWriteSlots, bigWriteTurn, bigWriteWait))
}

// abortIfCut ends the connection without the end of the body for a body cut part way: a handler that returned would
// send the chunked end, and a client still reading would take the cut body as whole.
func abortIfCut(err error) {
	if errors.Is(err, errLeftPartWay) {
		panic(http.ErrAbortHandler)
	}
}

// writeInTurns is bigwrite.WriteInTurns.
func writeInTurns(ctx context.Context, w io.Writer, body []byte, places *limits.Slots, turn, wait time.Duration) error {
	return bigwrite.WriteInTurns(ctx, w, body, places, turn, wait)
}
