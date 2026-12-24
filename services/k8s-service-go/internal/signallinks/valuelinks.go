package signallinks

import (
	"fmt"
	"strings"
)

// ValuePlaceholder is where a value link's address takes the span attribute's value. The screen puts only the value
// made fit for an address (frontend links/valueHref.ts) in its place.
const ValuePlaceholder = "{{value}}"

const (
	// MaxValueLinks caps the value links of the rules.
	MaxValueLinks = 20
	maxValueURL   = 2048
)

// ValueLink is an address a span attribute's value opens: Title names the link ("Open Order"), Attribute is the span
// attribute whose value goes in URL's ValuePlaceholder. The installer writes it; no screen does.
type ValueLink struct {
	Attribute string `json:"attribute"`
	Title     string `json:"title"`
	URL       string `json:"url"`
}

// checkValueLinks refuses what the screen could not hold to: at most MaxValueLinks, an attribute name, a title of 1 to
// 100 characters, and an http(s) address of no control character or space, no user information in its host, and
// ValuePlaceholder once, past its host.
func checkValueLinks(links []ValueLink) error {
	if len(links) > MaxValueLinks {
		return fmt.Errorf("at most %d links", MaxValueLinks)
	}
	for i, l := range links {
		if !attributeName.MatchString(l.Attribute) || len(l.Attribute) > 255 {
			return fmt.Errorf("[%d]: attribute %q is not an attribute name", i, l.Attribute)
		}
		if n := len([]rune(strings.TrimSpace(l.Title))); n < 1 || n > maxTitle {
			return fmt.Errorf("[%d]: title is 1 to %d characters", i, maxTitle)
		}
		if !strings.HasPrefix(l.URL, "http://") && !strings.HasPrefix(l.URL, "https://") {
			return fmt.Errorf("[%d]: url must be an http(s) URL", i)
		}
		if len(l.URL) > maxValueURL || strings.IndexFunc(l.URL, func(r rune) bool { return r <= ' ' || r == 0x7f }) >= 0 {
			return fmt.Errorf("[%d]: url is longer than %d bytes or holds a space or control character", i, maxValueURL)
		}
		if strings.Count(l.URL, ValuePlaceholder) != 1 || !placeholderAddress(l.URL, ValuePlaceholder) {
			return fmt.Errorf("[%d]: url must hold %s once, after its host, in the path, the query or the fragment (got %q)", i, ValuePlaceholder, l.URL)
		}
		host := l.URL[strings.Index(l.URL, "://")+3:]
		if end := strings.IndexAny(host, "/?#"); end >= 0 {
			host = host[:end]
		}
		if strings.Contains(host, "@") {
			return fmt.Errorf("[%d]: url must not carry user information (user@host)", i)
		}
	}
	return nil
}
