package cluster

import "testing"

func TestSplitLogStoreKind(t *testing.T) {
	for _, c := range []struct{ in, kind, rest string }{
		{"", "", ""},
		{"https://a", "", "https://a"},
		{"victorialogs+https://a", LogStoreKindVictoriaLogs, "https://a"},
		{"loki+http://a", LogStoreKindLoki, "http://a"},
		{"VictoriaLogs+https://a", "", "VictoriaLogs+https://a"},
		{"LOKI+http://a", "", "LOKI+http://a"},
		{"+", "", "+"},
		{"victorialogs+", LogStoreKindVictoriaLogs, ""},
		{"loki+", LogStoreKindLoki, ""},
		{"foo+https://a", "", "foo+https://a"},
		{"loki", "", "loki"},
		{"victorialogs", "", "victorialogs"},
		{"lokix//a", "", "lokix//a"},
		{"victorialogs+loki+https://a", LogStoreKindVictoriaLogs, "loki+https://a"},
		{"loki+monitoring/loki:3100", LogStoreKindLoki, "monitoring/loki:3100"},
		{"victorialogs+victorialogs/https:vl-server:9428", LogStoreKindVictoriaLogs, "victorialogs/https:vl-server:9428"},
		{"monitoring/loki:3100", "", "monitoring/loki:3100"},
	} {
		kind, rest := SplitLogStoreKind(c.in)
		if kind != c.kind || rest != c.rest {
			t.Errorf("%q: got (%q, %q), want (%q, %q)", c.in, kind, rest, c.kind, c.rest)
		}
	}
	// a second prefix is visible to the caller by splitting rest again
	_, rest := SplitLogStoreKind("victorialogs+loki+https://a")
	if k2, _ := SplitLogStoreKind(rest); k2 != LogStoreKindLoki {
		t.Errorf("second prefix not visible: %q", k2)
	}
}
