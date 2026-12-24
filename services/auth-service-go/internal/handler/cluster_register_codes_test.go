package handler

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/registercode"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const goodKubeconfig = `apiVersion: v1
kind: Config
clusters:
- name: c
  cluster:
    server: https://203.0.113.5:6443
    certificate-authority-data: Zm9v
contexts:
- name: x
  context: {cluster: c, user: u}
current-context: x
users:
- name: u
  user:
    token: super-secret-token-value
`

const execKubeconfig = `apiVersion: v1
kind: Config
clusters:
- name: c
  cluster:
    server: https://203.0.113.5:6443
users:
- name: u
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1beta1
      command: /bin/sh
      args: [-c, secret-arg]
`

var (
	creator = auth.TokenPayload{UserID: "u1", Email: "creator@example.com", Perms: auth.PermissionMatrix{"*": {auth.PermClustersCreate}}}
	other   = auth.TokenPayload{UserID: "u2", Email: "other@example.com", Perms: auth.PermissionMatrix{"*": {auth.PermClustersCreate}}}
	noPerm  = auth.TokenPayload{UserID: "u1", Email: "creator@example.com", Perms: auth.PermissionMatrix{"*": {auth.PermClustersList}}}
)

type failingAudit struct{ memAuditStore }

func (f *failingAudit) Write(context.Context, audit.Record) (int64, error) {
	return 0, errors.New("the audit table refuses rows")
}

type codeHarness struct {
	t     *testing.T
	h     *ClustersHandler
	codes *registercode.Memory
	box   *secretBox
	audit *memAuditStore
	clock time.Time
}

func newCodeHarness(t *testing.T, enabled bool) *codeHarness {
	t.Helper()
	dir := t.TempDir()
	for name, text := range map[string]string{"rbac.yaml": "kind: ClusterRole\n", "credential.yaml": "kind: ServiceAccount\n"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	c := &codeHarness{t: t, codes: registercode.NewMemory(), box: newSecretBox(), audit: &memAuditStore{}, clock: time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)}
	cfg := config.Config{
		ClusterRegisterCodes:   config.ClusterRegisterCodesConfig{Enabled: enabled, TTLMinutes: 15},
		KubeconfigExecCommands: []string{"aws-iam-authenticator"},
		TargetRBACDir:          dir,
	}
	c.h = NewClustersHandler(nil, c.box, c.audit, cfg)
	c.h.now = func() time.Time { return c.clock }
	c.h.SetRegisterCodes(c.codes)
	return c
}

// ask calls one handler with a request that carries who (nil: no session) and the headers.
func (c *codeHarness) ask(handle http.HandlerFunc, method, path, body string, who *auth.TokenPayload, headers map[string]string) *httptest.ResponseRecorder {
	c.t.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.RemoteAddr = "192.0.2.7:4444"
	if who != nil {
		r = r.WithContext(auth.WithPayload(r.Context(), *who))
	}
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	handle(w, r)
	return w
}

func (c *codeHarness) create(who auth.TokenPayload, name string) (id, code string) {
	c.t.Helper()
	w := c.ask(c.h.CreateRegisterCode, http.MethodPost, "/api/v1/clusters/register-codes", `{"display_name":"`+name+`"}`, &who, nil)
	if w.Code != http.StatusCreated {
		c.t.Fatalf("create: %d %s", w.Code, w.Body.String())
	}
	var out struct {
		ID, Code string
	}
	var raw map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &raw)
	out.ID, out.Code = raw["id"].(string), raw["code"].(string)
	return out.ID, out.Code
}

func withCode(code string) map[string]string { return map[string]string{registercode.Header: code} }

func credentialBody(kubeconfig string) string {
	return `{"kubeconfig_base64":"` + base64.StdEncoding.EncodeToString([]byte(kubeconfig)) + `"}`
}

func (c *codeHarness) put(code, kubeconfig string) *httptest.ResponseRecorder {
	c.t.Helper()
	return c.ask(c.h.PutRegisterCodeCredential, http.MethodPut, "/api/v1/clusters/register-code/credential", credentialBody(kubeconfig), nil, withCode(code))
}

func (c *codeHarness) rbac(code, part string) *httptest.ResponseRecorder {
	c.t.Helper()
	return c.ask(c.h.RegisterCodeTargetRBAC, http.MethodGet, "/api/v1/clusters/register-code/target-rbac?part="+part, "", nil, withCode(code))
}

func (c *codeHarness) status(code string) *httptest.ResponseRecorder {
	c.t.Helper()
	return c.ask(c.h.RegisterCodeStatus, http.MethodGet, "/api/v1/clusters/register-code/status", "", nil, withCode(code))
}

func (c *codeHarness) register(who auth.TokenPayload, body string) *httptest.ResponseRecorder {
	c.t.Helper()
	return c.ask(c.h.RegisterCluster, http.MethodPost, "/api/v1/clusters", body, &who, nil)
}

func stateOf(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("%s: %v", w.Body.String(), err)
	}
	s, _ := out["state"].(string)
	return s
}

func registerBody(code, name string) string {
	return fmt.Sprintf(`{"mode":"external","display_name":%q,"register_code":%q}`, name, code)
}

func TestRegisterCode_StoredAsHashOnly(t *testing.T) {
	c := newCodeHarness(t, true)
	id, code := c.create(creator, "prod")
	if !strings.HasPrefix(code, "kbr_") || len(code) != 4+43 {
		t.Fatalf("code %q: want kbr_ and 43 characters of 256 bits", code)
	}
	hashes := c.codes.Hashes()
	if len(hashes) != 1 || hashes[0] != string(registercode.Hash(code)) || strings.Contains(hashes[0], code) {
		t.Fatalf("kept hashes %q", hashes)
	}
	if w := c.put(code, goodKubeconfig); w.Code != http.StatusOK {
		t.Fatalf("put: %d %s", w.Code, w.Body.String())
	}
	kept := fmt.Sprintf("%+v", c.codes.Rows())
	for _, row := range c.audit.written {
		kept += string(row.After) + row.Error
	}
	for _, secret := range []string{code, "super-secret-token-value", string(registercode.Hash(code)), base64.StdEncoding.EncodeToString(registercode.Hash(code))} {
		if strings.Contains(kept, secret) {
			t.Fatalf("a row or an audit record holds %q: %s", secret, kept)
		}
	}
	kept1, _ := c.codes.ByID(context.Background(), id)
	if !strings.HasPrefix(kept1.SecretName, registercode.SecretName(id)+"-") {
		t.Fatalf("the secret's name: %q", kept1.SecretName)
	}
	if got := c.box.values[kept1.SecretName][registercode.SecretKey]; got != goodKubeconfig {
		t.Fatalf("the kubeconfig is kept in the secret store under the code's name: %q", got)
	}
	if len(c.audit.written) != 2 || c.audit.written[0].Action != "admin.cluster.code.create" || c.audit.written[1].Action != "admin.cluster.code.use" {
		t.Fatalf("rows: %+v", c.audit.written)
	}
	use := c.audit.written[1]
	if use.ActorEmail != "creator@example.com" || use.TargetID != id || string(use.After) != `{"result":"received","server_host":"203.0.113.5:6443"}` {
		t.Fatalf("the .use row: actor %q target %q after %s", use.ActorEmail, use.TargetID, use.After)
	}
}

func TestRegisterCode_SingleUse(t *testing.T) {
	c := newCodeHarness(t, true)
	id, code := c.create(creator, "prod")
	if w := c.put(code, goodKubeconfig); w.Code != http.StatusOK {
		t.Fatalf("put: %d %s", w.Code, w.Body.String())
	}
	if w := c.put(code, goodKubeconfig); w.Code != http.StatusConflict {
		t.Fatalf("a second kubeconfig before the registration: %d, want 409", w.Code)
	}
	ctx := context.Background()
	if ok, _ := c.codes.Claim(ctx, id, c.clock); !ok {
		t.Fatal("claim")
	}
	if err := c.codes.Registered(ctx, id, "prod", "kind: Role\n", true); err != nil {
		t.Fatal(err)
	}
	if w := c.put(code, goodKubeconfig); w.Code != http.StatusGone {
		t.Fatalf("a used code takes a kubeconfig: %d", w.Code)
	}
	if w := c.rbac(code, "rbac"); w.Code != http.StatusGone {
		t.Fatalf("a used code gives its install text: %d", w.Code)
	}
	if w := c.register(creator, registerBody(code, "prod")); w.Code != http.StatusGone {
		t.Fatalf("a used code registers again: %d %s", w.Code, w.Body.String())
	}
	w := c.status(code)
	var out map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	if w.Code != http.StatusOK || out["state"] != "registered" {
		t.Fatalf("status of a used code: %d %s", w.Code, w.Body.String())
	}
	// a used code says its state and nothing of what it was for; the Read-proxy text has its own part
	for _, key := range []string{"display_name", "server_host", "cluster_id", "read_proxy_yaml", "failure"} {
		if _, there := out[key]; there {
			t.Fatalf("status of a used code shows %q: %s", key, w.Body.String())
		}
	}
	part := c.ask(c.h.RegisterCodeStatus, http.MethodGet, "/api/v1/clusters/register-code/status?part=read_proxy_yaml", "", nil, withCode(code))
	if part.Code != http.StatusOK || part.Body.String() != "kind: Role\n" {
		t.Fatalf("the Read-proxy part of a used code: %d %q", part.Code, part.Body.String())
	}
	// two registrations at once: the code is claimed by one
	_, code2 := c.create(creator, "beta")
	c.put(code2, goodKubeconfig)
	row, _ := c.codes.ByHash(ctx, registercode.Hash(code2))
	if ok, _ := c.codes.Claim(ctx, row.ID, c.clock); !ok {
		t.Fatal("first claim")
	}
	if w := c.register(creator, registerBody(code2, "beta")); w.Code != http.StatusGone {
		t.Fatalf("a registration under way: %d, want 410", w.Code)
	}
}

func TestRegisterCode_ExpiredIs410(t *testing.T) {
	c := newCodeHarness(t, true)
	_, code := c.create(creator, "prod")
	c.put(code, goodKubeconfig)
	c.clock = c.clock.Add(15 * time.Minute)
	before := len(c.audit.written)
	if w := c.rbac(code, "rbac"); w.Code != http.StatusGone {
		t.Fatalf("install text of an expired code: %d", w.Code)
	}
	if w := c.put(code, goodKubeconfig); w.Code != http.StatusGone {
		t.Fatalf("credential of an expired code: %d", w.Code)
	}
	if w := c.register(creator, registerBody(code, "prod")); w.Code != http.StatusGone {
		t.Fatalf("registration with an expired code: %d", w.Code)
	}
	rows := c.audit.written[before:]
	if len(rows) != 2 || rows[0].Action != "admin.cluster.code.use" || rows[1].Action != "admin.cluster.register" ||
		rows[0].Result != audit.ResultFailure || rows[1].Result != audit.ResultFailure {
		t.Fatalf("the refusals of an expired code are failure rows (the credential's and the registration's): %+v", rows)
	}
	if w := c.status(code); stateOf(t, w) != "expired" {
		t.Fatalf("status: %s", w.Body.String())
	}
}

func TestRegisterCode_UnknownIs404(t *testing.T) {
	c := newCodeHarness(t, true)
	c.create(creator, "prod")
	unknown, _, _ := registercode.New()
	for _, code := range []string{unknown, "", "kbr_short", strings.Repeat("x", 300)} {
		if w := c.rbac(code, "rbac"); w.Code != http.StatusNotFound {
			t.Errorf("install text for %q: %d", code, w.Code)
		}
		if w := c.status(code); w.Code != http.StatusNotFound {
			t.Errorf("status for %q: %d", code, w.Code)
		}
		if w := c.put(code, goodKubeconfig); w.Code != http.StatusNotFound {
			t.Errorf("credential for %q: %d", code, w.Code)
		}
		if w := c.register(creator, registerBody(code, "prod")); w.Code != http.StatusNotFound {
			t.Errorf("registration with %q: %d", code, w.Code)
		}
	}
	// the code routes of the tool leave no row for a code nobody made; a registration by a person is a failure row
	for _, row := range c.audit.written[1:] {
		if row.Action != "admin.cluster.register" || row.Result != audit.ResultFailure {
			t.Fatalf("a code nobody made leaves only the registration's failure row: %+v", row)
		}
	}
	if len(c.audit.written) != 1+4 {
		t.Fatalf("rows: %d", len(c.audit.written))
	}
}

func TestRegisterCode_CreatorPermissionCheckedAgainAtRegister(t *testing.T) {
	c := newCodeHarness(t, true)
	id, code := c.create(creator, "prod")
	c.put(code, goodKubeconfig)
	if w := c.register(other, registerBody(code, "prod")); w.Code != http.StatusNotFound {
		t.Fatalf("another person with the right to register: %d, want 404 as for a code nobody made", w.Code)
	}
	if w := c.register(noPerm, registerBody(code, "prod")); w.Code != http.StatusForbidden {
		t.Fatalf("the creator who lost the right: %d, want 403", w.Code)
	}
	if w := c.register(creator, registerBody(code, "another name")); w.Code != http.StatusBadRequest {
		t.Fatalf("another name than the code was made for: %d, want 400", w.Code)
	}
	if row, _ := c.codes.ByID(context.Background(), id); row.State != registercode.StateReceived {
		t.Fatalf("none of those used the code: %s", row.State)
	}
	// the window reads its own code only
	get := func(who auth.TokenPayload) int {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/clusters/register-codes/"+id, nil)
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("id", id)
		r = r.WithContext(context.WithValue(auth.WithPayload(r.Context(), who), chi.RouteCtxKey, rctx))
		w := httptest.NewRecorder()
		c.h.GetRegisterCode(w, r)
		return w.Code
	}
	if get(creator) != http.StatusOK || get(other) != http.StatusNotFound || get(noPerm) != http.StatusForbidden {
		t.Fatal("GET register-codes/{id}: the creator reads it, another person and a person without the right do not")
	}
}

func TestRegisterCode_KubeconfigAndCodeTogetherIs400(t *testing.T) {
	c := newCodeHarness(t, true)
	id, code := c.create(creator, "prod")
	c.put(code, goodKubeconfig)
	body := fmt.Sprintf(`{"mode":"external","display_name":"prod","register_code":%q,"kubeconfig":"apiVersion: v1"}`, code)
	w := c.register(creator, body)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "cannot be sent together") {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if row, _ := c.codes.ByID(context.Background(), id); row.State != registercode.StateReceived {
		t.Fatalf("the code was used: %s", row.State)
	}
	if w := c.register(creator, fmt.Sprintf(`{"mode":"self","display_name":"prod","register_code":%q}`, code)); w.Code != http.StatusBadRequest {
		t.Fatalf("mode self with a code: %d", w.Code)
	}
}

func TestRegisterCode_StaticRefusalWritesAFailureRow(t *testing.T) {
	c := newCodeHarness(t, true)
	id, code := c.create(creator, "prod")
	w := c.put(code, execKubeconfig)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	rec := c.audit.written[len(c.audit.written)-1]
	if rec.Action != "admin.cluster.code.use" || rec.Result != audit.ResultFailure || rec.ActorEmail != "creator@example.com" || strings.Contains(rec.Error+string(rec.After), "secret-arg") {
		t.Fatalf("row: %s %s %q %s", rec.Action, rec.Result, rec.Error, rec.After)
	}
	if len(c.box.values) != 0 {
		t.Fatalf("a refused kubeconfig is kept: %v", c.box.values)
	}
	if row, _ := c.codes.ByID(context.Background(), id); row.State != registercode.StateWaiting {
		t.Fatalf("state %s: the code stays usable for a good kubeconfig", row.State)
	}
	if w := c.put(code, goodKubeconfig); w.Code != http.StatusOK {
		t.Fatalf("a good kubeconfig after it: %d %s", w.Code, w.Body.String())
	}
}

func TestRegisterCode_OffIs404(t *testing.T) {
	c := newCodeHarness(t, false)
	if w := c.ask(c.h.CreateRegisterCode, http.MethodPost, "/api/v1/clusters/register-codes", `{"display_name":"prod"}`, &creator, nil); w.Code != http.StatusNotFound {
		t.Fatalf("create: %d", w.Code)
	}
	code, _, _ := registercode.New()
	for name, w := range map[string]*httptest.ResponseRecorder{"rbac": c.rbac(code, "rbac"), "status": c.status(code), "put": c.put(code, goodKubeconfig)} {
		if w.Code != http.StatusNotFound {
			t.Errorf("%s: %d", name, w.Code)
		}
	}
	// the field is one the route does not read, as before the codes
	w := c.register(creator, registerBody(code, "prod"))
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `unknown field \"register_code\"`) {
		t.Fatalf("register with a code: %d %s", w.Code, w.Body.String())
	}
	if len(c.audit.written) != 0 || len(c.codes.Rows()) != 0 {
		t.Fatalf("a switch that is off wrote %d rows and %d codes", len(c.audit.written), len(c.codes.Rows()))
	}
}

