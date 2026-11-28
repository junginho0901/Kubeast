package ws

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math/rand"
	"reflect"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// The server's provider gives the REST config, so its watches go through the shape decoder.
var _ RESTConfigProvider = (*k8s.Service)(nil)

// wholeDecoder is the decoder client-go's dynamic client reads a watch event's object with.
func wholeDecoder(t testing.TB) k8sruntime.Serializer {
	t.Helper()
	for _, info := range dynamic.ConfigFor(&rest.Config{}).NegotiatedSerializer.SupportedMediaTypes() {
		if info.MediaType == k8sruntime.ContentTypeJSON {
			return info.Serializer
		}
	}
	t.Fatal("no JSON serializer")
	return nil
}

func decodeWith(t *testing.T, d k8sruntime.Decoder, data []byte) *unstructured.Unstructured {
	t.Helper()
	obj, err := k8sruntime.Decode(d, data)
	if err != nil {
		t.Fatal(err)
	}
	u, ok := obj.(*unstructured.Unstructured)
	if !ok {
		t.Fatalf("decoded %T", obj)
	}
	return u
}

// A row made from the part of an event's object the shape decoder reads is the row of the whole object, over random
// pods, nodes and deployments with field managers, annotations and environment values the rows do not read.
func TestRowsOfTheDecodedPartAreTheRowsOfTheWholeObject(t *testing.T) {
	r := rand.New(rand.NewSource(3))
	whole := wholeDecoder(t)
	shaped := rowSerializer{Serializer: whole, shapeOf: rowShapes}
	managed := []metav1.ManagedFieldsEntry{{Manager: "kubectl", Operation: metav1.ManagedFieldsOperationUpdate, FieldsType: "FieldsV1", FieldsV1: &metav1.FieldsV1{Raw: []byte(`{"f:metadata":{"f:labels":{}}}`)}}}
	cases := []struct {
		resource, apiVersion, kind string
		object                     func() k8sruntime.Object
	}{
		{"pods", "v1", "Pod", func() k8sruntime.Object {
			p := &corev1.Pod{}
			randomFill(r, reflect.ValueOf(p).Elem(), 10)
			for i := range p.Spec.Containers {
				p.Spec.Containers[i].Env = append(p.Spec.Containers[i].Env, corev1.EnvVar{Name: "TOKEN", Value: "fake-value"})
			}
			return p
		}},
		{"nodes", "v1", "Node", func() k8sruntime.Object {
			n := &corev1.Node{}
			randomFill(r, reflect.ValueOf(n).Elem(), 8)
			if r.Intn(2) == 0 {
				n.Labels = map[string]string{"node-role.kubernetes.io/control-plane": "", "node-role.kubernetes.io/" + []string{"", "agent"}[r.Intn(2)]: "", "type": "kwok"}
			}
			n.Status.Images = []corev1.ContainerImage{{Names: []string{"registry.example/fake@sha256:00"}, SizeBytes: 1 << 20}}
			return n
		}},
		{"deployments", "apps/v1", "Deployment", func() k8sruntime.Object {
			d := &appsv1.Deployment{}
			randomFill(r, reflect.ValueOf(d).Elem(), 10)
			return d
		}},
	}
	for _, c := range cases {
		keys := map[string]bool{}
		for i := range 400 {
			obj := c.object()
			meta := obj.(metav1.Object)
			meta.SetManagedFields(managed)
			meta.SetAnnotations(map[string]string{"kubectl.kubernetes.io/last-applied-configuration": `{"fake":"value"}`})
			meta.SetResourceVersion(fmt.Sprint(1000 + i))
			obj.GetObjectKind().SetGroupVersionKind(schema.FromAPIVersionAndKind(c.apiVersion, c.kind))
			data, err := json.Marshal(obj)
			if err != nil {
				t.Fatal(err)
			}
			full := decodeWith(t, whole, data)
			part := decodeWith(t, shaped, data)
			if part.GetResourceVersion() != full.GetResourceVersion() || part.GetKind() != c.kind {
				t.Fatalf("%s %d: resourceVersion %q kind %q, want %q %q", c.resource, i, part.GetResourceVersion(), part.GetKind(), full.GetResourceVersion(), c.kind)
			}
			if part.GetManagedFields() != nil || part.GetAnnotations() != nil || strings.Contains(rowText(t, part.Object), "fake-value") {
				t.Fatalf("%s %d: the decoded part holds what no row reads: %s", c.resource, i, rowText(t, part.Object))
			}
			want := objectToInfo(c.resource, full)
			got := objectToInfo(c.resource, part)
			if rowText(t, got) != rowText(t, want) {
				t.Fatalf("%s %d:\n got %s\nwant %s", c.resource, i, rowText(t, got), rowText(t, want))
			}
			for key, value := range want {
				if value != nil && !reflect.ValueOf(value).IsZero() {
					keys[key] = true
				}
			}
		}
		// so the rows compared are not empty
		if len(keys) < 6 {
			t.Errorf("%s: the random objects filled only %v", c.resource, keys)
		}
	}
}

