package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// debugInflight counts the debug handlers still running: a test that swapped a package variable waits for them before it
// puts the variable back.
var debugInflight sync.WaitGroup

func waitDebugHandlers() {
	done := make(chan struct{})
	go func() { debugInflight.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
	}
}

func debugPod(mod func(*corev1.Pod)) corev1.Pod {
	uid := int64(1000)
	p := corev1.Pod{}
	p.Spec.Containers = []corev1.Container{{Name: "app", SecurityContext: &corev1.SecurityContext{RunAsUser: &uid}}}
	p.Status.Phase = corev1.PodRunning
	if mod != nil {
		mod(&p)
	}
	return p
}

// debugAPI serves the pod, takes the ephemeralcontainers patch the way the API server does (the container then
// runs) or refuses it with refuse, and keeps what was sent.
type debugAPI struct {
	mu      sync.Mutex
	pod     corev1.Pod
	refuse  *metaStatus
	patches [][]byte
	name    string
	// onPatch is called as the patch arrives; runAfterGets holds the container waiting for that many reads of the pod.
	onPatch      func()
	runAfterGets int
	gets         int
	// noAttach answers the access review for pods/attach with no, and attachReviews counts the reviews asked
	noAttach      bool
	attachReviews int
}

type metaStatus struct {
	code    int
	message string
}

func (a *debugAPI) patched() [][]byte {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([][]byte(nil), a.patches...)
}

func (a *debugAPI) serve(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	defer a.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	switch {
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews"):
		a.attachReviews++
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"apiVersion": "authorization.k8s.io/v1", "kind": "SelfSubjectAccessReview",
			"status": map[string]interface{}{"allowed": !a.noAttach, "reason": "RBAC: no rule allows it"},
		})
	case r.Method == http.MethodPatch && strings.HasSuffix(r.URL.Path, "/pods/web-0/ephemeralcontainers"):
		body, _ := io.ReadAll(r.Body)
		if a.onPatch != nil {
			a.onPatch()
		}
		a.patches = append(a.patches, body)
		if a.refuse != nil {
			w.WriteHeader(a.refuse.code)
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"kind": "Status", "apiVersion": "v1", "status": "Failure", "message": a.refuse.message, "reason": "Forbidden", "code": a.refuse.code})
			return
		}
		var patch struct {
			Spec struct {
				Ephemeral []corev1.EphemeralContainer `json:"ephemeralContainers"`
			} `json:"spec"`
		}
		_ = json.Unmarshal(body, &patch)
		a.name = patch.Spec.Ephemeral[0].Name
		a.pod.Spec.EphemeralContainers = append(a.pod.Spec.EphemeralContainers, patch.Spec.Ephemeral[0])
		a.pod.APIVersion, a.pod.Kind, a.pod.Name, a.pod.Namespace = "v1", "Pod", "web-0", "apps"
		_ = json.NewEncoder(w).Encode(a.pod)
	case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/pods/web-0"):
		p := a.pod
		p.APIVersion, p.Kind, p.Name, p.Namespace = "v1", "Pod", "web-0", "apps"
		a.gets++
		if a.name != "" && a.gets > a.runAfterGets {
			p.Status.EphemeralContainerStatuses = []corev1.ContainerStatus{{Name: a.name, State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}}}
		}
		_ = json.NewEncoder(w).Encode(p)
	default:
		http.NotFound(w, r)
	}
}

func debugHandler(t *testing.T, api *debugAPI, mod func(*config.Config)) (*Handler, *lockedAudit, *httptest.Server) {
	t.Helper()
	var version atomic.Int32
	h, store := liveHandler(t, api.serve, &version)
	h.cfg = config.Config{PodDebugEnabled: true, PodDebugImages: []string{"example.test/dbg:1", "example.test/dbg:2"}, PodDebugTimeoutSec: 60}
	if mod != nil {
		mod(&h.cfg)
	}
	orig := podDebugPollInterval
	podDebugPollInterval = 10 * time.Millisecond
	t.Cleanup(func() { podDebugPollInterval = orig })
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		debugInflight.Add(1)
		defer debugInflight.Done()
		h.PodDebugWS(w, withLogFileContext(r, "apps", "resource.pod.debug"))
	}))
	t.Cleanup(srv.Close)
	return h, store, srv
}

func dialDebug(t *testing.T, srv *httptest.Server, query string) *websocket.Conn {
	t.Helper()
	c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"?"+query, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { c.Close() })
	return c
}

