package security

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"

	"golang.org/x/crypto/pbkdf2"
)

const (
	pbkdf2Alg = "pbkdf2_sha256"
	saltBytes = 16
	dkLen     = 32 // SHA256 output length
)

// HashPassword creates a PBKDF2-SHA256 hash compatible with the Python implementation.
// Format: pbkdf2_sha256$iterations$salt_b64$dk_b64
func HashPassword(password string, iterations int) (string, error) {
	salt := make([]byte, saltBytes)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("generate salt: %w", err)
	}

	dk := pbkdf2.Key([]byte(password), salt, iterations, dkLen, sha256.New)

	saltB64 := base64.RawURLEncoding.EncodeToString(salt)
	dkB64 := base64.RawURLEncoding.EncodeToString(dk)

	return fmt.Sprintf("%s$%d$%s$%s", pbkdf2Alg, iterations, saltB64, dkB64), nil
}

// GenerateRandomPassword returns a cryptographically random alphanumeric
// string of the requested length using crypto/rand. Used for admin
// reset-password and bootstrap fallbacks where the plaintext is shown
// to a human exactly once.
// PasswordMaxLength bounds hashing cost; NIST SP 800-63B asks for at least 64.
const PasswordMaxLength = 128

// commonPasswords is a short blocklist of values no policy should accept, and
// commonFragments are base words that make any password containing them weak
// ("password1234", "Qwerty!2026"). Not a substitute for a breached-password
// check, which needs an external source.
var commonPasswords = map[string]struct{}{
	"123456789": {}, "1234567890": {}, "admin123": {}, "administrator": {}, "welcome1": {}, "kubernetes": {},
}

var commonFragments = []string{"password", "passw0rd", "qwerty", "12345678", "letmein", "iloveyou", "changeme"}

// commonPasswordList is the 10,000 most common passwords of 8 to 11 characters and the 10,000 most common of 12 or
// more from a public list, lower case, sorted, one a line. wordlists/README.md says where it comes from and how it
// is made again.
//
//go:embed wordlists/common-passwords.txt
var commonPasswordList string

var commonPasswordLines = sync.OnceValue(func() []string {
	return strings.Split(strings.TrimSuffix(commonPasswordList, "\n"), "\n")
})

func isCommonPassword(lower string) bool {
	_, found := slices.BinarySearch(commonPasswordLines(), lower)
	return found
}

// productWords are this product's names, refused anywhere in a password in any case, with separators and with the
// usual stand-ins ("Kube-4st"). docs/security-audit.md lists them; a change here changes that list.
var productWords = []string{"kubeast", "auth-service", "ai-service", "k8s-service", "session-service", "tool-server"}

// wordEnds are the product words that ordinary words end in ("Thai service"): refused where no letter comes right before.
var wordEnds = map[string]bool{"ai-service": true}

var productWordForms = func() []string {
	forms := make([]string, len(productWords))
	for i, w := range productWords {
		forms[i], _ = lookAlike(w)
	}
	return forms
}()

// lookAlike lower-cases s, reads 0 1 ! 3 4 @ 5 $ 7 as the letters they stand in for and keeps only a-z and 0-9. inWord
// says of each character kept whether a letter of s, a-z as written, comes right before it.
func lookAlike(s string) (plain string, inWord []bool) {
	var b strings.Builder
	letter := false
	for _, r := range strings.ToLower(s) {
		before := letter
		letter = r >= 'a' && r <= 'z'
		switch r {
		case '0':
			r = 'o'
		case '1', '!':
			r = 'i'
		case '3':
			r = 'e'
		case '4', '@':
			r = 'a'
		case '5', '$':
			r = 's'
		case '7':
			r = 't'
		}
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			inWord = append(inWord, before)
		}
	}
	return b.String(), inWord
}

// productWordIn returns the product word the lower-cased password holds, or "".
func productWordIn(lower string) string {
	plain, inWord := lookAlike(lower)
	for i, w := range productWords {
		for from := 0; ; from++ {
			at := strings.Index(plain[from:], productWordForms[i])
			if at < 0 {
				break
			}
			from += at
			if !wordEnds[w] || !inWord[from] {
				return w
			}
		}
	}
	return ""
}