// A row made from the part of a CustomResourceDefinition event the shape decoder reads is the row of the whole object,
// over random definitions with schemas, printer columns, field managers and status, which the decoded part never holds.
func TestCRDRowsOfTheDecodedPartAreTheRowsOfTheWholeObject(t *testing.T) {
	r := rand.New(rand.NewSource(11))
	whole := wholeDecoder(t)
	shaped := rowSerializer{Serializer: whole, shapeOf: rowShapes}
	const unread = "fake-schema-text"
	pick := func(values ...interface{}) interface{} { return values[r.Intn(len(values))] }
	filled := map[string]bool{}
	for i := range 300 {
		metadata := map[string]interface{}{"name": fmt.Sprintf("things%d.example.test", i), "resourceVersion": fmt.Sprint(1000 + i), "uid": "u",
			"managedFields": []interface{}{map[string]interface{}{"manager": unread, "fieldsV1": map[string]interface{}{"f:spec": map[string]interface{}{}}}}}
		if r.Intn(4) > 0 {
			metadata["creationTimestamp"] = pick("2026-11-01T00:00:00Z", "2026-03-04T05:06:07+09:00")
		}
		if r.Intn(3) > 0 {
			metadata["labels"] = pick(map[string]interface{}{}, map[string]interface{}{"team": "a", "é": "ünïcode  "})
		}
		if r.Intn(3) > 0 {
			metadata["annotations"] = pick(map[string]interface{}{"note": "kept \"quoted\""}, map[string]interface{}{"kubectl.kubernetes.io/last-applied-configuration": `{"kind":"CustomResourceDefinition"}`})
		}
		var versions []interface{}
		for v := range r.Intn(4) {
			version := map[string]interface{}{"name": pick("v1", "v1beta1", fmt.Sprintf("v%d", v+2)),
				"schema":                   map[string]interface{}{"openAPIV3Schema": map[string]interface{}{"description": strings.Repeat(unread+` \"x\" `, 200+r.Intn(400))}},
				"additionalPrinterColumns": []interface{}{map[string]interface{}{"name": unread, "jsonPath": ".status.ready"}}}
			if r.Intn(4) > 0 {
				version["served"] = r.Intn(3) > 0
			}
			if r.Intn(4) > 0 {
				version["storage"] = r.Intn(2) == 0
			}
			versions = append(versions, version)
		}
		crd := map[string]interface{}{"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinition", "metadata": metadata,
			"spec": map[string]interface{}{"group": pick("example.test", ""), "scope": pick("Namespaced", "Cluster"), "versions": versions,
				"names": map[string]interface{}{"kind": pick("Thing", ""), "plural": "things", "shortNames": []interface{}{unread}}, "conversion": map[string]interface{}{"strategy": "None"}},
			"status": map[string]interface{}{"acceptedNames": map[string]interface{}{"kind": unread}, "storedVersions": []interface{}{"v1"}}}
		data, err := json.Marshal(crd)
		if err != nil {
			t.Fatal(err)
		}
		full := decodeWith(t, whole, data)
		part := decodeWith(t, shaped, data)
		if part.GetResourceVersion() != full.GetResourceVersion() || part.GetKind() != "CustomResourceDefinition" {
			t.Fatalf("%d: resourceVersion %q kind %q, want %q CustomResourceDefinition", i, part.GetResourceVersion(), part.GetKind(), full.GetResourceVersion())
		}
		if text := rowText(t, part.Object); strings.Contains(text, unread) {
			t.Fatalf("%d: the decoded part holds what no row reads: %.300s", i, text)
		}
		want := objectToInfo("customresourcedefinitions", full)
		if got := objectToInfo("customresourcedefinitions", part); rowText(t, got) != rowText(t, want) {
			t.Fatalf("%d:\n got %s\nwant %s", i, rowText(t, got), rowText(t, want))
		}
		for key, value := range want {
			if b, _ := json.Marshal(value); len(b) > 4 {
				filled[key] = true
			}
		}
	}
	// so the rows compared are not empty
	if len(filled) < 9 {
		t.Errorf("the random definitions filled only %v", filled)
	}
}

