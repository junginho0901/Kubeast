package handler_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// holding is a caller of cluster c with just these permissions.
func holding(perms ...string) auth.TokenPayload {
	return auth.TokenPayload{UserID: "u1", Email: signedInUser, Perms: auth.PermissionMatrix{"c": perms}, Roles: map[string]string{"c": "Custom"}}
}

// The merged log, the eviction, the attach and the debug container each ask their permission and the namespace rules before
// anything else, and only a caller who may do the work is answered by the cluster.
func TestTheNewRoutesAskTheirPermissionBeforeAnythingElse(t *testing.T) {
	const pod = "/api/v1/namespaces/" + inside + "/pods/p"
	for _, c := range []struct {
		name, method, target, body string
		holds                      string
		asks                       string
	}{
		{"a workload's merged log", "GET", "/api/v1/namespaces/" + inside + "/workloads/Deployment/web/logs/stream?container=app&cluster=c", "", "resource.pod.read", "resource.pod.read"},
		{"an eviction", "POST", pod + "/evict?cluster=c", "", "resource.pod.delete", "resource.pod.delete"},
		{"an attach", "GET", pod + "/attach/ws?container=app&cluster=c", "", "resource.pod.exec", "resource.pod.exec"},
		{"a debug container", "GET", pod + "/debug/ws?target=app&cluster=c", "", "resource.pod.debug", "resource.pod.debug"},
	} {
		t.Run(c.name, func(t *testing.T) {
			// a caller holding every other key of a pod but this one is refused, and the cluster is not asked
			others := []string{"resource.pod.read", "resource.pod.delete", "resource.pod.exec", "resource.pod.edit", "resource.pod.logfile", "resource.objects.read"}
			var without []string
			for _, p := range others {
				if p != c.asks {
					without = append(without, p)
				}
			}
			rig := newProtectedRig(t, holding(without...), false)
			// a debug container is not there at all while the chart leaves it off (the rig's values): the key does not matter
			wantWithout := http.StatusForbidden
			if strings.Contains(c.target, "/debug/ws") {
				wantWithout = http.StatusNotFound
			}
			if w := rig.do(c.method, c.target, c.body); w.Code != wantWithout {
				t.Fatalf("without %s: status %d: %.200s", c.asks, w.Code, w.Body.String())
			}
			rig = newProtectedRig(t, holding(c.holds), false)
			// each is written: a permitted caller reaches the cluster and is answered. The merged log opens its stream before it
			// lists the pods, so it answers 200 and says in the stream what the rig's cluster would not give.
			want := http.StatusOK
			if strings.Contains(c.target, "/attach/ws") {
				want = http.StatusNotFound // written: it reads the pod, and the rig's pod holds no container "app"
			}
			if strings.Contains(c.target, "/debug/ws") {
				want = http.StatusNotFound // written, and off in the rig's chart values: no route for a person who may use it
			}
			if w := rig.do(c.method, c.target, c.body); w.Code != want {
				t.Fatalf("holding %s: status %d: %.200s", c.holds, w.Code, w.Body.String())
			}
		})
	}
}

// Attach and a debug container run a process in the pod, an eviction changes it: in the install namespace that is a global
// admin's, and in the node shell's namespace the node shell's holder's, as exec and a delete are.
func TestTheNewRoutesKeepToTheGuardedNamespaces(t *testing.T) {
	for _, ns := range []string{installNS, nodeShellNS} {
		for _, c := range []struct{ method, path string }{
			{"GET", "/pods/p/attach/ws?container=app"},
			{"GET", "/pods/p/debug/ws?target=app"},
			{"POST", "/pods/p/evict"},
		} {
			target := "/api/v1/namespaces/" + ns + c.path + "&cluster=c"
			if c.method == "POST" {
				target = "/api/v1/namespaces/" + ns + c.path + "?cluster=c"
			}
			t.Run(ns+" "+c.method+" "+c.path, func(t *testing.T) {
				// the install namespace: an admin of the cluster that is no global admin; the node shell's: a caller of the Write kind, which holds exec but not the shell
				caller := adminOnCluster()
				if ns == nodeShellNS {
					caller = writeOnCluster()
					caller.Perms["c"] = append(caller.Perms["c"], "resource.pod.debug")
				}
				rig := newProtectedRig(t, caller, true)
				w := rig.do(c.method, target, "")
				if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "protected_namespace") {
					t.Fatalf("a cluster's admin: status %d: %.200s", w.Code, w.Body.String())
				}
				if got := callsInto(rig.api.calls, ns); len(got) != 0 {
					t.Errorf("the cluster was asked: %v", got)
				}
				// a global admin passes both guards
				rig = newProtectedRig(t, globalAdminPayload(), true)
				want := http.StatusNotImplemented
				if strings.HasSuffix(c.path, "/evict") {
					want = http.StatusOK // written: a global admin's eviction reaches the cluster
				}
				if strings.Contains(c.path, "/attach/ws") {
					want = http.StatusNotFound // written: the attach reads the pod, and the rig's pod holds no container "app"
				}
				if strings.Contains(c.path, "/debug/ws") {
					want = http.StatusNotFound // written, and off in the rig's chart values
				}
				if w := rig.do(c.method, target, ""); w.Code != want {
					t.Fatalf("a global admin: status %d: %.200s", w.Code, w.Body.String())
				}
			})
		}
	}
}

