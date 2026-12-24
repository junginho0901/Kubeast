package handler

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/registercode"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The one-time codes of the command-line cluster registration. A signed-in person makes a code in the Register cluster
// window (CreateRegisterCode); the command-line tool, which has no session, sends it in X-Kubeast-Register-Code to read
// the install text, to hand over the kubeconfig of the cluster and to read how the registration went; and the same window
// registers the cluster with POST /api/v1/clusters {register_code} as that person, through the registration every
// kubeconfig takes. Nothing is stored of the code but its hash; the kubeconfig the tool sends is kept in the secret store
// the registered kubeconfig is kept in, under the code's name, until the registration used it or the code expired.

const (
	// maxActiveRegisterCodes is how many codes one person may have waiting, so a loop cannot fill the table.
	maxActiveRegisterCodes = 20
	reservedNameMessage    = "display_name gives a cluster id that is the name of a fixed path (register-code, register-codes, validate, target-rbac); use another name"
	// maxCredentialBytes is the kubeconfig a tool may hand over, as the body's own cap (1 MiB) leaves room for.
	maxCredentialBytes = 768 << 10
	// maxStoredFailure and maxReadProxyYAML bound what a row keeps of an answer.
	maxStoredFailure = 500
	maxReadProxyYAML = 256 << 10
	storeServicesFor = 25 * time.Second
	// readProxyGrace is how long past the code's end the Read-proxy text can still be read with it.
	readProxyGrace = 10 * time.Minute
)

// SetRegisterCodes gives the handler the table of the codes; without it, or with the switch off, the code routes answer
// 404 and a registration naming a code is refused as a field this API does not read.
func (h *ClustersHandler) SetRegisterCodes(store registercode.Store) {
	h.codes = store
	h.codeLimiter = &registercode.Limiter{Max: registercode.DefaultMax}
}

func (h *ClustersHandler) codesOn() bool {
	return h.cfg.ClusterRegisterCodes.Enabled && h.codes != nil && h.secrets != nil
}

// RegisterCodesReady says whether the Register cluster window may offer the CLI tab: the switch is on and the two RBAC
// files the tool reads are mounted (they are only with auth.impersonation.enabled, and the tool needs them).
func (h *ClustersHandler) RegisterCodesReady() bool {
	if !h.codesOn() {
		return false
	}
	_, okRBAC := h.readTargetFile("rbac.yaml")
	_, okCred := h.readTargetFile("credential.yaml")
	return okRBAC && okCred
}

func (h *ClustersHandler) clock() time.Time {
	if h.now != nil {
		return h.now()
	}
	return time.Now()
}

func notFound(w http.ResponseWriter) { response.Error(w, http.StatusNotFound, "Not found") }

// codeView is what the window and the tool read of a code: never the code, its hash or the kubeconfig.
func codeView(row registercode.Row, now time.Time) map[string]any {
	state := row.State
	// a registration under way goes on past the code's end, and is shown as under way
	if state != registercode.StateRegistered && state != registercode.StateRegistering && row.Expired(now) {
		state = "expired"
	}
	// a failed code that has taken its last kubeconfig can do nothing more: it reads as ended
	if state == registercode.StateFailed && row.Receives >= registercode.MaxReceives {
		state = "expired"
	}
	// a code that is spent (registered or expired) says its state and nothing of what it was for: a code that stays in a
	// shell history can be read for a day
	if state == registercode.StateRegistered || state == "expired" {
		return map[string]any{"id": row.ID, "state": state, "expires_at": row.ExpiresAt.UTC().Format(time.RFC3339)}
	}
	return map[string]any{
		"id": row.ID, "display_name": row.DisplayName, "state": state, "expires_at": row.ExpiresAt.UTC().Format(time.RFC3339),
		"server_host": row.ServerHost, "cluster_id": row.ClusterID, "failure": row.Failure,
	}
}

