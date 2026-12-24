package alerts

import (
	"strings"
	"testing"
)

func TestExplain_AReceiverTakenFromARouteAboveSaysWhichOne(t *testing.T) {
	const cfg = `
route:
  receiver: top
  routes:
    - matchers: ['team="a"']
      receiver: team-a
      routes:
        - matchers: ['tier="b"']
          routes:
            - matchers: ['app="c"']
    - matchers: ['team="x"']
    - matchers: ['team="o"']
      receiver: team-o
receivers:
  - name: top
  - name: team-a
  - name: team-o
`
	t.Setenv("AI_ALERT_ROUTING", "true")
	s, _ := newFakeAM(t, alpha, cfg)
	for _, c := range []struct {
		labels   map[string]string
		receiver string
		from     string
	}{
		{map[string]string{"team": "a", "tier": "b", "app": "c"}, "team-a", `(root) > team="a"`},
		{map[string]string{"team": "x"}, "top", "(root)"},
		{map[string]string{"team": "o"}, "team-o", ""},
		{map[string]string{"team": "none"}, "top", ""},
	} {
		m := explainOf(t, s, Query{AlertName: "X", Labels: c.labels}).Matches[0]
		if m.Receiver != c.receiver || m.ReceiverInherited != (c.from != "") || strings.Join(m.ReceiverFrom, " > ") != c.from {
			t.Errorf("%v: %q inherited=%v from=%v", c.labels, m.Receiver, m.ReceiverInherited, m.ReceiverFrom)
		}
	}
}
