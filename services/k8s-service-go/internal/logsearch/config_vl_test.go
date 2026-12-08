package logsearch

import (
	"errors"
	"strings"
	"testing"
)

func vlConfig(url string) Config {
	c := testConfig(url)
	c.Backend = "victorialogs"
	c.Labels = Labels{Cluster: "k8s.cluster.name", Namespace: "k8s.namespace.name", Pod: "k8s.pod.name", Container: "k8s.container.name", Service: "service.name"}
	c.Clusters = map[string]string{"self": "kubeast"}
	return c
}

func TestParseTenant(t *testing.T) {
	for _, c := range []struct {
		in, account, project string
		bad                  bool
	}{
		{"", "", "", false},
		{"12", "12", "0", false},
		{"12:34", "12", "34", false},
		{"0:0", "0", "0", false},
		{"007:08", "7", "8", false},
		{"4294967295:4294967295", "4294967295", "4294967295", false},
		{"4294967296", "", "", true},
		{"12:4294967296", "", "", true},
		{"team-a", "", "", true},
		{"12:", "", "", true},
		{":12", "", "", true},
		{"1:2:3", "", "", true},
		{"-1", "", "", true},
		{" 12", "", "", true},
		{"12345678901", "", "", true},
	} {
		a, p, err := ParseTenant(c.in)
		if (err != nil) != c.bad || a != c.account || p != c.project {
			t.Errorf("ParseTenant(%q) = %q, %q, %v", c.in, a, p, err)
		}
	}
}

func TestValidateVictoriaLogs(t *testing.T) {
	ok := vlConfig("http://vl:9428")
	if err := ok.Validate(); err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct {
		edit func(*Config)
		want string
	}{
		"backend":       {func(c *Config) { c.Backend = "opensearch" }, `LOG_SEARCH_BACKEND "opensearch": only "loki" or "victorialogs" is supported`},
		"field name":    {func(c *Config) { c.Labels.Pod = "k8s pod" }, `features.logSearch.labels.pod "k8s pod": VictoriaLogs field names are letters, digits, _ and . (starting with a letter or _)`},
		"digit start":   {func(c *Config) { c.Labels.Namespace = "1ns" }, "labels.namespace"},
		"queryMaxBytes": {func(c *Config) { c.QueryMaxBytes = 10 }, "queryMaxBytes reads Loki's index stats, which VictoriaLogs does not have: set it to 0"},
		"tenant":        {func(c *Config) { c.Tenant = "team-a" }, `features.logSearch.tenant "team-a": VictoriaLogs takes AccountID or AccountID:ProjectID (numbers up to 4294967295)`},
		"tenant range":  {func(c *Config) { c.Tenant = "4294967296" }, "up to 4294967295"},
	} {
		v := vlConfig("http://vl:9428")
		c.edit(&v)
		if err := v.Validate(); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v, want %q", name, err, c.want)
		}
	}
	for _, tenant := range []string{"", "12", "12:34", "0:0"} {
		v := vlConfig("http://vl:9428")
		v.Tenant = tenant
		if err := v.Validate(); err != nil {
			t.Errorf("tenant %q: %v", tenant, err)
		}
	}
	for _, name := range []string{"k8s.namespace.name", "_x", "a.b_c1"} {
		v := vlConfig("http://vl:9428")
		v.Labels.Container = name
		if err := v.Validate(); err != nil {
			t.Errorf("field %q: %v", name, err)
		}
	}
	// Loki's rule stays Loki's
	l := testConfig("http://loki:3100")
	l.Labels.Pod = "k8s.pod.name"
	if err := l.Validate(); err == nil {
		t.Error("a Loki label name with dots was accepted")
	}
	l = testConfig("http://loki:3100")
	l.QueryMaxBytes, l.Tenant = 100, "team-a"
	if err := l.Validate(); err != nil {
		t.Errorf("Loki keeps queryMaxBytes and its tenant: %v", err)
	}
}

func TestCheckLabelNameByBackend(t *testing.T) {
	l, v := testConfig("http://loki:3100"), vlConfig("http://vl:9428")
	if l.CheckLabelName("k8s.pod.name") == nil || l.CheckLabelName("k8s_pod_name") != nil || l.CheckLabelName("") != nil {
		t.Error("Loki's names are letters, digits and _")
	}
	if v.CheckLabelName("k8s.pod.name") != nil || v.CheckLabelName("") != nil {
		t.Error("VictoriaLogs takes dots")
	}
	for _, bad := range []string{"a b", `a"b`, "1a", "a-b", "a}"} {
		if err := v.CheckLabelName(bad); !errors.Is(err, ErrInvalidLogQL) || !strings.Contains(err.Error(), "field name") {
			t.Errorf("%q: %v", bad, err)
		}
	}
}
