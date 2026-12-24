package handler_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// Every call a preview makes that is not a read is a dry run: the cluster never sees a write. The stand-in answers a patch
// with the object whatever its options, so a patch sent without dryRun=All is the only way an object could change.
func assertOnlyDryRuns(t *testing.T, rig *scopeRig) (writes int) {
	t.Helper()
	rig.api.mu.Lock()
	defer rig.api.mu.Unlock()
	for _, c := range rig.api.calls {
		if c.method == http.MethodGet {
			continue
		}
		if strings.HasSuffix(c.path, "/selfsubjectaccessreviews") {
			continue
		}
		writes++
		if !strings.Contains(c.query, "dryRun=All") {
			t.Errorf("a preview sent %s %s?%s, which is no dry run", c.method, c.path, c.query)
		}
	}
	return writes
}

func TestPreviewRouteWritesNothingToTheCluster(t *testing.T) {
	body := jsonBody(t, map[string]interface{}{
		"resource_type": "configmaps", "namespace": inside, "name": "a",
		"yaml":   "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: a\n  namespace: " + inside + "\ndata:\n  k: v\n",
		"opened": map[string]interface{}{"head": 0, "tail": 0, "lines": []string{}},
	})
	rig := newProtectedRig(t, holding("resource.configmap.edit", "resource.objects.read"), false)
	w := rig.do("POST", "/api/v1/resources/yaml/preview?cluster=c", body)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %.300s", w.Code, w.Body.String())
	}
	var answer map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &answer); err != nil || answer["diff"] == nil {
		t.Errorf("answer %v: %s", err, w.Body.String())
	}
	if writes := assertOnlyDryRuns(t, rig); writes != 1 {
		t.Errorf("%d writes reached the cluster, want the one dry run", writes)
	}
	for _, action := range rig.audit.actions() {
		t.Errorf("a preview of a ConfigMap recorded %q", action)
	}
}

// A Secret's preview for a caller who may not reveal holds none of its values and is recorded as a row that says nothing
// was revealed (the dry run of an immutable Secret answers a right value and a wrong one differently, which lets values be
// tried); for one who may, it is recorded as the reveal it is.
func TestPreviewRouteOfASecretFollowsTheRevealPermission(t *testing.T) {
	yaml := "apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\n  namespace: " + inside + "\ndata:\n  release: '***'\n  token: bmV3\n"
	body := jsonBody(t, map[string]interface{}{"resource_type": "secrets", "namespace": inside, "name": "s", "yaml": yaml,
		"opened": map[string]interface{}{"head": 0, "tail": 0, "lines": []string{}}})
	value := helmSecretValue("rel-"+inside, inside)

	rig := newProtectedRig(t, holding("resource.secret.edit", "resource.objects.read"), false)
	w := rig.do("POST", "/api/v1/resources/yaml/preview?cluster=c", body)
	if w.Code != http.StatusOK {
		t.Fatalf("without reveal: status %d: %.300s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), value) || strings.Contains(w.Body.String(), "bmV3") {
		t.Errorf("a value is in the answer: %.300s", w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "data.token") {
		t.Errorf("the value written is not named: %.300s", w.Body.String())
	}
	assertOnlyDryRuns(t, rig)
	if got := rig.audit.actions(); len(got) != 1 || got[0] != "k8s.secret.reveal" {
		t.Errorf("without reveal recorded %v", got)
	}

	rig = newProtectedRig(t, holding("resource.secret.edit", "resource.objects.read", "resource.secret.reveal"), false)
	if w := rig.do("POST", "/api/v1/resources/yaml/preview?cluster=c", body); w.Code != http.StatusOK {
		t.Fatalf("with reveal: status %d: %.300s", w.Code, w.Body.String())
	}
	assertOnlyDryRuns(t, rig)
	if got := rig.audit.actions(); len(got) != 1 || got[0] != "k8s.secret.reveal" {
		t.Errorf("with reveal recorded %v", got)
	}
}
