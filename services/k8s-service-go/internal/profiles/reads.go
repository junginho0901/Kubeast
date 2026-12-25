package profiles

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"time"
)

// ProfileType is one profile type the store holds.
type ProfileType struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	SampleType string `json:"sampleType,omitempty"`
	SampleUnit string `json:"sampleUnit,omitempty"`
}

// unsent is a read whose request could not be made: no query was asked, so none is reported.
type unsent struct{ error }

// open is the one way to a backend that reads profiles: with it come the conditions of the scope and the filter, or the
// refusal of either.
func (s *Store) open(ctx context.Context, sc Scope, f Filter) (backend, []string, error) {
	rd, err := s.readerFor(ctx, sc)
	if err != nil {
		return nil, nil, err
	}
	matchers, err := s.matchersOf(rd, sc, f)
	if err != nil {
		return nil, nil, err
	}
	return backends[rd.kind](rd), matchers, nil
}

// Types lists the profile types of the scope's profiles in a range.
func (s *Store) Types(ctx context.Context, sc Scope, start, end time.Time) ([]ProfileType, error) {
	b, _, err := s.open(ctx, sc, Filter{})
	if err != nil {
		return nil, err
	}
	res, err := b.types(ctx, start, end)
	if err != nil {
		return nil, err
	}
	sort.Slice(res, func(i, j int) bool { return res[i].ID < res[j].ID })
	return res, nil
}

// Labels lists the label names of the scope's profiles, or with label set that label's values (at most 500, sorted);
// cut says the store holds more.
func (s *Store) Labels(ctx context.Context, sc Scope, label string, start, end time.Time) (names []string, cut bool, err error) {
	return s.LabelsOfType(ctx, sc, "", label, start, end)
}

// LabelsOfType is Labels for a read of profile type typeID, "" where the read names none; a Parca store needs one.
func (s *Store) LabelsOfType(ctx context.Context, sc Scope, typeID, label string, start, end time.Time) (names []string, cut bool, err error) {
	if label != "" && !labelName.MatchString(label) {
		return nil, false, fmt.Errorf("%w: label %q", ErrInvalidRequest, label)
	}
	b, matchers, err := s.open(ctx, sc, Filter{})
	if err != nil {
		return nil, false, err
	}
	return listLabels(ctx, b, matchers, typeID, label, start, end)
}

// listLabels is the label names, or a label's values, under the conditions of matchers.
func listLabels(ctx context.Context, b backend, matchers []string, typeID, label string, start, end time.Time) (names []string, cut bool, err error) {
	var values []string
	if label == "" {
		values, err = b.labelNames(ctx, matchers, typeID, start, end)
	} else {
		values, err = b.labelValues(ctx, matchers, typeID, label, start, end)
	}
	if err != nil {
		return nil, false, err
	}
	sort.Strings(values)
	if len(values) > maxListValues {
		values, cut = values[:maxListValues], true
	}
	if values == nil {
		values = []string{}
	}
	return values, cut, nil
}

// Ready asks whether the store answers; true with no error when it does.
func (s *Store) Ready(ctx context.Context, id string) error {
	rd, err := s.at(ctx, id)
	if err != nil {
		return err
	}
	return backends[rd.kind](rd).ready(ctx)
}

// fetch reads the flame graph of a type and selector over a range from the store.
func (s *Store) fetch(ctx context.Context, sc Scope, f Filter, start, end time.Time, exact bool) (flamebearer, bool, string, error) {
	if err := CheckType(f.Type); err != nil {
		return flamebearer{}, false, "", err
	}
	b, matchers, err := s.open(ctx, sc, f)
	if err != nil {
		return flamebearer{}, false, "", err
	}
	fb, cut, err := b.flame(ctx, matchers, f.Type, start, end, s.cfg.MaxNodes, exact)
	var u unsent
	if errors.As(err, &u) {
		return flamebearer{}, false, "", u.error
	}
	return fb, cut, f.Type + selectorText(matchers), err
}
