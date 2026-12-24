package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/strategicpatch"
	fakedynamic "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	k8stesting "k8s.io/client-go/testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

var (
	configMaps = schema.GroupVersionResource{Version: "v1", Resource: "configmaps"}
	secrets    = schema.GroupVersionResource{Version: "v1", Resource: "secrets"}
)

// previewRig is a cluster of one ConfigMap and one Secret whose patches are recorded: a dry run answers the patched
// object and stores nothing, any other patch is a save, which a preview must never make (it is refused and counted).
type previewRig struct {
	s      *Service
	dyn    *fakedynamic.FakeDynamicClient
	mu     sync.Mutex
	dry    []k8stesting.PatchActionImpl
	saved  int
	answer func(a k8stesting.PatchActionImpl, current, patched map[string]interface{}) (map[string]interface{}, error)
}

func newPreviewRig(t *testing.T, objects ...*unstructured.Unstructured) *previewRig {
	t.Helper()
	tracked := make([]runtime.Object, 0, len(objects))
	for _, o := range objects {
		tracked = append(tracked, o)
	}
	dyn := fakedynamic.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{
		configMaps: "ConfigMapList", secrets: "SecretList",
	}, tracked...)
	rig := &previewRig{dyn: dyn}
	dyn.PrependReactor("patch", "*", func(a k8stesting.Action) (bool, runtime.Object, error) {
		patch := a.(k8stesting.PatchActionImpl)
		rig.mu.Lock()
		defer rig.mu.Unlock()
		if len(patch.PatchOptions.DryRun) == 0 {
			rig.saved++
			return true, nil, errors.New("a preview must not save")
		}
		rig.dry = append(rig.dry, patch)
		stored, err := dyn.Tracker().Get(patch.GetResource(), patch.GetNamespace(), patch.GetName())
		if err != nil {
			return true, nil, err
		}
		current := stored.(*unstructured.Unstructured).Object
		before, _ := json.Marshal(current)
		var typed runtime.Object = &corev1.ConfigMap{}
		if patch.GetResource() == secrets {
			typed = &corev1.Secret{}
		}
		merged, err := strategicpatch.StrategicMergePatch(before, patch.GetPatch(), typed)
		if err != nil {
			return true, nil, err
		}
		var patched map[string]interface{}
		if err := json.Unmarshal(merged, &patched); err != nil {
			return true, nil, err
		}
		if rig.answer != nil {
			answered, err := rig.answer(patch, current, patched)
			if err != nil {
				return true, nil, err
			}
			patched = answered
		}
		return true, &unstructured.Unstructured{Object: patched}, nil
	})
	rig.s = &Service{
		apiResourcesCache: map[cluster.ID][]metav1.APIResourceList{"default": {{GroupVersion: "v1", APIResources: []metav1.APIResource{
			{Name: "configmaps", Kind: "ConfigMap", Namespaced: true},
			{Name: "secrets", Kind: "Secret", Namespaced: true},
		}}}},
		apiResourcesAt:   map[cluster.ID]time.Time{"default": time.Now()},
		apiResourcesRead: map[cluster.ID]time.Time{"default": time.Now()},
	}
	rig.s.defaultBundle.Store(&clientBundle{dynamic: dyn})
	return rig
}

func configMap(data map[string]interface{}) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]interface{}{
		"apiVersion": "v1", "kind": "ConfigMap",
		"metadata": map[string]interface{}{"name": "c", "namespace": "n", "resourceVersion": "7", "uid": "u-1"},
		"data":     data,
	}}
}

func secretObject(data map[string]interface{}, annotations map[string]interface{}) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]interface{}{
		"apiVersion": "v1", "kind": "Secret",
		"metadata": map[string]interface{}{"name": "s", "namespace": "n", "resourceVersion": "3", "annotations": annotations},
		"data":     data,
	}}
}

const (
	cmOpened = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c\n  namespace: n\ndata:\n  a: one\n"
	cmEdited = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c\n  namespace: n\ndata:\n  a: two\n"
)

func (r *previewRig) storedConfigMap(t *testing.T) string {
	t.Helper()
	got, err := r.dyn.Tracker().Get(configMaps, "n", "c")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(got.(*unstructured.Unstructured).Object["data"])
	return string(raw)
}