func TestRegisterCode_FailedProbeLetsTheCodeBeUsedAgain(t *testing.T) {
	c := newCodeHarness(t, true)
	id, code := c.create(creator, "prod")
	if w := c.put(code, goodKubeconfig); w.Code != http.StatusOK {
		t.Fatalf("put: %d", w.Code)
	}
	// no k8s-service address is set: the connection test fails, as for a cluster nobody can reach
	w := c.register(creator, registerBody(code, "prod"))
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "Connection test failed") {
		t.Fatalf("register: %d %s", w.Code, w.Body.String())
	}
	row, _ := c.codes.ByID(context.Background(), id)
	if row.State != registercode.StateFailed || !strings.Contains(row.Failure, "Connection test failed") || row.SecretName != "" {
		t.Fatalf("row after the failure: %+v", row)
	}
	if len(c.box.values) != 0 {
		t.Fatalf("the kubeconfig stays in the secret store after the failure: %v", c.box.values)
	}
	var shown map[string]any
	_ = json.Unmarshal(c.status(code).Body.Bytes(), &shown)
	if shown["state"] != "failed" || !strings.Contains(shown["failure"].(string), "Connection test failed") {
		t.Fatalf("status: %v", shown)
	}
	if w := c.register(creator, registerBody(code, "prod")); w.Code != http.StatusConflict {
		t.Fatalf("registering again before a new kubeconfig: %d, want 409", w.Code)
	}
	if w := c.put(code, goodKubeconfig); w.Code != http.StatusOK {
		t.Fatalf("a new kubeconfig with the same code: %d %s", w.Code, w.Body.String())
	}
	if row, _ := c.codes.ByID(context.Background(), id); row.State != registercode.StateReceived {
		t.Fatalf("state %s", row.State)
	}
}

