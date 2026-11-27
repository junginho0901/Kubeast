package ws

import (
	"fmt"
	"reflect"
	"slices"
	"sort"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/runtime/schema"
)

var watchKindGroupNames = map[watchKindGroup]string{
	watchGroupUndecided:     "undecided",
	watchGroupNodes:         "group 1 (nodes)",
	watchGroupClusterScoped: "group 2 (the cluster's other kinds)",
	watchGroupNamespaced:    "group 3 (namespaced kinds)",
	watchGroupNeverShared:   "never shared",
}

func kindGroupName(group watchKindGroup) string {
	if name, ok := watchKindGroupNames[group]; ok {
		return name
	}
	return fmt.Sprintf("group %d", group)
}

func kindGroupNames(groups []watchKindGroup) string {
	if len(groups) == 0 {
		return "no group"
	}
	names := make([]string, len(groups))
	for i, group := range groups {
		names[i] = kindGroupName(group)
	}
	return strings.Join(names, ", ")
}

// kindGroupTable is what the group checks read: the package's tables, or a copy a case below changes.
type kindGroupTable struct {
	kinds       map[string]schema.GroupVersionResource
	groups      map[watchKindGroup][]string
	clusterWide map[string]bool
	conditions  map[string]string
	checks      map[string]func() bool
}

func todaysKindGroups() kindGroupTable {
	return kindGroupTable{kinds: watchKinds, groups: watchKindGroups, clusterWide: clusterWideWatch, conditions: watchKindGroupConditions, checks: watchKindGroupChecks}
}

func (k kindGroupTable) copied() kindGroupTable {
	c := kindGroupTable{
		kinds:       map[string]schema.GroupVersionResource{},
		groups:      map[watchKindGroup][]string{},
		clusterWide: map[string]bool{},
		conditions:  map[string]string{},
		checks:      map[string]func() bool{},
	}
	for name, gvr := range k.kinds {
		c.kinds[name] = gvr
	}
	for group, names := range k.groups {
		c.groups[group] = slices.Clone(names)
	}
	for name, on := range k.clusterWide {
		c.clusterWide[name] = on
	}
	for name, what := range k.conditions {
		c.conditions[name] = what
	}
	for name, check := range k.checks {
		c.checks[name] = check
	}
	return c
}

func (k kindGroupTable) remove(name string, from watchKindGroup) {
	k.groups[from] = slices.DeleteFunc(k.groups[from], func(listed string) bool { return listed == name })
}

func (k kindGroupTable) move(name string, from, to watchKindGroup) {
	k.remove(name, from)
	k.groups[to] = append(k.groups[to], name)
}

// groupsOf names the groups each listed name is in.
func (k kindGroupTable) groupsOf() map[string][]watchKindGroup {
	in := map[string][]watchKindGroup{}
	for group, names := range k.groups {
		for _, name := range names {
			in[name] = append(in[name], group)
		}
	}
	for _, groups := range in {
		slices.Sort(groups)
	}
	return in
}

// groupOf is the group a name is in, undecided when it is in none or in more than one (notInOneGroup says which).
func (k kindGroupTable) groupOf(name string) watchKindGroup {
	if groups := k.groupsOf()[name]; len(groups) == 1 {
		return groups[0]
	}
	return watchGroupUndecided
}

func sharedGroup(group watchKindGroup) bool {
	return group == watchGroupNodes || group == watchGroupClusterScoped || group == watchGroupNamespaced
}

// notInOneGroup: every name a watch reaches is in exactly one of the five groups, an alias in the group of the kind it
// names, and every name listed is one a watch reaches.
func (k kindGroupTable) notInOneGroup() []string {
	var wrong []string
	for group := range k.groups {
		if _, known := watchKindGroupNames[group]; !known {
			wrong = append(wrong, fmt.Sprintf("%s is none of the five", kindGroupName(group)))
		}
	}
	in := k.groupsOf()
	for name, gvr := range k.kinds {
		switch groups := in[name]; len(groups) {
		case 0:
			wrong = append(wrong, fmt.Sprintf("%s: a watch reaches it and watchKindGroups puts it in no group", name))
		case 1:
			if named := k.groupOf(gvr.Resource); name != gvr.Resource && named != groups[0] {
				wrong = append(wrong, fmt.Sprintf("%s: in %s, and %s, the kind it names, in %s", name, kindGroupName(groups[0]), gvr.Resource, kindGroupName(named)))
			}
		default:
			wrong = append(wrong, fmt.Sprintf("%s: in %d groups (%s)", name, len(groups), kindGroupNames(groups)))
		}
	}
	for name, groups := range in {
		if _, ok := k.kinds[name]; !ok {
			wrong = append(wrong, fmt.Sprintf("%s: in %s and no watch reaches it", name, kindGroupNames(groups)))
		}
	}
	sort.Strings(wrong)
	return wrong
}

