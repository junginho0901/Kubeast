package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// heldCalls serves cluster prod's kubeconfig as version(n) for the n-th fetch and returns a tool call through
// handleCall whose tool is run, given the call's kubeconfig path.
func heldCalls(t *testing.T, version func(n int64) string) func(run func(path string) error) int {
	t.Helper()
	resetKubeconfigCache()
	t.Setenv("TMPDIR", t.TempDir())
	var fetches atomic.Int64
	_, restore := mockK8sService(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = fmt.Fprintf(w, `{"kubeconfig":%q,"in_cluster":false}`, version(fetches.Add(1)))
	})
	t.Cleanup(restore)
	prev := toolAuth
	toolAuth = fakeValidator{payload: auth.TokenPayload{UserID: "u1", Email: "reader@example.com",
		Perms: auth.PermissionMatrix{"prod": {"ai.tool.*", "resource.objects.read"}}, Roles: map[string]string{"prod": "Read"}}}
	t.Cleanup(func() { toolAuth = prev })
	return func(run func(path string) error) int {
		tools := map[string]ToolDefinition{"k8s_get_resources": {
			Name: "k8s_get_resources",
			Handler: func(ctx context.Context, _ map[string]interface{}, _ http.Header) (string, error) {
				return "ok", run(kubeconfigForCtx(ctx))
			},
		}}
		req := httptest.NewRequest(http.MethodPost, "/call", strings.NewReader(
			`{"name":"k8s_get_resources","arguments":{"cluster":"prod","resource_type":"pods","namespace":"shop"}}`))
		req.Header.Set("Authorization", "Bearer t")
		rec := httptest.NewRecorder()
		handleCall(rec, req, tools)
		return rec.Code
	}
}

func holds(path, want string) error {
	got, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if string(got) != want {
		return fmt.Errorf("kubeconfig reads %q, want %q", got, want)
	}
	return nil
}

func gone(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("the old kubeconfig is still there: %v", err)
	}
}

// Two calls under way, a notice before and after the second starts: each keeps the file it started with to its end.
func TestKubeconfigHeldByACallOutlivesTheNotice(t *testing.T) {
	call := heldCalls(t, func(n int64) string { return fmt.Sprintf("kc-%d", n) })
	var first, second string
	started, finish, done := make(chan struct{}), make(chan struct{}), make(chan int)
	go func() {
		done <- call(func(path string) error {
			first = path
			close(started)
			<-finish
			return holds(path, "kc-1")
		})
	}()
	<-started
	invalidateClusterKubeconfig("prod")
	if err := holds(first, "kc-1"); err != nil {
		t.Errorf("after the notice: %v", err)
	}
	if code := call(func(path string) error {
		second = path
		if err := holds(path, "kc-2"); err != nil {
			return err
		}
		invalidateClusterKubeconfig("prod")
		return holds(path, "kc-2")
	}); code != http.StatusOK {
		t.Errorf("second call: status %d", code)
	}
	gone(t, second)
	close(finish)
	if code := <-done; code != http.StatusOK {
		t.Errorf("first call: status %d", code)
	}
	gone(t, first)
	if code := call(func(path string) error { return holds(path, "kc-3") }); code != http.StatusOK {
		t.Errorf("a call after the notices: status %d", code)
	}
}

func TestKubeconfigHeldByAFailingCallIsRemovedAtItsEnd(t *testing.T) {
	call := heldCalls(t, func(int64) string { return "kc" })
	var held string
	if code := call(func(path string) error {
		held = path
		invalidateClusterKubeconfig("prod")
		if err := holds(path, "kc"); err != nil {
			t.Errorf("during the call: %v", err)
		}
		return errors.New("the tool failed")
	}); code != http.StatusInternalServerError {
		t.Errorf("status %d", code)
	}
	gone(t, held)
}