// codeAudit writes the row of a code's action as actor and reports whether it was stored.
func (h *ClustersHandler) codeAudit(r *http.Request, action, actorID, actorEmail, codeID string, after any, opErr error) error {
	rec := audit.FromHTTPRequest(r)
	rec.Service = audit.ServiceAdmin
	rec.Action = action
	rec.ActorUserID = actorID
	rec.ActorEmail = actorEmail
	rec.TargetType = "cluster_register_code"
	rec.TargetID = codeID
	if after != nil {
		rec.After = audit.MustJSON(after)
	}
	if opErr != nil {
		rec.Result = audit.ResultFailure
		rec.Error = opErr.Error()
	}
	_, err := h.auditStore.Write(r.Context(), rec)
	if err != nil {
		slog.Error("cluster register code audit write failed", "action", action, "err", err)
	}
	return err
}

// CreateRegisterCode handles POST /api/v1/clusters/register-codes: a code for the name the person gives, shown once.
func (h *ClustersHandler) CreateRegisterCode(w http.ResponseWriter, r *http.Request) {
	if !h.codesOn() {
		notFound(w)
		return
	}
	payload, ok := requirePerm(h.auditStore, w, r, auth.PermClustersCreate)
	if !ok {
		return
	}
	var req model.CreateRegisterCodeRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	if strings.TrimSpace(req.DisplayName) == "" {
		response.Error(w, http.StatusBadRequest, "display_name required")
		return
	}
	if msg := nameTooLong("display_name", req.DisplayName, nameMax); msg != "" {
		response.Error(w, http.StatusBadRequest, msg)
		return
	}
	if cluster.Slugify(req.DisplayName) == "" {
		response.Error(w, http.StatusBadRequest, "display_name must contain alphanumeric characters")
		return
	}
	// a code for a name the registration would refuse is not made
	if cluster.ReservedID(cluster.Slugify(req.DisplayName)) {
		response.Error(w, http.StatusBadRequest, reservedNameMessage)
		return
	}
	now := h.clock()
	waiting, err := h.codes.CountActive(r.Context(), payload.UserID, now)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if waiting >= maxActiveRegisterCodes {
		response.Error(w, http.StatusTooManyRequests, "Too many codes are waiting; use one or let one expire")
		return
	}
	code, hash, err := registercode.New()
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	row := registercode.Row{
		ID: uuid.NewString(), DisplayName: req.DisplayName, CreatedByID: payload.UserID, CreatedBy: payload.Email,
		CreatedAt: now, ExpiresAt: now.Add(time.Duration(h.cfg.ClusterRegisterCodes.TTLMinutes) * time.Minute),
	}
	if err := h.codes.Create(r.Context(), row, hash); err != nil {
		response.InternalError(w, r, err)
		return
	}
	expires := row.ExpiresAt.UTC().Format(time.RFC3339)
	if err := h.codeAudit(r, "admin.cluster.code.create", payload.UserID, payload.Email, row.ID,
		map[string]string{"display_name": row.DisplayName, "expires_at": expires}, nil); err != nil {
		// a code whose making left no row is not given: the action is undone, not left running unrecorded
		if derr := h.codes.Delete(context.WithoutCancel(r.Context()), row.ID); derr != nil {
			slog.Error("cluster register code: delete after a failed audit row", "id", row.ID, "err", derr)
		}
		response.Error(w, http.StatusServiceUnavailable, audit.ErrUnavailable.Error())
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	response.JSON(w, http.StatusCreated, map[string]any{
		"id": row.ID, "code": code, "display_name": row.DisplayName, "expires_at": expires,
		"ttl_minutes": h.cfg.ClusterRegisterCodes.TTLMinutes,
	})
}

// GetRegisterCode handles GET /api/v1/clusters/register-codes/{id}: how a code stands, to the person who made it.
func (h *ClustersHandler) GetRegisterCode(w http.ResponseWriter, r *http.Request) {
	if !h.codesOn() {
		notFound(w)
		return
	}
	payload, ok := requirePerm(h.auditStore, w, r, auth.PermClustersCreate)
	if !ok {
		return
	}
	row, err := h.codes.ByID(r.Context(), chi.URLParam(r, "id"))
	if errors.Is(err, registercode.ErrNotFound) || (err == nil && row.CreatedByID != payload.UserID) {
		notFound(w)
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, codeView(row, h.clock()))
}

// sourceOf is the address a request came from: audit.RealIP has put the gateway's X-Real-IP in RemoteAddr.
func sourceOf(r *http.Request) string {
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}

// codeGate is what a request that knows a code, and no session, passes first: the switch and the limit of its source.
func (h *ClustersHandler) codeGate(w http.ResponseWriter, r *http.Request) bool {
	if !h.codesOn() {
		notFound(w)
		return false
	}
	// Behind a gateway that trusts no proxy (gateway.trustedProxies empty) every request comes from the ingress's address,
	// so one source is all of them: only a request whose code can be one counts, and it takes a code's shape to count.
	if registercode.WellFormed(r.Header.Get(registercode.Header)) && !h.codeLimiter.Allow(sourceOf(r), h.clock()) {
		w.Header().Set("Retry-After", "60")
		response.Error(w, http.StatusTooManyRequests, "Too many requests")
		return false
	}
	return true
}

// codeFromRequest finds the code the request carries; one nobody made is 404 and asks the database nothing when it
// cannot be a code.
func (h *ClustersHandler) codeFromRequest(w http.ResponseWriter, r *http.Request) (registercode.Row, bool) {
	code := r.Header.Get(registercode.Header)
	if !registercode.WellFormed(code) {
		response.Error(w, http.StatusNotFound, "Unknown code")
		return registercode.Row{}, false
	}
	row, err := h.codes.ByHash(r.Context(), registercode.Hash(code))
	if errors.Is(err, registercode.ErrNotFound) {
		response.Error(w, http.StatusNotFound, "Unknown code")
		return registercode.Row{}, false
	}
	if err != nil {
		response.InternalError(w, r, err)
		return registercode.Row{}, false
	}
	return row, true
}

// usable says a code can still take what a tool brings, and answers 410 when it cannot: expired, or used.
func (h *ClustersHandler) usable(w http.ResponseWriter, row registercode.Row) bool {
	switch {
	case row.State == registercode.StateRegistered || row.State == registercode.StateRegistering:
		response.Error(w, http.StatusGone, "This code has been used")
	case row.Expired(h.clock()):
		response.Error(w, http.StatusGone, "This code has expired")
	default:
		return true
	}
	return false
}

// readTargetFile reads one of the files the chart mounts for registering a cluster (the same as TargetRBAC reads).
func (h *ClustersHandler) readTargetFile(name string) (string, bool) {
	if h.cfg.TargetRBACDir == "" {
		return "", false
	}
	b, err := os.ReadFile(filepath.Join(h.cfg.TargetRBACDir, name))
	return string(b), err == nil
}

// RegisterCodeTargetRBAC handles GET /api/v1/clusters/register-code/target-rbac?part=rbac|credential: the install text
// of /api/v1/clusters/target-rbac as plain text, for the tool to apply. It holds no secret value (the credential's
// Secret is filled by the target cluster), so it writes no audit row.
func (h *ClustersHandler) RegisterCodeTargetRBAC(w http.ResponseWriter, r *http.Request) {
	if !h.codeGate(w, r) {
		return
	}
	row, ok := h.codeFromRequest(w, r)
	if !ok || !h.usable(w, row) {
		return
	}
	var file string
	switch r.URL.Query().Get("part") {
	case "rbac":
		file = "rbac.yaml"
	case "credential":
		file = "credential.yaml"
	default:
		response.Error(w, http.StatusBadRequest, "part must be rbac or credential")
		return
	}
	text, ok := h.readTargetFile(file)
	if !ok {
		response.Error(w, http.StatusServiceUnavailable, targetRBACUnavailable)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(text))
}

// RegisterCodeStatus handles GET /api/v1/clusters/register-code/status: how the registration with the code stands, which
// the tool reads until the window has registered the cluster.
func (h *ClustersHandler) RegisterCodeStatus(w http.ResponseWriter, r *http.Request) {
	if !h.codeGate(w, r) {
		return
	}
	row, ok := h.codeFromRequest(w, r)
	if !ok {
		return
	}
	// ?part=read_proxy_yaml is that text alone, as plain text for `kubectl apply -f`, so a tool with no JSON reader gets it
	if r.URL.Query().Get("part") == "read_proxy_yaml" {
		if row.State != registercode.StateRegistered {
			response.Error(w, http.StatusConflict, "The cluster is not registered yet")
			return
		}
		// the tool reads it right after the registration; a code that has been over for a while gives it to no one
		if h.clock().After(row.ExpiresAt.Add(readProxyGrace)) {
			response.Error(w, http.StatusGone, "This code has expired")
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(row.ReadProxyYAML))
		return
	}
	response.JSON(w, http.StatusOK, codeView(row, h.clock()))
}

// kubeconfigServerHost is the host (and port) of the server the kubeconfig's current context names, else of its only
// cluster; "" when it names none. A user name or password in the address is not part of it.
func kubeconfigServerHost(kubeconfig string) string {
	cfg, err := clientcmd.Load([]byte(kubeconfig))
	if err != nil {
		return ""
	}
	name := ""
	if c := cfg.Contexts[cfg.CurrentContext]; c != nil {
		name = c.Cluster
	}
	c := cfg.Clusters[name]
	if c == nil && len(cfg.Clusters) == 1 {
		for _, only := range cfg.Clusters {
			c = only
		}
	}
	if c == nil {
		return ""
	}
	u, err := url.Parse(c.Server)
	if err != nil || u.Host == "" {
		if u2, err2 := url.Parse("https://" + c.Server); err2 == nil {
			return clipHost(u2.Host)
		}
		return ""
	}
	return clipHost(u.Host)
}

// clipHost keeps the host a row and a window show to a length no address has.
func clipHost(host string) string {
	const longest = 255
	if len(host) > longest {
		return host[:longest]
	}
	return host
}

// PutRegisterCodeCredential handles PUT /api/v1/clusters/register-code/credential: the kubeconfig of the cluster, which
// the tool made from the service account token it had the cluster create. It is checked as a pasted kubeconfig is, kept
// in the secret store and never written to the audit row. The window then registers the cluster with it.
func (h *ClustersHandler) PutRegisterCodeCredential(w http.ResponseWriter, r *http.Request) {
	if !h.codeGate(w, r) {
		return
	}
	// the body is read before the code is looked up, so a field this route does not read is refused as on every route
	var req model.RegisterCodeCredentialRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	row, ok := h.codeFromRequest(w, r)
	if !ok {
		return
	}
	refuse := func(status int, message string) {
		_ = h.codeAudit(r, "admin.cluster.code.use", row.CreatedByID, row.CreatedBy, row.ID,
			map[string]string{"result": "refused"}, errors.New(message))
		response.Error(w, status, message)
	}
	switch {
	case row.State == registercode.StateRegistered || row.State == registercode.StateRegistering:
		refuse(http.StatusGone, "This code has been used")
		return
	case row.Expired(h.clock()):
		refuse(http.StatusGone, "This code has expired")
		return
	case row.State == registercode.StateReceived:
		refuse(http.StatusConflict, "This code has its cluster's credential already")
		return
	case row.Receives >= registercode.MaxReceives:
		refuse(http.StatusGone, "This code has taken its kubeconfig too many times")
		return
	}
	raw, err := base64.StdEncoding.DecodeString(req.KubeconfigBase64)
	if err != nil || len(raw) == 0 {
		refuse(http.StatusBadRequest, "kubeconfig_base64 must be the kubeconfig in base64")
		return
	}
	if len(raw) > maxCredentialBytes {
		refuse(http.StatusRequestEntityTooLarge, "The kubeconfig is too large")
		return
	}
	kubeconfig := string(raw)
	// Only the shape the script makes: a code that leaked must not let someone hand over a kubeconfig that runs a plugin
	// with Kubeast's cloud identity or sends it anywhere else than a token (EKS and the like take the pasted kubeconfig).
	if verr := validateGeneratedKubeconfig(kubeconfig); verr != nil {
		refuse(http.StatusBadRequest, verr.Error())
		return
	}
	if verr := validateKubeconfigStatic(kubeconfig, h.cfg.KubeconfigExecCommands); verr != nil {
		refuse(http.StatusBadRequest, verr.Error())
		return
	}
	host := kubeconfigServerHost(kubeconfig)
	// The order is: the secret, the state, the row. The state names the secret, so the sweep of an expired code deletes
	// the secret it names and none is left that no row names; and a window that sees received finds the secret.
	name := registercode.AttemptSecretName(row.ID)
	dropSecret := func() {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 10*time.Second)
		defer cancel()
		if derr := h.secrets.DeleteSecret(ctx, name); derr != nil {
			slog.Error("cluster register code: delete a credential that was not kept", "id", row.ID, "err", derr)
		}
	}
	if err := h.secrets.WriteValue(r.Context(), name, registercode.SecretKey, kubeconfig); err != nil {
		dropSecret()
		response.InternalError(w, r, err)
		return
	}
	moved, err := h.codes.Receive(r.Context(), row.ID, name, host, h.clock())
	if err != nil {
		dropSecret()
		response.InternalError(w, r, err)
		return
	}
	if !moved {
		dropSecret()
		refuse(http.StatusConflict, "This code cannot take a credential now")
		return
	}
	if err := h.codeAudit(r, "admin.cluster.code.use", row.CreatedByID, row.CreatedBy, row.ID,
		map[string]string{"server_host": host, "result": "received"}, nil); err != nil {
		// back to waiting and the secret gone, unless a registration has claimed the code already: that one reads the
		// secret and deletes it
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 10*time.Second)
		defer cancel()
		if undone, uerr := h.codes.Unreceive(ctx, row.ID, name); uerr != nil {
			slog.Error("cluster register code: undo a receive", "id", row.ID, "err", uerr)
		} else if undone {
			dropSecret()
		}
		response.Error(w, http.StatusServiceUnavailable, audit.ErrUnavailable.Error())
		return
	}
	response.JSON(w, http.StatusOK, map[string]string{"state": registercode.StateReceived})
}

