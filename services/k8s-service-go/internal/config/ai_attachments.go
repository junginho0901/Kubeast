package config

import pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"

// AIAttachments is what the chat screens read of chart ai.attachments in /cluster/features: whether files may be
// added and how many and how large. ai-service holds the same values and refuses what goes past them.
type AIAttachments struct {
	MaxImages     int `json:"maxImages"`
	MaxImageMB    int `json:"maxImageMB"`
	ImageMaxEdge  int `json:"imageMaxEdge"`
	MaxTextFiles  int `json:"maxTextFiles"`
	MaxTextFileMB int `json:"maxTextFileMB"`
	MaxTextChars  int `json:"maxTextChars"`
	MaxRequestMB  int `json:"maxRequestMB"`
	ResendTurns   int `json:"resendTurns"`
}

// aiAttachmentsFromEnv reads AI_ATTACHMENTS_*, which the chart renders only with ai.enabled and ai.attachments.enabled
// on (kubeast.attachments): nil unless AI_ENABLED and AI_ATTACHMENTS_ENABLED are on.
func aiAttachmentsFromEnv() *AIAttachments {
	if !pkgconfig.GetEnvBool("AI_ENABLED", true) || !pkgconfig.EnvSwitch("AI_ATTACHMENTS_ENABLED") {
		return nil
	}
	return &AIAttachments{
		MaxImages:     pkgconfig.GetEnvInt("AI_ATTACHMENTS_MAX_IMAGES", 8),
		MaxImageMB:    pkgconfig.GetEnvInt("AI_ATTACHMENTS_MAX_IMAGE_MB", 20),
		ImageMaxEdge:  pkgconfig.GetEnvInt("AI_ATTACHMENTS_IMAGE_MAX_EDGE", 2576),
		MaxTextFiles:  pkgconfig.GetEnvInt("AI_ATTACHMENTS_MAX_TEXT_FILES", 10),
		MaxTextFileMB: pkgconfig.GetEnvInt("AI_ATTACHMENTS_MAX_TEXT_FILE_MB", 2),
		MaxTextChars:  pkgconfig.GetEnvInt("AI_ATTACHMENTS_MAX_TEXT_CHARS", 200000),
		MaxRequestMB:  pkgconfig.GetEnvInt("AI_ATTACHMENTS_MAX_REQUEST_MB", 25),
		ResendTurns:   pkgconfig.GetEnvInt("AI_ATTACHMENTS_RESEND_TURNS", 0),
	}
}
