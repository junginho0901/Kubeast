package k8s

import (
	"context"
	"regexp"
	"strings"
	"testing"
	"time"
)

// The pods of a ReplicaSet whose name is too long for the API server to keep in full are matched by the part it keeps.
func TestLimitQueries_ThePodsOfALongNamedReplicaSetAreMatched(t *testing.T) {
	pattern := func(set string) *regexp.Regexp {
		q := limitQueries("shop", set, []string{"web"}, time.Hour)[0]
		i := strings.Index(q, `pod=~"`)
		rest := q[i+len(`pod=~"`):]
		return regexp.MustCompile("^(?:" + rest[:strings.Index(rest, `"`)] + ")$")
	}
	long := "a-service-with-a-name-long-enough-to-be-cut-by-the-apiserver-6d8f9c7b5"
	if len(long) < generatedNameBase+1 {
		t.Fatalf("test name is %d long", len(long))
	}
	pod := (long + "-")[:generatedNameBase] + "x7k2p"
	if len(pod) > 63 {
		t.Fatalf("pod name %q", pod)
	}
	if !pattern(long).MatchString(pod) {
		t.Errorf("the pod %q of the ReplicaSet %q is not matched", pod, long)
	}
	// a name that fits is matched as it was
	if re := pattern("web-6d8f9c7b5"); !re.MatchString("web-6d8f9c7b5-x7k2p") || re.MatchString("web-6d8f9c7b5x") || re.MatchString("web2-6d8f9c7b5-x7k2p") {
		t.Errorf("a short name is matched wrongly")
	}
	if q := limitQueries("shop", "web.v1-6d8f9c7b5", []string{"web"}, time.Hour)[0]; !strings.Contains(q, `pod=~"web[.]v1-6d8f9c7b5-[a-z0-9]+"`) {
		t.Errorf("query for a short name changed: %s", q)
	}
}

// A rollout whose two ReplicaSets have the same start of name in their pods' names (the API server cuts a long one) is not
// measured, since one query would read both revisions' pods.
func TestMarkLimitEffects_NamesCutToTheSameStartAreNotMeasured(t *testing.T) {
	for _, c := range []struct {
		deployment string
		apart      bool
	}{{strings.Repeat("a", 56), true}, {strings.Repeat("a", 57), false}, {strings.Repeat("a", 60), false}} {
		set, previous := c.deployment+"-6d8f9c7b5", c.deployment+"-7f9d8c6b4"
		if apart := podNameBase(set) != podNameBase(previous); apart != c.apart {
			t.Errorf("a deployment name of %d: names apart = %v, want %v", len(c.deployment), apart, c.apart)
		}
		if c.apart {
			continue // it would be measured, which needs a Prometheus
		}
		res := &TimelineChangesResult{Changes: []TimelineChange{{limit: &limitRef{set: set, previous: previous, containers: []string{"web"}}}}}
		(&Service{}).markLimitEffects(context.Background(), res, time.Now())
		if got := res.Changes[0].LimitEffectNotRead; !strings.Contains(got, "cut to the same start") {
			t.Errorf("a deployment name of %d: %q", len(c.deployment), got)
		}
	}
}
