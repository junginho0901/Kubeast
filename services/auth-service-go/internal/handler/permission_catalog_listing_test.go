package handler

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"
)

// The catalog GET /auth/permissions answers, as the role screen and the roles saved read it: its categories, their keys
// and descriptions, in their order. testdata/permission_catalog.json is that answer; UPDATE_PERMISSION_CATALOG=1
// writes it again, and a pull request that adds or moves a key shows it there.
func TestPermissionCatalogIsItsListing(t *testing.T) {
	got, err := json.MarshalIndent(allPermissions(), "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	got = append(got, '\n')
	const listing = "testdata/permission_catalog.json"
	if os.Getenv("UPDATE_PERMISSION_CATALOG") == "1" {
		if err := os.WriteFile(listing, got, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(listing)
	if err != nil {
		t.Fatalf("%v (UPDATE_PERMISSION_CATALOG=1 writes it)", err)
	}
	if !bytes.Equal(got, want) {
		t.Errorf("the catalog is not %s; UPDATE_PERMISSION_CATALOG=1 writes it again, and its diff is what the role screen will show", listing)
	}
}

// Each key, each category name and each place among the categories is declared once: the core and a module, or two
// modules, declaring one twice would put one key in two places of the role screen or two categories in one place.
func TestEachPermissionKeyAndPlaceIsDeclaredOnce(t *testing.T) {
	keys, names, places := map[string]string{}, map[string]bool{}, map[int]string{}
	for _, declared := range permissionDeclarations {
		for _, c := range declared() {
			if other, ok := places[c.order]; ok {
				t.Errorf("categories %q and %q both take place %d", other, c.name, c.order)
			}
			places[c.order] = c.name
			if names[c.name] {
				t.Errorf("category %q is declared twice", c.name)
			}
			names[c.name] = true
			for _, k := range c.keys {
				if other, ok := keys[k.Key]; ok {
					t.Errorf("key %q is in %q and in %q", k.Key, other, c.name)
				}
				keys[k.Key] = c.name
			}
		}
	}
	if len(keys) == 0 {
		t.Fatal("no key declared")
	}
}
