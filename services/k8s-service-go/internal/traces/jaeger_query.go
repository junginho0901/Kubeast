package traces

import (
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// jaegerFilterHelp is what a refused query is told.
const jaegerFilterHelp = `this trace store is Jaeger: write one filter { resource.service.name = "<service>" } with optional && name = "<operation>", && status = error, && duration > <d> (or >=, <, <=), && span.<attribute> = <value>, && resource.<attribute> = <value>; other TraceQL (||, >>, !=, =~, |, metrics) is not served`

const maxJaegerAttrs = 5

// filterRefused is a query Jaeger is not asked: an ErrInvalidTraceQL whose
// text is the filter that is taken.
type filterRefused struct{}

func (filterRefused) Error() string        { return jaegerFilterHelp }
func (filterRefused) Is(target error) bool { return target == ErrInvalidTraceQL }

type jaegerDuration struct {
	op string // > >= < <=
	d  time.Duration
}

type jaegerAttr struct {
	scope string // span or resource
	name  string
	value string
	text  string // the value as the query wrote it
}

// jaegerFilter is the one spanset filter a Jaeger store takes: a span matches
// when it meets every condition.
type jaegerFilter struct {
	service   string
	operation string
	hasOp     bool
	errorOnly bool
	durations []jaegerDuration
	attrs     []jaegerAttr
}

var (
	durationValue = regexp.MustCompile(`^(?:[0-9]+(?:\.[0-9]+)?(?:ns|us|µs|ms|s|m|h))+$`)
	intValue      = regexp.MustCompile(`^-?[0-9]+$`)
)

type filterScanner struct {
	s string
	i int
}

func (f *filterScanner) space() {
	for f.i < len(f.s) {
		r, n := utf8.DecodeRuneInString(f.s[f.i:])
		if !unicode.IsSpace(r) {
			return
		}
		f.i += n
	}
}

// take consumes lit when it comes next.
func (f *filterScanner) take(lit string) bool {
	f.space()
	if strings.HasPrefix(f.s[f.i:], lit) {
		f.i += len(lit)
		return true
	}
	return false
}

// word is the run of name, number and duration characters that comes next.
func (f *filterScanner) word() string {
	f.space()
	start := f.i
	for f.i < len(f.s) {
		r, n := utf8.DecodeRuneInString(f.s[f.i:])
		if !(r == 'µ' || r < utf8.RuneSelf && (unicode.IsLetter(r) || unicode.IsDigit(r) || strings.ContainsRune("_.:/-", r))) {
			break
		}
		f.i += n
	}
	return f.s[start:f.i]
}

// quoted is a double-quoted string whose only escapes are \" and \\.
func (f *filterScanner) quoted() (string, bool) {
	if !f.take(`"`) {
		return "", false
	}
	var b strings.Builder
	for f.i < len(f.s) {
		c := f.s[f.i]
		f.i++
		switch c {
		case '"':
			return b.String(), true
		case '\\':
			if f.i >= len(f.s) || (f.s[f.i] != '"' && f.s[f.i] != '\\') {
				return "", false
			}
			c = f.s[f.i]
			f.i++
		}
		b.WriteByte(c)
	}
	return "", false
}

// parseJaegerFilter reads
//
//	{ cond && cond … }
//
// where a cond is the service (once), name (at most once), status = error,
// duration against a bound, or span./resource. attribute equality (at most
// five). Everything else is refused.
func parseJaegerFilter(query string) (jaegerFilter, error) {
	var out jaegerFilter
	refused := func() (jaegerFilter, error) { return jaegerFilter{}, filterRefused{} }
	if len(query) > MaxTraceQLLength || !utf8.ValidString(query) {
		return refused()
	}
	f := &filterScanner{s: query}
	if !f.take("{") {
		return refused()
	}
	services := 0
	for {
		switch key := f.word(); key {
		case "resource.service.name", ".service.name":
			if !f.take("=") {
				return refused()
			}
			v, ok := f.quoted()
			if !ok || v == "" {
				return refused()
			}
			out.service = v
			services++
		case "name":
			if out.hasOp || !f.take("=") {
				return refused()
			}
			v, ok := f.quoted()
			if !ok {
				return refused()
			}
			out.operation, out.hasOp = v, true
		case "status":
			if !f.take("=") || f.word() != "error" {
				return refused()
			}
			out.errorOnly = true
		case "duration":
			var op string
			for _, o := range []string{">=", "<=", ">", "<"} {
				if f.take(o) {
					op = o
					break
				}
			}
			v := f.word()
			if op == "" || !durationValue.MatchString(v) {
				return refused()
			}
			d, err := time.ParseDuration(v)
			if err != nil {
				return refused()
			}
			out.durations = append(out.durations, jaegerDuration{op, d})
		default:
			scope, name, ok := strings.Cut(key, ".")
			if !ok || (scope != "span" && scope != "resource") || !tagName.MatchString(name) || !f.take("=") {
				return refused()
			}
			a := jaegerAttr{scope: scope, name: name}
			f.space()
			if strings.HasPrefix(f.s[f.i:], `"`) {
				v, ok := f.quoted()
				if !ok {
					return refused()
				}
				a.value, a.text = v, `"`+strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(v)+`"`
			} else {
				v := f.word()
				if v != "true" && v != "false" && !intValue.MatchString(v) {
					return refused()
				}
				a.value, a.text = v, v
			}
			if len(out.attrs) == maxJaegerAttrs {
				return refused()
			}
			out.attrs = append(out.attrs, a)
		}
		if f.take("&&") {
			continue
		}
		break
	}
	if !f.take("}") {
		return refused()
	}
	f.space()
	if f.i != len(f.s) || services != 1 {
		return refused()
	}
	return out, nil
}

// bounds are the tightest durations the store is asked for (nil = none).
func (q jaegerFilter) bounds() (min, max *time.Duration) {
	for _, c := range q.durations {
		d := c.d
		if c.op[0] == '>' {
			if min == nil || d > *min {
				min = &d
			}
		} else if max == nil || d < *max {
			max = &d
		}
	}
	return min, max
}

// filtersAfter reports whether spans are dropped after the read, so more
// traces than the caller's limit are asked for.
func (q jaegerFilter) filtersAfter() bool {
	if q.errorOnly || len(q.attrs) > 0 {
		return true
	}
	for _, c := range q.durations {
		if c.op == ">" || c.op == "<" {
			return true
		}
	}
	return false
}

// matches reports whether one span meets every condition.
func (q jaegerFilter) matches(resource, span map[string]string, name, status string, duration time.Duration) bool {
	if resource["service.name"] != q.service || (q.hasOp && name != q.operation) {
		return false
	}
	if q.errorOnly && status != "ERROR" && span["error"] != "true" {
		return false
	}
	for _, c := range q.durations {
		var ok bool
		switch c.op {
		case ">":
			ok = duration > c.d
		case ">=":
			ok = duration >= c.d
		case "<":
			ok = duration < c.d
		case "<=":
			ok = duration <= c.d
		}
		if !ok {
			return false
		}
	}
	for _, a := range q.attrs {
		attrs := span
		if a.scope == "resource" {
			attrs = resource
		}
		if v, ok := attrs[a.name]; !ok || v != a.value {
			return false
		}
	}
	return true
}
