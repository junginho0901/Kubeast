package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"

	configmaprow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/configmap"
	deployrow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/deployment"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/podrow"
	pvcrow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/pvc"
)

// screenListAPI answers the lists of deployments, configmaps, persistentvolumeclaims and pods of namespace "demo" (or
// of every namespace) from bodies encoded once, as the API server does: protobuf to a client that asks for it first
// (the typed clients) unless jsonOnly, else JSON. body overrides a resource's JSON; refused answers 403.
type screenListAPI struct {
	mu       sync.Mutex
	proto    map[string][]byte
	json     map[string][]byte
	jsonOnly bool
	refused  bool
	accepts  []string
}

var screenListGV = map[string]schema.GroupVersion{
	"deployments": appsv1.SchemeGroupVersion, "configmaps": corev1.SchemeGroupVersion,
	"persistentvolumeclaims": corev1.SchemeGroupVersion, "pods": corev1.SchemeGroupVersion,
}

func encodeAs(t testing.TB, obj runtime.Object, gv schema.GroupVersion, mediaType string) []byte {
	t.Helper()
	info, ok := runtime.SerializerInfoForMediaType(scheme.Codecs.SupportedMediaTypes(), mediaType)
	if !ok {
		t.Fatalf("no serializer for %s", mediaType)
	}
	b, err := runtime.Encode(scheme.Codecs.EncoderForVersion(info.Serializer, gv), obj)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// set encodes list as resource's answer in both media types.
func (a *screenListAPI) set(t testing.TB, resource string, list runtime.Object) {
	t.Helper()
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.proto == nil {
		a.proto, a.json = map[string][]byte{}, map[string][]byte{}
	}
	a.proto[resource] = encodeAs(t, list, screenListGV[resource], runtime.ContentTypeProtobuf)
	a.json[resource] = encodeAs(t, list, screenListGV[resource], runtime.ContentTypeJSON)
}

func (a *screenListAPI) setJSON(resource, body string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.json == nil {
		a.proto, a.json = map[string][]byte{}, map[string][]byte{}
	}
	delete(a.proto, resource)
	a.json[resource] = []byte(body)
}

func (a *screenListAPI) serve(w http.ResponseWriter, r *http.Request) {
	resource := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
	a.mu.Lock()
	accept := r.Header.Get("Accept")
	a.accepts = append(a.accepts, resource+" "+accept)
	proto, js, jsonOnly, refused := a.proto[resource], a.json[resource], a.jsonOnly, a.refused
	a.mu.Unlock()
	if refused {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		fmt.Fprintf(w, `{"apiVersion":"v1","kind":"Status","status":"Failure","reason":"Forbidden","code":403,`+
			`"message":"%s is forbidden: User \"a\" cannot list resource \"%s\" in API group \"\" in the namespace \"demo\""}`, resource, resource)
		return
	}
	if js == nil {
		http.NotFound(w, r)
		return
	}
	if proto != nil && !jsonOnly && strings.HasPrefix(accept, runtime.ContentTypeProtobuf) {
		w.Header().Set("Content-Type", runtime.ContentTypeProtobuf)
		_, _ = w.Write(proto)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(js)
}

func (a *screenListAPI) service(t testing.TB) *Service {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(a.serve))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: cs})
	return s
}

// wholeRows are the rows of the typed client's whole decode of resource's list in namespace, as the list GETs made
// them before they read the JSON one item at a time.
func wholeRows(t testing.TB, s *Service, resource, namespace string) ([]map[string]interface{}, error) {
	t.Helper()
	ctx, cs := context.Background(), s.clientsetCtx(context.Background())
	var rows []map[string]interface{}
	switch resource {
	case "deployments":
		l, err := cs.AppsV1().Deployments(namespace).List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, err
		}
		for i := range l.Items {
			rows = append(rows, deployrow.Info(&l.Items[i]))
		}
	case "configmaps":
		l, err := cs.CoreV1().ConfigMaps(namespace).List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, err
		}
		for i := range l.Items {
			rows = append(rows, configmaprow.Info(&l.Items[i]))
		}
	case "persistentvolumeclaims":
		l, err := cs.CoreV1().PersistentVolumeClaims(namespace).List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, err
		}
		for i := range l.Items {
			rows = append(rows, pvcrow.Info(&l.Items[i]))
		}
	case "pods":
		l, err := cs.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{Limit: podListChunk})
		if err != nil {
			return nil, err
		}
		for i := range l.Items {
			rows = append(rows, podrow.Info(&l.Items[i]))
		}
	}
	return rows, nil
}