func TestRegisterCode_AuditIsFailClosed(t *testing.T) {
	c := newCodeHarness(t, true)
	c.h.auditStore = &failingAudit{}
	w := c.ask(c.h.CreateRegisterCode, http.MethodPost, "/api/v1/clusters/register-codes", `{"display_name":"prod"}`, &creator, nil)
	if w.Code != http.StatusServiceUnavailable || strings.Contains(w.Body.String(), "kbr_") {
		t.Fatalf("create without a row: %d %s", w.Code, w.Body.String())
	}
	if len(c.codes.Rows()) != 0 {
		t.Fatal("a code whose making left no row is kept")
	}
	// the credential: the row of the receive is stored or the kubeconfig is not kept
	c.h.auditStore = c.audit
	id, code := c.create(creator, "prod")
	c.h.auditStore = &failingAudit{}
	if w := c.put(code, goodKubeconfig); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("put without a row: %d", w.Code)
	}
	row, _ := c.codes.ByID(context.Background(), id)
	if row.State != registercode.StateWaiting || len(c.box.values) != 0 {
		t.Fatalf("state %s, secrets %v: the receive is undone", row.State, c.box.values)
	}
}

func TestRegisterCode_InstallTextAndLimits(t *testing.T) {
	c := newCodeHarness(t, true)
	_, code := c.create(creator, "prod")
	w := c.rbac(code, "credential")
	if w.Code != http.StatusOK || w.Body.String() != "kind: ServiceAccount\n" || w.Header().Get("Content-Type") != "text/plain; charset=utf-8" || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("credential text: %d %q %v", w.Code, w.Body.String(), w.Header())
	}
	if w := c.rbac(code, "rbac"); w.Body.String() != "kind: ClusterRole\n" {
		t.Fatalf("rbac text %q", w.Body.String())
	}
	if w := c.rbac(code, "other"); w.Code != http.StatusBadRequest {
		t.Fatalf("part other: %d", w.Code)
	}
	for i := 0; i < registercode.DefaultMax; i++ {
		c.status(code)
	}
	if w := c.status(code); w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" {
		t.Fatalf("past the limit of a source: %d", w.Code)
	}
	c.clock = c.clock.Add(time.Minute)
	if w := c.status(code); w.Code != http.StatusOK {
		t.Fatalf("a minute later: %d", w.Code)
	}
	// a person's waiting codes are bounded
	for i := 0; i < maxActiveRegisterCodes-1; i++ {
		c.create(creator, fmt.Sprintf("c%d", i))
	}
	if w := c.ask(c.h.CreateRegisterCode, http.MethodPost, "/api/v1/clusters/register-codes", `{"display_name":"one more"}`, &creator, nil); w.Code != http.StatusTooManyRequests {
		t.Fatalf("a %dth waiting code: %d", maxActiveRegisterCodes+1, w.Code)
	}
}

