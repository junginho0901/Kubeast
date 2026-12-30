package k8s

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func (k *keptWindows[T]) holds(key string) bool {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.held[key] != nil
}

// K12
func TestAReadPastItsTimeGivesItsRoomToAnother(t *testing.T) {
	for name, c := range map[string]struct {
		places int
		bytes  int64
	}{"places": {2, 1 << 30}, "bytes": {32, 20}} {
		t.Run(name, func(t *testing.T) {
			room := keptSettings(t, c.places, c.bytes, 30*time.Second)
			keptLateAge = 2 * time.Minute
			clock := newKeptClock()
			var k keptWindows[int]
			put := func(key string, size int64) { k.put(key, 1, clock.read(), size) }
			put("older", 10)
			clock.advance(20 * time.Second)
			put("late", 10)
			clock.advance(11 * time.Second) // only "older" is past its time
			put("huge", 1<<31)
			if !k.holds("older") || !k.holds("late") || k.holds("huge") {
				t.Fatal("a read that could never fit dropped another")
			}
			put("new", 10)
			if k.holds("older") || !k.holds("late") || !k.holds("new") {
				t.Errorf("older %v, late %v, new %v: want the one past its time dropped", k.holds("older"), k.holds("late"), k.holds("new"))
			}
			put("refused", 10) // none left past its time
			if k.holds("refused") || !k.holds("late") || !k.holds("new") {
				t.Errorf("a read within its time was dropped")
			}
			var other keptWindows[string]
			clock.advance(time.Minute)
			var wg sync.WaitGroup
			for _, key := range []string{"a", "b", "c", "d", "e", "f"} {
				wg.Add(2)
				go func() { defer wg.Done(); put(key, 10) }()
				go func() { defer wg.Done(); other.put(key, "v", clock.read(), 10) }()
			}
			wg.Wait()
			if n, b := room.places.InUse(), room.bytes.Load(); n > c.places || b > c.bytes {
				t.Errorf("%d places of %d, %d bytes of %d", n, c.places, b, c.bytes)
			}
			clock.advance(10 * time.Minute)
			if n, b := room.places.InUse(), room.bytes.Load(); n != 0 || b != 0 || len(room.held) != 0 {
				t.Errorf("%d places, %d bytes, %d listed at the end", n, b, len(room.held))
			}
		})
	}
}

// K16: the record of a read made again is its own.
func TestAReadMadeAgainKeepsNothingOfTheRequestsRecord(t *testing.T) {
	ctx, calls := WithClusterCalls(context.Background(), cluster.ID("read-of"), func() {})
	plain := apartFrom(ctx)
	own, ok := plain.Value(clusterCallsKey{}).(*ClusterCalls)
	if !ok || own == calls || clusterOf(plain) != "read-of" {
		t.Fatalf("record %v (the request's %v) of cluster %q", own, calls, clusterOf(plain))
	}
	own.waitedOut.Store(true)
	if calls.WaitedOut() {
		t.Error("what the read again waited out is on the request")
	}
}

// Of two reads past their time the one longest past gives its room first.
func TestTheReadLongestPastItsTimeGivesItsRoomFirst(t *testing.T) {
	room := keptSettings(t, 2, 1<<30, 30*time.Second)
	keptLateAge = 2 * time.Minute
	clock := newKeptClock()
	var k keptWindows[int]
	for _, key := range []string{"b", "a"} {
		k.put(key, 1, clock.read(), 1)
		clock.advance(5 * time.Second)
	}
	clock.advance(31 * time.Second)
	k.put("new", 1, clock.read(), 1)
	if k.holds("b") || !k.holds("a") || room.places.InUse() != 2 {
		t.Errorf("b %v, a %v, %d places", k.holds("b"), k.holds("a"), room.places.InUse())
	}
	clock.advance(time.Hour)
}

// With no room for the new read of a key, the one before is gone.
func TestANewReadWithNoRoomEndsTheOldOne(t *testing.T) {
	keptSettings(t, 32, 20, 30*time.Second)
	keptLateAge = 2 * time.Minute
	clock := newKeptClock()
	var k keptWindows[int]
	k.put("k", 1, clock.read(), 10)
	if r := k.put("k", 2, clock.read(), 21); !r.readAt.IsZero() || k.holds("k") {
		t.Errorf("read at %v, held %v", r.readAt, k.holds("k"))
	}
	clock.advance(time.Hour)
}

// K18: a drop that comes after another read took the key leaves that read.
func TestALateDropLeavesTheReadThatTookItsKey(t *testing.T) {
	room := keptSettings(t, 32, 1<<30, 30*time.Second)
	clock := newKeptClock()
	var k keptWindows[int]
	k.put("k", 1, clock.read(), 10)
	old := k.held["k"]
	k.put("k", 2, clock.read(), 10)
	k.drop("k", old)
	if !k.holds("k") || room.places.InUse() != 1 || room.bytes.Load() != 10 {
		t.Errorf("held %v, %d places, %d bytes", k.holds("k"), room.places.InUse(), room.bytes.Load())
	}
	clock.advance(time.Hour)
}
