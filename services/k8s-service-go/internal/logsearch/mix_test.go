package logsearch

import (
	"context"
	"errors"
	"net/http"
	"reflect"
	"testing"
	"time"
)

// A deployment whose default is one kind with a cluster that names the other: every read of each cluster goes to a store
// of that cluster's kind and to no other.

var mixEnd = time.Date(2026, 12, 8, 1, 0, 0, 0, time.UTC)

type mixFixture struct {
	loki   *lokiRecorder
	vl     *vlStandIn
	s      *Searcher
	lokiID string
	vlID   string
}

func mixVLAnswer(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case vlFieldValuesPath, vlFieldNamesPath:
		_, _ = w.Write([]byte(`{"values":[{"value":"apps","hits":1}]}`))
	default:
		_, _ = w.Write([]byte(lineJSON(mixEnd.Add(-time.Minute), "hello")))
	}
}

// lokiDefault: the deployment's Backend is loki and cluster "vlc" names a VictoriaLogs store.
func lokiDefault(t *testing.T) *mixFixture {
	t.Helper()
	f := &mixFixture{loki: &lokiRecorder{}, lokiID: "self", vlID: "vlc"}
	srv := lokiStandIn(t, f.loki)
	f.vl = newVLStandIn(t, mixVLAnswer)
	f.s = goldenSearcher(t, srv.URL, nil)
	f.s.OwnStore = func(_ context.Context, id string) *Store {
		if id == "vlc" {
			return &Store{URL: f.vl.srv.URL, Kind: "victorialogs", Tenant: "12:34", ClusterLabel: "kubeast-vl"}
		}
		return nil
	}
	return f
}

// vlDefault: the deployment's Backend is victorialogs and cluster "lokic" names a Loki store.
func vlDefault(t *testing.T) *mixFixture {
	t.Helper()
	f := &mixFixture{loki: &lokiRecorder{}, lokiID: "lokic", vlID: "self"}
	lsrv := lokiStandIn(t, f.loki)
	f.vl = newVLStandIn(t, mixVLAnswer)
	f.s = f.vl.searcher(t, nil)
	f.s.OwnStore = func(_ context.Context, id string) *Store {
		if id == "lokic" {
			return &Store{URL: lsrv.URL, Kind: "loki", Tenant: "team-a", ClusterLabel: "kubeast-loki"}
		}
		return nil
	}
	return f
}

func (f *mixFixture) counts() (loki, vl int) {
	loki = len(f.loki.take())
	f.vl.mu.Lock()
	vl = len(f.vl.seen)
	f.vl.seen = nil
	f.vl.mu.Unlock()
	return loki, vl
}

func TestMixedInstallsSendEachClustersReadsToItsOwnKindOnly(t *testing.T) {
	ctx := context.Background()
	for name, mk := range map[string]func(*testing.T) *mixFixture{"loki default": lokiDefault, "victorialogs default": vlDefault} {
		t.Run(name, func(t *testing.T) {
			f := mk(t)
			req := func(id string) Request {
				return Request{Cluster: id, Namespace: "apps", Start: mixEnd.Add(-time.Hour), End: mixEnd, Limit: 10}
			}
			q := func(id string) QueryRequest {
				return QueryRequest{Cluster: id, Namespace: "apps", Query: `{k8s_pod_name="web-0"}`, Start: mixEnd.Add(-time.Hour), End: mixEnd, Limit: 10}
			}
			reads := map[string]func(id string) error{
				"search": func(id string) error { _, err := f.s.Search(ctx, req(id)); return err },
				"labels": func(id string) error {
					_, err := f.s.Labels(ctx, LabelsRequest{Cluster: id, Namespace: "apps", Start: mixEnd.Add(-time.Hour), End: mixEnd})
					return err
				},
				"status": func(id string) error { f.s.Status(ctx, id); return nil },
			}
			for rname, read := range reads {
				_ = f.loki.take()
				f.vl.mu.Lock()
				f.vl.seen = nil
				f.vl.mu.Unlock()
				if err := read(f.lokiID); err != nil {
					t.Fatalf("%s on the Loki cluster: %v", rname, err)
				}
				if l, v := f.counts(); l == 0 || v != 0 {
					t.Errorf("%s on the Loki cluster: %d Loki requests, %d VictoriaLogs requests", rname, l, v)
				}
				if err := read(f.vlID); err != nil {
					t.Fatalf("%s on the VictoriaLogs cluster: %v", rname, err)
				}
				if l, v := f.counts(); l != 0 || v == 0 {
					t.Errorf("%s on the VictoriaLogs cluster: %d Loki requests, %d VictoriaLogs requests", rname, l, v)
				}
			}
			// a query written by hand goes the same way (the Loki side takes LogQL)
			if _, err := f.s.Query(ctx, q(f.lokiID)); err != nil {
				t.Fatalf("query on the Loki cluster: %v", err)
			}
			if l, v := f.counts(); l == 0 || v != 0 {
				t.Errorf("query on the Loki cluster: %d, %d", l, v)
			}
			if _, err := f.s.Patterns(ctx, q(f.lokiID)); err != nil {
				t.Fatalf("patterns on the Loki cluster: %v", err)
			}
			if l, v := f.counts(); l == 0 || v != 0 {
				t.Errorf("patterns on the Loki cluster: %d, %d", l, v)
			}
			_, _ = f.s.Query(ctx, q(f.vlID))
			if l, v := f.counts(); l != 0 || v == 0 {
				t.Errorf("query on the VictoriaLogs cluster: %d, %d", l, v)
			}
		})
	}
}

