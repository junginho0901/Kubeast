package logsearch

import (
	"context"
	"errors"
	"testing"
	"time"
)

// A cluster whose settings could not be read is refused by every read of its logs, and the store is asked nothing: its
// names are not known, so the installation's are not used in their place.
func TestNamesUnreadable_EveryReadIsRefusedAndTheStoreIsNotAsked(t *testing.T) {
	for name, read := range namesReads {
		if name == "status" {
			continue
		}
		t.Run(name, func(t *testing.T) {
			rec := &lokiRecorder{}
			srv := lokiStandIn(t, rec)
			s := namesSearcher(t, srv.URL, nil, nil)
			s.NamesUnreadable = func(_ context.Context, id string) bool { return id == "self" }
			if _, err := read(s); !errors.Is(err, ErrNamesUnreadable) || errors.Is(err, ErrNotConfigured) {
				t.Fatalf("err = %v", err)
			}
			if got := rec.take(); len(got) != 0 {
				t.Fatalf("the store was asked: %+v", got)
			}
		})
	}
	// the reads that are not in namesReads: the pattern samples and the three window reads
	w := WindowRequest{Cluster: "self", Namespace: "apps", Now: [2]time.Time{namesStart, namesEnd}, Before: [2]time.Time{namesStart.Add(-time.Hour), namesStart}}
	for name, read := range map[string]func(s *Searcher) error{
		"pattern samples": func(s *Searcher) error {
			_, _, err := s.PatternSamples(context.Background(), QueryRequest{Cluster: "self", Namespace: "apps", Query: `{k8s_container_name="app"}`, Start: namesStart, End: namesEnd})
			return err
		},
		"window totals": func(s *Searcher) error { _, _, _, err := s.WindowTotals(context.Background(), w); return err },
		"window shapes": func(s *Searcher) error { _, _, err := s.WindowShapes(context.Background(), w); return err },
		"window counts": func(s *Searcher) error { _, _, _, err := s.WindowCounts(context.Background(), w); return err },
	} {
		t.Run(name, func(t *testing.T) {
			rec := &lokiRecorder{}
			srv := lokiStandIn(t, rec)
			s := namesSearcher(t, srv.URL, nil, nil)
			s.NamesUnreadable = func(_ context.Context, id string) bool { return id == "self" }
			if err := read(s); !errors.Is(err, ErrNamesUnreadable) || errors.Is(err, ErrNotConfigured) {
				t.Fatalf("err = %v", err)
			}
			if got := rec.take(); len(got) != 0 {
				t.Fatalf("the store was asked: %+v", got)
			}
		})
	}
	rec := &lokiRecorder{}
	srv := lokiStandIn(t, rec)
	s := namesSearcher(t, srv.URL, nil, nil)
	s.NamesUnreadable = func(context.Context, string) bool { return true }
	if _, err := s.NameProbe(context.Background(), "self", namesStart, namesEnd); !errors.Is(err, ErrNamesUnreadable) {
		t.Fatalf("name probe: %v", err)
	}
}

// With the hook false or not set, every read is the bytes it was.
func TestNamesUnreadable_ReadableOrNoHookIsTheBytesItWas(t *testing.T) {
	none := func(context.Context, string) bool { return false }
	for name, read := range namesReads {
		t.Run(name, func(t *testing.T) {
			want, _ := runNames(t, read, nil, nil)
			got, _ := runNames(t, func(s *Searcher) (interface{}, error) { s.NamesUnreadable = none; return read(s) }, nil, nil)
			if got != want {
				t.Fatalf("differs\n got: %s\nwant: %s", got, want)
			}
		})
	}
}
