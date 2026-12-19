package main

import (
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
)

func teamSyncOn(c *config.OIDCConfig) {
	c.TeamSync = config.TeamSyncConfig{Enabled: true, MaxGroups: 200}
}

// The callback runs the team sync after the account is known and before the session is made. The fake database holds
// no teams table, so the sync's own statements fail: the person still signs in, and the failure is one audit row.
func TestCallbackSyncsTeamsAndAFailedSyncDoesNotStopTheSignIn(t *testing.T) {
	p := startLinkProvider(t, teamSyncOn, storedLinkAccount("alice@example.com", "oidc", "Admin"))
	to, session := p.signIn(map[string]any{"email": "alice@example.com", "groups": []string{"platform"}})
	if !session || to == linkConflict {
		t.Fatalf("sent to %q, session %v: a failed team sync must not stop the sign-in", to, session)
	}
	rows := p.store.failures("user.team.sync")
	if len(rows) != 1 || rows[0].ActorEmail != "alice@example.com" {
		t.Fatalf("team sync failure rows = %+v", rows)
	}
	if len(p.store.failures("user.login.failed")) != 0 {
		t.Fatalf("a team sync failure is no login failure: %+v", p.store.failures("user.login.failed"))
	}
}

func TestCallbackWithoutAGroupsClaimTouchesNoTeams(t *testing.T) {
	p := startLinkProvider(t, teamSyncOn, storedLinkAccount("alice@example.com", "oidc", "Admin"))
	if _, session := p.signIn(map[string]any{"email": "alice@example.com"}); !session {
		t.Fatal("no session")
	}
	if n := len(p.store.failures("user.team.sync")) + len(p.store.successes("user.team.sync")); n != 0 {
		t.Fatalf("team sync rows %d with no groups claim", n)
	}
}

func TestCallbackWithTheSyncOffWritesNoTeamRows(t *testing.T) {
	p := startLinkProvider(t, nil, storedLinkAccount("alice@example.com", "oidc", "Admin"))
	if _, session := p.signIn(map[string]any{"email": "alice@example.com", "groups": []string{"platform"}}); !session {
		t.Fatal("no session")
	}
	if n := len(p.store.failures("user.team.sync")) + len(p.store.successes("user.team.sync")); n != 0 {
		t.Fatalf("team sync rows %d with the sync off", n)
	}
}
