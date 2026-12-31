package auth

import (
	"testing"
	"time"
)

// What cannot be trusted is not known, and nothing else in the token stands in for it.
func TestProvedAtOfAToken(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	at := func(d time.Duration) float64 { return float64(now.Add(d).Unix()) }
	for name, c := range map[string]struct {
		claim any
		want  int64
	}{
		"an hour ago":      {at(-time.Hour), now.Add(-time.Hour).Unix()},
		"30 seconds ahead": {at(30 * time.Second), now.Unix()},
		"60 seconds ahead": {at(60 * time.Second), now.Unix()},
		"61 seconds ahead": {at(61 * time.Second), 0},
		"an hour ahead":    {at(time.Hour), 0},
		"a string":         {"1800000000", 0},
		"zero":             {float64(0), 0},
		"negative":         {float64(-1), 0},
		"null":             {nil, 0},
	} {
		claims := map[string]any{ProvedAtClaim: c.claim, "iat": at(0), "auth_time": at(0)}
		if got := ProvedAt(claims, now); got != c.want {
			t.Errorf("%s: %d, want %d", name, got, c.want)
		}
	}
	if got := ProvedAt(map[string]any{"iat": at(0), "auth_time": at(0)}, now); got != 0 {
		t.Errorf("no claim: %d", got)
	}
}
