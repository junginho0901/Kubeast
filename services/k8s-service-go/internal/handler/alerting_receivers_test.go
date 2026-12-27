package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerting"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

const hook = "https://hooks.example.com/T0/very-hidden-value"

type receiverSettings string

func (s receiverSettings) GetAlerting(_ context.Context, id cluster.ID) (cluster.Alerting, error) {
	out := cluster.DefaultAlerting(id)
	out.AMTarget = string(s)
	return out, nil
}

// receiverFake logs every write of the cluster in order: "dry", "secret create a", "secret patch +a -b", "save", ...
type receiverFake struct {
	existing                    *unstructured.Unstructured
	alertmanagers               []unstructured.Unstructured
	objects                     []unstructured.Unstructured
	secret                      *metav1.ObjectMeta
	dryErr, saveErr, secretErr  error
	log                         []string
	calls                       int
	saved                       *unstructured.Unstructured
	patchDropErr, secretMetaErr error
	nsLabels                    map[string]string
	set, dropped                []string // the keys as they were sent
	stored                      bool     // a save that answers saveErr stored the object all the same
	changesOnDelete             bool     // the Secret is written by someone else while the object is deleted
	deleteErr                   error    // the answer of the delete; stored says the object went all the same
	reads                       int      // reads of the one object
	changesOnSave               bool     // the Secret is written by someone else before the save is answered
	secretSent                  error    // the answer of a Secret patch that was stored all the same
	secretGone                  bool     // someone else deletes the Secret between the read and the delete
	listErr                     error    // the answer of the list
}

func (f *receiverFake) ReceiverObjects(context.Context) ([]unstructured.Unstructured, bool, error) {
	f.calls++
	return f.objects, false, f.listErr
}
func (f *receiverFake) ReceiverObject(context.Context, string, string) (*unstructured.Unstructured, error) {
	f.calls++
	f.reads++
	if f.existing == nil {
		return nil, apierrors.NewNotFound(schema.GroupResource{}, "r")
	}
	return f.existing.DeepCopy(), nil
}
func (f *receiverFake) Alertmanagers(context.Context) ([]unstructured.Unstructured, error) {
	f.calls++
	return f.alertmanagers, nil
}
func (f *receiverFake) DryRunReceiver(context.Context, *unstructured.Unstructured) error {
	f.calls++
	f.log = append(f.log, "dry")
	return f.dryErr
}
func (f *receiverFake) SaveReceiver(_ context.Context, obj *unstructured.Unstructured) (*unstructured.Unstructured, error) {
	f.calls++
	if f.changesOnSave && f.secret != nil {
		f.secret.ResourceVersion += "-theirs"
	}
	if f.saveErr != nil {
		if f.stored {
			f.existing = obj.DeepCopy()
		}
		return nil, f.saveErr
	}
	f.log, f.saved = append(f.log, "save"), obj
	out := obj.DeepCopy()
	out.SetResourceVersion("8")
	return out, nil
}
func (f *receiverFake) DeleteReceiver(context.Context, *unstructured.Unstructured) error {
	f.calls++
	f.log = append(f.log, "delete")
	if f.changesOnDelete {
		f.secret.ResourceVersion += "-changed"
	}
	if f.deleteErr != nil && f.stored {
		f.existing = nil
	}
	return f.deleteErr
}
func (f *receiverFake) SecretMeta(context.Context, string, string) (*metav1.ObjectMeta, error) {
	f.calls++
	if f.secretMetaErr != nil {
		return nil, f.secretMetaErr
	}
	if f.secret == nil {
		return nil, apierrors.NewNotFound(schema.GroupResource{}, "s")
	}
	read := *f.secret
	return &read, nil
}
func (f *receiverFake) NamespaceLabels(context.Context, string) (map[string]string, error) {
	return f.nsLabels, nil
}
func (f *receiverFake) MayList(context.Context) bool { return true }

var newKey = regexp.MustCompile(`-[0-9a-f]{8}`)

