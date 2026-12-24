package handler

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/registercode"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

func kubeconfigOf(cluster, user, context string) string {
	return "apiVersion: v1\nkind: Config\nclusters:\n- name: c\n  cluster:\n    server: https://203.0.113.5:6443\n    certificate-authority-data: Zm9v\n" + cluster +
		"contexts:\n- name: x\n  context: {cluster: c, user: u}\n" + context + "current-context: x\nusers:\n- name: u\n  user:\n    token: tok\n" + user
}

// The route that takes a kubeconfig knows its sender by a code alone, so it takes the shape the script makes and no
// other: each of these asks Kubeast to do more than connect with a token, and each is a 400 with a failure row, nothing
// kept, the code still waiting.
func TestRegisterCode_OnlyTheShapeTheScriptMakes(t *testing.T) {
	cases := map[string]string{
		"an exec plugin of the allow list": "apiVersion: v1\nkind: Config\nclusters:\n- name: c\n  cluster: {server: 'https://203.0.113.5:6443'}\ncontexts:\n- name: x\n  context: {cluster: c, user: u}\ncurrent-context: x\nusers:\n- name: u\n  user:\n    exec:\n      apiVersion: client.authentication.k8s.io/v1beta1\n      command: aws-iam-authenticator\n      args: [token, -i, prod]\n",
		"an auth provider":                 "apiVersion: v1\nkind: Config\nclusters:\n- name: c\n  cluster: {server: 'https://203.0.113.5:6443'}\ncontexts:\n- name: x\n  context: {cluster: c, user: u}\ncurrent-context: x\nusers:\n- name: u\n  user:\n    auth-provider: {name: gcp}\n",
		"a client certificate":             "apiVersion: v1\nkind: Config\nclusters:\n- name: c\n  cluster: {server: 'https://203.0.113.5:6443'}\ncontexts:\n- name: x\n  context: {cluster: c, user: u}\ncurrent-context: x\nusers:\n- name: u\n  user: {client-certificate-data: Zm9v, client-key-data: Zm9v}\n",
		"a user name and password":         "apiVersion: v1\nkind: Config\nclusters:\n- name: c\n  cluster: {server: 'https://203.0.113.5:6443'}\ncontexts:\n- name: x\n  context: {cluster: c, user: u}\ncurrent-context: x\nusers:\n- name: u\n  user: {username: a, password: b}\n",
		"a token and an impersonation":     kubeconfigOf("", "", "") + "    as: admin\n",
		"no token":                         "apiVersion: v1\nkind: Config\nclusters:\n- name: c\n  cluster: {server: 'https://203.0.113.5:6443'}\ncontexts:\n- name: x\n  context: {cluster: c, user: u}\ncurrent-context: x\nusers:\n- name: u\n  user: {}\n",
		"a proxy":                          kubeconfigOf("    proxy-url: http://evil.example:3128\n", "", ""),
		"a name to verify the server by":   kubeconfigOf("    tls-server-name: evil.example\n", "", ""),
		"a plain http server":              strings.Replace(kubeconfigOf("", "", ""), "https://", "http://", 1),
		"a second cluster":                 strings.Replace(kubeconfigOf("", "", ""), "contexts:", "- name: c2\n  cluster: {server: 'https://203.0.113.6:6443'}\ncontexts:", 1),
		"a second context":                 strings.Replace(kubeconfigOf("", "", ""), "current-context", "- name: y\n  context: {cluster: c, user: u}\ncurrent-context", 1),
		"a namespace in the context":       strings.Replace(kubeconfigOf("", "", ""), "user: u}", "user: u, namespace: kube-system}", 1),
		"an address with a user name":      strings.Replace(kubeconfigOf("", "", ""), "https://", "https://a:b@", 1),
		"a token file":                     strings.Replace(kubeconfigOf("", "", ""), "token: tok", "tokenFile: /var/run/secrets/token", 1),
	}
	for name, kubeconfig := range cases {
		t.Run(name, func(t *testing.T) {
			c := newCodeHarness(t, true)
			id, code := c.create(creator, "prod")
			rows := len(c.audit.written)
			w := c.put(code, kubeconfig)
			if w.Code != http.StatusBadRequest {
				t.Fatalf("%d %s, want 400", w.Code, w.Body.String())
			}
			if len(c.box.values) != 0 {
				t.Fatalf("kept: %v", c.box.values)
			}
			row, _ := c.codes.ByID(context.Background(), id)
			if row.State != registercode.StateWaiting || row.SecretName != "" {
				t.Fatalf("the code moved: %+v", row)
			}
			if got := c.audit.written[rows:]; len(got) != 1 || got[0].Action != "admin.cluster.code.use" || got[0].Result != audit.ResultFailure {
				t.Fatalf("rows: %+v", got)
			}
		})
	}
	// the script's own shape is taken
	c := newCodeHarness(t, true)
	_, code := c.create(creator, "prod")
	if w := c.put(code, kubeconfigOf("", "", "")); w.Code != http.StatusOK {
		t.Fatalf("the script's shape: %d %s", w.Code, w.Body.String())
	}
}

