// Package githubapp is the identity of a GitHub App: it signs the app's JWT
// and gets and keeps installation access tokens. Each service that calls
// GitHub as the app makes its own REST and GraphQL calls.
package githubapp

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// APIVersion is the REST API version sent with every REST call, the one
// GitHub's installation token documentation uses (checked 2026-11-01).
const APIVersion = "2026-03-10"

// DefaultBaseURL is github.com's API. GitHub Enterprise Server's is
// https://<host>/api/v3.
const DefaultBaseURL = "https://api.github.com"

// DefaultUserAgent is sent when App.Agent is empty; GitHub refuses REST calls
// without a User-Agent.
const DefaultUserAgent = "kubeast-ci-controller"

// RefreshBefore is how long before its expiry an installation token is
// replaced. A token is valid for an hour, and a build pod clones a few
// minutes after the controller hands it the token (queue, image pull), so
// the margin is larger than client libraries' usual minute.
const RefreshBefore = 10 * time.Minute

// App is a GitHub App's identity. It is safe for concurrent use.
type App struct {
	// ID is the app ID or client ID, the JWT's issuer.
	ID  string
	Key *rsa.PrivateKey
	// BaseURL is the REST API root. Empty: DefaultBaseURL.
	BaseURL string
	// Permissions, when set, narrow the tokens of InstallationToken to these
	// (for example contents: read, checks: write, metadata: read).
	Permissions map[string]string
	HTTP        *http.Client
	Now         func() time.Time
	// Agent is the User-Agent of every call. Empty: DefaultUserAgent.
	Agent string

	mu     sync.Mutex
	tokens map[int64]Token

	// repoMu is apart from mu, which InstallationToken holds while GitHub answers.
	repoMu     sync.Mutex
	repoTokens map[repoKey]Token
}

// Token is an installation access token. Printing, logging and JSON leave its
// value out.
type Token struct {
	Value     string `json:"-"`
	ExpiresAt time.Time
}

// LogValue keeps the value out of a structured log.
func (t Token) LogValue() slog.Value { return slog.StringValue(t.String()) }

func (t Token) String() string {
	return fmt.Sprintf("installation token (expires %s)", t.ExpiresAt.UTC().Format(time.RFC3339))
}

// MinKeyBits is the smallest app key the app signs with: 2048 bits,
// NIST SP 800-57 Part 1's minimum for RSA through 2030.
const MinKeyBits = 2048

// ErrKeyTooSmall is the error of ParsePrivateKey, which the controller's
// start reads the key with, and of JWT for an RSA key under MinKeyBits.
var ErrKeyTooSmall = errors.New("github: private key too small")

func checkKeySize(k *rsa.PrivateKey) error {
	if bits := k.N.BitLen(); bits < MinKeyBits {
		return fmt.Errorf("%w: a %d-bit RSA key; the controller signs only with app keys of %d bits or more. "+
			"Generate a new private key for the app on GitHub and put it in place of this one", ErrKeyTooSmall, bits, MinKeyBits)
	}
	return nil
}

// ParsePrivateKey reads the app's private key as GitHub hands it out
// (PEM, PKCS #1) or as PKCS #8, and refuses one under MinKeyBits.
func ParsePrivateKey(data []byte) (*rsa.PrivateKey, error) {
	k, err := parsePrivateKey(data)
	if err != nil {
		return nil, err
	}
	if err := checkKeySize(k); err != nil {
		return nil, err
	}
	return k, nil
}

func parsePrivateKey(data []byte) (*rsa.PrivateKey, error) {
	block, _ := pem.Decode(data)
	if block == nil {
		return nil, errors.New("github: private key: no PEM block")
	}
	switch block.Type {
	case "RSA PRIVATE KEY":
		return x509.ParsePKCS1PrivateKey(block.Bytes)
	case "PRIVATE KEY":
		k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
		if err != nil {
			return nil, err
		}
		rk, ok := k.(*rsa.PrivateKey)
		if !ok {
			return nil, errors.New("github: private key: not an RSA key")
		}
		return rk, nil
	default:
		return nil, fmt.Errorf("github: private key: PEM block %q", block.Type)
	}
}

// Clock is the app's time: Now when set.
func (a *App) Clock() time.Time {
	if a.Now != nil {
		return a.Now()
	}
	return time.Now()
}

// APIBase is the REST API root, without a trailing slash.
func (a *App) APIBase() string {
	if a.BaseURL == "" {
		return DefaultBaseURL
	}
	return strings.TrimRight(a.BaseURL, "/")
}

// HTTPClient is the client every call goes through.
func (a *App) HTTPClient() *http.Client {
	if a.HTTP != nil {
		return a.HTTP
	}
	return &http.Client{Timeout: 30 * time.Second}
}

// UserAgent is the User-Agent of every call.
func (a *App) UserAgent() string {
	if a.Agent != "" {
		return a.Agent
	}
	return DefaultUserAgent
}