// apartFromClusterWide: groups 1 and 2 are clusterWideWatch. A kind of the cluster no one has placed yet may wait as
// undecided.
func (k kindGroupTable) apartFromClusterWide() []string {
	var wrong []string
	for name := range k.kinds {
		group := k.groupOf(name)
		ofTheCluster := group == watchGroupNodes || group == watchGroupClusterScoped
		switch {
		case ofTheCluster && !k.clusterWide[name]:
			wrong = append(wrong, fmt.Sprintf("%s: in %s and not in clusterWideWatch", name, kindGroupName(group)))
		case !ofTheCluster && k.clusterWide[name] && group != watchGroupUndecided:
			wrong = append(wrong, fmt.Sprintf("%s: in clusterWideWatch and in %s", name, kindGroupName(group)))
		}
	}
	sort.Strings(wrong)
	return wrong
}

// secretsShared: every name whose watch reaches Secrets is never shared, and in no other group.
func (k kindGroupTable) secretsShared() []string {
	var wrong []string
	in := k.groupsOf()
	for name, gvr := range k.kinds {
		if gvr.Group != "" || gvr.Resource != "secrets" {
			continue
		}
		if groups := in[name]; len(groups) != 1 || groups[0] != watchGroupNeverShared {
			wrong = append(wrong, fmt.Sprintf("%s: a watch of Secrets in %s", name, kindGroupNames(groups)))
		}
	}
	sort.Strings(wrong)
	return wrong
}

// A custom resource's own path reaches a watch only as a watch of changes (notify), whose frames hold no object. The
// second list ends in a built-in kind's name: without notify it reaches that kind, as it does today.
var (
	customResourceWatchPaths     = []string{"/apis/example.com/v1/widgets", "/apis/example.com/v1/namespaces/team-a/widgets"}
	customPathsNamedLikeABuiltIn = []string{"/apis/example.com/v1/nodes", "/apis/example.com/v1/namespaces/team-a/pods"}
)

// customResourcesShared: no group holds what a custom resource's path reaches. A group holds watchKinds' kinds, found by
// what each names (an alias names its kind).
func (k kindGroupTable) customResourcesShared() []string {
	shared := map[schema.GroupVersionResource]string{}
	for group, names := range k.groups {
		if !sharedGroup(group) {
			continue
		}
		for _, name := range names {
			if gvr, ok := k.kinds[name]; ok {
				shared[gvr] = name
			}
		}
	}
	var wrong []string
	for _, path := range customResourceWatchPaths {
		if gvr, ok := watchTarget(path, false); ok {
			wrong = append(wrong, fmt.Sprintf("%s: a watch of objects reaches %v", path, gvr))
		}
	}
	for _, path := range append(slices.Clone(customResourceWatchPaths), customPathsNamedLikeABuiltIn...) {
		gvr, ok := watchTarget(path, true)
		if !ok {
			wrong = append(wrong, fmt.Sprintf("%s: a watch of changes does not reach it", path))
			continue
		}
		if name, in := shared[gvr]; in {
			wrong = append(wrong, fmt.Sprintf("%s: a watch of changes reaches %v, which %s puts in a group", path, gvr, name))
		}
	}
	sort.Strings(wrong)
	return wrong
}

// conditionsOutOfPlace: a condition is on a kind group 1, 2 or 3 takes, and says what has to hold.
func (k kindGroupTable) conditionsOutOfPlace() []string {
	var wrong []string
	for name, what := range k.conditions {
		if group := k.groupOf(name); !sharedGroup(group) {
			wrong = append(wrong, fmt.Sprintf("%s: a condition on a kind in %s", name, kindGroupName(group)))
		}
		if strings.TrimSpace(what) == "" {
			wrong = append(wrong, fmt.Sprintf("%s: a condition that says nothing", name))
		}
	}
	sort.Strings(wrong)
	return wrong
}

