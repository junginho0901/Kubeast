// The issues answer of a cause-mode call (AI_CAUSE_MODE, chart ai.causeMode, and a call that says how much of a result
// the model reads, result_chars, which ai-service sends on a cause question in AI Chat and in an alert investigation):
// a short summary first, then the root-cause candidates — rows of an object that can make other things fail — before
// the symptoms, the symptom rows of one workload as one entry with counts, then the info and background rows, all within
// what the model reads. When it cannot all fit, the summary and the candidates stay whole and the summary says what was
// left out, with counts. In a namespace whose every pod and workload was made minutes ago, the changed_near entries that
// say an object was created or first rolled out are folded into one line: there everything was just created. Off, or a
// call without result_chars, the answer is the bytes it was.

package main

import (
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/pkg/config"
)

// freshWithin: a namespace whose oldest pod and workload is younger than this is new. A Deployment is judged failed
// after its progress deadline, 10 minutes by default, and a crashing container's back-off reaches its 5-minute cap
// within about 10 minutes, so for 15 minutes after a deploy its objects' "created" is the deploy itself, not a change.
const freshWithin = 15 * time.Minute

// shapeLinksRoom and shapeMarginMin: the room the answer leaves for what ai-service adds before the model reads it, console
// links in front of it (with AI_TOOL_RESULT_DETAILS, at most 8 paths and their note) and a margin, as the whole pod log
// read leaves. The others: how much of its rows an entry of several gives (pod names, messages, changed_near, a
// message's length), and how many namespaces the summary names.
const (
	shapeLinksRoom   = 2000
	shapeMarginMin   = 300
	shapeMembersMax  = 3
	shapeMessagesMax = 2
	shapeNearMax     = 3
	shapeQuoteChars  = 240
	shapeCompactNear = 1
	shapeNamespaces  = 10
	shapeFreshLines  = 3
)

// The kinds of candidates, in the order they are listed: what can make the most other things fail first, and a Service
// with pods none of which is ready, most often their failure's echo, after the pods' own faults.
var candidateOrder = []string{"dns", "node", "admission", "network_policy", "service_wiring", "config", "storage", "scheduling", "start", "service", "config_changed"}

const issuesShapeNote = "summary first. candidates: rows of an object that can make other things fail (why: dns, node, admission, network_policy, " +
	"service_wiring, config, storage, scheduling, start, service, config_changed), to check first — a place to look, not a cause by itself. " +
	"symptoms: the other failing rows, one entry per workload with its rows and reasons counted. other: info and background rows, last."

// issuesShapeChars is how much of the answer the model reads when it is to be shaped: result_chars with the switch on, else 0.
func issuesShapeChars(args map[string]interface{}) int {
	if !causeMode() {
		return 0
	}
	return max(argInt(args, "result_chars", 0), 0)
}

// toolResultsJSON is AI_TOOL_RESULTS_JSON, with which ai-service gives the model the answer inside an object of its own,
// written by Python's json.dumps: a space after each comma and colon.
func toolResultsJSON() bool { return config.EnvSwitch("AI_TOOL_RESULTS_JSON") }

// shapeRoom is the characters the answer may take of the model's limit.
func shapeRoom(limit int) int {
	room := limit - max(shapeMarginMin, limit/16)
	if resultDetails() {
		room -= shapeLinksRoom
	}
	return max(room, 0)
}

// modelChars is how many characters the model reads of text: its runes, and with AI_TOOL_RESULTS_JSON the spaces
// json.dumps writes after the commas and colons outside strings and the object around it.
func modelChars(text string) int {
	n := utf8.RuneCountInString(text)
	if !toolResultsJSON() {
		return n
	}
	in, escaped := false, false
	for i := 0; i < len(text); i++ {
		c := text[i]
		switch {
		case escaped:
			escaped = false
		case in && c == '\\':
			escaped = true
		case c == '"':
			in = !in
		case !in && (c == ',' || c == ':'):
			n++
		}
	}
	return n + len(`{"tool": "issues", "result": }`)
}

