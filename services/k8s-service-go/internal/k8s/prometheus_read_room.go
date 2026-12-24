package k8s

import (
	"context"
	"strings"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/readroom"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// ErrReadRoom is a read refused because no room for its answer came in time.
var ErrReadRoom = readroom.ErrBusy

// ReadRoom is the memory a caller holds for the answer of a read, in samples (a series counted as one besides its
// samples). Admit is asked before the store is, past the permission check and the kept answers; Grow as the answer
// arrives; both wait for room. Hold is asked with what the whole answer came to before it is turned into the reply,
// the kept answers and another caller's read included: it waits for room where the caller holds none for it. Pin keeps
// the room through a read that may go on after its caller has left, until unpin.
type ReadRoom interface {
	Admit(ctx context.Context) error
	Grow(ctx context.Context, samples int) error
	Hold(ctx context.Context, samples, histogram int) error
	Pin() (unpin func())
	// During is Pin for a read whose answer the caller does not go on holding: done also gives back the room the read
	// took, so that the caller holds none of it while it waits for another read.
	During() (done func())
	// Late says a read that ran out of time had waited for room, and counts it as refused for being busy.
	Late() bool
}

// lateForRoom is err, or ErrReadRoom where the read ran out of time after waiting for room: the store's time goes on
// while the answer waits, and asking again is what helps. A read that did not wait is the store being slow.
func lateForRoom(ctx context.Context, err error) error {
	room := ReadRoomOf(ctx)
	if room == nil || err == nil || !ranOutOfTime(err) || !room.Late() {
		return err
	}
	return ErrReadRoom
}

// ranOutOfTime says err is a call of ours whose time ran out, not a store's own answer naming a timeout.
func ranOutOfTime(err error) bool {
	text := err.Error()
	return response.TimedOut(err) || !strings.Contains(text, "(status ") &&
		(strings.Contains(text, "Client.Timeout") || strings.Contains(text, "context deadline exceeded"))
}

type readRoomKey struct{}

// WithReadRoom has the cut reads of ctx tell room how large their answers are.
func WithReadRoom(ctx context.Context, room ReadRoom) context.Context {
	return context.WithValue(ctx, readRoomKey{}, room)
}

// ReadRoomOf is the room of ctx, nil where the caller holds none.
func ReadRoomOf(ctx context.Context) ReadRoom {
	room, _ := ctx.Value(readRoomKey{}).(ReadRoom)
	return room
}

// seriesSamples is what series counts for in a ReadRoom; histogram is how many of them are native histogram samples
// and buckets, which take more of the heap than a float sample.
func seriesSamples(series []PrometheusInstantSeries) (samples, histogram int) {
	samples = len(series)
	for i := range series {
		held := heldSamples(&series[i])
		samples += held
		histogram += held - len(series[i].Points)
	}
	return samples, histogram
}
