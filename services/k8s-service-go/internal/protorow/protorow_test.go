package protorow

import (
	"testing"

	corev1 "k8s.io/api/core/v1"
)

func TestOfNumbersTheFieldsListedNames(t *testing.T) {
	type listed struct {
		Metadata struct {
			Name   string            `json:"name"`
			Labels map[string]string `json:"labels"`
		} `json:"metadata"`
		Data map[string]struct{} `json:"data"`
	}
	p := corev1.ConfigMap{Data: map[string]string{"k": "a value"}, Immutable: new(bool)}
	p.Name, p.Namespace, p.Labels = "n", "ns", map[string]string{"a": "b"}
	raw, err := p.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	got, err := Cut(raw, Of[corev1.ConfigMap, listed]())
	if err != nil {
		t.Fatal(err)
	}
	var out corev1.ConfigMap
	if err := out.Unmarshal(got); err != nil {
		t.Fatal(err)
	}
	if out.Name != "n" || out.Namespace != "" || out.Labels["a"] != "b" || out.Immutable != nil || len(out.Data) != 1 || out.Data["k"] != "" {
		t.Errorf("%+v", out)
	}
}

func TestOfStopsAtANameTheTypeDoesNotHave(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Error("no panic")
		}
	}()
	Of[corev1.ConfigMap, struct {
		Gone string `json:"gone"`
	}]()
}

func TestValidText(t *testing.T) {
	for _, v := range []any{"a\xff", []string{"a", "\xff"}, map[string]string{"\xff": ""}, map[string]string{"a": "\xff"},
		map[string]interface{}{"a": []map[string]interface{}{{"b": "\xff"}}}} {
		if ValidText(v) {
			t.Errorf("%q passed", v)
		}
	}
	if !ValidText(map[string]interface{}{"a": []string{"é", "\ufffd"}, "n": int32(1), "t": true, "s": map[string]string{"k": "v"}}) {
		t.Error("UTF-8 refused")
	}
}
