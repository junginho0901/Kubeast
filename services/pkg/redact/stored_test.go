package redact

import (
	"encoding/json"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"go.yaml.in/yaml/v3"
)

const storedAM = `global:
  slack_api_url: https://alerts.example.com/fake-global-hook
receivers:
  - name: team-shop
    slack_configs:
      - channel: '#shop'
        api_url: https://relay.example.com/fake-relay-token
    pagerduty_configs:
      - routing_key: fake-routing-key
        routing_key_file: /etc/am/fake-key-file
`

func TestStoredMasksTheShapes(t *testing.T) {
	cases := []struct {
		name, in    string
		gone, stays []string
	}{
		{"alertmanager yaml", storedAM, []string{"fake-global-hook", "fake-relay-token", "fake-routing-key"}, []string{"team-shop", "#shop", "/etc/am/fake-key-file"}},
		{"alertmanager json", `{"global":{"smtp_auth_password":"fake-smtp-pw"},"receivers":[{"name":"team-shop","slack_configs":[{"channel":"#shop","api_url":"https://relay.example.com/fake-relay-token"}]}]}`,
			[]string{"fake-smtp-pw", "fake-relay-token"}, []string{"team-shop", "#shop"}},
		{"alertmanager json, a password that is a number", `{"global":{"smtp_auth_password":12345678},"receivers":[{"name":"team-shop","email_configs":[{"auth_password":87654321}]}]}`,
			[]string{"12345678", "87654321"}, []string{"team-shop"}},
		{"alertmanager flow", "receivers: [{name: team-shop, webhook_configs: [{url: https://relay.example.com/fake-flow-token}]}]\n", []string{"fake-flow-token"}, []string{"team-shop"}},
		{"url password", "DATABASE_URL: postgres://app:fake-db-pw@db:5432/shop\n", []string{"fake-db-pw"}, []string{"postgres://app:", "@db:5432/shop"}},
		{"url password in json", `{"dsn":"amqp://app:fake-mq-pw@mq/","n":1.50}`, []string{"fake-mq-pw"}, []string{"1.50", "@mq/"}},
		{"slack webhook", "hook: https://hooks.slack.com/services/T000/B000/fakeSlackToken\n", []string{"fakeSlackToken"}, []string{"hooks.slack.com/services/"}},
		{"discord webhook", `{"hook":"https://discord.com/api/webhooks/1/fakeDiscordToken"}`, []string{"fakeDiscordToken"}, []string{"discord.com/api/webhooks/"}},
		{"secret document", "apiVersion: v1\nkind: Secret\nmetadata:\n  name: inner\ndata:\n  password: ZmFrZS1pbm5lcg==\n", []string{"ZmFrZS1pbm5lcg=="}, []string{"name: inner"}},
		{"alertmanager in a json string", `{"data":{"alertmanager.yml":"receivers:\n- name: team-shop\n  webhook_configs:\n  - url: https://relay.example.com/fake-nested-token\n"}}`, []string{"fake-nested-token"}, []string{"team-shop"}},
		{"alertmanager in a quoted yaml value", "note: x\nalertmanager.yml: \"receivers:\\n- name: team-shop\\n  webhook_configs:\\n  - url: https://relay.example.com/fake-quoted-token\\n\"\n", []string{"fake-quoted-token"}, []string{"team-shop", "note: x"}},
	}
	for _, c := range cases {
		out, n := Stored(c.in)
		if n == 0 {
			t.Errorf("%s: nothing counted", c.name)
		}
		for _, g := range c.gone {
			if strings.Contains(out, g) {
				t.Errorf("%s: %q still there:\n%s", c.name, g, out)
			}
		}
		for _, s := range c.stays {
			if !strings.Contains(out, s) {
				t.Errorf("%s: %q lost:\n%s", c.name, s, out)
			}
		}
	}
}

// The Alertmanager rule is written twice, over YAML text and over the JSON walk: one configuration loses the same fields
// either way.
func TestStoredJudgesJSONAsYAML(t *testing.T) {
	const config = `global:
  smtp_auth_password: 12345678
  slack_api_url: https://alerts.example.com/fake-global-hook
  http_config:
    basic_auth: {username: app, password: fake-basic}
    oauth2: {client_id: app, client_secret: fake-oauth, token_url: https://auth.example.com/token}
    proxy_connect_header:
      Proxy-Authorization: [fake-proxy]
route:
  receiver: team-shop
receivers:
  - name: team-shop
    webhook_configs:
      - url: https://relay.example.com/fake-webhook
        url_file: /etc/am/url
        http_config:
          authorization: {type: Bearer, credentials: fake-bearer}
          http_headers:
            X-Team:
              secrets: [87654321]
              values: [shop]
    telegram_configs:
      - {bot_token: 11112222, chat_id: 5}
    pagerduty_configs:
      - {routing_key: fake-routing, service_key_file: /etc/am/key}
tracing:
  endpoint: tempo:4317
  http_headers:
    X-Trace:
      secrets: [fake-trace]
`
	var parsed any
	if err := yaml.Unmarshal([]byte(config), &parsed); err != nil {
		t.Fatal(err)
	}
	asJSON, err := json.Marshal(parsed)
	if err != nil {
		t.Fatal(err)
	}
	fromYAML, fromJSON := storedLeaves(t, config), storedLeaves(t, string(asJSON))
	if !reflect.DeepEqual(fromYAML, fromJSON) {
		t.Errorf("yaml %v\njson %v", fromYAML, fromJSON)
	}
	hidden := 0
	for _, v := range fromJSON {
		if v == alertmanagerPlaceholder {
			hidden++
		}
	}
	if hidden != 12 {
		t.Errorf("%d fields hidden: %v", hidden, fromJSON)
	}
}

