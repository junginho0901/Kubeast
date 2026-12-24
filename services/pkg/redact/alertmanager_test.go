package redact

import (
	"encoding/json"
	"reflect"
	"strings"
	"syscall"
	"testing"
	"time"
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
	"url: " + alertmanagerPlaceholder, "api_url: " + alertmanagerPlaceholder, "routing_key: " + alertmanagerPlaceholder,
	"bot_token: " + alertmanagerPlaceholder, "credentials: " + alertmanagerPlaceholder,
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

// Every placeholder starts with `<REDACTED:`: the Helm keep and the write refusals know no other start.
func TestAlertmanagerPlaceholderStartsLikeEveryOther(t *testing.T) {
	if !strings.HasPrefix(alertmanagerPlaceholder, "<REDACTED:") {
		t.Fatalf("placeholder %q does not start with <REDACTED:", alertmanagerPlaceholder)
	}
	out, _ := Text(amConfig, on())
	if n, m := strings.Count(out, "<"), strings.Count(out, "<REDACTED:"); n == 0 || n != m {
		t.Errorf("%d placeholders start with < and %d with <REDACTED::\n%s", n, m, out)
	}
}

// Alertmanager's own `<secret>` is rewritten and is not a value this rule masked, so the count stays 0.
func TestAlertmanagerOwnMarkIsRewrittenAndNotCounted(t *testing.T) {
	in := "receivers:\n- name: a\n  webhook_configs:\n  - url: <secret>\n  slack_configs: [{api_url: <secret>}]\n"
	out, st := Text(in, on())
	if strings.Contains(out, "<secret>") || strings.Count(out, alertmanagerPlaceholder) != 2 || st.Kinds["alertmanager"] != 0 {
		t.Errorf("stats %+v\n%s", st, out)
	}
	obj := map[string]any{"receivers": []any{map[string]any{"name": "a", "webhook_configs": []any{map[string]any{"url": "<secret>"}}}}}
	got, st2 := Object(obj, on())
	if s := got.(map[string]any)["receivers"].([]any)[0].(map[string]any)["webhook_configs"].([]any)[0].(map[string]any)["url"]; s != alertmanagerPlaceholder || st2.Kinds["alertmanager"] != 0 {
		t.Errorf("got %v stats %+v", s, st2)
	}
}

// A last-applied annotation that opens an object but is not whole JSON (cut by an output limit) goes whole.
func TestLastAppliedThatIsNotWholeJSONIsMaskedWhole(t *testing.T) {
	cut := `{"apiVersion":"v1","data":{"alertmanager.yml":"receivers:\n- name: a\n  webhook_configs:\n  - url: http://a.example.invalid/w1\n"},"kind":"Conf`
	obj := map[string]any{"kind": "ConfigMap", "metadata": map[string]any{"name": "am", "annotations": map[string]any{lastAppliedName: cut, "other": "plain"}}}
	got, _ := Object(obj, on())
	anno := got.(map[string]any)["metadata"].(map[string]any)["annotations"].(map[string]any)
	if anno[lastAppliedName] != secretPlaceholder || anno["other"] != "plain" {
		t.Errorf("got %v", anno)
	}
	whole := map[string]any{"kind": "Service", "metadata": map[string]any{"name": "s", "annotations": map[string]any{lastAppliedName: `{"kind":"Service","metadata":{"name":"s"}}`}}}
	got, _ = Object(whole, on())
	if got.(map[string]any)["metadata"].(map[string]any)["annotations"].(map[string]any)[lastAppliedName] != `{"kind":"Service","metadata":{"name":"s"}}` {
		t.Errorf("a whole copy changed: %v", got)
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

func TestAlertmanagerFlowForms(t *testing.T) {
	in := "receivers:\n" +
		"- name: a\n" +
		"  webhook_configs:\n" +
		"  - {url: 'http://f.example.invalid/path-f1', send_resolved: true}\n" +
		"- name: b\n" +
		"  slack_configs: [{api_url: http://f.example.invalid/path-f2, channel: '#ops'}, {\"url\": \"http://f.example.invalid/path-f3\"}]\n" +
		"- name: c\n" +
		"  webhook_configs:\n" +
		"  - url: x\n" +
		"    http_config: {authorization: {credentials: cred-f4}}\n" +
		"route:\n  receiver: a\n"
	out, st := Text(in, on())
	for _, v := range []string{"path-f1", "path-f2", "path-f3", "cred-f4"} {
		if strings.Contains(out, v) {
			t.Errorf("%q still present:\n%s", v, out)
		}
	}
	for _, v := range []string{"name: a", "name: b", "name: c", "send_resolved: true", "channel: '#ops'", "slack_configs: [", "receiver: a"} {
		if !strings.Contains(out, v) {
			t.Errorf("%q missing:\n%s", v, out)
		}
	}
	if st.Kinds["alertmanager"] != 5 {
		t.Errorf("stats %+v", st)
	}
}

func TestAlertmanagerBlockScalarValue(t *testing.T) {
	in := "receivers:\n- name: a\n  webhook_configs:\n  - url: >-\n      http://b.example.invalid/\n      path-b1\n    send_resolved: true\n  - url: |\n      http://b.example.invalid/path-b2\n\n- name: z\n"
	out, _ := Text(in, on())
	if strings.Contains(out, "path-b") || strings.Contains(out, "b.example") {
		t.Errorf("block value still present:\n%s", out)
	}
	want := "receivers:\n- name: a\n  webhook_configs:\n  - url: <REDACTED:alertmanager_secret>\n    send_resolved: true\n  - url: <REDACTED:alertmanager_secret>\n\n- name: z\n"
	if out != want {
		t.Errorf("got:\n%s\nwant:\n%s", out, want)
	}
}

func TestAlertmanagerOperatorCRDCamelCase(t *testing.T) {
	in := "apiVersion: monitoring.coreos.com/v1alpha1\nkind: AlertmanagerConfig\nspec:\n  receivers:\n  - name: team-a\n    webhookConfigs:\n    - url: http://c.example.invalid/path-c1\n      sendResolved: true\n    slackConfigs:\n    - apiURL:\n        name: slack-secret\n        key: url\n      channel: '#ops'\n    pagerdutyConfigs:\n    - routingKey:\n        name: pd\n        key: rk\n      url: http://c.example.invalid/path-c2\n  route:\n    receiver: team-a\n"
	out, _ := Text(in, on())
	if strings.Contains(out, "path-c") {
		t.Errorf("still present:\n%s", out)
	}
	for _, v := range []string{"name: team-a", "webhookConfigs:", "url: <REDACTED:alertmanager_secret>", "sendResolved: true", "name: slack-secret", "key: url", "channel: '#ops'", "receiver: team-a"} {
		if !strings.Contains(out, v) {
			t.Errorf("%q missing:\n%s", v, out)
		}
	}
}

func TestAlertmanagerReceiverWrittenWholeInFlowForm(t *testing.T) {
	in := "receivers:\n- {name: a, webhook_configs: [{url: 'http://w.example.invalid/path-w1'}], email_configs: [{to: x@example.invalid, auth_password: ap-w2}]}\nroute:\n  receiver: a\n"
	out, _ := Text(in, on())
	if strings.Contains(out, "path-w1") || strings.Contains(out, "ap-w2") {
		t.Errorf("still present:\n%s", out)
	}
	if !strings.Contains(out, "name: a") || !strings.Contains(out, "to: x@example.invalid") || !strings.Contains(out, "receiver: a") {
		t.Errorf("kept words lost:\n%s", out)
	}
}

func TestAlertmanagerConfigAsJSONObject(t *testing.T) {
	// the operator's resource (camelCase) and a configuration written as JSON, both as JSON objects
	for name, in := range map[string]string{
		"crd": `{"apiVersion":"monitoring.coreos.com/v1alpha1","kind":"AlertmanagerConfig","spec":{"route":{"receiver":"a"},"receivers":[{"name":"a","webhookConfigs":[{"url":"http://j.example.invalid/path-j1","sendResolved":true,"httpConfig":{"authorization":{"credentials":{"name":"s","key":"k"}}}}],"slackConfigs":[{"apiURL":{"name":"s","key":"u"},"channel":"#ops"}]}]}}`,
		"am":  `{"global":{"slack_api_url":"http://j.example.invalid/path-j2","resolve_timeout":"5m"},"route":{"receiver":"a"},"receivers":[{"name":"a","webhook_configs":[{"url":"http://j.example.invalid/path-j3"}]},{"name":"b","pagerduty_configs":[{"routing_key":"rk-j4","url":"http://j.example.invalid/path-j5"}]}]}`,
	} {
		out, st, ok := JSONNumbered(in, on(), nil)
		if !ok {
			t.Fatalf("%s: not json", name)
		}
		if strings.Contains(out, "path-j") || strings.Contains(out, "rk-j4") {
			t.Errorf("%s: still present:\n%s", name, out)
		}
		var back any
		if err := json.Unmarshal([]byte(out), &back); err != nil {
			t.Errorf("%s: not JSON: %v", name, err)
		}
		for _, v := range []string{`"name":"a"`, `"channel":"#ops"`, `"receiver":"a"`, `"resolve_timeout":"5m"`, `"sendResolved":true`} {
			if strings.Contains(in, v) && !strings.Contains(out, v) {
				t.Errorf("%s: %s lost:\n%s", name, v, out)
			}
		}
		if st.Kinds["alertmanager"] == 0 {
			t.Errorf("%s: stats %+v", name, st)
		}
	}
	// a url outside receivers and global stays
	other := `{"links":{"url":"http://k.example.invalid/x"},"items":[{"webhook_configs":[{"url":"http://k.example.invalid/y"}]}]}`
	if out, _, _ := JSONNumbered(other, on(), nil); out != other {
		t.Errorf("changed:\n%s", out)
	}
}

func TestAlertmanagerHeaderSecretsAsJSONText(t *testing.T) {
	in := `{"receivers":[{"name":"a","webhook_configs":[{"http_config":{"http_headers":{"X-Api-Key":{"secrets":["fake-h1","fake-h2"],"values":["shown-1"],"files":["/etc/am/header"]}}}}]}],"extra":{"secrets":["shown-2"]}}`
	out, st, ok := JSONNumbered(in, on(), nil)
	want := strings.NewReplacer(`"fake-h1"`, `"`+alertmanagerPlaceholder+`"`, `"fake-h2"`, `"`+alertmanagerPlaceholder+`"`).Replace(in)
	if !ok || out != want || st.Kinds["alertmanager"] != 2 {
		t.Errorf("ok %v stats %+v\n%s", ok, st, out)
	}
}

// proxy_connect_header, event_recorder and tracing are read in JSON text and decoded objects as in YAML.
func TestAlertmanagerOtherSecretsAsJSON(t *testing.T) {
	in := `{"receivers":[{"name":"a","webhook_configs":[{"http_config":{"proxy_connect_header":{"X-A":["fake-e1"]}}}]}],"event_recorder":{"webhook_outputs":[{"url":"http://events.example.invalid/x"}]},"tracing":{"endpoint":"otel.example.invalid:4317","http_headers":{"X-B":{"secrets":["fake-e2"]}}}}`
	want := strings.NewReplacer(`"fake-e1"`, `"`+alertmanagerPlaceholder+`"`, `"fake-e2"`, `"`+alertmanagerPlaceholder+`"`,
		`"http://events.example.invalid/x"`, `"`+alertmanagerPlaceholder+`"`).Replace(in)
	out, st, ok := JSONNumbered(in, on(), nil)
	if !ok || out != want || st.Kinds["alertmanager"] != 3 {
		t.Errorf("ok %v stats %+v\n%s", ok, st, out)
	}
	var v, w any
	if err := json.Unmarshal([]byte(in), &v); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(want), &w); err != nil {
		t.Fatal(err)
	}
	if got, _ := Object(v, on()); !reflect.DeepEqual(got, w) {
		t.Errorf("object: %v", got)
	}
}

// A text a person can store (lists that never close, many keys on one line) is read once, not once per key. The bound is
// far above what one pass takes and far below what a pass per key took (31 s).
func TestAlertmanagerHeaderSecretsLongInput(t *testing.T) {
	// inputs(2) are half as long as inputs(1). A text read in linear time takes about twice as long at twice the length and
	// one read in square time four times; the ratio holds on a busy machine, where a limit in seconds does not.
	inputs := func(k int) map[string]string {
		return map[string]string{
			"unclosed lists":       "receivers:\n  http_headers:\n" + strings.Repeat("    X:\n      secrets: [\n", 40000/k),
			"closed lists":         "receivers:\n  http_headers:\n" + strings.Repeat("    X:\n      secrets: [a]\n", 40000/k),
			"many keys on a line":  "receivers:\n  http_headers: {" + strings.Repeat("secrets: [a], ", 70000/k) + "}\n",
			"many unclosed quotes": "receivers:\n  http_headers: {" + strings.Repeat("secrets: ['a, ", 70000/k) + "}\n",
			"unclosed proxy lists": "receivers:\n  proxy_connect_header:\n" + strings.Repeat("    X: [\n", 100000/k),
			"many proxy collections on a line": "receivers:\n  a: {" +
				strings.Repeat("proxy_connect_header: {X: [a]}, ", 30000/k) + "}\n",
			"quoted items that never close": "receivers:\n  http_headers:\n" + strings.Repeat("    secrets:\n    - \"a\n", 50000/k),
			"commented lines":               "receivers:\n" + strings.Repeat("    # secrets: [a, {url: b}, c: d\n", 30000/k),
			"blanks in front of a mark":     "receivers:\n  http_headers:\n" + strings.Repeat(" ", 200000/k) + "password: abc x <REDACTED:a>\n",
			"dashes in front of a mark":     "receivers:\n  http_headers:\n" + strings.Repeat("- ", 100000/k) + "x <REDACTED:a>\n",
			"a line of hashes":              "receivers:\n  http_headers:\n    " + strings.Repeat("#", 200000/k) + "x\n",
			"dashes as a secrets value":     "receivers:\n  http_headers:\n    secrets: " + strings.Repeat("- ", 100000/k) + "\n",
			"header maps that never close":  "receivers:\n  http_headers:\n" + strings.Repeat("    X: {secrets: [\n", 10000/k),
			"brackets behind anchors":       "receivers:\n  http_headers:\n    x " + strings.Repeat("&[ ", 100000/k) + "\n",
			"brackets behind tags":          "receivers:\n  http_headers:\n    x " + strings.Repeat("!{ ", 100000/k) + "\n",
			"commas and brackets after blanks": "receivers:\n  http_headers:\n" + strings.Repeat(" ", 150000/k) + "a" +
				strings.Repeat(",[", 75000/k) + "\n",
			"blanks after a mark": "receivers:\n  http_headers:\n    x: <REDACTED:a>" + strings.Repeat(" ", 300000/k) + "y\n",
		}
	}
	// CPU time of this process, so what else runs on the machine counts little; short and long are read in turn, and only a
	// text that is over the ratio every time fails.
	cpu := func() time.Duration {
		var u syscall.Rusage
		if err := syscall.Getrusage(syscall.RUSAGE_SELF, &u); err != nil {
			t.Fatal(err)
		}
		return time.Duration(u.Utime.Nano() + u.Stime.Nano())
	}
	read := func(in string) time.Duration {
		start := cpu()
		var st Stats
		maskAlertmanagerConfig(in+"_configs:\n", &st)
		return cpu() - start
	}
	half := inputs(2)
	for name, in := range inputs(1) {
		var short, long time.Duration
		linear := false
		for i := 0; i < 5 && !linear; i++ {
			short, long = read(half[name]), read(in)
			linear = long <= 3*short+100*time.Millisecond
		}
		if !linear {
			t.Errorf("%s: %d characters took %v, half as many %v", name, len(in), long, short)
		}
	}
}

// Line ends of a CRLF text stay where they were.
func TestAlertmanagerHeaderSecretsKeepCRLF(t *testing.T) {
	in := "receivers:\r\n- name: a\r\n  webhook_configs:\r\n  - http_config:\r\n      http_headers:\r\n        K:\r\n          secrets: [fake-h1,\r\n            fake-h2]\r\n        L:\r\n          secrets:\r\n          - fake-h3\r\n"
	want := "receivers:\r\n- name: a\r\n  webhook_configs:\r\n  - http_config:\r\n      http_headers:\r\n        K:\r\n          secrets: [" + alertmanagerPlaceholder + "]\r\n        L:\r\n          secrets:\r\n          - " + alertmanagerPlaceholder + "\r\n"
	if out, _ := Text(in, on()); out != want {
		t.Errorf("got %q", out)
	}
}

// lastAppliedOf is what kubectl apply keeps in the annotation: the whole ConfigMap as one line of JSON.
func lastAppliedOf(t *testing.T) string {
	t.Helper()
	obj := map[string]any{
		"apiVersion": "v1", "kind": "ConfigMap",
		"metadata": map[string]any{"name": "am"},
		"data":     map[string]any{"alertmanager.yml": amConfig},
	}
	raw, err := json.Marshal(obj)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw) + "\n"
}

func TestLastAppliedCopyInYAMLText(t *testing.T) {
	la := lastAppliedOf(t)
	for name, in := range map[string]string{
		"block":  "apiVersion: v1\ndata:\n  alertmanager.yml: |\n" + indentBlock(amConfig, "    ") + "\nkind: ConfigMap\nmetadata:\n  annotations:\n    kubectl.kubernetes.io/last-applied-configuration: |\n      " + strings.TrimSpace(la) + "\n  name: am\n",
		"quoted": "metadata:\n  annotations:\n    kubectl.kubernetes.io/last-applied-configuration: '" + strings.ReplaceAll(strings.TrimSpace(la), "'", "''") + "'\n  name: am\n",
	} {
		out, st := Text(in, on())
		for _, v := range amSecrets {
			if strings.Contains(out, v) {
				t.Errorf("%s: %q still present:\n%s", name, v, out)
			}
		}
		if !strings.Contains(out, "name: am") || !strings.Contains(out, "last-applied-configuration:") || st.Kinds["alertmanager"] == 0 {
			t.Errorf("%s: kept words or stats off: %+v\n%s", name, st, out)
		}
	}
}

func TestLastAppliedCopyInJSONObjectAndDecodedObject(t *testing.T) {
	la := lastAppliedOf(t)
	obj := map[string]any{"kind": "ConfigMap", "metadata": map[string]any{"name": "am", "annotations": map[string]any{lastAppliedName: la, "other": "plain"}}}
	raw, _ := json.Marshal(obj)
	out, _, ok := JSONNumbered(string(raw), on(), nil)
	if !ok {
		t.Fatal("not json")
	}
	if strings.Contains(out, "path-w1") || strings.Contains(out, "rk-p1") || strings.Contains(out, "bt-t1") {
		t.Errorf("json: still present:\n%s", out)
	}
	var back map[string]any
	if err := json.Unmarshal([]byte(out), &back); err != nil {
		t.Fatalf("not JSON: %v", err)
	}
	anno := back["metadata"].(map[string]any)["annotations"].(map[string]any)
	if anno["other"] != "plain" || !strings.Contains(anno[lastAppliedName].(string), `"name":"am"`) {
		t.Errorf("annotations: %v", anno)
	}
	// Object: a decoded value, as the Helm values screen and the last-applied reader hold it
	var dec map[string]any
	_ = json.Unmarshal(raw, &dec)
	res, st := Object(dec, on())
	text, _ := json.Marshal(res)
	if strings.Contains(string(text), "path-w1") || strings.Contains(string(text), "rk-p1") || st.Kinds["alertmanager"] == 0 {
		t.Errorf("Object: still present or uncounted %+v:\n%s", st, text)
	}
	crd := map[string]any{"spec": map[string]any{"receivers": []any{map[string]any{"name": "a", "webhookConfigs": []any{map[string]any{"url": "http://j.example.invalid/path-j1", "sendResolved": true}}}}}}
	res, _ = Object(crd, on())
	text, _ = json.Marshal(res)
	if strings.Contains(string(text), "path-j1") || !strings.Contains(string(text), `"sendResolved":true`) {
		t.Errorf("Object CRD: %s", text)
	}
}

func TestAlertmanagerDoesNotCountAValueTheKeyRuleMasked(t *testing.T) {
	in := "receivers:\n- name: a\n  email_configs:\n  - to: x@example.invalid\n    auth_password: ap-1\n"
	out, st := Text(in, on())
	if strings.Contains(out, "ap-1") {
		t.Errorf("present:\n%s", out)
	}
	if st.Kinds["alertmanager"] != 0 || st.Kinds["key_name"] != 1 {
		t.Errorf("counted twice: %+v", st)
	}
}
