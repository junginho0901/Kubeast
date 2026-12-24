package k8s

import (
	"context"
	"math/rand"
	"reflect"
	"strings"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/client-go/kubernetes/fake"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// Several namespaces are one page of the rows of each, the cards counting only them, and the same choice in another
// order is the same decision, the same key and the same answer.
func TestGetPodPage_SeveralNamespaces(t *testing.T) {
	ctx := context.Background()
	s, _, _ := pageBundle(t, fake.NewSimpleClientset(pagePods()...), func(string) bool { return true })
	p, err := answerOf[PodPage](s.GetPodPageJSON(ctx, PodPageQuery{Namespaces: []string{"c", "a"}, Limit: 50}))
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"a/p1", "a/p2", "c/p4"}; !reflect.DeepEqual(names(p), want) || p.Stats.Total != 3 || p.Total != 3 {
		t.Fatalf("a and c: %v %+v", names(p), p.Stats)
	}
	if len(p.Filters.Namespaces) != 2 {
		t.Fatalf("the page does not say which namespaces it kept: %+v", p.Filters)
	}
	set := &podRowSet{revision: "r", namespaces: []string{"a", "c"}}
	one, _ := podPageShareKey(set, PodPageQuery{Namespaces: []string{"a", "c"}}).text()
	other, _ := podPageShareKey(set, PodPageQuery{Namespaces: []string{"c", "a"}}).text()
	if one != other {
		t.Errorf("a,c and c,a are two answers:\n%s\n%s", one, other)
	}
}

// A namespace the caller may not list is a refusal that names it, never a page without it; so is one outside a grant.
func TestGetPodPage_SeveralNamespacesNameWhatTheCallerMayNotRead(t *testing.T) {
	ctx := context.Background()
	s, _, _ := pageBundle(t, fake.NewSimpleClientset(pagePods()...), func(ns string) bool { return ns == "a" || ns == "b" })
	_, err := s.GetPodPageJSON(ctx, PodPageQuery{Namespaces: []string{"a", "b", "c"}, Limit: 50})
	if !apierrors.IsForbidden(err) || !strings.Contains(err.Error(), "c") || strings.Contains(err.Error(), "namespaces a") {
		t.Fatalf("a, b and c with c refused: %v", err)
	}
	if p, err := answerOf[PodPage](s.GetPodPageJSON(ctx, PodPageQuery{Namespaces: []string{"a", "b"}, Limit: 50})); err != nil || len(p.Items) != 3 {
		t.Fatalf("a and b: %v %v", p, err)
	}

	scoped := auth.WithPayload(ctx, auth.TokenPayload{UserID: "u1", Namespaces: map[string][]string{"default": {"a", "b"}}})
	_, err = s.GetPodPageJSON(scoped, PodPageQuery{Namespaces: []string{"a", "c"}, Limit: 50})
	if !apierrors.IsForbidden(err) || !strings.Contains(err.Error(), "c") {
		t.Fatalf("a grant of a and b asked for a and c: %v", err)
	}
	if p, err := answerOf[PodPage](s.GetPodPageJSON(scoped, PodPageQuery{Namespaces: []string{"b", "a"}, Limit: 50})); err != nil || len(p.Items) != 3 {
		t.Fatalf("a grant of a and b asked for both: %v %v", p, err)
	}
}

// The state filter lists the rows of one card: its count is the card's number, the six states add up to the total, and
// Restarted overlaps them.
func TestPodState_TheCardAndTheRowsItListsAreTheSame(t *testing.T) {
	rng := rand.New(rand.NewSource(7))
	in := newInterner()
	var rows []*podRow
	for i := 0; i < 2000; i++ {
		if i%2 == 0 {
			rows = append(rows, toPodRow(randomPod(rng, i), in))
		} else {
			rows = append(rows, toPodRow(randomPrintPod(rng, i), in))
		}
	}
	all := buildPodPage(rows, PodPageQuery{Limit: 1}, time.Now())
	cards := map[string]int{
		"ready": all.Stats.Ready, "not_ready": all.Stats.NotReady, "pending": all.Stats.Pending, "completed": all.Stats.Completed,
		"terminating": all.Stats.Terminating, "error": all.Stats.Error, "restarted": all.Stats.Restarted,
	}
	sum := 0
	for _, state := range PodStateNames {
		page := buildPodPage(rows, PodPageQuery{State: state, Limit: 1}, time.Now())
		if page.Total != cards[state] {
			t.Errorf("%s lists %d rows, its card says %d", state, page.Total, cards[state])
		}
		if !reflect.DeepEqual(page.Stats, all.Stats) {
			t.Errorf("%s: the cards count after the filter", state)
		}
		if state != "restarted" {
			sum += page.Total
		}
	}
	if sum != len(rows) {
		t.Errorf("the six states hold %d of %d pods", sum, len(rows))
	}
}
