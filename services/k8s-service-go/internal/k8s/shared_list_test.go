package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	authorizationv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/scheme"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/protectedns"
)

// listAccessAPI answers each SelfSubjectAccessReview by allow (a status past 0 answers that error instead) and every
// other request with an empty list, keeping whom each request went as.
type listAccessAPI struct {
	allow func(user string, ra authorizationv1.ResourceAttributes) (allowed bool, status int)

	mu   sync.Mutex
	sent []string // "<user> <method> <path>"
}

func (a *listAccessAPI) serve(w http.ResponseWriter, r *http.Request) {
	user := r.Header.Get(auth.HeaderImpersonateUser)
	a.mu.Lock()
	a.sent = append(a.sent, user+" "+r.Method+" "+r.URL.Path)
	a.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	if strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews") {
		body, _ := io.ReadAll(r.Body)
		review := &authorizationv1.SelfSubjectAccessReview{}
		if _, _, err := scheme.Codecs.UniversalDeserializer().Decode(body, nil, review); err != nil || review.Spec.ResourceAttributes == nil {
			http.Error(w, "unreadable review", http.StatusBadRequest)
			return
		}
		allowed, status := a.allow(user, *review.Spec.ResourceAttributes)
		if status > 0 {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","code":500,"message":"review failed"}`))
			return
		}
		review.APIVersion, review.Kind = "authorization.k8s.io/v1", "SelfSubjectAccessReview"
		review.Status.Allowed = allowed
		_ = json.NewEncoder(w).Encode(review)
		return
	}
	_, _ = w.Write([]byte(`{"kind":"DeploymentList","apiVersion":"apps/v1","metadata":{"resourceVersion":"1"},"items":[]}`))
}

func (a *listAccessAPI) requests() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.sent)
}

// listAccessService is a Service of cluster "a" served by api, requests going out as the person when impersonate.
func listAccessService(t *testing.T, api *listAccessAPI, impersonate bool, opts ServiceOptions) *Service {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(api.serve))
	t.Cleanup(srv.Close)
	kc := strings.Replace(testKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)
	reg := &mockRegistry{def: "a", clusters: map[cluster.ID]cluster.Info{"a": {ID: "a", Mode: cluster.ModeExternal, KubeconfigBlob: kc}}}
	opts.MaxClusters, opts.Impersonation, opts.NoInformers = 20, impersonate, true
	s, err := NewService(context.Background(), reg, false, nil, opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { impersonationEnabled, nodeShellNamespace = false, "" })
	return s
}

func personOn(id cluster.ID, p auth.TokenPayload) context.Context {
	return auth.WithPayload(cluster.WithID(context.Background(), id), p)
}

