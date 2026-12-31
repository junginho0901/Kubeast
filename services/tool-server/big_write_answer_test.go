package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// takeBigAnswerPlaces holds every place for big answers until the test ends.
func takeBigAnswerPlaces(t *testing.T) (free func()) {
	t.Helper()
	var releases []func()
	for i := 0; i < bigAnswerSlots.Cap(); i++ {
		release, err := bigAnswerSlots.Take(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		releases = append(releases, release)
	}
	free = func() {
		for _, release := range releases {
			release()
		}
		releases = nil
	}
	t.Cleanup(free)
	return free
}

func answerOf(t *testing.T, rec *httptest.ResponseRecorder) ToolCallResponse {
	t.Helper()
	var resp ToolCallResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("%s: %v", rec.Body, err)
	}
	return resp
}

// ran is how many kubectl runs began with word.
func ran(calls []maskedWriteCall, word string) int {
	n := 0
	for _, c := range calls {
		if slices.Contains(c.args, word) {
			n++
		}
	}
	return n
}

// bigPrintingRig is maskedWriteRig with kubectl printing past a small output cap, or failing with that text.
func bigPrintingRig(t *testing.T, fail error) *[]maskedWriteCall {
	t.Helper()
	calls := maskedWriteRig(t)
	saved := outputMaxBytes
	outputMaxBytes = 64
	t.Cleanup(func() { outputMaxBytes = saved })
	record := kubectlExec
	kubectlExec = func(ctx context.Context, args []string, stdin *string) ([]byte, error) {
		_, _ = record(ctx, args, stdin)
		return []byte(strings.Repeat("word ", 40)), fail
	}
	shortCalls(t, 100*time.Millisecond)
	return calls
}

var execArgs = map[string]interface{}{"pod_name": "web-0", "namespace": "shop", "command": []interface{}{"cat", "dump"}}

var configMap = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: a\n  namespace: shop\n"

// A change that ran and finds no place for its output is answered as run, not as a failure to ask again.
func TestAChangeWithNoPlaceForItsOutputIsAnsweredAsRun(t *testing.T) {
	for _, c := range []struct {
		tool, verb string
		args       map[string]interface{}
	}{
		{"k8s_execute_command", "exec", execArgs},
		{"k8s_create_resource", "create", map[string]interface{}{"manifest": configMap}},
		{"k8s_apply_manifest", "apply", map[string]interface{}{"manifest": configMap}},
		{"k8s_scale", "scale", map[string]interface{}{"resource_type": "deployment", "resource_name": "web", "namespace": "shop", "replicas": 2}},
		{"k8s_delete_resource", "delete", map[string]interface{}{"resource_type": "deployment", "resource_name": "web", "namespace": "shop"}},
		{"k8s_patch_resource", "patch", map[string]interface{}{"resource_type": "deployment", "resource_name": "web", "namespace": "shop", "patch": map[string]interface{}{"spec": map[string]interface{}{"replicas": 2}}}},
		{"k8s_annotate_resource", "annotate", map[string]interface{}{"resource_type": "deployment", "resource_name": "web", "namespace": "shop", "annotations": map[string]interface{}{"a": "b"}}},
		{"k8s_remove_annotation", "annotate", map[string]interface{}{"resource_type": "deployment", "resource_name": "web", "namespace": "shop", "keys": []interface{}{"a"}}},
		{"k8s_label_resource", "label", map[string]interface{}{"resource_type": "deployment", "resource_name": "web", "namespace": "shop", "labels": map[string]interface{}{"a": "b"}}},
		{"k8s_remove_label", "label", map[string]interface{}{"resource_type": "deployment", "resource_name": "web", "namespace": "shop", "keys": []interface{}{"a"}}},
		{"k8s_rollout", "restart", map[string]interface{}{"action": "restart", "resource_type": "deployment", "resource_name": "web", "namespace": "shop"}},
	} {
		t.Run(c.tool, func(t *testing.T) {
			calls := bigPrintingRig(t, nil)
			takeBigAnswerPlaces(t)
			rec := callMaskedWrite(t, c.tool, c.args)
			resp := answerOf(t, rec)
			if rec.Code != http.StatusOK || resp.Error != "" {
				t.Fatalf("status %d, error %q", rec.Code, resp.Error)
			}
			for _, words := range []string{"ran and ended without an error", "200 bytes", "Do not run it again"} {
				if !strings.Contains(resp.Content, words) {
					t.Errorf("the answer does not say %q: %s", words, resp.Content)
				}
			}
			if n := ran(*calls, c.verb); n != 1 {
				t.Errorf("%s ran %d times, want 1", c.verb, n)
			}
		})
	}
}

