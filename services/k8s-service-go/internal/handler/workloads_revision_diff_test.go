package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRevisionDiffRouteIs404WhileTheSwitchIsOff(t *testing.T) {
	t.Setenv("TIMELINE_DIFF_ENABLED", "")
	rec := httptest.NewRecorder()
	(&Handler{}).GetWorkloadRevisionDiff(rec, httptest.NewRequest(http.MethodGet, "/api/v1/namespaces/x/deployments/y/revisions/diff", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("got %d", rec.Code)
	}
}

func TestRevisionParam(t *testing.T) {
	for _, tc := range []struct {
		q    string
		want int64
		bad  bool
	}{{"", 0, false}, {"?from=3", 3, false}, {"?from=0", 0, true}, {"?from=-1", 0, true}, {"?from=x", 0, true}} {
		got, err := revisionParam(httptest.NewRequest(http.MethodGet, "/p"+tc.q, nil), "from")
		if (err != nil) != tc.bad || got != tc.want {
			t.Fatalf("%q: got %d, %v", tc.q, got, err)
		}
	}
}

func TestFeaturesNameTheDiffOnlyWhenOn(t *testing.T) {
	t.Setenv("TIMELINE_DIFF_ENABLED", "true")
	if !TimelineDiffOn() {
		t.Fatal("switch should read on")
	}
	t.Setenv("TIMELINE_DIFF_ENABLED", "no")
	if TimelineDiffOn() {
		t.Fatal("switch should read off")
	}
}