// shapeEntry is one entry of a section: one row, or the rows of one owner.
type shapeEntry struct {
	key      string
	rows     []map[string]interface{}
	why      string // the candidate kind, "" for a symptom
	own      bool   // a row of it is the object of its kind of fault itself (a claim, a node, a quota), not a pod waiting on one
	other    int    // the place among the other rows (0 background, 1 info, 2 PolicyViolation, 3 a port nothing supports)
	severity string
	start    time.Time
}

var (
	reAdmission  = regexp.MustCompile(`(?i)admission webhook|failed calling webhook|denied the request|exceeded quota|violates PodSecurity|forbidden: (?:maximum|minimum|exceeded)`)
	reConfigGone = regexp.MustCompile(`(?i)(?:configmaps?|secrets?) "[^"]*" not found|couldn't find key|configmap .* not found|secret .* not found`)
	reStorage    = regexp.MustCompile(`(?i)unbound immediate PersistentVolumeClaim|FailedAttachVolume|FailedMount|ProvisioningFailed|volume .* not attached|persistentvolumeclaim "[^"]*" not found`)
	reScheduling = regexp.MustCompile(`(?i)FailedScheduling|\d+/\d+ nodes are available|Insufficient (?:cpu|memory|nvidia|ephemeral)|untolerated taint|didn't match Pod's node affinity|unschedulable`)
	reStart      = regexp.MustCompile(`ImagePullBackOff|ErrImagePull|InvalidImageName|CreateContainerError|RunContainerError|ErrImageNeverPull`)
)

func rowText(row map[string]interface{}, key string) string { s, _ := row[key].(string); return s }

// candidateKind is the kind of candidate a row is, or "".
func candidateKind(row map[string]interface{}) string {
	kind, ns, name := rowText(row, "kind"), rowText(row, "namespace"), rowText(row, "name")
	reason, message := rowText(row, "reason"), rowText(row, "message")
	owner := rowText(row, "owner")
	both := reason + " " + message
	isDNS := func(s string) bool { return strings.HasPrefix(s, "coredns") || strings.HasPrefix(s, "kube-dns") }
	switch {
	case ns == "kube-system" && (isDNS(name) || isDNS(owner[strings.LastIndex(owner, "/")+1:])):
		return "dns"
	case kind == "Node":
		return "node"
	case strings.Contains(kind, "WebhookConfiguration") || strings.Contains(kind, "AdmissionPolicy") || kind == "ResourceQuota" || kind == "LimitRange" || reAdmission.MatchString(message):
		return "admission"
	case strings.Contains(kind, "NetworkPolicy"):
		return "network_policy"
	case kind == "Service" && (reason == "MixedBackends" || reason == "SelectorNotAsApplied" || reason == "TargetPortNotExposed" ||
		(reason == "NoReadyEndpoints" && strings.Contains(message, "matches no pod"))):
		return "service_wiring"
	case strings.Contains(reason, "CreateContainerConfigError") || reConfigGone.MatchString(message):
		return "config"
	case kind == "PersistentVolumeClaim" || kind == "PersistentVolume" || kind == "StorageClass" || reStorage.MatchString(both):
		return "storage"
	case reScheduling.MatchString(both):
		return "scheduling"
	case reStart.MatchString(reason):
		return "start"
	case kind == "Service" && reason == "NoReadyEndpoints":
		return "service"
	case configChangedBefore(row):
		return "config_changed"
	}
	return ""
}

// configChangedBefore: a ConfigMap or Secret the row's pods use was written (not created) before it began.
func configChangedBefore(row map[string]interface{}) bool {
	near, _ := row["changed_near"].([]interface{})
	for _, n := range near {
		ch, _ := n.(map[string]interface{})
		from := rowText(ch, "from_start")
		if rowText(ch, "relation") == "config" && rowText(ch, "what") == "written" && (strings.HasSuffix(from, " before") || from == "at the start") {
			return true
		}
	}
	return false
}

