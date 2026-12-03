package handler

import (
	"encoding/json"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
)

// /cluster/features' ai is {"enabled": …} as it was unless chart ai.attachments is on, which adds the chat's file
// limits; AI off never names them.
func TestAIFeatureNamesAttachmentsOnlyWhenOn(t *testing.T) {
	for _, c := range []struct {
		ai, on string
		want   string
	}{
		{"", "", `{"enabled":true}`},
		{"true", "false", `{"enabled":true}`},
		{"false", "", `{"enabled":false}`},
		{"false", "true", `{"enabled":false}`},
		{"true", "true", `{"attachments":{"maxImages":8,"maxImageMB":20,"imageMaxEdge":2576,"maxTextFiles":10,` +
			`"maxTextFileMB":2,"maxTextChars":200000,"maxRequestMB":25,"resendTurns":0},"enabled":true}`},
		{"", "On", `{"attachments":{"maxImages":8,"maxImageMB":20,"imageMaxEdge":2576,"maxTextFiles":10,` +
			`"maxTextFileMB":2,"maxTextChars":200000,"maxRequestMB":25,"resendTurns":0},"enabled":true}`},
	} {
		t.Setenv("AI_ENABLED", c.ai)
		t.Setenv("AI_ATTACHMENTS_ENABLED", c.on)
		cfg := config.Load()
		got, err := json.Marshal((&Handler{cfg: cfg}).aiFeature())
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != c.want {
			t.Errorf("AI_ENABLED=%q AI_ATTACHMENTS_ENABLED=%q: %s, want %s", c.ai, c.on, got, c.want)
		}
	}
}

func TestAIFeatureTakesTheChartsLimits(t *testing.T) {
	t.Setenv("AI_ATTACHMENTS_ENABLED", "true")
	t.Setenv("AI_ATTACHMENTS_MAX_IMAGES", "3")
	t.Setenv("AI_ATTACHMENTS_MAX_REQUEST_MB", "40")
	t.Setenv("AI_ATTACHMENTS_RESEND_TURNS", "2")
	a := config.Load().AIAttachments
	if a == nil || a.MaxImages != 3 || a.MaxRequestMB != 40 || a.ResendTurns != 2 || a.MaxTextFiles != 10 {
		t.Fatalf("%+v", a)
	}
}