// The rules ValidatePassword refuses a password by, as the code beside an answer's English detail.
const (
	PasswordTooShort      = "password_too_short"
	PasswordTooLong       = "password_too_long"
	PasswordTooCommon     = "password_too_common"
	PasswordCommonWord    = "password_common_word"
	PasswordIsAccountName = "password_is_account_name"
)

// PasswordRefusal is why ValidatePassword refused a password: Error is the English sentence, Code and Values the same
// sentence for the screen's catalog, which words it in the reader's language.
type PasswordRefusal struct {
	Code   string
	Values map[string]any
	text   string
}

func (e *PasswordRefusal) Error() string { return e.text }

// ValidatePassword applies the NIST SP 800-63B style policy: a length window,
// not the account identifier, not a well-known value, not a product word and
// not on the common-password list. No composition rules.
// A refusal is a *PasswordRefusal.
func ValidatePassword(password, email string, minLength int) error {
	if minLength < 8 {
		minLength = 8
	}
	// Characters are Unicode code points, as NIST SP 800-63B-4 counts them: a Hangul syllable is one, an emoji or
	// a letter with a separate accent mark may be more than one.
	length := utf8.RuneCountInString(password)
	if length < minLength {
		return &PasswordRefusal{Code: PasswordTooShort, Values: map[string]any{"min_length": minLength},
			text: fmt.Sprintf("password must be at least %d characters", minLength)}
	}
	if length > PasswordMaxLength {
		return &PasswordRefusal{Code: PasswordTooLong, Values: map[string]any{"max_length": PasswordMaxLength},
			text: fmt.Sprintf("password must be at most %d characters", PasswordMaxLength)}
	}
	lower := strings.ToLower(password)
	if _, common := commonPasswords[lower]; common {
		return &PasswordRefusal{Code: PasswordTooCommon, text: "password is too common"}
	}
	for _, frag := range commonFragments {
		if strings.Contains(lower, frag) {
			return &PasswordRefusal{Code: PasswordCommonWord, Values: map[string]any{"word": frag},
				text: fmt.Sprintf("password must not contain %q", frag)}
		}
	}
	if word := productWordIn(lower); word != "" {
		return &PasswordRefusal{Code: PasswordCommonWord, Values: map[string]any{"word": word},
			text: fmt.Sprintf("password must not contain %q", word)}
	}
	if e := strings.ToLower(strings.TrimSpace(email)); e != "" {
		local := e
		if at := strings.Index(e, "@"); at > 0 {
			local = e[:at]
		}
		if lower == e || lower == local {
			return &PasswordRefusal{Code: PasswordIsAccountName, text: "password must not be the account name"}
		}
	}
	if isCommonPassword(lower) {
		return &PasswordRefusal{Code: PasswordTooCommon, text: "password is too common"}
	}
	return nil
}

func GenerateRandomPassword(length int) (string, error) {
	if length <= 0 {
		length = 16
	}
	const charset = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
	buf := make([]byte, length)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("read random: %w", err)
	}
	out := make([]byte, length)
	for i, b := range buf {
		out[i] = charset[int(b)%len(charset)]
	}
	return string(out), nil
}

// NeedsRehash reports whether a stored hash was made with a different
// iteration count than the one configured now, so a successful login can
// re-hash the password transparently (OWASP Password Storage: upgrade legacy
// hashes when the user authenticates). Malformed values report true so they
// get replaced too.
func NeedsRehash(stored string, iterations int) bool {
	parts := strings.SplitN(stored, "$", 4)
	if len(parts) != 4 || parts[0] != pbkdf2Alg {
		return true
	}
	n, err := strconv.Atoi(parts[1])
	return err != nil || n != iterations
}

// VerifyPassword checks a password against a stored PBKDF2-SHA256 hash.
// Timing-safe comparison to prevent timing attacks.
func VerifyPassword(password, stored string) bool {
	if password == "" || stored == "" {
		return false
	}

	parts := strings.SplitN(stored, "$", 4)
	if len(parts) != 4 || parts[0] != pbkdf2Alg {
		return false
	}

	iterations, err := strconv.Atoi(parts[1])
	if err != nil || iterations <= 0 {
		return false
	}

	salt, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return false
	}

	expected, err := base64.RawURLEncoding.DecodeString(parts[3])
	if err != nil {
		return false
	}

	actual := pbkdf2.Key([]byte(password), salt, iterations, len(expected), sha256.New)
	return hmac.Equal(actual, expected)
}
