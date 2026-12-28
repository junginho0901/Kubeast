package logsearch

import (
	"encoding/json"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// What a read that asked for sources adds to its lines is capped: the names a line carries (its stream's and its
// fields'), the runes of a value, and the bytes all the added members take in one answer, half of which the stream
// label sets may take.
const (
	maxLineNames  = 60
	maxLineValue  = 500
	maxAddedBytes = 2 << 20
	maxStreams    = maxAddedBytes / 2
	// maxSharedStream is the longest _stream whose label set the lines of a read share while it runs.
	maxSharedStream = 4 << 10
)

// lineLevelNames are read first, in this order.
var lineLevelNames = []string{"detected_level", "level", "lvl", "loglevel"}

// moreLevelWords are words the screen reads as a level besides levelWord's.
var moreLevelWords = []string{"emergency", "eror", "dbug", "information", "informational"}

// severityName is the severity form of levelName, the one whose value may be a syslog number. The other forms also
// match names such as compression_level.
var severityName = regexp.MustCompile(`(?i)(^|[._])severity([._](name|text))?$`)

// lineLevel is a line's level as its labels write it, "" when none does: the usual names first, then any other name
// of a level whose value is a level word, or for a severity a digit from 0 to 7.
func lineLevel(l levelLine) string {
	for _, n := range lineLevelNames {
		if v, _ := l.levelOf(n); v != "" {
			return v
		}
	}
	var names []string
	for _, m := range []map[string]string{l.label, l.meta, l.field} {
		for n := range m {
			if levelName.MatchString(n) {
				names = append(names, n)
			}
		}
	}
	sort.Strings(names)
	for _, n := range names {
		if v, _ := l.levelOf(n); v != "" && (levelWord(v) || slices.ContainsFunc(moreLevelWords, func(w string) bool { return strings.EqualFold(w, v) }) ||
			severityName.MatchString(n) && len(v) == 1 && v[0] >= '0' && v[0] <= '7') {
			return v
		}
	}
	return ""
}

// keptLabels is at most n of m's names in name order with their values cut, and whether a name was left out. What it
// returns holds none of the bytes it cut away.
func keptLabels(m map[string]string, n int) (map[string]string, bool) {
	if len(m) == 0 {
		return nil, false
	}
	names := make([]string, 0, len(m))
	for k := range m {
		names = append(names, k)
	}
	sort.Strings(names)
	cut := len(names) > n
	if cut {
		names = names[:max(n, 0)]
	}
	out := make(map[string]string, len(names))
	for _, k := range names {
		out[k] = keptValue(m[k])
	}
	return out, cut
}

// keptValue is v, or its first maxLineValue runes and "…" as a string of its own.
func keptValue(v string) string {
	runes := 0
	for i := range v {
		if runes == maxLineValue {
			return v[:i] + "…"
		}
		runes++
	}
	return v
}

// labelSet is one stream's labels as the answer may keep them, one for all the lines that share it.
type labelSet struct {
	labels map[string]string
	cut    bool
}

func keptSet(stream map[string]string) *labelSet {
	if len(stream) == 0 {
		return nil
	}
	labels, cut := keptLabels(stream, maxLineNames)
	return &labelSet{labels, cut}
}

// lineSrc is what a reader keeps of a line until the lines are sorted and cut: its level, its stream's set and its own
// fields, already at the caps, so a read holds nothing past them.
type lineSrc struct {
	level  string
	set    *labelSet
	fields map[string]string
	cut    bool
}

// keptLine reads the level from all of a line's labels and keeps the rest at the caps. set is keptSet(l.label).
func keptLine(l levelLine, set *labelSet) *lineSrc {
	src := &lineSrc{level: lineLevel(l), set: set}
	if len(l.meta)+len(l.field) == 0 {
		return src
	}
	// a name of the stream is the stream's, and metadata comes before a parsed field
	own := map[string]string{}
	for _, m := range []map[string]string{l.field, l.meta} {
		for k, v := range m {
			if _, onStream := l.label[k]; !onStream {
				own[k] = v
			}
		}
	}
	src.fields, src.cut = keptLabels(own, maxLineNames)
	return src
}

// jsonSize is the bytes v takes in the answer.
func jsonSize(v any) int {
	b, _ := json.Marshal(v)
	return len(b)
}

// addLineLabels writes Level, Stream, Fields, Streams and LabelsCut from what the reader kept on res's lines, which
// are the answer's own (sorted and cut to the limit). Levels are always written; then the stream label sets, each once;
// then the lines' fields while there is room.
func addLineLabels(res *Result) {
	used := len(`,"streams":[]`) + len(`,"labelsCut":true`)
	for i := range res.Lines {
		line := &res.Lines[i]
		if line.src == nil {
			continue
		}
		if line.Level = line.src.level; line.Level != "" {
			used += len(`,"level":`) + jsonSize(line.Level)
		}
	}
	// a set's place in Streams, -1 once there was no room for it
	places := map[*labelSet]int{}
	index := map[string]int{}
	streamBytes, full := 0, false
	for i := range res.Lines {
		line := &res.Lines[i]
		if line.src == nil || line.src.set == nil {
			continue
		}
		set := line.src.set
		n, seen := places[set]
		if !seen {
			key, _ := json.Marshal(set.labels)
			var known bool
			if n, known = index[string(key)]; !known {
				if full || streamBytes+len(key)+1 > maxStreams {
					full, n = true, -1
				} else {
					n = len(res.Streams)
					index[string(key)] = n
					res.Streams = append(res.Streams, set.labels)
					streamBytes += len(key) + 1
					used += len(key) + 1
				}
			}
			places[set] = n
		}
		if n < 0 {
			res.LabelsCut = true
			continue
		}
		res.LabelsCut = res.LabelsCut || set.cut
		line.Stream = &n
		used += len(`,"stream":`) + len(strconv.Itoa(n))
	}
	full = false
	for i := range res.Lines {
		line := &res.Lines[i]
		src := line.src
		line.src = nil
		if src == nil || len(src.fields) == 0 && !src.cut {
			continue
		}
		if full {
			continue
		}
		fields := src.fields
		room := maxLineNames
		if line.Stream != nil {
			room -= len(res.Streams[*line.Stream])
		}
		cut := src.cut
		if len(fields) > room {
			fields, _ = keptLabels(fields, room)
			cut = true
		}
		res.LabelsCut = res.LabelsCut || cut
		if len(fields) == 0 {
			continue
		}
		size := len(`,"fields":`) + jsonSize(fields)
		if used+size > maxAddedBytes {
			full, res.LabelsCut = true, true
			continue
		}
		used += size
		line.Fields = fields
	}
}

// vlStreamNames reads the names of a _stream value, {name="value",…}. A value is not read from it: the line holds each
// stream field itself, so a name counts only when the line's value is the one written here. false for any other text.
func vlStreamNames(stream string, fields map[string]string) (map[string]string, bool) {
	s, ok := strings.CutPrefix(stream, "{")
	if !ok {
		return nil, false
	}
	if s, ok = strings.CutSuffix(s, "}"); !ok {
		return nil, false
	}
	out := map[string]string{}
	for s != "" {
		var name string
		if s[0] == '"' {
			q, err := strconv.QuotedPrefix(s)
			if err != nil {
				return nil, false
			}
			name, _ = strconv.Unquote(q)
			s = s[len(q):]
			if s, ok = strings.CutPrefix(s, "="); !ok {
				return nil, false
			}
		} else if name, s, ok = strings.Cut(s, "="); !ok {
			return nil, false
		}
		q, err := strconv.QuotedPrefix(s)
		if err != nil {
			return nil, false
		}
		value, err := strconv.Unquote(q)
		if err != nil {
			return nil, false
		}
		have, ok := fields[name]
		if !ok || have != value {
			return nil, false
		}
		// the line's own string and a copy of the name: parts of stream would hold all of it past the read
		out[strings.Clone(name)] = have
		if s = s[len(q):]; s != "" {
			if s, ok = strings.CutPrefix(s, ","); !ok {
				return nil, false
			}
		}
	}
	return out, true
}

// vlLineLabels is what is kept of a VictoriaLogs line: the fields whose names do not start with "_", the stream's apart
// from the line's own by what _stream names (all of them the line's own where it cannot be read). sets holds the read's
// stream sets by their _stream, so lines of one stream share one.
func vlLineLabels(f map[string]string, sets map[string]*labelSet) *lineSrc {
	stream, ok := vlStreamNames(f["_stream"], f)
	if !ok {
		stream = nil
	}
	own := map[string]string{}
	for k, v := range f {
		if _, onStream := stream[k]; !onStream && !strings.HasPrefix(k, "_") {
			own[k] = v
		}
	}
	var set *labelSet
	if len(stream) > 0 {
		// the names were held to the line's values, so one _stream is one set
		key := f["_stream"]
		if set = sets[key]; set == nil {
			set = keptSet(stream)
			// a long one is not held for the read; addLineLabels makes the lines' equal sets one
			if len(key) <= maxSharedStream {
				sets[key] = set
			}
		}
	}
	return keptLine(levelLine{label: stream, field: own}, set)
}