// otherPlace is where a row goes among the other rows, or -1 for one that is not an other row.
func otherPlace(row map[string]interface{}) int {
	switch {
	case rowText(row, "background") != "":
		return 0
	case rowText(row, "reason") == "TargetPortNotExposed" && rowText(row, "severity") == "info":
		return 3
	case rowText(row, "reason") == policyViolation:
		return 2
	case rowText(row, "severity") == "info":
		return 1
	}
	return -1
}

var severityRank = map[string]int{"critical": 0, "warning": 1, "info": 2}

// faultObjectKinds are the kinds whose row is the faulty object itself, listed before the workloads waiting on it.
var faultObjectKinds = map[string]bool{"Node": true, "PersistentVolumeClaim": true, "PersistentVolume": true, "StorageClass": true,
	"ResourceQuota": true, "LimitRange": true, "ValidatingAdmissionPolicy": true}

// rowStart is when the record shows a row began: its timing's first, its first_seen or its since (zero: not known).
func rowStart(row map[string]interface{}) time.Time {
	timing, _ := row["timing"].(map[string]interface{})
	for _, s := range []string{rowText(timing, "first"), rowText(row, "first_seen"), rowText(row, "since")} {
		if t, err := time.Parse(time.RFC3339, s); err == nil {
			return t
		}
	}
	return time.Time{}
}

// objectKey is the object a row is about: a pod row's workload, else its kind, namespace and name.
func objectKey(row map[string]interface{}) string {
	if owner := rowText(row, "owner"); owner != "" {
		return owner
	}
	kind, ns, name := rowText(row, "kind"), rowText(row, "namespace"), rowText(row, "name")
	if ns == "" {
		return kind + "/" + name
	}
	return kind + "/" + ns + "/" + name
}

// replicaSetOwner is the Deployment group a ReplicaSet's row joins: its name less the template hash, when one is listed.
func replicaSetOwner(row map[string]interface{}, keys map[string]bool) string {
	if rowText(row, "kind") != "ReplicaSet" {
		return ""
	}
	name := rowText(row, "name")
	if i := strings.LastIndex(name, "-"); i > 0 {
		if key := "Deployment/" + rowText(row, "namespace") + "/" + name[:i]; keys[key] {
			return key
		}
	}
	return ""
}

// foldFresh takes off the rows of each new namespace the changed_near entries that say an object was created, or first
// rolled out, with the namespace's objects, and says so in one line each.
func foldFresh(rows []map[string]interface{}, created map[string]string, now time.Time) []string {
	type fold struct {
		oldest           time.Time
		entries, objects int
		rows             int
		seen             map[string]bool
	}
	folds := map[string]*fold{}
	for _, row := range rows {
		ns := rowText(row, "namespace")
		oldest, err := time.Parse(time.RFC3339, created[ns])
		if ns == "" || err != nil || now.Sub(oldest) > freshWithin {
			continue
		}
		f := folds[ns]
		if f == nil {
			f = &fold{oldest: oldest, seen: map[string]bool{}}
			folds[ns] = f
		}
		f.rows++
		near, _ := row["changed_near"].([]interface{})
		var kept []interface{}
		for _, n := range near {
			ch, _ := n.(map[string]interface{})
			when, err := time.Parse(time.RFC3339, rowText(ch, "when"))
			first := rowText(ch, "what") == "created" || (rowText(ch, "what") == "rollout" && strings.HasPrefix(rowText(ch, "note"), "no earlier revision"))
			if first && err == nil && !when.Before(oldest.Add(-time.Minute)) {
				f.entries++
				if key := rowText(ch, "kind") + "/" + rowText(ch, "name"); !f.seen[key] {
					f.seen[key] = true
					f.objects++
				}
				continue
			}
			kept = append(kept, n)
		}
		if len(kept) == len(near) {
			continue
		}
		if len(kept) == 0 {
			delete(row, "changed_near")
		} else {
			row["changed_near"] = kept
		}
	}
	names := make([]string, 0, len(folds))
	for ns := range folds {
		names = append(names, ns)
	}
	sort.Strings(names)
	var lines []string
	for i, ns := range names {
		if i == shapeFreshLines {
			lines = append(lines, fmt.Sprintf("and %d more namespaces as new", len(names)-i))
			break
		}
		f := folds[ns]
		line := fmt.Sprintf("namespace %s is new: every pod and workload read there was created in the last %d minutes (the oldest %s ago), so "+
			"\"created\" or a first rollout near its rows tells no cause apart", ns, int(freshWithin.Minutes()), now.Sub(f.oldest).Round(time.Second))
		if f.entries > 0 {
			line += fmt.Sprintf("; %d such changed_near entries of %d objects were taken off its %d rows, later changes stay", f.entries, f.objects, f.rows)
		}
		lines = append(lines, line)
	}
	return lines
}

