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

// Every Cache-Control the package sets is no-store: the gateway adds its own only to an answer that has none, so a
// stream goes out with this one line (ASVS 5.0 V14.3.2; no-cache would let a cache store a followed log).
func TestEveryCacheControlOfThePackageIsNoStore(t *testing.T) {
	set := regexp.MustCompile(`"Cache-Control",\s*("[^"]*"|[^)]*)\)`)
	files, _ := filepath.Glob("*.go")
	n := 0
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range set.FindAllSubmatchIndex(b, -1) {
			n++
			if v := string(b[m[2]:m[3]]); v != `"no-store"` {
				t.Errorf("%s:%d sets Cache-Control %s", f, strings.Count(string(b[:m[0]]), "\n")+1, v)
			}
		}
	}
	if n < 5 {
		t.Fatalf("found %d Cache-Control sets, want the five event streams'", n)
	}
}
