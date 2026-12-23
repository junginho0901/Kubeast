package logsearch

import (
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// answerRead is how much of a failed answer's body is read for its message.
const answerRead = 4096

// storeAnswer is the start of a store's failed answer, as a StoreError holds it: the store's addresses hidden before the
// text is cut to limit bytes (no cut for a limit of 0).
func storeAnswer(body []byte, limit int) string {
	msg := response.Answer(strings.TrimSpace(string(body[:min(len(body), answerRead)])))
	if limit > 0 && len(msg) > limit {
		msg = strings.ToValidUTF8(msg[:limit], "")
	}
	return msg
}
