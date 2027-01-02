// HTTP layer. main.go 에서 추출 (Phase 3.6.e).
//
// 3개 endpoint 의 handler — health (liveness), tools/list (registry 의 name +
// description 만 노출), tools/call (registry 에서 lookup → handler 실행 →
// errBadRequest 분기). registry 는 main 이 만들어 closure 로 주입.

package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/limits"
	"github.com/junginho0901/kubeast/services/pkg/redact"
)

type ToolCallRequest struct {
	Name      string                 `json:"name"`
	Arguments map[string]interface{} `json:"arguments"`
	// Masks is the personal-data number table of the chat answer or investigation this call is part of
	// (services/pkg/redact.Numbers): its values keep their numbers here, and the table comes back in the response.
	Masks *redact.Numbers `json:"masks,omitempty"`
}

type ToolCallResponse struct {
	Content string `json:"content,omitempty"`
	Error   string `json:"error,omitempty"`
	// Redacted says what was masked in Content before it leaves for the model
	// (services/pkg/redact); ai-service copies it into the audit row.
	Redacted *redact.Stats `json:"redacted,omitempty"`
	// Masks is the request's number table with what this answer numbered, only when the request sent one. It holds
	// keys and numbers, no value; ai-service keeps it for the next call and writes it nowhere.
	Masks redact.NumberTable `json:"masks,omitempty"`
	// Values is placeholder → value for what this answer numbered and Held the placeholders its text already held,
	// only when the request's masks ask reveal: the chat stream shows them to the person who asked, whose identity the
	// call ran as (redact.Numbers.Values, Held). Never for a request without it: investigations and MCP.
	Values map[string]string `json:"values,omitempty"`
	Held   []string          `json:"held,omitempty"`
	// Access is the identity the call reached the cluster as, set once the
	// tool ran (also when it failed); shown next to the call and audited.
	Access *auth.Access `json:"access,omitempty"`
	// Requests are the cluster requests the call made, each with its Audit-ID
	// (services/pkg/accesstrail), when it made any that were recorded.
	Requests *accesstrail.Trail `json:"requests,omitempty"`
}

// redactOpts is read once from the environment (REDACTION_ENABLED, REDACTION_PII,
// REDACTION_DISABLE). Secret objects are stripped regardless of these.
var redactOpts = redact.FromEnv()

type ToolInfo struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

type ToolListResponse struct {
	Tools []ToolInfo `json:"tools"`
}

func handleHealth(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("ok"))
}

func handleList(w http.ResponseWriter, r *http.Request, tools map[string]ToolDefinition) {
	list := make([]ToolInfo, 0, len(tools))
	for _, tool := range tools {
		list = append(list, ToolInfo{Name: tool.Name, Description: tool.Description})
	}
	respondJSON(w, http.StatusOK, ToolListResponse{Tools: list})
}

