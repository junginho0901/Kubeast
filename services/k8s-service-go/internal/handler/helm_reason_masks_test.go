package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/release"
)

// helmFailedReason is a failed revision's description: values the Values tab hides, without any key name.
const helmFailedReason = `Release "app" failed: cannot use fake-admin-value with 87654321, fake-url-password, "fake block line two" and fake-nested-value`

// helmHook is a hook whose build fails with a message that quotes a hidden value.
func helmHook(event release.HookEvent) []*release.Hook {
	return []*release.Hook{{Name: "h", Path: "templates/h.yaml", Events: []release.HookEvent{event},
		Manifest: "apiVersion: a/b/fake-admin-value\nkind: ConfigMap\nmetadata:\n  name: h\n"}}
}

// newHelmReasonRig holds a first install that failed and was then superseded, a deployed revision and a failed upgrade.
func newHelmReasonRig(t *testing.T, hooks []*release.Hook, perms ...string) *helmValuesRig {
	t.Helper()
	r := newHelmValuesRig(t, helmValuesChart(), perms...)
	for _, rev := range []struct {
		version     int
		status      release.Status
		description string
	}{{1, release.StatusSuperseded, helmFailedReason}, {2, release.StatusDeployed, "Upgrade complete"}, {3, release.StatusFailed, helmFailedReason}} {
		secret := releaseSecret(t, &release.Release{Name: "app", Namespace: "team-a", Version: rev.version, Config: helmValuesConfig(), Chart: helmValuesChart(), Hooks: hooks,
			Info: &release.Info{Status: rev.status, Description: rev.description}})
		r.api.secrets[secret.Name] = secret
	}
	return r
}

func helmReaderPerms() []string {
	return []string{"resource.helm.read", "resource.helm.rollback", "resource.helm.test", "resource.helm.uninstall", "resource.helm.upgrade"}
}

func (r *helmValuesRig) get(h http.HandlerFunc, path string, params map[string]string) string {
	r.t.Helper()
	w := httptest.NewRecorder()
	all := map[string]string{"namespace": "team-a", "name": "app"}
	for k, v := range params {
		all[k] = v
	}
	h(w, r.request(http.MethodGet, path, nil, all))
	if w.Code != http.StatusOK {
		r.t.Fatalf("%s: status %d body %s", path, w.Code, w.Body)
	}
	return w.Body.String()
}

// reads is every read that carries a description, by path.
func (r *helmValuesRig) reads(query string) map[string]string {
	r.t.Helper()
	const base = "/api/v1/helm/releases/team-a/app"
	out := map[string]string{"detail": r.get(r.h.GetHelmRelease, base+query, nil)}
	for _, rev := range []string{"1", "3"} {
		out["revision "+rev] = r.get(r.h.GetHelmRevisionSection, base+"/revisions/"+rev+query, map[string]string{"revision": rev})
	}
	return out
}

func TestHelmFailureReasonIsMaskedOnEveryRead(t *testing.T) {
	for _, c := range []struct {
		title string
		perms []string
		query string
	}{{"without reveal", helmReaderPerms(), ""}, {"reveal asking for masked text", append(helmReaderPerms(), "resource.secret.reveal"), "?masked=1"}} {
		t.Run(c.title, func(t *testing.T) {
			r := newHelmReasonRig(t, nil, c.perms...)
			for where, body := range r.reads(c.query) {
				r.wantNoSecretIn(where, body)
				if !strings.Contains(body, "cannot use ***") {
					t.Errorf("%s: the reason is gone: %s", where, body)
				}
			}
		})
	}
}

func TestHelmHistoryReasonIsMaskedForEveryone(t *testing.T) {
	r := newHelmReasonRig(t, nil, append(helmReaderPerms(), "resource.secret.reveal")...)
	body := r.get(r.h.GetHelmReleaseHistory, "/api/v1/helm/releases/team-a/app/history", nil)
	r.wantNoSecretIn("history", body)
	var answer struct {
		Items []struct {
			Revision    int
			Description string
		}
	}
	if err := json.Unmarshal([]byte(body), &answer); err != nil || len(answer.Items) != 3 {
		t.Fatalf("body %s: %v", body, err)
	}
	for _, item := range answer.Items {
		if item.Revision == 2 && item.Description != "Upgrade complete" {
			t.Errorf("revision 2: %q", item.Description)
		}
		if item.Revision != 2 && !strings.Contains(item.Description, "cannot use ***") {
			t.Errorf("revision %d: %q", item.Revision, item.Description)
		}
	}
}

func TestHelmFailureReasonIsShownToARevealer(t *testing.T) {
	r := newHelmReasonRig(t, nil, append(helmReaderPerms(), "resource.secret.reveal")...)
	for where, body := range r.reads("") {
		if !strings.Contains(body, "cannot use fake-admin-value") {
			t.Errorf("%s: %s", where, body)
		}
	}
}

func TestHelmFailedActionKeepsValuesOutOfTheAnswerAndTheRow(t *testing.T) {
	const base = "/api/v1/helm/releases/team-a/app"
	params := map[string]string{"namespace": "team-a", "name": "app"}
	for _, c := range []struct {
		title string
		event release.HookEvent
		call  func(r *helmValuesRig, w *httptest.ResponseRecorder)
	}{
		{"rollback", release.HookPreRollback, func(r *helmValuesRig, w *httptest.ResponseRecorder) {
			r.h.RollbackHelmRelease(w, r.request(http.MethodPost, base+"/rollback", []byte(`{"revision":2}`), params))
		}},
		{"test", release.HookTest, func(r *helmValuesRig, w *httptest.ResponseRecorder) {
			r.h.TestHelmRelease(w, r.request(http.MethodPost, base+"/test", nil, params))
		}},
		{"uninstall", release.HookPreDelete, func(r *helmValuesRig, w *httptest.ResponseRecorder) {
			r.h.UninstallHelmRelease(w, r.request(http.MethodDelete, base+"?confirm=app", nil, params))
		}},
	} {
		for _, perms := range [][]string{helmReaderPerms(), append(helmReaderPerms(), "resource.secret.reveal")} {
			t.Run(fmt.Sprintf("%s, %d permissions", c.title, len(perms)), func(t *testing.T) {
				r := newHelmReasonRig(t, helmHook(c.event), perms...)
				w := httptest.NewRecorder()
				c.call(r, w)
				r.wantNoSecretIn("the answer", w.Body.String())
				if !strings.Contains(w.Body.String(), "unable to build") {
					t.Errorf("status %d: the reason is gone: %s", w.Code, w.Body)
				}
				row := r.lastRow()
				r.wantNoSecretIn("the row", rowText(row))
				if !strings.Contains(row.Error, "unable to build") {
					t.Errorf("row %+v", row)
				}
			})
		}
	}
}

// An upgrade's row is masked for a revealer too; the answer keeps the reason whole for whoever sent the values.
func TestHelmUpgradeRowIsMaskedForARevealer(t *testing.T) {
	failing := helmValuesChart()
	failing.Templates = []*chart.File{{Name: "templates/x.yaml", Data: []byte(`{{ fail "cannot use fake-admin-value" }}`)}}
	r := newHelmValuesRig(t, failing, append(helmEditorPerms(), "resource.secret.reveal")...)
	w := r.upgrade("replicaCount: 5\n", false)
	if !strings.Contains(w.Body.String(), "fake-admin-value") {
		t.Errorf("answer %d %s", w.Code, w.Body)
	}
	row := r.lastRow()
	r.wantNoSecretIn("the row", rowText(row))
	if !strings.Contains(row.Error, "cannot use ***") {
		t.Errorf("row %+v", row)
	}
}
