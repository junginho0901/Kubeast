package profiles

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestAStoreThatStopsPartWayThroughItsAnswerIsATimeout(t *testing.T) {
	s, _ := newTestStore(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		_, _ = w.Write([]byte("{"))
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
		case <-time.After(10 * time.Second):
		}
	})
	s.install = &http.Client{Timeout: 2 * time.Second}
	end := time.Now()
	if _, err := s.Types(context.Background(), Scope{Cluster: "c1"}, end.Add(-time.Hour), end); !errors.Is(err, ErrTimeout) {
		t.Fatalf("got %v", err)
	}
}

func TestAGraphIsAskedWithTheConfiguredMaxNodes(t *testing.T) {
	var asked string
	s, _ := newTestStore(t, func(w http.ResponseWriter, r *http.Request) {
		asked = r.URL.Query().Get("maxNodes")
		_, _ = w.Write([]byte(flameJSON))
	})
	s.cfg.MaxNodes = 777
	end := time.Now()
	if _, err := s.Render(context.Background(), Scope{Cluster: "c1"}, Filter{Type: seriesType}, end.Add(-time.Hour), end); err != nil || asked != "777" {
		t.Fatalf("maxNodes %q %v", asked, err)
	}
}

// The store cut its answer at the limit, and one of the series it gave has no point in the range.
func TestSeriesSaysThereIsMoreWhenACutAnswerKeepsOnlyTheMostShown(t *testing.T) {
	s, _ := newTestStore(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		if strings.Contains(string(b), `"groupBy":[]`) {
			_, _ = w.Write([]byte(`{"series":[{"points":[{"value":100}]}]}`))
			return
		}
		series := []string{`{"labels":[{"name":"pod","value":"old"}],"points":[{"timestamp":"1","value":1}]}`}
		for i := range MaxSeriesValues {
			series = append(series, `{"labels":[{"name":"pod","value":"p`+strings.Repeat("x", i)+`"}],"points":[{"value":1}]}`)
		}
		_, _ = w.Write([]byte(`{"series":[` + strings.Join(series, ",") + `]}`))
	})
	end := time.Now()
	res, err := s.Series(context.Background(), Scope{Cluster: "c1"}, Filter{Type: seriesType}, "pod", end.Add(-time.Hour), end)
	if err != nil || len(res.Items) != MaxSeriesValues || res.More != 1 {
		t.Fatalf("%d items, more %d, %v", len(res.Items), res.More, err)
	}
}

func TestARegisteredStoreIsReadWithItsOwnClusterValueAndCredentials(t *testing.T) {
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		asked = append(asked, r.Header.Get("Authorization")+"|"+r.Header.Get("X-Scope-OrgID")+"|"+r.URL.Query().Get("query")+string(b))
		_, _ = w.Write([]byte(`{}`))
	}))
	t.Cleanup(srv.Close)
	s, _ := newTestStore(t, nil)
	s.registered = srv.Client()
	s.cfg.AuthHeader, s.cfg.Tenant = "Bearer install", "install-tenant"
	s.OwnStores = func(context.Context, string) []NamedPlace {
		return []NamedPlace{{Name: "own", Default: true, Place: Place{Kind: KindPyroscope, URL: srv.URL, AuthHeader: "Bearer own", Tenant: "own-tenant", ClusterValue: "own-value"}}}
	}
	ctx, sc, end := context.Background(), Scope{Cluster: "c1"}, time.Now()
	if _, err := s.Render(ctx, sc, Filter{Type: seriesType}, end.Add(-time.Hour), end); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.Labels(ctx, sc, "", end.Add(-time.Hour), end); err != nil {
		t.Fatal(err)
	}
	if len(asked) != 2 {
		t.Fatal(asked)
	}
	for _, a := range asked {
		if !strings.HasPrefix(a, "Bearer own|own-tenant|") || !strings.Contains(strings.ReplaceAll(a, `\`, ""), `cluster="own-value"`) {
			t.Fatal(a)
		}
	}
}

// The address passes Validate, which looks at its scheme only, but no request can be made of it.
func TestAReadThatCannotBeAskedReportsNoQuery(t *testing.T) {
	s, _ := newTestStore(t, nil)
	s.cfg.URL = "http://pyro scope:4040"
	end := time.Now()
	top, terr := s.Top(context.Background(), Scope{Cluster: "c1"}, Filter{Type: seriesType}, end.Add(-time.Hour), end, 5)
	graph, gerr := s.Render(context.Background(), Scope{Cluster: "c1"}, Filter{Type: seriesType}, end.Add(-time.Hour), end)
	if terr == nil || gerr == nil || top.EffectiveQuery != "" || graph.EffectiveQuery != "" {
		t.Fatalf("top %q %v, render %q %v", top.EffectiveQuery, terr, graph.EffectiveQuery, gerr)
	}
}
