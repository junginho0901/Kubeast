package traces

import (
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestJaegerFilterTakes(t *testing.T) {
	svc := `resource.service.name = "basket-api"`
	ms := time.Millisecond
	for query, want := range map[string]jaegerFilter{
		`{ ` + svc + ` }`:                      {service: "basket-api"},
		`{.service.name="a\"b\\c"}`:            {service: `a"b\c`},
		`{ ` + svc + ` && name = "POST /x" }`:  {service: "basket-api", operation: "POST /x", hasOp: true},
		`{ status = error && ` + svc + ` }`:    {service: "basket-api", errorOnly: true},
		`{ ` + svc + ` && duration > 500ms }`:  {service: "basket-api", durations: []jaegerDuration{{">", 500 * ms}}},
		`{ ` + svc + ` && duration>=1.5s }`:    {service: "basket-api", durations: []jaegerDuration{{">=", 1500 * ms}}},
		`{ ` + svc + ` && duration < 2m }`:     {service: "basket-api", durations: []jaegerDuration{{"<", 2 * time.Minute}}},
		`{ ` + svc + ` && duration <= 250µs }`: {service: "basket-api", durations: []jaegerDuration{{"<=", 250 * time.Microsecond}}},
		`{ ` + svc + ` && span.http.status_code = 500 && resource.k8s.pod.name = "p-1" && span.retry = false }`: {service: "basket-api", attrs: []jaegerAttr{
			{"span", "http.status_code", "500", "500"}, {"resource", "k8s.pod.name", "p-1", `"p-1"`}, {"span", "retry", "false", "false"}}},
	} {
		got, err := parseJaegerFilter(query)
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %+v %v", query, got, err)
		}
	}
}

func TestJaegerFilterRefuses(t *testing.T) {
	svc := `resource.service.name = "a"`
	attr := ` && span.k = 1`
	for name, query := range map[string]string{
		"or":           `{ ` + svc + ` || status = error }`,
		"structural":   `{ ` + svc + ` } >> { status = error }`,
		"not equal":    `{ ` + svc + ` && name != "x" }`,
		"regexp":       `{ resource.service.name =~ "a.*" }`,
		"pipeline":     `{ ` + svc + ` } | count() > 1`,
		"metrics":      `{ ` + svc + ` } | rate()`,
		"bare metrics": `rate()`,
		"two filters":  `{ ` + svc + ` } { ` + svc + ` }`,
		"no service":   `{ status = error }`,
		"empty":        `{ }`,
		"two services": `{ ` + svc + ` && .service.name = "b" }`,
		"two names":    `{ ` + svc + ` && name = "x" && name = "y" }`,
		"status ok":    `{ ` + svc + ` && status = ok }`,
		"no unit":      `{ ` + svc + ` && duration > 500 }`,
		"six attrs":    `{ ` + svc + strings.Repeat(attr, 6) + ` }`,
		"other escape": `{ resource.service.name = "a\n" }`,
		"open string":  `{ resource.service.name = "a }`,
		"bare value":   `{ ` + svc + ` && span.k = abc }`,
		"intrinsic":    `{ ` + svc + ` && kind = server }`,
		"too long":     `{ ` + svc + strings.Repeat(" ", MaxTraceQLLength) + ` }`,
		"not UTF-8":    "{ resource.service.name = \"\xff\" }",
		"dangling and": `{ ` + svc + ` && }`,
	} {
		_, err := parseJaegerFilter(query)
		if !errors.Is(err, ErrInvalidTraceQL) || err.Error() != jaegerFilterHelp {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := parseJaegerFilter(`{ ` + svc + strings.Repeat(attr, 5) + ` }`); err != nil {
		t.Errorf("five attributes: %v", err)
	}
}

func TestJaegerFilterMatchesOneSpanAgainstEveryCondition(t *testing.T) {
	q, err := parseJaegerFilter(`{ resource.service.name = "a" && status = error && duration > 1s && duration <= 3s && span.k = 1 }`)
	if err != nil {
		t.Fatal(err)
	}
	res := map[string]string{"service.name": "a"}
	for name, c := range map[string]struct {
		span   map[string]string
		status string
		took   time.Duration
		want   bool
	}{
		"all":            {map[string]string{"k": "1"}, "ERROR", 2 * time.Second, true},
		"error tag":      {map[string]string{"k": "1", "error": "true"}, "", 3 * time.Second, true},
		"no error":       {map[string]string{"k": "1"}, "OK", 2 * time.Second, false},
		"strict bound":   {map[string]string{"k": "1"}, "ERROR", time.Second, false},
		"past the upper": {map[string]string{"k": "1"}, "ERROR", 4 * time.Second, false},
		"no attribute":   {map[string]string{}, "ERROR", 2 * time.Second, false},
	} {
		if got := q.matches(res, c.span, "n", c.status, c.took); got != c.want {
			t.Errorf("%s: %v", name, got)
		}
	}
	if !q.filtersAfter() {
		t.Error("filtersAfter")
	}
	if plain, _ := parseJaegerFilter(`{ resource.service.name = "a" && duration >= 1s }`); plain.filtersAfter() {
		t.Error("an inclusive bound is the store's")
	}
}
