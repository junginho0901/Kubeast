package handler_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"sigs.k8s.io/yaml"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const (
	cmToken    = "fake-relay-token"
	cmApplied  = "fake-applied-token"
	cmURLPass  = "fake-db-pw"
	cmLabelKey = "metadata.annotations." + lastAppliedKey
)

func cmAlertmanager(token string) string {
	return "receivers:\n  - name: team-shop\n    slack_configs:\n      - channel: '#shop'\n        api_url: https://relay.example.com/" + token + "\n"
}

func cmStored() map[string]interface{} {
	return map[string]interface{}{
		"alertmanager.yml": cmAlertmanager(cmToken),
		"app.env":          "DATABASE_URL=postgres://app:" + cmURLPass + "@db/shop\n",
		"app.conf":         "mode: strict\n",
	}
}

func cmLastApplied(token string) string {
	b, _ := json.Marshal(map[string]interface{}{"apiVersion": "v1", "kind": "ConfigMap", "data": map[string]interface{}{"alertmanager.yml": cmAlertmanager(token)}})
	return string(b)
}

// cmCluster serves one ConfigMap, "am", to the rig's API server and keeps what is written to it.
type cmCluster struct {
	mu      sync.Mutex
	data    map[string]interface{}
	applied string
	writes  []string
}

func (c *cmCluster) object() map[string]interface{} {
	meta := map[string]interface{}{"name": "am", "namespace": inside, "uid": "am-uid"}
	if c.applied != "" {
		meta["annotations"] = map[string]interface{}{lastAppliedKey: c.applied}
	}
	return map[string]interface{}{"apiVersion": "v1", "kind": "ConfigMap", "metadata": meta, "data": c.data}
}

