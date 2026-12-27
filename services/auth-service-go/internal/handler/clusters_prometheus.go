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

// metricsServiceValueRefusal is why a metrics store named as a Service takes no cluster value and no tenant.
const metricsServiceValueRefusal = "a metrics store named as a Service takes neither a cluster value nor a tenant, which queries through the cluster's API server do not apply: name the store by its URL, or leave both empty if it holds this cluster's series only"

// metricsTenantNeedsURL is why a tenant is not saved without the cluster's own URL: it goes with that URL only.
const metricsTenantNeedsURL = "a tenant is sent only with the cluster's own prometheus_url: set the URL, or leave the tenant empty"

// metricsServiceValueProblem is the refusal of the old Prometheus fields as a change leaves them, "" for none: a Service
// is read only with no URL, and then takes no cluster value and no tenant. With neither, a tenant goes nowhere.
func metricsServiceValueProblem(url, service, label, tenant string) string {
	switch {
	case url != "":
		return ""
	case service == "":
		if tenant != "" {
			return "prometheus_tenant: " + metricsTenantNeedsURL
		}
		return ""
	case label != "":
		return "prometheus_cluster_label: " + metricsServiceValueRefusal
	case tenant != "":
		return "prometheus_tenant: " + metricsServiceValueRefusal
	}
	return ""
}

// metricsChangeProblem is metricsServiceValueProblem of the fields as a change leaves them. A tenant already saved
// alone is refused only when the change sends a tenant.
func metricsChangeProblem(before *cluster.Meta, url, service, label, tenant *string) string {
	msg := metricsServiceValueProblem(patchedField(before.PrometheusURL, url), patchedField(before.PrometheusService, service),
		patchedField(before.PrometheusClusterLabel, label), patchedField(before.PrometheusTenant, tenant))
	alone := "prometheus_tenant: " + metricsTenantNeedsURL
	if tenant == nil && msg == alone && metricsServiceValueProblem(before.PrometheusURL, before.PrometheusService,
		before.PrometheusClusterLabel, before.PrometheusTenant) == alone {
		return ""
	}
	return msg
}

// validatePrometheusURL accepts an absolute http(s) URL without credentials.
func validatePrometheusURL(raw string) error {
	return validateStoreURL("prometheus_url", "prometheus_auth", raw)
}

// splitLogStoreValue splits the optional "loki+" or "victorialogs+" kind prefix off a stored log store value, and
// refuses a prefix with nothing after it or a second prefix.
func splitLogStoreValue(field, v string) (kind, rest string, err error) {
	kind, rest = cluster.SplitLogStoreKind(v)
	if kind == "" {
		return "", v, nil
	}
	if rest == "" {
		return "", "", errors.New(field + ": nothing after the " + kind + "+ prefix")
	}
	if again, _ := cluster.SplitLogStoreKind(rest); again != "" {
		return "", "", errors.New(field + ": only one loki+ or victorialogs+ prefix")
	}
	return kind, rest, nil
}

// checkLogSearchTenantAfter reads the tenant the cluster will have after the patch as the kind of log store it will
// have, when the patch touches the address, the Service or the tenant.
func checkLogSearchTenantAfter(req model.UpdateClusterRequest, before *cluster.Meta) error {
	if req.LogSearchURL == nil && req.LogSearchService == nil && req.LogSearchTenant == nil {
		return nil
	}
	tenant := ""
	if before != nil {
		tenant = before.LogSearchTenant
	}
	if req.LogSearchTenant != nil {
		tenant = *req.LogSearchTenant
	}
	if tenant == "" {
		return nil
	}
	return validateLogSearchTenantFor(effectiveLogStoreKind(req, before), tenant)
}

// validateLogSearchURL is the same for a cluster's own log store; a loki+ or victorialogs+ prefix is taken off first.
func validateLogSearchURL(raw string) error {
	_, rest, err := splitLogStoreValue("log_search_url", raw)
	if err != nil {
		return err
	}
	return validateStoreURL("log_search_url", "log_search_auth", rest)
}

// effectiveLogStoreKind is the kind of log store the cluster will have after the patch: the prefix of its URL, else of
// its Service (the order k8s-service reads them in), else the installation's. A field the request leaves out keeps
// the stored value.
func effectiveLogStoreKind(req model.UpdateClusterRequest, before *cluster.Meta) string {
	var url, svc string
	if before != nil {
		url, svc = before.LogSearchURL, before.LogSearchService
	}
	if req.LogSearchURL != nil {
		url = *req.LogSearchURL
	}
	if req.LogSearchService != nil {
		svc = *req.LogSearchService
	}
	for _, v := range []string{url, svc} {
		if v == "" {
			continue
		}
		if kind, _ := cluster.SplitLogStoreKind(v); kind != "" {
			return kind
		}
		break
	}
	if logSearchVictoriaLogs {
		return cluster.LogStoreKindVictoriaLogs
	}
	return cluster.LogStoreKindLoki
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
	_, svc, err := splitLogStoreValue("log_search_service", *req.LogSearchService)
	if err != nil {
		return err
	}
	if _, err := cluster.ParseLogSearchService(svc); err != nil {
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
	kind := cluster.LogStoreKindLoki
	if logSearchVictoriaLogs {
		kind = cluster.LogStoreKindVictoriaLogs
	}
	return validateLogSearchTenantFor(kind, raw)
}

// validateLogSearchTenantFor is the same for a cluster whose log store is of the given kind.
func validateLogSearchTenantFor(kind, raw string) error {
	if kind == cluster.LogStoreKindVictoriaLogs {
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
