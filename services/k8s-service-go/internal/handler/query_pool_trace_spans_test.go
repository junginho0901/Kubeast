package handler

import (
	"net/http"
	"strings"
	"testing"
)

// ?spans= on a trace by ID: absent is the default, a count of 1 to 2000 is taken, anything else is a 400 and the store is not asked.
func TestAPoolTraceByIDTakesSpansOfOneTo2000AndRefusesTheRest(t *testing.T) {
	f, _ := newJaegerFixture(t, jaegerAnswers)
	pool := NewQueryPool(f.h, QueryPoolOptions{NamespaceScope: true})
	base := "/api/v1/traces/trace?id=4bf92f3577b34da6a3ce929d0e0e4736"
	for _, ok := range []string{"", "&spans=1", "&spans=300", "&spans=2000"} {
		if w := poolTraceRead(pool.TraceByID, base+ok, logqlUser); w.Code != http.StatusOK {
			t.Errorf("%q: %d %s", ok, w.Code, w.Body)
		}
	}
	one := poolTraceRead(pool.TraceByID, base+"&spans=1", logqlUser)
	if !strings.Contains(one.Body.String(), `"truncated":true`) {
		t.Errorf("one span of a trace of several is not told as cut: %s", one.Body)
	}
	for _, bad := range []string{"&spans=0", "&spans=-5", "&spans=2001", "&spans=many", "&spans=1.5", "&spans=%20", "&spans=99999999999999999999"} {
		if w := poolTraceRead(pool.TraceByID, base+bad, logqlUser); w.Code != http.StatusBadRequest {
			t.Errorf("%q: %d %s", bad, w.Code, w.Body)
		}
	}
}