// A change that failed stays failed, and a read that finds no place stays a busy error, the read before a change too:
// the change is then not run.
func TestWithNoPlaceAFailureAndAReadStayErrors(t *testing.T) {
	t.Run("a failed change", func(t *testing.T) {
		bigPrintingRig(t, context.DeadlineExceeded)
		takeBigAnswerPlaces(t)
		rec := callMaskedWrite(t, "k8s_execute_command", execArgs)
		if resp := answerOf(t, rec); rec.Code == http.StatusOK || resp.Error == "" || resp.Content != "" || strings.Contains(resp.Error, "ran and ended") {
			t.Errorf("status %d: %+v", rec.Code, resp)
		}
	})
	t.Run("a read of a rollout", func(t *testing.T) {
		bigPrintingRig(t, nil)
		takeBigAnswerPlaces(t)
		rec := callMaskedWrite(t, "k8s_rollout", map[string]interface{}{"action": "history", "resource_type": "deployment", "resource_name": "web", "namespace": "shop"})
		if resp := answerOf(t, rec); rec.Code != http.StatusServiceUnavailable || !strings.Contains(resp.Error, "ask again") {
			t.Errorf("status %d: %+v", rec.Code, resp)
		}
	})
	t.Run("the read before a change", func(t *testing.T) {
		calls := bigPrintingRig(t, nil)
		takeBigAnswerPlaces(t)
		auth0 := toolAuth.(fakeValidator)
		auth0.payload.Perms = auth.PermissionMatrix{"prod": {"ai.tool.*", "resource.*.read", "resource.*.edit"}}
		toolAuth = auth0
		rec := callMaskedWrite(t, "k8s_apply_manifest", map[string]interface{}{"manifest": configMap})
		if resp := answerOf(t, rec); rec.Code == http.StatusOK || !strings.Contains(resp.Error, "could not tell whether") {
			t.Errorf("status %d: %+v", rec.Code, resp)
		}
		if len(*calls) == 0 || ran(*calls, "apply") != 0 {
			t.Errorf("kubectl ran: %+v", *calls)
		}
	})
}

// A failed run whose text is cut says how kubectl ended, after whatever of the text the masking takes; one under the
// cap says it as before.
func TestAFailedRunPastTheCapSaysHowItEnded(t *testing.T) {
	for _, c := range []struct {
		name, printed string
		says          bool
	}{
		{"past the cap", strings.Repeat("word ", 40) + "command terminated with exit code 3", true},
		{"a quoted value open at the cut", `{"password": "` + strings.Repeat("v", 200), true},
		{"a secret open at the cut", "apiVersion: v1\nkind: Secret\ndata:\n  token: " + strings.Repeat("v", 200), true},
		{"under the cap", "no such container", false},
	} {
		t.Run(c.name, func(t *testing.T) {
			calls := bigPrintingRig(t, nil)
			record := kubectlExec
			kubectlExec = func(ctx context.Context, args []string, stdin *string) ([]byte, error) {
				_, _ = record(ctx, args, stdin)
				return []byte(c.printed), errors.New("exit status 3")
			}
			rec := callMaskedWrite(t, "k8s_execute_command", execArgs)
			resp := answerOf(t, rec)
			if rec.Code != http.StatusInternalServerError || strings.HasSuffix(resp.Error, "\nkubectl ended with exit status 3") != c.says {
				t.Errorf("status %d: %s", rec.Code, resp.Error)
			}
			if n := ran(*calls, "exec"); n != 1 {
				t.Errorf("exec ran %d times, want 1", n)
			}
		})
	}
}

