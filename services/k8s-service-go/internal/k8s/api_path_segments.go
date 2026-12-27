package k8s

import (
	"strings"

	apipath "k8s.io/apimachinery/pkg/api/validation/path"
)

// pathSegments refuses a word that is not one segment of an API server path (a "/" or "%", "." or ".."). A read that
// joins its own path (AbsPath) asks it first: client-go checks only the words given to it one by one.
func pathSegments(words ...string) error {
	for _, word := range words {
		if msgs := apipath.IsValidPathSegmentName(word); len(msgs) > 0 {
			return badInput("invalid path segment %q: %s", word, strings.Join(msgs, ", "))
		}
	}
	return nil
}