// The workload log reads like a pod's log: the node shell's namespace holds it to the shell's key, the install namespace
// stays readable.
func TestAWorkloadLogIsHeldToTheGuardedNamespacesAsAPodLogIs(t *testing.T) {
	rig := newProtectedRig(t, writeOnCluster(), false)
	if w := rig.do("GET", "/api/v1/namespaces/"+nodeShellNS+"/workloads/Deployment/d/logs/stream?container=c&cluster=c", ""); w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "protected_namespace") {
		t.Fatalf("the node shell's namespace: status %d: %.200s", w.Code, w.Body.String())
	}
	rig = newProtectedRig(t, writeOnCluster(), true)
	// written: the stream starts (its pod list, which the rig's cluster cannot give, is told as the stream's own refusal)
	if w := rig.do("GET", "/api/v1/namespaces/"+installNS+"/workloads/Deployment/d/logs/stream?container=c&cluster=c", ""); w.Code != http.StatusOK || strings.Contains(w.Body.String(), "protected_namespace") {
		t.Fatalf("the install namespace: status %d: %.200s", w.Code, w.Body.String())
	}
}

// A grant limited to namespaces reaches a route's namespace only inside the grant, whichever of ?namespace= and
// ?namespaces= names it.
func TestThePodsPageIsHeldToBothNamespaceParameters(t *testing.T) {
	limited := writeOnCluster()
	limited.Namespaces = map[string][]string{"c": {inside}}
	rig := newProtectedRig(t, limited, false)
	for _, query := range []string{"namespaces=" + inside + ",other", "namespace=other", "namespaces=other&namespace=" + inside} {
		w := rig.do("GET", "/api/v1/pods/page?offset=0&limit=10&cluster=c&"+query, "")
		if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "other") {
			t.Errorf("%s: status %d: %.200s", query, w.Code, w.Body.String())
		}
	}
}

// The gitops list is a read of objects, which the read gate (routes/read_gate_test.go) holds to resource.objects.read
// before the handler, so only its tool check is held here.
func TestTheYamlPreviewAndTheGitopsListsAskBeforeTheyAnswer(t *testing.T) {
	body := `{"resource_type":"configmaps","namespace":"` + inside + `","name":"a","yaml":"kind: ConfigMap"}`
	rig := newProtectedRig(t, holding("resource.objects.read"), false)
	if w := rig.do("POST", "/api/v1/resources/yaml/preview?cluster=c", body); w.Code != http.StatusForbidden {
		t.Errorf("a reader of objects, without the edit: status %d: %.200s", w.Code, w.Body.String())
	}
	rig = newProtectedRig(t, holding("resource.configmap.edit"), false)
	if w := rig.do("POST", "/api/v1/resources/yaml/preview?cluster=c", body); w.Code != http.StatusForbidden {
		t.Errorf("an editor, without the read of objects: status %d: %.200s", w.Code, w.Body.String())
	}
	rig = newProtectedRig(t, holding("resource.configmap.edit", "resource.objects.read"), false)
	if w := rig.do("POST", "/api/v1/resources/yaml/preview?cluster=c", body); w.Code != http.StatusOK {
		t.Errorf("both: status %d: %.200s", w.Code, w.Body.String())
	}
	if w := rig.do("POST", "/api/v1/resources/yaml/preview?cluster=c", `{"resource_type":"configmaps","other":1}`); w.Code != http.StatusBadRequest {
		t.Errorf("a field the handler does not read: status %d: %.200s", w.Code, w.Body.String())
	}
	for tool, want := range map[string]int{"argocd": http.StatusOK, "flux": http.StatusOK, "rollouts": http.StatusOK, "other": http.StatusBadRequest} {
		rig = newProtectedRig(t, holding("resource.objects.read"), false)
		if w := rig.do("GET", "/api/v1/gitops/"+tool+"?cluster=c", ""); w.Code != want {
			t.Errorf("%s: status %d: %.200s", tool, w.Code, w.Body.String())
		}
	}
}
