package handler

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"strings"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/netdrops"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/netflows"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/nettraffic"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// NetworkTraffic handles GET /api/v1/networktraffic?namespaces=a,b&source=relay|metrics&since=&range=: the
// traffic lines of the Resource Graph — who talks to whom among the workloads of the namespaces — from the
// cluster's Hubble Relay (the recent flows, audited like any flow read) or its Prometheus (the Hubble TCP and
// drop metrics, a metrics read like networkdrops, not audited).
func (h *Handler) NetworkTraffic(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id, _ := cluster.FromContext(ctx)
	q := r.URL.Query()
	source := q.Get("source")
	if source != "relay" && source != "metrics" {
		response.Error(w, http.StatusBadRequest, "source must be relay or metrics")
		return
	}
	if source == "relay" && !h.netflows.Configured(ctx, string(id)) {
		response.Error(w, http.StatusNotFound, "network flows are not configured for this cluster")
		return
	}
	if err := h.requirePermissionForCluster(r, "resource.networkflow.read"); err != nil {
		h.handleError(w, err)
		return
	}
	namespaces, err := nettraffic.ParseNamespaces(q.Get("namespaces"))
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	// the namespaces come in the query, so NamespaceScopeMiddleware does not see them
	payload, _ := auth.FromContext(ctx)
	scope := payload.Namespaces[string(id)]
	for _, ns := range namespaces {
		if !payload.AllowedIn(string(id), ns) {
			response.Error(w, http.StatusForbidden, "forbidden: namespace "+ns+" is outside your grant on cluster "+string(id)+" ("+strings.Join(scope, ", ")+")")
			return
		}
	}
	if len(scope) == 0 {
		scope = nil
	}
	if source == "relay" {
		h.networkTrafficRelay(w, r, namespaces, scope)
		return
	}
	h.networkTrafficMetrics(w, r, namespaces, scope)
}

func (h *Handler) networkTrafficRelay(w http.ResponseWriter, r *http.Request, namespaces, scope []string) {
	req := netflows.Request{Namespace: namespaces[0], More: namespaces[1:], Graph: true, Scope: scope, Lookup: h.flowsLookup()}
	var err error
	if req.Since, err = parseSince(r.URL.Query().Get("since")); err == nil {
		err = h.netflows.Normalize(&req)
	}
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	namespace := ""
	if len(namespaces) == 1 {
		namespace = namespaces[0]
	}
	if res := h.relayRead(w, r, req, "namespaces", strings.Join(namespaces, ","), namespace); res != nil {
		response.JSON(w, http.StatusOK, nettraffic.FromFlows(res, namespaces))
	}
}

func (h *Handler) networkTrafficMetrics(w http.ResponseWriter, r *http.Request, namespaces, scope []string) {
	rng, err := netdrops.ParseRange(r.URL.Query().Get("range"))
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	src := h.netdropsSource()
	res, err := h.trafficFromMetrics(r.Context(), src, namespaces, scope, promWindow{Range: rng})
	if err != nil {
		h.handleError(w, err)
		return
	}
	if res.Available {
		res.Warnings = storeWarnings(r.Context(), src)
	}
	response.JSON(w, http.StatusOK, res)
}

// trafficFromMetrics reads the traffic lines of the namespaces over w from the Hubble metrics in the cluster's
// Prometheus through src, as the user; an answer without the metrics says why in Reason. The Resource Graph's lines and
// the AI's call graph (resource_graph include calls) read through it.
func (h *Handler) trafficFromMetrics(ctx context.Context, src netdropsSource, namespaces, scope []string, w promWindow) (nettraffic.Result, error) {
	rng := w.Range
	unavailable := func(reason string) (nettraffic.Result, error) {
		return nettraffic.Result{Reason: reason, Source: "metrics", Namespaces: namespaces, Range: rng.String(), Lines: []nettraffic.Line{}}, nil
	}
	if !src.PrometheusAvailable(ctx) {
		return unavailable("no_prometheus")
	}
	shapes := map[string]nettraffic.Shape{}
	found := false
	for _, metric := range []string{nettraffic.TCPMetric, netdrops.Metric} {
		labels, err := w.labels(ctx, src, metric, 200)
		if err != nil {
			return nettraffic.Result{}, err
		}
		found = found || len(labels) > 0
		if shape, ok := nettraffic.DetectShape(labels); ok {
			shapes[metric] = shape
		}
	}
	if !found {
		return unavailable("no_metrics")
	}
	if len(shapes) == 0 {
		return unavailable("no_context_labels")
	}
	rows := map[string][]nettraffic.Sample{}
	for metric, shape := range shapes {
		answer, err := w.query(ctx, src, nettraffic.Query(metric, shape, namespaces, rng))
		if err != nil {
			return nettraffic.Result{}, err
		}
		for _, row := range answer {
			labels := make(map[string]string, len(row.Metric))
			for k, v := range row.Metric {
				labels[k] = fmt.Sprint(v)
			}
			rows[metric] = append(rows[metric], nettraffic.Sample{Labels: labels, Value: row.Value})
		}
	}
	tcp, tcpOK := shapes[nettraffic.TCPMetric]
	drop, dropOK := shapes[netdrops.Metric]
	var owners func(namespace, pod string) *netflows.Workload
	if l := h.flowsLookup(); l != nil && (tcp.NoWorkload || drop.NoWorkload) {
		owners = podOwners(ctx, l)
	}
	res := nettraffic.FromMetrics(tcp, tcpOK, rows[nettraffic.TCPMetric], drop, dropOK, rows[netdrops.Metric], namespaces, scope, rng, owners)
	// a metric that names pods only (Retina) may name neither end of a drop: those are in no line, so count them
	if dropOK && drop.NoWorkload {
		answer, err := w.query(ctx, src, nettraffic.UnplacedDropsQuery(netdrops.Metric, rng))
		if err != nil {
			return nettraffic.Result{}, err
		}
		if len(answer) > 0 {
			res.UnplacedDrops = int64(math.Round(answer[0].Value))
		}
	}
	return res, nil
}

// podOwners names a pod's workload through the lookup, one namespace list at most each (netflows.MaxLookupNamespaces).
func podOwners(ctx context.Context, l netflows.Lookup) func(namespace, pod string) *netflows.Workload {
	byNamespace := map[string]map[string]netflows.Workload{}
	return func(namespace, pod string) *netflows.Workload {
		m, ok := byNamespace[namespace]
		if !ok && len(byNamespace) < netflows.MaxLookupNamespaces {
			m, _ = l.Workloads(ctx, namespace)
			byNamespace[namespace] = m
		}
		if w, ok := m[pod]; ok {
			return &w
		}
		return nil
	}
}
