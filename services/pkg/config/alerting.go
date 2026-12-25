package config

import (
	"log/slog"
	"strings"
)

// AlertingMode reads ALERTING_MODE (chart alerting.mode): b or c, spaces around it aside, else a; an unknown value is
// a with a warning.
func AlertingMode(v string) string {
	switch m := strings.TrimSpace(v); m {
	case "b", "c":
		return m
	case "", "a":
	default:
		slog.Warn("config: unknown alerting mode, using a", "value", m)
	}
	return "a"
}
