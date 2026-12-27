package handler

import (
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const (
	auditStoreAdd    = "admin.cluster.store.add"
	auditStoreUpdate = "admin.cluster.store.update"
	auditStoreDelete = "admin.cluster.store.delete"
)

// validateClusterStoreURL is the address rule of a store's url: an absolute http(s) URL without credentials, at an
// address k8s-service may call.
func validateClusterStoreURL(raw string) error { return validateStoreURL("url", "auth", raw) }

// ownField names a store field as the stores API does, for the message of a validator written for the old column.
func ownField(err error) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	for _, old := range []string{"log_search_tenant", "trace_store_tenant", "prometheus_tenant"} {
		msg = strings.ReplaceAll(msg, old, "tenant")
	}
	return errors.New(msg)
}

// storeNeeds is what checkStore needs to know besides the store: whether a header will be set on it, and whether it may
// keep no kind (a log store of the rows migration 00046 made from an unprefixed value, as long as its kind is not touched).
type storeNeeds struct {
	hasAuth     bool
	allowNoKind bool
}

// checkStore holds a store, as it will be stored, to the rules: a signal that has stores, a name, a kind the signal has,
// one address (a URL, or a Service read through the cluster's API server, which sends no header), a tenant the kind
// takes, a cluster value (required for a trace store, as it is for the old columns, and for a profile store, which is read by its URL only) and a name for the screen of a
// length the other names have. The error says which field and does not repeat the address.
func checkStore(s cluster.Store, creating bool, n storeNeeds) error {
	switch s.Signal {
	case cluster.SignalLogs, cluster.SignalTraces, cluster.SignalMetrics, cluster.SignalProfiles:
	default:
		return errors.New("signal: logs, traces, metrics or profiles")
	}
	if creating {
		if err := cluster.ValidStoreName(s.Name); err != nil {
			return err
		}
	}
	if msg := nameTooLong("display_name", s.DisplayName, nameMax); msg != "" {
		return errors.New(msg)
	}
	kindOK := false
	for _, k := range cluster.StoreKinds(s.Signal) {
		kindOK = kindOK || k == s.Kind
	}
	if !kindOK && !(s.Kind == "" && s.Signal == cluster.SignalLogs && n.allowNoKind) {
		return errors.New("kind: one of " + strings.Join(cluster.StoreKinds(s.Signal), ", "))
	}
	switch {
	case s.Signal == cluster.SignalProfiles && s.Service != "":
		return errors.New("service: a profile store is read by its URL, not by a Service")
	case s.URL != "" && s.Service != "":
		return errors.New("service: name the store by its URL or by its Service, not both")
	case s.URL == "" && s.Service == "":
		return errors.New("url: the store needs a URL or a Service")
	case s.URL != "":
		if err := validateClusterStoreURL(s.URL); err != nil {
			return err
		}
	default:
		var err error
		if s.Signal == cluster.SignalMetrics {
			_, _, _, _, err = cluster.ParsePrometheusService(s.Service)
		} else {
			_, err = cluster.ParseLogSearchService(s.Service)
		}
		if err != nil {
			return errors.New("service: " + err.Error())
		}
		if n.hasAuth {
			return errors.New("service: a Service is read through the cluster's API server, which sends no Authorization header on; leave auth out or set it to none")
		}
	}
	if s.Tenant != "" {
		var err error
		switch {
		case s.Signal == cluster.SignalLogs && s.Kind == "":
			err = validateLogSearchTenant(s.Tenant)
		case s.Signal == cluster.SignalLogs:
			err = validateLogSearchTenantFor(s.Kind, s.Tenant)
		case s.Signal == cluster.SignalMetrics:
			err = validatePrometheusTenant(s.Tenant)
		case s.Signal == cluster.SignalProfiles && s.Kind == cluster.StoreKindParca:
			err = errors.New("tenant: Parca takes no tenant; clear it")
		default:
			err = validateTraceStoreTenantFor(s.Kind, s.Tenant)
		}
		if err != nil {
			return ownField(err)
		}
	}
	if s.ScrapeInterval != "" {
		if s.Signal != cluster.SignalMetrics {
			return errors.New("scrape_interval: a metrics store alone takes one")
		}
		if err := cluster.ValidScrapeInterval(s.ScrapeInterval); err != nil {
			return errors.New("scrape_interval: " + err.Error())
		}
	}
	if s.ClusterValue != "" && !promLabelValue.MatchString(s.ClusterValue) {
		return errors.New("cluster_value: letters, digits, _ . : / - only (max 128)")
	}
	if s.Signal == cluster.SignalMetrics && s.Service != "" && (s.ClusterValue != "" || s.Tenant != "") {
		field := "cluster_value"
		if s.ClusterValue == "" {
			field = "tenant"
		}
		return errors.New(field + ": " + metricsServiceValueRefusal)
	}
	if s.Signal == cluster.SignalTraces && s.ClusterValue == "" {
		return errors.New("cluster_value: required for a trace store (the value of its cluster attribute)")
	}
	if s.Signal == cluster.SignalProfiles && s.ClusterValue == "" {
		return errors.New("cluster_value: required for a profile store (the value of its cluster label), or every read answers not configured")
	}
	return nil
}

