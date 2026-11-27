package retention

import (
	"os"
	"regexp"
	"strconv"
	"testing"
)

// The database's other advisory lock keys, read where each is defined: a chat purge holding one of them would make a
// run of the other kind wait or skip its turn for no reason of its own.
var otherLockKeys = []struct {
	file string
	def  *regexp.Regexp
}{
	{"../../../auth-service-go/internal/retention/lock.go", regexp.MustCompile(`(?m)^const LockKey int64 = (\S+)$`)},
	{"../../../auth-service-go/internal/auditsink/postgres.go", regexp.MustCompile(`(?m)^const lockKey int64 = (\S+)$`)},
	{"../../../auth-service-go/internal/auditchain/store.go", regexp.MustCompile(`(?m)^const lockKey int64 = (\S+)$`)},
	{"../../../auth-service-go/internal/auditchain/store.go", regexp.MustCompile(`(?m)^const anchorLockKey int64 = (\S+)$`)},
	{"../../../k8s-service-go/cmd/server/main.go", regexp.MustCompile(`(?m)^const healthStatusLockKey int64 = (\S+)$`)},
	{"../../../ai-service/app/services/investigation/store.py", regexp.MustCompile(`(?m)^HOURLY_CAP_LOCK = (\S+)`)},
}

func TestLockKeyDiffersFromEveryOtherKey(t *testing.T) {
	for _, k := range otherLockKeys {
		raw, err := os.ReadFile(k.file)
		if err != nil {
			t.Fatalf("%s: %v", k.file, err)
		}
		m := k.def.FindSubmatch(raw)
		if m == nil {
			t.Fatalf("%s has no line %s: the key moved, so this list does too", k.file, k.def)
		}
		key, err := strconv.ParseInt(string(m[1]), 0, 64)
		if err != nil {
			t.Fatalf("%s: %q is not a key: %v", k.file, m[1], err)
		}
		if key == LockKey {
			t.Errorf("LockKey %#x is %s's key too", LockKey, k.file)
		}
	}
}