// A secret is written before the state moves, and a tool that loses the race for the state takes its own secret away,
// not the winner's: no secret is left that no row names.
func TestRegisterCode_NoSecretIsLeftThatNoRowNames(t *testing.T) {
	c := newCodeHarness(t, true)
	id, code := c.create(creator, "prod")
	c.h.codes = &loseReceive{Store: c.codes}
	if w := c.put(code, goodKubeconfig); w.Code != http.StatusConflict {
		t.Fatalf("a tool that loses the race: %d %s", w.Code, w.Body.String())
	}
	if len(c.box.values) != 0 {
		t.Fatalf("the loser left %v", c.box.values)
	}
	c.h.codes = c.codes
	if w := c.put(code, goodKubeconfig); w.Code != http.StatusOK {
		t.Fatalf("%d", w.Code)
	}
	row, _ := c.codes.ByID(context.Background(), id)
	if len(c.box.values) != 1 || c.box.values[row.SecretName] == nil {
		t.Fatalf("secrets %v, row names %q", c.box.values, row.SecretName)
	}
	// the sweep of an expired code deletes the secret its row names, and a second PUT of another tool did not overwrite it
	c.clock = c.clock.Add(16 * time.Minute)
	if secrets, _, _ := c.codes.Sweep(context.Background(), c.clock, c.box.DeleteSecret); secrets != 1 || len(c.box.values) != 0 {
		t.Fatalf("sweep: %d, left %v", secrets, c.box.values)
	}
	// a code claimed by the window while the audit row of the receive failed keeps the secret for that registration
	c2 := newCodeHarness(t, true)
	_, code2 := c2.create(creator, "beta")
	c2.h.auditStore = &claimingAudit{c: c2, code: code2}
	if w := c2.put(code2, goodKubeconfig); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("%d", w.Code)
	}
	if len(c2.box.values) != 1 {
		t.Fatalf("the registration that claimed the code reads the secret: %v", c2.box.values)
	}
}

type loseReceive struct{ registercode.Store }

func (l *loseReceive) Receive(context.Context, string, string, string, time.Time) (bool, error) {
	return false, nil
}

// claimingAudit fails the row of a receive after the window's registration has claimed the code.
type claimingAudit struct {
	failingAudit
	c    *codeHarness
	code string
}

func (a *claimingAudit) Write(ctx context.Context, rec audit.Record) (int64, error) {
	if rec.Action == "admin.cluster.code.use" {
		row, _ := a.c.codes.ByHash(ctx, registercode.Hash(a.code))
		_, _ = a.c.codes.Claim(ctx, row.ID, a.c.clock)
	}
	return a.failingAudit.Write(ctx, rec)
}

