package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/release"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/diff"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/helm"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

const oldPassword, newPassword = "fake-old-password", "fake-new-password"

const podRefusal = "Pod \"app\" is invalid: spec: Forbidden: pod updates may not change fields other than `spec.containers[*].image`,`spec.tolerations` (only additions to existing tolerations)\n"

// The two shapes the API server writes the difference in: cmp's up to 1.33 (it mixes no-break spaces in), unified from 1.34.
var podDiffs = map[string]string{
	"cmp":     "  core.PodSpec{\n  \tVolumes: nil,\n  \tContainers: []core.Container{\n  \t\t{\n  \t\t\tEnv: []core.EnvVar{\n- \u00a0\t\t\t\tValue: \"" + oldPassword + "\",\n+ \u00a0\t\t\t\tValue: \"" + newPassword + "\",\n  \t\t\t},\n  \t\t},\n  \t},\n  }\n",
	"unified": diff.Diff(refusedPod(oldPassword).Spec, refusedPod(newPassword).Spec),
}

func refusedPod(value string) corev1.Pod {
	return corev1.Pod{TypeMeta: metav1.TypeMeta{Kind: "Pod", APIVersion: "v1"},
		ObjectMeta: metav1.ObjectMeta{Name: "app", Namespace: "team-a", Labels: map[string]string{"app.kubernetes.io/managed-by": "Helm"},
			Annotations: map[string]string{"meta.helm.sh/release-name": "app", "meta.helm.sh/release-namespace": "team-a"}},
		Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "app", Image: "app:1", Env: []corev1.EnvVar{{Name: "DB_PASSWORD", Value: value}}}}}}
}

// refusingPodAPI is helmAPI with one Pod whose PATCH is refused with message.
type refusingPodAPI struct {
	*helmAPI
	message string
}

func (a *refusingPodAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.URL.Path == "/api/v1":
		writeAPIJSON(w, 200, metav1.APIResourceList{TypeMeta: metav1.TypeMeta{Kind: "APIResourceList", APIVersion: "v1"}, GroupVersion: "v1", APIResources: []metav1.APIResource{
			{Name: "secrets", Namespaced: true, Kind: "Secret", Verbs: metav1.Verbs{"get", "list", "create", "update"}},
			{Name: "pods", Namespaced: true, Kind: "Pod", Verbs: metav1.Verbs{"get", "list", "create", "update", "patch"}}}})
	case strings.HasSuffix(r.URL.Path, "/pods/app") && r.Method == http.MethodGet:
		writeAPIJSON(w, 200, refusedPod(oldPassword))
	case strings.HasSuffix(r.URL.Path, "/pods/app") && r.Method == http.MethodPatch:
		writeAPIJSON(w, 422, metav1.Status{TypeMeta: metav1.TypeMeta{Kind: "Status", APIVersion: "v1"}, Status: metav1.StatusFailure, Reason: metav1.StatusReasonInvalid, Code: 422, Message: a.message})
	default:
		a.helmAPI.ServeHTTP(w, r)
	}
}

// newRefusedUpgradeRig holds revision 1 with the old password, whose upgrade the API server refuses with message.
func newRefusedUpgradeRig(t *testing.T, message string, perms ...string) *helmValuesRig {
	t.Helper()
	ch := helmValuesChart()
	ch.Templates = []*chart.File{{Name: "templates/pod.yaml", Data: []byte("apiVersion: v1\nkind: Pod\nmetadata:\n  name: app\nspec:\n  containers:\n  - name: app\n    image: app:1\n    env:\n    - name: DB_PASSWORD\n      value: {{ .Values.dbPassword | quote }}\n")}}
	manifest := "---\n# Source: app/templates/pod.yaml\napiVersion: v1\nkind: Pod\nmetadata:\n  name: app\nspec:\n  containers:\n  - name: app\n    image: app:1\n    env:\n    - name: DB_PASSWORD\n      value: \"" + oldPassword + "\"\n"
	secret := releaseSecret(t, &release.Release{Name: "app", Namespace: "team-a", Version: 1, Config: map[string]any{"dbPassword": oldPassword},
		Info: &release.Info{Status: release.StatusDeployed, Description: "Install complete"}, Chart: ch, Manifest: manifest})
	api := &helmAPI{secrets: map[string]*corev1.Secret{secret.Name: secret}}
	server := httptest.NewServer(&refusingPodAPI{api, message})
	t.Cleanup(server.Close)
	svc, err := k8s.NewService(context.Background(), canIRegistry{blob: strings.Replace(middlewareKubeconfig, "https://127.0.0.1:6443", server.URL, 1)}, false, nil, k8s.ServiceOptions{})
	if err != nil {
		t.Fatal(err)
	}
	store := &memAudit{}
	return &helmValuesRig{t: t, api: api, h: &Handler{svc: svc, helmSvc: helm.NewService(svc, nil, 10), auditStore: store}, store: store, perms: perms}
}

