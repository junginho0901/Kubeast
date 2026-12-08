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

// dropForeignSpans leaves out of a search answer the spans that carry a
// cluster or namespace attribute of another value than the scope's, and the
// traces left with no span; it returns how many spans it left out.
func dropForeignSpans(res SearchResult, scope map[string]string) (SearchResult, int) {
	dropped := 0
	kept := make([]FoundTrace, 0, len(res.Traces))
	for _, tr := range res.Traces {
		spans := make([]MatchedSpan, 0, len(tr.Spans))
		for _, s := range tr.Spans {
			if foreign(s.Attributes, scope) {
				dropped++
				continue
			}
			spans = append(spans, s)
		}
		if len(spans) == 0 {
			continue
		}
		tr.Matched = max(tr.Matched-(len(tr.Spans)-len(spans)), len(spans))
		tr.Spans = spans
		kept = append(kept, tr)
	}
	res.Traces = kept
	return res, dropped
}

// foreign reports whether a span's attributes name a scope attribute at another value.
func foreign(attrs, scope map[string]string) bool {
	for k, want := range scope {
		for _, name := range []string{k, "resource." + k} {
			if got, ok := attrs[name]; ok && got != want {
				return true
			}
		}
	}
	return false
}
