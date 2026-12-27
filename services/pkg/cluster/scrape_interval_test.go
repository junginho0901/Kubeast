package cluster

import "testing"

func TestValidScrapeInterval(t *testing.T) {
	for _, ok := range []string{"1s", "30s", "1m", "90s", "1h"} {
		if err := ValidScrapeInterval(ok); err != nil {
			t.Errorf("%q: %v", ok, err)
		}
	}
	for _, bad := range []string{"", "0s", "1d", "2h", "1m30s", "15", "-1m", "1.5m"} {
		if ValidScrapeInterval(bad) == nil {
			t.Errorf("%q was taken", bad)
		}
	}
}
