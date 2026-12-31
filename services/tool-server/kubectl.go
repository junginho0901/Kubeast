// kubectl shell 호출. main.go 에서 추출 (Phase 3.6.d).
//
// kubectl 바이너리를 exec — 요청 컨텍스트의 kubeconfig 경로와, JWT 에서 검증한
// 사용자를 Kubernetes impersonation(--as / --as-group) 으로 끼워 넣는다. 모든
// read/write handler 가 이 두 함수만 거쳐 kubectl 을 호출한다.

package main

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"

	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// outputMaxBytes caps what one kubectl call hands back to the model: the tool
// result goes into the prompt and the chat history, so an unbounded `logs` or
// `get -o json` would blow the context (and memory) before anything else
// (second review M30). TOOL_OUTPUT_MAX_BYTES overrides the 1 MiB default.
var outputMaxBytes = envInt("TOOL_OUTPUT_MAX_BYTES", 1<<20)

const (
	truncatedMarker     = "\n… [output truncated by tool-server: %d bytes limit]\n"
	truncatedMarkerLead = "\n… [output truncated by tool-server:"
)

func envInt(name string, def int) int {
	if v := strings.TrimSpace(os.Getenv(name)); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return n
		}
	}
	return def
}

// capOutput truncates output to outputMaxBytes with a visible marker.
func capOutput(output []byte) string {
	if len(output) <= outputMaxBytes {
		return string(output)
	}
	return beforeOpenList(string(output[:outputMaxBytes])) + fmt.Sprintf(truncatedMarker, outputMaxBytes)
}

// pemEnd is the whole last line of a PEM block.
var pemEnd = regexp.MustCompile(`-----END [A-Z0-9 ]*-----`)

// capAnswer is capOutput for an answer: what follows the last space or quote, an unended private key or an unfinished
// command list at the cut is left out, and a quoted value the cut left open is masked. All are looked for in the last 16 KiB.
func capAnswer(output []byte) string {
	if len(output) <= outputMaxBytes {
		return string(output)
	}
	kept, _ := atBreak(maskFirst(closedPart(string(output[:outputMaxBytes]))))
	return maskOpenQuote(beforeOpenList(kept)) + fmt.Sprintf(truncatedMarker, outputMaxBytes)
}

// answerHead is what capAnswer reads of output, copied out of one past the cap so the rest is not held while a call waits.
func answerHead(output []byte) []byte {
	if len(output) <= outputMaxBytes {
		return output
	}
	return append([]byte(nil), output[:outputMaxBytes+1]...)
}

// placedAnswer is capAnswer of output, masking one past the cap holding a place for big answers. The place is given
// back before the answer's last mask takes one, so no call holds two. size is what kubectl printed, output its answerHead.
func placedAnswer(ctx context.Context, output []byte, size int) (string, error) {
	if len(output) <= outputMaxBytes {
		return string(output), nil
	}
	release, err := bigAnswerSlots.Take(ctx)
	if err != nil {
		return "", fmt.Errorf("%w: this answer (%d bytes) waited for one of the %d places for big answers until the call ended, so it was not read; ask again", errBusy, size, bigAnswerSlots.Cap())
	}
	defer release()
	return capAnswer(output), nil
}

// endBuffer keeps the last max bytes written to it, holding at most about twice that.
type endBuffer struct {
	max int
	buf []byte
}

func newEndBuffer(max int) *endBuffer { return &endBuffer{max: max} }

func (b *endBuffer) Write(p []byte) (int, error) {
	b.buf = append(b.buf, p...)
	if len(b.buf) > 2*b.max {
		b.buf = append(b.buf[:0], b.buf[len(b.buf)-b.max:]...)
	}
	return len(p), nil
}

func (b *endBuffer) bytes() []byte {
	if len(b.buf) > b.max {
		return b.buf[len(b.buf)-b.max:]
	}
	return b.buf
}

type keepEndKey struct{}

// keepingEnd asks kubectlExec to hold only the last keep bytes of what kubectl prints.
func keepingEnd(ctx context.Context, keep int) context.Context {
	return context.WithValue(ctx, keepEndKey{}, keep)
}

// kubectlExec runs the kubectl binary; tests replace it to script outputs.
var kubectlExec = func(ctx context.Context, args []string, stdin *string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "kubectl", args...)
	if stdin != nil {
		cmd.Stdin = strings.NewReader(*stdin)
	}
	if keep, ok := ctx.Value(keepEndKey{}).(int); ok {
		end := newEndBuffer(keep)
		cmd.Stdout, cmd.Stderr = end, end
		err := cmd.Run()
		return end.bytes(), err
	}
	return cmd.CombinedOutput()
}