// A preview shows the lines the save would change and saves nothing: the patch it sends is a dry run, it is the patch the
// save sends, and the object on the cluster is as it was.
func TestPreviewShowsTheChangeAndSavesNothing(t *testing.T) {
	rig := newPreviewRig(t, configMap(map[string]interface{}{"a": "one"}))
	out, err := rig.s.PreviewEditedYAML(context.Background(), "configmaps", "n", "c", cmOpened, cmEdited, false)
	if err != nil {
		t.Fatal(err)
	}
	if out.Unchanged == nil || *out.Unchanged || out.LinesAdded != 1 || out.LinesRemoved != 1 {
		t.Errorf("answer: %+v", out)
	}
	if !strings.Contains(out.Diff, "-    a: one") || !strings.Contains(out.Diff, "+    a: two") || !strings.Contains(out.Diff, "ConfigMap n/c") {
		t.Errorf("diff: %q", out.Diff)
	}
	if rig.saved != 0 || len(rig.dry) != 1 {
		t.Fatalf("saved %d, dry runs %d, want 0 and 1", rig.saved, len(rig.dry))
	}
	if got := rig.dry[0].PatchOptions.DryRun; len(got) != 1 || got[0] != metav1.DryRunAll {
		t.Errorf("dry run option: %v", got)
	}
	plan, err := rig.s.planApply(context.Background(), "configmaps", "n", cmOpened, cmEdited, nil)
	if err != nil {
		t.Fatal(err)
	}
	if string(rig.dry[0].GetPatch()) != string(plan.patchData) || rig.dry[0].GetPatchType() != plan.patchType {
		t.Errorf("the preview sent %s, the save sends %s", rig.dry[0].GetPatch(), plan.patchData)
	}
	if got := rig.storedConfigMap(t); got != `{"a":"one"}` {
		t.Errorf("the object on the cluster after the preview: %s", got)
	}
}

// With nothing changed the answer says so, and what the cluster sets by itself (versions, managed fields) or a status the
// text did not touch is no difference.
func TestPreviewOfNothingIsUnchangedWhateverTheClusterSetsItself(t *testing.T) {
	rig := newPreviewRig(t, configMap(map[string]interface{}{"a": "one"}))
	rig.answer = func(_ k8stesting.PatchActionImpl, _, patched map[string]interface{}) (map[string]interface{}, error) {
		metadata := patched["metadata"].(map[string]interface{})
		metadata["resourceVersion"] = "8"
		metadata["generation"] = int64(2)
		metadata["managedFields"] = []interface{}{map[string]interface{}{"manager": "k8s-service"}}
		patched["status"] = map[string]interface{}{"phase": "moved"}
		return patched, nil
	}
	out, err := rig.s.PreviewEditedYAML(context.Background(), "configmaps", "n", "c", cmOpened, cmOpened, false)
	if err != nil {
		t.Fatal(err)
	}
	if out.Unchanged == nil || !*out.Unchanged || out.Diff != "" || out.LinesAdded != 0 {
		t.Errorf("answer: %+v", out)
	}
}

// What the cluster refuses a save with, it refuses the preview with: a conflict, an invalid object and a webhook's no keep
// their kind and their words.
func TestPreviewPassesTheClustersRefusals(t *testing.T) {
	for name, refusal := range map[string]error{
		"conflict": apierrors.NewConflict(schema.GroupResource{Resource: "configmaps"}, "c", errors.New("the object has been modified")),
		"invalid":  apierrors.NewInvalid(schema.GroupKind{Kind: "ConfigMap"}, "c", nil),
		"webhook":  apierrors.NewBadRequest(`admission webhook "x.example.com" denied the request: no`),
	} {
		t.Run(name, func(t *testing.T) {
			rig := newPreviewRig(t, configMap(map[string]interface{}{"a": "one"}))
			rig.answer = func(k8stesting.PatchActionImpl, map[string]interface{}, map[string]interface{}) (map[string]interface{}, error) {
				return nil, refusal
			}
			_, err := rig.s.PreviewEditedYAML(context.Background(), "configmaps", "n", "c", cmOpened, cmEdited, false)
			if err == nil || !errors.Is(err, refusal) {
				t.Fatalf("error: %v", err)
			}
			if rig.saved != 0 {
				t.Error("a refused preview saved")
			}
		})
	}
}

const (
	secretOpened = "apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\n  namespace: n\ndata:\n  password: '***'\n"
	// aHVudGVyMg== is hunter2, bmV3dG9rZW4= is newtoken, bmV3cGFzcw== is newpass
	hunterB64          = "aHVudGVyMg=="
	previewLastApplied = `{"data":{"password":"aHVudGVyMg=="}}`
)

func secretRig(t *testing.T) *previewRig {
	return newPreviewRig(t, secretObject(map[string]interface{}{"password": hunterB64},
		map[string]interface{}{lastAppliedAnnotation: previewLastApplied}))
}

