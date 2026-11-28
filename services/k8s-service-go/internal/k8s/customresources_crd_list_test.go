package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	crdrow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/crd"
)

// crdListBody is a CustomResourceDefinitionList of n definitions, each with a schema of about schemaKiB KiB, as a cluster
// with many operators has them.
func crdListBody(t testing.TB, n, schemaKiB int) []byte {
	t.Helper()
	var items []string
	for i := range n {
		var props []string
		for j, size := 0, 0; size < schemaKiB<<10; j++ {
			p := fmt.Sprintf(`"field%03d":{"type":"string","description":"field %d of definition %d says what it holds and which values it takes, in a sentence or two as generated schemas do."}`, j, j, i)
			props = append(props, p)
			size += len(p) + 1
		}
		items = append(items, fmt.Sprintf(`{"apiVersion":"apiextensions.k8s.io/v1","kind":"CustomResourceDefinition",`+
			`"metadata":{"name":"things%d.example.test","uid":"u-%d","resourceVersion":"%d","creationTimestamp":"2026-11-01T00:00:00Z","labels":{"team":"a"},`+
			`"annotations":{"controller-gen.kubebuilder.io/version":"v0.19.0"},"managedFields":[{"manager":"kubectl","operation":"Update","fieldsType":"FieldsV1","fieldsV1":{"f:spec":{}}}]},`+
			`"spec":{"group":"example.test","scope":"Namespaced","names":{"kind":"Thing%d","plural":"things%d"},`+
			`"versions":[{"name":"v1","served":true,"storage":true,"schema":{"openAPIV3Schema":{"type":"object","properties":{"spec":{"type":"object","properties":{%s}}}}}}]},`+
			`"status":{"storedVersions":["v1"],"conditions":[{"type":"Established","status":"True"}]}}`,
			i, i, 1000+i, i, i, strings.Join(props, ",")))
	}
	return []byte(`{"apiVersion":"apiextensions.k8s.io/v1","kind":"CustomResourceDefinitionList","metadata":{"resourceVersion":"77"},"items":[` + strings.Join(items, ",") + "]}\n")
}

// crdListAPI is a fake API server whose CRD list answers body, or refuses with status; it notes the Accept header of
// each list.
type crdListAPI struct {
	body    []byte
	mu      sync.Mutex
	status  int
	accepts []string
}

func (a *crdListAPI) serve(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/apis/apiextensions.k8s.io/v1/customresourcedefinitions" {
		http.NotFound(w, r)
		return
	}
	a.mu.Lock()
	a.accepts = append(a.accepts, r.Header.Get("Accept"))
	code := a.status
	a.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	if code != 0 {
		w.WriteHeader(code)
		fmt.Fprintf(w, `{"apiVersion":"v1","kind":"Status","status":"Failure","reason":"Forbidden","code":%d,`+
			`"message":"customresourcedefinitions.apiextensions.k8s.io is forbidden: User \"a\" cannot list resource \"customresourcedefinitions\""}`, code)
		return
	}
	_, _ = w.Write(a.body)
}

// service is a Service on a with no client rate limit.
func (a *crdListAPI) service(t *testing.T) *Service {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(a.serve))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
	if err != nil {
		t.Fatal(err)
	}
	dyn, err := dynamic.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: cs, dynamic: dyn})
	return s
}

func allocated(f func()) uint64 {
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	f()
	runtime.ReadMemStats(&after)
	return after.TotalAlloc - before.TotalAlloc
}

// TestTheCRDListIsReadOneDefinitionAtATime: 200 definitions with 32 KiB schemas, about 7 MB of JSON, give the rows the
// dynamic client's whole decode gave, while all the list's reading allocates less than a third of its bytes (about a
// fifth measured; the whole decode allocated about 11 times them, all held at once); a refusal is the API server's own,
// as before.
func TestTheCRDListIsReadOneDefinitionAtATime(t *testing.T) {
	if testing.Short() {
		t.Skip("reads a list of about 7 MB")
	}
	body := crdListBody(t, 200, 32)
	api := &crdListAPI{body: body}
	s := api.service(t)
	ctx := context.Background()

	whole := func() []map[string]interface{} {
		list, err := s.dynamicCtx(ctx).Resource(crdGVR).List(ctx, metav1.ListOptions{})
		if err != nil {
			t.Fatal(err)
		}
		rows := make([]map[string]interface{}, 0, len(list.Items))
		for i := range list.Items {
			rows = append(rows, crdrow.Info(&list.Items[i]))
		}
		return rows
	}
	var got, want []map[string]interface{}
	read := func() {
		var err error
		if got, err = s.GetCRDs(ctx); err != nil {
			t.Fatal(err)
		}
	}
	read() // the clients' first allocations are not the list's
	want = whole()
	readBytes := allocated(read)
	wholeBytes := allocated(func() { want = whole() })
	gotText, _ := json.Marshal(got)
	wantText, _ := json.Marshal(want)
	if len(got) != 200 || string(gotText) != string(wantText) {
		t.Fatalf("%d rows, the same as the whole decode's: %v", len(got), string(gotText) == string(wantText))
	}
	t.Logf("a list of %d bytes: read one definition at a time %d bytes allocated, decoded whole %d", len(body), readBytes, wholeBytes)
	if readBytes > uint64(len(body))/3 {
		t.Errorf("reading the list allocated %d bytes, more than a third of its %d", readBytes, len(body))
	}
	if wholeBytes < 10*readBytes {
		t.Errorf("the whole decode allocated %d bytes, less than 10 times the %d of reading it one definition at a time", wholeBytes, readBytes)
	}
	api.mu.Lock()
	for _, a := range api.accepts {
		if a != "application/json" {
			t.Errorf("the list was asked with Accept %q", a)
			break
		}
	}
	api.status = http.StatusForbidden
	api.mu.Unlock()
	_, err := s.GetCRDs(ctx)
	if !apierrors.IsForbidden(err) || !strings.Contains(err.Error(), `cannot list resource "customresourcedefinitions"`) {
		t.Fatalf("a refused list gave %v, want the API server's refusal", err)
	}
}