// validateGeneratedKubeconfig accepts the kubeconfig kubeast-cluster-add.sh makes and no other: one cluster (an https
// server, with its CA inline) and one user (a token), joined by one context that is the current one. It refuses a
// plugin that runs a command, an auth provider, client certificates, a user name and password, an impersonation, a
// proxy, a file reference, a name of the server to verify against and extensions: each of them is more than the script
// puts in, and a request that carries only a code has no right to more.
func validateGeneratedKubeconfig(kubeconfig string) error {
	const shape = "the kubeconfig must be the one kubeast-cluster-add.sh makes: one cluster with its server and CA, one user with a token"
	cfg, err := clientcmd.Load([]byte(kubeconfig))
	if err != nil {
		return errors.New("invalid kubeconfig")
	}
	if len(cfg.Clusters) != 1 || len(cfg.AuthInfos) != 1 || len(cfg.Contexts) != 1 {
		return errors.New(shape)
	}
	ctx := cfg.Contexts[cfg.CurrentContext]
	if ctx == nil || cfg.Clusters[ctx.Cluster] == nil || cfg.AuthInfos[ctx.AuthInfo] == nil || ctx.Namespace != "" || len(ctx.Extensions) != 0 {
		return errors.New(shape)
	}
	c, u := *cfg.Clusters[ctx.Cluster], *cfg.AuthInfos[ctx.AuthInfo]
	server, token := c.Server, u.Token
	parsed, perr := url.Parse(server)
	if perr != nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil {
		return errors.New("the kubeconfig's server must be an https address")
	}
	if token == "" {
		return errors.New(shape)
	}
	c.Server, c.CertificateAuthorityData, c.LocationOfOrigin, c.Extensions = "", nil, "", nil
	u.Token, u.LocationOfOrigin, u.Extensions, u.ImpersonateUserExtra = "", "", nil, nil
	if !reflect.DeepEqual(c, clientcmdapi.Cluster{}) || !reflect.DeepEqual(u, clientcmdapi.AuthInfo{}) {
		return errors.New(shape)
	}
	return nil
}

