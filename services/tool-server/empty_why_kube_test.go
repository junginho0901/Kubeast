package main

import (
	"errors"
	"net/http"
	"strings"
	"testing"
)

func withKube(t *testing.T) {
	t.Helper()
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	t.Setenv("AI_EMPTY_RESULT_KUBE", "true")
}

// kubeCluster stands in for the cluster: the namespaces that exist (the others answer NotFound), the namespaces the
// person is refused (forbidden), and the pod rows of /pods/page by name.
type kubeCluster struct {
	namespaces []string
	forbidden  []string
	pods       []string // namespace/name/created
}

func (c *kubeCluster) install(t *testing.T) (kubectl *[][]string, store *[]*http.Request) {
	t.Helper()
	kubectl = fakeKubectl(t, func(args []string) (string, error) {
		a := verb(args)
		if len(a) >= 3 && a[0] == "get" && a[1] == "namespace" {
			for _, f := range c.forbidden {
				if a[2] == f {
					return `Error from server (Forbidden): namespaces "` + f + `" is forbidden: User cannot get resource "namespaces"`, errors.New("exit 1")
				}
			}
			for _, n := range c.namespaces {
				if a[2] == n {
					return "namespace/" + n, nil
				}
			}
			return `Error from server (NotFound): namespaces "` + a[2] + `" not found`, errors.New("exit 1")
		}
		if len(a) >= 2 && a[0] == "get" && a[1] == "namespaces" {
			return "NAME\n" + strings.Join(c.namespaces, "\n"), nil
		}
		return "", errors.New("unexpected " + strings.Join(a, " "))
	})
	store = fakeK8sService(t, func(r *http.Request) (int, string) {
		path := strings.TrimPrefix(r.URL.Path, "/api/v1")
		q := r.URL.Query()
		switch path {
		case "/pods/page":
			var items []string
			for _, p := range c.pods {
				f := strings.Split(p, "/")
				if q.Get("namespace") != "" && q.Get("namespace") != f[0] {
					continue
				}
				if !strings.Contains(f[1], q.Get("q")) {
					continue
				}
				items = append(items, `{"name":"`+f[1]+`","namespace":"`+f[0]+`","created_at":"`+f[2]+`"}`)
			}
			return 200, `{"items":[` + strings.Join(items, ",") + `],"total":` + itoa(len(items)) + `}`
		case "/logsearch/labels", "/namespaces/shop/logsearch/labels":
			return 200, `{"values":["k8s_namespace_name","k8s_pod_name","app"]}`
		case "/prometheus/query":
			return 200, `{"available":true,"results":[]}`
		}
		return 200, `{"resultType":"streams","lines":[]}`
	})
	return kubectl, store
}

// A pod replaced by a rollout: its name is not there, the pods of the same workload are, with when they were made.
func TestEmptyWhyKube_ARolledOutPodGivesTheCurrentPods(t *testing.T) {
	withKube(t)
	c := &kubeCluster{namespaces: []string{"shop"}, pods: []string{
		"shop/web-7d9f8c6b5-new11/2026-12-19T01:00:00Z", "shop/web-7d9f8c6b5-new22/2026-12-19T01:00:05Z",
		"shop/web-5c4b3a2d1-old99/2026-12-18T09:00:00Z", "shop/db-0/2026-12-01T00:00:00Z",
	}}
	_, store := c.install(t)
	why := emptyWhyOf(t, `rate(http_requests_total{namespace="shop", pod="web-5c4b3a2d1-gone1"}[5m])`, false)
	for _, want := range []string{"Kubernetes: ", "There is no pod named web-5c4b3a2d1-gone1 in the namespace shop now.", "Pods whose name holds web: web-7d9f8c6b5-new22 (created 2026-12-19T01:00:05Z)", "stays under it"} {
		if !strings.Contains(why, want) {
			t.Errorf("lacks %q: %s", want, why)
		}
	}
	if strings.Contains(why, "db-0") {
		t.Errorf("a pod of another workload: %s", why)
	}
	reads := 0
	for _, r := range *store {
		if strings.HasSuffix(r.URL.Path, "/pods/page") {
			reads++
		}
	}
	if reads != 1 {
		t.Errorf("pod reads %d", reads)
	}
}

// A pod that is there gets no Kubernetes line.
func TestEmptyWhyKube_ALivePodSaysNothing(t *testing.T) {
	withKube(t)
	(&kubeCluster{namespaces: []string{"shop"}, pods: []string{"shop/web-7d9f8c6b5-new11/2026-12-19T01:00:00Z"}}).install(t)
	if why := emptyWhyOf(t, `up{namespace="shop", pod="web-7d9f8c6b5-new11"}`, false); strings.Contains(why, "Kubernetes:") {
		t.Fatal(why)
	}
}