func whole(t *testing.T, out *YAMLPreview) string {
	t.Helper()
	raw, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// For a Secret's editor who may not reveal its values no value is in the answer, not the one it holds, the one written, or
// the last-applied annotation that repeats them; the answer names what the text wrote and does not compare it.
func TestPreviewOfASecretWithoutRevealHoldsNoValue(t *testing.T) {
	for name, c := range map[string]struct {
		edited  string
		changed []string
		kept    []string
	}{
		"a key added": {secretOpened + "  token: bmV3dG9rZW4=\n", []string{"data.token"}, []string{"data.password"}},
		"a value changed": {"apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\n  namespace: n\ndata:\n  password: bmV3cGFzcw==\n",
			[]string{"data.password"}, nil},
		"a key cleared": {"apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\n  namespace: n\ndata: {}\n", []string{"data.password"}, nil},
	} {
		t.Run(name, func(t *testing.T) {
			rig := secretRig(t)
			rig.answer = func(_ k8stesting.PatchActionImpl, _, patched map[string]interface{}) (map[string]interface{}, error) {
				return patched, nil
			}
			out, err := rig.s.PreviewEditedYAML(context.Background(), "secrets", "n", "s", secretOpened, c.edited, true)
			if err != nil {
				t.Fatal(err)
			}
			text := whole(t, out)
			for _, leak := range []string{"hunter2", hunterB64, "bmV3dG9rZW4=", "bmV3cGFzcw==", "newtoken", "newpass"} {
				if strings.Contains(text, leak) {
					t.Errorf("the answer holds %q: %s", leak, text)
				}
			}
			if out.Unchanged != nil {
				t.Errorf("a Secret with a value written answers whether it changed: %s", text)
			}
			if strings.Join(out.ChangedMasked, ",") != strings.Join(c.changed, ",") || strings.Join(out.KeptMasked, ",") != strings.Join(c.kept, ",") {
				t.Errorf("changed %v kept %v, want %v and %v", out.ChangedMasked, out.KeptMasked, c.changed, c.kept)
			}
			if rig.saved != 0 {
				t.Error("saved")
			}
		})
	}
}

// A Secret's text that writes no value is plain: with the masks left, nothing changes and the answer may say so.
func TestPreviewOfASecretWithoutRevealThatWritesNothingIsUnchanged(t *testing.T) {
	rig := secretRig(t)
	out, err := rig.s.PreviewEditedYAML(context.Background(), "secrets", "n", "s", secretOpened, secretOpened, true)
	if err != nil {
		t.Fatal(err)
	}
	if out.Unchanged == nil || !*out.Unchanged || len(out.ChangedMasked) != 0 {
		t.Errorf("answer: %+v", out)
	}
}

// What an admission webhook says of a refused Secret can repeat the value it refused: the words are not passed, the kind is.
func TestPreviewOfASecretWithoutRevealPassesNoWordsOfTheClusterRefusal(t *testing.T) {
	rig := secretRig(t)
	rig.answer = func(k8stesting.PatchActionImpl, map[string]interface{}, map[string]interface{}) (map[string]interface{}, error) {
		return nil, apierrors.NewBadRequest(`admission webhook "x" denied the request: value newtoken is weak`)
	}
	_, err := rig.s.PreviewEditedYAML(context.Background(), "secrets", "n", "s", secretOpened, secretOpened+"  token: bmV3dG9rZW4=\n", true)
	if err == nil {
		t.Fatal("no error")
	}
	if strings.Contains(err.Error(), "newtoken") || strings.Contains(err.Error(), "webhook") {
		t.Errorf("error words: %v", err)
	}
	if !apierrors.IsBadRequest(err) {
		t.Errorf("the kind of the refusal is lost: %v", err)
	}
	conflict := newPreviewRig(t, secretObject(map[string]interface{}{"password": hunterB64}, nil))
	conflict.answer = func(k8stesting.PatchActionImpl, map[string]interface{}, map[string]interface{}) (map[string]interface{}, error) {
		return nil, apierrors.NewConflict(schema.GroupResource{Resource: "secrets"}, "s", errors.New("hunter2 moved"))
	}
	_, err = conflict.s.PreviewEditedYAML(context.Background(), "secrets", "n", "s", secretOpened, secretOpened+"  token: bmV3dG9rZW4=\n", true)
	if !apierrors.IsConflict(err) || strings.Contains(err.Error(), "hunter2") {
		t.Errorf("conflict: %v", err)
	}
}

// Whoever may reveal a Secret's values sees them in the diff, as the Secret's own YAML shows them to that person.
func TestPreviewOfASecretWithRevealShowsTheValues(t *testing.T) {
	rig := secretRig(t)
	opened := "apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\n  namespace: n\ndata:\n  password: " + hunterB64 + "\n"
	edited := strings.Replace(opened, hunterB64, "bmV3cGFzcw==", 1)
	out, err := rig.s.PreviewEditedYAML(context.Background(), "secrets", "n", "s", opened, edited, false)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.Diff, "bmV3cGFzcw==") || out.Unchanged == nil || *out.Unchanged || len(out.ChangedMasked) != 0 {
		t.Errorf("answer: %+v", out)
	}
}

