package cluster

import (
	"errors"
	"reflect"
	"testing"
)

func TestPickStore(t *testing.T) {
	stores := []Store{
		{Signal: SignalLogs, Name: "vl-main", Kind: "victorialogs"},
		{Signal: SignalLogs, Name: "app", Kind: "loki", IsDefault: true},
		{Signal: SignalLogs, Name: "audit", Kind: "loki"},
		{Signal: SignalTraces, Name: "jaeger", Kind: "jaeger"},
		{Signal: SignalTraces, Name: "tempo", Kind: "tempo"},
	}
	kind := func(k string) func(Store) bool { return func(s Store) bool { return s.Kind == k } }
	cases := []struct {
		name    string
		signal  Signal
		source  string
		accepts func(Store) bool
		want    string
		found   bool
		err     error
	}{
		{"default of the signal", SignalLogs, "", nil, "app", true, nil},
		{"default that does not accept falls to the first that does", SignalLogs, "", kind("victorialogs"), "vl-main", true, nil},
		{"first by name when no default accepts", SignalTraces, "", kind("tempo"), "tempo", true, nil},
		{"first by name, not by insertion", SignalTraces, "", nil, "jaeger", true, nil},
		{"none accepts", SignalTraces, "", kind("victoriatraces"), "", false, nil},
		{"named", SignalLogs, "audit", nil, "audit", true, nil},
		{"named that the language does not fit stays named", SignalLogs, "audit", kind("victorialogs"), "audit", true, nil},
		{"named in the other signal is missing", SignalTraces, "audit", nil, "", false, ErrSourceMissing},
		{"named but not there", SignalLogs, "nope", nil, "", false, ErrSourceMissing},
	}
	for _, c := range cases {
		got, found, err := PickStore(stores, c.signal, c.source, c.accepts)
		if !errors.Is(err, c.err) || found != c.found || got.Name != c.want {
			t.Errorf("%s: got %q found=%v err=%v, want %q found=%v err=%v", c.name, got.Name, found, err, c.want, c.found, c.err)
		}
	}
	if got := StoreNames(stores, SignalLogs); !reflect.DeepEqual(got, []string{"app", "audit", "vl-main"}) {
		t.Errorf("StoreNames = %v", got)
	}
	if _, found, err := PickStore(nil, SignalLogs, "", nil); found || err != nil {
		t.Errorf("no stores: found=%v err=%v", found, err)
	}
}
