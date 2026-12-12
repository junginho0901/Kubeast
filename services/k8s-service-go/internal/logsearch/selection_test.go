package logsearch

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
)

// legacyLogQL is Config.LogQL as it was written before Selection: the reference the new writer is held to.
func legacyLogQL(c Config, req Request, clusterValue string) string {
	m := c.scope(clusterValue, req.Namespace, req.HiddenNamespace)
	var pod *Matcher
	switch {
	case req.Pod != "":
		pod = &Matcher{Name: c.Labels.Pod, Value: req.Pod}
	case req.WorkloadKind != "":
		pod = &Matcher{Name: c.Labels.Pod, Value: (&anomaly.Workload{Kind: req.WorkloadKind, Name: req.WorkloadName}).PodPattern(), Regex: true}
	}
	if pod != nil && !c.Labels.PodInMetadata {
		m = append(m, *pod)
	}
	if req.Container != "" {
		m = append(m, Matcher{Name: c.Labels.Container, Value: req.Container})
	}
	q := string(append(appendMatchers([]byte{'{'}, m), '}'))
	if pod != nil && c.Labels.PodInMetadata {
		q = string(pod.appendTo([]byte(q + " | ")))
	}
	switch {
	case req.Text == "":
	case req.Regex && req.IgnoreCase:
		q += " |~ " + strconv.Quote("(?i)"+req.Text)
	case req.Regex:
		q += " |~ " + strconv.Quote(req.Text)
	case req.IgnoreCase:
		q += " |~ " + strconv.Quote("(?i)"+regexp.QuoteMeta(req.Text))
	default:
		q += " |= " + strconv.Quote(req.Text)
	}
	return q
}

type selectionCase struct {
	Name  string
	Req   Request
	Value string
}

// selectionCases is every combination of the request's parts that a search can have.
func selectionCases() []selectionCase {
	var out []selectionCase
	texts := []struct {
		text          string
		regex, ignore bool
	}{{"", false, false}, {"boom", false, false}, {"a.b \"q\"", false, true}, {`x|y\d+`, true, false}, {`err(or)?`, true, true}}
	for _, ns := range []string{"", "apps"} {
		for _, who := range []struct{ pod, kind, name string }{{}, {"web-0", "", ""}, {"", "Deployment", "web"}} {
			if who.kind != "" && ns == "" {
				continue // a workload search needs its namespace
			}
			for _, container := range []string{"", "app"} {
				for _, tx := range texts {
					for _, value := range []string{"", "kubeast"} {
						for _, hidden := range []string{"", "kubeast-node-shell"} {
							req := Request{Namespace: ns, Pod: who.pod, WorkloadKind: who.kind, WorkloadName: who.name, Container: container,
								Text: tx.text, Regex: tx.regex, IgnoreCase: tx.ignore, HiddenNamespace: hidden}
							out = append(out, selectionCase{Name: strings.Join([]string{ns, who.pod, who.kind, container, tx.text, value, hidden, strconv.FormatBool(tx.regex), strconv.FormatBool(tx.ignore)}, "|"), Req: req, Value: value})
						}
					}
				}
			}
		}
	}
	return out
}

func TestSelectionLogQLSame(t *testing.T) {
	for _, meta := range []bool{false, true} {
		c := testConfig("http://loki:3100")
		c.Labels.PodInMetadata = meta
		cases := selectionCases()
		if len(cases) < 30 {
			t.Fatalf("%d cases", len(cases))
		}
		for _, k := range cases {
			if got, want := c.Selection(k.Req, k.Value).LogQL(), legacyLogQL(c, k.Req, k.Value); got != want {
				t.Errorf("podInMetadata=%v %s:\n got %s\nwant %s", meta, k.Name, got, want)
			}
			if got, want := c.LogQL(k.Req, k.Value), legacyLogQL(c, k.Req, k.Value); got != want {
				t.Errorf("LogQL podInMetadata=%v %s:\n got %s\nwant %s", meta, k.Name, got, want)
			}
		}
	}
}

