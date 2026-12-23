package k8s

import (
	"math/rand"
	"reflect"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/labels"
)

// The cards count what the search and the label selector kept (the namespaces are the rows given), and the state is the one
// condition they leave out: a card's number is the number of rows its press leaves, whatever else is typed.
func TestPodCardsFollowTheSearchAndTheLabelSelector(t *testing.T) {
	rng := rand.New(rand.NewSource(11))
	in := newInterner()
	var rows []*podRow
	for i := 0; i < 600; i++ {
		var r *podRow
		if i%2 == 0 {
			r = toPodRow(randomPod(rng, i), in)
		} else {
			r = toPodRow(randomPrintPod(rng, i), in)
		}
		if i%3 == 0 {
			r.labels = "app\x1fweb"
		} else {
			r.labels = "app\x1fdb"
		}
		rows = append(rows, r)
	}
	sel, err := labels.Parse("app=web")
	if err != nil {
		t.Fatal(err)
	}
	queries := []PodPageQuery{
		{},
		{Search: "1"},
		{LabelSelector: sel, LabelSelectorText: "app=web"},
		{Search: "2", LabelSelector: sel, LabelSelectorText: "app=web"},
	}
	var totals []int
	for _, q := range queries {
		q.Limit = 1
		base := buildPodPage(rows, q, time.Now())
		totals = append(totals, base.Stats.Total)
		// the cards count the rows the search and the selector kept, which are the rows the page totals
		if base.Stats.Total != base.Total {
			t.Errorf("%+v: the cards count %d rows, the page lists %d", q.Search, base.Stats.Total, base.Total)
		}
		cards := map[string]int{
			"ready": base.Stats.Ready, "not_ready": base.Stats.NotReady, "pending": base.Stats.Pending, "completed": base.Stats.Completed,
			"terminating": base.Stats.Terminating, "error": base.Stats.Error, "restarted": base.Stats.Restarted,
		}
		for _, state := range PodStateNames {
			q.State = state
			page := buildPodPage(rows, q, time.Now())
			if page.Total != cards[state] {
				t.Errorf("search %q selector %q: %s lists %d rows, its card says %d", q.Search, q.LabelSelectorText, state, page.Total, cards[state])
			}
			if !reflect.DeepEqual(page.Stats, base.Stats) {
				t.Errorf("search %q: pressing %s changed the cards", q.Search, state)
			}
		}
	}
	// the typed conditions narrow the cards: each query below the first keeps fewer rows
	if !(totals[0] > totals[1] && totals[0] > totals[2] && totals[3] < totals[2]) {
		t.Errorf("the cards did not follow the conditions: %v", totals)
	}
}

// Two queries that differ only in the search, the selector or the state are two answers, so a card number is never served
// to a caller who asked another question.
func TestPodPageShareKeyKeepsTheCardConditionsApart(t *testing.T) {
	set := &podRowSet{revision: "r"}
	sel, _ := labels.Parse("app=web")
	keys := map[string]string{}
	for name, q := range map[string]PodPageQuery{
		"none":     {},
		"search":   {Search: "web"},
		"selector": {LabelSelector: sel, LabelSelectorText: "app=web"},
		"state":    {State: "error"},
	} {
		text, _ := podPageShareKey(set, q).text()
		if other, dup := keys[text]; dup {
			t.Errorf("%s and %s share one key", name, other)
		}
		keys[text] = name
	}
}
