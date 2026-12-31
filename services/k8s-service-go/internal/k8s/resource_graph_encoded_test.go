package k8s

import (
	"encoding/json"
	"reflect"
	"testing"
)

// The structs encode to the bytes of the maps for every field of a box and of a line, set or not.
func TestResourceGraphAnswerStructsEncodeAsTheMaps(t *testing.T) {
	var full rgNode
	v := reflect.ValueOf(&full).Elem()
	for i := range v.NumField() {
		f := v.Field(i)
		if !f.CanSet() {
			continue
		}
		switch f.Kind() {
		case reflect.String:
			f.SetString("<" + v.Type().Field(i).Name + "&>")
		case reflect.Bool:
			f.SetBool(true)
		case reflect.Int:
			f.SetInt(3)
		case reflect.Map:
			f.Set(reflect.ValueOf(map[string]string{"b": "2", "a": "1"}))
		case reflect.Slice:
			f.Set(reflect.ValueOf([]string{"m"}))
		default:
			t.Fatalf("a field of a box this test does not fill: %s", v.Type().Field(i).Name)
		}
	}
	notGroup := full
	notGroup.ID, notGroup.Group = "c", false
	nodes := map[string]rgNode{
		"a": full,
		"b": {ID: "b", Group: true},
		"c": notGroup,
		"d": {ID: "d", Group: true, Members: []string{}},
		"e": {},
	}
	edges := []rgEdge{{Source: "a", Target: "b", Type: "t", Count: 2}, {Source: "a", Target: "b", Type: "t"}, {Source: "b", Target: "c", Type: "t"}}
	for _, c := range []struct {
		nodes map[string]rgNode
		edges []rgEdge
	}{{nodes, edges}, {map[string]rgNode{}, nil}} {
		want, err := json.Marshal(buildResourceGraphResponse(c.nodes, c.edges))
		if err != nil {
			t.Fatal(err)
		}
		got, err := json.Marshal(buildResourceGraphAnswer(c.nodes, c.edges))
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != string(want) {
			t.Errorf("structs %s\nmaps    %s", got, want)
		}
	}
}