// testdata/selection-logql.json holds the query of each case, written before Config.LogQL took the writer's place.
func TestSelectionLogQLGolden(t *testing.T) {
	got := map[string]string{}
	for _, meta := range []bool{false, true} {
		c := testConfig("http://loki:3100")
		c.Labels.PodInMetadata = meta
		for _, k := range selectionCases() {
			got[strconv.FormatBool(meta)+"|"+k.Name] = c.Selection(k.Req, k.Value).LogQL()
		}
	}
	path := filepath.Join("testdata", "selection-logql.json")
	if *updateLokiGolden {
		b, _ := json.MarshalIndent(got, "", " ")
		if err := os.WriteFile(path, append(b, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var want map[string]string
	if err := json.Unmarshal(b, &want); err != nil {
		t.Fatal(err)
	}
	if len(want) != len(got) {
		t.Fatalf("%d cases, golden has %d", len(got), len(want))
	}
	for k, v := range got {
		if want[k] != v {
			t.Errorf("%s:\n got %s\nwant %s", k, v, want[k])
		}
	}
}

func FuzzSelectionLogQL(f *testing.F) {
	f.Add("apps", "web-0", "", "", "app", "boom", "kubeast", "hidden", false, false, false)
	f.Add("apps", "", "Deployment", "web", "", `a"|\`, "", "", true, true, true)
	f.Fuzz(func(t *testing.T, ns, pod, kind, name, container, text, value, hidden string, regex, ignore, meta bool) {
		c := testConfig("http://loki:3100")
		c.Labels.PodInMetadata = meta
		req := Request{Namespace: ns, Pod: pod, WorkloadKind: kind, WorkloadName: name, Container: container, Text: text, Regex: regex, IgnoreCase: ignore, HiddenNamespace: hidden}
		if got, want := c.Selection(req, value).LogQL(), legacyLogQL(c, req, value); got != want {
			t.Fatalf("got %s want %s", got, want)
		}
	})
}

type scopeCase struct {
	Name      string `json:"name"`
	Value     string `json:"value"`
	Namespace string `json:"namespace"`
	Hidden    string `json:"hidden"`
	Loki      string `json:"loki"`
	VL        string `json:"vl"`
}

// testdata/scope_cases.json: what scope gives for each input, as a Loki selector (InjectMatchers on an empty one) and as
// a VictoriaLogs stream filter.
func TestScopeCases(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("testdata", "scope_cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases []scopeCase
	if err := json.Unmarshal(b, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) < 10 {
		t.Fatalf("%d cases", len(cases))
	}
	loki := testConfig("http://loki:3100")
	vl := testConfig("http://vl:9428")
	vl.Backend = "victorialogs"
	vl.Labels = Labels{Cluster: "k8s.cluster.name", Namespace: "k8s.namespace.name", Pod: "k8s.pod.name", Container: "k8s.container.name"}
	for _, k := range cases {
		got, err := InjectMatchers("{}", loki.scope(k.Value, k.Namespace, k.Hidden))
		if err != nil || got != k.Loki {
			t.Errorf("%s: Loki %q, %v; want %q", k.Name, got, err, k.Loki)
		}
		if got := StreamFilter(vl.scope(k.Value, k.Namespace, k.Hidden)); got != k.VL {
			t.Errorf("%s: VictoriaLogs %q; want %q", k.Name, got, k.VL)
		}
	}
}

// readStreamFilter reads a stream filter StreamFilter wrote back into its matchers.
func readStreamFilter(s string) ([]Matcher, bool) {
	if s == "*" {
		return nil, true
	}
	if !strings.HasPrefix(s, "{") {
		return nil, false
	}
	i := 1
	quoted := func() (string, bool) {
		if i >= len(s) || s[i] != '"' {
			return "", false
		}
		j := i + 1
		for j < len(s) && s[j] != '"' {
			if s[j] == '\\' {
				j++
			}
			j++
		}
		if j >= len(s) {
			return "", false
		}
		v, err := strconv.Unquote(s[i : j+1])
		i = j + 1
		return v, err == nil
	}
	var out []Matcher
	for {
		name, ok := quoted()
		if !ok {
			return nil, false
		}
		var m Matcher
		switch {
		case strings.HasPrefix(s[i:], "!~"):
			m.Not, m.Regex, i = true, true, i+2
		case strings.HasPrefix(s[i:], "=~"):
			m.Regex, i = true, i+2
		case strings.HasPrefix(s[i:], "!="):
			m.Not, i = true, i+2
		case strings.HasPrefix(s[i:], "="):
			i++
		default:
			return nil, false
		}
		value, ok := quoted()
		if !ok {
			return nil, false
		}
		m.Name, m.Value = name, value
		out = append(out, m)
		if i < len(s) && s[i] == ',' {
			i++
			continue
		}
		return out, i == len(s)-1 && s[i] == '}'
	}
}

func FuzzStreamFilter(f *testing.F) {
	f.Add("k8s.namespace.name", "apps", false, false)
	f.Add("a\"b", "x\"} or {a=\"b", true, true)
	f.Add("n", "line\nbreak\\", false, true)
	f.Fuzz(func(t *testing.T, name, value string, regex, not bool) {
		in := []Matcher{{Name: "k8s.cluster.name", Value: "c"}, {Name: name, Value: value, Regex: regex, Not: not}}
		out, ok := readStreamFilter(StreamFilter(in))
		if !ok || len(out) != 2 || out[0] != in[0] || out[1] != in[1] {
			t.Fatalf("%q read back as %+v (ok=%v)", StreamFilter(in), out, ok)
		}
	})
}

func TestStreamFilterShape(t *testing.T) {
	got := StreamFilter([]Matcher{{Name: "k8s.cluster.name", Value: "prod"}, {Name: "k8s.namespace.name", Value: ".+", Regex: true}, {Name: "k8s.namespace.name", Value: "kubeast-node-shell", Not: true}})
	want := `{"k8s.cluster.name"="prod","k8s.namespace.name"=~".+","k8s.namespace.name"!="kubeast-node-shell"}`
	if got != want {
		t.Errorf("got %s want %s", got, want)
	}
	if StreamFilter(nil) != "*" {
		t.Error("no matcher is *")
	}
}

func TestSelectionLogsQL(t *testing.T) {
	c := testConfig("http://vl:9428")
	c.Backend = "victorialogs"
	c.Labels = Labels{Cluster: "k8s.cluster.name", Namespace: "k8s.namespace.name", Pod: "k8s.pod.name", Container: "k8s.container.name"}
	for _, k := range []struct {
		name string
		meta bool
		req  Request
		want string
	}{
		{"plain text", false, Request{Namespace: "apps", Text: "a.b"}, `{"k8s.cluster.name"="kubeast","k8s.namespace.name"="apps"} _msg:~"a\\.b"`},
		{"ignore case", false, Request{Namespace: "apps", Text: "a.b", IgnoreCase: true}, `{"k8s.cluster.name"="kubeast","k8s.namespace.name"="apps"} _msg:~"(?i)a\\.b"`},
		{"regex", false, Request{Namespace: "apps", Text: `x|y`, Regex: true}, `{"k8s.cluster.name"="kubeast","k8s.namespace.name"="apps"} _msg:~"x|y"`},
		{"regex ignore case", false, Request{Namespace: "apps", Text: `x|y`, Regex: true, IgnoreCase: true}, `{"k8s.cluster.name"="kubeast","k8s.namespace.name"="apps"} _msg:~"(?i)x|y"`},
		{"pod and container", false, Request{Namespace: "apps", Pod: "web-0", Container: "app"}, `{"k8s.cluster.name"="kubeast","k8s.namespace.name"="apps","k8s.pod.name"="web-0","k8s.container.name"="app"}`},
		{"pod in metadata", true, Request{Namespace: "apps", Pod: "web-0"}, `{"k8s.cluster.name"="kubeast","k8s.namespace.name"="apps"} "k8s.pod.name":="web-0"`},
		{"workload in metadata", true, Request{Namespace: "apps", WorkloadKind: "StatefulSet", WorkloadName: "db"}, `{"k8s.cluster.name"="kubeast","k8s.namespace.name"="apps"} "k8s.pod.name":~"^(?:db-[0-9]+)$"`},
	} {
		c.Labels.PodInMetadata = k.meta
		if got := c.Selection(k.req, "kubeast").LogsQL(); got != k.want {
			t.Errorf("%s:\n got %s\nwant %s", k.name, got, k.want)
		}
	}
}
