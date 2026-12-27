package helm

import (
	"encoding/base64"
	"encoding/json"
	"testing"
)

func TestMaskReason(t *testing.T) {
	config := map[string]interface{}{
		"password": "complete",
		"token":    "abc",
		"name":     "shop-frontend",
		"db":       map[string]interface{}{"url": "postgres://app:fake-url-password@db.shop:5432/app"},
	}
	for _, c := range []struct{ in, want string }{
		// the SDK's own sentences stay, even when a hidden value is one of their words
		{"Upgrade complete", "Upgrade complete"},
		{"Install complete", "Install complete"},
		{"Rollback to 3", "Rollback to 3"},
		{"superseded by new release", "superseded by new release"},
		// a value shorter than four characters is not searched for; one that is not hidden stays
		{"failed: abcdef of shop-frontend", "failed: abcdef of shop-frontend"},
		{"failed: password fake-url-password refused", "failed: password *** refused"},
		{"failed: complete", "failed: ***"},
		{`x is invalid: spec.replicas: Invalid value: "zzzz": must be a number`, `x is invalid: spec.replicas: Invalid value: "***": must be a number`},
		// found by its form, with no value of the release
		{"failed: token=unrelated-secret-value", "failed: token=<REDACTED:token>"},
		{"", ""},
	} {
		if got := MaskReason(c.in, "app", "team-a", config); got != c.want {
			t.Errorf("MaskReason(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

// History reads a revision's values only for a description that is not one of Helm's sentences: a config that does
// not decode goes unnoticed beside such a sentence.
func TestHistoryEntryReadsValuesOnlyForAFailureReason(t *testing.T) {
	for _, c := range []struct {
		description string
		read        bool
	}{{"Upgrade complete", false}, {"Release \"app\" failed: x", true}} {
		raw, err := json.Marshal(map[string]any{"version": 1, "config": "not a map", "info": map[string]any{"description": c.description}})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := decodeHistoryEntry([]byte(base64.StdEncoding.EncodeToString(raw))); (err != nil) != c.read {
			t.Errorf("%q: err %v", c.description, err)
		}
	}
}
