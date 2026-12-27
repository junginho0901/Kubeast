package profiles

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"
)

type scopedRead func(s *Store, sc Scope, f Filter, start, end time.Time) error

// scopedReads is every read of a Store that takes a Scope, by the method it is.
var scopedReads = map[string][]scopedRead{
	"Types": {func(s *Store, sc Scope, _ Filter, start, end time.Time) error {
		_, err := s.Types(context.Background(), sc, start, end)
		return err
	}},
	"Labels": {func(s *Store, sc Scope, _ Filter, start, end time.Time) error {
		_, _, err := s.Labels(context.Background(), sc, "pod", start, end)
		return err
	}},
	"LabelsOfType": {func(s *Store, sc Scope, f Filter, start, end time.Time) error {
		_, _, err := s.LabelsOfType(context.Background(), sc, f.Type, "", start, end)
		return err
	}, func(s *Store, sc Scope, f Filter, start, end time.Time) error {
		_, _, err := s.LabelsOfType(context.Background(), sc, f.Type, "pod", start, end)
		return err
	}},
	"Top": {func(s *Store, sc Scope, f Filter, start, end time.Time) error {
		_, err := s.Top(context.Background(), sc, f, start, end, 5)
		return err
	}},
	"TopCompared": {func(s *Store, sc Scope, f Filter, start, end time.Time) error {
		_, err := s.TopCompared(context.Background(), sc, f, start, end, 5, time.Hour)
		return err
	}},
	// its own type, pod and range: the ones a flame chart takes
	"FlameChart": {func(s *Store, sc Scope, f Filter, _, end time.Time) error {
		f.Type, f.Pod = flameType, "web-0"
		_, err := s.FlameChart(context.Background(), sc, f, end.Add(-time.Minute), end)
		return err
	}},
	"Render": {func(s *Store, sc Scope, f Filter, start, end time.Time) error {
		_, err := s.Render(context.Background(), sc, f, start, end)
		return err
	}},
	"Series": {func(s *Store, sc Scope, f Filter, start, end time.Time) error {
		_, err := s.Series(context.Background(), sc, f, "pod", start, end)
		return err
	}},
}

// A new read is not held by the scope test below until it is in scopedReads.
func TestEveryReadThatTakesAScopeIsListed(t *testing.T) {
	st := reflect.TypeOf(&Store{})
	for i := range st.NumMethod() {
		m := st.Method(i)
		for j := 1; j < m.Type.NumIn(); j++ {
			if m.Type.In(j) == reflect.TypeOf(Scope{}) && scopedReads[m.Name] == nil {
				t.Errorf("%s takes a Scope and is not among the reads", m.Name)
			}
		}
	}
}

// Every kind of store keeps a read inside its cluster and namespaces: each request carries the conditions, or the read
// is refused and the store is not asked. The type list and the readiness check name no profile, Pyroscope's label list
// without a type is a read Parca cannot answer, and a flame chart one Pyroscope cannot.
func TestEveryKindKeepsTheScope(t *testing.T) {
	end := time.UnixMilli(1_800_000_000_000)
	start := end.Add(-10 * time.Minute)
	f := Filter{Type: "process_cpu:cpu:nanoseconds:cpu:nanoseconds", Service: "api"}
	for kind := range backends {
		for name, list := range scopedReads {
			if kind == KindParca && name == "Labels" {
				continue
			}
			// only Parca answers a flame chart
			if kind != KindParca && name == "FlameChart" {
				continue
			}
			for _, read := range list {
				for _, sc := range []Scope{{Cluster: "c1"}, {Cluster: "c1", Namespace: "shop"}, {Cluster: "c1", Namespaces: []string{"shop"}}} {
					var asked []string
					srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						b, _ := io.ReadAll(r.Body)
						q, _ := json.Marshal(r.URL.Query())
						asked = append(asked, r.URL.Path+" "+strings.ReplaceAll(string(q)+string(b), `\`, ``))
						_, _ = w.Write([]byte(`{}`))
					}))
					s, _ := newTestStore(t, nil)
					s.registered = srv.Client()
					s.OwnStores = func(context.Context, string) []NamedPlace {
						return []NamedPlace{{Name: "own", Default: true, Place: Place{Kind: kind, URL: srv.URL, ClusterValue: "own-value"}}}
					}
					err := read(s, sc, f, start, end)
					srv.Close()
					limited := sc.Namespace != "" || len(sc.Namespaces) > 0
					if len(asked) == 0 && (err == nil || !limited) {
						t.Errorf("%s, %s, %+v: the store was not asked: %v", kind, name, sc, err)
					}
					for _, a := range asked {
						if name == "Types" {
							break
						}
						if !strings.Contains(a, `cluster="own-value"`) || limited && !strings.Contains(a, `namespace="shop"`) && !strings.Contains(a, `namespace=~"shop"`) {
							t.Errorf("%s, %s, %+v: a read outside the scope: %s", kind, name, sc, a)
						}
					}
				}
			}
		}
	}
}
