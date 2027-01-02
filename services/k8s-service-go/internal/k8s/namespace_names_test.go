package k8s

import (
	"slices"
	"testing"

	authorizationv1 "k8s.io/api/authorization/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

func rowNames(rows []map[string]interface{}) []string {
	var names []string
	for _, row := range rows {
		name, _ := row["name"].(string)
		names = append(names, name)
	}
	return names
}

// With the informers synced, a limited grant's full read asks a check for each namespace; a picker's read asks none and
// gives the same names, with a namespace the cluster refuses and one that does not exist among them.
func TestScopedNamespaceNamesAskNoCheck(t *testing.T) {
	scope := []string{"a", "refused", "gone"}
	api := &clusterAPI{namespaces: []string{"a", "refused"}, review: func(_ string, ra authorizationv1.ResourceAttributes) bool { return ra.Name != "refused" }}
	s, _ := api.start(t, namespacesAsListed("a", "refused")...)
	ctx := scopedCaller(scope)
	before := api.seen()
	names, err := s.GetNamespaceNames(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if n := api.seen() - before; n != 0 {
		t.Errorf("%d requests, want none: %v", n, api.callsOf("scoped@example.com"))
	}
	full, err := s.GetNamespaces(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := rowNames(names), rowNames(full); !slices.Equal(got, want) || !slices.Equal(got, scope) {
		t.Errorf("names %v, full read %v, want the grant %v", got, want, scope)
	}
	if n := api.count(func(c apiCall) bool { return c.verb == "review" }); n != len(scope) {
		t.Errorf("the full read asked %d checks, want %d", n, len(scope))
	}
}

// Who is not limited is asked the one question as before, and refused as before.
func TestUnscopedNamespaceNamesAskAndRefuseAsBefore(t *testing.T) {
	api := &clusterAPI{namespaces: []string{"a"}, review: rbac(map[string][]string{"wide@example.com": {""}})}
	s, _ := api.start(t, namespacesAsListed("a")...)
	questions := func() int {
		return api.count(func(c apiCall) bool { return c.verb == "review" && c.resource == "list namespaces" })
	}
	rows, err := s.GetNamespaceNames(wideCaller("wide@example.com"))
	if err != nil || !slices.Equal(rowNames(rows), []string{"a"}) {
		t.Fatalf("rows %v, err %v", rows, err)
	}
	if n := questions(); n != 1 {
		t.Errorf("%d questions, want 1", n)
	}
	_, named := s.GetNamespaceNames(wideCaller("none@example.com"))
	_, full := s.GetNamespaces(wideCaller("none@example.com"))
	if !apierrors.IsForbidden(named) || full == nil || named.Error() != full.Error() {
		t.Errorf("refused: %v, the full read: %v", named, full)
	}
}
