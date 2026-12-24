package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The login check of a tool call (its Validate) is read the same way. A failed call's text is written one way: through response.Public (a call to another service) or kubectlFailed (a
// kubectl run). This reads the sources for the two places a new one would skip it. It does not see a text built with
// fmt.Sprintf from the error first, which a reviewer has to catch.
func TestEveryFailedCallIsWordedThroughPublic(t *testing.T) {
	files, _ := filepath.Glob("*.go")
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		raw, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(string(raw), "\n")
		for i, line := range lines {
			if strings.Contains(line, `Errorf("kubectl failed:`) && name != "upstream_text.go" {
				t.Errorf("%s:%d: a kubectl failure is made by kubectlFailed", name, i+1)
			}
			if strings.Contains(line, ".Validate(") && strings.Contains(line, ":=") {
				// the login check reaches the auth service: its failure goes out as fixed words (503) or through Public (401)
				end := min(i+12, len(lines))
				window := strings.Join(lines[i:end], "\n")
				if !strings.Contains(window, "errInvalidToken") || strings.Contains(window, "StatusServiceUnavailable, err\n") || strings.Contains(window, "StatusUnauthorized, err\n") {
					t.Errorf("%s:%d: the failure of the login check goes out as fixed words (401, 503), never as it is", name, i+1)
				}
			}
			if strings.Contains(line, ":= featureHTTP.Do(") || strings.Contains(line, ":= doTraced(") || strings.Contains(line, ":= kcHTTP.Do(") {
				end := min(i+3, len(lines))
				if w := strings.Join(lines[i:end], "\n"); !strings.Contains(w, "Unreached(") && !strings.Contains(w, "&unreachedError{") && !strings.Contains(w, "response.Public(err)") {
					t.Errorf("%s:%d: the error of a call to another service goes out through response.Public", name, i+1)
				}
			}
		}
	}
}
