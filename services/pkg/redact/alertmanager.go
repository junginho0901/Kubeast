package redact

import (
	"regexp"
	"strings"
)

// Alertmanager configuration (https://prometheus.io/docs/alerting/latest/configuration/): a receiver's notification
// settings hold where a message is sent and the secret that lets it in. The key-name rule leaves `url` and `*_url` alone
// on purpose (they are mostly addresses); under `receivers:` and `global:` of this file they are the secret itself, so
// this rule knows the file's shape and masks the values there, keeping every key and the receiver names.

const alertmanagerPlaceholder = "<secret>"

// amKeyLine: `key: value` or `- key: value`. Group 1 = prefix through the colon and spaces, 2 = key, 3 = value.
var amKeyLine = regexp.MustCompile(`^([ \t]*(?:-[ \t]+)*([A-Za-z0-9_]+)[ \t]*:[ \t]+)(.*)$`)

var amSection = regexp.MustCompile(`^[ \t]*(?:-[ \t]+)*([A-Za-z0-9_]+):[ \t]*(?:#.*)?$`)

var amSecretKeys = map[string]bool{
	"url": true, "routing_key": true, "service_key": true, "user_key": true, "bot_token": true, "api_key": true,
	"api_secret": true, "token": true, "password": true, "credentials": true, "authorization": true,
	"bearer_token": true, "secret": true, "auth_password": true, "auth_secret": true, "auth_token": true,
}

func amKeyIsSecret(key string) bool {
	k := strings.ToLower(key)
	return amSecretKeys[k] || strings.HasSuffix(k, "_url")
}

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

func maskAlertmanagerConfig(s string, st *Stats) string {
	if !strings.Contains(s, "receivers:") || !strings.Contains(s, "_configs:") {
		return s
	}
	lines := strings.Split(s, "\n")
	changed := 0
	// section: indent of the open `receivers:` / `global:` key, and of the open `*_configs:` key inside receivers
	topIndent, topName, cfgIndent := -1, "", -1
	for i, raw := range lines {
		line := strings.TrimSuffix(raw, "\r")
		if amBlank(line) {
			continue
		}
		if topIndent >= 0 && !amInside(line, topIndent) {
			topIndent, topName, cfgIndent = -1, "", -1
		}
		if cfgIndent >= 0 && !amInside(line, cfgIndent) {
			cfgIndent = -1
		}
		if m := amSection.FindStringSubmatch(line); m != nil {
			key := m[1]
			switch {
			case topIndent < 0 && (key == "receivers" || key == "global"):
				topIndent, topName = amIndent(line), key
			case topName == "receivers" && cfgIndent < 0 && strings.HasSuffix(key, "_configs"):
				cfgIndent = amIndent(line)
			}
			continue
		}
		if topIndent < 0 || topName == "receivers" && cfgIndent < 0 {
			continue
		}
		m := amKeyLine.FindStringSubmatch(line)
		if m == nil || !amKeyIsSecret(m[2]) {
			continue
		}
		value := strings.TrimSpace(m[3])
		if value == "" || value == alertmanagerPlaceholder || value == "|" || value == ">" || strings.HasPrefix(value, "#") {
			continue
		}
		lines[i] = m[1] + alertmanagerPlaceholder + raw[len(line):]
		changed++
	}
	if changed == 0 {
		return s
	}
	st.add("alertmanager", changed)
	return strings.Join(lines, "\n")
}
