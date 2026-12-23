package handler

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// A failed call's text names the server it went to, and a database's names its host and table. An error becomes words
// a screen or an API caller reads only through response.Public (Go's own failed-call text), response.InternalError (a
// 500: generic words, the error in the log) or a sentence of Kubeast's own. This reads the sources, as k8s-service's
// TestNoErrorTextReachesAReaderUnlessItIsListed does, and fails on a line that puts an error's own text (err.Error())
// in a field a reader sees, or in a response.Error that is not a 400 or a refusal (403 and 409), unless the line is one
// of those below with the reason it may. A line that starts a new kind of thing to show is added there with its reason
// or goes through response.
//
// Known limit: a text built in between (fmt.Sprintf("...%v", err) kept in a variable, then shown) is not seen here; the
// sites that build one are tested where they are.
var errorTextFields = regexp.MustCompile(`(?:\b(?:Detail|Reason|Error|Message|Err|ConnectionMessage)\s*[:=]|\["\w*(?:error|reason|detail|message)"\]\s*=|"(?:error|reason|detail|message)"\s*:)[^\n]*?\b\w*[eE]rr\w*\.Error\(\)`)
var errorResponses = regexp.MustCompile(`response\.Error\(w, (http\.Status[A-Za-z]+), [^\n]*\.Error\(\)`)

// the statuses that answer the person's own input or a refusal Kubeast words itself
var wordedStatuses = map[string]bool{"http.StatusBadRequest": true, "http.StatusForbidden": true, "http.StatusConflict": true, "http.StatusUnauthorized": true, "http.StatusNotFound": true, "http.StatusTooManyRequests": true}

// allowedErrorText is the lines that show an error's own text, by "file: a piece of the line", with why that is safe.
var allowedErrorText = map[string]string{
	"handler/audit_integrity.go: response.Error(w, http.StatusRequestEntityTooLarge, err.Error())":                      "auditchain.ErrTooMany: a fixed sentence",
	"handler/audit_write.go: response.Error(w, http.StatusServiceUnavailable, audit.ErrUnavailable.Error())":            "a fixed sentence of Kubeast's",
	"handler/cluster_register_codes.go: response.Error(w, http.StatusServiceUnavailable, audit.ErrUnavailable.Error())": "a fixed sentence of Kubeast's",
	"handler/auth_admin_users.go: Detail: err.Error(), Reason: model.BulkCreateFailedPassword":                          "the password rule's own sentence",
	"handler/password_refusal.go: response.JSON(w, http.StatusBadRequest, model.PasswordRefusal{Detail: err.Error()":    "the password rule's own sentence",
}

func TestNoErrorTextReachesAReaderUnlessItIsListed(t *testing.T) {
	seen := map[string]bool{}
	err := filepath.WalkDir("..", func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		rel, _ := filepath.Rel("..", path)
		rel = filepath.ToSlash(rel)
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		for n, line := range strings.Split(string(b), "\n") {
			text := strings.TrimSpace(line)
			// an audit row keeps the whole text for whoever reads the audit log
			if strings.Contains(text, "rec.Error") || strings.Contains(text, "audit.ResultFailure") {
				continue
			}
			if strings.HasPrefix(text, "//") || strings.Contains(text, "response.Public(") || strings.Contains(text, "response.InternalError(") {
				continue
			}
			hit := errorTextFields.MatchString(text)
			if m := errorResponses.FindStringSubmatch(text); m != nil && !wordedStatuses[m[1]] {
				hit = true
			}
			if !hit {
				continue
			}
			key := ""
			for k := range allowedErrorText {
				if file, start, _ := strings.Cut(k, ": "); file == rel && strings.Contains(text, start) {
					key = k
					break
				}
			}
			if key == "" {
				t.Errorf("%s:%d shows an error's own text, which can name a server: use response.Public or response.InternalError, or list it in allowedErrorText with its reason:\n\t%s", rel, n+1, text)
				continue
			}
			seen[key] = true
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for k := range allowedErrorText {
		if !seen[k] {
			t.Errorf("allowedErrorText lists %q, which no line matches any more: remove it", k)
		}
	}
}