// statusFrames reads text frames until one has status want.
func statusFrames(t *testing.T, c *websocket.Conn, want string) shellStatus {
	t.Helper()
	for {
		_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
		mt, data, err := c.ReadMessage()
		if err != nil {
			t.Fatalf("waiting for status %q: %v", want, err)
		}
		if mt != websocket.TextMessage {
			continue
		}
		var s shellStatus
		if json.Unmarshal(data, &s) == nil && s.Status == want {
			return s
		}
	}
}

func TestDebugContainerIsRestrictedAndNotPrivileged(t *testing.T) {
	uid := int64(1000)
	root := int64(0)
	for _, c := range []struct {
		name   string
		target corev1.Container
		user   int64
	}{
		{"the target's own user", corev1.Container{Name: "app", SecurityContext: &corev1.SecurityContext{RunAsUser: &uid}}, 1000},
		{"a target that runs as root", corev1.Container{Name: "app", SecurityContext: &corev1.SecurityContext{RunAsUser: &root}}, 65532},
		{"a target with no user written", corev1.Container{Name: "app"}, 65532},
	} {
		t.Run(c.name, func(t *testing.T) {
			ec := debugContainerFor("kubeast-debug-abcde", "example.test/dbg:1", &corev1.Pod{}, &c.target)
			sc := ec.SecurityContext
			if sc == nil || sc.Privileged != nil || sc.AllowPrivilegeEscalation == nil || *sc.AllowPrivilegeEscalation ||
				sc.RunAsNonRoot == nil || !*sc.RunAsNonRoot || sc.RunAsUser == nil || *sc.RunAsUser != c.user ||
				sc.Capabilities == nil || len(sc.Capabilities.Add) != 0 || len(sc.Capabilities.Drop) != 1 || sc.Capabilities.Drop[0] != "ALL" ||
				sc.SeccompProfile == nil || sc.SeccompProfile.Type != corev1.SeccompProfileTypeRuntimeDefault {
				t.Fatalf("security context %+v", sc)
			}
			if ec.TargetContainerName != "app" || !ec.Stdin || !ec.TTY || len(ec.Command) != 1 || ec.Command[0] != "/bin/sh" || len(ec.VolumeMounts) != 0 || len(ec.Ports) != 0 {
				t.Fatalf("container %+v", ec)
			}
		})
	}
}

func TestDebugContainerTakesThePodsUserWhenTheTargetNamesNone(t *testing.T) {
	podUser := int64(2000)
	pod := &corev1.Pod{}
	pod.Spec.SecurityContext = &corev1.PodSecurityContext{RunAsUser: &podUser}
	if got := *debugContainerFor("kubeast-debug-abcde", "i", pod, &corev1.Container{Name: "app"}).SecurityContext.RunAsUser; got != 2000 {
		t.Fatalf("runs as %d, want the pod's 2000", got)
	}
	own := int64(1000)
	if got := *debugContainerFor("kubeast-debug-abcde", "i", pod, &corev1.Container{Name: "app", SecurityContext: &corev1.SecurityContext{RunAsUser: &own}}).SecurityContext.RunAsUser; got != 1000 {
		t.Fatalf("runs as %d, want the container's 1000", got)
	}
	root := int64(0)
	pod.Spec.SecurityContext.RunAsUser = &root
	if got := *debugContainerFor("kubeast-debug-abcde", "i", pod, &corev1.Container{Name: "app"}).SecurityContext.RunAsUser; got != 65532 {
		t.Fatalf("a root pod gave %d, want 65532", got)
	}
}

