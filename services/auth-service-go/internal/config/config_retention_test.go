package config

import "testing"

// RETENTION_AUDIT_DAYS / RETENTION_CHAT_DAYS / RETENTION_REVIEW_DAYS / RETENTION_INVESTIGATION_DAYS feed
// internal/retention; 0 keeps rows forever.
func TestLoadRetentionSettings(t *testing.T) {
	t.Run("defaults keep audit rows and chats, and end sign-offs and investigations", func(t *testing.T) {
		for _, name := range []string{"RETENTION_AUDIT_DAYS", "RETENTION_CHAT_DAYS", "RETENTION_REVIEW_DAYS", "RETENTION_INVESTIGATION_DAYS"} {
			t.Setenv(name, "")
		}
		cfg := Load()
		if cfg.RetentionAuditDays != 0 || cfg.RetentionChatDays != 0 || cfg.RetentionReviewDays != 1095 || cfg.RetentionInvestigationDays != 90 {
			t.Fatalf("defaults = %d/%d/%d/%d, want 0/0/1095/90", cfg.RetentionAuditDays, cfg.RetentionChatDays, cfg.RetentionReviewDays, cfg.RetentionInvestigationDays)
		}
	})
	t.Run("0 keeps sign-offs and investigations too", func(t *testing.T) {
		t.Setenv("RETENTION_REVIEW_DAYS", "0")
		t.Setenv("RETENTION_INVESTIGATION_DAYS", "0")
		if cfg := Load(); cfg.RetentionReviewDays != 0 || cfg.RetentionInvestigationDays != 0 {
			t.Fatalf("got %d/%d, want 0/0", cfg.RetentionReviewDays, cfg.RetentionInvestigationDays)
		}
	})
	t.Run("days from the environment", func(t *testing.T) {
		t.Setenv("RETENTION_AUDIT_DAYS", "365")
		t.Setenv("RETENTION_CHAT_DAYS", "180")
		cfg := Load()
		if cfg.RetentionAuditDays != 365 || cfg.RetentionChatDays != 180 {
			t.Fatalf("got %d/%d, want 365/180", cfg.RetentionAuditDays, cfg.RetentionChatDays)
		}
	})
	t.Run("an unparsable value falls back to 0", func(t *testing.T) {
		t.Setenv("RETENTION_AUDIT_DAYS", "one-year")
		t.Setenv("RETENTION_CHAT_DAYS", "180d")
		if cfg := Load(); cfg.RetentionAuditDays != 0 || cfg.RetentionChatDays != 0 {
			t.Fatalf("got %d/%d, want 0/0: an unparsable window deletes nothing", cfg.RetentionAuditDays, cfg.RetentionChatDays)
		}
	})
}
