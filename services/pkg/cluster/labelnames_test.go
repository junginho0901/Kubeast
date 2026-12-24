package cluster

import (
	"encoding/json"
	"strings"
	"testing"
)

func patch(t *testing.T, s string) (string, error) {
	t.Helper()
	out, err := NormalizeLabelNamesPatch(json.RawMessage(s))
	return string(out), err
}

// A name goes into a LogQL matcher, a Pyroscope selector, a TraceQL attribute and a PromQL matcher without quotes:
// nothing that ends a matcher or reads as an operator is taken, for any signal.
func TestLabelNames_RefusesInjection(t *testing.T) {
	bad := []string{`ns"}`, `a,b`, `a=b`, `a b`, `{x}`, `a~b`, `a!b`, `a"b`, `a}`, `__name__`, `__x`, strings.Repeat("a", 101), "a\nb", ""}
	signals := map[string]string{
		"logs":     `{"logs":{"kind":"loki","namespace":%s}}`,
		"vlogs":    `{"logs":{"kind":"victorialogs","namespace":%s}}`,
		"traces":   `{"traces":{"namespace":%s}}`,
		"profiles": `{"profiles":{"namespace":%s}}`,
		"metrics":  `{"metrics":{"cluster":%s}}`,
	}
	for sig, form := range signals {
		for _, name := range bad {
			if name == "" {
				continue
			}
			b, _ := json.Marshal(name)
			body := strings.Replace(form, "%s", string(b), 1)
			if out, err := patch(t, body); err == nil {
				t.Errorf("%s took %q: %s", sig, name, out)
			}
		}
	}
	for _, body := range []string{
		`{"logs":{"namespace":"namespace"}}`,                  // no kind
		`{"logs":{"kind":"elastic","namespace":"namespace"}}`, // unknown kind
		`{"logs":{"kind":"loki","namespaces":"x"}}`,           // unknown field
		`{"nodes":{"cluster":"x"}}`,                           // unknown signal
		`{"logs":{"kind":"loki","namespace":"x"}} {"a":1}`,    // two values
		`{"logs":"loki"}`,                                     // not an object
		`[]`, `"x"`, `null`,
	} {
		if out, err := patch(t, body); err == nil && body != `null` {
			t.Errorf("%s was taken: %s", body, out)
		}
	}
}

func TestLabelNames_RefusalNamesThePath(t *testing.T) {
	_, err := patch(t, `{"logs":{"kind":"loki","namespace":"k-8"}}`)
	if err == nil || err.Error() != `label_names.logs.namespace: "k-8" is not a Loki label name` {
		t.Fatalf("got %v", err)
	}
	_, err = patch(t, `{"logs":{"kind":"loki","pod":"`+strings.Repeat("p", 500)+`"}}`)
	if err == nil || strings.Contains(err.Error(), "ppppp") {
		t.Fatalf("a long name is named by its length: %v", err)
	}
}

// k8s.namespace.name is a VictoriaLogs field and no Loki label; the kind picks the grammar.
func TestLabelNames_KindPicksTheGrammar(t *testing.T) {
	if _, err := patch(t, `{"logs":{"kind":"victorialogs","namespace":"k8s.namespace.name"}}`); err != nil {
		t.Fatalf("VictoriaLogs refused its own field name: %v", err)
	}
	if _, err := patch(t, `{"logs":{"kind":"loki","namespace":"k8s.namespace.name"}}`); err == nil {
		t.Fatal("Loki took a dotted name")
	}
	if _, err := patch(t, `{"traces":{"cluster":"k8s.cluster.name","namespace":"k8s.namespace.name"}}`); err != nil {
		t.Fatalf("a trace attribute with dots was refused: %v", err)
	}
	if _, err := patch(t, `{"traces":{"cluster":"k8s-cluster"}}`); err != nil {
		t.Fatalf("a trace attribute with a dash was refused: %v", err)
	}
	if _, err := patch(t, `{"profiles":{"cluster":"k8s-cluster"}}`); err == nil {
		t.Fatal("a profile label took a dash")
	}
}

func TestLabelNames_SameNameTwiceRefused(t *testing.T) {
	for _, body := range []string{
		`{"logs":{"kind":"loki","namespace":"ns","pod":"ns"}}`,
		`{"logs":{"kind":"loki","cluster":"c","container":"c"}}`,
		`{"traces":{"cluster":"x","namespace":"x"}}`,
		`{"profiles":{"cluster":"x","service":"x"}}`,
	} {
		if out, err := patch(t, body); err == nil {
			t.Errorf("%s was taken: %s", body, out)
		}
	}
	// service may share a name with a stream label: the install allows it
	if _, err := patch(t, `{"logs":{"kind":"loki","service":"app","pod":"pod"}}`); err != nil {
		t.Fatalf("distinct names refused: %v", err)
	}
}

