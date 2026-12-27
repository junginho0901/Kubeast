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
func maskedHead(s string, most int, numbers *redact.Numbers) string {
	cut := false
	if len(s) > most {
		s, cut = strings.ToValidUTF8(s[:most], ""), true
	} else if strings.HasSuffix(s, "…") {
		s, cut = strings.TrimSuffix(s, "…"), true
	}
	if cut {
		s = s[:strings.LastIndexAny(s, " \t\r\n\"")+1]
	}
	masked := maskBeforeCut(s, numbers)
	if cut {
		masked += "…"
	}
	return masked
}

// maskBeforeCut masks s, a text or a JSON answer, ahead of a cut. With a number table, two people keep two numbers across
// the texts cut from one answer, also where answers are not numbered, and the values stay those of this answer.
func maskBeforeCut(s string, numbers *redact.Numbers) string {
	o := redactOpts
	o.Numbered = o.Numbered || numbers != nil
	numbersLock.Lock()
	defer numbersLock.Unlock()
	masked, _, isJSON := redact.JSONNumbered(s, o, numbers)
	if isJSON {
		masked = readablePlaceholders(masked)
	} else {
		masked, _ = redact.TextNumbered(s, o, numbers)
	}
	numbers.KeepOwn()
	return masked
}
