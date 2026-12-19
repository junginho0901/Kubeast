package security

import (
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
	perms, roles := auth.PermissionMatrix{}, map[string]string{}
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
		t.Fatalf("Read on 8 short-named clusters no longer fits in the token (%d bytes, marked): the full form grew", len(tok))
	}
	got := auth.ParsePermissions(claims["permissions"])
	for id, want := range perms {
		if strings.Join(got[id], ",") != strings.Join(want, ",") {
			t.Fatalf("%s lost its permissions: %v", id, got[id])
		}
	}
}

// A sign-in whose grants do not fit is issued with none inside and the mark, and so is a key's token.
func TestToken_TooLargeIsMarkedForASignInAndForAKey(t *testing.T) {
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
	keyTok, err := m.CreateAPIKeyToken("u1", "x@example.com", "Member", perms, nil, nil, 1, "key-1")
	if err != nil {
		t.Fatalf("key: %v", err)
	}
	keyClaims, err := m.ValidateToken(keyTok)
	if err != nil || !auth.GrantsByLookup(keyClaims) || keyClaims["akid"] != "key-1" || len(keyTok) > MaxTokenBytes {
		t.Fatalf("key: %v, %d bytes, claims %v", err, len(keyTok), keyClaims)
	}
}
