package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"gopkg.in/yaml.v3"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/registercode"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const clusterValidateTimeout = 10 * time.Second

// ClustersHandler serves the multi-cluster CRUD API. Registration writes a DB
// row plus a kubeconfig secret/file only — no rollout — and k8s-service reads
// the secret lazily on the first ?cluster={id} request (00-COMMON §2-4).
type ClustersHandler struct {
	registry *cluster.PostgresRegistry
	// usesSource is where the shared-store rule reads who reads which store; nil = registry (tests set it).
	usesSource storeUsesSource
	// getMeta is where an update reads the cluster as it is; nil = registry (tests set it).
	getMeta func(context.Context, cluster.ID) (*cluster.Meta, error)
	// getStore is where a store's update reads it as it is; nil = registry (tests set it).
	getStore func(context.Context, cluster.ID, cluster.Signal, string) (*cluster.Store, error)
	// clusterUID and clusterIDByUID are where a kubeconfig replacement reads the stored kube-system UIDs; nil = registry
	// (tests set them).
	clusterUID     func(context.Context, cluster.ID) (string, error)
	clusterIDByUID func(context.Context, string) (cluster.ID, error)
	// listMeta is where the list reads the clusters; nil = registry (tests set it).
	listMeta func(context.Context) ([]cluster.Meta, error)
	// alerting is where the write targets are kept; nil = registry (tests set it).
	alerting   alertingRegistry
	secrets    cluster.SecretWriter // nil when no store is configured for this mode
	auditStore audit.Store
	cfg        config.Config
	// OnRegistered runs after a cluster is registered (the dev demo accounts get
	// their grant on it, main.go); nil does nothing.
	OnRegistered func(ctx context.Context, id string)
	// Stopping ends when the server is told to stop (main.go), which ends a store search under way; nil never does.
	Stopping context.Context

	// codes, codeLimiter and now serve the one-time codes of the command-line registration (cluster_register_codes.go);
	// codes is nil, and every code route 404, until SetRegisterCodes.
	codes       registercode.Store
	codeLimiter *registercode.Limiter
	now         func() time.Time
}

func NewClustersHandler(registry *cluster.PostgresRegistry, secrets cluster.SecretWriter, auditStore audit.Store, cfg config.Config) *ClustersHandler {
	return &ClustersHandler{registry: registry, secrets: secrets, auditStore: auditStore, cfg: cfg}
}

// ListClusters handles GET /api/v1/clusters[?accessibleOnly=true].
//
//   - default (full registry view): requires admin.clusters.list.
//   - ?accessibleOnly=true: open to any authenticated user, but returns only the
//     clusters the caller holds a per-cluster grant on (the non-"*" keys of their
//     JWT permission matrix). A global admin (admin.clusters.list / "*") sees all.
//     Clusters the caller can't access are not listed at all (00-COMMON §2-3:
//     non-exposure, not a data-level denial) — this powers the picker (step 11).
func (h *ClustersHandler) ListClusters(w http.ResponseWriter, r *http.Request) {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	showAll := payload.HasPermission(auth.PermClustersList)
	accessibleOnly := r.URL.Query().Get("accessibleOnly") == "true"
	if !accessibleOnly && !showAll {
		recordDenied(h.auditStore, r, payload, auth.PermClustersList)
		response.Error(w, http.StatusForbidden, "forbidden: requires "+auth.PermClustersList)
		return
	}

	listMeta := h.listMeta
	if listMeta == nil {
		listMeta = h.registry.ListMeta
	}
	clusters, err := listMeta(r.Context())
	if err != nil {
		response.InternalError(w, r, err)
		return
	}

	// accessibleOnly lists what the caller reaches: every cluster for the global admin ("*"), the granted ones for
	// anyone else — also for a holder of admin.clusters.list, which lists clusters but reaches none of them.
	if !showAll || (accessibleOnly && !slices.Contains(payload.Perms["*"], "*")) {
		accessible := make(map[string]struct{})
		for cid := range payload.Perms {
			if cid != "*" {
				accessible[cid] = struct{}{}
			}
		}
		filtered := make([]cluster.Meta, 0, len(clusters))
		for _, m := range clusters {
			if _, ok := accessible[string(m.ID)]; ok {
				filtered = append(filtered, m)
			}
		}
		clusters = filtered
	}

	// Where a cluster's API server and stores are is for whoever registers or lists clusters (Admin → Clusters); the
	// picker's other readers get the rest of the row, as storeStatusFor leaves the store address out of a status.
	if !showAll && !payload.HasPermission(auth.PermClustersCreate) && !payload.HasPermission(auth.PermClustersUpdate) {
		for i := range clusters {
			hideStoreAddresses(&clusters[i])
		}
	}

	for i := range clusters {
		h.shownHealth(&clusters[i])
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"items": clusters})
}

// shownHealth says "unknown" for a stored "healthy" or "disconnected" when no health check runs: nothing would ever
// take it back. "unreachable", a person's failed Test, stays.
func (h *ClustersHandler) shownHealth(m *cluster.Meta) {
	if h.cfg.HealthChecksOff && (m.HealthStatus == "healthy" || m.HealthStatus == "disconnected") {
		m.HealthStatus = "unknown"
	}
}

// hideStoreAddresses leaves out of a cluster's row where its API server and its stores are: the four addresses and the
// three Services in the cluster ("namespace/service:port"), which name a place as much as an address does.
func hideStoreAddresses(m *cluster.Meta) {
	m.APIServerURL, m.PrometheusURL, m.LogSearchURL, m.TraceStoreURL = "", "", "", ""
	m.PrometheusService, m.LogSearchService, m.TraceStoreService = "", "", ""
}

