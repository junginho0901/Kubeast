package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
)

func applicationsOf(t *testing.T, args map[string]interface{}, namespaces ...string) string {
	t.Helper()
	out, err := handleApplications(ctxFor("c1", namespaces...), args, bearer())
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func appRowJSON(ns, name, status string) string {
	return `{"key":"` + ns + `/` + name + `","name":"` + name + `","source":"helm","namespaces":["` + ns + `"],"status":"` + status + `","pods":{}}`
}

// modelHead is what the model receives of an answer: indented, the first 6,000 characters.
func modelHead(t *testing.T, out string) string {
	t.Helper()
	var b bytes.Buffer
	if err := json.Indent(&b, []byte(out), "", "  "); err != nil {
		t.Fatal(err)
	}
	r := []rune(b.String())
	return string(r[:min(len(r), 6000)])
}

// Sixty applications and a kind refused in 200 namespaces: the counts and what was not read are inside the first 6,000
// characters with at least one application, problems first, and the cut is said.
func TestApplicationsKeepsItsCountsBeforeALongList(t *testing.T) {
	var rows, refused []string
	for i := 0; i < 60; i++ {
		status := "healthy"
		if i == 59 {
			status = "error"
		}
		rows = append(rows, appRowJSON("shop", "a"+strconv.Itoa(i), status))
	}
	for i := 0; i < 200; i++ {
		refused = append(refused, `"ns`+strconv.Itoa(i)+`"`)
	}
	fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, `{"applications":[` + strings.Join(rows, ",") + `],"none":{"ConfigMap":1},"not_read":{"Pod":1},` +
			`"kinds_not_read":[{"kind":"StatefulSet","namespaces":[` + strings.Join(refused, ",") + `]},{"kind":"Job"}],"limited_to_namespaces":false}`
	})
	out := applicationsOf(t, nil)
	head := modelHead(t, out)
	for _, want := range []string{`"applications_total": 60`, `"applications_listed": 50`, `"error": 1`, `"no_application": 1`,
		`"application_not_read": 1`, `"more_namespaces": 190`, `"not_read_anywhere": true`, `"key": "shop/a59"`} {
		if !strings.Contains(head, want) {
			t.Errorf("no %s in the head: %s", want, head)
		}
	}
	if m := decode(t, out); len(m["applications"].([]interface{})) != appToolRows {
		t.Errorf("rows: %d", len(m["applications"].([]interface{})))
	}
}

func TestApplicationsAnswersCandidatesForANameOfTwo(t *testing.T) {
	seen := fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, `{"applications":[` + appRowJSON("shop", "web", "healthy") + `,` + appRowJSON("jobs", "web", "error") + `],"kinds_not_read":[]}`
	})
	out := applicationsOf(t, map[string]interface{}{"application": "web"})
	if m := decode(t, out); len(m["candidates"].([]interface{})) != 2 {
		t.Fatalf("%s", out)
	}
	if len(*seen) != 1 {
		t.Errorf("no application is chosen: %d reads", len(*seen))
	}
}

// The states stay apart: unknown, none with what is stopped, and the two counts of objects without an application.
func TestApplicationsKeepsTheStatesApart(t *testing.T) {
	stopped := `{"key":"shop/idle","name":"idle","source":"helm","namespaces":["shop"],"status":"none",` +
		`"stopped":[{"kind":"Deployment","namespace":"shop","name":"idle","why":"Scaled to 0"}],"pods":{}}`
	fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, `{"applications":[` + appRowJSON("shop", "dim", "unknown") + `,` + stopped + `],"none":{"Secret":1},"not_read":{"Pod":1},"kinds_not_read":[]}`
	})
	out := applicationsOf(t, nil)
	for _, want := range []string{`"unknown":1`, `"none":1`, `"no_application":1`, `"application_not_read":1`, `"status":"unknown"`,
		`"why":"Scaled to 0"`} {
		if !strings.Contains(out, want) {
			t.Errorf("no %s: %s", want, out)
		}
	}
}

