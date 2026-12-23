package redact

import (
	"regexp"
	"strings"
)

// Alertmanager configuration (https://prometheus.io/docs/alerting/latest/configuration/): a receiver's notification
// settings hold where a message is sent and the secret that lets it in. The key-name rule leaves `url` and `*_url` alone
// on purpose (they are mostly addresses); under `receivers:` and `global:` of this file they are the secret itself, so
// this rule knows the file's shape and masks the values there, keeping every key and the receiver names. The same keys
// in camelCase (the prometheus-operator AlertmanagerConfig: `webhookConfigs`, `apiURL`, `routingKey`) are read the same.
// A value is masked in block form (`url: x`), in flow form (`- {url: x}`, `webhook_configs: [{url: x}]`) and as a block
// scalar (`url: >-` and the lines under it). Python twin: app/services/redact.py `_mask_alertmanager_config`.

// The placeholder starts with `<REDACTED:` like every other one, so the Helm keep and the write refusals recognise it.
const alertmanagerPlaceholder = "<REDACTED:alertmanager_secret>"

// amKeyLine: `key: value` or `- key: value`. Group 1 = the indent and dashes before the key, 2 = key, 3 = from the colon
// through the spaces after it, 4 = value.
var amKeyLine = regexp.MustCompile(`^([ \t]*(?:-[ \t]+)*)"?([A-Za-z0-9_]+)"?([ \t]*:[ \t]+)(.*)$`)

var amSection = regexp.MustCompile(`^[ \t]*(?:-[ \t]+)*"?([A-Za-z0-9_]+)"?:[ \t]*(?:#.*)?$`)

// amFlowHead: a key whose value opens a flow collection (`receivers: [`, `webhook_configs: [{url: x}]`).
var amFlowHead = regexp.MustCompile(`^[ \t]*(?:-[ \t]+)*"?([A-Za-z0-9_]+)"?[ \t]*:[ \t]*[\[{]`)

// amFlowPair: `key: value` after a `{` or `,` of a flow collection. Group 1 = through the key's opening quote, 2 = key,
// 3 = from the closing quote through the spaces after the colon, 4 = value.
var amFlowPair = regexp.MustCompile(`([{,][ \t]*["']?)([A-Za-z0-9_]+)(["']?[ \t]*:[ \t]*)('(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^,}\]\s{\[](?:[^,}\]]*[^,}\]\s])?)`)

// `http_config.http_headers.<name>.secrets`: the list of a header's secret values. Its `values` and `files` stay, and so
// does a `secrets` key anywhere else, so it is read only under an `http_headers` key.
var (
	// amHeadersKey: where `http_headers` is written. Group 1 = what stands before the key.
	amHeadersKey = regexp.MustCompile(`^([ \t]*(?:-[ \t]+)*)"?(?:http_headers|httpHeaders)"?[ \t]*:`)
	// amSecretsKey: group 1 = the indent and dashes (block) or through the `{`/`,` (flow) before the key.
	amSecretsKey = regexp.MustCompile(`(^[ \t]*(?:-[ \t]+)*|[{,][ \t]*)["']?secrets["']?[ \t]*:`)
	// amProxyKey: where `proxy_connect_header` is written; every value under it is a secret, whatever the header's name
	// (amAnyKey).
	amProxyKey = regexp.MustCompile(`(^[ \t]*(?:-[ \t]+)*|[{,][ \t]*)["']?proxy_connect_header["']?[ \t]*:`)
	// a header's name may hold any character but the flow ones; a plain one is a key only with a blank after its colon.
	amAnyKey = regexp.MustCompile(`(^[ \t]*(?:-[ \t]+)*|[{,][ \t]*)(?:"(?:[^"\\]|\\.)*"[ \t]*:|'(?:[^']|'')*'[ \t]*:|(?:[^ \t"'{}\[\],#:\-]|-[^ \t{}\[\],:])[^{}\[\],:]*:(?:[ \t]+|$))`)
	// amComment: a line commented out, `# url: x`. Group 1 = through the spaces after the colon, 2 = key, 3 = a value of
	// one word or a scheme and its token (a longer text is prose), 4 = a comment after it.
	amComment = regexp.MustCompile(`^([ \t]*#[ \t#]*(?:-[ \t]+)*["']?([A-Za-z0-9_]+)["']?[ \t]*:[ \t]+)((?:[Bb]earer|[Bb]asic)[ \t]+[^ \t]+|[^ \t]+)([ \t]*|[ \t]+#.*)$`)
	// commented out inside a header's block: a list behind any key, and a list item of one word
	amCommentSecrets = regexp.MustCompile(`^([ \t]*#.*?["']?secrets["']?[ \t]*:[ \t]*)(\[[^\]]*\]?)`)
	amCommentList    = regexp.MustCompile(`^([ \t]*#[ \t#]*(?:-[ \t]+)*[^ \t:{}\[\]#][^ \t:{}\[\]]*:[ \t]*)(\[[^\]]*\]?)`)
	amCommentItem    = regexp.MustCompile(`^([ \t]*#[ \t#]*-[ \t]+)([^ \t{\[]*[^ \t{\[:])([ \t]*)$`)
	// amLeftover: what an earlier rule leaves of a flow collection it wrote over, `name: <REDACTED:…>,`; the rest of the
	// collection is on the deeper lines. The name's first character is no blank, so one line is read once.
	amLeftover = regexp.MustCompile(`^([ \t]*(?:-[ \t]+)*)(?:(?:[^{}\[\]: \t\-#]|-[^{}\[\]: \t])[^{}\[\]:]*)?:[ \t]*<REDACTED:[^>]*>[ \t]*(?:,[ \t]*)?$`)
)

