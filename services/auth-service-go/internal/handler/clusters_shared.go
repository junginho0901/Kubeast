package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// sharedStoreMessage is the refusal of a metrics or log store at rawURL that names no cluster value while another
// cluster of uses reads the same store ("" = fine). The read side refuses such a store too (k8s-service,
// cluster.ErrSharedStoreNoValue); this stops it at the save, in the field the person edited.
// valueNamesNothing is true for a value that a read does not take as a name (the install has no label name for the kind
// and the cluster has none of its own).
func sharedStoreMessage(uses []cluster.StoreUse, id cluster.ID, signal cluster.Signal, kind, field, rawURL, tenant, value string, valueNamesNothing bool) string {
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" || (signal != cluster.SignalMetrics && signal != cluster.SignalLogs) {
		return ""
	}
	if signal == cluster.SignalLogs {
		// a column's kind is the prefix of its address, a row's its own; neither = the install's
		var prefix string
		prefix, rawURL = cluster.SplitLogStoreKind(rawURL)
		if prefix != "" {
			kind = prefix
		}
	}
	use := cluster.UseOf(id, signal, kind, rawURL, tenant, strings.TrimSpace(value) != "")
	idList := func(ids []cluster.ID) string {
		names := make([]string, len(ids))
		for i, o := range ids {
			names[i] = string(o)
		}
		return strings.Join(names, ", ")
	}
	if strings.TrimSpace(value) == "" || valueNamesNothing {
		if others := cluster.SharedWith(uses, use); len(others) > 0 {
			if valueNamesNothing {
				return fmt.Sprintf("%s: the cluster value is set but names nothing here: the store at this address (and tenant) is also read by cluster %s and the installation has no cluster label name for this kind of store, so this cluster needs a cluster label name of its own (label_names.logs.cluster) or another address", field, idList(others))
			}
			return fmt.Sprintf("%s: required: the store at this address (and tenant) is also read by cluster %s, so this cluster must name its own series in it", field, idList(others))
		}
	}
	// A cluster that reads the store with no name today would be refused as soon as this one is saved there.
	if first := cluster.NewlyRefused(uses, use); len(first) > 0 {
		var noValue, noName []cluster.ID
		for _, id := range first {
			if cluster.ValueSetAt(uses, id, use) {
				noName = append(noName, id)
			} else {
				noValue = append(noValue, id)
			}
		}
		var parts []string
		if len(noValue) > 0 {
			parts = append(parts, fmt.Sprintf("cluster %s reads it with no cluster value in it: set the cluster value of cluster %s in the store first", idList(noValue), idList(noValue)))
		}
		if len(noName) > 0 {
			parts = append(parts, fmt.Sprintf("cluster %s has a cluster value in it but no cluster label name for this kind of store, so its reads name no cluster: give cluster %s a cluster label name of its own (label_names.logs.cluster) first", idList(noName), idList(noName)))
		}
		return fmt.Sprintf("%s: the store at this address (and tenant) is read by another cluster that names no series in it, and saving another cluster there would stop that read: %s", field, strings.Join(parts, "; "))
	}
	return ""
}

// storeUsesSource is what the rule reads of the registry: the clusters and each one's registered stores.
type storeUsesSource interface {
	List(ctx context.Context) ([]cluster.Info, error)
	ListStores(ctx context.Context, id cluster.ID) ([]cluster.Store, error)
}

// storeUses is where every cluster reads the stores of the signal by address, from the registry, and the clusters listed.
// A non-nil labelNames is the label_names cluster id will hold once the change being checked is saved.
func (h *ClustersHandler) storeUses(ctx context.Context, signal cluster.Signal, id cluster.ID, labelNames *string) ([]cluster.StoreUse, []cluster.Info, error) {
	var src storeUsesSource = h.registry
	if h.usesSource != nil {
		src = h.usesSource
	}
	infos, err := src.List(ctx)
	if err != nil {
		return nil, nil, err
	}
	if labelNames != nil {
		infos = append([]cluster.Info(nil), infos...)
		for i := range infos {
			if infos[i].ID == id {
				infos[i].LabelNames = *labelNames
			}
		}
	}
	stores := map[cluster.ID][]cluster.Store{}
	for _, info := range infos {
		rows, err := src.ListStores(ctx, info.ID)
		if err != nil {
			return nil, nil, err
		}
		stores[info.ID] = rows
	}
	install := cluster.InstallStoresFromEnv()
	if signal == cluster.SignalLogs {
		return cluster.AddInstallLogUses(cluster.StoreUses(signal, infos, stores, "", ""), install, infos), infos, nil
	}
	return cluster.StoreUses(signal, infos, stores, install.MetricsURL, install.MetricsTenant), infos, nil
}

