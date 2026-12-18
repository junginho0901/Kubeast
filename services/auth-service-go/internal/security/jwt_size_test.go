package security

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// readLike is a list the size of the Read role's (menus, resource reads, 40-odd AI read tools).
func readLike(prefix string) []string {
	out := []string{"menu.dashboard", "menu.workloads", "resource.*.read", "resource.helm.read", "ai.mcp.use"}
	for i := 0; i < 50; i++ {
		out = append(out, fmt.Sprintf("ai.tool.%sread_tool_%02d", prefix, i))
	}
	return out
}

func TestToken_OneRoleOnManyClustersStaysUnderTheCookieLimit(t *testing.T) {
	m := chartSizedManager(t)
	perms, roles :=auth.PermissionMatrix{}, map[string]string{}
	for i := 0; i < 8; i++ {
		id := fmt.Sprintf("cluster-%d", i)
		perms[id], roles[id] = readLike(""), "Read"
	}
	tok, err := m.CreateToken("u1", "read@example.com", "Member", perms, roles, nil, 1)
	if err != nil {
		t.Fatalf("Read on 8 clusters: %v", err)
	}
	if len(tok) > MaxTokenBytes {
		t.Fatalf("token %d bytes", len(tok))
	}
	claims, err := m.ValidateToken(tok)
	if err != nil {
		t.Fatal(err)
	}
	if auth.GrantsByLookup(claims) {
		return // the grants did not fit with the chart's key: the mark is their way (TestToken_TheMarkComesOnlyWhen...)
	}
	got := auth.ParsePermissions(claims["permissions"])
	for id, want := range perms {
		if strings.Join(got[id], ",") != strings.Join(want, ",") {
			t.Fatalf("%s lost its permissions: %v", id, got[id])
		}
	}
}

// A sign-in whose grants do not fit is issued with none inside and the mark; a key's token is refused, since the
// token-version lookup does not give grants to it.
func TestToken_TooLargeIsMarkedForASignInAndRefusedForAKey(t *testing.T) {
	m := chartSizedManager(t)
	perms := auth.PermissionMatrix{}
	for i := 0; i < 8; i++ { // a different list on every cluster: nothing to share
		perms[fmt.Sprintf("cluster-%d", i)] = readLike(fmt.Sprintf("c%d_", i))
	}
	tok, err := m.CreateToken("u1", "x@example.com", "Member", perms, nil, nil, 1)
	if err != nil {
		t.Fatalf("sign-in: %v", err)
	}
	claims, err := m.ValidateToken(tok)
	if err != nil || !auth.GrantsByLookup(claims) || len(tok) > MaxTokenBytes {
		t.Fatalf("sign-in: %v, %d bytes, claims %v", err, len(tok), claims)
	}
	if _, err := m.CreateAPIKeyToken("u1", "x@example.com", "Member", perms, nil, nil, 1, "key-1"); !errors.Is(err, ErrTokenTooLarge) {
		t.Fatalf("want ErrTokenTooLarge for a key, got %v", err)
	}
}
