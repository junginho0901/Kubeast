package handler

import (
	"bufio"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// Follow starts with as many lines as asked for, however long they are.
func TestLogFileStreamStartsWithTheAskedLinesWhenTheyAreLong(t *testing.T) {
	line := strings.Repeat("x", 3000)
	file := &fakeFile{inode: "11", data: strings.Repeat(line+"\n", 100)}
	h, _, _ := logFileHandler(t, true, file.run)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.LogFileStream(w, withLogFileContext(r, "apps", "resource.pod.logfile"))
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/x?container=app&path=/var/log/app/app.log&lines=50", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	sc := bufio.NewScanner(resp.Body)
	got := 0
	for sc.Scan() {
		if strings.HasPrefix(sc.Text(), "data: ") {
			got++
		}
		// the mark follows the first read's lines
		if strings.HasPrefix(sc.Text(), "id: ") {
			break
		}
	}
	if got != 50 {
		t.Errorf("%d lines first, want 50", got)
	}
}
