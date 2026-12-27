package helm

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"reflect"
	"strings"
	"testing"

	"sigs.k8s.io/yaml"
)

// secretShapes are header secrets as they are written: short, cookies, digests, over several lines, long with spaces.
func secretShapes(mark string) []string {
	return []string{
		mark,
		"Bearer " + mark + strings.Repeat("a1", 30),
		"session=" + mark + strings.Repeat("Ab3", 40) + "; path=/x; HttpOnly",
		`Digest username="` + mark + `", realm="alerts", nonce="` + strings.Repeat("9f", 40) + `", uri="/v1/hook"`,
		mark + "\nsecond-line-of-" + mark,
		mark + " with a space: and a colon # and a hash",
		"'" + mark + "' and \"quotes\" [a] {b}",
		"- " + mark,
		strings.Repeat(mark+" ", 12),
	}
}

type alertValues struct {
	r       *rand.Rand
	secrets []string
}

// token is a secret of one word, which the encoder keeps on its key's line.
func (a *alertValues) token() string {
	mark := fmt.Sprintf("SEC%dz", len(a.secrets))
	a.secrets = append(a.secrets, mark)
	return mark
}

// secret is a header's secret in any of its shapes.
func (a *alertValues) secret() string {
	shapes := secretShapes(a.token())
	return shapes[a.r.Intn(len(shapes))]
}

func (a *alertValues) list() []interface{} {
	var out []interface{}
	for i := 0; i < 1+a.r.Intn(3); i++ {
		out = append(out, a.secret())
	}
	return out
}

func (a *alertValues) httpConfig() map[string]interface{} {
	config := map[string]interface{}{}
	headers := map[string]interface{}{}
	for _, name := range []string{"Cookie", "X-A", "Authorization", "X-Api-Key"}[:1+a.r.Intn(4)] {
		header := map[string]interface{}{"secrets": a.list()}
		if a.r.Intn(3) == 0 {
			header["values"] = []interface{}{"kept-value", "a, b"}
		}
		headers[name] = header
	}
	config["http_headers"] = headers
	if a.r.Intn(3) == 0 {
		config["proxy_connect_header"] = map[string]interface{}{"X-P": a.list()}
	}
	if a.r.Intn(3) == 0 {
		config["authorization"] = map[string]interface{}{"type": "Bearer", "credentials": a.token()}
	}
	if a.r.Intn(3) == 0 {
		config["follow_redirects"] = true
	}
	return config
}

func (a *alertValues) config() map[string]interface{} {
	var receivers []interface{}
	for i := 0; i < 1+a.r.Intn(2); i++ {
		var hooks []interface{}
		for j := 0; j < 1+a.r.Intn(2); j++ {
			hooks = append(hooks, map[string]interface{}{"url": a.token(), "send_resolved": true, "http_config": a.httpConfig()})
		}
		receivers = append(receivers, map[string]interface{}{"name": fmt.Sprintf("r%d", i), "webhook_configs": hooks})
	}
	return map[string]interface{}{"alertmanager": map[string]interface{}{"config": map[string]interface{}{"receivers": receivers,
		"global": map[string]interface{}{"http_config": a.httpConfig()}}}}
}

// sameShape: the same keys and list lengths everywhere.
func sameShape(a, b interface{}) bool {
	switch x := a.(type) {
	case map[string]interface{}:
		y, ok := b.(map[string]interface{})
		if !ok || len(x) != len(y) {
			return false
		}
		for k := range x {
			if !sameShape(x[k], y[k]) {
				return false
			}
		}
	case []interface{}:
		y, ok := b.([]interface{})
		if !ok || len(x) != len(y) {
			return false
		}
		for i := range x {
			if !sameShape(x[i], y[i]) {
				return false
			}
		}
	}
	return true
}

