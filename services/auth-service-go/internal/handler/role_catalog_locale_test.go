package handler

import (
	"encoding/json"
	"os"
	"regexp"
	"strings"
	"testing"
)

var i18nKeyRun = regexp.MustCompile(`[^a-z0-9]+`)

// i18nKey is the frontend's (e2e language-terms.spec.ts): lower case, "*" as "all", a run of anything else as "_".
func i18nKey(s string) string {
	return i18nKeyRun.ReplaceAllString(strings.ReplaceAll(strings.ToLower(s), "*", "all"), "_")
}

// Every category and permission key of the role catalog has its text in both locale files: the screen shows the
// key's own words only for a key that has none.
func TestEveryCatalogPermissionHasItsTextInBothLocales(t *testing.T) {
	raw, err := json.Marshal(allPermissions())
	if err != nil {
		t.Fatal(err)
	}
	var catalog []struct {
		Category    string `json:"category"`
		Permissions []struct {
			Key string `json:"key"`
		} `json:"permissions"`
	}
	if err := json.Unmarshal(raw, &catalog); err != nil {
		t.Fatal(err)
	}
	if len(catalog) < 4 {
		t.Fatalf("%d categories", len(catalog))
	}
	for _, lang := range []string{"en", "ko"} {
		file, err := os.ReadFile("../../../../frontend/src/i18n/locales/" + lang + ".json")
		if err != nil {
			t.Fatal(err)
		}
		var doc map[string]any
		if err := json.Unmarshal(file, &doc); err != nil {
			t.Fatal(err)
		}
		node := func(path ...string) map[string]any {
			cur := doc
			for _, p := range path {
				next, ok := cur[p].(map[string]any)
				if !ok {
					t.Fatalf("%s.json has no %s", lang, strings.Join(path, "."))
				}
				cur = next
			}
			return cur
		}
		categories, permissions := node("adminRoles", "catalog", "category"), node("adminRoles", "catalog", "permission")
		var missing []string
		for _, c := range catalog {
			if _, ok := categories[i18nKey(c.Category)]; !ok {
				missing = append(missing, "category "+c.Category)
			}
			for _, p := range c.Permissions {
				if _, ok := permissions[i18nKey(p.Key)]; !ok {
					missing = append(missing, p.Key)
				}
			}
		}
		if len(missing) > 0 {
			t.Errorf("%s.json lacks adminRoles.catalog text for: %s", lang, strings.Join(missing, ", "))
		}
	}
}
