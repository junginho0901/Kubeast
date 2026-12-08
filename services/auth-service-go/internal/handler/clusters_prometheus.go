package handler

import (
	"encoding/base64"
	"errors"
	"math"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// promLabelValue is what a Prometheus label value registered for a cluster may
// look like (it is put into a PromQL matcher verbatim).
var promLabelValue = regexp.MustCompile(`^[A-Za-z0-9_.:/-]{1,128}$`)

// lokiTenant is what Loki takes as a tenant ID (X-Scope-OrgID): at most 150
// bytes of letters, digits and ! - _ . * ' ( ) — "." and ".." are refused below.
var lokiTenant = regexp.MustCompile(`^[A-Za-z0-9!\-_.*'()]{1,150}$`)

// validatePrometheusURL accepts an absolute http(s) URL without credentials.
func validatePrometheusURL(raw string) error {
	return validateStoreURL("prometheus_url", "prometheus_auth", raw)
}

// validateLogSearchURL is the same for a cluster's own log store.
func validateLogSearchURL(raw string) error {
	return validateStoreURL("log_search_url", "log_search_auth", raw)
}

// validateStoreURL accepts an absolute http(s) URL without credentials for
// field, at an address k8s-service may call (storeurl); authField names where
// credentials go instead.
func validateStoreURL(field, authField, raw string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return errors.New(field + ": not a URL")
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return errors.New(field + ": must be an absolute http or https URL")
	}
	if u.User != nil {
		return errors.New(field + ": put credentials in " + authField + ", not in the URL")
	}
	if u.RawQuery != "" || u.Fragment != "" {
		return errors.New(field + ": no query string or fragment")
	}
	if err := storeurl.CheckURL(raw); err != nil {
		return errors.New(field + ": " + err.Error())
	}
	return nil
}

// validateLogSearchService checks a cluster's log store Service in req
// ("namespace/[https:]service:port[/path]"). It is read through the cluster's
// API server, which drops an Authorization header once it has authenticated
// the request, so a request naming it with a header, or with a URL as well, is
// refused.
func validateLogSearchService(req model.UpdateClusterRequest) error {
	if req.LogSearchService == nil || *req.LogSearchService == "" {
		return nil
	}
	if _, err := cluster.ParseLogSearchService(*req.LogSearchService); err != nil {
		return err
	}
	if req.LogSearchURL != nil && strings.TrimSpace(*req.LogSearchURL) != "" {
		return errors.New("log_search_service: name the cluster's log store by its URL or by its Service, not both")
	}
	if req.LogSearchAuth != nil {
		if t := strings.ToLower(strings.TrimSpace(req.LogSearchAuth.Type)); t != "" && t != "none" {
			return errors.New("log_search_service: a Service is read through the cluster's API server, which sends no Authorization header on; leave log_search_auth out or set it to none")
		}
	}
	return nil
}

// vlogsTenant is what VictoriaLogs takes as a tenant: AccountID or AccountID:ProjectID, each a uint32.
var vlogsTenant = regexp.MustCompile(`^[0-9]{1,10}(:[0-9]{1,10})?$`)

// logSearchVictoriaLogs is true when the installation's log store is VictoriaLogs (LOG_SEARCH_BACKEND, read once,
// exactly "victorialogs"; config.Validate stops the service on any value but loki and victorialogs).
var logSearchVictoriaLogs = os.Getenv("LOG_SEARCH_BACKEND") == "victorialogs"

// validateVictoriaLogsTenant checks AccountID or AccountID:ProjectID; the value is not trimmed, so a newline fails.
func validateVictoriaLogsTenant(raw string) error {
	bad := errors.New("log_search_tenant: VictoriaLogs takes AccountID or AccountID:ProjectID (numbers up to 4294967295)")
	if raw == "" {
		return nil
	}
	if !vlogsTenant.MatchString(raw) {
		return bad
	}
	for _, part := range strings.Split(raw, ":") {
		if n, err := strconv.ParseUint(part, 10, 64); err != nil || n > math.MaxUint32 {
			return bad
		}
	}
	return nil
}

// validateLogSearchTenant checks a log store tenant: a Loki tenant ID, or for VictoriaLogs AccountID[:ProjectID].
func validateLogSearchTenant(raw string) error {
	if logSearchVictoriaLogs {
		return validateVictoriaLogsTenant(raw)
	}
	t := strings.TrimSpace(raw)
	if t == "." || t == ".." || !lokiTenant.MatchString(t) {
		return errors.New("log_search_tenant: at most 150 characters of letters, digits and ! - _ . * ' ( ), not . or ..")
	}
	return nil
}

// validatePrometheusTenant checks a Grafana Mimir tenant ID, or several joined by "|", which Mimir reads together when
// its tenant federation is on (as features.prometheus.tenant takes them): each one as a Loki tenant ID is.
func validatePrometheusTenant(raw string) error {
	for _, t := range strings.Split(strings.TrimSpace(raw), "|") {
		if t == "." || t == ".." || !lokiTenant.MatchString(t) {
			return errors.New("prometheus_tenant: at most 150 characters of letters, digits and ! - _ . * ' ( ), not . or .., or several of them joined by |")
		}
	}
	return nil
}

// prometheusAuthHeader turns the request into the Authorization header value
// to store ("" for none).
func prometheusAuthHeader(a model.PrometheusAuthRequest) (string, error) {
	return authHeaderFromRequest("prometheus_auth", a)
}

// logSearchAuthHeader is the same for a cluster's own log store.
func logSearchAuthHeader(a model.AuthHeaderRequest) (string, error) {
	return authHeaderFromRequest("log_search_auth", a)
}

func authHeaderFromRequest(field string, a model.PrometheusAuthRequest) (string, error) {
	switch strings.ToLower(strings.TrimSpace(a.Type)) {
	case "", "none":
		return "", nil
	case "bearer":
		if strings.TrimSpace(a.Token) == "" {
			return "", errors.New(field + ": bearer needs a token")
		}
		return "Bearer " + strings.TrimSpace(a.Token), nil
	case "basic":
		if a.Username == "" || a.Password == "" {
			return "", errors.New(field + ": basic needs a username and a password")
		}
		return "Basic " + base64.StdEncoding.EncodeToString([]byte(a.Username+":"+a.Password)), nil
	}
	return "", errors.New(field + ": type must be none, bearer or basic")
}
