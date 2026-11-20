package cluster

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

var promServiceRef = regexp.MustCompile(`^([a-z0-9]([-a-z0-9]*[a-z0-9])?)/([a-z0-9]([-a-z0-9]*[a-z0-9])?):([0-9]{1,5})((/[A-Za-z0-9._~-]+)*)$`)

// ParsePrometheusService reads "namespace/service:port" — the form Lens and
// Headlamp use for a Prometheus Service address — with DNS-1123 names (at most
// 63 characters) and a port 1–65535, and an optional path the API sits under
// ("monitoring/vmselect-main:8481/select/0/prometheus" for a VictoriaMetrics
// cluster); path segments are plain (no "." or "..", no query).
func ParsePrometheusService(ref string) (namespace, name string, port int32, path string, err error) {
	return parseServiceRef("prometheus_service", "namespace/service:port[/path]", ref)
}

// LogSearchService is a log store Service in the cluster (ParseLogSearchService).
type LogSearchService struct {
	Namespace string
	Name      string
	Port      int32
	// HTTPS: the API server reaches the Service over TLS.
	HTTPS bool
	Path  string
}

// ParseLogSearchService reads a cluster's log store Service,
// "namespace/[https:]service:port[/path]": the Prometheus Service's form, and
// "https:" before the name has the API server reach the Service over TLS, as
// the services/proxy name writes it ("loki/https:loki-gateway:443").
func ParseLogSearchService(ref string) (LogSearchService, error) {
	const want = "namespace/[https:]service:port[/path]"
	ns, rest, ok := strings.Cut(ref, "/")
	https := false
	if after, cut := strings.CutPrefix(rest, "https:"); ok && cut {
		ref, https = ns+"/"+after, true
	}
	ns, name, port, path, err := parseServiceRef("log_search_service", want, ref)
	if err != nil {
		return LogSearchService{}, err
	}
	return LogSearchService{Namespace: ns, Name: name, Port: port, HTTPS: https, Path: path}, nil
}

func parseServiceRef(field, want, ref string) (namespace, name string, port int32, path string, err error) {
	m := promServiceRef.FindStringSubmatch(ref)
	if m == nil || len(m[1]) > 63 || len(m[3]) > 63 || len(m[6]) > 200 {
		return "", "", 0, "", fmt.Errorf("%s: want %s (lower-case names), got %q", field, want, ref)
	}
	for _, seg := range strings.Split(m[6], "/")[1:] {
		if seg == "." || seg == ".." {
			return "", "", 0, "", fmt.Errorf("%s: path segment %q is not allowed", field, seg)
		}
	}
	p, _ := strconv.Atoi(m[5])
	if p < 1 || p > 65535 {
		return "", "", 0, "", fmt.Errorf("%s: port %d is out of range", field, p)
	}
	return m[1], m[3], int32(p), m[6], nil
}
