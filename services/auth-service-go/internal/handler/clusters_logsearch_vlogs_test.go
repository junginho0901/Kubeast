package handler

import "testing"

func TestLogSearchTenantByBackend(t *testing.T) {
	cases := []struct {
		in         string
		loki, vlog bool // accepted by Loki, by VictoriaLogs
	}{
		{"", false, true},
		{"0", true, true},
		{"12:34", false, true},
		{"4294967295", true, true},
		{"4294967296", true, false},
		{"1:2:3", false, false},
		{"a", true, false},
		{"12\n", true, false},
		{"team-a", true, false},
	}
	prev := logSearchVictoriaLogs
	defer func() { logSearchVictoriaLogs = prev }()
	for _, backend := range []bool{false, true} {
		logSearchVictoriaLogs = backend
		for _, c := range cases {
			want := c.loki
			if backend {
				want = c.vlog
			}
			err := validateLogSearchTenant(c.in)
			if (err == nil) != want {
				t.Errorf("victorialogs=%v tenant %q: err=%v, accepted want %v", backend, c.in, err, want)
			}
		}
	}
}