func TestPlanDebug(t *testing.T) {
	ended := debugPod(func(p *corev1.Pod) { p.Status.Phase = corev1.PodSucceeded })
	if _, r := planDebug(&ended, "app"); r == nil || r.Status != shellExited {
		t.Fatalf("an ended pod: %+v", r)
	}
	pod := debugPod(nil)
	if _, r := planDebug(&pod, "other"); r == nil || r.Status != shellFailed {
		t.Fatalf("an unknown target: %+v", r)
	}
	if c, r := planDebug(&pod, "app"); r != nil || c.Name != "app" {
		t.Fatalf("a good target: %+v", r)
	}
	full := debugPod(func(p *corev1.Pod) {
		for i := 0; i < debugContainerMax; i++ {
			p.Spec.EphemeralContainers = append(p.Spec.EphemeralContainers, corev1.EphemeralContainer{EphemeralContainerCommon: corev1.EphemeralContainerCommon{Name: debugContainerPrefix + string(rune('a'+i))}})
		}
		p.Spec.EphemeralContainers = append(p.Spec.EphemeralContainers, corev1.EphemeralContainer{EphemeralContainerCommon: corev1.EphemeralContainerCommon{Name: "someone-elses"}})
	})
	if _, r := planDebug(&full, "app"); r == nil || r.Status != shellFailed || !strings.Contains(r.Message, "10") {
		t.Fatalf("ten of ours: %+v", r)
	}
	nine := debugPod(func(p *corev1.Pod) {
		for i := 0; i < debugContainerMax-1; i++ {
			p.Spec.EphemeralContainers = append(p.Spec.EphemeralContainers, corev1.EphemeralContainer{EphemeralContainerCommon: corev1.EphemeralContainerCommon{Name: debugContainerPrefix + string(rune('a'+i))}})
		}
	})
	if _, r := planDebug(&nine, "app"); r != nil {
		t.Fatalf("nine of ours: %+v", r)
	}
}

func TestPodDebugOffIsNotThereAndChangesNothing(t *testing.T) {
	api := &debugAPI{pod: debugPod(nil)}
	_, store, srv := debugHandler(t, api, func(c *config.Config) { c.PodDebugEnabled = false })
	for _, q := range []string{"target=app", ""} {
		resp, err := http.Get(srv.URL + "?" + q)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("off: %d, want 404", resp.StatusCode)
		}
	}
	if _, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"?target=app", nil); err == nil {
		t.Fatal("a socket opened while it is off")
	}
	if len(api.patched()) != 0 || len(store.rows) != 0 {
		t.Fatalf("patches %d rows %d while off", len(api.patched()), len(store.rows))
	}
}

func TestPodDebugChangesNothingBeforeTheSocketIsUpgraded(t *testing.T) {
	api := &debugAPI{pod: debugPod(nil)}
	_, _, srv := debugHandler(t, api, nil)
	// a plain GET is no upgrade (a wrong Origin fails the same step)
	resp, err := http.Get(srv.URL + "?target=app")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode < 400 {
		t.Fatalf("a request that is no upgrade got %d", resp.StatusCode)
	}
	req, _ := http.NewRequest(http.MethodGet, "ws"+strings.TrimPrefix(srv.URL, "http")+"?target=app", nil)
	_ = req
	_, _, err = (&websocket.Dialer{}).Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"?target=app", http.Header{"Origin": []string{"https://evil.example"}})
	if err == nil {
		t.Fatal("a wrong Origin opened the socket")
	}
	if n := len(api.patched()); n != 0 {
		t.Fatalf("the pod was patched %d times before an upgrade", n)
	}
}

