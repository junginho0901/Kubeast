package k8s

import (
	"context"
	"net/http"
	"slices"
	"sync"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// A read of every event of the cluster asks 500 first and 2 000 after; a namespace's stays at 500.
func TestOnlyTheClustersEventsAreReadInLargerPagesAfterTheFirst(t *testing.T) {
	keptSettings(t, 32, 1<<30, time.Minute)
	events := append(windowEvents(time.Now().Truncate(time.Second)), windowEvents(time.Now().Truncate(time.Second))...)
	var mu sync.Mutex
	var later []string
	api := &windowCluster{may: func(string, string) bool { return true }, events: events, onNextPage: func(r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		later = append(later, r.URL.Query().Get("limit"))
	}}
	s, _ := api.start(t)
	for _, c := range []struct {
		namespace string
		want      []string
	}{{"", []string{"2000", "2000"}}, {"bulk", []string{"500", "500", "500", "500"}}} {
		later = nil
		timelineOf(t, s, wideCaller("a@example.com"), c.namespace)
		if !slices.Equal(later, c.want) {
			t.Errorf("namespace %q: later pages of %v, want %v", c.namespace, later, c.want)
		}
	}
}

// A yielding read gives its turn after as many objects as before: pages that count as four, after five.
func TestAYieldingReadOfLargerPagesGivesItsTurnAfterAsManyObjects(t *testing.T) {
	for _, c := range []struct{ weight, takes int }{{1, 1}, {4, 3}} {
		takes := 0
		placeTaken = func() { takes++ }
		t.Cleanup(func() { placeTaken = nil })
		ctx := yielding(context.Background())
		if c.weight > 1 {
			ctx = context.WithValue(ctx, pageWeightKey{}, c.weight)
		}
		pages := 0
		err := eachPage(ctx, metav1.ListOptions{}, func(metav1.ListOptions) (*metav1.ListMeta, error) {
			pages++
			meta := &metav1.ListMeta{}
			if pages < 12 {
				meta.Continue = "more"
			}
			return meta, nil
		}, func(*metav1.ListMeta) {})
		if err != nil || pages != 12 || takes != c.takes {
			t.Errorf("weight %d: %d places taken over %d pages, want %d: %v", c.weight, takes, pages, c.takes, err)
		}
	}
}
