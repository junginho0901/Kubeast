package crd

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math/rand"
	"strings"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
)

// randomSchema is an openAPIV3Schema of about size bytes: nested properties with descriptions and enums, as a
// generated CRD's.
func randomSchema(r *rand.Rand, size int) map[string]interface{} {
	properties := map[string]interface{}{}
	for i, n := 0, 0; n < size; i++ {
		text := strings.Repeat(fmt.Sprintf("field %d says what it holds, \"quoted\" and \\ escaped. ", i), 1+r.Intn(3))
		p := map[string]interface{}{"type": []string{"string", "integer", "boolean", "object"}[r.Intn(4)], "description": text}
		if r.Intn(3) == 0 {
			p["enum"] = []interface{}{"A", "B", 3, true, nil}
			p["x-kubernetes-validations"] = []interface{}{map[string]interface{}{"rule": "self.size() < 64", "message": "too long"}}
		}
		if r.Intn(4) == 0 {
			p["properties"] = map[string]interface{}{"inner": map[string]interface{}{"type": "number", "format": "double", "maximum": 1.5e3}}
		}
		properties[fmt.Sprintf("field%03d", i)] = p
		n += len(text) + 80
	}
	return map[string]interface{}{"openAPIV3Schema": map[string]interface{}{"type": "object", "properties": map[string]interface{}{
		"spec": map[string]interface{}{"type": "object", "properties": properties}, "status": map[string]interface{}{"type": "object", "x-kubernetes-preserve-unknown-fields": true},
	}}}
}

// randomCRD is a definition as an API server sends one, with what Info reads filled at random (or left out) and what it
// does not read beside it: field managers, the annotation kubectl apply writes, schemas, printer columns, status. odd
// puts values of other types than an API server sends at what Info reads, now and then.
func randomCRD(r *rand.Rand, i int, schemaSize int, odd bool) map[string]interface{} {
	pick := func(values ...interface{}) interface{} { return values[r.Intn(len(values))] }
	group := pick("example.test", "numbers.kubeast.io", "a.b.c", "", "grüppe.test").(string)
	kind := pick("Widget", "Gadget", "", "Ünïcode").(string)
	metadata := map[string]interface{}{
		"name": fmt.Sprintf("things%d.%s", i, group), "uid": fmt.Sprintf("u-%d", i), "resourceVersion": fmt.Sprint(1000 + i), "generation": 3,
		"managedFields": []interface{}{map[string]interface{}{"manager": "kubectl", "operation": "Update", "fieldsType": "FieldsV1", "fieldsV1": map[string]interface{}{"f:spec": map[string]interface{}{}}}},
	}
	switch r.Intn(4) {
	case 0:
	case 1:
		metadata["creationTimestamp"] = time.Date(2026, 1+time.Month(r.Intn(12)), 1+r.Intn(28), r.Intn(24), r.Intn(60), r.Intn(60), 0, time.FixedZone("x", 3600*(r.Intn(5)-2))).Format(time.RFC3339)
	default:
		metadata["creationTimestamp"] = "2026-11-01T00:00:00Z"
	}
	switch r.Intn(3) {
	case 0:
	case 1:
		metadata["labels"] = map[string]interface{}{}
	default:
		metadata["labels"] = map[string]interface{}{"team": "a", "app.kubernetes.io/part-of": pick("x", "y", "").(string)}
	}
	switch r.Intn(3) {
	case 0:
	case 1:
		metadata["annotations"] = map[string]interface{}{"note": "kept"}
	default:
		metadata["annotations"] = map[string]interface{}{"kubectl.kubernetes.io/last-applied-configuration": `{"spec":{"group":"` + group + `"}}`, "controller-gen.kubebuilder.io/version": "v0.19.0"}
	}
	var versions []interface{}
	for v := range r.Intn(5) {
		version := map[string]interface{}{"name": pick("v1", "v1beta1", "v1alpha2", "v2", fmt.Sprintf("v%d", v)).(string)}
		if r.Intn(5) > 0 {
			version["served"] = r.Intn(3) > 0
		}
		if r.Intn(5) > 0 {
			version["storage"] = r.Intn(3) == 0
		}
		version["schema"] = randomSchema(r, schemaSize)
		version["subresources"] = map[string]interface{}{"status": map[string]interface{}{}}
		version["additionalPrinterColumns"] = []interface{}{map[string]interface{}{"name": "Ready", "type": "string", "jsonPath": ".status.ready"}}
		versions = append(versions, version)
	}
	spec := map[string]interface{}{
		"group": group, "scope": pick("Namespaced", "Cluster").(string),
		"names":      map[string]interface{}{"kind": kind, "plural": "things", "singular": "thing", "listKind": kind + "List", "shortNames": []interface{}{"th"}},
		"conversion": map[string]interface{}{"strategy": "None"},
	}
	if versions != nil || r.Intn(2) == 0 {
		spec["versions"] = versions
	}
	crd := map[string]interface{}{
		"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinition", "metadata": metadata, "spec": spec,
		"status": map[string]interface{}{"storedVersions": []interface{}{"v1"}, "conditions": []interface{}{map[string]interface{}{"type": "Established", "status": "True"}}},
	}
	if r.Intn(4) == 0 {
		delete(crd, "apiVersion")
		delete(crd, "kind")
	}
	if !odd || r.Intn(2) == 0 {
		return crd
	}
	// a value of another type at one or two of the places Info reads
	others := []interface{}{nil, 5, 2.5, true, "text", []interface{}{1}, map[string]interface{}{"a": 1}, map[string]interface{}{}}
	other := func() interface{} { return others[r.Intn(len(others))] }
	for range 1 + r.Intn(2) {
		switch r.Intn(11) {
		case 0:
			metadata["name"] = other()
		case 1:
			metadata["creationTimestamp"] = pick(nil, 7, "not a time", "", "2026-11-01")
		case 2:
			metadata["labels"] = other()
		case 3:
			metadata["annotations"] = pick(nil, "x", map[string]interface{}{"a": 1, "b": "c"})
		case 4:
			crd["metadata"] = other()
		case 5:
			crd["spec"] = other()
		case 6:
			spec["group"] = other()
		case 7:
			spec["names"] = pick(nil, []interface{}{}, map[string]interface{}{"kind": 3}, "Widget")
		case 8:
			spec["versions"] = pick(nil, "v1", map[string]interface{}{"name": "v1"}, []interface{}{nil, 5, "v1"})
		case 9:
			spec["versions"] = append(versions, map[string]interface{}{"name": other(), "served": true, "storage": true})
		default:
			spec["versions"] = append(versions, map[string]interface{}{"name": "v9", "served": pick("yes", 1, nil), "storage": pick("no", 0, nil, true)})
		}
	}
	return crd
}

