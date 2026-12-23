package model

import (
	"encoding/json"
	"testing"
)

func lockDoc(options, ext string, editable string) Dashboard {
	d := Dashboard{APIVersion: APIVersion, Kind: Kind, Metadata: Metadata{Name: "a", Version: 3},
		Spec: Spec{Panels: map[string]Panel{"p": {Kind: "stat", Options: json.RawMessage(options), Ext: map[string]json.RawMessage{"x": json.RawMessage(ext)}}},
			Ext: map[string]json.RawMessage{ExtEditable: json.RawMessage(editable)}}}
	return d
}

// SameButLock compares the documents' meaning: keys in another order are the same, a changed value or digit is not.
func TestSameButLockComparesMeaningNotBytes(t *testing.T) {
	a := lockDoc(`{"legend":{"calcs":[],"placement":"b","displayMode":"list"}}`, `{"big":12345678901234567890,"r":0.1000000000000000055}`, "false")
	b := lockDoc(`{"legend":{"displayMode":"list","placement":"b","calcs":[]}}`, `{"r":0.1000000000000000055,"big":12345678901234567890}`, "true")
	if !SameButLock(b, a) {
		t.Fatal("the same document with other key order and the lock is not SameButLock")
	}
	for name, c := range map[string]Dashboard{
		"value":   lockDoc(`{"legend":{"calcs":[],"placement":"x","displayMode":"list"}}`, `{"big":12345678901234567890,"r":0.1000000000000000055}`, "true"),
		"integer": lockDoc(`{"legend":{"calcs":[],"placement":"b","displayMode":"list"}}`, `{"big":12345678901234567891,"r":0.1000000000000000055}`, "true"),
		"decimal": lockDoc(`{"legend":{"calcs":[],"placement":"b","displayMode":"list"}}`, `{"big":12345678901234567890,"r":0.1000000000000000056}`, "true"),
	} {
		if SameButLock(c, a) {
			t.Errorf("%s: a changed document is SameButLock", name)
		}
	}
}

// A linked panel's kind comes from its library panel, which may have changed since the link: that is no change of the
// dashboard, while the link itself and an unlinked panel's kind are.
func TestSameButLockDoesNotCountALinkedPanelsKindButCountsTheLink(t *testing.T) {
	linked := func(kind, id string) Dashboard {
		d := lockDoc(`{}`, `{}`, "false")
		d.Spec.Panels = map[string]Panel{"p": {Kind: kind, Library: &LibraryRef{ID: id}}}
		return d
	}
	if !SameButLock(linked("stat", "l1"), linked("timeseries", "l1")) {
		t.Error("a library panel's new kind is counted as a change")
	}
	if SameButLock(linked("stat", "l1"), linked("stat", "l2")) {
		t.Error("another library panel is not counted as a change")
	}
	plain := func(kind string) Dashboard {
		d := lockDoc(`{}`, `{}`, "false")
		d.Spec.Panels = map[string]Panel{"p": {Kind: kind}}
		return d
	}
	if SameButLock(plain("stat"), plain("timeseries")) {
		t.Error("the kind of a panel that is not linked is not counted as a change")
	}
}