// groupEntries puts each row into the entry of its object (its workload for a pod), each entry a candidate when one of
// its rows is.
func groupEntries(rows []map[string]interface{}) (candidates, symptoms, other []*shapeEntry) {
	keys := map[string]bool{}
	for _, row := range rows {
		keys[objectKey(row)] = true
	}
	byKey := map[string]*shapeEntry{}
	var order []*shapeEntry
	for _, row := range rows {
		if place := otherPlace(row); place >= 0 {
			other = append(other, &shapeEntry{key: rowText(row, "id"), rows: []map[string]interface{}{row}, other: place, severity: rowText(row, "severity"), start: rowStart(row)})
			continue
		}
		key := objectKey(row)
		if rs := replicaSetOwner(row, keys); rs != "" {
			key = rs
		}
		e := byKey[key]
		if e == nil {
			e = &shapeEntry{key: key, severity: "info"}
			byKey[key] = e
			order = append(order, e)
		}
		e.rows = append(e.rows, row)
		if sev := rowText(row, "severity"); severityRank[sev] < severityRank[e.severity] {
			e.severity = sev
		}
		if t := rowStart(row); !t.IsZero() && (e.start.IsZero() || t.Before(e.start)) {
			e.start = t
		}
		if why := candidateKind(row); why != "" && (e.why == "" || rank(why) < rank(e.why)) {
			e.why = why
		}
		if kind := rowText(row, "kind"); faultObjectKinds[kind] || strings.Contains(kind, "NetworkPolicy") || strings.Contains(kind, "WebhookConfiguration") {
			e.own = true
		}
	}
	for _, e := range order {
		if e.why != "" {
			candidates = append(candidates, e)
		} else {
			symptoms = append(symptoms, e)
		}
	}
	byStart := func(a, b *shapeEntry) bool {
		switch {
		case a.start.IsZero() != b.start.IsZero():
			return !a.start.IsZero()
		case !a.start.Equal(b.start):
			return a.start.Before(b.start)
		}
		return a.key < b.key
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		a, b := candidates[i], candidates[j]
		if rank(a.why) != rank(b.why) {
			return rank(a.why) < rank(b.why)
		}
		if a.own != b.own {
			return a.own
		}
		if severityRank[a.severity] != severityRank[b.severity] {
			return severityRank[a.severity] < severityRank[b.severity]
		}
		return byStart(a, b)
	})
	// a symptom that began earlier is nearer the cause; where the record does not say, the larger entry first
	sort.SliceStable(symptoms, func(i, j int) bool {
		a, b := symptoms[i], symptoms[j]
		if severityRank[a.severity] != severityRank[b.severity] {
			return severityRank[a.severity] < severityRank[b.severity]
		}
		if !a.start.IsZero() && !b.start.IsZero() && !a.start.Equal(b.start) {
			return a.start.Before(b.start)
		}
		if len(a.rows) != len(b.rows) {
			return len(a.rows) > len(b.rows)
		}
		return byStart(a, b)
	})
	sort.SliceStable(other, func(i, j int) bool { return other[i].other < other[j].other })
	return candidates, symptoms, other
}

func rank(why string) int {
	for i, w := range candidateOrder {
		if w == why {
			return i
		}
	}
	return len(candidateOrder)
}

