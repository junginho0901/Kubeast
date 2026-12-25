package cluster

import (
	"errors"
	"net"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// ErrSharedStoreNoValue is a read refused because the store is read by more than one cluster and this cluster has no
// value of the cluster label in it: the query would reach the series of every cluster of the store.
var ErrSharedStoreNoValue = errors.New("this store is shared with other clusters and this cluster has no cluster value in it, so a read could reach their data: it is read again once this cluster has a cluster value, the value of the cluster label its own series carry in the store (Edit cluster, or the store's cluster_value)")

// StoreUse is one place a cluster reads a metrics or log store at an address: the store (StoreKey) and whether the
// cluster names its own series in it (a cluster value).
type StoreUse struct {
	Cluster ID
	Signal  Signal
	Key     string
	Named   bool
	// Kind and OwnName say, for a log store, its kind (loki or victorialogs) and whether the cluster has a cluster label
	// name of its own for that kind (label_names): its reads name the cluster by it even where the install has none.
	Kind    string
	OwnName bool
	// HasValue is true when the cluster gave a cluster value for the store, whether or not a label name lets the value
	// name the cluster (Named).
	HasValue bool
	// LokiKey and VLKey are, for a log store, the key of its address and tenant read as a Loki store and as a
	// VictoriaLogs store: two uses of different kinds at one address are one store when either reading makes them one.
	LokiKey, VLKey string
}

// UseOf is the use of the store at rawURL and tenant by cluster id, for a log store with its kind ("" = DefaultLogKind)
// and both readings of its key; Key is "" for an address that is not one. The read side and the save side build the use
// of the store they ask about with it.
func UseOf(id ID, signal Signal, kind, rawURL, tenant string, hasValue bool) StoreUse {
	u := StoreUse{Cluster: id, Signal: signal, Key: KeyOf(signal, kind, rawURL, tenant), Named: hasValue, HasValue: hasValue}
	if signal == SignalLogs {
		if kind == "" {
			kind = DefaultLogKind()
		}
		u.Kind = kind
		u.LokiKey = StoreKey(rawURL, tenant)
		u.VLKey = StoreKey(rawURL, victoriaTenant(tenant))
	}
	return u
}

// sameUse says whether two uses read one store: the same key, or, for log stores of two kinds at one address, the same
// tenant read either way (a tenant with no value is VictoriaLogs' 0:0 and Loki's empty string, which no one of the two
// readings may keep apart from the other kind's).
func sameUse(a, b StoreUse) bool {
	if sameStore(a.Key, b.Key) {
		return true
	}
	if a.Signal != SignalLogs || b.Signal != SignalLogs || a.Kind == "" || b.Kind == "" || a.Kind == b.Kind {
		return false
	}
	return sameStore(a.LokiKey, b.LokiKey) || sameStore(a.VLKey, b.VLKey)
}

// StoreKey identifies the store behind an address and tenant: scheme and host in lower case, the default port of the
// scheme (http 80, https 443) and a trailing dot of the host and slash of the path dropped, the loopback names
// (localhost, 127.0.0.1, ::1) one host, and the tenants of a federation ("a|b", Mimir) as a sorted set. "" for an
// address that is not one. Two keys are the same store when sameStore says so, not when they are equal strings.
func StoreKey(rawURL, tenant string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Host == "" {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	host, port := hostPort(u)
	if host == "" {
		return ""
	}
	if (scheme == "http" && port == "80") || (scheme == "https" && port == "443") {
		port = ""
	}
	switch {
	case port != "":
		host = net.JoinHostPort(host, port)
	case strings.Contains(host, ":"):
		host = "[" + host + "]"
	}
	path := strings.TrimRight(strings.ReplaceAll(u.Path, "|", "%7C"), "/")
	return scheme + "://" + host + path + "|" + strings.Join(tenantSet(tenant), "|")
}

// hostPort is u's host and port as StoreKey writes them; "" for no host.
func hostPort(u *url.URL) (host, port string) {
	host = strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if host == "" {
		return "", ""
	}
	if a, err := netip.ParseAddr(host); err == nil {
		host = a.Unmap().String()
	}
	switch host {
	case "localhost", "127.0.0.1", "::1":
		host = "loopback"
	default:
		host = serviceHost(host)
	}
	port = u.Port()
	if n, err := strconv.Atoi(port); err == nil {
		port = strconv.Itoa(n)
	}
	return host, port
}

// StoreAddr is the server behind a store's address, "host:port" with the scheme's port written out; "" for an address
// that is not one. The alert engine limits the queries in flight by it, whatever the path or tenant.
func StoreAddr(rawURL string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return ""
	}
	host, port := hostPort(u)
	if host == "" {
		return ""
	}
	if port == "" {
		port = "80"
		if strings.EqualFold(u.Scheme, "https") {
			port = "443"
		}
	}
	return net.JoinHostPort(host, port)
}

// serviceHost writes the forms of a Kubernetes Service's name one way, "svc.ns.svc": svc (in the install's namespace,
// POD_NAMESPACE), svc.ns, svc.ns.svc and svc.ns.svc.cluster.local. Any other host, an IP address included, is as it is.
func serviceHost(host string) string {
	if net.ParseIP(host) != nil || strings.Contains(host, ":") {
		return host
	}
	labels := strings.Split(host, ".")
	if strings.HasSuffix(host, ".svc.cluster.local") {
		return strings.TrimSuffix(host, ".cluster.local")
	}
	switch len(labels) {
	case 1:
		if ns := strings.ToLower(strings.TrimSpace(os.Getenv("POD_NAMESPACE"))); ns != "" {
			return host + "." + ns + ".svc"
		}
	case 2:
		return host + ".svc"
	}
	return host
}

// DefaultLogKind is the kind of a log store that names none: the install's backend (LOG_SEARCH_BACKEND), Loki by default.
func DefaultLogKind() string {
	if k := strings.ToLower(strings.TrimSpace(os.Getenv("LOG_SEARCH_BACKEND"))); k != "" {
		return k
	}
	return LogStoreKindLoki
}

// KeyOf is StoreKey for a store of the signal and, for logs, of the kind (loki or victorialogs, "" = DefaultLogKind). A
// VictoriaLogs tenant (AccountID or AccountID:ProjectID, ProjectID 0 when left out, numbers read as numbers, none = 0:0)
// is written one way: "", "0", "0:0", and "1", "01" and "1:0", are one tenant each there. A Loki tenant is a string (X-Scope-OrgID): "01" and "1" are two.
func KeyOf(signal Signal, kind, rawURL, tenant string) string {
	if signal == SignalLogs {
		if kind == "" {
			kind = DefaultLogKind()
		}
		if kind == LogStoreKindVictoriaLogs {
			tenant = victoriaTenant(tenant)
		}
	}
	return StoreKey(rawURL, tenant)
}

var victoriaTenantForm = regexp.MustCompile(`^[0-9]{1,10}(:[0-9]{1,10})?$`)

func victoriaTenant(tenant string) string {
	t := strings.TrimSpace(tenant)
	if t == "" {
		// a read with no tenant sends no header, and VictoriaLogs reads that as 0:0
		return "0:0"
	}
	if !victoriaTenantForm.MatchString(t) {
		return tenant
	}
	account, project, _ := strings.Cut(t, ":")
	a, errA := strconv.ParseUint(account, 10, 32)
	p, errP := strconv.ParseUint("0"+project, 10, 32)
	if errA != nil || errP != nil {
		return tenant
	}
	return strconv.FormatUint(a, 10) + ":" + strconv.FormatUint(p, 10)
}

// tenantSet is the tenants of a tenant setting, sorted and without repeats: "a|b" (a Mimir federation) is two.
func tenantSet(tenant string) []string {
	seen := map[string]bool{}
	var out []string
	for _, t := range strings.Split(tenant, "|") {
		t = strings.TrimSpace(t)
		if !seen[t] {
			seen[t] = true
			out = append(out, t)
		}
	}
	sort.Strings(out)
	return out
}

// sameStore says whether two StoreKeys read the same store: the same address and at least one tenant in common.
func sameStore(a, b string) bool {
	ia, ib := strings.Index(a, "|"), strings.Index(b, "|")
	if ia < 0 || ib < 0 || a[:ia] != b[:ib] {
		return false
	}
	in := map[string]bool{}
	for _, t := range strings.Split(a[ia+1:], "|") {
		in[t] = true
	}
	for _, t := range strings.Split(b[ib+1:], "|") {
		if in[t] {
			return true
		}
	}
	return false
}

// StoreUses lists where each cluster reads a store of the signal by an address: the cluster's own columns, the stores
// it registered (stores, by cluster) and, for metrics, the install-wide address a cluster with none of its own falls back
// to (installURL, installTenant). A store named as a Service is read through its own cluster's API server and is
// never shared.
func StoreUses(signal Signal, infos []Info, stores map[ID][]Store, installURL, installTenant string) []StoreUse {
	var out []StoreUse
	var labelNames string
	add := func(id ID, kind, rawURL, tenant string, hasValue bool) {
		if u := UseOf(id, signal, kind, rawURL, tenant, hasValue); u.Key != "" {
			if signal == SignalLogs {
				u.OwnName = ownLogClusterLabel(labelNames, u.Kind)
			}
			out = append(out, u)
		}
	}
	for _, info := range infos {
		labelNames = info.LabelNames
		switch signal {
		case SignalMetrics:
			switch {
			case strings.TrimSpace(info.PrometheusURL) != "":
				add(info.ID, "", info.PrometheusURL, info.PrometheusTenant, strings.TrimSpace(info.PrometheusClusterLabel) != "")
			case strings.TrimSpace(info.PrometheusService) != "":
			case strings.TrimSpace(installURL) != "":
				add(info.ID, "", installURL, installTenant, strings.TrimSpace(info.PrometheusClusterLabel) != "")
			}
		case SignalLogs:
			if raw := strings.TrimSpace(info.LogSearchURL); raw != "" {
				kind, rest := SplitLogStoreKind(raw)
				add(info.ID, kind, rest, info.LogSearchTenant, strings.TrimSpace(info.LogSearchClusterLabel) != "")
			}
		}
		for _, s := range stores[info.ID] {
			if s.Signal == signal && strings.TrimSpace(s.URL) != "" {
				add(info.ID, s.Kind, s.URL, s.Tenant, strings.TrimSpace(s.ClusterValue) != "")
			}
		}
	}
	return out
}

// SharedWith is the clusters other than u's that read the store u reads, sorted.
func SharedWith(uses []StoreUse, u StoreUse) []ID {
	seen := map[ID]bool{}
	for _, o := range uses {
		if o.Cluster != u.Cluster && o.Signal == u.Signal && sameUse(o, u) {
			seen[o.Cluster] = true
		}
	}
	out := make([]ID, 0, len(seen))
	for id := range seen {
		out = append(out, id)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// UnnamedShared says whether u names no cluster value while another cluster reads the same store.
func UnnamedShared(uses []StoreUse, u StoreUse) bool {
	return !u.Named && len(SharedWith(uses, u)) > 0
}

// NewlyRefused is the clusters that read u's store with no cluster value and that no other cluster shares it with yet:
// they are read today, and a second cluster at u's store would make each of them refused (ErrSharedStoreNoValue).
func NewlyRefused(uses []StoreUse, u StoreUse) []ID {
	seen := map[ID]bool{}
	var out []ID
	for _, o := range uses {
		if o.Cluster == u.Cluster || o.Signal != u.Signal || o.Named || seen[o.Cluster] || !sameUse(o, u) {
			continue
		}
		seen[o.Cluster] = true
		if len(SharedWith(uses, o)) == 0 {
			out = append(out, o.Cluster)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// ValueSetAt says whether cluster id gave a cluster value for the store u reads that a read does not take as a name (no
// label name carries it): the cluster is refused for want of a label name, not of a value.
func ValueSetAt(uses []StoreUse, id ID, u StoreUse) bool {
	for _, o := range uses {
		if o.Cluster == id && o.Signal == u.Signal && o.HasValue && !o.Named && sameUse(o, u) {
			return true
		}
	}
	return false
}

// InstallStores is the install-wide metrics and log stores of the chart (the services' environment).
type InstallStores struct {
	MetricsURL, MetricsTenant string
	LogsURL, LogsTenant       string
	// LogsClusters are the clusters the log store lists, each true when the list gives the cluster a value. Whether the
	// value names the cluster is LogValueNamesCluster's rule.
	LogsClusters map[ID]bool
	// LogsNoLabel is true when log search is on and the install has no cluster label name (LOG_SEARCH_LABEL_CLUSTER set
	// empty): no read of a log store names a cluster, whatever value a cluster has.
	LogsNoLabel bool
}

// InstallStoresFromEnv reads PROMETHEUS_URL, PROMETHEUS_TENANT and, with LOG_SEARCH_ENABLED, LOG_SEARCH_URL,
// LOG_SEARCH_TENANT, LOG_SEARCH_CLUSTERS and LOG_SEARCH_LABEL_CLUSTER (unset = the default label, set empty = none).
func InstallStoresFromEnv() InstallStores {
	in := InstallStores{
		MetricsURL:    strings.TrimRight(strings.TrimSpace(os.Getenv("PROMETHEUS_URL")), "/"),
		MetricsTenant: strings.TrimSpace(os.Getenv("PROMETHEUS_TENANT")),
	}
	if on, err := strconv.ParseBool(os.Getenv("LOG_SEARCH_ENABLED")); err != nil || !on {
		return in
	}
	in.LogsURL = strings.TrimRight(strings.TrimSpace(os.Getenv("LOG_SEARCH_URL")), "/")
	in.LogsTenant = strings.TrimSpace(os.Getenv("LOG_SEARCH_TENANT"))
	label, set := os.LookupEnv("LOG_SEARCH_LABEL_CLUSTER")
	hasLabel := !set || strings.TrimSpace(label) != ""
	in.LogsNoLabel = !hasLabel
	in.LogsClusters = map[ID]bool{}
	for _, part := range strings.Split(os.Getenv("LOG_SEARCH_CLUSTERS"), ",") {
		id, value, _ := strings.Cut(strings.TrimSpace(part), "=")
		if id = strings.TrimSpace(id); id != "" {
			in.LogsClusters[ID(id)] = strings.TrimSpace(value) != ""
		}
	}
	return in
}

// LogLabelNames are the four label names of a log store of which no two may be one label.
type LogLabelNames struct{ Cluster, Namespace, Pod, Container string }

// LaidOver is base with n's names laid over it, the names of n that are not empty; ok is false when the result would make
// two of the four one label, and then n's names are not taken by a read. The read side (logsearch) and the save side
// (ownLogClusterLabel) decide by this one rule.
func (n *LogNames) LaidOver(base LogLabelNames) (LogLabelNames, bool) {
	l := base
	for _, f := range []struct {
		dst *string
		v   string
	}{{&l.Cluster, n.Cluster}, {&l.Namespace, n.Namespace}, {&l.Pod, n.Pod}, {&l.Container, n.Container}} {
		if f.v != "" {
			*f.dst = f.v
		}
	}
	if l.Cluster == l.Namespace || l.Cluster == l.Pod || l.Cluster == l.Container || l.Namespace == l.Pod || l.Namespace == l.Container || l.Pod == l.Container {
		return base, false
	}
	return l, true
}

// InstallLogLabels are the label names a read of a log store of kind starts from: the install's (LOG_SEARCH_LABEL_*, unset
// = the default of Loki) for the install's kind, the defaults of the kind for the other.
func InstallLogLabels(kind string) LogLabelNames {
	if kind != DefaultLogKind() {
		if kind == LogStoreKindVictoriaLogs {
			return LogLabelNames{"k8s.cluster.name", "k8s.namespace.name", "k8s.pod.name", "k8s.container.name"}
		}
		return LogLabelNames{"k8s_cluster_name", "k8s_namespace_name", "k8s_pod_name", "k8s_container_name"}
	}
	env := func(key, def string) string {
		if v, ok := os.LookupEnv(key); ok {
			return strings.TrimSpace(v)
		}
		return def
	}
	return LogLabelNames{
		env("LOG_SEARCH_LABEL_CLUSTER", "k8s_cluster_name"), env("LOG_SEARCH_LABEL_NAMESPACE", "k8s_namespace_name"),
		env("LOG_SEARCH_LABEL_POD", "k8s_pod_name"), env("LOG_SEARCH_LABEL_CONTAINER", "k8s_container_name"),
	}
}

// ownLogClusterLabel says whether a cluster's label_names (as stored) name a cluster label for log stores of kind that a
// read takes: of the kind, with a cluster name, and not laid over the other names into a label two of them share.
func ownLogClusterLabel(labelNames, kind string) bool {
	names, _ := ParseLabelNames([]byte(labelNames))
	if names == nil || names.Logs == nil || names.Logs.Kind != kind || names.Logs.Cluster == "" {
		return false
	}
	_, ok := names.Logs.LaidOver(InstallLogLabels(kind))
	return ok
}

// LogValueNamesCluster says whether a cluster value in a log store of kind ("" = DefaultLogKind) names the cluster in a
// read of it: not when the install has no cluster label name and the store is of the install's kind, unless the cluster
// has a label name of its own for it (ownName). A store of another kind reads with the defaults of its kind.
func (in InstallStores) LogValueNamesCluster(kind string, ownName bool) bool {
	if kind == "" {
		kind = DefaultLogKind()
	}
	return !in.LogsNoLabel || kind != DefaultLogKind() || ownName
}

// LogOwnLabel is ownLogClusterLabel for the callers outside the package.
func LogOwnLabel(labelNames, kind string) bool {
	if kind == "" {
		kind = DefaultLogKind()
	}
	return ownLogClusterLabel(labelNames, kind)
}

// AddInstallLogUses adds the uses of the install-wide log store to uses: every cluster it lists is a reader of it,
// whether or not the cluster also has a store of its own (the install's store is read by ?source=install and, with
// no default store of the cluster's own, by default), since the store holds that cluster's data in any case. infos are
// the registry's clusters, whose own label names (label_names) decide whether a value names a cluster in the install's store.
func AddInstallLogUses(uses []StoreUse, in InstallStores, infos []Info) []StoreUse {
	for i := range uses {
		// the same rule as the read side's: a value with no label name to carry it is no condition on the read
		if uses[i].Signal == SignalLogs && !in.LogValueNamesCluster(uses[i].Kind, uses[i].OwnName) {
			uses[i].Named = false
		}
	}
	key := KeyOf(SignalLogs, "", in.LogsURL, in.LogsTenant)
	if key == "" {
		return uses
	}
	ids := make([]ID, 0, len(in.LogsClusters))
	for id := range in.LogsClusters {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	labelNames := map[ID]string{}
	for _, info := range infos {
		labelNames[info.ID] = info.LabelNames
	}
	for _, id := range ids {
		u := UseOf(id, SignalLogs, "", in.LogsURL, in.LogsTenant, in.LogsClusters[id])
		u.OwnName = ownLogClusterLabel(labelNames[id], u.Kind)
		// the same rule as for the clusters' own stores and the read side's
		u.Named = u.HasValue && in.LogValueNamesCluster(u.Kind, u.OwnName)
		uses = append(uses, u)
	}
	return uses
}
