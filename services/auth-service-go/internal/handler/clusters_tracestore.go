package handler

import (
	"errors"
	"math"
	"strconv"
	"strings"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// splitTraceStoreValue splits the kind prefix off a stored trace store value. Unlike a log store's, the prefix is
// required: a trace store value always names its kind.
func splitTraceStoreValue(field, v string) (kind, rest string, err error) {
	kind, rest = cluster.SplitTraceStoreKind(v)
	if kind == "" {
		return "", "", errors.New(field + ": start with tempo+, jaeger+ or victoriatraces+ to name the kind of trace store")
	}
	if rest == "" {
		return "", "", errors.New(field + ": nothing after the " + kind + "+ prefix")
	}
	if again, _ := cluster.SplitTraceStoreKind(rest); again != "" {
		return "", "", errors.New(field + ": only one tempo+, jaeger+ or victoriatraces+ prefix")
	}
	return kind, rest, nil
}

// validateTraceStoreURL checks a cluster's own trace store address, its kind prefix taken off first.
func validateTraceStoreURL(raw string) error {
	_, rest, err := splitTraceStoreValue("trace_store_url", raw)
	if err != nil {
		return err
	}
	return validateStoreURL("trace_store_url", "trace_store_auth", rest)
}

// validateTraceStoreService checks a cluster's trace store Service ("kind+namespace/[https:]service:port[/path]").
func validateTraceStoreService(raw string) error {
	_, rest, err := splitTraceStoreValue("trace_store_service", raw)
	if err != nil {
		return err
	}
	_, err = cluster.ParseLogSearchService(rest)
	return err
}

// validateVictoriaTracesTenant checks AccountID or AccountID:ProjectID, each a uint32 (as VictoriaLogs takes them).
func validateVictoriaTracesTenant(raw string) error {
	bad := errors.New("trace_store_tenant: VictoriaTraces takes AccountID or AccountID:ProjectID (numbers up to 4294967295)")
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

// validateTraceStoreTenantFor reads a tenant as the kind of trace store the cluster will have.
func validateTraceStoreTenantFor(kind, raw string) error {
	if raw == "" {
		return nil
	}
	switch kind {
	case cluster.TraceStoreKindJaeger:
		return errors.New("trace_store_tenant: Jaeger takes no tenant; clear it")
	case cluster.TraceStoreKindVictoriaTraces:
		return validateVictoriaTracesTenant(raw)
	}
	t := strings.TrimSpace(raw)
	if t == "." || t == ".." || !lokiTenant.MatchString(t) {
		return errors.New("trace_store_tenant: at most 150 characters of letters, digits and ! - _ . * ' ( ), not . or ..")
	}
	return nil
}

// traceStoreAuthHeader turns the request into the Authorization header value to store ("" for none).
func traceStoreAuthHeader(a model.AuthHeaderRequest) (string, error) {
	return authHeaderFromRequest("trace_store_auth", a)
}

// checkTraceStoreAfter holds the cluster's own trace store, as it will be once the patch is applied, to the rules:
// a kind prefix on the address or the Service, one of the two, no header with a Service, a tenant that suits the kind
// (also when only the address or the kind changes), and a cluster value whenever the cluster has a store of its own.
func checkTraceStoreAfter(req model.UpdateClusterRequest, before *cluster.Meta) error {
	if req.TraceStoreURL == nil && req.TraceStoreService == nil && req.TraceStoreAuth == nil &&
		req.TraceStoreTenant == nil && req.TraceStoreClusterValue == nil {
		return nil
	}
	var url, svc, tenant, value string
	var hadAuth bool
	if before != nil {
		url, svc, tenant, value, hadAuth = before.TraceStoreURL, before.TraceStoreService, before.TraceStoreTenant,
			before.TraceStoreClusterValue, before.TraceStoreAuth
	}
	if req.TraceStoreURL != nil {
		url = *req.TraceStoreURL
		if url != "" {
			if err := validateTraceStoreURL(url); err != nil {
				return err
			}
		}
	}
	if req.TraceStoreService != nil {
		svc = *req.TraceStoreService
		if svc != "" {
			if err := validateTraceStoreService(svc); err != nil {
				return err
			}
		}
	}
	if req.TraceStoreTenant != nil {
		tenant = *req.TraceStoreTenant
	}
	if req.TraceStoreClusterValue != nil {
		value = *req.TraceStoreClusterValue
		if value != "" && !promLabelValue.MatchString(value) {
			return errors.New("trace_store_cluster_value: letters, digits, _ . : / - only (max 128)")
		}
	}
	if url != "" && svc != "" {
		return errors.New("trace_store_service: name the cluster's trace store by its URL or by its Service, not both")
	}
	own := url != "" || svc != ""
	if svc != "" {
		sets := false
		if req.TraceStoreAuth != nil {
			t := strings.ToLower(strings.TrimSpace(req.TraceStoreAuth.Type))
			sets = t != "" && t != "none"
		} else {
			sets = hadAuth
		}
		if sets {
			return errors.New("trace_store_service: a Service is read through the cluster's API server, which sends no Authorization header on; leave trace_store_auth out or set it to none")
		}
	}
	if !own {
		return nil
	}
	kind := ""
	for _, v := range []string{url, svc} {
		if v != "" {
			kind, _ = cluster.SplitTraceStoreKind(v)
			break
		}
	}
	if err := validateTraceStoreTenantFor(kind, tenant); err != nil {
		return err
	}
	if value == "" {
		return errors.New("trace_store_cluster_value: required with a trace store of the cluster's own (the value of its cluster attribute)")
	}
	return nil
}