// amCommented masks a secret key's value on a commented line of an Alertmanager section. header: the line is in a
// header's block too.
func amCommented(line string, header bool, c *amCount) string {
	list := func(re *regexp.Regexp) {
		if m := re.FindStringSubmatchIndex(line); m != nil {
			if v := line[m[4]:m[5]]; v != "[]" && v != "["+alertmanagerPlaceholder+"]" {
				amCountValue(v, c)
				line = line[:m[4]] + "[" + alertmanagerPlaceholder + "]" + line[m[5]:]
			}
		}
	}
	list(amCommentSecrets)
	if header {
		list(amCommentList)
		if m := amCommentItem.FindStringSubmatch(line); m != nil && !strings.HasPrefix(m[2], "<REDACTED:") {
			c.note(m[2])
			line = m[1] + alertmanagerPlaceholder + m[3]
		}
	}
	if strings.Contains(line, "{") {
		line = amFlow(line, c)
	}
	m := amComment.FindStringSubmatch(line)
	if m == nil || !amKeyIsSecret(m[2]) || strings.Contains(m[3], "<REDACTED:") {
		return line
	}
	c.note(m[3])
	return m[1] + alertmanagerPlaceholder + m[4]
}

var amSecretKeys = map[string]bool{
	"url": true, "routing_key": true, "service_key": true, "user_key": true, "bot_token": true, "api_key": true,
	"api_secret": true, "token": true, "password": true, "credentials": true, "authorization": true,
	"bearer_token": true, "secret": true, "auth_password": true, "auth_secret": true, "auth_token": true,
	"app_token": true, "slack_app_token": true, "token_id": true, "rocketchat_token_id": true, "rocketchat_token": true,
	"alert_source_token": true, "secret_key": true, "client_secret": true, "smtp_auth_password": true,
	"smtp_auth_secret": true, "victorops_api_key": true, "opsgenie_api_key": true, "wechat_api_secret": true,
	"telegram_bot_token": true,
}

func amKeyIsSecret(key string) bool {
	k := normalizeKey(key)
	return amSecretKeys[k] || strings.HasSuffix(k, "_url")
}

func amIsConfigs(key string) bool { return strings.HasSuffix(normalizeKey(key), "_configs") }

func amIndent(line string) int { return len(line) - len(strings.TrimLeft(line, " \t")) }

// amInside: a line belongs to the block of a key at indent n when it is deeper, or a list item at the key's own indent.
func amInside(line string, n int) bool {
	i := amIndent(line)
	return i > n || i == n && amDash(strings.TrimSpace(line))
}

// amDash: whether the trimmed line is a list item. `-X:` is a key.
func amDash(t string) bool {
	return t == "-" || strings.HasPrefix(t, "- ") || strings.HasPrefix(t, "-\t")
}

