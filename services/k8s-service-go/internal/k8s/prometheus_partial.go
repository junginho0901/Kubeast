package k8s

import (
	"context"
	"sync/atomic"
)

type promPartialKey struct{}

// WithPartialNote has the reads of names under ctx (labels, label values, metric names) note an answer the store made
// from part of its data (VictoriaMetrics' isPartial); warnings is what to say of it, nil for none.
func WithPartialNote(ctx context.Context) (noted context.Context, warnings func() []string) {
	partial := new(atomic.Bool)
	return context.WithValue(ctx, promPartialKey{}, partial), func() []string {
		if !partial.Load() {
			return nil
		}
		return []string{promPartialWarning}
	}
}

func notePromPartial(ctx context.Context) {
	if partial, ok := ctx.Value(promPartialKey{}).(*atomic.Bool); ok {
		partial.Store(true)
	}
}
