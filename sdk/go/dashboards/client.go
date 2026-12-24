package dashboards

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The service's limits on a document (services/pkg/limits DefaultMaxBody and model.MaxJSONDepth). A document past
// either is refused here, before a request is made.
const (
	MaxDocumentBytes = 1 << 20
	MaxJSONDepth     = 64
)

// maxAnswer bounds what is read of an answer.
const maxAnswer = 16 << 20

// Client talks to one Kubeast server.
type Client struct {
	// BaseURL is the server's address, such as https://kubeast.example.com; the API path is added to it.
	BaseURL string
	// APIKey is exchanged at POST /api/v1/auth/token for an access token, which is what the dashboard routes get as
	// "Authorization: Bearer <token>"; the service takes tokens only. The key is never written to an error.
	APIKey string
	// HTTP is the client used; nil means one with a 30 second timeout.
	HTTP *http.Client

	mu     sync.Mutex
	token  string
	expiry time.Time
}

// tokenSkew is how long before its expiry a token is exchanged again.
const tokenSkew = 30 * time.Second

// Problem is one thing the service finds wrong in a document.
type Problem struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

// Validation is the service's answer to a check: what a save would say, with nothing saved.
type Validation struct {
	Valid    bool      `json:"valid"`
	Problems []Problem `json:"problems"`
}

// Envelope is what a read answers: the document as the service wrote it, and the fields around it.
type Envelope struct {
	Dashboard  json.RawMessage `json:"dashboard"`
	Visibility string          `json:"visibility"`
	Owner      string          `json:"owner_user_id"`
}

// Error is an answer that is not a success.
type Error struct {
	Status   int
	Detail   string
	Problems []Problem
	// RetryAfter is the Retry-After of an answer, as the service wrote it ("" when there is none): a 503 from the
	// exchange means the key could not be read just now, not that it is wrong.
	RetryAfter string
}

func (e *Error) Error() string {
	s := fmt.Sprintf("%d %s", e.Status, e.Detail)
	if e.RetryAfter != "" {
		s += " (retry after " + e.RetryAfter + "s)"
	}
	for _, p := range e.Problems {
		s += fmt.Sprintf("\n  %s: %s", orDash(p.Path), p.Message)
	}
	return s
}

func orDash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}

// Conflict says whether the error is a save over a version that is no longer the current one.
func (e *Error) Conflict() bool { return e.Status == http.StatusConflict }

func (c *Client) do(ctx context.Context, method, path string, body []byte, out any) error {
	token, err := c.accessToken(ctx, false)
	if err != nil {
		return err
	}
	err = c.send(ctx, method, "/api/v1/dashboards"+path, token, body, out)
	if e, ok := err.(*Error); ok && e.Status == http.StatusUnauthorized && c.APIKey != "" {
		// the token may have been revoked or expired early: exchange once more and retry once
		if token, err = c.accessToken(ctx, true); err != nil {
			return err
		}
		return c.send(ctx, method, "/api/v1/dashboards"+path, token, body, out)
	}
	return err
}

