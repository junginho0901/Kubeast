package alerts

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

const writtenInGlobal = `global:
  http_config: {follow_redirects: true, enable_http2: true}
  smtp_from: am@example.com
  smtp_hello: localhost
  smtp_smarthost: smtp.example.com:587
  smtp_auth_username: relay-user
  smtp_auth_password: <secret>
  smtp_require_tls: true
  opsgenie_api_url: https://og.example.com/
  opsgenie_api_key_file: /etc/am/global-og
  slack_api_url: <secret>
  slack_app_url: https://slack.com/api/chat.postMessage
`

const writtenInReceivers = `route: {receiver: from-global}
receivers:
  - name: from-global
    email_configs:
      - {to: ops@example.com, from: am@example.com, smarthost: smtp.example.com:587, auth_username: relay-user, auth_password: <secret>, require_tls: true}
    opsgenie_configs:
      - {api_url: https://og.example.com/, api_key_file: /etc/am/global-og}
    slack_configs:
      - {channel: '#a', api_url: <secret>}
  - name: own
    email_configs:
      - {to: ops@example.com, from: other@example.com, smarthost: smtp.example.com:587, auth_username: own-user, auth_password_file: /etc/am/own-pw, auth_identity: ident}
    opsgenie_configs:
      - {api_url: https://og.example.com/, api_key: <secret>, responders: [{type: team, name: ops}, {type: user, username: sk_live_FAKE0009}]}
    webhook_configs:
      - {url: <secret>, http_config: {basic_auth: {username: hook-user, password: <secret>}}}
  - name: app-token
    slack_configs:
      - {channel: '#b', app_token: <secret>, app_url: https://slack.com/api/chat.postMessage, api_url: <secret>, http_config: {authorization: {type: Bearer, credentials: <secret>}}}
`

// settingsRead is the answer's receivers by name, each integration by kind, and the whole answer as text.
func settingsRead(t *testing.T, config string) (map[string]map[string]Integration, string) {
	t.Helper()
	t.Setenv("AI_ALERT_ROUTING", "true")
	res, err := fakeStatus(t, config).Routing(context.Background(), "alpha", Query{Settings: true})
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]map[string]Integration{}
	for _, r := range res.Receivers {
		out[r.Name] = map[string]Integration{}
		for _, in := range r.Settings {
			out[r.Name][in.Kind] = in
		}
	}
	b, _ := json.Marshal(res)
	return out, string(b)
}

func fieldsSet(in Integration) map[string]SetField {
	out := map[string]SetField{}
	for _, s := range in.Set {
		out[s.Field] = s
	}
	return out
}

func TestReceiverSettings_AHiddenUserNameSaysWhy(t *testing.T) {
	got, text := settingsRead(t, writtenInGlobal+writtenInReceivers)
	for kind, names := range map[string][]string{"email": {"auth_username", "auth_identity"}, "webhook": {"http_config.basic_auth.username"}, "opsgenie": {"responders[1].username"}} {
		set := fieldsSet(got["own"][kind])
		for _, name := range names {
			if set[name].Why != whyUserName {
				t.Errorf("%s %s: %+v", kind, name, set[name])
			}
		}
	}
	for _, v := range []string{"own-user", "hook-user", "FAKE"} {
		if strings.Contains(text, v) {
			t.Errorf("%q is given: %s", v, text)
		}
	}
}

func TestReceiverSettings_WhatGlobalHoldsTooIsSaid(t *testing.T) {
	got, _ := settingsRead(t, writtenInGlobal+writtenInReceivers)
	all := got["from-global"]
	for _, c := range []struct{ kind, field, global string }{
		{"email", "auth_password", "smtp_auth_password"}, {"email", "auth_username", "smtp_auth_username"},
		{"opsgenie", "api_key_file", "opsgenie_api_key_file"}, {"slack", "api_url", "slack_api_url"},
	} {
		if s := fieldsSet(all[c.kind])[c.field]; s.WrittenIn != "receiver or global."+c.global {
			t.Errorf("%s %s: %+v", c.kind, c.field, s)
		}
	}
	want := map[string]string{"from": "receiver or global.smtp_from", "smarthost": "receiver or global.smtp_smarthost"}
	if in := all["email"].ValuesWrittenIn; len(in) != len(want) || in["from"] != want["from"] || in["smarthost"] != want["smarthost"] {
		t.Errorf("values_written_in: %v", in)
	}
}