func TestRegisterCode_SweepDeletesTheKubeconfigOfAnExpiredCode(t *testing.T) {
	c := newCodeHarness(t, true)
	id, code := c.create(creator, "prod")
	c.put(code, goodKubeconfig)
	ctx := context.Background()
	if secrets, _, _ := c.codes.Sweep(ctx, c.clock, c.box.DeleteSecret); secrets != 0 || len(c.box.values) != 1 {
		t.Fatal("a live code's kubeconfig is swept")
	}
	c.clock = c.clock.Add(16 * time.Minute)
	secrets, rows, err := c.codes.Sweep(ctx, c.clock, c.box.DeleteSecret)
	if err != nil || secrets != 1 || rows != 0 || len(c.box.values) != 0 {
		t.Fatalf("sweep: %d secrets, %d rows, %v, left %v", secrets, rows, err, c.box.values)
	}
	if row, _ := c.codes.ByID(ctx, id); row.SecretName != "" {
		t.Fatalf("the row still names the secret: %+v", row)
	}
	c.clock = c.clock.Add(registercode.Keep)
	if _, rows, _ := c.codes.Sweep(ctx, c.clock, c.box.DeleteSecret); rows != 1 || len(c.codes.Rows()) != 0 {
		t.Fatalf("a day after it expired the row goes: %d", rows)
	}
}
