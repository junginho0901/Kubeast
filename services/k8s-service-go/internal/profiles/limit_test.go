package profiles

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"
)

// A Pyroscope answer of more values than one answer holds is refused before it is decoded, whichever read asked.
func TestAPyroscopeAnswerOfTooManyValuesIsTooLarge(t *testing.T) {
	body := filled(`{"names":[`, `{}`, maxMarks, `]}`)
	s, _ := newTestStore(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(body)) })
	ctx, sc, from, to := context.Background(), Scope{Cluster: "c1"}, time.Now().Add(-time.Hour), time.Now()
	f := Filter{Type: "process_cpu:cpu:nanoseconds:cpu:nanoseconds"}
	for name, read := range map[string]func() error{
		"types":  func() error { _, err := s.Types(ctx, sc, from, to); return err },
		"labels": func() error { _, _, err := s.Labels(ctx, sc, "", from, to); return err },
		"values": func() error { _, _, err := s.Labels(ctx, sc, "pod", from, to); return err },
		"render": func() error { _, err := s.Render(ctx, sc, f, from, to); return err },
		"series": func() error { _, err := s.Series(ctx, sc, f, "pod", from, to); return err },
	} {
		if err := read(); !errors.Is(err, ErrTooLarge) || !strings.Contains(err.Error(), "more values than") {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestAPyroscopeTypeIDNoReadCanNameIsNotListed(t *testing.T) {
	long, fits := strings.Repeat("a", maxTypeID+1), strings.Repeat("b", maxTypeID)
	s, _ := newTestStore(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"profileTypes":[{"ID":"` + long + `"},{"ID":"` + fits + `"}]}`))
	})
	res, err := s.Types(context.Background(), Scope{Cluster: "c1"}, time.Now().Add(-time.Hour), time.Now())
	if err != nil || len(res) != 1 || res[0].ID != fits {
		t.Fatalf("%d types, %v", len(res), err)
	}
}

func TestAPyroscopeTypeWithALongFieldIsNotListed(t *testing.T) {
	long, fits := strings.Repeat("a", maxTypeID+1), strings.Repeat("b", maxTypeID)
	s, _ := newTestStore(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"profileTypes":[{"ID":"name","name":"` + long + `"},{"ID":"sample","sampleType":"` + long + `"},` +
			`{"ID":"unit","sampleUnit":"` + long + `"},{"ID":"fits","name":"` + fits + `","sampleType":"` + fits + `","sampleUnit":"` + fits + `"}]}`))
	})
	res, err := s.Types(context.Background(), Scope{Cluster: "c1"}, time.Now().Add(-time.Hour), time.Now())
	if err != nil || len(res) != 1 || res[0].ID != "fits" {
		t.Fatalf("%d types, %v", len(res), err)
	}
}

func TestTheTwoRefusalsByContentSayWhichTheyAre(t *testing.T) {
	f := newParca(t, says(`{"types":[`+strings.Repeat("{},", parcaMaxTypeMarks)+`{}]}`))
	_, err := f.s.Types(context.Background(), c1, parcaStart, parcaEnd)
	if !errors.Is(err, ErrTooLarge) || !strings.Contains(err.Error(), "too many profile types") {
		t.Fatalf("types: %v", err)
	}
	f = newParca(t, says(filled(`{"labelNames":[`, `{}`, maxMarks, `]}`)))
	_, _, err = f.s.LabelsOfType(context.Background(), c1, parcaMemory, "", parcaStart, parcaEnd)
	if !errors.Is(err, ErrTooLarge) || !strings.Contains(err.Error(), "more values than") {
		t.Fatalf("names: %v", err)
	}
}