// logValueNamesCluster says whether the value the saving cluster gives for a log store names it in a read of it: not when
// the install has no cluster label name for the store's kind and the cluster has none of its own.
func logValueNamesCluster(infos []cluster.Info, id cluster.ID, kind, rawURL string) bool {
	if prefix, _ := cluster.SplitLogStoreKind(strings.TrimSpace(rawURL)); prefix != "" {
		kind = prefix
	}
	var labelNames string
	for _, info := range infos {
		if info.ID == id {
			labelNames = info.LabelNames
		}
	}
	return cluster.InstallStoresFromEnv().LogValueNamesCluster(kind, cluster.LogOwnLabel(labelNames, kind))
}

// sharedStoreRefusal is sharedStoreMessage over the registry's clusters.
func (h *ClustersHandler) sharedStoreRefusal(ctx context.Context, id cluster.ID, signal cluster.Signal, kind, field, rawURL, tenant, value string) (string, error) {
	return h.sharedStoreRefusalAfter(ctx, id, signal, kind, field, rawURL, tenant, value, nil)
}

// sharedStoreRefusalAfter is sharedStoreRefusal for a cluster whose label_names are labelNames once the change is saved
// (nil = as the registry has them).
func (h *ClustersHandler) sharedStoreRefusalAfter(ctx context.Context, id cluster.ID, signal cluster.Signal, kind, field, rawURL, tenant, value string, labelNames *string) (string, error) {
	if strings.TrimSpace(rawURL) == "" {
		return "", nil
	}
	uses, infos, err := h.storeUses(ctx, signal, id, labelNames)
	if err != nil {
		return "", err
	}
	// the same rule as the read side's: a value with no label name to carry it names no cluster in a read
	nothing := signal == cluster.SignalLogs && strings.TrimSpace(value) != "" && !logValueNamesCluster(infos, id, kind, rawURL)
	return sharedStoreMessage(uses, id, signal, kind, field, rawURL, tenant, value, nothing), nil
}

// sharedLogReadsRefusal holds the log stores a cluster reads by a registered row or by the install's list to the rule, for
// the label_names it will hold once a patch is saved: its own column is checked by the caller, these are read by the same
// names and would be refused at the next read.
func (h *ClustersHandler) sharedLogReadsRefusal(ctx context.Context, id cluster.ID, labelNames string) (string, error) {
	var src storeUsesSource = h.registry
	if h.usesSource != nil {
		src = h.usesSource
	}
	rows, err := src.ListStores(ctx, id)
	if err != nil {
		return "", err
	}
	for _, row := range rows {
		if row.Signal != cluster.SignalLogs || row.URL == "" {
			continue
		}
		if msg, err := h.sharedStoreRefusalAfter(ctx, id, cluster.SignalLogs, row.Kind, "cluster_value", row.URL, row.Tenant, row.ClusterValue, &labelNames); err != nil || msg != "" {
			return msg, err
		}
	}
	install := cluster.InstallStoresFromEnv()
	if hasValue, listed := install.LogsClusters[id]; listed && install.LogsURL != "" {
		value := ""
		if hasValue {
			value = "x"
		}
		return h.sharedStoreRefusalAfter(ctx, id, cluster.SignalLogs, "", "log_search_cluster_label", install.LogsURL, install.LogsTenant, value, &labelNames)
	}
	return "", nil
}

// checkStoreShared holds a metrics or log store at an address to the rule above before it is saved: 400 with the field.
// A registry that cannot be read refuses the save as a 400 too, since what the store is shared with is not known.
func (h *ClustersHandler) checkStoreShared(r *http.Request, s cluster.Store) error {
	if s.URL == "" || (s.Signal != cluster.SignalMetrics && s.Signal != cluster.SignalLogs) {
		return nil
	}
	msg, err := h.sharedStoreRefusal(r.Context(), s.ClusterID, s.Signal, s.Kind, "cluster_value", s.URL, s.Tenant, s.ClusterValue)
	if err != nil {
		return errors.New("cluster_value: the clusters that read this store could not be listed, try again")
	}
	if msg != "" {
		return errors.New(msg)
	}
	return nil
}

// patchedField is what a PATCH field gives: its value when the body names it, else the one the cluster has.
func patchedField(have string, patch *string) string {
	if patch != nil {
		return strings.TrimSpace(*patch)
	}
	return have
}
