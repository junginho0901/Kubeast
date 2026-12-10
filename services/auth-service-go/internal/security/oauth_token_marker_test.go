package security

import (
	"os"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The gateway sends a token made for an OAuth grant to the MCP address only, and tells it by the first characters of
// the token: those must be what an OAuth token starts with and no other kind does, and the token must still validate.
func TestAnOAuthTokenStartsWithTheCharactersTheGatewayMatches(t *testing.T) {
	m, err := NewJWTManager(t.TempDir(), "iss", "aud", 5)
	if err != nil {
		t.Fatal(err)
	}
	perms := auth.PermissionMatrix{"c": {"resource.pod.read"}}
	roles := map[string]string{"c": "Read"}
	oauthTok, err := m.CreateAPIKeyToken("u1", "u1@example.com", "Member", perms, roles, nil, 0, "oauth:g1")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(oauthTok, OAuthTokenGatewayPrefix) {
		t.Errorf("an OAuth token starts with %q: %.60s", OAuthTokenGatewayPrefix, oauthTok)
	}
	if claims, err := m.ValidateToken(oauthTok); err != nil || claims["akid"] != "oauth:g1" {
		t.Errorf("the marked token still validates with its claims: %v %v", claims, err)
	}
	chart, err := os.ReadFile("../../../../helm/kubeast/templates/_helpers.tpl")
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Count(string(chart), OAuthTokenGatewayPrefix); got != 2 {
		t.Errorf("the chart's gateway matches %q in the header and in the cookie, found %d", OAuthTokenGatewayPrefix, got)
	}
	keyTok, _ := m.CreateAPIKeyToken("u1", "u1@example.com", "Member", perms, roles, nil, 0, "key-1")
	sessionTok, _ := m.CreateToken("u1", "u1@example.com", "Member", perms, roles, nil, 0)
	for name, tok := range map[string]string{"an API key token": keyTok, "a session token": sessionTok} {
		if strings.HasPrefix(tok, OAuthTokenGatewayPrefix) || strings.Contains(tok[:60], "eyJLdWJlYXN0") {
			t.Errorf("%s must not carry the OAuth mark", name)
		}
	}
}
