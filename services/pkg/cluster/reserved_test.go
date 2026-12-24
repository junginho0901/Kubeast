package cluster

import "testing"

func TestReservedID(t *testing.T) {
	for _, name := range []string{"register-code", "Register-Codes", " register codes ", "validate", "Target RBAC", "target-rbac"} {
		if !ReservedID(Slugify(name)) {
			t.Errorf("%q gives id %q, which must be reserved", name, Slugify(name))
		}
	}
	for _, name := range []string{"prod", "register-code-2", "my-validate", "targets"} {
		if ReservedID(Slugify(name)) {
			t.Errorf("%q gives id %q, which must not be reserved", name, Slugify(name))
		}
	}
}
