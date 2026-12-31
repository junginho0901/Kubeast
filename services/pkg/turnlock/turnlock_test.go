package turnlock

import (
	"os"
	"regexp"
	"strconv"
	"testing"
)

// Two jobs on one key would take each other's turns: each key differs from every other, ai-service's too.
func TestKeysDiffer(t *testing.T) {
	keys := map[string]int64{
		"AuthRetention": AuthRetention, "ChatRetention": ChatRetention, "AuditSinks": AuditSinks,
		"AuditChain": AuditChain, "AuditChainAnchor": AuditChainAnchor, "HealthStatus": HealthStatus, "DashboardsExpire": DashboardsExpire,
		"AlertEngine": AlertEngine, "AuthAdminWays": AuthAdminWays,
	}
	raw, err := os.ReadFile("../../ai-service/app/services/investigation/store.py")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`(?m)^HOURLY_CAP_LOCK = (\S+)`).FindSubmatch(raw)
	if m == nil {
		t.Fatal("store.py has no line HOURLY_CAP_LOCK = …: the key moved, so this test does too")
	}
	hourly, err := strconv.ParseInt(string(m[1]), 0, 64)
	if err != nil {
		t.Fatal(err)
	}
	keys["ai-service HOURLY_CAP_LOCK"] = hourly
	seen := map[int64]string{}
	for name, key := range keys {
		if other, ok := seen[key]; ok {
			t.Errorf("%s and %s are both %#x", name, other, key)
		}
		seen[key] = name
	}
}

// Each job that holds a key takes it from this list: a key written in its own code again could drift from the list.
func TestEachJobTakesItsKeyFromTheList(t *testing.T) {
	for file, want := range map[string]string{
		"../../auth-service-go/internal/retention/lock.go":                   "turnlock.AuthRetention",
		"../../session-service-go/internal/retention/lock.go":                "turnlock.ChatRetention",
		"../../auth-service-go/internal/auditsink/postgres.go":               "turnlock.AuditSinks",
		"../../auth-service-go/internal/auditchain/store.go":                 "turnlock.AuditChainAnchor",
		"../../k8s-service-go/cmd/server/main.go":                            "turnlock.HealthStatus",
		"../../dashboards-service-go/internal/temporary/lock.go":             "turnlock.DashboardsExpire",
		"../../k8s-service-go/cmd/server/alert_engine.go":                    "turnlock.AlertEngine",
		"../../auth-service-go/internal/repository/repository_admin_ways.go": "turnlock.AuthAdminWays",
	} {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if !regexp.MustCompile(regexp.QuoteMeta(want) + `\b`).Match(raw) {
			t.Errorf("%s does not take its key from %s", file, want)
		}
		if regexp.MustCompile(`(?m)^const \w*[Ll]ockKey int64 = (0x[0-9a-f]+|[0-9_]+)$`).Match(raw) {
			t.Errorf("%s writes a lock key of its own", file)
		}
	}
}
