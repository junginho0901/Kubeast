package alerts

import (
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// The settings of a receiver that are given with AI_ALERT_ROUTING on to a read that asks for them, by the fields of Alertmanager's configuration
// documentation (v0.35). Both lists are allow lists: a field in neither leaves nothing, not even its name, so a field a
// later Alertmanager adds is not given until it is listed. `values` are the fields the documentation does not type as a
// secret (URLs left out: they are read as secrets). A field a key is easily typed into by mistake is given only in the
// shape it takes (valueShape), else it is only said to be set. `set` fields are reported as configured, never with
// their value; only a `*_file` field's path is given, and only one with a / in it. Grafana's own integrations have no list and give their kind alone.

const (
	maxReceiverIntegrations = 5
	maxResponders           = 5
)

// Integration is one integration of a receiver.
type Integration struct {
	Kind string `json:"kind"`
	// Values are the listed non-secret fields, as the store's configuration holds them (global defaults applied).
	Values map[string]interface{} `json:"values,omitempty"`
	// Auth names how its HTTP client authenticates: basic_auth, authorization or oauth2.
	Auth string     `json:"auth,omitempty"`
	Set  []SetField `json:"set,omitempty"`
	// ValuesWrittenIn names, for a value the global section holds too, that either of the two may be where it is written.
	ValuesWrittenIn map[string]string `json:"values_written_in,omitempty"`
}

// SetField is a field that is configured and whose value is not given.
type SetField struct {
	Field string `json:"field"`
	// From is inline (written in the receiver or in global) or file (read from Path).
	From string `json:"from"`
	Path string `json:"path,omitempty"`
	// Why is said of a field whose value may be given and is not, for the form it has.
	Why       string `json:"why,omitempty"`
	WrittenIn string `json:"written_in,omitempty"`
}

const (
	whyUserName = "a user name is given only when it is a mail address, since some services take a key there"
	whyForm     = "not in this field's usual form"
)

var userNameFields = map[string]bool{"http_config.basic_auth.username": true, "auth_username": true, "auth_identity": true, "responders.username": true}

func whyHidden(name string) string {
	if userNameFields[name] {
		return whyUserName
	}
	return whyForm
}

// globalFields are, by integration, the fields the global section has a counterpart of, named with the prefix
// (Alertmanager v0.35.1 config/config.go fills a receiver's empty one from it). hello, require_tls and
// force_implicit_tls are left out: global always holds Alertmanager's default of them.
var globalFields = map[string]struct{ prefix, fields string }{
	"email":      {"smtp_", "from smarthost auth_username auth_identity auth_password auth_password_file auth_secret auth_secret_file"},
	"slack":      {"slack_", "api_url api_url_file app_token app_token_file app_url"},
	"pagerduty":  {"pagerduty_", "url"},
	"opsgenie":   {"opsgenie_", "api_url api_key api_key_file"},
	"victorops":  {"victorops_", "api_url api_key api_key_file"},
	"wechat":     {"wechat_", "api_url api_secret api_secret_file"},
	"telegram":   {"telegram_", "api_url bot_token bot_token_file"},
	"rocketchat": {"rocketchat_", "api_url token token_file token_id token_id_file"},
	"mattermost": {"mattermost_", "webhook_url webhook_url_file"},
	"webex":      {"webex_", "api_url"},
	"jira":       {"jira_", "api_url"},
}

// globalName is the global section's counterpart of an integration's field, "" for one with none.
func globalName(kind, name string) string {
	switch {
	case kind == "email" && strings.HasPrefix(name, "tls_config."):
		return "smtp_" + name
	case kind != "email" && strings.HasPrefix(name, "http_config."):
		return name
	case kind == "wechat" && name == "corp_id":
		return "wechat_api_corp_id"
	}
	if g := globalFields[kind]; slices.Contains(words(g.fields), name) {
		return g.prefix + name
	}
	return ""
}

// writtenIn says of a receiver's value that reads the same as the global section's that the answer cannot tell which of
// the two holds it; "" where the receiver's own is the only place it can be. A store answering with no global section
// is told of every field that has a counterpart. The values are compared here and not given.
func writtenIn(kind, name string, v interface{}, global map[string]interface{}) string {
	g := globalName(kind, name)
	if g == "" {
		return ""
	}
	if global == nil {
		return "receiver or global"
	}
	// Alertmanager adds the slash behind some URLs itself
	text := func(v interface{}) string { return strings.TrimSuffix(fmt.Sprint(v), "/") }
	if had := field(global, g); had == nil || had == "" || text(had) != text(v) {
		return ""
	}
	return "receiver or global." + g
}

type settingsOf struct{ values, set []string }

func words(s string) []string { return strings.Fields(s) }

var integrationSettings = map[string]settingsOf{
	"discord": {words("username"), words("webhook_url webhook_url_file")},
	"email": {words("to from smarthost hello require_tls force_implicit_tls auth_username auth_identity"),
		words("auth_password auth_password_file auth_secret auth_secret_file tls_config.ca_file tls_config.cert_file tls_config.key_file tls_config.key")},
	"mattermost": {words("channel username"), words("webhook_url webhook_url_file")},
	"msteams":    {nil, words("webhook_url webhook_url_file")},
	"msteamsv2":  {nil, words("webhook_url webhook_url_file")},
	"jira":       {words("project issue_type api_type"), words("api_url")},
	"opsgenie":   {words("tags priority entity update_alerts responders"), words("api_key api_key_file api_url")},
	"pagerduty":  {words("severity component group class"), words("routing_key routing_key_file service_key service_key_file url")},
	"incidentio": {words("max_alerts timeout"), words("url url_file alert_source_token alert_source_token_file")},
	"pushover":   {words("device sound retry expire ttl"), words("user_key user_key_file token token_file")},
	"rocketchat": {words("channel"), words("token token_file token_id token_id_file api_url")},
	"slack": {words("channel username update_message post_updates_to_thread"),
		words("api_url api_url_file app_token app_token_file app_url")},
	"sns": {words("topic_arn target_arn sigv4.region sigv4.role_arn sigv4.profile"),
		words("api_url phone_number sigv4.access_key sigv4.secret_key")},
	"telegram":  {words("chat_id message_thread_id parse_mode disable_notifications"), words("bot_token bot_token_file chat_id_file api_url")},
	"victorops": {words("routing_key message_type"), words("api_key api_key_file api_url")},
	"webex":     {words("room_id"), words("api_url")},
	"webhook":   {words("max_alerts timeout"), words("url url_file")},
	"wechat":    {words("corp_id agent_id to_user to_party to_tag message_type"), words("api_secret api_secret_file api_url")},
}

// commonSettings are read of every listed integration.
var commonSettings = settingsOf{
	words("send_resolved http_config.basic_auth.username http_config.authorization.type http_config.oauth2.client_id"),
	words("http_config.basic_auth.username_file http_config.basic_auth.password http_config.basic_auth.password_file " +
		"http_config.authorization.credentials http_config.authorization.credentials_file " +
		"http_config.bearer_token http_config.bearer_token_file " +
		"http_config.oauth2.client_secret http_config.oauth2.client_secret_file http_config.oauth2.token_url " +
		"http_config.oauth2.client_certificate_key http_config.oauth2.client_certificate_key_file " +
		"http_config.oauth2.tls_config.key http_config.proxy_url " +
		"http_config.tls_config.ca_file http_config.tls_config.cert_file http_config.tls_config.key_file http_config.tls_config.key"),
}

var responderFields = words("type name username id")

var (
	mailShape     = regexp.MustCompile(`^[^@\s:/]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$`)
	hostPortShape = regexp.MustCompile(`^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+)(:[0-9]{1,5})?$`)
	templatePart  = regexp.MustCompile(`\{\{[^{}]*\}\}`)
	arnForm       = regexp.MustCompile(`^arn:[a-z-]+:[a-z0-9-]+:[a-z0-9-]*:[0-9]*:[A-Za-z0-9_./+=,@-]+$`)
)

// shape is what a text must look like.
type shape interface{ MatchString(string) bool }

type shapeFunc func(string) bool

func (f shapeFunc) MatchString(v string) bool { return f(v) }

// addressShape is a list of mail addresses: each an address, "Name <address>", or made by a template.
var addressShape = shapeFunc(func(v string) bool {
	for _, part := range strings.Split(templatePart.ReplaceAllString(v, "t.example"), ",") {
		part = strings.TrimSpace(part)
		if name, rest, ok := strings.Cut(part, "<"); ok {
			address, closed := strings.CutSuffix(rest, ">")
			if !closed || strings.ContainsAny(name, "@:/=") {
				return false
			}
			part = address
		}
		if part != "t.example" && !mailShape.MatchString(part) {
			return false
		}
	}
	return true
})

// arnShape is an ARN of the usual six parts, or a template; free text behind "arn:" is not one.
var arnShape = shapeFunc(func(v string) bool {
	whole := templatePart.ReplaceAllString(v, "")
	return whole == "" || arnForm.MatchString(templatePart.ReplaceAllString(v, "1"))
})

// pathShape is a file path as written from the root or from the configuration's folder; other text in a *_file field
// is not given.
func pathShape(v string) bool {
	rooted := strings.HasPrefix(v, "/") || strings.HasPrefix(v, "./") || strings.HasPrefix(v, "../")
	return rooted && !strings.ContainsAny(v, "=+@")
}

// valueShape is what a listed text must look like to be given, by field (responders.username: a responder's).
var valueShape = map[string]shape{
	"http_config.basic_auth.username": mailShape, "auth_username": mailShape, "auth_identity": mailShape,
	"responders.username": mailShape,
	// one word: "Bearer", not "Bearer <key>"
	"http_config.authorization.type": regexp.MustCompile(`^[A-Za-z][A-Za-z-]{0,23}$`),
	"smarthost":                      hostPortShape, "hello": hostPortShape,
	"to": addressShape, "from": addressShape,
	"chat_id":   regexp.MustCompile(`^-?[0-9]+$`),
	"topic_arn": arnShape, "target_arn": arnShape, "sigv4.role_arn": arnShape,
}

// defaultURLs are the URLs Alertmanager v0.35 fills into a receiver that names none (config.DefaultGlobalConfig):
// nobody wrote them, so they are not said to be set.
var defaultURLs = map[string]string{
	"pagerduty.url":      "https://events.pagerduty.com/v2/enqueue",
	"opsgenie.api_url":   "https://api.opsgenie.com",
	"wechat.api_url":     "https://qyapi.weixin.qq.com/cgi-bin",
	"victorops.api_url":  "https://alert.victorops.com/integrations/generic/20131114/alert",
	"telegram.api_url":   "https://api.telegram.org",
	"webex.api_url":      "https://webexapis.com/v1/messages",
	"rocketchat.api_url": "https://open.rocket.chat",
	"slack.app_url":      "https://slack.com/api/chat.postMessage",
}

// defaulted reports a value that only says the default was left: a default template, a zero limit.
func defaulted(name string, v interface{}) bool {
	if s, ok := v.(string); ok && strings.HasPrefix(s, `{{ template "`) && strings.Contains(s, ".default.") {
		return true
	}
	return (name == "timeout" || name == "max_alerts") && (v == 0 || v == "0s")
}

// field reads a dotted path of nested maps.
func field(m map[string]interface{}, path string) interface{} {
	var v interface{} = m
	for _, part := range strings.Split(path, ".") {
		next, ok := v.(map[string]interface{})
		if !ok {
			return nil
		}
		v = next[part]
	}
	return v
}

// shownText is a value as it may be given: redacted and cut; false for one that reads as a URL or a masked secret.
func shownText(v string, o redact.Options) (string, bool) {
	if v == "<secret>" || strings.Contains(v, "://") {
		return "", false
	}
	v, _ = redact.Text(v, o)
	return cut(v, maxRoutingValue), true
}

// scalar is a plain value of a listed field (a map or a list in its place is not read), hidden where it is configured
// and not to be given.
func scalar(name string, v interface{}, o redact.Options) (out interface{}, given, hidden bool) {
	if shape := valueShape[name]; shape != nil && v != nil && v != "" && !shape.MatchString(fmt.Sprint(v)) {
		return nil, false, true
	}
	switch x := v.(type) {
	case bool, int, int64, uint64, float64:
		return x, true, false
	case string:
		if x == "" {
			return nil, false, false
		}
		s, ok := shownText(x, o)
		return s, ok, !ok
	}
	return nil, false, false
}

// responders gives the listed fields of each, and those that are only said to be set, by their place in the configuration.
func responders(v interface{}, o redact.Options) (out []map[string]interface{}, set []SetField) {
	items, _ := v.([]interface{})
	for i, it := range items {
		m, _ := it.(map[string]interface{})
		one := map[string]interface{}{}
		for _, name := range responderFields {
			got, given, hidden := scalar("responders."+name, m[name], o)
			if given {
				one[name] = got
			} else if hidden && i < maxResponders {
				s := SetField{Field: fmt.Sprintf("responders[%d].%s", i, name), From: "inline"}
				if shape := valueShape["responders."+name]; shape != nil && !shape.MatchString(fmt.Sprint(m[name])) {
					s.Why = whyHidden("responders." + name)
				}
				set = append(set, s)
			}
		}
		if len(one) > 0 && len(out) < maxResponders {
			out = append(out, one)
		}
	}
	return out, set
}

func integrationOf(kind string, spec settingsOf, rc, global map[string]interface{}, o redact.Options) Integration {
	in := Integration{Kind: kind, Values: map[string]interface{}{}}
	for _, name := range append(append([]string{}, commonSettings.values...), spec.values...) {
		if name == "responders" {
			got, set := responders(field(rc, name), o)
			if len(got) > 0 {
				in.Values[name] = got
			}
			in.Set = append(in.Set, set...)
			continue
		}
		v := field(rc, name)
		if defaulted(name, v) || filledByAlertmanager(kind, name, v, rc) {
			continue
		}
		got, given, hidden := scalar(name, v, o)
		if given {
			in.Values[name] = got
			if where := writtenIn(kind, name, v, global); where != "" {
				if in.ValuesWrittenIn == nil {
					in.ValuesWrittenIn = map[string]string{}
				}
				in.ValuesWrittenIn[name] = where
			}
		} else if hidden {
			s := SetField{Field: name, From: "inline", WrittenIn: writtenIn(kind, name, v, global)}
			if shape := valueShape[name]; shape != nil && !shape.MatchString(fmt.Sprint(v)) {
				s.Why = whyHidden(name)
			}
			in.Set = append(in.Set, s)
		}
	}
	for _, name := range append(append([]string{}, spec.set...), commonSettings.set...) {
		v := field(rc, name)
		if v == nil || v == "" || filledByAlertmanager(kind, name, v, rc) {
			continue
		}
		set := SetField{Field: name, From: "inline", WrittenIn: writtenIn(kind, name, v, global)}
		if strings.HasSuffix(name, "_file") {
			set.From = "file"
			if path, ok := v.(string); ok && pathShape(path) {
				set.Path, _ = shownText(path, o)
			}
		}
		in.Set = append(in.Set, set)
	}
	for _, auth := range []string{"basic_auth", "authorization", "oauth2"} {
		if m, ok := field(rc, "http_config."+auth).(map[string]interface{}); ok && len(m) > 0 {
			in.Auth = auth
			break
		}
	}
	return in
}

// filledByAlertmanager reports a field Alertmanager wrote into the receiver itself: a default URL, and, with a Slack
// app token, the api_url it copies from app_url and the authorization it makes of the token (a receiver that writes
// its own beside a token is refused).
func filledByAlertmanager(kind, name string, v interface{}, rc map[string]interface{}) bool {
	if s, ok := v.(string); ok {
		if def, listed := defaultURLs[kind+"."+name]; listed && strings.TrimSuffix(s, "/") == def {
			return true
		}
	}
	return kind == "slack" && (name == "api_url" || strings.HasPrefix(name, "http_config.authorization.")) &&
		(field(rc, "app_token") != nil || field(rc, "app_token_file") != nil)
}

// receiverSettings gives at most maxReceiverIntegrations integrations of a receiver, and how many more it has.
func receiverSettings(rc, global map[string]interface{}, o redact.Options) (out []Integration, omitted int) {
	var keys []string
	for key := range rc {
		if kind, ok := strings.CutSuffix(key, "_configs"); ok {
			if _, listed := integrationSettings[kind]; listed {
				keys = append(keys, kind)
			}
		}
	}
	sort.Strings(keys)
	for _, kind := range keys {
		items, _ := rc[kind+"_configs"].([]interface{})
		for _, it := range items {
			m, ok := it.(map[string]interface{})
			if !ok {
				continue
			}
			if len(out) >= maxReceiverIntegrations {
				omitted++
				continue
			}
			out = append(out, integrationOf(kind, integrationSettings[kind], m, global, o))
		}
	}
	return out, omitted
}