// A kind no row has a shape for, a Status and a watch of changes: the first two decode whole, the third keeps the
// resourceVersion only.
func TestKindsWithoutAShapeDecodeWhole(t *testing.T) {
	whole := wholeDecoder(t)
	rows := rowSerializer{Serializer: whole, shapeOf: rowShapes}
	svc := []byte(`{"apiVersion":"v1","kind":"Service","metadata":{"name":"s","resourceVersion":"5","annotations":{"a":"b"}},"spec":{"type":"ClusterIP"}}`)
	if got, want := decodeWith(t, rows, svc).Object, decodeWith(t, whole, svc).Object; !reflect.DeepEqual(got, want) {
		t.Errorf("a Service decoded %v, want %v", got, want)
	}
	status := []byte(`{"apiVersion":"v1","kind":"Status","status":"Failure","message":"too old resource version: 10","reason":"Expired","code":410}`)
	for _, d := range []k8sruntime.Decoder{rows, rowSerializer{Serializer: whole, shapeOf: changesShape}} {
		obj, err := k8sruntime.Decode(d, status)
		if err != nil {
			t.Fatal(err)
		}
		if s, ok := obj.(*metav1.Status); !ok || s.Code != 410 {
			t.Errorf("a Status decoded %T %v", obj, obj)
		}
	}
	pod := []byte(`{"kind":"Pod","apiVersion":"v1","metadata":{"name":"p","resourceVersion":"9","labels":{"a":"b"}},"spec":{"containers":[{"name":"c"}]}}`)
	got := decodeWith(t, rowSerializer{Serializer: whole, shapeOf: changesShape}, pod).Object
	want := map[string]interface{}{"kind": "Pod", "apiVersion": "v1", "metadata": map[string]interface{}{"resourceVersion": "9"}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("a watch of changes decoded %v, want %v", got, want)
	}
}

// The shape decoder reads JSON as client-go's decoder does — escapes, numbers, nulls, lists, white space — and keeps
// what a shape names, over random documents and shapes; held to the whole decode of the same bytes cut by the shape.
func TestTheShapeDecoderReadsWhatTheWholeDecoderReads(t *testing.T) {
	r := rand.New(rand.NewSource(4))
	keys := randomJSONKeys
	for i := range 3000 {
		doc := map[string]interface{}{}
		for range r.Intn(5) {
			doc[keys[r.Intn(len(keys))]] = randomJSON(r, 4)
		}
		doc["kind"], doc["apiVersion"] = "Thing", "test.kubeast.io/v1"
		data, err := json.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
		if i%2 == 1 {
			var indented bytes.Buffer
			if err := json.Indent(&indented, data, " ", "\t"); err != nil {
				t.Fatal(err)
			}
			data = []byte(" \n" + indented.String() + "\r\n")
		}
		sh := randomShape(r, 4, false)
		if sh == nil {
			sh = &shape{others: true}
		}
		fullObj := decodeWith(t, wholeDecoder(t), data).Object
		got, err := decodeShape(data, sh)
		if err != nil {
			t.Fatalf("document %d: %v\n%s", i, err, data)
		}
		if want := cutByShape(fullObj, sh); !reflect.DeepEqual(got, want) {
			t.Fatalf("document %d:\n%s\n got %#v\nwant %#v", i, data, got, want)
		}
		if apiVersion, kind, ok := topKind(data); !ok || kind != "Thing" || apiVersion != "test.kubeast.io/v1" {
			t.Fatalf("document %d: topKind %q %q %v", i, apiVersion, kind, ok)
		}
	}
}

// randomJSONKeys are the keys of the random documents: escapes, letters outside ASCII and the empty key.
var randomJSONKeys = []string{"a", "b", "kind", "x\"y", "é", "<&>", "back\\slash", "tab\tkey", ""}