// view is what an entry gives the model: its one row as it came (with why for a candidate), or the rows of one object
// as one entry with counts. compact leaves out changed_near past the first, timing and the members' names.
func (e *shapeEntry) view(compact bool) map[string]interface{} {
	if len(e.rows) == 1 {
		out := make(map[string]interface{}, len(e.rows[0])+1)
		for k, v := range e.rows[0] {
			out[k] = v
		}
		if e.why != "" {
			out["why"] = e.why
		}
		if compact {
			compactView(out)
		}
		return out
	}
	kind, ns, name := splitKey(e.key)
	out := map[string]interface{}{"id": e.key, "kind": kind, "name": name, "severity": e.severity, "rows": len(e.rows)}
	if ns != "" {
		out["namespace"] = ns
	}
	if e.why != "" {
		out["why"] = e.why
	}
	reasons := map[string]int{}
	pods, restarts, events := 0, 0, 0
	var members, messages, support []string
	var near []interface{}
	nearSeen := map[string]bool{}
	lastSeen := ""
	var timing map[string]interface{}
	best := e.bestRow()
	for _, row := range append([]map[string]interface{}{best}, e.rows...) {
		if m := rowText(row, "message"); m != "" && len(messages) < shapeMessagesMax && !containsString(messages, quoteText(m)) {
			messages = append(messages, quoteText(m))
		}
	}
	for _, row := range e.rows {
		reasons[rowText(row, "reason")]++
		if rowText(row, "kind") == "Pod" {
			pods++
			if len(members) < shapeMembersMax {
				members = append(members, rowText(row, "name"))
			}
		}
		restarts += intOf(row["restarts"])
		events += intOf(row["events"])
		if s := rowText(row, "last_seen"); s > lastSeen {
			lastSeen = s
		}
		if list, _ := row["support"].([]interface{}); len(list) > 0 {
			for _, s := range list {
				if text, _ := s.(string); text != "" && !containsString(support, text) {
					support = append(support, text)
				}
			}
		}
		list, _ := row["changed_near"].([]interface{})
		for _, n := range list {
			ch, _ := n.(map[string]interface{})
			key := rowText(ch, "kind") + "/" + rowText(ch, "name") + "@" + rowText(ch, "when")
			if !nearSeen[key] && len(near) < shapeNearMax {
				nearSeen[key] = true
				near = append(near, n)
			}
		}
		if t, _ := row["timing"].(map[string]interface{}); t != nil && (timing == nil || rowText(t, "first") < rowText(timing, "first") && rowText(t, "first") != "") {
			timing = t
		}
	}
	delete(reasons, "")
	out["reasons"] = reasons
	if pods > 0 {
		out["pods"] = pods
		out["pod_names"] = members
		if pods > len(members) {
			out["pod_names_more"] = pods - len(members)
		}
	}
	if len(messages) > 0 {
		out["message"] = messages[0]
		if len(messages) > 1 {
			out["other_message"] = messages[1]
		}
	}
	if restarts > 0 {
		out["restarts"] = restarts
	}
	if events > 0 {
		out["events"] = events
	}
	if lastSeen != "" {
		out["last_seen"] = lastSeen
	}
	if len(support) > 0 {
		out["support"] = support
	}
	if len(near) > 0 {
		out["changed_near"] = near
	}
	if timing != nil {
		out["timing"] = timing
	}
	for _, key := range []string{"background", "first_seen", "since", "ended_because"} {
		if v := rowText(best, key); v != "" {
			out[key] = v
		}
	}
	if compact {
		compactView(out)
	}
	return out
}

// bestRow is the row whose message says the most: a candidate's, then the most severe, then one an event wrote, then one
// with a message.
func (e *shapeEntry) bestRow() map[string]interface{} {
	best, score := e.rows[0], -1
	for _, row := range e.rows {
		s := 0
		if candidateKind(row) != "" {
			s += 16
		}
		s += 8 - 4*severityRank[rowText(row, "severity")]
		if intOf(row["events"]) > 0 {
			s += 2
		}
		if rowText(row, "message") != "" {
			s++
		}
		if s > score {
			best, score = row, s
		}
	}
	return best
}

