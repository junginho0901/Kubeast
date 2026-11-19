package handler

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// Every event stream of the package names its type through eventStreamType, which carries the charset.
func TestEveryEventStreamNamesItsCharset(t *testing.T) {
	typed := regexp.MustCompile(`"text/event-stream[^"]*"`)
	files, _ := filepath.Glob("*.go")
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, loc := range typed.FindAllIndex(b, -1) {
			if string(b[loc[0]+1:loc[1]-1]) != eventStreamType || f != "keepalive.go" {
				t.Errorf("%s:%d writes the event stream type itself: %s", f, strings.Count(string(b[:loc[0]]), "\n")+1, b[loc[0]:loc[1]])
			}
		}
	}
	if eventStreamType != "text/event-stream; charset=utf-8" {
		t.Fatalf("eventStreamType = %q", eventStreamType)
	}
}