// configMapsUnconditioned: a shared watch reads as kubeast:cache, which may read every ConfigMap, and some installs keep
// credentials in ConfigMap values, so group 3 takes ConfigMaps only once that watch decodes their key names alone.
func (k kindGroupTable) configMapsUnconditioned() []string {
	if k.groupOf("configmaps") == watchGroupNamespaced && k.conditions["configmaps"] == "" {
		return []string{"configmaps: in group 3 with no condition"}
	}
	return nil
}

// conditionsUnchecked: every condition has a check on the code, and every check a condition it is for; a condition with
// no check would hold for no one to see.
func (k kindGroupTable) conditionsUnchecked() []string {
	var wrong []string
	for name := range k.conditions {
		if k.checks[name] == nil {
			wrong = append(wrong, fmt.Sprintf("%s: a condition with no check", name))
		}
	}
	for name := range k.checks {
		if _, ok := k.conditions[name]; !ok {
			wrong = append(wrong, fmt.Sprintf("%s: a check with no condition", name))
		}
	}
	sort.Strings(wrong)
	return wrong
}

func failOnKindGroupProblems(t *testing.T, wrong []string) {
	t.Helper()
	if len(wrong) > 0 {
		t.Errorf("%d wrong:\n%s", len(wrong), strings.Join(wrong, "\n"))
	}
}

// A kind added to watchKinds is placed in the same change; one left out, or in two groups, has no one place.
func TestEveryWatchKindIsInOneGroup(t *testing.T) {
	failOnKindGroupProblems(t, todaysKindGroups().notInOneGroup())
	if undecided := watchKindGroups[watchGroupUndecided]; len(undecided) > 0 {
		t.Logf("undecided: %s", strings.Join(undecided, ", "))
	}
}

func TestGroupsOneAndTwoAreTheKindsNoNamespaceHas(t *testing.T) {
	failOnKindGroupProblems(t, todaysKindGroups().apartFromClusterWide())
}

func TestSecretsAreInNoGroup(t *testing.T) {
	failOnKindGroupProblems(t, todaysKindGroups().secretsShared())
}

func TestACustomResourceIsInNoGroup(t *testing.T) {
	failOnKindGroupProblems(t, todaysKindGroups().customResourcesShared())
}

func TestConfigMapsJoinTheirGroupOnlyOnceTheirValuesAreSkipped(t *testing.T) {
	k := todaysKindGroups()
	failOnKindGroupProblems(t, append(append(k.conditionsOutOfPlace(), k.configMapsUnconditioned()...), k.conditionsUnchecked()...))
}

// TestTheConfigMapConditionIsTheWatchClientsShape: the condition on ConfigMaps holds with the watch client's shapes of
// today, and not with a shape that reads a value of data or binaryData, or with none.
func TestTheConfigMapConditionIsTheWatchClientsShape(t *testing.T) {
	if !kindConditionHolds("configmaps") || !configMapValuesSkipped(rowShapes) {
		t.Fatal("the condition on ConfigMaps does not hold with today's shapes")
	}
	if !kindConditionHolds("deployments") {
		t.Fatal("a kind with no condition does not hold")
	}
	readsWhole := func(field string) watchShapeOf {
		return func(apiVersion, kind string) *shape {
			sh := rowShapes(apiVersion, kind)
			if kind != "ConfigMap" || sh == nil {
				return sh
			}
			c := &shape{others: sh.others, fields: map[string]*shape{}}
			for f, v := range sh.fields {
				c.fields[f] = v
			}
			c.fields[field] = nil
			return c
		}
	}
	for name, shapeOf := range map[string]watchShapeOf{
		"no shape of a ConfigMap":   func(apiVersion, kind string) *shape { return nil },
		"data read whole":           readsWhole("data"),
		"binaryData read whole":     readsWhole("binaryData"),
		"the shape of another kind": func(apiVersion, kind string) *shape { return rowShapes("apps/v1", "Deployment") },
	} {
		if configMapValuesSkipped(shapeOf) {
			t.Errorf("%s: the condition holds", name)
		}
	}
}

