package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	fakediscovery "k8s.io/client-go/discovery/fake"
	fakedynamic "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// gitopsService serves the kinds given (group/version → plural → Kind) and the objects; refuse answers a list with an error.
func gitopsService(t *testing.T, kinds map[string]map[string]string, refuse func(plural, namespace string) error, objects ...runtime.Object) *Service {
	t.Helper()
	cs := fake.NewSimpleClientset()
	disc := cs.Discovery().(*fakediscovery.FakeDiscovery)
	listKinds := map[schema.GroupVersionResource]string{}
	for gv, plurals := range kinds {
		list := &metav1.APIResourceList{GroupVersion: gv}
		parsed, _ := schema.ParseGroupVersion(gv)
		for plural, kind := range plurals {
			list.APIResources = append(list.APIResources, metav1.APIResource{Name: plural, SingularName: strings.ToLower(kind), Kind: kind, Namespaced: true})
			listKinds[parsed.WithResource(plural)] = kind + "List"
		}
		disc.Resources = append(disc.Resources, list)
	}
	dyn := fakedynamic.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), listKinds, objects...)
	dyn.PrependReactor("list", "*", func(a k8stesting.Action) (bool, runtime.Object, error) {
		if refuse != nil {
			if err := refuse(a.GetResource().Resource, a.GetNamespace()); err != nil {
				return true, nil, err
			}
		}
		return false, nil, nil
	})
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{dynamic: dyn, discovery: disc})
	return s
}

func argoApp(ns, name, repo string, status map[string]interface{}) *unstructured.Unstructured {
	return obj("argoproj.io/v1alpha1", "Application", ns, name, map[string]interface{}{
		"project": "p",
		"source":  map[string]interface{}{"repoURL": repo, "path": "x"},
	}, status)
}

var argoKinds = map[string]map[string]string{"argoproj.io/v1alpha1": {"applications": "Application", "rollouts": "Rollout"}}

func TestGitopsListSummarisesAndLeavesNoCredentialsOrBigStatus(t *testing.T) {
	big := make([]interface{}, 300)
	for i := range big {
		big[i] = map[string]interface{}{"kind": "ConfigMap", "name": fmt.Sprint("cm", i), "status": "Synced"}
	}
	s := gitopsService(t, argoKinds, nil, argoApp("argocd", "web", "https://u:SECRETTOKEN@git.example/r.git", map[string]interface{}{
		"sync": map[string]interface{}{"status": "OutOfSync"}, "health": map[string]interface{}{"status": "Degraded"}, "resources": big,
	}))
	got, err := s.GetGitopsApps(context.Background(), "argocd")
	if err != nil {
		t.Fatal(err)
	}
	text, _ := json.Marshal(got)
	if strings.Contains(string(text), "SECRETTOKEN") || strings.Contains(string(text), "cm299") {
		t.Fatalf("credential or status.resources reached the answer: %.300s", text)
	}
	if got.Total != 1 || got.Items[0]["stage"] != "critical" || got.Items[0]["plural"] != "applications" || got.Kinds[0].Count != 1 || !got.Kinds[0].Served {
		t.Fatalf("answer: %s", text)
	}
}

func TestGitopsListSaysACRDThatIsNotThereIsNotServedNotEmpty(t *testing.T) {
	s := gitopsService(t, argoKinds, nil)
	got, err := s.GetGitopsApps(context.Background(), "flux")
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Kinds) != 6 || got.Total != 0 {
		t.Fatalf("%+v", got)
	}
	for _, k := range got.Kinds {
		if k.Served || k.Forbidden {
			t.Fatalf("a kind the cluster lacks is neither served nor refused: %+v", k)
		}
	}
	if _, err := s.GetGitopsApps(context.Background(), "nope"); err == nil {
		t.Fatal("unknown tool")
	}
}

func TestGitopsListRefusalIsNamedNotCountedAsNone(t *testing.T) {
	deny := func(plural, ns string) error {
		return apierrors.NewForbidden(schema.GroupResource{Group: "argoproj.io", Resource: plural}, "", errors.New("RBAC"))
	}
	s := gitopsService(t, argoKinds, deny, argoApp("argocd", "web", "r", nil))
	got, err := s.GetGitopsApps(context.Background(), "argocd")
	if err != nil {
		t.Fatal(err)
	}
	if !got.Kinds[0].Forbidden || got.Total != 0 || !got.Kinds[0].Served {
		t.Fatalf("all refused: %+v", got.Kinds[0])
	}
}