func compactView(out map[string]interface{}) {
	delete(out, "timing")
	delete(out, "pod_names")
	delete(out, "other_message")
	if near, _ := out["changed_near"].([]interface{}); len(near) > shapeCompactNear {
		out["changed_near"] = near[:shapeCompactNear]
	}
	if m := rowText(out, "message"); utf8.RuneCountInString(m) > shapeQuoteChars/2 {
		r := []rune(beforeCut(m))
		out["message"] = string(r[:min(len(r), shapeQuoteChars/2)]) + "…"
	}
}

func splitKey(key string) (kind, ns, name string) {
	parts := strings.SplitN(key, "/", 3)
	switch len(parts) {
	case 3:
		return parts[0], parts[1], parts[2]
	case 2:
		return parts[0], "", parts[1]
	}
	return "", "", key
}

func quoteText(s string) string {
	if utf8.RuneCountInString(s) > shapeQuoteChars {
		r := []rune(beforeCut(s))
		return string(r[:min(len(r), shapeQuoteChars)]) + "…"
	}
	return s
}

func intOf(v interface{}) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case json.Number:
		i, _ := n.Int64()
		return int(i)
	}
	return 0
}

// issuesShape is the shaped answer: base holds the keys of the answer it replaces but issues, counts and total.
type issuesShape struct {
	base                         map[string]interface{}
	notes                        map[string]interface{}
	summary                      map[string]interface{}
	candidates, symptoms, others []*shapeEntry
	room                         int
}

// state is how much of each section an answer gives.
type shapeState struct {
	nCandidates, nSymptoms, nOther int
	compactCandidates, compactSyms bool
	notes                          bool
}

func (s *issuesShape) render(st shapeState) (string, error) {
	m := make(map[string]interface{}, len(s.base)+8)
	for k, v := range s.base {
		m[k] = v
	}
	summary := make(map[string]interface{}, len(s.summary)+1)
	for k, v := range s.summary {
		summary[k] = v
	}
	if out := s.leftOut(st); out != "" {
		summary["left_out"] = out
	}
	m["summary"] = summary
	views := func(entries []*shapeEntry, n int, compact bool) []map[string]interface{} {
		out := make([]map[string]interface{}, 0, n)
		for _, e := range entries[:n] {
			out = append(out, e.view(compact))
		}
		return out
	}
	m["candidates"] = views(s.candidates, st.nCandidates, st.compactCandidates)
	m["symptoms"] = views(s.symptoms, st.nSymptoms, st.compactSyms)
	m["other"] = views(s.others, st.nOther, false)
	notes := []string{}
	if st.notes {
		for k, v := range s.notes {
			m[k] = v
			notes = append(notes, k)
		}
		sort.Strings(notes)
	}
	return marshalOrdered(m, []string{"summary", "not_read", "not_read_note", "hint", "candidates", "symptoms", "other"}, append([]string{"shape_note"}, notes...))
}

// counted is n and the word, "entry" as "entries" and the others with an s when n is not 1.
func counted(n int, word string) string {
	if n != 1 {
		if base, ok := strings.CutSuffix(word, "entry"); ok {
			word = base + "entries"
		} else {
			word += "s"
		}
	}
	return fmt.Sprintf("%d %s", n, word)
}

func entryRows(entries []*shapeEntry) int {
	n := 0
	for _, e := range entries {
		n += len(e.rows)
	}
	return n
}

// leftOut says what a state leaves out of the answer, "" for nothing.
func (s *issuesShape) leftOut(st shapeState) string {
	var parts []string
	section := func(name string, entries []*shapeEntry, shown int) {
		if gone := len(entries) - shown; gone > 0 {
			parts = append(parts, fmt.Sprintf("%d of %d %s (%s)", gone, len(entries), name, counted(entryRows(entries[shown:]), "row")))
		}
	}
	section("candidates", s.candidates, st.nCandidates)
	section("symptom entries", s.symptoms, st.nSymptoms)
	section("other rows", s.others, st.nOther)
	var trimmed []string
	if st.compactCandidates && st.nCandidates > 0 {
		trimmed = append(trimmed, "the candidates")
	}
	if st.compactSyms && st.nSymptoms > 0 {
		trimmed = append(trimmed, "the symptom entries")
	}
	if !st.notes && len(s.notes) > 0 {
		parts = append(parts, "the notes on background, wiring and changed_near")
	}
	if len(parts) == 0 && len(trimmed) == 0 {
		return ""
	}
	out := fmt.Sprintf("to fit %d characters", s.room)
	if len(parts) > 0 {
		out += ", left out: " + strings.Join(parts, "; ")
	}
	if len(trimmed) > 0 {
		out += fmt.Sprintf("; %s are shown without timing, pod names, a second message or more than one changed_near, each message cut to %d characters",
			strings.Join(trimmed, " and "), shapeQuoteChars/2)
	}
	return out + ". Call issues again with namespace or severity to read them."
}

