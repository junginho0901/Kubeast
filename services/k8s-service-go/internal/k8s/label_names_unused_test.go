package k8s

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A metrics cluster label that is a label of the namespace scope is not used, and it is said: in the bundle's build and
// on the Check row (MetricsNameNotUsed); a name that is used, and a cluster with none, say nothing.
func TestNames_MetricsNameThatIsTheNamespaceLabelIsSaidNotUsed(t *testing.T) {
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })

	info := cluster.Info{ID: "a", LabelNames: `{"metrics":{"cluster":"` + PrometheusNamespaceLabelName() + `"}}`}
	names := labelNamesOf(info, true)
	if why := metricsNameNotUsed(names); why == "" {
		t.Fatal("the namespace label was taken as the cluster label")
	}
	if !strings.Contains(buf.String(), "signal=metrics") || !strings.Contains(buf.String(), "cluster label names ignored") {
		t.Errorf("log: %q", buf.String())
	}
	if why := metricsNameNotUsed(&cluster.LabelNames{Metrics: &cluster.MetricNames{Cluster: "k8s_cluster_name"}}); why != "" {
		t.Errorf("a used name is said to be ignored: %q", why)
	}
	if metricsNameNotUsed(nil) != "" || metricsNameNotUsed(&cluster.LabelNames{}) != "" {
		t.Error("no name, a reason")
	}
	buf.Reset()
	labelNamesOf(cluster.Info{ID: "a", LabelNames: `{"metrics":{"cluster":"k8s_cluster_name"}}`}, true)
	if buf.Len() != 0 {
		t.Errorf("a used name logged %q", buf.String())
	}
}

// The refusal's cause reaches the server log once per cluster and cause, with the cluster and the error.
func TestNamesUnreadable_TheCauseIsLoggedOncePerClusterAndCause(t *testing.T) {
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })
	s := &Service{registry: failingRegistry{err: errors.New("the kubeconfig has no usable client")}}
	for i := 0; i < 3; i++ {
		if !s.NamesUnreadable(context.Background(), "a") {
			t.Fatal("not refused")
		}
	}
	if n := strings.Count(buf.String(), "cluster settings unreadable"); n != 1 || !strings.Contains(buf.String(), "cluster=a") || !strings.Contains(buf.String(), "the kubeconfig has no usable client") {
		t.Fatalf("%d lines: %q", n, buf.String())
	}
	s.NamesUnreadable(context.Background(), "b")
	if n := strings.Count(buf.String(), "cluster settings unreadable"); n != 2 {
		t.Errorf("another cluster: %d lines", n)
	}
	buf.Reset()
	(&Service{registry: failingRegistry{err: cluster.ErrNotFound}}).NamesUnreadable(context.Background(), "a")
	if buf.Len() != 0 {
		t.Errorf("an unknown cluster logged %q", buf.String())
	}
}

// A kubeconfig no client can be made from is named by a fixed text in the log, never by the error, which may quote the
// kubeconfig; two different errors of one cluster and kind are one log line and one remembered key.
func TestNamesUnreadable_TheLogNeverQuotesAKubeconfig(t *testing.T) {
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })

	const token = "FAKE-TOKEN-0123456789"
	blobs := []string{
		"apiVersion: v1\nkind: Config\nusers:\n- name: u\n  user:\n    token: " + token + "\n  : [broken",
		"apiVersion: v1\nkind: Config\nclusters: not-a-list\nusers:\n- name: u\n  user:\n    token: " + token + "-2\n",
	}
	reg := &mockRegistry{clusters: map[cluster.ID]cluster.Info{}}
	s := &Service{registry: reg}
	for i, blob := range blobs {
		reg.clusters["a"] = cluster.Info{ID: "a", Mode: cluster.ModeExternal, KubeconfigBlob: blob}
		if !s.NamesUnreadable(context.Background(), "a") {
			t.Fatalf("blob %d: not refused", i)
		}
	}
	if strings.Contains(buf.String(), "FAKE-TOKEN") {
		t.Fatalf("the log quotes the kubeconfig: %q", buf.String())
	}
	if n := strings.Count(buf.String(), "cluster settings unreadable"); n != 1 || !strings.Contains(buf.String(), "kubeconfig could not be turned into a client") {
		t.Fatalf("%d lines: %q", n, buf.String())
	}
	keys := 0
	s.unreadableWarned.Range(func(_, _ interface{}) bool { keys++; return true })
	if keys != 1 {
		t.Errorf("%d keys for one cluster and kind", keys)
	}

	// two different errors of the registry are one key too
	s2 := &Service{registry: failingRegistry{err: errors.New("db: first")}}
	s2.NamesUnreadable(context.Background(), "b")
	s2.registry = failingRegistry{err: errors.New("db: second")}
	s2.NamesUnreadable(context.Background(), "b")
	keys = 0
	s2.unreadableWarned.Range(func(_, _ interface{}) bool { keys++; return true })
	if keys != 1 {
		t.Errorf("%d keys for two errors of one cluster", keys)
	}
}

type failingRegistry struct{ err error }

func (r failingRegistry) List(context.Context) ([]cluster.Info, error)           { return nil, r.err }
func (r failingRegistry) Get(context.Context, cluster.ID) (*cluster.Info, error) { return nil, r.err }
func (r failingRegistry) Default(context.Context) (cluster.ID, error)            { return "", r.err }

// A cluster whose bundle cannot be made for a reason other than being unknown has unreadable settings; an unknown one has
// none.
func TestNamesUnreadable_OnlyABundleThatFailsToBeMade(t *testing.T) {
	s := &Service{registry: failingRegistry{err: errors.New("the database is down")}}
	if !s.NamesUnreadable(context.Background(), "a") {
		t.Error("a registry that failed was read as having no names")
	}
	s = &Service{registry: failingRegistry{err: cluster.ErrNotFound}}
	if s.NamesUnreadable(context.Background(), "a") {
		t.Error("an unknown cluster was read as unreadable")
	}
}