// codeRun is one registration with a code, from its claim to its end.
type codeRun struct {
	row       registercode.Row
	clusterID string
	yaml      string
}

// beginCodeRegistration claims the code a registration names and reads the kubeconfig the tool sent into req, so the
// registration goes on as one with a pasted kubeconfig. It answers what is wrong and reports false.
func (h *ClustersHandler) beginCodeRegistration(w http.ResponseWriter, r *http.Request, payload auth.TokenPayload, req *model.RegisterClusterRequest) (*codeRun, bool) {
	// a refused registration is a failure row too; the row names neither the code nor its hash
	refuse := func(status int, message string) (*codeRun, bool) {
		h.audit(r, "admin.cluster.register", payload, "", nil, map[string]any{"display_name": req.DisplayName, "via": "cli_code"}, errors.New(message))
		response.Error(w, status, message)
		return nil, false
	}
	if req.Mode != "external" {
		return refuse(http.StatusBadRequest, "register_code is for mode external")
	}
	code := *req.RegisterCode
	if !registercode.WellFormed(code) {
		return refuse(http.StatusNotFound, "Unknown code")
	}
	row, err := h.codes.ByHash(r.Context(), registercode.Hash(code))
	// a code another person made is no code to this one
	if errors.Is(err, registercode.ErrNotFound) || (err == nil && row.CreatedByID != payload.UserID) {
		return refuse(http.StatusNotFound, "Unknown code")
	}
	if err != nil {
		response.InternalError(w, r, err)
		return nil, false
	}
	switch {
	case row.State == registercode.StateRegistered || row.State == registercode.StateRegistering:
		return refuse(http.StatusGone, "This code has been used")
	case row.Expired(h.clock()):
		return refuse(http.StatusGone, "This code has expired")
	case req.DisplayName != row.DisplayName:
		return refuse(http.StatusBadRequest, "display_name is not the name the code was made for")
	case row.State == registercode.StateFailed:
		return refuse(http.StatusConflict, "The last registration with this code failed: "+row.Failure+". Run the command again")
	case row.State != registercode.StateReceived:
		return refuse(http.StatusConflict, "The command has not sent the cluster's credential yet")
	}
	reader, ok := h.secrets.(cluster.SecretReader)
	if !ok {
		response.Error(w, http.StatusInternalServerError, "The secret store cannot be read")
		return nil, false
	}
	claimed, err := h.codes.Claim(r.Context(), row.ID, h.clock())
	if err != nil {
		response.InternalError(w, r, err)
		return nil, false
	}
	if !claimed {
		return refuse(http.StatusConflict, "This code is being used")
	}
	kubeconfig, err := reader.ReadValue(r.Context(), row.SecretName, registercode.SecretKey)
	if err != nil {
		if uerr := h.codes.Unclaim(context.WithoutCancel(r.Context()), row.ID); uerr != nil {
			slog.Error("cluster register code: unclaim", "id", row.ID, "err", uerr)
		}
		response.InternalError(w, r, err)
		return nil, false
	}
	req.Kubeconfig = &kubeconfig
	return &codeRun{row: row}, true
}