// storeAudit is what a store's audit row holds: no header, and of an address only its host.
type storeAudit struct {
	Signal         cluster.Signal `json:"signal"`
	Name           string         `json:"name"`
	DisplayName    string         `json:"display_name,omitempty"`
	Kind           string         `json:"kind,omitempty"`
	Host           string         `json:"host,omitempty"`
	Service        string         `json:"service,omitempty"`
	Tenant         string         `json:"tenant,omitempty"`
	ClusterValue   string         `json:"cluster_value,omitempty"`
	ScrapeInterval string         `json:"scrape_interval,omitempty"`
	IsDefault      bool           `json:"is_default"`
	Auth           bool           `json:"auth"`
	AuthChange     string         `json:"auth_change,omitempty"`
	Deleted        bool           `json:"deleted,omitempty"`
	// AlertRules: the rules that read this store when it was changed or deleted, a number or "unknown" (alerting.mode c).
	AlertRules any `json:"alert_rules,omitempty"`
}

func auditOfStore(s cluster.Store, authChange string) *storeAudit {
	a := &storeAudit{Signal: s.Signal, Name: s.Name, DisplayName: s.DisplayName, Kind: s.Kind, Service: s.Service,
		Tenant: s.Tenant, ClusterValue: s.ClusterValue, ScrapeInterval: s.ScrapeInterval, IsDefault: s.IsDefault, Auth: s.AuthSecretName != "", AuthChange: authChange}
	if u, err := url.Parse(s.URL); err == nil {
		a.Host = u.Host
	}
	return a
}

// asAudit hands a store's audit body over as a value that is nil when there is none.
func asAudit(a *storeAudit) interface{} {
	if a == nil {
		return nil
	}
	return a
}

// ListClusterStores handles GET /api/v1/clusters/{id}/stores: the cluster's own log, trace, metrics and profiles stores, by signal with the
// default first. No header is in the answer, only whether the store has one.
func (h *ClustersHandler) ListClusterStores(w http.ResponseWriter, r *http.Request) {
	if _, ok := requirePerm(h.auditStore, w, r, auth.PermClustersList); !ok {
		return
	}
	id := cluster.ID(chi.URLParam(r, "id"))
	if _, err := h.registry.GetMeta(r.Context(), id); errors.Is(err, cluster.ErrNotFound) {
		response.Error(w, http.StatusNotFound, "Cluster not found")
		return
	} else if err != nil {
		response.InternalError(w, r, err)
		return
	}
	stores, err := h.registry.ListStores(r.Context(), id)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"items": stores, "max_per_signal": h.registry.MaxStores()})
}

// storeAuthStaged turns a request's header into the staged Secret write of a store and the Secret name the row keeps:
// the Secret the store already names, else StoreSecretName. none (or no type) clears it, naming the Secret to remove.
func (h *ClustersHandler) storeAuthStaged(a model.AuthHeaderRequest, id cluster.ID, current cluster.Store) (staged *stagedSecret, secretName, remove string, change string, err error) {
	header, err := authHeaderFromRequest("auth", a)
	if err != nil {
		return nil, "", "", "", err
	}
	if header == "" {
		return nil, "", current.AuthSecretName, "cleared", nil
	}
	if h.secrets == nil {
		return nil, "", "", "", errors.New("no secret store configured for this deployment mode")
	}
	name := current.AuthSecretName
	if name == "" {
		name = cluster.StoreSecretName(current.Signal, id, current.Name)
	}
	return h.stageValue("store auth", name, cluster.StoreAuthKey, header), name, "", "set", nil
}

// refuseStore answers a store request that is refused before anything changed, with a failure row.
func (h *ClustersHandler) refuseStore(w http.ResponseWriter, r *http.Request, action string, payload auth.TokenPayload, id cluster.ID, before, after interface{}, status int, err error) {
	h.audit(r, action, payload, string(id), before, after, err)
	response.Error(w, status, err.Error())
}

