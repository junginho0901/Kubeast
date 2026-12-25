package auth

import "testing"

// How the alerting writes are to ask Kubeast's grant, their ceiling: a resource key for the whole cluster
// (HasPermissionIn with no namespace), the install's alerting settings by a global grant (HasPermission).
func TestAlertingGrants(t *testing.T) {
	const rule, receiver, manage = "resource.alertrule.write", "resource.alertreceiver.write", "admin.alerting.manage"
	write := []string{"resource.*.read", "resource.*.create", "resource.*.edit", "resource.*.delete", rule}
	for name, c := range map[string]struct {
		grants                 TokenPayload
		cluster                string
		rule, receiver, manage bool
	}{
		"no grant":                     {TokenPayload{}, "a", false, false, false},
		"Write on a, asked of b":       {TokenPayload{Perms: PermissionMatrix{"a": write}}, "b", false, false, false},
		"Write on a":                   {TokenPayload{Perms: PermissionMatrix{"a": write}}, "a", true, false, false},
		"Write on namespace shop of a": {TokenPayload{Perms: PermissionMatrix{"a": write}, Namespaces: map[string][]string{"a": {"shop"}}}, "a", false, false, false},
		"global admin.* only":          {TokenPayload{Perms: PermissionMatrix{"*": {"admin.*"}}}, "a", false, false, true},
		"resource.*.* on a":            {TokenPayload{Perms: PermissionMatrix{"a": {"resource.*.*"}}}, "a", true, true, false},
		"Admin of a":                   {TokenPayload{Perms: PermissionMatrix{"a": {"*"}}}, "a", true, true, false},
		"Admin of a, asked of b":       {TokenPayload{Perms: PermissionMatrix{"a": {"*"}}}, "b", false, false, false},
		"global *":                     {TokenPayload{Perms: PermissionMatrix{"*": {"*"}}}, "a", true, true, true},
	} {
		got := [3]bool{c.grants.HasPermissionIn(rule, c.cluster, ""), c.grants.HasPermissionIn(receiver, c.cluster, ""), c.grants.HasPermission(manage)}
		if want := [3]bool{c.rule, c.receiver, c.manage}; got != want {
			t.Errorf("%s: rule, receiver, manage = %v, want %v", name, got, want)
		}
	}
}