func (c *cmCluster) serve(w http.ResponseWriter, r *http.Request) bool {
	if !strings.Contains(r.URL.Path, "/configmaps") {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	switch {
	case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/configmaps/am"):
		writeJSON(w, 200, c.object())
	case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/configmaps"):
		writeJSON(w, 200, map[string]interface{}{"apiVersion": "v1", "kind": "ConfigMapList", "metadata": map[string]string{}, "items": []interface{}{c.object()}})
	default:
		body, _ := io.ReadAll(r.Body)
		c.writes = append(c.writes, r.Method+" "+string(body))
		writeJSON(w, 200, c.object())
	}
	return true
}

func newCMRig(t *testing.T, perms ...string) (*secretRig, *cmCluster) {
	t.Helper()
	rig := newSecretRig(t, cmCaller(perms...))
	c := &cmCluster{data: cmStored(), applied: cmLastApplied(cmApplied)}
	rig.cluster.other = c.serve
	return rig, c
}

func cmCaller(perms ...string) auth.TokenPayload {
	return auth.TokenPayload{UserID: "u1", Email: signedInUser, Perms: auth.PermissionMatrix{"c": append([]string{"resource.configmap.read"}, perms...)}, Roles: map[string]string{"c": "reader"}}
}

// cmReads are the ways a ConfigMap's values are answered: a new one is one more line here.
var cmReads = []struct {
	name, path string
	annotation bool // answers no data, the annotations only
}{
	{name: "detail", path: "/api/v1/namespaces/" + inside + "/configmaps/am/describe"},
	{name: "configmap yaml", path: "/api/v1/namespaces/" + inside + "/configmaps/am/yaml"},
	{name: "yaml", path: "/api/v1/resources/yaml?resource_type=configmaps&resource_name=am&namespace=" + inside},
	{name: "json", path: "/api/v1/resources/json?resource_type=configmaps&resource_name=am&namespace=" + inside},
	{name: "describe", path: "/api/v1/resources/describe?resource_type=configmaps&resource_name=am&namespace=" + inside, annotation: true},
	{name: "search", path: "/api/v1/resources?resource_type=configmaps&output=json&namespace=" + url.QueryEscape(inside)},
}

func cmGet(t *testing.T, rig *secretRig, path string) string {
	t.Helper()
	w := rig.do("GET", path, "")
	if w.Code != 200 {
		t.Fatalf("%s: %d %s", path, w.Code, w.Body)
	}
	return w.Body.String()
}

// cmAnswer is an answer's data and last-applied annotation as they were sent, whatever wraps them.
func cmAnswer(t *testing.T, body string) (map[string]interface{}, string, map[string]interface{}) {
	t.Helper()
	var answer map[string]interface{}
	if err := json.Unmarshal([]byte(body), &answer); err != nil {
		t.Fatal(err)
	}
	object := answer
	if text, ok := answer["yaml"].(string); ok {
		object = map[string]interface{}{}
		if err := yaml.Unmarshal([]byte(text), &object); err != nil {
			t.Fatal(err)
		}
	}
	if items, ok := answer["items"].([]interface{}); ok {
		object = items[0].(map[string]interface{})
	}
	data, _ := object["data"].(map[string]interface{})
	annotations, _ := object["annotations"].(map[string]interface{})
	if md, ok := object["metadata"].(map[string]interface{}); ok {
		annotations, _ = md["annotations"].(map[string]interface{})
	}
	applied, _ := annotations[lastAppliedKey].(string)
	return data, applied, answer
}

func TestConfigMapReadsHideFromOneWhoCannotSave(t *testing.T) {
	for _, read := range cmReads {
		t.Run(read.name, func(t *testing.T) {
			rig, _ := newCMRig(t)
			body := cmGet(t, rig, read.path)
			for _, value := range []string{cmToken, cmApplied, cmURLPass} {
				if strings.Contains(body, value) {
					t.Errorf("%s is sent:\n%s", value, body)
				}
			}
			for _, stays := range []string{"team-shop", "#shop"} {
				if !strings.Contains(body, stays) {
					t.Errorf("%s is lost:\n%s", stays, body)
				}
			}
		})
	}
}

func TestConfigMapReadsHideALastAppliedAnnotationThatIsNoJSON(t *testing.T) {
	for name, applied := range map[string]string{"whole": cmLastApplied(cmApplied), "cut": cmLastApplied(cmApplied)[:len(cmLastApplied(cmApplied))-20]} {
		t.Run(name, func(t *testing.T) {
			rig, c := newCMRig(t)
			c.data, c.applied = map[string]interface{}{"app.conf": "mode: strict\n"}, applied
			for _, read := range cmReads {
				if body := cmGet(t, rig, read.path); strings.Contains(body, cmApplied) {
					t.Errorf("%s sends the token:\n%s", read.name, body)
				}
			}
		})
	}
}

// Who can save the ConfigMap or reveal Secrets is answered what is stored.
func TestConfigMapReadsSendWhatIsStoredToOneWhoCanSaveOrReveal(t *testing.T) {
	want := cmStored()
	for _, read := range cmReads {
		var first string
		for _, perms := range [][]string{{"resource.configmap.edit"}, {"resource.secret.reveal"}, {"resource.configmap.edit", "resource.secret.reveal"}} {
			rig, _ := newCMRig(t, perms...)
			body := cmGet(t, rig, read.path)
			data, applied, answer := cmAnswer(t, body)
			if !read.annotation && !reflect.DeepEqual(data, want) {
				t.Errorf("%s %v: data %q", read.name, perms, data)
			}
			if applied != cmLastApplied(cmApplied) {
				t.Errorf("%s %v: annotation %q", read.name, perms, applied)
			}
			if answer["hidden_keys"] != nil || answer["hidden_configmaps"] != nil {
				t.Errorf("%s %v: says something was hidden: %s", read.name, perms, body)
			}
			if first == "" {
				first = body
			} else if body != first {
				t.Errorf("%s %v: another answer than the first:\n%s\n%s", read.name, perms, first, body)
			}
		}
	}
}

func TestConfigMapYAMLCacheKeepsTheTwoApart(t *testing.T) {
	for _, path := range []string{cmReads[1].path, cmReads[2].path} {
		rig, _ := newCMRig(t, "resource.configmap.edit")
		if body := cmGet(t, rig, path); !strings.Contains(body, cmToken) {
			t.Fatalf("the editor: %s", body)
		}
		rig.payload = cmCaller()
		if body := cmGet(t, rig, path); strings.Contains(body, cmToken) {
			t.Errorf("the reader after the editor: %s", body)
		}
		rig, _ = newCMRig(t)
		cmGet(t, rig, path)
		rig.payload = cmCaller("resource.configmap.edit")
		if body := cmGet(t, rig, path); !strings.Contains(body, cmToken) {
			t.Errorf("the editor after the reader: %s", body)
		}
	}
}

func TestConfigMapAnswersNameTheHiddenKeys(t *testing.T) {
	rig, c := newCMRig(t)
	for _, read := range cmReads[:3] {
		_, _, answer := cmAnswer(t, cmGet(t, rig, read.path))
		want := []interface{}{"alertmanager.yml", "app.env", cmLabelKey}
		if !reflect.DeepEqual(answer["hidden_keys"], want) {
			t.Errorf("%s: hidden_keys %v", read.name, answer["hidden_keys"])
		}
	}
	if _, _, answer := cmAnswer(t, cmGet(t, rig, cmReads[5].path)); answer["hidden_configmaps"] != float64(1) {
		t.Errorf("search: hidden_configmaps %v", answer["hidden_configmaps"])
	}
	c.data, c.applied = map[string]interface{}{"app.conf": "mode: strict\n"}, ""
	for _, read := range cmReads {
		_, _, answer := cmAnswer(t, cmGet(t, rig, read.path))
		if _, ok := answer["hidden_keys"]; ok {
			t.Errorf("%s: hidden_keys with nothing hidden: %v", read.name, answer)
		}
		if _, ok := answer["hidden_configmaps"]; ok {
			t.Errorf("%s: hidden_configmaps with nothing hidden: %v", read.name, answer)
		}
	}
}

func cmDoc(value string) string {
	return "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: am\n  namespace: " + inside + "\ndata:\n  app.env: |\n    " + value + "\n  app.conf: 'mode: strict'\n"
}

func TestConfigMapSaveRefusesAHiddenValueMark(t *testing.T) {
	marks := []string{
		"api_url: <REDACTED:alertmanager_secret>", "hook: https://hooks.slack.com/services/<REDACTED:webhook>",
		"token: <REDACTED:secret>", "url: postgres://app:<REDACTED:password>@db/shop",
	}
	for _, mark := range marks {
		rig, c := newCMRig(t, "resource.configmap.edit", "resource.configmap.create", "resource.objects.read")
		apply := map[string]interface{}{"resource_type": "configmaps", "namespace": inside, "name": "am", "yaml": cmDoc(mark), "opened": openedOf(cmDoc("mode: a"), cmDoc(mark))}
		for _, w := range []struct{ path, body string }{
			{secretApplyPath, jsonBody(t, apply)},
			{secretApplyPath, jsonBody(t, map[string]string{"resource_type": "configmaps", "namespace": inside, "name": "am", "yaml": cmDoc(mark)})},
			{"/api/v1/resources/yaml/preview", jsonBody(t, apply)},
			{secretCreatePath, jsonBody(t, map[string]string{"namespace": inside, "yaml": cmDoc("mode: a") + "---\n" + cmDoc(mark)})},
		} {
			res := rig.do("POST", w.path, w.body)
			if res.Code != 400 {
				t.Errorf("%s with %q: %d %s", w.path, mark, res.Code, res.Body)
			}
			if !strings.Contains(res.Body.String(), "app.env") || strings.Contains(res.Body.String(), "postgres://") || strings.Contains(res.Body.String(), "hooks.slack") {
				t.Errorf("the refusal names the key and no value: %s", res.Body)
			}
		}
		if len(c.writes) != 0 {
			t.Errorf("%q was written: %q", mark, c.writes)
		}
	}
}

// A mark the ConfigMap holds stays savable, with the text the edit began from or without it; another one in the same key
// does not. What the cluster holds decides.
func TestConfigMapSaveKeepsAMarkThatIsStored(t *testing.T) {
	const held = "note: <REDACTED:secret>"
	for _, c := range []struct {
		edited string
		opened bool
		code   int
	}{{held + "\n    changed: yes", true, 200}, {held + "\n    changed: yes", false, 200}, {held + "\n    pasted: <REDACTED:secret>", true, 400}} {
		rig, cm := newCMRig(t, "resource.configmap.edit")
		cm.data["app.env"] = held + "\n"
		body := map[string]interface{}{"resource_type": "configmaps", "namespace": inside, "name": "am", "yaml": cmDoc(c.edited)}
		if c.opened {
			body["opened"] = openedOf(cmDoc(held), cmDoc(c.edited))
		}
		res := rig.do("POST", secretApplyPath, jsonBody(t, body))
		if res.Code != c.code || (c.code == 200) != (len(cm.writes) == 1) {
			t.Errorf("%q: %d %s, writes %q", c.edited, res.Code, res.Body, cm.writes)
		}
	}
}

// A window read masked, whose reader was given the edit permission afterwards: a save that changes a line of a masked key
// would write the marks over the values, though the text its edit began from holds as many. A save of another key goes out.
func TestConfigMapSaveOfATextReadMaskedKeepsTheValues(t *testing.T) {
	for _, c := range []struct {
		from, to string
		code     int
	}{{"#shop", "#ops", 400}, {"mode: strict", "mode: loose", 200}} {
		rig, cm := newCMRig(t)
		var answer struct{ YAML string }
		if err := json.Unmarshal([]byte(cmGet(t, rig, cmReads[2].path)), &answer); err != nil {
			t.Fatal(err)
		}
		rig.payload = cmCaller("resource.configmap.edit", "resource.objects.read")
		edited := strings.Replace(answer.YAML, c.from, c.to, 1)
		body := jsonBody(t, map[string]interface{}{"resource_type": "configmaps", "namespace": inside, "name": "am", "yaml": edited, "opened": openedOf(answer.YAML, edited)})
		if c.code == 400 {
			if res := rig.do("POST", "/api/v1/resources/yaml/preview", body); res.Code != 400 {
				t.Errorf("preview %s: %d %s", c.to, res.Code, res.Body)
			}
		}
		res := rig.do("POST", secretApplyPath, body)
		if res.Code != c.code {
			t.Errorf("%s: %d %s", c.to, res.Code, res.Body)
		}
		if strings.Contains(strings.Join(cm.writes, "\n"), "REDACTED") {
			t.Errorf("%s: a mark is written: %q", c.to, cm.writes)
		}
	}
}

// The YAML window of one who can save: what it read, with a line changed and a line taken out, is saved as it says.
func TestConfigMapEditorSavesWhatTheWindowRead(t *testing.T) {
	rig, c := newCMRig(t, "resource.configmap.edit")
	var answer struct{ YAML string }
	if err := json.Unmarshal([]byte(cmGet(t, rig, cmReads[2].path)), &answer); err != nil {
		t.Fatal(err)
	}
	edited := strings.Replace(strings.Replace(answer.YAML, "mode: strict", "mode: loose", 1), "#shop", "#ops", 1)
	res := rig.do("POST", secretApplyPath, jsonBody(t, map[string]interface{}{"resource_type": "configmaps", "namespace": inside, "name": "am", "yaml": edited, "opened": openedOf(answer.YAML, edited)}))
	if res.Code != 200 || len(c.writes) != 1 {
		t.Fatalf("%d %s, writes %q", res.Code, res.Body, c.writes)
	}
	for _, sent := range []string{"mode: loose", "#ops", cmToken} {
		if !strings.Contains(c.writes[0], sent) {
			t.Errorf("%q is not in the write: %s", sent, c.writes[0])
		}
	}
	if strings.Contains(c.writes[0], "REDACTED") {
		t.Errorf("a mark is written: %s", c.writes[0])
	}
}

// Whether a type is a Secret or a ConfigMap is told from the cluster's API list: a read whose list could not be read is
// answered with the error.
func TestAReadWhoseKindCannotBeToldIsNotAnswered(t *testing.T) {
	for _, what := range []string{"yaml", "describe"} {
		for _, named := range []string{"resource_type=configmaps&resource_name=am", "resource_type=secrets&resource_name=db"} {
			for fails := int32(1); fails <= 3; fails++ {
				rig, _ := newCMRig(t, "resource.secret.read")
				var asked atomic.Int32
				answer := rig.cluster.srv.Config.Handler
				rig.cluster.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if (r.URL.Path == "/api" || r.URL.Path == "/apis") && asked.Add(1) <= fails {
						w.WriteHeader(500)
						return
					}
					answer.ServeHTTP(w, r)
				})
				res := rig.do("GET", "/api/v1/resources/"+what+"?"+named+"&namespace="+inside, "")
				for _, value := range []string{cmToken, cmApplied, fakeValueB64, "fake-secret-value"} {
					if strings.Contains(res.Body.String(), value) {
						t.Errorf("%s of %s, the first %d API list reads failing: %d with %q", what, named, fails, res.Code, value)
					}
				}
			}
		}
	}
}
