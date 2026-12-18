package handler

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The token-version answer carries a person's grants for a token marked auth.GrantsByLookupClaim — a sign-in token or the
// token of an API key or an OAuth grant — and for no other token: every service reads them there, so this decides what
// such a token may do.

type grantsCall struct {
	calls int
	akid  string
}

func (g *grantsCall) of(_ context.Context, userID, akid string) (auth.TokenGrants, error) {
	g.calls++
	g.akid = akid
	return auth.TokenGrants{
		Perms:      auth.PermissionMatrix{"c1": {"resource.*.read"}},
		Roles:      map[string]string{"c1": "Read"},
		Namespaces: map[string][]string{"c1": {"web"}},
	}, nil
}

func TestVersionAnswer_OnlyAMarkedTokenGetsGrants(t *testing.T) {
	for _, c := range []struct {
		name     string
		claims   map[string]any
		want     bool
		wantAkid string
	}{
		{"a marked sign-in token", map[string]any{"gl": float64(1)}, true, ""},
		{"a sign-in token that holds its grants", map[string]any{"tv": float64(3)}, false, ""},
		{"a marked token of an API key", map[string]any{"gl": float64(1), "akid": "key-1"}, true, "key-1"},
		{"a marked token of an OAuth grant", map[string]any{"gl": float64(1), "akid": "oauth:g1"}, true, "oauth:g1"},
		{"a token of a key that holds its grants", map[string]any{"akid": "key-1"}, false, ""},
		{"a marked system token", map[string]any{"gl": float64(1), "sys": "investigator"}, false, ""},
	} {
		g := &grantsCall{}
		answer, err := versionAnswer(context.Background(), c.claims, "u1", 3, nil, g.of)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		_, has := answer["grants"]
		if has != c.want || (g.calls == 1) != c.want || g.akid != c.wantAkid {
			t.Errorf("%s: grants in the answer %v, read %d times for %q, want %v for %q", c.name, has, g.calls, g.akid, c.want, c.wantAkid)
		}
		if answer["tv"] != 3 {
			t.Errorf("%s: tv %v", c.name, answer["tv"])
		}
	}
}

func TestVersionAnswer_TheGrantsAreWrittenAsTheServicesRead(t *testing.T) {
	g := &grantsCall{}
	answer, err := versionAnswer(context.Background(), map[string]any{"gl": float64(1)}, "u1", 3, []int64{}, g.of)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(answer)
	if err != nil {
		t.Fatal(err)
	}
	var back struct {
		Grants *auth.TokenGrants `json:"grants"`
	}
	if err := json.Unmarshal(raw, &back); err != nil || back.Grants == nil {
		t.Fatalf("%v %s", err, raw)
	}
	if !back.Grants.Perms.HasForCluster("resource.pod.read", "c1") || back.Grants.Roles["c1"] != "Read" || back.Grants.Namespaces["c1"][0] != "web" {
		t.Fatalf("%s", raw)
	}
}

// What an API key's token, an OAuth grant's and the token-version answer for either hold is made in one place
// (keyTokenGrants), the ceiling cut included: a second path to a key's grants is a second place to get the cut wrong.
// This holds the callers to it, and each of the sign-in token's callers to userGrants.
func TestKeyAndOAuthTokensTakeTheirGrantsFromOneFunction(t *testing.T) {
	for _, file := range []string{"api_keys.go", "oauth.go", "token_grants.go"} {
		src, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		text := string(src)
		if !strings.Contains(text, "h.keyTokenGrants(") {
			t.Errorf("%s does not take its token's grants from keyTokenGrants", file)
		}
		if file != "token_grants.go" {
			for _, own := range []string{"narrowForAPIKey(", "cutGrantsToKey(", "ListUserClusterNamespaces(", "buildPermissionMatrix("} {
				if strings.Contains(text, own) {
					t.Errorf("%s builds grants itself (%s)", file, own)
				}
			}
		}
	}
}

// Sign-in, refresh, OIDC, a token after a password change and /auth/me read a person's grants through userGrants, as the
// token-version answer does: not four reads of their own, which a change of one would leave apart from the other.
func TestSignInPathsReadTheirGrantsFromOneFunction(t *testing.T) {
	for _, file := range []string{"auth_user.go", "oidc.go"} {
		src, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		text := string(src)
		if !strings.Contains(text, "h.userGrants(") {
			t.Errorf("%s does not read grants through userGrants", file)
		}
		for _, own := range []string{"buildPermissionMatrix(", "ListUserClusterNamespaces("} {
			if strings.Contains(text, own) {
				t.Errorf("%s reads grants itself (%s)", file, own)
			}
		}
	}
}

// The part of an API key's or an OAuth grant's grants that needs no database: the person's grants cut to the key's
// clusters and ceiling. The same cut makes the exchanged token and the token-version answer for it, so a fixture of
// what it gives holds both.
func TestCutGrantsToKey_FixtureCases(t *testing.T) {
	raw, err := os.ReadFile("../../../ai-service/tests/fixtures/key_grants_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Cases []struct {
			Name         string `json:"name"`
			Grants       auth.TokenGrants
			ClusterIDs   []string            `json:"cluster_ids"`
			Ceiling      string              `json:"ceiling"`
			CeilingPerms []string            `json:"ceiling_perms"`
			Want         auth.TokenGrants    `json:"want"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Cases) == 0 {
		t.Fatal("no cases")
	}
	for _, c := range f.Cases {
		perms, roles, ns := cutGrantsToKey(c.Grants, c.ClusterIDs, c.Ceiling, c.CeilingPerms)
		got, _ := json.Marshal(auth.TokenGrants{Perms: perms, Roles: roles, Namespaces: ns})
		want, _ := json.Marshal(c.Want)
		if string(got) != string(want) {
			t.Errorf("%s:\n got %s\nwant %s", c.Name, got, want)
		}
	}
}

// A grants read that fails is no answer: the lookup is refused (503) and no token is granted anything from it; a user
// that is gone is gone.
func TestVersionAnswer_AFailedGrantsReadIsAnErrorNotAnEmptyGrant(t *testing.T) {
	failing := func(context.Context, string, string) (auth.TokenGrants, error) { return auth.TokenGrants{}, errors.New("database") }
	if answer, err := versionAnswer(context.Background(), map[string]any{"gl": float64(1)}, "u1", 3, nil, failing); err == nil || answer != nil {
		t.Fatalf("answer %v error %v", answer, err)
	}
	gone := func(context.Context, string, string) (auth.TokenGrants, error) { return auth.TokenGrants{}, errGrantsUserGone }
	if _, err := versionAnswer(context.Background(), map[string]any{"gl": float64(1)}, "u1", 3, nil, gone); !errors.Is(err, errGrantsUserGone) {
		t.Fatalf("gone: %v", err)
	}
}
