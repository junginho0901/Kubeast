package model

import (
	"encoding/json"
	"testing"
)

func TestValidate_ADateVariableHoldsATextFormatAZoneAndARealDay(t *testing.T) {
	check := func(v Variable) []Problem {
		d := valid()
		d.Spec.Variables = []Variable{v}
		p := d.Spec.Panels["req-rate"]
		p.Repeat = nil // the fixture's repeat names a variable of its own
		d.Spec.Panels["req-rate"] = p
		return Validate(d)
	}
	text := func(s string) json.RawMessage { b, _ := json.Marshal(s); return b }
	good := []Variable{
		{Name: "day", Kind: VarDate},
		{Name: "day", Kind: VarDate, Ext: map[string]json.RawMessage{"format": text("DD.MM.YYYY"), "timezone": text("Asia/Seoul")}, Current: json.RawMessage(`{"value":"2026-12-10"}`)},
		{Name: "day", Kind: VarDate, Current: json.RawMessage(`{"value":""}`)},
	}
	for _, v := range good {
		if probs := check(v); len(probs) != 0 {
			t.Errorf("%+v: want valid, got %v", v, probs)
		}
	}
	bad := map[string]Variable{
		"spec.variables[0].ext.timezone": {Name: "day", Kind: VarDate, Ext: map[string]json.RawMessage{"timezone": text("Mars/Base")}},
		"spec.variables[0].ext.format":   {Name: "day", Kind: VarDate, Ext: map[string]json.RawMessage{"format": json.RawMessage(`5`)}},
		"spec.variables[0].current":      {Name: "day", Kind: VarDate, Current: json.RawMessage(`{"value":"2026-02-30"}`)},
	}
	for path, v := range bad {
		probs := check(v)
		if len(probs) != 1 || probs[0].Path != path {
			t.Errorf("%s: want one problem there, got %v", path, probs)
		}
	}
	if probs := check(Variable{Name: "day", Kind: VarDate, Current: json.RawMessage(`{"value":"soon"}`)}); len(probs) != 1 {
		t.Errorf("a day that is no day: %v", probs)
	}
	if probs := check(Variable{Name: "day", Kind: VarDate, Ext: map[string]json.RawMessage{"timezone": json.RawMessage(`9`)}}); len(probs) != 1 {
		t.Errorf("a zone that is no text: %v", probs)
	}
}
