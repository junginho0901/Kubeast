package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/registercode"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func (c *codeHarness) view(who auth.TokenPayload, id string) map[string]any {
	c.t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/api/v1/clusters/register-codes/"+id, nil)
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("id", id)
	r = r.WithContext(context.WithValue(auth.WithPayload(r.Context(), who), chi.RouteCtxKey, rctx))
	w := httptest.NewRecorder()
	c.h.GetRegisterCode(w, r)
	if w.Code != http.StatusOK {
		c.t.Fatalf("view: %d %s", w.Code, w.Body.String())
	}
	var out map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		c.t.Fatal(err)
	}
	return out
}

// A cluster whose id is the name of a fixed path under /clusters could not be reached through its own routes.
func TestRegisterCode_ReservedClusterIDsAreRefused(t *testing.T) {
	c := newCodeHarness(t, true)
	for _, name := range []string{"register-code", "Register Codes", "validate", "target-rbac", "  Target RBAC  "} {
		w := c.ask(c.h.CreateRegisterCode, http.MethodPost, "/api/v1/clusters/register-codes", `{"display_name":"`+name+`"}`, &creator, nil)
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "fixed path") {
			t.Fatalf("a code for %q: %d %s, want 400", name, w.Code, w.Body.String())
		}
		w = c.register(creator, `{"mode":"self","display_name":"`+name+`"}`)
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "fixed path") {
			t.Fatalf("registering %q: %d %s, want 400", name, w.Code, w.Body.String())
		}
	}
	if len(c.codes.Rows()) != 0 {
		t.Fatalf("a refused name made a code: %+v", c.codes.Rows())
	}
	// a name that only starts or ends with one is not reserved
	if _, code := c.create(creator, "validate-2"); code == "" {
		t.Fatal("validate-2 is a name")
	}
}

// What a code that is registered or has expired tells to anyone who holds it, or a person's window: its state.
func TestRegisterCode_ASpentCodeShowsItsStateOnly(t *testing.T) {
	c := newCodeHarness(t, true)
	ctx := context.Background()
	id, code := c.create(creator, "prod")
	c.put(code, goodKubeconfig)
	if ok, _ := c.codes.Claim(ctx, id, c.clock); !ok {
		t.Fatal("claim")
	}
	if err := c.codes.Registered(ctx, id, "prod", "kind: Role\n", true); err != nil {
		t.Fatal(err)
	}
	spent := func(out map[string]any, state string) {
		t.Helper()
		if out["state"] != state || out["id"] != id || out["expires_at"] == nil || len(out) != 3 {
			t.Fatalf("a %s code shows %v, want id, state and expires_at", state, out)
		}
	}
	spent(c.view(creator, id), "registered")
	var viaCode map[string]any
	_ = json.Unmarshal(c.status(code).Body.Bytes(), &viaCode)
	spent(viaCode, "registered")

	idE, codeE := c.create(creator, "beta")
	c.put(codeE, goodKubeconfig)
	c.clock = c.clock.Add(time.Hour)
	spent2 := c.view(creator, idE)
	if spent2["state"] != "expired" || len(spent2) != 3 {
		t.Fatalf("an expired code shows %v", spent2)
	}
	// a code still in use shows what the window and the tool read
	c.clock = c.clock.Add(-time.Hour)
	_, codeW := c.create(creator, "gamma")
	c.put(codeW, goodKubeconfig)
	var live map[string]any
	_ = json.Unmarshal(c.status(codeW).Body.Bytes(), &live)
	if live["state"] != "received" || live["display_name"] != "gamma" || live["server_host"] != "203.0.113.5:6443" {
		t.Fatalf("a received code shows %v", live)
	}
}

