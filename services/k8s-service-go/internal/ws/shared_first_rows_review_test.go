package ws

import (
	"net/http"
	"testing"
)

// In compare mode a grant change that happens between the access and the person's own read makes the two reads differ
// for a reason that is not a fault: the check counts it skipped, not differ, whatever the person's read answered.
func TestCompareModeCountsAGrantChangeBetweenTheReadsAsSkipped(t *testing.T) {
	check := firstRowsOn
	check.FirstRowsCheck = true
	for _, status := range []int{http.StatusForbidden, http.StatusInternalServerError} {
		r, rows := newRowsRig(t, check, true)
		rows.set(func(f *fakeRows) {
			f.personStatus, f.again = status, ""
			f.during = func() { f.gen.Add(1) } // the person's roles changed while the person's own read went out
		})
		h := rowsHub(r)
		ch := make(chan *ResponseMessage, 4)
		rowsJoin(t, r, h, rowsPerson, ch)
		<-ch // RESYNC
		if f := <-ch; f.Type != frameRowsNone {
			t.Fatalf("status %d: frame %+v", status, f)
		}
		c := firstRowsCounts(t, r.m)
		if c["check skipped"] != 1 || c["check differ"] != 0 {
			t.Errorf("status %d: counts %v, want one skipped and no differ", status, c)
		}
	}
}