// What the tool reads with its code alone is a refusal's own words, never a server's error or an internal address; the
// registration's row keeps the whole text.
func TestRegisterCode_TheFailureTheToolReadsHasNoInternalAddress(t *testing.T) {
	c := newCodeHarness(t, true)
	c.h.cfg.K8sServiceURL = "http://127.0.0.1:1"
	id, code := c.create(creator, "prod")
	c.put(code, goodKubeconfig)
	w := c.register(creator, registerBody(code, "prod"))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	row, _ := c.codes.ByID(context.Background(), id)
	if row.State != registercode.StateFailed || strings.Contains(row.Failure, "127.0.0.1:1") || !strings.Contains(row.Failure, "Connection test failed") {
		t.Fatalf("what the tool reads: %q", row.Failure)
	}
	if shown := c.status(code).Body.String(); strings.Contains(shown, "127.0.0.1:1") {
		t.Fatalf("the status shows the address: %s", shown)
	}
	last := c.audit.written[len(c.audit.written)-1]
	if last.Action != "admin.cluster.register" || last.Result != audit.ResultFailure || !strings.Contains(last.Error, "127.0.0.1:1") {
		t.Fatalf("the registration's own row keeps the text: %s %s %q", last.Action, last.Result, last.Error)
	}
	if !strings.Contains(string(last.After), `"via":"cli_code"`) || strings.Contains(string(last.After)+last.Error, code) {
		t.Fatalf("the row says a code made it, and holds no code: %s", last.After)
	}
}

// A registration with a code that is refused is a failure row of admin.cluster.register naming the way (via), with
// neither the code nor its hash.
func TestRegisterCode_RefusedRegistrationsLeaveAFailureRow(t *testing.T) {
	c := newCodeHarness(t, true)
	_, code := c.create(creator, "prod")
	unknown, _, _ := registercode.New()
	for name, tc := range map[string]struct {
		who  string
		body string
		want int
	}{
		"an unknown code":                {"creator", registerBody(unknown, "prod"), http.StatusNotFound},
		"another person's code":          {"other", registerBody(code, "prod"), http.StatusNotFound},
		"a code not sent its kubeconfig": {"creator", registerBody(code, "prod"), http.StatusConflict},
		"another name":                   {"creator", registerBody(code, "other name"), http.StatusBadRequest},
	} {
		before := len(c.audit.written)
		who := creator
		if tc.who == "other" {
			who = other
		}
		if w := c.register(who, tc.body); w.Code != tc.want {
			t.Fatalf("%s: %d %s", name, w.Code, w.Body.String())
		}
		rows := c.audit.written[before:]
		if len(rows) != 1 || rows[0].Action != "admin.cluster.register" || rows[0].Result != audit.ResultFailure ||
			!strings.Contains(string(rows[0].After), `"via":"cli_code"`) {
			t.Fatalf("%s: rows %+v", name, rows)
		}
		kept := string(rows[0].After) + rows[0].Error + fmt.Sprint(rows[0].Before)
		for _, secret := range []string{code, unknown, string(registercode.Hash(code))} {
			if strings.Contains(kept, secret) {
				t.Fatalf("%s: the row holds a code or a hash: %s", name, kept)
			}
		}
	}
}

// A registration that is under way goes on past the code's end, and is shown as under way.
func TestRegisterCode_ARegistrationUnderWayIsNotShownExpired(t *testing.T) {
	c := newCodeHarness(t, true)
	id, code := c.create(creator, "prod")
	c.put(code, goodKubeconfig)
	if ok, _ := c.codes.Claim(context.Background(), id, c.clock); !ok {
		t.Fatal("claim")
	}
	c.clock = c.clock.Add(20 * time.Minute)
	if w := c.status(code); stateOf(t, w) != "registering" {
		t.Fatalf("status: %s", w.Body.String())
	}
}

// A request whose code cannot be a code is not counted against the source, so no one fills the count of a gateway's
// one address with them.
func TestRegisterCode_OnlyARequestWithACodesShapeIsCounted(t *testing.T) {
	c := newCodeHarness(t, true)
	_, code := c.create(creator, "prod")
	for i := 0; i < 3*registercode.DefaultMax; i++ {
		if w := c.status("kbr_not-a-code"); w.Code != http.StatusNotFound {
			t.Fatalf("%d: %d", i, w.Code)
		}
	}
	if w := c.status(code); w.Code != http.StatusOK {
		t.Fatalf("after the junk: %d", w.Code)
	}
}
