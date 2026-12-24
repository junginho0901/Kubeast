package cluster

import (
	"context"
	"errors"
	"testing"
)

// Once the time for all of them is up, no further cluster is tried.
func TestReconcileEachStopsWhenItsTimeIsUp(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	seen := 0
	_, err := reconcileEach(ctx, []ID{"a", "b", "c"}, func(context.Context, ID) (bool, error) {
		seen++
		cancel()
		return false, nil
	})
	if seen != 1 || !errors.Is(err, context.Canceled) {
		t.Fatalf("tried %d, err %v", seen, err)
	}
}

func TestReconcileEachGoesOnPastAFailure(t *testing.T) {
	held := errors.New("lock timeout")
	var seen []ID
	n, err := reconcileEach(context.Background(), []ID{"a", "b", "c", "d"}, func(_ context.Context, id ID) (bool, error) {
		seen = append(seen, id)
		switch id {
		case "a":
			return false, held
		case "b":
			return false, ErrNotFound
		}
		return true, nil
	})
	if len(seen) != 4 || n != 2 || !errors.Is(err, held) || errors.Is(err, ErrNotFound) {
		t.Fatalf("seen %v, changed %d, err %v", seen, n, err)
	}
}
