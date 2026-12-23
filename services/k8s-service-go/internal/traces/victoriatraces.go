package traces

import (
	"regexp"
	"strconv"
	"strings"
)

// VictoriaTraces is read through its Tempo API (experimental, under
// /select/tempo): the Tempo reader with that path in front, its tenant sent as
// AccountID and ProjectID, no `||` sent and the spans of a search answer checked
// against the scope.
const victoriaTracesPrefix = "/select/tempo"

var victoriaTracesTenant = regexp.MustCompile(`^[0-9]{1,10}(:[0-9]{1,10})?$`)

// ValidVictoriaTracesTenant reports whether t is AccountID or AccountID:ProjectID, each up to 4294967295.
func ValidVictoriaTracesTenant(t string) bool {
	if !victoriaTracesTenant.MatchString(t) {
		return false
	}
	for _, part := range strings.Split(t, ":") {
		if n, err := strconv.ParseUint(part, 10, 64); err != nil || n > 4294967295 {
			return false
		}
	}
	return true
}

// victoriaTracesHeaders is a tenant "a" or "a:p" as the headers VictoriaTraces reads.
func victoriaTracesHeaders(tenant string) map[string]string {
	if tenant == "" {
		return nil
	}
	account, project, hasProject := strings.Cut(tenant, ":")
	h := map[string]string{"AccountID": account}
	if hasProject {
		h["ProjectID"] = project
	}
	return h
}

// orRefused is a query VictoriaTraces is not sent: its Tempo API can answer a
// `||` with spans a filter should have left out.
type orRefused struct{}

func (orRefused) Error() string {
	return "this trace store (VictoriaTraces) is not sent `||`: run one search per condition"
}
func (orRefused) Is(target error) bool { return target == ErrInvalidTraceQL }

// manyNamespacesRefused is a metrics query whose scope itself needs a `||`.
type manyNamespacesRefused struct{}

func (manyNamespacesRefused) Error() string {
	return "this trace store (VictoriaTraces) cannot count the spans of several namespaces together: choose one namespace"
}
func (manyNamespacesRefused) Is(target error) bool { return target == ErrInvalidTraceQL }

// needsOr reports whether a scope matcher is written with `||`.
func needsOr(scope []Matcher) bool {
	for _, m := range scope {
		if len(m.Any) > 1 {
			return true
		}
	}
	return false
}

// containsOr reports whether query has `||` outside a string, a raw string and a comment.
func containsOr(query string) bool {
	rs := []rune(query)
	for i := 0; i < len(rs); i++ {
		switch r := rs[i]; {
		case r == '"':
			for i++; i < len(rs) && rs[i] != '"'; i++ {
				if rs[i] == '\\' {
					i++
				}
			}
		case r == '`':
			for i++; i < len(rs) && rs[i] != '`'; i++ {
			}
		case r == '/' && i+1 < len(rs) && rs[i+1] == '/':
			for i += 2; i < len(rs) && rs[i] != '\n'; i++ {
			}
		case r == '/' && i+1 < len(rs) && rs[i+1] == '*':
			for i += 2; i+1 < len(rs) && !(rs[i] == '*' && rs[i+1] == '/'); i++ {
			}
			i++
		case r == '|' && i+1 < len(rs) && rs[i+1] == '|':
			return true
		}
	}
	return false
}