// A namespace the cluster does not have: said, with the similar names the person can read.
func TestEmptyWhyKube_ANamespaceThatIsNotThere(t *testing.T) {
	withKube(t)
	(&kubeCluster{namespaces: []string{"shop", "shop-staging", "billing"}}).install(t)
	why := emptyWhyOf(t, `up{namespace="shop-stagin"}`, false)
	if !strings.Contains(why, "Kubernetes: The namespace shop-stagin is not in the cluster. Namespaces you can read with a similar name: shop-staging.") {
		t.Fatal(why)
	}
}

// A namespace the person may not read is never named and nothing is said of it, whether it exists or not.
func TestEmptyWhyKube_AForbiddenNamespaceIsNeverNamed(t *testing.T) {
	withKube(t)
	c := &kubeCluster{namespaces: []string{"shop"}, forbidden: []string{"secret-team"}, pods: []string{"secret-team/web-1/2026-12-19T01:00:00Z"}}
	_, store := c.install(t)
	why := emptyWhyOf(t, `up{namespace="secret-team", pod="web-9"}`, false)
	if strings.Contains(why, "Kubernetes:") || strings.Contains(why, "secret-team") && strings.Contains(why, "not in the cluster") {
		t.Fatalf("said something of a namespace the person may not read: %s", why)
	}
	for _, r := range *store {
		if strings.HasSuffix(r.URL.Path, "/pods/page") {
			t.Errorf("the pods of a namespace the person may not read were read: %s", r.URL)
		}
	}
}

// A failed read says nothing.
func TestEmptyWhyKube_AFailedReadSaysNothing(t *testing.T) {
	withKube(t)
	fakeKubectl(t, func(args []string) (string, error) {
		return "the connection to the server was refused", errors.New("exit 1")
	})
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/pods/page") {
			return 500, `{"detail":"x"}`
		}
		return 200, `{"available":true,"results":[]}`
	})
	if why := emptyWhyOf(t, `up{namespace="shop", pod="web-1"}`, false); strings.Contains(why, "Kubernetes:") {
		t.Fatal(why)
	}
	fakeKubectl(t, func(args []string) (string, error) { return "namespace/shop", nil })
	if why := emptyWhyOf(t, `up{namespace="shop", pod="web-1"}`, false); strings.Contains(why, "Kubernetes:") {
		t.Fatal(why)
	}
}

// A log selector that writes namespace where the store labels k8s_namespace_name is told the store's name.
func TestEmptyWhyKube_LokiLabelNameOfTheStore(t *testing.T) {
	withKube(t)
	(&kubeCluster{namespaces: []string{"shop"}}).install(t)
	out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": `{namespace="shop"} |= "err"`, "namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	why, _ := decode(t, out)["empty_why"].(string)
	if !strings.Contains(why, "This log store labels its streams k8s_namespace_name, not namespace: write k8s_namespace_name in the selector.") {
		t.Fatal(why)
	}
}

// Off, or without the first step's switch, no read goes out for it.
func TestEmptyWhyKube_OffReadsNothing(t *testing.T) {
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	t.Setenv("AI_EMPTY_RESULT_KUBE", "")
	kubectl, store := (&kubeCluster{}).install(t)
	why := emptyWhyOf(t, `up{namespace="gone", pod="web-1"}`, false)
	if strings.Contains(why, "Kubernetes:") || len(*kubectl) != 0 || len(*store) != 2 {
		t.Fatalf("%d kubectl runs, %d store reads: %s", len(*kubectl), len(*store), why)
	}
	t.Setenv("AI_EMPTY_RESULT_WHY", "")
	t.Setenv("AI_EMPTY_RESULT_KUBE", "true")
	kubectl, _ = (&kubeCluster{}).install(t)
	emptyWhyOf(t, `up{namespace="gone", pod="web-1"}`, false)
	if len(*kubectl) != 0 {
		t.Errorf("without ai.emptyResultWhy: %d kubectl runs", len(*kubectl))
	}
}

// logsearch and traces name a namespace and a pod by their arguments and attributes.
func TestEmptyWhyKube_LogsearchAndTraces(t *testing.T) {
	withKube(t)
	(&kubeCluster{namespaces: []string{"shop"}}).install(t)
	out, err := handleLogSearch(ctxFor("c1"), map[string]interface{}{"namespace": "gone-ns", "text": "x"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if why, _ := decode(t, out)["empty_why"].(string); !strings.Contains(why, "The namespace gone-ns is not in the cluster.") {
		t.Errorf("logsearch: %s", out)
	}
	out, err = handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": `{ resource.k8s.namespace.name = "gone-ns" }`}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if why, _ := decode(t, out)["empty_why"].(string); !strings.Contains(why, "The namespace gone-ns is not in the cluster.") {
		t.Errorf("traces: %s", out)
	}
}

func TestSelectorEqualities_ExactMatchersOnly(t *testing.T) {
	got := selectorEqualities(`up{namespace="shop", pod=~"web-.*", job!="x", container="a,b"}`)
	if got["namespace"] != "shop" || got["container"] != "a,b" || len(got) != 2 {
		t.Fatalf("%v", got)
	}
}
