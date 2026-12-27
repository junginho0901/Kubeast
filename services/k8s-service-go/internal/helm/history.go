package helm

import (
	"context"
	"encoding/json"
	"errors"
	"sort"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/release"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// historyPage is how many of a release's Secrets, with their data, one list of its history asks for.
const historyPage = 10

// GetHistory returns all revisions known for the release, newest first.
// Helm SDK returns history in storage-iteration order which is not
// guaranteed; we sort descending by revision number so the UI can
// render the list without re-sorting. From the Secrets driver the
// release's Secrets are read a page at a time with only the history
// fields decoded (historyPages); Helm's History decodes every revision
// whole and holds them all.
func (s *Service) GetHistory(ctx context.Context, namespace, name string) ([]HistoryEntry, error) {
	cfg, err := s.actionConfig(ctx, namespace)
	if err != nil {
		return nil, err
	}

	out, err := []HistoryEntry(nil), errSDKRead
	if cs, ok := releaseSecrets(cfg, name); ok {
		out, err = historyPages(context.WithoutCancel(ctx), cs, namespace, name)
	}
	if errors.Is(err, errSDKRead) {
		out, err = sdkHistory(cfg, name)
	}
	if err != nil {
		return nil, err
	}

	sort.Slice(out, func(i, j int) bool { return out[i].Revision > out[j].Revision })
	return out, nil
}

func sdkHistory(cfg *action.Configuration, name string) ([]HistoryEntry, error) {
	revs, err := action.NewHistory(cfg).Run(name)
	if err != nil {
		return nil, translateSDKError(err)
	}
	out := make([]HistoryEntry, 0, len(revs))
	for _, r := range revs {
		var meta *chart.Metadata
		if r.Chart != nil {
			meta = r.Chart.Metadata
		}
		e := historyEntry(r.Version, r.Info, meta)
		e.Description = MaskReason(e.Description, r.Name, r.Namespace, r.Config)
		out = append(out, e)
	}
	return out, nil
}

// historyPages lists the release's Secrets historyPage at a time (the selector of Helm's Query) and keeps the history
// fields of each; a revision that does not decode is left out, as Query leaves it out. ErrNotFound when the release
// has no Secret, errSDKRead on any error of the API.
func historyPages(ctx context.Context, cs kubernetes.Interface, namespace, name string) ([]HistoryEntry, error) {
	out, seen := []HistoryEntry{}, false
	opts := metav1.ListOptions{LabelSelector: releaseSelector(name), Limit: historyPage}
	for {
		page, err := cs.CoreV1().Secrets(namespace).List(ctx, opts)
		if err != nil {
			return nil, errSDKRead
		}
		for i := range page.Items {
			seen = true
			if e, err := decodeHistoryEntry(page.Items[i].Data["release"]); err == nil {
				out = append(out, e)
			}
		}
		if opts.Continue = page.Continue; opts.Continue == "" {
			break
		}
	}
	if !seen {
		return nil, ErrNotFound
	}
	return out, nil
}

// decodeHistoryEntry decodes a revision Secret's release into its history fields only, with Helm's own types for
// them: the chart's templates and files, the values and the manifest are read past, not built.
func decodeHistoryEntry(data []byte) (HistoryEntry, error) {
	raw, err := releaseJSON(data)
	if err != nil {
		return HistoryEntry{}, err
	}
	var r struct {
		Version int           `json:"version"`
		Info    *release.Info `json:"info"`
		Chart   *struct {
			Metadata *chart.Metadata `json:"metadata"`
		} `json:"chart"`
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return HistoryEntry{}, err
	}
	var meta *chart.Metadata
	if r.Chart != nil {
		meta = r.Chart.Metadata
	}
	e := historyEntry(r.Version, r.Info, meta)
	// the values are decoded only for a description that is not one of Helm's own sentences
	if !fixedReason(e.Description) {
		var values struct {
			Name      string                 `json:"name"`
			Namespace string                 `json:"namespace"`
			Config    map[string]interface{} `json:"config"`
		}
		if err := json.Unmarshal(raw, &values); err != nil {
			return HistoryEntry{}, err
		}
		e.Description = MaskReason(e.Description, values.Name, values.Namespace, values.Config)
	}
	return e, nil
}

func historyEntry(version int, info *release.Info, meta *chart.Metadata) HistoryEntry {
	e := HistoryEntry{Revision: version}
	if info != nil {
		e.Status = info.Status.String()
		e.Updated = info.LastDeployed.Time
		e.Description = info.Description
	}
	if meta != nil {
		e.ChartVersion = meta.Version
		e.AppVersion = meta.AppVersion
	}
	return e
}