// A second call within the TTL takes the file from the cache, and holds it as the first did.
func TestKubeconfigHeldFromTheCacheOutlivesTheNotice(t *testing.T) {
	call := heldCalls(t, func(n int64) string { return fmt.Sprintf("kc-%d", n) })
	if code := call(func(path string) error { return holds(path, "kc-1") }); code != http.StatusOK {
		t.Fatalf("first call: status %d", code)
	}
	var held string
	if code := call(func(path string) error {
		held = path
		invalidateClusterKubeconfig("prod")
		return holds(path, "kc-1")
	}); code != http.StatusOK {
		t.Errorf("cached call: status %d", code)
	}
	gone(t, held)
}

// Two calls on one file, as two people asking one cluster do: the first to end leaves it to the other.
func TestKubeconfigHeldByTwoCallsGoesWithTheLast(t *testing.T) {
	call := heldCalls(t, func(n int64) string { return fmt.Sprintf("kc-%d", n) })
	started, finish, done := make(chan string, 1), make(chan struct{}), make(chan int)
	go func() {
		done <- call(func(path string) error {
			started <- path
			<-finish
			return holds(path, "kc-1")
		})
	}()
	shared := <-started
	if code := call(func(path string) error {
		if path != shared {
			t.Errorf("a file of its own: %s", path)
		}
		invalidateClusterKubeconfig("prod")
		return nil
	}); code != http.StatusOK {
		t.Errorf("the call that ends first: status %d", code)
	}
	close(finish)
	if code := <-done; code != http.StatusOK {
		t.Errorf("the other call: status %d", code)
	}
	gone(t, shared)
}

// A notice that arrives while the kubeconfig is being fetched: what was fetched is the old one, so it is fetched again.
func TestKubeconfigHeldFetchUnderANoticeIsReadAgain(t *testing.T) {
	call := heldCalls(t, func(n int64) string {
		if n == 1 {
			invalidateClusterKubeconfig("prod")
			return "old"
		}
		return "new"
	})
	for range 2 {
		if code := call(func(path string) error { return holds(path, "new") }); code != http.StatusOK {
			t.Errorf("status %d", code)
		}
	}
}

// At the exit, a call cut off by it releases nothing: its file is removed all the same.
func TestKubeconfigHeldFileIsRemovedAtTheExit(t *testing.T) {
	call := heldCalls(t, func(int64) string { return "kc" })
	call(func(path string) error {
		invalidateClusterKubeconfig("prod")
		removeHeldKubeconfigs()
		gone(t, path)
		return nil
	})
}

// A jq program's child starts while calls hold their files: it must not do the start's removal.
func TestKubeconfigHeldFileOutlivesAJQChildStarting(t *testing.T) {
	dir := t.TempDir()
	held := filepath.Join(dir, "tool-server-kubeconfig-prod")
	if err := os.WriteFile(held, []byte("kc"), 0o600); err != nil {
		t.Fatal(err)
	}
	startServer(t, "", "TMPDIR="+dir, "KUBEAST_TEST_JQ_CHILD=1")
	if err := holds(held, "kc"); err != nil {
		t.Error(err)
	}
}

// A restarted container finds what the process before it wrote, under any generation's name: the start removes it.
func TestKubeconfigHeldFilesLeftBehindAreRemovedAtTheStart(t *testing.T) {
	dir := t.TempDir()
	left := []string{"tool-server-kubeconfig-prod", "tool-server-kubeconfig-prod.1", "tool-server-kubeconfig-prod.tmp-7"}
	others := []string{"kubectl-run-7.yaml", "my-tool-server-kubeconfig-prod"}
	for _, name := range append(append([]string{}, left...), others...) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("kc"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	const listening = "tool-server listening"
	if lines, refused := startServer(t, listening, "TMPDIR="+dir); refused || !strings.Contains(strings.Join(lines, "\n"), listening) {
		t.Fatalf("the server did not start:\n%s", strings.Join(lines, "\n"))
	}
	for _, name := range left {
		gone(t, filepath.Join(dir, name))
	}
	for _, name := range others {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}