func TestMixedInstallsNameTheKindWhereTheRulesSay(t *testing.T) {
	ctx := context.Background()
	f := lokiDefault(t)
	if got := []string{f.s.Kind(ctx, "self"), f.s.Kind(ctx, "vlc"), f.s.Kind(ctx, "nobody")}; !reflect.DeepEqual(got, []string{"loki", "victorialogs", "loki"}) {
		t.Errorf("kinds %v", got)
	}
	if got := []string{f.s.BackendOf(ctx, "self"), f.s.BackendOf(ctx, "vlc")}; !reflect.DeepEqual(got, []string{"", "victorialogs"}) {
		t.Errorf("a Loki default names no kind for a Loki cluster: %v", got)
	}
	res, err := f.s.Search(ctx, Request{Cluster: "self", Start: mixEnd.Add(-time.Hour), End: mixEnd, Limit: 10})
	if err != nil || res.Backend != "" {
		t.Errorf("Loki cluster of a Loki default: backend %q, %v", res.Backend, err)
	}
	res, err = f.s.Search(ctx, Request{Cluster: "vlc", Start: mixEnd.Add(-time.Hour), End: mixEnd, Limit: 10})
	if err != nil || res.Backend != "victorialogs" {
		t.Errorf("VictoriaLogs cluster of a Loki default: backend %q, %v", res.Backend, err)
	}
	if c := f.s.ConfigOf(ctx, "vlc"); !c.VictoriaLogs() || c.Labels.Namespace != "k8s.namespace.name" || c.QueryMaxBytes != 0 {
		t.Errorf("config of the VictoriaLogs cluster %+v", c)
	}
	if c := f.s.ConfigOf(ctx, "self"); c.VictoriaLogs() || c.Labels.Namespace != "k8s_namespace_name" {
		t.Errorf("config of the Loki cluster %+v", c)
	}

	g := vlDefault(t)
	if got := []string{g.s.BackendOf(ctx, "self"), g.s.BackendOf(ctx, "lokic")}; !reflect.DeepEqual(got, []string{"victorialogs", "loki"}) {
		t.Errorf("a VictoriaLogs default names the kind of each: %v", got)
	}
	res, err = g.s.Search(ctx, Request{Cluster: "lokic", Start: mixEnd.Add(-time.Hour), End: mixEnd, Limit: 10})
	if err != nil || res.Backend != "loki" {
		t.Errorf("Loki cluster of a VictoriaLogs default: backend %q, %v", res.Backend, err)
	}
	if c := g.s.ConfigOf(ctx, "lokic"); c.VictoriaLogs() || c.Labels.Namespace != "k8s_namespace_name" || c.Labels.Cluster != "k8s_cluster_name" || c.Labels.PodInMetadata {
		t.Errorf("config of the Loki cluster %+v", c)
	}
}

func TestLabelNamesAreCheckedAsTheClustersKind(t *testing.T) {
	ctx := context.Background()
	for name, c := range map[string]struct {
		mk        func(*testing.T) *mixFixture
		id, label string
		refused   bool
	}{
		"dots on the VictoriaLogs cluster of a Loki default": {lokiDefault, "vlc", "k8s.namespace.name", false},
		"dots on the Loki cluster of a Loki default":         {lokiDefault, "self", "k8s.namespace.name", true},
		"dots on the Loki cluster of a VictoriaLogs default": {vlDefault, "lokic", "k8s.namespace.name", true},
		"dots on the VictoriaLogs cluster of its default":    {vlDefault, "self", "k8s.namespace.name", false},
	} {
		t.Run(name, func(t *testing.T) {
			f := c.mk(t)
			_, err := f.s.Labels(ctx, LabelsRequest{Cluster: c.id, Namespace: "apps", Label: c.label, Start: mixEnd.Add(-time.Hour), End: mixEnd})
			if c.refused {
				if !errors.Is(err, ErrInvalidLogQL) {
					t.Fatalf("err %v", err)
				}
				if l, v := f.counts(); l != 0 || v != 0 {
					t.Errorf("a refused name sent %d and %d requests", l, v)
				}
			} else if err != nil {
				t.Fatalf("err %v", err)
			}
		})
	}
}

