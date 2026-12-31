package security

import (
	"crypto/rand"
	"crypto/rsa"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// chartSigningKeyBits is the size of the key the chart makes for auth-service (helm/kubeast/templates/secret.yaml
// `genPrivateKey "rsa"`, which sprig makes 4096 bits): a signature of 4096 bits is 683 characters in a token, 341 more
// than the 2048-bit key NewJWTManager makes when it finds none, so the size tests sign with this one. A key set through
// auth.signingKey.existingSecret may be larger still.
const chartSigningKeyBits = 4096

var (
	chartKeyOnce sync.Once
	chartKey     *rsa.PrivateKey
)

// chartSizedManager is a JWTManager signing with a key of the chart's size.
func chartSizedManager(t *testing.T) *JWTManager {
	t.Helper()
	chartKeyOnce.Do(func() {
		var err error
		if chartKey, err = rsa.GenerateKey(rand.Reader, chartSigningKeyBits); err != nil {
			t.Fatal(err)
		}
	})
	dir := t.TempDir()
	writeKeyFile(t, dir, chartKey, true)
	m, err := NewJWTManager(dir, "kubeast-auth", "kubeast-api", 5, false)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// The chart still makes its key the way chartSigningKeyBits says.
func TestChartMakesTheSigningKeyTheSizeTheSizeTestsUse(t *testing.T) {
	raw, err := os.ReadFile("../../../../helm/kubeast/templates/secret.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `genPrivateKey "rsa"`) {
		t.Fatal(`the chart no longer makes the key with genPrivateKey "rsa" (sprig: 4096 bits): set chartSigningKeyBits to what it makes`)
	}
}

// seededRead and seededWrite are the permission lists SeedSystemRoles gives the built-in Read and Write roles
// (repository_schema.go), which a person's cluster grants carry into the token.
func seededRead() []string {
	out := []string{
		"menu.workloads", "menu.network", "menu.storage", "menu.security",
		"menu.cluster", "menu.gateway", "menu.gpu", "menu.helm",
		"menu.configuration", "menu.dashboard",
		"resource.*.read", "resource.helm.read", "resource.pod.logfile", "ai.mcp.use",
	}
	out = append(out, repository.ReadAIToolPermissions...)
	return append(out, repository.ModuleReadAIToolPermissions...)
}

func seededWrite() []string {
	return []string{
		"menu.*",
		"resource.*.read", "resource.*.create", "resource.*.edit", "resource.*.delete",
		"resource.cronjob.suspend", "resource.cronjob.trigger", "resource.secret.reveal", "resource.alert.silence",
		"resource.pod.logfile",
		"resource.helm.read", "resource.helm.rollback", "resource.helm.upgrade", "resource.helm.test",
		"resource.dashboard.write", "resource.alertrule.write", "ai.tool.*", "ai.mcp.use",
	}
}

func clusterIDs(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = uuid.NewString()
	}
	return out
}

// grantsOf is the matrix and the roles of a person holding roleNames in turn on n clusters named by UUIDs.
func grantsOf(n int, roleNames []string, lists map[string][]string) (auth.PermissionMatrix, map[string]string) {
	perms, roles := auth.PermissionMatrix{}, map[string]string{}
	for i, id := range clusterIDs(n) {
		r := roleNames[i%len(roleNames)]
		perms[id], roles[id] = lists[r], r
	}
	return perms, roles
}

// builtinLists are the lists of the built-in roles and a custom one.
func builtinLists() map[string][]string {
	return map[string][]string{
		"Read": seededRead(), "Write": seededWrite(), "Admin": {"*"},
		"Custom": {"menu.dashboard", "resource.pod.read", "resource.pod.delete", "ai.tool.k8s_scale"},
	}
}

// A person whose grants fit the cookie is issued the token they always had: every claim in full, no mark.
func TestToken_GrantsThatFitAreIssuedInFullAsBefore(t *testing.T) {
	m := chartSizedManager(t)
	perms, roles := grantsOf(2, []string{"Write"}, builtinLists())
	tok, err := m.CreateToken("u1", "x@example.com", "Member", perms, roles, map[string][]string{"x": {"web"}}, 1)
	if err != nil {
		t.Fatal(err)
	}
	claims, err := m.ValidateToken(tok)
	if err != nil {
		t.Fatal(err)
	}
	if _, marked := claims[auth.GrantsByLookupClaim]; marked || auth.GrantsByLookup(claims) {
		t.Fatalf("a token that fits carries the mark: %v", claims)
	}
	got := auth.ParsePermissions(claims["permissions"])
	for id, want := range perms {
		if strings.Join(got[id], ",") != strings.Join(want, ",") {
			t.Fatalf("%s: %v want %v", id, got[id], want)
		}
	}
	if len(auth.ParseRoles(claims["roles"])) != 2 || len(auth.ParseNamespaces(claims["ns"])) != 1 {
		t.Fatalf("roles %v ns %v", claims["roles"], claims["ns"])
	}
	if len(tok) > MaxTokenBytes {
		t.Fatalf("%d bytes", len(tok))
	}
}

// 50 clusters named by UUIDs, every permission the built-in roles and a custom role of the whole catalog can hold, and
// the chart's RSA-4096 key: the sign-in works, the token is the size of a person with none (1.1 KB), and it holds no
// grants, only the mark.
func TestToken_FiftyUUIDClustersOfAllPermissionsSignInWithTheChartKey(t *testing.T) {
	m := chartSizedManager(t)
	lists := builtinLists()
	var everyKey []string
	for i := 0; i < 160; i++ { // a custom role that names each key of the catalog, 22 characters each
		everyKey = append(everyKey, strings.Repeat("k", 18)+string(rune('a'+i%26))+string(rune('a'+i/26))+"x"+"y")
	}
	lists["Catalog"] = everyKey
	for name, roleNames := range map[string][]string{
		"all Read":               {"Read"},
		"all Write":              {"Write"},
		"all Admin":              {"Admin"},
		"Write, Read, Admin":     {"Write", "Read", "Admin"},
		"the whole catalog each": {"Catalog"},
	} {
		perms, roles := grantsOf(50, roleNames, lists)
		perms["*"] = []string{"admin.users.read"}
		tok, err := m.CreateToken("00000000-0000-0000-0000-000000000000", "e2e-someone-1234567890123@kubeast.local", "Member", perms, roles, map[string][]string{"x": {"web"}}, 1)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if len(tok) > MaxTokenBytes || len(tok) > 1300 {
			t.Fatalf("%s: %d bytes", name, len(tok))
		}
		claims, err := m.ValidateToken(tok)
		if err != nil {
			t.Fatal(err)
		}
		if !auth.GrantsByLookup(claims) {
			t.Fatalf("%s: no mark: %v", name, claims)
		}
		if got := auth.ParsePermissions(claims["permissions"]); got == nil || len(got) != 0 {
			t.Fatalf("%s: the token holds grants: %v", name, got)
		}
		if _, ok := claims["roles"]; ok {
			t.Fatalf("%s: roles in the token", name)
		}
		if _, ok := claims["ns"]; ok {
			t.Fatalf("%s: ns in the token", name)
		}
		t.Logf("%-24s 50 clusters: %d bytes", name, len(tok))
	}
}

// The token of an API key or an OAuth grant carries the mark exactly when its full form, with the akid and the header of
// its kind, passes MaxTokenBytes: the services then read its grants from the lookup, and at fifty clusters it is as small
// as at one. With the Read list on UUID clusters that is so from the first cluster; a short list stays in the token. The
// chart's key and ids as long as real ones are used (the akid is in the token). The sizes are logged; the investigator's
// token holds its read tools and carries no mark.
func TestToken_AKeyOrGrantTokenPastTheSizeIsMarkedAndSmall(t *testing.T) {
	m := chartSizedManager(t)
	lists := builtinLists()
	for _, id := range []string{uuid.NewString(), "oauth:" + uuid.NewString()} {
		seen := map[bool]int{}
		for _, c := range []struct {
			role string
			n    int
		}{{"Custom", 1}, {"Read", 1}, {"Read", 2}, {"Read", 3}, {"Read", 5}, {"Read", 50}} {
			perms, roles := grantsOf(c.n, []string{c.role}, lists)
			full := fullKeyFormSize(t, m, perms, roles, id)
			tok, err := m.CreateAPIKeyToken("00000000-0000-0000-0000-000000000000", "e2e-someone-1234567890123@kubeast.local", "Member", perms, roles, nil, 1, id)
			if err != nil {
				t.Fatalf("%s %s %d clusters: %v", id, c.role, c.n, err)
			}
			claims, err := m.ValidateToken(tok)
			if err != nil {
				t.Fatal(err)
			}
			marked := auth.GrantsByLookup(claims)
			if marked != (full > MaxTokenBytes) || len(tok) > MaxTokenBytes {
				t.Fatalf("%s %s %d clusters: full form %d bytes, token %d bytes, marked %v", id, c.role, c.n, full, len(tok), marked)
			}
			if c.role == "Read" && !marked { // the Read list passes the size from the first cluster
				t.Fatalf("%s %s %d clusters: full form %d bytes, not marked", id, c.role, c.n, full)
			}
			seen[marked]++
			if got, _ := claims["akid"].(string); got != id {
				t.Fatalf("akid %q", got)
			}
			held := auth.ParsePermissions(claims["permissions"])
			if marked && (len(held) != 0 || claims["roles"] != nil || claims["ns"] != nil) {
				t.Fatalf("%s %s %d: a marked token holds grants: %v", id, c.role, c.n, claims)
			}
			if !marked && len(held) != len(perms) {
				t.Fatalf("%s %s %d: an unmarked token holds %d of %d clusters", id, c.role, c.n, len(held), len(perms))
			}
			t.Logf("%-9s %-6s ceiling, %2d UUID clusters: full form %d bytes, token %d bytes, marked %v", id, c.role, c.n, full, len(tok), marked)
		}
		if seen[true] == 0 || seen[false] == 0 {
			t.Fatalf("%s: both sides of the size must be seen: %v", id, seen)
		}
	}
	if m := auth.GrantsByLookup(map[string]any{"gl": 1, "akid": "key-1"}); !m {
		t.Fatal("a marked key token is a lookup token")
	}
	tok, err := m.CreateInvestigatorToken("c1", "web", []string{"ai.tool.k8s_get_pods"}, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	claims, _ := m.ValidateToken(tok)
	if _, marked := claims[auth.GrantsByLookupClaim]; marked || len(auth.ParsePermissions(claims["permissions"])) != 1 {
		t.Fatalf("investigator: %v", claims)
	}
}

// Where the old form stops fitting: the first cluster count that is marked, and none before it, whatever the grants.
func TestToken_TheMarkComesOnlyWhenTheFullFormDoesNotFit(t *testing.T) {
	m := chartSizedManager(t)
	for name, roleNames := range map[string][]string{"all Read": {"Read"}, "Write and Read": {"Write", "Read"}} {
		for n := 1; n <= 20; n++ {
			perms, roles := grantsOf(n, roleNames, builtinLists())
			full := oldFormSize(t, m, perms, roles)
			tok, err := m.CreateToken("00000000-0000-0000-0000-000000000000", "e2e-someone-1234567890123@kubeast.local", "Member", perms, roles, nil, 1)
			if err != nil {
				t.Fatalf("%s %d: %v", name, n, err)
			}
			claims, _ := m.ValidateToken(tok)
			if marked := auth.GrantsByLookup(claims); marked != (full > MaxTokenBytes) {
				t.Fatalf("%s %d clusters: full form %d bytes, marked %v", name, n, full, marked)
			}
		}
	}
}

// fullKeyFormSize is oldFormSize for the token of an API key or an OAuth grant: the akid claim and, for a grant, the header.
func fullKeyFormSize(t *testing.T, m *JWTManager, perms auth.PermissionMatrix, roles map[string]string, akid string) int {
	t.Helper()
	claims := m.claims("00000000-0000-0000-0000-000000000000", "e2e-someone-1234567890123@kubeast.local", "Member", perms, roles, nil, 1, time.Time{})
	claims["akid"] = akid
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	tok.Header["kid"] = m.KeyID
	if strings.HasPrefix(akid, "oauth:") {
		tok.Header[OAuthTokenHeader] = OAuthTokenHeaderValue
	}
	s, err := tok.SignedString(m.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	return len(s)
}

// oldFormSize is the length of the token a sign-in would carry with the claims in their full form, signed whatever its
// length (no MaxTokenBytes refusal).
func oldFormSize(t *testing.T, m *JWTManager, perms auth.PermissionMatrix, roles map[string]string) int {
	t.Helper()
	claims := m.claims("00000000-0000-0000-0000-000000000000", "e2e-someone-1234567890123@kubeast.local", "Member", perms, roles, nil, 1, time.Time{})
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	tok.Header["kid"] = m.KeyID
	s, err := tok.SignedString(m.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	return len(s)
}

// Real cluster ids are slugs of the display name ("default", "self", "prod"), not UUIDs. This measures the full form and
// the token a sign-in carries for Write and Read mixed over such ids, and asserts that the token passes the signer's
// limit in no case and carries the mark exactly when the full form does not fit. The sizes are logged, not asserted.
func TestToken_SlugClusterIDsWriteAndReadMixedSizes(t *testing.T) {
	m := chartSizedManager(t)
	lists := builtinLists()
	cases := []struct {
		name  string
		roles map[string]string // cluster id -> role name
	}{
		{"default W + self R", map[string]string{"default": "Write", "self": "Read"}},
		{"default R + self R", map[string]string{"default": "Read", "self": "Read"}},
		{"default W + self R + prod W", map[string]string{"default": "Write", "self": "Read", "prod": "Write"}},
		{"default W + self R + prod R", map[string]string{"default": "Write", "self": "Read", "prod": "Read"}},
		{"default R + self R + prod R", map[string]string{"default": "Read", "self": "Read", "prod": "Read"}},
		{"default W + self W + prod W", map[string]string{"default": "Write", "self": "Write", "prod": "Write"}},
		{"5 slugs W R W R W", map[string]string{"default": "Write", "self": "Read", "prod": "Write", "beta": "Read", "alpha": "Write"}},
	}
	for _, c := range cases {
		perms, roles := auth.PermissionMatrix{}, map[string]string{}
		for id, r := range c.roles {
			perms[id], roles[id] = lists[r], r
		}
		full := oldFormSize(t, m, perms, roles)
		tok, err := m.CreateToken("00000000-0000-0000-0000-000000000000", "e2e-someone-1234567890123@kubeast.local", "Member", perms, roles, nil, 1)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		claims, err := m.ValidateToken(tok)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		marked := auth.GrantsByLookup(claims)
		if len(tok) > MaxTokenBytes {
			t.Fatalf("%s: token %d bytes passes %d", c.name, len(tok), MaxTokenBytes)
		}
		if marked != (full > MaxTokenBytes) {
			t.Fatalf("%s: full form %d bytes, marked %v", c.name, full, marked)
		}
		t.Logf("SLUGSIZE | %-30s | full form %d B | token %d B | marked %v", c.name, full, len(tok), marked)
	}
}
