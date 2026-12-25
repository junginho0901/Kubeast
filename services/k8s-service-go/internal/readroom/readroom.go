// Package readroom is how a read of a store tells the server how much of its answer it has taken in, so that the
// server can hold reads to the memory it has.
package readroom

import (
	"context"
	"errors"
	"io"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// ErrBusy is a read refused because no room for its answer came in time.
var ErrBusy = errors.New("this server is busy with other large reads: try again shortly, or narrow the query, take a shorter range or a longer step")

// Room holds the memory of one caller's read. Bytes says n more bytes of a store's answer are in, and waits for room.
type Room interface {
	Bytes(ctx context.Context, n int) error
}

type key struct{}

// With has the store reads of ctx tell room what they take in.
func With(ctx context.Context, room Room) context.Context {
	return context.WithValue(ctx, key{}, room)
}

// Body is a store's answer body that tells the room of ctx what is read of it; r itself where ctx holds none.
func Body(ctx context.Context, r io.Reader) io.Reader {
	room, _ := ctx.Value(key{}).(Room)
	if room == nil {
		return r
	}
	return &body{ctx: ctx, r: r, room: room}
}

type body struct {
	ctx  context.Context
	r    io.Reader
	room Room
}

func (b *body) Read(p []byte) (int, error) {
	n, err := b.r.Read(p)
	if n > 0 {
		if full := b.room.Bytes(b.ctx, n); full != nil {
			return n, b.ended(full)
		}
	}
	return n, b.ended(err)
}

// ended tells a room that can be late of a read that ran out of time: whose fault that was is the room's to say.
func (b *body) ended(err error) error {
	if room, ok := b.room.(interface{ Late() bool }); ok && response.TimedOut(err) {
		room.Late()
	}
	return err
}