// accessToken returns the token the key was exchanged for, exchanging again when there is none, it is about to
// expire, or renew is set. Without a key there is nothing to exchange and the request goes without a token.
func (c *Client) accessToken(ctx context.Context, renew bool) (string, error) {
	if c.APIKey == "" {
		return "", nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !renew && c.token != "" && time.Now().Before(c.expiry.Add(-tokenSkew)) {
		return c.token, nil
	}
	var ans struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := c.send(ctx, http.MethodPost, "/api/v1/auth/token", c.APIKey, nil, &ans); err != nil {
		c.token = ""
		return "", err
	}
	if ans.AccessToken == "" {
		return "", errors.New("the server answered the key exchange without an access token")
	}
	c.token = ans.AccessToken
	c.expiry = time.Now().Add(time.Duration(ans.ExpiresIn) * time.Second)
	return c.token, nil
}

// send makes one request with bearer as its token ("" sends none).
func (c *Client) send(ctx context.Context, method, path, bearer string, body []byte, out any) error {
	base, err := url.Parse(strings.TrimRight(c.BaseURL, "/"))
	if err != nil || (base.Scheme != "https" && base.Scheme != "http") || base.Host == "" {
		return errors.New("the server address is not an http(s) URL")
	}
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, base.String()+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 30 * time.Second}
	}
	resp, err := hc.Do(req)
	if err != nil {
		return redactKey(redactKey(err, c.APIKey), bearer)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxAnswer+1))
	if err != nil {
		return err
	}
	if len(raw) > maxAnswer {
		return errors.New("the answer is larger than 16 MiB")
	}
	if resp.StatusCode/100 != 2 {
		e := &Error{Status: resp.StatusCode}
		if ra := resp.Header.Get("Retry-After"); ra != "" {
			if _, err := strconv.Atoi(ra); err == nil {
				e.RetryAfter = ra
			}
		}
		var d struct {
			Detail   string    `json:"detail"`
			Problems []Problem `json:"problems"`
		}
		if json.Unmarshal(raw, &d) == nil {
			e.Detail, e.Problems = d.Detail, d.Problems
		}
		if e.Detail == "" {
			e.Detail = http.StatusText(resp.StatusCode)
		}
		return e
	}
	if out == nil || len(raw) == 0 {
		return nil
	}
	return json.Unmarshal(raw, out)
}

// redactKey keeps the key out of a transport error's text.
func redactKey(err error, key string) error {
	if key == "" || !strings.Contains(err.Error(), key) {
		return err
	}
	return errors.New(strings.ReplaceAll(err.Error(), key, "***"))
}

// Get reads one dashboard by id.
func (c *Client) Get(ctx context.Context, id string) (Envelope, error) {
	var e Envelope
	err := c.do(ctx, http.MethodGet, "/"+url.PathEscape(id), nil, &e)
	return e, err
}

// Validate asks the service whether doc would be saved. Nothing is saved and no audit row is written.
func (c *Client) Validate(ctx context.Context, doc []byte) (Validation, error) {
	body, err := compactDocument(doc)
	if err != nil {
		return Validation{}, err
	}
	var v Validation
	err = c.do(ctx, http.MethodPost, "/validate", body, &v)
	return v, err
}

// SaveOptions are the fields beside the document of a create or an update. Both may be empty: an update keeps the
// visibility it has, a create takes the service's default.
type SaveOptions struct {
	Visibility string
	Message    string
}

type saveBody struct {
	Dashboard  json.RawMessage `json:"dashboard"`
	Visibility string          `json:"visibility,omitempty"`
	Message    string          `json:"message,omitempty"`
}

// Save writes doc: an update when it names its dashboard (metadata.id) at the version it was read at
// (metadata.version, which another save in between makes a conflict), a create when it names none. It returns the
// saved document as the service answers it.
func (c *Client) Save(ctx context.Context, doc []byte, opt SaveOptions) (Envelope, error) {
	compact, err := compactDocument(doc)
	if err != nil {
		return Envelope{}, err
	}
	meta, err := MetadataOf(compact)
	if err != nil {
		return Envelope{}, err
	}
	// no HTML escaping: the document goes out with the bytes it was written with
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(saveBody{Dashboard: compact, Visibility: opt.Visibility, Message: opt.Message}); err != nil {
		return Envelope{}, err
	}
	body := bytes.TrimRight(out.Bytes(), "\n")
	var e Envelope
	if meta.ID == "" {
		err = c.do(ctx, http.MethodPost, "/", body, &e)
		return e, err
	}
	if meta.Version < 1 {
		return Envelope{}, errors.New("metadata.version is missing: pull the dashboard again, a save names the version it was read at")
	}
	err = c.do(ctx, http.MethodPut, "/"+url.PathEscape(meta.ID), body, &e)
	return e, err
}
