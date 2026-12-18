package security

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"fmt"
	"os"
	"sort"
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
	m, err := NewJWTManager(dir, "kubeast-auth", "kubeast-api", 5)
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
	return append(out, repository.ReadAIToolPermissions...)
}

func seededWrite() []string {
	return []string{
		"menu.*",
		"resource.*.read", "resource.*.create", "resource.*.edit", "resource.*.delete",
		"resource.cronjob.suspend", "resource.cronjob.trigger", "resource.secret.reveal", "resource.alert.silence",
		"resource.pod.logfile",
		"resource.helm.read", "resource.helm.rollback", "resource.helm.upgrade", "resource.helm.test",
		"ai.tool.*", "ai.mcp.use",
	}
}

// signedSize is the length of the token CreateToken would sign for these grants, without the MaxTokenBytes refusal.
func signedSize(t *testing.T, m *JWTManager, perms auth.PermissionMatrix, roles map[string]string) (int, jwt.MapClaims) {
	t.Helper()
	claims := m.claims("00000000-0000-0000-0000-000000000000", "someone@example.com", "Member", perms, roles, nil, 1, time.Time{})
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	tok.Header["kid"] = m.KeyID
	s, err := tok.SignedString(m.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	return len(s), claims
}

func clusterIDs(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = uuid.NewString()
	}
	return out
}

// TestMeasureTokenParts prints where a token's bytes go (run with -v); it asserts nothing.
func TestMeasureTokenParts(t *testing.T) {
	m := chartSizedManager(t)
	ids := clusterIDs(2)
	perms := auth.PermissionMatrix{ids[0]: seededWrite(), ids[1]: seededRead()}
	roles := map[string]string{ids[0]: "Write", ids[1]: "Read"}
	size, claims := signedSize(t, m, perms, roles)
	t.Logf("2 clusters (Write + Read): token %d bytes, limit %d", size, MaxTokenBytes)
	total := 0
	for k, v := range claims {
		b, _ := json.Marshal(v)
		total += len(b)
		t.Logf("  claim %-12s json %5d B  (as token text about %d B)", k, len(b), len(b)*4/3)
	}
	t.Logf("  claims json total %d B; token text = base64 of that (x4/3) + header + the signature (683 B for the 4096-bit key)", total)
	rb, _ := json.Marshal(auth.CompactPermissions(auth.PermissionMatrix{ids[1]: seededRead()}, nil)[ids[1]])
	t.Logf("  Read list alone: %d keys, %d B json as the claim writes it", len(seededRead()), len(rb))
	wb, _ := json.Marshal(seededWrite())
	t.Logf("  Write list alone: %d keys, %d B json", len(seededWrite()), len(wb))
}

// A person with a Write grant on one cluster and a Read grant on another could not sign in (4178 bytes against 3800),
// and Read on four clusters could not either: the Read role's list is most of a token. With the chart's signing key and
// clusters named by UUIDs, each mix of the built-in roles must sign in at least as many clusters as `fits` says (the
// numbers are what the token's shape gives today; a worse shape fails here), and what the readers take from the token
// must be what was granted.
func TestToken_ClustersOfEachMixOfBuiltinRolesSignInAndReadBack(t *testing.T) {
	m := chartSizedManager(t)
	lists := map[string][]string{"Read": seededRead(), "Write": seededWrite(), "Admin": {"*"}}
	lists["Custom"] = []string{"menu.dashboard", "resource.pod.read", "resource.pod.delete", "ai.tool.k8s_scale"}
	mixes := []struct {
		name  string
		roles []string
		fits  int
	}{
		{"Write and Read", []string{"Write", "Read"}, 6},
		{"all Read", []string{"Read"}, 13},
		{"all Write", []string{"Write"}, 36},
		{"all Admin", []string{"Admin"}, 40},
		{"Write, Read and Admin", []string{"Write", "Read", "Admin"}, 6},
		{"Read, Read, Admin", []string{"Read", "Read", "Admin"}, 13},
		{"Read and a custom role list", []string{"Read", "Custom"}, 11},
	}
	for _, mix := range mixes {
		fit := 0
		for n := 1; n <= 40; n++ {
			ids := clusterIDs(n)
			perms, roles := auth.PermissionMatrix{}, map[string]string{}
			for i, id := range ids {
				r := mix.roles[i%len(mix.roles)]
				perms[id], roles[id] = lists[r], r
			}
			perms["*"] = []string{"admin.users.read"}
			tok, err := m.CreateToken("u1", "x@example.com", "Member", perms, roles, nil, 1)
			if err != nil {
				break
			}
			fit = n
			claims, err := m.ValidateToken(tok)
			if err != nil {
				t.Fatal(err)
			}
			got := auth.ParsePermissions(claims["permissions"], auth.ParseRoles(claims["roles"]))
			if len(got) != len(perms) {
				t.Fatalf("%s: %d clusters read back, want %d", mix.name, len(got), len(perms))
			}
			for id, want := range perms {
				a, b := append([]string(nil), got[id]...), append([]string(nil), want...)
				sort.Strings(a)
				sort.Strings(b)
				if strings.Join(a, ",") != strings.Join(b, ",") {
					t.Fatalf("%s: %s read back %v, want %v", mix.name, id, a, b)
				}
			}
		}
		t.Logf("%-30s signs in %d clusters (needs %d)", mix.name, fit, mix.fits)
		if fit < mix.fits {
			t.Errorf("%s: %d clusters sign in, want at least %d", mix.name, fit, mix.fits)
		}
	}
}

// TestMeasureClustersOverTheLimit prints how many clusters a person can hold before the sign-in is refused.
func TestMeasureClustersOverTheLimit(t *testing.T) {
	m := chartSizedManager(t)
	cases := []struct {
		name string
		role func(i int) (string, []string)
	}{
		{"all Read", func(i int) (string, []string) { return "Read", seededRead() }},
		{"all Write", func(i int) (string, []string) { return "Write", seededWrite() }},
		{"all Admin", func(i int) (string, []string) { return "Admin", []string{"*"} }},
		{"Write and Read alternating", func(i int) (string, []string) {
			if i%2 == 0 {
				return "Write", seededWrite()
			}
			return "Read", seededRead()
		}},
	}
	for _, c := range cases {
		first := 0
		for n := 1; n <= 40; n++ {
			ids := clusterIDs(n)
			perms, roles := auth.PermissionMatrix{}, map[string]string{}
			for i, id := range ids {
				roles[id], perms[id] = c.role(i)
			}
			size, _ := signedSize(t, m, perms, roles)
			if n == 1 || n == 2 || n == 10 {
				t.Logf("%-28s %2d clusters: %d bytes", c.name, n, size)
			}
			if size > MaxTokenBytes && first == 0 {
				first = n
			}
		}
		t.Logf("%-28s first cluster count over %d: %s", c.name, MaxTokenBytes, fmt.Sprint(first))
	}
}
