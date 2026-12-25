package config

import "testing"

func TestAlertingMode(t *testing.T) {
	for in, want := range map[string]string{"": "a", "a": "a", "b": "b", " c ": "c", "d": "a", "B": "a"} {
		if got := AlertingMode(in); got != want {
			t.Errorf("AlertingMode(%q) = %q, want %q", in, got, want)
		}
	}
}
