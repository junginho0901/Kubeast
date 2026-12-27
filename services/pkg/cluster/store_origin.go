package cluster

import (
	"context"
	"net/url"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
)

// SameStoreOrigin says whether two store addresses are the same scheme, host and port, so the Authorization header
// given for one may be sent to the other. A kind prefix, the path, the case of ASCII letters, a default port and a dot
// at the end of the host make no difference. An address that is empty or cannot be read as such is another one. The
// screen and ai-service answer alike (frontend/src/utils/storeAddress.cases.json).
func SameStoreOrigin(a, b string) bool {
	x, okX := storeOrigin(a)
	y, okY := storeOrigin(b)
	return okX && okY && x == y
}

type origin struct{ scheme, host, port string }

func storeOrigin(address string) (origin, bool) {
	address = strings.TrimSpace(address)
	if _, rest := SplitLogStoreKind(address); rest != address {
		address = rest
	} else if _, rest := SplitTraceStoreKind(address); rest != address {
		address = rest
	}
	u, err := url.Parse(address)
	if err != nil || u.Scheme == "" || u.Host == "" || u.User != nil {
		return origin{}, false
	}
	port := u.Port()
	if n, err := strconv.Atoi(port); err == nil {
		port = strconv.Itoa(n)
	}
	if port == "" {
		port = map[string]string{"http": "80", "https": "443"}[u.Scheme]
	}
	// ASCII only: a letter outside it that folds to an ASCII one names another host
	host := strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' {
			return r + ('a' - 'A')
		}
		return r
	}, strings.TrimRight(u.Hostname(), "."))
	return origin{u.Scheme, host, port}, host != ""
}

// AuthWouldMove says whether a change of a store's URL from before to after would send the stored header to another
// scheme, host or port: there is a header, the request names no auth, and after is an address that is not before's. An
// empty before counts as another address.
func AuthWouldMove(before, after string, stored, named bool) bool {
	after = strings.TrimSpace(after)
	return stored && !named && after != "" && after != strings.TrimSpace(before) && !SameStoreOrigin(before, after)
}

// AuthWouldMoveError refuses such a change. It does not repeat the address.
type AuthWouldMoveError struct{ Field, AuthField string }

func (e *AuthWouldMoveError) Error() string {
	return e.Field + ": the stored credentials were given for another scheme, host or port; send " + e.AuthField +
		` with this address, or ` + e.AuthField + ` {"type":"none"} to remove them`
}

// refuseMovedAuth is AuthWouldMove for the old store columns, read in the transaction that holds the row and before the
// row is changed. A patch names the auth of a store when it names the Secret (set or cleared). One that sets an auth
// and no address is also held to the address its request read (MetaPatch.AuthGivenFor).
func (p MetaPatch) refuseMovedAuth(ctx context.Context, tx pgx.Tx, id ID) error {
	if p.PrometheusURL == nil && p.LogSearchURL == nil && p.TraceStoreURL == nil && p.AuthGivenFor == nil && p.Seen == nil {
		return nil
	}
	var promURL, promSecret, logURL, logSecret, traceURL, traceSecret *string
	if err := tx.QueryRow(ctx, `SELECT prometheus_url, prometheus_auth_secret_name, log_search_url, log_search_auth_secret_name,
		trace_store_url, trace_store_auth_secret_name FROM clusters WHERE id = $1`, id).
		Scan(&promURL, &promSecret, &logURL, &logSecret, &traceURL, &traceSecret); err != nil {
		return err
	}
	if seen := p.Seen; seen != nil {
		for _, c := range []struct{ seen, now *string }{{seen.Prometheus, promURL}, {seen.LogSearch, logURL}, {seen.TraceStore, traceURL}} {
			if c.seen != nil && *c.seen != deref(c.now) {
				return ErrAddressChanged
			}
		}
	}
	if read := p.AuthGivenFor; read != nil {
		for _, c := range []struct {
			read               string
			now, after, secret *string
		}{
			{read.Prometheus, promURL, p.PrometheusURL, p.PrometheusAuthSecretName},
			{read.LogSearch, logURL, p.LogSearchURL, p.LogSearchAuthSecretName},
			{read.TraceStore, traceURL, p.TraceStoreURL, p.TraceStoreAuthSecretName},
		} {
			if c.after == nil && deref(c.secret) != "" && AuthWouldMove(c.read, deref(c.now), true, false) {
				return ErrStoreChanged
			}
		}
	}
	for _, c := range []struct {
		field, authField     string
		before, after, named *string
		secret               *string
	}{
		{"prometheus_url", "prometheus_auth", promURL, p.PrometheusURL, p.PrometheusAuthSecretName, promSecret},
		{"log_search_url", "log_search_auth", logURL, p.LogSearchURL, p.LogSearchAuthSecretName, logSecret},
		{"trace_store_url", "trace_store_auth", traceURL, p.TraceStoreURL, p.TraceStoreAuthSecretName, traceSecret},
	} {
		if c.after != nil && AuthWouldMove(deref(c.before), *c.after, deref(c.secret) != "", c.named != nil) {
			return &AuthWouldMoveError{Field: c.field, AuthField: c.authField}
		}
	}
	return nil
}
