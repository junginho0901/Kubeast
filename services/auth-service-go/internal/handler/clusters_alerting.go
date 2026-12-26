package handler

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const auditAlertTargetUpdate = "alert.target.update"

type alertingRegistry interface {
	GetAlerting(ctx context.Context, id cluster.ID) (cluster.Alerting, error)
	PutAlerting(ctx context.Context, a cluster.Alerting) (cluster.Alerting, error)
	GetStore(ctx context.Context, id cluster.ID, signal cluster.Signal, name string) (*cluster.Store, error)
}

func (h *ClustersHandler) alertingRows() alertingRegistry {
	if h.alerting != nil {
		return h.alerting
	}
	return h.registry
}

var errAlertingChangedElsewhere = errors.New("the settings were changed by someone else; read them again")

// clusterMeta answers 404 for a cluster that is not registered.
func (h *ClustersHandler) clusterMeta(r *http.Request, id cluster.ID) (int, error) {
	getMeta := h.getMeta
	if getMeta == nil {
		getMeta = h.registry.GetMeta
	}
	_, err := getMeta(r.Context(), id)
	switch {
	case errors.Is(err, cluster.ErrNotFound):
		return http.StatusNotFound, errors.New("Cluster not found")
	case err != nil:
		return http.StatusInternalServerError, err
	}
	return http.StatusOK, nil
}

// GetClusterAlerting handles GET /api/v1/clusters/{id}/alerting: where Kubeast writes the cluster's alert rules and
// receivers. It is there only with alerting.mode b.
func (h *ClustersHandler) GetClusterAlerting(w http.ResponseWriter, r *http.Request) {
	if h.cfg.AlertingMode != "b" {
		notFound(w)
		return
	}
	if _, ok := requirePerm(h.auditStore, w, r, auth.PermClustersList); !ok {
		return
	}
	id := cluster.ID(chi.URLParam(r, "id"))
	if status, err := h.clusterMeta(r, id); status == http.StatusInternalServerError {
		response.InternalError(w, r, err)
		return
	} else if err != nil {
		response.Error(w, status, err.Error())
		return
	}
	settings, err := h.alertingRows().GetAlerting(r.Context(), id)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, settings)
}

// PutClusterAlerting handles PUT /api/v1/clusters/{id}/alerting: the whole document, over the version the caller read.
func (h *ClustersHandler) PutClusterAlerting(w http.ResponseWriter, r *http.Request) {
	if h.cfg.AlertingMode != "b" {
		notFound(w)
		return
	}
	payload, ok := requirePerm(h.auditStore, w, r, auth.PermClustersUpdate)
	if !ok {
		return
	}
	id := cluster.ID(chi.URLParam(r, "id"))
	var req cluster.Alerting
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	req.ClusterID = id
	// asked stays nil until the values are checked: a refused value may be anything a person pasted
	var asked any
	refuse := func(status int, err error) {
		h.audit(r, auditAlertTargetUpdate, payload, string(id), nil, asked, err)
		response.Error(w, status, err.Error())
	}
	fail := func(err error) {
		h.audit(r, auditAlertTargetUpdate, payload, string(id), nil, asked, err)
		response.InternalError(w, r, err)
	}
	if status, err := h.clusterMeta(r, id); status == http.StatusInternalServerError {
		fail(err)
		return
	} else if err != nil {
		refuse(status, err)
		return
	}
	if err := req.Validate(); err != nil {
		field, _, _ := strings.Cut(err.Error(), ":")
		if field == "rule_label_key and rule_label_value" {
			// one of the pair is empty: the row and the form name that one
			if field = "rule_label_key"; req.RuleLabelKey != "" {
				field = "rule_label_value"
			}
		}
		asked = map[string]string{field: "refused"}
		refuse(http.StatusBadRequest, err)
		return
	}
	asked = req
	if req.RulerStore != "" {
		if _, err := h.alertingRows().GetStore(r.Context(), id, cluster.SignalMetrics, req.RulerStore); errors.Is(err, cluster.ErrStoreNotFound) {
			asked = map[string]string{"ruler_store": "refused"}
			refuse(http.StatusBadRequest, errors.New("ruler_store: not a metrics store of this cluster"))
			return
		} else if err != nil {
			fail(err)
			return
		}
	}
	before, err := h.alertingRows().GetAlerting(r.Context(), id)
	if err != nil {
		fail(err)
		return
	}
	stored, err := h.alertingRows().PutAlerting(r.Context(), req)
	switch {
	case errors.Is(err, cluster.ErrAlertingChanged):
		refuse(http.StatusConflict, errAlertingChangedElsewhere)
	case errors.Is(err, cluster.ErrNotFound):
		refuse(http.StatusNotFound, errors.New("Cluster not found"))
	case err != nil:
		fail(err)
	default:
		h.audit(r, auditAlertTargetUpdate, payload, string(id), before, stored, nil)
		response.JSON(w, http.StatusOK, stored)
	}
}