func TestGitopsListOfALimitedGrantReadsItsNamespacesAndNamesTheRefusedOnes(t *testing.T) {
	deny := func(plural, ns string) error {
		switch ns {
		case "":
			return errors.New("the grant may not list every namespace")
		case "b":
			return apierrors.NewForbidden(schema.GroupResource{Group: "argoproj.io", Resource: plural}, "", errors.New("RBAC"))
		}
		return nil
	}
	s := gitopsService(t, argoKinds, deny, argoApp("a", "one", "r", nil), argoApp("b", "two", "r", nil), argoApp("c", "other", "r", nil))
	ctx := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u", Namespaces: map[string][]string{"default": {"a", "b"}}})
	got, err := s.GetGitopsApps(ctx, "argocd")
	if err != nil {
		t.Fatal(err)
	}
	k := got.Kinds[0]
	if got.Total != 1 || got.Items[0]["name"] != "one" || k.Forbidden || len(k.ForbiddenNamespaces) != 1 || k.ForbiddenNamespaces[0] != "b" {
		t.Fatalf("%+v %+v", got.Items, k)
	}
}

func TestGitopsListReadsPagesAndStopsAtItsLimit(t *testing.T) {
	var objects []runtime.Object
	for i := 0; i < GitopsMaxItems+50; i++ {
		objects = append(objects, argoApp("argocd", fmt.Sprintf("app-%04d", i), "r", nil))
	}
	s := gitopsService(t, argoKinds, nil, objects...)
	got, err := s.GetGitopsApps(context.Background(), "argocd")
	if err != nil {
		t.Fatal(err)
	}
	if got.Total != GitopsMaxItems || !got.Truncated {
		t.Fatalf("total %d truncated %v", got.Total, got.Truncated)
	}
}

func TestGitopsListOtherFailureIsInTheKindWithoutAnAddress(t *testing.T) {
	boom := func(plural, ns string) error {
		return errors.New(`Get "https://10.0.0.1:6443/apis": dial tcp 10.0.0.1:6443: connect: connection refused`)
	}
	s := gitopsService(t, argoKinds, boom)
	got, err := s.GetGitopsApps(context.Background(), "rollouts")
	if err != nil {
		t.Fatal(err)
	}
	if got.Kinds[0].Error == "" || strings.Contains(got.Kinds[0].Error, "10.0.0.1") {
		t.Fatalf("%+v", got.Kinds[0])
	}
}

func TestGitopsItemsNameTheirKindForTheDrawer(t *testing.T) {
	rollout := obj("argoproj.io/v1alpha1", "Rollout", "shop", "web", map[string]interface{}{"strategy": map[string]interface{}{"canary": map[string]interface{}{}}}, nil)
	s := gitopsService(t, argoKinds, nil, argoApp("argocd", "web", "r", nil), rollout)
	for tool, kind := range map[string]string{"argocd": "Application", "rollouts": "Rollout"} {
		got, err := s.GetGitopsApps(context.Background(), tool)
		if err != nil || len(got.Items) != 1 {
			t.Fatalf("%s: %v %+v", tool, err, got)
		}
		if got.Items[0]["kind"] != kind {
			t.Fatalf("%s: an item's kind is %v, the drawer opens it by %s", tool, got.Items[0]["kind"], kind)
		}
	}
}

func TestGitopsListNamesTheNamespacesAGrantReadItIn(t *testing.T) {
	s := gitopsService(t, argoKinds, nil, argoApp("a", "one", "r", nil))
	whole, err := s.GetGitopsApps(context.Background(), "argocd")
	if err != nil || len(whole.ReadNamespaces) != 0 {
		t.Fatalf("a grant of the whole cluster names none: %v %+v", err, whole.ReadNamespaces)
	}
	ctx := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u", Namespaces: map[string][]string{"default": {"b", "a"}}})
	got, err := s.GetGitopsApps(ctx, "argocd")
	if err != nil || len(got.ReadNamespaces) != 2 {
		t.Fatalf("a limited grant names the namespaces it was read in: %v %+v", err, got.ReadNamespaces)
	}
}

func TestGitopsKindsAfterTheCutAreNotReadAndNotCountedAsEmpty(t *testing.T) {
	kinds := map[string]map[string]string{
		"kustomize.toolkit.fluxcd.io/v1": {"kustomizations": "Kustomization"},
		"helm.toolkit.fluxcd.io/v2":      {"helmreleases": "HelmRelease"},
	}
	var objects []runtime.Object
	for i := 0; i < GitopsMaxItems+10; i++ {
		objects = append(objects, obj("kustomize.toolkit.fluxcd.io/v1", "Kustomization", "flux", fmt.Sprintf("k-%04d", i), map[string]interface{}{}, nil))
	}
	objects = append(objects, obj("helm.toolkit.fluxcd.io/v2", "HelmRelease", "flux", "h", map[string]interface{}{}, nil))
	s := gitopsService(t, kinds, nil, objects...)
	got, err := s.GetGitopsApps(context.Background(), "flux")
	if err != nil {
		t.Fatal(err)
	}
	var notRead []string
	for _, k := range got.Kinds {
		if k.NotRead {
			if k.Count != 0 || !k.Served {
				t.Fatalf("%+v", k)
			}
			notRead = append(notRead, k.Kind)
		}
	}
	if !got.Truncated || len(notRead) != 1 || notRead[0] != "HelmRelease" {
		t.Fatalf("kinds not read: %v, truncated %v", notRead, got.Truncated)
	}
}