func (s *issuesShape) fits(st shapeState) (string, bool, error) {
	out, err := s.render(st)
	if err != nil {
		return "", false, err
	}
	return out, modelChars(out) <= s.room, nil
}

// most finds the largest n in [0, total] whose state fits (set(n) makes the state), and that answer; ok false when even 0 does not.
func (s *issuesShape) most(total int, set func(n int) shapeState) (shapeState, string, bool, error) {
	out, ok, err := s.fits(set(0))
	if err != nil || !ok {
		return set(0), out, false, err
	}
	low, high := 0, total
	for low < high {
		mid := (low + high + 1) / 2
		if _, ok, err := s.fits(set(mid)); err != nil {
			return set(0), "", false, err
		} else if ok {
			low = mid
		} else {
			high = mid - 1
		}
	}
	out, _, err = s.fits(set(low))
	return set(low), out, true, err
}

// answer is the largest answer that fits: other rows go first, then the symptom entries' detail and the entries, the
// notes, the candidates' detail, and the candidates last.
func (s *issuesShape) answer() (string, error) {
	st := shapeState{nCandidates: len(s.candidates), nSymptoms: len(s.symptoms), nOther: len(s.others), notes: true}
	if out, ok, err := s.fits(st); err != nil || ok {
		return out, err
	}
	steps := []func(shapeState) (shapeState, string, bool, error){
		func(st shapeState) (shapeState, string, bool, error) {
			return s.most(len(s.others), func(n int) shapeState { st.nOther = n; return st })
		},
		func(st shapeState) (shapeState, string, bool, error) {
			st.compactSyms = true
			return s.most(len(s.symptoms), func(n int) shapeState { st.nSymptoms = n; return st })
		},
		func(st shapeState) (shapeState, string, bool, error) {
			st.notes = false
			out, ok, err := s.fits(st)
			return st, out, ok, err
		},
		func(st shapeState) (shapeState, string, bool, error) {
			st.compactCandidates = true
			out, ok, err := s.fits(st)
			return st, out, ok, err
		},
		func(st shapeState) (shapeState, string, bool, error) {
			return s.most(len(s.candidates), func(n int) shapeState { st.nCandidates = n; return st })
		},
	}
	var out string
	for _, step := range steps {
		next, text, ok, err := step(st)
		if err != nil {
			return "", err
		}
		st, out = next, text
		if !ok {
			continue
		}
		// shorter symptom entries can leave room for other rows again
		if st.nSymptoms == len(s.symptoms) && st.nOther < len(s.others) {
			from, fitted := st.nOther, st
			_, text, ok, err := s.most(len(s.others)-from, func(n int) shapeState { fitted.nOther = from + n; return fitted })
			if err != nil {
				return "", err
			}
			if ok {
				return text, nil
			}
		}
		return out, nil
	}
	return out, nil
}

