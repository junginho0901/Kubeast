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

// The token-version answer carries a person's grants for a sign-in token marked auth.GrantsByLookupClaim and for no
// other token: every service reads them there, so this decides what such a token may do.

type grantsCall struct{ calls int }

func (g *grantsCall) of(_ context.Context, userID string) (auth.TokenGrants, error) {
	g.calls++
	return auth.TokenGrants{
		Perms:      auth.PermissionMatrix{"c1": {"resource.*.read"}},
		Roles:      map[string]string{"c1": "Read"},
		Namespaces: map[string][]string{"c1": {"web"}},
	}, nil
}

func TestVersionAnswer_OnlyAMarkedSignInTokenGetsGrants(t *testing.T) {
	for _, c := range []struct {
		name   string
		claims map[string]any
		want   bool
	}{
		{"a marked sign-in token", map[string]any{"gl": float64(1)}, true},
		{"a sign-in token that holds its grants", map[string]any{"tv": float64(3)}, false},
		{"a marked token of an API key", map[string]any{"gl": float64(1), "akid": "key-1"}, false},
		{"a marked token of an OAuth grant", map[string]any{"gl": float64(1), "akid": "oauth:g1"}, false},
		{"a marked system token", map[string]any{"gl": float64(1), "sys": "investigator"}, false},
	} {
		g := &grantsCall{}
		answer, err := versionAnswer(context.Background(), c.claims, "u1", 3, nil, g.of)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		_, has := answer["grants"]
		if has != c.want || (g.calls == 1) != c.want {
			t.Errorf("%s: grants in the answer %v, read %d times, want %v", c.name, has, g.calls, c.want)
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

// What an API key's token and an OAuth grant's token hold is made in one place (keyTokenGrants), the ceiling cut
// included: a second path to a key's grants is a second place to get the cut wrong. This holds the two callers to it.
func TestKeyAndOAuthTokensTakeTheirGrantsFromOneFunction(t *testing.T) {
	for _, file := range []string{"api_keys.go", "oauth.go"} {
		src, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		text := string(src)
		if !strings.Contains(text, "h.keyTokenGrants(") {
			t.Errorf("%s does not take its token's grants from keyTokenGrants", file)
		}
		for _, own := range []string{"narrowForAPIKey(", "ListUserClusterNamespaces(", "buildPermissionMatrix("} {
			if strings.Contains(text, own) {
				t.Errorf("%s builds grants itself (%s)", file, own)
			}
		}
	}
}

// A grants read that fails is no answer: the lookup is refused (503) and no token is granted anything from it; a user
// that is gone is gone.
func TestVersionAnswer_AFailedGrantsReadIsAnErrorNotAnEmptyGrant(t *testing.T) {
	failing := func(context.Context, string) (auth.TokenGrants, error) { return auth.TokenGrants{}, errors.New("database") }
	if answer, err := versionAnswer(context.Background(), map[string]any{"gl": float64(1)}, "u1", 3, nil, failing); err == nil || answer != nil {
		t.Fatalf("answer %v error %v", answer, err)
	}
	gone := func(context.Context, string) (auth.TokenGrants, error) { return auth.TokenGrants{}, errGrantsUserGone }
	if _, err := versionAnswer(context.Background(), map[string]any{"gl": float64(1)}, "u1", 3, nil, gone); !errors.Is(err, errGrantsUserGone) {
		t.Fatalf("gone: %v", err)
	}
}