// A failed registration lets the same code take another kubeconfig, three in all.
func TestRegisterCode_TakesAtMostThreeKubeconfigs(t *testing.T) {
	c := newCodeHarness(t, true)
	ctx := context.Background()
	id, code := c.create(creator, "prod")
	for i := 1; i <= registercode.MaxReceives; i++ {
		if w := c.put(code, goodKubeconfig); w.Code != http.StatusOK {
			t.Fatalf("kubeconfig %d: %d %s", i, w.Code, w.Body.String())
		}
		held, _ := c.codes.ByID(ctx, id)
		if ok, _ := c.codes.Claim(ctx, id, c.clock); !ok {
			t.Fatalf("claim %d", i)
		}
		if err := c.codes.Failed(ctx, id, "Connection test failed", true); err != nil {
			t.Fatal(err)
		}
		// a failed registration drops the kubeconfig the tool sent
		if err := c.box.DeleteSecret(ctx, held.SecretName); err != nil {
			t.Fatal(err)
		}
	}
	before := len(c.audit.written)
	w := c.put(code, goodKubeconfig)
	if w.Code != http.StatusGone || !strings.Contains(w.Body.String(), "too many times") {
		t.Fatalf("the fourth kubeconfig: %d %s, want 410", w.Code, w.Body.String())
	}
	rows := c.audit.written[before:]
	if len(rows) != 1 || rows[0].Action != "admin.cluster.code.use" || rows[0].Result != audit.ResultFailure {
		t.Fatalf("the refusal is a failure row: %+v", rows)
	}
	if len(c.box.values) != 0 {
		t.Fatalf("the refused kubeconfig was kept: %v", c.box.values)
	}
	if row, _ := c.codes.ByID(ctx, id); row.State != registercode.StateFailed || row.Receives != registercode.MaxReceives {
		t.Fatalf("row after the refusal: %+v", row)
	}
	// a code that took its last kubeconfig and failed is over: the tool and the window read it as ended
	var ended map[string]any
	_ = json.Unmarshal(c.status(code).Body.Bytes(), &ended)
	if ended["state"] != "expired" || len(ended) != 3 {
		t.Fatalf("status of a failed code with no receive left: %v", ended)
	}
	if got := c.view(creator, id); got["state"] != "expired" || len(got) != 3 {
		t.Fatalf("the window's read of it: %v", got)
	}
	// the store holds the cap too, so two requests that both read the count below it do not both take a kubeconfig
	if ok, _ := c.codes.Receive(ctx, id, registercode.AttemptSecretName(id), "x", c.clock); ok {
		t.Fatal("Receive moved a code past its cap")
	}
}

// The Read-proxy text is for the tool that has just registered the cluster, not for whoever holds the code later.
func TestRegisterCode_ReadProxyTextIsGivenOnlyJustAfterTheRegistration(t *testing.T) {
	c := newCodeHarness(t, true)
	ctx := context.Background()
	id, code := c.create(creator, "prod")
	c.put(code, goodKubeconfig)
	if ok, _ := c.codes.Claim(ctx, id, c.clock); !ok {
		t.Fatal("claim")
	}
	if err := c.codes.Registered(ctx, id, "prod", "kind: Role\n", true); err != nil {
		t.Fatal(err)
	}
	part := func() *httptest.ResponseRecorder {
		return c.ask(c.h.RegisterCodeStatus, http.MethodGet, "/api/v1/clusters/register-code/status?part=read_proxy_yaml", "", nil, withCode(code))
	}
	if w := part(); w.Code != http.StatusOK || w.Body.String() != "kind: Role\n" {
		t.Fatalf("just after: %d %q", w.Code, w.Body.String())
	}
	c.clock = c.clock.Add(15*time.Minute + readProxyGrace - time.Second)
	if w := part(); w.Code != http.StatusOK {
		t.Fatalf("inside the grace: %d", w.Code)
	}
	c.clock = c.clock.Add(2 * time.Second)
	if w := part(); w.Code != http.StatusGone || strings.Contains(w.Body.String(), "Role") {
		t.Fatalf("past the grace: %d %q", w.Code, w.Body.String())
	}
}
