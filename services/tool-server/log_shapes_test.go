package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestLineShape_MasksWhatVaries(t *testing.T) {
	cases := map[string]string{
		`level=error msg="upstream request failed" upstream=catalog duration_ms=1030 err="dial tcp 10.96.12.7:8080: connect: connection refused"`: `level=error msg="upstream request failed" upstream=catalog duration_ms=<_> err="dial tcp <_>: connect: connection refused"`,
	}
	cases["request 3f2a9c1e-77aa-4b1c-9d2e-0123456789ab took 12ms"] = "request <_> took <_>ms"
	cases["trace=4bf92f3577b34da6a3ce929d0e0e4736 span 00f067aa0ba902b7  done"] = "trace=<_> span <_> done"
	cases["short hex abc12 and word facade"] = "short hex abc<_> and word facade"
	for in, want := range cases {
		if got := lineShape(in); got != want {
			t.Errorf("%q\n got %q\nwant %q", in, got, want)
		}
	}
	if got := lineShape(strings.Repeat("x", 300)); len([]rune(got)) != logShapeChars+1 {
		t.Errorf("long line: %d", len([]rune(got)))
	}
}

func logLine(ts time.Time, pod, line string) map[string]interface{} {
	return map[string]interface{}{"ts": ts.UTC().Format(time.RFC3339Nano), "namespace": "shop", "pod": pod, "container": "app", "line": line}
}

// Lines of one shape are one group, the most first; a group with a line in the window's last 5 minutes still comes.
func TestShapesOf_GroupsCountsAndStill(t *testing.T) {
	end := time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC)
	var lines []interface{}
	for i := 0; i < 4; i++ {
		lines = append(lines, logLine(end.Add(-time.Duration(i)*time.Minute), fmt.Sprintf("api-%d", i%2), fmt.Sprintf("timeout after %dms", 100+i)))
	}
	lines = append(lines, logLine(end.Add(-50*time.Minute), "web-1", "connection refused by 10.0.0.1:5432"))
	shapes, total := shapesOf(lines, end)
	if total != 2 || len(shapes) != 2 {
		t.Fatalf("shapes %+v", shapes)
	}
	a, b := shapes[0], shapes[1]
	if a.Shape != "timeout after <_>ms" || a.Count != 4 || a.Still != "yes" || len(a.Pods) != 2 || a.First != end.Add(-3*time.Minute).Format(time.RFC3339) {
		t.Errorf("first %+v", a)
	}
	if b.Count != 1 || b.Still != "no" || b.pod != "web-1" {
		t.Errorf("second %+v", b)
	}
}

// The runs a kubectl read gives place a line in the run it came from.
func TestStartOf_TheRunALineCameFrom(t *testing.T) {
	t0 := time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC)
	runs := []containerRun{{started: t0.Add(10 * time.Minute)}, {started: t0, finished: t0.Add(5 * time.Minute)}}
	if got := startOf(runs, t0.Add(11*time.Minute)); !got.Equal(t0.Add(10 * time.Minute)) {
		t.Errorf("now run: %v", got)
	}
	if got := startOf(runs, t0.Add(time.Minute)); !got.Equal(t0) {
		t.Errorf("run before: %v", got)
	}
	if got := startOf(runs, t0.Add(7*time.Minute)); !got.IsZero() {
		t.Errorf("between runs: %v", got)
	}
}

// logsearchWithLines answers logsearch's read with a start-up line long ago and a line that keeps coming.
func logsearchWithLines(t *testing.T, now time.Time) {
	t.Helper()
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, fmt.Sprintf(`{"lines":[{"ts":%q,"namespace":"shop","pod":"api-1","container":"app","line":"timeout after 120ms"},`+
			`{"ts":%q,"namespace":"shop","pod":"web-1","container":"app","line":"upstream failed: connection refused 10.0.0.9:80"}],"limit":100}`,
			now.Add(-time.Minute).Format(time.RFC3339Nano), now.Add(-40*time.Minute).Format(time.RFC3339Nano))
	})
}

// Off, no pod is read and the answer is the bytes it was, whatever off is written as. On, the shapes come first, the
// containers' starts are read once, and the start-up line is at_start_only.
func TestLogSearch_ShapesWithTheSwitchOnly(t *testing.T) {
	now := time.Now().UTC()
	args := map[string]interface{}{"namespace": "shop"}
	t.Setenv("AI_CAUSE_DISCOVERY", "")
	logsearchWithLines(t, now)
	calls := fakeKubectl(t, func([]string) (string, error) { return "", nil })
	want, err := handleLogSearch(ctxFor("c1"), args, bearer())
	if err != nil {
		t.Fatal(err)
	}
	for _, value := range []string{"false", "0", "no"} {
		t.Setenv("AI_CAUSE_DISCOVERY", value)
		if got, _ := handleLogSearch(ctxFor("c1"), args, bearer()); got != want {
			t.Errorf("%q: %s\nwant %s", value, got, want)
		}
	}
	if len(*calls) != 0 || strings.Contains(want, "shapes") {
		t.Fatalf("off: kubectl %v, answer %s", *calls, want)
	}

	t.Setenv("AI_CAUSE_DISCOVERY", "true")
	webStart := now.Add(-40*time.Minute - 3*time.Second).Format(time.RFC3339)
	calls = fakeKubectl(t, func(a []string) (string, error) {
		return `{"items":[{"metadata":{"name":"web-1"},"status":{"containerStatuses":[{"name":"app","state":{"running":{"startedAt":"` + webStart + `"}}}]}}]}`, nil
	})
	out, err := handleLogSearch(ctxFor("c1"), args, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(out, `{"shapes_note":`) || len(*calls) != 1 {
		t.Fatalf("on: kubectl %v, answer %s", *calls, out)
	}
	if v := verb((*calls)[0]); strings.Join(v[:6], " ") != "get pods -n shop api-1 web-1" && strings.Join(v[:6], " ") != "get pods -n shop web-1 api-1" {
		t.Fatalf("read %v", v)
	}
	shapes := decode(t, out)["shapes"].([]interface{})
	byPod := map[string]map[string]interface{}{}
	for _, s := range shapes {
		m := s.(map[string]interface{})
		byPod[m["pods"].([]interface{})[0].(string)] = m
	}
	web, api := byPod["web-1"], byPod["api-1"]
	if web["after_start_seconds"] != float64(3) || web["at_start_only"] != true || web["still"] != "no" {
		t.Errorf("web %v", web)
	}
	if api["still"] != "yes" || api["at_start_only"] != nil || api["after_start_seconds"] != nil {
		t.Errorf("api %v", api)
	}

	// a read the cluster refuses leaves the starts out and says why
	fakeKubectl(t, func([]string) (string, error) { return kubectlErr(`Error from server (Forbidden): pods is forbidden`) })
	out, _ = handleLogSearch(ctxFor("c1"), args, bearer())
	if m := decode(t, out); !strings.Contains(m["shapes_note"].(string), "could not be read") {
		t.Errorf("refused: %s", out)
	}
}