func TestReceiverSettings_WhatOnlyTheReceiverHoldsIsNotMarked(t *testing.T) {
	got, _ := settingsRead(t, writtenInGlobal+writtenInReceivers)
	email := fieldsSet(got["own"]["email"])
	for _, s := range []SetField{email["auth_username"], email["auth_password_file"], fieldsSet(got["own"]["opsgenie"])["api_key"]} {
		if s.Field == "" || s.WrittenIn != "" {
			t.Errorf("%+v", s)
		}
	}
	if in := got["own"]["email"].ValuesWrittenIn; in["from"] != "" || in["smarthost"] != "receiver or global.smtp_smarthost" {
		t.Errorf("values_written_in: %v", in)
	}
}

func TestReceiverSettings_AStoreThatGivesNoGlobalCannotTell(t *testing.T) {
	got, _ := settingsRead(t, writtenInReceivers)
	if s := fieldsSet(got["own"]["opsgenie"])["api_key"]; s.WrittenIn != "receiver or global" {
		t.Errorf("api_key: %+v", s)
	}
	if in := got["own"]["email"].ValuesWrittenIn; in["from"] != "receiver or global" {
		t.Errorf("values_written_in: %v", in)
	}
	if s := fieldsSet(got["own"]["webhook"])["url"]; s.Field != "url" || s.WrittenIn != "" {
		t.Errorf("webhook url: %+v", s)
	}
}

// a store that does not mask its secrets: they are compared in the server and none is given
func TestReceiverSettings_UnmaskedSecretsAreComparedAndNotGiven(t *testing.T) {
	got, text := settingsRead(t, `global: {smtp_auth_password: MARK-global, slack_api_url: "https://hooks.example/MARK-global-url"}
route: {receiver: a}
receivers:
  - name: a
    email_configs:
      - {to: ops@example.com, auth_password: MARK-own}
    slack_configs:
      - {channel: '#a', api_url: "https://hooks.example/MARK-own-url"}
`)
	for _, s := range []SetField{fieldsSet(got["a"]["email"])["auth_password"], fieldsSet(got["a"]["slack"])["api_url"]} {
		if s.Field == "" || s.WrittenIn != "" {
			t.Errorf("%+v", s)
		}
	}
	if strings.Contains(text, "MARK") {
		t.Errorf("given: %s", text)
	}
}

func TestReceiverSettings_AnAppTokensAuthorizationIsAlertmanagers(t *testing.T) {
	got, _ := settingsRead(t, writtenInGlobal+writtenInReceivers)
	in := got["app-token"]["slack"]
	set := fieldsSet(in)
	if _, ok := set["app_token"]; !ok {
		t.Fatalf("app_token: %+v", in)
	}
	if _, ok := set["http_config.authorization.credentials"]; ok || in.Values["http_config.authorization.type"] != nil || in.Auth != "authorization" {
		t.Errorf("%+v", in)
	}
}

// every field of the global section is some receiver field's counterpart, or one of those said here to have none
func TestReceiverSettings_EveryGlobalFieldIsPairedOrKnownNotToBe(t *testing.T) {
	all := fields(t)
	var global []string
	for _, l := range all["global"] {
		global = append(global, l.path)
	}
	none := []string{"resolve_timeout", "smtp_hello", "smtp_require_tls", "smtp_force_implicit_tls"}
	paired := map[string]bool{}
	for kind := range integrationSettings {
		for _, l := range all[kind] {
			if g := globalName(kind, l.path); g != "" {
				g, _, _ = strings.Cut(g, ".")
				paired[g] = true
			}
		}
	}
	if len(global) < 40 {
		t.Fatalf("%d global fields listed", len(global))
	}
	for _, name := range global {
		if paired[name] == slices.Contains(none, name) {
			t.Errorf("%s: paired %v", name, paired[name])
		}
	}
	for name := range paired {
		if !slices.Contains(global, name) {
			t.Errorf("%s is paired and is no global field", name)
		}
	}
}

// The settings of an explain that is long take at most 1,000 characters (tool-server receiverSettingsReached), and a
// receiver is given whole or not at all: one with an email and a webhook, every new field on it, has to fit.
func TestReceiverSettings_AnEmailAndAWebhookFitWhatALongExplainGives(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	res, err := fakeStatus(t, writtenInGlobal+`route: {receiver: on-call-team}
receivers:
  - name: on-call-team
    email_configs:
      - {to: ops@example.com, from: am@example.com, smarthost: smtp.example.com:587, auth_username: relay-user, auth_password: <secret>}
    webhook_configs:
      - {url: <secret>, http_config: {basic_auth: {username: hook-user, password: <secret>}}}
`).Routing(context.Background(), "alpha", Query{Settings: true})
	if err != nil {
		t.Fatal(err)
	}
	one, _ := json.Marshal(map[string]interface{}{"name": res.Receivers[0].Name, "settings": res.Receivers[0].Settings})
	t.Logf("%d characters: %s", len(one), one)
	if len(one) > 1000 {
		t.Errorf("%d characters", len(one))
	}
}
