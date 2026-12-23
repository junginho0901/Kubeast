package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// What a log read is answered is what its row's outcome says: a busy store or a refused Service or unreadable settings
// change the status the same way for the answer and for the folded outcome.
func TestLogAnswerStatusTable(t *testing.T) {
	for name, c := range map[string]struct {
		status int
		err    error
		want   int
	}{
		"busy":     {http.StatusBadGateway, &logsearch.BusyError{Places: 1, RetryAfter: time.Second}, http.StatusServiceUnavailable},
		"refused":  {http.StatusBadGateway, &logsearch.ServiceError{Status: http.StatusForbidden}, http.StatusForbidden},
		"settings": {http.StatusBadGateway, fmt.Errorf("read: %w", logsearch.ErrNamesUnreadable), http.StatusServiceUnavailable},
		"plain":    {http.StatusBadGateway, errors.New("x"), http.StatusBadGateway},
		"timeout":  {http.StatusGatewayTimeout, logsearch.ErrTimeout, http.StatusGatewayTimeout},
	} {
		if got := logAnswerStatus(c.status, c.err); got != c.want {
			t.Errorf("%s: %d, want %d", name, got, c.want)
		}
	}
}

// A read refused because the cluster's settings could not be read is a 503 on every route family, wrapped or not.
func TestNamesUnreadable_EachFamilyAnswers503(t *testing.T) {
	wrap := func(err error) error { return fmt.Errorf("read: %w", err) }
	for name, got := range map[string]int{
		"logs read":     logReadStatus(wrap(logsearch.ErrNamesUnreadable)),
		"traces read":   traceReadStatus(wrap(traces.ErrNamesUnreadable)),
		"profiles read": profileReadStatus(wrap(profiles.ErrNamesUnreadable)),
	} {
		if got != http.StatusServiceUnavailable {
			t.Errorf("%s: %d", name, got)
		}
	}
	w := httptest.NewRecorder()
	logStoreError(w, http.StatusBadGateway, wrap(logsearch.ErrNamesUnreadable))
	if w.Code != http.StatusServiceUnavailable {
		t.Errorf("log search: %d", w.Code)
	}
}

// A LogQL read refused for unreadable settings is answered 503 and folded under that outcome: the same query failing
// at the store (502) in the same window is a row of its own, not folded into the refusal's.
func TestNamesUnreadable_LogQLOutcomeIsTheAnswer(t *testing.T) {
	f := newLogQLFixture(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	})
	pool := NewQueryPool(f.h, QueryPoolOptions{LogAuditWindow: 5 * time.Minute, LogReadsPerMinute: 1000, DashboardsURL: newDashboardsService(t).url})
	clock := time.Unix(1764800000, 0)
	pool.fold.now = func() time.Time { return clock }
	pool.fold.after = func(time.Duration, func()) {}
	target := logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h&dashboard=d1")
	if w := poolLog(pool.LogQL, target, logqlUser); w.Code != http.StatusBadGateway {
		t.Fatalf("store down: %d %s", w.Code, w.Body)
	}
	f.h.logSearch.NamesUnreadable = func(context.Context, string) bool { return true }
	if w := poolLog(pool.LogQL, target, logqlUser); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("settings unreadable: %d %s", w.Code, w.Body)
	}
	if got := len(f.store.rows); got != 2 {
		t.Fatalf("rows %d, want 2: the refusal is its own outcome", got)
	}
	if row := f.store.rows[1]; row.Result != audit.ResultFailure || !strings.Contains(row.Error, logsearch.ErrNamesUnreadable.Error()) {
		t.Fatalf("the refusal's row: %s %q", row.Result, row.Error)
	}
	if w := poolLog(pool.LogQL, target, logqlUser); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("settings unreadable again: %d", w.Code)
	}
	if got := len(f.store.rows); got != 2 {
		t.Fatalf("rows %d, want 2: the same refusal folds", got)
	}
}