// randomJSON is a random JSON value, objects and lists depth deep at most, as utiljson decodes it.
func randomJSON(r *rand.Rand, depth int) interface{} {
	keys := randomJSONKeys
	switch n := r.Intn(9); {
	case n < 2 && depth > 0:
		m := map[string]interface{}{}
		for range r.Intn(4) {
			m[keys[r.Intn(len(keys))]] = randomJSON(r, depth-1)
		}
		return m
	case n < 4 && depth > 0:
		list := []interface{}{}
		for range r.Intn(3) {
			list = append(list, randomJSON(r, depth-1))
		}
		return list
	case n == 4:
		return []interface{}{int64(-3), 1.5, int64(12345678901234), 1e21, 0.000001}[r.Intn(5)]
	case n == 5:
		return []interface{}{true, false, nil}[r.Intn(3)]
	default:
		return []string{"", "plain", "quote\"d", "line\nbreak", "é and ü", "\u2028", "back\\slash", "]}{["}[r.Intn(8)]
	}
}

// randomShape is a random shape depth deep at most over randomJSONKeys, with keys-only fields when keys is set.
func randomShape(r *rand.Rand, depth int, keys bool) *shape {
	if depth == 0 || r.Intn(3) == 0 {
		return nil
	}
	if keys && r.Intn(3) == 0 {
		return keysOnly
	}
	names := randomJSONKeys
	s := &shape{fields: map[string]*shape{}, others: r.Intn(3) == 0}
	for range r.Intn(4) {
		if s.others && r.Intn(3) == 0 {
			s.fields[names[r.Intn(len(names))]] = skip
			continue
		}
		s.fields[names[r.Intn(len(names))]] = randomShape(r, depth-1, keys)
	}
	return s
}

// cutByShape is what a shape reads of a value decoded whole.
func cutByShape(v interface{}, sh *shape) interface{} {
	if sh == nil {
		return v
	}
	if sh.keys {
		m, ok := v.(map[string]interface{})
		if !ok {
			return v
		}
		out := map[string]interface{}{}
		for key, value := range m {
			if _, text := value.(string); text {
				value = ""
			}
			out[key] = value
		}
		return out
	}
	switch v := v.(type) {
	case map[string]interface{}:
		out := map[string]interface{}{}
		for key, value := range v {
			field, named := sh.fields[key]
			switch {
			case field == skip || !named && !sh.others:
				continue
			case !named:
				field = nil
			}
			out[key] = cutByShape(value, field)
		}
		return out
	case []interface{}:
		out := []interface{}{}
		for _, value := range v {
			out = append(out, cutByShape(value, sh))
		}
		return out
	}
	return v
}

// A value the fast path does not read the way the whole decoder does — escapes, bytes that are not UTF-8, numbers past an
// int64 or a float64 — is left to that decoder, and the object reads the same.
func TestScalarsReadAsTheWholeDecoderReadsThem(t *testing.T) {
	whole := wholeDecoder(t)
	for _, v := range []string{`"plain"`, `""`, `"esc\"aped"`, `"\u00e9"`, "\"\xff\xfe\"", `"é"`, `0`, `-0`, `-12`, `9223372036854775807`,
		`9223372036854775808`, `-9223372036854775809`, `1.5`, `-0.0`, `1e3`, `1E-2`, `2.5e+10`, `true`, `false`, `null`} {
		data := []byte(`{"apiVersion":"v1","kind":"Thing","v":` + v + `}`)
		want := decodeWith(t, whole, data).Object
		got, err := decodeShape(data, &shape{others: true})
		if err != nil {
			t.Fatalf("%s: %v", v, err)
		}
		if !reflect.DeepEqual(got, want) || fmt.Sprintf("%T", got["v"]) != fmt.Sprintf("%T", want["v"]) {
			t.Errorf("%s: got %#v, want %#v", v, got["v"], want["v"])
		}
	}
	for _, v := range []string{`01`, `+1`, `0x10`, `1_000`, `.5`, `5.`, `1e`, `Inf`, `NaN`} {
		if _, ok := scalar([]byte(v)); ok {
			t.Errorf("%s read as a number", v)
		}
	}
}

