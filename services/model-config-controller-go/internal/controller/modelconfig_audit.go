package controller

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"net/url"
	"reflect"
	"regexp"
	"sort"
	"strings"
)

// Audit rows for a ModelConfig CR reaching the database (docs/audit-log-plan.md
// §5-2 ai.model_config.sync), in the table the services write. A row is written
// only when the stored config changes (a reconcile that writes the same values
// says nothing), with the fields the API's ai.model_config.* rows keep — never
// a key, a header value or a CA.

const (
	auditActorID    = "system"
	auditActorEmail = "kubeast:model-config-controller"
)

// configView is what a row keeps of a model config.
type configView map[string]any

func viewOf(d modelConfigData) configView {
	v := configView{"provider": d.Provider, "model": d.Model, "base_url": d.BaseURL, "api_key_env": d.APIKeyEnv,
		"api_key_secret_name": d.SecretName, "api_key_secret_key": d.SecretKey, "tls_verify": d.TLSVerify,
		"enabled": d.Enabled, "is_default": d.IsDefault, "tier": d.Tier}
	headers := make([]string, 0, len(d.ExtraHeaders))
	pairs := make([]string, 0, len(d.ExtraHeaders))
	for k, val := range d.ExtraHeaders {
		headers = append(headers, k)
		pairs = append(pairs, k+"="+val)
	}
	sort.Strings(headers)
	sort.Strings(pairs)
	v["extra_headers"] = headers
	// a changed header value or CA changes the row, without the value in it
	v["extra_headers_sha256"] = shortHash(strings.Join(pairs, "\n"))
	v["ca_cert_sha256"] = shortHash(strings.TrimSpace(d.CACert))
	return v
}

func shortHash(s string) string {
	if s == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:6])
}

// The key variables ai-service takes (model_config_policy.check_api_key_env).
var keyVariable = regexp.MustCompile(`^(OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|CLAUDE_CODE_OAUTH_TOKEN|KUBEAST_AI_KEY_[A-Z0-9_]+)$`)

const (
	notAVariable  = "(not an allowed variable name)"
	secretNameSet = "(set)"
	notRecorded   = "(not recorded)"
)

// The key shapes ai-service keeps out of these rows: redact's provider_key, jwt
// and aws_key patterns. This module does not import pkg, so they are copies,
// held to pkg/redact by TestTheKeyShapesAreRedacts.
var (
	providerKey  = regexp.MustCompile(`\b(?:sk-[A-Za-z0-9_\-]{20,}|AIza[A-Za-z0-9_\-]{35}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,}|xox[abposr]-[A-Za-z0-9\-]{10,}|hf_[A-Za-z0-9]{30,})`)
	jwtToken     = regexp.MustCompile(`\beyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\b`)
	awsAccessKey = regexp.MustCompile(`\b(AKIA|ASIA)[0-9A-Z]{16}\b`)
)

// maskKeys is text with the keys of a published shape masked, as ai-service's _mask_keys does.
func maskKeys(s string) string {
	s = providerKey.ReplaceAllStringFunc(s, func(m string) string {
		// a bare sk- run is a key only with an upper-case letter and a digit, which a name never has
		if strings.HasPrefix(m, "sk-") && !(strings.ContainsAny(m, "ABCDEFGHIJKLMNOPQRSTUVWXYZ") && strings.ContainsAny(m, "0123456789")) {
			return m
		}
		return "<REDACTED:api_key>"
	})
	s = jwtToken.ReplaceAllString(s, notRecorded)
	return awsAccessKey.ReplaceAllString(s, notRecorded)
}

// safeText is a name, model, provider or header name as a row keeps it.
func safeText(s string) string {
	if maskKeys(s) != s {
		return notRecorded
	}
	return s
}

// rowOf is a view as a row is written: a key variable's name only when it is one
// ai-service takes, of a secret's name only that one is set, and no text holding
// a key of a published shape. changed compares views before this, so a change
// between two values a row does not show is still a change.
func rowOf(v configView) configView {
	out := maps.Clone(v)
	for _, f := range []string{"api_key_env", "api_key_secret_key"} {
		if s, _ := v[f].(string); s != "" && !keyVariable.MatchString(s) {
			out[f] = notAVariable
		}
	}
	if s, _ := v["api_key_secret_name"].(string); s != "" {
		out["api_key_secret_name"] = secretNameSet
	}
	if s, _ := v["base_url"].(string); s != "" {
		if safeText(s) == s {
			out["base_url"] = addressOnly(s)
		} else {
			out["base_url"] = notRecorded
		}
	}
	for _, f := range []string{"provider", "model"} {
		if s, ok := v[f].(string); ok {
			out[f] = safeText(s)
		}
	}
	if names, ok := v["extra_headers"].([]string); ok {
		kept := make([]string, len(names))
		for i, n := range names {
			kept[i] = safeText(n)
		}
		sort.Strings(kept)
		out["extra_headers"] = kept
	}
	return out
}

// addressOnly is an address without its user part, query and fragment, as ai-service's rows keep it.
func addressOnly(s string) string {
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return notRecorded
	}
	if u.User == nil && u.RawQuery == "" && u.Fragment == "" {
		return s
	}
	out := u.Scheme + "://"
	if u.User != nil {
		out += "***@"
	}
	out += u.Host + u.EscapedPath()
	if u.RawQuery != "" {
		out += "?***"
	}
	return out
}

// changed reports whether writing next over stored changes the config
// (stored nil = no row yet).
func changed(stored, next configView) bool {
	return stored == nil || !reflect.DeepEqual(stored, next)
}

// storedView reads the stored config's view, nil when there is none.
func (r *ModelConfigReconciler) storedView(ctx context.Context, name string) (configView, error) {
	var d modelConfigData
	var headers []byte
	err := r.db.QueryRowContext(ctx, `SELECT provider, model, COALESCE(base_url, ''), COALESCE(api_key_env, ''),
  COALESCE(api_key_secret_name, ''), COALESCE(api_key_secret_key, ''), tls_verify, enabled, is_default, tier, extra_headers,
  COALESCE(ca_cert, '')
FROM model_configs WHERE name = $1`, name).Scan(&d.Provider, &d.Model, &d.BaseURL, &d.APIKeyEnv, &d.SecretName, &d.SecretKey,
		&d.TLSVerify, &d.Enabled, &d.IsDefault, &d.Tier, &headers, &d.CACert)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal(headers, &d.ExtraHeaders)
	return viewOf(d), nil
}

// recordSync writes one ai.model_config.sync row; a failed write is logged.
func (r *ModelConfigReconciler) recordSync(ctx context.Context, name, op string, before, after configView, opErr error) {
	body := map[string]any{"op": op}
	if before != nil {
		body["before"] = rowOf(before)
	}
	if after != nil {
		body["after"] = rowOf(after)
	}
	raw, _ := json.Marshal(body)
	result, msg := "success", ""
	if opErr != nil {
		result, msg = "failure", maskKeys(opErr.Error()) // an error may repeat a model or a host
	}
	if _, err := r.db.ExecContext(ctx, `INSERT INTO auth_audit_logs
  (service, action, actor_user_id, actor_email, target_type, target_id, after, result, error)
VALUES ('ai', 'ai.model_config.sync', $1, $2, 'model_config', $3, $4, $5, NULLIF($6, ''))`,
		auditActorID, auditActorEmail, safeText(name), raw, result, msg); err != nil {
		slog.Error("model config audit write failed", "name", name, "op", op, "error", err)
	}
}
