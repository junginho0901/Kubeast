package handler

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func TestUnknownPermissions_UsesTheCatalog(t *testing.T) {
	if got := unknownPermissions([]string{"menu.dashboard", "resource.*.read", "admin.*", "*"}); got != nil {
		t.Fatalf("catalog keys must be accepted: %v", got)
	}
	got := unknownPermissions([]string{"menu.dashboard", "resource.pod.read", "made.up", "resource.*.*.*"})
	if want := []string{"made.up", "resource.*.*.*", "resource.pod.read"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("unknown = %v, want %v", got, want)
	}
}

// A role that holds a key the catalog dropped can still be saved: the page sends back what the role holds.
func TestRetiredPermissionIsNotOfferedAndDoesNotStopASave(t *testing.T) {
	const key = "ai.tool.helm_execute"
	if _, offered := catalog()[key]; offered {
		t.Fatalf("%s is still offered: no such tool exists", key)
	}
	if got := unknownPermissions([]string{key, "menu.dashboard"}); got != nil {
		t.Fatalf("a role holding it would not save: %v", got)
	}
}

// "Investigate now" in the Alerts inbox (ai-service INVESTIGATE_PERMISSION) is a key of its own under Alerts, so
// Role Management offers it; "*" reaches it and the Write role's resource.*.create/edit/delete do not.
func TestCatalog_AlertInvestigateUnderAlerts(t *testing.T) {
	const key = "resource.alert.investigate"
	if got := unknownPermissions([]string{key}); got != nil {
		t.Fatalf("not in the catalog: %v", got)
	}
	var categories []struct {
		Category    string `json:"category"`
		Permissions []struct {
			Key string `json:"key"`
		} `json:"permissions"`
	}
	raw, _ := json.Marshal(allPermissions())
	if err := json.Unmarshal(raw, &categories); err != nil {
		t.Fatal(err)
	}
	under := ""
	for _, c := range categories {
		for _, p := range c.Permissions {
			if p.Key == key {
				under = c.Category
			}
		}
	}
	if under != "Alerts" {
		t.Fatalf("%s is under %q, want Alerts", key, under)
	}
	write := []string{"menu.*", "resource.*.read", "resource.*.create", "resource.*.edit", "resource.*.delete", "resource.alert.silence", "ai.tool.*"}
	if auth.MatchAny(write, key) || !auth.MatchAny([]string{"*"}, key) {
		t.Fatalf("Write reaches it: %v, * reaches it: %v; want false, true", auth.MatchAny(write, key), auth.MatchAny([]string{"*"}, key))
	}
}

// Lists and details ask a key of their own, offered next to All resources: read, which covers it. A role can hold the
// lists without Pod logs, Helm or Cost, and a Read ceiling lets it through.
func TestCatalog_ListsAndDetailsUnderResources(t *testing.T) {
	if got := unknownPermissions([]string{auth.PermObjectsRead}); got != nil {
		t.Fatalf("not in the catalog: %v", got)
	}
	var categories []struct {
		Category    string `json:"category"`
		Permissions []struct {
			Key         string `json:"key"`
			Description string `json:"description"`
		} `json:"permissions"`
	}
	raw, _ := json.Marshal(allPermissions())
	if err := json.Unmarshal(raw, &categories); err != nil {
		t.Fatal(err)
	}
	texts := map[string]string{}
	under := ""
	for _, c := range categories {
		for _, p := range c.Permissions {
			texts[p.Key] = p.Description
			if p.Key == auth.PermObjectsRead {
				under = c.Category
			}
		}
	}
	if under != "Resources" {
		t.Fatalf("%s is under %q, want Resources", auth.PermObjectsRead, under)
	}
	for _, word := range []string{"lists and details", "Pod logs", "Helm", "Cost"} {
		if !strings.Contains(texts["resource.*.read"], word) {
			t.Errorf("resource.*.read says %q, want it to name %q", texts["resource.*.read"], word)
		}
	}
	if strings.Contains(texts["resource.*.read"], "decided by") {
		t.Errorf("resource.*.read still says the cluster decides the lists: %q", texts["resource.*.read"])
	}
	if !auth.MatchAny([]string{"resource.*.read"}, auth.PermObjectsRead) {
		t.Fatal("resource.*.read does not cover the key")
	}
	for _, wider := range []string{"resource.pod.read", "resource.helm.read", "resource.cost.read", "resource.policyreport.read", "resource.networkflow.read", "resource.networkpolicy.read"} {
		if auth.MatchAny([]string{auth.PermObjectsRead}, wider) {
			t.Errorf("the key opens %s", wider)
		}
	}
	if got := uncoveredPermissions([]string{"menu.dashboard", auth.PermObjectsRead}, []string{"menu.*", "resource.*.read"}); got != nil {
		t.Fatalf("within the Read ceiling: %v", got)
	}
	matrix, _ := narrowForAPIKey(auth.PermissionMatrix{"c": {"menu.*", auth.PermObjectsRead}}, nil, []string{"c"}, "read", []string{"menu.*", "resource.*.read"})
	if !auth.MatchAny(matrix["c"], auth.PermObjectsRead) {
		t.Fatalf("a Read key on such a role lost the lists: %v", matrix)
	}
}

