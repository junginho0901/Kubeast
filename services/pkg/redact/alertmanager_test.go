package redact

import (
	"encoding/json"
	"strings"
	"testing"
)

const amConfig = `global:
  resolve_timeout: 5m
  slack_api_url: http://global.example.invalid/hook-g1
route:
  receiver: team-a
receivers:
- name: team-a
  webhook_configs:
  - url: http://hooks.example.invalid/path-w1
    send_resolved: true
    http_config:
      authorization:
        type: Bearer
        credentials: cred-w2
  slack_configs:
  - api_url: http://slack.example.invalid/path-s1
    channel: '#ops'
- name: team-b
  pagerduty_configs:
  - routing_key: rk-p1
    service_key: sk-p2
    url: http://pd.example.invalid/path-p3
  telegram_configs:
  - bot_token: bt-t1
    chat_id: 123
  email_configs:
  - to: ops@example.invalid
    auth_password: ap-e1
`

var amSecrets = []string{"path-w1", "cred-w2", "path-s1", "rk-p1", "sk-p2", "path-p3", "bt-t1", "ap-e1", "hook-g1"}

var amVisible = []string{"name: team-a", "name: team-b", "webhook_configs:", "slack_configs:", "pagerduty_configs:",
	"url: <secret>", "api_url: <secret>", "routing_key: <secret>", "bot_token: <secret>", "credentials: <secret>",
	"send_resolved: true", "type: Bearer", "channel: '#ops'", "chat_id: 123", "to: ops@example.invalid", "resolve_timeout: 5m"}

func checkAM(t *testing.T, path, out string) {
	t.Helper()
	for _, v := range amSecrets {
		if strings.Contains(out, v) {
			t.Errorf("%s: %q still present:\n%s", path, v, out)
		}
	}
	for _, v := range amVisible {
		if !strings.Contains(out, v) {
			t.Errorf("%s: %q missing:\n%s", path, v, out)
		}
	}
}

func indentBlock(s, pad string) string {
	lines := strings.Split(strings.TrimRight(s, "\n"), "\n")
	for i, l := range lines {
		lines[i] = pad + l
	}
	return strings.Join(lines, "\n")
}

func TestAlertmanagerConfigYAML(t *testing.T) {
	in := "apiVersion: v1\nkind: ConfigMap\ndata:\n  alertmanager.yml: |\n" + indentBlock(amConfig, "    ") + "\nmetadata:\n  name: am\n"
	out, st := Text(in, on())
	checkAM(t, "yaml", out)
	if !strings.Contains(out, "name: am") || st.Kinds["alertmanager"] == 0 {
		t.Errorf("stats %+v\n%s", st, out)
	}
}

func TestAlertmanagerConfigDescribe(t *testing.T) {
	in := "Name:         am\nNamespace:    mon\n\nData\n====\nalertmanager.yml:\n----\n" + amConfig + "\nBinaryData\n====\n\nEvents:  <none>\n"
	out, _ := Text(in, on())
	checkAM(t, "describe", out)
	if !strings.Contains(out, "Events:  <none>") {
		t.Errorf("trailer lost:\n%s", out)
	}
}

func TestAlertmanagerConfigJSONMultiLineString(t *testing.T) {
	obj := map[string]any{
		"apiVersion": "v1", "kind": "ConfigMap",
		"metadata": map[string]any{"name": "am"},
		"data":     map[string]any{"alertmanager.yml": amConfig, "other": "plain"},
	}
	raw, _ := json.MarshalIndent(obj, "", "  ")
	out, st, ok := JSONNumbered(string(raw), on(), nil)
	if !ok {
		t.Fatal("not json")
	}
	if st.Kinds["alertmanager"] == 0 {
		t.Errorf("stats %+v", st)
	}
	var back map[string]any
	if err := json.Unmarshal([]byte(out), &back); err != nil {
		t.Fatalf("output is not JSON: %v\n%s", err, out)
	}
	data := back["data"].(map[string]any)
	checkAM(t, "json", data["alertmanager.yml"].(string))
	if data["other"] != "plain" {
		t.Errorf("other value changed: %v", data["other"])
	}
}

func TestAlertmanagerRuleLeavesOtherTextAlone(t *testing.T) {
	// a url outside receivers/global, and a receivers list with no *_configs, stay as they are
	in := "route:\n  receiver: a\nlinks:\n  url: http://docs.example.invalid/x\nreceivers:\n- name: a\n"
	out, _ := Text(in, on())
	if out != in {
		t.Errorf("changed:\n%s", out)
	}
	in2 := "ingress:\n  url: http://svc.example.invalid/x\n  foo_configs:\n  - url: http://svc.example.invalid/y\n"
	if out, _ := Text(in2, on()); out != in2 {
		t.Errorf("non-alertmanager text changed:\n%s", out)
	}
}