// shapedIssuesAnswer writes the answer of a cause-mode call from the rows handleIssues kept (Collector rows among them
// when the answer is not narrowed, PolicyViolation rows last with listedLast saying so), what it could not read and the
// namespaces' creation k8s-service gave, within what the model reads of limit characters.
func shapedIssuesAnswer(window int, generatedAt, namespace string, scope []string, kept []map[string]interface{}, notRead map[string]string,
	endedNotChecked, listedLast string, created map[string]string, limit int) (string, error) {
	now, err := time.Parse(time.RFC3339, generatedAt)
	if err != nil {
		now = time.Now()
	}
	var rows []map[string]interface{}
	for _, row := range kept {
		if row["kind"] == "Collector" {
			name, _ := row["name"].(string)
			notRead[name], _ = row["message"].(string)
			continue
		}
		rows = append(rows, row)
	}
	fresh := foldFresh(rows, created, now)
	base := map[string]interface{}{"window_minutes": window, "generated_at": generatedAt, "namespace": namespaceOrAll(namespace)}
	if len(scope) > 0 && namespace == "" {
		base["namespace"] = scope
	}
	if len(notRead) == 0 && len(rows) == 0 {
		base["hint"] = "Nothing is failing in the checked scope right now (pods, workloads, nodes, PVCs, Warning events in the window)."
	}
	if endedNotChecked != "" {
		base["ended_not_checked"] = endedNotChecked
	}
	if listedLast != "" {
		base["listed_last"] = listedLast
	}
	noteBackground(base, rows)
	// the wiring note says such a row can be why the callers fail: not of a port row nothing supports
	var wired []map[string]interface{}
	for _, row := range rows {
		if otherPlace(row) != 3 {
			wired = append(wired, row)
		}
	}
	noteWiring(base, wired)
	noteChanges(base, rows)
	return shapedIssues(base, rows, notRead, fresh, limit)
}

// shapedIssues sorts the rows into the sections and fits the answer.
func shapedIssues(base map[string]interface{}, rows []map[string]interface{}, notRead map[string]string, fresh []string, limit int) (string, error) {
	candidates, symptoms, others := groupEntries(rows)
	bySeverity := map[string]int{"critical": 0, "warning": 0, "info": 0}
	byKind, byNamespace := map[string]int{}, map[string]int{}
	for _, row := range rows {
		bySeverity[rowText(row, "severity")]++
		byKind[rowText(row, "kind")]++
		if ns := rowText(row, "namespace"); ns != "" {
			byNamespace[ns]++
		}
	}
	summary := map[string]interface{}{
		"namespace":      base["namespace"],
		"window_minutes": base["window_minutes"],
		"rows":           len(rows),
		"by_severity":    bySeverity,
		"by_kind":        byKind,
		"namespaces":     topNamespaces(byNamespace),
		"follow": fmt.Sprintf("%s (%s), then %s (%s), then %s", counted(len(candidates), "root-cause candidate"), counted(entryRows(candidates), "row"),
			counted(len(symptoms), "symptom entry"), counted(entryRows(symptoms), "row"), counted(len(others), "other row")),
	}
	if len(fresh) > 0 {
		summary["fresh"] = fresh
	}
	delete(base, "namespace")
	delete(base, "window_minutes")
	notes := map[string]interface{}{}
	for _, key := range []string{"listed_last", "background_total", "background_note", "wiring_note", "changes_note"} {
		if v, ok := base[key]; ok {
			notes[key] = v
			delete(base, key)
		}
	}
	if len(notRead) > 0 {
		base["not_read"] = notRead
		base["not_read_note"] = issuesNotReadNote
		delete(base, "hint")
	}
	base["shape_note"] = issuesShapeNote
	s := &issuesShape{base: base, notes: notes, summary: summary, candidates: candidates, symptoms: symptoms, others: others, room: shapeRoom(limit)}
	return s.answer()
}

// topNamespaces is the count of rows of each namespace, the shapeNamespaces with the most and how many more.
func topNamespaces(counts map[string]int) map[string]interface{} {
	names := make([]string, 0, len(counts))
	for ns := range counts {
		names = append(names, ns)
	}
	sort.Slice(names, func(i, j int) bool {
		if counts[names[i]] != counts[names[j]] {
			return counts[names[i]] > counts[names[j]]
		}
		return names[i] < names[j]
	})
	out := map[string]interface{}{}
	for i, ns := range names {
		if i == shapeNamespaces {
			out["more_namespaces"] = len(names) - i
			break
		}
		out[ns] = counts[ns]
	}
	return out
}