// kubectlOneRunBytes is what one kubectl run takes before it reads anything (measured: 40 MiB for a list of one item).
const kubectlOneRunBytes = 40 << 20

// defaultKubectlRuns: tool-server's own 14 MiB idle, about 110 MiB of heap for what it parses and masks, and three runs
// of 40 MiB stay under the chart's 256 Mi. The full lists listSize lets through take more, about 120 MiB at 5 000 items.
const defaultKubectlRuns = 3

// kubectlSlots bounds the kubectl processes of this container (TOOL_SERVER_KUBECTL_CONCURRENCY); the others wait their
// turn inside their call's time.
var kubectlSlots = limits.NewSlots("kubectl", envInt("TOOL_SERVER_KUBECTL_CONCURRENCY", defaultKubectlRuns))

func kubectlReservedBytes(runs int) int64 { return int64(runs) * kubectlOneRunBytes }

// kubectlRun runs kubectl once its turn has come.
func kubectlRun(ctx context.Context, argv []string, stdin *string) ([]byte, error) {
	release, err := kubectlSlots.Take(ctx)
	if err != nil {
		return nil, fmt.Errorf("%d kubectl runs were under way until this call's time ran out: %w", kubectlSlots.Cap(), err)
	}
	defer release()
	return kubectlExec(ctx, argv, stdin)
}

// runKubectlKeepingEnd is runKubectl for a log, whose newest lines are at its end: cut says the front left past outputMaxBytes.
func runKubectlKeepingEnd(ctx context.Context, args ...string) (string, bool, error) {
	argv, done, err := kubectlCommand(ctx, args)
	if err != nil {
		return "", false, err
	}
	defer done()
	output, err := kubectlRun(keepingEnd(ctx, outputMaxBytes+1), argv, nil)
	if err != nil {
		errText := strings.TrimSpace(capOutput(output))
		if errText == "" {
			errText = err.Error()
		}
		return "", false, kubectlFailed(errText)
	}
	if len(output) <= outputMaxBytes {
		return string(output), false, nil
	}
	return endOfText(string(output), outputMaxBytes), true, nil
}

func runKubectl(ctx context.Context, headers http.Header, args ...string) (string, error) {
	output, err := kubectlPrinted(ctx, nil, args)
	if err != nil {
		return "", err
	}
	size := len(output)
	output = answerHead(output)
	return placedAnswer(ctx, output, size)
}

func runKubectlWithInput(ctx context.Context, headers http.Header, input string, args ...string) (string, error) {
	output, err := kubectlPrinted(ctx, &input, args)
	if err != nil {
		return "", err
	}
	size := len(output)
	output = answerHead(output)
	return placedAnswer(ctx, output, size)
}

// writeNotKept answers a run that changed the cluster and whose output found no place: it is not a failure.
const writeNotKept = "kubectl ran and ended without an error. Its output (%d bytes) was not kept: tool-server was busy. Do not run it again for its output; check with a read."

// runKubectlWrite is runKubectl for the run that makes a change, never for a read made before it.
func runKubectlWrite(ctx context.Context, headers http.Header, args ...string) (string, error) {
	output, err := kubectlPrinted(ctx, nil, args)
	if err != nil {
		return "", err
	}
	size := len(output)
	output = answerHead(output)
	return writtenAnswer(ctx, output, size), nil
}

// runKubectlWriteWithInput is runKubectlWrite of a manifest.
func runKubectlWriteWithInput(ctx context.Context, headers http.Header, input string, args ...string) (string, error) {
	output, err := kubectlPrinted(ctx, &input, args)
	if err != nil {
		return "", err
	}
	size := len(output)
	output = answerHead(output)
	return writtenAnswer(ctx, output, size), nil
}

// writtenAnswer is placedAnswer of a change that was made.
func writtenAnswer(ctx context.Context, output []byte, size int) string {
	answer, err := placedAnswer(ctx, output, size)
	if err != nil {
		return fmt.Sprintf(writeNotKept, size)
	}
	return answer
}

// cutFailure is a failed run whose text was cut: how kubectl ended was said at the end that was cut off, so it is
// added to the text once that is masked.
type cutFailure struct {
	error
	status string
}

// kubectlPrinted is what one kubectl run printed; a run that failed is its error, beside what it had printed.
func kubectlPrinted(ctx context.Context, input *string, args []string) ([]byte, error) {
	argv, done, err := kubectlCommand(ctx, args)
	if err != nil {
		return nil, err
	}
	defer done()
	output, err := kubectlRun(ctx, argv, input)
	if err != nil {
		errText := strings.TrimSpace(capOutput(output))
		if errText == "" {
			errText = err.Error()
		}
		if len(output) > outputMaxBytes {
			return output, cutFailure{error: kubectlFailed(errText), status: err.Error()}
		}
		return output, kubectlFailed(errText)
	}
	return output, nil
}

