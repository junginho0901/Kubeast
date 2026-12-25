package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
)

// unknownAlertRules is what a store's audit row says when k8s-service did not give the count.
const unknownAlertRules = "unknown"

// alertRulesOfStore is how many rules of Kubeast's own alert engine read a metrics store, for the row of a change to it:
// nil where there is no engine or the store is not one of metrics. It never stops the change.
func (h *ClustersHandler) alertRulesOfStore(r *http.Request, id cluster.ID, s cluster.Store) any {
	if h.cfg.AlertingMode != "c" || s.Signal != cluster.SignalMetrics {
		return nil
	}
	base := strings.TrimRight(h.cfg.K8sServiceURL, "/")
	if base == "" {
		return unknownAlertRules
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("%s/internal/clusters/%s/alert-rule-count?store=%s&default=%t",
		base, url.PathEscape(string(id)), url.QueryEscape(s.Name), s.IsDefault), nil)
	if err != nil {
		return unknownAlertRules
	}
	forwardCallerCredential(r, req, h.cfg.AuthCookieName)
	internalauth.Set(req, h.cfg.InternalAPIToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		slog.Warn("cluster: k8s-service alert rule count failed", "id", id, "err", err)
		return unknownAlertRules
	}
	defer resp.Body.Close()
	var out struct {
		AlertRules *int `json:"alert_rules"`
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 1024)).Decode(&out) != nil || out.AlertRules == nil {
		slog.Warn("cluster: k8s-service gave no alert rule count", "id", id, "status", resp.StatusCode)
		return unknownAlertRules
	}
	return *out.AlertRules
}
