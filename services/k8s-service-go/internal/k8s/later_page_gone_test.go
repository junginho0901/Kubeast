package k8s

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// Only a first page's 404 says a kind is not served: a later one leaves the earlier pages short of the whole.
func TestPolicyReports_A404OnALaterPageFailsTheRead(t *testing.T) {
	const all = "/apis/wgpolicyk8s.io/v1alpha2/policyreports"
	read := func(path, namespace string) (policyReportSet, error) {
		s, _ := policyReportFake(t, map[string]func(http.ResponseWriter){
			prNamespaceReports: reportList("PolicyReportList", prOwnRow),
			all:                reportList("PolicyReportList", prOwnRow),
			path:               onePageThen404(prOwnRow),
		})
		view, _, err := s.policyReportView(context.Background(), namespace, false)
		return view, err
	}
	// the reports of the view: failed, and not as a cluster that serves no such kind
	for name, c := range map[string]struct{ path, namespace string }{"one namespace": {prNamespaceReports, "shop"}, "the cluster": {all, ""}} {
		view, err := read(c.path, c.namespace)
		if err == nil || apierrors.IsNotFound(err) {
			t.Errorf("%s: %d results, %v", name, len(view.results), err)
		}
	}
	// the cluster reports: what was read shows, with why the rest was not
	for name, namespace := range map[string]string{"one namespace": "shop", "the cluster": ""} {
		view, err := read(prClusterReports, namespace)
		if err != nil || view.clusterError == "" || len(view.results) == 0 {
			t.Errorf("cluster reports of %s: %d results, said %q, %v", name, len(view.results), view.clusterError, err)
		}
	}
}

func TestTimelineChanges_A404OnALaterPageOfApplicationsFailsTheSource(t *testing.T) {
	_, since, until := chgWindow()
	app := func(name string) map[string]interface{} {
		return map[string]interface{}{"apiVersion": "argoproj.io/v1alpha1", "kind": "Application",
			"metadata": map[string]interface{}{"name": name, "namespace": "shop"}}
	}
	api := &changesAPI{pageSize: 1, goneLater: "applications", apps: []map[string]interface{}{app("a"), app("b")}}
	res := chgRead(t, api.service(t), context.Background(), "shop", since, until)
	if answer := chgJSON(t, res); strings.Contains(answer, "not served") || !strings.Contains(answer, "list applications.argoproj.io") {
		t.Fatalf("the source is not said to have failed: %s", answer)
	}
}

// onePageThen404 answers one item with more to come, and a 404 to every later page.
func onePageThen404(item string) func(http.ResponseWriter) {
	asked := 0
	return func(w http.ResponseWriter) {
		if asked++; asked == 1 {
			_, _ = w.Write([]byte(`{"apiVersion":"v1","kind":"List","metadata":{"continue":"2"},"items":[` + item + `]}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`))
	}
}

func TestLaterPage404IsNotNone(t *testing.T) {
	const gw = `{"apiVersion":"gateway.networking.k8s.io/v1","kind":"Gateway","metadata":{"name":"g","namespace":"shop"}}`
	gone := apierrors.NewNotFound(schema.GroupResource{Resource: "things"}, "")
	twoPages := func(o metav1.ListOptions) (*unstructured.UnstructuredList, error) {
		if o.Continue != "" {
			return nil, gone
		}
		l := &unstructured.UnstructuredList{Items: []unstructured.Unstructured{{Object: map[string]interface{}{"metadata": map[string]interface{}{"name": "a"}}}}}
		l.SetContinue("2")
		return l, nil
	}

	t.Run("operator issues", func(t *testing.T) {
		if _, _, err := operatorPages(context.Background(), operatorKind{}, time.Now(), func(o metav1.ListOptions) (*unstructured.UnstructuredList, error) {
			l, err := twoPages(o)
			if l != nil {
				l.Items = nil
			}
			return l, err
		}); err == nil {
			t.Fatal("the kind is read as not served")
		}
	})
	t.Run("gateways of the orphan check", func(t *testing.T) {
		s, _ := policyReportFake(t, map[string]func(http.ResponseWriter){"/apis/gateway.networking.k8s.io/v1/gateways": onePageThen404(gw)})
		var got error
		in := &HygieneInput{ExtraUses: map[string]bool{}}
		collectOrphanUses(context.Background(), s, s.clientsetCtx(context.Background()), func(what string, err error) bool {
			if what == "gateways" {
				got = err
			}
			return err == nil
		}, in)
		if got == nil {
			t.Fatal("the gateways are taken as read whole")
		}
	})
	t.Run("gitops list", func(t *testing.T) {
		s, _ := policyReportFake(t, map[string]func(http.ResponseWriter){"/apis/argoproj.io/v1alpha1/applications": onePageThen404(`{"apiVersion":"argoproj.io/v1alpha1","kind":"Application","metadata":{"name":"a"}}`)})
		m := resourceMatch{gvr: argoApplications, namespaced: true, kind: "Application"}
		if r := s.readGitopsPages(context.Background(), m, "argocd", "", 100); r.err == nil || apierrors.IsNotFound(r.err) {
			t.Fatalf("read as none: %v", r.err)
		}
	})
	t.Run("streamed list of a limited grant", func(t *testing.T) {
		list := func(string) func(metav1.ListOptions) (rawPage, error) {
			return func(o metav1.ListOptions) (rawPage, error) {
				l, err := twoPages(o)
				return rawPage{list: l}, err
			}
		}
		_, _, err := streamNamespaces([]string{"shop"}, list, metav1.ListOptions{}, 1, 10,
			func(string, string) error { return nil }, func(map[string]interface{}, *string) error { return nil })
		if err == nil {
			t.Fatal("the namespace is skipped as if it were not there")
		}
	})
	t.Run("routes of a path", func(t *testing.T) {
		s, _ := policyReportFake(t, map[string]func(http.ResponseWriter){"/apis/gateway.networking.k8s.io/v1/httproutes": onePageThen404(`{"apiVersion":"gateway.networking.k8s.io/v1","kind":"HTTPRoute","metadata":{"name":"r","namespace":"shop"}}`)})
		r := &pathReader{dyn: s.dynamicCtx(context.Background()), gvr: func(resource string) schema.GroupVersionResource {
			return schema.GroupVersionResource{Group: gatewayAPIGroup, Version: "v1", Resource: resource}
		}}
		_, _, err := r.listRoutes(context.Background(), "HTTPRoute", func(*unstructured.Unstructured) bool { return true })
		if err == nil || apierrors.IsNotFound(err) {
			t.Fatalf("read as no routes: %v", err)
		}
	})
}