// JWT signs the app's JSON Web Token: RS256, issued 60 seconds in the past
// against clock drift and expiring 5 minutes from now (GitHub allows at
// most 10), as "Generating a JSON Web Token (JWT) for a GitHub App" says.
func (a *App) JWT() (string, error) {
	if a.ID == "" || a.Key == nil {
		return "", errors.New("github: app ID and private key are required")
	}
	if err := checkKeySize(a.Key); err != nil {
		return "", err
	}
	now := a.Clock().Unix()
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256","typ":"JWT"}`))
	claims, err := json.Marshal(map[string]any{"iat": now - 60, "exp": now + 5*60, "iss": a.ID})
	if err != nil {
		return "", err
	}
	signing := header + "." + base64.RawURLEncoding.EncodeToString(claims)
	sum := sha256.Sum256([]byte(signing))
	sig, err := rsa.SignPKCS1v15(rand.Reader, a.Key, crypto.SHA256, sum[:])
	if err != nil {
		return "", fmt.Errorf("github: signing the app JWT: %w", err)
	}
	return signing + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}

// InstallationToken returns a token for the installation, from the cache
// while more than RefreshBefore of it is left.
func (a *App) InstallationToken(ctx context.Context, installation int64) (Token, error) {
	if installation <= 0 {
		return Token{}, errors.New("github: no installation ID")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if t, ok := a.tokens[installation]; ok && a.Clock().Before(t.ExpiresAt.Add(-RefreshBefore)) {
		return t, nil
	}
	var body map[string]any
	if len(a.Permissions) > 0 {
		body = map[string]any{"permissions": a.Permissions}
	}
	t, err := a.scopedToken(ctx, installation, body)
	if err != nil {
		return Token{}, err
	}
	if a.tokens == nil {
		a.tokens = map[int64]Token{}
	}
	a.tokens[installation] = t
	return t, nil
}

// Forget drops the installation's cached token, after GitHub refused it.
func (a *App) Forget(installation int64) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.tokens, installation)
}

// scopedToken asks GitHub for a new installation token, which is not cached;
// fields, when set, narrow it (permissions, repositories).
func (a *App) scopedToken(ctx context.Context, installation int64, fields map[string]any) (Token, error) {
	t, _, err := a.requestToken(ctx, installation, fields)
	return t, err
}

// requestToken also returns the answer's repositories field.
func (a *App) requestToken(ctx context.Context, installation int64, fields map[string]any) (Token, json.RawMessage, error) {
	jwt, err := a.JWT()
	if err != nil {
		return Token{}, nil, err
	}
	var body io.Reader
	if len(fields) > 0 {
		b, err := json.Marshal(fields)
		if err != nil {
			return Token{}, nil, err
		}
		body = bytes.NewReader(b)
	}
	url := a.APIBase() + "/app/installations/" + strconv.FormatInt(installation, 10) + "/access_tokens"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, body)
	if err != nil {
		return Token{}, nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("Authorization", "Bearer "+jwt)
	req.Header.Set("X-GitHub-Api-Version", APIVersion)
	req.Header.Set("User-Agent", a.UserAgent())
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := a.HTTPClient().Do(req)
	if err != nil {
		return Token{}, nil, fmt.Errorf("github: installation %d token: %w", installation, err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return Token{}, nil, fmt.Errorf("github: installation %d token: %w", installation, err)
	}
	if resp.StatusCode != http.StatusCreated {
		return Token{}, nil, NewAPIError(resp, data, fmt.Sprintf("installation %d token", installation))
	}
	var out struct {
		Token        string          `json:"token"`
		ExpiresAt    time.Time       `json:"expires_at"`
		Repositories json.RawMessage `json:"repositories"`
	}
	if err := json.Unmarshal(data, &out); err != nil || out.Token == "" || out.ExpiresAt.IsZero() {
		return Token{}, nil, fmt.Errorf("github: installation %d token: an answer without a token or expiry", installation)
	}
	return Token{Value: out.Token, ExpiresAt: out.ExpiresAt}, out.Repositories, nil
}

// APIError is a refusal from GitHub. Message is GitHub's own message field,
// never the request or anything secret.
type APIError struct {
	Op         string
	Status     int
	Message    string
	RetryAfter time.Duration
}

func (e *APIError) Error() string {
	s := fmt.Sprintf("github: %s: %d", e.Op, e.Status)
	if e.Message != "" {
		s += " " + e.Message
	}
	if e.RetryAfter > 0 {
		s += fmt.Sprintf(" (retry after %s)", e.RetryAfter)
	}
	return s
}

// RateLimited reports whether GitHub asked to wait (primary or secondary
// rate limit).
func (e *APIError) RateLimited() bool {
	return e.Status == http.StatusTooManyRequests || (e.Status == http.StatusForbidden && e.RetryAfter > 0)
}

// NewAPIError reads GitHub's refusal of the call op from its response.
func NewAPIError(resp *http.Response, body []byte, op string) *APIError {
	e := &APIError{Op: op, Status: resp.StatusCode}
	var msg struct {
		Message string `json:"message"`
	}
	if json.Unmarshal(body, &msg) == nil && len(msg.Message) < 300 {
		e.Message = msg.Message
	}
	if s := resp.Header.Get("Retry-After"); s != "" {
		if n, err := strconv.Atoi(s); err == nil {
			e.RetryAfter = time.Duration(n) * time.Second
		}
	} else if resp.Header.Get("X-Ratelimit-Remaining") == "0" {
		if n, err := strconv.ParseInt(resp.Header.Get("X-Ratelimit-Reset"), 10, 64); err == nil {
			if d := time.Until(time.Unix(n, 0)); d > 0 {
				e.RetryAfter = d
			}
		}
	}
	return e
}
