package cluster

import (
	"errors"
	"regexp"
	"time"
)

var scrapeIntervalText = regexp.MustCompile(`^[1-9][0-9]{0,3}(s|m|h)$`)

// ValidScrapeInterval holds a metrics store's scrape interval to whole seconds, minutes or hours up to an hour.
func ValidScrapeInterval(s string) error {
	if d, err := time.ParseDuration(s); err != nil || !scrapeIntervalText.MatchString(s) || d > time.Hour {
		return errors.New("a whole number of seconds, minutes or hours up to 1h, such as 30s or 1m")
	}
	return nil
}