// A Namespace's save is an update of its labels and annotations: the preview is that update as a dry run, and the only
// write the cluster sees carries dryRun=All.
func TestPreviewOfANamespaceIsADryRunUpdate(t *testing.T) {
	var mu sync.Mutex
	var writes []string
	current := `{"apiVersion":"v1","kind":"Namespace","metadata":{"name":"n","resourceVersion":"5","labels":{"team":"a"}},"status":{"phase":"Active"}}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet {
			_, _ = w.Write([]byte(current))
			return
		}
		mu.Lock()
		writes = append(writes, r.Method+" "+r.URL.Path+"?"+r.URL.RawQuery)
		mu.Unlock()
		var body map[string]interface{}
		_ = json.NewDecoder(r.Body).Decode(&body)
		_ = json.NewEncoder(w).Encode(body)
	}))
	defer srv.Close()
	clientset, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, ContentConfig: rest.ContentConfig{ContentType: "application/json"}})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{
		apiResourcesCache: map[cluster.ID][]metav1.APIResourceList{"default": {{GroupVersion: "v1", APIResources: []metav1.APIResource{{Name: "namespaces", Kind: "Namespace"}}}}},
		apiResourcesAt:    map[cluster.ID]time.Time{"default": time.Now()},
		apiResourcesRead:  map[cluster.ID]time.Time{"default": time.Now()},
	}
	s.defaultBundle.Store(&clientBundle{clientset: clientset})
	opened := "apiVersion: v1\nkind: Namespace\nmetadata:\n  name: n\n  labels:\n    team: a\n"
	edited := strings.Replace(opened, "team: a", "team: b", 1)
	out, err := s.PreviewEditedYAML(context.Background(), "namespaces", "", "n", opened, edited, false)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.Diff, "-        team: a") || !strings.Contains(out.Diff, "+        team: b") {
		t.Errorf("diff: %q", out.Diff)
	}
	if len(writes) != 1 || !strings.Contains(writes[0], "dryRun=All") {
		t.Errorf("writes: %v", writes)
	}
}

// kubectl's last-applied annotation repeats a Secret's values and is masked as they are: a text that changes only it writes
// a value, so the answer must not say that saving changes nothing.
func TestPreviewOfASecretWithoutRevealThatChangesOnlyTheLastAppliedAnnotationIsNotUnchanged(t *testing.T) {
	head := "apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\n  namespace: n\n  annotations:\n    " + lastAppliedAnnotation + ": "
	opened := head + "'***'\ndata:\n  password: '***'\n"
	edited := head + "something-else\ndata:\n  password: '***'\n"
	rig := secretRig(t)
	rig.answer = func(_ k8stesting.PatchActionImpl, _, patched map[string]interface{}) (map[string]interface{}, error) {
		return patched, nil
	}
	out, err := rig.s.PreviewEditedYAML(context.Background(), "secrets", "n", "s", opened, edited, true)
	if err != nil {
		t.Fatal(err)
	}
	if out.Unchanged != nil || strings.Join(out.ChangedMasked, ",") != "metadata.annotations."+lastAppliedAnnotation {
		t.Errorf("answer: %s", whole(t, out))
	}
	same, err := rig.s.PreviewEditedYAML(context.Background(), "secrets", "n", "s", opened, opened, true)
	if err != nil || same.Unchanged == nil || !*same.Unchanged || len(same.ChangedMasked) != 0 {
		t.Errorf("the masks left stand for what they were: %v %s", err, whole(t, same))
	}
}

// A line the diff adds is counted whatever it holds: a key that starts with ++ makes a "+++" line that is not a header.
func TestPreviewCountsLinesThatStartLikeAHeader(t *testing.T) {
	from := map[string]interface{}{"apiVersion": "v1", "kind": "ConfigMap", "metadata": map[string]interface{}{"name": "c", "namespace": "n"}}
	to := map[string]interface{}{"apiVersion": "v1", "kind": "ConfigMap", "metadata": map[string]interface{}{"name": "c", "namespace": "n"}, "++k": "1", "--j": "2"}
	out, err := previewOf(from, to, false, false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if out.LinesAdded != 2 || out.LinesRemoved != 0 {
		t.Errorf("added %d removed %d: %s", out.LinesAdded, out.LinesRemoved, out.Diff)
	}
}
