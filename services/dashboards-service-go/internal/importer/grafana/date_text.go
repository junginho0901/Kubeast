package grafana

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var dateTokens = regexp.MustCompile(`MMMM|MMM|dddd|ddd|YYYY|YY|MM|M|DD|D|X|x`)

// dateVariableText is the text the dashboard's queries get from a date variable: the day picked (none: today in the
// variable's time zone) written in its ext.format (default YYYY-MM-DD), where X is the unix seconds and x the
// milliseconds of the day's start in that zone. It is what an exported textbox must hold for Grafana to send the same.
func dateVariableText(v map[string]json.RawMessage, current json.RawMessage, now time.Time) string {
	var format, zone string
	_ = json.Unmarshal(v["format"], &format)
	_ = json.Unmarshal(v["timezone"], &zone)
	loc := time.Local
	if zone != "" {
		if l, err := time.LoadLocation(zone); err == nil {
			loc = l
		}
	}
	// the calendar day is read as it is written (a zone that skips a midnight, or a year before 100, must not move it)
	y, mo, d := now.In(loc).Date()
	if picked := currentDay(current); picked != "" {
		if t, err := time.Parse("2006-01-02", picked); err == nil {
			y, mo, d = t.Year(), t.Month(), t.Day()
		}
	}
	if format == "" {
		format = "YYYY-MM-DD"
	}
	weekday := time.Date(y, mo, d, 12, 0, 0, 0, time.UTC).Weekday()
	start := time.Date(y, mo, d, 0, 0, 0, 0, loc)
	// a zone that skips midnight starts the day at the first hour that is on it
	for i := 0; i < 3; i++ {
		sy, sm, sd := start.In(loc).Date()
		if sy > y || (sy == y && (sm > mo || (sm == mo && sd >= d))) {
			break
		}
		start = start.Add(time.Hour)
	}
	year := fmt.Sprintf("%04d", y)
	return dateTokens.ReplaceAllStringFunc(format, func(tok string) string {
		switch tok {
		case "MMMM":
			return mo.String()
		case "MMM":
			return mo.String()[:3]
		case "dddd":
			return weekday.String()
		case "ddd":
			return weekday.String()[:3]
		case "YYYY":
			return year
		case "YY":
			return year[len(year)-2:]
		case "MM":
			return pad2(int(mo))
		case "M":
			return strconv.Itoa(int(mo))
		case "DD":
			return pad2(d)
		case "D":
			return strconv.Itoa(d)
		case "X":
			return strconv.FormatInt(start.Unix(), 10)
		}
		return strconv.FormatInt(start.UnixMilli(), 10)
	})
}

func pad2(n int) string { return strings.Repeat("0", 2-len(strconv.Itoa(n))) + strconv.Itoa(n) }