func amBlank(line string) bool {
	t := strings.TrimSpace(line)
	return t == "" || strings.HasPrefix(t, "#")
}

func amHolds(s string) bool {
	if !strings.Contains(s, "receivers:") {
		return false
	}
	return strings.Contains(s, "_configs:") || strings.Contains(s, "Configs:")
}

// amOwnPlaceholder is what Alertmanager's own status API writes for a secret. It is rewritten to alertmanagerPlaceholder
// and not counted as a value masked, since nothing was hidden by this rule.
const amOwnPlaceholder = "<secret>"

// amCount: counted = values this rule hid, own = Alertmanager's own placeholders it rewrote (not counted).
// scan is what may still be read past a line to find where a value ends; floor the indent of the line that opened the
// collection the line stands in, -1 outside one.
type amCount struct{ counted, own, scan, floor int }

func (c *amCount) note(value string) {
	switch {
	case value == amOwnPlaceholder:
		c.own++
	case !strings.HasPrefix(value, "<REDACTED:"):
		c.counted++
	}
}

// amFlow masks the secret keys' values of the flow collections on one line.
func amFlow(line string, c *amCount) string {
	if !strings.ContainsAny(line, "{,") {
		return line
	}
	return amFlowPair.ReplaceAllStringFunc(line, func(m string) string {
		sub := amFlowPair.FindStringSubmatch(m)
		if !amKeyIsSecret(sub[2]) || sub[4] == alertmanagerPlaceholder {
			return m
		}
		c.note(sub[4])
		return sub[1] + sub[2] + sub[3] + alertmanagerPlaceholder
	})
}

