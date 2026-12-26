package model

import (
	"bytes"
	"encoding/json"
	"slices"
)

// ExtEditable is the key of Spec.Ext that holds a dashboard's lock: Grafana's "editable". A dashboard whose value is
// false is locked against changes made by mistake (409 dashboard_locked); it is not a permission.
const ExtEditable = "editable"

// Locked says the dashboard's document holds editable: false.
func (d Dashboard) Locked() bool {
	raw, ok := d.Spec.Ext[ExtEditable]
	return ok && bytes.Equal(bytes.TrimSpace(raw), []byte("false"))
}

// SameButLock says a and b are the one document but for the lock (spec.ext.editable) and the version number: the
// JSON of both, those two left out, is the same in meaning: objects are compared by their keys, not by the order the
// bytes hold them in (the stored row comes back from jsonb with each object's keys in its own order, and a patch writes
// them sorted), and numbers by their digits (UseNumber), so a long integer or a decimal loses none. A save that is
// SameButLock of the stored document is one that locks or unlocks and changes nothing else.
func SameButLock(a, b Dashboard) bool {
	ja, ea := withoutLock(a)
	jb, eb := withoutLock(b)
	return ea == nil && eb == nil && bytes.Equal(ja, jb)
}

func withoutLock(d Dashboard) ([]byte, error) {
	d.Metadata.Version = 0
	// A linked panel's kind is the library panel's, set again by every save: a library panel changed to another kind
	// after the link is no change the person made in this save, so it does not tell an unlock from another change.
	if len(d.Spec.Panels) > 0 {
		panels := make(map[string]Panel, len(d.Spec.Panels))
		for k, p := range d.Spec.Panels {
			if p.Library != nil {
				p.Kind = ""
			}
			panels[k] = p
		}
		d.Spec.Panels = panels
	}
	if len(d.Spec.Variables) > 0 {
		variables := slices.Clone(d.Spec.Variables)
		for i := range variables {
			if variables[i].Library != nil {
				variables[i].Kind = ""
			}
		}
		d.Spec.Variables = variables
	}
	if _, ok := d.Spec.Ext[ExtEditable]; ok {
		ext := make(map[string]json.RawMessage, len(d.Spec.Ext))
		for k, v := range d.Spec.Ext {
			if k != ExtEditable {
				ext[k] = v
			}
		}
		if len(ext) == 0 {
			ext = nil
		}
		d.Spec.Ext = ext
	}
	raw, err := json.Marshal(d)
	if err != nil {
		return nil, err
	}
	var v any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	// maps are written with their keys sorted, and a json.Number with the digits it was read with
	return json.Marshal(v)
}