// The last place, taken for masking and writing an answer: a change is answered as run, a failed one and a read as
// errors that do not and do say to ask again.
func TestAChangeWithNoPlaceToSendItsAnswerIsNotAFailure(t *testing.T) {
	answerCalls(t, "")
	writeApproval := writeApprovalRequired
	writeApprovalRequired = false
	t.Cleanup(func() { writeApprovalRequired = writeApproval })
	toolAuth = fakeValidator{payload: auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"prod": {"ai.tool.*", "resource.*.read", "resource.*.edit", "resource.pod.exec"}}}}
	shortCalls(t, 100*time.Millisecond)
	prev := callWriteLimit
	callWriteLimit = answerWriteMargin + 500*time.Millisecond
	t.Cleanup(func() { callWriteLimit = prev })
	takeBigAnswerPlaces(t)
	long := strings.Repeat("x", bigAnswerBytes+1)
	for _, c := range []struct {
		tool, action string
		fail         error
		status       int
		says, not    string
	}{
		{"k8s_execute_command", "", nil, http.StatusOK, "ran and ended without an error", "ask again"},
		{"k8s_execute_command", "", errors.New(long), http.StatusServiceUnavailable, "check with a read before running it again", "ask again"},
		{"k8s_execute_command", "", cutFailure{error: errors.New(long), status: "exit status 3"}, http.StatusServiceUnavailable, "kubectl ended with exit status 3", "ask again"},
		{"k8s_rollout", "status", nil, http.StatusServiceUnavailable, "ask again", "ran and ended"},
		{"k8s_rollout", "restart", nil, http.StatusOK, "ran and ended without an error", "ask again"},
	} {
		tools := map[string]ToolDefinition{c.tool: {Name: c.tool, Handler: func(context.Context, map[string]interface{}, http.Header) (string, error) {
			if c.fail != nil {
				return "", c.fail
			}
			return long, nil
		}}}
		args := map[string]interface{}{"cluster": "prod", "namespace": "shop", "pod_name": "web-0", "command": []string{"date"}}
		if c.tool == "k8s_rollout" {
			args = map[string]interface{}{"cluster": "prod", "namespace": "shop", "action": c.action, "resource_type": "deployment", "resource_name": "web"}
		}
		body, err := json.Marshal(ToolCallRequest{Name: c.tool, Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "/tools/call", strings.NewReader(string(body)))
		req.Header.Set("Authorization", "Bearer t")
		rec := httptest.NewRecorder()
		handleCall(rec, req, tools)
		resp := answerOf(t, rec)
		text := resp.Content + resp.Error
		if rec.Code != c.status || !strings.Contains(text, c.says) || strings.Contains(text, c.not) || len(text) > 1000 {
			t.Errorf("%s %s (failed %v): status %d, %.300s", c.tool, c.action, c.fail != nil, rec.Code, text)
		}
	}
}

// Answers past the cap waiting for a place hold the part they are cut from, not all kubectl printed.
func TestAnswersWaitingForAPlaceHoldOnlyWhatTheyAreCutFrom(t *testing.T) {
	kubectlAsNoOne(t)
	orig := kubectlExec
	const printed = 20 << 20
	var runs atomic.Int32
	kubectlExec = func(context.Context, []string, *string) ([]byte, error) {
		out := make([]byte, printed)
		for i := range out {
			out[i] = 'a'
		}
		runs.Add(1)
		return out, nil
	}
	t.Cleanup(func() { kubectlExec = orig })
	free := takeBigAnswerPlaces(t)
	heap := func() int64 {
		var m runtime.MemStats
		runtime.GC()
		runtime.ReadMemStats(&m)
		return int64(m.HeapAlloc)
	}
	before := heap()
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = runKubectl(ctx, bearer(), "get", "pods")
		}()
	}
	// measured once every run has ended: one still under way holds all it printed, however long a loaded machine takes
	for end := time.Now().Add(time.Minute); (runs.Load() < 10 || kubectlSlots.InUse() > 0) && time.Now().Before(end); {
		time.Sleep(10 * time.Millisecond)
	}
	if runs.Load() < 10 || kubectlSlots.InUse() > 0 {
		t.Fatalf("%d of 10 runs, %d still under way", runs.Load(), kubectlSlots.InUse())
	}
	// and once each is cut: a run that has ended may still be cutting its answer
	held := heap() - before
	for end := time.Now().Add(10 * time.Second); held > 60<<20 && time.Now().Before(end); held = heap() - before {
		time.Sleep(100 * time.Millisecond)
	}
	cancel()
	wg.Wait()
	free()
	t.Logf("10 answers of %d bytes waiting: %d MiB held", printed, held>>20)
	if held > 60<<20 {
		t.Errorf("%d MiB held by 10 answers waiting, want under 60", held>>20)
	}
}