// Each check fails on the mistake it is there for, made on a copy of today's tables.
func TestTheKindGroupChecksFailOnTheirMistakes(t *testing.T) {
	before := todaysKindGroups().copied()
	csidrivers := schema.GroupVersionResource{Group: "storage.k8s.io", Version: "v1", Resource: "csidrivers"}
	widgets := schema.GroupVersionResource{Group: "example.com", Version: "v1", Resource: "widgets"}
	for _, c := range []struct {
		mistake string
		check   func(kindGroupTable) []string
		change  func(kindGroupTable)
	}{
		{"a kind left out of the table", kindGroupTable.notInOneGroup, func(k kindGroupTable) { k.remove("leases", watchGroupNamespaced) }},
		{"a kind added to watchKinds alone", kindGroupTable.notInOneGroup, func(k kindGroupTable) { k.kinds["csidrivers"] = csidrivers }},
		{"a kind in two groups", kindGroupTable.notInOneGroup, func(k kindGroupTable) {
			k.groups[watchGroupClusterScoped] = append(k.groups[watchGroupClusterScoped], "pods")
		}},
		{"an alias in another group than its kind", kindGroupTable.notInOneGroup, func(k kindGroupTable) {
			k.move("pvcs", watchGroupNamespaced, watchGroupClusterScoped)
		}},
		{"a name no watch reaches", kindGroupTable.notInOneGroup, func(k kindGroupTable) {
			k.groups[watchGroupNamespaced] = append(k.groups[watchGroupNamespaced], "widgets")
		}},
		{"a sixth group", kindGroupTable.notInOneGroup, func(k kindGroupTable) { k.move("leases", watchGroupNamespaced, watchKindGroup(9)) }},
		{"a kind of the cluster in group 3", kindGroupTable.apartFromClusterWide, func(k kindGroupTable) {
			k.move("storageclasses", watchGroupClusterScoped, watchGroupNamespaced)
		}},
		{"a namespaced kind in group 2", kindGroupTable.apartFromClusterWide, func(k kindGroupTable) {
			k.move("deployments", watchGroupNamespaced, watchGroupClusterScoped)
		}},
		{"clusterWideWatch taking a kind of group 3", kindGroupTable.apartFromClusterWide, func(k kindGroupTable) { k.clusterWide["leases"] = true }},
		{"Secrets in group 3", kindGroupTable.secretsShared, func(k kindGroupTable) {
			k.move("secrets", watchGroupNeverShared, watchGroupNamespaced)
		}},
		{"Secrets undecided", kindGroupTable.secretsShared, func(k kindGroupTable) {
			k.move("secrets", watchGroupNeverShared, watchGroupUndecided)
		}},
		{"another name of Secrets in group 3", kindGroupTable.secretsShared, func(k kindGroupTable) {
			k.kinds["secret"] = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "secrets"}
			k.groups[watchGroupNamespaced] = append(k.groups[watchGroupNamespaced], "secret")
		}},
		{"a custom resource in group 3", kindGroupTable.customResourcesShared, func(k kindGroupTable) {
			k.kinds["widgets"] = widgets
			k.groups[watchGroupNamespaced] = append(k.groups[watchGroupNamespaced], "widgets")
		}},
		{"a condition on Secrets", kindGroupTable.conditionsOutOfPlace, func(k kindGroupTable) { k.conditions["secrets"] = "never" }},
		{"ConfigMaps with no condition", kindGroupTable.configMapsUnconditioned, func(k kindGroupTable) { delete(k.conditions, "configmaps") }},
		{"a condition with no check", kindGroupTable.conditionsUnchecked, func(k kindGroupTable) { delete(k.checks, "configmaps") }},
		{"a check with no condition", kindGroupTable.conditionsUnchecked, func(k kindGroupTable) { k.checks["leases"] = func() bool { return true } }},
	} {
		t.Run(c.mistake, func(t *testing.T) {
			k := todaysKindGroups().copied()
			if wrong := c.check(k); len(wrong) > 0 {
				t.Fatalf("today's tables already fail:\n%s", strings.Join(wrong, "\n"))
			}
			c.change(k)
			if wrong := c.check(k); len(wrong) == 0 {
				t.Errorf("the check passed %s", c.mistake)
			} else {
				t.Logf("%s:\n%s", c.mistake, strings.Join(wrong, "\n"))
			}
		})
	}
	if after := todaysKindGroups(); !reflect.DeepEqual(after.comparable(), before.comparable()) {
		t.Error("a case changed the package's tables")
	}
}

// comparable is a copy of k that reflect.DeepEqual can compare: the checks by their names, as a func equals none.
func (k kindGroupTable) comparable() kindGroupTable {
	c := k.copied()
	for name := range c.checks {
		c.checks[name] = nil
	}
	return c
}