func TestPodDebugRefusesAnImageOffTheListWithoutTouchingThePod(t *testing.T) {
	api := &debugAPI{pod: debugPod(nil)}
	_, store, srv := debugHandler(t, api, nil)
	c := dialDebug(t, srv, "target=app&image="+url.QueryEscape("evil.example/shell:1"))
	s := statusFrames(t, c, shellImageRejected)
	if !strings.Contains(s.Message, "allow list") {
		t.Fatalf("message %q", s.Message)
	}
	if len(api.patched()) != 0 {
		t.Fatal("the pod was patched")
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	if len(store.rows) != 1 || store.rows[0].Result != "failure" {
		t.Fatalf("rows %+v", store.rows)
	}
}

func TestPodDebugWithTenOfOursPatchesNothingAndSaysWhy(t *testing.T) {
	api := &debugAPI{pod: debugPod(func(p *corev1.Pod) {
		for i := 0; i < debugContainerMax; i++ {
			p.Spec.EphemeralContainers = append(p.Spec.EphemeralContainers, corev1.EphemeralContainer{EphemeralContainerCommon: corev1.EphemeralContainerCommon{Name: debugContainerPrefix + string(rune('a'+i))}})
		}
	})}
	_, store, srv := debugHandler(t, api, nil)
	c := dialDebug(t, srv, "target=app")
	s := statusFrames(t, c, shellFailed)
	if !strings.Contains(s.Message, "10 debug containers") {
		t.Fatalf("message %q", s.Message)
	}
	if len(api.patched()) != 0 {
		t.Fatal("an eleventh container was added")
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	if len(store.rows) != 1 || store.rows[0].Action != "k8s.pod.debug" || store.rows[0].Result != "failure" {
		t.Fatalf("rows %+v", store.rows)
	}
}

func TestPodDebugAdmissionRefusalIsAFailedRowAndSaysNothingWasAdded(t *testing.T) {
	api := &debugAPI{pod: debugPod(nil), refuse: &metaStatus{403, `pods "web-0" is forbidden: violates PodSecurity "restricted:latest": allowPrivilegeEscalation != false`}}
	_, store, srv := debugHandler(t, api, nil)
	c := dialDebug(t, srv, "target=app")
	s := statusFrames(t, c, shellRefused)
	if !strings.Contains(s.Message, "PodSecurity") {
		t.Fatalf("message %q (the server's words as they are)", s.Message)
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	// the attempt, written before the pod was asked, and the failure that follows it
	if len(store.rows) != 2 || store.rows[0].Result == "failure" || store.rows[1].Result != "failure" || !strings.Contains(store.rows[1].Error, "PodSecurity") {
		t.Fatalf("rows %+v", store.rows)
	}
}

func TestPodDebugMissingRightIsToldInTheClustersWords(t *testing.T) {
	api := &debugAPI{pod: debugPod(nil), refuse: &metaStatus{403, `pods "web-0" is forbidden: User "u" cannot patch resource "pods/ephemeralcontainers" in API group "" in the namespace "apps"`}}
	_, _, srv := debugHandler(t, api, nil)
	s := statusFrames(t, dialDebug(t, srv, "target=app"), shellFailed)
	if !strings.Contains(s.Message, "cannot patch resource") {
		t.Fatalf("message %q", s.Message)
	}
}

func TestPodDebugAddsOneRestrictedContainerFromTheListAndOpensItsShell(t *testing.T) {
	api := &debugAPI{pod: debugPod(nil)}
	_, store, srv := debugHandler(t, api, nil)
	fake := &fakeExecutor{}
	var sent atomic.Pointer[url.URL]
	orig := newShellExecutor
	newShellExecutor = func(_ *rest.Config, u *url.URL) (remotecommand.Executor, error) { sent.Store(u); return fake, nil }
	t.Cleanup(func() { waitDebugHandlers(); newShellExecutor = orig })
	withHangupGrace(t, 100*time.Millisecond)

	c := dialDebug(t, srv, "target=app&image="+url.QueryEscape("example.test/dbg:2"))
	statusFrames(t, c, shellStarting)
	if ch, s := readFrame(t, c); ch != shellStderr || s != "ready" {
		t.Fatalf("first frame %d %q", ch, s)
	}
	patches := api.patched()
	if len(patches) != 1 {
		t.Fatalf("%d patches", len(patches))
	}
	var patch struct {
		Spec struct {
			Ephemeral []corev1.EphemeralContainer `json:"ephemeralContainers"`
		} `json:"spec"`
	}
	if err := json.Unmarshal(patches[0], &patch); err != nil || len(patch.Spec.Ephemeral) != 1 {
		t.Fatalf("patch %s: %v", patches[0], err)
	}
	ec := patch.Spec.Ephemeral[0]
	if !strings.HasPrefix(ec.Name, debugContainerPrefix) || ec.Image != "example.test/dbg:2" || ec.TargetContainerName != "app" ||
		ec.SecurityContext == nil || ec.SecurityContext.Privileged != nil || *ec.SecurityContext.RunAsUser != 1000 {
		t.Fatalf("container %+v", ec)
	}
	if u := sent.Load(); u == nil || !strings.HasSuffix(u.Path, "/pods/web-0/attach") || u.Query().Get("container") != ec.Name {
		t.Fatalf("attach url %v", u)
	}
	c.Close()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		store.mu.Lock()
		n := len(store.rows)
		store.mu.Unlock()
		if n >= 1 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	if len(store.rows) == 0 || store.rows[0].Action != "k8s.pod.debug" || store.rows[0].Result == "failure" {
		t.Fatalf("rows %+v", store.rows)
	}
	var after map[string]any
	_ = json.Unmarshal(store.rows[0].After, &after)
	if after["container"] != ec.Name || after["target"] != "app" || after["image"] != "example.test/dbg:2" {
		t.Fatalf("after %v", after)
	}
}

func TestPodDebugEndsItsShellWhenItsTimeIsUp(t *testing.T) {
	api := &debugAPI{pod: debugPod(nil)}
	_, _, srv := debugHandler(t, api, func(c *config.Config) { c.PodDebugTimeoutSec = 1 })
	fake := &fakeExecutor{endOnEOT: true}
	orig := newShellExecutor
	newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) { return fake, nil }
	t.Cleanup(func() { waitDebugHandlers(); newShellExecutor = orig })
	c := dialDebug(t, srv, "target=app")
	statusFrames(t, c, shellStarting)
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		if _, _, err := c.ReadMessage(); err != nil {
			var closed *websocket.CloseError
			if !errors.As(err, &closed) || closed.Text != podDebugTimeoutCloses {
				t.Fatalf("end: %v", err)
			}
			return
		}
	}
}

func TestPodDebugOnAsksItsOwnKeyAndChangesNothingWithoutIt(t *testing.T) {
	api := &debugAPI{pod: debugPod(nil)}
	h, _, _ := debugHandler(t, api, nil)
	for _, key := range []string{"resource.pod.exec", "resource.pod.edit", "resource.pod.read"} {
		rec := httptest.NewRecorder()
		h.PodDebugWS(rec, withLogFileContext(httptest.NewRequest(http.MethodGet, "/x?target=app", nil), "apps", key))
		if rec.Code != http.StatusForbidden {
			t.Fatalf("holding %s: %d, want 403", key, rec.Code)
		}
	}
	if len(api.patched()) != 0 {
		t.Fatal("the pod was patched")
	}
}

// The row that says what is about to be done is in the store before the pod is asked, so a server that dies after the
// patch still has it, and a store that cannot take it changes nothing.
func TestPodDebugWritesItsRowBeforeThePodIsChanged(t *testing.T) {
	var rowsAtPatch atomic.Int64
	var storeRef atomic.Pointer[lockedAudit]
	api := &debugAPI{pod: debugPod(nil), onPatch: func() {
		if st := storeRef.Load(); st != nil {
			st.mu.Lock()
			rowsAtPatch.Store(int64(len(st.rows)))
			st.mu.Unlock()
		}
	}}
	_, store, srv := debugHandler(t, api, nil)
	storeRef.Store(store)
	fake := &fakeExecutor{endOnEOT: true}
	orig := newShellExecutor
	newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) { return fake, nil }
	t.Cleanup(func() { waitDebugHandlers(); newShellExecutor = orig })
	c := dialDebug(t, srv, "target=app")
	statusFrames(t, c, shellStarting)
	if rowsAtPatch.Load() != 1 {
		t.Fatalf("%d rows when the pod was patched, want the attempt's 1", rowsAtPatch.Load())
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	var stages []string
	for _, row := range store.rows {
		var after map[string]any
		_ = json.Unmarshal(row.After, &after)
		stages = append(stages, after["stage"].(string))
	}
	if strings.Join(stages, ",") != "add,open" {
		t.Fatalf("stages %v", stages)
	}
}

type refusingAudit struct{}

func (refusingAudit) Write(context.Context, audit.Record) (int64, error) {
	return 0, errors.New("store down")
}

func TestPodDebugChangesNothingWhenItsRowCannotBeWritten(t *testing.T) {
	api := &debugAPI{pod: debugPod(nil)}
	h, _, srv := debugHandler(t, api, nil)
	h.auditStore = refusingAudit{}
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"?target=app", nil)
	if err == nil {
		_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		_, _, _ = conn.ReadMessage()
		conn.Close()
	}
	time.Sleep(100 * time.Millisecond)
	if n := len(api.patched()); n != 0 {
		t.Fatalf("the pod was patched %d times with no row written", n)
	}
}