// The difference of objects an API server writes is left out of the answer and the row.
func TestHelmRefusedUpdateKeepsTheOldValueOut(t *testing.T) {
	const base = "/api/v1/helm/releases/team-a/app"
	for shape, text := range podDiffs {
		t.Run(shape, func(t *testing.T) {
			r := newRefusedUpgradeRig(t, podRefusal+text, helmEditorPerms()...)
			w := r.upgrade("dbPassword: "+newPassword+"\n", false)
			texts := map[string]string{"upgrade answer": w.Body.String(), "audit row": rowText(r.lastRow())}
			r.perms = []string{"resource.helm.read"}
			texts["history"] = r.get(r.h.GetHelmReleaseHistory, base+"/history", nil)
			texts["detail"] = r.get(r.h.GetHelmRelease, base, nil)
			texts["detail masked=1"] = r.get(r.h.GetHelmRelease, base+"?masked=1", nil)
			texts["revision 2"] = r.get(r.h.GetHelmRevisionSection, base+"/revisions/2", map[string]string{"revision": "2"})
			for where, body := range texts {
				if strings.Contains(body, oldPassword) {
					t.Errorf("%s holds the old value: %s", where, body)
				}
				if !strings.Contains(body, "pod updates may not change fields other than") {
					t.Errorf("%s: the reason is gone: %s", where, body)
				}
			}
		})
	}
}

// What the server quotes of the stored values outside a difference stays out too; what the editor sent stays in.
func TestHelmUpgradeAnswerHidesStoredValuesAndKeepsSentOnes(t *testing.T) {
	message := "Pod \"app\" is invalid: metadata.name: Invalid value: \"" + oldPassword + "\": sent " + newPassword
	r := newRefusedUpgradeRig(t, message, helmEditorPerms()...)
	body := r.upgrade("dbPassword: "+newPassword+"\n", false).Body.String()
	if strings.Contains(body, oldPassword) || !strings.Contains(body, "sent "+newPassword) || !strings.Contains(body, "metadata.name: Invalid value") {
		t.Errorf("without reveal: %s", body)
	}
	r = newRefusedUpgradeRig(t, message, append(helmEditorPerms(), "resource.secret.reveal")...)
	if body = r.upgrade("dbPassword: "+newPassword+"\n", false).Body.String(); !strings.Contains(body, oldPassword) {
		t.Errorf("a revealer's answer changed: %s", body)
	}
}

// reasonRigOf holds one failed revision with config and description, of a release of that name.
func reasonRigOf(t *testing.T, name string, config map[string]any, description string) *helmValuesRig {
	t.Helper()
	r := newHelmValuesRig(t, helmValuesChart(), helmReaderPerms()...)
	secret := releaseSecret(t, &release.Release{Name: name, Namespace: "team-a", Version: 1, Config: config, Chart: helmValuesChart(),
		Info: &release.Info{Status: release.StatusFailed, Description: description}})
	r.api.secrets = map[string]*corev1.Secret{secret.Name: secret}
	return r
}

func reasonReads(r *helmValuesRig, name string) map[string]string {
	base := "/api/v1/helm/releases/team-a/" + name
	at := map[string]string{"name": name}
	return map[string]string{
		"history":         r.get(r.h.GetHelmReleaseHistory, base+"/history", at),
		"detail":          r.get(r.h.GetHelmRelease, base, at),
		"detail masked=1": r.get(r.h.GetHelmRelease, base+"?masked=1", at),
		"revision 1":      r.get(r.h.GetHelmRevisionSection, base+"/revisions/1", map[string]string{"name": name, "revision": "1"}),
	}
}

