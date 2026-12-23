package handler

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"sync/atomic"
	"testing"
)

// previous=1 asks the kubelet for the container before its last restart and the audit row says so; without it the
// read is the running container's.
func TestAPodLogReadAsksForThePreviousContainerOnlyWhenToldTo(t *testing.T) {
	var mu sync.Mutex
	var asked []url.Values
	kubelet := func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked = append(asked, r.URL.Query())
		mu.Unlock()
		_, _ = w.Write([]byte("line\n"))
	}
	var version atomic.Int32
	h, store := liveHandler(t, kubelet, &version)
	for _, target := range []string{"/x?container=app&tail_lines=5&previous=1", "/x?container=app&tail_lines=5"} {
		rec := httptest.NewRecorder()
		h.GetPodLogs(rec, withLogFileContext(httptest.NewRequest(http.MethodGet, target, nil), "apps", "resource.pod.read"))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: status %d: %s", target, rec.Code, rec.Body.String())
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(asked) != 2 || asked[0].Get("previous") != "true" || asked[1].Get("previous") != "" {
		t.Fatalf("kubelet reads previous = %v, want true then none", asked)
	}
	rows := logReadRows(t, store)
	if len(rows) != 2 || rows[0]["previous"] != true || rows[1]["previous"] != false {
		t.Fatalf("audit rows after = %v, want previous true then false", rows)
	}
}
