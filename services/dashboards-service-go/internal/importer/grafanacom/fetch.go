// Package grafanacom reads one dashboard's JSON from grafana.com by its number, for the import by ID. It is the only
// read dashboards-service makes outside the cluster, and it holds to this: one fixed host (Host) that no input can
// change, a number as the only input, no redirect followed, no connection to a private, loopback or link-local
// address (checked on the address the connection is made to, so a name that resolves to one is refused as the address
// itself is), at most MaxBytes of answer and Timeout of time.
package grafanacom

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"syscall"
	"time"
)

// Host is the one host read.
const Host = "grafana.com"

// MaxBytes is the most of an answer taken: 1 MiB, the size an import's body may hold.
const MaxBytes = 1 << 20

// Timeout is the time one read may take, the connection and the answer.
const Timeout = 10 * time.Second

// MaxID is the largest number asked for: far past the numbers grafana.com gives, so a typo of digits is refused here.
const MaxID = 99999999

// Kind says why a read ended without a dashboard.
type Kind string

const (
	KindInvalidID Kind = "invalid_id"
	KindBlocked   Kind = "blocked_address"
	KindRedirect  Kind = "redirect"
	KindNotFound  Kind = "not_found"
	KindStatus    Kind = "status"
	KindTooLarge  Kind = "too_large"
	KindNotJSON   Kind = "not_json"
	KindFailed    Kind = "failed"
)

// Error is a read that ended without a dashboard.
type Error struct {
	Kind   Kind
	Detail string
}

func (e *Error) Error() string { return e.Detail }

// Fetcher reads dashboards from Host.
type Fetcher struct {
	base    string
	client  *http.Client
	blocked func(netip.Addr) bool
}

// New is the fetcher of the one host.
func New() *Fetcher { return newFetcher("https://"+Host, Blocked) }

func newFetcher(base string, blocked func(netip.Addr) bool) *Fetcher {
	dialer := &net.Dialer{
		Timeout: Timeout,
		Control: func(_, address string, _ syscall.RawConn) error {
			host, _, err := net.SplitHostPort(address)
			if err != nil {
				return &Error{Kind: KindBlocked, Detail: "the address to connect to is not an IP address"}
			}
			ip, err := netip.ParseAddr(host)
			if err != nil || blocked(ip) {
				return &Error{Kind: KindBlocked, Detail: "the host resolves to an address this service does not connect to"}
			}
			return nil
		},
	}
	transport := &http.Transport{
		// no proxy from the environment: the read goes to the host's address, whatever HTTPS_PROXY says
		Proxy:                  nil,
		DialContext:            dialer.DialContext,
		DisableKeepAlives:      true,
		TLSHandshakeTimeout:    Timeout,
		ResponseHeaderTimeout:  Timeout,
		MaxResponseHeaderBytes: 64 << 10,
	}
	return &Fetcher{
		base:    base,
		blocked: blocked,
		client: &http.Client{
			Timeout:   Timeout,
			Transport: transport,
			// a redirect is not followed: its answer is the last one, which Fetch refuses
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

var blockedPrefixes = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("64:ff9b::/96"),
	netip.MustParsePrefix("100::/64"),
}

// Blocked is whether ip is an address a read is never made to: loopback, private, link-local, multicast, unspecified,
// the shared and reserved ranges, and an IPv4 address in an IPv6 one, judged as the IPv4 address.
func Blocked(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsValid() || ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsInterfaceLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return true
	}
	for _, p := range blockedPrefixes {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// URLFor is the address of dashboard id's JSON, or an *Error for a number that is none.
func (f *Fetcher) URLFor(id int) (string, error) {
	if id < 1 || id > MaxID {
		return "", &Error{Kind: KindInvalidID, Detail: fmt.Sprintf("the grafana.com dashboard number is a whole number from 1 to %d", MaxID)}
	}
	return f.base + "/api/dashboards/" + strconv.Itoa(id) + "/revisions/latest/download", nil
}

// Fetch reads the latest revision of dashboard id, once. The answer is one JSON object of at most MaxBytes; what it
// holds is the importer's to check.
func (f *Fetcher) Fetch(ctx context.Context, id int) (json.RawMessage, error) {
	target, err := f.URLFor(id)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, &Error{Kind: KindFailed, Detail: "the request could not be made"}
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "kubeast-dashboards-service")
	resp, err := f.client.Do(req)
	if err != nil {
		var e *Error
		if errors.As(err, &e) {
			return nil, e
		}
		if ctx.Err() != nil {
			return nil, &Error{Kind: KindFailed, Detail: "grafana.com did not answer in time"}
		}
		return nil, &Error{Kind: KindFailed, Detail: "grafana.com could not be reached"}
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode >= 300 && resp.StatusCode < 400:
		return nil, &Error{Kind: KindRedirect, Detail: "grafana.com answered with a redirect, which is not followed"}
	case resp.StatusCode == http.StatusNotFound:
		return nil, &Error{Kind: KindNotFound, Detail: fmt.Sprintf("grafana.com has no dashboard %d", id)}
	case resp.StatusCode != http.StatusOK:
		return nil, &Error{Kind: KindStatus, Detail: fmt.Sprintf("grafana.com answered %d", resp.StatusCode)}
	case resp.ContentLength > MaxBytes:
		return nil, tooLarge()
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, MaxBytes+1))
	if err != nil {
		return nil, &Error{Kind: KindFailed, Detail: "the answer of grafana.com could not be read in full"}
	}
	if len(data) > MaxBytes {
		return nil, tooLarge()
	}
	if !json.Valid(data) || firstByte(data) != '{' {
		return nil, &Error{Kind: KindNotJSON, Detail: "the answer of grafana.com is not one JSON object"}
	}
	return json.RawMessage(data), nil
}

func tooLarge() error {
	return &Error{Kind: KindTooLarge, Detail: fmt.Sprintf("the answer of grafana.com is past %d bytes (1 MiB)", MaxBytes)}
}

func firstByte(b []byte) byte {
	for _, c := range b {
		if c != ' ' && c != '\n' && c != '\r' && c != '\t' {
			return c
		}
	}
	return 0
}
