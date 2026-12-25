package auth

import (
	"context"
	"errors"
	"net/http"
	"path"
	"strings"
	"sync/atomic"
)

// The alert engine (alerting.mode c) is not a person and holds no token: its process builds this identity itself, and
// templates/impersonation-alert-engine.yaml binds it to what the engine reads.
const (
	SystemAlertEngine = "alert-engine"
	UserAlertEngine   = "kubeast:alert-engine"
	GroupAlertEngine  = "kubeast:alert-engine"
)

// ErrAlertEngineRequest is the cluster transport's answer to a request the alert engine may not send: it sends only an
// instant query or a health read of a store through the API server's service proxy, and a list of events.
var ErrAlertEngineRequest = errors.New("the alert engine does not send this request")

var alertEngineProcess atomic.Bool

// SetAlertEngineProcess marks this process as the alert engine (main, SERVER_ROLE=alert-engine). Its cluster transport
// then sends the engine's identity and Kubeast's own reads only; in every other process the engine's identity is
// refused.
func SetAlertEngineProcess(on bool) { alertEngineProcess.Store(on) }

// AlertEngineProcess says whether this process is the alert engine.
func AlertEngineProcess() bool { return alertEngineProcess.Load() }

// WithAlertEngine makes ctx's requests to clusterID the alert engine's. resource.pod.read is what a read of an
// external metrics store asks for.
func WithAlertEngine(ctx context.Context, clusterID string) context.Context {
	return WithPayload(ctx, TokenPayload{UserID: UserAlertEngine, System: SystemAlertEngine,
		Perms: PermissionMatrix{clusterID: {"resource.pod.read"}}})
}

// alertEngineMaySend reports whether req, under the server URL's path serverPath, is one of the engine's two reads.
func alertEngineMaySend(req *http.Request, serverPath string) bool {
	if req.Method != http.MethodGet || req.Header.Get("Upgrade") != "" || req.Header.Get("Connection") != "" || req.URL.RawPath != "" {
		return false
	}
	p, ok := strings.CutPrefix(req.URL.Path, serverPath)
	if !ok || !strings.HasPrefix(p, "/") || p != path.Clean(p) {
		return false
	}
	s := strings.Split(p[1:], "/")
	if len(s) < 3 || s[0] != "api" || s[1] != "v1" {
		return false
	}
	events := len(s) == 3 && s[2] == "events" || len(s) == 5 && s[2] == "namespaces" && s[4] == "events"
	if events {
		return !req.URL.Query().Has("watch")
	}
	// the store's API may sit under a path of its own: /prometheus, /select/0/prometheus
	return len(s) > 7 && s[2] == "namespaces" && s[4] == "services" && s[6] == "proxy" &&
		(strings.HasSuffix(p, "/api/v1/query") || strings.HasSuffix(p, "/-/healthy"))
}