// keys is the receivers' names of the keys of values.
func keys(values map[string]string) string {
	out := slices.Sorted(maps.Keys(values))
	return newKey.ReplaceAllString(strings.Join(out, ","), "")
}
func (f *receiverFake) CreateSecret(_ context.Context, _, name string, values map[string]string) (*metav1.ObjectMeta, error) {
	f.calls++
	if f.secretErr != nil {
		return nil, f.secretErr
	}
	f.set = slices.Sorted(maps.Keys(values))
	f.log = append(f.log, "secret create "+name+" +"+keys(values))
	made := &metav1.ObjectMeta{Name: name, UID: "s-1", ResourceVersion: "1"}
	if f.changesOnSave {
		f.secret = &metav1.ObjectMeta{Name: name, UID: "s-1", ResourceVersion: "1", Labels: ours}
	}
	return made, nil
}
func (f *receiverFake) PatchSecret(_ context.Context, read *metav1.ObjectMeta, set map[string]string, drop []string) (*metav1.ObjectMeta, error) {
	f.calls++
	if f.secretErr != nil {
		return nil, f.secretErr
	}
	if set == nil && f.patchDropErr != nil {
		return nil, f.patchDropErr
	}
	// the server's condition
	if f.secret != nil && read.ResourceVersion != "" && read.ResourceVersion != f.secret.ResourceVersion {
		return nil, apierrors.NewConflict(schema.GroupResource{}, read.Name, errors.New("changed"))
	}
	f.set, f.dropped = append(f.set, slices.Sorted(maps.Keys(set))...), append(f.dropped, drop...)
	f.log = append(f.log, "secret patch +"+keys(set)+" -"+newKey.ReplaceAllString(strings.Join(drop, ","), ""))
	if set != nil && f.secretSent != nil {
		return nil, f.secretSent
	}
	return read, nil
}
func (f *receiverFake) DeleteSecret(_ context.Context, read *metav1.ObjectMeta) error {
	f.calls++
	if f.secretGone {
		return apierrors.NewNotFound(schema.GroupResource{}, read.Name)
	}
	if f.secret != nil && read.ResourceVersion != f.secret.ResourceVersion {
		return apierrors.NewConflict(schema.GroupResource{}, read.Name, errors.New("changed"))
	}
	f.log = append(f.log, "secret delete")
	return nil
}

var ours = map[string]string{alerting.ManagedByLabel: alerting.ManagedByKubeast}

func writtenReceivers(t *testing.T, receivers ...alerting.Receiver) *unstructured.Unstructured {
	t.Helper()
	in, problems := alerting.NormalizeReceivers(alerting.ReceiverInput{Namespace: "shop", Name: "r", Receivers: receivers,
		Route: alerting.Route{Receiver: receivers[0].Name}}, "")
	if len(problems) > 0 {
		t.Fatal(problems)
	}
	for i := range in.Receivers {
		in.Receivers[i].Key = in.Receivers[i].Name + "-00000000"
	}
	obj := alerting.SavedReceivers(in, "c", "u0", nil)
	obj.SetResourceVersion("7")
	return obj
}

func slack(name string) alerting.Receiver {
	return alerting.Receiver{Name: name, Type: "slack", KeepSecret: true, Channel: "#a", SendResolved: true}
}

func mailTo(host string) alerting.Receiver {
	return alerting.Receiver{Name: "m", Type: "email", KeepSecret: true, To: "a@example.com", From: "k@example.com", Smarthost: host, Username: "u"}
}

func receiverBody(version string, receivers ...string) string {
	name := strings.Split(strings.Split(receivers[0], `"name":"`)[1], `"`)[0]
	return `{"receivers":[` + strings.Join(receivers, ",") + `],"route":{"receiver":"` + name + `"},"resourceVersion":"` + version + `"}`
}

const (
	newSlack  = `{"name":"a","type":"slack","secretValue":"` + hook + `","sendResolved":true}`
	keptSlack = `{"name":"a","type":"slack","keepSecret":true,"sendResolved":true}`
)

func sendReceiver(h *Handler, who auth.TokenPayload, method, target, body string) *httptest.ResponseRecorder {
	router := chi.NewRouter()
	router.Get("/api/v1/alerting/receivers", h.ListClusterReceivers)
	router.Put("/api/v1/alerting/receivers/{namespace}/{name}", h.PutClusterReceiver)
	router.Delete("/api/v1/alerting/receivers/{namespace}/{name}", h.DeleteClusterReceiver)
	r := httptest.NewRequest(method, target, strings.NewReader(body))
	r = r.WithContext(cluster.WithID(auth.WithPayload(r.Context(), who), "c"))
	w := httptest.NewRecorder()
	router.ServeHTTP(w, r)
	return w
}

