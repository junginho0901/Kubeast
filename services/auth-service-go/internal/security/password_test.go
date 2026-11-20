package security

import (
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestValidatePassword(t *testing.T) {
	cases := []struct {
		name, pw, email string
		ok              bool
	}{
		{"ok long passphrase", "correct horse battery staple", "u@example.com", true},
		{"ok exactly min", "tulipmossfen", "u@example.com", true},
		{"too short", "abc", "u@example.com", false},
		{"too long", strings.Repeat("x", PasswordMaxLength+1), "u@example.com", false},
		{"common value", "Password1", "u@example.com", false},
		{"common fragment inside", "MyPassword1234!", "u@example.com", false},
		{"keyboard walk inside", "qwerty-and-more-words", "u@example.com", false},
		{"equals email", "u@example.com", "u@example.com", false},
		{"equals local part (long)", "operations-team", "operations-team@example.com", false},
		{"no composition rules", "alllowercaseletters", "u@example.com", true},
	}
	for _, c := range cases {
		err := ValidatePassword(c.pw, c.email, 12)
		if c.ok && err != nil {
			t.Fatalf("%s: unexpected error %v", c.name, err)
		}
		if !c.ok && err == nil {
			t.Fatalf("%s: expected rejection", c.name)
		}
	}
}

// Each refusal names its rule and values beside the English sentence it always had.
func TestValidatePasswordNamesTheRuleItRefusedBy(t *testing.T) {
	for _, c := range []struct {
		pw, email, code, text string
		values                map[string]any
	}{
		{"abc", "u@example.com", PasswordTooShort, "password must be at least 12 characters", map[string]any{"min_length": 12}},
		{strings.Repeat("x", PasswordMaxLength+1), "u@example.com", PasswordTooLong, "password must be at most 128 characters", map[string]any{"max_length": PasswordMaxLength}},
		{"Administrator", "u@example.com", PasswordTooCommon, "password is too common", nil},
		{"MyPassword1234!", "u@example.com", PasswordCommonWord, `password must not contain "password"`, map[string]any{"word": "password"}},
		{"operations-team", "operations-team@example.com", PasswordIsAccountName, "password must not be the account name", nil},
	} {
		err := ValidatePassword(c.pw, c.email, 12)
		var refusal *PasswordRefusal
		if !errors.As(err, &refusal) {
			t.Fatalf("%s: %v is not a *PasswordRefusal", c.code, err)
		}
		if refusal.Code != c.code || err.Error() != c.text || !reflect.DeepEqual(refusal.Values, c.values) {
			t.Errorf("got %q %q %v, want %q %q %v", refusal.Code, err.Error(), refusal.Values, c.code, c.text, c.values)
		}
	}
}

func TestValidatePassword_MinimumFloor(t *testing.T) {
	// A misconfigured minimum below 8 is raised to 8.
	if err := ValidatePassword("1234567", "", 2); err == nil {
		t.Fatal("7 characters must be rejected even when the configured minimum is 2")
	}
	if err := ValidatePassword("tulipmoss", "", 2); err != nil {
		t.Fatalf("9 characters should pass with the floor of 8: %v", err)
	}
}

// The length is counted in Unicode code points, not bytes.
func TestLengthCountsCodePointsNotBytes(t *testing.T) {
	const whale, family = "\U0001F433", "\U0001F468‍\U0001F469‍\U0001F467"
	for _, c := range []struct {
		name, pw string
		ok       bool
	}{
		{"four Hangul syllables are 4 (12 bytes)", "가나다라", false},
		{"twelve Hangul syllables", strings.Repeat("가", 12), true},
		{"twelve ASCII letters", "tulipmossfen", true},
		{"eleven ASCII and an emoji are 12", "tulipmossfe" + whale, true},
		{"eight emoji are 8 (32 bytes)", strings.Repeat(whale, 8), false},
		{"a family emoji is five code points", "tulipmo" + family, true},
		{"six letters with a separate accent mark are 12", strings.Repeat("é", 6), true},
		{"the same six letters composed are 6", strings.Repeat("é", 6), false},
		{"128 Hangul syllables (384 bytes)", strings.Repeat("가", 128), true},
		{"129 Hangul syllables", strings.Repeat("가", 129), false},
	} {
		err := ValidatePassword(c.pw, "u@example.com", 12)
		if c.ok && err != nil {
			t.Errorf("%s: %v, want it taken", c.name, err)
		}
		if !c.ok && (err == nil || !strings.Contains(err.Error(), "characters")) {
			t.Errorf("%s: %v, want a length refusal", c.name, err)
		}
	}
}

func TestACommonPasswordIsRefusedInAnyCase(t *testing.T) {
	for _, c := range []struct {
		pw        string
		minLength int
	}{
		{"q1w2e3r4t5y6", 12},
		{"Q1W2E3R4T5Y6", 12},
		{"1qaz2wsx3edc", 12},
		{"1QAZ2wsx3EDC", 12},
		{"1q2w3e4r5t", 8},
		{"1Q2W3E4R5T", 8},
	} {
		err := ValidatePassword(c.pw, "u@example.com", c.minLength)
		if err == nil || err.Error() != "password is too common" {
			t.Errorf("%q: %v, want it refused as too common", c.pw, err)
		}
	}
	for _, pw := range []string{"tulip-moss-lamp-9", "Another-long-phrase-77", "kube-state-metrics-lamp", "aid-service-desk"} {
		if err := ValidatePassword(pw, "u@example.com", 12); err != nil {
			t.Errorf("%q: %v, want it taken", pw, err)
		}
	}
}

func TestAProductWordIsRefusedInItsLookAlikes(t *testing.T) {
	for _, c := range []struct{ pw, word string }{
		{"my-kubeast-console", "kubeast"},
		{"MyKUBEASTconsole", "kubeast"},
		{"Kube-Ast-console-2026", "kubeast"},
		{"kub3ast-console-2026", "kubeast"},
		{"Kube4st$ecret-lamp", "kubeast"},
		{"Kubeast-console", "kubeast"},
		{"our auth-service lamp", "auth-service"},
		{"AuthService-lamp-1", "auth-service"},
		{"ai_service-lamp-12", "ai-service"},
		{"K8S-Service-lamp-1", "k8s-service"},
		{"session.service.lamp", "session-service"},
		{"t00l-$erver-lamp-1", "tool-server"},
	} {
		err := ValidatePassword(c.pw, "u@example.com", 12)
		if want := fmt.Sprintf("password must not contain %q", c.word); err == nil || err.Error() != want {
			t.Errorf("%q: %v, want %s", c.pw, err, want)
		}
	}
}

// A word that ends in "ai" before "service" is not this product's word; "ai-service" alone is, however it is written.
func TestAnOrdinaryWordBeforeServiceIsTaken(t *testing.T) {
	for _, pw := range []string{"thai-service-9", "Thai services are great", "my bonsai_service 3", "dub4i-service-lamp", "Samurai.Service.12"} {
		if err := ValidatePassword(pw, "u@example.com", 12); err != nil {
			t.Errorf("%q: %v, want it taken", pw, err)
		}
	}
	for _, pw := range []string{"ai-service-lamp", "my ai service 12", "thai or ai-service", "Our-A1-5ervice-9", "@i.service.lamp", "9ai-service-lamp", "한글ai-service"} {
		err := ValidatePassword(pw, "u@example.com", 12)
		if want := `password must not contain "ai-service"`; err == nil || err.Error() != want {
			t.Errorf("%q: %v, want %s", pw, err, want)
		}
	}
}

// What the rule refused before keeps its words: the list and the look-alikes only add refusals.
func TestEarlierRefusalsKeepTheirWords(t *testing.T) {
	for _, c := range []struct{ pw, email, want string }{
		{"abc", "", "password must be at least 12 characters"},
		{"administrator", "", "password is too common"},
		{"MyPassword1234!", "", `password must not contain "password"`},
		{"kubeast-is-fine-9", "", `password must not contain "kubeast"`},
		{"qwerty-kubeast-9", "", `password must not contain "qwerty"`},
		{"operations-team", "operations-team@example.com", "password must not be the account name"},
	} {
		if err := ValidatePassword(c.pw, c.email, 12); err == nil || err.Error() != c.want {
			t.Errorf("%q: %v, want %s", c.pw, err, c.want)
		}
	}
}

// ASVS 5.0 V6.2.4 asks for at least the 3,000 most common passwords that meet the length rule: the default 12 and
// the floor of 8 each have that many.
func TestTheCommonPasswordListIsLowerCaseSortedAndLongEnough(t *testing.T) {
	lines := commonPasswordLines()
	short, long := 0, 0
	for i, p := range lines {
		if p != strings.ToLower(p) || strings.TrimSpace(p) != p || len(p) < 8 || len(p) > PasswordMaxLength {
			t.Fatalf("line %d is not a lower-case entry of 8 to %d characters", i+1, PasswordMaxLength)
		}
		for _, r := range p {
			if r < 0x20 || r > 0x7e {
				t.Fatalf("line %d holds a character outside printable ASCII", i+1)
			}
		}
		if i > 0 && lines[i-1] >= p {
			t.Fatalf("line %d is out of order or repeated, which the binary search cannot read", i+1)
		}
		if len(p) >= 12 {
			long++
		} else {
			short++
		}
	}
	if long < 3000 || short < 3000 {
		t.Errorf("%d entries of 12 or more and %d of 8 to 11, want at least 3000 each", long, short)
	}
}