func TestMissingPermissions_Ceiling(t *testing.T) {
	admin := auth.TokenPayload{Perms: auth.PermissionMatrix{"*": {"*"}}}
	if got := missingPermissions(admin, []string{"*", "admin.roles.*", "resource.node.shell"}, ""); got != nil {
		t.Fatalf("a global admin holds everything: %v", got)
	}

	limited := auth.TokenPayload{Perms: auth.PermissionMatrix{"*": {"admin.users.*", "admin.roles.*", "menu.*", "resource.pod.read"}}}
	got := missingPermissions(limited, []string{"menu.dashboard", "admin.users.create", "resource.pod.read", "resource.*.read", "*", "admin.audit.read"}, "")
	if want := []string{"*", "admin.audit.read", "resource.*.read"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("missing = %v, want %v (a narrower grant never covers a wildcard)", got, want)
	}

	// Authoring a role (no cluster): cluster-scoped permissions count when
	// held on any cluster, since the token never carries them globally.
	devViewer := auth.TokenPayload{Perms: auth.PermissionMatrix{"*": {"admin.roles.*"}, "dev": {"resource.*.read", "menu.*"}}}
	if got := missingPermissions(devViewer, []string{"admin.roles.create", "resource.pod.read", "menu.dashboard"}, ""); got != nil {
		t.Fatalf("held on dev counts for a role: %v", got)
	}
	if got := missingPermissions(devViewer, []string{"resource.*.delete", "admin.users.read"}, ""); !reflect.DeepEqual(got, []string{"admin.users.read", "resource.*.delete"}) {
		t.Fatalf("not held anywhere: %v", got)
	}

	// Per-cluster: what the actor holds on that cluster counts, another
	// cluster's grant does not.
	clusterAdmin := auth.TokenPayload{Perms: auth.PermissionMatrix{"*": {"admin.users.update"}, "prod": {"*"}, "dev": {"resource.*.read"}}}
	if got := missingPermissions(clusterAdmin, []string{"resource.*.delete", "resource.helm.rollback"}, "prod"); got != nil {
		t.Fatalf("cluster admin on prod: %v", got)
	}
	got = missingPermissions(clusterAdmin, []string{"resource.*.read", "resource.*.delete"}, "dev")
	if want := []string{"resource.*.delete"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("dev viewer granting write: %v, want %v", got, want)
	}
	if got := missingPermissions(clusterAdmin, []string{"resource.*.read"}, "staging"); !reflect.DeepEqual(got, []string{"resource.*.read"}) {
		t.Fatalf("no grant on staging: %v", got)
	}

	// A global object: "*" and admin.* count from the global entry only, so the
	// Admin grant on prod makes nobody a global admin; cluster keys held on prod
	// still count, and on prod itself the grant still gives Admin.
	for _, c := range []struct {
		perms []string
		want  []string
	}{
		{[]string{"*"}, []string{"*"}},
		{[]string{"admin.*"}, []string{"admin.*"}},
		{[]string{"admin.audit.read", "admin.users.update"}, []string{"admin.audit.read"}},
		{[]string{"menu.*", "resource.*.delete", "resource.node.shell", "ai.tool.*"}, nil},
	} {
		if got := missingPermissions(clusterAdmin, c.perms, ""); !reflect.DeepEqual(got, c.want) {
			t.Fatalf("prod admin + admin.users.update, global role %v: missing %v, want %v", c.perms, got, c.want)
		}
	}
	if got := missingPermissions(clusterAdmin, []string{"*"}, "prod"); got != nil {
		t.Fatalf("Admin on prod granting Admin on prod: %v", got)
	}
}

// The tools that were renamed are not offered under the old key, and a custom role that still holds one can be saved.
func TestRenamedToolKeysAreNotOfferedAndDoNotStopASave(t *testing.T) {
	old := []string{"ai.tool.prometheus_query", "ai.tool.prometheus_metrics", "ai.tool.prometheus_labels", "ai.tool.prometheus_rules",
		"ai.tool.prometheus_targets", "ai.tool.loki_query", "ai.tool.loki_labels", "ai.tool.loki_patterns"}
	now := []string{"ai.tool.metrics_query", "ai.tool.metrics_names", "ai.tool.metrics_labels", "ai.tool.metrics_rules",
		"ai.tool.metrics_targets", "ai.tool.logs_query", "ai.tool.logs_labels", "ai.tool.logs_patterns"}
	for _, key := range old {
		if _, offered := catalog()[key]; offered {
			t.Errorf("%s is still offered", key)
		}
	}
	for _, key := range now {
		if _, offered := catalog()[key]; !offered {
			t.Errorf("%s is not offered", key)
		}
	}
	if got := unknownPermissions(append(old, now...)); got != nil {
		t.Fatalf("a role holding them would not save: %v", got)
	}
}

// A renamed key gives nothing, so an editor who held it through a built-in role before the upgrade is not kept from a
// custom role that still has it: the page sends it back and does not show it.
func TestRenamedToolKeysDoNotStopAnEditorWhoHoldsTheNewOnes(t *testing.T) {
	editor := auth.TokenPayload{Perms: auth.PermissionMatrix{"*": {"admin.roles.*"}, "dev": {"menu.*", "ai.tool.metrics_query"}}}
	if got := missingPermissions(editor, []string{"menu.dashboard", "ai.tool.prometheus_query", "ai.tool.metrics_query"}, ""); got != nil {
		t.Fatalf("missing = %v, want none", got)
	}
	if got := missingPermissions(editor, []string{"ai.tool.prometheus_query", "ai.tool.logs_query"}, "dev"); !reflect.DeepEqual(got, []string{"ai.tool.logs_query"}) {
		t.Fatalf("missing on dev = %v, want the key that gives something", got)
	}
}
