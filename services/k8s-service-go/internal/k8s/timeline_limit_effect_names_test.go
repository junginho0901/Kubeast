package k8s

import (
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
