package sharedwatch

import (
	"encoding/json"
	"testing"
)

// The first rows go only with the chart's firstRows on and the kind's list reads shared, and every switch that turns
// those reads back to each person, or the off list's firstRows, turns them back too.
func TestTheFirstRowsGoOnlyWhileTheKindsListReadsAreSharedAndTheyAreNotOff(t *testing.T) {
	on := listReadsOn
	on.FirstRows = true
	noFirstRows := listReadsOn
	noReads := on
	noReads.ListReads = false
	excluded := on
	excluded.ExcludeKinds, excluded.ExcludeClusters = []string{"configmaps"}, []string{"c2"}
	cases := []struct {
		name    string
		limits  Limits
		off     Off
		cluster string
		kind    string
		want    bool
	}{
		{"on, a namespaced kind", on, Off{}, "c1", "deployments", true},
		{"on, a kind of the cluster", on, Off{}, "c1", "storageclasses", true},
		{"the chart's firstRows off", noFirstRows, Off{}, "c1", "deployments", false},
		{"the chart's listReads off", noReads, Off{}, "c1", "deployments", false},
		{"a kind excluded in the chart", excluded, Off{}, "c1", "configmaps", false},
		{"a cluster excluded in the chart", excluded, Off{}, "c2", "deployments", false},
		{"the first rows off", on, Off{FirstRows: true}, "c1", "deployments", false},
		{"the list reads off", on, Off{ListReads: true}, "c1", "deployments", false},
		{"everything off", on, Off{All: true}, "c1", "deployments", false},
		{"its group off", on, Off{Groups: []string{GroupNamespaced}}, "c1", "deployments", false},
		{"its kind off", on, Off{Kinds: []string{"deployments"}}, "c1", "deployments", false},
		{"its cluster off", on, Off{Clusters: []string{"c1"}}, "c1", "deployments", false},
		{"compare mode on", on, Off{CheckFirstRows: true}, "c1", "deployments", true},
		{"not a kind of the groups", on, Off{}, "c1", "secrets", false},
		{"the nodes", on, Off{}, "c1", "nodes", false},
	}
	for _, c := range cases {
		if got := NewSnapshot(c.limits, c.off, 2).SharesFirstRows(c.cluster, c.kind); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
	if Unread(on).SharesFirstRows("c1", "deployments") {
		t.Error("an unread switch sends first rows")
	}
	var none *Snapshot
	if none.SharesFirstRows("c1", "deployments") || none.ChecksFirstRows() {
		t.Error("no switch sends or compares first rows")
	}
	// the off list's firstRows leaves the list reads and the watches shared
	if s := NewSnapshot(on, Off{FirstRows: true}, 2); !s.SharesListReads("c1", "deployments") || !s.SharesKind("c1", GroupNamespaced, "deployments") {
		t.Error("firstRows off turned the list reads or the watch off too")
	}
}

// Compare mode is on with the chart's firstRowsCheck or the off list's checkFirstRows, and only narrows what is sent.
func TestTheFirstRowsCompareModeIsTheChartsOrTheOffLists(t *testing.T) {
	on := listReadsOn
	on.FirstRows = true
	check := on
	check.FirstRowsCheck = true
	cases := []struct {
		name   string
		limits Limits
		off    Off
		want   bool
	}{
		{"neither", on, Off{}, false},
		{"the chart's", check, Off{}, true},
		{"the off list's", on, Off{CheckFirstRows: true}, true},
		{"both", check, Off{CheckFirstRows: true}, true},
	}
	for _, c := range cases {
		if got := NewSnapshot(c.limits, c.off, 2).ChecksFirstRows(); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// An off list without the two fields is the bytes it was, one written before them reads them false, and neither is a
// kind or group a reader refuses.
func TestTheOffListsFirstRowsFieldsAreFieldsOfTheirOwn(t *testing.T) {
	b, err := json.Marshal(Off{Clusters: []string{"c1"}, ListReads: true})
	if err != nil || string(b) != `{"all":false,"groups":null,"kinds":null,"clusters":["c1"],"listReads":true}` {
		t.Fatalf("an off list without the first rows' fields: %s %v", b, err)
	}
	if b, _ := json.Marshal(Off{FirstRows: true, CheckFirstRows: true}); string(b) != `{"all":false,"groups":null,"kinds":null,"clusters":null,"firstRows":true,"checkFirstRows":true}` {
		t.Fatalf("firstRows, checkFirstRows: %s", b)
	}
	var stored Off
	if err := json.Unmarshal([]byte(`{"all":false,"groups":["nodes"],"kinds":null,"clusters":null,"listReads":true}`), &stored); err != nil || stored.FirstRows || stored.CheckFirstRows {
		t.Fatalf("a list stored before the first rows' fields: %+v %v", stored, err)
	}
	if err := (Off{FirstRows: true, CheckFirstRows: true}).Check(); err != nil {
		t.Fatalf("the first rows' fields refused: %v", err)
	}
}