// A window that leaves while the image is still being pulled leaves its shell to be ended once it is up.
func TestPodDebugEndsAShellItsWindowLeftBeforeItOpened(t *testing.T) {
	api := &debugAPI{pod: debugPod(nil), runAfterGets: 5}
	_, _, srv := debugHandler(t, api, nil)
	fake := &fakeExecutor{endOnEOT: true}
	orig, origPause := newShellExecutor, shellHangupPause
	newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) { return fake, nil }
	shellHangupPause = 10 * time.Millisecond
	t.Cleanup(func() { waitDebugHandlers(); newShellExecutor, shellHangupPause = orig, origPause })
	withHangupGrace(t, 50*time.Millisecond)
	c := dialDebug(t, srv, "target=app")
	statusFrames(t, c, shellWaiting)
	c.Close()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) && !bytes.Contains(fake.gotStdin(), []byte{0x04}) {
		time.Sleep(10 * time.Millisecond)
	}
	if got := fake.gotStdin(); !bytes.HasPrefix(got, []byte{0x03, 0x04}) {
		t.Fatalf("the late shell was sent %q, want the hang-up keys", got)
	}
}

func TestPodDebugAsksForTheAttachRightBeforeAddingAnything(t *testing.T) {
	api := &debugAPI{pod: debugPod(nil), noAttach: true}
	_, store, srv := debugHandler(t, api, nil)
	s := statusFrames(t, dialDebug(t, srv, "target=app"), shellFailed)
	if !strings.Contains(s.Message, "pods/attach") || !strings.Contains(s.Message, "nothing was added") {
		t.Fatalf("message %q", s.Message)
	}
	if len(api.patched()) != 0 {
		t.Fatal("a container was added to a pod its person could not attach to")
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	if len(store.rows) != 1 || store.rows[0].Result != "failure" {
		t.Fatalf("rows %+v: the refusal is one failed row, with no attempt before it", store.rows)
	}
}

// A shell that ends by itself closes the window with its own reason; a time limit with its own too.
func TestPodDebugSaysWhyItsWindowClosed(t *testing.T) {
	for _, c := range []struct {
		name string
		fake *fakeExecutor
		sec  int
		want string
	}{
		{"the shell exited", &fakeExecutor{endAfterPrompt: true}, 60, shellEndReason},
		{"the time limit", &fakeExecutor{endOnEOT: true}, 1, podDebugTimeoutCloses},
	} {
		t.Run(c.name, func(t *testing.T) {
			api := &debugAPI{pod: debugPod(nil)}
			_, _, srv := debugHandler(t, api, func(cfg *config.Config) { cfg.PodDebugTimeoutSec = c.sec })
			orig := newShellExecutor
			newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) { return c.fake, nil }
			t.Cleanup(func() { waitDebugHandlers(); newShellExecutor = orig })
			conn := dialDebug(t, srv, "target=app")
			statusFrames(t, conn, shellStarting)
			_ = conn.WriteMessage(websocket.TextMessage, []byte("exit\r"))
			_ = conn.SetReadDeadline(time.Now().Add(6 * time.Second))
			for {
				if _, _, err := conn.ReadMessage(); err != nil {
					var closed *websocket.CloseError
					if !errors.As(err, &closed) || closed.Text != c.want {
						t.Fatalf("closed with %v, want reason %q", err, c.want)
					}
					return
				}
			}
		})
	}
}

