package alerts

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/redact"
	"gopkg.in/yaml.v3"
)

// leaf is one field of an integration's configuration, by the yaml path Alertmanager's own structs give it.
type leaf struct {
	path   string
	secret bool
}

// fields reads testdata/alertmanager_fields.txt: every field of each integration of Alertmanager's.
func fields(t *testing.T) map[string][]leaf {
	t.Helper()
	b, err := os.ReadFile("testdata/alertmanager_fields.txt")
	if err != nil {
		t.Fatal(err)
	}
	out := map[string][]leaf{}
	for _, line := range strings.Split(string(b), "\n") {
		kind, rest, ok := strings.Cut(line, " | ")
		if !ok || strings.HasPrefix(line, "#") {
			continue
		}
		for _, path := range strings.Fields(rest) {
			name, secret := strings.CutSuffix(path, "!")
			out[kind] = append(out[kind], leaf{name, secret})
		}
	}
	return out
}

// planted is a receiver of every integration, every field of it filled with a marker that names its path, plus fields
// no integration has.
func planted(t *testing.T) (yamlText string, kinds map[string][]leaf) {
	kinds = fields(t)
	delete(kinds, "global") // the global section is no integration
	rc := map[string]interface{}{"name": "all"}
	for kind, all := range kinds {
		one := map[string]interface{}{}
		for _, l := range all {
			parts := strings.Split(l.path, ".")
			m := one
			for _, p := range parts[:len(parts)-1] {
				next, ok := m[p].(map[string]interface{})
				if !ok {
					next = map[string]interface{}{}
					m[p] = next
				}
				m = next
			}
			marker := "MARK-" + l.path + "-END"
			switch name := parts[len(parts)-1]; name {
			case "responders":
				m[name] = []interface{}{map[string]interface{}{"name": marker, "id": marker, "x_new": "MARK-later-in-list-END"}}
			case "fields", "actions", "details", "headers", "attributes", "payload", "metadata", "custom_fields":
				m[name] = map[string]interface{}{"k": marker}
			default:
				m[name] = marker
			}
		}
		one["a_field_of_a_later_release"] = "MARK-later-END"
		one["new_block"] = map[string]interface{}{"token": "MARK-later-nested-END"}
		if h, ok := one["http_config"].(map[string]interface{}); ok {
			h["later_secret"] = "MARK-later-http-END"
		}
		rc[kind+"_configs"] = []interface{}{one}
	}
	b, err := yaml.Marshal(map[string]interface{}{"route": map[string]interface{}{"receiver": "all"}, "receivers": []interface{}{rc}})
	if err != nil {
		t.Fatal(err)
	}
	return string(b), kinds
}

// every integration is its own receiver's turn: the cap of one receiver is not what keeps a value out
func settingsByKind(t *testing.T, text string) map[string]Integration {
	t.Helper()
	var cfg amConfig
	if err := yaml.Unmarshal([]byte(text), &cfg); err != nil {
		t.Fatal(err)
	}
	out := map[string]Integration{}
	for key, v := range cfg.Receivers[0] {
		if key == "name" {
			continue
		}
		got, _ := receiverSettings(map[string]interface{}{key: v}, map[string]interface{}{}, redact.Options{Enabled: true})
		for _, in := range got {
			out[in.Kind] = in
		}
	}
	return out
}

func TestReceiverSettings_NoValueOutsideTheListedFieldsLeaves(t *testing.T) {
	text, kinds := planted(t)
	got := settingsByKind(t, text)
	if len(kinds) < 18 || len(got) != len(kinds) {
		t.Fatalf("every integration of Alertmanager's is listed: %d of %d", len(got), len(kinds))
	}
	secrets := 0
	for kind, all := range kinds {
		spec := integrationSettings[kind]
		values := map[string]bool{}
		for _, v := range append(append([]string{}, commonSettings.values...), spec.values...) {
			values[v] = true
		}
		in := got[kind]
		set := map[string]SetField{}
		for _, s := range in.Set {
			set[s.Field] = s
		}
		// what may carry a value: the listed values, and the paths of the *_file fields
		given, _ := json.Marshal(in.Values)
		rest := in
		rest.Values = nil
		rest.Set = append([]SetField{}, in.Set...)
		for i, s := range rest.Set {
			if strings.HasSuffix(s.Field, "_file") {
				rest.Set[i].Path = ""
			}
		}
		other, _ := json.Marshal(rest)
		if strings.Contains(string(other), "MARK-") || strings.Contains(string(given), "MARK-later") || strings.Contains(string(given), "x_new") || strings.Contains(string(given), "in-list") {
			t.Errorf("%s: a value outside the listed fields: %s %s", kind, given, other)
		}
		for _, l := range all {
			marker := "MARK-" + l.path + "-END"
			if strings.Contains(string(given), marker) && !values[l.path] {
				t.Errorf("%s: %s is not listed and is given", kind, l.path)
			}
			if !l.secret {
				continue
			}
			secrets++
			if values[l.path] || strings.Contains(string(given), marker) {
				t.Errorf("%s: the secret %s is given", kind, l.path)
			}
			// headers are free-form names, not reported at all; with an app token the api_url and the authorization are Alertmanager's
			filled := kind == "slack" && (l.path == "api_url" || strings.HasPrefix(l.path, "http_config.authorization."))
			if _, ok := set[l.path]; !ok && !strings.Contains(l.path, "header") && !filled {
				t.Errorf("%s: the secret %s is configured and not said to be", kind, l.path)
			}
		}
	}
	if secrets < 40 {
		t.Fatalf("only %d secret fields planted", secrets)
	}
}

