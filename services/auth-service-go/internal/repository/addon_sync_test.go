package repository

import (
	"slices"
	"testing"
)

func TestSyncedAddons(t *testing.T) {
	a, b := []string{"a"}, []string{"a", "b"}
	cases := []struct {
		name            string
		stored, want    []string
		canAdd          bool
		after, withheld []string
	}{
		{"given", nil, a, true, a, nil},
		{"taken away", a, nil, true, nil, nil},
		{"one of two taken away", b, a, true, a, nil},
		{"not added to a grant that takes none", nil, a, false, nil, a},
		{"kept there while the groups still give it", a, b, false, a, []string{"b"}},
		{"taken away there too", b, nil, false, nil, nil},
		{"a name of another release goes", []string{"later"}, nil, true, nil, nil},
	}
	for _, tc := range cases {
		after, withheld := syncedAddons(tc.stored, tc.want, tc.canAdd)
		if !slices.Equal(after, tc.after) || !slices.Equal(withheld, tc.withheld) {
			t.Errorf("%s: after %v withheld %v", tc.name, after, withheld)
		}
	}
}
