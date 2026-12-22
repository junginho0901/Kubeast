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
var amFlowPair = regexp.MustCompile(`([{,][ \t]*["']?)([A-Za-z0-9_]+)(["']?[ \t]*:[ \t]*)('[^']*'|"[^"]*"|[^,}\]\s{\[](?:[^,}\]]*[^,}\]\s])?)`)

var amSecretKeys = map[string]bool{
	"url": true, "routing_key": true, "service_key": true, "user_key": true, "bot_token": true, "api_key": true,
	"api_secret": true, "token": true, "password": true, "credentials": true, "authorization": true,
	"bearer_token": true, "secret": true, "auth_password": true, "auth_secret": true, "auth_token": true,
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
	return i > n || i == n && strings.HasPrefix(strings.TrimSpace(line), "-")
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
type amCount struct{ counted, own int }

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
	changed := &amCount{}
	// topIndent: indent of the open `receivers:` / `global:` key; cfgIndent: of the open `*_configs:` key inside receivers
	topIndent, topName, cfgIndent := -1, "", -1
	for i := 0; i < len(lines); i++ {
		raw := lines[i]
		line := strings.TrimSuffix(raw, "\r")
		cr := raw[len(line):]
		if amBlank(line) {
			out = append(out, raw)
			continue
		}
		if topIndent >= 0 && !amInside(line, topIndent) {
			topIndent, topName, cfgIndent = -1, "", -1
		}
		if cfgIndent >= 0 && !amInside(line, cfgIndent) {
			cfgIndent = -1
		}
		inScope := topIndent >= 0 && (topName == "global" || cfgIndent >= 0)
		key := ""
		if m := amSection.FindStringSubmatch(line); m != nil {
			key = m[1]
		} else if m := amFlowHead.FindStringSubmatch(line); m != nil {
			key = m[1]
		}
		if key != "" {
			switch {
			case topIndent < 0 && (key == "receivers" || key == "global"):
				topIndent, topName = amIndent(line), key
			case topName == "receivers" && cfgIndent < 0 && amIsConfigs(key):
				cfgIndent = amIndent(line)
			}
			if amFlowHead.MatchString(line) && (inScope || topIndent >= 0) {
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
		if strings.Contains(line, "{") {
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
	if changed.counted+changed.own == 0 {
		return s
	}
	st.add("alertmanager", changed.counted)
	return strings.Join(out, "\n")
}
