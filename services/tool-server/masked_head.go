// A text that is going to be cut is masked first: a secret cut in two is no longer of the form it is found by.

package main

import (
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// maskedHeadBytes bounds what of one line is masked before it is cut.
const maskedHeadBytes = 8000

// maskedHead is s masked, of at most `most` bytes of it. Where s was cut, here or before it came (it ends in "…"), the
// word at the cut is left out: a part of a secret would not be found.
func maskedHead(s string, most int) string {
	cut := false
	if len(s) > most {
		s, cut = strings.ToValidUTF8(s[:most], ""), true
	} else if strings.HasSuffix(s, "…") {
		s, cut = strings.TrimSuffix(s, "…"), true
	}
	if cut {
		s = s[:max(strings.LastIndexAny(s, " \t\r\n"), 0)]
	}
	masked, _ := redact.Text(s, redactOpts)
	if cut {
		masked += "…"
	}
	return masked
}
