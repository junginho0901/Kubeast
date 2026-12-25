package handler

import (
	"context"
	"encoding/binary"
	"io"
	"sync"
	"time"

	"k8s.io/client-go/tools/remotecommand"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/recording"
)

// shellSizes is the channel of the terminal's size. The server sends an empty frame of it once the stream takes sizes;
// a screen that got one may send a binary frame of five bytes: shellSizes, columns, rows (each two bytes, big endian).
// Keys come as text frames. A screen that was never told sends none, so a server that knows nothing of sizes is never
// typed one.
const shellSizes byte = 4

const (
	maxShellColumns = 1000
	maxShellRows    = 500
)

// shellSizeEvery is the least time between two sizes passed to the API server, however many the browser sends.
var shellSizeEvery = 100 * time.Millisecond

// shellSize reads a size frame. ok is false for any other frame, which is input.
func shellSize(f shellFrame) (size remotecommand.TerminalSize, ok bool) {
	if !f.binary || len(f.data) != 5 || f.data[0] != shellSizes {
		return size, false
	}
	size.Width = min(binary.BigEndian.Uint16(f.data[1:3]), maxShellColumns)
	size.Height = min(binary.BigEndian.Uint16(f.data[3:5]), maxShellRows)
	return size, true
}

// sizeQueue is the stream's remotecommand.TerminalSizeQueue: the newest size the browser sent, one at a time.
type sizeQueue struct {
	ctx    context.Context // done with the stream
	newest chan remotecommand.TerminalSize
	// told says to the screen that sizes are taken: client-go first asks for one as the stream opens.
	told func()
	once sync.Once
	rec  *recording.Session
	// read and written by Next alone
	last remotecommand.TerminalSize
	at   time.Time
}

func newSizeQueue(ctx context.Context, out io.Writer, rec *recording.Session) *sizeQueue {
	return &sizeQueue{ctx: ctx, newest: make(chan remotecommand.TerminalSize, 1), rec: rec,
		told: func() { _, _ = out.Write(nil) }}
}

// put keeps size for Next, in the place of one not yet taken. It never waits. A side of zero is no size.
func (q *sizeQueue) put(size remotecommand.TerminalSize) {
	if size.Width == 0 || size.Height == 0 {
		return
	}
	for {
		select {
		case q.newest <- size:
			return
		default:
		}
		select {
		case <-q.newest:
		default:
		}
	}
}

// Next waits for a size other than the last one given; nil once the stream is over.
func (q *sizeQueue) Next() *remotecommand.TerminalSize {
	q.once.Do(q.told)
	for {
		if wait := time.Until(q.at.Add(shellSizeEvery)); wait > 0 {
			select {
			case <-q.ctx.Done():
				return nil
			case <-time.After(wait):
			}
		}
		select {
		case <-q.ctx.Done():
			return nil
		case size := <-q.newest:
			if size == q.last {
				continue
			}
			q.last, q.at = size, time.Now()
			q.rec.Resize(int(size.Width), int(size.Height))
			return &size
		}
	}
}