func TestLabelNames_ProfilesDifferAndNotPod(t *testing.T) {
	if _, err := patch(t, `{"profiles":{"namespace":"pod"}}`); err == nil {
		t.Fatal("a profile label named pod was taken")
	}
	if _, err := patch(t, `{"profiles":{"cluster":"k8s_cluster","namespace":"ns","service":"app"}}`); err != nil {
		t.Fatalf("a good profile bundle was refused: %v", err)
	}
}

func TestLabelNames_PatchNormalizes(t *testing.T) {
	cases := []struct{ in, want string }{
		{`{"logs":{"kind":"loki","namespace":"namespace","pod":""}}`, `{"logs":{"kind":"loki","namespace":"namespace"}}`},
		{`{"logs":null}`, `{"logs":null}`},
		{`{"logs":{"kind":"loki"}}`, `{"logs":null}`},
		{`{"logs":{}}`, `{"logs":null}`},
		{`{"traces":{"cluster":"","namespace":""}}`, `{"traces":null}`},
		{`{"logs":{"kind":"loki","pod_in_metadata":false}}`, `{"logs":{"kind":"loki","pod_in_metadata":false}}`},
		{`{"metrics":{"cluster":"k8s_cluster_name"},"logs":null}`, `{"logs":null,"metrics":{"cluster":"k8s_cluster_name"}}`},
		{`{}`, ``},
	}
	for _, c := range cases {
		got, err := patch(t, c.in)
		if err != nil || got != c.want {
			t.Errorf("%s -> %q, %v; want %q", c.in, got, err, c.want)
		}
	}
}

// Contract: kind is required with any name or with pod_in_metadata; kind alone clears the group (as null does).
func TestLabelNames_KindIsRequiredWithANameOrPodInMetadata(t *testing.T) {
	for _, body := range []string{
		`{"logs":{"pod_in_metadata":true}}`,
		`{"logs":{"pod_in_metadata":false}}`,
		`{"logs":{"service":"app"}}`,
	} {
		if out, err := patch(t, body); err == nil {
			t.Errorf("%s was taken without a kind: %s", body, out)
		}
	}
	for _, body := range []string{`{"logs":{"kind":"loki"}}`, `{"logs":{"kind":"victorialogs"}}`} {
		if out, err := patch(t, body); err != nil || out != `{"logs":null}` {
			t.Errorf("%s -> %q, %v; want the group cleared", body, out, err)
		}
	}
	if out, err := patch(t, `{"logs":{"kind":"loki","pod_in_metadata":false}}`); err != nil || out != `{"logs":{"kind":"loki","pod_in_metadata":false}}` {
		t.Errorf("kind with pod_in_metadata: %q %v", out, err)
	}
}

func TestParseLabelNames_ReadsWhatARowHolds(t *testing.T) {
	n, problems := ParseLabelNames(nil)
	if n != nil || problems != nil {
		t.Fatalf("a null row: %v %v", n, problems)
	}
	n, problems = ParseLabelNames([]byte(`{"logs":{"kind":"loki","namespace":"namespace"},"metrics":{"cluster":"c"}}`))
	if len(problems) != 0 || n == nil || n.Logs == nil || n.Logs.Namespace != "namespace" || n.Logs.Kind != "loki" || n.Metrics == nil || n.Metrics.Cluster != "c" || n.Traces != nil {
		t.Fatalf("got %+v %v", n, problems)
	}
}

// A row changed by hand: the signal that does not pass is dropped, the others stay, and each drop is named.
func TestParseLabelNames_AnInvalidSignalIsLeftOutTheOthersStay(t *testing.T) {
	n, problems := ParseLabelNames([]byte(`{"logs":{"kind":"loki","namespace":"ns\"}"},"traces":{"namespace":"namespace"},"profiles":{"x":1},"other":{}}`))
	if n == nil || n.Logs != nil || n.Profiles != nil || n.Traces == nil || n.Traces.Namespace != "namespace" {
		t.Fatalf("got %+v", n)
	}
	got := map[string]bool{}
	for _, p := range problems {
		got[p.Signal] = true
	}
	if len(problems) != 3 || !got["logs"] || !got["profiles"] || !got["other"] {
		t.Fatalf("problems: %v", problems)
	}
	if n, problems := ParseLabelNames([]byte(`[1]`)); n != nil || len(problems) != 1 {
		t.Fatalf("a row that is no object: %v %v", n, problems)
	}
}