// A person is let into a list read once for everyone only while the cluster answers, asked as them, that they may list
// the kind there, and for a read of every namespace only with a grant that reaches the whole cluster; an answer not
// known, a recorded AI tool call, a request of no person and an install whose requests do not go as the person are not
// let in.
func TestASharedListLetsInOnlyWhomTheClusterLetsListTheKindThere(t *testing.T) {
	api := &listAccessAPI{allow: func(user string, ra authorizationv1.ResourceAttributes) (bool, int) {
		switch {
		case user == "carol@example.com":
			return false, http.StatusInternalServerError
		case user == "bob@example.com":
			return ra.Namespace == "shop", 0
		}
		return ra.Verb == "list" && ra.Group == "apps" && ra.Resource == "deployments", 0
	}}
	s := listAccessService(t, api, true, ServiceOptions{})
	alice := auth.TokenPayload{UserID: "u-a", Email: "alice@example.com"}
	bob := auth.TokenPayload{UserID: "u-b", Email: "bob@example.com"}
	carol := auth.TokenPayload{UserID: "u-c", Email: "carol@example.com"}
	scoped := auth.TokenPayload{UserID: "u-d", Email: "dan@example.com", Namespaces: map[string][]string{"a": {"shop"}}}
	cases := []struct {
		name      string
		ctx       context.Context
		group     string
		namespace string
		want      string
	}{
		{"a namespace the person may list", personOn("a", alice), "apps", "shop", ""},
		{"every namespace, a grant of the whole cluster", personOn("a", alice), "apps", "", ""},
		{"another kind the person may not list", personOn("a", alice), "batch", "shop", ListRefused},
		{"a namespace the person may not list", personOn("a", bob), "apps", "tools", ListRefused},
		{"a namespace another person may list", personOn("a", bob), "apps", "shop", ""},
		{"an answer not known", personOn("a", carol), "apps", "shop", ListUnsure},
		{"every namespace, a grant of namespaces", personOn("a", scoped), "apps", "", ListScope},
		{"a namespace of the grant", personOn("a", scoped), "apps", "shop", ""},
		{"a request of no person", cluster.WithID(context.Background(), "a"), "apps", "shop", ListNoPerson},
		{"a recorded AI tool call", accesstrail.NewContext(personOn("a", alice), &accesstrail.Recorder{}), "apps", "shop", ListRecorded},
	}
	for _, c := range cases {
		resource := "deployments"
		if c.group == "batch" {
			resource = "jobs"
		}
		if got := s.SharedListAccess(c.ctx, c.group, resource, c.namespace); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
	for _, sent := range api.requests() {
		if !strings.HasSuffix(sent, "/selfsubjectaccessreviews") {
			t.Errorf("a question sent %q", sent)
		}
		if strings.HasPrefix(sent, overviewCacheUser+" ") {
			t.Errorf("a question went as kubeast:cache: %q", sent)
		}
	}

	off := listAccessService(t, &listAccessAPI{allow: func(string, authorizationv1.ResourceAttributes) (bool, int) { return true, 0 }}, false, ServiceOptions{})
	if got := off.SharedListAccess(personOn("a", alice), "apps", "deployments", "shop"); got != ListNoIdentity {
		t.Errorf("requests not sent as the person: %q, want %q", got, ListNoIdentity)
	}
}

// The guarded namespaces' rule is asked of the namespace a list names, and of both guarded namespaces for a list of
// every namespace: a refusal there leaves the person to read as themselves.
func TestASharedListLetsNoOneInWhomTheGuardedNamespacesRefuse(t *testing.T) {
	api := &listAccessAPI{allow: func(string, authorizationv1.ResourceAttributes) (bool, int) { return true, 0 }}
	s := listAccessService(t, api, true, ServiceOptions{NodeShellNamespace: "kubeast-node-shell"})
	orig := sharedListRefusal
	t.Cleanup(func() { sharedListRefusal = orig })
	var asked []string
	sharedListRefusal = func(rules protectedns.Namespaces, p auth.TokenPayload, clusterID, namespace string, act protectedns.Act) error {
		asked = append(asked, namespace)
		if act != protectedns.ActRead {
			t.Errorf("asked the rule of act %v", act)
		}
		if namespace != "" && namespace == rules.NodeShell {
			return errors.New("refused")
		}
		return nil
	}
	alice := personOn("a", auth.TokenPayload{UserID: "u-a", Email: "alice@example.com"})
	if got := s.SharedListAccess(alice, "", "configmaps", "kubeast-node-shell"); got != ListProtected {
		t.Errorf("the guarded namespace: %q", got)
	}
	if got := s.SharedListAccess(alice, "", "configmaps", ""); got != ListProtected {
		t.Errorf("every namespace: %q", got)
	}
	if got := s.SharedListAccess(alice, "", "configmaps", "shop"); got != "" {
		t.Errorf("another namespace: %q", got)
	}
	if !slices.Contains(asked, "kubeast-node-shell") || !slices.Contains(asked, "shop") {
		t.Errorf("asked of %q", asked)
	}
	// with the rule as it is, a read of these kinds is refused nowhere
	sharedListRefusal = orig
	if got := s.SharedListAccess(alice, "", "configmaps", "kubeast-node-shell"); got != "" {
		t.Errorf("the rule as it is: %q", got)
	}
}

// A context of SharedListReader names no person and reads through the clientset as kubeast:cache; the person's own
// context reads as the person, and nothing else read with the reader's context goes out as anyone.
func TestTheSharedListReaderReadsAsKubeastCacheAndNamesNoPerson(t *testing.T) {
	api := &listAccessAPI{allow: func(string, authorizationv1.ResourceAttributes) (bool, int) { return true, 0 }}
	s := listAccessService(t, api, true, ServiceOptions{})
	alice := personOn("a", auth.TokenPayload{UserID: "u-a", Email: "alice@example.com"})
	reader := s.SharedListReader(alice)
	if _, ok := auth.FromContext(reader); ok {
		t.Fatal("the reader's context names a person")
	}
	if id, _ := cluster.FromContext(reader); id != "a" {
		t.Fatalf("the reader's context names cluster %q", id)
	}
	if _, err := s.clientsetCtx(reader).AppsV1().Deployments("shop").List(reader, metav1.ListOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.clientsetCtx(alice).AppsV1().Deployments("shop").List(alice, metav1.ListOptions{}); err != nil {
		t.Fatal(err)
	}
	gvr := schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}
	if _, err := s.dynamicCtx(reader).Resource(gvr).Namespace("shop").List(reader, metav1.ListOptions{}); err == nil {
		t.Error("the dynamic client read with the reader's context")
	}
	if _, err := s.listDynamicCtx(reader).Resource(gvr).Namespace("shop").List(reader, metav1.ListOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.listDynamicCtx(alice).Resource(gvr).Namespace("shop").List(alice, metav1.ListOptions{}); err != nil {
		t.Fatal(err)
	}
	want := []string{
		overviewCacheUser + " GET /apis/apps/v1/namespaces/shop/deployments",
		"alice@example.com GET /apis/apps/v1/namespaces/shop/deployments",
		overviewCacheUser + " GET /apis/apps/v1/namespaces/shop/deployments",
		"alice@example.com GET /apis/apps/v1/namespaces/shop/deployments",
	}
	if got := api.requests(); !slices.Equal(got, want) {
		t.Fatalf("sent %q, want %q", got, want)
	}
	// the list-only client sends nothing but a list: every other call is refused before it goes out
	res := s.listDynamicCtx(reader).Resource(gvr)
	obj := &unstructured.Unstructured{Object: map[string]interface{}{"metadata": map[string]interface{}{"name": "x"}}}
	refused := map[string]error{}
	_, refused["get"] = res.Namespace("shop").Get(reader, "x", metav1.GetOptions{})
	_, refused["watch"] = res.Namespace("shop").Watch(reader, metav1.ListOptions{})
	refused["delete"] = res.Namespace("shop").Delete(reader, "x", metav1.DeleteOptions{})
	refused["deletecollection"] = res.Namespace("shop").DeleteCollection(reader, metav1.DeleteOptions{}, metav1.ListOptions{})
	_, refused["patch"] = res.Namespace("shop").Patch(reader, "x", types.MergePatchType, []byte(`{}`), metav1.PatchOptions{})
	_, refused["create"] = res.Namespace("shop").Create(reader, obj, metav1.CreateOptions{})
	_, refused["update"] = res.Namespace("shop").Update(reader, obj, metav1.UpdateOptions{})
	_, refused["updatestatus"] = res.UpdateStatus(reader, obj, metav1.UpdateOptions{})
	_, refused["apply"] = res.Apply(reader, "x", obj, metav1.ApplyOptions{})
	_, refused["applystatus"] = res.ApplyStatus(reader, "x", obj, metav1.ApplyOptions{})
	for what, err := range refused {
		if !errors.Is(err, errListOnly) {
			t.Errorf("%s through the list-only client gave %v", what, err)
		}
	}
	if got := api.requests(); !slices.Equal(got, want) {
		t.Fatalf("after the refused calls sent %q, want %q", got, want)
	}
	// a client that is not there refuses a list too, and falls back to nothing
	if _, err := (listOnlyDynamic{}).Resource(gvr).List(reader, metav1.ListOptions{}); !errors.Is(err, errListOnly) {
		t.Errorf("an empty list-only client listed: %v", err)
	}
}

// A cluster whose bundle has no list-only dynamic client lets no one into a shared list read.
func TestASharedListNeedsTheListOnlyDynamicClient(t *testing.T) {
	api := &listAccessAPI{allow: func(string, authorizationv1.ResourceAttributes) (bool, int) { return true, 0 }}
	s := listAccessService(t, api, true, ServiceOptions{})
	alice := personOn("a", auth.TokenPayload{UserID: "u-a", Email: "alice@example.com"})
	if got := s.SharedListAccess(alice, "apps", "deployments", "shop"); got != "" {
		t.Fatalf("with the client: %q", got)
	}
	s.bundleForCtx(alice).listDynamic = nil
	if got := s.SharedListAccess(alice, "apps", "deployments", "shop"); got != ListNoIdentity {
		t.Errorf("without the client: %q, want %q", got, ListNoIdentity)
	}
	reader := s.SharedListReader(alice)
	gvr := schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}
	if _, err := s.listDynamicCtx(reader).Resource(gvr).List(reader, metav1.ListOptions{}); !errors.Is(err, errListOnly) {
		t.Errorf("a reader without the client listed: %v", err)
	}
	if got := api.requests(); len(got) > 1 {
		t.Errorf("sent %q", got)
	}
}

// identUses counts, per function (or "type X", "package level"), each use of the names in the Go files of dir but tests.
func identUses(t *testing.T, dir string, names ...string) map[string]map[string]int {
	t.Helper()
	got := map[string]map[string]int{}
	files, _ := filepath.Glob(filepath.Join(dir, "*.go"))
	if len(files) == 0 {
		t.Fatalf("no Go file in %s", dir)
	}
	fset := token.NewFileSet()
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(fset, f, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		count := func(where string, n ast.Node) {
			ast.Inspect(n, func(n ast.Node) bool {
				if id, ok := n.(*ast.Ident); ok && slices.Contains(names, id.Name) {
					if got[id.Name] == nil {
						got[id.Name] = map[string]int{}
					}
					got[id.Name][where]++
				}
				return true
			})
		}
		for _, d := range file.Decls {
			switch d := d.(type) {
			case *ast.FuncDecl:
				where := d.Name.Name
				if d.Recv != nil && len(d.Recv.List) == 1 {
					typ := d.Recv.List[0].Type
					if star, ok := typ.(*ast.StarExpr); ok {
						typ = star.X
					}
					if id, ok := typ.(*ast.Ident); ok && id.Name != "Service" && id.Name != "Handler" {
						where = id.Name + "." + where
					}
				}
				if d.Body != nil {
					count(where, d.Body)
				}
			case *ast.GenDecl:
				for _, spec := range d.Specs {
					switch spec := spec.(type) {
					case *ast.TypeSpec:
						count("type "+spec.Name.Name, spec.Type)
					case *ast.ValueSpec:
						for _, v := range spec.Values {
							count("package level", v)
						}
					}
				}
			}
		}
	}
	return got
}

// One function changes whom a request reads the cluster as, and only the shared list reads call it: the mark it puts
// on a context is read by the clientset of the cluster alone, and the kubeast:cache clientset is taken by nothing else.
// The applications' read for everyone lists Rollouts with the list-only client (readAppPages, appOwnerByName): each
// person's answer is cut to what their own reviews allow (appView.takes, allowed).
func TestOnlyTheSharedListReadsReadAsKubeastCache(t *testing.T) {
	inK8s := identUses(t, ".", "readsAsCacheKey", "readsAsCache", "listClient", "listDynamic", "listDynamicCtx", "listOnlyDynamic", "SharedListReader",
		"appBundleOf", "appSetsOf", "appOwnerByName", "ownerByName")
	wantK8s := map[string]map[string]int{
		"readsAsCacheKey": {"SharedListReader": 1, "readsAsCache": 1},
		"readsAsCache":    {"clientsetCtx": 1, "listDynamicCtx": 1},
		"listClient":      {"type clientBundle": 1, "buildClientBundle": 1, "sharedListAccess": 1, "clientsetCtx": 1},
		"listDynamic": {"type clientBundle": 1, "buildClientBundle": 1, "sharedListAccess": 1, "listDynamicCtx": 2,
			"readAppPages": 1, "appOwnerByName": 1},
		"listDynamicCtx":  {"ListResources": 1, "GetVPAs": 1, "GetAllVPAs": 1},
		"listOnlyDynamic": {"buildClientBundle": 1, "listDynamicCtx": 1},
		// what is read for everyone is handed out here only: a new caller has to cut it by the person's reviews too
		"appBundleOf":    {"appView.bundlesOf": 1},
		"appSetsOf":      {"appView.gatherSets": 1},
		"appOwnerByName": {"ownerByName": 3},
		"ownerByName":    {"fetchAppOwners": 1},
	}
	for name, want := range wantK8s {
		if got := inK8s[name]; !maps.Equal(got, want) {
			t.Errorf("%s is used in %v, want %v", name, got, want)
		}
	}
	if got := inK8s["SharedListReader"]; len(got) > 0 {
		t.Errorf("SharedListReader is called in internal/k8s: %v", got)
	}
	callers := map[string]map[string]int{}
	for _, dir := range []string{"../handler", "../routes", "../ws", "../flight", "../sharedwatch", "../../cmd/server"} {
		for where, n := range identUses(t, dir, "SharedListReader")["SharedListReader"] {
			if callers[dir] == nil {
				callers[dir] = map[string]int{}
			}
			callers[dir][where] += n
		}
	}
	// readShared is the one read as kubeast:cache that both the list screens' reads (SharedList) and the live lists'
	// first rows wait for.
	want := map[string]map[string]int{"../handler": {"readShared": 1}}
	if len(callers) != len(want) || !maps.Equal(callers["../handler"], want["../handler"]) {
		t.Errorf("SharedListReader is called in %v, want %v", callers, want)
	}
}
