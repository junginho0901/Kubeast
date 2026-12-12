package ws

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
)

// panickingRows is a fakeRows whose call named in (access, read, or person: compare mode's read as the person) panics
// while panics is set, as a fault in a reader would. A read that panics has read the body first.
type panickingRows struct {
	*fakeRows
	in     string
	panics atomic.Bool
}

func (p *panickingRows) Access(ctx context.Context, group, kind, namespace string) (string, uint64) {
	if p.in == "access" && p.panics.Load() {
		panic("the access check panics")
	}
	return p.fakeRows.Access(ctx, group, kind, namespace)
}

func (p *panickingRows) Read(ctx context.Context, group, kind, namespace string) (FirstRowsBody, string) {
	body, why := p.fakeRows.Read(ctx, group, kind, namespace)
	if p.in == "read" && p.panics.Load() {
		panic("the read panics")
	}
	return body, why
}

func (p *panickingRows) ReadAsPerson(ctx context.Context, group, kind, namespace string) (FirstRowsBody, string) {
	body, why := p.fakeRows.ReadAsPerson(ctx, group, kind, namespace)
	if p.in == "person" && p.panics.Load() {
		panic("the read as the person panics")
	}
	return body, why
}

// A cycle whose reader panics, in the access check, in the read, or in compare mode's read as the person after the one
// read answered, ends in the decision: ROWS_NONE{n, failed} and no rows, a log line that holds none of them, and the
// socket goes on — the list's next event is its DATA, and the next cycle sends its rows.
func TestAFirstRowsCycleThatPanicsSaysFailedAndTheSocketGoesOn(t *testing.T) {
	check := firstRowsOn
	check.FirstRowsCheck = true
	cases := []struct {
		in                 string
		limits             sharedwatch.Limits
		reads, personReads int32
	}{
		{"access", firstRowsOn, 0, 0},
		{"read", firstRowsOn, 1, 0},
		{"person", check, 1, 1},
	}
	for _, c := range cases {
		t.Run(c.in, func(t *testing.T) {
			logs := capturedLog(t)
			r, rows := newRowsRig(t, c.limits, true)
			reader := &panickingRows{fakeRows: rows, in: c.in}
			reader.panics.Store(true)
			r.m.Shared.Rows = reader
			conn := rowsList(t, r.m, "deployments", "team-a", "watch=1", true)
			if f, raw := nextRaw(t, conn); f.Type != "RESYNC" || f.N != 1 || !f.Data.Rows {
				t.Fatalf("first frame %s", raw)
			}
			if _, raw := nextRaw(t, conn); raw != head("ROWS_NONE", "deployments", "team-a", "watch=1")+`,"n":1,"data":{"reason":"failed"}}` {
				t.Fatalf("second frame %.200s", raw)
			}
			if n, p := rows.reads.Load(), rows.personReads.Load(); n != c.reads || p != c.personReads {
				t.Fatalf("%d reads and %d as the person, want %d and %d", n, p, c.reads, c.personReads)
			}
			if counts := firstRowsCounts(t, r.m); counts["none failed"] != 1 || counts["sent "] != 0 {
				t.Fatalf("counts %v, want one none failed", counts)
			}
			logged := logs.String()
			if !strings.Contains(logged, "first rows panicked") {
				t.Fatalf("log %.400s", logged)
			}
			for _, row := range []string{`"web"`, `\"web\"`, `"api"`, `\"api\"`} {
				if strings.Contains(logged, row) {
					t.Fatalf("the log holds a row's %s", row)
				}
			}

			r.api.sendIn("deployments", "team-a", nsEvent("ADDED", "deployments", "team-a", "late", "501"))
			if f, raw := nextRaw(t, conn); f.Type != "DATA" || strings.Contains(raw, `"n":`) {
				t.Fatalf("after the panic: %.200s", raw)
			}

			reader.panics.Store(false)
			h := r.hubIn(t, "deployments", "team-a")
			h.mu.Lock()
			for s := range h.subs {
				s.owed, s.owedWhy = true, resyncAnswerGap
				h.resync(s)
			}
			h.mu.Unlock()
			if f, raw := nextRaw(t, conn); f.Type != "RESYNC" || f.N != 2 || !f.Data.Rows {
				t.Fatalf("next cycle %s", raw)
			}
			if _, raw := nextRaw(t, conn); raw != head("ROWS", "deployments", "team-a", "watch=1")+`,"n":2,"data":`+fakeRowsBody+`}` {
				t.Fatalf("next cycle's rows %.200s", raw)
			}
			if f, raw := nextRaw(t, conn); f.Type != frameRowsEnd || f.N != 2 || f.Data.Count != 2 {
				t.Fatalf("next cycle's end %s", raw)
			}
			noFrameFor(t, conn, 100*time.Millisecond)
			if counts := firstRowsCounts(t, r.m); counts["sent "] != 1 || counts["none failed"] != 1 {
				t.Fatalf("counts %v", counts)
			}
		})
	}
}
