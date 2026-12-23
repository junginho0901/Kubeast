package main

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func withKube(t *testing.T) {
	t.Helper()
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	t.Setenv("AI_EMPTY_RESULT_KUBE", "true")
}

// ctxReading is a call by a person who holds the read the screen's namespace list asks, in the cluster.
func ctxReading(cluster string, namespaces ...string) context.Context {
	payload := auth.TokenPayload{Perms: auth.PermissionMatrix{cluster: {auth.PermObjectsRead}}}
	if len(namespaces) > 0 {
		payload.Namespaces = map[string][]string{cluster: namespaces}
	}
	return ctxWithPayload(cluster, payload)
}

// kubeCluster stands in for the cluster: the namespaces that exist (the others answer NotFound), the namespaces the
// person is refused (forbidden), and the pod rows of /pods/page by name.
type kubeCluster struct {
	namespaces []string
	forbidden  []string
	pods       []string // namespace/name/created
	total      int      // when above the rows given, the total the pod page reports (more rows than it gave)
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
				// the search matches a row's name and its namespace, as k8s-service's does (and its node and address)
				if !strings.Contains(f[1], q.Get("q")) && !strings.Contains(f[0], q.Get("q")) {
					continue
				}
				items = append(items, `{"name":"`+f[1]+`","namespace":"`+f[0]+`","created_at":"`+f[2]+`"}`)
			}
			return 200, `{"items":[` + strings.Join(items, ",") + `],"total":` + itoa(max(len(items), c.total)) + `}`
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
		"shop/web-7d9f8c6b5-nqrst/2026-12-19T01:00:00Z", "shop/web-7d9f8c6b5-vwxz2/2026-12-19T01:00:05Z",
		"shop/web-5c8b9d6f4-hjklm/2026-12-18T09:00:00Z", "shop/db-0/2026-12-01T00:00:00Z",
	}}
	_, store := c.install(t)
	why := emptyWhyOf(t, `rate(http_requests_total{namespace="shop", pod="web-5c8b9d6f4-bcdfg"}[5m])`, false)
	for _, want := range []string{"Kubernetes: ", "There is no pod named web-5c8b9d6f4-bcdfg in the namespace shop now.", "Pods whose name holds web: web-7d9f8c6b5-vwxz2 (created 2026-12-19T01:00:05Z)", "stays under it"} {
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

// A namespace named as its workload: the search matches every pod of the namespace, and only those whose name holds the
// stem are given as the workload's pods.
func TestEmptyWhyKube_OnlyPodsWhoseNameHoldsTheStemAreGiven(t *testing.T) {
	withKube(t)
	c := &kubeCluster{namespaces: []string{"cart"}, pods: []string{
		"cart/cart-5c8b9d6f4-hjklm/2026-12-18T09:00:00Z", "cart/redis-0/2026-12-19T03:00:00Z", "cart/postgres-0/2026-12-19T02:00:00Z",
	}}
	c.install(t)
	why := emptyWhyOf(t, `up{namespace="cart", pod="cart-7d9f8c6b5-bcdfg"}`, false)
	if !strings.Contains(why, "Pods whose name holds cart: cart-5c8b9d6f4-hjklm (created 2026-12-18T09:00:00Z);") || strings.Contains(why, "redis-0") || strings.Contains(why, "postgres-0") {
		t.Fatal(why)
	}
	c.pods = []string{"cart/redis-0/2026-12-19T03:00:00Z"}
	if why := emptyWhyOf(t, `up{namespace="cart", pod="cart-7d9f8c6b5-bcdfg"}`, false); !strings.Contains(why, "No pod name holds cart.") || strings.Contains(why, "redis-0") {
		t.Fatal(why)
	}
}

// A pod that is there gets no Kubernetes line.
func TestEmptyWhyKube_ALivePodSaysNothing(t *testing.T) {
	withKube(t)
	(&kubeCluster{namespaces: []string{"shop"}, pods: []string{"shop/web-7d9f8c6b5-nqrst/2026-12-19T01:00:00Z"}}).install(t)
	if why := emptyWhyOf(t, `up{namespace="shop", pod="web-7d9f8c6b5-nqrst"}`, false); strings.Contains(why, "Kubernetes:") {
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
	out, err := handleLokiQuery(ctxReading("c1"), map[string]interface{}{"logql": `{namespace="shop"} |= "err"`, "namespace": "shop"}, bearer())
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
	out, err := handleLogSearch(ctxReading("c1"), map[string]interface{}{"namespace": "gone-ns", "text": "x"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if why, _ := decode(t, out)["empty_why"].(string); !strings.Contains(why, "The namespace gone-ns is not in the cluster.") {
		t.Errorf("logsearch: %s", out)
	}
	out, err = handleTracesSearch(ctxReading("c1"), map[string]interface{}{"traceql": `{ resource.k8s.namespace.name = "gone-ns" }`}, bearer())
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

// The pod is placed in the namespace of its own selector, not in one another selector of the query names.
func TestKubeInputFromPromQL_ThePodTakesItsOwnSelectorsNamespace(t *testing.T) {
	cases := []struct{ promql, namespace, pod string }{
		{`up{namespace="monitoring"} and on() kube_pod_info{namespace="shop", pod="web-1"}`, "shop", "web-1"},
		{`kube_pod_info{namespace="shop", pod="web-1"} and on() up{namespace="monitoring"}`, "shop", "web-1"},
		{`up{namespace="monitoring"} and on() kube_pod_info{pod="web-1"}`, "", "web-1"},
		{`up{namespace="monitoring"} and on() kube_x{job="a"}`, "monitoring", ""},
		{`kube_pod_info{namespace="shop", pod="web-1"}`, "shop", "web-1"},
	}
	for _, c := range cases {
		if got := kubeInputFromPromQL(c.promql); got.namespace != c.namespace || got.pod != c.pod {
			t.Errorf("%s: %q %q", c.promql, got.namespace, got.pod)
		}
	}
}

// A pod that is there is never said to be missing: the name is looked for in every row read, before the newest three
// are chosen, and a list the store cut says nothing.
func TestEmptyWhyKube_ThePodAskedForIsFoundAmongAllTheRows(t *testing.T) {
	withKube(t)
	c := &kubeCluster{namespaces: []string{"shop"}, pods: []string{
		"shop/web-7d9f8c6b5-bcdfg/2026-12-01T00:00:00Z", // the oldest
		"shop/web-7d9f8c6b5-hjklm/2026-12-19T01:00:00Z", "shop/web-7d9f8c6b5-nqrst/2026-12-19T01:00:01Z", "shop/web-7d9f8c6b5-vwxz2/2026-12-19T01:00:02Z",
	}}
	c.install(t)
	why := emptyWhyOf(t, `up{namespace="shop", pod="web-7d9f8c6b5-bcdfg"}`, false)
	if strings.Contains(why, "There is no pod named") {
		t.Fatalf("a pod that is there, said missing: %s", why)
	}
	// more rows than were read: absence proves nothing
	c.total = 80
	why = emptyWhyOf(t, `up{namespace="shop", pod="web-7d9f8c6b5-zzzzz"}`, false)
	if strings.Contains(why, "There is no pod named") {
		t.Fatalf("a cut list said a pod missing: %s", why)
	}
	// and the missing pod of a whole list is still said
	c.total = 0
	if why = emptyWhyOf(t, `up{namespace="shop", pod="web-7d9f8c6b5-zzzzz"}`, false); !strings.Contains(why, "There is no pod named web-7d9f8c6b5-zzzzz in the namespace shop now.") {
		t.Fatalf("control: %s", why)
	}
}

// A name that is not of the shape Kubernetes gives never reaches kubectl, in a PromQL, a LogQL or a TraceQL text.
func TestEmptyWhyKube_ANamespaceThatIsNotAnameNeverReachesKubectl(t *testing.T) {
	withKube(t)
	kubectl, _ := (&kubeCluster{namespaces: []string{"shop"}}).install(t)
	for _, q := range []string{`up{namespace="--kubeconfig=/x"}`, `up{namespace="-A"}`, `up{namespace="a b"}`, `up{namespace="Shop"}`, `up{namespace="` + strings.Repeat("a", 64) + `"}`} {
		if why := emptyWhyOf(t, q, false); strings.Contains(why, "Kubernetes:") {
			t.Errorf("%s: %s", q, why)
		}
	}
	if _, err := handleTracesSearch(ctxReading("c1"), map[string]interface{}{"traceql": `{ resource.k8s.namespace.name = "-A" }`}, bearer()); err != nil {
		t.Fatal(err)
	}
	if _, err := handleLokiQuery(ctxReading("c1"), map[string]interface{}{"logql": `{k8s_namespace_name="--server=x"} |= "e"`}, bearer()); err != nil {
		t.Fatal(err)
	}
	if _, err := handleLogSearch(ctxReading("c1"), map[string]interface{}{"namespace": "--kubeconfig=/x", "text": "x"}, bearer()); err == nil {
		t.Log("logsearch refused the argument elsewhere or read nothing")
	}
	for _, c := range *kubectl {
		if strings.Contains(strings.Join(c, " "), "--kubeconfig=/x") || strings.Contains(strings.Join(c, " "), "-A") && has(c, "namespace") {
			t.Errorf("a name of a query reached kubectl: %v", c)
		}
	}
	if n := len(*kubectl); n != 0 {
		t.Errorf("%d kubectl runs for names that are not names: %v", n, *kubectl)
	}
}

// The similar-names search is a read of the budget, so a namespace that is not there and a grant limited to namespaces
// cost two kubectl runs at the most, each within the read time.
func TestEmptyWhyKube_TheSimilarNamesSearchIsInsideTheBudgetAndTheTime(t *testing.T) {
	withKube(t)
	var deadlines int
	kubectlAsNoOne(t)
	orig := kubectlExec
	var calls [][]string
	kubectlExec = func(ctx context.Context, args []string, _ *string) ([]byte, error) {
		calls = append(calls, args)
		if _, ok := ctx.Deadline(); ok {
			deadlines++
		}
		a := verb(args)
		if len(a) >= 3 && a[1] == "namespace" {
			return []byte(`Error from server (NotFound): namespaces "shop-stagin" not found`), errors.New("exit 1")
		}
		return []byte("NAME\nshop-staging"), nil
	}
	t.Cleanup(func() { kubectlExec = orig })
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"available":true,"results":[]}` })
	grant := ctxReading("c1", "shop-staging", "shop-staging-a", "shop-staging-b", "shop-staging-c")
	out, err := handlePrometheusQuery(grant, map[string]interface{}{"promql": `up{namespace="shop-stagin"}`}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if why, _ := decode(t, out)["empty_why"].(string); !strings.Contains(why, "The namespace shop-stagin is not in the cluster.") {
		t.Fatalf("%s", out)
	}
	if len(calls) > 2 || deadlines != len(calls) {
		t.Errorf("%d kubectl runs, %d with a time limit: %v", len(calls), deadlines, calls)
	}
}

// The pod read has the read time too.
func TestEmptyWhyKube_ThePodReadHasATimeLimit(t *testing.T) {
	withKube(t)
	was := whyReadTimeout
	whyReadTimeout = 40 * time.Millisecond
	t.Cleanup(func() { whyReadTimeout = was })
	fakeKubectl(t, func(args []string) (string, error) { return "namespace/shop", nil })
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/pods/page") {
			time.Sleep(300 * time.Millisecond)
			return 200, `{"items":[],"total":0}`
		}
		return 200, `{"available":true,"results":[]}`
	})
	began := time.Now()
	why := emptyWhyOf(t, `up{namespace="shop", pod="web-7d9f8c6b5-bcdfg"}`, false)
	if strings.Contains(why, "There is no pod named") || time.Since(began) > 250*time.Millisecond {
		t.Fatalf("after %s: %s", time.Since(began), why)
	}
}

// The namespace read answers to the same gate as the screen's namespace list: without it no name of the cluster is
// given and the line says only that the namespace could not be checked.
func TestEmptyWhyKube_ANamespaceReadWithoutTheListPermissionGivesNoName(t *testing.T) {
	withKube(t)
	for name, ctx := range map[string]context.Context{
		"another permission":        ctxWithPayload("c1", auth.TokenPayload{Perms: auth.PermissionMatrix{"c1": {"resource.pod.read"}}}),
		"the permission of another": ctxWithPayload("c1", auth.TokenPayload{Perms: auth.PermissionMatrix{"c2": {auth.PermObjectsRead}}}),
		"no person":                 withClusterID(context.Background(), "c1"),
	} {
		kubectl, _ := (&kubeCluster{namespaces: []string{"shop", "shop-staging"}}).install(t)
		out, err := handlePrometheusQuery(ctx, map[string]interface{}{"promql": `up{namespace="shop-stagin"}`}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		why, _ := decode(t, out)["empty_why"].(string)
		if strings.Contains(why, "shop-staging") || strings.Contains(why, "not in the cluster") || !strings.Contains(why, "Whether the namespace shop-stagin is in the cluster could not be checked.") {
			t.Errorf("%s: %s", name, why)
		}
		if len(*kubectl) != 0 {
			t.Errorf("%s: kubectl ran: %v", name, *kubectl)
		}
	}
}

// A namespace that is there gives the same answer to a person who holds the list permission as before the gate: nothing.
func TestEmptyWhyKube_ALiveNamespaceStaysSilentForAPersonWhoMayList(t *testing.T) {
	withKube(t)
	(&kubeCluster{namespaces: []string{"shop"}}).install(t)
	if why := emptyWhyOf(t, `up{namespace="shop"}`, false); strings.Contains(why, "Kubernetes:") {
		t.Fatal(why)
	}
}