// What is not JSON the decoder follows goes to client-go's decoder, which says what is wrong.
func TestTheShapeDecoderLeavesWhatItDoesNotFollow(t *testing.T) {
	for _, data := range []string{``, `[]`, `"x"`, `{"kind":"Pod"`, `{"kind":"Pod",}`, `{"kind":"Pod"} x`, `{"kind" "Pod"}`, `{"kind":"Pod","a":[1,}`} {
		if _, err := decodeShape([]byte(data), podShape); err == nil {
			t.Errorf("%q decoded", data)
		}
	}
	whole := wholeDecoder(t)
	if _, err := k8sruntime.Decode(rowSerializer{Serializer: whole, shapeOf: rowShapes}, []byte(`{"kind":"Pod","apiVersion":"v1","metadata":`)); err == nil {
		t.Error("a cut object decoded")
	}
	for _, rest := range []string{`"data":{"a":"x`, `"data":{"a":"x"`, `"data":{"a":}}`, `"data":{"a":"x",}}`, `"data":{"a" "x"}}`, `"binaryData":{"a":"eA=="`} {
		event := []byte(`{"kind":"ConfigMap","apiVersion":"v1",` + rest)
		if _, err := decodeShape(event, configMapShape); err == nil {
			t.Errorf("%q decoded", event)
		}
		if _, err := k8sruntime.Decode(rowSerializer{Serializer: whole, shapeOf: rowShapes}, event); err == nil {
			t.Errorf("%q decoded as a ConfigMap", event)
		}
	}
}