// errNoPerson refuses a kubectl run whose context names no person while impersonationEnabled, proxy or direct, with a
// log line of its words whichever call (chat, MCP, alert investigation) made the run.
var errNoPerson = fmt.Errorf("kubectl not run: %w", auth.ErrNoPerson)

// kubectlCommand is the argv of one kubectl run and what to clean up after it.
// Through the loopback proxy (kubeproxy.go) kubectl names only the proxy; the
// proxy adds the cluster credential, the impersonated user and an Audit-ID per
// request and lists the request for the call. Without it, kubectlArgs.
func kubectlCommand(ctx context.Context, args []string) ([]string, func(), error) {
	if _, ok := auth.FromContext(ctx); impersonationEnabled && !ok {
		slog.Warn("kubectl not run", "reason", auth.ErrNoPerson.Error(), "cluster", clusterIDFromCtx(ctx))
		return nil, nil, errNoPerson
	}
	if kubectlProxy == nil {
		if kubectlProxyRefusal != nil {
			return nil, nil, kubectlProxyRefusal
		}
		// with the proxy off no request can be held to a limited grant's namespaces
		if scope := scopedNamespaces(ctx); kubectlProxyOff && len(scope) > 0 {
			return nil, nil, fmt.Errorf("%w: %s; tool-server's kubectl proxy is turned off (TOOL_SERVER_KUBECTL_PROXY=false)", errForbidden, boundRefusalText(scope))
		}
		if kubectlProxyOff && computedOutput(ctx) {
			return nil, nil, errMaskedNeedsProxy
		}
		if err := directKubectlRefusal(ctx, args); err != nil {
			return nil, nil, err
		}
		return kubectlArgs(ctx, args), func() {}, nil
	}
	var imp rest.ImpersonationConfig
	if impersonationEnabled {
		if p, ok := auth.FromContext(ctx); ok {
			imp.UserName, imp.Groups = p.Impersonation(clusterIDFromCtx(ctx))
		}
	}
	rec := accesstrail.FromContext(ctx)
	if rec == nil {
		rec = &accesstrail.Recorder{}
	}
	var opts []func(*proxyRun)
	if computedOutput(ctx) {
		opts = append(opts, func(run *proxyRun) {
			run.mask = func(body []byte) ([]byte, bool) {
				masked, ok := maskRead(ctx, string(body))
				return []byte(masked), ok
			}
		})
	}
	path, done, err := kubectlProxy.prepare(clusterIDFromCtx(ctx), kubeconfigForCtx(ctx), imp, rec, requestChecks(boundRequestCheck(ctx), protectedRequestCheck(ctx)), opts...)
	if err != nil {
		return nil, nil, fmt.Errorf("kubectl proxy: %w", err)
	}
	return append([]string{"--kubeconfig", path}, args...), done, nil
}

// kubectlArgs prefixes the tool's arguments with the per-request kubeconfig and
// the impersonated identity. The credential in the kubeconfig (or the pod's
// ServiceAccount for in-cluster targets) only needs the "impersonate" verb;
// the cluster authorizes and audits the user named in the JWT.
func kubectlArgs(ctx context.Context, args []string) []string {
	finalArgs := make([]string, 0, len(args)+8)
	if kc := kubeconfigForCtx(ctx); kc != "" {
		finalArgs = append(finalArgs, "--kubeconfig", kc)
	}
	if impersonationEnabled {
		if p, ok := auth.FromContext(ctx); ok {
			finalArgs = append(finalArgs, auth.KubectlImpersonationArgs(p, clusterIDFromCtx(ctx))...)
		}
	}
	return append(finalArgs, args...)
}

func extractBearerToken(headers http.Header) string {
	auth := headers.Get("Authorization")
	if auth == "" {
		return ""
	}
	parts := strings.SplitN(auth, " ", 2)
	if len(parts) != 2 {
		return ""
	}
	if strings.ToLower(parts[0]) != "bearer" {
		return ""
	}
	return strings.TrimSpace(parts[1])
}

func resolveKubeconfigPath() string {
	if strings.EqualFold(os.Getenv("TOOL_SERVER_USE_INCLUSTER"), "true") {
		return ""
	}
	if v := os.Getenv("TOOL_SERVER_KUBECONFIG_PATH"); v != "" {
		return v
	}
	if v := os.Getenv("KUBECONFIG_PATH"); v != "" {
		return v
	}
	if v := os.Getenv("KUBECONFIG"); v != "" {
		return v
	}
	return ""
}
