package config

import "testing"

func TestValidateTakesOnlyTheLowerCaseLogSearchBackends(t *testing.T) {
	for _, ok := range []string{"", "loki", "victorialogs"} {
		if err := (Config{PasswordLogin: "on", LogSearchBackend: ok}).Validate(); err != nil {
			t.Errorf("%q refused: %v", ok, err)
		}
	}
	for _, bad := range []string{"LOKI", "Loki", "VictoriaLogs", "victorialogs ", "tempo"} {
		if err := (Config{PasswordLogin: "on", LogSearchBackend: bad}).Validate(); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}