func TestHelmReasonFindsSecretsInsideLongTexts(t *testing.T) {
	const secret = "Zq7-fake-secret"
	deploy := func(body string) map[string]any {
		return map[string]any{"extraDeploy": []any{"apiVersion: v1\nkind: Secret\nmetadata:\n  name: extra\nstringData:\n" + body}}
	}
	for title, config := range map[string]map[string]any{
		"single quoted in YAML text": {"config.yaml": "db:\n  password: '" + secret + "'\n  port: 1\n"},
		"double quoted in a Secret":  deploy("  conn: \"" + secret + "\"\n"),
		"after a block in a Secret":  deploy("  a: |\n    fake block one\n    fake block two\n  b: " + secret + "\n"),
		"block value of a Secret":    {"extra": map[string]any{"kind": "Secret", "stringData": map[string]any{"conf": "a: 1\nb: " + secret + "\n"}}},
		"templated text":             deploy("  a: {{ .x }}\n  conn: \"" + secret + "\"\n"),
		"ampersand JSON":             {"password": "Zq7&fake<secret>"},
		"single quote doubled":       {"password": "Zq7'fake'secret"},
	} {
		t.Run(title, func(t *testing.T) {
			said := secret
			switch title {
			case "ampersand JSON":
				said = `Zq7\u0026fake\u003csecret\u003e`
			case "single quote doubled":
				said = "Zq7''fake''secret"
			}
			r := reasonRigOf(t, "app", config, "Upgrade \"app\" failed: cannot use "+said)
			for where, body := range reasonReads(r, "app") {
				if strings.Contains(body, "fake''secret") || strings.Contains(body, "Zq7-fake") || strings.Contains(body, "fake\\\\u003c") {
					t.Errorf("%s holds the secret: %s", where, body)
				}
			}
		})
	}
}

func TestHelmReasonKeepsTheReleaseAndNamespaceNames(t *testing.T) {
	const reason = `Upgrade "postgres" failed: cannot patch "postgres-postgresql" with kind StatefulSet in team-a: Forbidden; password=postgres`
	r := reasonRigOf(t, "postgres", map[string]any{"auth": map[string]any{"password": "postgres", "secret": "team-a"}}, reason)
	for where, body := range reasonReads(r, "postgres") {
		if !strings.Contains(body, `cannot patch \"postgres-postgresql\" with kind StatefulSet in team-a`) {
			t.Errorf("%s: names are gone: %s", where, body)
		}
		if strings.Contains(body, "password=postgres") {
			t.Errorf("%s: a value beside its key stays: %s", where, body)
		}
	}
}

// A value with a double quote is replaced in a reason; the rules on objects find it, on copies of their own.
func TestHelmReasonFindsAQuotedValue(t *testing.T) {
	for title, config := range map[string]map[string]any{
		"under a key":  {"password": `Zq7"fake"secret`},
		"an env entry": {"env": []any{map[string]any{"name": "DB_PASSWORD", "value": `Zq7"fake"secret`}}},
	} {
		t.Run(title, func(t *testing.T) {
			r := reasonRigOf(t, "app", config, `Upgrade "app" failed: cannot use Zq7"fake"secret`)
			body := r.get(r.h.GetHelmReleaseHistory, "/api/v1/helm/releases/team-a/app/history", nil)
			if strings.Contains(body, "fake") || !strings.Contains(body, "cannot use ***") {
				t.Errorf("history: %s", body)
			}
		})
	}
}

// A templated text whose block holds an empty line can still be read line by line: the refusal keeps its words and code.
func TestHelmUpgradeAnswerKeepsTheReasonBesideATemplatedSecret(t *testing.T) {
	text := "apiVersion: v1\nkind: Secret\nmetadata:\n  name: {{ .Release.Name }}-cfg\nstringData:\n  app.conf: |\n    [a]\n    x=1\n\n    [b]\n    y=2\n  token: \"fake-token\"\n"
	ch := helmValuesChart()
	ch.Schema = []byte(`{"$schema":"http://json-schema.org/draft-07/schema#","type":"object","properties":{"replicaCount":{"type":"integer","minimum":1}}}`)
	r := newHelmValuesRigOf(t, ch, map[string]any{"replicaCount": 1, "extraDeploy": []any{text}}, "", helmEditorPerms()...)
	w := r.upgrade("replicaCount: 0\n", true)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "replicaCount") || strings.Contains(w.Body.String(), "fake-token") {
		t.Errorf("%d %s", w.Code, w.Body)
	}
}