func maskAlertmanagerConfig(s string, st *Stats) string {
	if !amHolds(s) {
		return s
	}
	lines := strings.Split(s, "\n")
	out := make([]string, 0, len(lines))
	changed := &amCount{scan: 4*len(s) + 1<<16}
	// flowFrom, flowEnd: the lines of a header's collection that goes on; proxyStart, proxyEnd: the same for a
	// `proxy_connect_header: {…}`, whose keys are all read
	flowFrom, flowEnd, proxyStart, proxyEnd := -1, -1, -1, amSpot{-1, 0}
	// topIndent: indent of the open `receivers:` / `global:` key; cfgIndent: of the open `*_configs:` key inside receivers
	topIndent, topName, cfgIndent := -1, "", -1
	// headersIndent: column of the open `http_headers:` key; under: a `secrets` list's items, waiting for their key line
	// proxyIndent: the same for `proxy_connect_header:`
	headersIndent, proxyIndent := -1, -1
	// tracingIndent: of the open `tracing:` key, of which only the headers' secrets are read. A `receivers:` or `global:`
	// under it opens as anywhere else. commented: a section written after `#`, until the next line of its own.
	tracingIndent := -1
	commented, commentedProxy := false, false
	var under []string
	// joinAt: where in out the line stands that goes behind carry, without the joinPad blanks it was given
	joinAt, joinPad, carry := -1, 0, ""
	join := func() {
		if joinAt >= 0 && joinAt < len(out) {
			out[joinAt] = carry + out[joinAt][min(joinPad, len(out[joinAt])):]
			joinAt, joinPad, carry = -1, 0, ""
		}
	}
	for i := 0; i < len(lines); i++ {
		join()
		out, under = append(out, under...), nil
		raw := lines[i]
		line := strings.TrimSuffix(raw, "\r")
		cr := raw[len(line):]
		if amBlank(line) {
			if body := strings.TrimLeft(line, "# \t"); body != "" {
				commented = commented || body == "global:" || body == "receivers:"
				commentedProxy = commentedProxy || strings.HasPrefix(body, "proxy_connect_header:")
				if topIndent >= 0 || tracingIndent >= 0 || commented {
					raw = amCommented(line, headersIndent >= 0 || proxyIndent >= 0 || commentedProxy, changed) + cr
				}
			}
			out = append(out, raw)
			continue
		}
		commented, commentedProxy = false, false
		// joined: this is the rest of a line a value ended on; its indent says nothing
		joined := joinAt >= 0 && joinAt == len(out)
		// held: a header's collection opened above goes on here, so the line's indent says nothing
		held := i > flowFrom && i <= flowEnd || joined
		if tracingIndent >= 0 && !held && !amInside(line, tracingIndent) {
			tracingIndent = -1
		}
		if topIndent >= 0 && !held && !amInside(line, topIndent) {
			topIndent, topName, cfgIndent = -1, "", -1
		}
		if cfgIndent >= 0 && !held && !amInside(line, cfgIndent) {
			cfgIndent = -1
		}
		// the line's own key opens its section before its values are read: `receivers: [{…}]` is written on one line
		key, flowHead := "", false
		if m := amFlowHead.FindStringSubmatch(line); m != nil {
			key, flowHead = m[1], true
		} else if m := amSection.FindStringSubmatch(line); m != nil {
			key = m[1]
		}
		if key != "" {
			switch {
			case topIndent < 0 && (key == "receivers" || key == "global"):
				topIndent, topName = amIndent(line), key
			case topIndent < 0 && key == "tracing":
				tracingIndent = amIndent(line)
			case topIndent < 0 && key == "event_recorder":
				// its webhook_outputs' URLs and http_config are read as global's
				topIndent, topName = amIndent(line), "global"
			case topName == "receivers" && cfgIndent < 0 && amIsConfigs(key):
				cfgIndent = amIndent(line)
			}
		}
		inScope := topIndent >= 0 && (topName == "global" || cfgIndent >= 0)
		open := topIndent >= 0 || tracingIndent >= 0
		// in a collection that never closes (a cut text) indentation closes nothing, and a block value is still read
		inFlow := held && (flowEnd < len(lines) || joined)
		if headersIndent >= 0 && !held && !amInside(line, headersIndent) {
			headersIndent = -1
		}
		if open && (strings.Contains(line, "http_headers") || strings.Contains(line, "httpHeaders")) {
			if m := amHeadersKey.FindStringSubmatch(line); m != nil {
				headersIndent = len(m[1])
			} else {
				headersIndent = amIndent(line)
			}
		}
		if proxyIndent >= 0 && !held && !amInside(line, proxyIndent) {
			proxyIndent = -1
		}
		if (headersIndent >= 0 || proxyIndent >= 0) && strings.Contains(line, "<REDACTED:") {
			if m := amLeftover.FindStringSubmatch(line); m != nil {
				if end, content := amValueTail(lines, i, len(m[1]), false, 0); content && (end != i+1 || strings.TrimSpace(lines[end]) != alertmanagerPlaceholder) {
					first := i + 1
					for amBlank(strings.TrimSuffix(lines[first], "\r")) {
						first++
					}
					changed.counted++
					under = []string{lines[first][:amIndent(lines[first])] + alertmanagerPlaceholder + amCR(lines[end])}
					out = append(out, line+cr)
					i = end
					continue
				}
			}
		}
		// from: where the keys of a block's `proxy_connect_header:` start; flows: the ones written as `{…}` on this line,
		// whose keys are read up to their own closing bracket
		from := 0
		var flows [][2]int
		done := 0
		if i == proxyEnd.line {
			// the braces opened above close here: their keys are read up to that bracket, the rest is a line as any other
			done = proxyEnd.col
			flows = append(flows, [2]int{0, done})
			proxyStart, proxyEnd = -1, amSpot{-1, 0}
		}
		if open && i > proxyEnd.line && strings.Contains(line, "proxy_connect_header") {
			for _, m := range amProxyKey.FindAllStringSubmatchIndex(line, -1) {
				if m[0] < done {
					continue
				}
				start, _ := amProps(line, amSkip(line, m[1]))
				braces := start < len(line) && line[start] == '{'
				if !braces && m[2] == 0 && !strings.ContainsAny(line[:m[3]], "{,") {
					proxyIndent, from = m[3], m[1]
					break
				}
				if braces {
					if end, ok := amFlowClose(line, start); ok {
						flows, done = append(flows, [2]int{m[1], end}), end
						continue
					}
					end, ok := amScan(line, lines, i, start, &changed.scan)
					if !ok {
						end = amSpot{len(lines), 0} // a cut text: every key below is one of the braces'
					}
					proxyStart, proxyEnd, from = i, end, m[1]
					break
				} else if start < len(line) && line[start] != '#' {
					continue
				}
				proxyIndent, from = amIndent(line), m[1]
				break
			}
		}
		// a collection of a header that goes on: indentation says nothing until it closes
		if i > flowEnd && (headersIndent >= 0 || proxyIndent >= 0 || i == proxyStart) && strings.ContainsAny(line, "{[") {
			if closers, at := amBrackets(line); closers != nil {
				if end, ok := amScan(line, lines, i, at, &changed.scan); !ok {
					flowFrom, flowEnd = i, len(lines) // a cut text: it never closes
				} else if end.line > i {
					flowFrom, flowEnd = i, end.line
				}
			}
		}
		changed.floor = -1
		if flowFrom >= 0 && i <= flowEnd {
			changed.floor = amIndent(lines[flowFrom])
		}
		end, tail := i, -1
		if proxyIndent >= 0 {
			line, under, end, tail = amHeaderSecrets(lines, i, line, amAnyKey, append(flows, [2]int{from, -1}), inFlow, &cr, changed)
		} else {
			// what is written over before from and before the closing column leaves the text after them as long as it was
			size := len(line)
			if len(flows) > 0 {
				line, _, _, _ = amHeaderSecrets(lines, i, line, amAnyKey, flows, inFlow, &cr, changed)
			}
			if i < proxyEnd.line {
				pos := 0
				if i == proxyStart {
					pos = len(line) - (size - from)
					if headersIndent >= 0 {
						line, _, _, _ = amHeaderSecrets(lines, i, line, amSecretsKey, [][2]int{{0, pos}}, inFlow, &cr, changed)
						pos = len(line) - (size - from)
					}
				}
				line, under, end, tail = amHeaderSecrets(lines, i, line, amAnyKey, [][2]int{{pos, -1}}, inFlow || i != proxyStart, &cr, changed)
			} else if headersIndent >= 0 {
				line, under, end, tail = amHeaderSecrets(lines, i, line, amSecretsKey, [][2]int{{0, -1}}, inFlow, &cr, changed)
			}
		}
		if tail >= 0 {
			// the rest of the line the value ends on is read next, at this line's indent, and written behind this one
			pad := amIndent(line)
			head := line[min(joinPad, len(line)):]
			if open {
				head = amFlow("{"+head, changed)[1:] // the line's first key is one of the collection's too
			}
			carry += head
			if end == proxyEnd.line {
				proxyEnd.col += pad - tail
			}
			lines[end] = line[:pad] + lines[end][tail:]
			joinAt, joinPad = len(out), pad
			i = end - 1
			continue
		}
		i = end
		if key != "" {
			if flowHead && open {
				line = amFlow(line, changed)
			}
			out = append(out, line+cr)
			continue
		}
		if !inScope {
			// a receiver written whole in flow form, `- {name: a, webhook_configs: [{url: x}]}`, has no `*_configs:` line
			if topName == "receivers" && strings.Contains(line, "{") {
				line = amFlow(line, changed)
			}
			out = append(out, line+cr)
			continue
		}
		if joined || strings.Contains(line, "{") {
			line = amFlow(line, changed)
		}
		m := amKeyLine.FindStringSubmatch(line)
		if m == nil || !amKeyIsSecret(m[2]) {
			out = append(out, line+cr)
			continue
		}
		value := strings.TrimSpace(m[4])
		if value == "" || value == alertmanagerPlaceholder || strings.HasPrefix(value, "#") {
			out = append(out, line+cr)
			continue
		}
		changed.note(value)
		out = append(out, m[1]+m[2]+m[3]+alertmanagerPlaceholder+cr)
		if value[0] == '|' || value[0] == '>' {
			// a block scalar: the lines under it are the value
			keyCol, end := len(m[1]), i
			for j := i + 1; j < len(lines); j++ {
				l := strings.TrimSuffix(lines[j], "\r")
				if strings.TrimSpace(l) == "" {
					continue
				}
				if amIndent(l) <= keyCol {
					break
				}
				end = j
			}
			i = end
		}
	}
	join()
	out = append(out, under...)
	if changed.counted+changed.own == 0 {
		return s
	}
	st.add("alertmanager", changed.counted)
	return strings.Join(out, "\n")
}
