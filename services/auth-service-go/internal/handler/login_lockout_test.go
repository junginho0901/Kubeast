package handler

import (
	"testing"
	"time"
)

// The window and the threshold are CountLoginFailure's, held by the repository's Postgres test.
func TestLockoutState(t *testing.T) {
	t0 := time.Date(2026, 9, 30, 7, 0, 0, 0, time.UTC)
	if (lockoutState{}).isLocked(t0) {
		t.Fatal("fresh account must not be locked")
	}
	s := lockoutState{Failures: 5, LockedUntil: t0.Add(15 * time.Minute)}
	if !s.isLocked(t0) || s.isLocked(t0.Add(15*time.Minute)) {
		t.Fatal("the lock holds until locked_until and no longer")
	}
}
