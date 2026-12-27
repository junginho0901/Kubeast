package k8s

import (
	"context"
	"sync/atomic"
)

type listMarkKey struct{}

// WithListMark returns a context that remembers whether a store-cluster list made with it could not be read, and the
// question. Such a list is answered short or empty, which reads the same as "no cluster has one".
func WithListMark(ctx context.Context) (context.Context, func() bool) {
	mark := new(atomic.Bool)
	return context.WithValue(ctx, listMarkKey{}, mark), mark.Load
}

// MarkListFailed records on ctx that a store-cluster list was not read; a context without a mark is left alone.
func MarkListFailed(ctx context.Context) {
	if mark, ok := ctx.Value(listMarkKey{}).(*atomic.Bool); ok {
		mark.Store(true)
	}
}