// registerAnswerMargin is what store discovery leaves of the request's time for the audit row and the answer.
var registerAnswerMargin = 5 * time.Second

// readProxyFor asks k8s-service for the store Services the registered cluster has and the Read-proxy grant each needs,
// as the person who registered it (their token is forwarded). It is best effort: a registration that is done stays done,
// and the tool applies nothing more when this finds none.
func (h *ClustersHandler) readProxyFor(r *http.Request, run *codeRun, id cluster.ID) {
	base := strings.TrimRight(h.cfg.K8sServiceURL, "/")
	if base == "" {
		return
	}
	wait := storeServicesFor
	if end, ok := r.Context().Deadline(); ok {
		wait = min(wait, time.Until(end)-registerAnswerMargin)
	}
	ctx, cancel := context.WithTimeout(r.Context(), wait)
	defer cancel()
	if h.Stopping != nil {
		defer context.AfterFunc(h.Stopping, cancel)()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("%s/internal/clusters/%s/store-services", base, id), nil)
	if err != nil {
		return
	}
	forwardCallerCredential(r, req, h.cfg.AuthCookieName)
	internalauth.Set(req, h.cfg.InternalAPIToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		slog.Warn("cluster register code: store services call failed", "id", id, "err", err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		slog.Warn("cluster register code: store services refused", "id", id, "status", resp.StatusCode)
		return
	}
	var out struct {
		ReadProxyYAML string `json:"read_proxy_yaml"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		slog.Warn("cluster register code: store services answer unreadable", "id", id, "err", err)
		return
	}
	if len(out.ReadProxyYAML) > maxReadProxyYAML {
		slog.Warn("cluster register code: the Read proxy text is too large to keep", "id", id, "bytes", len(out.ReadProxyYAML))
		return
	}
	run.yaml = out.ReadProxyYAML
}

// capturedAnswer holds an answer until the code's state is saved, so a tool that reads the status after the window has
// the answer never reads a state that is behind it.
type capturedAnswer struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func (c *capturedAnswer) Header() http.Header {
	if c.header == nil {
		c.header = http.Header{}
	}
	return c.header
}

func (c *capturedAnswer) WriteHeader(code int) {
	if c.status == 0 {
		c.status = code
	}
}

func (c *capturedAnswer) Write(b []byte) (int, error) {
	if c.status == 0 {
		c.status = http.StatusOK
	}
	return c.body.Write(b)
}

func (c *capturedAnswer) flush(w http.ResponseWriter) {
	for k, v := range c.header {
		w.Header()[k] = v
	}
	if c.status == 0 {
		c.status = http.StatusOK
	}
	w.WriteHeader(c.status)
	_, _ = w.Write(c.body.Bytes())
}

// finishCodeRegistration saves how the registration ended, drops the kubeconfig the tool sent (the registration holds its
// own copy, or failed and the tool sends one again), then gives the answer.
func (h *ClustersHandler) finishCodeRegistration(w http.ResponseWriter, r *http.Request, run *codeRun, answer *capturedAnswer) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 15*time.Second)
	defer cancel()
	gone := true
	if err := h.secrets.DeleteSecret(ctx, run.row.SecretName); err != nil {
		gone = false
		slog.Error("cluster register code: delete the credential", "id", run.row.ID, "err", err)
	}
	if answer.status == http.StatusCreated {
		if err := h.codes.Registered(ctx, run.row.ID, run.clusterID, run.yaml, gone); err != nil {
			slog.Error("cluster register code: save the registration", "id", run.row.ID, "err", err)
		}
	} else {
		var body struct {
			Detail string `json:"detail"`
		}
		_ = json.Unmarshal(answer.body.Bytes(), &body)
		// What the tool reads with its code alone: a refusal's own words without an internal address, nothing of a
		// server's error or of another cluster. The whole text is in the audit row of the registration.
		reason := "Registration failed; see the Register cluster window"
		switch {
		case answer.status == http.StatusConflict:
			reason = "This cluster is already registered"
		case answer.status >= 400 && answer.status < 500 && body.Detail != "":
			reason = response.Public(errors.New(body.Detail))
		}
		if len(reason) > maxStoredFailure {
			// the database refuses a text cut inside a character
			reason = strings.ToValidUTF8(reason[:maxStoredFailure], "")
		}
		if err := h.codes.Failed(ctx, run.row.ID, reason, gone); err != nil {
			slog.Error("cluster register code: save the failure", "id", run.row.ID, "err", err)
		}
	}
	answer.flush(w)
}