// CreateClusterStore handles POST /api/v1/clusters/{id}/stores. The Secret of the header is written inside the row
// change that sets a new config_version, as the old columns' are. The first store of a signal is its default.
func (h *ClustersHandler) CreateClusterStore(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, auth.PermClustersUpdate)
	if !ok {
		return
	}
	id := cluster.ID(chi.URLParam(r, "id"))
	var req model.CreateClusterStoreRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	s := cluster.Store{ClusterID: id, Signal: cluster.Signal(req.Signal), Name: req.Name, Kind: req.Kind,
		DisplayName: strings.TrimSpace(deref(req.DisplayName)), URL: strings.TrimSpace(deref(req.URL)), Service: strings.TrimSpace(deref(req.Service)),
		Tenant: deref(req.Tenant), ClusterValue: deref(req.ClusterValue), IsDefault: req.IsDefault != nil && *req.IsDefault,
		ScrapeInterval: strings.TrimSpace(deref(req.ScrapeInterval))}
	var staged []*stagedSecret
	authChange := ""
	if req.Auth != nil {
		st, name, _, change, err := h.storeAuthStaged(*req.Auth, id, s)
		if err != nil {
			h.refuseStore(w, r, auditStoreAdd, payload, id, nil, asAudit(auditOfStore(s, "")), http.StatusBadRequest, err)
			return
		}
		if st != nil {
			staged = append(staged, st)
			s.AuthSecretName = name
			authChange = change
		}
	}
	if err := checkStore(s, true, storeNeeds{hasAuth: s.AuthSecretName != ""}); err != nil {
		h.refuseStore(w, r, auditStoreAdd, payload, id, nil, asAudit(auditOfStore(s, authChange)), http.StatusBadRequest, err)
		return
	}
	if err := h.checkStoreShared(r, s); err != nil {
		h.refuseStore(w, r, auditStoreAdd, payload, id, nil, asAudit(auditOfStore(s, authChange)), http.StatusBadRequest, err)
		return
	}
	created, err := h.registry.AddStore(r.Context(), s, secretWrites(staged))
	if err != nil {
		h.failClusterChangeAs(auditStoreAdd, w, r, payload, id, nil, asAudit(auditOfStore(s, authChange)), staged, err)
		return
	}
	h.invalidateK8sBundle(r, id)
	h.audit(r, auditStoreAdd, payload, string(id), nil, auditOfStore(*created, authChange), nil)
	response.JSON(w, http.StatusCreated, created)
}