// a listed name that Alertmanager's structs do not have is a typo that would give nothing
func TestReceiverSettings_EveryListedFieldIsOneOfAlertmanagers(t *testing.T) {
	_, kinds := planted(t)
	for kind, spec := range integrationSettings {
		have := map[string]bool{}
		for _, l := range kinds[kind] {
			have[l.path] = true
		}
		for _, name := range append(append([]string{}, spec.values...), spec.set...) {
			if !have[name] {
				t.Errorf("%s: %s is not a field", kind, name)
			}
		}
	}
}

const settingsConfig = `
global: {}
route:
  receiver: team
receivers:
  - name: team
    slack_configs:
      - channel: "#alerts"
        api_url: <secret>
        send_resolved: true
      - channel: "#other"
        api_url_file: /etc/am/slack
        http_config:
          authorization: {type: Bearer, credentials_file: /etc/am/token}
    webhook_configs:
      - url: https://hook.example/T0KEN
`

func routingOf(t *testing.T, on string) RoutingResult {
	t.Helper()
	t.Setenv("AI_ALERT_ROUTING", on)
	res, err := fakeStatus(t, settingsConfig).Routing(context.Background(), "alpha", Query{Settings: true})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func TestRouting_SettingsSayWhereAndHowNotTheSecret(t *testing.T) {
	b, _ := json.Marshal(routingOf(t, "true").Receivers[0])
	want := `{"name":"team","kinds":["slack","webhook"],"routes":1,"settings":[` +
		`{"kind":"slack","values":{"channel":"#alerts","send_resolved":true},"set":[{"field":"api_url","from":"inline"}]},` +
		`{"kind":"slack","values":{"channel":"#other","http_config.authorization.type":"Bearer"},"auth":"authorization",` +
		`"set":[{"field":"api_url_file","from":"file","path":"/etc/am/slack"},{"field":"http_config.authorization.credentials_file","from":"file","path":"/etc/am/token"}]},` +
		`{"kind":"webhook","set":[{"field":"url","from":"inline"}]}]}`
	if string(b) != want {
		t.Fatalf("\n%s\n%s", b, want)
	}
}

func TestRouting_WithoutTheSwitchNoSettingIsRead(t *testing.T) {
	b, _ := json.Marshal(routingOf(t, "").Receivers[0])
	if string(b) != `{"name":"team","kinds":["slack","webhook"],"routes":1}` {
		t.Fatalf("%s", b)
	}
}

func TestReceiverSettings_AreCapped(t *testing.T) {
	var items []interface{}
	for i := 0; i < 9; i++ {
		items = append(items, map[string]interface{}{"channel": fmt.Sprint("#", i, strings.Repeat("x", 500))})
	}
	got, omitted := receiverSettings(map[string]interface{}{"slack_configs": items}, map[string]interface{}{}, redact.Options{Enabled: true})
	if len(got) != maxReceiverIntegrations || omitted != 4 || len(got[0].Values["channel"].(string)) > maxRoutingValue+4 {
		t.Fatalf("%d %d", len(got), omitted)
	}
}

// a value of a listed field that holds a URL or a credential still does not leave
func TestReceiverSettings_AListedFieldStillGoesThroughTheMasks(t *testing.T) {
	got, _ := receiverSettings(map[string]interface{}{"slack_configs": []interface{}{map[string]interface{}{
		"channel": "https://hooks.example/S3CRETPATH", "username": "Authorization: Bearer abcdefghijklmnop1234"}}}, map[string]interface{}{}, redact.Options{Enabled: true})
	b, _ := json.Marshal(got)
	out := string(b)
	if strings.Contains(out, "S3CRETPATH") || strings.Contains(out, "abcdefghijklmnop1234") {
		t.Fatalf("%s", out)
	}
}

// a key typed where a name, a type or a file goes is not given: those fields are given in their shape only
func TestReceiverSettings_AKeyInANameTypeOrFileFieldIsNotGiven(t *testing.T) {
	webhook := func(httpConfig map[string]interface{}) map[string]interface{} {
		return map[string]interface{}{"http_config": httpConfig}
	}
	got, _ := receiverSettings(map[string]interface{}{
		"webhook_configs": []interface{}{
			webhook(map[string]interface{}{"basic_auth": map[string]interface{}{"username": "sk_live_FAKEuser0001"}}),
			webhook(map[string]interface{}{"authorization": map[string]interface{}{"type": "GenieKey FAKEkey0002"}}),
		},
		"email_configs": []interface{}{map[string]interface{}{"auth_username": "1f2e3d4c-FAKE-0003", "auth_identity": "glsa_FAKE0004",
			"smarthost": "user:FAKE0005@mail.example:25", "to": "FAKE0006"}},
		"telegram_configs": []interface{}{map[string]interface{}{"bot_token_file": "123456789:FAKE0007", "chat_id": "FAKE0008"}},
		"opsgenie_configs": []interface{}{map[string]interface{}{"responders": []interface{}{map[string]interface{}{"username": "FAKE0009", "type": "user"}}}},
	}, map[string]interface{}{}, redact.Options{Enabled: true})
	b, _ := json.Marshal(got)
	if strings.Contains(string(b), "FAKE") {
		t.Fatalf("%s", b)
	}
	for _, said := range []string{`"field":"http_config.basic_auth.username"`, `"field":"http_config.authorization.type"`, `"field":"auth_username"`,
		`"field":"auth_identity"`, `"field":"smarthost"`, `"field":"to"`, `"field":"chat_id"`, `{"field":"bot_token_file","from":"file"}`, `{"field":"responders[0].username","from":"inline","why":`} {
		if !strings.Contains(string(b), said) {
			t.Errorf("not said to be set: %s in %s", said, b)
		}
	}
}

func TestReceiverSettings_ShapedValuesAreGiven(t *testing.T) {
	got, _ := receiverSettings(map[string]interface{}{
		"email_configs": []interface{}{map[string]interface{}{"to": "a@example.com, b@example.com", "from": "am@example.com",
			"auth_username": "am@example.com", "smarthost": "smtp.example.com:587", "hello": "localhost"}},
		"webhook_configs": []interface{}{map[string]interface{}{"timeout": "0s", "max_alerts": 0,
			"http_config": map[string]interface{}{"authorization": map[string]interface{}{"type": "Bearer"}}}},
	}, map[string]interface{}{}, redact.Options{Enabled: true})
	b, _ := json.Marshal(got)
	want := `[{"kind":"email","values":{"auth_username":"am@example.com","from":"am@example.com","hello":"localhost","smarthost":"smtp.example.com:587",` +
		`"to":"a@example.com, b@example.com"}},{"kind":"webhook","values":{"http_config.authorization.type":"Bearer"},"auth":"authorization"}]`
	if string(b) != want {
		t.Fatalf("\n%s\n%s", b, want)
	}
}

// A list of addresses, a chat id, an ARN and a file path are given only in their own forms; other text in those fields
// is only said to be set.
func TestReceiverSettings_AddressesArnsAndPathsKeepTheirForms(t *testing.T) {
	for _, c := range []struct {
		field, value string
		given        bool
	}{
		{"to", "a@example.com", true},
		{"to", "Ops Team <ops@example.com>, b@example.com", true},
		{"to", "{{ .CommonLabels.team }}@example.com", true},
		{"to", "{{ .CommonAnnotations.to }}", true},
		{"to", "user:FAKE@mail.example.com", false},
		{"to", "@FAKE", false},
		{"from", "FAKE <not-an-address>", false},
		{"chat_id", "-100123", true},
		{"chat_id", "@FAKE", false},
		{"topic_arn", "arn:aws:sns:ap-northeast-2:000000000000:ops-alerts", true},
		{"topic_arn", "arn:aws:sns:{{ .CommonLabels.region }}:000000000000:ops", true},
		{"topic_arn", "arn: FAKE free text", false},
		{"topic_arn", "arn:FAKE", false},
		{"bot_token_file", "/etc/am/secrets/token", true},
		{"bot_token_file", "./secrets/token", true},
		{"bot_token_file", "RkFLRQ/FAKEbase64==", false},
		{"bot_token_file", "hooks.slack.com/services/FAKE", false},
		{"bot_token_file", "/RkFLRQ+FAKE=", false},
	} {
		kind := map[string]string{"to": "email", "from": "email", "chat_id": "telegram", "bot_token_file": "telegram", "topic_arn": "sns"}[c.field]
		got, _ := receiverSettings(map[string]interface{}{kind + "_configs": []interface{}{map[string]interface{}{c.field: c.value}}}, map[string]interface{}{}, redact.Options{})
		var shown bool
		if _, ok := got[0].Values[c.field]; ok {
			shown = true
		}
		for _, s := range got[0].Set {
			shown = shown || (s.Field == c.field && s.Path != "")
		}
		if shown != c.given {
			t.Errorf("%s %q: given %v, want %v (%+v)", c.field, c.value, shown, c.given, got[0])
		}
	}
}

// the URLs Alertmanager fills into a receiver that names none are not said to be set, nor its default templates
func TestReceiverSettings_WhatAlertmanagerFillsInIsLeftOut(t *testing.T) {
	rc := map[string]interface{}{}
	for key, one := range map[string]map[string]interface{}{
		"pagerduty":  {"url": "https://events.pagerduty.com/v2/enqueue", "severity": "error", "class": `{{ template "pagerduty.default.class" . }}`},
		"opsgenie":   {"api_url": "https://api.opsgenie.com/"},
		"wechat":     {"api_url": "https://qyapi.weixin.qq.com/cgi-bin/"},
		"victorops":  {"api_url": "https://alert.victorops.com/integrations/generic/20131114/alert/"},
		"telegram":   {"api_url": "https://api.telegram.org"},
		"webex":      {"api_url": "https://webexapis.com/v1/messages"},
		"rocketchat": {"api_url": "https://open.rocket.chat/"},
		"slack":      {"app_url": "https://slack.com/api/chat.postMessage", "app_token": "<secret>", "api_url": "<secret>"},
	} {
		rc[key+"_configs"] = []interface{}{one}
		got, _ := receiverSettings(map[string]interface{}{key + "_configs": rc[key+"_configs"]}, map[string]interface{}{}, redact.Options{Enabled: true})
		b, _ := json.Marshal(got)
		if strings.Contains(string(b), "url") || strings.Contains(string(b), "template") {
			t.Errorf("%s: %s", key, b)
		}
	}
	// one written over the default is said
	got, _ := receiverSettings(map[string]interface{}{"pagerduty_configs": []interface{}{map[string]interface{}{"url": "https://pd.example/x"}}}, map[string]interface{}{}, redact.Options{})
	if b, _ := json.Marshal(got); !strings.Contains(string(b), `{"field":"url","from":"inline"}`) {
		t.Fatalf("%s", b)
	}
}

// a key id and a phone number are not secret types, and are not given
func TestReceiverSettings_AKeyIDAndAPhoneNumberAreSetOnly(t *testing.T) {
	got, _ := receiverSettings(map[string]interface{}{"sns_configs": []interface{}{map[string]interface{}{"phone_number": "+10000000000",
		"sigv4": map[string]interface{}{"access_key": "FAKEKEYID"}}}}, map[string]interface{}{}, redact.Options{})
	b, _ := json.Marshal(got)
	if strings.Contains(string(b), "FAKEKEYID") || strings.Contains(string(b), "+1000") || !strings.Contains(string(b), `"field":"sigv4.access_key"`) {
		t.Fatalf("%s", b)
	}
}

// personal data is tool-server's to mask, over the whole answer: here two addresses stay two
func TestRouting_AddressesAreNotMaskedOneByOne(t *testing.T) {
	t.Setenv("REDACTION_PII", "true")
	t.Setenv("AI_ALERT_ROUTING", "true")
	res, err := fakeStatus(t, "route: {receiver: a}\nreceivers:\n  - name: a\n    email_configs: [{to: first@example.com, from: am@example.com}]\n").
		Routing(context.Background(), "alpha", Query{Settings: true})
	b, _ := json.Marshal(res.Receivers)
	if err != nil || !strings.Contains(string(b), "first@example.com") || !strings.Contains(string(b), "am@example.com") {
		t.Fatalf("%v %s", err, b)
	}
}

// the screen's read does not ask for settings and gets the names and kinds it got before, also after a read that did
func TestRouting_AReadThatDoesNotAskHasNoSettings(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	s := fakeStatus(t, settingsConfig)
	asked, err := s.Routing(context.Background(), "alpha", Query{Settings: true})
	plain, perr := s.Routing(context.Background(), "alpha", Query{})
	again, aerr := s.Routing(context.Background(), "alpha", Query{Settings: true})
	b, _ := json.Marshal(plain.Receivers)
	if err != nil || perr != nil || aerr != nil || string(b) != `[{"name":"team","kinds":["slack","webhook"],"routes":1}]` ||
		len(asked.Receivers[0].Settings) != 3 || len(again.Receivers[0].Settings) != 3 {
		t.Fatalf("%v %v %v %s", err, perr, aerr, b)
	}
}