// validateAPIServerURL refuses an address with a user or password in it, which would go to the screens and the audit
// rows, and text that is no address of a server: an http or https URL with a host, or host:port with no scheme, to
// which client-go's DefaultServerURL adds one for a kubeconfig's server. The error does not repeat the address.
func validateAPIServerURL(raw *string) error {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return nil
	}
	if cluster.WithoutURLUser(*raw) != *raw {
		return errors.New("api_server_url: put credentials in the kubeconfig, not in the URL")
	}
	written := strings.TrimSpace(*raw)
	if !strings.Contains(written, "://") {
		written = "https://" + written
	}
	if u, err := url.Parse(written); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return errors.New("api_server_url: not a server address (https://host:port, or host:port)")
	}
	return nil
}

// RegisterCluster handles POST /api/v1/clusters (mode: external | self).
func (h *ClustersHandler) RegisterCluster(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, auth.PermClustersCreate)
	if !ok {
		return
	}

	var req model.RegisterClusterRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	// with the switch off the field is one this route does not read, as it was before the codes
	if req.RegisterCode != nil && !h.codesOn() {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", &jsonbody.UnknownFieldError{Field: "register_code"}))
		return
	}
	if req.RegisterCode != nil && req.Kubeconfig != nil {
		response.Error(w, http.StatusBadRequest, "register_code and kubeconfig cannot be sent together")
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
	if cluster.ReservedID(cluster.Slugify(req.DisplayName)) {
		response.Error(w, http.StatusBadRequest, reservedNameMessage)
		return
	}
	if err := validateAPIServerURL(req.APIServerURL); err != nil {
		h.audit(r, "admin.cluster.register", payload, "", nil, map[string]string{"display_name": req.DisplayName}, err)
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}

	// A registration with a code claims it and reads the kubeconfig the command-line tool sent; from there it is the
	// registration of a pasted kubeconfig, and its answer is held until the code's state says how it ended.
	var via *codeRun
	if req.RegisterCode != nil {
		run, ok := h.beginCodeRegistration(w, r, payload, &req)
		if !ok {
			return
		}
		via = run
		answer, real := &capturedAnswer{}, w
		defer func() { h.finishCodeRegistration(real, r, via, answer) }()
		w = answer
	}
	// what a failure row of this registration says of the name, and that a code made it
	nameAfter := map[string]any{"display_name": req.DisplayName}
	if via != nil {
		nameAfter["via"] = "cli_code"
	}

	var (
		meta   *cluster.Meta
		err    error
		apiURL string
		uid    string
	)
	switch req.Mode {
	case "external":
		if req.Kubeconfig == nil || *req.Kubeconfig == "" {
			response.Error(w, http.StatusBadRequest, "kubeconfig required for external mode")
			return
		}
		if verr := validateKubeconfigStatic(*req.Kubeconfig, h.cfg.KubeconfigExecCommands); verr != nil {
			h.audit(r, "admin.cluster.register", payload, "", nil, nameAfter, fmt.Errorf("kubeconfig refused: %w", verr))
			response.Error(w, http.StatusBadRequest, verr.Error())
			return
		}
		probe, perr := probeKubeconfig(r, h.cfg, *req.Kubeconfig)
		if perr != nil {
			h.audit(r, "admin.cluster.register", payload, "", nil, nameAfter, fmt.Errorf("connection test failed: %w", perr))
			response.Error(w, http.StatusBadRequest, "Connection test failed: "+shownProbeError(perr))
			return
		}
		uid = probe.UID
		// Reject a kubeconfig that points at a cluster we already manage (same
		// physical cluster under a different name) — matched by the kube-system
		// namespace UID fingerprint, which an in-cluster row registered without one
		// gets first.
		if uid != "" {
			if ferr := h.registry.FillSelfUID(r.Context()); ferr != nil {
				slog.Warn("cluster: in-cluster rows without a kube-system UID stay without one", "err", ferr)
			}
			if existing, ferr := h.registry.ClusterIDByUID(r.Context(), uid); ferr == nil {
				h.audit(r, "admin.cluster.register", payload, string(existing), nil, nameAfter,
					errors.New("the same cluster is already registered"))
				response.Error(w, http.StatusConflict,
					fmt.Sprintf("This kubeconfig points to the same cluster already registered as '%s'.", existing))
				return
			}
		}
		apiURL = probe.Server
		if req.APIServerURL != nil && *req.APIServerURL != "" {
			apiURL = *req.APIServerURL
		}
		meta, err = h.registry.AddExternal(r.Context(), req.DisplayName, *req.Kubeconfig, apiURL, uid, payload.Email, h.secrets)

	case "self":
		meta, err = h.registry.AddSelf(r.Context(), req.DisplayName, payload.Email)

	default:
		response.Error(w, http.StatusBadRequest, "Invalid mode. Must be external or self")
		return
	}

	if err != nil {
		status := http.StatusInternalServerError
		var same *cluster.SameClusterError
		if errors.Is(err, cluster.ErrAlreadyExists) || errors.As(err, &same) {
			status = http.StatusConflict
		} else if req.Mode == "self" {
			// Self registration only fails on bad input (not running in-cluster).
			status = http.StatusBadRequest
		}
		failed := map[string]any{"mode": req.Mode, "display_name": req.DisplayName}
		if via != nil {
			failed["via"] = "cli_code"
		}
		h.audit(r, "admin.cluster.register", payload, cluster.Slugify(req.DisplayName), failed, nil, err)
		response.Error(w, status, response.Public(err))
		return
	}

	// Seed health: both paths already proved connectivity at registration
	// (external — the kubeconfig was validated above; self — the in-cluster SA is
	// always reachable), so record "healthy" instead of leaving the schema
	// default "unknown" until the first manual health check.
	if uerr := h.registry.UpdateHealth(r.Context(), meta.ID, "healthy"); uerr != nil {
		slog.Warn("cluster: seed health on register failed", "id", meta.ID, "err", uerr)
	} else {
		meta.HealthStatus = "healthy"
	}

	h.recordRegistration(r, payload, via, meta)
	if h.OnRegistered != nil {
		h.OnRegistered(r.Context(), string(meta.ID))
	}
	h.shownHealth(meta)
	response.JSON(w, http.StatusCreated, meta)
}

