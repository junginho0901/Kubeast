package logsearch

import (
	"strings"
	"testing"
)

func TestALogStoreAnswerNamesNoAddress(t *testing.T) {
	body := []byte("  too many outstanding requests at loki-read.monitoring.svc:3100, ingester 10.1.2.3:9095 " + strings.Repeat("x", 400))
	got := storeAnswer(body, 300)
	if strings.Contains(got, "10.1.2.3") || strings.Contains(got, "loki-read") || !strings.HasPrefix(got, "too many outstanding requests at <address>") || len(got) > 300 {
		t.Fatalf("%q", got)
	}
	if again := storeAnswer([]byte(got), 300); again != got {
		t.Fatalf("a second pass changed %q to %q", got, again)
	}
	if got := storeAnswer(body, 0); len(got) <= 300 {
		t.Fatalf("no limit still cut the text: %d", len(got))
	}
	// a VictoriaLogs error keeps its status and its words
	err := vlStatus(400, []byte("cannot parse LogsQL at 10.1.2.3:9428: bad filter"))
	var se *StoreError
	if !asStoreError(err, &se) || !se.NotRun || strings.Contains(se.Body, "10.1.2.3") || !strings.Contains(se.Body, "bad filter") {
		t.Fatalf("%v", err)
	}
}

func asStoreError(err error, out **StoreError) bool {
	se, ok := err.(*StoreError)
	*out = se
	return ok
}
