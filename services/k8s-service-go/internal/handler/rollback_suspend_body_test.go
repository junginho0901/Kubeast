package handler_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

// bodyRoutes are the workload rollbacks and the CronJob suspend, each with a body of its own fields.
var bodyRoutes = []struct{ method, target, body string }{
	{http.MethodPost, "/api/v1/namespaces/shop/deployments/web/rollback", `{"revision":1}`},
	{http.MethodPost, "/api/v1/namespaces/shop/statefulsets/web/rollback", `{"revision":1}`},
	{http.MethodPost, "/api/v1/namespaces/shop/daemonsets/web/rollback", `{"revision":1}`},
	{http.MethodPatch, "/api/v1/namespaces/shop/cronjobs/nightly/suspend", `{"suspend":true}`},
}

func detailOf(w *httptest.ResponseRecorder) string {
	var answer struct {
		Detail string `json:"detail"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &answer)
	return answer.Detail
}

// The rollbacks and the suspend answer a body they cannot read as the other routes of routes.WriteBodies do: a body
// that is not JSON, names a field they do not read, holds a second value or is empty is a 400 of "invalid request
// body", and nothing is read, written or recorded.
func TestRollbackAndSuspendRefuseABodyTheyCannotReadWith400(t *testing.T) {
	for _, route := range bodyRoutes {
		for _, tc := range []struct{ name, body, detail string }{
			{"not JSON", "not json", "invalid request body: invalid character "},
			{"a field it does not read", withStrayField(t, route.body), `invalid request body: unknown field "` + strayField + `"`},
			{"a second value", route.body + " {}", "invalid request body: the body holds more than one JSON value"},
			{"empty", "", "invalid request body: "},
		} {
			t.Run(route.method+" "+route.target+", "+tc.name, func(t *testing.T) {
				a := newArgoCluster(t)
				rig := newArgoRig(t, a, argoOff, argoWriter())
				w := rig.do(route.method, route.target, tc.body)
				if w.Code != http.StatusBadRequest || !strings.HasPrefix(detailOf(w), tc.detail) {
					t.Errorf("%d %s, want 400 starting %q", w.Code, w.Body.String(), tc.detail)
				}
				if reads, writes := a.seenReads(), a.seenWrites(); len(reads)+len(writes) != 0 {
					t.Errorf("reads %v, writes %v", reads, writes)
				}
				if rows := rig.audit.actions(); len(rows) != 0 {
					t.Errorf("rows %v", rows)
				}
			})
		}
	}
}

// replicaSetOfRevisionOne is web's ReplicaSet of revision 1, whose template differs from the Deployment's.
var replicaSetOfRevisionOne = map[string]interface{}{
	"kind": "ReplicaSetList", "apiVersion": "apps/v1", "metadata": map[string]string{"resourceVersion": "1"},
	"items": []map[string]interface{}{{
		"metadata": map[string]interface{}{"name": "web-1", "namespace": "shop", "uid": "web-1-uid",
			"annotations":     map[string]string{"deployment.kubernetes.io/revision": "1"},
			"ownerReferences": []map[string]interface{}{{"apiVersion": "apps/v1", "kind": "Deployment", "name": "web", "uid": "web-uid", "controller": true}}},
		"spec": map[string]interface{}{"selector": map[string]interface{}{"matchLabels": map[string]string{"app": "web"}},
			"template": map[string]interface{}{"metadata": map[string]interface{}{"labels": map[string]string{"app": "web"}},
				"spec": map[string]interface{}{"containers": []map[string]string{{"name": "c", "image": "registry.k8s.io/pause:3.9"}}}}},
	}},
}

// With their own body they still run: the Deployment's rollback patches its template and answers 200, the
// StatefulSet's and the DaemonSet's reach the cluster (the stand-in holds no revision of them), and the suspend and the
// resume patch the CronJob; each leaves its row.
func TestRollbackAndSuspendStillRunWithTheirOwnBody(t *testing.T) {
	a := newArgoCluster(t)
	front := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/apis/apps/v1/namespaces/shop/replicasets" {
			writeJSON(w, http.StatusOK, replicaSetOfRevisionOne)
			return
		}
		a.serve(w, r)
	}))
	t.Cleanup(front.Close)
	a.srv = front
	rig := newArgoRig(t, a, argoOff, argoWriter())

	w := rig.do(http.MethodPost, "/api/v1/namespaces/shop/deployments/web/rollback", `{"revision":1}`)
	if w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != `{"revision":1,"rolled_back":true}` {
		t.Errorf("Deployment rollback: %d %s", w.Code, w.Body.String())
	}
	if got := a.seenWrites(); !slices.Equal(got, []string{"PATCH /apis/apps/v1/namespaces/shop/deployments/web"}) {
		t.Errorf("Deployment rollback writes %v", got)
	}
	for _, kind := range []string{"statefulsets", "daemonsets"} {
		w := rig.do(http.MethodPost, "/api/v1/namespaces/shop/"+kind+"/web/rollback", `{"revision":1}`)
		if w.Code == http.StatusBadRequest {
			t.Errorf("%s rollback: %d %s", kind, w.Code, w.Body.String())
		}
	}

	a.forget()
	for _, suspend := range []string{"true", "false"} {
		w := rig.do(http.MethodPatch, "/api/v1/namespaces/shop/cronjobs/nightly/suspend", `{"suspend":`+suspend+`}`)
		if w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != `{"suspend":`+suspend+`}` {
			t.Errorf("suspend %s: %d %s", suspend, w.Code, w.Body.String())
		}
	}
	patch := "PATCH /apis/batch/v1/namespaces/shop/cronjobs/nightly"
	if got := a.seenWrites(); !slices.Equal(got, []string{patch, patch}) {
		t.Errorf("suspend writes %v", got)
	}

	want := []string{"k8s.deployment.rollback", "k8s.statefulset.rollback", "k8s.daemonset.rollback", "k8s.cronjob.suspend", "k8s.cronjob.resume"}
	if got := rig.audit.actions(); !slices.Equal(got, want) {
		t.Errorf("rows %v, want %v", got, want)
	}
}