// What a reader without reveal is shown holds no secret, keeps every key and list item, and saved as it is gives back
// every value.
func TestMaskedValuesSavedAsShownGiveEveryValueBack(t *testing.T) {
	for seed := int64(0); seed < 3000; seed++ {
		a := &alertValues{r: rand.New(rand.NewSource(seed))}
		raw, err := json.Marshal(a.config())
		if err != nil {
			t.Fatal(err)
		}
		var current map[string]interface{}
		if err := json.Unmarshal(raw, &current); err != nil {
			t.Fatal(err)
		}
		text, err := marshalValues(current)
		if err != nil {
			t.Fatal(err)
		}
		shownText := maskText(text)
		for _, mark := range a.secrets {
			if strings.Contains(shownText, mark) {
				t.Fatalf("seed %d: %s is shown:\n%s", seed, mark, shownText)
			}
		}
		var shown map[string]interface{}
		if err := yaml.Unmarshal([]byte(shownText), &shown); err != nil {
			t.Fatalf("seed %d: not YAML: %v\n%s\nfrom:\n%s", seed, err, shownText, text)
		}
		if !sameShape(shown, current) {
			t.Fatalf("seed %d: another shape:\n%s\nfrom:\n%s", seed, shownText, text)
		}
		restored, kept := keepMaskedValues(shown, current)
		if kept.refusal() != nil || !reflect.DeepEqual(restored, current) {
			t.Fatalf("seed %d: saved as shown is not what was there (%v):\n%s\nfrom:\n%s", seed, kept.refusal(), shownText, text)
		}
	}
}

// A value that holds a Secret's template is shown without its body. Saving it as shown keeps the body, whatever stands in it.
func TestASecretTemplateSavedAsShownKeepsItsBody(t *testing.T) {
	for _, body := range []string{`{{- include "x.data" . | nindent 2 }}`, "{{- toYaml .Values.x | nindent 2 }}\n  {{- with .Values.y }}", "{{- range $k, $v := .Values.s }}\n  {{ $k }}: {{ $v }}\n  {{- end }}"} {
		template := "kind: Secret\nstringData:\n  " + body + "\n"
		current := map[string]interface{}{"replicas": 1.0, "extraDeploy": []interface{}{template}, "extraManifests": template}
		sent := shownValues(current)
		if text := fmt.Sprint(sent); strings.Contains(text, "Values") || strings.Contains(text, "include") {
			t.Errorf("shown: %s", text)
		}
		sent["replicas"] = 2.0
		saved, kept := keepMaskedValues(sent, current)
		if kept.refusal() != nil || saved["extraManifests"] != template || !reflect.DeepEqual(saved["extraDeploy"], current["extraDeploy"]) {
			t.Errorf("%v: saved %v", kept.refusal(), saved)
		}
	}
}

// A line of text that names a credential, under an ordinary key: masked, the values still read as YAML and save as they were.
// Its quotes stay paired.
func TestALineNamingACredentialKeepsTheValuesReadable(t *testing.T) {
	for _, head := range []string{"", "run: ", "# ", "@", "it's ", "- ", "{", `x "y" `} {
		for _, key := range []string{"password=", "token: ", "--password=", `"password":`, "api_key = ", "'token': "} {
			for _, value := range []string{"fake-1", "'fake-1'", `"fake-1"`, "'fake 1'", `"fake 1"`, "fake'1", `fake"1`, `"fake"1"`, "'fake'1'", `fake\1`, `"fake\"1"`, "''fake 1''", `'fake'"1"`} {
				for _, end := range []string{"", " -h db", "'", `"`, "}", ": x", ", b", " # c", "\nnext: 1", "' x", " 'y' z: 1", "/x"} {
					text := head + key + value + end
					current := map[string]interface{}{"note": text, "args": []interface{}{text, "x"}}
					shown := shownValues(current)
					if shown == nil {
						t.Fatalf("%q: the masked values are not YAML", text)
					}
					if saved, kept := keepMaskedValues(shown, current); kept.refusal() != nil || !reflect.DeepEqual(saved, current) {
						t.Fatalf("%q: %v, saved %q", text, kept.refusal(), saved)
					}
				}
			}
		}
	}
}

// A list shown with another length than the real one is not written back.
func TestAListShownShorterIsRefused(t *testing.T) {
	kept := &keptValues{}
	mark := "<REDACTED:password>"
	kept.walk("", "", []interface{}{mark}, []interface{}{mark}, []interface{}{"one", "two"}, true)
	if kept.refusal() == nil {
		t.Error("a shorter list was taken")
	}
}
