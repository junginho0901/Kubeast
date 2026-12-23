package audit

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
)

const (
	catalogDoc   = "../../../docs/audit-log-plan.md"
	catalogDocKo = "../../../docs/ko/audit-log-plan.md"
	catalogFile  = "testdata/audit_catalog.json"
)

var (
	catalogTable  = regexp.MustCompile(`^\*\*([a-z0-9-]+) \(`)
	catalogName   = regexp.MustCompile("`([^`]+)`")
	catalogAction = regexp.MustCompile(`^[a-z0-9_]+(\.([a-z0-9_]+|<kind>))+$`)
)

// docActions reads the actions of the catalog's tables (docs/audit-log-plan.md §5-2) as they first appear, each with
// the service whose table names it. A name written ".verb" after another is that name with its last word replaced.
func docActions(t *testing.T, path string) (names []string, service map[string]string) {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	start, end := strings.Index(text, "### 5-2"), strings.Index(text, "### 5-4")
	if start < 0 || end < start {
		t.Fatalf("%s: no §5-2 before §5-4", path)
	}
	service = map[string]string{}
	table := ""
	for _, line := range strings.Split(text[start:end], "\n") {
		if m := catalogTable.FindStringSubmatch(line); m != nil {
			table = m[1]
			continue
		}
		if !strings.HasPrefix(line, "| `") {
			continue
		}
		prev := ""
		for _, m := range catalogName.FindAllStringSubmatch(strings.Split(line, "|")[1], -1) {
			name := m[1]
			if strings.HasPrefix(name, ".") {
				name = prev[:strings.LastIndex(prev, ".")] + name
			}
			prev = name
			if _, seen := service[name]; !seen {
				service[name] = table
				names = append(names, name)
			}
		}
	}
	return names, service
}

// The catalog is the declarations of the parts, and it is the names, the number and the order of the actions it was
// before the declarations (testdata/audit_catalog.json, written from §5-2 then; UPDATE_AUDIT_CATALOG=1 writes it from
// the declarations).
func TestAuditCatalogIsItsListing(t *testing.T) {
	got := Catalog()
	if os.Getenv("UPDATE_AUDIT_CATALOG") == "1" {
		var out bytes.Buffer
		enc := json.NewEncoder(&out)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(got); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(catalogFile, out.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := os.ReadFile(catalogFile)
	if err != nil {
		t.Fatal(err)
	}
	var want []string
	if err := json.Unmarshal(raw, &want); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("the declared catalog is not %s:\n got %v\nwant %v", catalogFile, got, want)
	}
}

// §5-2 comes before the code: each action there is declared, in its order, by the part of the service whose table
// names it, and nothing is declared that it does not name; the Korean page names the same actions.
func TestAuditCatalogIsTheDocs(t *testing.T) {
	names, service := docActions(t, catalogDoc)
	if got := Catalog(); !reflect.DeepEqual(got, names) {
		t.Errorf("the declared catalog is not %s §5-2:\n got %v\nwant %v", catalogDoc, got, names)
	}
	koNames, _ := docActions(t, catalogDocKo)
	en, ko := slices.Clone(names), slices.Clone(koNames)
	slices.Sort(en)
	slices.Sort(ko)
	if !reflect.DeepEqual(en, ko) {
		t.Errorf("%s §5-2 names other actions than %s:\n%v\n%v", catalogDocKo, catalogDoc, ko, en)
	}
	part := map[string]string{"auth-service": "core", "k8s-service": "console", "ai-service": "console", "dashboards-service": "dashboards"}
	declaredBy := map[string][]string{}
	for _, declared := range actionDeclarations {
		d := declared()
		for _, action := range d.Actions {
			declaredBy[action] = append(declaredBy[action], d.Part)
		}
	}
	for _, action := range names {
		want, ok := part[service[action]]
		if !ok {
			t.Errorf("%s: §5-2 table %q belongs to no part", action, service[action])
			continue
		}
		if !slices.Contains(declaredBy[action], want) {
			t.Errorf("%s is in %s's table and %s does not declare it (declared by %v)", action, service[action], want, declaredBy[action])
		}
	}
}

// An action is declared once by each part that writes it, its name follows <domain>.<object>.<verb>, and the one action
// two parts write is admin.retention.purge (auth-service's purge and session-service's chat purge).
func TestEachAuditActionIsDeclaredOncePerPart(t *testing.T) {
	parts := map[string][]string{}
	for _, declared := range actionDeclarations {
		d := declared()
		seen := map[string]bool{}
		for _, action := range d.Actions {
			if seen[action] {
				t.Errorf("%s declares %s twice", d.Part, action)
			}
			seen[action] = true
			if !catalogAction.MatchString(action) {
				t.Errorf("%s: %q is not <domain>.<object>.<verb>", d.Part, action)
			}
			parts[action] = append(parts[action], d.Part)
		}
	}
	var shared []string
	for action, by := range parts {
		if len(by) > 1 {
			shared = append(shared, action)
		}
	}
	if want := []string{"admin.retention.purge"}; !reflect.DeepEqual(shared, want) {
		t.Errorf("actions declared by more than one part: %v, want %v", shared, want)
	}
}
