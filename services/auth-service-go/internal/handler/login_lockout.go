package handler

import "time"

// Login lockout (H13). A password failure counts inside an observation
// window; reaching the threshold locks the account for the same duration.
// Locks are temporary so a stranger who knows an email can delay, not deny,
// its owner. A successful login clears the counter. The count is kept in one
// statement (Repository.CountLoginFailure), so failures sent at the same
// moment each count.

// lockoutState is what the sign-in reads of auth_users for one account.
type lockoutState struct {
	Failures    int
	LockedUntil time.Time // zero = not locked
}

// isLocked reports whether the account may not attempt a password login now.
func (s lockoutState) isLocked(now time.Time) bool {
	return !s.LockedUntil.IsZero() && now.Before(s.LockedUntil)
}