// wholeRows are the rows of a list body as GetCRDs made them before it read the list one definition at a time: client-go's
// dynamic client decodes it with the unstructured scheme, and Info reads each item.
func wholeRows(t *testing.T, body []byte) []map[string]interface{} {
	t.Helper()
	obj, err := k8sruntime.Decode(unstructured.UnstructuredJSONScheme, body)
	if err != nil {
		t.Fatal(err)
	}
	list, ok := obj.(*unstructured.UnstructuredList)
	if !ok {
		t.Fatalf("decoded %T", obj)
	}
	rows := make([]map[string]interface{}, 0, len(list.Items))
	for i := range list.Items {
		rows = append(rows, Info(&list.Items[i]))
	}
	return rows
}

func rowsText(t *testing.T, rows []map[string]interface{}) string {
	t.Helper()
	b, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func listBody(t *testing.T, items []interface{}, indent bool) []byte {
	t.Helper()
	list := map[string]interface{}{"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinitionList", "metadata": map[string]interface{}{"resourceVersion": "77"}, "items": items}
	if indent {
		b, err := json.MarshalIndent(list, "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	b, err := json.Marshal(list)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// TestRowsOfTheListedPartAreTheRowsOfTheWholeDefinition: over random lists of definitions — what Info reads filled or
// left out, now and then of another type than an API server sends, with the schemas, field managers and status it does
// not read — the rows Rows gives are the rows of the whole decode the dynamic client made.
func TestRowsOfTheListedPartAreTheRowsOfTheWholeDefinition(t *testing.T) {
	r := rand.New(rand.NewSource(7))
	filled := map[string]bool{}
	for i := range 300 {
		var items []interface{}
		for j := range r.Intn(6) {
			items = append(items, randomCRD(r, j, 2<<10, true))
		}
		body := listBody(t, items, i%3 == 0)
		want := wholeRows(t, body)
		got, err := Rows(bytes.NewReader(body))
		if err != nil {
			t.Fatalf("list %d: %v\n%.400s", i, err, body)
		}
		if g, w := rowsText(t, got), rowsText(t, want); g != w {
			t.Fatalf("list %d:\n got %s\nwant %s", i, g, w)
		}
		for _, row := range want {
			for key, value := range row {
				if b, _ := json.Marshal(value); len(b) > 4 {
					filled[key] = true
				}
			}
		}
	}
	// so the rows compared are not empty
	if len(filled) < 9 {
		t.Errorf("the random definitions filled only %v", filled)
	}
}

// A list with no item, items null, the list's own fields after its items, and an item null read as the dynamic client
// reads them; what is no list of objects is an error, as there.
func TestRowsOfListsAtTheirEdges(t *testing.T) {
	item := `{"metadata":{"name":"a.example.test","labels":{}},"spec":{"group":"example.test","versions":[{"name":"v1","served":true,"storage":true}]}}`
	for _, body := range []string{
		`{"kind":"CustomResourceDefinitionList","apiVersion":"apiextensions.k8s.io/v1","metadata":{},"items":[]}`,
		`{"kind":"CustomResourceDefinitionList","apiVersion":"apiextensions.k8s.io/v1","items":null}`,
		`{"kind":"CustomResourceDefinitionList","apiVersion":"apiextensions.k8s.io/v1","items":[` + item + `],"metadata":{"continue":""}}`,
		`{"kind":"CustomResourceDefinitionList","apiVersion":"apiextensions.k8s.io/v1","items":[` + item + `,null]}`,
	} {
		got, err := Rows(strings.NewReader(body))
		if err != nil {
			t.Fatalf("%s: %v", body, err)
		}
		if g, w := rowsText(t, got), rowsText(t, wholeRows(t, []byte(body))); g != w {
			t.Errorf("%s:\n got %s\nwant %s", body, g, w)
		}
	}
	for _, body := range []string{``, `[]`, `{"items":{}}`, `{"items":[1]}`, `{"items":[` + item, `{"items":[]} {}`} {
		if _, err := Rows(strings.NewReader(body)); err == nil {
			t.Errorf("%q read with no error", body)
		}
	}
}