// A ConfigMap's row made from what its shape decodes is the row of the whole object, over random ConfigMaps (empty, big
// and escaped values, keys with escapes and letters outside ASCII, binaryData alone, both or neither, with the annotation
// kubectl apply writes and a field manager) and over ConfigMaps the converter refuses or that hold values of another
// type; the decoded part holds no value, annotation or field manager.
func TestConfigMapRowsOfTheKeysOnlyPartAreTheRowsOfTheWholeObject(t *testing.T) {
	r := rand.New(rand.NewSource(5))
	whole := wholeDecoder(t)
	shaped := rowSerializer{Serializer: whole, shapeOf: rowShapes}
	const value = "fake-configmap-value"
	check := func(name string, data []byte) map[string]interface{} {
		t.Helper()
		full := decodeWith(t, whole, data)
		part := decodeWith(t, shaped, data)
		if part.GetResourceVersion() != full.GetResourceVersion() || part.GetKind() != "ConfigMap" {
			t.Fatalf("%s: resourceVersion %q kind %q, want %q ConfigMap", name, part.GetResourceVersion(), part.GetKind(), full.GetResourceVersion())
		}
		metadata, _ := part.Object["metadata"].(map[string]interface{})
		if metadata["annotations"] != nil || metadata["managedFields"] != nil || strings.Contains(rowText(t, part.Object), value) {
			t.Fatalf("%s: the decoded part holds what no row reads: %.300s", name, rowText(t, part.Object))
		}
		for _, field := range []string{"data", "binaryData"} {
			values, _ := part.Object[field].(map[string]interface{})
			for key, v := range values {
				if s, text := v.(string); text && s != "" {
					t.Fatalf("%s: the decoded part holds the value of %s %q", name, field, key)
				}
			}
		}
		want := objectToInfo("configmaps", full)
		if got := objectToInfo("configmaps", part); rowText(t, got) != rowText(t, want) {
			t.Fatalf("%s:\n got %s\nwant %s", name, rowText(t, got), rowText(t, want))
		}
		return want
	}

	keys := []string{"app.properties", "a", "x\"y", "back\\slash", "<&>", "tab\tkey", "é", "설정", "\u2028", "\U0001F642", ""}
	text := func() string {
		switch r.Intn(6) {
		case 0:
			return ""
		case 1:
			// a dashboard kept as text: tens of KiB, every quote escaped
			return value + strings.Repeat(`{"title":"a \"quoted\" panel","path":"C:\\temp"},`, 500+r.Intn(1500))
		case 2:
			return value + " quote\" back\\ line\n tab\t \u2028 <&> é 설정"
		default:
			return value + fmt.Sprint(r.Int())
		}
	}
	binaryValue := func() []byte {
		switch r.Intn(4) {
		case 0:
			return []byte{}
		case 1:
			return append([]byte(value), bytes.Repeat([]byte{0, 0xff, '"', '\\'}, 16<<10)...)
		default:
			return []byte(value + fmt.Sprint(r.Int()))
		}
	}
	seen := map[string]int{}
	for i := range 300 {
		data, binary := map[string]interface{}{}, map[string]interface{}{}
		for range r.Intn(4) {
			data[keys[r.Intn(len(keys))]] = text()
		}
		for range r.Intn(3) {
			binary[keys[r.Intn(len(keys))]] = binaryValue()
		}
		cm := map[string]interface{}{"apiVersion": "v1", "kind": "ConfigMap"}
		switch r.Intn(4) {
		case 0:
			cm["data"] = data
			binary = nil
		case 1:
			cm["binaryData"] = binary
			data = nil
		case 2:
			cm["data"], cm["binaryData"] = data, binary
		default:
			data, binary = nil, nil
		}
		if r.Intn(10) == 0 {
			cm["immutable"] = true
		}
		applied, err := json.Marshal(cm)
		if err != nil {
			t.Fatal(err)
		}
		managed := map[string]interface{}{".": map[string]interface{}{}}
		for key := range data {
			managed["f:"+key] = map[string]interface{}{}
		}
		metadata := map[string]interface{}{
			"name": fmt.Sprintf("conf-%d", i), "namespace": "demo", "uid": "u-1", "resourceVersion": fmt.Sprint(1000 + i),
			"creationTimestamp": "2026-11-01T00:00:00Z",
			"annotations":       map[string]interface{}{"kubectl.kubernetes.io/last-applied-configuration": string(applied)},
			"managedFields": []interface{}{map[string]interface{}{"manager": "kubectl-client-side-apply", "operation": "Update", "apiVersion": "v1",
				"fieldsType": "FieldsV1", "fieldsV1": map[string]interface{}{"f:data": managed}}},
		}
		if r.Intn(2) == 0 {
			metadata["labels"] = map[string]interface{}{"app": "conf", keys[r.Intn(len(keys))]: "x"}
		}
		cm["metadata"] = metadata
		raw, err := json.Marshal(cm)
		if err != nil {
			t.Fatal(err)
		}
		if i%2 == 1 {
			var indented bytes.Buffer
			if err := json.Indent(&indented, raw, " ", "\t"); err != nil {
				t.Fatal(err)
			}
			raw = []byte(" \n" + indented.String() + "\r\n")
		}
		check(fmt.Sprintf("ConfigMap %d", i), raw)

		switch {
		case len(data) > 0 && len(binary) > 0:
			seen["both"]++
		case len(data) > 0:
			seen["data only"]++
		case len(binary) > 0:
			seen["binaryData only"]++
		case cm["data"] == nil && cm["binaryData"] == nil:
			seen["neither"]++
		}
		for key, v := range data {
			if v == "" {
				seen["an empty value"]++
			}
			if len(v.(string)) > 16<<10 {
				seen["a big value"]++
			}
			if strings.ContainsAny(v.(string), "\"\\\n") {
				seen["a value with escapes"]++
			}
			if strings.ContainsAny(key, "\"\\\t<") {
				seen["a key with escapes"]++
			}
			if strings.IndexFunc(key, func(c rune) bool { return c > 127 }) >= 0 {
				seen["a key outside ASCII"]++
			}
		}
		for _, v := range binary {
			if len(v.([]byte)) == 0 {
				seen["an empty binary value"]++
			}
			if len(v.([]byte)) > 16<<10 {
				seen["a big binary value"]++
			}
		}
	}
	for _, what := range []string{"both", "data only", "binaryData only", "neither", "an empty value", "a big value", "a value with escapes",
		"a key with escapes", "a key outside ASCII", "an empty binary value", "a big binary value"} {
		if seen[what] == 0 {
			t.Errorf("no random ConfigMap had %s: %v", what, seen)
		}
	}

	head := `{"apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"conf","namespace":"demo","resourceVersion":"7",` +
		`"creationTimestamp":"2026-11-01T00:00:00Z","labels":{"app":"conf"},"annotations":{"note":"` + value + `"},` +
		`"ownerReferences":[{"apiVersion":"v1","kind":"Pod","name":"p","uid":"u-2","controller":true}]}`
	generic := 0
	for _, c := range []struct{ name, rest string }{
		{"a field the converter refuses", `,"data":{"a":"` + value + `"},"immutable":"not a bool"}`},
		{"a spec and a status beside a field the converter refuses", `,"spec":{"x":1},"status":{"y":"z"},"data":{"a":"` + value + `"},"immutable":"no"}`},
		{"a number among the values", `,"data":{"a":"` + value + `","n":1}}`},
		{"an object among the values", `,"data":{"a":"` + value + `","o":{"k":"inner"}}}`},
		{"a null among the values", `,"data":{"a":"` + value + `","z":null}}`},
		{"data that is a list", `,"data":["listed"]}`},
		{"data that is text", `,"data":"text"}`},
		{"data that is null", `,"data":null,"binaryData":{"b":"` + base64.StdEncoding.EncodeToString([]byte(value)) + `"}}`},
		{"binaryData that is no base64", `,"binaryData":{"b":"not base64 ` + value + `"}}`},
		{"a key twice, a value last", `,"data":{"a":1,"a":"` + value + `"}}`},
		{"a key twice, a number last", `,"data":{"a":"` + value + `","a":1}}`},
		{"keys and a value with escapes", `,"data":{"\u00e9\"\\":"` + value + `","\t":"` + value + `\n\u2028\ud83d\ude42"}}`},
		{"keys whose bytes are not UTF-8", ",\"data\":{\"\xff\":\"" + value + "\",\"\xfe\":\"" + value + "\",\"ok\":\"" + value + "\"}}"},
	} {
		if _, ok := check(c.name, []byte(head+c.rest))["kind"]; ok {
			generic++
		}
	}
	// so the converter's refusal, where the row reads the object whole, is compared too
	if generic == 0 {
		t.Error("no ConfigMap was refused by the converter")
	}
}

