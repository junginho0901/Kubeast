package config

import "testing"

// RETENTION_CHAT_DAYS feeds internal/retention; 0 keeps the chats.
func TestLoadRetentionChatDays(t *testing.T) {
	for _, c := range []struct {
		name, env string
		want      int
	}{
		{"unset keeps the chats", "", 0},
		{"days from the environment", "180", 180},
		{"an unparsable value falls back to 0", "half-a-year", 0},
		{"a negative value is read as written, for main to refuse", "-7", -7},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Setenv("RETENTION_CHAT_DAYS", c.env)
			if got := Load().RetentionChatDays; got != c.want {
				t.Fatalf("RetentionChatDays = %d, want %d", got, c.want)
			}
		})
	}
}
