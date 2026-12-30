package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"testing"
)

// A graph of shop's Helm release web and a volume of another namespace's claim, which carries an application of its own.
func graphWithAHiddenVolume(t *testing.T, hidden, hiddenName string) *[]*http.Request {
	return fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"nodes":[{"id":"Deployment/shop/web","kind":"Deployment","name":"web","health":"ok","groupKey":"shop/web"},` +
			`{"id":"PersistentVolume//nfs-pay","kind":"PersistentVolume","name":"nfs-pay","groupKey":"` + hidden + `"}],"edges":[],` +
			`"group_names":{"shop/web":{"name":"web","namespace":"shop","source":"helm"},"` + hidden + `":{"name":"` + hiddenName + `","source":"argocd"}}}`
	})
}

func byApp(t *testing.T, namespaces ...string) string {
	t.Helper()
	out, err := handleResourceGraph(ctxFor("c1", namespaces...), map[string]interface{}{"namespace": "shop", "group_by": "app"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestALimitedGrantsApplicationsAreThoseOfTheObjectsItGets(t *testing.T) {
	seen := graphWithAHiddenVolume(t, "argocd/payments-prod/", "payments-prod")
	out := byApp(t, "shop")
	if (*seen)[0].URL.Query().Get("group_by") != "app" {
		t.Fatalf("request: %s", (*seen)[0].URL.RawQuery)
	}
	if strings.Contains(out, "payments") || strings.Contains(out, "group_names") || strings.Contains(out, "groupKey") {
		t.Fatalf("the answer holds what was taken out: %s", out)
	}
	if m := decode(t, out); m["applications_total"] != float64(1) || m["nodes"].([]interface{})[0].(map[string]interface{})["application"] != "web" {
		t.Fatalf("applications: %s", out)
	}
}

func TestANamesSuffixComparesOnlyWhatIsLeft(t *testing.T) {
	graphWithAHiddenVolume(t, "argocd/web/", "web")
	if out := byApp(t, "shop"); strings.Contains(out, "web (") {
		t.Fatalf("a suffix tells of an application the caller does not get: %s", out)
	}
	if out := byApp(t); !strings.Contains(out, "web (shop)") || !strings.Contains(out, "web (Argo CD)") {
		t.Fatalf("two applications of one name: %s", out)
	}
}

func TestTheApplicationSummaryIsCapped(t *testing.T) {
	var nodes, names []string
	for i := 0; i < 60; i++ {
		n := strconv.Itoa(i)
		nodes = append(nodes, `{"id":"d`+n+`","kind":"Deployment","name":"a`+n+`","groupKey":"shop/a`+n+`"}`)
		names = append(names, `"shop/a`+n+`":{"name":"a`+n+`","namespace":"shop","source":"name"}`)
	}
	// a group counts its members, and the unhealthy application comes first
	nodes = append(nodes, `{"id":"g","kind":"Pod","group":true,"count":30,"groupKey":"shop/a7"}`,
		`{"id":"bad","kind":"Pod","health":"error","groupKey":"shop/a59"}`,
		`{"id":"n","kind":"ConfigMap"}`, `{"id":"u","kind":"Secret","groupNotRead":true}`)
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"nodes":[` + strings.Join(nodes, ",") + `],"edges":[],"group_names":{` + strings.Join(names, ",") + `}}`
	})
	out := byApp(t)
	// ai-service indents the result and keeps its first 6,000 characters: the counts are within them
	var indented bytes.Buffer
	if err := json.Indent(&indented, []byte(out), "", "  "); err != nil {
		t.Fatal(err)
	}
	if indented.Len() <= 6000 || !strings.Contains(indented.String()[:6000], `"applications_total": 60`) {
		t.Fatalf("a cut answer loses the number of applications (%d characters)", indented.Len())
	}
	m := decode(t, out)
	unread := map[string]bool{}
	for _, n := range m["nodes"].([]interface{}) {
		node := n.(map[string]interface{})
		if node["application_unknown"] == true {
			unread[node["id"].(string)] = true
		}
	}
	if len(unread) != 1 || !unread["u"] {
		t.Fatalf("only what was not read says so: %v", unread)
	}
	apps := m["applications"].([]interface{})
	first, second := apps[0].(map[string]interface{}), apps[1].(map[string]interface{})
	if len(apps) != graphAppsCap || m["applications_total"] != float64(60) || m["truncated"] != nil || m["no_application"] != float64(1) || m["application_not_read"] != float64(1) {
		t.Fatalf("cap: %d %v %v %v", len(apps), m["applications_total"], m["no_application"], m["application_not_read"])
	}
	if first["name"] != "a59" || first["not_healthy"] != float64(1) || second["name"] != "a7" || second["counts_by_kind"].(map[string]interface{})["Pod"] != float64(30) {
		t.Fatalf("order: %v %v", first, second)
	}
}

func TestResourceGraphWithoutGroupByIsAsBefore(t *testing.T) {
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"nodes":[{"id":"p1","kind":"Pod","name":"a"}],"edges":[]}`
	})
	out, err := handleResourceGraph(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	const want = `{"namespace":"shop","counts_by_kind":{"Pod":1},"nodes_total":1,"edges_total":0,"nodes":[{"id":"p1","kind":"Pod","name":"a"}],"edges":[]}`
	if out != want || (*seen)[0].URL.Query().Has("group_by") {
		t.Fatalf("answer: %s (%s)", out, (*seen)[0].URL.RawQuery)
	}
	if _, err := handleResourceGraph(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "group_by": "instance"}, bearer()); !errors.Is(err, errBadRequest) {
		t.Fatalf("group_by takes app only: %v", err)
	}
	if err := validateCallArgs("resource_graph", map[string]interface{}{"namespace": "shop", "group_by": "app"}); err != nil {
		t.Fatalf("app passes the argument check: %v", err)
	}
}