// The start limit is the window's, and the shell it leaves behind is ended after it as well.
func TestPodDebugEndsAShellThatCameUpAfterTheStartLimit(t *testing.T) {
	origSec, origPause := podDebugStartSec, shellHangupPause
	podDebugStartSec = 1
	shellHangupPause = 10 * time.Millisecond
	t.Cleanup(func() { waitDebugHandlers(); podDebugStartSec, shellHangupPause = origSec, origPause })
	withHangupGrace(t, 50*time.Millisecond)
	api := &debugAPI{pod: debugPod(nil), runAfterGets: math.MaxInt} // waiting until the window has been told
	_, _, srv := debugHandler(t, api, nil)
	fake := &fakeExecutor{endOnEOT: true}
	orig := newShellExecutor
	newShellExecutor = func(*rest.Config, *url.URL) (remotecommand.Executor, error) { return fake, nil }
	t.Cleanup(func() { waitDebugHandlers(); newShellExecutor = orig })
	statusFrames(t, dialDebug(t, srv, "target=app"), shellTimeout)
	api.mu.Lock()
	api.runAfterGets = 0 // the container comes up only now, however fast or slow the pod reads were
	api.mu.Unlock()
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) && !bytes.Contains(fake.gotStdin(), []byte{0x04}) {
		time.Sleep(20 * time.Millisecond)
	}
	if got := fake.gotStdin(); !bytes.HasPrefix(got, []byte{0x03, 0x04}) {
		t.Fatalf("the late shell was sent %q", got)
	}
}

func TestPodDebugWithNoImageListedRefusesWithoutTouchingThePod(t *testing.T) {
	api := &debugAPI{pod: debugPod(nil)}
	_, store, srv := debugHandler(t, api, func(c *config.Config) { c.PodDebugImages = nil })
	c := dialDebug(t, srv, "target=app")
	s := statusFrames(t, c, shellImageRejected)
	if !strings.Contains(s.Message, "POD_DEBUG_IMAGES is empty") {
		t.Fatalf("message %q", s.Message)
	}
	if len(api.patched()) != 0 {
		t.Fatal("the pod was patched")
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	if len(store.rows) != 1 || store.rows[0].Result != "failure" {
		t.Fatalf("rows %+v", store.rows)
	}
}