func TestANameNotFoundIsNotSaidToBeNone(t *testing.T) {
	notRead := `{}`
	fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, `{"applications":[],"not_read":` + notRead + `,"kinds_not_read":[]}`
	})
	want := "among workloads, Pods, Services, Ingresses and PersistentVolumeClaims. An application of other kinds alone is not listed"
	if out := applicationsOf(t, map[string]interface{}{"application": "web"}); !strings.Contains(out, want) {
		t.Errorf("%s", out)
	}
	notRead = `{"Pod":2}`
	out := applicationsOf(t, map[string]interface{}{"application": "web"})
	if !strings.Contains(out, "in what was read") || !strings.Contains(out, `"application_not_read":2`) {
		t.Errorf("%s", out)
	}
}

// The word of a failing Pod beside the workload's own word reaches the model.
func TestApplicationsReasonCarriesThePodsWord(t *testing.T) {
	fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, `{"key":"shop/web","name":"web","source":"helm","status":"error",` +
			`"reason":{"kind":"Deployment","namespace":"shop","name":"web","status":"Progressing","pod_status":"ImagePullBackOff"},"objects":[]}`
	})
	out := applicationsOf(t, map[string]interface{}{"application": "shop/web"})
	if r := decode(t, out)["reason"].(map[string]interface{}); r["pod_status"] != "ImagePullBackOff" {
		t.Errorf("reason: %v", r)
	}
}

// A key is read directly, for the namespace asked; the objects are capped and the cut is said.
func TestApplicationsObjectsAreCapped(t *testing.T) {
	var objects []string
	for i := 0; i < 300; i++ {
		objects = append(objects, `{"kind":"ConfigMap","namespace":"shop","name":"c`+strconv.Itoa(i)+`"}`)
	}
	seen := fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, `{"key":"shop/web","name":"web","source":"helm","status":"unknown","total":300,"counts":{"ConfigMap":300},` +
			`"objects":[` + strings.Join(objects, ",") + `],"not_told":3,"searched_namespaces":["shop"],"limited_to_namespaces":true,"cluster_scoped_read":false}`
	})
	out := applicationsOf(t, map[string]interface{}{"application": "shop/web", "namespace": "shop"}, "shop")
	req := (*seen)[0]
	if !strings.HasSuffix(req.URL.Path, "/applications/objects") || req.URL.Query().Get("app") != "shop/web" || req.URL.Query().Get("namespaces") != "shop" {
		t.Fatalf("request: %s?%s", req.URL.Path, req.URL.RawQuery)
	}
	head := modelHead(t, out)
	for _, want := range []string{`"app_status": "unknown"`, `"objects_total": 300`, `"objects_listed": 200`, `"application_not_read": 3`,
		`"limited_to_namespaces": true`, `"cluster_scoped_read": false`} {
		if !strings.Contains(head, want) {
			t.Errorf("no %s: %s", want, head)
		}
	}
	if m := decode(t, out); len(m["objects"].([]interface{})) != appToolObjects {
		t.Errorf("objects: %d", len(m["objects"].([]interface{})))
	}
}

// 22 kinds refused in the same 200 namespaces are one group: the range and an object with a problem stay in the head.
func TestApplicationsDetailKeepsItsRangeBeforeTheUnread(t *testing.T) {
	var spaces, kinds []string
	for i := 0; i < 200; i++ {
		spaces = append(spaces, `"team-namespace-`+strconv.Itoa(i)+`"`)
	}
	all := "[" + strings.Join(spaces, ",") + "]"
	for i := 0; i < 22; i++ {
		kinds = append(kinds, `{"kind":"Kind`+strconv.Itoa(i)+`","namespaces":`+all+`}`)
	}
	fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, `{"key":"shop/web","name":"web","source":"helm","status":"error","total":2,"searched_namespaces":` + all + `,` +
			`"limited_to_namespaces":true,"kinds_not_read":[` + strings.Join(kinds, ",") + `],` +
			`"objects":[{"kind":"ConfigMap","name":"plain"},{"kind":"Pod","name":"broken","state":"error"}]}`
	})
	head := modelHead(t, applicationsOf(t, map[string]interface{}{"application": "shop/web"}))
	for _, want := range []string{`"and 190 more"`, `"limited_to_namespaces": true`, `"cluster_scoped_read": false`, `"Kind21"`,
		`"more_namespaces": 190`, `"broken"`} {
		if !strings.Contains(head, want) {
			t.Errorf("no %s: %s", want, head)
		}
	}
	if strings.Index(head, `"broken"`) > strings.Index(head, `"plain"`) {
		t.Errorf("the problem is not first: %s", head)
	}
}

