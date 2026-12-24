package handler

import (
	"strconv"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// A run that stands for n reads opens its window with the first and counts the other n-1 in it, which the summary row
// or the next row says: for a window that is not open yet (the n > 1 branch of a new window).
func TestARunOfSeveralReadsOpensAWindowHoldingTheOthers(t *testing.T) {
	var row audit.Record
	at := time.Unix(0, 0)
	clock := at
	fold := newLogReadFold(time.Minute, nil)
	fold.now = func() time.Time { return clock }
	fold.after = func(time.Duration, func()) {}
	if ok, prior := fold.takeN("k", row, at, at, 7); !ok || prior.n != 0 {
		t.Fatalf("the run: write %v, prior %d, want a row and no prior", ok, prior.n)
	}
	if got := fold.open["k"].folded; got != 6 {
		t.Fatalf("the window holds %d folded reads, want 6", got)
	}
	clock = clock.Add(90 * time.Second)
	if ok, prior := fold.take("k", row, at, at); !ok || prior.n != 6 {
		t.Fatalf("the next window: write %v, prior %d, want a row saying 6", ok, prior.n)
	}
}

// With the table full a run of n reads writes its row and the row says the other n-1, as a window would have.
func TestARunOfSeveralReadsPastTheFoldsRoomSaysTheOthersInItsRow(t *testing.T) {
	var row audit.Record
	at := time.Unix(0, 0)
	fold := newLogReadFold(time.Minute, nil)
	fold.now = func() time.Time { return at }
	for i := 0; i < logReadFoldMax; i++ {
		fold.take("k"+strconv.Itoa(i), row, at, at)
	}
	if ok, prior := fold.takeN("new", row, at, at, 7); !ok || prior.n != 6 {
		t.Fatalf("a run of 7 past the room: write %v, prior %d, want a row saying 6", ok, prior.n)
	}
	if ok, prior := fold.takeN("new", row, at, at, 1); !ok || prior.n != 0 {
		t.Fatalf("a single read past the room: write %v, prior %d, want a row and none", ok, prior.n)
	}
}