func TestVolumeAndWindowReadsFollowTheClustersKind(t *testing.T) {
	ctx := context.Background()
	f := vlDefault(t)
	q := QueryRequest{Cluster: "lokic", Namespace: "apps", Query: `{k8s_pod_name="web-0"}`, Start: mixEnd.Add(-time.Hour), End: mixEnd}
	if v, _, err := f.s.Estimate(ctx, q); err != nil || v.Bytes == 0 {
		t.Errorf("estimate on the Loki cluster of a VictoriaLogs default: %+v, %v", v, err)
	}
	if _, _, err := f.s.PatternSamples(ctx, q); err != nil {
		t.Errorf("pattern samples on the Loki cluster: %v", err)
	}
	if _, v := f.counts(); v != 0 {
		t.Errorf("the VictoriaLogs store was asked %d times for a Loki cluster", v)
	}
	w := WindowRequest{Cluster: "lokic", Namespace: "apps", Now: [2]time.Time{mixEnd.Add(-time.Hour), mixEnd}, Before: [2]time.Time{mixEnd.Add(-2 * time.Hour), mixEnd.Add(-time.Hour)}}
	if _, _, _, err := f.s.WindowTotals(ctx, w); !errors.Is(err, ErrNotServed) {
		t.Errorf("window totals on the Loki cluster: %v", err)
	}
	w.Cluster = "self"
	if _, _, _, err := f.s.WindowTotals(ctx, w); err != nil {
		t.Errorf("window totals on the VictoriaLogs cluster: %v", err)
	}
	if l, _ := f.counts(); l != 0 {
		t.Errorf("the Loki store was asked %d times", l)
	}

	g := lokiDefault(t)
	q.Cluster = "vlc"
	if _, _, err := g.s.Estimate(ctx, q); !errors.Is(err, ErrNotServed) {
		t.Errorf("estimate on the VictoriaLogs cluster of a Loki default: %v", err)
	}
	if _, _, err := g.s.PatternSamples(ctx, q); !errors.Is(err, ErrNotServed) {
		t.Errorf("pattern samples on the VictoriaLogs cluster: %v", err)
	}
	if l, v := g.counts(); l != 0 || v != 0 {
		t.Errorf("a read not served sent %d and %d requests", l, v)
	}
}

// The Loki cluster of a VictoriaLogs default reads as the Loki cluster of a Loki default does: same requests.
func TestALokiClusterOfAMixedInstallSendsTheBytesOfAPlainLokiInstall(t *testing.T) {
	ctx := context.Background()
	req := Request{Cluster: "lokic", Namespace: "apps", Text: "boom", Start: mixEnd.Add(-time.Hour), End: mixEnd, Limit: 10}

	f := vlDefault(t)
	if _, err := f.s.Search(ctx, req); err != nil {
		t.Fatal(err)
	}
	mixed := f.loki.take()

	rec := &lokiRecorder{}
	srv := lokiStandIn(t, rec)
	plain := goldenSearcher(t, "http://loki.invalid:3100", nil)
	plain.OwnStore = func(_ context.Context, id string) *Store {
		return &Store{URL: srv.URL, Tenant: "team-a", ClusterLabel: "kubeast-loki"}
	}
	if _, err := plain.Search(ctx, req); err != nil {
		t.Fatal(err)
	}
	if want := rec.take(); !reflect.DeepEqual(mixed, want) {
		t.Errorf("mixed %+v, plain %+v", mixed, want)
	}
}

// The status of a Loki cluster names its kind where the deployment's default is VictoriaLogs, as every other answer does,
// and names nothing where the deployment is Loki's alone (the golden bytes).
func TestStatusNamesTheBackendOfALokiClusterInAVictoriaLogsInstall(t *testing.T) {
	ctx := context.Background()
	f := vlDefault(t)
	if st := f.s.Status(ctx, f.lokiID); st["backend"] != "loki" {
		t.Errorf("loki cluster in a victorialogs install: %v", st["backend"])
	}
	if st := f.s.Status(ctx, f.vlID); st["backend"] != "victorialogs" {
		t.Errorf("victorialogs cluster: %v", st["backend"])
	}
	g := lokiDefault(t)
	if st := g.s.Status(ctx, g.lokiID); st["backend"] != nil {
		t.Errorf("loki-only status names a backend: %v", st["backend"])
	}
}