// The keys-only shape reads an object's keys as the whole decoder reads them, each string value as "" and every other
// value whole, and a value that is no object whole, over random documents with such an object at a random field and
// keys-only fields deeper in random shapes; held to the whole decode of the same bytes cut by the shape. Keys whose bytes
// are not UTF-8 read as the whole decoder reads them.
func TestTheKeysOnlyShapeReadsWhatTheWholeDecoderReads(t *testing.T) {
	r := rand.New(rand.NewSource(6))
	keys := randomJSONKeys
	whole := wholeDecoder(t)
	compare := func(name string, data []byte, sh *shape) {
		t.Helper()
		fullObj := decodeWith(t, whole, data).Object
		got, err := decodeShape(data, sh)
		if err != nil {
			t.Fatalf("%s: %v\n%s", name, err, data)
		}
		if want := cutByShape(fullObj, sh); !reflect.DeepEqual(got, want) {
			t.Fatalf("%s:\n%s\n got %#v\nwant %#v", name, data, got, want)
		}
	}
	emptied, kept := 0, 0
	for i := range 3000 {
		doc := map[string]interface{}{}
		for range r.Intn(4) {
			doc[keys[r.Intn(len(keys))]] = randomJSON(r, 3)
		}
		field := keys[r.Intn(len(keys))]
		values := map[string]interface{}{}
		for range r.Intn(5) {
			values[keys[r.Intn(len(keys))]] = randomJSON(r, 2)
		}
		doc[field] = values
		if r.Intn(6) == 0 {
			doc[field] = randomJSON(r, 2)
		}
		doc["kind"], doc["apiVersion"] = "Thing", "test.kubeast.io/v1"
		sh := &shape{fields: map[string]*shape{}, others: r.Intn(2) == 0}
		for range r.Intn(3) {
			sh.fields[keys[r.Intn(len(keys))]] = randomShape(r, 3, true)
		}
		sh.fields[field] = keysOnly
		data, err := json.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
		if i%2 == 1 {
			var indented bytes.Buffer
			if err := json.Indent(&indented, data, " ", "\t"); err != nil {
				t.Fatal(err)
			}
			data = []byte(" \n" + indented.String() + "\r\n")
		}
		compare(fmt.Sprintf("document %d", i), data, sh)
		if m, ok := doc[field].(map[string]interface{}); ok {
			for _, v := range m {
				if _, text := v.(string); text {
					emptied++
				} else {
					kept++
				}
			}
		}
	}
	// so both ways a keys-only object reads a value are compared
	if emptied < 1000 || kept < 1000 {
		t.Errorf("the keys-only objects held %d strings and %d other values", emptied, kept)
	}
	compare("keys that are not UTF-8",
		[]byte("{\"apiVersion\":\"v1\",\"kind\":\"Thing\",\"m\":{\"\xff\":\"v\",\"\xfe\":1,\"ok\":{\"\xfd\":\"w\"}},\"\xfc\":{\"a\":\"b\"}}"),
		&shape{others: true, fields: map[string]*shape{"m": keysOnly}})
}

