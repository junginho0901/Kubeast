// Package profiles reads a profile store (Pyroscope's or Parca's HTTP API) for one cluster's profiles: the profile
// types, label names and values, a flame graph over a range and the top functions of it. Every read gets the cluster's
// (and, for a namespace-limited caller, the namespaces') label in its selector, and a Parca store refuses such a
// caller; the caller's own labels are equality matches on other labels only. The Pyroscope reads are written from its
// HTTP API reference (grafana.com/docs/pyroscope, reference-server-api).
package profiles

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
)

// The kinds of profile store. The install's store is a Pyroscope one.
const (
	KindPyroscope = "pyroscope"
	KindParca     = "parca"
)

// AnswerBytes is the most of a flame graph the pool answers (256 KiB); past it the deepest levels are cut.
const AnswerBytes = 256 << 10

// Config is the profile store configuration (chart features.profileStore).
type Config struct {
	Enabled    bool
	URL        string
	AuthHeader string
	// Tenant is sent as X-Scope-OrgID when set.
	Tenant string
	// ClusterLabel and NamespaceLabel are the profile labels the store's series carry.
	ClusterLabel   string
	NamespaceLabel string
	// ServiceLabel is the label a read's service is matched on.
	ServiceLabel string
	// Clusters maps a Kubeast cluster ID to the value of ClusterLabel its profiles carry.
	Clusters         map[string]string
	DefaultRange     time.Duration
	MaxRange         time.Duration
	MaxNodes         int
	Timeout          time.Duration
	PerUserPerMinute int
}

// LoadConfig reads the PROFILE_STORE_* environment.
func LoadConfig() Config {
	return Config{
		Enabled:          pkgconfig.GetEnvBool("PROFILE_STORE_ENABLED", false),
		URL:              strings.TrimRight(strings.TrimSpace(pkgconfig.GetEnv("PROFILE_STORE_URL", "")), "/"),
		AuthHeader:       pkgconfig.GetEnv("PROFILE_STORE_AUTH_HEADER", ""),
		Tenant:           strings.TrimSpace(pkgconfig.GetEnv("PROFILE_STORE_TENANT", "")),
		ClusterLabel:     pkgconfig.GetEnv("PROFILE_STORE_LABEL_CLUSTER", "cluster"),
		NamespaceLabel:   pkgconfig.GetEnv("PROFILE_STORE_LABEL_NAMESPACE", "namespace"),
		ServiceLabel:     pkgconfig.GetEnv("PROFILE_STORE_LABEL_SERVICE", "service_name"),
		Clusters:         parseClusters(pkgconfig.GetEnv("PROFILE_STORE_CLUSTERS", "")),
		DefaultRange:     envDuration("PROFILE_STORE_DEFAULT_RANGE", time.Hour),
		MaxRange:         envDuration("PROFILE_STORE_MAX_RANGE", 24*time.Hour),
		MaxNodes:         pkgconfig.GetEnvInt("PROFILE_STORE_MAX_NODES", 2048),
		Timeout:          envDuration("PROFILE_STORE_TIMEOUT", 15*time.Second),
		PerUserPerMinute: pkgconfig.GetEnvInt("PROFILE_STORE_PER_USER_PER_MINUTE", 20),
	}
}

func envDuration(key string, def time.Duration) time.Duration {
	v := strings.TrimSpace(pkgconfig.GetEnv(key, ""))
	if v == "" {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		return -1 // rejected by Validate
	}
	return d
}

func parseClusters(raw string) map[string]string {
	out := map[string]string{}
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		id, value, _ := strings.Cut(part, "=")
		out[strings.TrimSpace(id)] = strings.TrimSpace(value)
	}
	return out
}

var labelName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,99}$`)

// Validate rejects a configuration that could not read, or could read beyond one cluster's profiles. Only called when
// Enabled.
func (c Config) Validate() error {
	// no URL and no clusters: every cluster names its own store
	install := c.URL != "" || len(c.Clusters) > 0
	if install && !strings.HasPrefix(c.URL, "http://") && !strings.HasPrefix(c.URL, "https://") {
		return fmt.Errorf("PROFILE_STORE_URL must be an http(s) URL")
	}
	for name, v := range map[string]string{"cluster": c.ClusterLabel, "namespace": c.NamespaceLabel, "service": c.ServiceLabel} {
		if !labelName.MatchString(v) {
			return fmt.Errorf("profile store %s label %q is not a label name", name, v)
		}
	}
	if c.ClusterLabel == c.NamespaceLabel || c.ServiceLabel == c.ClusterLabel || c.ServiceLabel == c.NamespaceLabel {
		return fmt.Errorf("profile store cluster, namespace and service labels must differ")
	}
	if install && len(c.Clusters) == 0 {
		return fmt.Errorf("PROFILE_STORE_CLUSTERS lists no cluster (Kubeast cluster ID → value of the cluster label)")
	}
	for id, v := range c.Clusters {
		if id == "" || v == "" {
			return fmt.Errorf("PROFILE_STORE_CLUSTERS: each entry needs a cluster ID and a value (%q=%q)", id, v)
		}
	}
	if c.DefaultRange <= 0 || c.MaxRange <= 0 || c.Timeout <= 0 {
		return fmt.Errorf("PROFILE_STORE_DEFAULT_RANGE, PROFILE_STORE_MAX_RANGE and PROFILE_STORE_TIMEOUT must be positive durations")
	}
	if c.DefaultRange > c.MaxRange {
		return fmt.Errorf("PROFILE_STORE_DEFAULT_RANGE %s is longer than PROFILE_STORE_MAX_RANGE %s", c.DefaultRange, c.MaxRange)
	}
	if c.MaxNodes < 16 || c.MaxNodes > 16384 {
		return fmt.Errorf("PROFILE_STORE_MAX_NODES must be 16..16384")
	}
	if c.PerUserPerMinute < 1 {
		return fmt.Errorf("PROFILE_STORE_PER_USER_PER_MINUTE must be at least 1")
	}
	return nil
}

// ClusterIDs lists the configured clusters, sorted.
func (c Config) ClusterIDs() []string {
	ids := make([]string, 0, len(c.Clusters))
	for id := range c.Clusters {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// NormalizeRange fills and checks a window: end not in the future (default now), start default end - DefaultRange, at
// most MaxRange.
func (c Config) NormalizeRange(start, end *time.Time, now time.Time) error {
	if end.IsZero() || end.After(now) {
		*end = now
	}
	if start.IsZero() {
		*start = end.Add(-c.DefaultRange)
	}
	if !start.Before(*end) {
		return fmt.Errorf("start must be before end")
	}
	if end.Sub(*start) > c.MaxRange {
		return fmt.Errorf("the range is longer than %s", c.MaxRange)
	}
	return nil
}
