package redact

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"reflect"
	"strings"
	"testing"
	"time"

	utilyaml "k8s.io/apimachinery/pkg/util/yaml"
)

// Properties of the Alertmanager rule over generated configurations. Python twin:
// services/ai-service/tests/test_redact_alertmanager_property.py.

type amGen struct {
	r *rand.Rand
	n int
}

// secret: a value as it is written, plain, single-quoted or double-quoted.
func (g *amGen) secret() string {
	g.n++
	style, chars := g.r.Intn(3), "ab-_."
	if style > 0 {
		chars = "ab-_.:'\"#,[]{} "
	}
	mid := make([]byte, g.r.Intn(7))
	for i := range mid {
		mid[i] = chars[g.r.Intn(len(chars))]
	}
	v := fmt.Sprintf("SEC%dQ%sZ%dEND", g.n, mid, g.n)
	switch style {
	case 1:
		return "'" + strings.ReplaceAll(v, "'", "''") + "'"
	case 2:
		return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(v) + `"`
	}
	return v
}

func (g *amGen) items() []string {
	v := make([]string, 1+g.r.Intn(3))
	for i := range v {
		v[i] = g.secret()
	}
	return v
}

// long: a secret written over several lines, its first one behind `- ` or `key: `; further lines start with pad.
func (g *amGen) long(pad string) string {
	g.n++
	a, z := fmt.Sprintf("SEC%dQ", g.n), fmt.Sprintf("Z%dEND", g.n)
	switch g.r.Intn(4) {
	case 0:
		return "|-\n" + pad + "  " + a + " it's: [\n" + pad + "  " + z
	case 1:
		return ">\n" + pad + "  " + a + " \"x\n" + pad + "  " + z
	case 2:
		return "'" + a + " x\n" + pad + "  ], y\n" + pad + "  " + z + "'"
	}
	return `"` + a + " x\n\n" + pad + "  #} " + z + `"`
}

// secretList: `key:` and a list of secrets, in one of the ways to write it.
func (g *amGen) secretList(key string, ind int) string {
	shape, v, pad := g.r.Intn(8), g.items(), strings.Repeat(" ", ind)
	switch shape {
	case 4, 5:
		// items over several lines, at the key's column or deeper
		inner := pad + strings.Repeat(" ", 2*(shape-4))
		out := pad + key + ":\n"
		for _, x := range v {
			out += inner + "- " + x + "\n" + inner + "- " + g.long(inner) + "\n"
		}
		return out
	case 6:
		// an anchor before a list at the key's column
		out := pad + key + fmt.Sprintf(": &a%d\n", g.n)
		for _, x := range v {
			out += pad + "- " + x + "\n"
		}
		return out
	case 7:
		// a flow list whose further lines start at column 0, with a comment
		return pad + key + ": [" + v[0] + ", # ]\n" + strings.Join(append(v[1:], g.secret()), ",\n") + "]\n"
	case 0:
		return pad + key + ": [" + strings.Join(v, ", ") + "]\n"
	case 1:
		out := pad + key + ": [" + v[0] + ","
		for _, x := range v[1:] {
			out += "\n" + pad + "  " + x + ","
		}
		return out + "\n" + pad + "  ]\n"
	}
	inner := pad
	if shape == 2 {
		inner += "  "
	}
	out := pad + key + ":\n"
	for _, x := range v {
		out += inner + "- " + x + "\n"
	}
	return out
}

func (g *amGen) pick(names []string) []string {
	p := g.r.Perm(len(names))[:1+g.r.Intn(2)]
	out := make([]string, len(p))
	for i, j := range p {
		out[i] = names[j]
	}
	return out
}

func (g *amGen) headers(ind int) string {
	pad := strings.Repeat(" ", ind)
	out := pad + "http_headers:\n"
	for _, name := range g.pick([]string{"X-A", "X.B", "X~C", "Trace"}) {
		if shape := g.r.Intn(10); shape < 3 {
			out += pad + "  " + name + ": {secrets: [" + strings.Join(g.items(), ", ") + "], values: [keep-" + name + "]}\n"
		} else if shape < 5 {
			// braces over several lines
			out += pad + "  " + name + ": {\n" + pad + "    secrets: [" + strings.Join(g.items(), ",\n") + "],\n" +
				pad + "    values: [keep-" + name + "]\n" + pad + "  }\n"
		} else if shape < 6 {
			out += pad + "  " + name + ": {secrets: " + g.secret() + ",\n" + pad + "    values: [keep-" + name + "]}\n"
		} else {
			out += pad + "  " + name + ":\n" + g.secretList("secrets", ind+4) + pad + "    values: [keep-" + name + "]\n"
		}
	}
	return out
}

func (g *amGen) httpConfig(ind int) string {
	pad := strings.Repeat(" ", ind)
	shape := g.r.Intn(5)
	names := g.pick([]string{"Proxy-A", "X.B", "X~C", "-X"})
	inner := func() string {
		parts := make([]string, len(names))
		for i, n := range names {
			parts[i] = n + ": [" + strings.Join(g.items(), ", ") + "]"
		}
		return strings.Join(parts, ", ")
	}
	if shape == 3 {
		return pad + "http_config: {proxy_connect_header: {" + inner() + "}, follow_redirects: true}\n"
	}
	if shape == 4 {
		return pad + "http_config: {proxy_connect_header: {" + names[0] + ": [" + strings.Join(g.items(), ",\n") + "],\n" +
			pad + "  Z: " + g.secret() + "}, follow_redirects: true}\n"
	}
	out := pad + "http_config:\n"
	switch shape {
	case 0:
		out += g.headers(ind + 2)
	case 1:
		out += pad + "  proxy_connect_header:\n"
		for _, n := range names {
			out += g.secretList(n, ind+4)
		}
	default:
		out += pad + "  proxy_connect_header: {" + inner() + "}\n"
	}
	return out + pad + "  follow_redirects: true\n"
}