// recordRegistration writes the audit row of a registration that is done and then, for one made with a code (via), looks
// for the cluster's stores: the row does not wait for a search that may be slow or cut.
func (h *ClustersHandler) recordRegistration(r *http.Request, payload auth.TokenPayload, via *codeRun, meta *cluster.Meta) {
	registered := map[string]any{"mode": meta.Mode, "display_name": meta.DisplayName, "api_server_url": meta.APIServerURL}
	if via != nil {
		via.clusterID = string(meta.ID)
		registered["via"] = "cli_code"
	}
	h.audit(r, "admin.cluster.register", payload, string(meta.ID), nil, registered, nil)
	if via != nil {
		h.readProxyFor(r, via, meta.ID)
	}
}

// DeleteCluster handles DELETE /api/v1/clusters/{id}.
func (h *ClustersHandler) DeleteCluster(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, auth.PermClustersDelete)
	if !ok {
		return
	}
	id := cluster.ID(chi.URLParam(r, "id"))

	before, _ := h.registry.GetMeta(r.Context(), id)
	err := h.registry.Remove(r.Context(), id, h.secrets)
	if errors.Is(err, cluster.ErrNotFound) {
		response.Error(w, http.StatusNotFound, "Cluster not found")
		return
	}
	if err != nil {
		h.audit(r, "admin.cluster.delete", payload, string(id), before, nil, err)
		response.InternalError(w, r, err)
		return
	}
	h.audit(r, "admin.cluster.delete", payload, string(id), before, map[string]any{"deleted": true}, nil)
	// Drop k8s-service's cached client bundle and tool-server's cached
	// kubeconfig so a re-registration under the same id is not served from the
	// old kubeconfig. A k8s-service process the call misses drops the bundle
	// when its read of the versions no longer has the row.
	h.invalidateK8sBundle(r, id)
	h.invalidateToolServer(r, id)
	w.WriteHeader(http.StatusNoContent)
}

// askUncompared answers a kubeconfig replacement whose cluster could not be compared with the registered one: what was
// not read and the two API server addresses, for the person to judge.
func (h *ClustersHandler) askUncompared(w http.ResponseWriter, before *cluster.Meta, probe probeResult, storedUID, registeredAs string) {
	unread := []string{}
	if storedUID == "" {
		unread = append(unread, "registered")
	}
	if probe.UID == "" {
		unread = append(unread, "new")
	}
	body := map[string]any{
		"code":   "cluster_not_compared",
		"detail": "Kubeast could not compare the cluster of this kubeconfig with the registered one. Check that they are the same cluster, then send the request again with accept_uncompared_kubeconfig: true.",
		"unread": unread, "registered_server": before.APIServerURL, "new_server": probe.Server,
	}
	if registeredAs != "" {
		body["registered_as"] = registeredAs
	}
	response.JSON(w, http.StatusConflict, body)
}