func handleCall(w http.ResponseWriter, r *http.Request, tools map[string]ToolDefinition) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	// The server's write deadline runs from about now; a big answer still waiting for its place by writeBy is not sent.
	writeBy := time.Now().Add(callWriteLimit - answerWriteMargin)

	var req ToolCallRequest
	if err := jsonbody.DecodeNumbers(r.Body, &req); err != nil {
		respondJSON(w, http.StatusBadRequest, ToolCallResponse{Error: jsonbody.Detail("invalid json", err)})
		return
	}
	if req.Name == "" {
		respondJSON(w, http.StatusBadRequest, ToolCallResponse{Error: "name is required"})
		return
	}

	tool, ok := tools[req.Name]
	if !ok {
		respondJSON(w, http.StatusNotFound, ToolCallResponse{Error: "unknown tool"})
		return
	}
	log.Printf("tool call: %s", req.Name)

	ctx, cancel := context.WithTimeout(r.Context(), defaultTimeout)
	defer cancel()

	// step 14: route this call to the selected cluster — resolve its kubeconfig
	// and stash it in ctx for runKubectl. "cluster" is routing metadata, not a
	// tool parameter, so drop it from the args passed to the handler.
	clusterID, _ := req.Arguments["cluster"].(string)
	delete(req.Arguments, "cluster")
	if clusterID == "" {
		respondJSON(w, http.StatusBadRequest, ToolCallResponse{Error: "cluster is required"})
		return
	}

	// The arguments are the model's: refuse anything that kubectl would read
	// as a flag instead of a name (argcheck.go) before touching the cluster.
	if err := validateCallArgs(req.Name, req.Arguments); err != nil {
		respondToolError(w, http.StatusBadRequest, err.Error(), nil, nil, req.Masks)
		return
	}

	// The caller must hold ai.tool.<name> in the routed cluster, and what a screen
	// asks for this call; ai-service's tool filtering is not trusted on its own.
	payload, status, err := authorizeToolCall(toolAuth, r.Header, req.Name, clusterID, req.Arguments)
	if err != nil {
		respondToolError(w, status, err.Error(), nil, nil, req.Masks)
		return
	}
	if err := namespaceGate(payload, clusterID, req.Name, req.Arguments); err != nil {
		respondToolError(w, http.StatusForbidden, err.Error(), nil, nil, req.Masks)
		return
	}
	if err := writeArgsGate(req.Name, req.Arguments); err != nil {
		respondToolError(w, http.StatusBadRequest, err.Error(), nil, nil, req.Masks)
		return
	}
	if err := maskedWriteGate(req.Name, req.Arguments); err != nil {
		respondToolError(w, http.StatusBadRequest, err.Error(), nil, nil, req.Masks)
		return
	}
	if status, err := approvalGate(r.Header, req.Name, clusterID, payload, req.Arguments); err != nil {
		respondToolError(w, status, err.Error(), nil, nil, req.Masks)
		return
	}

	kcPath, protected, releaseKubeconfig, err := resolveClusterAccess(ctx, clusterID, r.Header)
	if err != nil {
		respondToolError(w, http.StatusBadGateway, "cluster kubeconfig: "+err.Error(), nil, nil, req.Masks)
		return
	}
	defer releaseKubeconfig()
	if err := protectedToolGate(payload, clusterID, protected, req.Name, req.Arguments); err != nil {
		respondToolError(w, http.StatusForbidden, err.Error(), nil, nil, req.Masks)
		return
	}
	// kubectl runs as the validated user in the routed cluster.
	ctx = withKubeconfigPath(ctx, kcPath)
	ctx = withProtectedNamespaces(ctx, protected)
	ctx = withClusterID(ctx, clusterID)
	ctx = auth.WithPayload(ctx, payload)
	access := payload.Access(clusterID, impersonationEnabled)
	rec := &accesstrail.Recorder{}
	ctx = accesstrail.NewContext(ctx, rec)
	ctx, masked := withReadMasks(ctx)
	// one number table for the whole answer, also where the request sends none (the response gives back the request's)
	masks := req.Masks
	if masks == nil {
		masks = &redact.Numbers{}
	}
	ctx = withNumbers(ctx, masks)

	output, err := tool.Handler(ctx, req.Arguments, r.Header)
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, errBadRequest) {
			status = http.StatusBadRequest
		} else if errors.Is(err, errConflict) {
			status = http.StatusConflict
		} else if errors.Is(err, errForbidden) {
			status = http.StatusForbidden
		} else if errors.Is(err, errBusy) {
			status = http.StatusServiceUnavailable
		}
		message := err.Error()
		release, placed := bigAnswerPlace(r.Context(), writeBy, len(message))
		if !placed {
			said := "so it was not sent; ask again"
			if changesCluster(req.Name, req.Arguments) {
				said = "so the call failed and its message was not sent; check with a read before running it again"
			}
			var cut cutFailure
			if errors.As(err, &cut) {
				said += "; kubectl ended with " + cut.status
			}
			answerWithoutPlace(w, r.Context(), len(message), said, &access, trailOf(rec))
			return
		}
		defer release()
		text, stats := maskToolOutput(message, masks)
		var cut cutFailure
		if errors.As(err, &cut) {
			text += "\nkubectl ended with " + cut.status
		}
		respondJSON(w, status, ToolCallResponse{Error: text, Redacted: addReadMasks(stats, masked), Masks: req.Masks.Copy(), Values: req.Masks.Values(), Held: req.Masks.Held(), Access: &access, Requests: trailOf(rec)})
		return
	}

	// Everything a tool returns is bound for the model: mask credentials
	// (and Secret data) here, once, for every tool.
	release, placed := bigAnswerPlace(r.Context(), writeBy, len(output))
	if !placed {
		if changesCluster(req.Name, req.Arguments) && r.Context().Err() == nil {
			// the change was made: a short answer that is not a failure, so it is not made again
			respondJSON(w, http.StatusOK, ToolCallResponse{Content: fmt.Sprintf(changeNotSent, len(output)), Redacted: addReadMasks(nil, masked), Masks: req.Masks.Copy(), Values: req.Masks.Values(), Held: req.Masks.Held(), Access: &access, Requests: trailOf(rec)})
			return
		}
		answerWithoutPlace(w, r.Context(), len(output), "so it was not sent; ask again", &access, trailOf(rec))
		return
	}
	defer release()
	content, stats := maskToolOutput(output, masks)
	respondJSON(w, http.StatusOK, ToolCallResponse{Content: content, Redacted: addReadMasks(stats, masked), Masks: req.Masks.Copy(), Values: req.Masks.Values(), Held: req.Masks.Held(), Access: &access, Requests: trailOf(rec)})
}