// UpdateClusterStore handles PATCH /api/v1/clusters/{id}/stores/{signal}/{name}: the fields the body names change, the
// rest stay. Naming a URL drops a Service and the other way round.
func (h *ClustersHandler) UpdateClusterStore(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, auth.PermClustersUpdate)
	if !ok {
		return
	}
	id, signal, name := cluster.ID(chi.URLParam(r, "id")), cluster.Signal(chi.URLParam(r, "signal")), chi.URLParam(r, "name")
	var req model.UpdateClusterStoreRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	getStore := h.getStore
	if getStore == nil {
		getStore = h.registry.GetStore
	}
	before, err := getStore(r.Context(), id, signal, name)
	if errors.Is(err, cluster.ErrStoreNotFound) {
		h.refuseStore(w, r, auditStoreUpdate, payload, id, nil, map[string]string{"signal": string(signal), "name": name}, http.StatusNotFound, errors.New("Store not found"))
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	// ReplaceStore refuses a row changed since before was read, so this holds for what it writes.
	if req.URLSeen != nil && *req.URLSeen != before.URL {
		h.audit(r, auditStoreUpdate, payload, string(id), auditOfStore(*before, ""), map[string]string{"url": "refused"}, cluster.ErrAddressChanged)
		answerAddressChanged(w, false)
		return
	}
	s := *before
	if req.DisplayName != nil {
		s.DisplayName = strings.TrimSpace(*req.DisplayName)
	}
	if req.Kind != nil {
		s.Kind = *req.Kind
	}
	if req.URL != nil {
		s.URL = strings.TrimSpace(*req.URL)
	}
	if req.Service != nil {
		s.Service = strings.TrimSpace(*req.Service)
	}
	if req.URL != nil && s.URL != "" && req.Service == nil {
		s.Service = ""
	}
	if req.Service != nil && s.Service != "" && req.URL == nil {
		s.URL = ""
	}
	if req.Tenant != nil {
		s.Tenant = *req.Tenant
	}
	if req.ClusterValue != nil {
		s.ClusterValue = *req.ClusterValue
	}
	if req.ScrapeInterval != nil {
		s.ScrapeInterval = strings.TrimSpace(*req.ScrapeInterval)
	}
	if req.IsDefault != nil {
		s.IsDefault = *req.IsDefault
	}
	beforeAudit := auditOfStore(*before, "")
	var staged []*stagedSecret
	var unnamed []string
	authChange := ""
	if req.Auth != nil {
		st, secret, remove, change, err := h.storeAuthStaged(*req.Auth, id, *before)
		if err != nil {
			h.refuseStore(w, r, auditStoreUpdate, payload, id, beforeAudit, nil, http.StatusBadRequest, err)
			return
		}
		s.AuthSecretName = secret
		authChange = change
		if st != nil {
			staged = append(staged, st)
		}
		if remove != "" && h.secrets != nil {
			unnamed = append(unnamed, remove)
		}
	}
	if err := checkStore(s, false, storeNeeds{hasAuth: s.AuthSecretName != "", allowNoKind: before.Kind == "" && s.Kind == ""}); err != nil {
		h.refuseStore(w, r, auditStoreUpdate, payload, id, beforeAudit, asAudit(auditOfStore(s, authChange)), http.StatusBadRequest, err)
		return
	}
	// ReplaceStore refuses a row changed since before was read, so this holds for what it writes.
	if cluster.AuthWouldMove(before.URL, s.URL, before.AuthSecretName != "", req.Auth != nil) {
		h.refuseStore(w, r, auditStoreUpdate, payload, id, beforeAudit, asAudit(auditOfStore(s, "")), http.StatusBadRequest,
			&cluster.AuthWouldMoveError{Field: "url", AuthField: "auth"})
		return
	}
	if err := h.checkStoreShared(r, s); err != nil {
		h.refuseStore(w, r, auditStoreUpdate, payload, id, beforeAudit, asAudit(auditOfStore(s, authChange)), http.StatusBadRequest, err)
		return
	}
	updated, err := h.registry.ReplaceStore(r.Context(), s, secretWrites(staged))
	if err != nil {
		h.failClusterChangeAs(auditStoreUpdate, w, r, payload, id, beforeAudit, asAudit(auditOfStore(s, authChange)), staged, err)
		return
	}
	for _, n := range unnamed {
		if derr := h.secrets.DeleteSecret(r.Context(), n); derr != nil {
			slog.Warn("cluster: store auth secret delete failed", "id", id, "secret", n, "err", derr)
		}
	}
	h.invalidateK8sBundle(r, id)
	after := auditOfStore(*updated, authChange)
	// what a rule reads changes with the address and with which store is the default
	if updated.URL != before.URL || updated.Service != before.Service || updated.IsDefault != before.IsDefault {
		read := *before
		// a store made the default is from now on what the rules that name none read
		read.IsDefault = before.IsDefault || updated.IsDefault
		after.AlertRules = h.alertRulesOfStore(r, id, read)
	}
	h.audit(r, auditStoreUpdate, payload, string(id), beforeAudit, after, nil)
	response.JSON(w, http.StatusOK, updated)
}

// DeleteClusterStore handles DELETE /api/v1/clusters/{id}/stores/{signal}/{name}. Its Secret goes after the row is gone.
// A default that is deleted leaves its signal with none: the install-wide store is the default again.
func (h *ClustersHandler) DeleteClusterStore(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, auth.PermClustersUpdate)
	if !ok {
		return
	}
	id, signal, name := cluster.ID(chi.URLParam(r, "id")), cluster.Signal(chi.URLParam(r, "signal")), chi.URLParam(r, "name")
	deleted, err := h.registry.DeleteStore(r.Context(), id, signal, name, cluster.SecretWrites{})
	if err != nil {
		h.failClusterChangeAs(auditStoreDelete, w, r, payload, id, asAudit(&storeAudit{Signal: signal, Name: name}), nil, nil, err)
		return
	}
	if deleted.AuthSecretName != "" && h.secrets != nil {
		if derr := h.secrets.DeleteSecret(r.Context(), deleted.AuthSecretName); derr != nil {
			slog.Warn("cluster: store auth secret delete failed", "id", id, "secret", deleted.AuthSecretName, "err", derr)
		}
	}
	h.invalidateK8sBundle(r, id)
	after := auditOfStore(*deleted, "")
	after.Deleted = true
	after.AlertRules = h.alertRulesOfStore(r, id, *deleted)
	h.audit(r, auditStoreDelete, payload, string(id), auditOfStore(*deleted, ""), after, nil)
	w.WriteHeader(http.StatusNoContent)
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