// UpdateCluster handles PATCH /api/v1/clusters/{id} (display_name / api_server_url).
func (h *ClustersHandler) UpdateCluster(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, auth.PermClustersUpdate)
	if !ok {
		return
	}
	id := cluster.ID(chi.URLParam(r, "id"))

	var req model.UpdateClusterRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	if req.DisplayName != nil && strings.TrimSpace(*req.DisplayName) == "" {
		response.Error(w, http.StatusBadRequest, "display_name cannot be empty")
		return
	}
	if req.DisplayName != nil {
		if msg := nameTooLong("display_name", *req.DisplayName, nameMax); msg != "" {
			response.Error(w, http.StatusBadRequest, msg)
			return
		}
	}
	if err := validateAPIServerURL(req.APIServerURL); err != nil {
		h.audit(r, "admin.cluster.update", payload, string(id), nil, map[string]string{"api_server_url": "refused"}, err)
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	// The names are put into queries unquoted: they are checked here and again when k8s-service reads them.
	var labelNames *json.RawMessage
	if req.LabelNames != nil {
		norm, err := cluster.NormalizeLabelNamesPatch(*req.LabelNames)
		if err != nil {
			h.audit(r, "admin.cluster.update", payload, string(id), nil, map[string]string{"label_names": "refused"}, errors.New("label_names refused"))
			response.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		if norm != nil {
			n := json.RawMessage(norm)
			labelNames = &n
		}
	}

	// The mark is shown to every person who picks a cluster, so a label that says nothing is refused here.
	var displayMark *json.RawMessage
	if req.DisplayMark.Set && req.DisplayMark.Value != nil {
		norm, err := cluster.NormalizeDisplayMark(req.DisplayMark.Value)
		if err != nil {
			h.audit(r, "admin.cluster.update", payload, string(id), nil, map[string]string{"display_mark": "refused"}, errors.New("display_mark refused"))
			response.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		n := json.RawMessage(norm)
		displayMark = &n
	}

	getMeta := h.getMeta
	if getMeta == nil {
		getMeta = h.registry.GetMeta
	}
	before, _ := getMeta(r.Context(), id)
	// ahead of the kubeconfig rotation, so that nothing changes; the row change holds the columns to it again
	if before != nil {
		for _, c := range []struct {
			field string
			seen  *string
			now   string
		}{
			{"prometheus_url", req.PrometheusURLSeen, before.PrometheusURL},
			{"log_search_url", req.LogSearchURLSeen, before.LogSearchURL},
			{"trace_store_url", req.TraceStoreURLSeen, before.TraceStoreURL},
		} {
			if c.seen != nil && *c.seen != c.now {
				h.audit(r, "admin.cluster.update", payload, string(id), nil, map[string]string{c.field: "refused"}, cluster.ErrAddressChanged)
				answerAddressChanged(w, false)
				return
			}
		}
	}

	// What the request and the cluster as read decide is refused here, ahead of the kubeconfig rotation and of the question
	// whether to replace it uncompared, so that a refused save replaces nothing.
	if verr := checkTraceStoreAfter(req, before); verr != nil {
		response.Error(w, http.StatusBadRequest, verr.Error())
		return
	}
	if verr := validateLogSearchService(req); verr != nil {
		response.Error(w, http.StatusBadRequest, verr.Error())
		return
	}
	if req.LogSearchURL != nil && *req.LogSearchURL != "" {
		if verr := validateLogSearchURL(*req.LogSearchURL); verr != nil {
			response.Error(w, http.StatusBadRequest, verr.Error())
			return
		}
	}
	// The tenant is read as the kind of log store the cluster ends up with, also when only its address changes.
	if verr := checkLogSearchTenantAfter(req, before); verr != nil {
		response.Error(w, http.StatusBadRequest, verr.Error())
		return
	}
	if req.LogSearchClusterLabel != nil && *req.LogSearchClusterLabel != "" && !promLabelValue.MatchString(*req.LogSearchClusterLabel) {
		response.Error(w, http.StatusBadRequest, "log_search_cluster_label: letters, digits, _ . : / - only (max 128)")
		return
	}
	if req.PrometheusService != nil && *req.PrometheusService != "" {
		if _, _, _, _, verr := cluster.ParsePrometheusService(*req.PrometheusService); verr != nil {
			response.Error(w, http.StatusBadRequest, verr.Error())
			return
		}
	}
	if req.PrometheusURL != nil && *req.PrometheusURL != "" {
		if verr := validatePrometheusURL(*req.PrometheusURL); verr != nil {
			response.Error(w, http.StatusBadRequest, verr.Error())
			return
		}
	}
	if req.PrometheusClusterLabel != nil && *req.PrometheusClusterLabel != "" && !promLabelValue.MatchString(*req.PrometheusClusterLabel) {
		response.Error(w, http.StatusBadRequest, "prometheus_cluster_label: letters, digits, _ . : / - only (max 128)")
		return
	}
	if req.PrometheusTenant != nil && *req.PrometheusTenant != "" {
		if verr := validatePrometheusTenant(*req.PrometheusTenant); verr != nil {
			response.Error(w, http.StatusBadRequest, verr.Error())
			return
		}
	}
	// A metrics Service takes no cluster value or tenant, as they are after this change (the URL wins over the Service).
	if before != nil && (req.PrometheusURL != nil || req.PrometheusService != nil || req.PrometheusClusterLabel != nil || req.PrometheusTenant != nil) {
		if msg := metricsChangeProblem(before, req.PrometheusURL, req.PrometheusService, req.PrometheusClusterLabel, req.PrometheusTenant); msg != "" {
			response.Error(w, http.StatusBadRequest, msg)
			return
		}
	}
	// A stored header does not follow a new address to another scheme, host or port. The row change holds the columns to
	// the same rule in its transaction (cluster.AuthWouldMoveError); this answers before anything else is read.
	if before != nil {
		if verr := movedAuth(req, before); verr != nil {
			h.audit(r, "admin.cluster.update", payload, string(id), nil, map[string]string{verr.Field: "refused"}, verr)
			response.Error(w, http.StatusBadRequest, verr.Error())
			return
		}
	}
	// A store another cluster reads too needs this cluster's value in it, as it is after this change.
	if before != nil {
		// the label names the cluster holds after this change, which decide what its value names
		namesNow := string(before.LabelNames)
		if labelNames != nil {
			namesNow = cluster.ApplyLabelNamesPatch(namesNow, *labelNames)
		}
		for _, c := range []struct {
			signal                   cluster.Signal
			field                    string
			touched                  bool
			rawURL, tenant, valueNow string
		}{
			{cluster.SignalMetrics, "prometheus_cluster_label", req.PrometheusURL != nil || req.PrometheusTenant != nil || req.PrometheusClusterLabel != nil,
				patchedField(before.PrometheusURL, req.PrometheusURL), patchedField(before.PrometheusTenant, req.PrometheusTenant), patchedField(before.PrometheusClusterLabel, req.PrometheusClusterLabel)},
			{cluster.SignalLogs, "log_search_cluster_label", req.LogSearchURL != nil || req.LogSearchTenant != nil || req.LogSearchClusterLabel != nil || labelNames != nil,
				patchedField(before.LogSearchURL, req.LogSearchURL), patchedField(before.LogSearchTenant, req.LogSearchTenant), patchedField(before.LogSearchClusterLabel, req.LogSearchClusterLabel)},
		} {
			if !c.touched {
				continue
			}
			msg, serr := h.sharedStoreRefusalAfter(r.Context(), id, c.signal, "", c.field, c.rawURL, c.tenant, c.valueNow, &namesNow)
			if serr != nil {
				response.InternalError(w, r, serr)
				return
			}
			if msg != "" {
				response.Error(w, http.StatusBadRequest, msg)
				return
			}
		}
		// the rows and the install's list read by the same names
		if labelNames != nil {
			msg, serr := h.sharedLogReadsRefusal(r.Context(), id, namesNow)
			if serr != nil {
				response.InternalError(w, r, serr)
				return
			}
			if msg != "" {
				response.Error(w, http.StatusBadRequest, msg)
				return
			}
		}
	}
	var promHeader string
	if req.PrometheusAuth != nil {
		header, verr := prometheusAuthHeader(*req.PrometheusAuth)
		if verr == nil && header != "" && h.secrets == nil {
			verr = errors.New("no secret store configured for this deployment mode")
		}
		if verr != nil {
			response.Error(w, http.StatusBadRequest, verr.Error())
			return
		}
		promHeader = header
	}
	var logHeader string
	if req.LogSearchAuth != nil {
		header, verr := logSearchAuthHeader(*req.LogSearchAuth)
		if verr == nil && header != "" && h.secrets == nil {
			verr = errors.New("no secret store configured for this deployment mode")
		}
		if verr != nil {
			response.Error(w, http.StatusBadRequest, verr.Error())
			return
		}
		logHeader = header
	}
	var traceHeader string
	if req.TraceStoreAuth != nil {
		header, verr := traceStoreAuthHeader(*req.TraceStoreAuth)
		if verr == nil && header != "" && h.secrets == nil {
			verr = errors.New("no secret store configured for this deployment mode")
		}
		if verr != nil {
			response.Error(w, http.StatusBadRequest, verr.Error())
			return
		}
		traceHeader = header
	}

	// Kubeconfig rotation (credential renewal). The id + RBAC grants are kept;
	// only the stored secret is replaced. Guarded so it can't be re-pointed at a
	// different physical cluster: the kube-system UID must match the registered
	// one, and where the two cannot be compared the person is asked first.
	if req.Kubeconfig != nil && *req.Kubeconfig != "" {
		if before == nil {
			response.Error(w, http.StatusNotFound, "Cluster not found")
			return
		}
		if before.IsSelfCluster || before.Mode == cluster.ModeInCluster {
			response.Error(w, http.StatusBadRequest, "self cluster has no kubeconfig to rotate")
			return
		}
		rotate := map[string]string{"kubeconfig": "replace"}
		if verr := validateKubeconfigStatic(*req.Kubeconfig, h.cfg.KubeconfigExecCommands); verr != nil {
			h.audit(r, "admin.cluster.update", payload, string(id), nil, rotate, fmt.Errorf("kubeconfig refused: %w", verr))
			response.Error(w, http.StatusBadRequest, verr.Error())
			return
		}
		clusterUID := h.clusterUID
		if clusterUID == nil {
			clusterUID = h.registry.ClusterUID
		}
		storedUID, uerr := clusterUID(r.Context(), id)
		if uerr != nil {
			h.audit(r, "admin.cluster.update", payload, string(id), nil, rotate, fmt.Errorf("read the registered cluster's UID: %w", uerr))
			response.InternalError(w, r, uerr)
			return
		}
		// A row without a UID is read with the kubeconfig it has, beside the new one: one after the other could
		// outlast the time the screen waits. A read that fails leaves the UID unknown.
		var read chan string
		if storedUID == "" {
			read = make(chan string, 1)
			go func() {
				p, err := probeCluster(r, h.cfg, id)
				if err != nil {
					p = probeResult{}
				}
				read <- p.UID
			}()
		}
		probe, verr := probeKubeconfig(r, h.cfg, *req.Kubeconfig)
		if read != nil {
			storedUID = <-read
		}
		if verr != nil {
			h.audit(r, "admin.cluster.update", payload, string(id), nil, rotate, fmt.Errorf("connection test failed: %w", verr))
			response.Error(w, http.StatusBadRequest, "Connection test failed: "+shownProbeError(verr))
			return
		}
		newUID := probe.UID
		if storedUID != "" && newUID != "" && storedUID != newUID {
			h.audit(r, "admin.cluster.update", payload, string(id), nil, rotate, errors.New("the kubeconfig points to a different cluster"))
			response.Error(w, http.StatusConflict,
				"This kubeconfig points to a different cluster than the one registered. Delete and re-register instead.")
			return
		}
		notCompared := storedUID == "" || newUID == ""
		if notCompared {
			// A cluster already registered under another name is told and recorded, not refused: an entry may have been
			// registered twice while its UID could not be read.
			if newUID != "" {
				byUID := h.clusterIDByUID
				if byUID == nil {
					byUID = h.registry.ClusterIDByUID
				}
				if other, err := byUID(r.Context(), newUID); err == nil && other != id {
					rotate["registered_as"] = string(other)
				}
			}
			if !req.AcceptUncomparedKubeconfig {
				h.audit(r, "admin.cluster.update", payload, string(id), nil, rotate, errors.New("the cluster of the kubeconfig could not be compared with the registered one"))
				h.askUncompared(w, before, probe, storedUID, rotate["registered_as"])
				return
			}
			rotate["same_cluster"] = "not_compared"
		}
		// The Secret is written inside the row change that sets a new
		// config_version (and the UID, when the probe read one), which commits
		// only when the write went through. Every k8s-service process reads the
		// versions and drops a connection built from an older one, also when the
		// call below reaches none of them. A failure puts the Secret back, gives
		// the cluster one more new version once it had been written, and answers
		// it, naming a Secret that could not be put back.
		staged := []*stagedSecret{h.stageKubeconfig(id, *req.Kubeconfig)}
		if err := h.registry.ReplaceKubeconfig(r.Context(), id, newUID, secretWrites(staged)); err != nil {
			h.failClusterChange(w, r, payload, id, nil, rotate, staged, err)
			return
		}
		// its own row: the row of the save does not name the kubeconfig, and the rest of the request can still be refused
		h.audit(r, "admin.cluster.update", payload, string(id), nil, rotate, nil)
		// What is refused from here on leaves the new kubeconfig in place: the answer says so.
		w = &keptKubeconfig{ResponseWriter: w}
		// Drop downstream caches so the new kubeconfig takes effect immediately:
		// k8s-service's client bundle (UI) AND tool-server's kubeconfig cache (AI
		// tool calls — otherwise it'd serve the old credentials for up to its TTL).
		h.invalidateK8sBundle(r, id)
		h.invalidateToolServer(r, id)
	}

	patch := cluster.MetaPatch{
		DisplayName: req.DisplayName, APIServerURL: req.APIServerURL,
		Seen:          &cluster.SeenAddresses{Prometheus: req.PrometheusURLSeen, LogSearch: req.LogSearchURLSeen, TraceStore: req.TraceStoreURLSeen},
		PrometheusURL: req.PrometheusURL, PrometheusClusterLabel: req.PrometheusClusterLabel, PrometheusService: req.PrometheusService,
		PrometheusTenant: req.PrometheusTenant, LogSearchURL: req.LogSearchURL, LogSearchTenant: req.LogSearchTenant, LogSearchClusterLabel: req.LogSearchClusterLabel,
		LogSearchService: req.LogSearchService,
		TraceStoreURL:    req.TraceStoreURL, TraceStoreService: req.TraceStoreService, TraceStoreTenant: req.TraceStoreTenant,
		TraceStoreClusterValue: req.TraceStoreClusterValue,
		LabelNames:             labelNames,
		DisplayMark:            displayMark,
		ClearDisplayMark:       req.DisplayMark.Set && req.DisplayMark.Value == nil,
	}
	// The Authorization header goes to the cluster-prometheus-<id> Secret; the
	// row only keeps the Secret's name, and "none" removes both. The Secret is
	// written inside the row change (UpdateMetaStoring) and removed after it.
	var staged []*stagedSecret
	var unnamed []string // header Secrets the row stops naming
	promAuthChange := ""
	if req.PrometheusAuth != nil {
		header := promHeader
		if header == "" {
			name, _ := h.registry.PrometheusAuthSecretName(r.Context(), id)
			if name != "" && h.secrets != nil {
				unnamed = append(unnamed, name)
			}
			patch.PrometheusAuthUnnamed = &name
			cleared := ""
			patch.PrometheusAuthSecretName = &cleared
			promAuthChange = "cleared"
		} else {
			// As the log store's: the Secret the columns name now, else one no store holds already.
			name, _ := h.registry.PrometheusAuthSecretName(r.Context(), id)
			if name == "" {
				free, ferr := h.registry.FreeLegacySecretName(r.Context(), cluster.SignalMetrics, id)
				if ferr != nil {
					response.InternalError(w, r, ferr)
					return
				}
				name = free
			}
			staged = append(staged, h.stageValue("prometheus auth", name, cluster.PrometheusAuthKey, header))
			patch.PrometheusAuthSecretName = &name
			promAuthChange = "set"
		}
	}
	// The log store's header goes to cluster-logsearch-<id> the same way.
	logSearchAuthChange := ""
	if req.LogSearchAuth != nil {
		header := logHeader
		if header == "" {
			name, _ := h.registry.LogSearchAuthSecretName(r.Context(), id)
			if name != "" && h.secrets != nil {
				unnamed = append(unnamed, name)
			}
			patch.LogSearchAuthUnnamed = &name
			cleared := ""
			patch.LogSearchAuthSecretName = &cleared
			logSearchAuthChange = "cleared"
		} else {
			// The default store of the signal (cluster_stores) may name another Secret than the cluster's own old one:
			// the header goes to the one the columns name, so the store and the columns keep one Secret.
			name, _ := h.registry.LogSearchAuthSecretName(r.Context(), id)
			if name == "" {
				// The cluster's own old name may be a plain store's by now: a header never goes to a Secret a store holds.
				free, ferr := h.registry.FreeLegacySecretName(r.Context(), cluster.SignalLogs, id)
				if ferr != nil {
					response.InternalError(w, r, ferr)
					return
				}
				name = free
			}
			staged = append(staged, h.stageValue("log search auth", name, cluster.LogSearchAuthKey, header))
			patch.LogSearchAuthSecretName = &name
			logSearchAuthChange = "set"
		}
	}
	// The trace store's header goes to cluster-tracestore-<id> the same way.
	traceStoreAuthChange := ""
	if req.TraceStoreAuth != nil {
		header := traceHeader
		if header == "" {
			name, _ := h.registry.TraceStoreAuthSecretName(r.Context(), id)
			if name != "" && h.secrets != nil {
				unnamed = append(unnamed, name)
			}
			patch.TraceStoreAuthUnnamed = &name
			cleared := ""
			patch.TraceStoreAuthSecretName = &cleared
			traceStoreAuthChange = "cleared"
		} else {
			name, _ := h.registry.TraceStoreAuthSecretName(r.Context(), id)
			if name == "" {
				free, ferr := h.registry.FreeLegacySecretName(r.Context(), cluster.SignalTraces, id)
				if ferr != nil {
					response.InternalError(w, r, ferr)
					return
				}
				name = free
			}
			staged = append(staged, h.stageValue("trace store auth", name, cluster.TraceStoreAuthKey, header))
			patch.TraceStoreAuthSecretName = &name
			traceStoreAuthChange = "set"
		}
	}

	// An auth sent without its address was given for the address read above.
	if before != nil {
		patch.AuthGivenFor = &cluster.StoreAddresses{Prometheus: before.PrometheusURL, LogSearch: before.LogSearchURL, TraceStore: before.TraceStoreURL}
	}

	// A new address takes the metrics store's scrape interval off (cluster.syncDefaultFromLegacy): the audit row keeps it.
	addressAsked := req.PrometheusURL != nil || req.PrometheusService != nil
	var everyBefore string
	if addressAsked {
		everyBefore, _ = h.defaultScrapeInterval(r.Context(), id)
	}
	// A patch that changes the connection sets a new config_version in the
	// same row change, which commits only when the header Secrets are written.
	meta, err := h.registry.UpdateMetaStoring(r.Context(), id, patch, secretWrites(staged))
	var moved *cluster.AuthWouldMoveError
	if errors.As(err, &moved) {
		h.audit(r, "admin.cluster.update", payload, string(id), before, map[string]string{moved.Field: "refused"}, moved)
		response.Error(w, http.StatusBadRequest, moved.Error())
		return
	}
	if err != nil {
		asked := failedPatchAsked(promAuthChange, logSearchAuthChange, traceStoreAuthChange, labelNames != nil)
		// the kubeconfig of this save was replaced ahead of the row change, which the answer has to say
		if errors.Is(err, cluster.ErrAddressChanged) && req.Kubeconfig != nil && *req.Kubeconfig != "" {
			h.audit(r, "admin.cluster.update", payload, string(id), before, asked, err)
			answerAddressChanged(w, true)
			return
		}
		h.failClusterChange(w, r, payload, id, before, asked, staged, err)
		return
	}
	for _, name := range unnamed {
		if derr := h.secrets.DeleteSecret(r.Context(), name); derr != nil {
			slog.Warn("cluster: auth secret delete failed", "id", id, "secret", name, "err", derr)
		}
	}
	// A changed Prometheus source or log store takes effect on the next query:
	// k8s-service keeps both on its per-cluster bundle. UpdateMetaStoring set a new
	// config_version for it, which every k8s-service process reads; the call
	// tells one of them at once.
	if req.PrometheusURL != nil || req.PrometheusClusterLabel != nil || req.PrometheusAuth != nil || req.PrometheusService != nil ||
		req.PrometheusTenant != nil || req.LogSearchURL != nil || req.LogSearchTenant != nil || req.LogSearchClusterLabel != nil || req.LogSearchAuth != nil ||
		req.LogSearchService != nil || req.TraceStoreURL != nil || req.TraceStoreService != nil || req.TraceStoreAuth != nil ||
		req.TraceStoreTenant != nil || req.TraceStoreClusterValue != nil || labelNames != nil {
		h.invalidateK8sBundle(r, id)
	}
	after := struct {
		*cluster.Meta
		PrometheusAuthChange  string `json:"prometheus_auth_change,omitempty"`
		LogSearchAuthChange   string `json:"log_search_auth_change,omitempty"`
		TraceStoreAuthChange  string `json:"trace_store_auth_change,omitempty"`
		ScrapeIntervalCleared string `json:"scrape_interval_cleared,omitempty"`
	}{Meta: meta, PrometheusAuthChange: promAuthChange, LogSearchAuthChange: logSearchAuthChange, TraceStoreAuthChange: traceStoreAuthChange}
	if everyBefore != "" {
		if now, err := h.defaultScrapeInterval(r.Context(), id); err == nil && now != everyBefore {
			after.ScrapeIntervalCleared = everyBefore
		}
	}
	h.audit(r, "admin.cluster.update", payload, string(id), before, after, nil)
	h.shownHealth(meta)
	response.JSON(w, http.StatusOK, meta)
}

// defaultScrapeInterval is the scrape interval of the cluster's default metrics store, "" for none.
func (h *ClustersHandler) defaultScrapeInterval(ctx context.Context, id cluster.ID) (string, error) {
	stores, err := h.registry.ListStores(ctx, id)
	for _, s := range stores {
		if s.Signal == cluster.SignalMetrics && s.IsDefault {
			return s.ScrapeInterval, err
		}
	}
	return "", err
}

// movedAuth is the first of the old store URLs that would take its stored header to another scheme, host or port.
func movedAuth(req model.UpdateClusterRequest, before *cluster.Meta) *cluster.AuthWouldMoveError {
	for _, c := range []struct {
		field, authField string
		before           string
		after            *string
		stored, named    bool
	}{
		{"prometheus_url", "prometheus_auth", before.PrometheusURL, req.PrometheusURL, before.PrometheusAuth, req.PrometheusAuth != nil},
		{"log_search_url", "log_search_auth", before.LogSearchURL, req.LogSearchURL, before.LogSearchAuth, req.LogSearchAuth != nil},
		{"trace_store_url", "trace_store_auth", before.TraceStoreURL, req.TraceStoreURL, before.TraceStoreAuth, req.TraceStoreAuth != nil},
	} {
		if c.after != nil && cluster.AuthWouldMove(c.before, *c.after, c.stored, c.named) {
			return &cluster.AuthWouldMoveError{Field: c.field, AuthField: c.authField}
		}
	}
	return nil
}

// invalidateK8sBundle tells k8s-service to drop its cached client bundle for id
// (after a kubeconfig rotation) by calling its internal endpoint, forwarding the
// admin's token. Best-effort: the processes it misses drop the bundle within
// seconds from the cluster's config_version, so it never blocks the response.
func (h *ClustersHandler) invalidateK8sBundle(r *http.Request, id cluster.ID) {
	base := strings.TrimRight(h.cfg.K8sServiceURL, "/")
	if base == "" {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		fmt.Sprintf("%s/internal/clusters/%s/invalidate", base, id), nil)
	if err != nil {
		slog.Warn("cluster: build invalidate request failed", "id", id, "err", err)
		return
	}
	forwardCallerCredential(r, req, h.cfg.AuthCookieName)
	internalauth.Set(req, h.cfg.InternalAPIToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		slog.Warn("cluster: k8s-service invalidate call failed", "id", id, "err", err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		slog.Warn("cluster: k8s-service invalidate non-204", "id", id, "status", resp.StatusCode)
	}
}

// invalidateToolServer drops tool-server's cached kubeconfig for id so AI tool
// calls use the rotated credentials immediately (not after its TTL). Best-effort.
func (h *ClustersHandler) invalidateToolServer(r *http.Request, id cluster.ID) {
	base := strings.TrimRight(h.cfg.ToolServerURL, "/")
	if base == "" {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		fmt.Sprintf("%s/internal/invalidate?cluster=%s", base, id), nil)
	if err != nil {
		slog.Warn("cluster: build tool-server invalidate request failed", "id", id, "err", err)
		return
	}
	internalauth.Set(req, h.cfg.InternalAPIToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		slog.Warn("cluster: tool-server invalidate call failed", "id", id, "err", err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		slog.Warn("cluster: tool-server invalidate refused", "id", id, "status", resp.StatusCode)
	}
}

// TestCluster handles POST /api/v1/clusters/{id}/test — re-validates a
// registered cluster's connection and records the health result.
func (h *ClustersHandler) TestCluster(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, auth.PermClustersList)
	if !ok {
		return
	}
	id := cluster.ID(chi.URLParam(r, "id"))

	info, err := h.registry.Get(r.Context(), id)
	if errors.Is(err, cluster.ErrNotFound) {
		response.Error(w, http.StatusNotFound, "Cluster not found")
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}

	result := h.checkInfo(r, info)
	status := "unreachable"
	if result.Healthy {
		status = "healthy"
	}
	// a probe refused for this caller leaves the health everyone sees as it was
	if !result.Refused {
		if uerr := h.registry.UpdateHealth(r.Context(), id, status); uerr != nil {
			slog.Warn("cluster: update health failed", "id", id, "err", uerr)
		}
	}
	// Clusters registered without an API server address get the one the probe saw.
	if result.Server != "" {
		if meta, merr := h.registry.GetMeta(r.Context(), id); merr == nil && meta.APIServerURL == "" {
			if _, uerr := h.registry.UpdateMeta(r.Context(), id, cluster.MetaPatch{APIServerURL: &result.Server}); uerr != nil {
				slog.Warn("cluster: fill api server url failed", "id", id, "err", uerr)
			}
		}
	}
	var testErr error
	if !result.Healthy {
		testErr = errors.New(result.Message)
	}
	h.audit(r, "admin.cluster.test", payload, string(id), nil, result, testErr)
	response.JSON(w, http.StatusOK, result)
}

// ValidateCluster handles POST /api/v1/clusters/validate — a pre-registration
// connection test that writes nothing. Used by the "test connection" button.
func (h *ClustersHandler) ValidateCluster(w http.ResponseWriter, r *http.Request) {
	if _, ok := requirePerm(h.auditStore, w, r, auth.PermClustersCreate); !ok {
		return
	}
	var req model.ValidateClusterRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}

	if req.Mode == "self" {
		response.JSON(w, http.StatusOK, h.checkInfo(r, &cluster.Info{Mode: cluster.ModeInCluster, InCluster: true}))
		return
	}
	if req.Kubeconfig == nil || *req.Kubeconfig == "" {
		response.Error(w, http.StatusBadRequest, "kubeconfig required")
		return
	}
	if verr := validateKubeconfigStatic(*req.Kubeconfig, h.cfg.KubeconfigExecCommands); verr != nil {
		response.Error(w, http.StatusBadRequest, verr.Error())
		return
	}
	response.JSON(w, http.StatusOK, h.checkInfo(r, &cluster.Info{Mode: cluster.ModeExternal, KubeconfigBlob: *req.Kubeconfig}))
}

// checkInfo runs a connectivity check against the resolved cluster connection,
// dialed by k8s-service (a registered cluster by id, a candidate kubeconfig by
// value). A self cluster not registered yet has nothing to dial by and is
// trusted (kubeast runs in it); a registered one is dialed with the
// ServiceAccount, its in-cluster Service address left out of the answer.
func (h *ClustersHandler) checkInfo(r *http.Request, info *cluster.Info) model.ClusterConnectionResult {
	if info.InCluster || info.Mode == cluster.ModeInCluster {
		if h.cfg.DeploymentMode == "docker" {
			return model.ClusterConnectionResult{Healthy: false, Message: "self cluster is only available in k8s mode"}
		}
		if info.ID == "" {
			return model.ClusterConnectionResult{Healthy: true, Message: "in-cluster ServiceAccount"}
		}
		probe, err := probeCluster(r, h.cfg, info.ID)
		if err != nil {
			return probeFailed(err)
		}
		return model.ClusterConnectionResult{Healthy: true, ServerVersion: probe.ServerVersion}
	}
	var (
		probe probeResult
		err   error
	)
	switch {
	case info.ID != "":
		probe, err = probeCluster(r, h.cfg, info.ID)
	case info.KubeconfigBlob != "":
		probe, err = probeKubeconfig(r, h.cfg, info.KubeconfigBlob)
	default:
		return model.ClusterConnectionResult{Healthy: false, Message: "no kubeconfig available"}
	}
	if err != nil {
		return withEKSExec(probeFailed(err), info.KubeconfigBlob)
	}
	return withEKSExec(model.ClusterConnectionResult{Healthy: true, ServerVersion: probe.ServerVersion, Server: probe.Server}, info.KubeconfigBlob)
}

// probeFailed: why the probe did not answer; one refused for this caller is marked so, as it says nothing of the
// cluster's health.
func probeFailed(err error) model.ClusterConnectionResult {
	var refused probeRefused
	return model.ClusterConnectionResult{Healthy: false, Message: shownProbeError(err), Refused: errors.As(err, &refused)}
}

// validateKubeconfigYAML performs the cheap structural checks (valid YAML with
// clusters + users) before the network round-trip.
func validateKubeconfigYAML(kubeconfig string) error {
	var parsed map[string]interface{}
	if err := yaml.Unmarshal([]byte(kubeconfig), &parsed); err != nil {
		return errors.New("Invalid kubeconfig YAML")
	}
	if _, ok := parsed["clusters"]; !ok {
		return errors.New("Invalid kubeconfig: missing clusters field")
	}
	if _, ok := parsed["users"]; !ok {
		return errors.New("Invalid kubeconfig: missing users field")
	}
	return nil
}

// audit writes a best-effort cluster admin audit record (success or failure).
func (h *ClustersHandler) audit(r *http.Request, action string, payload auth.TokenPayload, clusterID string, before, after interface{}, opErr error) {
	writeClusterAudit(h.auditStore, r, action, payload, clusterID, before, after, opErr)
}

// writeClusterAudit is the shared body for cluster-scoped admin audit records
// (cluster CRUD and the setup wizard). A failed write is logged, never returned.
func writeClusterAudit(store audit.Store, r *http.Request, action string, payload auth.TokenPayload, clusterID string, before, after interface{}, opErr error) {
	rec := audit.FromHTTPRequest(r)
	rec.Service = audit.ServiceAdmin
	rec.Action = action
	rec.ActorUserID = payload.UserID
	rec.ActorEmail = payload.Email
	rec.TargetType = "cluster"
	rec.TargetID = clusterID
	rec.Cluster = clusterID
	if before != nil {
		rec.Before = audit.MustJSON(before)
	}
	if after != nil {
		rec.After = audit.MustJSON(after)
	}
	if opErr != nil {
		rec.Result = audit.ResultFailure
		if errors.Is(opErr, cluster.ErrOutcomeUnknown) {
			rec.Result = audit.ResultUnknown
		}
		rec.Error = opErr.Error()
	} else {
		rec.Result = audit.ResultSuccess
	}
	// the row is of something already done or refused: it does not end with the request or its caller, and has the longer
	// of audit.WriteGrace and the time the request has left
	wait := audit.WriteGrace
	if deadline, ok := r.Context().Deadline(); ok {
		wait = max(wait, time.Until(deadline))
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), wait)
	defer cancel()
	if _, err := store.Write(ctx, rec); err != nil {
		slog.Error("cluster audit write failed", "action", action, "err", err)
	}
}