// storedLeaves gives the values Stored leaves in a document, by their path.
func storedLeaves(t *testing.T, in string) map[string]any {
	t.Helper()
	out, _ := Stored(in)
	var doc any
	if err := yaml.Unmarshal([]byte(out), &doc); err != nil {
		t.Fatalf("%v:\n%s", err, out)
	}
	leaves := map[string]any{}
	var walk func(v any, at string)
	walk = func(v any, at string) {
		switch v := v.(type) {
		case map[string]any:
			for k, x := range v {
				walk(x, at+"."+k)
			}
		case []any:
			for i, x := range v {
				walk(x, at+"."+strconv.Itoa(i))
			}
		default:
			leaves[at] = v
		}
	}
	walk(doc, "")
	return leaves
}

func TestStoredKeepsAReferenceForAURLPassword(t *testing.T) {
	in := "a: postgres://app:$(DB_PASSWORD)@db\nb: postgres://app:${DB_PASSWORD}@db\nc: \"postgres://app:{{ .Values.pw }}@db\"\nd: postgres://app:{{.pw}}@db\ne: postgres://app:fake-real-pw@db\n"
	out, n := Stored(in)
	want := strings.Replace(in, "fake-real-pw", "<REDACTED:password>", 1)
	if n != 1 || out != want {
		t.Errorf("n=%d\n%s", n, out)
	}
	only := "a: postgres://app:$(DB_PASSWORD)@db\n"
	if out, n := Stored(only); n != 0 || out != only {
		t.Errorf("a reference alone: n=%d %q", n, out)
	}
}

// Putting the references back reads the value once, so 1 MiB of them is read in time.
func TestStoredPutsManyReferencesBack(t *testing.T) {
	line := "a: postgres://app:$(DB_PASSWORD)@db\n"
	many := strings.Repeat(line, (1<<20)/len(line))
	start := time.Now()
	out, n := Stored(many + "b: postgres://app:fake-pw@db\n")
	if n != 1 || out != many+"b: postgres://app:<REDACTED:password>@db\n" {
		t.Errorf("n=%d, %d bytes", n, len(out))
	}
	if took := time.Since(start); took > 5*time.Second {
		t.Errorf("took %v", took)
	}
}

func TestStoredLeavesOrdinarySettings(t *testing.T) {
	for name, in := range map[string]string{
		"nginx":          "server {\n  listen 80;\n  location / { proxy_pass http://shop:8080; }\n}\n",
		"prometheus":     "scrape_configs:\n  - job_name: shop\n    static_configs:\n      - targets: ['shop:9090']\n    basic_auth:\n      password_file: /etc/p\n",
		"dashboard":      `{"title":"Shop","panels":[{"url":"https://grafana.example.com/d/1","token":"header"}]}`,
		"a password key": "password: strict\ntoken: header\nDB_PASSWORD: fake-plain\n",
		"own mask":       "receivers:\n  - name: a\n    webhook_configs:\n      - url: <secret>\n",
		"empty":          "",
	} {
		if out, n := Stored(in); n != 0 || out != in {
			t.Errorf("%s: n=%d\n%s", name, n, out)
		}
	}
}

// One ConfigMap holds at most 1 MiB, and a read of it runs Stored once over each value.
func BenchmarkStored(b *testing.B) {
	const size = 1 << 20
	fill := func(head, block string) string {
		return head + strings.Repeat(block, (size-len(head))/len(block))
	}
	cases := []struct{ name, in string }{
		{"no shape", fill("", "key_of_a_setting: some value of it\n")},
		{"alertmanager", fill("receivers:\n", "- name: team\n  slack_configs:\n  - api_url: https://relay.example.com/fake-token\n    channel: '#shop'\n")},
		{"urls", fill("", "upstream: http://shop.default.svc:8080/path\n")},
		{"url passwords", fill("", "dsn: postgres://app:fake-pw@db:5432/shop\n")},
		{"one line of urls", fill("", "http://a:b ")},
		{"json", `{"panels":[` + strings.Repeat(`{"url":"https://grafana.example.com/d/1","title":"Shop"},`, size/60) + `{}]}`},
		{"quoted", fill("", "note: \"see http://shop.example.com/receivers\"\n")},
	}
	for _, c := range cases {
		b.Run(c.name, func(b *testing.B) {
			b.SetBytes(int64(len(c.in)))
			for i := 0; i < b.N; i++ {
				Stored(c.in)
			}
		})
	}
}