// screenRows are the rows of the list GET of resource in namespace.
func screenRows(s *Service, resource, namespace string) ([]map[string]interface{}, error) {
	ctx := context.Background()
	switch resource {
	case "deployments":
		return s.GetDeployments(ctx, namespace)
	case "configmaps":
		return s.GetConfigMaps(ctx, namespace)
	case "persistentvolumeclaims":
		return s.GetPVCs(ctx, namespace)
	}
	return s.GetPods(ctx, namespace, "")
}

func rowsJSON(t testing.TB, rows []map[string]interface{}) string {
	t.Helper()
	b, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

var (
	fillTime     = reflect.TypeFor[metav1.Time]()
	fillQuantity = reflect.TypeFor[resource.Quantity]()
	fillIntOrStr = reflect.TypeFor[intstr.IntOrString]()
	fillFields   = reflect.TypeFor[metav1.FieldsV1]()
)

var fillWords = []string{"", "a", "b", "Running", "Pending", "Bound", "Lost", "True", "False", "Unknown", "Available", "Progressing",
	"ProgressDeadlineExceeded", "ReplicaSetUpdated", "Ready", "ReplicaSet", "Always", "storage", "cpu", "memory", "ReadWriteOnce",
	"ReadOnlyMany", "Completed", "CrashLoopBackOff", "é ü ñ", `quote"back\slash`, "<b>&amp;</b>", "line\nbreak"}

// fillRandom fills every exported field of v whatever its name, so a field a row starts to read is filled here before
// any test names it. A field manager is a fixed one, since its bytes are JSON a random fill does not make.
func fillRandom(r *rand.Rand, v reflect.Value, depth int) {
	switch v.Kind() {
	case reflect.Ptr:
		if r.Intn(2) == 0 && depth > 0 {
			v.Set(reflect.New(v.Type().Elem()))
			if v.Type().Elem() == fillTime {
				// a time set to the zero time reads back as no time from JSON (null) but as a time from protobuf; an API server
				// sends a deletionTimestamp only with a time in it
				v.Elem().Set(reflect.ValueOf(metav1.NewTime(time.Unix(1_700_000_000+r.Int63n(1_000_000), 0).UTC())))
				return
			}
			fillRandom(r, v.Elem(), depth-1)
		}
	case reflect.Struct:
		switch v.Type() {
		case fillTime:
			if r.Intn(4) > 0 {
				v.Set(reflect.ValueOf(metav1.NewTime(time.Unix(1_700_000_000+r.Int63n(1_000_000), 0).UTC())))
			}
			return
		case fillQuantity:
			v.Set(reflect.ValueOf(resource.MustParse([]string{"100m", "1", "1024Mi", "1Gi", "2.5", "20Gi"}[r.Intn(6)])))
			return
		case fillIntOrStr:
			v.Set(reflect.ValueOf(intstr.FromInt32(r.Int31n(100))))
			return
		case fillFields:
			v.Set(reflect.ValueOf(metav1.FieldsV1{Raw: []byte(`{"f:metadata":{"f:labels":{".":{},"f:app":{}}}}`)}))
			return
		}
		for i := range v.NumField() {
			if v.Type().Field(i).IsExported() {
				fillRandom(r, v.Field(i), depth-1)
			}
		}
	case reflect.Slice:
		if depth <= 0 {
			return
		}
		if v.Type().Elem().Kind() == reflect.Uint8 {
			v.SetBytes([]byte(fillWords[r.Intn(len(fillWords))]))
			return
		}
		n := r.Intn(3)
		v.Set(reflect.MakeSlice(v.Type(), n, n))
		for i := range n {
			fillRandom(r, v.Index(i), depth-1)
		}
	case reflect.Map:
		if depth <= 0 {
			return
		}
		n := r.Intn(3)
		v.Set(reflect.MakeMap(v.Type()))
		for range n {
			key, value := reflect.New(v.Type().Key()).Elem(), reflect.New(v.Type().Elem()).Elem()
			fillRandom(r, key, depth-1)
			fillRandom(r, value, depth-1)
			v.SetMapIndex(key, value)
		}
	case reflect.String:
		v.SetString(fillWords[r.Intn(len(fillWords))])
	case reflect.Bool:
		v.SetBool(r.Intn(2) == 0)
	case reflect.Int32, reflect.Int64, reflect.Int:
		v.SetInt(r.Int63n(5))
	}
}

// randomList is a list of n random objects of resource in namespace demo.
func randomList(r *rand.Rand, resource string, n int) runtime.Object {
	item := func(o metav1.Object, i int) {
		o.SetName(fmt.Sprintf("o-%03d", i))
		o.SetNamespace("demo")
	}
	switch resource {
	case "deployments":
		l := &appsv1.DeploymentList{}
		for i := range n {
			var d appsv1.Deployment
			fillRandom(r, reflect.ValueOf(&d).Elem(), 10)
			item(&d, i)
			if i%5 == 0 { // a rollout past its deadline, which random conditions name too seldom for the row's reason to be compared
				d.Status.Conditions = append(d.Status.Conditions, appsv1.DeploymentCondition{
					Type: appsv1.DeploymentProgressing, Status: corev1.ConditionFalse, Reason: "ProgressDeadlineExceeded"})
			}
			l.Items = append(l.Items, d)
		}
		return l
	case "configmaps":
		l := &corev1.ConfigMapList{}
		for i := range n {
			var cm corev1.ConfigMap
			fillRandom(r, reflect.ValueOf(&cm).Elem(), 6)
			item(&cm, i)
			l.Items = append(l.Items, cm)
		}
		return l
	case "persistentvolumeclaims":
		l := &corev1.PersistentVolumeClaimList{}
		for i := range n {
			var c corev1.PersistentVolumeClaim
			fillRandom(r, reflect.ValueOf(&c).Elem(), 8)
			item(&c, i)
			l.Items = append(l.Items, c)
		}
		return l
	}
	l := &corev1.PodList{}
	for i := range n {
		var p corev1.Pod
		fillRandom(r, reflect.ValueOf(&p).Elem(), 9)
		item(&p, i)
		l.Items = append(l.Items, p)
	}
	return l
}

var screenListResources = []string{"deployments", "configmaps", "persistentvolumeclaims", "pods"}

// Over random lists of each kind, every exported field filled (field managers, annotations, environment values, a
// pod template's probes, a ConfigMap's values), the rows of the list GETs, read one item at a time and decoded only as
// far as their rows read, from protobuf and from the JSON of a server that has none, are the rows of the typed client's
// whole decode of the same JSON, and of its protobuf: a field Info starts to read fails here until the row package's
// listed reads it.
func TestTheScreenListRowsAreTheRowsOfTheWholeObjects(t *testing.T) {
	r := rand.New(rand.NewSource(7))
	api := &screenListAPI{}
	s := api.service(t)
	seen := map[string]int{}
	for _, resource := range screenListResources {
		for round := range 6 {
			api.set(t, resource, randomList(r, resource, 50))
			got, err := screenRows(s, resource, "demo")
			if err != nil {
				t.Fatalf("%s round %d: %v", resource, round, err)
			}
			api.jsonOnly = true
			fromJSON, err := screenRows(s, resource, "demo")
			if err != nil {
				t.Fatalf("%s round %d from JSON: %v", resource, round, err)
			}
			if g, w := rowsJSON(t, fromJSON), rowsJSON(t, got); g != w {
				t.Fatalf("%s round %d: the rows from JSON\n%s\nfrom protobuf\n%s", resource, round, g, w)
			}
			for _, jsonOnly := range []bool{true, false} {
				api.jsonOnly = jsonOnly
				want, err := wholeRows(t, s, resource, "demo")
				if err != nil {
					t.Fatalf("%s round %d whole (json only %v): %v", resource, round, jsonOnly, err)
				}
				for i := range got {
					if i >= len(want) {
						t.Fatalf("%s round %d (whole decode of json only %v): %d rows, the whole decode %d", resource, round, jsonOnly, len(got), len(want))
					}
					if g, w := rowsJSON(t, got[i:i+1]), rowsJSON(t, want[i:i+1]); g != w {
						t.Fatalf("%s round %d row %d (whole decode of json only %v):\n got %s\nwant %s", resource, round, i, jsonOnly, g, w)
					}
				}
				if len(got) != len(want) {
					t.Fatalf("%s round %d (whole decode of json only %v): %d rows, the whole decode %d", resource, round, jsonOnly, len(got), len(want))
				}
			}
			api.jsonOnly = false
			for _, row := range got {
				for key, value := range row {
					if value != nil && fmt.Sprint(value) != "" && fmt.Sprint(value) != "0" && fmt.Sprint(value) != "[]" && fmt.Sprint(value) != "map[]" {
						seen[resource+"."+key]++
					}
				}
			}
		}
	}
	// each field of each row was compared filled, not only empty
	for _, resource := range screenListResources {
		rows, _ := screenRows(s, resource, "demo")
		for key := range rows[0] {
			if seen[resource+"."+key] == 0 {
				t.Errorf("%s rows never held %s filled", resource, key)
			}
		}
	}
}

// A field the row reads holding another type than an API server sends fails the list as the typed client's decode
// fails it; a field the row does not read is not decoded, whatever it holds.
func TestAScreenListFieldOfAnotherTypeFailsAsTheWholeDecodeFails(t *testing.T) {
	api := &screenListAPI{jsonOnly: true}
	s := api.service(t)
	list := func(kind, apiVersion, item string) string {
		return fmt.Sprintf(`{"kind":"%sList","apiVersion":"%s","metadata":{"resourceVersion":"9"},"items":[%s]}`, kind, apiVersion, item)
	}
	read := []struct{ resource, kind, apiVersion, item string }{
		{"deployments", "Deployment", "apps/v1", `{"metadata":{"name":"a","namespace":"demo"},"spec":{"replicas":"two"}}`},
		{"deployments", "Deployment", "apps/v1", `{"metadata":{"name":"a","labels":{"app":1}}}`},
		{"deployments", "Deployment", "apps/v1", `{"metadata":{"name":"a"},"spec":{"template":{"spec":{"containers":[{"image":7}]}}}}`},
		{"deployments", "Deployment", "apps/v1", `{"metadata":{"name":"a","creationTimestamp":"yesterday"}}`},
		{"configmaps", "ConfigMap", "v1", `{"metadata":{"name":"a"},"data":{"k":1}}`},
		{"configmaps", "ConfigMap", "v1", `{"metadata":{"name":"a"},"data":["k"]}`},
		{"configmaps", "ConfigMap", "v1", `{"metadata":{"name":"a"},"binaryData":{"k":{}}}`},
		{"persistentvolumeclaims", "PersistentVolumeClaim", "v1", `{"metadata":{"name":"a"},"status":{"capacity":{"storage":"a lot"}}}`},
		{"persistentvolumeclaims", "PersistentVolumeClaim", "v1", `{"metadata":{"name":"a"},"spec":{"storageClassName":3}}`},
		{"pods", "Pod", "v1", `{"metadata":{"name":"a"},"spec":{"containers":[{"name":5}]}}`},
		{"pods", "Pod", "v1", `{"metadata":{"name":"a"},"status":{"containerStatuses":[{"name":"c","restartCount":"x"}]}}`},
		{"pods", "Pod", "v1", `{"metadata":{"name":"a"},"spec":{"containers":[{"name":"c","env":[{"name":"E","valueFrom":{"secretKeyRef":"s"}}]}]}}`},
	}
	for _, c := range read {
		api.setJSON(c.resource, list(c.kind, c.apiVersion, c.item))
		if _, err := wholeRows(t, s, c.resource, "demo"); err == nil {
			t.Fatalf("%s: the whole decode read it", c.item)
		}
		if rows, err := screenRows(s, c.resource, "demo"); err == nil {
			t.Errorf("%s: read with no error: %v", c.item, rows)
		}
	}
	notRead := []struct{ resource, kind, apiVersion, item, without string }{
		{"deployments", "Deployment", "apps/v1", `{"metadata":{"name":"a","annotations":{"k":1},"managedFields":"x"},"spec":{"template":{"spec":{"containers":[{"image":"i","env":{"E":1}}]}}}}`,
			`{"metadata":{"name":"a"},"spec":{"template":{"spec":{"containers":[{"image":"i"}]}}}}`},
		{"configmaps", "ConfigMap", "v1", `{"metadata":{"name":"a","annotations":[1]},"data":{"k":"value","l":null},"immutable":"yes"}`,
			`{"metadata":{"name":"a"},"data":{"k":"","l":""}}`},
		{"persistentvolumeclaims", "PersistentVolumeClaim", "v1", `{"metadata":{"name":"a","labels":{"x":2}},"status":{"conditions":"x"}}`,
			`{"metadata":{"name":"a"}}`},
		{"pods", "Pod", "v1", `{"metadata":{"name":"a","annotations":{"k":[]}},"spec":{"containers":[{"name":"c","env":[{"name":"E","value":{"not":"text"}}],"livenessProbe":"x"}],"tolerations":1}}`,
			`{"metadata":{"name":"a"},"spec":{"containers":[{"name":"c","env":[{"name":"E"}]}]}}`},
	}
	for _, c := range notRead {
		api.setJSON(c.resource, list(c.kind, c.apiVersion, c.without))
		want, err := wholeRows(t, s, c.resource, "demo")
		if err != nil {
			t.Fatal(err)
		}
		api.setJSON(c.resource, list(c.kind, c.apiVersion, c.item))
		got, err := screenRows(s, c.resource, "demo")
		if err != nil {
			t.Fatalf("%s: %v", c.item, err)
		}
		if g, w := rowsJSON(t, got), rowsJSON(t, want); g != w {
			t.Errorf("%s:\n got %s\nwant %s", c.item, g, w)
		}
	}
	api.refused = true
	for _, resource := range screenListResources {
		_, err := screenRows(s, resource, "demo")
		if !apierrors.IsForbidden(err) || !strings.Contains(err.Error(), "cannot list resource") {
			t.Errorf("%s refused: %v, want the API server's refusal", resource, err)
		}
	}
}

// The list's fields come in any order, items null or empty, an item null (the whole decode's zero object); the
// continue token is read wherever the list's metadata is; anything that is not one list object is an error.
func TestEachListItemReadsAListAtItsEdges(t *testing.T) {
	item := `{"metadata":{"name":"a","namespace":"demo"},"spec":{"replicas":2}}`
	for _, c := range []struct {
		body, cont string
		items      int
	}{
		{`{"kind":"DeploymentList","apiVersion":"apps/v1","metadata":{},"items":[]}`, "", 0},
		{`{"kind":"DeploymentList","apiVersion":"apps/v1","items":null}`, "", 0},
		{`{"items":[` + item + `],"metadata":{"continue":"next","resourceVersion":"3"},"kind":"DeploymentList"}`, "next", 1},
		{`{"metadata":{"continue":"c2","remainingItemCount":4},"items":[` + item + `,null]}`, "c2", 2},
		{" \n{\"items\":[" + item + "]}\n", "", 1},
	} {
		var raws []string
		meta, err := eachListItem(strings.NewReader(c.body), func(raw []byte) error {
			raws = append(raws, string(raw))
			return nil
		})
		if err != nil || meta.Continue != c.cont || len(raws) != c.items {
			t.Fatalf("%s: %d items, continue %q, %v", c.body, len(raws), meta.Continue, err)
		}
		api := &screenListAPI{jsonOnly: true}
		s := api.service(t)
		api.setJSON("deployments", c.body)
		got, err := s.GetDeployments(context.Background(), "demo")
		if err != nil {
			t.Fatal(err)
		}
		want, err := wholeRows(t, s, "deployments", "demo")
		if err != nil {
			t.Fatal(err)
		}
		if want == nil {
			want = []map[string]interface{}{}
		}
		if g, w := rowsJSON(t, got), rowsJSON(t, want); g != w {
			t.Errorf("%s:\n got %s\nwant %s", c.body, g, w)
		}
	}
	for _, body := range []string{``, `[]`, `"list"`, `{"items":{}}`, `{"items":[` + item, `{"items":[]} {}`, `{"items":[]`, `{"metadata":[]}`} {
		if _, err := eachListItem(strings.NewReader(body), func([]byte) error { return nil }); err == nil {
			t.Errorf("%q read with no error", body)
		}
	}
	stop := fmt.Errorf("stop")
	n := 0
	if _, err := eachListItem(strings.NewReader(`{"items":[{},{},{}]}`), func([]byte) error { n++; return stop }); err != stop || n != 1 {
		t.Errorf("an item's error: %v after %d items, want it after 1", err, n)
	}
}