// An Argo CD key without its closing slash is read as the listed key.
func TestApplicationsReadsAKeyWithoutItsClosingSlash(t *testing.T) {
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		switch {
		case !strings.HasSuffix(r.URL.Path, "/applications/objects"):
			return 200, `{"applications":[{"key":"argocd/shop/","name":"shop","source":"argocd","namespaces":["shop"],"status":"healthy","pods":{}}]}`
		case r.URL.Query().Get("app") == "argocd/shop/":
			return 200, `{"key":"argocd/shop/","name":"shop","source":"argocd","status":"healthy","total":1}`
		}
		return 200, `{"key":"argocd/shop","total":0}`
	})
	out := applicationsOf(t, map[string]interface{}{"application": "argocd/shop"})
	if m := decode(t, out); m["key"] != "argocd/shop/" {
		t.Errorf("%s", out)
	}
	if len(*seen) != 2 {
		t.Errorf("reads: %d", len(*seen))
	}
	out = applicationsOf(t, map[string]interface{}{"application": "other/shop"})
	if m := decode(t, out); m["candidates_total"] != float64(1) {
		t.Errorf("%s", out)
	}
}

// Pods that were not read are no count of 0, also where the application's namespace is beyond those the answer lists.
func TestApplicationsGivesNoCountOfAKindNotRead(t *testing.T) {
	var spaces []string
	for i := 0; i < 200; i++ {
		spaces = append(spaces, `"ns`+strconv.Itoa(i)+`"`)
	}
	fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, `{"applications":[` + appRowJSON("ns199", "web", "unknown") + `],` +
			`"kinds_not_read":[{"kind":"Pod","namespaces":[` + strings.Join(spaces, ",") + `]}]}`
	})
	row := decode(t, applicationsOf(t, nil))["applications"].([]interface{})[0].(map[string]interface{})
	if _, ok := row["pods"]; ok {
		t.Errorf("pods: %v", row)
	}
	if not, _ := row["not_read"].([]interface{}); len(not) != 1 || not[0] != "Pod" {
		t.Errorf("not_read: %v", row)
	}
}

// Candidates of a key that was not found in what a limited user may read do not say there is no such application.
func TestApplicationsCandidatesOfAKeyNotReadSaySo(t *testing.T) {
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/applications/objects") {
			return 200, `{"key":"payments/web","total":0,"limited_to_namespaces":true}`
		}
		return 200, `{"applications":[` + appRowJSON("shop", "web", "healthy") + `],"limited_to_namespaces":true}`
	})
	out := applicationsOf(t, map[string]interface{}{"application": "payments/web"}, "shop")
	want := "No application of this key in what was read; these have the name in it."
	if m := decode(t, out); m["note"] != want || m["candidates_total"] != float64(1) {
		t.Errorf("%s", out)
	}
}

// The name in a key of three parts, argocd/<name>/<installation id>, is the middle one.
func TestApplicationsFindsCandidatesByTheNameInAKeyOfThreeParts(t *testing.T) {
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/applications/objects") {
			return 200, `{"total":0}`
		}
		return 200, `{"applications":[` + appRowJSON("shop", "web", "healthy") + `]}`
	})
	out := applicationsOf(t, map[string]interface{}{"application": "argocd/web/east"})
	if m := decode(t, out); m["candidates_total"] != float64(1) {
		t.Errorf("%s", out)
	}
}

// An Argo CD application that the list does not hold is read by its key without the closing slash.
func TestApplicationsReadsAnUnlistedArgoKeyWithoutItsSlash(t *testing.T) {
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		if r.URL.Query().Get("app") == "argocd/platform-rbac/" {
			return 200, `{"key":"argocd/platform-rbac/","name":"platform-rbac","source":"argocd","status":"none","total":1}`
		}
		return 200, `{"total":0}`
	})
	out := applicationsOf(t, map[string]interface{}{"application": "argocd/platform-rbac"})
	if m := decode(t, out); m["key"] != "argocd/platform-rbac/" || len(*seen) != 2 {
		t.Errorf("%d reads: %s", len(*seen), out)
	}
}