// bigAnswerBytes: an answer past this is masked and written holding one of bigAnswerSlots; the output cap is 1 MiB.
const bigAnswerBytes = 256 << 10

// bigAnswerSlots: masking and writing a 1 MiB kubectl list allocates 7 MiB (BenchmarkMaskingAndWritingABigAnswer), so three take 21 MiB of the heap kubectl's places leave.
var bigAnswerSlots = limits.NewSlots("big tool answer", 3)

// answerWriteMargin is what masking and writing an answer of the output cap is given before the server's write limit.
const answerWriteMargin = 2 * time.Second

// bigAnswerPlace waits for a place for an answer of size bytes, past its call's time while the caller waits, until
// writeBy. placed is false when no place came, or the caller has gone: such an answer is never masked or written.
func bigAnswerPlace(req context.Context, writeBy time.Time, size int) (release func(), placed bool) {
	if size <= bigAnswerBytes {
		return func() {}, true
	}
	wait, cancel := context.WithDeadline(req, writeBy)
	defer cancel()
	release, err := bigAnswerSlots.Take(wait)
	if err != nil {
		return nil, false
	}
	if req.Err() != nil {
		release()
		return nil, false
	}
	return release, true
}

// answerWithoutPlace answers a big answer that found no place: nothing to a caller that has gone, else a short error
// that says why, which ai-service gives the model as the tool's failure; said is what it says to do about it.
func answerWithoutPlace(w http.ResponseWriter, req context.Context, size int, said string, access *auth.Access, requests *accesstrail.Trail) {
	if req.Err() != nil {
		return
	}
	respondToolError(w, http.StatusServiceUnavailable, fmt.Sprintf("tool-server is busy: this answer (%d bytes) waited for one of the %d places for big answers until it could no longer be sent in time, %s", size, bigAnswerSlots.Cap(), said), access, requests, nil)
}

// changeNotSent answers a call that changed the cluster and whose answer found no place.
const changeNotSent = "The call ran and ended without an error. Its output (%d bytes) was not sent: tool-server was busy. Do not run it again for its output; check with a read."

// changesCluster reports whether a call of tool with args changes the cluster.
func changesCluster(tool string, args map[string]interface{}) bool {
	if tool == "k8s_rollout" && rolloutReads(argString(args, "action", "")) {
		return false
	}
	return requiresApproval(tool)
}

func trailOf(rec *accesstrail.Recorder) *accesstrail.Trail {
	t := rec.Snapshot()
	if t.Total == 0 {
		return nil
	}
	return &t
}

// respondToolError answers a failed call. Its text is the tool's output too (a failed command's stdout, a refused patch)
// and bound for the same places, so it is masked the same way.
// masks is the request's number table, nil when it sent none.
func respondToolError(w http.ResponseWriter, status int, message string, access *auth.Access, requests *accesstrail.Trail, masks *redact.Numbers) {
	text, stats := maskToolOutput(message, masks)
	respondJSON(w, status, ToolCallResponse{Error: text, Redacted: stats, Masks: masks.Copy(), Values: masks.Values(), Held: masks.Held(), Access: access, Requests: requests})
}

// redactToolOutput masks one tool's output: a JSON answer string by string, so what a string holds is seen as itself.
func redactToolOutput(output string) (string, *redact.Stats) {
	return maskToolOutput(output, nil)
}

// maskToolOutput is redactToolOutput numbering personal data with the request's table (nil: numbers of this answer).
func maskToolOutput(output string, masks *redact.Numbers) (string, *redact.Stats) {
	content, stats, isJSON := redact.JSONNumbered(output, redactOpts, masks)
	if !isJSON {
		content, stats = redact.TextNumbered(output, redactOpts, masks)
	} else {
		content = readablePlaceholders(content)
	}
	if stats.Count == 0 {
		return content, nil
	}
	return content, &stats
}