func (g *amGen) receiver(name string) string {
	out := "- name: " + name + "\n  webhook_configs:\n"
	for k := g.r.Intn(2); k >= 0; k-- {
		if g.r.Intn(10) < 2 {
			out += "  - {url: " + g.secret() + ", send_resolved: false}\n"
		} else {
			out += "  - url: " + g.secret() + "\n    send_resolved: true\n" + g.httpConfig(4)
			out += "    max_alerts: 0\n"
		}
	}
	return out
}

func (g *amGen) config(receivers int) string {
	var b strings.Builder
	b.WriteString("global:\n  resolve_timeout: 5m\n")
	if g.r.Intn(2) == 0 {
		b.WriteString("  slack_api_url: " + g.secret() + "\n" + g.httpConfig(2))
	}
	b.WriteString("route:\n  receiver: r0\n  matchers:\n  - severity=\"critical\"\n  group_by: [alertname]\nreceivers:\n")
	for i := 0; i < receivers; i++ {
		b.WriteString(g.receiver(fmt.Sprintf("r%d", i)))
	}
	return b.String() + "inhibit_rules:\n- equal: [alertname]\n"
}

func amHoldsSecret(v any) bool {
	s, ok := v.(string)
	return ok && strings.Contains(s, "SEC")
}

// amSameBut: b is a with its secrets masked and nothing else changed; it returns where that does not hold.
func amSameBut(a, b any, path string) string {
	switch x := a.(type) {
	case string:
		if amHoldsSecret(x) {
			if s, ok := b.(string); !ok || !strings.HasPrefix(s, "<REDACTED:") {
				return path
			}
			return ""
		}
	case map[string]any:
		y, ok := b.(map[string]any)
		if !ok || len(x) != len(y) {
			return path
		}
		for k, v := range x {
			w, ok := y[k]
			if !ok {
				return path + "." + k
			}
			if p := amSameBut(v, w, path+"."+k); p != "" {
				return p
			}
		}
		return ""
	case []any:
		all := len(x) > 0
		for _, v := range x {
			all = all && amHoldsSecret(v)
		}
		if all {
			got, ok := b.([]any)
			if !ok {
				got = []any{b}
			}
			for _, v := range got {
				if s, ok := v.(string); !ok || !strings.HasPrefix(s, "<REDACTED:") {
					return path
				}
			}
			return ""
		}
		y, ok := b.([]any)
		if !ok || len(x) != len(y) {
			return path
		}
		for i, v := range x {
			if p := amSameBut(v, y[i], fmt.Sprintf("%s[%d]", path, i)); p != "" {
				return p
			}
		}
		return ""
	}
	if !reflect.DeepEqual(a, b) {
		return path
	}
	return ""
}

func amDecode(s string) (any, error) {
	j, err := utilyaml.ToJSON([]byte(s))
	if err != nil {
		return nil, err
	}
	var v any
	return v, json.Unmarshal(j, &v)
}

func TestAlertmanagerGeneratedConfigs(t *testing.T) {
	for seed := int64(0); seed < 10; seed++ {
		g := &amGen{r: rand.New(rand.NewSource(seed))}
		for k := 0; k < 100; k++ {
			first := g.n
			text := g.config(2)
			if k%5 == 0 {
				text = strings.ReplaceAll(text, "\n", "\r\n")
			}
			out, _ := Text(text, Options{Enabled: true})
			if again, _ := Text(out, Options{Enabled: true}); again != out {
				t.Fatalf("a second pass changed it\n--- input\n%s--- once\n%s--- twice\n%s", text, out, again)
			}
			for n := first + 1; n <= g.n; n++ {
				if strings.Contains(out, fmt.Sprintf("SEC%dQ", n)) || strings.Contains(out, fmt.Sprintf("Z%dEND", n)) {
					t.Fatalf("secret %d left\n--- input\n%s--- output\n%s", n, text, out)
				}
			}
			before, err := amDecode(text)
			if err != nil {
				t.Fatalf("the generator wrote no YAML: %v\n%s", err, text)
			}
			after, err := amDecode(out)
			if err != nil {
				t.Fatalf("%v\n--- input\n%s--- output\n%s", err, text, out)
			}
			if p := amSameBut(before, after, ""); p != "" {
				t.Fatalf("changed at %s\n--- input\n%s--- output\n%s", p, text, out)
			}
		}
	}
}

func TestAlertmanagerGeneratedConfigTimeGrowsAsItsLength(t *testing.T) {
	seconds := func(receivers int) (int, float64) {
		text := (&amGen{r: rand.New(rand.NewSource(1))}).config(receivers)
		start := time.Now()
		Text(text, Options{Enabled: true})
		return len(text), time.Since(start).Seconds()
	}
	smallLen, small := seconds(400)
	bigLen, big := seconds(3200)
	if bigLen < 1_000_000 {
		t.Fatalf("the big configuration holds %d characters", bigLen)
	}
	if big > 3*small*float64(bigLen)/float64(smallLen)+1 {
		t.Errorf("%d characters took %.2fs, %d took %.2fs", smallLen, small, bigLen, big)
	}
}