// What reading one ConfigMap event costs, whole and by its shape: twelve dashboards of 78 KiB kept as text (every quote
// escaped, 1.0 MiB as JSON) with their field manager, and the CA ConfigMap every namespace has; "+row" makes its row too.
func BenchmarkDecodeAConfigMap(b *testing.B) {
	panel := `{"type":"timeseries","title":"Requests p99","targets":[{"expr":"histogram_quantile(0.99, sum(rate(http_request_duration_seconds_bucket{job=\"app\"}[5m])) by (le))"}]},`
	dashboards, managed := map[string]interface{}{}, map[string]interface{}{".": map[string]interface{}{}}
	for i := range 12 {
		key := fmt.Sprintf("dashboard-%02d.json", i)
		dashboards[key] = `{"panels":[` + strings.Repeat(panel, 480) + `{}]}`
		managed["f:"+key] = map[string]interface{}{}
	}
	cert := "-----BEGIN CERTIFICATE-----\n" + strings.Repeat(strings.Repeat("A", 64)+"\n", 17) + "-----END CERTIFICATE-----\n"
	field := func(manager string, fields map[string]interface{}) []interface{} {
		return []interface{}{map[string]interface{}{"manager": manager, "operation": "Update", "apiVersion": "v1", "time": "2026-11-01T00:00:00Z",
			"fieldsType": "FieldsV1", "fieldsV1": fields}}
	}
	objects := []struct {
		name   string
		object map[string]interface{}
	}{
		{"dashboards", map[string]interface{}{"apiVersion": "v1", "kind": "ConfigMap", "data": dashboards, "metadata": map[string]interface{}{
			"name": "dashboards", "namespace": "monitoring", "uid": "0d7f1c1e-6b1f-4a7e-9a44-1f7c6c8d2b11", "resourceVersion": "123456",
			"creationTimestamp": "2026-11-01T00:00:00Z", "labels": map[string]interface{}{"grafana_dashboard": "1"},
			"managedFields": field("helm", map[string]interface{}{"f:data": managed}),
		}}},
		{"root-ca", map[string]interface{}{"apiVersion": "v1", "kind": "ConfigMap", "data": map[string]interface{}{"ca.crt": cert}, "metadata": map[string]interface{}{
			"name": "kube-root-ca.crt", "namespace": "team-a", "uid": "0d7f1c1e-6b1f-4a7e-9a44-1f7c6c8d2b12", "resourceVersion": "654321",
			"creationTimestamp": "2026-11-01T00:00:00Z",
			"annotations":       map[string]interface{}{"kubernetes.io/description": "Contains a CA bundle that can be used to verify the kube-apiserver when using internal endpoints such as the internal service IP or kubernetes.default.svc. No other usage is guaranteed across distributions of Kubernetes clusters."},
			"managedFields": field("kube-controller-manager", map[string]interface{}{
				"f:data":     map[string]interface{}{".": map[string]interface{}{}, "f:ca.crt": map[string]interface{}{}},
				"f:metadata": map[string]interface{}{"f:annotations": map[string]interface{}{".": map[string]interface{}{}, "f:kubernetes.io/description": map[string]interface{}{}}},
			}),
		}}},
	}
	whole := wholeDecoder(b)
	decoders := []struct {
		name    string
		decoder k8sruntime.Decoder
	}{{"whole", whole}, {"keys", rowSerializer{Serializer: whole, shapeOf: rowShapes}}}
	for _, o := range objects {
		raw, err := json.Marshal(o.object)
		if err != nil {
			b.Fatal(err)
		}
		for _, d := range decoders {
			b.Run(o.name+"/"+d.name, func(b *testing.B) {
				b.SetBytes(int64(len(raw)))
				b.ReportAllocs()
				for b.Loop() {
					if _, err := k8sruntime.Decode(d.decoder, raw); err != nil {
						b.Fatal(err)
					}
				}
			})
			b.Run(o.name+"/"+d.name+"+row", func(b *testing.B) {
				b.SetBytes(int64(len(raw)))
				b.ReportAllocs()
				for b.Loop() {
					obj, err := k8sruntime.Decode(d.decoder, raw)
					if err != nil {
						b.Fatal(err)
					}
					objectToInfo("configmaps", obj.(*unstructured.Unstructured))
				}
			})
		}
	}
}