func TestClusterReceiverWrites(t *testing.T) {
	const path = "/api/v1/alerting/receivers/shop/r"
	writer := auth.TokenPayload{UserID: "u9", Perms: auth.PermissionMatrix{"c": {permAlertReceiverWrite, permAlertEngineRead}}}
	var logs bytes.Buffer
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))

	gone := schema.GroupResource{Resource: "secrets"}
	strategy := func(value string) []unstructured.Unstructured {
		return []unstructured.Unstructured{{Object: map[string]any{"metadata": map[string]any{"namespace": "mon"},
			"spec": map[string]any{"alertmanagerConfigMatcherStrategy": map[string]any{"type": value}}}}}
	}
	mine := func() *metav1.ObjectMeta { return &metav1.ObjectMeta{Name: "kubeast-am-r", UID: "s-1", Labels: ours} }
	handMade := writtenReceivers(t, slack("a"))
	handMade.SetLabels(map[string]string{"team": "x"})
	handMade.Object["spec"].(map[string]any)["receivers"] = []any{map[string]any{"name": "o", "opsgenieConfigs": []any{map[string]any{}}}}
	withOpsgenie := writtenReceivers(t, slack("a"))
	withOpsgenie.Object["spec"].(map[string]any)["receivers"].([]any)[0].(map[string]any)["opsgenieConfigs"] = []any{map[string]any{}}
	// a reference to someone else's Secret, put in by hand
	foreign := writtenReceivers(t, slack("a"))
	foreign.Object["spec"].(map[string]any)["receivers"].([]any)[0].(map[string]any)["slackConfigs"].([]any)[0].(map[string]any)["apiURL"] =
		map[string]any{"name": "database-password", "key": "a"}
	flux := writtenReceivers(t, slack("a"))
	flux.SetLabels(map[string]string{alerting.ManagedByLabel: alerting.ManagedByKubeast, "kustomize.toolkit.fluxcd.io/name": "x"})
	plain := writtenReceivers(t, slack("a"))
	two := writtenReceivers(t, slack("a"), slack("b"))
	mailed := writtenReceivers(t, mailTo("smtp.example.com:587"))
	mail := func(host, more string) string {
		return `{"name":"m","type":"email","to":"a@example.com","from":"k@example.com","smarthost":"` + host + `","username":"u"` + more + `}`
	}

	grouped := func(labels string) string {
		return `{"receivers":[` + newSlack + `],"route":{"receiver":"a","groupBy":[` + labels + `]},"resourceVersion":""}`
	}
	many := func(field string, n int) *unstructured.Unstructured {
		o := writtenReceivers(t, slack("a"))
		var list []any
		for i := range n {
			if field == "matchers" {
				list = append(list, map[string]any{"name": "l" + strconv.Itoa(i), "value": "x", "matchType": "="})
			} else {
				list = append(list, "l"+strconv.Itoa(i))
			}
		}
		o.Object["spec"].(map[string]any)["route"].(map[string]any)[field] = list
		return o
	}

	for name, c := range map[string]struct {
		fake   *receiverFake
		method string
		target string // the receivers' target of the cluster; "" is alertmanagerconfig
		path   string
		body   string
		status int
		answer string // part of the body
		log    string // the writes, in order
		row    string // part of the row's after and error
	}{
		"create": {fake: &receiverFake{}, body: receiverBody("", newSlack), status: 201, answer: `"resourceVersion":"8"`,
			log: "dry; secret create kubeast-am-r +a; save", row: `"receivers":[{"name":"a","type":"slack"}],"secret_written":true`},
		"update that keeps the value": {fake: &receiverFake{existing: plain, secret: mine()}, body: receiverBody("7", keptSlack),
			status: 200, log: "dry; save", row: `"secret_written":false`},
		"update drops the key of a removed receiver": {fake: &receiverFake{existing: two, secret: mine()}, body: receiverBody("7", keptSlack),
			status: 200, log: "dry; save; secret patch + -b", row: `"secret_written":true`},
		"a dropped key that stays is said": {fake: &receiverFake{existing: two, secret: mine(), patchDropErr: errors.New("x")}, body: receiverBody("7", keptSlack),
			status: 200, answer: "secret_left", log: "dry; save"},
		"a mail server kept": {fake: &receiverFake{existing: mailed, secret: mine()}, body: receiverBody("7", mail("smtp.example.com:587", `,"keepSecret":true`)),
			status: 200, log: "dry; save"},
		"another mail server with the stored password": {fake: &receiverFake{existing: mailed, secret: mine()},
			body: receiverBody("7", mail("evil.example.com:587", `,"keepSecret":true`)), status: 400, answer: "secret_required", row: "secret_required"},
		"another type with the stored value": {fake: &receiverFake{existing: plain, secret: mine()},
			body: receiverBody("7", `{"name":"a","type":"pagerduty","keepSecret":true}`), status: 400, answer: "secret_required"},
		"a new receiver with a stored value": {fake: &receiverFake{secret: mine()}, body: receiverBody("", keptSlack), status: 400, answer: "secret_required"},
		"a stored value that is gone":        {fake: &receiverFake{existing: plain}, body: receiverBody("7", keptSlack), status: 400, answer: "secret_required"},
		"a Secret Kubeast did not make": {fake: &receiverFake{secret: &metav1.ObjectMeta{Name: "kubeast-am-r"}}, body: receiverBody("", newSlack),
			status: 409, answer: "secret_not_managed", row: "secret_not_managed"},
		"a hand-made object":           {fake: &receiverFake{existing: handMade}, body: receiverBody("7", newSlack), status: 409, answer: "not_managed"},
		"a hand-made object, deleted":  {fake: &receiverFake{existing: handMade}, method: "DELETE", path: path + "?resourceVersion=7", status: 409, answer: "not_managed"},
		"a field that is not edited":   {fake: &receiverFake{existing: withOpsgenie, secret: mine()}, body: receiverBody("7", newSlack), status: 409, answer: "unsupported_fields"},
		"another Secret named":         {fake: &receiverFake{existing: foreign, secret: mine()}, body: receiverBody("7", keptSlack), status: 409, answer: "unsupported_fields"},
		"another Secret named, delete": {fake: &receiverFake{existing: foreign, secret: mine()}, method: "DELETE", path: path + "?resourceVersion=7", status: 409, answer: "unsupported_fields"},
		"flux":                         {fake: &receiverFake{existing: flux}, body: receiverBody("7", keptSlack), status: 409, answer: "gitops_managed"},
		"read before another write":    {fake: &receiverFake{existing: plain}, body: receiverBody("6", keptSlack), status: 409, answer: `"reason":"conflict"`},
		"a strategy not known": {fake: &receiverFake{alertmanagers: strategy("Everything")}, body: receiverBody("", newSlack),
			status: 409, answer: "unknown_strategy", row: "unknown_strategy"},
		"a strategy known": {fake: &receiverFake{alertmanagers: strategy("None")}, body: receiverBody("", newSlack), status: 201,
			answer: `"warnings":["selector_mismatch"]`, log: "dry; secret create kubeast-am-r +a; save"},
		"no target": {fake: &receiverFake{}, target: "none", body: receiverBody("", newSlack), status: 409, answer: "write_target"},
		"mimir":     {fake: &receiverFake{}, target: "mimir", body: receiverBody("", newSlack), status: 409, answer: "write_target"},
		"a bad value": {fake: &receiverFake{}, body: receiverBody("", `{"name":"a","type":"slack","secretValue":"very-hidden-value"}`),
			status: 400, row: `"receivers[0].secretValue":"refused"`},
		"a value of another kind": {fake: &receiverFake{}, body: `{"receivers":[{"name":"a","type":"slack","secretValue":1234567}]}`, status: 400, row: `"body":"refused"`},
		"a dry run refused writes no Secret": {fake: &receiverFake{dryErr: apierrors.NewBadRequest("bad " + hook)}, body: receiverBody("", newSlack),
			status: 400, log: "dry", row: "invalid"},
		"a Secret refused": {fake: &receiverFake{secretErr: apierrors.NewForbidden(gone, "s", errors.New(hook))}, body: receiverBody("", newSlack),
			status: 403, log: "dry", row: "forbidden"},
		"the object refused after a new Secret": {fake: &receiverFake{saveErr: apierrors.NewBadRequest(hook)}, body: receiverBody("", newSlack),
			status: 400, log: "dry; secret create kubeast-am-r +a; secret delete", row: `"secret_written":false`},
		"an update with a new value": {fake: &receiverFake{existing: plain, secret: mine()}, body: receiverBody("7", newSlack), status: 200,
			log: "dry; secret patch +a -; save; secret patch + -a", row: `"secret_written":true`},
		"the object refused after a changed Secret": {fake: &receiverFake{existing: plain, secret: mine(), saveErr: apierrors.NewConflict(gone, "r", errors.New(hook))},
			body: receiverBody("7", newSlack), status: 409, answer: `"reason":"conflict"`, log: "dry; secret patch +a -; secret patch + -a", row: `"secret_written":false`},
		"a Secret write not answered": {fake: &receiverFake{secretErr: context.DeadlineExceeded}, body: receiverBody("", newSlack),
			status: 504, answer: "may have been written. If the object is not in the list, the Secret kubeast-am-r may be left", log: "dry", row: `"secret_written":"unknown"`},
		"a Secret read not answered": {fake: &receiverFake{secretMetaErr: context.DeadlineExceeded}, body: receiverBody("", newSlack),
			status: 502, answer: "nothing was written", row: `"secret_written":false`},
		"a new object, a server error": {fake: &receiverFake{saveErr: apierrors.NewInternalError(errors.New("etcdserver: request timed out"))},
			body: receiverBody("", newSlack), status: 504, answer: "the Secret kubeast-am-r may be left: deleting under the same name again removes it",
			log: "dry; secret create kubeast-am-r +a", row: `"secret_written":true`},
		"a changed object, unavailable": {fake: &receiverFake{existing: plain, secret: mine(), saveErr: apierrors.NewServiceUnavailable("x")},
			body: receiverBody("7", newSlack), status: 504, answer: "unanswered", log: "dry; secret patch +a -", row: `"secret_written":true`},
		"a new object stored and then refused": {fake: &receiverFake{stored: true, saveErr: apierrors.NewAlreadyExists(gone, "r")},
			body: receiverBody("", newSlack), status: 504, answer: "the Secret kubeast-am-r may be left", log: "dry; secret create kubeast-am-r +a", row: `"secret_written":true`},
		"a changed object stored and then refused": {fake: &receiverFake{existing: plain, secret: mine(), stored: true, saveErr: apierrors.NewConflict(gone, "r", errors.New("x"))},
			body: receiverBody("7", newSlack), status: 504, answer: "unanswered", log: "dry; secret patch +a -", row: `"secret_written":true`},
		"the object refused after someone else wrote the Secret": {fake: &receiverFake{existing: plain, secret: mine(), changesOnSave: true,
			saveErr: apierrors.NewConflict(gone, "r", errors.New("x"))}, body: receiverBody("7", newSlack), status: 409,
			log: "dry; secret patch +a -; secret patch + -a", row: `"secret_written":false`},
		"a new Secret someone else wrote before the object was refused": {fake: &receiverFake{secret: nil, changesOnSave: true,
			saveErr: apierrors.NewBadRequest("x")}, body: receiverBody("", newSlack), status: 400,
			log: "dry; secret create kubeast-am-r +a; secret patch + -a", row: `"secret_written":false`},
		"a Secret write sent twice": {fake: &receiverFake{existing: plain, secret: mine(), secretSent: apierrors.NewConflict(gone, "s", errors.New("x"))},
			body: receiverBody("7", newSlack), status: 409, log: "dry; secret patch +a -; secret patch + -a", row: `"secret_written":false`},
		"a refused create whose new key could not be taken back": {fake: &receiverFake{secret: mine(), saveErr: apierrors.NewBadRequest("x"),
			patchDropErr: errors.New("x")}, body: receiverBody("", newSlack), status: 400,
			answer: "the Secret kubeast-am-r may be left: deleting under the same name again removes it",
			log:    "dry; secret patch +a -", row: `"secret_written":true`},
		"delete, the Secret written meanwhile": {fake: &receiverFake{existing: plain, secret: mine(), changesOnDelete: true}, method: "DELETE",
			path: path + "?resourceVersion=7", status: 200, answer: "secret_left", log: "delete", row: `"secret_written":false`},
		"delete, the Secret deleted by someone else": {fake: &receiverFake{existing: plain, secret: mine(), secretGone: true}, method: "DELETE",
			path: path + "?resourceVersion=7", status: 200, answer: `"warnings":[]`, log: "delete", row: `"secret_written":false`},
		"delete again, the Secret deleted by someone else": {fake: &receiverFake{secret: mine(), secretGone: true}, method: "DELETE",
			path: path + "?resourceVersion=7", status: 404, answer: "not_found", row: `"secret_written":false`},
		"delete not answered, the object gone": {fake: &receiverFake{existing: plain, secret: mine(), stored: true, deleteErr: context.DeadlineExceeded},
			method: "DELETE", path: path + "?resourceVersion=7", status: 200, log: "delete; secret delete", row: `"secret_written":true`},
		"delete sent twice": {fake: &receiverFake{existing: plain, secret: mine(), stored: true, deleteErr: apierrors.NewNotFound(gone, "r")},
			method: "DELETE", path: path + "?resourceVersion=7", status: 200, log: "delete; secret delete", row: `"secret_written":true`},
		"delete not answered, the object there": {fake: &receiverFake{existing: plain, secret: mine(), deleteErr: context.DeadlineExceeded},
			method: "DELETE", path: path + "?resourceVersion=7", status: 504, answer: "Secret kubeast-am-r may be left: deleting under the same name again removes it",
			log: "delete", row: `"secret_written":false`},
		"delete not answered, no Secret": {fake: &receiverFake{existing: plain, deleteErr: context.DeadlineExceeded},
			method: "DELETE", path: path + "?resourceVersion=7", status: 504, answer: `read the list again","reason"`, log: "delete"},
		"delete again what was left": {fake: &receiverFake{secret: mine()}, method: "DELETE", path: path + "?resourceVersion=7", status: 200,
			log: "secret delete", row: `"secret_written":true`},
		"delete of nothing": {fake: &receiverFake{}, method: "DELETE", path: path + "?resourceVersion=7", status: 404, answer: "not_found"},
		"delete of nothing but a Secret Kubeast did not make": {fake: &receiverFake{secret: &metav1.ObjectMeta{Name: "kubeast-am-r"}},
			method: "DELETE", path: path + "?resourceVersion=7", status: 404, answer: "not_found"},
		"a mail without from": {fake: &receiverFake{}, body: receiverBody("", `{"name":"m","type":"email","to":"a@example.com","smarthost":"smtp.example.com:587"}`),
			status: 400, row: `"receivers[0].from":"refused"`},
		"a mail from two addresses": {fake: &receiverFake{}, body: receiverBody("", `{"name":"m","type":"email","to":"a@example.com","from":"a@example.com,b@example.com","smarthost":"smtp.example.com:587"}`),
			status: 400, row: `"receivers[0].from":"refused"`},
		"... with another label": {fake: &receiverFake{}, body: grouped(`"...","namespace"`), status: 400, row: `"route.groupBy":"refused"`},
		"a label twice":          {fake: &receiverFake{}, body: grouped(`"job","job"`), status: 400, row: `"route.groupBy":"refused"`},
		"... alone":              {fake: &receiverFake{}, body: grouped(`"..."`), status: 201, log: "dry; secret create kubeast-am-r +a; save"},
		"more matchers than are read": {fake: &receiverFake{existing: many("matchers", alerting.MaxMatchers+1), secret: mine()},
			body: receiverBody("7", keptSlack), status: 409, answer: "spec.route.matchers"},
		"more group labels than are read": {fake: &receiverFake{existing: many("groupBy", alerting.MaxGroupBy+1), secret: mine()},
			body: receiverBody("7", keptSlack), status: 409, answer: "spec.route.groupBy"},
		"the object not answered": {fake: &receiverFake{saveErr: context.DeadlineExceeded}, body: receiverBody("", newSlack),
			status: 504, answer: "unanswered", log: "dry; secret create kubeast-am-r +a", row: `"secret_written":true`},
		"delete": {fake: &receiverFake{existing: plain, secret: mine()}, method: "DELETE", path: path + "?resourceVersion=7", status: 200,
			log: "delete; secret delete", row: `"op":"delete"`},
		"delete leaves a Secret Kubeast did not make": {fake: &receiverFake{existing: plain, secret: &metav1.ObjectMeta{Name: "kubeast-am-r"}},
			method: "DELETE", path: path + "?resourceVersion=7", status: 200, log: "delete", row: `"secret_written":false`},
	} {
		t.Run(name, func(t *testing.T) {
			store := &ruleAudit{}
			target := c.target
			if target == "" {
				target = "alertmanagerconfig"
			}
			method, to := c.method, c.path
			if method == "" {
				method, to = "PUT", path
			}
			h := &Handler{auditStore: store, alertingSettings: receiverSettings(target), receiverTarget: c.fake}
			w := sendReceiver(h, writer, method, to, c.body)
			if w.Code != c.status || !strings.Contains(w.Body.String(), c.answer) {
				t.Fatalf("%d %s", w.Code, w.Body)
			}
			if got := strings.Join(c.fake.log, "; "); got != c.log {
				t.Errorf("writes %q", got)
			}
			if len(store.rows) != 1 {
				t.Fatalf("%d rows", len(store.rows))
			}
			row := string(store.rows[0].After) + " " + store.rows[0].Error
			if store.rows[0].Action != "alert.receiver.apply" || store.rows[0].TargetType != "alertmanagerconfig" || store.rows[0].TargetID != "shop/r" ||
				!strings.Contains(row, c.row) || (c.status >= 400) != (store.rows[0].Error != "") {
				t.Errorf("row %+v %s", store.rows[0], row)
			}
			for _, secret := range []string{"very-hidden-value", "1234567", "hooks.example", "smtp.example", "evil.example"} {
				if strings.Contains(row, secret) || strings.Contains(w.Body.String(), secret) || strings.Contains(logs.String(), secret) {
					t.Errorf("%q in row %s, answer %s or logs %s", secret, row, w.Body, logs.String())
				}
			}
		})
	}

	// the object holds references to its own Secret alone, and no value
	f := &receiverFake{}
	h := &Handler{auditStore: &ruleAudit{}, alertingSettings: receiverSettings("alertmanagerconfig"), receiverTarget: f}
	sendReceiver(h, writer, "PUT", path, receiverBody("", newSlack))
	raw, _ := json.Marshal(f.saved)
	if strings.Contains(string(raw), "very-hidden-value") || !strings.Contains(string(raw), `"apiURL":{"key":"`+f.set[0]+`","name":"kubeast-am-r"}`) {
		t.Errorf("saved %s", raw)
	}

	// a new value gets a key of its own: the object names it, the old one goes after the save, and a refused save takes
	// back the new one alone
	for _, saveErr := range []error{nil, apierrors.NewConflict(gone, "r", errors.New("x"))} {
		f := &receiverFake{existing: writtenReceivers(t, slack("a")), secret: mine(), saveErr: saveErr}
		h := &Handler{auditStore: &ruleAudit{}, alertingSettings: receiverSettings("alertmanagerconfig"), receiverTarget: f}
		sendReceiver(h, writer, "PUT", path, receiverBody("7", newSlack))
		if len(f.set) != 1 || f.set[0] == "a-00000000" || !newKey.MatchString(f.set[0]) {
			t.Fatalf("set %v", f.set)
		}
		gone := f.set[0]
		if saveErr == nil {
			gone = "a-00000000"
			if raw, _ := json.Marshal(f.saved); !strings.Contains(string(raw), `"key":"`+f.set[0]+`"`) {
				t.Errorf("saved %s", raw)
			}
		}
		if !slices.Equal(f.dropped, []string{gone}) {
			t.Errorf("dropped %v, want %s", f.dropped, gone)
		}
	}

	// a Secret someone else wrote meanwhile loses this save's own key and no other: patched or just made
	for _, existing := range []*unstructured.Unstructured{writtenReceivers(t, slack("a")), nil} {
		f := &receiverFake{existing: existing, changesOnSave: true, saveErr: apierrors.NewBadRequest("x")}
		version := ""
		if existing != nil {
			f.secret, version = mine(), "7"
			f.secret.ResourceVersion = "3"
		}
		h := &Handler{auditStore: &ruleAudit{}, alertingSettings: receiverSettings("alertmanagerconfig"), receiverTarget: f}
		sendReceiver(h, writer, "PUT", path, receiverBody(version, newSlack))
		if len(f.set) != 1 || !slices.Equal(f.dropped, f.set) {
			t.Errorf("version %q: set %v, dropped %v", version, f.set, f.dropped)
		}
	}
	read := &metav1.ObjectMeta{UID: "s-1"}
	if _, set := patchConditions(read)["resourceVersion"]; set {
		t.Error("an empty resourceVersion is a condition")
	}
	read.ResourceVersion = "3"
	if patchConditions(read)["resourceVersion"] != "3" {
		t.Error("the resourceVersion read is not a condition")
	}

	// what keeps a saved object from being read, or from matching as written, is said
	alertmanager := func(spec map[string]any) []unstructured.Unstructured {
		return []unstructured.Unstructured{{Object: map[string]any{"metadata": map[string]any{"namespace": "mon"}, "spec": spec}}}
	}
	selects := func(labels map[string]any) map[string]any { return map[string]any{"matchLabels": labels} }
	for name, c := range map[string]struct {
		am   map[string]any
		want string
	}{
		"no selector":         {map[string]any{"alertmanagerConfigNamespaceSelector": selects(nil)}, `["selector_mismatch","namespace_matcher_replaced"]`},
		"own namespace alone": {map[string]any{"alertmanagerConfigSelector": selects(nil)}, `["namespace_not_watched","namespace_matcher_replaced"]`},
		"read":                {map[string]any{"alertmanagerConfigSelector": selects(nil), "alertmanagerConfigNamespaceSelector": selects(map[string]any{"team": "a"})}, `["namespace_matcher_replaced"]`},
		"all alerts": {map[string]any{"alertmanagerConfigSelector": selects(nil), "alertmanagerConfigNamespaceSelector": selects(nil),
			"alertmanagerConfigMatcherStrategy": map[string]any{"type": "None"}}, `[]`},
	} {
		f := &receiverFake{alertmanagers: alertmanager(c.am), nsLabels: map[string]string{"team": "a"}}
		h := &Handler{auditStore: &ruleAudit{}, alertingSettings: receiverSettings("alertmanagerconfig"), receiverTarget: f}
		w := sendReceiver(h, writer, "PUT", path, `{"receivers":[`+newSlack+`],"route":{"receiver":"a","matchers":[{"name":"namespace","value":"x"}]},"resourceVersion":""}`)
		if w.Code != 201 || !strings.Contains(w.Body.String(), `"warnings":`+c.want) {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}

	// without the grant, or with one limited to namespaces, the cluster is not asked
	for name, who := range map[string]auth.TokenPayload{
		"a reader": {UserID: "u", Perms: auth.PermissionMatrix{"c": {permAlertEngineRead}}},
		"limited":  {UserID: "u", Perms: writer.Perms, Namespaces: map[string][]string{"c": {"shop"}}},
	} {
		for method, to := range map[string]string{"PUT": path, "DELETE": path + "?resourceVersion=7", "GET": "/api/v1/alerting/receivers"} {
			if name == "a reader" && method == "GET" {
				continue
			}
			f := &receiverFake{}
			h := &Handler{auditStore: &ruleAudit{}, alertingSettings: receiverSettings("alertmanagerconfig"), receiverTarget: f}
			if w := sendReceiver(h, who, method, to, receiverBody("", newSlack)); w.Code != http.StatusForbidden || f.calls != 0 {
				t.Errorf("%s %s: %d with %d calls", name, method, w.Code, f.calls)
			}
		}
	}

	// the list: an editable object answers its fields that are no secret, another one its kinds and Secret names alone
	other := writtenReceivers(t, slack("a"))
	other.SetName("z")
	other.SetLabels(nil)
	other.Object["spec"].(map[string]any)["receivers"] = []any{map[string]any{"name": "w",
		"webhookConfigs": []any{map[string]any{"url": "https://inline.example.com/very-hidden-value", "urlSecret": map[string]any{"name": "theirs", "key": "k"}}}}}
	f = &receiverFake{objects: []unstructured.Unstructured{*other, *mailed, *foreign}, alertmanagers: strategy("OnNamespace")}
	f.objects[2].SetName("s")
	h = &Handler{auditStore: &ruleAudit{}, alertingSettings: receiverSettings("alertmanagerconfig"), receiverTarget: f}
	w := sendReceiver(h, writer, "GET", "/api/v1/alerting/receivers", "")
	var listed struct {
		Strategy  string                 `json:"strategy"`
		Receivers []alerting.ReceiverRow `json:"receivers"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &listed); err != nil || len(listed.Receivers) != 3 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	r, s, z := listed.Receivers[0], listed.Receivers[1], listed.Receivers[2]
	if listed.Strategy != "OnNamespace" || !r.Editable || r.Scope != "namespace" || r.ResourceVersion != "7" || r.Receivers[0].Smarthost != "smtp.example.com:587" ||
		s.Editable || s.Unsupported == "" || s.ResourceVersion != "" || s.Receivers[0].Channel != "" ||
		z.Editable || z.Receivers[0].Kinds[0] != "webhook" || z.Receivers[0].Secrets[0] != "theirs" || strings.Contains(w.Body.String(), "inline.example") {
		t.Errorf("list %s", w.Body)
	}
}

// A list of a cluster without the kind is empty and says so; one that is refused or gets no answer is no list.
func TestListClusterReceiversWithoutAList(t *testing.T) {
	writer := auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"c": {permAlertReceiverWrite, permAlertEngineRead}}}
	for _, c := range []struct {
		err  error
		code int
		says string
	}{
		{apierrors.NewNotFound(schema.GroupResource{}, ""), http.StatusOK, "no_alertmanagerconfig_crd"},
		{apierrors.NewForbidden(schema.GroupResource{}, "", errors.New("no")), http.StatusForbidden, "may not list AlertmanagerConfigs"},
		{errors.New("broken"), http.StatusBadGateway, "did not answer"},
	} {
		f := &receiverFake{listErr: c.err}
		h := &Handler{auditStore: &ruleAudit{}, alertingSettings: receiverSettings("alertmanagerconfig"), receiverTarget: f}
		w := sendReceiver(h, writer, "GET", "/api/v1/alerting/receivers", "")
		if w.Code != c.code || !strings.Contains(w.Body.String(), c.says) {
			t.Errorf("%v: %d %s", c.err, w.Code, w.Body)
		}
	}
}

// The object an Alertmanager takes as its global configuration gets no namespace matcher.
func TestListClusterReceiversGlobalObject(t *testing.T) {
	writer := auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"c": {permAlertReceiverWrite, permAlertEngineRead}}}
	named := func(name, namespace, global string) unstructured.Unstructured {
		am := unstructured.Unstructured{Object: map[string]any{"spec": map[string]any{}}}
		am.SetName(name)
		am.SetNamespace(namespace)
		if global != "" {
			am.Object["spec"] = map[string]any{"alertmanagerConfiguration": map[string]any{"name": global}}
		}
		return am
	}
	obj := writtenReceivers(t, slack("a"))
	ns := obj.GetNamespace()
	for _, c := range []struct {
		name string
		ams  []unstructured.Unstructured
		want string
	}{
		{"global of the only one", []unstructured.Unstructured{named("m", ns, "r")}, "all"},
		{"global of one of two", []unstructured.Unstructured{named("m", ns, "r"), named("n", ns, "")}, "unknown"},
		{"another object's name", []unstructured.Unstructured{named("m", ns, "other")}, "namespace"},
		{"an Alertmanager of another namespace", []unstructured.Unstructured{named("m", "mon", "r")}, "namespace"},
	} {
		f := &receiverFake{objects: []unstructured.Unstructured{*obj.DeepCopy()}, alertmanagers: c.ams}
		h := &Handler{auditStore: &ruleAudit{}, alertingSettings: receiverSettings("alertmanagerconfig"), receiverTarget: f}
		w := sendReceiver(h, writer, "GET", "/api/v1/alerting/receivers", "")
		var listed struct {
			Receivers []alerting.ReceiverRow `json:"receivers"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &listed); err != nil || len(listed.Receivers) != 1 || listed.Receivers[0].Scope != c.want {
			t.Errorf("%s: %d %s", c.name, w.Code, w.Body)
		}
	}
}
