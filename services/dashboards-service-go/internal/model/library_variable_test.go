package model

import "testing"

func TestALinkedVariableIsValidAsItsLink(t *testing.T) {
	const id = "00000000-0000-4000-8000-000000000001"
	link := func(kind, ref string) Variable {
		return Variable{Name: "job", Kind: kind, Library: &VariableRef{ID: ref}}
	}
	d := valid()
	d.Spec.Variables = append(d.Spec.Variables, link(VarQuery, id))
	if p := Validate(d); len(p) != 0 {
		t.Fatalf("link form = %+v", p)
	}
	for name, c := range map[string]struct {
		v    Variable
		path string
	}{
		"an id that is none":      {link(VarQuery, "nope"), "spec.variables[2].libraryVariable.id"},
		"a kind that is not kept": {link(VarAdhoc, id), "spec.variables[2].libraryVariable"},
		"a date with a bad value": {Variable{Name: "day", Kind: VarDate, Current: []byte(`{"value":"x"}`), Library: &VariableRef{ID: id}}, "spec.variables[2].current"},
	} {
		d := valid()
		d.Spec.Variables = append(d.Spec.Variables, c.v)
		found := false
		for _, p := range Validate(d) {
			found = found || p.Path == c.path || len(p.Path) > len(c.path) && p.Path[:len(c.path)] == c.path
		}
		if !found {
			t.Errorf("%s: %+v", name, Validate(d))
		}
	}
	d = valid()
	d.Spec.Layout.Rows = []LayoutRow{{Title: "r", Y: 100, Variables: []Variable{link(VarQuery, id)}}}
	found := false
	for _, p := range Validate(d) {
		found = found || p.Path == "spec.layout.rows[0].variables[0].libraryVariable"
	}
	if !found {
		t.Errorf("a section's variable: %+v", Validate(d))
	}
}

func TestSameButLockDoesNotCountALinkedVariablesKind(t *testing.T) {
	a, b := *valid(), *valid()
	a.Spec.Variables = []Variable{{Name: "job", Kind: VarQuery, Library: &VariableRef{ID: "x"}}}
	b.Spec.Variables = []Variable{{Name: "job", Kind: VarCustom, Library: &VariableRef{ID: "x"}}}
	if !SameButLock(a, b) {
		t.Error("the kind of a link counted")
	}
	b.Spec.Variables[0].Library = &VariableRef{ID: "y"}
	if SameButLock(a, b) {
		t.Error("the link did not count")
	}
}
